/**
 * AI gateway: one door through which every AI call passes.
 *
 *   GET  /ai/features?nodeId=          AI features, with the model each uses at this area (staff with ai.use)
 *   GET  /ai/providers?nodeId=         registered models (ai.admin); keys are never shown, only the variable name
 *   GET  /ai/bindings?nodeId=          bindings on the path from the nation down to this area, and the one in force (ai.admin)
 *   GET  /ai/usage?nodeId=&days=       calls per feature, model and outcome under this area (ai.admin); no content
 *   POST /ai/invoke                    run one AI feature on text, a complaint, or dashboard numbers (ai.use)
 *   POST /ai/transcribe?nodeId=        turn a voice note (raw audio body) into text (ai.use)
 *
 * Which model serves which feature is chosen only by quorum change requests
 * (AI_PROVIDER_SET at the national node, AI_BINDING_SET at any area); the
 * nearest binding up the tree applies. The module can be switched off per area
 * like any other, or stopped everywhere with a kill switch.
 *
 * Every text is scrubbed of phone, Aadhaar, PAN and e-mail before it is sent.
 * Complaints go only as their already-scrubbed summary; names and contact
 * details never reach a model. Calls are logged without prompt or answer text.
 * Answers are labelled as suggestions: a person decides.
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import { moduleRateLimit } from '../db/module-rate-limit.js';
import { scrubPersonalData } from '../intake/scrub.js';
import type { App, AppDeps } from '../http/app.js';
import { AI_FEATURES, aiFeature } from './features.js';
import { callProvider, type AiInput, type ProviderRow } from './providers.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const nodeQuery = z.object({ nodeId: nodeIdField }).strict();
const AUDIO_MIMES = ['audio/webm', 'audio/wav', 'audio/mpeg', 'audio/ogg', 'audio/mp4'] as const;
const AUDIO_MAX = 10 * 1024 * 1024;

type Binding = { node_id: string; feature: string; provider_code: string | null; fallback_code: string | null; max_output_tokens: number; change_request_id: string | null; updated_at: string };

export function registerAiRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, cfg } = deps;
  const allowedHosts = cfg.AI_ALLOWED_HOSTS.split(',').map((h) => h.trim()).filter(Boolean);

  // Raw audio bodies for transcription. audio/ogg and audio/mp4 are already parsed as buffers by the media module.
  app.addContentTypeParser(['audio/webm', 'audio/wav', 'audio/mpeg'], { parseAs: 'buffer', bodyLimit: AUDIO_MAX }, (_req, body, done) => done(null, body));

  async function effectiveBinding(nodeId: string, feature: string): Promise<Binding | null> {
    const r = await query<Binding>(
      pools.ai,
      `SELECT b.node_id, b.feature, b.provider_code, b.fallback_code, b.max_output_tokens, b.change_request_id, b.updated_at
         FROM ai.bindings b JOIN platform.scope_nodes bn ON bn.id = b.node_id JOIN platform.scope_nodes t ON t.id = $1
        WHERE b.feature = $2 AND t.path <@ bn.path
        ORDER BY nlevel(bn.path) DESC LIMIT 1`,
      [nodeId, feature]
    );
    return r.rows[0] ?? null;
  }
  async function provider(code: string): Promise<ProviderRow | null> {
    const r = await query<ProviderRow>(pools.ai, 'SELECT code, name, model_class, protocol, endpoint, model, hosted_in_india, key_env, enabled FROM ai.providers WHERE code = $1', [code]);
    return r.rows[0] ?? null;
  }
  const providerOut = (p: ProviderRow) => ({
    code: p.code, name: p.name, modelClass: p.model_class, protocol: p.protocol, endpoint: p.endpoint, model: p.model,
    hostedInIndia: p.hosted_in_india, keyEnv: p.key_env, keyPresent: p.key_env ? Boolean(process.env[p.key_env]) : null, enabled: p.enabled,
    hostAllowed: p.endpoint ? allowedHosts.includes(new URL(p.endpoint).host) : null
  });

  /**
   * Runs one feature: binding → provider (→ fallback) → log + audit. Returns the answer.
   */
  async function run(req: { ip: string }, actor: { id: string; roles: string[] }, nodeId: string, featureCode: string, input: AiInput, scrubbed: string[]) {
    const feature = aiFeature(featureCode)!;
    const binding = await effectiveBinding(nodeId, featureCode);
    if (!binding?.provider_code) throw new AppError('NP-AI-0001', { feature: featureCode, nodeId });
    await moduleRateLimit(pools.ai, 'ai', `user:${actor.id}`, 60, 60);

    const opts = { allowedHosts, timeoutMs: cfg.AI_TIMEOUT_MS, maxOutputTokens: binding.max_output_tokens, env: process.env };
    const started = Date.now();
    let used = binding.provider_code;
    let outcome: 'OK' | 'FALLBACK' | 'ERROR' | 'TIMEOUT' = 'OK';
    let answer = '';
    let failure: unknown = null;
    try {
      const p = await provider(binding.provider_code);
      if (!p?.enabled) throw new AppError('NP-AI-0001', { feature: featureCode, reason: 'provider disabled' });
      answer = await callProvider(p, feature, input, opts);
    } catch (e) {
      const fb = binding.fallback_code ? await provider(binding.fallback_code) : null;
      if (fb?.enabled && !(e instanceof AppError && e.code === 'NP-AI-0004' && fb.protocol === 'LOCAL_RULES')) {
        try {
          answer = await callProvider(fb, feature, input, opts);
          used = fb.code;
          outcome = 'FALLBACK';
        } catch (e2) {
          failure = e2;
        }
      } else failure = e;
    }
    if (failure) outcome = failure instanceof AppError && failure.detail.reason === 'timeout' ? 'TIMEOUT' : 'ERROR';
    const latency = Date.now() - started;
    const inputChars = input.kind === 'TEXT' ? input.text.length : input.kind === 'STATS' ? JSON.stringify(input.rows).length : input.bytes.length;

    await withTx(pools.ai, async (c) => {
      await c.query(
        `INSERT INTO ai.invocations (feature, node_id, provider_code, actor_kind, actor_id, input_chars, output_chars, scrubbed, latency_ms, outcome)
         VALUES ($1,$2,$3,'STAFF',$4,$5,$6,$7,$8,$9)`,
        [featureCode, nodeId, used, actor.id, inputChars, answer.length, scrubbed, latency, outcome]
      );
      await writeAudit(c, 'ai', {
        action: 'ai.invoked', actorId: actor.id, actorRoles: actor.roles, featureCode: 'ai.use', scopePath: policy.pathOf(nodeId).join('.'),
        targetType: 'ai_feature', targetId: featureCode, ip: req.ip, detail: { provider: used, outcome, latencyMs: latency, inputChars, scrubbed }
      });
    });
    if (failure) throw failure;
    const p = await provider(used);
    return {
      feature: featureCode, answer, suggestion: true,
      provider: { code: used, name: p?.name ?? used, modelClass: p?.model_class ?? null, hostedInIndia: p?.hosted_in_india ?? null },
      outcome, latencyMs: latency, scrubbed
    };
  }

  // ===== catalogue and configuration ==========================================
  app.get(
    '/api/v1/ai/features',
    { config: { access: { kind: 'feature', feature: 'ai.use', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } }, schema: { querystring: nodeQuery } },
    async (req) => {
      const out = [];
      for (const f of AI_FEATURES) {
        const b = await effectiveBinding(req.query.nodeId, f.code);
        const p = b?.provider_code ? await provider(b.provider_code) : null;
        out.push({
          code: f.code, module: f.module, name: f.name, input: f.input, modelClasses: f.classes,
          enabled: Boolean(p?.enabled), provider: p ? { code: p.code, name: p.name, modelClass: p.model_class, hostedInIndia: p.hosted_in_india } : null,
          boundAt: b?.node_id ?? null
        });
      }
      return { features: out };
    }
  );

  app.get(
    '/api/v1/ai/providers',
    { config: { access: { kind: 'feature', feature: 'ai.admin', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } }, schema: { querystring: nodeQuery } },
    async () => {
      const r = await query<ProviderRow>(pools.ai, 'SELECT code, name, model_class, protocol, endpoint, model, hosted_in_india, key_env, enabled FROM ai.providers ORDER BY code');
      return { providers: r.rows.map(providerOut), allowedHosts };
    }
  );

  app.get(
    '/api/v1/ai/bindings',
    { config: { access: { kind: 'feature', feature: 'ai.admin', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } }, schema: { querystring: nodeQuery } },
    async (req) => {
      const r = await query<Binding & { level: string; name_en: string }>(
        pools.ai,
        `SELECT b.node_id, b.feature, b.provider_code, b.fallback_code, b.max_output_tokens, b.change_request_id, b.updated_at, bn.level, bn.name_en
           FROM ai.bindings b JOIN platform.scope_nodes bn ON bn.id = b.node_id JOIN platform.scope_nodes t ON t.id = $1
          WHERE t.path <@ bn.path ORDER BY nlevel(bn.path), b.feature`,
        [req.query.nodeId]
      );
      const effective: Record<string, string | null> = {};
      for (const b of r.rows) effective[b.feature] = b.provider_code; // deeper rows come later and win
      return {
        bindings: r.rows.map((b) => ({
          nodeId: b.node_id, nodeName: b.name_en, level: b.level, feature: b.feature, providerCode: b.provider_code, fallbackCode: b.fallback_code,
          maxOutputTokens: b.max_output_tokens, changeRequestId: b.change_request_id, updatedAt: b.updated_at
        })),
        effective
      };
    }
  );

  app.get(
    '/api/v1/ai/usage',
    {
      config: { access: { kind: 'feature', feature: 'ai.admin', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField, days: z.coerce.number().int().min(1).max(365).default(30) }).strict() }
    },
    async (req) => {
      const r = await query<{ feature: string; provider_code: string; outcome: string; calls: string; avg_ms: string }>(
        pools.ai,
        `SELECT i.feature, i.provider_code, i.outcome, count(*) AS calls, round(avg(i.latency_ms)) AS avg_ms
           FROM ai.invocations i JOIN platform.scope_nodes n ON n.id = i.node_id JOIN platform.scope_nodes t ON t.id = $1
          WHERE n.path <@ t.path AND i.created_at > now() - make_interval(days => $2)
          GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`,
        [req.query.nodeId, req.query.days]
      );
      return { days: req.query.days, usage: r.rows.map((x) => ({ feature: x.feature, provider: x.provider_code, outcome: x.outcome, calls: Number(x.calls), avgLatencyMs: Number(x.avg_ms) })) };
    }
  );

  // ===== calling =============================================================
  const invokeBody = z.object({
    feature: z.enum(AI_FEATURES.filter((f) => f.input !== 'AUDIO').map((f) => f.code) as [string, ...string[]]),
    nodeId: nodeIdField,
    text: z.string().trim().min(1).max(5000).optional(),
    grievanceId: z.string().uuid().optional(),
    stats: z.array(z.object({
      label: z.string().trim().min(1).max(200), open: z.number().int().min(0), overdue: z.number().int().min(0), avgDaysToClose: z.number().min(0).nullable().optional()
    }).strict()).min(1).max(300).optional(),
    targetLang: z.enum(['hi', 'en']).optional()
  }).strict();

  app.post(
    '/api/v1/ai/invoke',
    { config: { access: { kind: 'feature', feature: 'ai.use', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } }, schema: { body: invokeBody } },
    async (req) => {
      const b = req.body;
      const feature = aiFeature(b.feature)!;
      let input: AiInput;
      let scrubbed: string[] = [];
      if (feature.input === 'GRIEVANCE') {
        if (!b.grievanceId) throw new AppError('NP-AI-0004', { reason: 'grievanceId required' });
        // Only complaints inside the caller's area, and only their already-scrubbed summary.
        const g = await query<{ summary_scrubbed: string | null }>(
          pools.ai,
          `SELECT g.summary_scrubbed FROM intake.grievances g JOIN platform.scope_nodes gn ON gn.id = g.node_id JOIN platform.scope_nodes a ON a.id = $2
            WHERE g.id = $1 AND gn.path <@ a.path`,
          [b.grievanceId, b.nodeId]
        );
        if (!g.rows[0]) throw new AppError('NP-INTAKE-0001', { grievanceId: b.grievanceId });
        const s = scrubPersonalData(g.rows[0].summary_scrubbed ?? '');
        if (!s.scrubbed.trim()) throw new AppError('NP-AI-0004', { reason: 'complaint has no summary' });
        input = { kind: 'TEXT', text: s.scrubbed };
        scrubbed = s.found;
      } else if (feature.input === 'STATS') {
        if (!b.stats) throw new AppError('NP-AI-0004', { reason: 'stats required' });
        input = { kind: 'STATS', rows: b.stats.map((r) => ({ ...r, label: scrubPersonalData(r.label).scrubbed })) };
      } else {
        if (!b.text) throw new AppError('NP-AI-0004', { reason: 'text required' });
        const s = scrubPersonalData(b.text);
        input = { kind: 'TEXT', text: s.scrubbed, ...(b.targetLang ? { targetLang: b.targetLang } : {}) };
        scrubbed = s.found;
      }
      const auth = req.auth!;
      return run(req, { id: auth.userId, roles: auth.assignments.map((a) => a.role) }, b.nodeId, b.feature, input, scrubbed);
    }
  );

  app.post(
    '/api/v1/ai/transcribe',
    {
      config: { access: { kind: 'feature', feature: 'ai.use', action: 'create', node: (req) => (req.query as { nodeId: string }).nodeId } },
      bodyLimit: AUDIO_MAX,
      schema: { querystring: nodeQuery }
    },
    async (req) => {
      const mime = String(req.headers['content-type'] ?? '').split(';')[0]!.trim();
      if (!(AUDIO_MIMES as readonly string[]).includes(mime) || !Buffer.isBuffer(req.body) || req.body.length < 100) {
        throw new AppError('NP-AI-0004', { reason: 'send the voice note as the request body with an audio content type' });
      }
      const auth = req.auth!;
      const out = await run(req, { id: auth.userId, roles: auth.assignments.map((a) => a.role) }, req.query.nodeId, 'voice.transcribe', { kind: 'AUDIO', bytes: req.body, mime }, []);
      // The transcript itself may contain personal details the speaker said; it goes back only to the caller and is scrubbed for display.
      const s = scrubPersonalData(out.answer);
      return { ...out, answer: s.scrubbed, scrubbed: s.found };
    }
  );
}
