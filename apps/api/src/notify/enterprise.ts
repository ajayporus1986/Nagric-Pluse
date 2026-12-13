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
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import { resolveActor } from '../http/actor.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { safeFetch } from '../security/outbound.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const uuidParam = z.object({ id: z.string().uuid() }).strict();
const CHANNELS = ['SMS', 'WHATSAPP', 'EMAIL', 'ARATTAI', 'IN_APP', 'PUSH', 'WEBHOOK'] as const;

export function registerNotifyEnterpriseRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, cfg } = deps;
  // notify.providers.endpoint_url is operator-supplied data, so the "test this
  // provider" button was a server-side request forgery primitive for anyone
  // holding notify admin: point a provider at an internal address, press test,
  // read the status and timing back. Destinations now go through the shared
  // egress guard. INTEG_ALLOWED_HOSTS is the one outbound allowlist this pod
  // configures for third-party gateways.
  const notifyHosts = cfg.INTEG_ALLOWED_HOSTS.split(',').map((h) => h.trim()).filter(Boolean);
  const permissive = cfg.NODE_ENV !== 'production';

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

  /** Notification delivery metrics + provider status across SMS/WhatsApp/Email/Arattai/In-App/Push. */
  app.get(
    '/api/v1/notify/analytics',
    {
      config: { access: { kind: 'feature', feature: 'notify.deliveries', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const [outboxStats, inAppStats, providers] = await Promise.all([
        query<{ status: string; n: string }>(pools.notify, 'SELECT status, COUNT(*)::text AS n FROM notify.outbox GROUP BY status'),
        query<{ category: string; total: string; unread: string }>(
          pools.notify,
          `SELECT category, COUNT(*)::text AS total, COUNT(*) FILTER (WHERE read_at IS NULL)::text AS unread
             FROM notify.in_app_messages WHERE node_id = ANY($1::text[]) GROUP BY category`,
          [subtree]
        ),
        query(pools.notify, `SELECT code, channel, provider_name AS "providerName", enabled, config_status AS "configStatus", last_test_at AS "lastTestAt", last_test_ok AS "lastTestOk", last_test_detail AS "lastTestDetail" FROM notify.providers ORDER BY channel`)
      ]);
      return {
        nodeId: req.query.nodeId,
        smsOutboxByStatus: outboxStats.rows.map((r) => ({ status: r.status, count: Number(r.n) })),
        inAppByCategory: inAppStats.rows.map((r) => ({ category: r.category, total: Number(r.total), unread: Number(r.unread) })),
        providers: providers.rows
      };
    }
  );

  /** Lists configured notification channel providers (secrets never returned in plain text). */
  app.get(
    '/api/v1/notify/providers',
    { config: { access: { kind: 'feature', feature: 'notify.deliveries', action: 'view', node: () => policy.rootId() } } },
    async () => {
      const r = await query<Record<string, unknown>>(
        pools.notify,
        `SELECT code, channel, provider_name AS "providerName", endpoint_url AS "endpointUrl",
                secret_env_var AS "secretEnvVar", secret_vault_ref AS "secretVaultRef",
                sender_id AS "senderId", dlt_entity_id AS "dltEntityId",
                rate_limit_per_min AS "rateLimitPerMin", retry_max AS "retryMax",
                enabled, config_status AS "configStatus", last_test_at AS "lastTestAt",
                last_test_ok AS "lastTestOk", last_test_detail AS "lastTestDetail", updated_at AS "updatedAt"
           FROM notify.providers ORDER BY channel, code`
      );
      return {
        providers: r.rows.map((p) => ({
          ...p,
          secretConfigured: p.channel === 'IN_APP' ? true : Boolean(p.secretEnvVar && process.env[String(p.secretEnvVar)])
        }))
      };
    }
  );

  /** Configures a multichannel notification provider cleanly using secret env/vault references. */
  app.put(
    '/api/v1/notify/providers/:code',
    {
      config: { access: { kind: 'feature', feature: 'platform.modules', action: 'update', node: () => policy.rootId() } },
      schema: {
        params: z.object({ code: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/) }).strict(),
        body: z.object({
          providerName: z.string().trim().min(2).max(200).optional(),
          endpointUrl: z.string().trim().max(500).nullable().optional(),
          secretEnvVar: z.string().regex(/^[A-Z0-9_]{3,60}$/).nullable().optional(),
          secretVaultRef: z.string().trim().max(200).nullable().optional(),
          senderId: z.string().trim().max(80).nullable().optional(),
          dltEntityId: z.string().trim().max(80).nullable().optional(),
          rateLimitPerMin: z.number().int().min(1).max(10000).optional(),
          retryMax: z.number().int().min(0).max(10).optional(),
          enabled: z.boolean().optional()
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      await withTx(pools.notify, async (c) => {
        const cur = await c.query<{ channel: string; endpoint_url: string | null; secret_env_var: string | null }>(
          'SELECT channel, endpoint_url, secret_env_var FROM notify.providers WHERE code = $1 FOR UPDATE',
          [req.params.code]
        );
        if (!cur.rows[0]) throw new AppError('NP-NOTIFY-0001', { code: req.params.code });
        const nextUrl = b.endpointUrl !== undefined ? b.endpointUrl : cur.rows[0].endpoint_url;
        const nextEnv = b.secretEnvVar !== undefined ? b.secretEnvVar : cur.rows[0].secret_env_var;
        const nextStatus = cur.rows[0].channel === 'IN_APP'
          ? 'HEALTHY'
          : b.enabled === false
            ? 'DISABLED'
            : (!nextUrl || !(nextEnv && process.env[nextEnv]))
              ? (cur.rows[0].channel === 'ARATTAI' ? 'AWAITING_EXTERNAL_INTEGRATION' : 'NOT_CONFIGURED')
              : 'NOT_CONFIGURED';
        await c.query(
          `UPDATE notify.providers
              SET provider_name = COALESCE($2, provider_name),
                  endpoint_url = CASE WHEN $3 THEN $4 ELSE endpoint_url END,
                  secret_env_var = CASE WHEN $5 THEN $6 ELSE secret_env_var END,
                  secret_vault_ref = COALESCE($7, secret_vault_ref),
                  sender_id = COALESCE($8, sender_id),
                  dlt_entity_id = COALESCE($9, dlt_entity_id),
                  rate_limit_per_min = COALESCE($10, rate_limit_per_min),
                  retry_max = COALESCE($11, retry_max),
                  enabled = COALESCE($12, enabled),
                  config_status = $13,
                  updated_by = $14,
                  updated_at = now()
            WHERE code = $1`,
          [
            req.params.code, b.providerName ?? null,
            b.endpointUrl !== undefined, b.endpointUrl ?? null,
            b.secretEnvVar !== undefined, b.secretEnvVar ?? null,
            b.secretVaultRef ?? null, b.senderId ?? null, b.dltEntityId ?? null,
            b.rateLimitPerMin ?? null, b.retryMax ?? null, b.enabled ?? null, nextStatus, auth.userId
          ]
        );
        await writeAudit(c, 'notify', {
          action: 'notify.provider.updated', actorId: auth.userId, actorRoles: rolesOf(req),
          featureCode: 'notify.deliveries', targetType: 'notify_provider', targetId: req.params.code, ip: req.ip, detail: b
        });
      });
      return { ok: true, code: req.params.code };
    }
  );

  /** Verifies real provider connectivity & performs optional real test dispatch without faking unconfigured gateways. */
  app.post(
    '/api/v1/notify/providers/:code/test-connection',
    {
      config: { access: { kind: 'feature', feature: 'notify.deliveries', action: 'view', node: () => policy.rootId() } },
      schema: {
        params: z.object({ code: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/) }).strict(),
        body: z.object({ sendTestNotification: z.boolean().default(false) }).strict().optional()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const r = await query<{ channel: string; endpoint_url: string | null; secret_env_var: string | null; enabled: boolean }>(
        pools.notify,
        'SELECT channel, endpoint_url, secret_env_var, enabled FROM notify.providers WHERE code = $1',
        [req.params.code]
      );
      const p = r.rows[0];
      if (!p) throw new AppError('NP-NOTIFY-0001', { code: req.params.code });

      if (p.channel === 'IN_APP') {
        if (req.body?.sendTestNotification) {
          await query(
            pools.notify,
            `INSERT INTO notify.in_app_messages (recipient_kind, recipient_id, node_id, category, title_en, title_hi, body_en, body_hi, priority)
             VALUES ('STAFF',$1,$2,'TEST','In-App Provider Health Test OK','इन-ऐप प्रदाता परीक्षण सफल','Verified in-app notification delivery path','इन-ऐप सूचना वितरण पथ सत्यापित हुआ','NORMAL')`,
            [auth.userId, policy.rootId()]
          );
        }
        await query(pools.notify, `UPDATE notify.providers SET config_status = 'HEALTHY', last_test_at = now(), last_test_ok = true, last_test_detail = 'Internal channel operational' WHERE code = $1`, [req.params.code]);
        return { code: req.params.code, ok: true, configStatus: 'HEALTHY', detail: 'Internal IN_APP store verified operational.' };
      }

      const hasSecret = Boolean(p.secret_env_var && process.env[p.secret_env_var]);
      if (!p.endpoint_url || !hasSecret || !p.endpoint_url.startsWith('https://')) {
        const honestStatus = p.channel === 'ARATTAI' ? 'AWAITING_EXTERNAL_INTEGRATION' : 'NOT_CONFIGURED';
        const detail = `${p.channel} provider cannot test live delivery: ${!p.endpoint_url ? 'HTTPS endpoint URL not configured' : 'gateway API secret env not set in container'}.`;
        await query(pools.notify, `UPDATE notify.providers SET config_status = $2, last_test_at = now(), last_test_ok = false, last_test_detail = $3 WHERE code = $1`, [req.params.code, honestStatus, detail]);
        return { code: req.params.code, ok: false, configStatus: honestStatus, detail };
      }

      try {
        const res = await safeFetch(p.endpoint_url, { method: 'HEAD' }, { allowedHosts: notifyHosts, timeoutMs: 4000, permissive, purpose: 'notify-provider-test' });
        const ok = res.status < 500;
        const st = ok ? 'HEALTHY' : 'TESTED_FAILED';
        const det = `HTTP ${res.status} received from ${new URL(p.endpoint_url).host}`;
        await query(pools.notify, `UPDATE notify.providers SET config_status = $2, last_test_at = now(), last_test_ok = $3, last_test_detail = $4 WHERE code = $1`, [req.params.code, st, ok, det]);
        return { code: req.params.code, ok, configStatus: st, detail: det };
      } catch (e) {
        const det = e instanceof Error ? e.message : 'External gateway unreachable';
        await query(pools.notify, `UPDATE notify.providers SET config_status = 'TESTED_FAILED', last_test_at = now(), last_test_ok = false, last_test_detail = $2 WHERE code = $1`, [req.params.code, det]);
        return { code: req.params.code, ok: false, configStatus: 'TESTED_FAILED', detail: det };
      }
    }
  );
}
