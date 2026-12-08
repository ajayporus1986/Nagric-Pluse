/**
 * Civic bridge and public unanswered ledger (`bridge`, Phase 6, spec F109 / F111).
 *
 *   GET  /api/v1/bridge/channels?nodeId=       public cited official channels directory
 *   POST /api/v1/bridge/packs                  generate consent-recorded submission pack (never auto-submits)
 *   POST /api/v1/bridge/packs/:id/reference    record official portal reference submitted by citizen/agent
 *   POST /api/v1/bridge/references/:id/reply   record official reply received
 *   GET  /api/v1/public/unanswered?nodeId=     public unanswered ledger past statutory deadline
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import { moduleRateLimit } from '../db/module-rate-limit.js';
import type { App, AppDeps } from '../http/app.js';
import { resolveActor, staffMay } from '../http/actor.js';
import { scrubPersonalData } from '../intake/scrub.js';
import { safeEqual, sha256 } from '../security/crypto.js';
import { ipBucket, ipPseudonymKey } from '../security/pseudonym.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const uuidParam = z.object({ id: z.string().uuid() }).strict();

export function registerBridgeRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;
  // A rate-limit bucket keyed on an unkeyed hash of the client IP, stored with a
  // window_start in the same schema as the records themselves, is a reversible
  // log of who was here and when: the whole IPv4 space hashes in minutes. The
  // keyed pseudonym in security/pseudonym.ts is what crypto.ts and
  // iam/rate-limit.ts already mandate for any low-entropy identifier.
  const ipKey = ipPseudonymKey(deps.ring);


  app.get(
    '/api/v1/bridge/channels',
    {
      config: { access: { kind: 'public' } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const path = policy.pathOf(req.query.nodeId);
      const r = await query<{
        id: string; node_id: string; office_id: string | null; entity_code: string | null;
        channel_kind: string; address_or_url: string; source_citation: string; verified_at: string;
      }>(
        pools.bridge,
        `SELECT id, node_id, office_id, entity_code, channel_kind, address_or_url, source_citation, verified_at
           FROM bridge.official_channels WHERE active AND node_id = ANY($1::text[]) ORDER BY node_id, channel_kind`,
        [path]
      );
      return {
        channels: r.rows.map((c) => ({
          id: c.id, nodeId: c.node_id, officeId: c.office_id, entityCode: c.entity_code,
          channelKind: c.channel_kind, addressOrUrl: c.address_or_url, sourceCitation: c.source_citation, verifiedAt: c.verified_at
        }))
      };
    }
  );

  app.post(
    '/api/v1/bridge/packs',
    {
      config: { access: { kind: 'public' } },
      schema: {
        body: z.object({
          grievanceId: z.string().uuid(),
          channelId: z.string().uuid(),
          lang: z.enum(['hi', 'en']).default('hi'),
          consentConfirmed: z.boolean(),
          receiptSecret: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const b = req.body;
      if (!b.consentConfirmed) throw new AppError('NP-BRIDGE-0004', {});
      await moduleRateLimit(pools.bridge, 'bridge', ipBucket(ipKey, 'bridge-pack', req.ip), 60, 3600);
      const actor = await resolveActor(req, deps);

      const gRes = await query<{
        id: string; reference_code: string; node_id: string; citizen_id: string | null; receipt_hash: Buffer | null;
        subject: string; summary_scrubbed: string | null;
      }>(
        pools.bridge,
        'SELECT id, reference_code, node_id, citizen_id, receipt_hash, subject, summary_scrubbed FROM intake.grievances WHERE id = $1',
        [b.grievanceId]
      );
      const gr = gRes.rows[0];
      if (!gr) throw new AppError('NP-INTAKE-0001', {});

      const allowed =
        (actor.kind === 'CITIZEN' && gr.citizen_id === actor.citizen.citizenId) ||
        (actor.kind === 'STAFF' && staffMay(deps, actor.auth, 'bridge.packs', 'create', gr.node_id)) ||
        Boolean(b.receiptSecret && gr.receipt_hash && safeEqual(sha256(b.receiptSecret), gr.receipt_hash));
      if (!allowed) throw new AppError('NP-POL-0001', { reason: 'not allowed to generate bridge pack for this complaint' });

      const chRes = await query<{
        id: string; node_id: string; channel_kind: string; address_or_url: string; source_citation: string;
      }>(
        pools.bridge,
        'SELECT id, node_id, channel_kind, address_or_url, source_citation FROM bridge.official_channels WHERE id = $1 AND active',
        [b.channelId]
      );
      const ch = chRes.rows[0];
      if (!ch || !policy.pathOf(gr.node_id).includes(ch.node_id)) throw new AppError('NP-BRIDGE-0001', { channelId: b.channelId });

      const cleanSubj = scrubPersonalData(gr.subject).scrubbed;
      const cleanSum = gr.summary_scrubbed ?? cleanSubj;
      const bodyRendered = b.lang === 'hi'
        ? `नागरिक ब्रिज सबमिशन पैक (${gr.reference_code})\nआधिकारिक माध्यम: ${ch.channel_kind} — ${ch.address_or_url}\nस्रोत: ${ch.source_citation}\nविषय: ${cleanSubj}\nसारांश: ${cleanSum}`
        : `Citizen Bridge Submission Pack (${gr.reference_code})\nOfficial Channel: ${ch.channel_kind} — ${ch.address_or_url}\nSource: ${ch.source_citation}\nSubject: ${cleanSubj}\nSummary: ${cleanSum}`;

      const actorKind = actor.kind === 'CITIZEN' ? 'CITIZEN' : actor.kind === 'STAFF' ? 'STAFF' : 'ANONYMOUS';
      const actorId = actor.kind === 'CITIZEN' ? actor.citizen.citizenId : actor.kind === 'STAFF' ? actor.auth.userId : null;

      const id = await withTx(pools.bridge, async (c) => {
        const r = await c.query<{ id: string }>(
          `INSERT INTO bridge.packs (grievance_id, channel_id, node_id, lang, body_rendered, created_by_kind, created_by_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
          [gr.id, ch.id, gr.node_id, b.lang, bodyRendered, actorKind, actorId]
        );
        await writeAudit(c, 'bridge', {
          action: 'bridge.pack.created', actorId, featureCode: 'bridge.packs',
          scopePath: policy.pathOf(gr.node_id).join('.'), targetType: 'bridge_pack', targetId: r.rows[0]!.id,
          ip: actorKind === 'ANONYMOUS' ? null : req.ip, detail: { grievanceId: gr.id, channelKind: ch.channel_kind }
        });
        return r.rows[0]!.id;
      });
      void reply.status(201);
      return { id, bodyRendered, channel: { kind: ch.channel_kind, addressOrUrl: ch.address_or_url, sourceCitation: ch.source_citation } };
    }
  );

  app.post(
    '/api/v1/bridge/packs/:id/reference',
    {
      config: { access: { kind: 'public' } },
      schema: {
        params: uuidParam,
        body: z.object({
          officialReference: z.string().trim().min(2).max(120),
          submittedOn: z.string().date().optional(),
          statutoryDueOn: z.string().date().optional(),
          submittedByKind: z.enum(['CITIZEN', 'AGENT', 'VOLUNTEER']).default('CITIZEN'),
          receiptSecret: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const b = req.body;
      const actor = await resolveActor(req, deps);
      const pRes = await query<{ id: string; grievance_id: string; node_id: string; citizen_id: string | null; receipt_hash: Buffer | null }>(
        pools.bridge,
        `SELECT p.id, p.grievance_id, p.node_id, g.citizen_id, g.receipt_hash
           FROM bridge.packs p JOIN intake.grievances g ON g.id = p.grievance_id WHERE p.id = $1`,
        [req.params.id]
      );
      const pack = pRes.rows[0];
      if (!pack) throw new AppError('NP-BRIDGE-0002', { id: req.params.id });
      const allowed =
        (actor.kind === 'CITIZEN' && pack.citizen_id === actor.citizen.citizenId) ||
        (actor.kind === 'STAFF' && staffMay(deps, actor.auth, 'bridge.packs', 'update', pack.node_id)) ||
        Boolean(b.receiptSecret && pack.receipt_hash && safeEqual(sha256(b.receiptSecret), pack.receipt_hash));
      if (!allowed) throw new AppError('NP-POL-0001', {});

      const submitted = b.submittedOn ?? new Date().toISOString().slice(0, 10);
      const due = b.statutoryDueOn ?? new Date(new Date(submitted).getTime() + 30 * 86_400_000).toISOString().slice(0, 10);
      const id = await withTx(pools.bridge, async (c) => {
        const dup = await c.query('SELECT 1 FROM bridge.references WHERE pack_id = $1', [pack.id]);
        if (dup.rowCount) throw new AppError('NP-BRIDGE-0003', {});
        const r = await c.query<{ id: string }>(
          `INSERT INTO bridge.references (pack_id, grievance_id, node_id, official_reference, submitted_on, submitted_by_kind, statutory_due_on)
           VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
          [pack.id, pack.grievance_id, pack.node_id, b.officialReference, submitted, b.submittedByKind, due]
        );
        await writeAudit(c, 'bridge', {
          action: 'bridge.reference.recorded',
          actorId: actor.kind === 'CITIZEN' ? actor.citizen.citizenId : actor.kind === 'STAFF' ? actor.auth.userId : null,
          featureCode: 'bridge.packs', scopePath: policy.pathOf(pack.node_id).join('.'), targetType: 'bridge_reference', targetId: r.rows[0]!.id,
          ip: actor.kind === 'NONE' ? null : req.ip
        });
        return r.rows[0]!.id;
      });
      void reply.status(201);
      return { id, status: 'OPEN', statutoryDueOn: due };
    }
  );

  app.post(
    '/api/v1/bridge/references/:id/reply',
    {
      config: { access: { kind: 'public' } },
      schema: {
        params: uuidParam,
        body: z.object({
          replyReceivedOn: z.string().date().optional(),
          receiptSecret: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional()
        }).strict()
      }
    },
    async (req) => {
      const actor = await resolveActor(req, deps);
      const rRes = await query<{ id: string; node_id: string; citizen_id: string | null; receipt_hash: Buffer | null }>(
        pools.bridge,
        `SELECT r.id, r.node_id, g.citizen_id, g.receipt_hash
           FROM bridge.references r JOIN intake.grievances g ON g.id = r.grievance_id WHERE r.id = $1`,
        [req.params.id]
      );
      const ref = rRes.rows[0];
      if (!ref) throw new AppError('NP-BRIDGE-0002', { id: req.params.id });
      const allowed =
        (actor.kind === 'CITIZEN' && ref.citizen_id === actor.citizen.citizenId) ||
        (actor.kind === 'STAFF' && staffMay(deps, actor.auth, 'bridge.packs', 'update', ref.node_id)) ||
        Boolean(req.body.receiptSecret && ref.receipt_hash && safeEqual(sha256(req.body.receiptSecret), ref.receipt_hash));
      if (!allowed) throw new AppError('NP-POL-0001', {});

      const replyDate = req.body.replyReceivedOn ?? new Date().toISOString().slice(0, 10);
      await withTx(pools.bridge, async (c) => {
        const u = await c.query(
          "UPDATE bridge.references SET status = 'ANSWERED', reply_received_on = $2 WHERE id = $1 AND status IN ('OPEN','OVERDUE')",
          [ref.id, replyDate]
        );
        if (!u.rowCount) throw new AppError('NP-BRIDGE-0003', { id: ref.id });
        await writeAudit(c, 'bridge', {
          action: 'bridge.reference.answered',
          actorId: actor.kind === 'CITIZEN' ? actor.citizen.citizenId : actor.kind === 'STAFF' ? actor.auth.userId : null,
          featureCode: 'bridge.packs', scopePath: policy.pathOf(ref.node_id).join('.'), targetType: 'bridge_reference', targetId: ref.id,
          ip: actor.kind === 'NONE' ? null : req.ip
        });
      });
      return { ok: true, status: 'ANSWERED' };
    }
  );

  // Public Unanswered Ledger (F111): never shows citizen PII.
  app.get(
    '/api/v1/public/unanswered',
    {
      config: { access: { kind: 'public' } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{
        id: string; node_id: string; reference_code: string; summary_scrubbed: string | null; subject: string;
        channel_kind: string; official_reference: string; submitted_on: string; statutory_due_on: string; days_overdue: number;
      }>(
        pools.bridge,
        `SELECT br.id, br.node_id, g.reference_code, g.summary_scrubbed, g.subject, ch.channel_kind,
                br.official_reference, br.submitted_on::text, br.statutory_due_on::text,
                GREATEST(0, (CURRENT_DATE - br.statutory_due_on))::int AS days_overdue
           FROM bridge.references br
           JOIN bridge.packs p ON p.id = br.pack_id
           JOIN bridge.official_channels ch ON ch.id = p.channel_id
           JOIN intake.grievances g ON g.id = br.grievance_id
          WHERE br.node_id = ANY($1::text[]) AND br.status IN ('OPEN','OVERDUE') AND br.statutory_due_on <= CURRENT_DATE
          ORDER BY br.statutory_due_on ASC LIMIT 200`,
        [subtree]
      );
      return {
        unanswered: r.rows.map((x) => ({
          id: x.id, nodeId: x.node_id, referenceCode: x.reference_code,
          summary: x.summary_scrubbed ?? scrubPersonalData(x.subject).scrubbed,
          channelKind: x.channel_kind, officialReference: x.official_reference,
          submittedOn: x.submitted_on, statutoryDueOn: x.statutory_due_on, daysOverdue: x.days_overdue
        }))
      };
    }
  );
}
