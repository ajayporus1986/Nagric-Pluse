/**
 * Virus scanning for uploaded files.
 *
 *   clamd   ClamAV daemon over TCP (INSTREAM). Required in production.
 *   none    development and tests only: records SKIPPED (the built-in EICAR
 *           check in content.ts still runs on every file).
 *
 * The protocol is ClamAV's documented zINSTREAM: length-prefixed chunks, a
 * zero-length terminator, then a single reply "stream: OK" or
 * "stream: <signature> FOUND".
 */
import { connect } from 'node:net';

export type ScanResult = { result: 'CLEAN' | 'INFECTED' | 'SKIPPED'; scanner: string; signature?: string };

export interface Scanner {
  scan(bytes: Buffer): Promise<ScanResult>;
}

export class NoScanner implements Scanner {
  async scan(): Promise<ScanResult> {
    return { result: 'SKIPPED', scanner: 'none' };
  }
}

export class ClamdScanner implements Scanner {
  constructor(private readonly host: string, private readonly port: number, private readonly timeoutMs = 30_000) {}

  scan(bytes: Buffer): Promise<ScanResult> {
    return new Promise((resolve, reject) => {
      const sock = connect({ host: this.host, port: this.port });
      const chunks: Buffer[] = [];
      const timer = setTimeout(() => { sock.destroy(); reject(new Error('clamd timeout')); }, this.timeoutMs);
      sock.on('error', (e) => { clearTimeout(timer); reject(e); });
      sock.on('data', (d) => chunks.push(d));
      sock.on('end', () => {
        clearTimeout(timer);
        const reply = Buffer.concat(chunks).toString('utf8').replace(/\0/g, '').trim();
        if (/: OK$/.test(reply)) resolve({ result: 'CLEAN', scanner: 'clamd' });
        else if (/ FOUND$/.test(reply)) resolve({ result: 'INFECTED', scanner: 'clamd', signature: reply.replace(/^stream: /, '').replace(/ FOUND$/, '').slice(0, 200) });
        else reject(new Error(`clamd: unexpected reply`));
      });
      sock.on('connect', () => {
        sock.write('zINSTREAM\0');
        const CHUNK = 64 * 1024;
        for (let i = 0; i < bytes.length; i += CHUNK) {
          const part = bytes.subarray(i, i + CHUNK);
          const len = Buffer.alloc(4);
          len.writeUInt32BE(part.length);
          sock.write(len);
          sock.write(part);
        }
        sock.end(Buffer.alloc(4)); // zero-length terminator
      });
    });
  }
}
