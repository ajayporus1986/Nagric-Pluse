/**
 * The case engine's state machine, in one place, so the API route, the
 * escalation ladder and the worker sweeps cannot disagree about it.
 *
 * Three things used to be decided in three different files with three
 * different answers: how high escalation goes (worker said 3, the ladder
 * said 4, portfolio ladders said 8), which responder action is legal from
 * which workflow state (nothing checked it at all), and how many deadline
 * extensions a case may have (nothing checked it at all).
 *
 * docs/workflow-state-machines.md is generated from the same facts and is
 * the document to read first.
 */

/** Responder workflow states, as `"case".task_states.workflow_state` constrains them. */
export const TASK_STATES = [
  'ASSIGNED',
  'ACCEPTED',
  'ACKNOWLEDGED',
  'IN_PROGRESS',
  'PENDING_INFO',
  'ESCALATED',
  'AWAITING_APPROVAL',
  'RESPONSE_SUBMITTED',
  'REVIEWED',
  'RETURNED',
  'CLOSED'
] as const;
export type TaskState = (typeof TASK_STATES)[number];

/** Terminal responder states: no action is legal from them. */
export const TERMINAL_TASK_STATES: readonly TaskState[] = ['CLOSED'];

/**
 * Which workflow states each responder action may be taken from.
 *
 * The rule the route used to be missing: a case reaches CLOSED only after
 * RESOLVE (-> REVIEWED) or RETURN_REJECT (-> RETURNED). Driving
 * ASSIGNED -> CLOSED directly skipped the geofence check and the citizen's
 * confirmation window, both of which hang off RESOLVE.
 */
export const ACTION_ALLOWED_FROM: Record<string, readonly TaskState[]> = {
  ACCEPT: ['ASSIGNED', 'ACCEPTED', 'ACKNOWLEDGED', 'IN_PROGRESS', 'PENDING_INFO', 'ESCALATED', 'RETURNED'],
  ACKNOWLEDGE: ['ASSIGNED', 'ACCEPTED', 'ACKNOWLEDGED', 'ESCALATED'],
  START_PROCESSING: ['ASSIGNED', 'ACCEPTED', 'ACKNOWLEDGED', 'IN_PROGRESS', 'PENDING_INFO', 'ESCALATED', 'AWAITING_APPROVAL', 'RESPONSE_SUBMITTED'],
  REQUEST_INFO: ['ACCEPTED', 'ACKNOWLEDGED', 'IN_PROGRESS', 'PENDING_INFO', 'ESCALATED', 'RESPONSE_SUBMITTED'],
  FORWARD: ['ASSIGNED', 'ACCEPTED', 'ACKNOWLEDGED', 'IN_PROGRESS', 'PENDING_INFO', 'ESCALATED', 'RESPONSE_SUBMITTED', 'RETURNED'],
  ESCALATE: ['ASSIGNED', 'ACCEPTED', 'ACKNOWLEDGED', 'IN_PROGRESS', 'PENDING_INFO', 'ESCALATED', 'AWAITING_APPROVAL', 'RESPONSE_SUBMITTED'],
  REQUEST_EXTENSION: ['ACCEPTED', 'ACKNOWLEDGED', 'IN_PROGRESS', 'PENDING_INFO', 'ESCALATED', 'RESPONSE_SUBMITTED'],
  APPROVE_EXTENSION: ['AWAITING_APPROVAL'],
  SUBMIT_RESPONSE: ['ACCEPTED', 'ACKNOWLEDGED', 'IN_PROGRESS', 'PENDING_INFO', 'ESCALATED', 'RESPONSE_SUBMITTED'],
  RESOLVE: ['ACCEPTED', 'ACKNOWLEDGED', 'IN_PROGRESS', 'PENDING_INFO', 'ESCALATED', 'RESPONSE_SUBMITTED', 'REVIEWED'],
  RETURN_REJECT: ['ASSIGNED', 'ACCEPTED', 'ACKNOWLEDGED', 'IN_PROGRESS', 'PENDING_INFO', 'ESCALATED', 'RESPONSE_SUBMITTED'],
  CLOSE: ['REVIEWED', 'RETURNED']
};

/** The state each action leaves the task in. */
export const ACTION_TO_STATE: Record<string, TaskState> = {
  ACCEPT: 'ACCEPTED',
  ACKNOWLEDGE: 'ACKNOWLEDGED',
  START_PROCESSING: 'IN_PROGRESS',
  REQUEST_INFO: 'PENDING_INFO',
  FORWARD: 'ASSIGNED',
  ESCALATE: 'ESCALATED',
  REQUEST_EXTENSION: 'AWAITING_APPROVAL',
  APPROVE_EXTENSION: 'IN_PROGRESS',
  SUBMIT_RESPONSE: 'RESPONSE_SUBMITTED',
  RESOLVE: 'REVIEWED',
  RETURN_REJECT: 'RETURNED',
  CLOSE: 'CLOSED'
};

/**
 * Highest escalation level a case may reach. It matches the four rungs
 * `"case".escalation_ladder` allows (office head, department head, DM,
 * state), and `intake.grievances.escalation_level` carries a CHECK for it
 * since migration 0050. A case at the ceiling stops escalating and stays
 * at the top of the responder inbox and of /case/escalations/mine; a human
 * takes it from there.
 */
export const MAX_ESCALATION_LEVEL = 4;

/** Deadline extensions one case may be granted before an escalation is the only route left. */
export const MAX_SLA_EXTENSIONS = 3;

/** Roles that may approve a deadline extension or close a case. */
export const SUPERVISORY_ROLES: readonly string[] = [
  'OFFICE_HEAD',
  'DEPARTMENT_HEAD',
  'STATE_DEPARTMENT_HEAD',
  'DISTRICT_MAGISTRATE',
  'STATE_LEADERSHIP',
  'NATIONAL_LEADERSHIP',
  'REALM_GOVERNOR',
  'SUPER_ADMIN'
];

/**
 * The ladder used where a state has loaded no rules of its own.
 *
 * Without this, `ladderFor` returned an empty list for every node (no
 * installation has ever populated `"case".escalation_ladder`), the lookup in
 * /case/escalations/mine matched nothing, and every escalated case was
 * invisible to everyone. A node with no loaded rule is a legitimate state,
 * so it gets an explicit default rather than silence; `sourceRule` says so
 * plainly, and loading the state's own rule replaces it per level.
 */
export const DEFAULT_LADDER: readonly { level: number; role: string; sourceRule: string }[] = [
  { level: 1, role: 'OFFICE_HEAD', sourceRule: 'Platform default (no escalation rule loaded for this area)' },
  { level: 2, role: 'DEPARTMENT_HEAD', sourceRule: 'Platform default (no escalation rule loaded for this area)' },
  { level: 3, role: 'DISTRICT_MAGISTRATE', sourceRule: 'Platform default (no escalation rule loaded for this area)' },
  { level: 4, role: 'STATE_LEADERSHIP', sourceRule: 'Platform default (no escalation rule loaded for this area)' }
];
