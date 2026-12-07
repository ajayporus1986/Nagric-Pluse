/**
 * API client for the console.
 *
 * - Same-origin requests only; the session cookie is HttpOnly and never seen by JS.
 * - The CSRF token is held in memory and sent on every state-changing request.
 * - Every failure becomes an ApiError with a catalogue code, so screens can
 *   show the user a specific message and a reference (request id) for support.
 * - Network failures map to NP-CLIENT-0001; unexpected failures are reported
 *   to /api/v1/client-logs so they reach the server logs.
 */
import { ERRORS, isErrorCode, type ErrorCode, type Locale } from '@np/shared';
import { reportClientError } from './logger';

/** Error thrown by every API call. */
export class ApiError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly status: number,
    readonly requestId?: string,
    readonly fields?: { path: string; message: string }[],
    readonly diagnosticId?: string,
    readonly guidance?: string
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Current CSRF token (set after sign-in or on loading the session). */
let csrfToken: string | null = null;
export function setCsrf(token: string | null): void {
  csrfToken = token;
}

/** Called when the server says the session is gone; the app returns to sign-in. */
let onSessionLost: () => void = () => undefined;
export function setSessionLostHandler(fn: () => void): void {
  onSessionLost = fn;
}

/**
 * Language of the console, set by the app whenever it changes. Calls that do not
 * pass a locale use it, so server messages (errors especially) always match the
 * language on screen.
 */
let currentLocale: Locale = 'hi';
export function setApiLocale(l: Locale): void {
  currentLocale = l;
}

/** Codes that mean "you are not signed in any more" (staff and citizen sessions). */
const SESSION_CODES: ErrorCode[] = ['NP-AUTH-0001', 'NP-SESS-0001', 'NP-SESS-0002', 'NP-AUTH-0004', 'NP-CIT-0006', 'NP-CIT-0007', 'NP-CIT-0008'];

/** Performs a JSON request; throws ApiError on any failure. */
export async function api<T>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown, localeArg?: Locale, extraHeaders?: Record<string, string>
): Promise<T> {
  const locale = localeArg ?? currentLocale;
  const headers: Record<string, string> = { accept: 'application/json', 'accept-language': locale, ...extraHeaders };
  // A Blob (file upload) goes as raw bytes with the content type the caller gave; everything else is JSON.
  const raw = typeof Blob !== 'undefined' && body instanceof Blob;
  if (body !== undefined && !raw) headers['content-type'] = 'application/json';
  if (method !== 'GET' && csrfToken) headers['x-csrf-token'] = csrfToken;

  // Only this site's own API may be called: a path (or an upload link the server
  // returned) that points anywhere else is refused before any request is made.
  const target = new URL(path, window.location.origin);
  if (target.origin !== window.location.origin || !target.pathname.startsWith('/api/')) {
    throw new ApiError('NP-CLIENT-0001', ERRORS['NP-CLIENT-0001'][locale], 0);
  }
  const safePath = `${target.pathname}${target.search}`;

  let res: Response;
  try {
    res = await fetch(safePath, { method, headers, credentials: 'same-origin', body: body === undefined ? undefined : raw ? (body as Blob) : JSON.stringify(body) });
  } catch (e) {
    // Network down, DNS, CORS, etc. Logged locally only (the server is unreachable anyway).
    console.warn('NP-CLIENT-0001', path, e);
    throw new ApiError('NP-CLIENT-0001', ERRORS['NP-CLIENT-0001'][locale], 0);
  }
  if (res.status === 204) return undefined as T;

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    data = undefined;
  }
  if (res.ok) return data as T;

  // Error body: { error: { code, message, requestId, diagnosticId, guidance, fields } }.
  const err = (data as { error?: { code?: unknown; message?: string; requestId?: string; diagnosticId?: string; guidance?: string; fields?: { path: string; message: string }[] } })?.error;
  const code: ErrorCode = isErrorCode(err?.code) ? err.code : 'NP-INT-0001';
  const reqId = err?.requestId ?? res.headers.get('x-request-id') ?? undefined;
  const diagId = err?.diagnosticId ?? (reqId ? `DIAG-${reqId}` : undefined);
  const apiErr = new ApiError(code, err?.message ?? ERRORS[code][locale], res.status, reqId, err?.fields, diagId, err?.guidance);
  if (SESSION_CODES.includes(code)) onSessionLost();
  // Server-side faults (5xx) are reported with the request id so logs can be correlated.
  if (res.status >= 500) reportClientError('error', code, `${method} ${path} failed with ${res.status}`, apiErr.requestId);
  throw apiErr;
}

/** Shorthand helpers. */
export const get = <T>(path: string, locale?: Locale) => api<T>('GET', path, undefined, locale);
export const post = <T>(path: string, body?: unknown, locale?: Locale) => api<T>('POST', path, body ?? {}, locale);
export const patch = <T>(path: string, body?: unknown, locale?: Locale) => api<T>('PATCH', path, body ?? {}, locale);
export const del = <T>(path: string, locale?: Locale) => api<T>('DELETE', path, undefined, locale);
export const put = <T>(path: string, body?: unknown, locale?: Locale) => api<T>('PUT', path, body ?? {}, locale);

/**
 * Uploads one file as evidence or closure proof (F07): declare, then send the
 * bytes. Returns the media id once the server has checked and stored it.
 */
export async function uploadMedia(
  file: File,
  opts: { purpose?: 'EVIDENCE' | 'CLOSURE_PROOF' | 'GROUND_AUDIT' | 'OFFICIAL_TIP'; anonymous?: boolean; location?: { lat: number; lng: number } } = {}
): Promise<{ id: string; uploadToken?: string }> {
  const d = await post<{ id: string; uploadUrl: string; uploadToken?: string }>('/api/v1/media/uploads', {
    mime: file.type, size: file.size, purpose: opts.purpose ?? 'EVIDENCE', anonymous: opts.anonymous ?? false, ...(opts.location ? { location: opts.location } : {})
  });
  await api('PUT', d.uploadUrl, file, undefined, { 'content-type': file.type, ...(d.uploadToken ? { 'x-upload-token': d.uploadToken } : {}) });
  return { id: d.id, ...(d.uploadToken ? { uploadToken: d.uploadToken } : {}) };
}

/** Opens a stored file through a short-lived signed link (F07). */
export async function openMedia(id: string, receiptSecret?: string): Promise<void> {
  const l = await post<{ url: string }>(`/api/v1/media/${id}/link`, receiptSecret ? { receiptSecret } : {});
  window.open(l.url, '_blank', 'noopener');
}

/** Proof of work for anonymous filing (F97): finds a nonce whose SHA-256 has enough leading zero bits. */
export async function solvePow(): Promise<string | null> {
  const p = await get<{ challenge: string; bits: number }>('/api/v1/public/pow');
  if (p.bits === 0) return null;
  const enc = new TextEncoder();
  const zeros = (b: Uint8Array) => {
    let n = 0;
    for (const x of b) { if (x === 0) { n += 8; continue; } n += Math.clz32(x) - 24; break; }
    return n;
  };
  for (let n = 0; n < 50_000_000; n++) {
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(`${p.challenge}:${n}`)));
    if (zeros(h) >= p.bits) return `${p.challenge}:${n}`;
  }
  return null;
}
