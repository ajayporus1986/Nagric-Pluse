/**
 * Statutory appeals, orders and the penalty / compensation register
 * (Phase 5, spec F11).
 *
 *   PUT  /appeal/rules/:serviceId      load a service's appeal windows and deadlines from the Act (DM / department head)
 *   GET  /appeal/rules/:serviceId      the loaded rule (public: people have a right to know it)
 *   POST /appeals                      the filer appeals: level 1, or level 2 after level 1
 *   GET  /appeals?nodeId=&status=      appellate queue for an area
 *   GET  /appeals/:id                  one appeal (its filer, or staff with view rights)
 *   POST /appeals/:id/hearings         schedule a hearing
 *   POST /appeals/:id/order            record the order, once, with any penalty / compensation entries exactly as ordered
 *   GET  /public/penalty-register?nodeId=  public register of orders by post (never by personal name)
 *
 * Eligibility, windows and deadlines come only from appeal.service_rules. The
 * platform never computes an amount, never deducts pay, never decides.
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { rolesOf } from '../http/app.js';
import { resolveActor, staffMay } from '../http/actor.js';

const uuidParam = z.object({ id: z.string().uuid() }).strict();
const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const DAY = 86_400_000;

type Rule = { first_appeal_window_days: number; first_appeal_decision_days: number; second_appeal_window_days: number; second_appeal_decision_days: number; source_reference: string };
type AppealRow = {
  id: string; grievance_id: string; level: number; citizen_id: string; service_id: string; grounds: string; status: string; routed_post_id: string | null;
  routed_user_id: string | null; routed_node_id: string; post_vacant: boolean; decision_due_at: string; created_at: string; decided_at: string | null;
};

export function registerAppealRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  async function serviceNode(serviceId: string): Promise<string> {
    const r = await query<{ node_id: string }>(pools.appeal, 'SELECT node_id FROM registry.services WHERE id = $1', [serviceId]);
    if (!r.rows[0]) throw new AppError('NP-REG-0001', { serviceId });
    return r.rows[0].node_id;
  }
  async function ruleOf(serviceId: string): Promise<Rule | null> {
    const r = await query<Rule>(
      pools.appeal,
      'SELECT first_appeal_window_days, first_appeal_decision_days, second_appeal_window_days, second_appeal_decision_days, source_reference FROM appeal.service_rules WHERE service_id = $1',
      [serviceId]
    );
    return r.rows[0] ?? null;
  }
  const ruleOut = (r: Rule) => ({
    firstAppealWindowDays: r.first_appeal_window_days, firstAppealDecisionDays: r.first_appeal_decision_days,
    secondAppealWindowDays: r.second_appeal_window_days, secondAppealDecisionDays: r.second_appeal_decision_days, sourceReference: r.source_reference
  });

  // ===== rules ================================================================
  const ruleBody = z.object({
    firstAppealWindowDays: z.number().int().min(1).max(365), firstAppealDecisionDays: z.number().int().min(1).max(365),
    secondAppealWindowDays: z.number().int().min(1).max(365), secondAppealDecisionDays: z.number().int().min(1).max(365),
    sourceReference: z.string().trim().min(3).max(300)
  }).strict();
  app.put(
    '/api/v1/appeal/rules/:serviceId',
    {
      config: { access: { kind: 'feature', feature: 'appeal.rules', action: 'create', node: (req) => serviceNode((req.params as { serviceId: string }).serviceId) } },
      schema: { params: z.object({ serviceId: z.string().uuid() }).strict(), body: ruleBody }
    },
    async (req) => {
      const b = req.body;
      const auth = req.auth!;
      const node = await serviceNode(req.params.serviceId);
      await withTx(pools.appeal, async (c) => {
        await c.query(
          `INSERT INTO appeal.service_rules (service_id, first_appeal_window_days, first_appeal_decision_days, second_appeal_window_days, second_appeal_decision_days, source_reference, loaded_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (service_id) DO UPDATE SET first_appeal_window_days = $2, first_appeal_decision_days = $3, second_appeal_window_days = $4,
             second_appeal_decision_days = $5, source_reference = $6, loaded_by = $7, loaded_at = now()`,
          [req.params.serviceId, b.firstAppealWindowDays, b.firstAppealDecisionDays, b.secondAppealWindowDays, b.secondAppealDecisionDays, b.sourceReference, auth.userId]
        );
        await c.query('INSERT INTO appeal.rules_history (service_id, rule, loaded_by) VALUES ($1, $2, $3)', [req.params.serviceId, JSON.stringify(b), auth.userId]);
        await writeAudit(c, 'appeal', {
          action: 'appeal.rules.loaded', actorId: auth.userId, featureCode: 'appeal.rules', scopePath: policy.pathOf(node).join('.'),
          targetType: 'service', targetId: req.params.serviceId, ip: req.ip, detail: b
        });
      });
      return b;
    }
  );
  app.get(
    '/api/v1/appeal/rules/:serviceId',
    { config: { access: { kind: 'public' } }, schema: { params: z.object({ serviceId: z.string().uuid() }).strict() } },
    async (req) => {
      const r = await ruleOf(req.params.serviceId);
      if (!r) throw new AppError('NP-APPEAL-0009', {});
      return ruleOut(r);
    }
  );

  // ===== file an appeal ======================================================
  app.post(
    '/api/v1/appeals',
    {
      config: { access: { kind: 'public' } },
      schema: { body: z.object({ grievanceId: z.string().uuid(), grounds: z.string().trim().min(10).max(4000), level: z.union([z.literal(1), z.literal(2)]).default(1) }).strict() }
    },
    async (req, reply) => {
      const actor = await resolveActor(req, deps);
      if (actor.kind !== 'CITIZEN') throw new AppError('NP-APPEAL-0005', {});
      const me = actor.citizen.citizenId;
      const b = req.body;
      const g = await query<{ id: string; citizen_id: string | null; service_id: string | null; node_id: string; status: string; sla_due_at: string | null; sla_paused_at: string | null; reference_code: string }>(
        pools.appeal, 'SELECT id, citizen_id, service_id, node_id, status, sla_due_at, sla_paused_at, reference_code FROM intake.grievances WHERE id = $1', [b.grievanceId]
      );
      const gr = g.rows[0];
      if (!gr) throw new AppError('NP-INTAKE-0001', {});
      if (gr.citizen_id !== me) throw new AppError('NP-APPEAL-0005', {});
      if (!gr.service_id) throw new AppError('NP-APPEAL-0002', {});
      const rule = await ruleOf(gr.service_id);
      if (!rule) throw new AppError('NP-APPEAL-0009', {});
      const now = Date.now();

      let windowStart: number;
      let windowDays: number;
      let decisionDays: number;
      if (b.level === 1) {
        // The right arises when the application is rejected, or the statutory time limit passes without disposal (and without an active citizen-info pause).
        const rej = await query<{ at: string }>(pools.appeal, "SELECT max(created_at) AS at FROM intake.grievance_events WHERE grievance_id = $1 AND to_status = 'REJECTED'", [gr.id]);
        const overdue = gr.sla_due_at && !gr.sla_paused_at && new Date(gr.sla_due_at).getTime() < now && ['NEW', 'ACKNOWLEDGED', 'IN_PROGRESS'].includes(gr.status);
        if (rej.rows[0]?.at) windowStart = new Date(rej.rows[0].at).getTime();
        else if (overdue) windowStart = new Date(gr.sla_due_at!).getTime();
        else throw new AppError('NP-APPEAL-0003', { status: gr.status });
        windowDays = rule.first_appeal_window_days;
        decisionDays = rule.first_appeal_decision_days;
      } else {
        const l1 = await query<{ status: string; decided_at: string | null; decision_due_at: string }>(pools.appeal, 'SELECT status, decided_at, decision_due_at FROM appeal.appeals WHERE grievance_id = $1 AND level = 1', [gr.id]);
        const a1 = l1.rows[0];
        if (!a1) throw new AppError('NP-APPEAL-0008', {});
        if (a1.status === 'DECIDED') windowStart = new Date(a1.decided_at!).getTime();
        else if (new Date(a1.decision_due_at).getTime() < now) windowStart = new Date(a1.decision_due_at).getTime();
        else throw new AppError('NP-APPEAL-0008', {});
        windowDays = rule.second_appeal_window_days;
        decisionDays = rule.second_appeal_decision_days;
      }
      if (now > windowStart + windowDays * DAY) throw new AppError('NP-APPEAL-0003', { windowDays });

      // Routing: level 1 to the service's first appeal officer post (its current holder); level 2 to the service's area.
      const svc = await query<{ node_id: string; first_appeal_officer_post_id: string | null }>(pools.appeal, 'SELECT node_id, first_appeal_officer_post_id FROM registry.services WHERE id = $1', [gr.service_id]);
      const s = svc.rows[0]!;
      let postId: string | null = null;
      let holder: string | null = null;
      let routedNode = s.node_id;
      if (b.level === 1 && s.first_appeal_officer_post_id) {
        postId = s.first_appeal_officer_post_id;
        const ph = await query<{ user_id: string; node_id: string }>(
          pools.appeal,
          `SELECT h.user_id, o.node_id FROM registry.posts p JOIN registry.offices o ON o.id = p.office_id
             LEFT JOIN registry.post_holders h ON h.post_id = p.id AND h.assigned_from <= CURRENT_DATE AND (h.assigned_to IS NULL OR h.assigned_to >= CURRENT_DATE)
            WHERE p.id = $1 AND p.active`,
          [postId]
        );
        if (ph.rows[0]) { routedNode = ph.rows[0].node_id; holder = ph.rows[0].user_id ?? null; }
      }
      const vacant = b.level === 1 && !holder;

      const created = await withTx(pools.appeal, async (c) => {
        const dup = await c.query('SELECT 1 FROM appeal.appeals WHERE grievance_id = $1 AND level = $2', [gr.id, b.level]);
        if (dup.rowCount) throw new AppError('NP-APPEAL-0004', {});
        const r = await c.query<{ id: string; decision_due_at: string }>(
          `INSERT INTO appeal.appeals (grievance_id, level, citizen_id, service_id, grounds, routed_post_id, routed_user_id, routed_node_id, post_vacant, decision_due_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, now() + make_interval(days => $10)) RETURNING id, decision_due_at`,
          [gr.id, b.level, me, gr.service_id, b.grounds, postId, holder, routedNode, vacant, decisionDays]
        );
        await writeAudit(c, 'appeal', {
          action: 'appeal.filed', actorId: me, featureCode: 'appeal.appeals', scopePath: policy.pathOf(routedNode).join('.'),
          targetType: 'grievance', targetId: gr.id, ip: req.ip, detail: { appealId: r.rows[0]!.id, level: b.level, postVacant: vacant }
        });
        return r.rows[0]!;
      });
      void reply.status(201);
      return { id: created.id, level: b.level, decisionDueAt: created.decision_due_at, postVacant: vacant, routedNodeId: routedNode, referenceCode: gr.reference_code };
    }
  );

  // ===== queue and detail ====================================================
  const out = (a: AppealRow) => ({
    id: a.id, grievanceId: a.grievance_id, level: a.level, status: a.status, grounds: a.grounds, routedNodeId: a.routed_node_id, routedPostId: a.routed_post_id,
    routedUserId: a.routed_user_id, postVacant: a.post_vacant, decisionDueAt: a.decision_due_at, createdAt: a.created_at, decidedAt: a.decided_at,
    overdue: a.status !== 'DECIDED' && new Date(a.decision_due_at).getTime() < Date.now()
  });
  const COLS = 'id, grievance_id, level, citizen_id, service_id, grounds, status, routed_post_id, routed_user_id, routed_node_id, post_vacant, decision_due_at, created_at, decided_at';

  app.get(
    '/api/v1/appeals',
    {
      config: { access: { kind: 'feature', feature: 'appeal.appeals', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField, status: z.enum(['FILED', 'HEARING', 'DECIDED']).optional() }).strict() }
    },
    async (req) => {
      const { rows } = await query<AppealRow & { reference_code: string; subject: string }>(
        pools.appeal,
        `SELECT a.${COLS.split(', ').join(', a.')}, g.reference_code, g.subject FROM appeal.appeals a JOIN intake.grievances g ON g.id = a.grievance_id
          WHERE a.routed_node_id = ANY($1::text[]) AND ($2::text IS NULL OR a.status = $2) ORDER BY a.decision_due_at LIMIT 500`,
        [policy.subtree(req.query.nodeId, 5000), req.query.status ?? null]
      );
      return { appeals: rows.map((r) => ({ ...out(r), referenceCode: r.reference_code, subject: r.subject })) };
    }
  );

  async function loadAppeal(id: string): Promise<AppealRow> {
    const r = await query<AppealRow>(pools.appeal, `SELECT ${COLS} FROM appeal.appeals WHERE id = $1`, [id]);
    if (!r.rows[0]) throw new AppError('NP-APPEAL-0001', {});
    return r.rows[0];
  }
  async function detail(a: AppealRow) {
    const h = await query<{ id: string; scheduled_at: string; mode: string; place_or_note: string | null }>(pools.appeal, 'SELECT id, scheduled_at, mode, place_or_note FROM appeal.hearings WHERE appeal_id = $1 ORDER BY scheduled_at', [a.id]);
    const o = await query<{ id: string; decision: string; text_en: string; text_hi: string; order_reference: string; ordered_on: string }>(
      pools.appeal, 'SELECT id, decision, text_en, text_hi, order_reference, ordered_on FROM appeal.orders WHERE appeal_id = $1', [a.id]
    );
    const reg = o.rows[0]
      ? (await query<{ kind: string; amount_paise: string; officer_post_id: string | null; order_reference: string }>(pools.appeal, 'SELECT kind, amount_paise, officer_post_id, order_reference FROM appeal.penalty_register WHERE order_id = $1 ORDER BY id', [o.rows[0].id])).rows
      : [];
    return {
      ...out(a),
      hearings: h.rows.map((x) => ({ id: x.id, scheduledAt: x.scheduled_at, mode: x.mode, placeOrNote: x.place_or_note })),
      order: o.rows[0] ? { decision: o.rows[0].decision, textEn: o.rows[0].text_en, textHi: o.rows[0].text_hi, orderReference: o.rows[0].order_reference, orderedOn: o.rows[0].ordered_on } : null,
      register: reg.map((x) => ({ kind: x.kind, amountPaise: Number(x.amount_paise), officerPostId: x.officer_post_id, orderReference: x.order_reference }))
    };
  }

  app.get('/api/v1/appeals/:id', { config: { access: { kind: 'public' } }, schema: { params: uuidParam } }, async (req) => {
    const actor = await resolveActor(req, deps);
    const a = await loadAppeal(req.params.id);
    const ok = (actor.kind === 'CITIZEN' && actor.citizen.citizenId === a.citizen_id) || (actor.kind === 'STAFF' && staffMay(deps, actor.auth, 'appeal.appeals', 'view', a.routed_node_id));
    if (!ok) throw new AppError('NP-APPEAL-0001', {});
    return detail(a);
  });

  /** Only the routed officer decides; when the post is vacant (or at level 2), anyone with the right at the routed area. */
  const nodeOfAppeal = async (req: { params: unknown }) => (await loadAppeal((req.params as { id: string }).id)).routed_node_id;
  function assertDecider(a: AppealRow, userId: string): void {
    if (a.routed_user_id && a.routed_user_id !== userId) throw new AppError('NP-POL-0001', { reason: 'appeal is routed to another officer' });
  }

  app.post(
    '/api/v1/appeals/:id/hearings',
    {
      config: { access: { kind: 'feature', feature: 'appeal.appeals', action: 'update', node: nodeOfAppeal } },
      schema: { params: uuidParam, body: z.object({ scheduledAt: z.string().datetime(), mode: z.enum(['IN_PERSON', 'PHONE', 'VIDEO']), placeOrNote: z.string().trim().max(500).optional() }).strict() }
    },
    async (req, reply) => {
      const auth = req.auth!;
      const a = await loadAppeal(req.params.id);
      assertDecider(a, auth.userId);
      if (a.status === 'DECIDED') throw new AppError('NP-APPEAL-0007', {});
      const id = await withTx(pools.appeal, async (c) => {
        const locked = await c.query<{ status: string }>('SELECT status FROM appeal.appeals WHERE id = $1 FOR UPDATE', [a.id]);
        if (!locked.rows[0] || locked.rows[0].status === 'DECIDED') throw new AppError('NP-APPEAL-0007', {});
        const r = await c.query<{ id: string }>('INSERT INTO appeal.hearings (appeal_id, scheduled_at, mode, place_or_note, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id', [a.id, req.body.scheduledAt, req.body.mode, req.body.placeOrNote ?? null, auth.userId]);
        await c.query("UPDATE appeal.appeals SET status = 'HEARING' WHERE id = $1", [a.id]);
        await writeAudit(c, 'appeal', { action: 'appeal.hearing.scheduled', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'appeal.appeals', scopePath: policy.pathOf(a.routed_node_id).join('.'), targetType: 'appeal', targetId: a.id, decision: req.decision?.decision ?? null, ip: req.ip, detail: { mode: req.body.mode } });
        return r.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  app.post(
    '/api/v1/appeals/:id/order',
    {
      config: { access: { kind: 'feature', feature: 'appeal.appeals', action: 'update', node: nodeOfAppeal } },
      schema: {
        params: uuidParam,
        body: z.object({
          decision: z.enum(['ALLOWED', 'PARTLY_ALLOWED', 'DISMISSED', 'REMANDED']),
          textEn: z.string().trim().min(10).max(8000), textHi: z.string().trim().min(10).max(8000),
          orderReference: z.string().trim().min(1).max(200), orderedOn: z.string().date(),
          entries: z.array(z.object({ kind: z.enum(['PENALTY', 'COMPENSATION']), amountPaise: z.number().int().min(1).max(10_000_000_000), officerPostId: z.string().uuid().optional() }).strict()).max(20).default([])
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = req.auth!;
      const a = await loadAppeal(req.params.id);
      assertDecider(a, auth.userId);
      const b = req.body;
      for (const e of b.entries) if (e.kind === 'PENALTY' && !e.officerPostId) throw new AppError('NP-VAL-0001', { field: 'entries.officerPostId' });
      await withTx(pools.appeal, async (c) => {
        const locked = await c.query<{ status: string }>('SELECT status FROM appeal.appeals WHERE id = $1 FOR UPDATE', [a.id]);
        if (locked.rows[0]!.status === 'DECIDED') throw new AppError('NP-APPEAL-0007', {});
        const o = await c.query<{ id: string }>(
          'INSERT INTO appeal.orders (appeal_id, decision, text_en, text_hi, order_reference, ordered_on, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
          [a.id, b.decision, b.textEn, b.textHi, b.orderReference, b.orderedOn, auth.userId]
        );
        for (const e of b.entries) {
          await c.query('INSERT INTO appeal.penalty_register (order_id, kind, amount_paise, officer_post_id, order_reference, entered_by) VALUES ($1,$2,$3,$4,$5,$6)', [o.rows[0]!.id, e.kind, e.amountPaise, e.officerPostId ?? null, b.orderReference, auth.userId]);
        }
        await c.query("UPDATE appeal.appeals SET status = 'DECIDED', decided_at = now() WHERE id = $1", [a.id]);
        await writeAudit(c, 'appeal', {
          action: 'appeal.order.recorded', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'appeal.appeals', scopePath: policy.pathOf(a.routed_node_id).join('.'),
          targetType: 'appeal', targetId: a.id, decision: req.decision?.decision ?? null, ip: req.ip, detail: { decision: b.decision, orderReference: b.orderReference, entries: b.entries.length }
        });
      });
      void reply.status(201);
      return detail(await loadAppeal(a.id));
    }
  );

  // ===== public register =====================================================
  app.get(
    '/api/v1/public/penalty-register',
    { config: { access: { kind: 'public' } }, schema: { querystring: z.object({ nodeId: nodeIdField }).strict() } },
    async (req) => {
      const { rows } = await query<{ kind: string; amount_paise: string; order_reference: string; ordered_on: string; post_en: string | null; post_hi: string | null; office_en: string | null; office_hi: string | null; service_en: string; service_hi: string }>(
        pools.appeal,
        `SELECT r.kind, r.amount_paise, r.order_reference, o.ordered_on, p.title_en AS post_en, p.title_hi AS post_hi, of.name_en AS office_en, of.name_hi AS office_hi,
                s.name_en AS service_en, s.name_hi AS service_hi
           FROM appeal.penalty_register r JOIN appeal.orders o ON o.id = r.order_id JOIN appeal.appeals a ON a.id = o.appeal_id
           JOIN registry.services s ON s.id = a.service_id
           LEFT JOIN registry.posts p ON p.id = r.officer_post_id LEFT JOIN registry.offices of ON of.id = p.office_id
          WHERE a.routed_node_id = ANY($1::text[]) ORDER BY o.ordered_on DESC LIMIT 500`,
        [policy.subtree(req.query.nodeId, 5000)]
      );
      return {
        entries: rows.map((r) => ({
          kind: r.kind, amountPaise: Number(r.amount_paise), orderReference: r.order_reference, orderedOn: r.ordered_on,
          post: r.post_en ? { titleEn: r.post_en, titleHi: r.post_hi, officeEn: r.office_en, officeHi: r.office_hi } : null,
          service: { nameEn: r.service_en, nameHi: r.service_hi }
        }))
      };
    }
  );
}
