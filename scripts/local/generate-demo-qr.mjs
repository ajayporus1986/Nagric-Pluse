/**
 * Generates an offline, printable HTML sheet with scannable 2FA QR codes
 * (`docker/secrets/demo-qr-codes.html`) for every pre-enrolled demo account in
 * `docker/secrets/demo-users.txt`, using `qrcode` (already installed in apps/api).
 * Keeps strict TOTP 2FA intact with zero bypasses.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const QRCode = require(path.resolve('apps/api/node_modules/qrcode'));

const DEMO_TXT = path.resolve('docker/secrets/demo-users.txt');
const OUT_HTML = path.resolve('docker/secrets/demo-qr-codes.html');

function esc(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

async function main() {
  let raw;
  try {
    raw = await readFile(DEMO_TXT, 'utf8');
  } catch {
    console.log('generate-demo-qr: docker/secrets/demo-users.txt not found; skipping');
    return;
  }

  let sharedPassword = 'Demo@NagrikPulse2026!';
  const pwMatch = raw.match(/Password:\s*([^\s|]+)/);
  if (pwMatch) sharedPassword = pwMatch[1].trim();

  const accounts = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Matches lines like: demo_agent | ASSISTED_AGENT | BLK_DADRI | E35QLLHXB62FDHEE22M4P3DDXZQHE2XY
    const parts = trimmed.split('|').map((p) => p.trim());
    if (parts.length === 4 && /^[a-zA-Z0-9._-]+$/.test(parts[0]) && /^[A-Z2-7]{16,64}$/.test(parts[3])) {
      accounts.push({ username: parts[0], role: parts[1], node: parts[2], secret: parts[3] });
    }
  }

  if (accounts.length === 0) {
    console.log('generate-demo-qr: no pre-enrolled TOTP accounts parsed');
    return;
  }

  const cards = [];
  for (const acc of accounts) {
    const uri = `otpauth://totp/${encodeURIComponent(`Nagrik Pulse:${acc.username}`)}?secret=${acc.secret}&issuer=${encodeURIComponent('Nagrik Pulse')}&algorithm=SHA1&digits=6&period=30`;
    const svg = await QRCode.toString(uri, { type: 'svg', width: 170, margin: 1 });
    cards.push(`
      <article class="card">
        <div class="qr">${svg}</div>
        <div class="meta">
          <div class="role">${esc(acc.role)} · <span>${esc(acc.node)}</span></div>
          <h2>${esc(acc.username)}</h2>
          <div>Password: <code>${esc(sharedPassword)}</code></div>
          <div>Manual Key: <code>${esc(acc.secret)}</code></div>
        </div>
      </article>
    `);
  }

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Nagrik Pulse — Demo Staff 2FA Authenticator QR Codes</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; margin: 24px; background: #f8fafc; color: #0f172a; }
  header { max-width: 1120px; margin: 0 auto 20px; background: #fff; padding: 18px 22px; border-radius: 12px; border: 1px solid #cbd5e1; }
  h1 { margin: 0 0 6px; font-size: 1.4rem; }
  p { margin: 4px 0; color: #334155; }
  .grid { max-width: 1120px; margin: 0 auto; display: grid; grid-template-columns: repeat(auto-fill, minmax(330px, 1fr)); gap: 16px; }
  .card { background: #fff; border: 1px solid #cbd5e1; border-radius: 12px; padding: 14px; display: flex; gap: 14px; align-items: center; }
  .qr { flex-shrink: 0; background: #fff; padding: 4px; border: 1px solid #e2e8f0; border-radius: 8px; }
  .meta { min-width: 0; font-size: 0.86rem; line-height: 1.45; }
  .meta h2 { margin: 2px 0 6px; font-size: 1.05rem; color: #1e3a8a; }
  .role { font-size: 0.75rem; font-weight: 700; color: #0f766e; text-transform: uppercase; letter-spacing: 0.04em; }
  code { background: #f1f5f9; padding: 2px 5px; border-radius: 4px; font-size: 0.8rem; word-break: break-all; }
</style>
</head>
<body>
<header>
  <h1>Nagrik Pulse — Staff Console 2FA Authenticator QR Codes</h1>
  <p>Open Google Authenticator, Microsoft Authenticator, Authy, or 2FAS on your phone &rarr; Tap <strong>+ Scan QR code</strong> for any role below.</p>
  <p>Then sign in at <strong>http://localhost:8081/console/</strong> with that username, password, and the 6-digit code shown in your app.</p>
</header>
<section class="grid">${cards.join('\n')}</section>
</body>
</html>`;

  await writeFile(OUT_HTML, html, 'utf8');
  console.log(`generate-demo-qr: wrote ${accounts.length} scannable QR cards to ${OUT_HTML}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
