/**
 * Constituency & geography overlay routes (`geo`, Phase 7, spec F20).
 *
 *   GET /api/v1/geo/areas?nodeId=&kind=            election areas intersecting node subtree
 *   GET /api/v1/geo/areas/:id/nodes                nodes mapped to an election area with overlap shares
 *   GET /api/v1/geo/resolve?nodeId=                which election areas cover this node (+ ancestors)
 *   GET /api/v1/public/representatives?nodeId=     public elected representatives directory
 *   GET /api/v1/geo/representatives?nodeId=        staff view with office phone & user linkage
 *
 * Election areas and representatives are changed only via quorum change requests
 * (GEO_AREA_SET, GEO_REP_SET).
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query } from '../db/pools.js';
import type { App, AppDeps } from '../http/app.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const areaIdField = z.string().regex(/^[A-Za-z0-9_-]{2,64}$/);

export function registerGeoRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  app.get(
    '/api/v1/geo/areas',
    {
      config: { access: { kind: 'feature', feature: 'geo.areas', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: {
        querystring: z.object({
          nodeId: nodeIdField.optional(),
          kind: z.enum(['PC', 'AC', 'PS_CLUSTER', 'ULB_WARD', 'PANCHAYAT_WARD']).optional()
        }).strict()
      }
    },
    async (req) => {
      const root = req.query.nodeId ?? policy.rootId();
      const subtree = policy.subtree(root, 5000);
      const r = await query<{
        id: string; kind: string; code: string; name_en: string; name_hi: string;
        state_node_id: string; constituency_id: string | null; source_ref: string;
      }>(
        pools.geo,
        `SELECT DISTINCT a.id, a.kind, a.code, a.name_en, a.name_hi, a.state_node_id, a.constituency_id, a.source_ref
           FROM geo.election_areas a
           LEFT JOIN geo.area_nodes an ON an.area_id = a.id
          WHERE a.active
            AND ($1::text IS NULL OR a.kind = $1)
            AND (a.state_node_id = ANY($2::text[]) OR an.node_id = ANY($2::text[]))
          ORDER BY a.kind, a.code LIMIT 1000`,
        [req.query.kind ?? null, subtree]
      );
      return {
        areas: r.rows.map((x) => ({
          id: x.id, kind: x.kind, code: x.code, nameEn: x.name_en, nameHi: x.name_hi,
          stateNodeId: x.state_node_id, constituencyId: x.constituency_id, sourceRef: x.source_ref
        }))
      };
    }
  );

  app.get(
    '/api/v1/geo/areas/:id/nodes',
    {
      config: { access: { kind: 'feature', feature: 'geo.areas', action: 'view', node: (req) => req.auth?.assignments[0]?.nodeId ?? policy.rootId() } },
      schema: { params: z.object({ id: areaIdField }).strict() }
    },
    async (req) => {
      const a = await query<{ id: string; kind: string; name_en: string; name_hi: string }>(
        pools.geo,
        'SELECT id, kind, name_en, name_hi FROM geo.election_areas WHERE id = $1 AND active',
        [req.params.id]
      );
      if (!a.rows[0]) throw new AppError('NP-GEO-0001', { areaId: req.params.id });
      const n = await query<{ node_id: string; overlap_share: string; name_en: string; name_hi: string; level: string }>(
        pools.geo,
        `SELECT an.node_id, an.overlap_share::text, sn.name_en, sn.name_hi, sn.level
           FROM geo.area_nodes an JOIN platform.scope_nodes sn ON sn.id = an.node_id
          WHERE an.area_id = $1 ORDER BY an.overlap_share DESC, an.node_id`,
        [req.params.id]
      );
      return {
        area: { id: a.rows[0].id, kind: a.rows[0].kind, nameEn: a.rows[0].name_en, nameHi: a.rows[0].name_hi },
        nodes: n.rows.map((x) => ({
          nodeId: x.node_id, overlapShare: Number(x.overlap_share), nameEn: x.name_en, nameHi: x.name_hi, level: x.level
        }))
      };
    }
  );

  app.get(
    '/api/v1/geo/resolve',
    {
      config: { access: { kind: 'public' } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const path = policy.pathOf(req.query.nodeId);
      const r = await query<{
        id: string; kind: string; code: string; name_en: string; name_hi: string; overlap_share: string; node_id: string;
      }>(
        pools.geo,
        `SELECT a.id, a.kind, a.code, a.name_en, a.name_hi, an.overlap_share::text, an.node_id
           FROM geo.area_nodes an
           JOIN geo.election_areas a ON a.id = an.area_id
          WHERE a.active AND an.node_id = ANY($1::text[])
          ORDER BY a.kind, an.overlap_share DESC`,
        [path]
      );
      return {
        nodeId: req.query.nodeId,
        areas: r.rows.map((x) => ({
          id: x.id, kind: x.kind, code: x.code, nameEn: x.name_en, nameHi: x.name_hi,
          matchedNodeId: x.node_id, overlapShare: Number(x.overlap_share)
        }))
      };
    }
  );

  app.get(
    '/api/v1/public/representatives',
    {
      config: { access: { kind: 'public' } },
      schema: { querystring: z.object({ nodeId: nodeIdField.optional(), areaId: areaIdField.optional() }).strict() }
    },
    async (req) => {
      const path = req.query.nodeId ? policy.pathOf(req.query.nodeId) : null;
      const r = await query<{
        id: string; area_id: string; area_kind: string; area_name_en: string; area_name_hi: string;
        name_en: string; name_hi: string; office_title: string; party_code: string | null;
        term_from: string; term_to: string | null; office_address: string | null; office_phone: string | null; source_ref: string;
      }>(
        pools.geo,
        `SELECT DISTINCT r.id, r.area_id, a.kind AS area_kind, a.name_en AS area_name_en, a.name_hi AS area_name_hi,
                r.name_en, r.name_hi, r.office_title, r.party_code, r.term_from::text, r.term_to::text,
                r.office_address, r.office_phone, r.source_ref
           FROM geo.representatives r
           JOIN geo.election_areas a ON a.id = r.area_id
           LEFT JOIN geo.area_nodes an ON an.area_id = a.id
          WHERE r.active AND a.active
            AND ($1::text IS NULL OR r.area_id = $1)
            AND ($2::text[] IS NULL OR an.node_id = ANY($2::text[]))
          ORDER BY a.kind, r.office_title LIMIT 200`,
        [req.query.areaId ?? null, path]
      );
      return {
        representatives: r.rows.map((x) => ({
          id: x.id, areaId: x.area_id, areaKind: x.area_kind, areaNameEn: x.area_name_en, areaNameHi: x.area_name_hi,
          nameEn: x.name_en, nameHi: x.name_hi, officeTitle: x.office_title, partyCode: x.party_code,
          termFrom: x.term_from, termTo: x.term_to, officeAddress: x.office_address, officePhone: x.office_phone, sourceRef: x.source_ref
        }))
      };
    }
  );

  app.get(
    '/api/v1/geo/representatives',
    {
      config: { access: { kind: 'feature', feature: 'geo.representatives', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: { querystring: z.object({ nodeId: nodeIdField.optional() }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId ?? policy.rootId(), 5000);
      const r = await query<{
        id: string; area_id: string; name_en: string; name_hi: string; office_title: string; party_code: string | null;
        user_id: string | null; office_address: string | null; office_phone: string | null; source_ref: string;
      }>(
        pools.geo,
        `SELECT DISTINCT r.id, r.area_id, r.name_en, r.name_hi, r.office_title, r.party_code,
                r.user_id, r.office_address, r.office_phone, r.source_ref
           FROM geo.representatives r
           JOIN geo.election_areas a ON a.id = r.area_id
           LEFT JOIN geo.area_nodes an ON an.area_id = a.id
          WHERE r.active AND (a.state_node_id = ANY($1::text[]) OR an.node_id = ANY($1::text[]))
          ORDER BY r.office_title LIMIT 500`,
        [subtree]
      );
      return {
        representatives: r.rows.map((x) => ({
          id: x.id, areaId: x.area_id, nameEn: x.name_en, nameHi: x.name_hi, officeTitle: x.office_title,
          partyCode: x.party_code, userId: x.user_id, officeAddress: x.office_address, officePhone: x.office_phone, sourceRef: x.source_ref
        }))
      };
    }
  );
}
