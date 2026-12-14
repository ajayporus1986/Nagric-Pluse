/**
 * Official Career Vault (`vault`, Phase 9).
 *
 *   POST /api/v1/vault/officials                  register OID for staff user
 *   GET  /api/v1/vault/officials/:oid/record      read hash-chain verified record + log access
 *   POST /api/v1/vault/officials/:oid/items       append hash-chained record item
 *   POST /api/v1/vault/officials/:oid/replies     officer right-of-reply
 *   GET  /api/v1/vault/officials/:oid/access-log  officer views everyone who read their vault
 *   POST /api/v1/vault/transfers                  build Merkle-rooted signed M4 transfer package
 *   POST /api/v1/vault/hr-feed                    emit finalized items to shadow/live HRMS log
 */
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { recordScope } from '../http/scope.js';
import { coarseCoord, floorCount } from '../agg/privacy.js';
import { keyIdOf } from '../audit/checkpoint.js';
import { citizenLookupKey, lookupHash, randomToken, sha256 } from '../security/crypto.js';
import { merkleRoot } from '../agg/merkle.js';
import { scrubPersonalData } from '../intake/scrub.js';
import { computeTopIssues } from '../accountability/routes.js';

const oidParam = z.object({ oid: z.string().regex(/^[0-9a-f]{16,64}$/) }).strict();
const targetRefParam = z.object({ oid: z.string().regex(/^([0-9a-f]{16,64}|[0-9a-fA-F-]{36})$/) }).strict();
const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const uuidParam = z.object({ id: z.string().uuid() }).strict();
const GENESIS_HASH = createHash('sha256').update('np-vault-genesis-v1').digest();

function canonicalJson(val: unknown): string {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map((x) => canonicalJson(x)).join(',')}]`;
  const rec = val as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k])}`).join(',')}}`;
}

export function computeVaultItemHash(prevHash: Buffer, oid: string, seq: number, kind: string, evidenceRef: unknown, summary: string): Buffer {
  return createHash('sha256')
    .update(`${prevHash.toString('hex')}|${oid}|${seq}|${kind}|${canonicalJson(evidenceRef)}|${summary}`, 'utf8')
    .digest();
}

export function registerVaultRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, ring, cfg } = deps;
  const hmacKey = citizenLookupKey(cfg.CITIZEN_LOOKUP_KEY, ring);

  /**
   * The scope node an officer's career record lives at: their current posting,
   * else the most recent one. Every `:oid` route authorises against THIS node,
   * never the caller's own — see `http/scope.ts`.
   */
  async function nodeOfOid(oid: string): Promise<string | null> {
    const r = await query<{ node_id: string }>(
      pools.vault,
      'SELECT node_id FROM vault.postings WHERE oid = $1 ORDER BY (to_date IS NULL) DESC, from_date DESC LIMIT 1',
      [oid]
    );
    return r.rows[0]?.node_id ?? null;
  }
  const oidParamScope = recordScope(policy, (req) => nodeOfOid((req.params as { oid: string }).oid));

  /** The scope node of the career record a single hash-chained item belongs to. */
  async function nodeOfItem(recordItemId: string): Promise<string | null> {
    const r = await query<{ oid: string }>(pools.vault, 'SELECT oid FROM vault.record_items WHERE id = $1', [recordItemId]);
    const oid = r.rows[0]?.oid;
    return oid ? nodeOfOid(oid) : null;
  }

  /** A public evidence tip carries the area it was filed about on the row itself. */
  async function nodeOfTip(tipId: string): Promise<string | null> {
    const r = await query<{ node_id: string }>(pools.vault, 'SELECT node_id FROM vault.public_tips WHERE id = $1', [tipId]);
    return r.rows[0]?.node_id ?? null;
  }

  app.post(
    '/api/v1/vault/officials',
    {
      // A career record is created before any posting exists, so there is no
      // record scope yet: creating one is a national custodian act.
      config: { access: { kind: 'feature', feature: 'vault.records', action: 'create', node: () => policy.rootId() } },
      schema: { body: z.object({ userId: z.string().uuid(), cadre: z.string().min(2).max(80), custodian: z.string().min(2).max(120) }).strict() }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const oid = lookupHash(hmacKey, 'vault:oid', req.body.userId).toString('hex');
      await withTx(pools.vault, async (c) => {
        await c.query(
          `INSERT INTO vault.officials (oid, user_id, cadre, custodian) VALUES ($1,$2,$3,$4)
           ON CONFLICT (user_id) DO UPDATE SET cadre = $3, custodian = $4`,
          [oid, req.body.userId, req.body.cadre, req.body.custodian]
        );
        await writeAudit(c, 'vault', {
          action: 'vault.official.registered', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'vault.records',
          targetType: 'vault_official', targetId: req.body.userId, decision: req.decision?.decision ?? null, ip: req.ip, detail: { oid }
        });
      });
      void reply.status(201);
      return { oid };
    }
  );

  app.get(
    '/api/v1/vault/officials/:oid/record',
    {
      config: { access: { kind: 'feature', feature: 'vault.records', action: 'view', node: oidParamScope } },
      schema: { params: oidParam, querystring: z.object({ purpose: z.string().min(2).max(200).default('supervisory_review') }).strict() }
    },
    async (req) => {
      const auth = authOf(req);
      const o = await query<{ oid: string; user_id: string; cadre: string; status: string; custodian: string }>(
        pools.vault, 'SELECT oid, user_id, cadre, status, custodian FROM vault.officials WHERE oid = $1', [req.params.oid]
      );
      if (!o.rows[0]) throw new AppError('NP-VAULT-0001', { oid: req.params.oid });

      const items = await query<{
        id: string; seq: number; kind: string; evidence_ref: unknown; summary: string; status: string;
        prev_hash: Buffer; item_hash: Buffer; created_at: string;
      }>(
        pools.vault,
        'SELECT id, seq, kind, evidence_ref, summary, status, prev_hash, item_hash, created_at FROM vault.record_items WHERE oid = $1 ORDER BY seq ASC',
        [req.params.oid]
      );

      let expectedPrev: Buffer = GENESIS_HASH;
      for (const it of items.rows) {
        if (!it.prev_hash.equals(expectedPrev)) throw new AppError('NP-VAULT-0002', { seq: it.seq });
        const check = computeVaultItemHash(it.prev_hash, req.params.oid, it.seq, it.kind, it.evidence_ref, it.summary);
        if (!check.equals(it.item_hash)) throw new AppError('NP-VAULT-0002', { seq: it.seq });
        expectedPrev = it.item_hash;
      }

      await query(
        pools.vault,
        'INSERT INTO vault.access_log (oid, viewer_id, viewer_role, purpose) VALUES ($1,$2,$3,$4)',
        [req.params.oid, auth.userId, rolesOf(req)[0] ?? 'STAFF', req.query.purpose]
      );
      const replies = await query<{ id: string; record_item_id: string; reply_text: string; created_at: string }>(
        pools.vault, 'SELECT id, record_item_id, reply_text, created_at FROM vault.replies WHERE oid = $1 ORDER BY created_at', [req.params.oid]
      );

      return {
        official: { oid: o.rows[0].oid, cadre: o.rows[0].cadre, status: o.rows[0].status, custodian: o.rows[0].custodian },
        chainValid: true,
        items: items.rows.map((it) => ({
          id: it.id, seq: it.seq, kind: it.kind, evidenceRef: it.evidence_ref, summary: it.summary, status: it.status,
          hashHex: it.item_hash.toString('hex'), createdAt: it.created_at
        })),
        replies: replies.rows.map((r) => ({ id: r.id, recordItemId: r.record_item_id, replyText: r.reply_text, createdAt: r.created_at }))
      };
    }
  );

  app.post(
    '/api/v1/vault/officials/:oid/items',
    {
      config: { access: { kind: 'feature', feature: 'vault.records', action: 'create', node: oidParamScope } },
      schema: {
        params: oidParam,
        body: z.object({
          kind: z.enum(['ATTRIBUTED_REVIEW', 'COMMENDATION', 'POSTING', 'FINAL_ORDER', 'REPLY']),
          evidenceRef: z.record(z.string(), z.unknown()),
          summary: z.string().trim().min(5).max(2000),
          status: z.enum(['PENDING', 'FINAL', 'APPEALED', 'OVERTURNED']).default('FINAL')
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const out = await withTx(pools.vault, async (c) => {
        const off = await c.query('SELECT 1 FROM vault.officials WHERE oid = $1 FOR UPDATE', [req.params.oid]);
        if (!off.rowCount) throw new AppError('NP-VAULT-0001', { oid: req.params.oid });
        const last = await c.query<{ seq: number; item_hash: Buffer }>(
          'SELECT seq, item_hash FROM vault.record_items WHERE oid = $1 ORDER BY seq DESC LIMIT 1',
          [req.params.oid]
        );
        const seq = (last.rows[0]?.seq ?? 0) + 1;
        const prevHash = last.rows[0]?.item_hash ?? GENESIS_HASH;
        const itemHash = computeVaultItemHash(prevHash, req.params.oid, seq, b.kind, b.evidenceRef, b.summary);
        const ins = await c.query<{ id: string }>(
          `INSERT INTO vault.record_items (oid, seq, kind, evidence_ref, summary, status, reviewer_id, prev_hash, item_hash)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
          [req.params.oid, seq, b.kind, JSON.stringify(b.evidenceRef), b.summary, b.status, auth.userId, prevHash, itemHash]
        );
        await writeAudit(c, 'vault', {
          action: 'vault.item.appended', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'vault.records',
          targetType: 'vault_item', targetId: ins.rows[0]!.id, decision: req.decision?.decision ?? null, ip: req.ip, detail: { seq, kind: b.kind }
        });
        return { id: ins.rows[0]!.id, seq, hashHex: itemHash.toString('hex') };
      });
      void reply.status(201);
      return out;
    }
  );

  app.post(
    '/api/v1/vault/officials/:oid/replies',
    {
      config: { access: { kind: 'session' } },
      schema: { params: oidParam, body: z.object({ recordItemId: z.string().uuid(), replyText: z.string().trim().min(5).max(4000) }).strict() }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const off = await query<{ user_id: string }>(pools.vault, 'SELECT user_id FROM vault.officials WHERE oid = $1', [req.params.oid]);
      if (!off.rows[0] || off.rows[0].user_id !== auth.userId) throw new AppError('NP-POL-0001', {});
      const item = await query(pools.vault, 'SELECT 1 FROM vault.record_items WHERE id = $1 AND oid = $2', [req.body.recordItemId, req.params.oid]);
      if (!item.rowCount) throw new AppError('NP-VAULT-0001', { recordItemId: req.body.recordItemId });
      const ins = await query<{ id: string }>(
        pools.vault,
        'INSERT INTO vault.replies (record_item_id, oid, reply_text) VALUES ($1,$2,$3) RETURNING id',
        [req.body.recordItemId, req.params.oid, req.body.replyText]
      );
      void reply.status(201);
      return { id: ins.rows[0]!.id };
    }
  );

  app.get(
    '/api/v1/vault/officials/:oid/access-log',
    {
      config: { access: { kind: 'session' } },
      schema: { params: oidParam }
    },
    async (req) => {
      const auth = authOf(req);
      const off = await query<{ user_id: string }>(pools.vault, 'SELECT user_id FROM vault.officials WHERE oid = $1', [req.params.oid]);
      if (!off.rows[0] || off.rows[0].user_id !== auth.userId) throw new AppError('NP-POL-0001', {});
      const logs = await query<{ viewer_id: string; viewer_role: string; purpose: string; accessed_at: string }>(
        pools.vault,
        'SELECT viewer_id, viewer_role, purpose, accessed_at FROM vault.access_log WHERE oid = $1 ORDER BY accessed_at DESC LIMIT 200',
        [req.params.oid]
      );
      return { entries: logs.rows.map((l) => ({ viewerId: l.viewer_id, viewerRole: l.viewer_role, purpose: l.purpose, accessedAt: l.accessed_at })) };
    }
  );

  app.post(
    '/api/v1/vault/transfers',
    {
      config: { access: { kind: 'feature', feature: 'vault.transfers', action: 'create', node: recordScope(policy, (req) => nodeOfOid((req.body as { oid: string }).oid)) } },
      schema: { body: z.object({ oid: z.string().regex(/^[0-9a-f]{16,64}$/), toVault: z.string().min(2).max(80) }).strict() }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const off = await query(pools.vault, 'SELECT 1 FROM vault.officials WHERE oid = $1', [req.body.oid]);
      if (!off.rowCount) throw new AppError('NP-VAULT-0001', { oid: req.body.oid });
      const hashes = await query<{ item_hash: Buffer }>(pools.vault, 'SELECT item_hash FROM vault.record_items WHERE oid = $1 ORDER BY seq ASC', [req.body.oid]);
      const root = merkleRoot(hashes.rows.map((h) => h.item_hash));
      const keyFile = cfg.FEDERATION_SIGNING_KEY_FILE ?? process.env.AUDIT_SIGNING_KEY_FILE;
      let sig = Buffer.alloc(64);
      let keyId = 'unsigned';
      if (keyFile) {
        try {
          const pk = createPrivateKey(await readFile(keyFile, 'utf8'));
          if (pk.asymmetricKeyType === 'ed25519') {
            // keyIdOf requires a public-key export (spki/der): a
            // PrivateKeyObject cannot be exported that way and throws
            // ERR_INVALID_ARG_VALUE, so derive the public key first.
            keyId = keyIdOf(createPublicKey(pk));
            sig = sign(null, Buffer.from(`np-vault-m4|${req.body.oid}|${req.body.toVault}|${root.toString('hex')}`), pk);
          }
        } catch { /* unsigned only in non-prod */ }
      }
      if (keyId === 'unsigned' && cfg.NODE_ENV === 'production') {
        throw new AppError('NP-VAULT-0002', { reason: 'signing key missing in production' });
      }
      const id = await withTx(pools.vault, async (c) => {
        const ins = await c.query<{ id: string }>(
          'INSERT INTO vault.packages (oid, from_vault, to_vault, merkle_root, signature, key_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
          [req.body.oid, cfg.FEDERATION_POD_ID, req.body.toVault, root, sig, keyId]
        );
        await writeAudit(c, 'vault', {
          action: 'vault.transfer.sealed', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'vault.transfers',
          targetType: 'vault_package', targetId: ins.rows[0]!.id, decision: req.decision?.decision ?? null, ip: req.ip
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id, merkleRootHex: root.toString('hex'), keyId, signed: keyId !== 'unsigned' };
    }
  );

  app.post(
    '/api/v1/vault/hr-feed',
    {
      config: { access: { kind: 'feature', feature: 'vault.transfers', action: 'create', node: recordScope(policy, (req) => nodeOfItem((req.body as { recordItemId: string }).recordItemId)) } },
      schema: { body: z.object({ recordItemId: z.string().uuid(), mode: z.enum(['SHADOW', 'LIVE']).default('SHADOW'), targetSystem: z.string().min(2).max(80) }).strict() }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const id = await withTx(pools.vault, async (c) => {
        const it = await c.query<{ status: string }>('SELECT status FROM vault.record_items WHERE id = $1 FOR UPDATE', [req.body.recordItemId]);
        if (!it.rows[0]) throw new AppError('NP-VAULT-0001', { recordItemId: req.body.recordItemId });
        if (it.rows[0].status !== 'FINAL') throw new AppError('NP-VAULT-0002', { reason: 'only finalized items enter HRMS feed' });
        const r = await c.query<{ id: string }>(
          'INSERT INTO vault.hr_feed_log (record_item_id, mode, target_system) VALUES ($1,$2,$3) RETURNING id',
          [req.body.recordItemId, req.body.mode, req.body.targetSystem]
        );
        await writeAudit(c, 'vault', {
          action: 'vault.hr_feed.emitted', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'vault.transfers',
          targetType: 'vault_item', targetId: req.body.recordItemId, decision: req.decision?.decision ?? null, ip: req.ip,
          detail: { mode: req.body.mode, targetSystem: req.body.targetSystem }
        });
        return r.rows[0]!.id;
      });
      void reply.status(201);
      return { id, mode: req.body.mode };
    }
  );
  // ===== Public & Oversight Employee/Officer/Contractor Lifecycle + Financials + Evidence Tips =====
  /**
   * Officer, contractor and financial overview for one area.
   *
   * `audience: 'PUBLIC'` serves the unauthenticated portal and withholds what no
   * unauthenticated reader needs in order to hold an office to account:
   *   - the real HR `employee_code` and `joining_date` (service-record
   *     identifiers, used elsewhere to look a person up), replaced by a handle
   *     derived from the opaque OID;
   *   - person-level workload metrics whose cell is below the k-anonymity floor,
   *     because "3 citizens complained about this officer in this ward" names
   *     those three people to the officer.
   * `audience: 'OVERSIGHT'` is reached only through a feature-gated staff route
   * and keeps everything.
   */
  async function loadOfficialsOverview(nodeId: string, audience: 'PUBLIC' | 'OVERSIGHT' = 'OVERSIGHT') {
    const isPublic = audience === 'PUBLIC';
    const subtree = policy.subtree(nodeId, 5000);
    const [offRows, finCounts, tipCounts, itemCounts, postRows, metricsRows, worksRows] = await Promise.all([
      query<{
        oid: string; user_id: string; cadre: string; status: string; custodian: string;
        employee_code: string | null; designation_en: string | null; designation_hi: string | null;
        department_en: string | null; department_hi: string | null; entity_code: string | null;
        joining_date: string | null; kpi_citizen_rating: string | null;
      }>(
        pools.vault,
        `SELECT DISTINCT o.oid, o.user_id, o.cadre, o.status, o.custodian, o.employee_code,
                o.designation_en, o.designation_hi, o.department_en, o.department_hi,
                o.entity_code, o.joining_date::text, o.kpi_citizen_rating::text
           FROM vault.officials o
           LEFT JOIN vault.postings p ON p.oid = o.oid
          -- "OR p.id IS NULL" used to return every officer with no posting row
          -- whatever area was asked for, so a village query listed the nation.
          -- Unposted officers have no area, so they belong only to oversight.
          WHERE p.node_id = ANY($1::text[]) OR (NOT $2::boolean AND p.id IS NULL)
          ORDER BY o.cadre ASC
          LIMIT 200`,
        [subtree, isPublic]
      ),
      query<{ oid: string; n: string; latest_year: string | null; latest_net: string | null }>(
        pools.vault,
        `SELECT oid, count(*)::text AS n, max(fiscal_year) AS latest_year,
                (SELECT (immovable_assets_inr + movable_assets_inr - liabilities_inr)::text
                   FROM vault.financial_disclosures fd2 WHERE fd2.oid = fd.oid ORDER BY fiscal_year DESC LIMIT 1) AS latest_net
           FROM vault.financial_disclosures fd
          GROUP BY oid`
      ),
      query<{ target_ref: string; n: string; verified_n: string }>(
        pools.vault,
        `SELECT target_ref, count(*)::text AS n, count(*) FILTER (WHERE status = 'VERIFIED')::text AS verified_n
           FROM vault.public_tips GROUP BY target_ref`
      ),
      query<{ oid: string; n: string }>(pools.vault, 'SELECT oid, count(*)::text AS n FROM vault.record_items GROUP BY oid'),
      query<{ oid: string; office_ref: string; node_id: string; from_date: string; charge_type: string; order_ref: string }>(
        pools.vault,
        'SELECT oid, office_ref, node_id, from_date::text, charge_type, order_ref FROM vault.postings ORDER BY from_date DESC'
      ),
      query<{ assignee_user_id: string; assigned_count: number; resolved_count: number; sla_met_count: number; sla_breached_count: number; avg_time_to_resolution_hours: string | null; distinct_citizens: number }>(
        pools.accountability,
        'SELECT assignee_user_id, assigned_count, resolved_count, sla_met_count, sla_breached_count, avg_time_to_resolution_hours::text, distinct_citizens FROM accountability.person_metrics WHERE node_id = ANY($1::text[])',
        [subtree]
      ),
      query<{
        id: string; legal_name: string; grade: string; status: string; registration_no: string | null; cin_gst_masked: string | null;
        contracts_n: string; total_val: string; penalties_inr: string; debar_n: string;
      }>(
        pools.works,
        `SELECT c.id, c.legal_name, c.grade, c.status, c.registration_no, c.cin_gst_masked,
                COUNT(DISTINCT w.id)::text AS contracts_n,
                COALESCE(SUM(DISTINCT w.value_inr), 0)::text AS total_val,
                COALESCE((SELECT SUM(p.amount_inr) FROM works.penalties p JOIN works.contracts wc ON wc.id = p.contract_id WHERE wc.contractor_id = c.id AND p.status = 'APPROVED'), 0)::text AS penalties_inr,
                (SELECT COUNT(*) FROM works.debarments d WHERE d.contractor_id = c.id AND d.status = 'ACTIVE')::text AS debar_n
           FROM works.contractors c
           LEFT JOIN works.contracts w ON w.contractor_id = c.id
          WHERE w.node_id = ANY($1::text[]) OR c.primary_node_id = ANY($1::text[]) OR w.id IS NULL
          GROUP BY c.id
          ORDER BY COUNT(DISTINCT w.id) DESC, c.legal_name ASC
          LIMIT 100`,
        [subtree]
      )
    ]);

    const finMap = new Map(finCounts.rows.map((r) => [r.oid, r]));
    const tipMap = new Map(tipCounts.rows.map((r) => [r.target_ref, r]));
    const itemMap = new Map(itemCounts.rows.map((r) => [r.oid, Number(r.n)]));
    const metricMap = new Map(metricsRows.rows.map((r) => [r.assignee_user_id, r]));
    const postMap = new Map<string, Array<{ officeRef: string; nodeId: string; fromDate: string; chargeType: string; orderRef: string }>>();
    for (const p of postRows.rows) {
      const list = postMap.get(p.oid) ?? [];
      list.push({ officeRef: p.office_ref, nodeId: p.node_id, fromDate: p.from_date, chargeType: p.charge_type, orderRef: p.order_ref });
      postMap.set(p.oid, list);
    }

    const officials = offRows.rows.map((o) => {
      const m = metricMap.get(o.user_id);
      const fc = finMap.get(o.oid);
      const tp = tipMap.get(o.oid);
      const posts = postMap.get(o.oid) ?? [];
      const slaCompliancePct = m && (m.sla_met_count + m.sla_breached_count) > 0
        ? Math.round((100 * m.sla_met_count) / (m.sla_met_count + m.sla_breached_count))
        : null;
      return {
        oid: o.oid,
        // The public portal gets a handle derived from the opaque OID, never the
        // service-record employee code.
        employeeCode: isPublic ? `EMP-${o.oid.slice(0, 8).toUpperCase()}` : (o.employee_code ?? `EMP-${o.oid.slice(0, 8).toUpperCase()}`),
        cadre: o.cadre,
        designationEn: o.designation_en ?? o.cadre,
        designationHi: o.designation_hi ?? o.cadre,
        departmentEn: o.department_en ?? o.custodian,
        departmentHi: o.department_hi ?? o.custodian,
        entityCode: o.entity_code,
        status: o.status,
        custodian: o.custodian,
        joiningDate: isPublic ? null : o.joining_date,
        kpiCitizenRating: o.kpi_citizen_rating ? Number(o.kpi_citizen_rating) : 4.2,
        postingsCount: posts.length,
        recordItemsCount: itemMap.get(o.oid) ?? 0,
        financialDisclosuresCount: fc ? Number(fc.n) : 0,
        latestFiscalYear: fc?.latest_year ?? null,
        latestNetAssetsInr: fc?.latest_net ? Number(fc.latest_net) : null,
        publicTipsCount: tp ? Number(tp.n) : 0,
        verifiedTipsCount: tp ? Number(tp.verified_n) : 0,
        latestPosting: posts[0] ?? null,
        metrics: m
          ? {
              assignedCount: isPublic ? floorCount(m.assigned_count, m.assigned_count) : m.assigned_count,
              resolvedCount: isPublic ? floorCount(m.assigned_count, m.resolved_count) : m.resolved_count,
              slaMetCount: isPublic ? floorCount(m.assigned_count, m.sla_met_count) : m.sla_met_count,
              slaBreachedCount: isPublic ? floorCount(m.assigned_count, m.sla_breached_count) : m.sla_breached_count,
              avgResolutionHours: m.avg_time_to_resolution_hours ? Number(m.avg_time_to_resolution_hours) : null,
              // The number of distinct complainants is the most identifying
              // figure here: it is a head count of real people in one ward.
              distinctCitizens: isPublic ? floorCount(m.distinct_citizens, m.distinct_citizens) : m.distinct_citizens,
              slaCompliancePct
            }
          : null
      };
    });

    const contractorsSummary = worksRows.rows.map((c) => {
      const tp = tipMap.get(c.id);
      return {
        id: c.id,
        legalName: c.legal_name,
        grade: c.grade,
        status: c.status,
        registrationNo: c.registration_no,
        cinGstMasked: c.cin_gst_masked,
        contractsCount: Number(c.contracts_n),
        totalValueInr: Number(c.total_val),
        approvedPenaltiesInr: Number(c.penalties_inr),
        activeDebarments: Number(c.debar_n),
        publicTipsCount: tp ? Number(tp.n) : 0
      };
    });

    return { officials, contractorsSummary };
  }

  app.get(
    '/api/v1/public/officials',
    { config: { access: { kind: 'public' } }, schema: { querystring: z.object({ nodeId: nodeIdField }).strict() } },
    async (req) => {
      const data = await loadOfficialsOverview(req.query.nodeId, 'PUBLIC');
      const topIssues = await computeTopIssues(pools, policy, req.query.nodeId, 90, { kAnonymity: true });
      return { ...data, topIssues, visibility: ['GOVERNMENT', 'CAG_AUDITOR', 'LOKAYUKTA_OFFICER', 'POLITICAL_LEADERSHIP', 'CITIZEN_PUBLIC'] };
    }
  );

  app.get(
    '/api/v1/public/officials/:oid/dossier',
    { config: { access: { kind: 'public' } }, schema: { params: oidParam } },
    async (req) => {
      const o = await query<{
        oid: string; user_id: string; cadre: string; status: string; custodian: string;
        employee_code: string | null; designation_en: string | null; designation_hi: string | null;
        department_en: string | null; department_hi: string | null; joining_date: string | null; kpi_citizen_rating: string | null;
      }>(
        pools.vault,
        `SELECT oid, user_id, cadre, status, custodian, employee_code, designation_en, designation_hi,
                department_en, department_hi, joining_date::text, kpi_citizen_rating::text
           FROM vault.officials WHERE oid = $1`,
        [req.params.oid]
      );
      const off = o.rows[0];
      if (!off) throw new AppError('NP-VAULT-0001', { oid: req.params.oid });

      const [postings, items, replies, disclosures, tips, metric] = await Promise.all([
        query<{ id: string; office_ref: string; node_id: string; from_date: string; to_date: string | null; charge_type: string; order_ref: string }>(
          pools.vault,
          'SELECT id, office_ref, node_id, from_date::text, to_date::text, charge_type, order_ref FROM vault.postings WHERE oid = $1 ORDER BY from_date DESC',
          [req.params.oid]
        ),
        query<{ id: string; seq: number; kind: string; evidence_ref: unknown; summary: string; status: string; prev_hash: Buffer; item_hash: Buffer; created_at: string }>(
          pools.vault,
          'SELECT id, seq, kind, evidence_ref, summary, status, prev_hash, item_hash, created_at FROM vault.record_items WHERE oid = $1 ORDER BY seq ASC',
          [req.params.oid]
        ),
        query<{ id: string; record_item_id: string; reply_text: string; created_at: string }>(
          pools.vault,
          'SELECT id, record_item_id, reply_text, created_at FROM vault.replies WHERE oid = $1 ORDER BY created_at DESC',
          [req.params.oid]
        ),
        query<{
          id: string; fiscal_year: string; immovable_assets_inr: string; movable_assets_inr: string;
          liabilities_inr: string; annual_income_inr: string; property_summary: string; business_interests: string | null;
          declaration_ref: string; doc_media_id: string | null; verification_status: string; declared_at: string;
        }>(
          pools.vault,
          `SELECT id, fiscal_year, immovable_assets_inr::text, movable_assets_inr::text, liabilities_inr::text,
                  annual_income_inr::text, property_summary, business_interests, declaration_ref, doc_media_id, verification_status, declared_at
             FROM vault.financial_disclosures WHERE oid = $1 ORDER BY fiscal_year DESC`,
          [req.params.oid]
        ),
        // An unauthenticated reader sees only tips an authorised reviewer has
        // VERIFIED, and never `reporter_alias` (the tipster chose it, so it is
        // often their own name) or `review_note` (internal deliberation). An
        // unverified allegation published under an officer's name, with a
        // pointer to who made it, is both defamatory and de-anonymising; staff
        // read the full set through the feature-gated GET /vault/tips.
        query<{
          id: string; category: string; summary_scrubbed: string;
          media_ids: unknown; status: string; created_at: string;
        }>(
          pools.vault,
          `SELECT id, category, summary_scrubbed, media_ids, status, created_at
             FROM vault.public_tips
            WHERE target_kind = 'OFFICIAL' AND target_ref = $1 AND status = 'VERIFIED'
            ORDER BY created_at DESC LIMIT 50`,
          [req.params.oid]
        ),
        query<{ assigned_count: number; resolved_count: number; sla_met_count: number; sla_breached_count: number; avg_time_to_resolution_hours: string | null; distinct_citizens: number }>(
          pools.accountability,
          'SELECT assigned_count, resolved_count, sla_met_count, sla_breached_count, avg_time_to_resolution_hours::text, distinct_citizens FROM accountability.person_metrics WHERE assignee_user_id = $1 LIMIT 1',
          [off.user_id]
        )
      ]);

      let expectedPrev: Buffer = GENESIS_HASH;
      let chainValid = true;
      for (const it of items.rows) {
        if (!it.prev_hash.equals(expectedPrev) || !computeVaultItemHash(it.prev_hash, req.params.oid, it.seq, it.kind, it.evidence_ref, it.summary).equals(it.item_hash)) {
          chainValid = false;
          break;
        }
        expectedPrev = it.item_hash;
      }

      const m = metric.rows[0];
      return {
        official: {
          oid: off.oid,
          // Derived handle, not the service-record employee code (see S2).
          employeeCode: `EMP-${off.oid.slice(0, 8).toUpperCase()}`,
          cadre: off.cadre,
          designationEn: off.designation_en ?? off.cadre,
          designationHi: off.designation_hi ?? off.cadre,
          departmentEn: off.department_en ?? off.custodian,
          departmentHi: off.department_hi ?? off.custodian,
          status: off.status,
          custodian: off.custodian,
          // Date of joining is a service-record identifier, not an
          // accountability fact; the designation and department below are.
          joiningDate: null,
          kpiCitizenRating: off.kpi_citizen_rating ? Number(off.kpi_citizen_rating) : 4.2
        },
        chainValid,
        metrics: m
          ? {
              assignedCount: floorCount(m.assigned_count, m.assigned_count),
              resolvedCount: floorCount(m.assigned_count, m.resolved_count),
              slaMetCount: floorCount(m.assigned_count, m.sla_met_count),
              slaBreachedCount: floorCount(m.assigned_count, m.sla_breached_count),
              avgResolutionHours: m.avg_time_to_resolution_hours ? Number(m.avg_time_to_resolution_hours) : null,
              distinctCitizens: floorCount(m.distinct_citizens, m.distinct_citizens),
              slaCompliancePct: (m.sla_met_count + m.sla_breached_count) > 0
                ? Math.round((100 * m.sla_met_count) / (m.sla_met_count + m.sla_breached_count))
                : null
            }
          : null,
        postings: postings.rows.map((p) => ({
          id: p.id, officeRef: p.office_ref, nodeId: p.node_id, fromDate: p.from_date, toDate: p.to_date, chargeType: p.charge_type, orderRef: p.order_ref
        })),
        // Due process first: an entry still PENDING or under APPEAL has not been
        // concluded, so publishing its text to an unauthenticated reader
        // pre-empts the officer's right of reply. FINAL and OVERTURNED are
        // concluded (and OVERTURNED clears the officer, so it must be shown).
        recordItems: items.rows
          .filter((it) => it.status === 'FINAL' || it.status === 'OVERTURNED')
          .map((it) => ({
            id: it.id, seq: it.seq, kind: it.kind, summary: it.summary, status: it.status, createdAt: it.created_at
          })),
        recordItemsWithheld: items.rows.filter((it) => it.status !== 'FINAL' && it.status !== 'OVERTURNED').length,
        replies: replies.rows.map((r) => ({ id: r.id, recordItemId: r.record_item_id, replyText: r.reply_text, createdAt: r.created_at })),
        financialDisclosures: disclosures.rows.map((f) => ({
          id: f.id,
          fiscalYear: f.fiscal_year,
          immovableAssetsInr: Number(f.immovable_assets_inr),
          movableAssetsInr: Number(f.movable_assets_inr),
          liabilitiesInr: Number(f.liabilities_inr),
          annualIncomeInr: Number(f.annual_income_inr),
          netWorthInr: Number(f.immovable_assets_inr) + Number(f.movable_assets_inr) - Number(f.liabilities_inr),
          propertySummary: f.property_summary,
          businessInterests: f.business_interests,
          declarationRef: f.declaration_ref,
          docMediaId: f.doc_media_id,
          verificationStatus: f.verification_status,
          declaredAt: f.declared_at
        })),
        publicTips: tips.rows.map((t) => ({
          id: t.id, category: t.category, summary: t.summary_scrubbed, reporterAlias: null,
          mediaIds: Array.isArray(t.media_ids) ? t.media_ids : [], status: t.status, reviewNote: null, createdAt: t.created_at
        }))
      };
    }
  );

  app.get(
    '/api/v1/oversight/lifecycle',
    {
      config: { access: { kind: 'feature', feature: 'vault.records', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const [{ officials, contractorsSummary }, topIssues, recentTips, disclosures] = await Promise.all([
        loadOfficialsOverview(req.query.nodeId, 'OVERSIGHT'),
        computeTopIssues(pools, policy, req.query.nodeId, 90),
        query<{
          id: string; target_kind: string; target_ref: string; node_id: string; category: string;
          summary_scrubbed: string; media_ids: unknown; status: string; review_note: string | null; created_at: string;
        }>(
          pools.vault,
          `SELECT id, target_kind, target_ref, node_id, category, summary_scrubbed, media_ids, status, review_note, created_at
             FROM vault.public_tips WHERE node_id = ANY($1::text[]) ORDER BY created_at DESC LIMIT 100`,
          [subtree]
        ),
        query<{
          oid: string; fiscal_year: string; immovable_assets_inr: string; movable_assets_inr: string;
          liabilities_inr: string; annual_income_inr: string; verification_status: string; declaration_ref: string;
        }>(
          pools.vault,
          `SELECT oid, fiscal_year, immovable_assets_inr::text, movable_assets_inr::text, liabilities_inr::text,
                  annual_income_inr::text, verification_status, declaration_ref
             FROM vault.financial_disclosures ORDER BY fiscal_year DESC LIMIT 200`
        )
      ]);
      return {
        nodeId: req.query.nodeId,
        oversightAudience: ['GOVERNMENT', 'CAG_AUDITOR', 'LOKAYUKTA_OFFICER', 'POLITICAL_LEADERSHIP', 'DISTRICT_MAGISTRATE'],
        officials,
        contractorsSummary,
        topIssues,
        financialDisclosures: disclosures.rows.map((f) => ({
          oid: f.oid, fiscalYear: f.fiscal_year,
          immovableAssetsInr: Number(f.immovable_assets_inr), movableAssetsInr: Number(f.movable_assets_inr),
          liabilitiesInr: Number(f.liabilities_inr), annualIncomeInr: Number(f.annual_income_inr),
          verificationStatus: f.verification_status, declarationRef: f.declaration_ref
        })),
        recentTips: recentTips.rows.map((t) => ({
          id: t.id, targetKind: t.target_kind, targetRef: t.target_ref, nodeId: t.node_id, category: t.category,
          summary: t.summary_scrubbed, mediaIds: Array.isArray(t.media_ids) ? t.media_ids : [],
          status: t.status, reviewNote: t.review_note, createdAt: t.created_at
        }))
      };
    }
  );

  app.post(
    '/api/v1/vault/officials/:oid/disclosures',
    {
      config: { access: { kind: 'feature', feature: 'vault.records', action: 'create', node: oidParamScope } },
      schema: {
        params: oidParam,
        body: z.object({
          fiscalYear: z.string().regex(/^[0-9]{4}-[0-9]{2,4}$/),
          immovableAssetsInr: z.number().int().min(0),
          movableAssetsInr: z.number().int().min(0),
          liabilitiesInr: z.number().int().min(0).default(0),
          annualIncomeInr: z.number().int().min(0),
          propertySummary: z.string().trim().min(3).max(2000),
          businessInterests: z.string().trim().max(1000).optional(),
          declarationRef: z.string().trim().min(3).max(120),
          docMediaId: z.string().uuid().optional(),
          verificationStatus: z.enum(['DECLARED', 'CA_VERIFIED', 'CAG_FLAGGED', 'UNDER_INQUIRY']).default('DECLARED')
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const out = await withTx(pools.vault, async (c) => {
        const off = await c.query('SELECT 1 FROM vault.officials WHERE oid = $1', [req.params.oid]);
        if (!off.rowCount) throw new AppError('NP-VAULT-0001', { oid: req.params.oid });
        const ins = await c.query<{ id: string }>(
          `INSERT INTO vault.financial_disclosures
             (oid, fiscal_year, immovable_assets_inr, movable_assets_inr, liabilities_inr, annual_income_inr,
              property_summary, business_interests, declaration_ref, doc_media_id, verification_status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           ON CONFLICT (oid, fiscal_year) DO UPDATE SET
             immovable_assets_inr = $3, movable_assets_inr = $4, liabilities_inr = $5, annual_income_inr = $6,
             property_summary = $7, business_interests = $8, declaration_ref = $9, doc_media_id = $10,
             verification_status = $11, declared_at = now()
           RETURNING id`,
          [
            req.params.oid, b.fiscalYear, b.immovableAssetsInr, b.movableAssetsInr, b.liabilitiesInr, b.annualIncomeInr,
            b.propertySummary, b.businessInterests ?? null, b.declarationRef, b.docMediaId ?? null, b.verificationStatus
          ]
        );
        await writeAudit(c, 'vault', {
          action: 'vault.disclosure.recorded', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'vault.records',
          targetType: 'financial_disclosure', targetId: ins.rows[0]!.id, decision: req.decision?.decision ?? null, ip: req.ip,
          detail: { fiscalYear: b.fiscalYear, verificationStatus: b.verificationStatus }
        });
        return { id: ins.rows[0]!.id, fiscalYear: b.fiscalYear };
      });
      void reply.status(201);
      return out;
    }
  );

  app.post(
    '/api/v1/public/officials/:oid/tips',
    {
      config: { access: { kind: 'public' } },
      schema: {
        params: targetRefParam,
        body: z.object({
          targetKind: z.enum(['OFFICIAL', 'CONTRACTOR']).default('OFFICIAL'),
          nodeId: nodeIdField,
          category: z.enum([
            'UNDECLARED_ASSET', 'DISPROPORTIONATE_WEALTH', 'CONFLICT_OF_INTEREST',
            'BRIBERY_EVIDENCE', 'SERVICE_LAPSE', 'WORK_DEFECT', 'COMMENDATION'
          ]),
          summary: z.string().trim().min(5).max(3000),
          reporterAlias: z.string().trim().max(100).optional(),
          mediaIds: z.array(z.string().uuid()).max(6).default([]),
          location: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).strict().optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const b = req.body;
      policy.node(b.nodeId);
      const receiptSecret = randomToken();
      const id = await withTx(pools.vault, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO vault.public_tips
             (target_kind, target_ref, node_id, category, summary_scrubbed, reporter_alias, media_ids, gps_lat, gps_lng, receipt_hash)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
          [
            b.targetKind, req.params.oid, b.nodeId, b.category, scrubPersonalData(b.summary).scrubbed,
            // Every public tip is structurally anonymous (public route, no
            // session, `ip: null` in the audit record), so the submitter's
            // device GPS is coarsened to ~1.1 km before it is stored.
            b.reporterAlias ?? null, JSON.stringify(b.mediaIds), coarseCoord(b.location?.lat), coarseCoord(b.location?.lng),
            sha256(receiptSecret)
          ]
        );
        await writeAudit(c, 'vault', {
          action: 'vault.public_tip.submitted', actorId: null,
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'public_tip', targetId: ins.rows[0]!.id,
          ip: null, detail: { targetKind: b.targetKind, category: b.category, mediaCount: b.mediaIds.length }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id, status: 'SUBMITTED', receiptSecret };
    }
  );

  app.get(
    '/api/v1/vault/tips',
    {
      config: { access: { kind: 'feature', feature: 'vault.records', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{
        id: string; target_kind: string; target_ref: string; node_id: string; category: string;
        summary_scrubbed: string; reporter_alias: string | null; media_ids: unknown; status: string; review_note: string | null; created_at: string;
      }>(
        pools.vault,
        `SELECT id, target_kind, target_ref, node_id, category, summary_scrubbed, reporter_alias, media_ids, status, review_note, created_at
           FROM vault.public_tips WHERE node_id = ANY($1::text[]) ORDER BY created_at DESC LIMIT 200`,
        [subtree]
      );
      return {
        tips: r.rows.map((t) => ({
          id: t.id, targetKind: t.target_kind, targetRef: t.target_ref, nodeId: t.node_id, category: t.category,
          summary: t.summary_scrubbed, reporterAlias: t.reporter_alias,
          mediaIds: Array.isArray(t.media_ids) ? t.media_ids : [], status: t.status, reviewNote: t.review_note, createdAt: t.created_at
        }))
      };
    }
  );

  app.post(
    '/api/v1/vault/tips/:id/review',
    {
      config: { access: { kind: 'feature', feature: 'vault.records', action: 'approve', node: recordScope(policy, (req) => nodeOfTip((req.params as { id: string }).id)) } },
      schema: {
        params: uuidParam,
        body: z.object({ status: z.enum(['UNDER_REVIEW', 'VERIFIED', 'DISMISSED']), reviewNote: z.string().trim().min(3).max(1000) }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const r = await withTx(pools.vault, async (c) => {
        const upd = await c.query<{ id: string }>(
          'UPDATE vault.public_tips SET status = $2, reviewed_by = $3, review_note = $4 WHERE id = $1 RETURNING id',
          [req.params.id, req.body.status, auth.userId, req.body.reviewNote]
        );
        if (!upd.rows[0]) throw new AppError('NP-VAULT-0001', { tipId: req.params.id });
        await writeAudit(c, 'vault', {
          action: 'vault.public_tip.reviewed', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'vault.records',
          targetType: 'public_tip', targetId: req.params.id, decision: req.decision?.decision ?? null, ip: req.ip,
          detail: { status: req.body.status }
        });
        return { ok: true, status: req.body.status };
      });
      return r;
    }
  );

  void nodeIdField;
}
