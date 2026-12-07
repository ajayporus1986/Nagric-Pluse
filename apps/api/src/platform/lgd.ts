/**
 * LGD coverage, reconciliation sync & manual mapping conflict resolution (Phase 5 + Phase 2).
 *
 *   GET  /api/v1/platform/coverage?nodeId=      missing units under an area
 *   POST /api/v1/platform/lgd/sync              reconcile LGD units against scope tree & detect mapping issues
 *   GET  /api/v1/platform/lgd/sync-runs         sync execution history
 *   GET  /api/v1/platform/lgd/issues?nodeId=    open/resolved mapping conflicts
 *   POST /api/v1/platform/lgd/issues/:id/resolve resolve or dismiss a mapping conflict
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';

type Unit = { lgd_code: string; level: string; parent_code: string | null; name_en: string; name_hi: string | null; depth: number };

export function registerLgdRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  app.get(
    '/api/v1/platform/coverage',
    {
      config: { access: { kind: 'feature', feature: 'platform.change_requests', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/) }).strict() }
    },
    async (req) => {
      const st = policy.current();
      const node = st.nodes.get(req.query.nodeId);
      if (!node) throw new AppError('NP-SCOPE-0001', { nodeId: req.query.nodeId });
      if (!node.lgdCode) return { lgdCode: null, loadedAt: null, total: 0, present: 0, missing: [] };
      const r = await query<Unit>(
        pools.platform,
        `WITH RECURSIVE sub AS (
           SELECT lgd_code, level, parent_code, name_en, name_hi, 0 AS depth FROM platform.lgd_units WHERE lgd_code = $1
           UNION ALL
           SELECT u.lgd_code, u.level, u.parent_code, u.name_en, u.name_hi, sub.depth + 1 FROM platform.lgd_units u JOIN sub ON u.parent_code = sub.lgd_code WHERE sub.depth < 6
         ) SELECT * FROM sub WHERE depth > 0 ORDER BY depth, name_en`,
        [node.lgdCode]
      );
      const loaded = await query<{ at: string | null }>(pools.platform, 'SELECT max(loaded_at) AS at FROM platform.lgd_units');
      const inTree = new Map<string, string>();
      for (const n of st.nodes.values()) if (n.lgdCode) inTree.set(`${n.level}:${n.lgdCode}`, n.id);
      const byCode = new Map(r.rows.map((u) => [u.lgd_code, u]));
      const treeIdOf = (code: string | null): string | null => {
        if (!code) return null;
        if (code === node.lgdCode) return node.id;
        const u = byCode.get(code);
        return u ? inTree.get(`${u.level}:${u.lgd_code}`) ?? null : null;
      };
      const missing = r.rows
        .filter((u) => !inTree.has(`${u.level}:${u.lgd_code}`))
        .map((u) => {
          const parentNodeId = treeIdOf(u.parent_code);
          return {
            lgdCode: u.lgd_code, level: u.level, nameEn: u.name_en, nameHi: u.name_hi, parentLgdCode: u.parent_code,
            proposal: parentNodeId
              ? { nodeId: parentNodeId, kind: 'SCOPE_NODE_ADD', payload: { id: `LGD_${u.lgd_code}`, level: u.level, lgdCode: u.lgd_code, nameEn: u.name_en, nameHi: u.name_hi ?? u.name_en } }
              : null
          };
        });
      return { lgdCode: node.lgdCode, loadedAt: loaded.rows[0]?.at ?? null, total: r.rows.length, present: r.rows.length - missing.length, missing: missing.slice(0, 1000) };
    }
  );

  /** Runs an LGD reconciliation pass comparing active scope_nodes with loaded LGD directory units. */
  app.post(
    '/api/v1/platform/lgd/sync',
    {
      config: { access: { kind: 'feature', feature: 'platform.scope', action: 'update', node: () => policy.rootId() } },
      schema: { body: z.object({ sourceMode: z.enum(['LOCAL_SEED', 'CSV_IMPORT', 'EXTERNAL_API']).default('LOCAL_SEED') }).strict() }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const runOut = await withTx(pools.platform, async (c) => {
        if (b.sourceMode === 'EXTERNAL_API' && !process.env.INTEG_KEY_LGD) {
          const ins = await c.query<{ id: string }>(
            `INSERT INTO platform.lgd_sync_runs (initiated_by, source_mode, status, error_code, error_detail, finished_at)
             VALUES ($1,'EXTERNAL_API','AWAITING_EXTERNAL_INTEGRATION','NP-INTEG-0005','External LGD API token (INTEG_KEY_LGD) not configured',now()) RETURNING id`,
            [auth.userId]
          );
          return { id: ins.rows[0]!.id, status: 'AWAITING_EXTERNAL_INTEGRATION', totalChecked: 0, mappedCount: 0, unmappedCount: 0, conflictCount: 0 };
        }
        const nodesRes = await c.query<{ id: string; level: string; lgd_code: string | null; name_en: string }>('SELECT id, level, lgd_code, name_en FROM platform.scope_nodes WHERE active');
        const unitsRes = await c.query<{ lgd_code: string; level: string; name_en: string }>('SELECT lgd_code, level, name_en FROM platform.lgd_units');
        const unitByCode = new Map(unitsRes.rows.map((u) => [u.lgd_code, u]));
        let mapped = 0;
        let unmapped = 0;
        let conflicts = 0;

        for (const n of nodesRes.rows) {
          if (n.level === 'NATION') continue;
          if (!n.lgd_code) {
            unmapped++;
            const exists = await c.query('SELECT 1 FROM platform.lgd_mapping_issues WHERE node_id = $1 AND issue_kind = $2 AND resolution_status = $3', [n.id, 'UNMAPPED', 'OPEN']);
            if (!exists.rowCount) {
              const cand = unitsRes.rows.find((u) => u.name_en.toLowerCase() === n.name_en.toLowerCase())?.lgd_code ?? null;
              await c.query(
                `INSERT INTO platform.lgd_mapping_issues (node_id, unit_level, unit_name_en, candidate_lgd_code, issue_kind) VALUES ($1,$2,$3,$4,'UNMAPPED')`,
                [n.id, n.level, n.name_en, cand]
              );
            }
          } else {
            mapped++;
            const u = unitByCode.get(n.lgd_code);
            if (u && u.name_en.toLowerCase() !== n.name_en.toLowerCase()) {
              conflicts++;
              const exists = await c.query('SELECT 1 FROM platform.lgd_mapping_issues WHERE node_id = $1 AND issue_kind = $2 AND resolution_status = $3', [n.id, 'STALE_NAME', 'OPEN']);
              if (!exists.rowCount) {
                await c.query(
                  `INSERT INTO platform.lgd_mapping_issues (node_id, unit_level, unit_name_en, current_lgd_code, candidate_lgd_code, issue_kind) VALUES ($1,$2,$3,$4,$4,'STALE_NAME')`,
                  [n.id, n.level, `${n.name_en} (LGD: ${u.name_en})`, n.lgd_code]
                );
              }
            }
          }
        }
        const totalChecked = mapped + unmapped;
        const ins = await c.query<{ id: string }>(
          `INSERT INTO platform.lgd_sync_runs (initiated_by, source_mode, status, total_checked, mapped_count, unmapped_count, conflict_count, summary, finished_at)
           VALUES ($1,$2,'COMPLETED',$3,$4,$5,$6,$7::jsonb,now()) RETURNING id`,
          [auth.userId, b.sourceMode, totalChecked, mapped, unmapped, conflicts, JSON.stringify({ lgdUnitsCatalogued: unitsRes.rows.length })]
        );
        await writeAudit(c, 'platform', {
          action: 'platform.lgd.synced', actorId: auth.userId, actorRoles: rolesOf(req),
          featureCode: 'platform.scope', targetType: 'lgd_sync_run', targetId: ins.rows[0]!.id, ip: req.ip,
          detail: { totalChecked, mapped, unmapped, conflicts }
        });
        return { id: ins.rows[0]!.id, status: 'COMPLETED', totalChecked, mappedCount: mapped, unmappedCount: unmapped, conflictCount: conflicts };
      });
      void reply.status(201);
      return runOut;
    }
  );

  app.get(
    '/api/v1/platform/lgd/sync-runs',
    { config: { access: { kind: 'feature', feature: 'platform.scope', action: 'view', node: () => policy.rootId() } } },
    async () => {
      const r = await query(pools.platform, `SELECT id, source_mode AS "sourceMode", status, total_checked AS "totalChecked", mapped_count AS "mappedCount", unmapped_count AS "unmappedCount", conflict_count AS "conflictCount", error_code AS "errorCode", error_detail AS "errorDetail", started_at AS "startedAt", finished_at AS "finishedAt" FROM platform.lgd_sync_runs ORDER BY started_at DESC LIMIT 30`);
      return { runs: r.rows };
    }
  );

  app.get(
    '/api/v1/platform/lgd/issues',
    {
      config: { access: { kind: 'feature', feature: 'platform.scope', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: { querystring: z.object({ nodeId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/).optional(), status: z.enum(['OPEN', 'RESOLVED', 'DISMISSED']).optional() }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId ?? policy.rootId(), 5000);
      const r = await query(
        pools.platform,
        `SELECT id, node_id AS "nodeId", unit_level AS "unitLevel", unit_name_en AS "unitNameEn",
                current_lgd_code AS "currentLgdCode", candidate_lgd_code AS "candidateLgdCode",
                issue_kind AS "issueKind", resolution_status AS "resolutionStatus",
                resolution_note AS "resolutionNote", resolved_at AS "resolvedAt", created_at AS "createdAt"
           FROM platform.lgd_mapping_issues
          WHERE (node_id IS NULL OR node_id = ANY($1::text[]))
            AND ($2::text IS NULL OR resolution_status = $2)
          ORDER BY resolution_status ASC, created_at DESC LIMIT 200`,
        [subtree, req.query.status ?? null]
      );
      return { issues: r.rows };
    }
  );

  app.post(
    '/api/v1/platform/lgd/issues/:id/resolve',
    {
      config: { access: { kind: 'feature', feature: 'platform.scope', action: 'update', node: () => policy.rootId() } },
      schema: {
        params: z.object({ id: z.string().uuid() }).strict(),
        body: z.object({
          action: z.enum(['RESOLVED', 'DISMISSED']),
          lgdCode: z.string().regex(/^[0-9]{1,12}$/).optional(),
          note: z.string().trim().min(3).max(500)
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      await withTx(pools.platform, async (c) => {
        const cur = await c.query<{ node_id: string | null }>('SELECT node_id FROM platform.lgd_mapping_issues WHERE id = $1 FOR UPDATE', [req.params.id]);
        if (!cur.rows[0]) throw new AppError('NP-MDM-0002', { id: req.params.id });
        if (b.action === 'RESOLVED' && b.lgdCode && cur.rows[0].node_id) {
          await c.query('UPDATE platform.scope_nodes SET lgd_code = $2, updated_at = now() WHERE id = $1', [cur.rows[0].node_id, b.lgdCode]);
        }
        await c.query(
          `UPDATE platform.lgd_mapping_issues SET resolution_status = $2, candidate_lgd_code = COALESCE($3, candidate_lgd_code), resolution_note = $4, resolved_by = $5, resolved_at = now() WHERE id = $1`,
          [req.params.id, b.action, b.lgdCode ?? null, b.note, auth.userId]
        );
        await writeAudit(c, 'platform', {
          action: 'platform.lgd_issue.resolved', actorId: auth.userId, actorRoles: rolesOf(req),
          featureCode: 'platform.scope', targetType: 'lgd_mapping_issue', targetId: req.params.id, ip: req.ip, detail: b
        });
      });
      await policy.reload('lgd_issue_resolved');
      return { ok: true, status: b.action };
    }
  );
}
