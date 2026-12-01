/**
 * Notifications (spec F09).
 *
 *   GET /notify/preferences     the signed-in citizen's SMS settings
 *   PUT /notify/preferences     turn SMS off/on, or ask for every update (lifts the one-per-day cap)
 *   GET /notify/outbox?nodeId=  operator view of messages about complaints in an area: status, template,
 *                               attempts and reason only, never phone numbers or message text
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { resolveActor } from '../http/actor.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);

export function registerNotifyRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  async function citizenOf(req: Parameters<typeof resolveActor>[0]) {
    const a = await resolveActor(req, deps);
    if (a.kind !== 'CITIZEN') throw new AppError('NP-CIT-0008', {});
    return a.citizen;
  }

  app.get('/api/v1/notify/preferences', { config: { access: { kind: 'public' } } }, async (req) => {
    const c = await citizenOf(req);
    const r = await query<{ sms_enabled: boolean; every_update: boolean }>(pools.notify, 'SELECT sms_enabled, every_update FROM notify.preferences WHERE citizen_id = $1', [c.citizenId]);
    return { smsEnabled: r.rows[0]?.sms_enabled ?? true, everyUpdate: r.rows[0]?.every_update ?? false };
  });

  app.put(
    '/api/v1/notify/preferences',
    { config: { access: { kind: 'public' } }, schema: { body: z.object({ smsEnabled: z.boolean(), everyUpdate: z.boolean() }).strict() } },
    async (req) => {
      const c = await citizenOf(req);
      await withTx(pools.notify, async (t) => {
        await t.query(
          `INSERT INTO notify.preferences (citizen_id, sms_enabled, every_update) VALUES ($1,$2,$3)
           ON CONFLICT (citizen_id) DO UPDATE SET sms_enabled = $2, every_update = $3, updated_at = now()`,
          [c.citizenId, req.body.smsEnabled, req.body.everyUpdate]
        );
        await writeAudit(t, 'notify', { action: 'notify.preferences.updated', actorId: c.citizenId, targetType: 'citizen', targetId: c.citizenId, ip: req.ip, detail: req.body });
      });
      return req.body;
    }
  );

  app.get(
    '/api/v1/notify/outbox',
    {
      config: { access: { kind: 'feature', feature: 'notify.deliveries', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField, status: z.enum(['QUEUED', 'SENT', 'FAILED', 'SUPPRESSED']).optional() }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const { rows } = await query<{ id: string; template_code: string; status: string; reason: string | null; attempts: number; created_at: string; sent_at: string | null; not_before: string; reference_code: string }>(
        pools.notify,
        `SELECT o.id, o.template_code, o.status, o.reason, o.attempts, o.created_at, o.sent_at, o.not_before, g.reference_code
           FROM notify.outbox o JOIN intake.grievances g ON g.id = o.grievance_id
          WHERE g.node_id = ANY($1::text[]) AND ($2::text IS NULL OR o.status = $2)
          ORDER BY o.id DESC LIMIT 500`,
        [subtree, req.query.status ?? null]
      );
      return {
        messages: rows.map((r) => ({
          id: r.id, referenceCode: r.reference_code, template: r.template_code, status: r.status, reason: r.reason, attempts: r.attempts,
          createdAt: r.created_at, sentAt: r.sent_at, notBefore: r.not_before
        }))
      };
    }
  );
}
