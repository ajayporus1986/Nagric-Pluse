/**
 * File content checks for the media module (spec F07):
 *   - the real type is decided from the bytes (magic numbers), never from the
 *     declared Content-Type alone;
 *   - identifying metadata is stripped from images: JPEG APP1 (EXIF, XMP,
 *     including GPS), APP13 (IPTC) and comments; PNG text, EXIF and time chunks.
 *     Pixel data is left byte-for-byte unchanged (no re-encoding, so no quality
 *     loss and no image library in the trusted path).
 *   - a built-in check for the EICAR test signature, so the rejection path can
 *     be exercised without a virus scanner; real scanning is clamd (scanner.ts).
 */
export type MediaMime = 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf' | 'video/mp4' | 'video/webm' | 'audio/mp4' | 'audio/ogg';
export const MEDIA_MIMES: readonly MediaMime[] = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'video/mp4', 'video/webm', 'audio/mp4', 'audio/ogg'];

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Whether the bytes are plausibly of the declared type. */
export function contentMatches(mime: MediaMime, b: Buffer): boolean {
  switch (mime) {
    case 'image/jpeg':
      return b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case 'image/png':
      return b.length > 8 && b.subarray(0, 8).equals(PNG_SIG);
    case 'image/webp':
      return b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP';
    case 'application/pdf':
      return b.subarray(0, 5).toString('latin1') === '%PDF-';
    case 'video/mp4':
    case 'audio/mp4':
      return b.length > 12 && b.subarray(4, 8).toString('latin1') === 'ftyp';
    case 'video/webm':
      return b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
    case 'audio/ogg':
      return b.subarray(0, 4).toString('latin1') === 'OggS';
  }
}

/** Removes EXIF/XMP/IPTC/comment segments from a JPEG. Returns null if the structure is not a valid JPEG. */
export function stripJpeg(b: Buffer): Buffer | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  const out: Buffer[] = [b.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1]!;
    if (marker === 0xff) { i++; continue; } // fill byte
    // Start of scan: everything after is entropy-coded image data, copied as is.
    if (marker === 0xda) { out.push(b.subarray(i)); return Buffer.concat(out); }
    if (marker === 0xd9) { out.push(b.subarray(i, i + 2)); return Buffer.concat(out); }
    // Standalone markers carry no length.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { out.push(b.subarray(i, i + 2)); i += 2; continue; }
    const len = b.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > b.length) return null;
    const seg = b.subarray(i, i + 2 + len);
    // Drop APP1 (EXIF/XMP: camera, GPS, time), APP13 (IPTC: author, place), APP12 (Ducky/picture info) and COM (comments).
    const drop = marker === 0xe1 || marker === 0xed || marker === 0xec || marker === 0xfe;
    if (!drop) out.push(seg);
    i += 2 + len;
  }
  return null;
}

/** Keeps only rendering chunks of a PNG; drops tEXt/zTXt/iTXt (text, may hold author or GPS), eXIf and tIME. */
export function stripPng(b: Buffer): Buffer | null {
  if (!b.subarray(0, 8).equals(PNG_SIG)) return null;
  const KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'pHYs', 'bKGD', 'hIST', 'acTL', 'fcTL', 'fdAT']);
  const out: Buffer[] = [PNG_SIG];
  let i = 8;
  while (i + 12 <= b.length) {
    const len = b.readUInt32BE(i);
    const type = b.subarray(i + 4, i + 8).toString('latin1');
    const end = i + 12 + len;
    if (end > b.length) return null;
    if (KEEP.has(type)) out.push(b.subarray(i, end));
    i = end;
    if (type === 'IEND') return Buffer.concat(out);
  }
  return null;
}

/**
 * Keeps only the rendering chunks of a WebP (RIFF) file; drops EXIF (camera,
 * GPS, time), `XMP ` (author, place, editing history) and ICCP, and clears the
 * matching presence bits in VP8X so the file stays self-consistent.
 *
 * Chunk payloads are padded to an even length, and a dropped chunk shifts
 * nothing that any other chunk points at — WebP carries no absolute offsets —
 * so this is a safe byte-level edit, with the pixels untouched. (That is why
 * MP4 is not treated the same way: `stco`/`co64` hold absolute file offsets, so
 * removing a `udta` atom before `mdat` would break playback.)
 */
export function stripWebp(b: Buffer): Buffer | null {
  if (b.length < 12) return null;
  if (b.subarray(0, 4).toString('latin1') !== 'RIFF' || b.subarray(8, 12).toString('latin1') !== 'WEBP') return null;
  const DROP = new Set(['EXIF', 'XMP ', 'ICCP']);
  const kept: Buffer[] = [];
  let i = 12;
  while (i + 8 <= b.length) {
    const type = b.subarray(i, i + 4).toString('latin1');
    const len = b.readUInt32LE(i + 4);
    const padded = len + (len % 2);
    const end = i + 8 + padded;
    // A length that runs past the end means the file is malformed, not that we
    // have finished: refuse rather than silently keeping an unparsed tail.
    if (end > b.length || len > b.length) return null;
    if (!DROP.has(type)) {
      const chunk = Buffer.from(b.subarray(i, end));
      if (type === 'VP8X' && len >= 1) {
        // VP8X flags byte: Rsv Rsv ICC Alpha EXIF XMP Anim Rsv (MSB..LSB).
        // Clear ICC (0x20), EXIF (0x08) and XMP (0x04) now that they are gone.
        chunk[8] = (chunk[8]! & ~0x20 & ~0x08 & ~0x04) & 0xff;
      }
      kept.push(chunk);
    }
    i = end;
  }
  if (kept.length === 0) return null;
  const body = Buffer.concat(kept);
  const out = Buffer.alloc(12 + body.length);
  out.write('RIFF', 0, 'latin1');
  // RIFF size counts everything after the size field itself, i.e. "WEBP" + chunks.
  out.writeUInt32LE(4 + body.length, 4);
  out.write('WEBP', 8, 'latin1');
  body.copy(out, 12);
  return out;
}

/**
 * Types whose identifying metadata this module can actually remove. Anything
 * outside this set passes through byte-for-byte, with `stripped: false`, and an
 * anonymous uploader is refused (NP-SEC-0005 in media/routes.ts): a WebP or an
 * MP4 carrying GPS and a device serial reaching the staff who review an
 * anonymous corruption tip defeats the anonymity the tip was filed under.
 */
export const STRIPPABLE_MIMES: readonly MediaMime[] = ['image/jpeg', 'image/png', 'image/webp'];

/** Strips identifying metadata where this module can do so reliably. Other types pass through unchanged. */
export function stripMetadata(mime: MediaMime, b: Buffer): { bytes: Buffer; stripped: boolean } | null {
  if (mime === 'image/jpeg') {
    const s = stripJpeg(b);
    return s ? { bytes: s, stripped: true } : null;
  }
  if (mime === 'image/png') {
    const s = stripPng(b);
    return s ? { bytes: s, stripped: true } : null;
  }
  if (mime === 'image/webp') {
    const s = stripWebp(b);
    return s ? { bytes: s, stripped: true } : null;
  }
  return { bytes: b, stripped: false };
}

const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
/** The industry-standard anti-virus test string, detected anywhere in the file. */
export function hasEicar(b: Buffer): boolean {
  return b.includes(EICAR, 0, 'latin1');
}

/**
 * Reads the GPS position from a JPEG's EXIF (APP1) segment, if any, before the
 * segment is stripped. Used only for staff closure proof (F34): the location a
 * proof photo was taken at is compared with the complaint's location. A
 * citizen's photo location is never read or kept.
 */
export function jpegGps(b: Buffer): { lat: number; lng: number } | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i < b.length) {
    while (i < b.length && b[i] === 0xff) i++;
    if (i >= b.length) return null;
    const marker = b[i++]!;
    if (marker === 0xda || marker === 0xd9) return null;
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (i + 2 > b.length) return null;
    const len = b.readUInt16BE(i);
    if (len < 2 || i + len > b.length) return null;
    if (marker === 0xe1 && b.subarray(i + 2, i + 8).toString('latin1') === 'Exif\0\0') {
      try {
        return parseTiffGps(b.subarray(i + 8, i + len));
      } catch {
        return null;
      }
    }
    i += len;
  }
  return null;
}

function parseTiffGps(t: Buffer): { lat: number; lng: number } | null {
  const le = t.subarray(0, 2).toString('latin1') === 'II';
  const u16 = (o: number) => (le ? t.readUInt16LE(o) : t.readUInt16BE(o));
  const u32 = (o: number) => (le ? t.readUInt32LE(o) : t.readUInt32BE(o));
  const ifd0 = u32(4);
  const entries = (off: number) => Array.from({ length: u16(off) }, (_, k) => off + 2 + k * 12);
  const gpsPtr = entries(ifd0).find((e) => u16(e) === 0x8825);
  if (gpsPtr === undefined) return null;
  const gps = u32(gpsPtr + 8);
  const tags = new Map(entries(gps).map((e) => [u16(e), e]));
  const ref = (tag: number) => { const e = tags.get(tag); return e === undefined ? null : String.fromCharCode(t[e + 8]!); };
  const dms = (tag: number) => {
    const e = tags.get(tag);
    if (e === undefined) return null;
    const off = u32(e + 8);
    const r = (k: number) => u32(off + k * 8) / (u32(off + k * 8 + 4) || 1);
    return r(0) + r(1) / 60 + r(2) / 3600;
  };
  const lat = dms(2);
  const lng = dms(4);
  if (lat === null || lng === null) return null;
  const signedLat = ref(1) === 'S' ? -lat : lat;
  const signedLng = ref(3) === 'W' ? -lng : lng;
  if (!Number.isFinite(signedLat) || !Number.isFinite(signedLng) || signedLat < -90 || signedLat > 90 || signedLng < -180 || signedLng > 180) {
    return null;
  }
  return { lat: signedLat, lng: signedLng };
}

/** Great-circle distance in metres. */
export function distanceMetres(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6_371_000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)));
}
