/**
 * LGD coverage (Phase 5, spec F81).
 *
 * The Local Government Directory is loaded into platform.lgd_units by the
 * lgd-sync script (scripts/lgd-sync.ts). This module compares it with the
 * area tree and lists every LGD unit under an area that the tree does not
 * have yet, with a ready-made SCOPE_NODE_ADD change request payload. Nothing
 * is added automatically: governors raise and approve the change requests.
 *
 *   GET /platform/coverage?nodeId=    missing units under an area, and a summary
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query } from '../db/pools.js';
import type { App, AppDeps } from '../http/app.js';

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
      // Tree nodes by (level, LGD code).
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
            // Ready only when the parent is already in the tree; deeper gaps follow once their parent is added.
            proposal: parentNodeId
              ? { nodeId: parentNodeId, kind: 'SCOPE_NODE_ADD', payload: { id: `LGD_${u.lgd_code}`, level: u.level, lgdCode: u.lgd_code, nameEn: u.name_en, nameHi: u.name_hi ?? u.name_en } }
              : null
          };
        });
      return { lgdCode: node.lgdCode, loadedAt: loaded.rows[0]?.at ?? null, total: r.rows.length, present: r.rows.length - missing.length, missing: missing.slice(0, 1000) };
    }
  );
}
