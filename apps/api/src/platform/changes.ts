/**
 * Change requests: the only way Lego settings, permissions, role grants and
 * sensitive account actions change.
 *
 * Lifecycle: PENDING → APPLIED | REJECTED | EXPIRED | WITHDRAWN
 *   - The proposer's own approval counts as the first vote.
 *   - Approvers must be distinct Realm Governors whose scope covers the node.
 *   - Nobody may propose or approve a change about their own account.
 *   - One REJECT ends the request (safety bias: a contested change needs a new proposal).
 *   - When approvals reach the quorum, the change is re-validated against the
 *     current state and applied in the same transaction as the final vote.
 *
 * This file holds the pure-ish logic (payload schemas, validation, impact
 * preview, apply); HTTP handling lives in routes.ts.
 */
import { AI_FEATURE_CODES } from '../ai/features.js';
import { connector } from '../integ/connectors/index.js';
import { z } from 'zod';
import type pg from 'pg';
import { buildSnapshot, detectHierarchyConflicts, featureAvailability, grantedActions, type SnapshotRows } from '@np/policy';
import { ACTIONS, SCOPE_LEVELS, getRole, isAncestorOrSelf, type Action, type ScopeLevel } from '@np/shared';
import { AppError } from '../core/errors.js';
import type { PolicyState } from '../policy/service.js';
import { writeAudit } from '../audit/outbox.js';
import { generateOneTimePassword, hashPassword } from '../security/crypto.js';

const id64 = z.string().regex(/^[a-z][a-z0-9_]{1,30}$/);
const featureCode = z.string().regex(/^[a-z][a-z0-9_]{1,30}\.[a-z][a-z0-9_.]{1,60}$/);
const toggle = z.enum(['ENABLED', 'DISABLED', 'INHERIT']);

/** Payload schema per kind. `.strict()` rejects unexpected keys. */
export const PAYLOADS = {
  MODULE_SETTING: z.object({ moduleId: id64, state: toggle }).strict(),
  FEATURE_SETTING: z.object({ featureCode, state: toggle }).strict(),
  REALM_SETTING: z.object({ realm: z.enum(['GOVERNMENT', 'PARTY', 'OBSERVER']), state: toggle }).strict(),
  PERMISSION: z.object({ featureCode, role: z.string().min(1).max(40), actions: z.array(z.enum(ACTIONS)).max(7).nullable() }).strict(),
  // F113: an interim appointment carries an end date (at most a year ahead); it then lapses by itself.
  ROLE_GRANT: z.object({ userId: z.string().uuid(), role: z.string().min(1).max(40), expiresAt: z.string().datetime().optional() }).strict(),
  ROLE_REVOKE: z.object({ assignmentId: z.string().uuid() }).strict(),
  KILL_SWITCH_RATIFY: z.object({ killSwitchId: z.string().uuid() }).strict(),
  QUORUM_CONFIG: z.object({ level: z.enum(SCOPE_LEVELS), required: z.number().int().min(2).max(9) }).strict(),
  USER_ENABLE: z.object({ userId: z.string().uuid() }).strict(),
  USER_RESET_CREDENTIALS: z.object({ userId: z.string().uuid() }).strict(),
  USER_DISABLE: z.object({ userId: z.string().uuid() }).strict(),
  // Changes the statutory time limit of one notified service. This is the
  // only way sla_days may change: never a direct edit, so a citizen's
  // guaranteed timeline cannot be altered without a Realm Governor quorum.
  SERVICE_SLA_SET: z.object({ serviceId: z.string().uuid(), slaDays: z.number().int().min(1).max(365) }).strict(),
  // Sets (or clears, with valueCode null) a single-valued classification axis
  // on the node the request is raised at -- e.g. urbanBodyType=NAGAR_PANCHAYAT,
  // policingModel=DISTRICT_POLICE_HQ. Never a direct edit, same quorum as
  // every other Lego setting, so one person cannot silently re-tag a
  // district's administrative structure.
  NODE_CLASSIFICATION_SET: z.object({ axisCode: z.string().regex(/^[a-z][a-zA-Z0-9]{1,40}$/), valueCode: z.string().regex(/^[A-Z][A-Z0-9_]{1,60}$/).nullable() }).strict(),
  // F108: an office moves along the participation ladder (L0 civic … L4 full).
  // Raised at the office's own node; the history is public on the office page.
  OFFICE_PARTICIPATION_SET: z.object({ officeId: z.string().uuid(), level: z.enum(['L0', 'L1', 'L2', 'L3', 'L4']), note: z.string().trim().max(500).optional() }).strict(),
  // F96: a locality (mohalla, tola, colony, hamlet, sector) under the ward or village the request is raised at.
  LOCALITY_ADD: z.object({ kind: z.enum(['MOHALLA', 'TOLA', 'COLONY', 'HAMLET', 'SECTOR', 'OTHER']), nameEn: z.string().trim().min(1).max(200), nameHi: z.string().trim().min(1).max(200) }).strict(),
  // F81: a unit present in the LGD directory but missing from the tree, added under the node the request is raised at.
  // F117: a new version of the data trust charter. Raised only at the national node (the national council's quorum).
  CHARTER_PUBLISH: z.object({ textEn: z.string().trim().min(100).max(30000), textHi: z.string().trim().min(100).max(30000) }).strict(),
  // F97: a volume limit or proof-of-work difficulty, as policy data. National node only.
  VOLUME_LIMIT_SET: z.object({ code: z.string().regex(/^[A-Z][A-Z_]{2,40}$/), value: z.number().int().min(0).max(1000) }).strict(),
  // Integrations: switch a connector on or off, set how often it runs, its https base URL and the NAME of the env variable holding its key. National node only.
  CONNECTOR_SET: z.object({
    connector: z.string().regex(/^[a-z][a-z0-9_]{1,60}$/), enabled: z.boolean(), intervalMinutes: z.number().int().min(5).max(525600),
    baseUrl: z.string().url().max(500).regex(/^https:\/\//).nullable(), authEnv: z.string().regex(/^INTEG_KEY_[A-Z0-9_]{1,40}$/).nullable()
  }).strict(),
  // AI gateway: register or change a model endpoint. National node only. Keys are never in the payload:
  // keyEnv names the server environment variable (AI_KEY_*) that holds the key.
  AI_PROVIDER_SET: z.object({
    code: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/), name: z.string().trim().min(2).max(200), modelClass: z.enum(['LLM', 'SLM', 'ASR']),
    protocol: z.enum(['OPENAI_COMPATIBLE', 'LOCAL_RULES']), endpoint: z.string().url().max(500).regex(/^https?:\/\//).nullable(),
    model: z.string().trim().min(1).max(200), hostedInIndia: z.boolean(), keyEnv: z.string().regex(/^AI_KEY_[A-Z0-9_]{1,40}$/).nullable(), enabled: z.boolean()
  }).strict(),
  // AI gateway: which provider serves an AI feature at the node the request is raised at (and below, unless overridden). providerCode null = off.
  AI_BINDING_SET: z.object({
    feature: z.string().regex(/^[a-z]+\.[a-z_]+$/), providerCode: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/).nullable(),
    fallbackCode: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/).nullable().optional(), maxOutputTokens: z.number().int().min(16).max(4000).optional()
  }).strict(),
  SCOPE_NODE_ADD: z.object({
    id: z.string().regex(/^[A-Za-z0-9_]{1,64}$/),
    level: z.enum(SCOPE_LEVELS).exclude(['NATION']),
    lgdCode: z.string().regex(/^[0-9]{1,12}$/).nullable(), nameEn: z.string().trim().min(1).max(200), nameHi: z.string().trim().min(1).max(200)
  }).strict(),
  // F72 custom role definition (cannot override built-in ROLES codes).
  CUSTOM_ROLE_SET: z.object({
    code: z.string().regex(/^[A-Z][A-Z0-9_]{2,40}$/),
    realm: z.enum(['CITIZEN', 'GOVERNMENT', 'PARTY', 'OBSERVER', 'ELECTION_AUTHORITY', 'PLATFORM', 'GOVERNANCE', 'OPERATIONS']),
    nameEn: z.string().trim().min(1).max(120),
    nameHi: z.string().trim().min(1).max(120),
    levels: z.array(z.enum(SCOPE_LEVELS)).min(1),
    sensitive: z.boolean().default(true),
    active: z.boolean().default(true)
  }).strict(),
  // F81 pod root registration & active status.
  POD_ROOT_SET: z.object({
    podId: z.string().regex(/^[A-Za-z0-9_-]{2,64}$/),
    nodeId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/),
    publicKey: z.string().trim().max(2000).nullable().optional(),
    endpointUrl: z.string().url().max(500).nullable().optional(),
    status: z.enum(['ACTIVE', 'SUSPENDED', 'RETIRED']).default('ACTIVE')
  }).strict(),
  // F109/F111 official channel directory entry for civic bridge.
  BRIDGE_CHANNEL_SET: z.object({
    id: z.string().uuid().optional(),
    officeId: z.string().uuid().nullable().optional(),
    entityCode: z.string().max(60).nullable().optional(),
    channelKind: z.enum(['CPGRAMS', 'STATE_PORTAL', 'EMAIL', 'POST', 'RTI']),
    addressOrUrl: z.string().trim().min(3).max(500),
    sourceCitation: z.string().trim().min(3).max(500),
    active: z.boolean().default(true)
  }).strict(),
  // State/National Hub pod roster admission.
  HUB_POD_SET: z.object({
    podId: z.string().regex(/^[A-Za-z0-9_-]{2,64}$/),
    rootNodeId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/),
    publicKey: z.string().trim().min(30).max(2000),
    keyId: z.string().trim().min(4).max(64),
    status: z.enum(['ACTIVE', 'SUSPENDED', 'QUARANTINED']).default('ACTIVE')
  }).strict(),
  // Phase 7: Geo constituencies & representatives, party units, MCC keys, councils & forum rules.
  GEO_AREA_SET: z.object({
    id: z.string().regex(/^[A-Za-z0-9_-]{2,64}$/),
    kind: z.enum(['PC', 'AC', 'PS_CLUSTER', 'ULB_WARD', 'PANCHAYAT_WARD']),
    code: z.string().trim().min(1).max(60),
    nameEn: z.string().trim().min(1).max(300),
    nameHi: z.string().trim().min(1).max(300),
    stateNodeId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/),
    constituencyId: z.string().optional(),
    sourceRef: z.string().trim().min(2).max(300),
    active: z.boolean().default(true),
    nodes: z.array(z.object({ nodeId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/), overlapShare: z.number().gt(0).lte(1).default(1) }).strict()).max(500).default([])
  }).strict(),
  GEO_REP_SET: z.object({
    id: z.string().uuid().optional(),
    areaId: z.string().regex(/^[A-Za-z0-9_-]{2,64}$/),
    nameEn: z.string().trim().min(1).max(200),
    nameHi: z.string().trim().min(1).max(200),
    officeTitle: z.string().trim().min(2).max(120),
    partyCode: z.string().trim().max(40).nullable().optional(),
    termFrom: z.string().date(),
    termTo: z.string().date().nullable().optional(),
    officeAddress: z.string().trim().max(500).nullable().optional(),
    officePhone: z.string().trim().max(40).nullable().optional(),
    userId: z.string().uuid().nullable().optional(),
    sourceRef: z.string().trim().min(2).max(300),
    active: z.boolean().default(true)
  }).strict(),
  PARTY_UNIT_SET: z.object({
    partyCode: z.string().regex(/^[A-Z0-9_-]{2,40}$/),
    nameEn: z.string().trim().min(1).max(200),
    nameHi: z.string().trim().min(1).max(200),
    status: z.enum(['ACTIVE', 'SUSPENDED']).default('ACTIVE')
  }).strict(),
  MCC_KEY_SET: z.object({
    keyId: z.string().trim().min(4).max(64),
    authorityName: z.string().trim().min(2).max(200),
    publicKey: z.string().trim().min(30).max(2000),
    active: z.boolean().default(true)
  }).strict(),
  GOV_COUNCIL_SET: z.object({
    id: z.string().uuid().optional(),
    level: z.enum(['DISTRICT', 'STATE', 'NATIONAL', 'WARD_COMMITTEE']),
    status: z.enum(['ACTIVE', 'INTERIM', 'DISSOLVED']).default('ACTIVE'),
    interim: z.boolean().default(false),
    interimExpiresAt: z.string().datetime().nullable().optional(),
    charterVersion: z.number().int().min(1).default(1)
  }).strict(),
  GOV_DECISION_ENFORCE: z.object({
    decisionId: z.string().uuid(),
    action: z.enum(['APPOINT_ROLE', 'REVOKE_ROLE', 'CHARTER_ADOPT']),
    userId: z.string().uuid().optional(),
    role: z.enum(['MODERATOR', 'RETALIATION_CELL', 'NEUTRALITY_PANEL', 'NAGRIK_MITRA']).optional(),
    termEnd: z.string().date().optional()
  }).strict(),
  FORUM_RULE_SET: z.object({
    code: z.string().regex(/^[A-Z][A-Z0-9_]{2,40}$/),
    textEn: z.string().trim().min(5).max(1000),
    textHi: z.string().trim().min(5).max(1000),
    version: z.number().int().min(1).default(1),
    active: z.boolean().default(true)
  }).strict(),
  DESK_RULE_SET: z.object({
    officeId: z.string().uuid(),
    step: z.string().trim().min(2).max(80),
    maxDays: z.number().int().min(1).max(365),
    sourceRef: z.string().trim().min(2).max(200)
  }).strict(),
  CRISIS_RATIFY: z.object({
    activationId: z.string().uuid(),
    status: z.enum(['ACTIVE', 'ENDED']).default('ACTIVE')
  }).strict()
} as const;

export type ChangeKind = keyof typeof PAYLOADS;
export const CHANGE_KINDS = Object.keys(PAYLOADS) as ChangeKind[];

/** Parsed, validated proposal. */
export interface ValidatedChange {
  kind: ChangeKind;
  nodeId: string;
  payload: Record<string, unknown>;
  /** Unique key of what this change touches at the node (one pending request per key). */
  targetKey: string;
  /** User the change is about, if any (proposer/approvers may not be this user). */
  subjectUserId: string | null;
}

/** Parses a payload for a kind, mapping zod issues to NP-VAL-0001 fields. */
export function parsePayload(kind: ChangeKind, raw: unknown): Record<string, unknown> {
  const r = PAYLOADS[kind].safeParse(raw);
  if (!r.success) {
    throw new AppError('NP-VAL-0001', { kind }, { fields: r.error.issues.map((i) => ({ path: `payload.${i.path.join('.')}`, message: i.message })) });
  }
  return r.data as Record<string, unknown>;
}

/** Explicit setting at a node from snapshot rows (undefined = inherit). */
function explicitAt<T extends { nodeId: string }>(list: T[], nodeId: string, match: (r: T) => boolean): T | undefined {
  return list.find((r) => r.nodeId === nodeId && match(r));
}

/**
 * Validates a proposal against current state. `db` is used for checks that
 * need fresh data (users, assignments, kill switches). Throws catalogue errors.
 */
export async function validateChange(db: pg.PoolClient, state: PolicyState, kind: ChangeKind, nodeId: string, rawPayload: unknown): Promise<ValidatedChange> {
  const node = state.nodes.get(nodeId);
  if (!node || !node.active) throw new AppError('NP-SCOPE-0001', { nodeId });
  const payload = parsePayload(kind, rawPayload);
  const { rows, snapshot } = state;
  let targetKey: string = kind;
  let subjectUserId: string | null = null;

  switch (kind) {
    case 'MODULE_SETTING': {
      const p = payload as z.infer<typeof PAYLOADS.MODULE_SETTING>;
      const m = snapshot.modules.get(p.moduleId);
      if (!m) throw new AppError('NP-CR-0007', { moduleId: p.moduleId });
      if (m.invariant && p.state === 'DISABLED') throw new AppError('NP-CR-0006', { moduleId: p.moduleId });
      const cur = explicitAt(rows.moduleSettings, nodeId, (r) => r.moduleId === p.moduleId)?.state ?? 'INHERIT';
      if (cur === p.state) throw new AppError('NP-CR-0005', { current: cur });
      targetKey = `MODULE_SETTING:${p.moduleId}`;
      break;
    }
    case 'FEATURE_SETTING': {
      const p = payload as z.infer<typeof PAYLOADS.FEATURE_SETTING>;
      const f = snapshot.features.get(p.featureCode);
      if (!f) throw new AppError('NP-CR-0007', { featureCode: p.featureCode });
      if (f.feature.invariant && p.state === 'DISABLED') throw new AppError('NP-CR-0006', { featureCode: p.featureCode });
      const cur = explicitAt(rows.featureSettings, nodeId, (r) => r.featureCode === p.featureCode)?.state ?? 'INHERIT';
      if (cur === p.state) throw new AppError('NP-CR-0005', { current: cur });
      targetKey = `FEATURE_SETTING:${p.featureCode}`;
      break;
    }
    case 'REALM_SETTING': {
      const p = payload as z.infer<typeof PAYLOADS.REALM_SETTING>;
      const cur = explicitAt(rows.realmSettings, nodeId, (r) => r.realm === p.realm)?.state ?? 'INHERIT';
      if (cur === p.state) throw new AppError('NP-CR-0005', { current: cur });
      targetKey = `REALM_SETTING:${p.realm}`;
      break;
    }
    case 'PERMISSION': {
      const p = payload as z.infer<typeof PAYLOADS.PERMISSION>;
      const f = snapshot.features.get(p.featureCode);
      if (!f) throw new AppError('NP-CR-0007', { featureCode: p.featureCode });
      // Governance permissions are fixed in code so nobody can vote the governors out of governing.
      if (f.module.invariant && f.module.realm === 'GOVERNANCE') throw new AppError('NP-CR-0006', { featureCode: p.featureCode });
      if (!getRole(p.role)) {
        const crRole = await db.query('SELECT 1 FROM platform.custom_roles WHERE code = $1 AND active', [p.role]);
        if (!crRole.rowCount) throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'payload.role', message: 'unknown role' }] });
      }
      if (p.actions) {
        for (const a of p.actions) {
          if (!f.feature.actions.includes(a)) {
            throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'payload.actions', message: `${a} is not an action of ${p.featureCode}` }] });
          }
        }
        p.actions = [...new Set(p.actions)].sort() as Action[];
      }
      const cur = explicitAt(rows.permissions, nodeId, (r) => r.featureCode === p.featureCode && r.role === p.role);
      const same = p.actions === null ? cur === undefined : cur !== undefined && [...cur.actions].sort().join(',') === p.actions.join(',');
      if (same) throw new AppError('NP-CR-0005', {});
      targetKey = `PERMISSION:${p.featureCode}:${p.role}`;
      break;
    }
    case 'ROLE_GRANT': {
      const p = payload as z.infer<typeof PAYLOADS.ROLE_GRANT>;
      if (p.expiresAt) {
        const t = new Date(p.expiresAt).getTime();
        if (t <= Date.now() || t > Date.now() + 366 * 86_400_000) {
          throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'payload.expiresAt', message: 'must be in the future and within a year' }] });
        }
      }
      let role = getRole(p.role);
      if (!role) {
        const crRole = await db.query<{ realm: string; levels: ScopeLevel[] }>(
          'SELECT realm, levels FROM platform.custom_roles WHERE code = $1 AND active',
          [p.role]
        );
        if (crRole.rows[0]) {
          role = { code: p.role, realm: crRole.rows[0].realm as never, nameEn: p.role, nameHi: p.role, staff: crRole.rows[0].realm !== 'CITIZEN', sensitive: true, levels: crRole.rows[0].levels };
        }
      }
      if (!role || !role.staff) throw new AppError('NP-SCOPE-0002', { role: p.role, reason: 'unknown or not a staff role' });
      if (!role.levels.includes(node.level)) throw new AppError('NP-SCOPE-0002', { role: p.role, level: node.level });
      const u = await db.query('SELECT 1 FROM iam.users WHERE id = $1', [p.userId]);
      if (!u.rowCount) throw new AppError('NP-USER-0002', { userId: p.userId });
      const dup = await db.query('SELECT 1 FROM iam.role_assignments WHERE user_id = $1 AND role = $2 AND node_id = $3 AND revoked_at IS NULL', [p.userId, p.role, nodeId]);
      if (dup.rowCount) throw new AppError('NP-CR-0005', { reason: 'already assigned' });
      subjectUserId = p.userId;
      targetKey = `ROLE:${p.userId}:${p.role}`;
      break;
    }
    case 'ROLE_REVOKE': {
      const p = payload as z.infer<typeof PAYLOADS.ROLE_REVOKE>;
      const r = await db.query<{ user_id: string; role: string; node_id: string; revoked_at: Date | null }>(
        'SELECT user_id, role, node_id, revoked_at FROM iam.role_assignments WHERE id = $1',
        [p.assignmentId]
      );
      const a = r.rows[0];
      if (!a || a.revoked_at) throw new AppError('NP-CR-0005', { reason: 'assignment not active' });
      // The request must be raised at the node where the role was granted.
      if (a.node_id !== nodeId) throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'nodeId', message: `assignment belongs to ${a.node_id}` }] });
      subjectUserId = a.user_id;
      targetKey = `ROLE:${a.user_id}:${a.role}`;
      break;
    }
    case 'KILL_SWITCH_RATIFY': {
      const p = payload as z.infer<typeof PAYLOADS.KILL_SWITCH_RATIFY>;
      const r = await db.query<{ node_id: string; module_id: string }>(
        'SELECT node_id, module_id FROM platform.kill_switches WHERE id = $1 AND cleared_at IS NULL AND expires_at > now()',
        [p.killSwitchId]
      );
      const k = r.rows[0];
      if (!k) throw new AppError('NP-KILL-0003', { killSwitchId: p.killSwitchId });
      if (k.node_id !== nodeId) throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'nodeId', message: `kill switch belongs to ${k.node_id}` }] });
      targetKey = `MODULE_SETTING:${k.module_id}`;
      break;
    }
    case 'QUORUM_CONFIG': {
      const p = payload as z.infer<typeof PAYLOADS.QUORUM_CONFIG>;
      // Quorum rules apply platform-wide, so only the root of the tree may change them.
      if (node.parentId !== null) throw new AppError('NP-POL-0001', { reason: 'quorum changes only at the root node' });
      const r = await db.query<{ required: number }>('SELECT required FROM platform.quorum_config WHERE level = $1', [p.level]);
      if (r.rows[0]?.required === p.required) throw new AppError('NP-CR-0005', {});
      targetKey = `QUORUM_CONFIG:${p.level}`;
      break;
    }
    case 'USER_ENABLE':
    case 'USER_DISABLE':
    case 'USER_RESET_CREDENTIALS': {
      const p = payload as { userId: string };
      const u = await db.query<{ status: string }>('SELECT status FROM iam.users WHERE id = $1', [p.userId]);
      if (!u.rows[0]) throw new AppError('NP-USER-0002', { userId: p.userId });
      if (kind === 'USER_ENABLE' && u.rows[0].status === 'ACTIVE') throw new AppError('NP-CR-0005', { reason: 'already active' });
      if (kind === 'USER_DISABLE' && u.rows[0].status === 'DISABLED') throw new AppError('NP-CR-0005', { reason: 'already disabled' });
      // Every active role of the subject must sit inside the request node's subtree.
      const ra = await db.query<{ path: string }>(
        `SELECT n.path::text AS path FROM iam.role_assignments ra JOIN platform.scope_nodes n ON n.id = ra.node_id
          WHERE ra.user_id = $1 AND ra.revoked_at IS NULL`,
        [p.userId]
      );
      for (const r of ra.rows) {
        if (!isAncestorOrSelf(node.path, r.path.split('.'))) throw new AppError('NP-POL-0001', { reason: 'subject has a role outside this node' });
      }
      subjectUserId = p.userId;
      targetKey = `USER:${p.userId}`;
      break;
    }
    case 'SERVICE_SLA_SET': {
      const p = payload as z.infer<typeof PAYLOADS.SERVICE_SLA_SET>;
      const s = await db.query<{ node_id: string; sla_days: number }>('SELECT node_id, sla_days FROM registry.services WHERE id = $1 AND active', [p.serviceId]);
      const row = s.rows[0];
      if (!row) throw new AppError('NP-REG-0003', { serviceId: p.serviceId });
      // The request must be raised at the service's own node (no acting on another area's timeline).
      if (row.node_id !== nodeId) throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'nodeId', message: `service belongs to ${row.node_id}` }] });
      if (row.sla_days === p.slaDays) throw new AppError('NP-CR-0005', { current: row.sla_days });
      targetKey = `SERVICE_SLA_SET:${p.serviceId}`;
      break;
    }
    case 'NODE_CLASSIFICATION_SET': {
      const p = payload as z.infer<typeof PAYLOADS.NODE_CLASSIFICATION_SET>;
      const axis = await db.query<{ multi: boolean }>('SELECT multi FROM platform.classification_axes WHERE code = $1 AND active', [p.axisCode]);
      if (!axis.rows[0]) throw new AppError('NP-CLASS-0001', { axisCode: p.axisCode });
      if (axis.rows[0].multi) throw new AppError('NP-CLASS-0003', { axisCode: p.axisCode });
      if (p.valueCode !== null) {
        const val = await db.query('SELECT 1 FROM platform.classification_values WHERE axis_code = $1 AND code = $2 AND active', [p.axisCode, p.valueCode]);
        if (!val.rowCount) throw new AppError('NP-CLASS-0002', { axisCode: p.axisCode, valueCode: p.valueCode });
      }
      const cur = await db.query<{ value_code: string }>('SELECT value_code FROM platform.node_classifications WHERE node_id = $1 AND axis_code = $2', [nodeId, p.axisCode]);
      if ((cur.rows[0]?.value_code ?? null) === p.valueCode) throw new AppError('NP-CR-0005', { current: cur.rows[0]?.value_code ?? null });
      targetKey = `NODE_CLASSIFICATION_SET:${nodeId}:${p.axisCode}`;
      break;
    }
    case 'OFFICE_PARTICIPATION_SET': {
      const p = payload as z.infer<typeof PAYLOADS.OFFICE_PARTICIPATION_SET>;
      const o = await db.query<{ node_id: string; participation_level: string }>('SELECT node_id, participation_level FROM registry.offices WHERE id = $1 AND active', [p.officeId]);
      if (!o.rows[0]) throw new AppError('NP-REG-0001', { officeId: p.officeId });
      if (o.rows[0].node_id !== nodeId) throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'nodeId', message: `office belongs to ${o.rows[0].node_id}` }] });
      if (o.rows[0].participation_level === p.level) throw new AppError('NP-CR-0005', { current: p.level });
      targetKey = `OFFICE_PARTICIPATION_SET:${p.officeId}`;
      break;
    }
    case 'LOCALITY_ADD': {
      const p = payload as z.infer<typeof PAYLOADS.LOCALITY_ADD>;
      const kids = [...state.nodes.values()].some((x) => x.parentId === nodeId && x.active);
      if (kids) throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'nodeId', message: 'localities go under the finest area (a ward or village)' }] });
      const dup = await db.query('SELECT 1 FROM registry.localities WHERE node_id = $1 AND lower(name_en) = lower($2)', [nodeId, p.nameEn]);
      if (dup.rowCount) throw new AppError('NP-CR-0005', {});
      targetKey = `LOCALITY_ADD:${nodeId}:${p.nameEn.toLowerCase()}`;
      break;
    }
    case 'CHARTER_PUBLISH':
    case 'VOLUME_LIMIT_SET': {
      if (node.level !== 'NATION') throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'nodeId', message: 'raised at the national node only' }] });
      if (kind === 'VOLUME_LIMIT_SET') {
        const p = payload as z.infer<typeof PAYLOADS.VOLUME_LIMIT_SET>;
        const cur = await db.query<{ value: number; unit: string }>('SELECT value, unit FROM platform.volume_limits WHERE code = $1', [p.code]);
        if (!cur.rows[0]) throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'payload.code', message: 'unknown limit' }] });
        if (cur.rows[0].unit === 'BITS' && p.value > 24) throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'payload.value', message: 'at most 24 bits (must stay usable on basic phones)' }] });
        if (cur.rows[0].value === p.value) throw new AppError('NP-CR-0005', {});
        targetKey = `VOLUME_LIMIT_SET:${p.code}`;
      } else targetKey = 'CHARTER_PUBLISH';
      break;
    }
    case 'CONNECTOR_SET': {
      if (node.level !== 'NATION') throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'nodeId', message: 'raised at the national node only' }] });
      const p = payload as z.infer<typeof PAYLOADS.CONNECTOR_SET>;
      if (!connector(p.connector)) throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'payload.connector', message: 'unknown connector' }] });
      targetKey = `CONNECTOR_SET:${p.connector}`;
      break;
    }
    case 'AI_PROVIDER_SET': {
      if (node.level !== 'NATION') throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'nodeId', message: 'raised at the national node only' }] });
      const p = payload as z.infer<typeof PAYLOADS.AI_PROVIDER_SET>;
      if (p.protocol !== 'LOCAL_RULES' && !p.endpoint) throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'payload.endpoint', message: 'an external model needs an endpoint' }] });
      if (p.endpoint && p.endpoint.startsWith('http://')) throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'payload.endpoint', message: 'must use https' }] });
      targetKey = `AI_PROVIDER_SET:${p.code}`;
      break;
    }
    case 'AI_BINDING_SET': {
      const p = payload as z.infer<typeof PAYLOADS.AI_BINDING_SET>;
      if (!AI_FEATURE_CODES.includes(p.feature)) throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'payload.feature', message: `one of ${AI_FEATURE_CODES.join(', ')}` }] });
      for (const code of [p.providerCode, p.fallbackCode ?? null]) {
        if (code === null) continue;
        const pr = await db.query('SELECT 1 FROM ai.providers WHERE code = $1 AND enabled', [code]);
        if (!pr.rowCount) throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'payload.providerCode', message: `unknown or disabled provider ${code}` }] });
      }
      targetKey = `AI_BINDING_SET:${nodeId}:${p.feature}`;
      break;
    }
    case 'SCOPE_NODE_ADD': {
      const p = payload as z.infer<typeof PAYLOADS.SCOPE_NODE_ADD>;
      if (state.nodes.has(p.id)) throw new AppError('NP-CR-0005', { id: p.id });
      const ORDER: readonly string[] = SCOPE_LEVELS;
      if (ORDER.indexOf(p.level) <= ORDER.indexOf(node.level)) {
        throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'payload.level', message: `${p.level} cannot sit under ${node.level}` }] });
      }
      targetKey = `SCOPE_NODE_ADD:${p.id}`;
      break;
    }
    case 'CUSTOM_ROLE_SET': {
      if (!['NATION', 'STATE', 'UNION_TERRITORY'].includes(node.level)) {
        throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'nodeId', message: 'CUSTOM_ROLE_SET must be raised at NATION, STATE, or UNION_TERRITORY level' }] });
      }
      const p = payload as z.infer<typeof PAYLOADS.CUSTOM_ROLE_SET>;
      if (getRole(p.code)) throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'payload.code', message: 'cannot override built-in role' }] });
      targetKey = `CUSTOM_ROLE_SET:${p.code}`;
      break;
    }
    case 'POD_ROOT_SET': {
      if (!['NATION', 'STATE', 'UNION_TERRITORY'].includes(node.level)) {
        throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'nodeId', message: 'POD_ROOT_SET must be raised at NATION, STATE, or UNION_TERRITORY level' }] });
      }
      const p = payload as z.infer<typeof PAYLOADS.POD_ROOT_SET>;
      if (!state.nodes.has(p.nodeId)) throw new AppError('NP-SCOPE-0001', { nodeId: p.nodeId });
      targetKey = `POD_ROOT_SET:${p.podId}`;
      break;
    }
    case 'BRIDGE_CHANNEL_SET': {
      const p = payload as z.infer<typeof PAYLOADS.BRIDGE_CHANNEL_SET>;
      targetKey = `BRIDGE_CHANNEL_SET:${nodeId}:${p.channelKind}:${p.addressOrUrl.slice(0, 80)}`;
      break;
    }
    case 'HUB_POD_SET': {
      if (!['NATION', 'STATE', 'UNION_TERRITORY'].includes(node.level)) {
        throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'nodeId', message: 'HUB_POD_SET must be raised at NATION, STATE, or UNION_TERRITORY level' }] });
      }
      const p = payload as z.infer<typeof PAYLOADS.HUB_POD_SET>;
      if (!state.nodes.has(p.rootNodeId)) throw new AppError('NP-SCOPE-0001', { nodeId: p.rootNodeId });
      targetKey = `HUB_POD_SET:${p.podId}`;
      break;
    }
    case 'GEO_AREA_SET': {
      const p = payload as z.infer<typeof PAYLOADS.GEO_AREA_SET>;
      if (!state.nodes.has(p.stateNodeId)) throw new AppError('NP-SCOPE-0001', { nodeId: p.stateNodeId });
      for (const n of p.nodes) if (!state.nodes.has(n.nodeId)) throw new AppError('NP-SCOPE-0001', { nodeId: n.nodeId });
      targetKey = `GEO_AREA_SET:${p.id}`;
      break;
    }
    case 'GEO_REP_SET': {
      const p = payload as z.infer<typeof PAYLOADS.GEO_REP_SET>;
      const area = await db.query('SELECT 1 FROM geo.election_areas WHERE id = $1 AND active', [p.areaId]);
      if (!area.rowCount) throw new AppError('NP-GEO-0001', { areaId: p.areaId });
      subjectUserId = p.userId ?? null;
      targetKey = `GEO_REP_SET:${p.id ?? `${p.areaId}:${p.officeTitle}`}`;
      break;
    }
    case 'PARTY_UNIT_SET': {
      const p = payload as z.infer<typeof PAYLOADS.PARTY_UNIT_SET>;
      targetKey = `PARTY_UNIT_SET:${nodeId}:${p.partyCode}`;
      break;
    }
    case 'MCC_KEY_SET': {
      const p = payload as z.infer<typeof PAYLOADS.MCC_KEY_SET>;
      targetKey = `MCC_KEY_SET:${p.keyId}`;
      break;
    }
    case 'GOV_COUNCIL_SET': {
      const p = payload as z.infer<typeof PAYLOADS.GOV_COUNCIL_SET>;
      targetKey = `GOV_COUNCIL_SET:${p.id ?? `${nodeId}:${p.level}`}`;
      break;
    }
    case 'GOV_DECISION_ENFORCE': {
      const p = payload as z.infer<typeof PAYLOADS.GOV_DECISION_ENFORCE>;
      const dec = await db.query('SELECT 1 FROM gov.decisions WHERE id = $1', [p.decisionId]);
      if (!dec.rowCount) throw new AppError('NP-GOV-0001', { decisionId: p.decisionId });
      subjectUserId = p.userId ?? null;
      targetKey = `GOV_DECISION_ENFORCE:${p.decisionId}`;
      break;
    }
    case 'FORUM_RULE_SET': {
      const p = payload as z.infer<typeof PAYLOADS.FORUM_RULE_SET>;
      targetKey = `FORUM_RULE_SET:${p.code}`;
      break;
    }
    case 'DESK_RULE_SET': {
      const p = payload as z.infer<typeof PAYLOADS.DESK_RULE_SET>;
      targetKey = `DESK_RULE_SET:${p.officeId}:${p.step}`;
      break;
    }
    case 'CRISIS_RATIFY': {
      const p = payload as z.infer<typeof PAYLOADS.CRISIS_RATIFY>;
      const act = await db.query('SELECT 1 FROM crisis.activations WHERE id = $1', [p.activationId]);
      if (!act.rowCount) throw new AppError('NP-CRISIS-0001', { activationId: p.activationId });
      targetKey = `CRISIS_RATIFY:${p.activationId}`;
      break;
    }
  }
  return { kind, nodeId, payload, targetKey, subjectUserId };
}

/** Returns snapshot rows with the proposed change applied (for impact preview). */
export function rowsWithChange(rows: SnapshotRows, ch: ValidatedChange, killSwitchModuleId?: string): SnapshotRows {
  const next: SnapshotRows = {
    ...rows,
    moduleSettings: [...rows.moduleSettings],
    featureSettings: [...rows.featureSettings],
    realmSettings: [...rows.realmSettings],
    permissions: [...rows.permissions]
  };
  const n = ch.nodeId;
  const p = ch.payload as Record<string, string>;
  if (ch.kind === 'MODULE_SETTING' || (ch.kind === 'KILL_SWITCH_RATIFY' && killSwitchModuleId)) {
    const moduleId = ch.kind === 'MODULE_SETTING' ? p.moduleId! : killSwitchModuleId!;
    const state = ch.kind === 'MODULE_SETTING' ? p.state! : 'DISABLED';
    next.moduleSettings = next.moduleSettings.filter((r) => !(r.nodeId === n && r.moduleId === moduleId));
    if (state !== 'INHERIT') next.moduleSettings.push({ nodeId: n, moduleId, state: state as 'ENABLED' | 'DISABLED' });
  } else if (ch.kind === 'FEATURE_SETTING') {
    next.featureSettings = next.featureSettings.filter((r) => !(r.nodeId === n && r.featureCode === p.featureCode));
    if (p.state !== 'INHERIT') next.featureSettings.push({ nodeId: n, featureCode: p.featureCode!, state: p.state as 'ENABLED' | 'DISABLED' });
  } else if (ch.kind === 'REALM_SETTING') {
    next.realmSettings = next.realmSettings.filter((r) => !(r.nodeId === n && r.realm === p.realm));
    if (p.state !== 'INHERIT') next.realmSettings.push({ nodeId: n, realm: p.realm as 'GOVERNMENT', state: p.state as 'ENABLED' | 'DISABLED' });
  }
  return next;
}

/** One line of the impact preview. */
export interface ImpactLine {
  featureCode: string;
  /** Availability before → after. */
  from: boolean;
  to: boolean;
  /** Number of jurisdiction nodes whose availability changes. */
  nodes: number;
  /** Up to five example node ids. */
  sample: string[];
}

/**
 * Impact preview. For availability changes: which features change at how many
 * nodes in the subtree (capped at 5,000 nodes; `truncated` says if the cap hit).
 * For permission changes: the role's actions before and after at the node.
 */
export function computeImpact(state: PolicyState, ch: ValidatedChange, subtree: string[], truncated: boolean, killSwitchModuleId?: string): Record<string, unknown> {
  if (ch.kind === 'PERMISSION') {
    const p = ch.payload as z.infer<typeof PAYLOADS.PERMISSION>;
    const f = state.snapshot.features.get(p.featureCode)!;
    const path = state.nodes.get(ch.nodeId)!.path;
    const before = grantedActions(state.snapshot, f.feature, p.role, path);
    const afterRows = { ...state.rows, permissions: state.rows.permissions.filter((r) => !(r.nodeId === ch.nodeId && r.featureCode === p.featureCode && r.role === p.role)) };
    if (p.actions) afterRows.permissions.push({ nodeId: ch.nodeId, featureCode: p.featureCode, role: p.role, actions: p.actions });
    const after = grantedActions(buildSnapshot(afterRows), f.feature, p.role, path);
    return { type: 'permission', role: p.role, featureCode: p.featureCode, before: before.actions, after: after.actions, appliesToSubtree: true };
  }
  if (!['MODULE_SETTING', 'FEATURE_SETTING', 'REALM_SETTING', 'KILL_SWITCH_RATIFY'].includes(ch.kind)) {
    return { type: 'account', note: 'affects one account; no availability change' };
  }
  const after = buildSnapshot(rowsWithChange(state.rows, ch, killSwitchModuleId));
  const now = new Date();
  const lines = new Map<string, ImpactLine>();
  for (const nodeId of subtree) {
    const path = state.nodes.get(nodeId)!.path;
    for (const code of state.snapshot.features.keys()) {
      const b = featureAvailability(state.snapshot, code, path, now);
      const a = featureAvailability(after, code, path, now);
      if (a === b) continue;
      const key = `${code}:${b}:${a}`;
      const line = lines.get(key) ?? { featureCode: code, from: b, to: a, nodes: 0, sample: [] };
      line.nodes += 1;
      if (line.sample.length < 5) line.sample.push(nodeId);
      lines.set(key, line);
    }
  }
  return {
    type: 'availability',
    lines: [...lines.values()],
    conflicts: detectHierarchyConflicts(after, state.nodes.get(ch.nodeId)!.path),
    nodesChecked: subtree.length,
    truncated
  };
}

/** Result of applying a change; `oneTimePassword` only for credential resets. */
export interface ApplyResult {
  oneTimePassword?: string;
}

/**
 * Applies an approved change inside the caller's platform transaction.
 * `finalApproverId` is recorded as the actor for revocations.
 */
export async function applyChange(
  c: pg.PoolClient,
  cr: { id: string; kind: ChangeKind; node_id: string; payload: Record<string, unknown>; proposed_by: string },
  finalApproverId: string,
  ip: string | null
): Promise<ApplyResult> {
  const p = cr.payload as Record<string, string>;
  const n = cr.node_id;
  switch (cr.kind) {
    case 'MODULE_SETTING':
      if (p.state === 'INHERIT') await c.query('DELETE FROM platform.module_settings WHERE node_id = $1 AND module_id = $2', [n, p.moduleId]);
      else
        await c.query(
          `INSERT INTO platform.module_settings (node_id, module_id, state, change_request_id) VALUES ($1, $2, $3, $4)
           ON CONFLICT (node_id, module_id) DO UPDATE SET state = EXCLUDED.state, change_request_id = EXCLUDED.change_request_id, updated_at = now()`,
          [n, p.moduleId, p.state, cr.id]
        );
      return {};
    case 'FEATURE_SETTING':
      if (p.state === 'INHERIT') await c.query('DELETE FROM platform.feature_settings WHERE node_id = $1 AND feature_code = $2', [n, p.featureCode]);
      else
        await c.query(
          `INSERT INTO platform.feature_settings (node_id, feature_code, state, change_request_id) VALUES ($1, $2, $3, $4)
           ON CONFLICT (node_id, feature_code) DO UPDATE SET state = EXCLUDED.state, change_request_id = EXCLUDED.change_request_id, updated_at = now()`,
          [n, p.featureCode, p.state, cr.id]
        );
      return {};
    case 'REALM_SETTING':
      if (p.state === 'INHERIT') await c.query('DELETE FROM platform.realm_settings WHERE node_id = $1 AND realm = $2', [n, p.realm]);
      else
        await c.query(
          `INSERT INTO platform.realm_settings (node_id, realm, state, change_request_id) VALUES ($1, $2, $3, $4)
           ON CONFLICT (node_id, realm) DO UPDATE SET state = EXCLUDED.state, change_request_id = EXCLUDED.change_request_id, updated_at = now()`,
          [n, p.realm, p.state, cr.id]
        );
      return {};
    case 'PERMISSION': {
      const actions = (cr.payload as { actions: Action[] | null }).actions;
      if (actions === null) await c.query('DELETE FROM platform.permissions WHERE node_id = $1 AND feature_code = $2 AND role = $3', [n, p.featureCode, p.role]);
      else
        await c.query(
          `INSERT INTO platform.permissions (node_id, feature_code, role, actions, change_request_id) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (node_id, feature_code, role) DO UPDATE SET actions = EXCLUDED.actions, change_request_id = EXCLUDED.change_request_id, updated_at = now()`,
          [n, p.featureCode, p.role, actions, cr.id]
        );
      return {};
    }
    case 'ROLE_GRANT':
      await c.query(
        `INSERT INTO iam.role_assignments (user_id, role, node_id, granted_by, change_request_id, expires_at) VALUES ($1, $2, $3, $4, $5, $6)`,
        [p.userId, p.role, n, cr.proposed_by, cr.id, p.expiresAt ?? null]
      );
      return {};
    case 'ROLE_REVOKE': {
      const r = await c.query(`UPDATE iam.role_assignments SET revoked_at = now(), revoked_by = $2 WHERE id = $1 AND revoked_at IS NULL`, [p.assignmentId, finalApproverId]);
      if (r.rowCount !== 1) throw new AppError('NP-CR-0008', { reason: 'assignment no longer active' });
      return {};
    }
    case 'KILL_SWITCH_RATIFY': {
      const k = await c.query<{ module_id: string }>(
        `UPDATE platform.kill_switches SET cleared_at = now(), cleared_by = $2, ratified_by_cr = $3
          WHERE id = $1 AND cleared_at IS NULL AND expires_at > now() RETURNING module_id`,
        [p.killSwitchId, finalApproverId, cr.id]
      );
      if (!k.rows[0]) throw new AppError('NP-CR-0008', { reason: 'kill switch expired or cleared before ratification' });
      // Ratification turns the temporary stop into a normal DISABLED setting at the node.
      await c.query(
        `INSERT INTO platform.module_settings (node_id, module_id, state, change_request_id) VALUES ($1, $2, 'DISABLED', $3)
         ON CONFLICT (node_id, module_id) DO UPDATE SET state = 'DISABLED', change_request_id = EXCLUDED.change_request_id, updated_at = now()`,
        [n, k.rows[0].module_id, cr.id]
      );
      return {};
    }
    case 'QUORUM_CONFIG':
      await c.query('UPDATE platform.quorum_config SET required = $2 WHERE level = $1', [p.level, (cr.payload as { required: number }).required]);
      return {};
    case 'USER_ENABLE':
      await c.query(`UPDATE iam.users SET status = 'ACTIVE', failed_logins = 0, locked_until = NULL WHERE id = $1`, [p.userId]);
      await writeAudit(c, 'iam', { action: 'iam.user.enabled', actorId: finalApproverId, ip, targetType: 'user', targetId: p.userId!, detail: { changeRequestId: cr.id } });
      return {};
    case 'USER_DISABLE': {
      await c.query(`UPDATE iam.users SET status = 'DISABLED' WHERE id = $1`, [p.userId]);
      // Signing out everywhere is part of disabling.
      await c.query(`UPDATE iam.sessions SET revoked_at = now(), revoke_reason = 'account_disabled' WHERE user_id = $1 AND revoked_at IS NULL`, [p.userId]);
      await writeAudit(c, 'iam', { action: 'iam.user.disabled', actorId: finalApproverId, ip, targetType: 'user', targetId: p.userId!, detail: { changeRequestId: cr.id } });
      return {};
    }
    case 'USER_RESET_CREDENTIALS': {
      const oneTimePassword = generateOneTimePassword();
      await c.query(
        `UPDATE iam.users SET password_hash = $2, password_changed_at = now(), must_change_password = true,
                totp_secret_enc = NULL, totp_enrolled_at = NULL, totp_last_step = NULL, failed_logins = 0, locked_until = NULL
          WHERE id = $1`,
        [p.userId, await hashPassword(oneTimePassword)]
      );
      // Any existing session of the account is no longer trustworthy.
      await c.query(`UPDATE iam.sessions SET revoked_at = now(), revoke_reason = 'credentials_reset' WHERE user_id = $1 AND revoked_at IS NULL`, [p.userId]);
      await writeAudit(c, 'iam', { action: 'iam.user.credentials_reset', actorId: finalApproverId, ip, targetType: 'user', targetId: p.userId!, detail: { changeRequestId: cr.id } });
      return { oneTimePassword };
    }
    case 'SERVICE_SLA_SET': {
      const slaDays = (cr.payload as { slaDays: number }).slaDays;
      const r = await c.query('UPDATE registry.services SET sla_days = $2, change_request_id = $3, updated_at = now() WHERE id = $1 AND active', [
        (cr.payload as { serviceId: string }).serviceId, slaDays, cr.id
      ]);
      if (r.rowCount !== 1) throw new AppError('NP-CR-0008', { reason: 'service no longer active' });
      return {};
    }
    case 'NODE_CLASSIFICATION_SET': {
      const cp = cr.payload as unknown as { axisCode: string; valueCode: string | null };
      if (cp.valueCode === null) {
        await c.query('DELETE FROM platform.node_classifications WHERE node_id = $1 AND axis_code = $2', [n, cp.axisCode]);
      } else {
        await c.query(
          `INSERT INTO platform.node_classifications (node_id, axis_code, value_code, change_request_id, created_by)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (node_id, axis_code) DO UPDATE SET value_code = EXCLUDED.value_code, change_request_id = EXCLUDED.change_request_id, updated_at = now()`,
          [n, cp.axisCode, cp.valueCode, cr.id, cr.proposed_by]
        );
      }
      return {};
    }
    case 'OFFICE_PARTICIPATION_SET': {
      const cp = cr.payload as unknown as { officeId: string; level: string; note?: string };
      const cur = await c.query<{ participation_level: string }>('SELECT participation_level FROM registry.offices WHERE id = $1 FOR UPDATE', [cp.officeId]);
      if (!cur.rows[0]) throw new AppError('NP-CR-0008', { reason: 'office gone' });
      await c.query('UPDATE registry.offices SET participation_level = $2, updated_at = now() WHERE id = $1', [cp.officeId, cp.level]);
      await c.query('INSERT INTO registry.participation_history (office_id, from_level, to_level, change_request_id, note) VALUES ($1,$2,$3,$4,$5)', [cp.officeId, cur.rows[0].participation_level, cp.level, cr.id, cp.note ?? null]);
      return {};
    }
    case 'LOCALITY_ADD': {
      const cp = cr.payload as unknown as { kind: string; nameEn: string; nameHi: string };
      await c.query('INSERT INTO registry.localities (node_id, kind, name_en, name_hi, change_request_id) VALUES ($1,$2,$3,$4,$5)', [n, cp.kind, cp.nameEn, cp.nameHi, cr.id]);
      return {};
    }
    case 'CHARTER_PUBLISH': {
      const cp = cr.payload as unknown as { textEn: string; textHi: string };
      await c.query('INSERT INTO platform.charter_versions (version, text_en, text_hi, change_request_id) SELECT coalesce(max(version), 0) + 1, $1, $2, $3 FROM platform.charter_versions', [cp.textEn, cp.textHi, cr.id]);
      return {};
    }
    case 'VOLUME_LIMIT_SET': {
      const cp = cr.payload as unknown as { code: string; value: number };
      await c.query('UPDATE platform.volume_limits SET value = $2 WHERE code = $1', [cp.code, cp.value]);
      return {};
    }
    case 'CONNECTOR_SET': {
      const cp = cr.payload as unknown as z.infer<typeof PAYLOADS.CONNECTOR_SET>;
      await c.query(
        `INSERT INTO integ.connector_settings (connector, enabled, interval_minutes, base_url, auth_env, change_request_id) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (connector) DO UPDATE SET enabled = $2, interval_minutes = $3, base_url = $4, auth_env = $5, change_request_id = $6, updated_at = now()`,
        [cp.connector, cp.enabled, cp.intervalMinutes, cp.baseUrl, cp.authEnv, cr.id]
      );
      return {};
    }
    case 'AI_PROVIDER_SET': {
      const cp = cr.payload as unknown as z.infer<typeof PAYLOADS.AI_PROVIDER_SET>;
      await c.query(
        `INSERT INTO ai.providers (code, name, model_class, protocol, endpoint, model, hosted_in_india, key_env, enabled, change_request_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (code) DO UPDATE SET name = $2, model_class = $3, protocol = $4, endpoint = $5, model = $6, hosted_in_india = $7, key_env = $8,
                enabled = $9, change_request_id = $10, updated_at = now()`,
        [cp.code, cp.name, cp.modelClass, cp.protocol, cp.endpoint, cp.model, cp.hostedInIndia, cp.keyEnv, cp.enabled, cr.id]
      );
      return {};
    }
    case 'AI_BINDING_SET': {
      const cp = cr.payload as unknown as z.infer<typeof PAYLOADS.AI_BINDING_SET>;
      const max = cp.maxOutputTokens ?? 400;
      await c.query(
        `INSERT INTO ai.bindings (node_id, feature, provider_code, fallback_code, max_output_tokens, change_request_id) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (node_id, feature) DO UPDATE SET provider_code = $3, fallback_code = $4, max_output_tokens = $5, change_request_id = $6, updated_at = now()`,
        [n, cp.feature, cp.providerCode, cp.fallbackCode ?? null, max, cr.id]
      );
      await c.query('INSERT INTO ai.bindings_history (node_id, feature, provider_code, fallback_code, max_output_tokens, change_request_id) VALUES ($1,$2,$3,$4,$5,$6)',
        [n, cp.feature, cp.providerCode, cp.fallbackCode ?? null, max, cr.id]);
      return {};
    }
    case 'SCOPE_NODE_ADD': {
      const cp = cr.payload as unknown as { id: string; level: string; lgdCode: string | null; nameEn: string; nameHi: string };
      await c.query(
        `INSERT INTO platform.scope_nodes (id, parent_id, level, lgd_code, name_en, name_hi, path)
         SELECT $1, $2, $3, $4, $5, $6, path || text2ltree($1) FROM platform.scope_nodes WHERE id = $2`,
        [cp.id, n, cp.level, cp.lgdCode, cp.nameEn, cp.nameHi]
      );
      return {};
    }
    case 'CUSTOM_ROLE_SET': {
      const cp = cr.payload as unknown as z.infer<typeof PAYLOADS.CUSTOM_ROLE_SET>;
      await c.query(
        `INSERT INTO platform.custom_roles (code, realm, name_en, name_hi, levels, sensitive, active, change_request_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (code) DO UPDATE SET realm = $2, name_en = $3, name_hi = $4, levels = $5, sensitive = $6, active = $7, change_request_id = $8, updated_at = now()`,
        [cp.code, cp.realm, cp.nameEn, cp.nameHi, cp.levels, cp.sensitive, cp.active, cr.id]
      );
      return {};
    }
    case 'POD_ROOT_SET': {
      const cp = cr.payload as unknown as z.infer<typeof PAYLOADS.POD_ROOT_SET>;
      await c.query(
        `INSERT INTO platform.pod_roots (pod_id, node_id, public_key, endpoint_url, status, change_request_id)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (pod_id) DO UPDATE SET node_id = $2, public_key = $3, endpoint_url = $4, status = $5, change_request_id = $6, updated_at = now()`,
        [cp.podId, cp.nodeId, cp.publicKey ?? null, cp.endpointUrl ?? null, cp.status, cr.id]
      );
      return {};
    }
    case 'BRIDGE_CHANNEL_SET': {
      const cp = cr.payload as unknown as z.infer<typeof PAYLOADS.BRIDGE_CHANNEL_SET>;
      if (cp.id) {
        await c.query(
          `UPDATE bridge.official_channels SET office_id = $2, entity_code = $3, channel_kind = $4, address_or_url = $5, source_citation = $6, active = $7, change_request_id = $8, verified_at = now() WHERE id = $1`,
          [cp.id, cp.officeId ?? null, cp.entityCode ?? null, cp.channelKind, cp.addressOrUrl, cp.sourceCitation, cp.active, cr.id]
        );
      } else {
        await c.query(
          `INSERT INTO bridge.official_channels (node_id, office_id, entity_code, channel_kind, address_or_url, source_citation, active, change_request_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [n, cp.officeId ?? null, cp.entityCode ?? null, cp.channelKind, cp.addressOrUrl, cp.sourceCitation, cp.active, cr.id]
        );
      }
      return {};
    }
    case 'HUB_POD_SET': {
      const cp = cr.payload as unknown as z.infer<typeof PAYLOADS.HUB_POD_SET>;
      await c.query(
        `INSERT INTO hub.pod_roster (pod_id, root_node_id, public_key, key_id, status, change_request_id)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (pod_id) DO UPDATE SET root_node_id = $2, public_key = $3, key_id = $4, status = $5, change_request_id = $6, updated_at = now()`,
        [cp.podId, cp.rootNodeId, cp.publicKey, cp.keyId, cp.status, cr.id]
      );
      return {};
    }
    case 'GEO_AREA_SET': {
      const cp = cr.payload as unknown as z.infer<typeof PAYLOADS.GEO_AREA_SET>;
      await c.query(
        `INSERT INTO geo.election_areas (id, kind, code, name_en, name_hi, state_node_id, constituency_id, source_ref, active, change_request_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (id) DO UPDATE SET name_en = $4, name_hi = $5, state_node_id = $6, constituency_id = $7, source_ref = $8, active = $9, change_request_id = $10, updated_at = now()`,
        [cp.id, cp.kind, cp.code, cp.nameEn, cp.nameHi, cp.stateNodeId, cp.constituencyId ?? null, cp.sourceRef, cp.active, cr.id]
      );
      await c.query('DELETE FROM geo.area_nodes WHERE area_id = $1', [cp.id]);
      for (const nd of cp.nodes) {
        await c.query('INSERT INTO geo.area_nodes (area_id, node_id, overlap_share) VALUES ($1,$2,$3)', [cp.id, nd.nodeId, nd.overlapShare]);
      }
      return {};
    }
    case 'GEO_REP_SET': {
      const cp = cr.payload as unknown as z.infer<typeof PAYLOADS.GEO_REP_SET>;
      if (cp.id) {
        await c.query(
          `UPDATE geo.representatives SET name_en = $2, name_hi = $3, office_title = $4, party_code = $5, term_from = $6, term_to = $7, office_address = $8, office_phone = $9, user_id = $10, source_ref = $11, active = $12, change_request_id = $13, updated_at = now() WHERE id = $1`,
          [cp.id, cp.nameEn, cp.nameHi, cp.officeTitle, cp.partyCode ?? null, cp.termFrom, cp.termTo ?? null, cp.officeAddress ?? null, cp.officePhone ?? null, cp.userId ?? null, cp.sourceRef, cp.active, cr.id]
        );
      } else {
        await c.query(
          `INSERT INTO geo.representatives (area_id, name_en, name_hi, office_title, party_code, term_from, term_to, office_address, office_phone, user_id, source_ref, active, change_request_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [cp.areaId, cp.nameEn, cp.nameHi, cp.officeTitle, cp.partyCode ?? null, cp.termFrom, cp.termTo ?? null, cp.officeAddress ?? null, cp.officePhone ?? null, cp.userId ?? null, cp.sourceRef, cp.active, cr.id]
        );
      }
      return {};
    }
    case 'PARTY_UNIT_SET': {
      const cp = cr.payload as unknown as z.infer<typeof PAYLOADS.PARTY_UNIT_SET>;
      await c.query(
        `INSERT INTO party.units (party_code, name_en, name_hi, node_id, status, change_request_id)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (party_code, node_id) DO UPDATE SET name_en = $2, name_hi = $3, status = $5, change_request_id = $6`,
        [cp.partyCode, cp.nameEn, cp.nameHi, n, cp.status, cr.id]
      );
      return {};
    }
    case 'MCC_KEY_SET': {
      const cp = cr.payload as unknown as z.infer<typeof PAYLOADS.MCC_KEY_SET>;
      await c.query(
        `INSERT INTO mcc.signer_keys (key_id, authority_name, public_key, active, change_request_id)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (key_id) DO UPDATE SET authority_name = $2, public_key = $3, active = $4, change_request_id = $5`,
        [cp.keyId, cp.authorityName, cp.publicKey, cp.active, cr.id]
      );
      return {};
    }
    case 'GOV_COUNCIL_SET': {
      const cp = cr.payload as unknown as z.infer<typeof PAYLOADS.GOV_COUNCIL_SET>;
      if (cp.id) {
        await c.query(
          `UPDATE gov.councils SET status = $2, interim = $3, interim_expires_at = $4, charter_version = $5, change_request_id = $6 WHERE id = $1`,
          [cp.id, cp.status, cp.interim, cp.interimExpiresAt ?? null, cp.charterVersion, cr.id]
        );
      } else {
        await c.query(
          `INSERT INTO gov.councils (level, node_id, status, interim, interim_expires_at, charter_version, change_request_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [cp.level, n, cp.status, cp.interim, cp.interimExpiresAt ?? null, cp.charterVersion, cr.id]
        );
      }
      return {};
    }
    case 'GOV_DECISION_ENFORCE': {
      const cp = cr.payload as unknown as z.infer<typeof PAYLOADS.GOV_DECISION_ENFORCE>;
      const dec = await c.query<{ council_id: string; summary: string }>('SELECT council_id, summary FROM gov.decisions WHERE id = $1', [cp.decisionId]);
      if (!dec.rows[0]) throw new AppError('NP-GOV-0001', { decisionId: cp.decisionId });
      const ROLE_MAP: Record<string, string> = {
        MODERATOR: 'MODERATOR',
        NAGRIK_MITRA: 'NAGRIK_MITRA',
        RETALIATION_CELL: 'INTEGRITY_REVIEWER',
        NEUTRALITY_PANEL: 'POLL_REVIEWER'
      };
      if (cp.action === 'APPOINT_ROLE' && cp.userId && cp.role) {
        const termEnd = cp.termEnd ?? new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);
        await c.query(
          `INSERT INTO gov.appointments (council_id, role, user_id, decision_id, term_end) VALUES ($1,$2,$3,$4,$5)`,
          [dec.rows[0].council_id, cp.role, cp.userId, cp.decisionId, termEnd]
        );
        const mappedRole = ROLE_MAP[cp.role];
        if (mappedRole) {
          await c.query(
            `INSERT INTO iam.role_assignments (user_id, role, node_id, granted_by, change_request_id, expires_at)
             VALUES ($1,$2,$3,$4,$5,$6::timestamptz) ON CONFLICT DO NOTHING`,
            [cp.userId, mappedRole, n, finalApproverId, cr.id, `${termEnd}T23:59:59Z`]
          );
          await writeAudit(c, 'iam', {
            action: 'iam.role.granted_by_council',
            actorId: finalApproverId,
            scopePath: n,
            targetType: 'user',
            targetId: cp.userId,
            detail: { role: mappedRole, appointmentRole: cp.role, decisionId: cp.decisionId, termEnd }
          });
        }
      } else if (cp.action === 'REVOKE_ROLE' && cp.userId && cp.role) {
        await c.query(
          `UPDATE gov.appointments SET revoked_at = now() WHERE council_id = $1 AND user_id = $2 AND role = $3 AND revoked_at IS NULL`,
          [dec.rows[0].council_id, cp.userId, cp.role]
        );
        const mappedRole = ROLE_MAP[cp.role];
        if (mappedRole) {
          await c.query(
            `UPDATE iam.role_assignments
                SET revoked_at = now(), revoked_by = $4
              WHERE user_id = $1 AND role = $2 AND node_id = $3 AND revoked_at IS NULL`,
            [cp.userId, mappedRole, n, finalApproverId]
          );
          await writeAudit(c, 'iam', {
            action: 'iam.role.revoked_by_council',
            actorId: finalApproverId,
            scopePath: n,
            targetType: 'user',
            targetId: cp.userId,
            detail: { role: mappedRole, appointmentRole: cp.role, decisionId: cp.decisionId }
          });
        }
      } else if (cp.action === 'CHARTER_ADOPT') {
        const nextVer = await c.query<{ next: number }>(`SELECT COALESCE(MAX(version), 0) + 1 AS next FROM gov.charters WHERE kind = 'COUNCIL'`);
        const v = nextVer.rows[0]!.next;
        await c.query(
          `INSERT INTO gov.charters (kind, version, text_en, text_hi, adopted_decision_id)
           VALUES ('COUNCIL', $1, $2, $3, $4)`,
          [v, dec.rows[0].summary, dec.rows[0].summary, cp.decisionId]
        );
      }
      return {};
    }
    case 'FORUM_RULE_SET': {
      const cp = cr.payload as unknown as z.infer<typeof PAYLOADS.FORUM_RULE_SET>;
      await c.query(
        `INSERT INTO forum.moderation_rules (code, text_en, text_hi, version, active)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (code) DO UPDATE SET text_en = $2, text_hi = $3, version = $4, active = $5`,
        [cp.code, cp.textEn, cp.textHi, cp.version, cp.active]
      );
      return {};
    }
    case 'DESK_RULE_SET': {
      const cp = cr.payload as unknown as z.infer<typeof PAYLOADS.DESK_RULE_SET>;
      await c.query(
        `INSERT INTO files.desk_rules (office_id, step, max_days, source_ref)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (office_id, step) DO UPDATE SET max_days = $3, source_ref = $4`,
        [cp.officeId, cp.step, cp.maxDays, cp.sourceRef]
      );
      return {};
    }
    case 'CRISIS_RATIFY': {
      const cp = cr.payload as unknown as z.infer<typeof PAYLOADS.CRISIS_RATIFY>;
      await c.query(
        'UPDATE crisis.activations SET ratified_cr_id = $2, status = $3 WHERE id = $1',
        [cp.activationId, cr.id, cp.status]
      );
      return {};
    }
  }
}
