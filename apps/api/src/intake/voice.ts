/**
 * "Add my voice" and duplicate merge (Phase 5, spec F08: the rule-based part;
 * ML clustering across languages is Phase 8).
 *
 *   GET  /public/grievances?nodeId=              open problems in an area whose filers chose to share them
 *   POST /intake/grievances/:id/support          a signed-in citizen says "this affects me too" (once)
 *   GET  /intake/grievances/:id/duplicates       staff: likely duplicates by place, service, time and title words
 *   POST /intake/grievances/:id/merge            staff: merge this complaint into another one in the same area
 *
 * Supports are stored as nullifiers: one per person per complaint, countable,
 * but not linkable to the person. Only the scrubbed title is ever shown to
 * neighbours; never the description, the filer, or files.
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { rolesOf } from '../http/app.js';
import { resolveActor } from '../http/actor.js';
import { citizenLookupKey, lookupHash } from '../security/crypto.js';
import { scrubPersonalData } from './scrub.js';
import { takeDaily } from './limits.js';

const uuidParam = z.object({ id: z.string().uuid() }).strict();
const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const OPEN = ['NEW', 'ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED'];

/** Lower-cased title words of 3+ letters (any script), for the rule-based duplicate score. */
export function titleWords(t: string): Set<string> {
  return new Set(t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => [...w].length >= 3));
}
export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  return inter / (a.size + b.size - inter);
}

export function registerVoiceRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, cfg, ring } = deps;
  const lookupKey = citizenLookupKey(cfg.CITIZEN_LOOKUP_KEY, ring);
  const supportsOf = `(g.carried_supports + (SELECT count(*)::int FROM intake.supports s WHERE s.grievance_id = g.id))`;

  app.get(
    '/api/v1/public/grievances',
    { config: { access: { kind: 'public' } }, schema: { querystring: z.object({ nodeId: nodeIdField }).strict() } },
    async (req) => {
      const nodes = policy.subtree(req.query.nodeId, 2000);
      const { rows } = await query<{ id: string; subject: string; node_id: string; created_at: string; service_en: string | null; service_hi: string | null; supports: number; status: string }>(
        pools.intake,
        `SELECT g.id, g.subject, g.node_id, g.created_at, g.status, s.name_en AS service_en, s.name_hi AS service_hi, ${supportsOf} AS supports
           FROM intake.grievances g LEFT JOIN registry.services s ON s.id = g.service_id
          WHERE g.shareable AND g.status = ANY($2::text[]) AND g.node_id = ANY($1::text[])
          ORDER BY supports DESC, g.created_at DESC LIMIT 100`,
        [nodes, OPEN]
      );
      return {
        problems: rows.map((r) => {
          const n = policy.node(r.node_id);
          return {
            id: r.id, title: scrubPersonalData(r.subject).scrubbed, status: r.status, createdAt: r.created_at, supports: r.supports,
            area: { id: n.id, nameEn: n.nameEn, nameHi: n.nameHi },
            service: r.service_en ? { nameEn: r.service_en, nameHi: r.service_hi } : null
          };
        })
      };
    }
  );

  app.post(
    '/api/v1/intake/grievances/:id/support',
    { config: { access: { kind: 'public' } }, schema: { params: uuidParam } },
    async (req) => {
      const actor = await resolveActor(req, deps);
      if (actor.kind !== 'CITIZEN') throw new AppError('NP-CIT-0008', {});
      const me = actor.citizen.citizenId;
      const g = await query<{ citizen_id: string | null; shareable: boolean; status: string; co: boolean }>(
        pools.intake,
        `SELECT citizen_id, shareable, status, EXISTS (SELECT 1 FROM intake.co_reporters c WHERE c.grievance_id = g.id AND c.citizen_id = $2) AS co
           FROM intake.grievances g WHERE id = $1`,
        [req.params.id, me]
      );
      const row = g.rows[0];
      // A complaint that is not shared looks like a missing one.
      if (!row || !row.shareable) throw new AppError('NP-INTAKE-0001', {});
      if (!OPEN.includes(row.status)) throw new AppError('NP-INTAKE-0012', {});
      if (row.citizen_id === me || row.co) throw new AppError('NP-INTAKE-0011', {});
      const nullifier = lookupHash(lookupKey, 'support', `${me}|${req.params.id}`);
      const already = await query(pools.intake, 'SELECT 1 FROM intake.supports WHERE grievance_id = $1 AND nullifier = $2', [req.params.id, nullifier]);
      if (already.rowCount) throw new AppError('NP-INTAKE-0011', {});
      // F97: supports per person per day are limited (policy data); the limit resets tomorrow.
      if (!(await takeDaily(pools.intake, lookupKey, me, 'SUPPORT'))) throw new AppError('NP-RATE-0002', { limit: 'SUPPORT' });
      const ins = await query(pools.intake, 'INSERT INTO intake.supports (grievance_id, nullifier) VALUES ($1, $2) ON CONFLICT DO NOTHING', [req.params.id, nullifier]);
      if (!ins.rowCount) throw new AppError('NP-INTAKE-0011', {});
      const n = await query<{ n: number }>(pools.intake, `SELECT ${supportsOf} AS n FROM intake.grievances g WHERE g.id = $1`, [req.params.id]);
      return { supports: n.rows[0]!.n };
    }
  );

  async function loadForStaff(id: string) {
    const r = await query<{ id: string; node_id: string; service_id: string | null; subject: string; status: string; created_at: string; reference_code: string; citizen_id: string | null }>(
      pools.intake, 'SELECT id, node_id, service_id, subject, status, created_at, reference_code, citizen_id FROM intake.grievances WHERE id = $1', [id]
    );
    if (!r.rows[0]) throw new AppError('NP-INTAKE-0001', {});
    return r.rows[0];
  }

  app.get(
    '/api/v1/intake/grievances/:id/duplicates',
    {
      config: { access: { kind: 'feature', feature: 'intake.grievances', action: 'view', node: async (req) => (await loadForStaff((req.params as { id: string }).id)).node_id } },
      schema: { params: uuidParam }
    },
    async (req) => {
      const g = await loadForStaff(req.params.id);
      const mine = titleWords(g.subject);
      // Rule: same area, same service (or both without one), filed within 14 days of each other, still open.
      const { rows } = await query<{ id: string; reference_code: string; subject: string; status: string; created_at: string; supports: number }>(
        pools.intake,
        `SELECT g.id, g.reference_code, g.subject, g.status, g.created_at, ${supportsOf} AS supports
           FROM intake.grievances g
          WHERE g.node_id = $1 AND g.id <> $2 AND g.status = ANY($5::text[])
            AND g.service_id IS NOT DISTINCT FROM $3
            AND g.created_at BETWEEN $4::timestamptz - interval '14 days' AND $4::timestamptz + interval '14 days'
          ORDER BY g.created_at LIMIT 200`,
        [g.node_id, g.id, g.service_id, g.created_at, OPEN]
      );
      return {
        candidates: rows
          .map((r) => ({ id: r.id, referenceCode: r.reference_code, subject: r.subject, status: r.status, createdAt: r.created_at, supports: r.supports, score: Math.round(jaccard(mine, titleWords(r.subject)) * 100) / 100 }))
          .filter((c) => c.score >= 0.25)
          .sort((a, b) => b.score - a.score)
          .slice(0, 20)
      };
    }
  );

  app.post(
    '/api/v1/intake/grievances/:id/merge',
    {
      config: { access: { kind: 'feature', feature: 'intake.grievances', action: 'update', node: async (req) => (await loadForStaff((req.params as { id: string }).id)).node_id } },
      schema: { params: uuidParam, body: z.object({ intoId: z.string().uuid(), note: z.string().trim().max(2000).optional() }).strict() }
    },
    async (req) => {
      const auth = req.auth!;
      const result = await withTx(pools.intake, async (c) => {
        const both = await c.query<{ id: string; node_id: string; status: string; citizen_id: string | null; reference_code: string; carried_supports: number }>(
          'SELECT id, node_id, status, citizen_id, reference_code, carried_supports FROM intake.grievances WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
          [[req.params.id, req.body.intoId]]
        );
        const src = both.rows.find((r) => r.id === req.params.id);
        const dst = both.rows.find((r) => r.id === req.body.intoId);
        if (!src || !dst || src.id === dst.id) throw new AppError('NP-CASE-0006', {});
        if (!OPEN.includes(src.status) || !OPEN.includes(dst.status)) throw new AppError('NP-CASE-0006', { src: src.status, dst: dst.status });
        if (src.node_id !== dst.node_id) throw new AppError('NP-CASE-0007', {});
        const srcSupports = await c.query<{ n: number }>('SELECT count(*)::int AS n FROM intake.supports WHERE grievance_id = $1', [src.id]);
        await c.query('UPDATE intake.sla_pauses SET resumed_at = now(), resumed_by = $2 WHERE grievance_id = $1 AND resumed_at IS NULL', [src.id, auth.userId]);
        await c.query(
          `UPDATE intake.grievances SET status = 'MERGED', merged_into = $2, sla_paused_at = NULL, updated_at = now() WHERE id = $1`,
          [src.id, dst.id]
        );
        // Supports carry over as a count (nullifiers are per complaint, so a person may have supported both).
        await c.query('UPDATE intake.grievances SET carried_supports = carried_supports + $2 + 1, updated_at = now() WHERE id = $1', [dst.id, srcSupports.rows[0]!.n + src.carried_supports]);
        await c.query(
          `INSERT INTO intake.grievance_events (grievance_id, from_status, to_status, note, actor_user_id) VALUES ($1, $2, 'MERGED', $3, $4)`,
          [src.id, src.status, `merged into ${dst.reference_code}${req.body.note ? `: ${req.body.note}` : ''}`, auth.userId]
        );
        // The duplicate's filer, and its co-reporters, now follow the main complaint.
        if (src.citizen_id && src.citizen_id !== dst.citizen_id) {
          await c.query('INSERT INTO intake.co_reporters (grievance_id, citizen_id, from_grievance) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [dst.id, src.citizen_id, src.id]);
        }
        await c.query(
          `INSERT INTO intake.co_reporters (grievance_id, citizen_id, from_grievance)
           SELECT $1, citizen_id, $2 FROM intake.co_reporters WHERE grievance_id = $2 AND citizen_id IS DISTINCT FROM $3
           ON CONFLICT DO NOTHING`,
          [dst.id, src.id, dst.citizen_id]
        );
        await writeAudit(c, 'intake', {
          action: 'intake.grievance.merged', actorId: auth.userId, actorRoles: rolesOf(req), decision: req.decision?.decision ?? null,
          featureCode: 'intake.grievances', scopePath: policy.pathOf(src.node_id).join('.'),
          targetType: 'grievance', targetId: src.id, ip: req.ip, detail: { into: dst.id }
        });
        return { mergedInto: dst.id, referenceCode: dst.reference_code };
      });
      return result;
    }
  );
}
