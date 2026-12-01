/**
 * OpenAPI 3.1 description of every API route, built from the same zod schemas
 * that validate requests, so it cannot drift from the code.
 *
 *   GET /api/v1/openapi.json
 *
 * Each operation says how it may be reached (public, signed-in, or a Lego
 * feature and action), which is what an integrator needs to know first.
 */
import { z } from 'zod';
import type { App } from './app.js';

type Collected = { method: string; url: string; schema?: Record<string, unknown>; access?: { kind: string; feature?: string; action?: string } };

function toJson(s: unknown): unknown {
  if (!s || typeof s !== 'object' || !('_zod' in (s as object))) return undefined;
  try {
    return z.toJSONSchema(s as z.ZodType, { io: 'input', unrepresentable: 'any' });
  } catch {
    return {};
  }
}

/** Must be called before any route is registered (it listens to onRoute). */
export function registerOpenApi(app: App, info: { version: string }): void {
  const routes: Collected[] = [];
  app.addHook('onRoute', (r) => {
    const methods = Array.isArray(r.method) ? r.method : [r.method];
    for (const m of methods) {
      if (m === 'HEAD' || m === 'OPTIONS') continue;
      routes.push({ method: m.toLowerCase(), url: r.url, schema: r.schema as Record<string, unknown> | undefined, access: (r.config as { access?: Collected['access'] } | undefined)?.access });
    }
  });

  let cached: unknown = null;
  app.get('/api/v1/openapi.json', { config: { access: { kind: 'public' } } }, async () => {
    if (cached) return cached;
    const paths: Record<string, Record<string, unknown>> = {};
    for (const r of routes) {
      if (!r.url.startsWith('/api/')) continue;
      const path = r.url.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
      const params = [...r.url.matchAll(/:([A-Za-z0-9_]+)/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } }));
      const q = toJson(r.schema?.querystring) as { properties?: Record<string, unknown>; required?: string[] } | undefined;
      for (const [name, schema] of Object.entries(q?.properties ?? {})) params.push({ name, in: 'query', required: Boolean(q?.required?.includes(name)), schema } as never);
      const body = toJson(r.schema?.body);
      const a = r.access;
      const tag = r.url.split('/')[3] ?? 'other';
      (paths[path] ??= {})[r.method] = {
        tags: [tag],
        summary: `${r.method.toUpperCase()} ${r.url}`,
        'x-np-access': a ? (a.kind === 'feature' ? `${a.feature}:${a.action}` : a.kind) : 'public',
        security: a && a.kind !== 'public' ? [{ session: [] }] : [],
        parameters: params,
        ...(body ? { requestBody: { required: true, content: { 'application/json': { schema: body } } } } : {}),
        responses: {
          '200': { description: 'Success (JSON)' },
          default: { description: 'Error: { error: { code, message, requestId, fields? } } with a catalogue code (docs/error-codes.md)' }
        }
      };
    }
    cached = {
      openapi: '3.1.0',
      info: { title: 'Nagrik Pulse API', version: info.version, description: 'Every route of the platform. Staff calls use the session cookie plus the x-csrf-token header on writes. Access shows the Lego feature and action the policy checks.' },
      components: { securitySchemes: { session: { type: 'apiKey', in: 'cookie', name: 'np_session' } } },
      paths
    };
    return cached;
  });
}
