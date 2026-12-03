/**
 * Centralised Multi-Channel Notification Engine Extensions (`notify` schema).
 *
 * Expands `notify` beyond SMS-only citizen updates to provide:
 *   - Multi-channel Templates (`SMS`, `EMAIL`, `IN_APP`, `PUSH`, `WEBHOOK`)
 *   - Role / Jurisdiction / Department Routing Rules (`notify.rules`)
 *   - Staff Console & Citizen Portal In-App Notification Bell (`notify.in_app_messages`)
 *   - Unified Dispatch & Delivery Analytics (`GET /api/v1/notify/analytics`)
 */
import { z } from 'zod';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import { resolveActor } from '../http/actor.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const uuidParam = z.object({ id: z.string().uuid() }).strict();
const CHANNELS = ['SMS', 'EMAIL', 'IN_APP', 'PUSH', 'WEBHOOK'] as const;

export function registerNotifyEnterpriseRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  /** Lists approved/draft notification templates across all channels. */
  app.get(
    '/api/v1/notify/templates',
    { config: { access: { kind: 'feature', feature: 'notify.deliveries', action: 'view', node: () => policy.rootId() } } },
    async () => {
      const r = await query(
        pools.notify,
        'SELECT code, locale, channel, body, dlt_template_id AS "dltTemplateId", approved FROM notify.templates ORDER BY code, channel, locale'
      );
      return { templates: r.rows };
    }
  );

  /** Creates or updates a multi-channel notification template. */
  app.post(
    '/api/v1/notify/templates',
    {
      config: { access: { kind: 'feature', feature: 'platform.modules', action: 'update', node: () => policy.rootId() } },
      schema: {
        body: z.object({
          code: z.string().regex(/^[A-Z][A-Z0-9_]{2,60}$/),
          locale: z.enum(['hi', 'en']),
          channel: z.enum(CHANNELS),
          body: z.string().trim().min(3).max(480),
          dltTemplateId: z.string().max(80).optional(),
          approved: z.boolean().default(true)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      await withTx(pools.notify, async (c) => {
        await c.query(
          `INSERT INTO notify.templates (code, locale, channel, body, dlt_template_id, approved)
           VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (code, locale, channel) DO UPDATE SET body = $4, dlt_template_id = $5, approved = $6`,
          [b.code, b.locale, b.channel, b.body, b.dltTemplateId ?? null, b.approved]
        );
        await writeAudit(c, 'notify', {
          action: 'notify.template.saved', actorId: auth.userId, actorRoles: rolesOf(req),
          featureCode: 'notify.deliveries', targetType: 'notify_template', targetId: b.code, ip: req.ip, detail: b
        });
      });
      void reply.status(201);
      return { ok: true, code: b.code };
    }
  );

  /** Lists and creates event-triggered notification routing rules per jurisdiction/role/channel. */
  app.get(
    '/api/v1/notify/rules',
    {
      config: { access: { kind: 'feature', feature: 'notify.deliveries', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: { querystring: z.object({ nodeId: nodeIdField.optional() }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId ?? policy.rootId(), 5000);
      const r = await query(
        pools.notify,
        `SELECT id, node_id AS "nodeId", event_type AS "eventType", channel, template_code AS "templateCode",
                target_role AS "targetRole", entity_id AS "entityId", active, created_at AS "createdAt"
           FROM notify.rules WHERE node_id = ANY($1::text[]) ORDER BY created_at DESC LIMIT 100`,
        [subtree]
      );
      return { rules: r.rows };
    }
  );

  app.post(
    '/api/v1/notify/rules',
    {
      config: { access: { kind: 'feature', feature: 'platform.modules', action: 'update', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          eventType: z.string().trim().min(2).max(80),
          channel: z.enum(CHANNELS),
          templateCode: z.string().regex(/^[A-Z][A-Z0-9_]{2,60}$/),
          targetRole: z.string().max(60).optional(),
          entityId: z.string().uuid().optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const id = await withTx(pools.notify, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO notify.rules (node_id, event_type, channel, template_code, target_role, entity_id, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
          [b.nodeId, b.eventType, b.channel, b.templateCode, b.targetRole ?? null, b.entityId ?? null, auth.userId]
        );
        await writeAudit(c, 'notify', {
          action: 'notify.rule.created', actorId: auth.userId, actorRoles: rolesOf(req),
          featureCode: 'notify.deliveries', scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'notify_rule', targetId: ins.rows[0]!.id, ip: req.ip, detail: b
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  /** Lists in-app notifications for the authenticated Staff user OR signed-in Citizen. */
  app.get('/api/v1/notify/in-app', { config: { access: { kind: 'public' } } }, async (req) => {
    const actor = await resolveActor(req, deps);
    if (actor.kind === 'NONE') return { notifications: [], unreadCount: 0 };
    const recipKind = actor.kind === 'STAFF' ? 'STAFF' : 'CITIZEN';
    const recipId = actor.kind === 'STAFF' ? actor.auth.userId : actor.citizen.citizenId;
    const r = await query(
      pools.notify,
      `SELECT id, node_id AS "nodeId", category, title_en AS "titleEn", title_hi AS "titleHi",
              body_en AS "bodyEn", body_hi AS "bodyHi", link_hash AS "linkHash", priority,
              read_at AS "readAt", created_at AS "createdAt"
         FROM notify.in_app_messages
        WHERE recipient_kind = $1 AND recipient_id = $2
        ORDER BY created_at DESC LIMIT 50`,
      [recipKind, recipId]
    );
    const unreadCount = r.rows.filter((x) => !(x as { readAt: string | null }).readAt).length;
    return { notifications: r.rows, unreadCount };
  });

  app.post(
    '/api/v1/notify/in-app/:id/read',
    { config: { access: { kind: 'public' } }, schema: { params: uuidParam } },
    async (req) => {
      const actor = await resolveActor(req, deps);
      if (actor.kind === 'NONE') return { ok: false };
      const recipKind = actor.kind === 'STAFF' ? 'STAFF' : 'CITIZEN';
      const recipId = actor.kind === 'STAFF' ? actor.auth.userId : actor.citizen.citizenId;
      await query(
        pools.notify,
        'UPDATE notify.in_app_messages SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND recipient_kind = $2 AND recipient_id = $3',
        [req.params.id, recipKind, recipId]
      );
      return { ok: true };
    }
  );

  /** Dispatches an administrative in-app alert to a staff user or citizen with full audit logging. */
  app.post(
    '/api/v1/notify/in-app/send',
    {
      config: { access: { kind: 'feature', feature: 'notify.deliveries', action: 'view', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          recipientKind: z.enum(['STAFF', 'CITIZEN']).default('STAFF'),
          recipientId: z.string().uuid(),
          nodeId: nodeIdField,
          category: z.string().trim().min(2).max(40).default('ALERT'),
          titleEn: z.string().trim().min(2).max(160),
          titleHi: z.string().trim().min(2).max(160),
          bodyEn: z.string().trim().min(2).max(500),
          bodyHi: z.string().trim().min(2).max(500),
          linkHash: z.string().max(120).optional(),
          priority: z.enum(['NORMAL', 'HIGH', 'EMERGENCY']).default('NORMAL')
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const id = await withTx(pools.notify, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO notify.in_app_messages (recipient_kind, recipient_id, node_id, category, title_en, title_hi, body_en, body_hi, link_hash, priority)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
          [b.recipientKind, b.recipientId, b.nodeId, b.category, b.titleEn, b.titleHi, b.bodyEn, b.bodyHi, b.linkHash ?? null, b.priority]
        );
        await writeAudit(c, 'notify', {
          action: 'notify.in_app.sent', actorId: auth.userId, actorRoles: rolesOf(req),
          featureCode: 'notify.deliveries', scopePath: policy.pathOf(b.nodeId).join('.'),
          targetType: 'in_app_message', targetId: ins.rows[0]!.id, ip: req.ip, detail: { category: b.category, priority: b.priority }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  /** Notification delivery metrics across SMS outbox & in-app alerts. */
  app.get(
    '/api/v1/notify/analytics',
    {
      config: { access: { kind: 'feature', feature: 'notify.deliveries', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const [outboxStats, inAppStats] = await Promise.all([
        query<{ status: string; n: string }>(pools.notify, 'SELECT status, COUNT(*)::text AS n FROM notify.outbox GROUP BY status'),
        query<{ category: string; total: string; unread: string }>(
          pools.notify,
          `SELECT category, COUNT(*)::text AS total, COUNT(*) FILTER (WHERE read_at IS NULL)::text AS unread
             FROM notify.in_app_messages WHERE node_id = ANY($1::text[]) GROUP BY category`,
          [subtree]
        )
      ]);
      return {
        nodeId: req.query.nodeId,
        smsOutboxByStatus: outboxStats.rows.map((r) => ({ status: r.status, count: Number(r.n) })),
        inAppByCategory: inAppStats.rows.map((r) => ({ category: r.category, total: Number(r.total), unread: Number(r.unread) }))
      };
    }
  );
}
