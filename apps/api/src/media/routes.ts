/**
 * Media module (Phase 5, spec F07): evidence and closure proof.
 *
 *   POST /media/uploads                    declare a file (type, size, purpose); returns its id (+ one-time token if anonymous)
 *   PUT  /media/uploads/:id                send the bytes; checked, scanned, metadata stripped, encrypted; READY or refused
 *   POST /intake/grievances/:id/evidence   attach a READY file to a complaint (filer, receipt holder, or staff with update right)
 *   POST /media/:id/link                   short-lived signed link for someone allowed to see the file
 *   GET  /media/:id/content?exp=&sig=      the file itself, through a signed link only
 *
 * Differences from the spec text, on purpose:
 *   - Bytes go through the API rather than to a pre-signed object-store URL: the
 *     pod has no object store, and checking before storing means an unchecked
 *     file never exists at rest. The checks run before the upload returns, so
 *     "nothing opens until scanned" holds without a separate PENDING→READY job.
 *   - Images are cleaned by removing metadata segments rather than re-encoded
 *     (no image library in the trusted path; pixels unchanged).
 *   - Anonymous filers may attach JPEG/PNG only (see migration 0018).
 */
import { createHash, createHmac, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { moduleRateLimit } from '../db/module-rate-limit.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { resolveActor, staffMay } from '../http/actor.js';
import { bucketKey } from '../iam/rate-limit.js';
import { safeEqual, sha256 } from '../security/crypto.js';
import { MEDIA_MIMES, STRIPPABLE_MIMES, contentMatches, distanceMetres, hasEicar, jpegGps, stripMetadata, type MediaMime } from './content.js';
import { ClamdScanner, NoScanner, type Scanner } from './scanner.js';
import { MediaStore } from './store.js';

const uuidParam = z.object({ id: z.string().uuid() }).strict();
const ANON_EVIDENCE_MIMES: MediaMime[] = ['image/jpeg', 'image/png'];
/**
 * What an anonymous ground-audit or official-tip uploader may send.
 *
 * This used to include application/pdf, video/mp4 and video/webm, for which
 * `stripMetadata` returns the bytes unchanged with `stripped: false` — so an
 * MP4 shot on a phone reached the staff reviewing an anonymous corruption tip
 * with its GPS track and device identifiers intact, and nothing refused or
 * even warned. WebP is kept because `stripWebp` now really does clean it; the
 * other three are not, because this module cannot clean them (see
 * STRIPPABLE_MIMES in content.ts for why MP4 in particular is not safe to edit
 * by removing atoms).
 */
const ANON_GROUND_OR_TIP_MIMES: MediaMime[] = ['image/jpeg', 'image/png', 'image/webp'];

type Row = {
  id: string; owner_kind: 'CITIZEN' | 'ANONYMOUS' | 'STAFF'; owner_id: string | null; upload_token_hash: Buffer | null; purpose: string;
  mime: MediaMime; declared_size: number; size: number | null; status: string; key_enc: string | null; grievance_id: string | null; node_id: string | null;
  metadata_stripped: boolean | null;
};

export function registerMediaRoutes(app: App, deps: AppDeps): void {
  const { cfg, pools, policy, ring } = deps;
  const store = new MediaStore(cfg.MEDIA_DIR, ring);
  const scanner: Scanner = deps.scanner ?? (cfg.MEDIA_SCANNER === 'clamd' ? new ClamdScanner(cfg.CLAMD_HOST, cfg.CLAMD_PORT) : new NoScanner());
  const linkKey = Buffer.from(hkdfSync('sha256', ring.keys.get(ring.active)!, Buffer.alloc(0), 'np.media.link.v1', 32));
  const MB = 1024 * 1024;
  const capOf = (m: MediaMime): number =>
    (m.startsWith('image/') ? cfg.MEDIA_MAX_IMAGE_MB : m === 'application/pdf' ? cfg.MEDIA_MAX_DOCUMENT_MB : m.startsWith('video/') ? cfg.MEDIA_MAX_VIDEO_MB : cfg.MEDIA_MAX_AUDIO_MB) * MB;
  const maxCap = Math.max(...MEDIA_MIMES.map(capOf));
  const sign = (id: string, exp: number) => createHmac('sha256', linkKey).update(`${id}|${exp}`).digest('base64url');

  // Raw bodies for the upload PUT only (every other route stays JSON with the small global limit).
  app.addContentTypeParser([...MEDIA_MIMES], { parseAs: 'buffer', bodyLimit: maxCap }, (_req, body, done) => done(null, body));

  async function load(id: string): Promise<Row> {
    const r = await query<Row>(
      pools.media,
      'SELECT id, owner_kind, owner_id, upload_token_hash, purpose, mime, declared_size, size, status, key_enc, grievance_id, node_id, metadata_stripped FROM media.objects WHERE id = $1',
      [id]
    );
    if (!r.rows[0]) throw new AppError('NP-MEDIA-0001', { id });
    return r.rows[0];
  }

  /** The uploader themselves (by session, or by the anonymous upload token). */
  function isUploader(o: Row, actor: Awaited<ReturnType<typeof resolveActor>>, token: string | undefined): boolean {
    if (o.owner_kind === 'STAFF') return actor.kind === 'STAFF' && actor.auth.userId === o.owner_id;
    if (o.owner_kind === 'CITIZEN') return actor.kind === 'CITIZEN' && actor.citizen.citizenId === o.owner_id;
    return Boolean(token && o.upload_token_hash && safeEqual(sha256(token), o.upload_token_hash));
  }
  const uploadToken = (h: unknown) => (typeof h === 'string' && /^[A-Za-z0-9_-]{43}$/.test(h) ? h : undefined);

  // ===== POST /media/uploads ==================================================
  app.post(
    '/api/v1/media/uploads',
    {
      config: { access: { kind: 'public' } },
      schema: {
        body: z.object({
          mime: z.string().max(100), size: z.number().int().min(1),
          purpose: z.enum(['EVIDENCE', 'CLOSURE_PROOF', 'GROUND_AUDIT', 'OFFICIAL_TIP']).default('EVIDENCE'),
          anonymous: z.boolean().default(false),
          // F34: where a closure proof was taken, as reported by the officer's device (EXIF GPS, if present, takes precedence).
          location: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).strict().optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const b = req.body;
      if (!MEDIA_MIMES.includes(b.mime as MediaMime)) throw new AppError('NP-MEDIA-0002', { mime: b.mime });
      const mime = b.mime as MediaMime;
      if (b.size > capOf(mime)) throw new AppError('NP-MEDIA-0003', { size: b.size, cap: capOf(mime) });
      const actor = await resolveActor(req, deps);
      await moduleRateLimit(pools.media, 'media', bucketKey('media-upload-ip', req.ip), 60, 3600);

      let ownerKind: Row['owner_kind'];
      let ownerId: string | null = null;
      let token: string | null = null;
      if (actor.kind === 'STAFF') { ownerKind = 'STAFF'; ownerId = actor.auth.userId; }
      else if (actor.kind === 'CITIZEN' && !b.anonymous) { ownerKind = 'CITIZEN'; ownerId = actor.citizen.citizenId; }
      else {
        const allowed = b.purpose === 'GROUND_AUDIT' || b.purpose === 'OFFICIAL_TIP' ? ANON_GROUND_OR_TIP_MIMES : ANON_EVIDENCE_MIMES;
        if (!allowed.includes(mime)) {
          // A type we cannot clean gets the specific refusal, which tells the
          // uploader what to send instead; a type we can clean but which is not
          // allowed for this purpose keeps the existing code.
          throw new AppError(STRIPPABLE_MIMES.includes(mime) ? 'NP-MEDIA-0009' : 'NP-SEC-0005', { mime, purpose: b.purpose });
        }
        ownerKind = 'ANONYMOUS';
        token = randomBytes(32).toString('base64url');
      }
      if (b.purpose === 'CLOSURE_PROOF' && ownerKind !== 'STAFF') throw new AppError('NP-MEDIA-0008', { reason: 'closure proof is staff-only' });

      const id = randomUUID();
      await query(
        pools.media,
        `INSERT INTO media.objects (id, owner_kind, owner_id, upload_token_hash, purpose, mime, declared_size, capture_lat, capture_lng, capture_source)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [id, ownerKind, ownerId, token ? sha256(token) : null, b.purpose, mime, b.size,
          b.purpose === 'CLOSURE_PROOF' ? (b.location?.lat ?? null) : null, b.purpose === 'CLOSURE_PROOF' ? (b.location?.lng ?? null) : null,
          b.purpose === 'CLOSURE_PROOF' && b.location ? 'DEVICE' : null]
      );
      void reply.status(201);
      return { id, uploadUrl: `/api/v1/media/uploads/${id}`, maxBytes: capOf(mime), ...(token ? { uploadToken: token } : {}) };
    }
  );

  // ===== PUT /media/uploads/:id (raw bytes) ===================================
  app.put(
    '/api/v1/media/uploads/:id',
    { config: { access: { kind: 'public' } }, bodyLimit: maxCap, schema: { params: uuidParam } },
    async (req) => {
      const actor = await resolveActor(req, deps);
      const o = await load(req.params.id);
      if (!isUploader(o, actor, uploadToken(req.headers['x-upload-token']))) throw new AppError('NP-MEDIA-0001', { id: o.id });
      if (o.status !== 'PENDING') throw new AppError('NP-MEDIA-0007', { status: o.status });
      const body = req.body;
      if (!Buffer.isBuffer(body) || req.headers['content-type']?.split(';')[0]?.trim() !== o.mime) throw new AppError('NP-MEDIA-0002', { contentType: req.headers['content-type'] });
      if (body.length > capOf(o.mime)) throw new AppError('NP-MEDIA-0003', { size: body.length });

      const reject = async (status: 'REJECTED' | 'INFECTED', result: string, scannerName: string, signature: string | null, code: 'NP-MEDIA-0004' | 'NP-MEDIA-0005' | 'NP-SEC-0005') => {
        await withTx(pools.media, async (c) => {
          await c.query('INSERT INTO media.scans (object_id, scanner, result, signature) VALUES ($1,$2,$3,$4)', [o.id, scannerName, result, signature]);
          await c.query('UPDATE media.objects SET status = $2, reject_reason = $3, uploaded_at = now() WHERE id = $1', [o.id, status, result]);
          await writeAudit(c, 'media', { action: 'media.rejected', actorId: o.owner_id, targetType: 'media', targetId: o.id, ip: o.owner_kind === 'ANONYMOUS' ? null : req.ip, detail: { result, mime: o.mime } });
        });
        throw new AppError(code, { id: o.id });
      };

      if (!contentMatches(o.mime, body)) await reject('REJECTED', 'TYPE_MISMATCH', 'builtin', null, 'NP-MEDIA-0004');
      if (hasEicar(body)) await reject('INFECTED', 'INFECTED', 'builtin', 'Eicar-Test-Signature', 'NP-MEDIA-0005');
      let scan;
      try {
        scan = await scanner.scan(body);
      } catch (e) {
        deps.log.error({ err: e, errCode: 'NP-MEDIA-0010', mediaId: o.id }, 'virus scanner unavailable');
        throw new AppError('NP-MEDIA-0010', {});
      }
      if (scan.result === 'INFECTED') await reject('INFECTED', 'INFECTED', scan.scanner, scan.signature ?? null, 'NP-MEDIA-0005');
      // F34: a staff closure photo's own GPS is read before the metadata is stripped.
      const gps = o.purpose === 'CLOSURE_PROOF' && o.mime === 'image/jpeg' ? jpegGps(body) : null;
      const clean = stripMetadata(o.mime, body);
      if (!clean) await reject('REJECTED', 'TYPE_MISMATCH', 'builtin', null, 'NP-MEDIA-0004');
      const { bytes, stripped } = clean!;
      // Defence in depth, and the invariant that stops this coming back if the
      // allowed list above is ever widened again: bytes we could not clean are
      // never accepted from an anonymous uploader.
      if (o.owner_kind === 'ANONYMOUS' && !stripped) {
        await reject('REJECTED', 'METADATA_NOT_STRIPPABLE', 'builtin', null, 'NP-SEC-0005');
      }
      const digest = createHash('sha256').update(bytes).digest();
      const keyEnc = await store.put(o.id, bytes);
      try {
        await withTx(pools.media, async (c) => {
          const cur = await c.query<{ status: string }>('SELECT status FROM media.objects WHERE id = $1 FOR UPDATE', [o.id]);
          if (!cur.rows[0] || cur.rows[0].status !== 'PENDING') throw new AppError('NP-MEDIA-0007', { status: cur.rows[0]?.status ?? 'UNKNOWN' });
          await c.query('INSERT INTO media.scans (object_id, scanner, result) VALUES ($1,$2,$3)', [o.id, scan.scanner, scan.result]);
          await c.query(
            `UPDATE media.objects SET status = 'READY', size = $2, sha256 = $3, key_enc = $4, metadata_stripped = $5, uploaded_at = now(), ready_at = now() WHERE id = $1`,
            [o.id, bytes.length, digest, keyEnc, stripped]
          );
          if (gps) await c.query(`UPDATE media.objects SET capture_lat = $2, capture_lng = $3, capture_source = 'EXIF' WHERE id = $1`, [o.id, gps.lat, gps.lng]);
          await writeAudit(c, 'media', {
            action: 'media.ready', actorId: o.owner_id, targetType: 'media', targetId: o.id, ip: o.owner_kind === 'ANONYMOUS' ? null : req.ip,
            detail: { mime: o.mime, size: bytes.length, scanner: scan.scanner, scan: scan.result, metadataStripped: stripped }
          });
        });
      } catch (e) {
        await store.remove(o.id).catch(() => undefined);
        throw e;
      }
      return { id: o.id, status: 'READY', size: bytes.length, sha256: digest.toString('hex'), metadataStripped: stripped };
    }
  );

  // ===== POST /intake/grievances/:id/evidence =================================
  app.post(
    '/api/v1/intake/grievances/:id/evidence',
    {
      config: { access: { kind: 'public' } },
      schema: { params: uuidParam, body: z.object({ mediaId: z.string().uuid(), receiptSecret: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional() }).strict() }
    },
    async (req) => {
      const actor = await resolveActor(req, deps);
      const g = await query<{ id: string; node_id: string; citizen_id: string | null; receipt_hash: Buffer | null; status: string }>(
        pools.media, 'SELECT id, node_id, citizen_id, receipt_hash, status FROM intake.grievances WHERE id = $1', [req.params.id]
      );
      const gr = g.rows[0];
      if (!gr) throw new AppError('NP-INTAKE-0001', {});
      const o = await load(req.body.mediaId);
      if (!isUploader(o, actor, uploadToken(req.headers['x-upload-token']))) throw new AppError('NP-MEDIA-0001', { id: o.id });
      // Who may attach to this complaint.
      const allowed =
        o.owner_kind === 'STAFF' ? actor.kind === 'STAFF' && staffMay(deps, actor.auth, 'intake.grievances', 'update', gr.node_id)
        : o.owner_kind === 'CITIZEN' ? gr.citizen_id === o.owner_id
        : Boolean(req.body.receiptSecret && gr.receipt_hash && safeEqual(sha256(req.body.receiptSecret), gr.receipt_hash));
      if (!allowed) throw new AppError('NP-MEDIA-0008', {});
      if (o.status !== 'READY' || o.grievance_id) throw new AppError('NP-MEDIA-0007', { status: o.status });
      if (gr.status === 'CLOSED' && o.purpose === 'EVIDENCE') throw new AppError('NP-MEDIA-0008', { reason: 'closed' });
      await withTx(pools.media, async (c) => {
        const n = await c.query<{ n: number }>("SELECT count(*)::int AS n FROM media.objects WHERE grievance_id = $1 AND status = 'READY'", [gr.id]);
        if (n.rows[0]!.n >= cfg.MEDIA_MAX_PER_GRIEVANCE) throw new AppError('NP-MEDIA-0011', {});
        const upd = await c.query('UPDATE media.objects SET grievance_id = $2, node_id = $3, linked_at = now() WHERE id = $1 AND grievance_id IS NULL', [o.id, gr.id, gr.node_id]);
        if (!upd.rowCount) throw new AppError('NP-MEDIA-0007', { status: 'ALREADY_LINKED' });
        if (o.purpose === 'CLOSURE_PROOF') {
          // F34: distance from the complaint; flagged off-site beyond the service radius, or when either location is missing.
          const geo = await c.query<{ glat: string | null; glng: string | null; clat: string | null; clng: string | null; radius: number | null }>(
            `SELECT g.location_lat AS glat, g.location_lng AS glng, m.capture_lat AS clat, m.capture_lng AS clng, s.geofence_radius_m AS radius
               FROM media.objects m JOIN intake.grievances g ON g.id = m.grievance_id LEFT JOIN registry.services s ON s.id = g.service_id WHERE m.id = $1`,
            [o.id]
          );
          const x = geo.rows[0]!;
          const d = x.glat !== null && x.clat !== null ? distanceMetres({ lat: Number(x.glat), lng: Number(x.glng) }, { lat: Number(x.clat), lng: Number(x.clng) }) : null;
          const offSite = x.radius ? d === null || d > x.radius : null;
          await c.query('UPDATE media.objects SET distance_m = $2, off_site = $3 WHERE id = $1', [o.id, d, offSite]);
        }
        await writeAudit(c, 'media', {
          action: 'media.attached', actorId: o.owner_id, featureCode: 'intake.grievances', scopePath: policy.pathOf(gr.node_id).join('.'),
          targetType: 'grievance', targetId: gr.id, ip: o.owner_kind === 'ANONYMOUS' ? null : req.ip, detail: { mediaId: o.id, purpose: o.purpose }
        });
      });
      return { ok: true };
    }
  );

  // ===== POST /media/:id/link ==================================================
  app.post(
    '/api/v1/media/:id/link',
    { config: { access: { kind: 'public' } }, schema: { params: uuidParam, body: z.object({ receiptSecret: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional() }).strict() } },
    async (req) => {
      const actor = await resolveActor(req, deps);
      const o = await load(req.params.id);
      if (o.status !== 'READY') throw new AppError('NP-MEDIA-0001', { id: o.id });
      let ok = isUploader(o, actor, uploadToken(req.headers['x-upload-token']));
      if (!ok && o.grievance_id) {
        const g = await query<{ citizen_id: string | null; receipt_hash: Buffer | null }>(pools.media, 'SELECT citizen_id, receipt_hash FROM intake.grievances WHERE id = $1', [o.grievance_id]);
        const gr = g.rows[0]!;
        ok =
          (actor.kind === 'STAFF' && staffMay(deps, actor.auth, 'intake.grievances', 'view', o.node_id!)) ||
          (actor.kind === 'CITIZEN' && gr.citizen_id === actor.citizen.citizenId) ||
          Boolean(req.body.receiptSecret && gr.receipt_hash && safeEqual(sha256(req.body.receiptSecret), gr.receipt_hash));
      }
      // Not allowed looks exactly like not found.
      if (!ok) throw new AppError('NP-MEDIA-0001', { id: o.id });
      const exp = Math.floor(Date.now() / 1000) + cfg.MEDIA_LINK_TTL_SECONDS;
      if (actor.kind === 'STAFF' && o.node_id) {
        await withTx(pools.media, (c) =>
          writeAudit(c, 'media', { action: 'media.viewed', actorId: actor.auth.userId, featureCode: 'intake.grievances', scopePath: policy.pathOf(o.node_id!).join('.'), targetType: 'media', targetId: o.id, ip: req.ip })
        );
      }
      return {
        url: `/api/v1/media/${o.id}/content?exp=${exp}&sig=${sign(o.id, exp)}`,
        expiresAt: new Date(exp * 1000).toISOString(), mime: o.mime, size: o.size,
        // Nothing used to tell a reviewer that a file still carried its
        // original metadata. For a staff or citizen upload this is allowed, but
        // the person opening it should know.
        metadataStripped: o.metadata_stripped
      };
    }
  );

  // ===== GET /media/:id/content (signed link) =================================
  app.get(
    '/api/v1/media/:id/content',
    { config: { access: { kind: 'public' } }, schema: { params: uuidParam, querystring: z.object({ exp: z.coerce.number().int(), sig: z.string().max(64) }).strict() } },
    async (req, reply) => {
      const { exp, sig } = req.query;
      if (exp < Date.now() / 1000 || !safeEqual(Buffer.from(sig), Buffer.from(sign(req.params.id, exp)))) throw new AppError('NP-MEDIA-0006', {});
      const o = await load(req.params.id);
      if (o.status !== 'READY' || !o.key_enc) throw new AppError('NP-MEDIA-0001', { id: o.id });
      const bytes = await store.get(o.id, o.key_enc);
      void reply
        .header('content-type', o.mime)
        .header('content-disposition', o.mime === 'application/pdf' ? `attachment; filename="evidence-${o.id.slice(0, 8)}.pdf"` : 'inline')
        .header('x-content-type-options', 'nosniff')
        .header('content-security-policy', "sandbox; default-src 'none'")
        .header('cache-control', 'private, no-store');
      return reply.send(bytes);
    }
  );
}

/** Crypto-shreds media: destroys each object's wrapped key and deletes the bytes (DPDP erasure, F12). */
export async function eraseMedia(pools: AppDeps['pools'], dir: string, ring: AppDeps['ring'], ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  const store = new MediaStore(dir, ring);
  const r = await query(pools.media, `UPDATE media.objects SET status = 'ERASED', key_enc = NULL, erased_at = now() WHERE id = ANY($1::uuid[]) AND status <> 'ERASED'`, [ids]);
  for (const id of ids) await store.remove(id);
  return r.rowCount ?? 0;
}
