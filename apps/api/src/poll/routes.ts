/**
 * Civic polls & surveys (`poll`, Phase 9 + Community GPS/Area Polls).
 *
 *   POST /api/v1/polls                       create draft poll (GOVT, PARTY, SYSTEM)
 *   POST /api/v1/poll/community              citizen or staff community poll (immediately OPEN)
 *   POST /api/v1/polls/:id/review            neutrality review sign-off -> OPEN
 *   GET  /api/v1/polls?nodeId=
 *   POST /api/v1/polls/:id/responses         nullifier + decoupled anonymous response (GPS/Area)
 *   POST /api/v1/polls/:id/close             close poll early or on deadline
 *   GET  /api/v1/polls/:id/results           k=20 aggregated results after close
 *   PUT  /api/v1/polls/optins/:publisherClass
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { moduleRateLimit } from '../db/module-rate-limit.js';
import { writeAudit } from '../audit/outbox.js';
import { resolveActor } from '../http/actor.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { citizenLookupKey, lookupHash } from '../security/crypto.js';
import { scrubPersonalData } from '../intake/scrub.js';

const uuidParam = z.object({ id: z.string().uuid() }).strict();
const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const gpsLocationField = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).strict();

export function registerPollRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, ring, cfg } = deps;
  const hmacKey = citizenLookupKey(cfg.CITIZEN_LOOKUP_KEY, ring);

  async function pollNode(id: string): Promise<string> {
    const r = await query<{ node_id: string }>(pools.poll, 'SELECT node_id FROM poll.polls WHERE id = $1', [id]);
    if (!r.rows[0]) throw new AppError('NP-POLL-0001', { id });
    return r.rows[0].node_id;
  }

  app.get(
    '/api/v1/polls',
    { config: { access: { kind: 'public' } }, schema: { querystring: z.object({ nodeId: nodeIdField }).strict() } },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{
        id: string; node_id: string; publisher_class: string; title_en: string; title_hi: string;
        questions: unknown; closes_at: string; neutrality_ok: boolean; status: string;
        created_by_kind: string; location_source: string;
        response_count: string; gps_verified_votes: string;
      }>(
        pools.poll,
        `SELECT p.id, p.node_id, p.publisher_class, p.title_en, p.title_hi, p.questions, p.closes_at,
                p.neutrality_ok, p.status, p.created_by_kind, p.location_source,
                (SELECT count(*)::text FROM poll.responses r WHERE r.poll_id = p.id) AS response_count,
                (SELECT count(*)::text FROM poll.responses r WHERE r.poll_id = p.id AND r.voter_location_source = 'GPS') AS gps_verified_votes
           FROM poll.polls p
          WHERE p.node_id = ANY($1::text[])
          ORDER BY p.created_at DESC
          LIMIT 100`,
        [subtree]
      );
      return {
        polls: r.rows.map((p) => {
          const responseCount = Number(p.response_count);
          const gpsVerifiedVotes = Number(p.gps_verified_votes);
          return {
            id: p.id, nodeId: p.node_id, publisherClass: p.publisher_class, titleEn: p.title_en, titleHi: p.title_hi,
            questions: p.questions, closesAt: p.closes_at, neutralityOk: p.neutrality_ok, status: p.status,
            createdByKind: p.created_by_kind, locationSource: p.location_source,
            responseCount, gpsVerifiedVotes
          };
        })
      };
    }
  );

  app.post(
    '/api/v1/poll/community',
    {
      config: { access: { kind: 'public' } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          titleEn: z.string().trim().min(3).max(240),
          titleHi: z.string().trim().min(3).max(240),
          questions: z.array(
            z.object({
              id: z.string().trim().min(1).max(64),
              qEn: z.string().trim().min(3).max(500),
              qHi: z.string().trim().min(3).max(500),
              optionsEn: z.array(z.string().trim().min(1).max(200)).min(2).max(10),
              optionsHi: z.array(z.string().trim().min(1).max(200)).min(2).max(10)
            }).strict()
          ).min(1).max(10),
          closesAt: z.string().datetime(),
          locationSource: z.enum(['GPS', 'PINCODE', 'MANUAL']).default('GPS'),
          location: gpsLocationField.optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const actor = await resolveActor(req, deps);
      if (actor.kind === 'NONE') throw new AppError('NP-AUTH-0001', {});
      const b = req.body;
      policy.node(b.nodeId);
      if (new Date(b.closesAt).getTime() <= Date.now()) {
        throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'closesAt', message: 'closesAt must be in the future' }] });
      }

      const createdByKind = actor.kind === 'CITIZEN' ? 'CITIZEN' : 'STAFF';
      const createdByRef = actor.kind === 'CITIZEN' ? `cit:${actor.citizen.citizenId}` : `staff:${actor.auth.userId}`;
      await moduleRateLimit(pools.poll, 'poll', `poll-comm:${createdByRef}`, 20, 3600);

      const titleEn = scrubPersonalData(b.titleEn).scrubbed;
      const titleHi = scrubPersonalData(b.titleHi).scrubbed;
      const questions = b.questions.map((q) => ({
        id: q.id,
        qEn: scrubPersonalData(q.qEn).scrubbed,
        qHi: scrubPersonalData(q.qHi).scrubbed,
        optionsEn: q.optionsEn.map((o) => scrubPersonalData(o).scrubbed),
        optionsHi: q.optionsHi.map((o) => scrubPersonalData(o).scrubbed)
      }));

      const createdBy = actor.kind === 'STAFF' ? actor.auth.userId : null;
      const id = await withTx(pools.poll, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO poll.polls
             (node_id, publisher_class, title_en, title_hi, questions, closes_at, neutrality_ok, status,
              created_by, created_by_kind, created_by_ref, area_gps_lat, area_gps_lng, location_source)
           VALUES ($1,'SYSTEM',$2,$3,$4,$5,true,'OPEN',$6,$7,$8,$9,$10,$11)
           RETURNING id`,
          [
            b.nodeId,
            titleEn,
            titleHi,
            JSON.stringify(questions),
            b.closesAt,
            createdBy,
            createdByKind,
            createdByRef,
            b.location?.lat ?? null,
            b.location?.lng ?? null,
            b.locationSource
          ]
        );
        await writeAudit(c, 'poll', {
          action: 'poll.community.created',
          actorId: actor.kind === 'STAFF' ? actor.auth.userId : actor.citizen.citizenId,
          actorRoles: actor.kind === 'STAFF' ? rolesOf(req) : ['CITIZEN'],
          scopePath: policy.pathOf(b.nodeId).join('.'),
          targetType: 'poll',
          targetId: ins.rows[0]!.id,
          ip: req.ip,
          detail: { createdByKind, locationSource: b.locationSource }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id, status: 'OPEN', createdByKind, locationSource: b.locationSource };
    }
  );

  app.post(
    '/api/v1/polls',
    {
      config: { access: { kind: 'feature', feature: 'poll.manage', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          publisherClass: z.enum(['GOVT', 'PARTY', 'SYSTEM']),
          titleEn: z.string().trim().min(3).max(240),
          titleHi: z.string().trim().min(3).max(240),
          questions: z.array(z.object({ id: z.string().min(1), qEn: z.string().min(3), qHi: z.string().min(3), optionsEn: z.array(z.string()).min(2), optionsHi: z.array(z.string()).min(2) }).strict()).min(1).max(20),
          closesAt: z.string().datetime()
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const id = await withTx(pools.poll, async (c) => {
        const ins = await c.query<{ id: string }>(
          'INSERT INTO poll.polls (node_id, publisher_class, title_en, title_hi, questions, closes_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
          [b.nodeId, b.publisherClass, b.titleEn, b.titleHi, JSON.stringify(b.questions), b.closesAt, auth.userId]
        );
        await writeAudit(c, 'poll', {
          action: 'poll.created', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'poll.manage',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'poll', targetId: ins.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id, status: 'DRAFT' };
    }
  );

  app.post(
    '/api/v1/polls/:id/review',
    {
      config: { access: { kind: 'feature', feature: 'poll.manage', action: 'approve', node: (req) => pollNode((req.params as { id: string }).id) } },
      schema: { params: uuidParam, body: z.object({ neutralityOk: z.boolean() }).strict() }
    },
    async (req) => {
      const auth = authOf(req);
      return withTx(pools.poll, async (c) => {
        const cur = await c.query<{ node_id: string; status: string; created_by: string | null }>(
          'SELECT node_id, status, created_by FROM poll.polls WHERE id = $1 FOR UPDATE',
          [req.params.id]
        );
        if (!cur.rows[0]) throw new AppError('NP-POLL-0001', { id: req.params.id });
        if (cur.rows[0].status !== 'DRAFT') throw new AppError('NP-POLL-0002', { status: cur.rows[0].status });
        if (cur.rows[0].created_by === auth.userId) throw new AppError('NP-POLL-0002', { reason: 'independent neutrality reviewer required' });
        await c.query(
          "UPDATE poll.polls SET neutrality_ok = $2, reviewed_by = $3, status = CASE WHEN $2 THEN 'OPEN' ELSE status END WHERE id = $1",
          [req.params.id, req.body.neutralityOk, auth.userId]
        );
        await writeAudit(c, 'poll', {
          action: 'poll.reviewed', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'poll.manage',
          scopePath: policy.pathOf(cur.rows[0].node_id).join('.'), targetType: 'poll', targetId: req.params.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { neutralityOk: req.body.neutralityOk }
        });
        return { ok: true, status: req.body.neutralityOk ? 'OPEN' : 'DRAFT' };
      });
    }
  );

  app.post(
    '/api/v1/polls/:id/responses',
    {
      config: { access: { kind: 'public' } },
      schema: {
        params: uuidParam,
        body: z.object({
          answers: z.record(z.string(), z.number().int().min(0).max(20)),
          locationSource: z.enum(['GPS', 'AREA_SELECT']).default('AREA_SELECT'),
          voterNodeId: nodeIdField.optional(),
          location: gpsLocationField.optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const actor = await resolveActor(req, deps);
      if (actor.kind === 'NONE') throw new AppError('NP-AUTH-0001', {});
      const ref = actor.kind === 'CITIZEN' ? `cit:${actor.citizen.citizenId}` : `staff:${actor.auth.userId}`;
      const nullifier = lookupHash(hmacKey, `poll:${req.params.id}`, ref);

      await withTx(pools.poll, async (c) => {
        const p = await c.query<{ node_id: string; status: string; neutrality_ok: boolean; closes_at: string; questions: { id: string; optionsEn: string[] }[] }>(
          'SELECT node_id, status, neutrality_ok, closes_at, questions FROM poll.polls WHERE id = $1',
          [req.params.id]
        );
        if (!p.rows[0]) throw new AppError('NP-POLL-0001', { id: req.params.id });
        if (!p.rows[0].neutrality_ok || p.rows[0].status !== 'OPEN' || Date.now() > new Date(p.rows[0].closes_at).getTime()) {
          throw new AppError('NP-POLL-0002', {});
        }
        if (req.body.voterNodeId) {
          const pollNodeId = p.rows[0].node_id;
          const eligible =
            policy.pathOf(req.body.voterNodeId).includes(pollNodeId) ||
            policy.subtree(pollNodeId, 5000).includes(req.body.voterNodeId);
          if (!eligible) {
            throw new AppError('NP-POL-0001', { pollNodeId, voterNodeId: req.body.voterNodeId });
          }
        }
        const qMap = new Map((p.rows[0].questions ?? []).map((q) => [q.id, q.optionsEn?.length ?? 0]));
        for (const [qId, opt] of Object.entries(req.body.answers)) {
          const maxOpt = qMap.get(qId);
          if (maxOpt === undefined || opt >= maxOpt) {
            throw new AppError('NP-VAL-0001', {}, { fields: [{ path: `answers.${qId}`, message: 'invalid question or option index' }] });
          }
        }
        try {
          await c.query('INSERT INTO poll.nullifiers (poll_id, nullifier_hash) VALUES ($1,$2)', [req.params.id, nullifier]);
        } catch (e) {
          if ((e as { code?: string }).code === '23505') throw new AppError('NP-POLL-0003', {});
          throw e;
        }
        const voterLocationSource = req.body.locationSource === 'GPS' ? 'GPS' : 'AREA_SELECT';
        const voterLat = voterLocationSource === 'GPS' ? (req.body.location?.lat ?? null) : null;
        const voterLng = voterLocationSource === 'GPS' ? (req.body.location?.lng ?? null) : null;
        // Decoupled anonymous answer row (no nullifier or person link!).
        await c.query(
          `INSERT INTO poll.responses (poll_id, answers, voter_location_source, voter_node_id, voter_lat, voter_lng)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [req.params.id, JSON.stringify(req.body.answers), voterLocationSource, req.body.voterNodeId ?? null, voterLat, voterLng]
        );
      });
      void reply.status(201);
      return { ok: true };
    }
  );

  app.post(
    '/api/v1/polls/:id/close',
    {
      config: { access: { kind: 'feature', feature: 'poll.manage', action: 'create', node: (req) => pollNode((req.params as { id: string }).id) } },
      schema: { params: uuidParam }
    },
    async (req) => {
      const auth = authOf(req);
      return withTx(pools.poll, async (c) => {
        const r = await c.query<{ node_id: string }>(
          "UPDATE poll.polls SET status = 'CLOSED' WHERE id = $1 AND status = 'OPEN' RETURNING node_id",
          [req.params.id]
        );
        if (!r.rows[0]) throw new AppError('NP-POLL-0001', { id: req.params.id });
        await writeAudit(c, 'poll', {
          action: 'poll.closed', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'poll.manage',
          scopePath: policy.pathOf(r.rows[0].node_id).join('.'), targetType: 'poll', targetId: req.params.id,
          decision: req.decision?.decision ?? null, ip: req.ip
        });
        return { ok: true, status: 'CLOSED' };
      });
    }
  );

  app.get(
    '/api/v1/polls/:id/results',
    { config: { access: { kind: 'public' } }, schema: { params: uuidParam } },
    async (req) => {
      const p = await query<{ status: string; neutrality_ok: boolean; closes_at: string }>(
        pools.poll, 'SELECT status, neutrality_ok, closes_at FROM poll.polls WHERE id = $1', [req.params.id]
      );
      if (!p.rows[0]) throw new AppError('NP-POLL-0001', { id: req.params.id });
      if (!p.rows[0].neutrality_ok || p.rows[0].status === 'DRAFT' || (p.rows[0].status === 'OPEN' && Date.now() <= new Date(p.rows[0].closes_at).getTime())) {
        throw new AppError('NP-POLL-0002', {});
      }
      const rows = await query<{ answers: Record<string, number> }>(pools.poll, 'SELECT answers FROM poll.responses WHERE poll_id = $1', [req.params.id]);
      if (rows.rows.length < 20) throw new AppError('NP-POLL-0003', { responses: rows.rows.length, minRequired: 20 });

      const counts: Record<string, Record<string, number>> = {};
      for (const r of rows.rows) {
        for (const [qId, opt] of Object.entries(r.answers)) {
          counts[qId] ??= {};
          counts[qId]![String(opt)] = (counts[qId]![String(opt)] ?? 0) + 1;
        }
      }
      return { totalResponses: rows.rows.length, counts };
    }
  );

  app.put(
    '/api/v1/polls/optins/:publisherClass',
    {
      config: { access: { kind: 'public' } },
      schema: { params: z.object({ publisherClass: z.enum(['GOVT', 'PARTY', 'SYSTEM']) }).strict(), body: z.object({ optedIn: z.boolean() }).strict() }
    },
    async (req) => {
      const actor = await resolveActor(req, deps);
      if (actor.kind === 'NONE') throw new AppError('NP-AUTH-0001', {});
      const ref = actor.kind === 'CITIZEN' ? `cit:${actor.citizen.citizenId}` : `staff:${actor.auth.userId}`;
      await query(
        pools.poll,
        `INSERT INTO poll.optins (person_ref, publisher_class, opted_in) VALUES ($1,$2,$3)
         ON CONFLICT (person_ref, publisher_class) DO UPDATE SET opted_in = $3, updated_at = now()`,
        [ref, req.params.publisherClass, req.body.optedIn]
      );
      return { ok: true };
    }
  );
}
