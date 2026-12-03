/**
 * Sanctioned Strength, Recruitment Vacancy Pipeline & Registry Restoration Routes.
 *
 * Clearly distinguishes:
 *   - Sanctioned strength (authorized permanent + contractual posts)
 *   - Actual vacancies (unfilled sanctioned positions currently vacant)
 *   - Advertised vacancies (subset formally announced via open recruitment notices)
 *
 * Also adds restoration endpoints for soft-deleted offices/posts/services.
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const uuidParam = z.object({ id: z.string().uuid() }).strict();
const VACANCY_STAGES = ['ANNOUNCED', 'APPLICATION', 'EXAMINATION', 'SELECTION', 'APPOINTMENT', 'FILLED', 'CANCELLED'] as const;

export function registerRegistryVacancyRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  /** Lists vacancies with filters for stage, department, category, designation & open-only toggle. */
  app.get(
    '/api/v1/registry/vacancies',
    {
      config: { access: { kind: 'feature', feature: 'registry.vacancies', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: {
        querystring: z.object({
          nodeId: nodeIdField,
          stage: z.enum(VACANCY_STAGES).optional(),
          category: z.enum(['DIRECT', 'PROMOTION', 'DEPUTATION', 'CONTRACT', 'ADDITIONAL_CHARGE']).optional(),
          department: z.string().trim().max(120).optional(),
          designation: z.string().trim().max(120).optional(),
          openOnly: z.enum(['true', 'false']).optional()
        }).strict()
      }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const openOnly = req.query.openOnly === 'true';
      const r = await query(
        pools.registry,
        `SELECT id, node_id AS "nodeId", entity_id AS "entityId", office_id AS "officeId", post_id AS "postId",
                title_en AS "titleEn", title_hi AS "titleHi", designation, department_name AS "departmentName",
                ministry_name AS "ministryName", category, sanctioned_posts AS "sanctionedPosts",
                actual_vacancies AS "actualVacancies", advertised_posts AS "advertisedPosts",
                announcement_no AS "announcementNo", announced_at AS "announcedAt", opens_at AS "opensAt",
                closes_at AS "closesAt", stage, supporting_media_ids AS "supportingMediaIds",
                stage_history AS "stageHistory", created_at AS "createdAt", updated_at AS "updatedAt"
           FROM registry.vacancies
          WHERE node_id = ANY($1::text[])
            AND ($2::text IS NULL OR stage = $2)
            AND ($3::text IS NULL OR category = $3)
            AND ($4::text IS NULL OR department_name ILIKE '%' || $4 || '%')
            AND ($5::text IS NULL OR designation ILIKE '%' || $5 || '%')
            AND (NOT $6::boolean OR stage NOT IN ('FILLED', 'CANCELLED'))
          ORDER BY announced_at DESC, created_at DESC LIMIT 300`,
        [
          subtree,
          req.query.stage ?? null,
          req.query.category ?? null,
          req.query.department ?? null,
          req.query.designation ?? null,
          openOnly
        ]
      );
      return { vacancies: r.rows };
    }
  );

  /** Publishes a new vacancy announcement / sanctioned-post recruitment notification. */
  app.post(
    '/api/v1/registry/vacancies',
    {
      config: { access: { kind: 'feature', feature: 'registry.vacancies', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          entityId: z.string().uuid().optional(),
          officeId: z.string().uuid().optional(),
          postId: z.string().uuid().optional(),
          titleEn: z.string().trim().min(3).max(220),
          titleHi: z.string().trim().min(3).max(220),
          designation: z.string().trim().min(2).max(160),
          departmentName: z.string().trim().min(2).max(200),
          ministryName: z.string().trim().max(200).optional(),
          category: z.enum(['DIRECT', 'PROMOTION', 'DEPUTATION', 'CONTRACT', 'ADDITIONAL_CHARGE']).default('DIRECT'),
          sanctionedPosts: z.number().int().min(1).max(100000),
          actualVacancies: z.number().int().min(0).max(100000),
          advertisedPosts: z.number().int().min(0).max(100000),
          announcementNo: z.string().trim().max(100).optional(),
          announcedAt: z.string().date().optional(),
          opensAt: z.string().date().optional(),
          closesAt: z.string().date().optional(),
          supportingMediaIds: z.array(z.string().uuid()).max(10).default([])
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      policy.node(b.nodeId);
      if (b.advertisedPosts > b.sanctionedPosts) {
        throw new AppError('NP-VAC-0002', { advertisedPosts: b.advertisedPosts, sanctionedPosts: b.sanctionedPosts });
      }
      if (b.opensAt && b.closesAt && b.closesAt < b.opensAt) {
        throw new AppError('NP-VAC-0002', { opensAt: b.opensAt, closesAt: b.closesAt });
      }
      const id = await withTx(pools.registry, async (c) => {
        const initHist = [{ stage: 'ANNOUNCED', at: new Date().toISOString(), by: auth.userId, note: 'Vacancy notification published' }];
        const ins = await c.query<{ id: string }>(
          `INSERT INTO registry.vacancies
             (node_id, entity_id, office_id, post_id, title_en, title_hi, designation, department_name,
              ministry_name, category, sanctioned_posts, actual_vacancies, advertised_posts,
              announcement_no, announced_at, opens_at, closes_at, stage, supporting_media_ids, stage_history, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,COALESCE($15::date, CURRENT_DATE),$16::date,$17::date,'ANNOUNCED',$18,$19::jsonb,$20)
           RETURNING id`,
          [
            b.nodeId, b.entityId ?? null, b.officeId ?? null, b.postId ?? null, b.titleEn, b.titleHi,
            b.designation, b.departmentName, b.ministryName ?? null, b.category,
            b.sanctionedPosts, b.actualVacancies, b.advertisedPosts, b.announcementNo ?? null,
            b.announcedAt ?? null, b.opensAt ?? null, b.closesAt ?? null,
            b.supportingMediaIds, JSON.stringify(initHist), auth.userId
          ]
        );
        await writeAudit(c, 'registry', {
          action: 'registry.vacancy.published',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'registry.vacancies',
          scopePath: policy.pathOf(b.nodeId).join('.'),
          targetType: 'vacancy',
          targetId: ins.rows[0]!.id,
          decision: req.decision?.decision ?? null,
          ip: req.ip,
          detail: { designation: b.designation, sanctionedPosts: b.sanctionedPosts, advertisedPosts: b.advertisedPosts }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id, stage: 'ANNOUNCED' };
    }
  );

  /** Advances or updates recruitment stage cleanly with full audit & stage history trail. */
  app.patch(
    '/api/v1/registry/vacancies/:id/stage',
    {
      config: { access: { kind: 'feature', feature: 'registry.vacancies', action: 'update', node: () => policy.rootId() } },
      schema: {
        params: uuidParam,
        body: z.object({
          stage: z.enum(VACANCY_STAGES),
          actualVacancies: z.number().int().min(0).max(100000).optional(),
          note: z.string().trim().min(2).max(500).default('Recruitment stage updated')
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      await withTx(pools.registry, async (c) => {
        const cur = await c.query<{ node_id: string; stage: string; stage_history: unknown[] }>(
          'SELECT node_id, stage, stage_history FROM registry.vacancies WHERE id = $1 FOR UPDATE',
          [req.params.id]
        );
        if (!cur.rows[0]) throw new AppError('NP-VAC-0001', { id: req.params.id });
        const nextHist = [...(cur.rows[0].stage_history ?? []), { from: cur.rows[0].stage, stage: b.stage, at: new Date().toISOString(), by: auth.userId, note: b.note }];
        await c.query(
          `UPDATE registry.vacancies
              SET stage = $2,
                  actual_vacancies = COALESCE($3, CASE WHEN $2 = 'FILLED' THEN 0 ELSE actual_vacancies END),
                  stage_history = $4::jsonb,
                  updated_at = now()
            WHERE id = $1`,
          [req.params.id, b.stage, b.actualVacancies ?? null, JSON.stringify(nextHist)]
        );
        await writeAudit(c, 'registry', {
          action: 'registry.vacancy.stage_changed',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'registry.vacancies',
          scopePath: policy.pathOf(cur.rows[0].node_id).join('.'),
          targetType: 'vacancy',
          targetId: req.params.id,
          ip: req.ip,
          detail: { from: cur.rows[0].stage, to: b.stage, note: b.note }
        });
      });
      return { ok: true, id: req.params.id, stage: b.stage };
    }
  );

  /** Aggregates sanctioned strength, actual vacancies, advertised positions & stage funnel. */
  app.get(
    '/api/v1/registry/vacancies/summary',
    {
      config: { access: { kind: 'feature', feature: 'registry.vacancies', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const [postStrength, vacTotals, byStage, byDept] = await Promise.all([
        query<{ total_posts: string; filled_posts: string }>(
          pools.registry,
          `SELECT COUNT(DISTINCT p.id)::text AS total_posts,
                  COUNT(DISTINCT ph.post_id)::text AS filled_posts
             FROM registry.posts p
             JOIN registry.offices o ON o.id = p.office_id
             LEFT JOIN registry.post_holders ph ON ph.post_id = p.id AND ph.assigned_to IS NULL
            WHERE o.node_id = ANY($1::text[]) AND p.active AND o.active`,
          [subtree]
        ),
        query<{ sanctioned: string; actual: string; advertised: string; open_notices: string }>(
          pools.registry,
          `SELECT COALESCE(SUM(sanctioned_posts), 0)::text AS sanctioned,
                  COALESCE(SUM(actual_vacancies), 0)::text AS actual,
                  COALESCE(SUM(advertised_posts), 0)::text AS advertised,
                  COUNT(*) FILTER (WHERE stage NOT IN ('FILLED', 'CANCELLED'))::text AS open_notices
             FROM registry.vacancies WHERE node_id = ANY($1::text[])`,
          [subtree]
        ),
        query<{ stage: string; count: string; advertised: string }>(
          pools.registry,
          `SELECT stage, COUNT(*)::text AS count, COALESCE(SUM(advertised_posts), 0)::text AS advertised
             FROM registry.vacancies WHERE node_id = ANY($1::text[]) GROUP BY stage ORDER BY stage`,
          [subtree]
        ),
        query<{ department_name: string; sanctioned: string; actual: string; advertised: string }>(
          pools.registry,
          `SELECT department_name,
                  COALESCE(SUM(sanctioned_posts), 0)::text AS sanctioned,
                  COALESCE(SUM(actual_vacancies), 0)::text AS actual,
                  COALESCE(SUM(advertised_posts), 0)::text AS advertised
             FROM registry.vacancies WHERE node_id = ANY($1::text[])
            GROUP BY department_name ORDER BY SUM(actual_vacancies) DESC LIMIT 20`,
          [subtree]
        )
      ]);
      const pRow = postStrength.rows[0];
      const vRow = vacTotals.rows[0];
      return {
        nodeId: req.query.nodeId,
        registryPostsTotal: Number(pRow?.total_posts ?? 0),
        registryPostsFilled: Number(pRow?.filled_posts ?? 0),
        registryPostsVacant: Math.max(0, Number(pRow?.total_posts ?? 0) - Number(pRow?.filled_posts ?? 0)),
        sanctionedPosts: Number(vRow?.sanctioned ?? 0),
        actualVacancies: Number(vRow?.actual ?? 0),
        advertisedVacancies: Number(vRow?.advertised ?? 0),
        openNotifications: Number(vRow?.open_notices ?? 0),
        byStage: byStage.rows.map((r) => ({ stage: r.stage, count: Number(r.count), advertised: Number(r.advertised) })),
        byDepartment: byDept.rows.map((r) => ({ departmentName: r.department_name, sanctioned: Number(r.sanctioned), actual: Number(r.actual), advertised: Number(r.advertised) }))
      };
    }
  );

  /** Restores soft-deleted office, post, or service records cleanly. */
  app.post(
    '/api/v1/registry/:kind/:id/restore',
    {
      config: { access: { kind: 'feature', feature: 'registry.offices', action: 'update', node: () => policy.rootId() } },
      schema: {
        params: z.object({ kind: z.enum(['offices', 'posts', 'services']), id: z.string().uuid() }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const tbl = req.params.kind === 'offices' ? 'registry.offices' : req.params.kind === 'posts' ? 'registry.posts' : 'registry.services';
      await withTx(pools.registry, async (c) => {
        const up = await c.query(`UPDATE ${tbl} SET active = true, updated_at = now() WHERE id = $1`, [req.params.id]);
        if (!up.rowCount) throw new AppError('NP-REG-0001', { id: req.params.id });
        await writeAudit(c, 'registry', {
          action: `registry.${req.params.kind}.restored`,
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'registry.offices',
          targetType: req.params.kind,
          targetId: req.params.id,
          ip: req.ip
        });
      });
      return { ok: true };
    }
  );
}
