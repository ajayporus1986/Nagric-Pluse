/**
 * Civic Oversight Councils (`gov`, Phase 7).
 *
 *   GET  /api/v1/public/gov/councils/:id       public council composition, verifiable lot draws, conflicts, decisions & charters
 *   GET  /api/v1/gov/councils?nodeId=          list councils in node subtree
 *   POST /api/v1/gov/councils                  create a council (or raise GOV_COUNCIL_SET CR)
 *   POST /api/v1/gov/councils/:id/seats        add seat; enforces citizen seats >= party seats combined (NP-GOV-0002)
 *   POST /api/v1/gov/councils/:id/draws        verifiable cryptographic VRF-style lot draw over candidate pool
 *   POST /api/v1/gov/councils/:id/members      nominate/seat a non-lot member (checking role separation)
 *   POST /api/v1/gov/members/:id/conflicts     public conflict-of-interest declaration
 *   POST /api/v1/gov/councils/:id/meetings     record meeting minutes & attendance
 *   POST /api/v1/gov/councils/:id/decisions    open a council decision
 *   POST /api/v1/gov/decisions/:id/votes       vote & evaluate CROSS_GROUP quorum -> creates CROSS_GROUP CR when passed
 *   POST /api/v1/gov/councils/:id/appeals      file second civic appeal
 *   POST /api/v1/gov/appeals/:id/decide        record appeal bench outcome
 *   GET  /api/v1/gov/charters                  versioned council & data-trust charters
 */
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { sha256 } from '../security/crypto.js';

const uuidParam = z.object({ id: z.string().uuid() }).strict();
const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);

export function verifyLotDraw(drawSeed: string, sortedPool: string[], pickedRef: string): boolean {
  const poolHash = sha256(sortedPool.join(',')).toString('hex');
  const digest = sha256(`${drawSeed}|${poolHash}`);
  const idx = Number(BigInt(`0x${digest.subarray(0, 8).toString('hex')}`) % BigInt(sortedPool.length));
  return sortedPool[idx] === pickedRef;
}

export function registerGovRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, cfg } = deps;

  async function councilNode(councilId: string): Promise<string> {
    const r = await query<{ node_id: string }>(pools.gov, 'SELECT node_id FROM gov.councils WHERE id = $1', [councilId]);
    if (!r.rows[0]) throw new AppError('NP-GOV-0001', { councilId });
    return r.rows[0].node_id;
  }

  async function memberNode(memberId: string): Promise<string> {
    const r = await query<{ node_id: string }>(
      pools.gov, 'SELECT co.node_id FROM gov.members m JOIN gov.councils co ON co.id = m.council_id WHERE m.id = $1', [memberId]
    );
    if (!r.rows[0]) throw new AppError('NP-GOV-0001', { memberId });
    return r.rows[0].node_id;
  }

  async function decisionNode(decisionId: string): Promise<string> {
    const r = await query<{ node_id: string }>(
      pools.gov, 'SELECT co.node_id FROM gov.decisions d JOIN gov.councils co ON co.id = d.council_id WHERE d.id = $1', [decisionId]
    );
    if (!r.rows[0]) throw new AppError('NP-GOV-0001', { decisionId });
    return r.rows[0].node_id;
  }

  async function appealNode(appealId: string): Promise<string> {
    const r = await query<{ node_id: string }>(
      pools.gov, 'SELECT co.node_id FROM gov.appeals a JOIN gov.councils co ON co.id = a.council_id WHERE a.id = $1', [appealId]
    );
    if (!r.rows[0]) throw new AppError('NP-GOV-0001', { appealId });
    return r.rows[0].node_id;
  }

  app.get(
    '/api/v1/public/gov/councils/:id',
    { config: { access: { kind: 'public' } }, schema: { params: uuidParam } },
    async (req) => {
      const c = await query<{
        id: string; level: string; node_id: string; charter_version: number; status: string; interim: boolean; interim_expires_at: string | null;
      }>(
        pools.gov,
        'SELECT id, level, node_id, charter_version, status, interim, interim_expires_at FROM gov.councils WHERE id = $1',
        [req.params.id]
      );
      if (!c.rows[0]) throw new AppError('NP-GOV-0001', { id: req.params.id });
      const [seats, members, conflicts, decisions] = await Promise.all([
        query<{ id: string; seat_group: string; party_code: string | null; term_months: number; active: boolean }>(
          pools.gov,
          'SELECT id, seat_group, party_code, term_months, active FROM gov.seats WHERE council_id = $1 AND active ORDER BY seat_group, created_at',
          [req.params.id]
        ),
        query<{ id: string; seat_id: string; person_kind: string; party_code: string | null; selected_by: string; draw_seed: string | null; pool_hash: Buffer | null; term_start: string; term_end: string }>(
          pools.gov,
          'SELECT id, seat_id, person_kind, party_code, selected_by, draw_seed, pool_hash, term_start::text, term_end::text FROM gov.members WHERE council_id = $1 AND removed_at IS NULL',
          [req.params.id]
        ),
        query<{ id: string; member_id: string; kind: string; description: string; declared_at: string }>(
          pools.gov,
          'SELECT cf.id, cf.member_id, cf.kind, cf.description, cf.declared_at FROM gov.conflicts cf JOIN gov.members m ON m.id = cf.member_id WHERE m.council_id = $1 ORDER BY cf.declared_at DESC',
          [req.params.id]
        ),
        query<{ id: string; subject_kind: string; subject_ref: string; summary: string; outcome: string; change_request_id: string | null; decided_at: string | null }>(
          pools.gov,
          'SELECT id, subject_kind, subject_ref, summary, outcome, change_request_id, decided_at FROM gov.decisions WHERE council_id = $1 ORDER BY created_at DESC LIMIT 50',
          [req.params.id]
        )
      ]);
      const co = c.rows[0];
      return {
        council: { id: co.id, level: co.level, nodeId: co.node_id, charterVersion: co.charter_version, status: co.status, interim: co.interim, interimExpiresAt: co.interim_expires_at },
        seats: seats.rows.map((s) => ({ id: s.id, seatGroup: s.seat_group, partyCode: s.party_code, termMonths: s.term_months })),
        members: members.rows.map((m) => ({
          id: m.id, seatId: m.seat_id, personKind: m.person_kind, partyCode: m.party_code,
          selectedBy: m.selected_by, drawSeed: m.draw_seed, poolHashHex: m.pool_hash?.toString('hex') ?? null,
          termStart: m.term_start, termEnd: m.term_end
        })),
        conflicts: conflicts.rows.map((cf) => ({ id: cf.id, memberId: cf.member_id, kind: cf.kind, description: cf.description, declaredAt: cf.declared_at })),
        decisions: decisions.rows.map((d) => ({
          id: d.id, subjectKind: d.subject_kind, subjectRef: d.subject_ref, summary: d.summary,
          outcome: d.outcome, changeRequestId: d.change_request_id, decidedAt: d.decided_at
        }))
      };
    }
  );

  app.get(
    '/api/v1/gov/councils',
    {
      config: { access: { kind: 'feature', feature: 'gov.councils', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{ id: string; level: string; node_id: string; status: string; interim: boolean; interim_expires_at: string | null }>(
        pools.gov,
        'SELECT id, level, node_id, status, interim, interim_expires_at FROM gov.councils WHERE node_id = ANY($1::text[]) ORDER BY created_at DESC',
        [subtree]
      );
      return {
        councils: r.rows.map((x) => ({
          id: x.id, level: x.level, nodeId: x.node_id, status: x.status, interim: x.interim, interimExpiresAt: x.interim_expires_at
        }))
      };
    }
  );

  app.post(
    '/api/v1/gov/councils',
    {
      config: { access: { kind: 'feature', feature: 'gov.councils', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          level: z.enum(['DISTRICT', 'STATE', 'NATIONAL', 'WARD_COMMITTEE']),
          interim: z.boolean().default(false),
          interimExpiresAt: z.string().datetime().optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      policy.node(b.nodeId);
      const id = await withTx(pools.gov, async (c) => {
        const ins = await c.query<{ id: string }>(
          'INSERT INTO gov.councils (level, node_id, status, interim, interim_expires_at) VALUES ($1,$2,$3,$4,$5) RETURNING id',
          [b.level, b.nodeId, b.interim ? 'INTERIM' : 'ACTIVE', b.interim, b.interimExpiresAt ?? null]
        );
        await writeAudit(c, 'gov', {
          action: 'gov.council.created', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'gov.councils',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'council', targetId: ins.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  app.post(
    '/api/v1/gov/councils/:id/seats',
    {
      config: { access: { kind: 'feature', feature: 'gov.councils', action: 'create', node: (req) => councilNode((req.params as { id: string }).id) } },
      schema: {
        params: uuidParam,
        body: z.object({
          seatGroup: z.enum(['CITIZEN', 'PARTY', 'GOVERNMENT', 'JUDICIAL']),
          partyCode: z.string().max(40).optional(),
          termMonths: z.number().int().min(1).max(60).default(12)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const id = await withTx(pools.gov, async (c) => {
        const co = await c.query<{ node_id: string }>('SELECT node_id FROM gov.councils WHERE id = $1 FOR UPDATE', [req.params.id]);
        if (!co.rows[0]) throw new AppError('NP-GOV-0001', { id: req.params.id });
        // Enforce citizen seats >= party seats combined.
        if (b.seatGroup === 'PARTY') {
          const counts = await c.query<{ citizen_n: string; party_n: string }>(
            `SELECT count(*) FILTER (WHERE seat_group = 'CITIZEN')::text AS citizen_n,
                    count(*) FILTER (WHERE seat_group = 'PARTY')::text AS party_n
               FROM gov.seats WHERE council_id = $1 AND active`,
            [req.params.id]
          );
          const citizenN = Number(counts.rows[0]?.citizen_n ?? 0);
          const partyN = Number(counts.rows[0]?.party_n ?? 0);
          if (citizenN < partyN + 1) throw new AppError('NP-GOV-0002', { citizenSeats: citizenN, partySeatsAfter: partyN + 1 });
        }
        const ins = await c.query<{ id: string }>(
          'INSERT INTO gov.seats (council_id, seat_group, party_code, term_months) VALUES ($1,$2,$3,$4) RETURNING id',
          [req.params.id, b.seatGroup, b.partyCode ?? null, b.termMonths]
        );
        await writeAudit(c, 'gov', {
          action: 'gov.seat.added', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'gov.councils',
          scopePath: policy.pathOf(co.rows[0].node_id).join('.'), targetType: 'gov_seat', targetId: ins.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { seatGroup: b.seatGroup }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  // Verifiable cryptographic lot draw over candidate pool refs.
  app.post(
    '/api/v1/gov/councils/:id/draws',
    {
      config: { access: { kind: 'feature', feature: 'gov.councils', action: 'approve', node: (req) => councilNode((req.params as { id: string }).id) } },
      schema: {
        params: uuidParam,
        body: z.object({
          seatId: z.string().uuid(),
          candidates: z.array(z.object({ ref: z.string().min(1).max(120), userId: z.string().uuid().optional() }).strict()).min(1).max(500)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const out = await withTx(pools.gov, async (c) => {
        const s = await c.query<{ id: string; council_id: string; seat_group: string; term_months: number; node_id: string }>(
          `SELECT s.id, s.council_id, s.seat_group, s.term_months, co.node_id
             FROM gov.seats s JOIN gov.councils co ON co.id = s.council_id
            WHERE s.id = $1 AND s.council_id = $2 AND s.active FOR UPDATE`,
          [b.seatId, req.params.id]
        );
        if (!s.rows[0]) throw new AppError('NP-GOV-0001', { seatId: b.seatId });
        if (s.rows[0].seat_group !== 'CITIZEN') throw new AppError('NP-GOV-0002', { seatGroup: s.rows[0].seat_group });
        const occupied = await c.query('SELECT 1 FROM gov.members WHERE seat_id = $1 AND removed_at IS NULL', [s.rows[0].id]);
        if (occupied.rowCount) throw new AppError('NP-GOV-0003', { seatId: s.rows[0].id });

        const sortedRefs = [...new Set(b.candidates.map((x) => x.ref))].sort();
        const poolHash = sha256(sortedRefs.join(','));
        const drawSeed = randomBytes(32).toString('hex');
        const digest = sha256(`${drawSeed}|${poolHash.toString('hex')}`);
        const idx = Number(BigInt(`0x${digest.subarray(0, 8).toString('hex')}`) % BigInt(sortedRefs.length));
        const winnerRef = sortedRefs[idx]!;
        const winner = b.candidates.find((x) => x.ref === winnerRef);

        if (winner?.userId) {
          const conflictRole = await c.query(
            `SELECT 1 FROM iam.role_assignments WHERE user_id = $1 AND node_id = ANY($2::text[]) AND revoked_at IS NULL AND role IN ('OFFICER','OFFICE_HEAD','MODERATOR') LIMIT 1`,
            [winner.userId, policy.pathOf(s.rows[0].node_id)]
          );
          if (conflictRole.rowCount) throw new AppError('NP-GOV-0004', {});
        }
        const termEnd = new Date(Date.now() + s.rows[0].term_months * 30 * 86_400_000).toISOString().slice(0, 10);
        const ins = await c.query<{ id: string }>(
          `INSERT INTO gov.members (seat_id, council_id, person_kind, user_id, selected_by, draw_seed, pool_hash, term_end)
           VALUES ($1,$2,'CITIZEN',$3,'LOT',$4,$5,$6) RETURNING id`,
          [s.rows[0].id, req.params.id, winner?.userId ?? null, drawSeed, poolHash, termEnd]
        );
        await writeAudit(c, 'gov', {
          action: 'gov.lot_draw.completed', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'gov.councils',
          scopePath: policy.pathOf(s.rows[0].node_id).join('.'), targetType: 'gov_member', targetId: ins.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { winnerRef, poolHashHex: poolHash.toString('hex') }
        });
        return { memberId: ins.rows[0]!.id, winnerRef, drawSeed, poolHashHex: poolHash.toString('hex'), termEnd };
      });
      void reply.status(201);
      return out;
    }
  );

  app.post(
    '/api/v1/gov/councils/:id/members',
    {
      config: { access: { kind: 'feature', feature: 'gov.councils', action: 'approve', node: (req) => councilNode((req.params as { id: string }).id) } },
      schema: {
        params: uuidParam,
        body: z.object({
          seatId: z.string().uuid(),
          personKind: z.enum(['CITIZEN', 'STAFF', 'PARTY', 'JUDICIAL']),
          userId: z.string().uuid(),
          partyCode: z.string().max(40).optional(),
          selectedBy: z.enum(['PARTY_NOMINATION', 'DM_NOMINATION', 'DLSA_NOMINATION', 'COUNCIL_CONSENSUS'])
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const id = await withTx(pools.gov, async (c) => {
        const s = await c.query<{ id: string; seat_group: string; term_months: number; node_id: string }>(
          `SELECT s.id, s.seat_group, s.term_months, co.node_id FROM gov.seats s JOIN gov.councils co ON co.id = s.council_id
            WHERE s.id = $1 AND s.council_id = $2 AND s.active FOR UPDATE`,
          [b.seatId, req.params.id]
        );
        if (!s.rows[0]) throw new AppError('NP-GOV-0001', { seatId: b.seatId });
        const expectedKind = s.rows[0].seat_group === 'GOVERNMENT' ? 'STAFF' : s.rows[0].seat_group;
        if (b.personKind !== expectedKind) throw new AppError('NP-GOV-0002', { seatGroup: s.rows[0].seat_group, personKind: b.personKind });
        const occupied = await c.query('SELECT 1 FROM gov.members WHERE seat_id = $1 AND removed_at IS NULL', [s.rows[0].id]);
        if (occupied.rowCount) throw new AppError('NP-GOV-0003', { seatId: s.rows[0].id });
        const conflictRole = await c.query(
          `SELECT 1 FROM iam.role_assignments WHERE user_id = $1 AND node_id = ANY($2::text[]) AND revoked_at IS NULL AND role IN ('OFFICER','OFFICE_HEAD','MODERATOR') LIMIT 1`,
          [b.userId, policy.pathOf(s.rows[0].node_id)]
        );
        if (conflictRole.rowCount) throw new AppError('NP-GOV-0004', {});
        const termEnd = new Date(Date.now() + s.rows[0].term_months * 30 * 86_400_000).toISOString().slice(0, 10);
        const ins = await c.query<{ id: string }>(
          `INSERT INTO gov.members (seat_id, council_id, person_kind, user_id, party_code, selected_by, term_end)
           VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
          [s.rows[0].id, req.params.id, b.personKind, b.userId, b.partyCode ?? null, b.selectedBy, termEnd]
        );
        await writeAudit(c, 'gov', {
          action: 'gov.member.seated', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'gov.councils',
          scopePath: policy.pathOf(s.rows[0].node_id).join('.'), targetType: 'gov_member', targetId: ins.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { personKind: b.personKind, selectedBy: b.selectedBy }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id, actor: auth.userId };
    }
  );

  app.post(
    '/api/v1/gov/members/:id/conflicts',
    {
      config: { access: { kind: 'feature', feature: 'gov.councils', action: 'update', node: (req) => memberNode((req.params as { id: string }).id) } },
      schema: { params: uuidParam, body: z.object({ kind: z.enum(['FINANCIAL', 'FAMILY', 'POLITICAL', 'CONTRACTOR', 'EMPLOYMENT', 'OTHER']), description: z.string().trim().min(5).max(1000) }).strict() }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const id = await withTx(pools.gov, async (c) => {
        const mRes = await c.query<{ node_id: string }>(
          'SELECT co.node_id FROM gov.members m JOIN gov.councils co ON co.id = m.council_id WHERE m.id = $1 AND m.removed_at IS NULL',
          [req.params.id]
        );
        if (!mRes.rows[0]) throw new AppError('NP-GOV-0001', { memberId: req.params.id });
        const r = await c.query<{ id: string }>(
          'INSERT INTO gov.conflicts (member_id, kind, description) VALUES ($1,$2,$3) RETURNING id',
          [req.params.id, req.body.kind, req.body.description]
        );
        await writeAudit(c, 'gov', {
          action: 'gov.conflict.declared', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'gov.councils',
          scopePath: policy.pathOf(mRes.rows[0].node_id).join('.'), targetType: 'gov_conflict', targetId: r.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { kind: req.body.kind }
        });
        return r.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  app.post(
    '/api/v1/gov/councils/:id/meetings',
    {
      config: { access: { kind: 'feature', feature: 'gov.councils', action: 'create', node: (req) => councilNode((req.params as { id: string }).id) } },
      schema: {
        params: uuidParam,
        body: z.object({ heldAt: z.string().datetime(), agenda: z.string().trim().min(5).max(4000), minutesText: z.string().max(10000).optional() }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const co = await query<{ node_id: string }>(pools.gov, 'SELECT node_id FROM gov.councils WHERE id = $1', [req.params.id]);
      if (!co.rows[0]) throw new AppError('NP-GOV-0001', { councilId: req.params.id });
      const ins = await withTx(pools.gov, async (c) => {
        const r = await c.query<{ id: string }>(
          // $4 is cast explicitly: it appears both as a value and inside a CASE,
          // so with a NULL minutes_text PostgreSQL cannot infer its type (42P08).
          'INSERT INTO gov.meetings (council_id, held_at, agenda, minutes_text, published_at) VALUES ($1,$2,$3,$4::text, CASE WHEN $4::text IS NULL THEN NULL ELSE now() END) RETURNING id',
          [req.params.id, req.body.heldAt, req.body.agenda, req.body.minutesText ?? null]
        );
        await writeAudit(c, 'gov', {
          action: 'gov.meeting.recorded', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'gov.councils',
          scopePath: policy.pathOf(co.rows[0]!.node_id).join('.'), targetType: 'gov_meeting', targetId: r.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip
        });
        return r.rows[0]!.id;
      });
      void reply.status(201);
      return { id: ins };
    }
  );

  app.post(
    '/api/v1/gov/councils/:id/decisions',
    {
      config: { access: { kind: 'feature', feature: 'gov.councils', action: 'create', node: (req) => councilNode((req.params as { id: string }).id) } },
      schema: {
        params: uuidParam,
        body: z.object({
          meetingId: z.string().uuid().optional(),
          subjectKind: z.enum(['APPOINTMENT', 'REMOVAL', 'THRESHOLD', 'CHARTER', 'APPEAL', 'PUBLISHING', 'POLICY']),
          subjectRef: z.string().trim().min(2).max(200),
          summary: z.string().trim().min(5).max(2000)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const co = await query<{ node_id: string }>(pools.gov, 'SELECT node_id FROM gov.councils WHERE id = $1', [req.params.id]);
      if (!co.rows[0]) throw new AppError('NP-GOV-0001', { councilId: req.params.id });
      const id = await withTx(pools.gov, async (c) => {
        const ins = await c.query<{ id: string }>(
          'INSERT INTO gov.decisions (council_id, meeting_id, subject_kind, subject_ref, summary) VALUES ($1,$2,$3,$4,$5) RETURNING id',
          [req.params.id, req.body.meetingId ?? null, req.body.subjectKind, req.body.subjectRef, req.body.summary]
        );
        await writeAudit(c, 'gov', {
          action: 'gov.decision.opened', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'gov.councils',
          scopePath: policy.pathOf(co.rows[0]!.node_id).join('.'), targetType: 'gov_decision', targetId: ins.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id, outcome: 'PENDING' };
    }
  );

  // Council member vote + group-wise CROSS_GROUP evaluation (+ optional platform CR generation).
  app.post(
    '/api/v1/gov/decisions/:id/votes',
    {
      config: { access: { kind: 'feature', feature: 'gov.councils', action: 'approve', node: (req) => decisionNode((req.params as { id: string }).id) } },
      schema: {
        params: uuidParam,
        body: z.object({
          memberId: z.string().uuid(),
          vote: z.enum(['APPROVE', 'REJECT', 'ABSTAIN']),
          recused: z.boolean().default(false),
          enforcePayload: z.object({
            action: z.enum(['APPOINT_ROLE', 'REVOKE_ROLE', 'CHARTER_ADOPT']),
            userId: z.string().uuid().optional(),
            role: z.enum(['MODERATOR', 'RETALIATION_CELL', 'NEUTRALITY_PANEL', 'NAGRIK_MITRA']).optional(),
            termEnd: z.string().date().optional()
          }).strict().optional()
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      return withTx(pools.gov, async (c) => {
        const dRes = await c.query<{ id: string; council_id: string; outcome: string; node_id: string; change_request_id: string | null }>(
          `SELECT d.id, d.council_id, d.outcome, co.node_id, d.change_request_id
             FROM gov.decisions d JOIN gov.councils co ON co.id = d.council_id
            WHERE d.id = $1 FOR UPDATE`,
          [req.params.id]
        );
        const dec = dRes.rows[0];
        if (!dec) throw new AppError('NP-GOV-0001', { decisionId: req.params.id });
        if (dec.outcome !== 'PENDING') throw new AppError('NP-GOV-0003', { outcome: dec.outcome });
        const mRes = await c.query<{ id: string; seat_group: string }>(
          `SELECT m.id, s.seat_group FROM gov.members m JOIN gov.seats s ON s.id = m.seat_id
            WHERE m.id = $1 AND m.council_id = $2 AND m.removed_at IS NULL`,
          [b.memberId, dec.council_id]
        );
        if (!mRes.rows[0]) throw new AppError('NP-GOV-0001', { memberId: b.memberId });

        await c.query(
          `INSERT INTO gov.votes (decision_id, member_id, seat_group, vote, recused)
           VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (decision_id, member_id) DO UPDATE SET vote = $4, recused = $5, voted_at = now()`,
          [dec.id, b.memberId, mRes.rows[0].seat_group, b.vote, b.recused]
        );

        const seatGroups = await c.query<{ seat_group: string }>('SELECT DISTINCT seat_group FROM gov.seats WHERE council_id = $1 AND active', [dec.council_id]);
        const tallies = await c.query<{ seat_group: string; yes: string; no: string }>(
          `SELECT seat_group,
                  count(*) FILTER (WHERE NOT recused AND vote = 'APPROVE')::text AS yes,
                  count(*) FILTER (WHERE NOT recused AND vote = 'REJECT')::text AS no
             FROM gov.votes WHERE decision_id = $1 GROUP BY seat_group`,
          [dec.id]
        );
        const map = new Map(tallies.rows.map((t) => [t.seat_group, { yes: Number(t.yes), no: Number(t.no) }]));
        const passed = seatGroups.rowCount! > 0 && seatGroups.rows.every((g) => {
          const tv = map.get(g.seat_group);
          return Boolean(tv && tv.yes > tv.no);
        });

        let changeRequestId = dec.change_request_id;
        if (passed) {
          if (b.enforcePayload && !changeRequestId) {
            const cr = await c.query<{ id: string }>(
              `INSERT INTO platform.change_requests
                 (node_id, kind, payload, reason, impact, required_approvals, proposed_by, expires_at, target_key, quorum_kind, gov_decision_id)
               VALUES ($1, 'GOV_DECISION_ENFORCE', $2, 'Council cross-group decision passed', '{}'::jsonb, 2, $3, now() + make_interval(days => $4), $5, 'CROSS_GROUP', $6)
               RETURNING id`,
              [dec.node_id, { decisionId: dec.id, ...b.enforcePayload }, auth.userId, cfg.CHANGE_REQUEST_TTL_DAYS, `GOV_DECISION_ENFORCE:${dec.id}`, dec.id]
            );
            changeRequestId = cr.rows[0]!.id;
            await c.query(
              `INSERT INTO platform.approvals (change_request_id, approver_id, decision, comment)
               VALUES ($1, $2, 'APPROVE', 'Proposed via passed council cross-group vote')
               ON CONFLICT DO NOTHING`,
              [changeRequestId, auth.userId]
            );
          }
          await c.query(
            "UPDATE gov.decisions SET outcome = 'PASSED', decision_status = 'APPROVED', change_request_id = coalesce($2, change_request_id), decided_at = now() WHERE id = $1",
            [dec.id, changeRequestId]
          );
        }

        await writeAudit(c, 'gov', {
          action: passed ? 'gov.decision_passed' : 'gov.vote.cast',
          actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'gov.councils',
          scopePath: policy.pathOf(dec.node_id).join('.'), targetType: 'gov_decision', targetId: dec.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { passed, changeRequestId }
        });
        return { outcome: passed ? 'PASSED' : dec.outcome, changeRequestId };
      });
    }
  );

  app.post(
    '/api/v1/gov/councils/:id/appeals',
    {
      config: { access: { kind: 'feature', feature: 'gov.appointments', action: 'create', node: (req) => councilNode((req.params as { id: string }).id) } },
      schema: {
        params: uuidParam,
        body: z.object({ subjectKind: z.string().min(2).max(60), subjectId: z.string().uuid(), appellantKind: z.string().min(2).max(60) }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const id = await withTx(pools.gov, async (c) => {
        const co = await c.query<{ node_id: string }>('SELECT node_id FROM gov.councils WHERE id = $1', [req.params.id]);
        if (!co.rows[0]) throw new AppError('NP-GOV-0001', { councilId: req.params.id });
        const r = await c.query<{ id: string }>(
          'INSERT INTO gov.appeals (council_id, subject_kind, subject_id, appellant_kind) VALUES ($1,$2,$3,$4) RETURNING id',
          [req.params.id, req.body.subjectKind, req.body.subjectId, req.body.appellantKind]
        );
        await writeAudit(c, 'gov', {
          action: 'gov.appeal.filed', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'gov.appointments',
          scopePath: policy.pathOf(co.rows[0].node_id).join('.'), targetType: 'gov_appeal', targetId: r.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { subjectKind: req.body.subjectKind }
        });
        return r.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  app.post(
    '/api/v1/gov/appeals/:id/decide',
    {
      config: { access: { kind: 'feature', feature: 'gov.appointments', action: 'approve', node: (req) => appealNode((req.params as { id: string }).id) } },
      schema: { params: uuidParam, body: z.object({ decision: z.enum(['UPHELD', 'OVERTURNED', 'REMANDED']), reasons: z.string().min(5).max(2000) }).strict() }
    },
    async (req) => {
      const auth = authOf(req);
      await withTx(pools.gov, async (c) => {
        const cur = await c.query<{ id: string; decision: string; node_id: string }>(
          `SELECT a.id, a.decision, co.node_id FROM gov.appeals a JOIN gov.councils co ON co.id = a.council_id
            WHERE a.id = $1 FOR UPDATE`,
          [req.params.id]
        );
        if (!cur.rows[0]) throw new AppError('NP-GOV-0001', { appealId: req.params.id });
        if (cur.rows[0].decision !== 'PENDING') throw new AppError('NP-GOV-0003', { decision: cur.rows[0].decision });
        await c.query('UPDATE gov.appeals SET decision = $2, reasons = $3, decided_at = now() WHERE id = $1', [req.params.id, req.body.decision, req.body.reasons]);
        await writeAudit(c, 'gov', {
          action: 'gov.appeal.decided', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'gov.appointments',
          scopePath: policy.pathOf(cur.rows[0].node_id).join('.'), targetType: 'gov_appeal', targetId: req.params.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { decision: req.body.decision }
        });
      });
      return { ok: true };
    }
  );

  app.get('/api/v1/gov/charters', { config: { access: { kind: 'public' } } }, async () => {
    const r = await query<{ id: string; kind: string; version: number; text_en: string; text_hi: string; effective_from: string }>(
      pools.gov,
      'SELECT id, kind, version, text_en, text_hi, effective_from FROM gov.charters ORDER BY kind, version DESC LIMIT 20'
    );
    return {
      charters: r.rows.map((c) => ({
        id: c.id, kind: c.kind, version: c.version, textEn: c.text_en, textHi: c.text_hi, effectiveFrom: c.effective_from
      }))
    };
  });
}
