/**
 * Advisory AI/NLP triage & semantic clustering (`intel`, Phase 9, non-binding advisory_only = true).
 *
 *   POST  /api/v1/intel/predict
 *   GET   /api/v1/intel/predictions?nodeId=
 *   PATCH /api/v1/intel/predictions/:id/feedback
 *   POST  /api/v1/intel/clusters/build
 *   GET   /api/v1/intel/clusters?nodeId=
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const uuidParam = z.object({ id: z.string().uuid() }).strict();

interface TopicRule {
  category: string;
  deptCode: string;
  re: RegExp;
}

export const TOPIC_RULES: readonly TopicRule[] = [
  { category: 'WATER_SUPPLY', deptCode: 'PHED', re: /\b(water|handpump|pipeline|tap|borewell|drinking|जल|पानी|हैंडपंप|नल)\b/i },
  { category: 'ROADS_DRAINAGE', deptCode: 'PWD', re: /\b(road|pothole|bridge|culvert|drain|nala|सड़क|गड्ढा|नाली|पुलिया)\b/i },
  { category: 'ELECTRICITY', deptCode: 'POWER', re: /\b(power|transformer|electric|voltage|outage|बिजली|ट्रांसफार्मर|वोल्टेज)\b/i },
  { category: 'SANITATION', deptCode: 'ULB_SAN', re: /\b(garbage|waste|sewer|toilet|clean|कचरा|सफाई|शौचालय)\b/i },
  { category: 'HEALTH_MEDICAL', deptCode: 'HEALTH', re: /\b(hospital|clinic|medicine|doctor|vaccine|अस्पताल|दवा|डॉक्टर)\b/i },
  { category: 'SOCIAL_WELFARE', deptCode: 'REVENUE', re: /\b(pension|ration|certificate|scholarship|पेंशन|राशन|प्रमाण)\b/i }
];

const URGENCY_RE = /\b(urgent|days|no water|collapsed|broken|hazardous|तुरंत|खतरा|टूटा|बंद)\b/gi;

export function analyzeText(subject: string, summaryScrubbed: string) {
  const combined = `${subject} ${summaryScrubbed}`;
  let best: TopicRule = { category: 'GENERAL_CIVIC', deptCode: 'GENERAL', re: /.*/ };
  let bestHits = 0;
  const entities: Array<{ kind: string; token: string }> = [];

  for (const rule of TOPIC_RULES) {
    const m = combined.match(new RegExp(rule.re.source, 'gi')) ?? [];
    if (m.length > bestHits) {
      bestHits = m.length;
      best = rule;
    }
    for (const hit of m.slice(0, 3)) {
      entities.push({ kind: rule.category, token: hit.toLowerCase() });
    }
  }
  const urgMatches = combined.match(URGENCY_RE) ?? [];
  for (const u of urgMatches.slice(0, 3)) entities.push({ kind: 'URGENCY_SIGNAL', token: u.toLowerCase() });

  const confidence = Number(Math.min(0.96, Math.max(0.45, 0.52 + bestHits * 0.14 + Math.min(2, urgMatches.length) * 0.06)).toFixed(3));
  return { category: best.category, deptCode: best.deptCode, confidence, entities };
}

export function tokenize(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/\[[a-z_]+\]/g, ' ')
      .split(/[\s,.;:!?()\-/"']+/)
      .filter((w) => w.length >= 3)
  );
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

export function registerIntelRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  app.post(
    '/api/v1/intel/predict',
    {
      config: { access: { kind: 'feature', feature: 'intel.insights', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          grievanceId: z.string().uuid(),
          modelVersion: z.string().trim().min(2).max(40).default('lexicon-v1')
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const g = await query<{ id: string; node_id: string; subject: string; summary_scrubbed: string | null }>(
        pools.intel,
        'SELECT id, node_id, subject, summary_scrubbed FROM intake.grievances WHERE id = $1',
        [b.grievanceId]
      );
      if (!g.rows[0]) throw new AppError('NP-CASE-0001', { grievanceId: b.grievanceId });
      if (!policy.subtree(b.nodeId, 5000).includes(g.rows[0].node_id)) throw new AppError('NP-POL-0001', { grievanceId: b.grievanceId });

      const analyzed = analyzeText(g.rows[0].subject, g.rows[0].summary_scrubbed ?? '');
      const predId = await withTx(pools.intel, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO intel.predictions
             (grievance_id, model_version, suggested_category, suggested_dept_code, confidence, entities, advisory_only)
           VALUES ($1,$2,$3,$4,$5,$6,true) RETURNING id`,
          [g.rows[0]!.id, b.modelVersion, analyzed.category, analyzed.deptCode, analyzed.confidence, JSON.stringify(analyzed.entities)]
        );
        await writeAudit(c, 'intel', {
          action: 'intel.predict', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'intel.insights',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'intel_prediction', targetId: ins.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { grievanceId: b.grievanceId, category: analyzed.category }
        });
        return ins.rows[0]!.id;
      });
      return reply.code(201).send({
        id: predId,
        grievanceId: b.grievanceId,
        modelVersion: b.modelVersion,
        suggestedCategory: analyzed.category,
        suggestedDeptCode: analyzed.deptCode,
        confidence: analyzed.confidence,
        entities: analyzed.entities,
        advisoryOnly: true
      });
    }
  );

  app.get(
    '/api/v1/intel/predictions',
    {
      config: { access: { kind: 'feature', feature: 'intel.insights', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField, grievanceId: z.string().uuid().optional() }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{
        id: string; grievance_id: string; model_version: string; suggested_category: string;
        suggested_dept_code: string | null; confidence: string; entities: unknown;
        advisory_only: boolean; accepted_by_staff: boolean | null; created_at: string;
      }>(
        pools.intel,
        `SELECT p.id, p.grievance_id, p.model_version, p.suggested_category, p.suggested_dept_code,
                p.confidence::text, p.entities, p.advisory_only, p.accepted_by_staff, p.created_at
           FROM intel.predictions p
           JOIN intake.grievances g ON g.id = p.grievance_id
          WHERE g.node_id = ANY($1::text[])
            AND ($2::uuid IS NULL OR p.grievance_id = $2)
          ORDER BY p.created_at DESC LIMIT 100`,
        [subtree, req.query.grievanceId ?? null]
      );
      return {
        predictions: r.rows.map((p) => ({
          id: p.id, grievanceId: p.grievance_id, modelVersion: p.model_version,
          suggestedCategory: p.suggested_category, suggestedDeptCode: p.suggested_dept_code,
          confidence: Number(p.confidence), entities: p.entities, advisoryOnly: p.advisory_only,
          acceptedByStaff: p.accepted_by_staff, createdAt: p.created_at
        }))
      };
    }
  );

  app.patch(
    '/api/v1/intel/predictions/:id/feedback',
    {
      config: { access: { kind: 'feature', feature: 'intel.insights', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: { params: uuidParam, body: z.object({ nodeId: nodeIdField, acceptedByStaff: z.boolean() }).strict() }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      const upd = await withTx(pools.intel, async (c) => {
        const cur = await c.query<{ id: string; node_id: string }>(
          'SELECT p.id, g.node_id FROM intel.predictions p JOIN intake.grievances g ON g.id = p.grievance_id WHERE p.id = $1 FOR UPDATE',
          [req.params.id]
        );
        if (!cur.rows[0]) throw new AppError('NP-CASE-0001', { id: req.params.id });
        if (!policy.subtree(b.nodeId, 5000).includes(cur.rows[0].node_id)) throw new AppError('NP-POL-0001', { id: req.params.id });
        const u = await c.query<{ id: string }>(
          'UPDATE intel.predictions SET accepted_by_staff = $2 WHERE id = $1 RETURNING id',
          [req.params.id, b.acceptedByStaff]
        );
        await writeAudit(c, 'intel', {
          action: 'intel.feedback', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'intel.insights',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'intel_prediction', targetId: req.params.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { acceptedByStaff: b.acceptedByStaff }
        });
        return u.rows[0]!;
      });
      return { id: upd.id, acceptedByStaff: b.acceptedByStaff };
    }
  );

  app.post(
    '/api/v1/intel/clusters/build',
    {
      config: { access: { kind: 'feature', feature: 'intel.insights', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          minSimilarity: z.number().min(0.1).max(0.95).default(0.2)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const subtree = policy.subtree(b.nodeId, 5000);
      const gr = await query<{ id: string; subject: string; summary_scrubbed: string | null }>(
        pools.intel,
        `SELECT id, subject, summary_scrubbed FROM intake.grievances
          WHERE node_id = ANY($1::text[])
          ORDER BY created_at DESC LIMIT 150`,
        [subtree]
      );
      if (gr.rows.length === 0) return reply.code(201).send({ createdClusters: [] });

      const items = gr.rows.map((row) => ({
        id: row.id,
        category: analyzeText(row.subject, row.summary_scrubbed ?? '').category,
        tokens: tokenize(`${row.subject} ${row.summary_scrubbed ?? ''}`)
      }));

      // Group items by shared predicted topic and Jaccard similarity to seed
      const groups: Array<{ category: string; members: Array<{ id: string; sim: number }> }> = [];
      const byCat = new Map<string, typeof items>();
      for (const it of items) {
        const list = byCat.get(it.category) ?? [];
        list.push(it);
        byCat.set(it.category, list);
      }
      for (const [category, list] of byCat) {
        const seed = list[0]!;
        const members = list
          .map((it) => ({
            id: it.id,
            sim: Number((it.id === seed.id ? 1 : jaccard(seed.tokens, it.tokens)).toFixed(3))
          }))
          .filter((m) => m.sim >= b.minSimilarity);
        if (members.length > 0) groups.push({ category, members });
      }

      const createdClusters: Array<{ id: string; topicLabel: string; memberCount: number; severity: string }> = [];
      await withTx(pools.intel, async (c) => {
        for (const g of groups) {
          const sev = g.members.length >= 20 ? 'CRITICAL' : g.members.length >= 10 ? 'HIGH' : g.members.length >= 3 ? 'MEDIUM' : 'LOW';
          const cl = await c.query<{ id: string }>(
            'INSERT INTO intel.clusters (node_id, topic_label, severity, member_count) VALUES ($1,$2,$3,$4) RETURNING id',
            [b.nodeId, g.category, sev, g.members.length]
          );
          const cid = cl.rows[0]!.id;
          for (const m of g.members) {
            await c.query(
              'INSERT INTO intel.cluster_members (cluster_id, grievance_id, similarity) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
              [cid, m.id, m.sim]
            );
          }
          createdClusters.push({ id: cid, topicLabel: g.category, memberCount: g.members.length, severity: sev });
        }
        await writeAudit(c, 'intel', {
          action: 'intel.clusters_build', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'intel.insights',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'intel_cluster_batch', targetId: b.nodeId,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { count: createdClusters.length }
        });
      });

      return reply.code(201).send({ createdClusters });
    }
  );

  app.get(
    '/api/v1/intel/clusters',
    {
      config: { access: { kind: 'feature', feature: 'intel.insights', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{ id: string; node_id: string; topic_label: string; severity: string; member_count: number; created_at: string }>(
        pools.intel,
        'SELECT id, node_id, topic_label, severity, member_count, created_at FROM intel.clusters WHERE node_id = ANY($1::text[]) ORDER BY created_at DESC LIMIT 50',
        [subtree]
      );
      return {
        clusters: r.rows.map((c) => ({
          id: c.id, nodeId: c.node_id, topicLabel: c.topic_label, severity: c.severity,
          memberCount: c.member_count, createdAt: c.created_at
        }))
      };
    }
  );
}
