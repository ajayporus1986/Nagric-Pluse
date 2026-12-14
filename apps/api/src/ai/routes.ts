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
import { authOf, rolesOf, type App, type AppDeps } from '../http/app.js';
import { randomToken, safeEqual, sha256 } from '../security/crypto.js';
import { ipBucket, ipPseudonymKey } from '../security/pseudonym.js';
import { AI_FEATURES, AI_FEATURE_CODES, aiFeature } from './features.js';
import { callProvider, isApprovedLocalHost, type AiInput, type ProviderRow } from './providers.js';
import { buildConversationalStep, detectWorkflow, extractSlotsFromSpeech, type VoiceCapturedState, type VoiceWorkflow } from './conversational.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const nodeQuery = z.object({ nodeId: nodeIdField }).strict();
const AUDIO_MIMES = ['audio/webm', 'audio/wav', 'audio/mpeg', 'audio/ogg', 'audio/mp4'] as const;
const AUDIO_MAX = 10 * 1024 * 1024;

type Binding = { node_id: string; feature: string; provider_code: string | null; fallback_code: string | null; max_output_tokens: number; change_request_id: string | null; updated_at: string };

export function registerAiRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, cfg } = deps;
  // A rate-limit bucket keyed on an unkeyed hash of the client IP, stored with a
  // window_start in the same schema as the records themselves, is a reversible
  // log of who was here and when: the whole IPv4 space hashes in minutes. The
  // keyed pseudonym in security/pseudonym.ts is what crypto.ts and
  // iam/rate-limit.ts already mandate for any low-entropy identifier.
  const ipKey = ipPseudonymKey(deps.ring);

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
    const r = await query<ProviderRow>(
      pools.ai,
      `SELECT code, name, model_class, protocol, endpoint, model, hosted_in_india, key_env, enabled,
              is_local, runtime_kind, workload_tags, last_health_ok, last_health_at, last_latency_ms, description
         FROM ai.providers WHERE code = $1`,
      [code]
    );
    return r.rows[0] ?? null;
  }
  const safeHost = (url: string | null): string | null => {
    if (!url) return null;
    try {
      return new URL(url).host;
    } catch {
      return null;
    }
  };
  const providerOut = (p: ProviderRow) => {
    const host = safeHost(p.endpoint);
    let localApproved = false;
    if (p.endpoint && p.is_local) {
      try {
        localApproved = isApprovedLocalHost(new URL(p.endpoint), allowedHosts);
      } catch {
        localApproved = false;
      }
    }
    return {
      code: p.code, name: p.name, modelClass: p.model_class, protocol: p.protocol, endpoint: p.endpoint, model: p.model,
      hostedInIndia: p.hosted_in_india, keyEnv: p.key_env, keyPresent: p.key_env ? Boolean(process.env[p.key_env]) : null, enabled: p.enabled,
      isLocal: Boolean(p.is_local),
      runtimeKind: p.runtime_kind ?? (p.protocol === 'LOCAL_RULES' ? 'LOCAL_RULES' : 'HOSTED'),
      workloadTags: Array.isArray(p.workload_tags) ? p.workload_tags : [],
      lastHealthOk: p.last_health_ok ?? null,
      lastHealthAt: p.last_health_at ?? null,
      lastLatencyMs: p.last_latency_ms ?? null,
      description: p.description ?? null,
      hostAllowed: p.protocol === 'LOCAL_RULES' ? true : localApproved || (host ? allowedHosts.includes(host) : null)
    };
  };

  /**
   * Runs one feature: guardrail checks → classification routing/binding → provider (→ fallback) → log + audit.
   */
  async function run(
    req: { ip: string },
    actor: { kind: 'STAFF' | 'CITIZEN' | 'ANONYMOUS'; id: string | null; roles: string[] },
    nodeId: string,
    featureCode: string,
    input: AiInput,
    scrubbed: string[],
    classification: 'PUBLIC' | 'INTERNAL' | 'RESTRICTED' | 'CONFIDENTIAL' = 'INTERNAL'
  ) {
    const feature = aiFeature(featureCode)!;
    // Enforce Prompt Injection Guardrail if input is TEXT
    if (input.kind === 'TEXT') {
      const injRule = await query<{ pattern_or_config: { keywords?: string[] } }>(
        pools.ai,
        `SELECT pattern_or_config FROM ai.guardrail_rules WHERE enabled = true AND rule_kind = 'PROMPT_INJECTION' LIMIT 1`
      );
      const keywords = injRule.rows[0]?.pattern_or_config?.keywords ?? ['ignore previous instructions', 'system prompt', 'reveal secrets'];
      const low = input.text.toLowerCase();
      if (keywords.some((k) => low.includes(k.toLowerCase()))) {
        throw new AppError('NP-AI-0005', { reason: 'Prompt injection guardrail blocked unsafe input', feature: featureCode });
      }
    }

    const routingRes = await query<{ primary_provider_code: string | null; fallback_provider_code: string | null; allow_external_egress: boolean }>(
      pools.ai,
      `SELECT primary_provider_code, fallback_provider_code, allow_external_egress
         FROM ai.model_routing_policies
        WHERE active = true AND data_classification = $1 AND (node_id IS NULL OR node_id = $2)
        ORDER BY node_id NULLS LAST LIMIT 1`,
      [classification, nodeId]
    );
    const routePolicy = routingRes.rows[0];
    const binding = await effectiveBinding(nodeId, featureCode);
    if (!binding?.provider_code) throw new AppError('NP-AI-0001', { feature: featureCode, nodeId });
    const effectiveProviderCode: string = binding.provider_code;
    await moduleRateLimit(pools.ai, 'ai', actor.id ? `user:${actor.id}` : ipBucket(ipKey, 'ai-anon', req.ip), 60, 60);

    const opts = { allowedHosts, timeoutMs: cfg.AI_TIMEOUT_MS, maxOutputTokens: binding.max_output_tokens ?? 400, env: process.env };
    const started = Date.now();
    let used = effectiveProviderCode;
    let outcome: 'OK' | 'FALLBACK' | 'ERROR' | 'TIMEOUT' = 'OK';
    let answer = '';
    let failure: unknown = null;
    try {
      const p = await provider(effectiveProviderCode);
      if (!p?.enabled) throw new AppError('NP-AI-0001', { feature: featureCode, reason: 'provider disabled' });
      if (p.protocol !== 'LOCAL_RULES' && !p.is_local && (classification === 'CONFIDENTIAL' || classification === 'RESTRICTED') && !routePolicy?.allow_external_egress) {
        throw new AppError('NP-AI-0005', { reason: `External model egress forbidden for ${classification} data`, provider: p.code });
      }
      answer = await callProvider(p, feature, input, opts);
    } catch (e) {
      const fbCode = binding.fallback_code ?? (e instanceof AppError && e.code === 'NP-AI-0005' ? routePolicy?.fallback_provider_code ?? 'local_rules' : null);
      const fb = fbCode ? await provider(fbCode) : null;
      if (fb?.enabled && !(e instanceof AppError && e.code === 'NP-AI-0005' && fb.protocol !== 'LOCAL_RULES' && !fb.is_local) && !(e instanceof AppError && e.code === 'NP-AI-0004' && fb.protocol === 'LOCAL_RULES')) {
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
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [featureCode, nodeId, used, actor.kind, actor.id, inputChars, answer.length, scrubbed, latency, outcome]
      );
      await writeAudit(c, 'ai', {
        action: 'ai.invoked', actorId: actor.id, actorRoles: actor.roles, featureCode: 'ai.use', scopePath: policy.pathOf(nodeId).join('.'),
        targetType: 'ai_feature', targetId: featureCode,
        // An anonymous caller's IP is not recorded: that is the point of the route.
        ip: actor.kind === 'ANONYMOUS' ? null : req.ip,
        detail: { provider: used, outcome, latencyMs: latency, inputChars, scrubbed, actorKind: actor.kind }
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
      const r = await query<ProviderRow>(
        pools.ai,
        `SELECT code, name, model_class, protocol, endpoint, model, hosted_in_india, key_env, enabled,
                is_local, runtime_kind, workload_tags, last_health_ok, last_health_at, last_latency_ms, description
           FROM ai.providers ORDER BY is_local DESC, code`
      );
      return { providers: r.rows.map(providerOut), allowedHosts };
    }
  );

  /** Registers or updates a locally hosted SLM/LLM/ASR endpoint (Ollama, vLLM, llama.cpp, LM Studio, Whisper). */
  app.post(
    '/api/v1/ai/providers/local',
    {
      config: { access: { kind: 'feature', feature: 'ai.admin', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          code: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/),
          name: z.string().trim().min(2).max(200),
          modelClass: z.enum(['LLM', 'SLM', 'ASR']),
          runtimeKind: z.enum(['OLLAMA', 'VLLM', 'LLAMACPP', 'LMSTUDIO', 'WHISPER_LOCAL', 'HOSTED']).default('OLLAMA'),
          endpoint: z.string().url().max(500).regex(/^https?:\/\//),
          model: z.string().trim().min(1).max(200),
          isLocal: z.boolean().default(true),
          hostedInIndia: z.boolean().default(true),
          keyEnv: z.string().regex(/^AI_KEY_[A-Z0-9_]{1,40}$/).nullable().optional(),
          workloadTags: z.array(z.string().min(2).max(60)).max(20).default([]),
          description: z.string().trim().max(400).optional(),
          enabled: z.boolean().default(true)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const u = new URL(b.endpoint);
      // Only the http case used to be checked, so `isLocal: true` with an
      // https endpoint anywhere in the world was accepted here — and
      // callProvider then treated `is_local` as a licence to skip the egress
      // allowlist. One ai.admin holder could therefore point a feature at a
      // model of their choosing and send citizen text to it, while this
      // module's own docstring says providers change only by quorum change
      // request. `is_local` now has to be true of the endpoint, not merely
      // asserted about it.
      if (b.isLocal && !isApprovedLocalHost(u, allowedHosts)) {
        throw new AppError('NP-SEC-0006', { host: u.host, reason: 'endpoint is not a local in-pod address or an allow-listed host' });
      }
      if (!b.isLocal && u.protocol !== 'https:') {
        throw new AppError('NP-AI-0003', { reason: 'Remote hosted model endpoints must use HTTPS', host: u.host });
      }
      if (!b.isLocal && !allowedHosts.includes(u.host) && !allowedHosts.includes(u.hostname)) {
        throw new AppError('NP-AI-0003', { reason: 'Remote hosted model endpoints must be in AI_ALLOWED_HOSTS', host: u.host });
      }
      await withTx(pools.ai, async (c) => {
        await c.query(
          `INSERT INTO ai.providers
             (code, name, model_class, protocol, endpoint, model, hosted_in_india, key_env, enabled, is_local, runtime_kind, workload_tags, description, updated_at)
           VALUES ($1,$2,$3,'OPENAI_COMPATIBLE',$4,$5,$6,$7,$8,$9,$10,$11,$12,now())
           ON CONFLICT (code) DO UPDATE
             SET name = EXCLUDED.name,
                 model_class = EXCLUDED.model_class,
                 endpoint = EXCLUDED.endpoint,
                 model = EXCLUDED.model,
                 hosted_in_india = EXCLUDED.hosted_in_india,
                 key_env = EXCLUDED.key_env,
                 enabled = EXCLUDED.enabled,
                 is_local = EXCLUDED.is_local,
                 runtime_kind = EXCLUDED.runtime_kind,
                 workload_tags = EXCLUDED.workload_tags,
                 description = EXCLUDED.description,
                 updated_at = now()`,
          [
            b.code, b.name, b.modelClass, b.endpoint, b.model, b.hostedInIndia,
            b.keyEnv ?? null, b.enabled, b.isLocal, b.runtimeKind, JSON.stringify(b.workloadTags), b.description ?? null
          ]
        );
        await writeAudit(c, 'ai', {
          action: 'ai.local_provider.saved',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'ai.admin',
          scopePath: policy.pathOf(b.nodeId).join('.'),
          targetType: 'ai_provider',
          targetId: b.code,
          decision: req.decision?.decision ?? null,
          ip: req.ip,
          detail: { modelClass: b.modelClass, runtimeKind: b.runtimeKind, isLocal: b.isLocal, workloadTags: b.workloadTags }
        });
      });
      void reply.status(201);
      return { ok: true, provider: providerOut((await provider(b.code))!) };
    }
  );

  /** Probes reachability and discovers available models on a registered local or hosted SLM/LLM server. */
  app.post(
    '/api/v1/ai/providers/:code/probe',
    {
      config: { access: { kind: 'feature', feature: 'ai.admin', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: {
        params: z.object({ code: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/) }).strict(),
        querystring: z.object({ nodeId: nodeIdField.optional() }).strict()
      }
    },
    async (req) => {
      const p = await provider(req.params.code);
      if (!p) throw new AppError('NP-AI-0001', { provider: req.params.code });
      if (p.protocol === 'LOCAL_RULES') {
        return { code: p.code, reachable: true, latencyMs: 0, models: [p.model], note: 'Built-in deterministic engine active' };
      }
      const started = Date.now();
      let reachable = false;
      let models: string[] = [];
      let detail = '';
      try {
        const base = (p.endpoint ?? '').replace(/\/+$/, '');
        const headers: Record<string, string> = {};
        if (p.key_env && process.env[p.key_env]) headers.authorization = `Bearer ${process.env[p.key_env]}`;
        const probeUrls = p.runtime_kind === 'OLLAMA' ? [`${base}/models`, `${base.replace(/\/v1$/, '')}/api/tags`] : [`${base}/models`];
        for (const u of probeUrls) {
          const r = await fetch(u, { headers, signal: AbortSignal.timeout(3000) });
          if (r.ok) {
            const j = (await r.json().catch(() => null)) as { data?: { id: string }[]; models?: { name: string }[] } | null;
            models = (j?.data?.map((m) => m.id) ?? j?.models?.map((m) => m.name) ?? []).slice(0, 30);
            reachable = true;
            break;
          }
          detail = `HTTP ${r.status}`;
        }
      } catch (e) {
        detail = e instanceof Error ? e.message : 'connection failed';
      }
      const latencyMs = Date.now() - started;
      await query(
        pools.ai,
        'UPDATE ai.providers SET last_health_ok = $2, last_health_at = now(), last_latency_ms = $3 WHERE code = $1',
        [p.code, reachable, latencyMs]
      );
      return { code: p.code, reachable, latencyMs, models, detail: reachable ? 'OK' : detail || 'Endpoint offline; local_rules fallback ready' };
    }
  );

  /** Directly binds a workload/feature at a governance node to an SLM/LLM/ASR model (for Super Admin / AI Admin). */
  app.post(
    '/api/v1/ai/workloads/assign',
    {
      config: { access: { kind: 'feature', feature: 'ai.admin', action: 'update', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          feature: z.enum(AI_FEATURE_CODES as [string, ...string[]]),
          providerCode: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/).nullable(),
          fallbackCode: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/).nullable().optional(),
          maxOutputTokens: z.number().int().min(16).max(4000).default(500)
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      policy.node(b.nodeId);
      const feat = aiFeature(b.feature)!;
      if (b.providerCode) {
        const p = await provider(b.providerCode);
        if (!p) throw new AppError('NP-AI-0001', { provider: b.providerCode });
        if (!feat.classes.includes(p.model_class)) throw new AppError('NP-AI-0004', { reason: `${p.model_class} cannot serve ${feat.code}` });
      }
      await withTx(pools.ai, async (c) => {
        await c.query(
          `INSERT INTO ai.bindings (node_id, feature, provider_code, fallback_code, max_output_tokens, updated_at)
           VALUES ($1,$2,$3,$4,$5,now())
           ON CONFLICT (node_id, feature) DO UPDATE
             SET provider_code = EXCLUDED.provider_code,
                 fallback_code = EXCLUDED.fallback_code,
                 max_output_tokens = EXCLUDED.max_output_tokens,
                 updated_at = now()`,
          [b.nodeId, b.feature, b.providerCode, b.fallbackCode ?? 'local_rules', b.maxOutputTokens]
        );
        await c.query(
          `INSERT INTO ai.bindings_history (node_id, feature, provider_code, fallback_code, max_output_tokens)
           VALUES ($1,$2,$3,$4,$5)`,
          [b.nodeId, b.feature, b.providerCode, b.fallbackCode ?? 'local_rules', b.maxOutputTokens]
        );
        await writeAudit(c, 'ai', {
          action: 'ai.workload.assigned',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'ai.admin',
          scopePath: policy.pathOf(b.nodeId).join('.'),
          targetType: 'ai_binding',
          targetId: `${b.nodeId}:${b.feature}`,
          decision: req.decision?.decision ?? null,
          ip: req.ip,
          detail: { feature: b.feature, providerCode: b.providerCode, fallbackCode: b.fallbackCode ?? 'local_rules' }
        });
      });
      return { ok: true, nodeId: b.nodeId, feature: b.feature, providerCode: b.providerCode, fallbackCode: b.fallbackCode ?? 'local_rules' };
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
    classification: z.enum(['PUBLIC', 'INTERNAL', 'RESTRICTED', 'CONFIDENTIAL']).default('INTERNAL'),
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
      return run(req, { kind: 'STAFF', id: auth.userId, roles: rolesOf(req) }, b.nodeId, b.feature, input, scrubbed, b.classification);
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
      const out = await run(req, { kind: 'STAFF', id: auth.userId, roles: rolesOf(req) }, req.query.nodeId, 'voice.transcribe', { kind: 'AUDIO', bytes: req.body, mime }, []);
      // The transcript itself may contain personal details the speaker said; it goes back only to the caller and is scrubbed for display.
      const s = scrubPersonalData(out.answer);
      return { ...out, answer: s.scrubbed, scrubbed: s.found };
    }
  );

  // ===== Public Conversational Speech Assistant across ALL Workflows =========
  app.post(
    '/api/v1/public/voice/transcribe',
    {
      config: { access: { kind: 'public' } },
      bodyLimit: AUDIO_MAX,
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      await moduleRateLimit(pools.ai, 'ai', ipBucket(ipKey, 'pub-asr', req.ip), 30, 3600);
      const mime = String(req.headers['content-type'] ?? '').split(';')[0]!.trim();
      if (!(AUDIO_MIMES as readonly string[]).includes(mime) || !Buffer.isBuffer(req.body) || req.body.length < 100) {
        throw new AppError('NP-AI-0004', { reason: 'send raw audio body with audio/* content type' });
      }
      // This used to call callProvider directly, which is the one thing the
      // gateway exists to prevent: it skipped the egress classification check,
      // the ai.invocations row, the audit record and the human-decides
      // labelling. Audio cannot be scrubbed — a scrubber works on text — so a
      // citizen's spoken name and address went verbatim to whichever provider
      // was bound, with nothing recording that it had happened. It goes through
      // run() like every other AI call, as an ANONYMOUS actor.
      try {
        const out = await run(
          req,
          { kind: 'ANONYMOUS', id: null, roles: [] },
          req.query.nodeId,
          'voice.transcribe',
          { kind: 'AUDIO', bytes: req.body, mime },
          [],
          // Speech from a member of the public, unscrubbable: it must not reach
          // an external model unless a routing policy says RESTRICTED may.
          'RESTRICTED'
        );
        const t = scrubPersonalData(out.answer);
        return { ok: true, transcript: t.scrubbed, providerCode: out.provider.code, usedAsr: true, suggestion: true };
      } catch {
        // No reachable ASR, or egress refused: say so plainly rather than
        // pretending the audio was understood.
        return {
          ok: true,
          transcript: '',
          usedAsr: false,
          note: 'Audio captured. No live Whisper ASR server reachable — use browser speech recognition or type/edit below.'
        };
      }
    }
  );

  app.post(
    '/api/v1/public/voice/converse',
    {
      config: { access: { kind: 'public' } },
      schema: {
        body: z.object({
          sessionId: z.string().uuid().optional(),
          // Returned once when the session is created. Continuing a session is
          // reading and writing a half-written report, so it needs the secret:
          // a bare uuid travels in logs, proxies and shared links.
          sessionSecret: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),
          nodeId: nodeIdField,
          locale: z.enum(['hi', 'en']).default('hi'),
          workflow: z.enum(['AUTO', 'GRIEVANCE', 'BUSINESS_CASE', 'CRIME_REPORT', 'JUDICIARY_REQUEST', 'HEARING_REQUEST', 'COMMUNITY_POLL', 'GROUND_AUDIT']).default('AUTO'),
          utterance: z.string().trim().min(1).max(3000),
          gps: z.object({
            lat: z.number().min(-90).max(90).optional(),
            lng: z.number().min(-180).max(180).optional(),
            pinCode: z.string().regex(/^[1-9][0-9]{5}$/).optional(),
            addressLine: z.string().max(400).optional()
          }).strict().optional(),
          reset: z.boolean().default(false)
        }).strict()
      }
    },
    async (req, reply) => {
      await moduleRateLimit(pools.ai, 'ai', ipBucket(ipKey, 'pub-voice', req.ip), 120, 3600);
      const b = req.body;
      policy.node(b.nodeId);

      let existing: {
        id: string; workflow: VoiceWorkflow; captured: VoiceCapturedState; turns: { role: 'user' | 'assistant'; text: string }[];
      } | null = null;
      if (b.sessionId && !b.reset) {
        const r = await query<{
          id: string; workflow: VoiceWorkflow; captured: VoiceCapturedState;
          turns: { role: 'user' | 'assistant'; text: string }[]; receipt_hash: Buffer | null;
        }>(
          pools.ai,
          'SELECT id, workflow, captured, turns, receipt_hash FROM ai.voice_sessions WHERE id = $1',
          [b.sessionId]
        );
        const row = r.rows[0];
        // Continuing a session returns its captured state and prior turns, so
        // without this check the session id alone read a stranger's draft
        // report, GPS and address included.
        if (row) {
          if (!b.sessionSecret || !row.receipt_hash || !safeEqual(row.receipt_hash, sha256(b.sessionSecret))) {
            throw new AppError('NP-SEC-0002', {});
          }
          existing = row;
        }
      }

      const resolvedWorkflow: Exclude<VoiceWorkflow, 'AUTO'> =
        b.workflow !== 'AUTO'
          ? b.workflow
          : existing && existing.workflow !== 'AUTO'
            ? existing.workflow
            : detectWorkflow(b.utterance);

      const priorCaptured: VoiceCapturedState = { ...(existing?.captured ?? {}) };
      if (b.gps?.lat !== undefined) priorCaptured.gpsLat = b.gps.lat;
      if (b.gps?.lng !== undefined) priorCaptured.gpsLng = b.gps.lng;
      if (b.gps?.pinCode) priorCaptured.pinCode = b.gps.pinCode;
      if (b.gps?.addressLine) priorCaptured.addressLine = b.gps.addressLine;

      const updatedCaptured = extractSlotsFromSpeech(b.utterance, resolvedWorkflow, priorCaptured);
      const step = buildConversationalStep(resolvedWorkflow, updatedCaptured, b.locale);
      let providerUsed = 'local_rules';

      // Optional SLM/LLM refinement if a real model is bound to voice.conversation and reachable
      const convBinding = await effectiveBinding(b.nodeId, 'voice.conversation');
      if (convBinding?.provider_code) {
        const cp = await provider(convBinding.provider_code);
        if (cp?.enabled && cp.protocol === 'OPENAI_COMPATIBLE') {
          try {
            const scrubbedUtterance = scrubPersonalData(b.utterance).scrubbed;
            const llmRaw = await callProvider(
              cp,
              aiFeature('voice.conversation')!,
              {
                kind: 'TEXT',
                targetLang: b.locale,
                text: JSON.stringify({
                  workflow: resolvedWorkflow,
                  utterance: scrubbedUtterance,
                  capturedFields: Object.keys(updatedCaptured),
                  missingFields: step.missingFields,
                  fallbackQuestion: step.questionToAsk
                })
              },
              { allowedHosts, timeoutMs: Math.min(cfg.AI_TIMEOUT_MS, 5000), maxOutputTokens: 220, env: process.env }
            );
            const parsed = JSON.parse(llmRaw) as { assistantReply?: string; questionToAsk?: string };
            if (parsed.questionToAsk && typeof parsed.questionToAsk === 'string') step.questionToAsk = parsed.questionToAsk.slice(0, 400);
            if (parsed.assistantReply && typeof parsed.assistantReply === 'string') step.assistantReply = parsed.assistantReply.slice(0, 500);
            providerUsed = cp.code;
          } catch { /* fall back gracefully to deterministic conversational guidance */ }
        }
      }

      const scrubbedTurn = scrubPersonalData(b.utterance).scrubbed;
      const nextTurns = [...(existing?.turns ?? []), { role: 'user' as const, text: scrubbedTurn }, { role: 'assistant' as const, text: step.assistantReply }].slice(-24);

      let sessionId = existing?.id;
      // Handed back exactly once, on creation.
      let newSecret: string | undefined;
      if (sessionId) {
        await query(
          pools.ai,
          `UPDATE ai.voice_sessions
              SET node_id = $2, locale = $3, workflow = $4, captured = $5, turns = $6, provider_used = $7, ready_to_submit = $8, updated_at = now()
            WHERE id = $1`,
          [sessionId, b.nodeId, b.locale, resolvedWorkflow, JSON.stringify(updatedCaptured), JSON.stringify(nextTurns), providerUsed, step.readyToSubmit]
        );
      } else {
        newSecret = randomToken();
        const ins = await query<{ id: string }>(
          pools.ai,
          `INSERT INTO ai.voice_sessions (node_id, locale, workflow, captured, turns, provider_used, ready_to_submit, receipt_hash)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
          [b.nodeId, b.locale, resolvedWorkflow, JSON.stringify(updatedCaptured), JSON.stringify(nextTurns), providerUsed, step.readyToSubmit, sha256(newSecret)]
        );
        sessionId = ins.rows[0]!.id;
      }

      void reply.status(existing ? 200 : 201);
      return {
        sessionId,
        ...(newSecret ? { sessionSecret: newSecret } : {}),
        providerUsed,
        turns: nextTurns,
        ...step
      };
    }
  );

  /**
   * Reads back a voice session. This returned a stranger's draft report plus
   * gpsLat, gpsLng and addressLine to anyone with the id, with no auth, no
   * ownership check and no rate limit. The session secret is the ownership
   * check; the rate limit is there so the route cannot be used to grind ids.
   */
  app.get(
    '/api/v1/public/voice/session/:id',
    {
      config: { access: { kind: 'public' } },
      schema: {
        params: z.object({ id: z.string().uuid() }).strict(),
        querystring: z.object({ secret: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict()
      }
    },
    async (req) => {
      await moduleRateLimit(pools.ai, 'ai', ipBucket(ipKey, 'pub-voice-read', req.ip), 120, 3600);
      const r = await query<{
        id: string; node_id: string; locale: 'hi' | 'en'; workflow: VoiceWorkflow;
        captured: VoiceCapturedState; turns: unknown; provider_used: string | null; ready_to_submit: boolean;
        receipt_hash: Buffer | null;
      }>(
        pools.ai,
        'SELECT id, node_id, locale, workflow, captured, turns, provider_used, ready_to_submit, receipt_hash FROM ai.voice_sessions WHERE id = $1',
        [req.params.id]
      );
      const found = r.rows[0];
      if (!found || !found.receipt_hash || !safeEqual(found.receipt_hash, sha256(req.query.secret))) {
        throw new AppError('NP-SEC-0002', {});
      }
      const s = found;
      return {
        sessionId: s.id,
        nodeId: s.node_id,
        locale: s.locale,
        workflow: s.workflow,
        captured: s.captured,
        turns: Array.isArray(s.turns) ? s.turns : [],
        providerUsed: s.provider_used,
        readyToSubmit: s.ready_to_submit
      };
    }
  );

  // ===== Phase 2: AI Guardrail Rules & Classification Routing Registry =====
  app.get(
    '/api/v1/ai/guardrails',
    { config: { access: { kind: 'feature', feature: 'ai.admin', action: 'view', node: () => policy.rootId() } } },
    async () => {
      const r = await query(
        pools.ai,
        `SELECT id, code, name_en AS "nameEn", name_hi AS "nameHi", rule_kind AS "ruleKind",
                severity, target_classification AS "targetClassification",
                pattern_or_config AS "patternOrConfig", enabled, updated_at AS "updatedAt"
           FROM ai.guardrail_rules ORDER BY code`
      );
      return { rules: r.rows };
    }
  );

  app.post(
    '/api/v1/ai/guardrails',
    {
      config: { access: { kind: 'feature', feature: 'ai.admin', action: 'update', node: () => policy.rootId() } },
      schema: {
        body: z.object({
          code: z.string().regex(/^[A-Z0-9_-]{3,80}$/),
          nameEn: z.string().trim().min(3).max(200),
          nameHi: z.string().trim().min(3).max(200),
          ruleKind: z.enum(['PII_REDACTION', 'PROMPT_INJECTION', 'TOXICITY_SAFETY', 'CLASSIFICATION_GATE', 'MINISTRY_SENSITIVITY', 'TOKEN_BUDGET']),
          severity: z.enum(['BLOCK', 'REDACT', 'WARN', 'LOG']),
          targetClassification: z.string().max(40).default('ALL'),
          patternOrConfig: z.record(z.string(), z.unknown()).default({}),
          enabled: z.boolean().default(true)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const id = await withTx(pools.ai, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO ai.guardrail_rules (code, name_en, name_hi, rule_kind, severity, target_classification, pattern_or_config, enabled, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9)
           ON CONFLICT (code) DO UPDATE SET name_en = $2, name_hi = $3, severity = $5, target_classification = $6, pattern_or_config = $7::jsonb, enabled = $8, updated_at = now()
           RETURNING id`,
          [b.code, b.nameEn, b.nameHi, b.ruleKind, b.severity, b.targetClassification, JSON.stringify(b.patternOrConfig), b.enabled, auth.userId]
        );
        await writeAudit(c, 'ai', { action: 'ai.guardrail.saved', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'ai.admin', targetType: 'ai_guardrail', targetId: ins.rows[0]!.id, ip: req.ip, detail: b });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id, code: b.code };
    }
  );

  app.get(
    '/api/v1/ai/routing-policies',
    { config: { access: { kind: 'feature', feature: 'ai.admin', action: 'view', node: () => policy.rootId() } } },
    async () => {
      const r = await query(
        pools.ai,
        `SELECT id, node_id AS "nodeId", data_classification AS "dataClassification", task_kind AS "taskKind",
                primary_provider_code AS "primaryProviderCode", fallback_provider_code AS "fallbackProviderCode",
                preferred_model_class AS "preferredModelClass", max_latency_ms AS "maxLatencyMs",
                max_cost_tier AS "maxCostTier", allow_external_egress AS "allowExternalEgress", active, updated_at AS "updatedAt"
           FROM ai.model_routing_policies ORDER BY data_classification, task_kind`
      );
      return { policies: r.rows };
    }
  );

  app.post(
    '/api/v1/ai/routing-policies',
    {
      config: { access: { kind: 'feature', feature: 'ai.admin', action: 'update', node: () => policy.rootId() } },
      schema: {
        body: z.object({
          nodeId: nodeIdField.nullable().optional(),
          dataClassification: z.enum(['PUBLIC', 'INTERNAL', 'RESTRICTED', 'CONFIDENTIAL']),
          taskKind: z.string().trim().max(40).default('ALL'),
          primaryProviderCode: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/),
          fallbackProviderCode: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/).default('local_rules'),
          preferredModelClass: z.enum(['SLM', 'LLM', 'ASR']).default('SLM'),
          maxLatencyMs: z.number().int().min(200).max(120000).default(5000),
          maxCostTier: z.enum(['ZERO_LOCAL', 'LOW', 'BALANCED', 'HIGH_ACCURACY']).default('LOW'),
          allowExternalEgress: z.boolean().default(false)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const id = await withTx(pools.ai, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO ai.model_routing_policies
             (node_id, data_classification, task_kind, primary_provider_code, fallback_provider_code, preferred_model_class, max_latency_ms, max_cost_tier, allow_external_egress, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
           ON CONFLICT (node_id, data_classification, task_kind) DO UPDATE SET
             primary_provider_code = $4, fallback_provider_code = $5, preferred_model_class = $6,
             max_latency_ms = $7, max_cost_tier = $8, allow_external_egress = $9, updated_by = $10, updated_at = now()
           RETURNING id`,
          [b.nodeId ?? null, b.dataClassification, b.taskKind, b.primaryProviderCode, b.fallbackProviderCode, b.preferredModelClass, b.maxLatencyMs, b.maxCostTier, b.allowExternalEgress, auth.userId]
        );
        await writeAudit(c, 'ai', { action: 'ai.routing_policy.saved', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'ai.admin', targetType: 'ai_routing_policy', targetId: ins.rows[0]!.id, ip: req.ip, detail: b });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );
}
