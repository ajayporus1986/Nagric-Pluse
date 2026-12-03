/**
 * Writes audit events to a module's transactional outbox.
 *
 * Call this with the SAME client/transaction as the business change. If the
 * audit insert fails, the transaction rolls back and the action does not
 * happen (NP-AUDIT-0002): there is no such thing as an unaudited change.
 */
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { Decision } from '@np/shared';
import { AppError } from '../core/errors.js';

/** Schemas that own an audit_outbox table. */
export type OutboxSchema = 'platform' | 'iam' | 'registry' | 'citizen' | 'org' | 'intake' | 'case' | 'accountability' | 'media' | 'notify' | 'consent' | 'appeal' | 'ai' | 'integ' | 'agg' | 'mover' | 'hub' | 'bridge' | 'geo' | 'party' | 'mcc' | 'gov' | 'forum' | 'learn' | 'works' | 'audit_ground' | 'integrity' | 'emergency' | 'dropbox' | 'files' | 'vault' | 'poll' | 'pub' | 'channel' | 'intel' | 'crisis' | 'business' | 'crime' | 'judiciary';

/** One audit event. Never put secrets or raw personal data in `detail`. */
export interface AuditEvent {
  /** Dotted action name, e.g. iam.login.failure. */
  action: string;
  actorId?: string | null;
  actorRoles?: string[];
  featureCode?: string | null;
  /** Scope path (ltree text) the action applies to. */
  scopePath?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  decision?: Decision | null;
  ip?: string | null;
  detail?: Record<string, unknown>;
}

/**
 * Inserts an immutable audit event into `<schema>.audit_outbox` inside the
 * caller's transaction and returns the generated `event_id` UUID for downstream
 * traceability (e.g., retention disposal ledger linkage).
 */
export async function writeAudit(client: pg.PoolClient, schema: OutboxSchema, ev: AuditEvent): Promise<string> {
  // The schema name comes from a closed union, never from user input, so the
  // identifier interpolation below cannot be injected.
  const table =
    schema === 'platform' ? 'platform.audit_outbox'
    : schema === 'iam' ? 'iam.audit_outbox'
    : schema === 'registry' ? 'registry.audit_outbox'
    : schema === 'org' ? 'org.audit_outbox'
    : schema === 'intake' ? 'intake.audit_outbox'
    : schema === 'case' ? '"case".audit_outbox' // "case" is a reserved SQL keyword and must stay quoted
    : schema === 'accountability' ? 'accountability.audit_outbox'
    : schema === 'media' ? 'media.audit_outbox'
    : schema === 'notify' ? 'notify.audit_outbox'
    : schema === 'consent' ? 'consent.audit_outbox'
    : schema === 'appeal' ? 'appeal.audit_outbox'
    : schema === 'ai' ? 'ai.audit_outbox'
    : schema === 'integ' ? 'integ.audit_outbox'
    : schema === 'agg' ? 'agg.audit_outbox'
    : schema === 'mover' ? 'mover.audit_outbox'
    : schema === 'hub' ? 'hub.audit_outbox'
    : schema === 'bridge' ? 'bridge.audit_outbox'
    : schema === 'geo' ? 'geo.audit_outbox'
    : schema === 'party' ? 'party.audit_outbox'
    : schema === 'mcc' ? 'mcc.audit_outbox'
    : schema === 'gov' ? 'gov.audit_outbox'
    : schema === 'forum' ? 'forum.audit_outbox'
    : schema === 'learn' ? 'learn.audit_outbox'
    : schema === 'works' ? 'works.audit_outbox'
    : schema === 'audit_ground' ? 'audit_ground.audit_outbox'
    : schema === 'integrity' ? 'integrity.audit_outbox'
    : schema === 'emergency' ? 'emergency.audit_outbox'
    : schema === 'dropbox' ? 'dropbox.audit_outbox'
    : schema === 'files' ? 'files.audit_outbox'
    : schema === 'vault' ? 'vault.audit_outbox'
    : schema === 'poll' ? 'poll.audit_outbox'
    : schema === 'pub' ? 'pub.audit_outbox'
    : schema === 'channel' ? 'channel.audit_outbox'
    : schema === 'intel' ? 'intel.audit_outbox'
    : schema === 'crisis' ? 'crisis.audit_outbox'
    : schema === 'business' ? 'business.audit_outbox'
    : schema === 'crime' ? 'crime.audit_outbox'
    : schema === 'judiciary' ? 'judiciary.audit_outbox'
    : 'citizen.audit_outbox';
  const eventId = randomUUID();
  try {
    await client.query(
      `INSERT INTO ${table} (event_id, actor_id, actor_roles, action, feature_code, scope_path, target_type, target_id, decision, ip, detail)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        eventId,
        ev.actorId ?? null,
        ev.actorRoles ?? [],
        ev.action,
        ev.featureCode ?? null,
        ev.scopePath ?? null,
        ev.targetType ?? null,
        ev.targetId ?? null,
        ev.decision ?? null,
        ev.ip ?? null,
        ev.detail ?? {}
      ]
    );
    return eventId;
  } catch (e) {
    // Re-throw as a specific code so the log shows that auditing, not the action, failed.
    throw new AppError('NP-AUDIT-0002', { action: ev.action, reason: (e as Error).message }, { cause: e });
  }
}
