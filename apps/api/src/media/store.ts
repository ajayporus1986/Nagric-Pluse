/**
 * Encrypted file store for media objects.
 *
 * Every object has its own random AES-256-GCM data key. The file on disk is
 * iv(12) | tag(16) | ciphertext, with the object id as AAD. The data key is
 * stored only in media.objects.key_enc, wrapped by the field-encryption key
 * ring. Erasure destroys the wrapped key and deletes the file: anything left
 * in a backup is unreadable (crypto-shredding, spec F12 step 5).
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { decryptField, encryptField, type KeyRing } from '../security/crypto.js';

const keyAad = (id: string) => `media.objects.key:${id}`;

export class MediaStore {
  constructor(private readonly dir: string, private readonly ring: KeyRing) {}

  private fileOf(id: string): string {
    // Ids are server-generated UUIDs; validated again here so a path can never escape the store.
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('bad media id');
    return path.join(this.dir, id.slice(0, 2), `${id}.bin`);
  }

  /** Encrypts and writes the bytes; returns the wrapped data key for media.objects.key_enc. */
  async put(id: string, bytes: Buffer): Promise<string> {
    const key = randomBytes(32);
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', key, iv);
    c.setAAD(Buffer.from(id));
    const ct = Buffer.concat([c.update(bytes), c.final()]);
    const file = this.fileOf(id);
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(tmp, Buffer.concat([iv, c.getAuthTag(), ct]), { mode: 0o600 });
    await rename(tmp, file);
    return encryptField(this.ring, key.toString('base64'), keyAad(id));
  }

  async get(id: string, keyEnc: string): Promise<Buffer> {
    const key = Buffer.from(decryptField(this.ring, keyEnc, keyAad(id)), 'base64');
    const raw = await readFile(this.fileOf(id));
    const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    d.setAAD(Buffer.from(id));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]);
  }

  async remove(id: string): Promise<void> {
    await rm(this.fileOf(id), { force: true });
  }
}
