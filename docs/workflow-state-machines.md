# Workflow state machines

Every stateful record in Nagrik Pulse should have a path to a terminal state.
This is the register of those states: what the states are, which of them are
terminal, what drives each transition, and — the column that matters for
testing — **whether a record can actually reach a terminal state today**.

The "reachable" column was written by reading each path end to end and then
driving the repaired ones to their end state in `apps/api/src/api.integration.test.ts`.
Where it says *fixed in 0050* the answer before migration `0050` and the
commits beside it was **no**: the row was written in its starting state and the
step that would have finished it was never taken by anything.

A note on where the truth lives: for the case engine it is
`apps/api/src/case/workflow.ts` — the state list, the legal transitions, the
escalation ceiling, the extension ceiling and the default escalation ladder are
defined there once and imported by the route, the ladder and the worker. Before
that, three files held three different answers (the worker capped escalation at
3, `case.escalation_ladder` allowed 4 rungs, `case.portfolio_ladders` allowed 8)
and nothing at all enforced the responder transitions.

---

## Summary

| Module | Record | Terminal states | Can reach terminal? |
| --- | --- | --- | --- |
| intake | `intake.grievances` | `CLOSED`, `MERGED`, `TRANSFERRED` | Yes |
| case | `case.task_states` (responder task) | `CLOSED` | Yes — *fixed in 0050* |
| case | `intake.grievances.escalation_level` | ceiling `4` | Yes — *fixed in 0050* |
| case | `case.closure_confirmations` | `confirmed = true/false` | Yes — *fixed in 0050* |
| case | `case.transfers` | `COMPLETED`, `FAILED` | Yes — *fixed in 0050* |
| appeal | `appeal.appeals` | `DECIDED` | Yes, by officer action only |
| consent | `consent.dsr_requests` | `DONE`, `REJECTED` | Yes, by DPO action only |
| consent | `consent.retention_items` | `DISPOSED` | Yes, after an independent approval, by an operator-triggered sweep |
| consent | `consent.platform_complaints` | `ANSWERED`, `CLOSED` | Yes |
| consent | `consent.legal_orders` | `COMPLIED`…`REJECTED` | Yes |
| notify | `notify.outbox` | `SENT`, `FAILED`, `SUPPRESSED` | Yes — *hardened in 0050* |
| media | `media.objects` | `READY`→`ERASED`, `REJECTED`, `INFECTED` | Yes — *fixed in 0050* |
| integ | `integ.runs` | `OK`, `PARTIAL`, `FAILED` | Yes — *fixed in 0050* |
| platform | `platform.change_requests` | `APPLIED`, `REJECTED`, `EXPIRED`, `WITHDRAWN` | Yes |
| platform | `platform.kill_switches` | `cleared_at` set | Yes |
| mover | `mover.outbound` | `ACKED`, `DEAD_LETTER` | Yes |
| mover | `mover.sagas` | `COMPLETED`, `COMPENSATED`, `FAILED` | **No** — see below |
| registry | `registry.vacancies` | `RECRUITMENT_CLOSED`, `RECRUITMENT_CANCELLED`, `RECRUITMENT_REJECTED` | Yes |
| registry | `registry.post_holders` (appointment) | `assigned_to` set | Yes |
| registry | `registry.office_claims` | `VERIFIED`, `REJECTED` | Yes |
| iam | `iam.jit_requests` | `EXPIRED`, `REVOKED`, `REJECTED` | Yes |
| gov | `gov.councils` / `gov.appointments` / `gov.members` | `DISSOLVED` / revoked / removed | Yes |

Three enum values are declared but never written by any code path, and are left
unused rather than invented: `media.objects.UPLOADED` (upload is one
transaction, `PENDING` → `READY`), `integ.runs.SKIPPED` and
`mover.outbound.SENT`. `consent.retention_items.PENDING_APPROVAL` used to be a
fourth; the sweep now writes it (see below).

---

## intake — `intake.grievances`

States: `NEW`, `ACKNOWLEDGED`, `IN_PROGRESS`, `RESOLVED`, `REJECTED`, `CLOSED`,
`MERGED`, `TRANSFERRED`. Terminal: `CLOSED`, `MERGED`, `TRANSFERRED`.

| From | To | Driven by |
| --- | --- | --- |
| — | `NEW` | `POST /intake/grievances` (citizen, business or anonymous) |
| `NEW` | `ACKNOWLEDGED`, `REJECTED` | `PATCH /intake/grievances/:id/status`, or a responder action |
| `ACKNOWLEDGED` | `IN_PROGRESS`, `REJECTED` | same |
| `IN_PROGRESS` | `RESOLVED`, `REJECTED` | same; `RESOLVED` needs closure proof where the service has a geofence |
| `RESOLVED` | `CLOSED` | citizen confirmation, `sweepClosureConfirmations` auto-close, or a supervisor's `CLOSE` |
| `RESOLVED` | `IN_PROGRESS` | citizen dispute (`POST /case/grievances/:id/confirm-closure`) |
| `REJECTED` | `CLOSED` | supervisor's `CLOSE` |
| any open | `MERGED` | `POST /intake/grievances/:id/merge` |
| any open | `TRANSFERRED` | `POST /case/grievances/:id/transfer` |

`TRANSITIONS` in `apps/api/src/intake/routes.ts` is the table. Note that the
case engine's responder actions write intake statuses directly rather than
through that table; the `CLOSE` guard added in 0050 is what keeps the two
consistent (`CLOSED` only from `RESOLVED` or `REJECTED`).

## case — responder task (`case.task_states.workflow_state`)

States: `ASSIGNED`, `ACCEPTED`, `ACKNOWLEDGED`, `IN_PROGRESS`, `PENDING_INFO`,
`ESCALATED`, `AWAITING_APPROVAL`, `RESPONSE_SUBMITTED`, `REVIEWED`, `RETURNED`,
`CLOSED`. Terminal: `CLOSED`.

Driven entirely by `POST /case/tasks/:id/action`, plus `POST /case/assignments`
(→ `ASSIGNED`), the citizen's confirmation (→ `CLOSED` / `IN_PROGRESS`) and the
auto-close sweep (→ `CLOSED`). `ACTION_ALLOWED_FROM` and `ACTION_TO_STATE` in
`case/workflow.ts` are the transition table; `RESOLVE` → `REVIEWED` →
`CLOSE` → `CLOSED` is the only route to the terminal state, and `RETURN_REJECT`
→ `RETURNED` → `CLOSE` is the only other.

Before 0050 this machine was not enforced at all: `prevState` was read and
recorded on the timeline but never checked, and the `switch` was driven purely
by `actionKind`. Anyone holding `case.assignments:update` could drive
`ASSIGNED` → `CLOSED` in one call, skipping `RESOLVE` and with it the geofence
verification and the citizen's confirmation window, with no comment and no role
check. `CLOSE` now requires a remark, a supervisory role
(`SUPERVISORY_ROLES`), and an intake status of `RESOLVED` or `REJECTED`
(`NP-FLOW-0004`, `NP-FLOW-0005`).

The citizen's answer and the auto-close sweep now move `workflow_state` too.
Neither did before, so the responder inbox showed `REVIEWED` on a grievance
intake had already closed or reopened.

## case — escalation level (`intake.grievances.escalation_level`)

A counter, not a status: `0` … `MAX_ESCALATION_LEVEL` (`4`, matching the four
rungs `case.escalation_ladder` allows). Ceiling enforced in the route
(`NP-FLOW-0001`), in the worker, in the citizen dispute path, and by a CHECK
constraint added in 0050.

| Driven by | Pacing |
| --- | --- |
| `escalateOverdueCases` (worker) | one rung per SLA breach, at most one rung per `CASE_ESCALATION_STEP_HOURS` (48h) |
| `ESCALATE` responder action | one rung, with a reason |
| citizen dispute | one rung |

Before 0050 the sweep selected on `sla_due_at < now()`, incremented, and never
recorded that it had just escalated — so at the default
`CASE_SWEEP_INTERVAL_MS=300000` a case one second past its deadline walked from
0 to the cap in about fifteen minutes. The pacing now comes from
`case.sla_escalations`, which has a `UNIQUE (grievance_id, to_level)` as of
0050 so a rung can be claimed once, by the sweep or by an officer, never twice.

**`sla_due_at` is deliberately never moved to pace escalation.** It is the
statutory deadline: accountability's breach counters compare `resolved_at`
against it, and `appeal.service_rules` starts the citizen's first-appeal window
at it. Pushing it forward would quietly erase the breach and postpone the
citizen's right to appeal. Only an approved extension moves it.

Above the top rung the ladder now clamps to the top rung
(`stepFor` in `case/ladder.ts`) instead of matching nothing and `continue`ing,
which used to drop the most urgent cases out of `/case/escalations/mine` for
everybody. And because no installation has ever populated
`case.escalation_ladder`, a node with no loaded rule now falls back to
`DEFAULT_LADDER` (office head → department head → DM → state leadership), with
`sourceRule` saying plainly that no state rule is loaded. `GET
/case/escalation-ladder` returns both: `steps` (what the state has loaded) and
`effectiveSteps` (what routing actually uses).

## case — deadline extensions (`case.task_states.sla_extension_count`)

`0` … `MAX_SLA_EXTENSIONS` (`3`). `REQUEST_EXTENSION` → `AWAITING_APPROVAL`,
`APPROVE_EXTENSION` → `IN_PROGRESS` and moves `sla_due_at`.

Before 0050 the count was incremented and displayed but never compared to
anything, so request/approve cycles could push `sla_due_at` out indefinitely,
and the requester could approve their own request. Both are now refused
(`NP-FLOW-0002`, `NP-FLOW-0003`); `extension_requested_by` was added in 0050 to
make the second check possible.

## case — `case.closure_confirmations`

`confirmed IS NULL` (window open) → `true` (confirmed, or auto-closed, or
closed by staff) or `false` (disputed). Opened by `RESOLVE` and by
`sweepClosureConfirmations`; answered by the citizen, by the auto-close sweep
after `CASE_CLOSURE_CONFIRMATION_WINDOW_DAYS`, or by a supervisor's `CLOSE`.

Three things were wrong here. The route opened a window unconditionally,
including when `citizen_id IS NULL`, and the worker's auto-close query did not
filter on `citizen_id` — so anonymous grievances auto-closed after 7 days,
which the worker's own header explicitly promises never happens. The route
hardcoded `interval '7 days'` while the worker read the setting. And the
route's insert was `ON CONFLICT DO NOTHING`, so a grievance resolved again
after a dispute kept its old `confirmed = false` row and the citizen was never
asked a second time; it is now the same upsert the worker uses.

An anonymous or business grievance gets no window and stays `RESOLVED` until
staff close it by hand — which they can, and which the test exercises.

## case — `case.transfers`

`INITIATED` → `COMPLETED` | `FAILED`. (`SENT`, `ACKNOWLEDGED` are declared and
unused.) Driven by `sweepCaseTransfers`, which reads the state of the
transfer's own `mover.outbound` envelope through the column-level `SELECT`
grant added in 0050 and writes only the `case` schema.

Before 0050 nothing ever advanced the row: every transfer ever made was still
"in flight" on the record long after its envelope was delivered or dead
lettered. **Cross-module expectation:** this sweep depends on
`mover.outbound.state` reaching `ACKED` or `DEAD_LETTER`, which is the mover
module's own business.

## appeal — `appeal.appeals`

`FILED` → `HEARING` → `DECIDED`. Terminal: `DECIDED`, reached only by
`POST /appeals/:id/order`, which is correct — a statutory appeal has no
automatic disposal. Nothing expires or auto-decides an appeal; the queue marks
one overdue (`decision_due_at` in the past) and an undecided first appeal is
itself what opens the second-appeal window, so a stalled appeal is visible
rather than lost. No change made.

## consent — `consent.dsr_requests`

`OPEN` → `DONE` | `REJECTED`. `ACCESS` and `NOMINEE` requests are created
already `DONE`; everything else waits for `POST /privacy/dsr/:id/decide`.
Reachable, by DPO action only, and deliberately: the platform must not
auto-decide a data-rights request. An overdue `OPEN` request shows
`overdue: true` in the queue and in the public compliance report. No change
made.

## consent — `consent.retention_items`

`ACTIVE` → `REVIEW_DUE` → `PENDING_APPROVAL` → `APPROVED_DISPOSAL` →
`DISPOSED`, with `LEGAL_HOLD` to the side. `sweepDueRetentionItems` (worker)
moves `ACTIVE` → `REVIEW_DUE` and applies holds. `POST
/privacy/retention/sweep` moves every due, unheld item to `PENDING_APPROVAL`
and returns the count as `awaitingApproval`; it shreds, and writes `DISPOSED`,
only for items already at `APPROVED_DISPOSAL`. `POST
/privacy/retention/:id/disposal-decide` is the one route that writes
`APPROVED_DISPOSAL`, and it refuses an approval from the officer who owns the
item (`NP-RET-0002`). A rejected disposal sets `LEGAL_HOLD`.

Reachable, and the dual control is now a gate rather than advisory. Two changes
made this work, recorded because the earlier behaviour is the surprising one:
the sweep used to shred any due item not under a legal hold, so one officer
could enrol a batch and destroy it in the same request; and `disposal-decide`
was authorised at the root node, so no district Data Protection Officer could
ever satisfy the gate — it is now authorised against the retention item's own
`node_id`. Disposal therefore needs two officers who both hold
`consent.requests:update` in the item's area.

## notify — `notify.outbox`

`QUEUED` → `SENT` | `FAILED` | `SUPPRESSED`, all terminal, driven by
`dispatchNotifications`. The recipient row cannot disappear (`recipient_id` has
a foreign key to `citizen.citizens`), so the inner join always matches.

It does not terminate when dispatch is not running at all, or when deferrals
keep re-arming — quiet hours, then the one-per-day rule, then quiet hours again
— which can leave a row `QUEUED` with nothing recording that the citizen was
never told. `sweepUndeliverableNotifications` records such a row as `FAILED`
after `NOTIFY_STUCK_MAX_DAYS` (30), where the operator console already shows
it.

## media — `media.objects`

`PENDING` → `READY` → `ERASED`, or `PENDING` → `REJECTED` | `INFECTED`.
`PENDING` → `READY` is one transaction in `POST /media/:id/content`
(scan, metadata strip, encrypt); `ERASED` comes from a DSR erasure or the
retention sweep.

A `PENDING` object whose upload never arrived had **no path to any terminal
state at all** — nothing moved it, and the file tracker and retention schedule
both held a record with no end. 0050 adds `upload_deadline_at` (default 24h)
and `sweepStaleMediaUploads` marks a lapsed object `REJECTED`, which the
citizen's own view already knows how to show.

## integ — `integ.runs`

`RUNNING` → `OK` | `PARTIAL` | `FAILED`. The row is inserted `RUNNING` and
updated when `runConnector` finishes, so a worker that died mid-run left it
`RUNNING` for ever. `sweepStaleConnectorRuns` records anything still `RUNNING`
past `INTEG_RUN_STALE_MINUTES` (120) as `FAILED` with `NP-FLOW-0006`.

## platform — `platform.change_requests`

`PENDING` → `APPLIED` | `REJECTED` | `EXPIRED` | `WITHDRAWN`. All four are
reachable: approval reaching quorum applies it, a reject decision or an invalid
payload rejects it, `expireRecords` (worker) expires it at `expires_at`, and
the proposer may withdraw it. No change made. Kill switches similarly reach
`cleared_at` either by hand or through `expireRecords`.

## mover — `mover.outbound`, `mover.sagas`

`mover.outbound`: `PENDING` → `ACKED` | `DEAD_LETTER`, driven by
`deliverOutboundMovements`; an expired or unsignable envelope is dead lettered,
and a dead letter can be replayed back to `PENDING` under dual control. Reaches
a terminal state, with one caveat: with no field-encryption keys configured the
job logs `NP-WORK-0001` and leaves the batch `PENDING`.

`mover.sagas`: inserted `STARTED` by `POST /case/grievances/:id/transfer` and
**never advanced by anything** — `COMPLETED`, `COMPENSATED` and `FAILED` are
unreachable today. Left alone here on purpose: mover's terminal states are
being repaired on another branch, and `mover.sagas` is mover's schema. The fix
belongs next to that work.

## registry — vacancies and appointments

`registry.vacancies.stage` runs the 21-stage canonical recruitment pipeline in
`registry/vacancies.ts` (`SANCTIONED_POSITION` … `POSITION_FILLED` →
`RECRUITMENT_CLOSED`) plus 7 exception stages. Terminal:
`RECRUITMENT_CLOSED`, `RECRUITMENT_CANCELLED`, `RECRUITMENT_REJECTED`, and the
`advance` route refuses to transition out of them. `STAGE_GRAPH.nextPermitted`
drives each step, with an audited exception skip.

Reachable, including from an exception stage: the exception stages are not in
`STAGE_GRAPH`, so `allowedNext` falls back to a fixed set that includes
`RECRUITMENT_CLOSED`. Worth knowing when testing a held or re-advertised drive.
No change made.

Appointments: `registry.post_holders` closes with `assigned_to`, by hand or
through `cleanupIam`/`expireInterimCouncils` for interim and term-limited
holders. `registry.office_claims`: `PENDING` → `VERIFIED` | `REJECTED` via
`POST /registry/office-claims/:id/decide`. Both reachable.

---

## Worker reliability

`worker/main.ts` previously installed only `SIGTERM`/`SIGINT` handlers, while
the API process installed `unhandledRejection` and `uncaughtException`. The
`every()` wrapper catches whatever a scheduled job throws, but a rejection
raised outside it killed the worker silently and took all 25+ background jobs
with it — including every sweep listed above. The worker now installs the same
pair the API does, logging `NP-INT-0001` and exiting so the orchestrator
restarts a clean process.

## Error codes

`NP-FLOW-0001` escalation ceiling · `NP-FLOW-0002` extension ceiling ·
`NP-FLOW-0003` self-approved extension · `NP-FLOW-0004` close before resolve ·
`NP-FLOW-0005` close without a supervisory role · `NP-FLOW-0006` a background
lifecycle sweep could not complete (also the code recorded on a swept record).
See `docs/error-codes.md`.
