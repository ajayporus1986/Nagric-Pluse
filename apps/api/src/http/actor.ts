/**
 * Who is calling a route that citizens, anonymous filers and staff can all use
 * (media, appeals, data rights): a fully signed-in staff session, a citizen
 * session, or nobody. On state-changing requests the matching CSRF header is
 * required, exactly as the dedicated staff and citizen routes require it.
 */
import type { FastifyRequest } from 'fastify';
import { AppError } from '../core/errors.js';
import { citizenCookieName, csrfValid as citizenCsrfValid, loadCitizenSession, type CitizenAuthContext } from '../citizen/sessions.js';
import { csrfValid as staffCsrfValid, nextStep, type AuthContext } from '../iam/sessions.js';
import type { AppDeps } from './app.js';

export type Actor = { kind: 'STAFF'; auth: AuthContext } | { kind: 'CITIZEN'; citizen: CitizenAuthContext } | { kind: 'NONE' };

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export async function resolveActor(req: FastifyRequest, deps: AppDeps): Promise<Actor> {
  const unsafe = UNSAFE.has(req.method);
  const header = req.headers['x-csrf-token'];
  const csrf = typeof header === 'string' ? header : undefined;
  if (req.auth && nextStep(req.auth) === 'READY') {
    if (unsafe && !staffCsrfValid(req.auth.token, csrf)) throw new AppError('NP-CSRF-0001', { userId: req.auth.userId });
    return { kind: 'STAFF', auth: req.auth };
  }
  const token = req.cookies[citizenCookieName(deps.cfg.COOKIE_SECURE)];
  if (token) {
    let citizen: CitizenAuthContext | null = null;
    try {
      citizen = await loadCitizenSession(deps.pools.citizen, token, {
        idleMinutes: deps.cfg.CITIZEN_SESSION_IDLE_MINUTES, absoluteHours: deps.cfg.CITIZEN_SESSION_ABSOLUTE_HOURS
      });
    } catch {
      citizen = null;
    }
    if (citizen) {
      if (unsafe && !citizenCsrfValid(citizen.token, csrf)) throw new AppError('NP-CSRF-0001', {});
      return { kind: 'CITIZEN', citizen };
    }
  }
  return { kind: 'NONE' };
}

/** True when `actor` is an authenticated staff member holding `role`. */
export function actorHasRole(actor: Actor, role: string): boolean {
  return actor.kind === 'STAFF' && actor.auth.assignments.some((a) => a.role === role);
}

/** True when the staff session may perform `action` on `feature` at `nodeId`. */
export function staffMay(deps: AppDeps, auth: AuthContext, feature: string, action: 'view' | 'create' | 'update' | 'delete' | 'approve' | 'special', nodeId: string): boolean {
  return deps.policy.decide(auth, feature, action, nodeId).decision !== 'BLOCK';
}
