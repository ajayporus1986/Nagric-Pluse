/**
 * Bilingual role training & certification routes (`learn`, Phase 7, spec F38).
 *
 *   GET  /api/v1/learn/courses?role=         active training courses + caller progress
 *   POST /api/v1/learn/courses/:code/submit  submit quiz answers; server computes score
 *   GET  /api/v1/learn/my-completions        caller's passed/attempted courses
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { callerScope } from '../http/scope.js';

export function registerLearnRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  // Scope note: courses are global and every completion row is keyed on the
  // caller's own user id, so no route here reaches another area's data and
  // `callerScope` is correct. It replaces `assignments[0]` only to stop the
  // checked node varying per request.

  app.get(
    '/api/v1/learn/courses',
    {
      config: { access: { kind: 'feature', feature: 'learn.courses', action: 'view', node: (req) => callerScope(policy, req) } },
      schema: { querystring: z.object({ role: z.string().max(60).optional() }).strict() }
    },
    async (req) => {
      const auth = authOf(req);
      const r = await query<{
        id: string; code: string; role: string; version: number; title_en: string; title_hi: string;
        modules: unknown; quiz: { qEn: string; qHi: string; choicesEn: string[]; choicesHi: string[] }[];
        pass_score: number; score: number | null; passed: boolean | null; completed_at: string | null;
      }>(
        pools.learn,
        `SELECT c.id, c.code, c.role, c.version, c.title_en, c.title_hi, c.modules, c.quiz, c.pass_score,
                comp.score, comp.passed, comp.completed_at
           FROM learn.courses c
           LEFT JOIN learn.completions comp ON comp.course_id = c.id AND comp.user_id = $1
          WHERE c.active AND ($2::text IS NULL OR c.role = $2)
          ORDER BY c.role, c.code`,
        [auth.userId, req.query.role ?? null]
      );
      return {
        courses: r.rows.map((c) => ({
          id: c.id, code: c.code, role: c.role, version: c.version, titleEn: c.title_en, titleHi: c.title_hi,
          modules: c.modules,
          // Never expose answerIndex in the GET list!
          quiz: (c.quiz ?? []).map((q) => ({ qEn: q.qEn, qHi: q.qHi, choicesEn: q.choicesEn, choicesHi: q.choicesHi })),
          passScore: c.pass_score,
          completion: c.completed_at ? { score: c.score!, passed: Boolean(c.passed), completedAt: c.completed_at } : null
        }))
      };
    }
  );

  app.post(
    '/api/v1/learn/courses/:code/submit',
    {
      config: { access: { kind: 'feature', feature: 'learn.courses', action: 'create', node: (req) => callerScope(policy, req) } },
      schema: {
        params: z.object({ code: z.string().regex(/^[A-Z0-9_]{3,60}$/) }).strict(),
        body: z.object({ answers: z.array(z.number().int().min(0).max(20)).max(50) }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const cRes = await query<{
        id: string; code: string; pass_score: number; quiz: { answerIndex: number }[];
      }>(
        pools.learn,
        'SELECT id, code, pass_score, quiz FROM learn.courses WHERE code = $1 AND active',
        [req.params.code]
      );
      const course = cRes.rows[0];
      if (!course) throw new AppError('NP-LEARN-0001', { code: req.params.code });

      const quiz = course.quiz ?? [];
      let correct = 0;
      for (let i = 0; i < quiz.length; i++) {
        if (req.body.answers[i] === quiz[i]!.answerIndex) correct++;
      }
      const score = quiz.length === 0 ? 100 : Math.round((correct / quiz.length) * 100);
      const passed = score >= course.pass_score;

      await withTx(pools.learn, async (c) => {
        await c.query(
          `INSERT INTO learn.completions (user_id, course_id, score, passed, completed_at)
           VALUES ($1,$2,$3,$4,now())
           ON CONFLICT (user_id, course_id) DO UPDATE SET score = GREATEST(learn.completions.score, EXCLUDED.score),
             passed = learn.completions.passed OR EXCLUDED.passed, completed_at = now()`,
          [auth.userId, course.id, score, passed]
        );
        await writeAudit(c, 'learn', {
          action: 'learn.course.submitted', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'learn.courses',
          targetType: 'learn_course', targetId: course.id, decision: req.decision?.decision ?? null, ip: req.ip,
          detail: { code: course.code, score, passed }
        });
      });

      return { code: course.code, score, passed, passScore: course.pass_score };
    }
  );

  app.get(
    '/api/v1/learn/my-completions',
    { config: { access: { kind: 'feature', feature: 'learn.courses', action: 'view', node: (req) => callerScope(policy, req) } } },
    async (req) => {
      const auth = authOf(req);
      const r = await query<{ code: string; role: string; title_en: string; title_hi: string; score: number; passed: boolean; completed_at: string }>(
        pools.learn,
        `SELECT c.code, c.role, c.title_en, c.title_hi, comp.score, comp.passed, comp.completed_at
           FROM learn.completions comp JOIN learn.courses c ON c.id = comp.course_id
          WHERE comp.user_id = $1 ORDER BY comp.completed_at DESC`,
        [auth.userId]
      );
      return {
        completions: r.rows.map((x) => ({
          code: x.code, role: x.role, titleEn: x.title_en, titleHi: x.title_hi,
          score: x.score, passed: x.passed, completedAt: x.completed_at
        }))
      };
    }
  );
}
