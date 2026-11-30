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
export type MediaMime = 'image/jpeg' | 'image/png' | 'application/pdf' | 'video/mp4' | 'audio/mp4' | 'audio/ogg';
export const MEDIA_MIMES: readonly MediaMime[] = ['image/jpeg', 'image/png', 'application/pdf', 'video/mp4', 'audio/mp4', 'audio/ogg'];

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Whether the bytes are plausibly of the declared type. */
export function contentMatches(mime: MediaMime, b: Buffer): boolean {
  switch (mime) {
    case 'image/jpeg':
      return b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case 'image/png':
      return b.length > 8 && b.subarray(0, 8).equals(PNG_SIG);
    case 'application/pdf':
      return b.subarray(0, 5).toString('latin1') === '%PDF-';
    case 'video/mp4':
    case 'audio/mp4':
      return b.length > 12 && b.subarray(4, 8).toString('latin1') === 'ftyp';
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

/** Strips identifying metadata where this module can do so reliably (JPEG, PNG). Other types pass through unchanged. */
export function stripMetadata(mime: MediaMime, b: Buffer): { bytes: Buffer; stripped: boolean } | null {
  if (mime === 'image/jpeg') {
    const s = stripJpeg(b);
    return s ? { bytes: s, stripped: true } : null;
  }
  if (mime === 'image/png') {
    const s = stripPng(b);
    return s ? { bytes: s, stripped: true } : null;
  }
  return { bytes: b, stripped: false };
}

const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
/** The industry-standard anti-virus test string, detected anywhere in the file. */
export function hasEicar(b: Buffer): boolean {
  return b.includes(EICAR, 0, 'latin1');
}
