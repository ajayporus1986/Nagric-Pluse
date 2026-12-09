/**
 * Target-scope resolution for `config.access.node`.
 *
 * The policy resolver authorises an action by checking that one of the
 * principal's role assignments sits at the target node or above it
 * (`isAncestorOrSelf`). Passing the CALLER's own node therefore always
 * satisfies that test and proves nothing about the record being touched: a
 * village officer holding `vault.records:create` in their own village would
 * pass the check and then append to any officer's career record in India.
 *
 * So:
 *   - a route that reads or writes a record named in the request passes the
 *     RECORD's own node (`recordScope`), exactly as `media/routes.ts` does;
 *   - a route that touches nothing outside the caller's own account, or a
 *     pod-wide queue with no scope of its own, passes `callerScope`, which is
 *     at least deterministic.
 */
import type { FastifyRequest } from 'fastify';
import type { PolicyService } from '../policy/service.js';

/**
 * Node of the record this route acts on. `resolve` looks the record up and
 * returns its own `node_id`.
 *
 * A record that does not exist, or that carries no scope of its own, falls
 * back to the root node. Only a principal assigned at the root (the nation) is
 * an ancestor-or-self of the root, so the decision fails closed instead of
 * being satisfied by the caller's own area — and "not in your jurisdiction"
 * looks the same as "no such record", which is what we want.
 */
export function recordScope(
  policy: PolicyService,
  resolve: (req: FastifyRequest) => Promise<string | null | undefined>
): (req: FastifyRequest) => Promise<string> {
  return async (req) => {
    const nodeId = await resolve(req);
    // An unknown node id must not widen access either.
    if (!nodeId || !policy.current().nodes.has(nodeId)) return policy.rootId();
    return nodeId;
  };
}

/**
 * The caller's own scope node, for a route whose data is the caller's own (their
 * training record) or pod-wide with no node of its own (the federation outbox,
 * the isolated whistleblower cell).
 *
 * Deterministic: the assignment nearest the root wins, ties broken by node id.
 * `assignments[0]` is not — the session loader builds it from a SQL UNION, so
 * which of a multi-posting user's areas gets checked varied per request.
 *
 * NEVER use this on a route that reads or writes a record named in the
 * request: use `recordScope`.
 */
export function callerScope(policy: PolicyService, req: FastifyRequest): string {
  const chosen = [...(req.auth?.assignments ?? [])].sort(
    (a, b) => a.path.length - b.path.length || a.nodeId.localeCompare(b.nodeId)
  )[0];
  return chosen?.nodeId ?? policy.rootId();
}
