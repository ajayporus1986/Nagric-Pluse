/**
 * Public forum, Jan Sunwai hearings, community needs, formal questions,
 * dual-moderator appeals & public promises (`forum`, Phase 7, spec F26/F27/F127).
 *
 *   GET  /api/v1/public/threads?nodeId=&subjectKind=
 *   GET  /api/v1/public/threads/:id
 *   POST /api/v1/forum/threads
 *   POST /api/v1/forum/threads/:id/posts              PII-scrubbed, MCC pauses PARTY posts
 *   POST /api/v1/forum/posts/:id/support
 *   POST /api/v1/forum/threads/:id/questions          formal question to office with statutory deadline
 *   POST /api/v1/forum/questions/:id/answer
 *   GET  /api/v1/forum/needs?nodeId=
 *   POST /api/v1/forum/needs
 *   POST /api/v1/forum/needs/:id/support
 *   POST /api/v1/forum/posts/:id/report
 *   GET  /api/v1/forum/moderation/cases?nodeId=
 *   POST /api/v1/forum/moderation/cases/:id/decide
 *   POST /api/v1/forum/moderation/cases/:id/appeal    must be decided by a different moderator!
 *   GET  /api/v1/public/hearings?nodeId=
 *   POST /api/v1/forum/hearings
 *   POST /api/v1/forum/hearings/:id/book
 *   GET  /api/v1/public/promises?nodeId=
 *   POST /api/v1/forum/promises
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import { moduleRateLimit } from '../db/module-rate-limit.js';
import { scrubPersonalData } from '../intake/scrub.js';
import { actorHasRole, resolveActor } from '../http/actor.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { recordScope } from '../http/scope.js';
import { activeMccRestriction } from '../mcc/routes.js';
import { sha256 } from '../security/crypto.js';
import { anonRef, ipBucket, ipPseudonymKey } from '../security/pseudonym.js';

const uuidParam = z.object({ id: z.string().uuid() }).strict();
const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);

export function registerForumRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;
  // A rate-limit bucket keyed on an unkeyed hash of the client IP, stored with a
  // window_start in the same schema as the records themselves, is a reversible
  // log of who was here and when: the whole IPv4 space hashes in minutes. The
  // keyed pseudonym in security/pseudonym.ts is what crypto.ts and
  // iam/rate-limit.ts already mandate for any low-entropy identifier.
  const ipKey = ipPseudonymKey(deps.ring);


  /** The area a Jan Sunwai request was raised in; hearings are scheduled there, not where the officer happens to sit. */
  async function nodeOfHearingRequest(id: string): Promise<string | null> {
    const r = await query<{ node_id: string }>(pools.forum, 'SELECT node_id FROM forum.hearing_requests WHERE id = $1', [id]);
    return r.rows[0]?.node_id ?? null;
  }
  /** The area a scheduled hearing belongs to. */
  async function nodeOfHearing(id: string): Promise<string | null> {
    const r = await query<{ node_id: string }>(pools.forum, 'SELECT node_id FROM forum.hearings WHERE id = $1', [id]);
    return r.rows[0]?.node_id ?? null;
  }

  async function questionNode(questionId: string): Promise<string> {
    const r = await query<{ node_id: string }>(pools.forum, 'SELECT node_id FROM forum.formal_questions WHERE id = $1', [questionId]);
    if (!r.rows[0]) throw new AppError('NP-FORUM-0001', { id: questionId });
    return r.rows[0].node_id;
  }

  async function moderationCaseNode(caseId: string): Promise<string> {
    const r = await query<{ node_id: string }>(
      pools.forum,
      'SELECT t.node_id FROM forum.moderation_cases mc JOIN forum.posts p ON p.id = mc.post_id JOIN forum.threads t ON t.id = p.thread_id WHERE mc.id = $1',
      [caseId]
    );
    if (!r.rows[0]) throw new AppError('NP-FORUM-0001', { id: caseId });
    return r.rows[0].node_id;
  }

  app.get(
    '/api/v1/public/threads',
    {
      config: { access: { kind: 'public' } },
      schema: { querystring: z.object({ nodeId: nodeIdField, subjectKind: z.enum(['WORK', 'ISSUE', 'WARD', 'LOCALITY']).optional() }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{
        id: string; subject_kind: string; subject_id: string; node_id: string; title: string; status: string; created_at: string;
        post_count: string; open_questions: string;
      }>(
        pools.forum,
        `SELECT t.id, t.subject_kind, t.subject_id, t.node_id, t.title, t.status, t.created_at,
                (SELECT count(*)::text FROM forum.posts p WHERE p.thread_id = t.id AND p.status = 'VISIBLE') AS post_count,
                (SELECT count(*)::text FROM forum.formal_questions q WHERE q.thread_id = t.id AND q.answered_at IS NULL) AS open_questions
           FROM forum.threads t
          WHERE t.node_id = ANY($1::text[]) AND ($2::text IS NULL OR t.subject_kind = $2)
          ORDER BY t.created_at DESC LIMIT 200`,
        [subtree, req.query.subjectKind ?? null]
      );
      return {
        threads: r.rows.map((x) => ({
          id: x.id, subjectKind: x.subject_kind, subjectId: x.subject_id, nodeId: x.node_id,
          title: x.title, status: x.status, createdAt: x.created_at,
          postCount: Number(x.post_count), openQuestions: Number(x.open_questions)
        }))
      };
    }
  );

  app.get(
    '/api/v1/public/threads/:id',
    { config: { access: { kind: 'public' } }, schema: { params: uuidParam } },
    async (req) => {
      const th = await query<{ id: string; subject_kind: string; subject_id: string; node_id: string; title: string; status: string; created_at: string }>(
        pools.forum,
        'SELECT id, subject_kind, subject_id, node_id, title, status, created_at FROM forum.threads WHERE id = $1',
        [req.params.id]
      );
      if (!th.rows[0]) throw new AppError('NP-FORUM-0001', { id: req.params.id });
      const posts = await query<{
        id: string; author_kind: string; party_tag: string | null; badge: string | null; body_scrubbed: string;
        lang: string; is_official: boolean; status: string; created_at: string; supports: string;
      }>(
        pools.forum,
        `SELECT p.id, p.author_kind, p.party_tag, p.badge, p.body_scrubbed, p.lang, p.is_official, p.status, p.created_at,
                (SELECT count(*)::text FROM forum.supports s WHERE s.post_id = p.id) AS supports
           FROM forum.posts p WHERE p.thread_id = $1 AND p.status = 'VISIBLE' ORDER BY p.created_at ASC LIMIT 300`,
        [req.params.id]
      );
      const questions = await query<{
        id: string; post_id: string; office_id: string | null; due_at: string; answered_post_id: string | null; answered_at: string | null; late: boolean;
      }>(
        pools.forum,
        'SELECT id, post_id, office_id, due_at, answered_post_id, answered_at, late FROM forum.formal_questions WHERE thread_id = $1 ORDER BY created_at',
        [req.params.id]
      );
      const t = th.rows[0];
      return {
        thread: { id: t.id, subjectKind: t.subject_kind, subjectId: t.subject_id, nodeId: t.node_id, title: t.title, status: t.status, createdAt: t.created_at },
        posts: posts.rows.map((p) => ({
          id: p.id, authorKind: p.author_kind, partyTag: p.party_tag, badge: p.badge, body: p.body_scrubbed,
          lang: p.lang, isOfficial: p.is_official, supports: Number(p.supports), createdAt: p.created_at
        })),
        questions: questions.rows.map((q) => ({
          id: q.id, postId: q.post_id, officeId: q.office_id, dueAt: q.due_at,
          answeredPostId: q.answered_post_id, answeredAt: q.answered_at, late: q.late
        }))
      };
    }
  );

  app.post(
    '/api/v1/forum/threads',
    {
      config: { access: { kind: 'public' } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          subjectKind: z.enum(['WORK', 'ISSUE', 'WARD', 'LOCALITY']),
          subjectId: z.string().trim().min(1).max(120),
          title: z.string().trim().min(3).max(300)
        }).strict()
      }
    },
    async (req, reply) => {
      const actor = await resolveActor(req, deps);
      if (actor.kind === 'NONE') throw new AppError('NP-AUTH-0001', {});
      await moduleRateLimit(pools.forum, 'forum', ipBucket(ipKey, 'forum-th', req.ip), 30, 3600);
      policy.node(req.body.nodeId);
      const authorRef = actor.kind === 'CITIZEN' ? `cit:${actor.citizen.citizenId}` : `staff:${actor.auth.userId}`;
      const scrubbedTitle = scrubPersonalData(req.body.title).scrubbed;
      const id = await withTx(pools.forum, async (c) => {
        const ins = await c.query<{ id: string }>(
          'INSERT INTO forum.threads (subject_kind, subject_id, node_id, title, created_by_ref) VALUES ($1,$2,$3,$4,$5) RETURNING id',
          [req.body.subjectKind, req.body.subjectId, req.body.nodeId, scrubbedTitle, authorRef]
        );
        await writeAudit(c, 'forum', {
          action: 'forum.thread.created', actorId: actor.kind === 'STAFF' ? actor.auth.userId : actor.citizen.citizenId,
          scopePath: policy.pathOf(req.body.nodeId).join('.'), targetType: 'forum_thread', targetId: ins.rows[0]!.id, ip: req.ip
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  app.post(
    '/api/v1/forum/threads/:id/posts',
    {
      config: { access: { kind: 'public' } },
      schema: {
        params: uuidParam,
        body: z.object({
          body: z.string().trim().min(2).max(8000),
          lang: z.enum(['hi', 'en']).default('hi'),
          partyTag: z.string().trim().max(40).optional(),
          badge: z.string().trim().max(80).optional(),
          mediaIds: z.array(z.string().uuid()).max(6).default([])
        }).strict()
      }
    },
    async (req, reply) => {
      const actor = await resolveActor(req, deps);
      if (actor.kind === 'NONE') throw new AppError('NP-AUTH-0001', {});
      await moduleRateLimit(pools.forum, 'forum', ipBucket(ipKey, 'forum-post', req.ip), 60, 3600);

      const thRes = await query<{ id: string; node_id: string; status: string }>(pools.forum, 'SELECT id, node_id, status FROM forum.threads WHERE id = $1', [req.params.id]);
      if (!thRes.rows[0]) throw new AppError('NP-FORUM-0001', { id: req.params.id });
      if (thRes.rows[0].status !== 'OPEN') throw new AppError('NP-FORUM-0003', { status: thRes.rows[0].status });
      const nodeId = thRes.rows[0].node_id;

      let authorKind: 'CITIZEN' | 'OFFICER_POST' | 'CONTRACTOR' | 'REPRESENTATIVE' | 'PARTY' = 'CITIZEN';
      let isOfficial = false;
      let authorRef = actor.kind === 'CITIZEN' ? `cit:${actor.citizen.citizenId}` : `staff:${actor.auth.userId}`;
      if (actor.kind === 'STAFF') {
        if (actorHasRole(actor, 'ELECTED_REPRESENTATIVE')) { authorKind = 'REPRESENTATIVE'; }
        else if (actorHasRole(actor, 'PARTY_WORKER') || actorHasRole(actor, 'PARTY_UNIT_ADMIN') || req.body.partyTag) { authorKind = 'PARTY'; }
        else if (actorHasRole(actor, 'CONTRACTOR')) { authorKind = 'CONTRACTOR'; }
        else { authorKind = 'OFFICER_POST'; isOfficial = true; authorRef = `post:${actor.auth.assignments[0]?.role ?? 'OFFICER'}`; }
      }

      // MCC election rule: active MCC order pauses party-tagged forum posts only (civic/officer posts stay open).
      if (authorKind === 'PARTY' || req.body.partyTag) {
        const mccBlock = await activeMccRestriction(pools.mcc, policy.pathOf(nodeId), 'forum.threads');
        if (mccBlock && mccBlock.mode === 'BLOCK') {
          throw new AppError('NP-FORUM-0004', { orderRef: mccBlock.orderRef });
        }
      }

      const bodyScrubbed = scrubPersonalData(req.body.body).scrubbed;
      const id = await withTx(pools.forum, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO forum.posts (thread_id, author_ref, author_kind, party_tag, badge, body_scrubbed, lang, media_ids, is_official)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
          [req.params.id, authorRef, authorKind, req.body.partyTag ?? null, req.body.badge ?? (isOfficial ? 'Official Response' : null), bodyScrubbed, req.body.lang, req.body.mediaIds, isOfficial]
        );
        await writeAudit(c, 'forum', {
          action: 'forum.post.created', actorId: actor.kind === 'STAFF' ? actor.auth.userId : actor.citizen.citizenId,
          scopePath: policy.pathOf(nodeId).join('.'), targetType: 'forum_post', targetId: ins.rows[0]!.id, ip: req.ip,
          detail: { authorKind, isOfficial }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id, body: bodyScrubbed, authorKind, isOfficial };
    }
  );

  app.post(
    '/api/v1/forum/posts/:id/support',
    { config: { access: { kind: 'public' } }, schema: { params: uuidParam } },
    async (req) => {
      const actor = await resolveActor(req, deps);
      if (actor.kind === 'NONE') throw new AppError('NP-AUTH-0001', {});
      const ref = actor.kind === 'CITIZEN' ? `cit:${actor.citizen.citizenId}` : `staff:${actor.auth.userId}`;
      const pRes = await query(pools.forum, 'SELECT 1 FROM forum.posts WHERE id = $1', [req.params.id]);
      if (!pRes.rowCount) throw new AppError('NP-FORUM-0001', { id: req.params.id });
      await query(pools.forum, 'INSERT INTO forum.supports (post_id, person_ref) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.params.id, ref]);
      return { ok: true };
    }
  );

  app.post(
    '/api/v1/forum/threads/:id/questions',
    {
      config: { access: { kind: 'public' } },
      schema: {
        params: uuidParam,
        body: z.object({
          body: z.string().trim().min(5).max(4000),
          officeId: z.string().uuid().optional(),
          dueDays: z.number().int().min(1).max(60).default(7),
          lang: z.enum(['hi', 'en']).default('hi')
        }).strict()
      }
    },
    async (req, reply) => {
      const actor = await resolveActor(req, deps);
      if (actor.kind === 'NONE') throw new AppError('NP-AUTH-0001', {});
      const th = await query<{ id: string; node_id: string; status: string }>(pools.forum, 'SELECT id, node_id, status FROM forum.threads WHERE id = $1', [req.params.id]);
      if (!th.rows[0]) throw new AppError('NP-FORUM-0001', { id: req.params.id });
      if (th.rows[0].status !== 'OPEN') throw new AppError('NP-FORUM-0003', { status: th.rows[0].status });
      const nodeId = th.rows[0].node_id;
      const ref = actor.kind === 'CITIZEN' ? `cit:${actor.citizen.citizenId}` : `staff:${actor.auth.userId}`;
      const qRes = await withTx(pools.forum, async (c) => {
        const post = await c.query<{ id: string }>(
          `INSERT INTO forum.posts (thread_id, author_ref, author_kind, badge, body_scrubbed, lang)
           VALUES ($1,$2,'CITIZEN','Formal Question',$3,$4) RETURNING id`,
          [req.params.id, ref, scrubPersonalData(req.body.body).scrubbed, req.body.lang]
        );
        const q = await c.query<{ id: string; due_at: string }>(
          `INSERT INTO forum.formal_questions (thread_id, post_id, node_id, office_id, due_at)
           VALUES ($1,$2,$3,$4, now() + make_interval(days => $5)) RETURNING id, due_at`,
          [req.params.id, post.rows[0]!.id, nodeId, req.body.officeId ?? null, req.body.dueDays]
        );
        await writeAudit(c, 'forum', {
          action: 'forum.question.asked', actorId: actor.kind === 'STAFF' ? actor.auth.userId : actor.citizen.citizenId,
          scopePath: policy.pathOf(nodeId).join('.'), targetType: 'formal_question', targetId: q.rows[0]!.id, ip: req.ip
        });
        return q.rows[0]!;
      });
      void reply.status(201);
      return { id: qRes.id, dueAt: qRes.due_at };
    }
  );

  app.post(
    '/api/v1/forum/questions/:id/answer',
    {
      config: { access: { kind: 'feature', feature: 'forum.threads', action: 'update', node: (req) => questionNode((req.params as { id: string }).id) } },
      schema: { params: uuidParam, body: z.object({ body: z.string().trim().min(5).max(8000), lang: z.enum(['hi', 'en']).default('hi') }).strict() }
    },
    async (req) => {
      const auth = authOf(req);
      return withTx(pools.forum, async (c) => {
        const q = await c.query<{ id: string; thread_id: string; node_id: string; due_at: string; answered_at: string | null }>(
          'SELECT id, thread_id, node_id, due_at, answered_at FROM forum.formal_questions WHERE id = $1 FOR UPDATE',
          [req.params.id]
        );
        if (!q.rows[0]) throw new AppError('NP-FORUM-0001', { id: req.params.id });
        if (q.rows[0].answered_at) throw new AppError('NP-FORUM-0003', {});
        const late = Date.now() > new Date(q.rows[0].due_at).getTime();
        const post = await c.query<{ id: string }>(
          `INSERT INTO forum.posts (thread_id, author_ref, author_kind, badge, body_scrubbed, lang, is_official)
           VALUES ($1,$2,'OFFICER_POST',$3,$4,$5,true) RETURNING id`,
          [q.rows[0].thread_id, `post:${rolesOf(req)[0] ?? 'OFFICER'}`, 'Official Answer', scrubPersonalData(req.body.body).scrubbed, req.body.lang]
        );
        await c.query(
          'UPDATE forum.formal_questions SET answered_post_id = $2, answered_at = now(), late = $3 WHERE id = $1',
          [q.rows[0].id, post.rows[0]!.id, late]
        );
        await writeAudit(c, 'forum', {
          action: 'forum.question.answered', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'forum.threads',
          scopePath: policy.pathOf(q.rows[0].node_id).join('.'), targetType: 'formal_question', targetId: q.rows[0].id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { late }
        });
        return { ok: true, answerPostId: post.rows[0]!.id, late };
      });
    }
  );

  // Community needs & ward prioritization
  app.get(
    '/api/v1/forum/needs',
    { config: { access: { kind: 'public' } }, schema: { querystring: z.object({ nodeId: nodeIdField }).strict() } },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{ id: string; node_id: string; title: string; body: string; status: string; created_at: string; supporters: string }>(
        pools.forum,
        `SELECT n.id, n.node_id, n.title, n.body, n.status, n.created_at,
                (SELECT count(*)::text FROM forum.need_supports s WHERE s.need_id = n.id) AS supporters
           FROM forum.needs n WHERE n.node_id = ANY($1::text[]) ORDER BY n.created_at DESC LIMIT 200`,
        [subtree]
      );
      return {
        needs: r.rows.map((x) => ({
          id: x.id, nodeId: x.node_id, title: x.title, body: x.body, status: x.status,
          supporters: Number(x.supporters), createdAt: x.created_at
        }))
      };
    }
  );

  app.post(
    '/api/v1/forum/needs',
    {
      config: { access: { kind: 'public' } },
      schema: { body: z.object({ nodeId: nodeIdField, title: z.string().trim().min(3).max(240), body: z.string().trim().min(5).max(4000) }).strict() }
    },
    async (req, reply) => {
      const actor = await resolveActor(req, deps);
      if (actor.kind === 'NONE') throw new AppError('NP-AUTH-0001', {});
      policy.node(req.body.nodeId);
      const ref = actor.kind === 'CITIZEN' ? `cit:${actor.citizen.citizenId}` : `staff:${actor.auth.userId}`;
      const id = await withTx(pools.forum, async (c) => {
        const ins = await c.query<{ id: string }>(
          'INSERT INTO forum.needs (node_id, title, body, created_by_ref) VALUES ($1,$2,$3,$4) RETURNING id',
          [req.body.nodeId, scrubPersonalData(req.body.title).scrubbed, scrubPersonalData(req.body.body).scrubbed, ref]
        );
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  app.post('/api/v1/forum/needs/:id/support', { config: { access: { kind: 'public' } }, schema: { params: uuidParam } }, async (req) => {
    const actor = await resolveActor(req, deps);
    if (actor.kind === 'NONE') throw new AppError('NP-AUTH-0001', {});
    const ref = actor.kind === 'CITIZEN' ? `cit:${actor.citizen.citizenId}` : `staff:${actor.auth.userId}`;
    await query(pools.forum, 'INSERT INTO forum.need_supports (need_id, person_ref, resident_verified) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [
      req.params.id, ref, actor.kind === 'CITIZEN'
    ]);
    return { ok: true };
  });

  // Moderation & dual-moderator independent appeal
  app.post(
    '/api/v1/forum/posts/:id/report',
    {
      config: { access: { kind: 'public' } },
      schema: { params: uuidParam, body: z.object({ reasonCode: z.string().regex(/^[A-Z][A-Z0-9_]{2,40}$/) }).strict() }
    },
    async (req, reply) => {
      const actor = await resolveActor(req, deps);
      if (actor.kind === 'NONE') throw new AppError('NP-AUTH-0001', {});
      const ref = actor.kind === 'CITIZEN' ? `cit:${actor.citizen.citizenId}` : `staff:${actor.auth.userId}`;
      const id = await withTx(pools.forum, async (c) => {
        const p = await c.query('SELECT 1 FROM forum.posts WHERE id = $1', [req.params.id]);
        if (!p.rowCount) throw new AppError('NP-FORUM-0001', { id: req.params.id });
        const ins = await c.query<{ id: string }>(
          'INSERT INTO forum.moderation_cases (post_id, reason_code, reported_by_ref) VALUES ($1,$2,$3) RETURNING id',
          [req.params.id, req.body.reasonCode, ref]
        );
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  app.get(
    '/api/v1/forum/moderation/cases',
    {
      config: { access: { kind: 'feature', feature: 'forum.moderation', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{
        id: string; post_id: string; reason_code: string; decision: string; decided_by: string | null;
        appeal_decision: string | null; appeal_by: string | null; created_at: string;
      }>(
        pools.forum,
        `SELECT mc.id, mc.post_id, mc.reason_code, mc.decision, mc.decided_by, mc.appeal_decision, mc.appeal_by, mc.created_at
           FROM forum.moderation_cases mc
           JOIN forum.posts p ON p.id = mc.post_id
           JOIN forum.threads t ON t.id = p.thread_id
          WHERE t.node_id = ANY($1::text[]) ORDER BY mc.created_at DESC LIMIT 200`,
        [subtree]
      );
      return {
        cases: r.rows.map((x) => ({
          id: x.id, postId: x.post_id, reasonCode: x.reason_code, decision: x.decision,
          decidedBy: x.decided_by, appealDecision: x.appeal_decision, appealBy: x.appeal_by, createdAt: x.created_at
        }))
      };
    }
  );

  app.post(
    '/api/v1/forum/moderation/cases/:id/decide',
    {
      config: { access: { kind: 'feature', feature: 'forum.moderation', action: 'approve', node: (req) => moderationCaseNode((req.params as { id: string }).id) } },
      schema: { params: uuidParam, body: z.object({ decision: z.enum(['KEEP', 'HIDE', 'QUARANTINE']), orderRef: z.string().max(120).optional() }).strict() }
    },
    async (req) => {
      const auth = authOf(req);
      await withTx(pools.forum, async (c) => {
        const mc = await c.query<{ id: string; post_id: string; decision: string }>('SELECT id, post_id, decision FROM forum.moderation_cases WHERE id = $1 FOR UPDATE', [req.params.id]);
        if (!mc.rows[0]) throw new AppError('NP-FORUM-0001', { id: req.params.id });
        if (mc.rows[0].decision !== 'PENDING') throw new AppError('NP-FORUM-0003', { decision: mc.rows[0].decision });
        await c.query(
          'UPDATE forum.moderation_cases SET decision = $2, decided_by = $3, decided_at = now(), order_ref = $4 WHERE id = $1',
          [mc.rows[0].id, req.body.decision, auth.userId, req.body.orderRef ?? null]
        );
        const postStatus = req.body.decision === 'HIDE' ? 'HIDDEN' : req.body.decision === 'QUARANTINE' ? 'QUARANTINED' : 'VISIBLE';
        await c.query('UPDATE forum.posts SET status = $2 WHERE id = $1', [mc.rows[0].post_id, postStatus]);
        await writeAudit(c, 'forum', {
          action: req.body.decision === 'HIDE' ? 'forum.post.hidden' : 'forum.moderation.decided',
          actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'forum.moderation', targetType: 'moderation_case', targetId: mc.rows[0].id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { decision: req.body.decision }
        });
      });
      return { ok: true };
    }
  );

  app.post(
    '/api/v1/forum/moderation/cases/:id/appeal',
    {
      config: { access: { kind: 'feature', feature: 'forum.moderation', action: 'approve', node: (req) => moderationCaseNode((req.params as { id: string }).id) } },
      schema: { params: uuidParam, body: z.object({ appealDecision: z.enum(['UPHELD', 'OVERTURNED']) }).strict() }
    },
    async (req) => {
      const auth = authOf(req);
      await withTx(pools.forum, async (c) => {
        const mc = await c.query<{ id: string; post_id: string; decided_by: string | null; appeal_decision: string | null }>(
          'SELECT id, post_id, decided_by, appeal_decision FROM forum.moderation_cases WHERE id = $1 FOR UPDATE',
          [req.params.id]
        );
        if (!mc.rows[0]) throw new AppError('NP-FORUM-0001', { id: req.params.id });
        if (!mc.rows[0].decided_by || mc.rows[0].appeal_decision !== null) throw new AppError('NP-FORUM-0003', {});
        if (mc.rows[0].decided_by === auth.userId) throw new AppError('NP-FORUM-0002', {});
        await c.query(
          'UPDATE forum.moderation_cases SET appeal_decision = $2, appeal_by = $3, appealed_at = now() WHERE id = $1',
          [mc.rows[0].id, req.body.appealDecision, auth.userId]
        );
        if (req.body.appealDecision === 'OVERTURNED') {
          await c.query("UPDATE forum.posts SET status = 'VISIBLE' WHERE id = $1", [mc.rows[0].post_id]);
        }
        await writeAudit(c, 'forum', {
          action: 'forum.moderation.appealed', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'forum.moderation',
          targetType: 'moderation_case', targetId: mc.rows[0].id, decision: req.decision?.decision ?? null, ip: req.ip,
          detail: { appealDecision: req.body.appealDecision }
        });
      });
      return { ok: true };
    }
  );

  // Jan Sunwai public hearings (no speaking slots) + Citizen Dept/Ministry Requests + Promises (F127)
  app.get(
    '/api/v1/public/hearings',
    { config: { access: { kind: 'public' } }, schema: { querystring: z.object({ nodeId: nodeIdField }).strict() } },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{
        id: string; node_id: string; title_en: string; title_hi: string; host_title: string;
        place: string; starts_at: string; hearing_date: string | null; start_time: string | null;
        end_time: string | null; virtual_meeting_url: string | null; status: string; outcome_summary: string | null;
      }>(
        pools.forum,
        `SELECT h.id, h.node_id, h.title_en, h.title_hi, h.host_title, h.place, h.starts_at,
                h.hearing_date::text, h.start_time::text, h.end_time::text, h.virtual_meeting_url, h.status, h.outcome_summary
           FROM forum.hearings h WHERE h.node_id = ANY($1::text[]) ORDER BY h.starts_at DESC LIMIT 100`,
        [subtree]
      );
      return {
        hearings: r.rows.map((h) => ({
          id: h.id, nodeId: h.node_id, titleEn: h.title_en, titleHi: h.title_hi, hostTitle: h.host_title,
          place: h.place, startsAt: h.starts_at, hearingDate: h.hearing_date, startTime: h.start_time,
          endTime: h.end_time, virtualMeetingUrl: h.virtual_meeting_url, status: h.status, outcomeSummary: h.outcome_summary
        }))
      };
    }
  );

  /** Lists available Jan Sunwai appointment date/time slots and highlights already-booked times to prevent double booking. */
  app.get(
    '/api/v1/public/hearings/slots',
    {
      config: { access: { kind: 'public' } },
      schema: { querystring: z.object({ nodeId: nodeIdField, date: z.string().date() }).strict() }
    },
    async (req) => {
      const today = new Date().toISOString().slice(0, 10);
      if (req.query.date < today) throw new AppError('NP-JAN-0001', { date: req.query.date });
      const standardSlots = [
        { slot: '10:00-11:00', start: '10:00', end: '11:00' },
        { slot: '11:00-12:00', start: '11:00', end: '12:00' },
        { slot: '12:00-13:00', start: '12:00', end: '13:00' },
        { slot: '14:30-15:30', start: '14:30', end: '15:30' },
        { slot: '15:30-16:30', start: '15:30', end: '16:30' }
      ];
      const existing = await query<{ start_time: string | null; place: string; host_user_id: string | null }>(
        pools.forum,
        `SELECT to_char(COALESCE(start_time, (starts_at AT TIME ZONE 'Asia/Kolkata')::time), 'HH24:MI') AS start_time, place, host_user_id
           FROM forum.hearings
          WHERE node_id = $1 AND status IN ('SCHEDULED','IN_PROGRESS')
            AND COALESCE(hearing_date, (starts_at AT TIME ZONE 'Asia/Kolkata')::date) = $2::date`,
        [req.query.nodeId, req.query.date]
      );
      const bookedStarts = new Set(existing.rows.map((r) => r.start_time));
      return {
        date: req.query.date,
        nodeId: req.query.nodeId,
        slots: standardSlots.map((s) => ({
          ...s,
          available: !bookedStarts.has(s.start)
        }))
      };
    }
  );

  app.post(
    '/api/v1/forum/hearings',
    {
      config: { access: { kind: 'feature', feature: 'forum.hearings', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          titleEn: z.string().trim().min(3).max(240),
          titleHi: z.string().trim().min(3).max(240),
          hostTitle: z.string().trim().min(2).max(200),
          place: z.string().trim().min(3).max(300),
          startsAt: z.string().datetime(),
          maxSlots: z.number().int().min(1).max(500).default(30)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const id = await withTx(pools.forum, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO forum.hearings (node_id, title_en, title_hi, host_title, place, starts_at, max_slots, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
          [b.nodeId, b.titleEn, b.titleHi, b.hostTitle, b.place, b.startsAt, b.maxSlots, auth.userId]
        );
        await writeAudit(c, 'forum', {
          action: 'forum.hearing.scheduled', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'forum.hearings',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'hearing', targetId: ins.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  // Speaking slot booking discontinued per civic policy
  app.post(
    '/api/v1/forum/hearings/:id/book',
    { config: { access: { kind: 'public' } }, schema: { params: uuidParam } },
    async (_req, reply) => {
      void reply.status(410);
      return { error: { code: 'NP-FORUM-0003', message: 'Speaking slots have been removed; Jan Sunwais follow open floor format.' } };
    }
  );

  app.get(
    '/api/v1/public/hearings/requests',
    { config: { access: { kind: 'public' } }, schema: { querystring: z.object({ nodeId: nodeIdField }).strict() } },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{
        id: string; node_id: string; entity_id: string | null; department_name: string;
        title_en: string; title_hi: string; topic: string; proposed_place: string | null;
        preferred_window: string | null; requested_date: string | null; requested_time_slot: string | null;
        alt_date: string | null; alt_time_slot: string | null; assigned_hearing_date: string | null;
        assigned_start_time: string | null; assigned_end_time: string | null; virtual_meeting_url: string | null;
        confirmation_status: string; attendance_status: string; reschedule_history: unknown[];
        outcome: string | null; follow_up_actions: string | null;
        status: string; scheduled_hearing_id: string | null; created_at: string; supporters: string;
      }>(
        pools.forum,
        `SELECT hr.id, hr.node_id, hr.entity_id, hr.department_name, hr.title_en, hr.title_hi, hr.topic,
                hr.proposed_place, hr.preferred_window, hr.requested_date::text, hr.requested_time_slot,
                hr.alt_date::text, hr.alt_time_slot, hr.assigned_hearing_date::text, hr.assigned_start_time::text,
                hr.assigned_end_time::text, hr.virtual_meeting_url, hr.confirmation_status, hr.attendance_status,
                hr.reschedule_history, hr.outcome, hr.follow_up_actions,
                hr.status, hr.scheduled_hearing_id, hr.created_at,
                (SELECT count(*)::text FROM forum.hearing_request_supports s WHERE s.request_id = hr.id) AS supporters
           FROM forum.hearing_requests hr
          WHERE hr.node_id = ANY($1::text[])
          ORDER BY (SELECT count(*) FROM forum.hearing_request_supports s WHERE s.request_id = hr.id) DESC, hr.created_at DESC
          LIMIT 100`,
        [subtree]
      );
      return {
        requests: r.rows.map((x) => ({
          id: x.id, nodeId: x.node_id, entityId: x.entity_id, departmentName: x.department_name,
          titleEn: x.title_en, titleHi: x.title_hi, topic: x.topic, proposedPlace: x.proposed_place,
          preferredWindow: x.preferred_window, requestedDate: x.requested_date, requestedTimeSlot: x.requested_time_slot,
          altDate: x.alt_date, altTimeSlot: x.alt_time_slot, assignedHearingDate: x.assigned_hearing_date,
          assignedStartTime: x.assigned_start_time, assignedEndTime: x.assigned_end_time,
          virtualMeetingUrl: x.virtual_meeting_url, confirmationStatus: x.confirmation_status,
          attendanceStatus: x.attendance_status, rescheduleHistory: x.reschedule_history,
          outcome: x.outcome, followUpActions: x.follow_up_actions,
          status: x.status, scheduledHearingId: x.scheduled_hearing_id,
          supporters: Number(x.supporters), createdAt: x.created_at
        }))
      };
    }
  );

  app.post(
    '/api/v1/public/hearings/requests',
    {
      config: { access: { kind: 'public' } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          entityId: z.string().uuid().optional(),
          departmentName: z.string().trim().min(2).max(200),
          titleEn: z.string().trim().min(3).max(240),
          titleHi: z.string().trim().min(3).max(240).optional(),
          topic: z.string().trim().min(5).max(2000),
          proposedPlace: z.string().trim().max(300).optional(),
          preferredWindow: z.string().trim().max(120).optional(),
          requestedDate: z.string().date().optional(),
          requestedTimeSlot: z.string().trim().max(40).optional(),
          altDate: z.string().date().optional(),
          altTimeSlot: z.string().trim().max(40).optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const actor = await resolveActor(req, deps);
      const b = req.body;
      policy.node(b.nodeId);
      const today = new Date().toISOString().slice(0, 10);
      if (b.requestedDate && b.requestedDate < today) throw new AppError('NP-JAN-0001', { requestedDate: b.requestedDate });
      if (b.altDate && b.altDate < today) throw new AppError('NP-JAN-0001', { altDate: b.altDate });
      const ref = actor.kind === 'CITIZEN'
        ? `cit:${actor.citizen.citizenId}`
        : actor.kind === 'STAFF'
          ? `staff:${actor.auth.userId}`
          : anonRef(ipKey, 'forum-hearing', req.ip);
      const windowLabel = b.preferredWindow ?? (b.requestedDate ? `${b.requestedDate} ${b.requestedTimeSlot ?? ''}`.trim() : null);
      const id = await withTx(pools.forum, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO forum.hearing_requests
             (node_id, entity_id, department_name, title_en, title_hi, topic, proposed_place, preferred_window,
              requested_date, requested_time_slot, alt_date, alt_time_slot, created_by_ref)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10,$11::date,$12,$13) RETURNING id`,
          [
            b.nodeId, b.entityId ?? null, scrubPersonalData(b.departmentName).scrubbed,
            scrubPersonalData(b.titleEn).scrubbed, scrubPersonalData(b.titleHi ?? b.titleEn).scrubbed,
            scrubPersonalData(b.topic).scrubbed, b.proposedPlace ?? null, windowLabel,
            b.requestedDate ?? null, b.requestedTimeSlot ?? null, b.altDate ?? null, b.altTimeSlot ?? null, ref
          ]
        );
        await c.query('INSERT INTO forum.hearing_request_supports (request_id, person_ref) VALUES ($1,$2) ON CONFLICT DO NOTHING', [ins.rows[0]!.id, ref]);
        await writeAudit(c, 'forum', {
          action: 'forum.hearing.requested', actorId: actor.kind === 'STAFF' ? actor.auth.userId : null,
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'hearing_request', targetId: ins.rows[0]!.id,
          ip: actor.kind === 'STAFF' ? req.ip : null, detail: { departmentName: b.departmentName, requestedDate: b.requestedDate ?? null }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id, status: 'REQUESTED', confirmationStatus: 'PENDING' };
    }
  );

  app.post(
    '/api/v1/public/hearings/requests/:id/support',
    { config: { access: { kind: 'public' } }, schema: { params: uuidParam } },
    async (req) => {
      const actor = await resolveActor(req, deps);
      const ref = actor.kind === 'CITIZEN'
        ? `cit:${actor.citizen.citizenId}`
        : actor.kind === 'STAFF'
          ? `staff:${actor.auth.userId}`
          : anonRef(ipKey, 'forum-hearing', req.ip);
      const ex = await query(pools.forum, 'SELECT 1 FROM forum.hearing_requests WHERE id = $1', [req.params.id]);
      if (!ex.rowCount) throw new AppError('NP-FORUM-0001', { id: req.params.id });
      await query(pools.forum, 'INSERT INTO forum.hearing_request_supports (request_id, person_ref) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.params.id, ref]);
      const cnt = await query<{ n: string }>(pools.forum, 'SELECT count(*)::text AS n FROM forum.hearing_request_supports WHERE request_id = $1', [req.params.id]);
      return { ok: true, supporters: Number(cnt.rows[0]?.n ?? 1) };
    }
  );

  app.post(
    '/api/v1/forum/hearings/requests/:id/approve',
    {
      config: { access: { kind: 'feature', feature: 'forum.hearings', action: 'create', node: recordScope(policy, (req) => nodeOfHearingRequest((req.params as { id: string }).id)) } },
      schema: {
        params: uuidParam,
        body: z.object({
          place: z.string().trim().min(3).max(300),
          startsAt: z.string().datetime(),
          hearingDate: z.string().date().optional(),
          startTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
          endTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
          virtualMeetingUrl: z.string().url().optional(),
          assignedOfficerUserId: z.string().uuid().optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const startDate = new Date(b.startsAt);
      if (startDate.getTime() < Date.now() - 3600_000) throw new AppError('NP-JAN-0001', { startsAt: b.startsAt });
      const out = await withTx(pools.forum, async (c) => {
        const hr = await c.query<{ id: string; node_id: string; department_name: string; title_en: string; title_hi: string; status: string }>(
          'SELECT id, node_id, department_name, title_en, title_hi, status FROM forum.hearing_requests WHERE id = $1 FOR UPDATE',
          [req.params.id]
        );
        const r = hr.rows[0];
        if (!r) throw new AppError('NP-FORUM-0001', { id: req.params.id });
        if (r.status !== 'REQUESTED') throw new AppError('NP-JAN-0002', { status: r.status });
        // Prevent double booking at the same node/place/date/time window.
        const hDate = b.hearingDate ?? b.startsAt.slice(0, 10);
        const hStart = b.startTime ?? b.startsAt.slice(11, 16);
        const clash = await c.query(
          `SELECT 1 FROM forum.hearings
            WHERE node_id = $1 AND status IN ('SCHEDULED','IN_PROGRESS')
              AND COALESCE(hearing_date, (starts_at AT TIME ZONE 'UTC')::date) = $2::date
              AND to_char(COALESCE(start_time, (starts_at AT TIME ZONE 'UTC')::time), 'HH24:MI') = $3
              AND (place = $4 OR ($5::uuid IS NOT NULL AND host_user_id = $5::uuid))
            LIMIT 1`,
          [r.node_id, hDate, hStart, b.place, b.assignedOfficerUserId ?? null]
        );
        if (clash.rowCount) throw new AppError('NP-JAN-0002', { hDate, hStart, place: b.place });

        const ins = await c.query<{ id: string }>(
          `INSERT INTO forum.hearings
             (node_id, title_en, title_hi, host_title, place, starts_at, hearing_date, start_time, end_time, virtual_meeting_url, host_user_id, max_slots, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8::time,$9::time,$10,$11,30,$12) RETURNING id`,
          [
            r.node_id, r.title_en, r.title_hi, r.department_name, b.place, b.startsAt,
            hDate, hStart, b.endTime ?? null, b.virtualMeetingUrl ?? null, b.assignedOfficerUserId ?? auth.userId, auth.userId
          ]
        );
        await c.query(
          `UPDATE forum.hearing_requests
              SET status = 'SCHEDULED', scheduled_hearing_id = $2,
                  assigned_hearing_date = $3::date, assigned_start_time = $4::time, assigned_end_time = $5::time,
                  virtual_meeting_url = $6, assigned_officer_user_id = $7, confirmation_status = 'CONFIRMED'
            WHERE id = $1`,
          [r.id, ins.rows[0]!.id, hDate, hStart, b.endTime ?? null, b.virtualMeetingUrl ?? null, b.assignedOfficerUserId ?? auth.userId]
        );
        return { requestId: r.id, hearingId: ins.rows[0]!.id, status: 'SCHEDULED', confirmationStatus: 'CONFIRMED' };
      });
      void reply.status(201);
      return out;
    }
  );

  /** Reschedules or declines a Jan Sunwai hearing request with full scheduling history. */
  app.post(
    '/api/v1/forum/hearings/requests/:id/manage',
    {
      config: { access: { kind: 'feature', feature: 'forum.hearings', action: 'update', node: recordScope(policy, (req) => nodeOfHearingRequest((req.params as { id: string }).id)) } },
      schema: {
        params: uuidParam,
        body: z.object({
          action: z.enum(['RESCHEDULE', 'DECLINE']),
          assignedHearingDate: z.string().date().optional(),
          assignedStartTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
          assignedEndTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
          reason: z.string().trim().min(3).max(500)
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      await withTx(pools.forum, async (c) => {
        const cur = await c.query<{ reschedule_history: unknown[]; node_id: string }>(
          'SELECT reschedule_history, node_id FROM forum.hearing_requests WHERE id = $1 FOR UPDATE',
          [req.params.id]
        );
        if (!cur.rows[0]) throw new AppError('NP-FORUM-0001', { id: req.params.id });
        const hist = [...(cur.rows[0].reschedule_history ?? []), { at: new Date().toISOString(), by: auth.userId, ...b }];
        if (b.action === 'DECLINE') {
          await c.query(
            `UPDATE forum.hearing_requests SET status = 'DECLINED', confirmation_status = 'DECLINED', reschedule_history = $2::jsonb WHERE id = $1`,
            [req.params.id, JSON.stringify(hist)]
          );
        } else {
          await c.query(
            `UPDATE forum.hearing_requests
                SET assigned_hearing_date = COALESCE($2::date, assigned_hearing_date),
                    assigned_start_time = COALESCE($3::time, assigned_start_time),
                    assigned_end_time = COALESCE($4::time, assigned_end_time),
                    confirmation_status = 'RESCHEDULED',
                    reschedule_history = $5::jsonb
              WHERE id = $1`,
            [req.params.id, b.assignedHearingDate ?? null, b.assignedStartTime ?? null, b.assignedEndTime ?? null, JSON.stringify(hist)]
          );
        }
        await writeAudit(c, 'forum', {
          action: `forum.hearing_request.${b.action.toLowerCase()}`,
          actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'forum.hearings',
          scopePath: policy.pathOf(cur.rows[0].node_id).join('.'), targetType: 'hearing_request', targetId: req.params.id, ip: req.ip, detail: b
        });
      });
      return { ok: true, id: req.params.id, action: b.action };
    }
  );

  /** Updates live hearing status (`IN_PROGRESS`, `COMPLETED`, `CANCELLED`) & records outcome + follow-up actions. */
  app.patch(
    '/api/v1/forum/hearings/:id/status',
    {
      config: { access: { kind: 'feature', feature: 'forum.hearings', action: 'update', node: recordScope(policy, (req) => nodeOfHearing((req.params as { id: string }).id)) } },
      schema: {
        params: uuidParam,
        body: z.object({
          status: z.enum(['SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']),
          outcomeSummary: z.string().trim().max(2000).optional(),
          followUpActions: z.string().trim().max(2000).optional()
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      await withTx(pools.forum, async (c) => {
        const up = await c.query(
          `UPDATE forum.hearings SET status = $2, outcome_summary = COALESCE($3, outcome_summary), follow_up_actions = COALESCE($4, follow_up_actions) WHERE id = $1`,
          [req.params.id, b.status, b.outcomeSummary ?? null, b.followUpActions ?? null]
        );
        if (!up.rowCount) throw new AppError('NP-FORUM-0001', { id: req.params.id });
        await writeAudit(c, 'forum', {
          action: 'forum.hearing.status_updated', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'forum.hearings',
          targetType: 'hearing', targetId: req.params.id, ip: req.ip, detail: b
        });
      });
      return { ok: true, id: req.params.id, status: b.status };
    }
  );

  app.get(
    '/api/v1/public/promises',
    { config: { access: { kind: 'public' } }, schema: { querystring: z.object({ nodeId: nodeIdField }).strict() } },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{ id: string; node_id: string; made_by_kind: string; made_at_kind: string; text: string; due_on: string; status: string }>(
        pools.forum,
        'SELECT id, node_id, made_by_kind, made_at_kind, text, due_on::text, status FROM forum.promises WHERE node_id = ANY($1::text[]) ORDER BY due_on ASC LIMIT 200',
        [subtree]
      );
      return {
        promises: r.rows.map((p) => ({
          id: p.id, nodeId: p.node_id, madeByKind: p.made_by_kind, madeAtKind: p.made_at_kind, text: p.text, dueOn: p.due_on, status: p.status
        }))
      };
    }
  );

  app.post(
    '/api/v1/forum/promises',
    {
      config: { access: { kind: 'feature', feature: 'forum.threads', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          madeByKind: z.enum(['OFFICER', 'REPRESENTATIVE', 'COUNCIL', 'PARTY']),
          madeAtKind: z.enum(['HEARING', 'COUNCIL', 'DESK']),
          text: z.string().trim().min(5).max(2000),
          dueOn: z.string().date()
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const id = await withTx(pools.forum, async (c) => {
        const ins = await c.query<{ id: string }>(
          'INSERT INTO forum.promises (node_id, made_by_kind, made_by_ref, made_at_kind, text, due_on) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
          [b.nodeId, b.madeByKind, auth.userId, b.madeAtKind, scrubPersonalData(b.text).scrubbed, b.dueOn]
        );
        await writeAudit(c, 'forum', {
          action: 'forum.promise.recorded', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'forum.threads',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'promise', targetId: ins.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );
}
