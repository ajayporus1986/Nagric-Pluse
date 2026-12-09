/**
 * Emergency fast lane (`emergency`, Phase 8, invariant).
 *
 *   POST /api/v1/emergency/dispatch         invariant 112/108 fast dispatch with optional consented location
 *   GET  /api/v1/emergency/events?nodeId=   control-room queue
 *   PATCH /api/v1/emergency/events/:id      update response latency / status / outcome
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import { moduleRateLimit } from '../db/module-rate-limit.js';
import { scrubPersonalData } from '../intake/scrub.js';
import type { App, AppDeps } from '../http/app.js';
import { ipBucket, ipPseudonymKey } from '../security/pseudonym.js';
import { authOf, rolesOf } from '../http/app.js';

const uuidParam = z.object({ id: z.string().uuid() }).strict();
const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);

export function registerEmergencyRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;
  // A rate-limit bucket keyed on an unkeyed hash of the client IP, stored with a
  // window_start in the same schema as the records themselves, is a reversible
  // log of who was here and when: the whole IPv4 space hashes in minutes. The
  // keyed pseudonym in security/pseudonym.ts is what crypto.ts and
  // iam/rate-limit.ts already mandate for any low-entropy identifier.
  const ipKey = ipPseudonymKey(deps.ring);


  app.post(
    '/api/v1/emergency/dispatch',
    {
      config: { access: { kind: 'public' } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          grievanceId: z.string().uuid().optional(),
          category: z.enum(['MEDICAL', 'FIRE', 'POLICE', 'DISASTER', 'SAFETY']),
          dispatchedTo: z.enum(['112', '108', '100', '101', '1098', 'LOCAL_CR']).default('112'),
          locationConsent: z.boolean().default(false),
          lat: z.number().min(-90).max(90).optional(),
          lng: z.number().min(-180).max(180).optional(),
          summary: z.string().trim().min(3).max(1000)
        }).strict()
      }
    },
    async (req, reply) => {
      await moduleRateLimit(pools.emergency, 'emergency', ipBucket(ipKey, 'emerg', req.ip), 60, 60);
      const b = req.body;
      policy.node(b.nodeId);
      const t0 = Date.now();
      const lat = b.locationConsent ? (b.lat ?? null) : null;
      const lng = b.locationConsent ? (b.lng ?? null) : null;

      const out = await withTx(pools.emergency, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO emergency.events
             (grievance_id, node_id, category, dispatched_to, location_consent, lat, lng, summary_scrubbed, response_ms)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
          [b.grievanceId ?? null, b.nodeId, b.category, b.dispatchedTo, b.locationConsent, lat, lng, scrubPersonalData(b.summary).scrubbed, Math.max(1, Date.now() - t0)]
        );
        await writeAudit(c, 'emergency', {
          action: 'emergency.dispatched', actorId: null,
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'emergency_event', targetId: ins.rows[0]!.id,
          ip: null, detail: { category: b.category, dispatchedTo: b.dispatchedTo, locationConsent: b.locationConsent }
        });
        return { id: ins.rows[0]!.id, status: 'DISPATCHED', dispatchedTo: b.dispatchedTo };
      });
      void reply.status(201);
      return out;
    }
  );

  app.get(
    '/api/v1/emergency/events',
    {
      config: { access: { kind: 'feature', feature: 'emergency.events', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{
        id: string; grievance_id: string | null; node_id: string; category: string; dispatched_to: string;
        location_consent: boolean; lat: string | null; lng: string | null; summary_scrubbed: string;
        response_ms: number | null; status: string; outcome: string | null; created_at: string;
      }>(
        pools.emergency,
        `SELECT id, grievance_id, node_id, category, dispatched_to, location_consent, lat::text, lng::text,
                summary_scrubbed, response_ms, status, outcome, created_at
           FROM emergency.events WHERE node_id = ANY($1::text[]) ORDER BY created_at DESC LIMIT 200`,
        [subtree]
      );
      return {
        events: r.rows.map((e) => ({
          id: e.id, grievanceId: e.grievance_id, nodeId: e.node_id, category: e.category, dispatchedTo: e.dispatched_to,
          locationConsent: e.location_consent, lat: e.lat === null ? null : Number(e.lat), lng: e.lng === null ? null : Number(e.lng),
          summary: e.summary_scrubbed, responseMs: e.response_ms, status: e.status, outcome: e.outcome, createdAt: e.created_at
        }))
      };
    }
  );

  app.patch(
    '/api/v1/emergency/events/:id',
    {
      config: {
        access: {
          kind: 'feature', feature: 'emergency.events', action: 'update',
          node: async (req) => {
            const r = await query<{ node_id: string }>(pools.emergency, 'SELECT node_id FROM emergency.events WHERE id = $1', [(req.params as { id: string }).id]);
            if (!r.rows[0]) throw new AppError('NP-EMERG-0001', { id: (req.params as { id: string }).id });
            return r.rows[0].node_id;
          }
        }
      },
      schema: {
        params: uuidParam,
        body: z.object({
          status: z.enum(['ACKNOWLEDGED', 'RESPONDED', 'CLOSED']),
          responseMs: z.number().int().min(1).optional(),
          outcome: z.string().trim().max(1000).optional()
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      await withTx(pools.emergency, async (c) => {
        const cur = await c.query<{ node_id: string; status: string }>('SELECT node_id, status FROM emergency.events WHERE id = $1 FOR UPDATE', [req.params.id]);
        if (!cur.rows[0]) throw new AppError('NP-EMERG-0001', { id: req.params.id });
        if (cur.rows[0].status === 'CLOSED') throw new AppError('NP-EMERG-0001', { id: req.params.id, status: cur.rows[0].status });
        await c.query(
          `UPDATE emergency.events
              SET status = $2,
                  response_ms = coalesce($3, CASE WHEN $2 IN ('RESPONDED','CLOSED') AND responded_at IS NULL THEN GREATEST(1, EXTRACT(EPOCH FROM (now() - created_at)) * 1000)::int ELSE response_ms END),
                  outcome = coalesce($4, outcome),
                  responded_at = CASE WHEN $2 IN ('RESPONDED','CLOSED') AND responded_at IS NULL THEN now() ELSE responded_at END
            WHERE id = $1`,
          [req.params.id, req.body.status, req.body.responseMs ?? null, req.body.outcome ?? null]
        );
        await writeAudit(c, 'emergency', {
          action: 'emergency.updated', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'emergency.events',
          scopePath: policy.pathOf(cur.rows[0].node_id).join('.'), targetType: 'emergency_event', targetId: req.params.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { status: req.body.status }
        });
      });
      return { ok: true };
    }
  );
}
