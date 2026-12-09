/**
 * The one way the API and the worker reach anything outside themselves.
 *
 * Every destination here comes from a database row — a peer pod's
 * `endpoint_url`, a notification gateway, a data source's `base_url` — so every
 * destination is attacker-influenced as soon as one write path is wrong. An
 * unguarded `fetch()` on such a URL is a server-side request forgery: the API
 * holds a trusted network position, so it can be made to probe the cluster, the
 * container network or a cloud metadata service and hand back the answer.
 *
 * `safeFetch` enforces, in this order:
 *
 *   1. https (plain http only outside production, and only to a loopback host);
 *   2. a host allowlist — empty means deny in production, allow in development;
 *   3. no redirects at all (`redirect: 'error'`), so a 302 cannot walk the
 *      request to a destination that never passed these checks;
 *   4. a timeout, so a silent peer cannot pin a connection open;
 *   5. DNS resolution of the hostname, with every returned address checked
 *      against the loopback, private, link-local, carrier-NAT, multicast and
 *      reserved ranges.
 *
 * Step 5 resolves rather than pattern-matching the hostname, because a textual
 * test answers the wrong question. `10.attacker.example` starts with "10." and
 * passes a regex written for literal IPv4 addresses, while resolving to whatever
 * its owner likes; `0x7f.1`, `2130706433` and `127.0.0.1.nip.io` all reach
 * loopback without ever looking like it. Only the address actually connected to
 * matters, so only addresses are checked.
 *
 * Known limit, stated plainly: between this check and the socket the name is
 * resolved a second time by the fetch implementation, so a DNS entry that
 * changes in between (DNS rebinding) is not caught. Closing that needs the
 * connection pinned to the vetted address with the TLS name kept intact — a
 * custom dispatcher, not a wrapper. The allowlist is what carries the weight
 * against rebinding: a host nobody put on the list is never contacted at all.
 */
import { lookup } from 'node:dns/promises';
import { isIPv4, isIPv6 } from 'node:net';
import { AppError } from '../core/errors.js';

/** Hostnames allowed to use plain http, outside production only. */
const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export interface OutboundOptions {
  /** Allowed `host` values (host:port as in `URL.host`, or a bare hostname). */
  allowedHosts: readonly string[];
  timeoutMs?: number;
  /** When true (non-production), an empty allowlist permits any public host and loopback http is allowed. */
  permissive?: boolean;
  /** Short label for the audit/diagnostic detail, e.g. 'pod', 'notify'. */
  purpose?: string;
}

/** Expands any textual IPv6 address to its 16 bytes. Returns null if unparseable. */
function ipv6Bytes(address: string): Uint8Array | null {
  const text = address.replace(/^\[|\]$/g, '').split('%')[0] ?? '';
  const [headText = '', tailText] = text.split('::') as [string, string | undefined];
  const parse = (part: string): string[] => (part === '' ? [] : part.split(':'));
  const head = parse(headText);
  const tail = tailText === undefined ? [] : parse(tailText);
  // A trailing IPv4 form (::ffff:1.2.3.4) contributes two groups.
  const last = (tail.length ? tail : head)[(tail.length ? tail : head).length - 1];
  let v4: number[] | null = null;
  if (last && last.includes('.')) {
    if (!isIPv4(last)) return null;
    v4 = last.split('.').map(Number);
    if (tail.length) tail.pop(); else head.pop();
  }
  const groups = head.length + tail.length + (v4 ? 2 : 0);
  if (tailText === undefined ? groups !== 8 : groups > 7) return null;
  const out = new Uint8Array(16);
  let i = 0;
  for (const g of head) {
    const n = Number.parseInt(g, 16);
    if (!/^[0-9a-fA-F]{1,4}$/.test(g) || Number.isNaN(n)) return null;
    out[i++] = n >> 8; out[i++] = n & 0xff;
  }
  let j = 16 - (tail.length * 2 + (v4 ? 4 : 0));
  for (const g of tail) {
    const n = Number.parseInt(g, 16);
    if (!/^[0-9a-fA-F]{1,4}$/.test(g) || Number.isNaN(n)) return null;
    out[j++] = n >> 8; out[j++] = n & 0xff;
  }
  if (v4) for (const b of v4) { if (b < 0 || b > 255) return null; out[j++] = b; }
  return out;
}

/** True when an IPv4 address (as four octets) is not routable on the public internet. */
function isBlockedV4(o: readonly number[]): boolean {
  const [a = 0, b = 0, c = 0, d = 0] = o;
  if (a === 0) return true; //                         0.0.0.0/8 "this network"
  if (a === 10) return true; //                        private
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT 100.64/10
  if (a === 127) return true; //                       loopback
  if (a === 169 && b === 254) return true; //          link-local, incl. cloud metadata 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 0 && c === 0) return true; // IETF protocol assignments
  if (a === 192 && b === 168) return true; //          private
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 192 && b === 0 && c === 2) return true; //    documentation
  if (a === 198 && b === 51 && c === 100) return true; // documentation
  if (a === 203 && b === 0 && c === 113) return true; //  documentation
  if (a >= 224) return true; //                        multicast, reserved, broadcast
  return d < 0 || d > 255;
}

/** True when an IPv6 address is loopback, unspecified, link-local, unique-local, multicast or documentation. */
function isBlockedV6(bytes: Uint8Array): boolean {
  // IPv4-mapped (::ffff:a.b.c.d) and NAT64 (64:ff9b::/96) carry a v4 address: judge that.
  const mapped = bytes.slice(0, 10).every((x) => x === 0) && bytes[10] === 0xff && bytes[11] === 0xff;
  const nat64 = bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b;
  if (mapped || nat64) return isBlockedV4([bytes[12] ?? 0, bytes[13] ?? 0, bytes[14] ?? 0, bytes[15] ?? 0]);
  if (bytes.every((x) => x === 0)) return true; //                       ::
  if (bytes.slice(0, 15).every((x) => x === 0) && bytes[15] === 1) return true; // ::1
  const first = bytes[0] ?? 0;
  const second = bytes[1] ?? 0;
  if ((first & 0xfe) === 0xfc) return true; //                           fc00::/7 unique-local
  if (first === 0xfe && (second & 0xc0) === 0x80) return true; //        fe80::/10 link-local
  if (first === 0xff) return true; //                                    ff00::/8 multicast
  if (first === 0x20 && second === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return true; // 2001:db8::/32 docs
  return false;
}

/** True when a resolved address must not be contacted. */
export function isBlockedAddress(address: string): boolean {
  if (isIPv4(address)) return isBlockedV4(address.split('.').map(Number));
  if (isIPv6(address)) {
    const bytes = ipv6Bytes(address);
    return bytes ? isBlockedV6(bytes) : true;
  }
  return true; // not an address we can judge
}

/**
 * The refusal, with safe context (host and reason only; never the full URL,
 * which may carry a token).
 *
 * NOTE for the merge: this file is shared with the pod zero-trust branch, which
 * created it first and raises NP-POD-0007 here. Everything else in this file is
 * byte-identical to that version; only this function differs, because
 * NP-POD-0007 does not exist on this branch. Take the other branch's version of
 * this file on merge — every call site here uses only `safeFetch`,
 * `assertOutboundAllowed` and `isBlockedAddress`, so nothing else changes.
 */
function blocked(host: string, reason: string, purpose?: string): AppError {
  return new AppError('NP-SEC-0003', { host, reason, ...(purpose ? { purpose } : {}) });
}

/**
 * Validates a destination without contacting it. Returns the parsed URL and the
 * addresses it resolved to, or throws NP-POD-0007. Exported so a route can
 * refuse a bad `endpoint_url` at the moment it is configured, not only on use.
 */
export async function assertOutboundAllowed(rawUrl: string, opt: OutboundOptions): Promise<{ url: URL; addresses: string[] }> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw blocked('(unparseable)', 'not a valid absolute URL', opt.purpose);
  }
  const loopbackName = LOOPBACK_NAMES.has(url.hostname.toLowerCase());
  if (url.protocol !== 'https:') {
    if (!(opt.permissive && url.protocol === 'http:' && loopbackName)) {
      throw blocked(url.host, 'only https destinations are allowed', opt.purpose);
    }
  }
  const allowed = opt.allowedHosts.includes(url.host) || opt.allowedHosts.includes(url.hostname);
  if (!allowed && !(opt.permissive && opt.allowedHosts.length === 0)) {
    throw blocked(url.host, 'host is not allow-listed', opt.purpose);
  }
  // A loopback destination is only ever reached deliberately, in development.
  if (opt.permissive && loopbackName) return { url, addresses: [url.hostname] };

  let records: { address: string }[];
  try {
    records = await lookup(url.hostname, { all: true, verbatim: true });
  } catch {
    throw blocked(url.host, 'hostname does not resolve', opt.purpose);
  }
  if (records.length === 0) throw blocked(url.host, 'hostname resolves to no address', opt.purpose);
  for (const r of records) {
    if (isBlockedAddress(r.address)) {
      throw blocked(url.host, 'hostname resolves to a private, loopback or reserved address', opt.purpose);
    }
  }
  return { url, addresses: records.map((r) => r.address) };
}

/**
 * The hardened replacement for `fetch` on any database-supplied URL. Throws
 * NP-POD-0007 when the destination is refused; network failures propagate as
 * the underlying error so callers can record them as transient.
 */
export async function safeFetch(rawUrl: string, init: RequestInit, opt: OutboundOptions): Promise<Response> {
  const { url } = await assertOutboundAllowed(rawUrl, opt);
  return fetch(url, {
    ...init,
    // Never follow a redirect: the new location would not have passed any check above.
    redirect: 'error',
    signal: AbortSignal.timeout(opt.timeoutMs ?? 10_000),
    headers: { 'user-agent': 'NagrikPulse/1 (+federated civic grievance platform)', ...(init.headers ?? {}) }
  });
}
