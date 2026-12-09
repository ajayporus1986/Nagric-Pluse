# Operations guide (Phase 0)

## Components

| Process | Image / command | Talks to |
| --- | --- | --- |
| `db` | `postgres:16` | — |
| `migrate` (one-shot) | `api` image, `migrate.js` then `db-roles.js` | db as schema owner |
| `api` | `api` image, `dist/server.js` | db as `np_platform`, `np_iam`, `np_audit`, `np_registry`, `np_citizen`, `np_org`, `np_intake`, `np_case`, `np_accountability`, `np_media`, `np_notify`, `np_consent`, `np_appeal`, `np_ai`, `np_integ`; files in the `media-data` volume; virus scanning through `clamav` |
| `worker` | `api` image, `dist/worker/main.js` | db as `np_relay`, `np_platform`, `np_iam`, `np_citizen`, `np_org`, `np_intake`, `np_case`, `np_accountability`, `np_notify`; needs `FIELD_ENCRYPTION_KEYS` and the SMS transport to send citizen notifications |
| `web` | nginx serving the console, proxying `/api` | api |

The API is stateless: run as many replicas as needed behind the web tier. Sessions, rate limits and policy live in Postgres; replicas pick up policy changes within about 100 ms through `LISTEN/NOTIFY`.

## First deployment of a district

```bash
cp docker/.env.example docker/.env            # fill in every secret
mkdir -p docker/secrets
openssl genpkey -algorithm ed25519 -out docker/secrets/audit-signing.pem
sudo chown 1000:1000 docker/secrets/audit-signing.pem && chmod 600 docker/secrets/audit-signing.pem  # only the container user (uid 1000) can read it
cd docker
docker compose --env-file .env up -d --build  # migrations and DB roles run automatically
# Register the audit signing public key (the private key never enters the database)
docker compose --env-file .env run --rm -v $PWD/secrets:/secrets:ro migrate \
  node dist/scripts/audit-key.js register /secrets/audit-signing.pem
# One-time bootstrap: district tree + first accounts (needs enough governors for quorum)
docker compose --env-file .env run --rm migrate node dist/scripts/bootstrap.js \
  --district districts/UP-144/district.json \
  --user "gov1|Full Name|REALM_GOVERNOR|D144" \
  --user "gov2|Full Name|REALM_GOVERNOR|D144" \
  --user "ops1|Ops Team|PLATFORM_OPERATOR|D144"
```

The bootstrap prints one-time passwords once. Hand them over in person. Each user must set a new password and enrol an authenticator app at first sign-in. After bootstrap, every role grant goes through quorum change requests; the bootstrap refuses to run again.

## Database roles

Migrations create NOLOGIN group roles with least-privilege grants. `db-roles.js` creates one LOGIN role per service and makes it a member of exactly one group:

| Login role | Group | Can do |
| --- | --- | --- |
| `np_platform` | `np_platform_rw` | Lego registry, change requests, kill switches; column-limited writes to accounts for approved resets, and to `registry.services.sla_days` for approved SLA changes |
| `np_iam` | `np_iam_rw` | accounts, sessions, rate limits |
| `np_audit` | `np_audit_reader` | read the audit ledger, run `verify_chain()` |
| `np_relay` | `np_audit_relay` | move outbox rows into the ledger, write signed checkpoints |
| `np_registry` | `np_registry_rw` | offices, posts, post holders, notified services (not `sla_days`, which only the platform role changes, and only via an approved change request) |
| `np_citizen` | `np_citizen_rw` | citizen identity, OTP challenges, citizen sessions and rate limits — never touches `iam.*`, `registry.*` or any staff table |
| `np_org` | `np_org_rw` | the org directory (`org.entities`): departments, statutory authorities, SPVs, SEZ offices and other service providers that `registry.services` and future modules reference |
| `np_intake` | `np_intake_rw` | grievance intake (`intake.grievances`, `intake.grievance_events`, `intake.grievance_departments`): citizen/business/anonymous filings, their status history, every department named at filing time (single-window routing), and a read-only lookup into `registry.services`, `org.entities` and `citizen.citizens` needed at filing time |
| `np_case` | `np_case_rw` | case engine (`"case".assignments`, `"case".sla_escalations`, `"case".closure_confirmations`): staff assignment and history, SLA-breach escalation and citizen closure confirmation, plus narrow column-scoped writes into `intake.grievances` (`status`, `resolved_at`, `updated_at`, `escalation_level`) and inserts into `intake.grievance_events` for exactly those automated transitions, and a read-only status check into `iam.users` (`id`, `display_name`, `status` only) when assigning a case |
| `np_accountability` | `np_accountability_rw` | officer/department KPI-KRI accountability and leadership reporting (`accountability.process_metrics_daily`, `accountability.person_metrics`, `accountability.notices`, `accountability.pull_requests`, `accountability.monthly_pushes`, `accountability.sla_alerts`): daily rollups, evidence-gated officer snapshots, the due-process notice/reply/review/appeal flow, on-demand leadership pulls and monthly push logs, plus narrow, **read-only** column-scoped grants into `intake.grievances`/`intake.grievance_events`, `"case".assignments`/`"case".sla_escalations`/`"case".closure_confirmations`, `iam.users` (`id`, `display_name`, `status` only), `org.entities`, and `platform.scope_nodes`/`classification_axes`/`classification_values` — a lower-risk variant of the case engine's cross-module grant above, since accountability never writes into another module's tables |
| `np_media` | `np_media_rw` | evidence and closure proof (`media.objects`, `media.scans`): files are checked, scanned and encrypted with a per-object key before they are stored; reads only the columns of `intake.grievances` needed to decide who may attach (`id`, `node_id`, `citizen_id`, `receipt_hash`, `status`, location, `service_id`) and the service's geofence radius |
| `np_notify` | `np_notify_rw` | citizen SMS (`notify.templates`, `notify.outbox`, `notify.preferences`, `notify.deliveries`): read-only into `intake.grievance_events`, a few `intake.grievances` columns, `citizen.citizens` (`id`, `mobile_number_enc`, `preferred_locale`, `status`), co-reporters, document requests and appeal decisions |
| `np_consent` | `np_consent_rw` | consent and data rights, platform complaints, the compliance desk (`consent.*`); the only role that may erase: it updates `citizen.citizens` identity columns, revokes citizen sessions and replaces complaint text, and reads what an access export needs (the media module destroys file keys) |
| `np_appeal` | `np_appeal_rw` | statutory appeals (`appeal.*`): orders and the penalty register are insert-only for this role, so a recorded order cannot be edited; reads services, posts and post holders to route appeals |
| `np_ai` | `np_ai_rw` | AI gateway (`ai.*`): reads providers and bindings (changed only by quorum change requests, applied by the platform role), writes call logs that hold **no prompt or output text**; reads scrubbed complaint summaries only (`intake.grievances.summary_scrubbed`), never names, numbers or descriptions. API keys live only in `AI_KEY_*` environment variables, never in the database |
| `np_integ` | `np_integ_rw` | Integrations (`integ.*`): reads the source catalogue and connector settings (changed only by CONNECTOR_SET change requests, applied by the platform role); writes runs, cursors and fetched raw records. Domain modules read `integ.raw_records` and map them into their own tables. Keys live only in `INTEG_KEY_*` environment variables |
| `np_agg` | `np_agg_rw` | Privacy-preserving aggregator (`agg.*`): computes `k >= 20` suppressed and Laplace-noised aggregate cells and Merkle-signed batches from anonymized grievance metadata (never PII/text) |
| `np_mover` | `np_mover_rw` | Data Mover (`mover.*`): manages Ed25519-signed and AES-256-GCM encrypted inter-tier movement envelopes (`M2–M10`), sagas, idempotency receipts, and dual-control dead-letter replays |
| `np_hub` | `np_hub_rw` | State/National Hub (`hub.*`): verifies pod roster & Merkle/checkpoint signatures, ingests de-identified aggregate cells, tracks checkpoint anchors (`transparency_log`), and executes logged leadership drill-downs |
| `np_bridge` | `np_bridge_rw` | Civic Bridge (`bridge.*`): maintains cited official channels, consent-bound citizen-carried submission packs, official reference tracking, and the public unanswered ledger |
| `np_geo` | `np_geo_rw` | Constituency overlay (`geo.*`): ECI/SEC election areas, node overlap shares, and elected representatives directory |
| `np_party` | `np_party_rw` | Party realm & Rep Desk (`party.*`): party units, cadence/assisted agents, area views, consent-gated citizen contact requests, and representative escalations |
| `np_mcc` | `np_mcc_rw` | Election MCC enforcement (`mcc.*`): Ed25519-signed election order bundles, runtime enforcement rules, and publication hold queues |
| `np_gov` | `np_gov_rw` | Civic Oversight Councils (`gov.*`): councils, citizen-majority seats, VRF lot draws, meetings, cross-group decisions, appointments, appeals, and charters |
| `np_forum` | `np_forum_rw` | Public forum (`forum.*`): work/ward threads, formal questions with statutory deadlines, community needs, dual-moderator appeals, Jan Sunwai hearings, and promises |
| `np_learn` | `np_learn_rw` | Bilingual training (`learn.*`): role certification courses and completion records |
| `np_works` | `np_works_rw` | Public works (`works.*`): contractors, dedup flags, contracts, milestones, geo-tagged inspections, defect links, and dual-control penalties/debarment |
| `np_audit_ground` | `np_audit_ground_rw` | Ground audits (`audit_ground.*`): community verification tasks, nullifier verdicts, reality scores, social audits, and village scheme checks |
| `np_integrity` | `np_integrity_rw` | Integrity & anti-retaliation (`integrity.*`): campaign clusters, quarantine, labels/appeals, sanctions, harassment/retaliation protection, and neutrality reports |
| `np_emergency` | `np_emergency_rw` | Emergency lane (`emergency.*`): invariant 112/108 dispatch with consented location capture and response latency tracking |
| `np_dropbox` | `np_dropbox_rw` | Whistleblower dropbox (`dropbox.*`): isolated AES-256-GCM reports and two-way anonymous receipt messaging |
| `np_files` | `np_files_rw` | Application file tracker (`files.*`): application tracking, desk transit visits, and statutory desk rules |
| `np_vault` | `np_vault_rw` | Official Career Vault (`vault.*`): OID-keyed hash-chained officer record, access log, M4 transfer packages, and HRMS feed |
| `np_poll` | `np_poll_rw` | Civic Polls (`poll.*`): decoupled poll responses & nullifiers, neutrality reviews, opt-ins, and `k=20` public results |
| `np_pub` | `np_pub_rw` | Public Outputs (`pub.*`): "You said, we did" action records, public commendations, lagged snapshots, and signed dossiers |
| `np_channel` | `np_channel_rw` | Omnichannel (`channel.*`): IVR / SMS / WhatsApp sessions and scrubbed dialogue transcripts |
| `np_intel` | `np_intel_rw` | Intelligence (`intel.*`): advisory NLP categorization, entity extraction, and semantic clustering |
| `np_crisis` | `np_crisis_rw` | Crisis Mode (`crisis.*`): emergency activations and hierarchical relief resource transfers |

No service role can UPDATE or DELETE the audit ledger; triggers refuse it even for the owner.

## Worker jobs

In addition to the audit-outbox relay (per module, draining `*.audit_outbox` into the ledger) and the SLA-due-date sweep from intake, the case engine adds two scheduled jobs:

| Job | Interval | Does |
| --- | --- | --- |
| `escalateOverdueCases` | `CASE_SWEEP_INTERVAL_MS` (default 5 min) | Bumps `intake.grievances.escalation_level` by 1 for every open grievance past its `sla_due_at`, **once per breach step** — at most one rung per `CASE_ESCALATION_STEP_HOURS` (default 48), paced off `"case".sla_escalations` (`UNIQUE (grievance_id, to_level)`) — and stops at `MAX_ESCALATION_LEVEL` (4). It never moves `sla_due_at`: that is the statutory deadline accountability measures breaches against and appeals start their window at. |
| `sweepClosureConfirmations` | same tick as above | Opens a confirmation window (`"case".closure_confirmations`) for every grievance that just turned `RESOLVED` **and was filed by an identified citizen**, and auto-closes (`RESOLVED` → `CLOSED`) any window that lapsed with no citizen response after `CASE_CLOSURE_CONFIRMATION_WINDOW_DAYS` (default 7). An anonymous or business filing never gets a window and never auto-closes — staff close it by hand. |

Four more jobs exist only to give records a path to a terminal state; see
`docs/workflow-state-machines.md` for what each module's states are and which of
them are reachable.

| Job | Interval | Does |
| --- | --- | --- |
| `sweepStaleConnectorRuns` | `LIFECYCLE_SWEEP_INTERVAL_MS` (default 15 min) | Marks any `integ.runs` row still `RUNNING` past `INTEG_RUN_STALE_MINUTES` (default 120) as `FAILED` with `NP-FLOW-0006`: a worker that died mid-run otherwise left it `RUNNING` for ever. |
| `sweepStaleMediaUploads` | same interval | Marks a `media.objects` row still `PENDING` past its `upload_deadline_at` (default 24 h) as `REJECTED`. An upload that never arrived previously had no path to any terminal state. |
| `sweepCaseTransfers` | same interval | Advances `"case".transfers` from `INITIATED` to `COMPLETED` or `FAILED` from the state of its own `mover.outbound` envelope (read through a column-level `SELECT` grant; it writes only the `case` schema). |
| `sweepUndeliverableNotifications` | same interval | Marks a `notify.outbox` row still `QUEUED` after `NOTIFY_STUCK_MAX_DAYS` (default 30) as `FAILED`, so a message the citizen never got is visible in the operator console instead of sitting in the queue. |

The accountability module adds four more:

| Job | Interval | Does |
| --- | --- | --- |
| `rollupProcessMetrics` | `ACCOUNTABILITY_ROLLUP_INTERVAL_MS` (default 1 hr) | Upserts `accountability.process_metrics_daily` per node × department × day over a rolling window (`ACCOUNTABILITY_ROLLUP_WINDOW_DAYS`, default 3): filed/resolved/closed/reopened/escalated counts, SLA-met/breached counts, average resolution and first-acknowledgement time, and citizen-confirmed closures. A department-less "all departments" row per node×day upserts via an expression index so `entity_id IS NULL` still participates in `ON CONFLICT`. |
| `rollupPersonMetrics` | same interval | Recomputes each officer's rolling snapshot (`ACCOUNTABILITY_PERSON_WINDOW_DAYS`, default 30 days) in `accountability.person_metrics`, keyed by `assignee_user_id`. `evidence_met` is computed and stored by this job itself (case volume ≥ `ACCOUNTABILITY_MIN_RESOLVED_CASES`, distinct-citizen diversity ≥ `ACCOUNTABILITY_MIN_DISTINCT_CITIZENS`) — a documented proxy for the Blueprint §9.6 integrity/corroboration gate, which needs an Intelligence/Integrity module this codebase has not built; tighten, never loosen, this proxy once that module exists. |
| `fireSlaAlerts` | `ACCOUNTABILITY_ALERT_INTERVAL_MS` (default 5 min) | Idempotently inserts into `accountability.sla_alerts` (`UNIQUE(grievance_id, escalation_level)`) off `"case".sla_escalations` for immediate SLA-breach/escalation alerting. |
| `pushMonthlyRollup` | `ACCOUNTABILITY_PUSH_INTERVAL_MS` (default 1 hr) | Idempotently materializes and logs (`accountability.monthly_pushes`, `UNIQUE(node_id, period)`) a per-district snapshot of the last completed month. Materialize-and-log only for now — there is no state/national hub in this codebase yet to push to. |

## Logs and debugging

All processes log one JSON object per line to stdout.

| Field | Meaning |
| --- | --- |
| `service` | `api`, `worker`, `bootstrap` |
| `reqId` | request id; also returned in the `x-request-id` header and shown in the console as "reference" |
| `errCode` | catalogue code, see [error-codes.md](error-codes.md) |
| `userId` | staff user id (never names, passwords, codes or tokens; these are redacted) |
| `route`, `status`, `ms`, `decision` | one access-log line per request |
| `detail` | internal context for the failure (never shown to users) |

To trace a user's report: take the reference from the screen and run
`docker compose logs api | grep <reference>`. Faults (`level` ≥ 50) include the stack trace; expected user errors (wrong password, validation) log only the code and context.

Client-side failures in the console are reported to `/api/v1/client-logs` and appear with `source: "web"`.

Audit verification failures log at `fatal` with `NP-AUDIT-0001` (chain broken) or `NP-AUDIT-0003` (checkpoint signature or hash mismatch). Treat either as a security incident.

## Keys

- **Field encryption** (`FIELD_ENCRYPTION_KEYS`): add a new key id, switch `FIELD_ENCRYPTION_ACTIVE_KEY` to it, restart. Old values still decrypt; new values use the new key. Remove an old key only after re-encrypting its data.
- **Audit signing key**: generate a new Ed25519 key, `audit-key register` it, point the worker at it, then `audit-key retire <old-id>`. Old checkpoints keep verifying with the retired public key.

## Citizen OTP delivery

`SMS_PROVIDER` picks how the citizen module delivers sign-in codes:

- `console` only logs the code (labelled as a stub). Refused at startup in production.
- `webhook` HTTPS-POSTs an HMAC-signed `{mobile, otp, purpose, requestId}` payload to `SMS_WEBHOOK_URL`, signed with `SMS_WEBHOOK_SECRET` (header `x-np-signature`, `HMAC-SHA256("<x-np-timestamp>.<body>")`). That endpoint is expected to be the operator's own bridge into whichever SMS gateway they hold an account with; this project does not wire in a gateway SDK directly, since no account or credential format has been confirmed for one.

`OTP_TTL_SECONDS` and `OTP_MAX_ATTEMPTS` are ordinary config, not Lego settings, the same way session lifetimes are: they are operational/security parameters, not civic data that varies per district.

## Demo sign-in identities (development only)

`NP_DEMO_OTP=true` gives a small, fixed set of demo mobile numbers a documented,
deterministic OTP, so the verified-citizen journey can be exercised without
reading the API log for a `console`-sender code. **The process refuses to start
in production with it set**, exactly as it refuses `SMS_PROVIDER=console`
(`core/config.ts`); when it is active the API logs every number and code at
`warn` on startup, and `GET /api/v1/citizen/demo-identities` lists them
(`NP-DEMO-0001` when the facility is off).

| Mobile number | Code | State you land in at `/citizen/#mine` |
| --- | --- | --- |
| `+91 5550000001` | `100001` | Brand new: the account is created on first verification and has no grievances |
| `+91 5550000002` | `100002` | Two grievances in flight — one `NEW`, one `IN_PROGRESS` with a four-step responder action trail |
| `+91 5550000003` | `100003` | One grievance at `CLOSED` with the citizen closure confirmation recorded and a six-step trail, plus one resolved, disputed and re-resolved with the confirmation window reopened |
| `+91 5550000004` | `100004` | A `REJECTED` grievance with a level-1 statutory appeal filed and listed for hearing |
| `+91 5550000005` | `100005` | Every DPDP consent purpose withdrawn, plus an open erasure request |

Why these numbers are safe to hardcode: India publishes no reserved fictional or
test range, so one had to be chosen that cannot route to a real subscriber.
TRAI's numbering reviews (Recommendations 29.05.2020, paras 2.18/2.24/2.25;
Recommendations 06.02.2025) allocate mobile service on levels 6, 7, 8 and 9
only — the spare sub-levels of 7 and 8 are recorded as exhausted — while level 5
carries fixed-line sub-levels appended to SDCA codes and content short codes,
never a bare ten-digit mobile number. A ten-digit number beginning `5` is
therefore unroutable, and it is **already rejected by the production validator**
`normalizeIndianMobile` (`/^[6-9]\d{9}$/`), which is the second half of the
gate: even if `NP_DEMO_OTP` somehow reached production, these numbers would
still fail with `NP-CIT-0002`.

The facility changes exactly one thing: which six digits are stored in the
challenge row. The challenge, its TTL, the attempt cap, the single-use
consumption and both rate-limit buckets are the ordinary code path, and a real
number's behaviour — including timing — is unchanged. Signing in as
`+915550000001` once makes it no longer brand new; rebuild the database (or
delete that citizen row) to get the first-registration journey back.

One grievance is deliberately **anonymous** and sits at `RESOLVED` with its
confirmation window already past (`NP-DEMO-ANON-01`, receipt
`NP_Demo_Anon_Resolved_Receipt_2026_00000001`). The closure sweep must leave it
alone: there is no one to ask for confirmation, so only an explicit staff
closure may end an anonymous case. If that row ever turns up `CLOSED` with
`auto_closed = true`, the sweep has regressed.

The demo citizens are created by `seed-public.js`, which also fills the module
tables the sample seeders leave empty (`apps/api/src/scripts/seed-demo.ts`).
That file's header records which tables are deliberately left alone and why —
chiefly the runtime-only ones (`*.audit_outbox`, `*.rate_limits`, sessions,
challenges, idempotency and access logs) and the Ed25519 audit chain, which is
produced by `audit-key.js generate|register` plus the relay and checkpoint
worker jobs rather than by seeding.

## Demo data provenance

Seeded demo data stays in place for testing, but it must never be readable as an
official statistic. `db/migrations/0055_demo_provenance.sql` adds
`is_demo boolean NOT NULL DEFAULT false` to `judiciary.courts`,
`works.contracts`, `works.contractors` and `registry.services`; the default is
`false`, so a real deployment's own rows are untouched and only the seeders mark
what they own.

The public read paths then label or withhold:

- **`judiciary.courts`** carries invented `pending_civil` / `pending_criminal` /
  `disposed_last_12m` / `oldest_pending_years` for 19 real courts (the Supreme
  Court and nine High Courts among them), because no eCourts/NJDG feed is wired
  up. `GET /api/v1/judiciary/dashboard` no longer sums these into the
  citizen-facing `clearanceRatePct`: demo courts are counted into a separate
  `demoKpis` block, the response carries a `provenance` summary, and each court
  carries `isDemo` with a bilingual `statsLabel`. The courts stay listed, so the
  directory, Lok Adalat and legal-aid flows remain testable.
- **`works.contracts`** holds invented contracts that were stamped with real
  portal URLs (`gem.gov.in`, `omms.nic.in`, `egramswaraj.gov.in`) and a fresh
  `last_synced_at`. For a demo row the public routes return `sourceUrl: null`
  and `lastSyncedAt: null` and prefix the portal name `DEMO:`, rather than
  implying a government portal supplied the record. `POST /works/sync-portals`
  fabricates its catalogue in code, so everything it writes is now `is_demo`.
- **`registry.services.source_act_en/_hi`** had a column DEFAULT naming
  *Uttar Pradesh Janhit Guarantee Adhiniyam, 2011*, which 59 seeded services
  inherited silently — including central services such as PAN and GST that the
  Act does not govern — and which `intake/phase5c.ts` wrote into a citizen's
  outgoing CPGRAMS letter as a statutory deadline. The default is dropped, rows
  that still carried it are relabelled, seeded services carry
  `DEMO DATA — statutory source not verified`, and a new `source_act_verified`
  flag now gates that sentence: until a human confirms the notifying Act for a
  service at a node, the letter asks for action and a written reply **without
  asserting a legal deadline**. The services themselves are kept. Set the Act
  and `sourceActVerified` together on `POST /api/v1/registry/services` to
  restore the statutory wording for a service you have checked.

## Capacity (measured)

Single API replica on 2 shared vCPUs (Postgres, nginx and the load generator on the same machine), 50 concurrent connections, authenticated requests:

| Endpoint | Throughput | p50 | p99 | Errors |
| --- | --- | --- | --- | --- |
| `GET /api/v1/capabilities` | 731 req/s | 64 ms | 139 ms | 0 |
| `GET /api/v1/modules` | 677 req/s | 67 ms | 162 ms | 0 |

The read target (1,000 req/s) needs a second API replica or more cores; the API is stateless, so it scales horizontally. Intake write targets are measured in Phase 1, when intake exists.

## Backups

Run continuous WAL archiving (e.g. pgBackRest) to meet the 15-minute recovery point. Back up `docker/secrets/` and the encryption key ring separately from the database: a database backup without the keys cannot reveal encrypted fields, and keys without the backup reveal nothing.
