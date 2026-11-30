/**
 * Public, read-only lookups the citizen web app needs before anyone signs in
 * (spec F05 area picker, F06 "which service"):
 *
 *   GET /public/areas?parentId=   children of an area (or the top areas), with breadcrumb
 *   GET /public/areas?q=          search areas by English or Hindi name or LGD code
 *   GET /public/services?nodeId=  notified services offered in an area (at it or any ancestor)
 *
 * Only master data that is already public (place names, notified services and
 * their statutory time limits) is returned; nothing about people or cases.
 */
import { z } from 'zod';
import type { ScopeLevel } from '@np/shared';
import { AppError } from '../core/errors.js';
import { query } from '../db/pools.js';
import type { App, AppDeps } from '../http/app.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);

export function registerPublicIntakeRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  type Area = { id: string; level: ScopeLevel; lgdCode: string | null; nameEn: string; nameHi: string; childCount: number; filingOpen: boolean };
  const areaOf = (id: string): Area => {
    const st = policy.current();
    const n = st.nodes.get(id)!;
    const kids = (st.children.get(id) ?? []).filter((k) => st.nodes.get(k)?.active);
    return {
      id, level: n.level, lgdCode: n.lgdCode, nameEn: n.nameEn, nameHi: n.nameHi, childCount: kids.length,
      filingOpen: policy.featureAvailable('intake.grievances', id)
    };
  };

  app.get(
    '/api/v1/public/areas',
    {
      config: { access: { kind: 'public' } },
      schema: { querystring: z.object({ parentId: nodeIdField.optional(), q: z.string().trim().min(2).max(60).optional() }).strict() }
    },
    async (req) => {
      const st = policy.current();
      const { parentId, q } = req.query;
      if (q) {
        const needle = q.toLowerCase();
        const hits: Area[] = [];
        for (const n of st.nodes.values()) {
          if (!n.active || n.level === 'NATION') continue;
          if (n.nameEn.toLowerCase().includes(needle) || n.nameHi.includes(q) || n.lgdCode === q) hits.push(areaOf(n.id));
          if (hits.length >= 25) break;
        }
        return { path: [], areas: hits.sort((a, b) => a.nameEn.localeCompare(b.nameEn)) };
      }
      let parent = parentId;
      if (!parent) {
        // No parent: start at the single root's children (the states), skipping the nation node.
        parent = [...st.nodes.values()].find((n) => n.parentId === null)?.id;
        if (!parent) return { path: [], areas: [] };
      }
      const p = st.nodes.get(parent);
      if (!p || !p.active) throw new AppError('NP-SCOPE-0001', { nodeId: parent });
      const kids = (st.children.get(parent) ?? []).filter((k) => st.nodes.get(k)?.active).map(areaOf);
      return {
        path: p.path.filter((id) => st.nodes.get(id)?.level !== 'NATION').map((id) => ({ id, nameEn: st.nodes.get(id)!.nameEn, nameHi: st.nodes.get(id)!.nameHi })),
        areas: kids.sort((a, b) => a.nameEn.localeCompare(b.nameEn))
      };
    }
  );

  app.get(
    '/api/v1/public/services',
    { config: { access: { kind: 'public' } }, schema: { querystring: z.object({ nodeId: nodeIdField }).strict() } },
    async (req) => {
      const path = policy.pathOf(req.query.nodeId);
      const { rows } = await query<{ id: string; code: string; name_en: string; name_hi: string; department_en: string; department_hi: string; sla_days: number; node_id: string }>(
        pools.intake,
        `SELECT id, code, name_en, name_hi, department_en, department_hi, sla_days, node_id
           FROM registry.services WHERE active AND node_id = ANY($1::text[]) ORDER BY name_en LIMIT 500`,
        [path]
      );
      return {
        services: rows.map((r) => ({
          id: r.id, code: r.code, nameEn: r.name_en, nameHi: r.name_hi, departmentEn: r.department_en, departmentHi: r.department_hi, slaDays: r.sla_days, nodeId: r.node_id
        }))
      };
    }
  );
}
