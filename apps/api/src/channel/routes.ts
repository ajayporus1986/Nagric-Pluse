/**
 * Omnichannel IVR / SMS / WhatsApp / USSD / Kiosk gateway (`channel`, Phase 9).
 *
 *   GET  /api/v1/channel/sessions?nodeId=
 *   POST /api/v1/channel/sessions
 *   GET  /api/v1/channel/sessions/:id/messages
 *   POST /api/v1/channel/sessions/:id/messages
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { scrubPersonalData } from '../intake/scrub.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const uuidParam = z.object({ id: z.string().uuid() }).strict();

const EMERGENCY_TERMS = /\b(112|108|ambulance|fire|flood|gas\s*leak|collapse|emergency|आग|बाढ़|आपात|एम्बुलेंस)\b/i;
const STATUS_TERMS = /\b(status|track|where|स्थिति|ट्रैक|NP-[A-Za-z0-9_]+-\d{6,})\b/i;
const REF_PATTERN = /\b(NP-[A-Za-z0-9_]{1,64}-\d{6,})\b/;

function classifyChannelTurn(text: string): { intent: string; emergency: boolean; refCode: string | null } {
  const refMatch = text.match(REF_PATTERN);
  if (EMERGENCY_TERMS.test(text)) {
    return { intent: 'EMERGENCY_112', emergency: true, refCode: refMatch?.[1] ?? null };
  }
  if (refMatch || STATUS_TERMS.test(text)) {
    return { intent: 'GRIEVANCE_STATUS', emergency: false, refCode: refMatch?.[1] ?? null };
  }
  return { intent: 'INTAKE_ASSIST', emergency: false, refCode: null };
}

export function registerChannelRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  app.get(
    '/api/v1/channel/sessions',
    {
      config: { access: { kind: 'feature', feature: 'channel.sessions', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{
        id: string; channel_kind: string; session_ref: string; node_id: string | null;
        locale: string; state: string; grievance_id: string | null; created_at: string; updated_at: string;
      }>(
        pools.channel,
        `SELECT id, channel_kind, session_ref, node_id, locale, state, grievance_id, created_at, updated_at
           FROM channel.sessions
          WHERE node_id = ANY($1::text[])
          ORDER BY updated_at DESC LIMIT 100`,
        [subtree]
      );
      return {
        sessions: r.rows.map((s) => ({
          id: s.id, channelKind: s.channel_kind, sessionRef: s.session_ref, nodeId: s.node_id,
          locale: s.locale, state: s.state, grievanceId: s.grievance_id, createdAt: s.created_at, updatedAt: s.updated_at
        }))
      };
    }
  );

  app.post(
    '/api/v1/channel/sessions',
    {
      config: { access: { kind: 'feature', feature: 'channel.sessions', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          channelKind: z.enum(['SMS', 'USSD', 'WHATSAPP', 'IVR', 'WEB_KIOSK']),
          sessionRef: z.string().trim().min(3).max(120),
          locale: z.enum(['hi', 'en']).default('hi'),
          initialMessage: z.string().trim().min(1).max(2000).optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      policy.node(b.nodeId);
      const analysis = b.initialMessage ? classifyChannelTurn(b.initialMessage) : { intent: 'SESSION_OPEN', emergency: false, refCode: null };
      const nextState = analysis.emergency ? 'EMERGENCY_TRANSFER' : 'ACTIVE';
      const scrubbed = b.initialMessage ? scrubPersonalData(b.initialMessage).scrubbed : null;

      let matchedGrievanceId: string | null = null;
      let autoReply = b.locale === 'hi' ? 'नागरिक पल्स में स्वागत है। कृपया अपनी समस्या लिखें।' : 'Welcome to Nagrik Pulse. Please share your grievance or reference code.';
      if (analysis.emergency) {
        autoReply = b.locale === 'hi'
          ? 'आपातकालीन संकेत मिला: कृपया तुरंत 112 / 108 पर कॉल करें। सत्र आपात डेस्क को अग्रेषित किया गया है।'
          : 'Emergency detected: call 112 / 108 immediately. Session flagged for emergency transfer.';
      } else if (analysis.refCode) {
        const g = await query<{ id: string; status: string }>(pools.channel, 'SELECT id, status FROM intake.grievances WHERE reference_code = $1', [analysis.refCode]);
        if (g.rows[0]) {
          matchedGrievanceId = g.rows[0].id;
          autoReply = b.locale === 'hi'
            ? `शिकायत ${analysis.refCode} की वर्तमान स्थिति: ${g.rows[0].status}।`
            : `Status for ${analysis.refCode}: ${g.rows[0].status}.`;
        }
      }

      const out = await withTx(pools.channel, async (c) => {
        const up = await c.query<{ id: string; state: string }>(
          `INSERT INTO channel.sessions (channel_kind, session_ref, node_id, locale, state, grievance_id)
           VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (session_ref) DO UPDATE SET state = EXCLUDED.state, locale = EXCLUDED.locale, grievance_id = COALESCE(EXCLUDED.grievance_id, channel.sessions.grievance_id), updated_at = now()
           RETURNING id, state`,
          [b.channelKind, b.sessionRef, b.nodeId, b.locale, nextState, matchedGrievanceId]
        );
        const sid = up.rows[0]!.id;
        if (scrubbed) {
          await c.query(
            'INSERT INTO channel.messages (session_id, direction, body_scrubbed, intent) VALUES ($1,$2,$3,$4)',
            [sid, 'INBOUND', scrubbed, analysis.intent]
          );
          await c.query(
            'INSERT INTO channel.messages (session_id, direction, body_scrubbed, intent) VALUES ($1,$2,$3,$4)',
            [sid, 'OUTBOUND', autoReply, analysis.intent]
          );
        }
        await writeAudit(c, 'channel', {
          action: 'channel.session_open', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'channel.sessions',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'channel_session', targetId: sid,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { channelKind: b.channelKind, state: up.rows[0]!.state, intent: analysis.intent }
        });
        return { id: sid, state: up.rows[0]!.state, autoReply };
      });
      if (analysis.emergency && scrubbed) {
        const emCat = /\b(fire|आग)\b/i.test(scrubbed)
          ? 'FIRE'
          : /\b(108|ambulance|medical|चिकित्सा)\b/i.test(scrubbed)
            ? 'MEDICAL'
            : /\b(100|police|पुलिस)\b/i.test(scrubbed)
              ? 'POLICE'
              : /\b(flood|earthquake|disaster|आपदा)\b/i.test(scrubbed)
                ? 'DISASTER'
                : 'SAFETY';
        await query(
          pools.emergency,
          `INSERT INTO emergency.events (grievance_id, node_id, category, dispatched_to, location_consent, summary_scrubbed, response_ms)
           VALUES ($1,$2,$3,'112',false,$4,1)`,
          [matchedGrievanceId, b.nodeId, emCat, scrubbed.slice(0, 1500)]
        );
      }
      return reply.code(201).send(out);
    }
  );

  app.get(
    '/api/v1/channel/sessions/:id/messages',
    {
      config: { access: { kind: 'feature', feature: 'channel.sessions', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { params: uuidParam, querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const s = await query<{ id: string; channel_kind: string; session_ref: string; node_id: string | null; state: string; locale: string; grievance_id: string | null }>(
        pools.channel,
        'SELECT id, channel_kind, session_ref, node_id, state, locale, grievance_id FROM channel.sessions WHERE id = $1',
        [req.params.id]
      );
      if (!s.rows[0]) throw new AppError('NP-CHAN-0001', { id: req.params.id });
      if (!s.rows[0].node_id || !policy.subtree(req.query.nodeId, 5000).includes(s.rows[0].node_id)) {
        throw new AppError('NP-POL-0001', { sessionId: req.params.id });
      }
      const msgs = await query<{ id: string; direction: string; body_scrubbed: string; intent: string | null; created_at: string }>(
        pools.channel,
        'SELECT id, direction, body_scrubbed, intent, created_at FROM channel.messages WHERE session_id = $1 ORDER BY created_at ASC LIMIT 200',
        [req.params.id]
      );
      return {
        session: {
          id: s.rows[0].id, channelKind: s.rows[0].channel_kind, sessionRef: s.rows[0].session_ref,
          state: s.rows[0].state, locale: s.rows[0].locale, grievanceId: s.rows[0].grievance_id
        },
        messages: msgs.rows.map((m) => ({
          id: m.id, direction: m.direction, bodyScrubbed: m.body_scrubbed, intent: m.intent, createdAt: m.created_at
        }))
      };
    }
  );

  app.post(
    '/api/v1/channel/sessions/:id/messages',
    {
      config: { access: { kind: 'feature', feature: 'channel.sessions', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        params: uuidParam,
        body: z.object({
          nodeId: nodeIdField,
          direction: z.enum(['INBOUND', 'OUTBOUND']).default('INBOUND'),
          body: z.string().trim().min(1).max(2000),
          stateOverride: z.enum(['ACTIVE', 'HANDED_OFF', 'EMERGENCY_TRANSFER', 'CLOSED']).optional(),
          grievanceId: z.string().uuid().optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const cur = await query<{ id: string; node_id: string | null; state: string; locale: string }>(
        pools.channel,
        'SELECT id, node_id, state, locale FROM channel.sessions WHERE id = $1',
        [req.params.id]
      );
      if (!cur.rows[0]) throw new AppError('NP-CHAN-0001', { id: req.params.id });
      if (!cur.rows[0].node_id || !policy.subtree(b.nodeId, 5000).includes(cur.rows[0].node_id)) {
        throw new AppError('NP-POL-0001', { sessionId: req.params.id });
      }
      if (cur.rows[0].state === 'CLOSED') throw new AppError('NP-CHAN-0001', { state: cur.rows[0].state });
      const scrubbed = scrubPersonalData(b.body).scrubbed;
      const analysis = classifyChannelTurn(scrubbed);
      const nextState = b.stateOverride ?? (analysis.emergency ? 'EMERGENCY_TRANSFER' : cur.rows[0].state);

      const out = await withTx(pools.channel, async (c) => {
        const msg = await c.query<{ id: string; created_at: string }>(
          'INSERT INTO channel.messages (session_id, direction, body_scrubbed, intent) VALUES ($1,$2,$3,$4) RETURNING id, created_at',
          [req.params.id, b.direction, scrubbed, analysis.intent]
        );
        await c.query(
          'UPDATE channel.sessions SET state = $2, grievance_id = COALESCE($3, grievance_id), updated_at = now() WHERE id = $1',
          [req.params.id, nextState, b.grievanceId ?? null]
        );
        await writeAudit(c, 'channel', {
          action: 'channel.message_append', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'channel.sessions',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'channel_session', targetId: req.params.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { direction: b.direction, nextState, intent: analysis.intent }
        });
        return { messageId: msg.rows[0]!.id, createdAt: msg.rows[0]!.created_at, state: nextState, intent: analysis.intent, bodyScrubbed: scrubbed };
      });
      return reply.code(201).send(out);
    }
  );
}
