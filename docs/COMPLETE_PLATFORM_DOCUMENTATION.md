
# Chapter 0: Live Portal Links, Verified Demo Logins & Startup Quickstart
- **Public & Citizen Portal:** `http://localhost:8081/` (or `/citizen/`)
- **Admin & Staff Console:** `http://localhost:8081/console/` (`/console` and `/admin` redirect automatically)
- **Password-Only Super Admin (No 2FA):** `demo_superadmin` / `SuperAdmin@Nagrik2026!`
- **Other 27 Demo Staff Accounts:** `Demo@NagrikPulse2026!` + 6-digit TOTP (`docker/secrets/demo-qr-codes.html`)


# Volume I: Platform Overview, Security Vault & All 24 Background Workers


### Feature #1: Multi-Container Edge, Nginx CSP Shield & Convenience Route Redirects
- **Module:** `http` | **UI:** `/, /citizen/, /console/, /admin`
- **In Simple Words:** Think of Nginx as the strict receptionist standing at the front gate of a giant government building. Before any visitor (web browser) enters, Nginx checks which door they want (/ for citizens, /console/ or /admin for officers), hands them only safe verified web pages, refuses to let strange outside scripts sneak onto the page, and attaches a tracking badge (X-Request-Id) to every request.
- **Purpose:** Separates public web asset delivery from backend Node.js processing while locking down browser XSS/clickjacking attacks.
- **Pros:** Strict Content Security Policy (default-src self; style-src self; script-src self) blocks malicious injected scripts and inline CSS.; Automatic 301 redirects (/console, /admin, /admin/ -> /console/; /citizen -> /citizen/) ensure users never land on wrong screens.; Immutable 1-year browser caching on hashed /assets/* speeds up repeat visits, while HTML pages use Cache-Control: no-store.
- **Cons:** Zero inline HTML styles/scripts allowed: every UI developer must write CSS classes in stylesheets rather than style={{...}}.
- **Who Can:** All public visitors, citizens, and staff load static pages cleanly; unauthenticated users attempting protected /api/* endpoints get 401 NP-AUTH-0001.
- **Who Cannot:** External websites cannot embed Nagrik Pulse inside an <iframe> (X-Frame-Options: DENY, frame-ancestors none).
- **UI Walkthrough:** Visitors open http://localhost:8081/ for the Public Portal or http://localhost:8081/console/ (or /admin) for the Admin Console. All /api/ calls proxy transparently to Fastify (:8080) with timeouts up to 120s for video/audio uploads.
- **Connectivity:** Sits directly in front of Fastify (api:8080) and static Vite bundles (apps/web/dist).


### Feature #2: Fail-Closed Route Access Guard (NP-CFG-0004)
- **Module:** `http` | **UI:** `Fastify API Gateway`
- **In Simple Words:** Imagine a school where every classroom door automatically locks unless the principal attaches a clear sign saying "Open to All", "Students Only", or "Teachers Only". In Nagrik Pulse, if a developer adds a new API web address and forgets to declare who is allowed to call it, the server immediately stops itself from starting!
- **Purpose:** Eliminates accidental unauthenticated or unprotected API endpoints ("forgot-to-check-auth" vulnerabilities).
- **Pros:** Mathematically guarantees 100% of API endpoints have explicit access metadata before serving one byte of traffic.; Powers automatic OpenAPI 3.1 x-np-access documentation.
- **Cons:** Developers must carefully write valid config.access rules on every single route, or test builds fail at boot.
- **Who Can:** Verified automatically at API startup and tested continuously in api-gateway-resilience.test.ts.
- **Who Cannot:** Any unguarded route is rejected at boot with NP-CFG-0004 before requests can arrive.
- **UI Walkthrough:** Invisible to end users; prevents unauthorized backend leaks and exposes structured policy metadata at GET /api/v1/openapi.json.
- **Connectivity:** Inspects all 421+ routes across all 40 modules.


### Feature #3: Browser Origin, Fetch Metadata & CSRF Token Protection (NP-CSRF-0002)
- **Module:** `http` | **UI:** `All Unsafe HTTP Requests (POST/PUT/PATCH/DELETE)`
- **In Simple Words:** Suppose you are logged into your bank website in Tab 1, and an evil website in Tab 2 tries to secretly click "Transfer Money" using your cookie. Browser Origin + CSRF Token checks act like a secret handshake: the server verifies the request genuinely came from Nagrik Pulse itself (localhost or 127.0.0.1 in local HTTP mode, or exact HTTPS production domain) AND carries a private CSRF token that evil sites cannot read.
- **Purpose:** Prevents Cross-Site Request Forgery (CSRF) attacks across all staff, citizen, and governance state changes.
- **Pros:** Rejects foreign Origin headers and sec-fetch-site: cross-site with 403 NP-CSRF-0002.; Supports local developer loopback aliases (localhost, 127.0.0.1, [::1] on the same HTTP port) cleanly while keeping HTTPS production strict.
- **Cons:** API testing tools (Postman/curl) from scripts must match allowed Origin or omit browser Origin and supply session + x-csrf-token.
- **Who Can:** Same-origin legitimate Citizen and Staff browser sessions carrying valid CSRF tokens.
- **Who Cannot:** Cross-site forms or attacker origins (e.g. https://evil.attacker) receive immediate 403 NP-CSRF-0002.
- **UI Walkthrough:** Browser login stores csrfToken in memory and attaches x-csrf-token automatically via apps/web/src/api.ts on every write.
- **Connectivity:** Protects every POST/PUT/PATCH/DELETE route across IAM Auth, Intake, Business, Crime, Case, Admin Consoles.


### Feature #4: Client Proof-of-Work Bot Shield (PoW) & Dual-Layer Rate Limiters
- **Module:** `intake` | **UI:** `Public Filing Forms`
- **In Simple Words:** Just like asking a human visitor at a fair to tap a small lock button before dropping a suggestion card so a robot cannot dump 10,000 fake cards in one second, Proof-of-Work asks the browser to solve a tiny 100-millisecond math puzzle before anonymous filing—no annoying "click all bicycles" photos needed!
- **Purpose:** Stops automated spam floods without relying on external third-party CAPTCHA trackers.
- **Pros:** Works 100% offline/on-premises with zero Google/third-party CAPTCHA telemetry.; Combined with PostgreSQL-backed rate limit windows per IP, per user, and per module.
- **Cons:** Slightly slows rapid sequential submissions on slow low-end mobile phones; each PoW token works once (intake.pow_used).
- **Who Can:** Public anonymous filers across Intake, Business, Crime, Judiciary, Forum, Emergency, and Dropbox.
- **Who Cannot:** Automated spammers trying to replay the same x-pow challenge receive 400/429 rejection.
- **UI Walkthrough:** Completely automatic in browser: form submission calls GET /api/v1/public/pow, finds matching nonce, sends x-pow header silently.
- **Connectivity:** Protects public intake endpoints across intake, business, crime, judiciary, dropbox.


### Feature #5: Automatic PII Scrubber & Safe Text Redaction
- **Module:** `intake` | **UI:** `All Grievance, Forum, AI & Tip Inputs`
- **In Simple Words:** Sometimes an angry resident accidentally types their own Aadhaar number, mobile number, or home address inside a public complaint description. Before saving public summaries or sending text to an AI assistant, Nagrik Pulse acts like a permanent black marker that automatically hides 10-digit phone numbers, emails, Aadhaar, and PAN numbers.
- **Purpose:** Enforces DPDP Act 2023 data minimization so accidental personal identifiers are never published publicly or leaked to AI models.
- **Pros:** Runs deterministically in-memory before database persistence and before LLM/SLM inference.; Preserves sealed original details separately in encrypted columns for authorized investigators when needed.
- **Cons:** Aggressive regex scrubbing may mask legitimate 10-digit non-phone numbers (like long meter IDs) if formatted like mobile numbers.
- **Who Can:** Applied automatically to every citizen submission and AI prompt.
- **Who Cannot:** Nobody can bypass automatic scrubbing on public feeds or AI prompts.
- **UI Walkthrough:** Citizens write naturally; public trackers and AI usage show safe redacted text (`[REDACTED_PHONE]`, `[REDACTED_AADHAAR]`).
- **Connectivity:** Called by intake, forum, poll, vault tips, business, crime, ai gateway.


### Feature #6: 41 Least-Privilege PostgreSQL Roles & Multi-Pool Isolation
- **Module:** `db` | **UI:** `Database Layer`
- **In Simple Words:** Think of a bank where the teller handling car loans does NOT even have keys to open the gold locker or the salary files. Instead of one "super database password" for the whole app, Nagrik Pulse splits PostgreSQL into 41 separate vaults with 41 distinct logins (np_intake_rw, np_business_rw, np_iam_rw, np_dropbox_rw).
- **Purpose:** Enforces defense-in-depth blast-radius containment inside PostgreSQL.
- **Pros:** A vulnerability in Forum cannot SELECT passwords from iam.users or read encrypted whistleblower disclosures from dropbox.reports.; Write roles only hold INSERT (no SELECT/UPDATE/DELETE) on *.audit_outbox tables.
- **Cons:** Cross-schema reads require clean explicit grants (0036/0037) and careful migration testing via db-roles.js.
- **Who Can:** Managed automatically by db-roles.js & migrate.ts during deployment.
- **Who Cannot:** Application pools cannot modify audit.ledger directly or bypass least-privilege schema grants.
- **UI Walkthrough:** Verified in Staff Console /readyz (checks connectivity across all 41 module roles!).
- **Connectivity:** Underpins every single schema across the platform.


### Feature #7: AES-256-GCM KeyRing Encryption & HMAC Citizen Lookup Hashing
- **Module:** `security` | **UI:** `Encryption & Privacy Core`
- **In Simple Words:** Instead of writing a whistleblower message or citizen phone number in plain English in the database, Nagrik Pulse locks it inside an AES-256-GCM digital safe tagged with the exact table and row ID. Even if a thief steals the database backup file, they only see scrambled noise without the runtime key.
- **Purpose:** Protects confidential reporter identities, dropbox threads, semi-anonymous crime callers, and mobile numbers at rest.
- **Pros:** Supports versioned encryption key rotation (FIELD_ENCRYPTION_KEYS) and AAD binding (prevents row swapping).; Keyed HMAC-SHA256 allows exact mobile OTP lookups without storing plaintext phone numbers.
- **Cons:** Requires secure secret management for FIELD_ENCRYPTION_KEYS and CITIZEN_LOOKUP_KEY; losing keys makes encrypted data unreadable.
- **Who Can:** Encrypted/decrypted automatically only inside authorized backend endpoints (`dropbox`, `crime`, `intake`, `citizen`).
- **Who Cannot:** Regular officers, database dump readers, or unauthorized roles see only ciphertext.
- **UI Walkthrough:** Transparent to end users; powers DPDP crypto-shredding and safe dropbox messaging.
- **Connectivity:** Used by citizen, intake, crime, dropbox, files, consent, seed scripts.


### Feature #8: Multi-Pool Audit Outbox & SHA-256 Hash-Chained Immutable Ledger
- **Module:** `audit` | **UI:** `/console/#audit`
- **In Simple Words:** Every time an officer assigns a case, opens sealed contact info, approves emergency JIT access, or changes a policy, the module drops a sealed receipt into an outbox slot (INSERT-only—no eraser!). A background worker locks those receipts together like links in a steel chain: each receipt includes the math fingerprint (SHA-256) of the previous receipt plus an Ed25519 digital signature.
- **Purpose:** Guarantees mathematical tamper-evidence across every governance and operational action.
- **Pros:** Even a rogue system admin cannot silently edit yesterday’s record without breaking every subsequent hash.; Audit ledger verify (/api/v1/audit/verify) checks the entire chain on demand.
- **Cons:** Appends continuously, requiring archival checkpoint planning over multi-year national volumes.
- **Who Can:** VIEW/VERIFY/EXPORT restricted to OBSERVER, DATA_PROTECTION_OFFICER, REALM_GOVERNOR, PLATFORM_OPERATOR, SUPER_ADMIN.
- **Who Cannot:** Citizens, Party Workers, Officers, and Department Heads cannot view or alter audit.ledger (403 NP-POL-0001).
- **UI Walkthrough:** In /console/#audit: inspect Audit Coverage KPI bar, filter events by module/actor, click "Verify Integrity Chain", or download CSV/JSON.
- **Connectivity:** Receives outbox events from all 38+ transactional schemas.


### Feature #9: Virus-Scanned & EXIF-Stripped Encrypted Media Storage (`/api/v1/media`)
- **Module:** `media` | **UI:** `Evidence Uploaders Across Portals`
- **In Simple Words:** When you take a photo with a phone, hidden tags (EXIF data) inside the image reveal your exact phone model, serial number, and sometimes home GPS. Nagrik Pulse sends every upload through ClamAV antivirus X-rays, scrubs hidden EXIF tags, locks the file with encryption, and only opens it using temporary 5-minute links.
- **Purpose:** Prevents malware uploads and accidental metadata leaks while safeguarding legal evidence.
- **Pros:** Scans up to 50MB+ media via ClamAV clamd.; Signed short-lived URLs (/api/v1/media/:id/link) expire rapidly so shared links stop working.
- **Cons:** ClamAV memory usage (~1GB RAM in container) required for full production scanning.
- **Who Can:** Public/Citizen uploaders attach to grievances/works; authorized officers/reviewers generate short-lived view links.
- **Who Cannot:** Anonymous passersby cannot browse random media object UUIDs.
- **UI Walkthrough:** Upload progress bar inside Grievance, Works Inspection, and Public Tip forms; officers click "View Evidence" in Case/Intake.
- **Connectivity:** Linked to intake, case, works, audit_ground, dropbox, business, crime.


### Feature #10: 43-Character Receipt Secrets & Anonymous Possession Lookup
- **Module:** `intake` | **UI:** `Track Sections Across All Portals`
- **In Simple Words:** Suppose you want to complain about a corrupt official without creating any account or giving your mobile number. Nagrik Pulse hands you a secret 43-letter password-ticket on screen. Treat it like a locker key: only someone holding that exact key can check updates, send replies, export DPDP records, or erase the complaint.
- **Purpose:** Enables rich two-way civic tracking and data rights with zero identity collection.
- **Pros:** Zero phone/email/IP tracking stored alongside anonymous citizen filings.; Supported uniformly across Civic Grievances, Business Cases, BNS Crimes, and Whistleblower Dropbox.
- **Cons:** No "Forgot Secret" button exists—losing the 43-char code permanently locks out anonymous tracking.
- **Who Can:** Anyone holding a valid 43-char secret (regex ^[A-Za-z0-9_-]{43}$).
- **Who Cannot:** Even Super Admins cannot retrieve lost anonymous citizen secrets from the database.
- **UI Walkthrough:** After filing, copy box displays reference code + 43-char secret with download/print warning; paste into Tracker box anytime.
- **Connectivity:** Powers intake, business, crime, dropbox, consent receipt export/erasure.


### Feature #11: Worker Job #1: `relayAudit` — Outbox-to-Immutable Ledger Relay (`LOCK 7310001`)
- **Module:** `worker` | **UI:** `apps/api/src/worker/jobs.ts -> /console/#audit`
- **In Simple Words:** Think of 39 postboxes scattered across every department building. Whenever an officer closes a case or creates a user, that department drops a signed audit slip inside its own INSERT-only postbox (`*.audit_outbox`). Every few seconds, Worker #1 (`relayAudit`) grabs advisory lock `7310001`, sweeps up to 500 slips per schema, cements them sequentially into `audit.ledger` with a continuous SHA-256 hash chain, and cleans the postbox—using one atomic database transaction so zero receipts can ever be lost or duplicated.
- **Purpose:** Collects outbox events from all 39 module schemas (`platform`, `iam`, `intake`, `case`, `works`, `dropbox`, `business`, `crime`, `judiciary`, etc.) into one chronologically chained ledger without slowing down user web requests.
- **Pros:** Zero data loss or duplicate ledger rows because DELETE + INSERT run inside one atomic READ COMMITTED transaction paired with unique `event_id`.; Advisory lock `7310001` prevents two worker containers from racing on the same batch.
- **Cons:** Adds brief (~seconds) relay delay before brand-new actions appear inside `/console/#audit`, measured live as Relay Lag.
- **Who Can:** Executed automatically by `docker-worker-1` (`np_audit_relay` role); outcomes inspected in `/console/#audit`.
- **Who Cannot:** No API user, Clerk, DM, or Super Admin can alter or skip outbox relay order.
- **UI Walkthrough:** Open `/console/#audit` -> inspect top "Relay Lag" health indicator -> see freshly relayed actions marked with exact `source` schema.
- **Connectivity:** Reads all 39 `*.audit_outbox` tables -> inserts into `audit.ledger` -> feeds `signCheckpointIfDue`.


### Feature #12: Worker Job #2: `signCheckpointIfDue` — Ed25519 Cryptographic Ledger Checkpoints (`LOCK 7310002`)
- **Module:** `worker` | **UI:** `apps/api/src/worker/jobs.ts -> /console/#audit`
- **In Simple Words:** Imagine a school principal stamping and signing the bottom of the attendance register page after every 100 entries or at the end of every hour so nobody can tear out a page later. `signCheckpointIfDue` checks whether enough new audit receipts have arrived (`minRows`) or enough time has passed (`maxAgeMs`), verifies the active Ed25519 signing key is not retired, and writes a permanent cryptographic seal onto `audit.checkpoints`.
- **Purpose:** Provides external cryptographic proof (`Ed25519` digital signature) that the historical hash chain up to sequence `up_to_seq` existed unaltered at signing time.
- **Pros:** Fails loudly with structured error `NP-WORK-0003` if signing keys are retired or missing.; Allows auditors and external oversight bodies to verify offline ledger dumps mathematically.
- **Cons:** Requires valid active Ed25519 private signing key loaded cleanly in the worker environment.
- **Who Can:** Automated worker job (`LOCK 7310002`); verified by Auditors/Observers/DPO/Super Admin via `/api/v1/audit/verify`.
- **Who Cannot:** Staff officers cannot forge or delete signed checkpoints.
- **UI Walkthrough:** In `/console/#audit`, click "Verify Chain" to verify both SHA-256 link hashes and signed Ed25519 checkpoints.
- **Connectivity:** Depends on `audit.ledger` and `audit.signing_keys`; writes `audit.checkpoints`.


### Feature #13: Worker Job #3: `expireRecords` — Stale Quorum Change Requests & Kill-Switch Expiry (`LOCK 7310003`)
- **Module:** `worker` | **UI:** `apps/api/src/worker/jobs.ts -> /console/#changes, #kill`
- **In Simple Words:** Suppose two governors propose turning on a switchable feature, give everyone 7 days to vote, and then forget about it—or suppose an emergency Kill Switch was activated for 24 hours to pause a buggy AI integration. `expireRecords` wakes up, automatically closes expired votes as `EXPIRED`, clears elapsed Kill Switches (`cleared_at = expires_at`), and broadcasts a live Policy Notify reload so every web server restores normal service on time.
- **Purpose:** Guarantees time-boxed governance proposals and temporary emergency overrides never linger past their legal expiry timestamp.
- **Pros:** Writes explicit `platform.change_request.expired` and `platform.kill_switch.expired` outbox receipts.; Fires policy SSE reload so live servers drop expired kill switches immediately.
- **Cons:** Pending votes require re-proposal if quorum voting misses the `expires_at` window.
- **Who Can:** Runs automatically under `LOCK 7310003`; status visible in `#changes` and `#kill`.
- **Who Cannot:** Anyone attempting to cast votes on an already-expired change request receives an error.
- **UI Walkthrough:** Open `/console/#changes` (status changes to `EXPIRED`) or `/console/#kill` (active kill switches show countdown & auto-clear).
- **Connectivity:** Reads/updates `platform.change_requests`, `platform.kill_switches` -> updates `@np/policy` SSE stream.


### Feature #14: Worker Job #4: `cleanupIam` — Staff Session Garbage Collection & Interim Role Expiry (`LOCK 7310004`)
- **Module:** `worker` | **UI:** `apps/api/src/worker/jobs.ts -> iam.*`
- **In Simple Words:** When an officer retires, completes a temporary 30-day acting assignment (`expires_at`), or fails a WebAuthn login challenge, their digital keys should not hang around forever! `cleanupIam` automatically revokes expired interim `iam.role_assignments`, deletes dead WebAuthn challenges, clears day-old rate-limit counters, and scrubs staff sessions expired over 30 days ago.
- **Purpose:** Maintains IAM database hygiene and enforces strict end dates on temporary/interim staff role assignments (F113).
- **Pros:** Prevents privilege creep from forgotten interim acting charges.; Keeps `iam.rate_limits` and `iam.webauthn_challenges` small and fast.
- **Cons:** Once expired sessions >30d are deleted, forensic session IDs persist only inside immutable `audit.ledger`.
- **Who Can:** Worker daemon (`LOCK 7310004`).
- **Who Cannot:** Interim role holders cannot extend their own `expires_at` end date without higher authorization.
- **UI Walkthrough:** Visible when interim assignments disappear cleanly at term end in `/console/#access` & `#officers`.
- **Connectivity:** Touches `iam.sessions`, `iam.rate_limits`, `iam.role_assignments`, `iam.webauthn_challenges`.


### Feature #15: Worker Job #5: `cleanupCitizen` — Citizen Session & Spent OTP Challenge Purge (`LOCK 7310005`)
- **Module:** `worker` | **UI:** `apps/api/src/worker/jobs.ts -> citizen.*`
- **In Simple Words:** Millions of citizens request mobile OTP codes or temporarily log into My Portal. Keeping every spent 6-digit OTP challenge or month-old logged-out browser cookie forever would bloat the citizen database and pose unnecessary metadata risks. `cleanupCitizen` safely clears consumed/expired OTP records after 24 hours and purges stale 30-day-expired citizen sessions and rate limits.
- **Purpose:** Protects database speed and minimizes DPDP personal login metadata retention for citizens.
- **Pros:** Preserves a tiny 24-hour window on spent OTP challenges for abuse tracing before deleting them automatically.; Zero impact on active logged-in citizens or 43-char anonymous tracking receipts.
- **Cons:** Does not clean permanent grievance records (governed strictly by `consent.retention_items`).
- **Who Can:** Worker daemon (`LOCK 7310005`).
- **Who Cannot:** Cannot delete active valid citizen sessions prior to expiry.
- **UI Walkthrough:** Transparent to citizens; ensures fast OTP login responsiveness in `/citizen/`.
- **Connectivity:** Cleans `citizen.sessions`, `citizen.rate_limits`, `citizen.otp_challenges`.


### Feature #16: Worker Job #6: `escalateOverdueCases` — Automated SLA Breach Escalation Ladder (`LOCK 7310006`)
- **Module:** `worker` | **UI:** `apps/api/src/worker/jobs.ts -> /console/#case, #ladder`
- **In Simple Words:** Suppose an engineer has 3 days to fix a burst water pipe, gets busy or ignores it, and 3 days pass without clicking Resolve or legitimately pausing the timer (`sla_paused_at IS NULL`). `escalateOverdueCases` automatically spots up to 500 overdue grievances per run, bumps their `escalation_level` up +1 (up to level 3), and inserts a permanent SLA escalation row so the senior officer sees the blinking alert immediately!
- **Purpose:** Guarantees missed deadlines escalate automatically up the administrative chain without relying on manual citizen reminders.
- **Pros:** Honors legitimate SLA pauses (`sla_paused_at IS NULL`) when waiting for citizen documents.; Caps escalation at `maxLevel = 3` so permanently stalled edge cases stay surfaced in responder inboxes without infinite loops.
- **Cons:** Paused SLAs stay frozen until resumed—checked separately by SLA pause audits.
- **Who Can:** Worker daemon (`LOCK 7310006`); escalation records feed `fireSlaAlerts` and accountability metrics.
- **Who Cannot:** Junior officers cannot delete `case.sla_escalations` rows after missing an SLA.
- **UI Walkthrough:** Case Inbox (`#case`) highlights `escalation_level > 0` badges in red/amber; citizen tracker displays automatic escalation notice.
- **Connectivity:** Reads/updates `intake.grievances` -> writes `"case".sla_escalations` -> triggers `fireSlaAlerts`.


### Feature #17: Worker Job #7: `sweepClosureConfirmations` — Citizen 7-Day Verification Window & Auto-Close (`LOCK 7310007`)
- **Module:** `worker` | **UI:** `apps/api/src/worker/jobs.ts -> Citizen Track & #case`
- **In Simple Words:** When an officer marks a pothole complaint `RESOLVED`, the citizen gets a fair window (e.g. 7 days) to inspect the street and click either "Confirm Resolved" or "Reopen — Not Fixed!". `sweepClosureConfirmations` opens that countdown window cleanly for verified/identified citizens and, if the citizen says nothing before `window_expires_at`, automatically closes the file (`RESOLVED -> CLOSED`, `auto_closed = true`) so old cases don’t stay stuck forever.
- **Purpose:** Balances citizen closure veto power against endless unconfirmed ticket backlogs.
- **Pros:** Handles multi-cycle reopens seamlessly (`ON CONFLICT (grievance_id) DO UPDATE WHERE confirmed IS NOT NULL`).; Leaves anonymous citizen receipts untouched for manual closure unless reopened.
- **Cons:** Identified citizens who ignore reminders past `windowDays` see their ticket auto-closed (`auto_closed = true`).
- **Who Can:** Worker daemon (`LOCK 7310007`); uses PostgreSQL `FOR UPDATE OF g, cc` row lock to prevent citizen click races.
- **Who Cannot:** Staff cannot set `auto_closed = true` manually or skip opening the citizen confirmation window.
- **UI Walkthrough:** Citizens see Confirm / Reopen buttons on their tracker until `window_expires_at`; staff see Closed (`auto_closed`) in Case timeline.
- **Connectivity:** Links `intake.grievances`, `intake.grievance_events`, and `"case".closure_confirmations`.


### Feature #18: Worker Job #8: `rollupProcessMetrics` — Daily Office/Department Process KPI Materializer (`LOCK 7310008`)
- **Module:** `worker` | **UI:** `apps/api/src/worker/jobs.ts -> /console/#accountability, #analytics`
- **In Simple Words:** Every hour, `rollupProcessMetrics` walks through recent days (`windowDays = 3`) of filed complaints, resolved cases, SLA hits, reopen counts, and resolution durations per Office & Jurisdiction Node, packing them into `accountability.process_metrics_daily`. Think of it like the school scoreboard updated cleanly every night so dashboards load in milliseconds instead of counting thousands of rows every second.
- **Purpose:** Materializes process-level office & department efficiency scores reliably (never hidden/gated because offices aren’t private individuals).
- **Pros:** Idempotent upsert handles late midnight updates safely without double counting.; Powers sub-second District & Department BI charts and Top-10 leaderboards.
- **Cons:** Very brand-new complaints filed seconds ago appear on the next scheduled rollup tick unless live queries combine them.
- **Who Can:** Worker daemon (`LOCK 7310008`); viewed across `#accountability` and `#analytics`.
- **Who Cannot:** Officers cannot manually insert fake resolved counts into `process_metrics_daily`.
- **UI Walkthrough:** Displays Process Health cards, SLA % bars, and Median Hours metrics inside `/console/#accountability` and `/console/#analytics`.
- **Connectivity:** Reads `intake.grievances` -> writes `accountability.process_metrics_daily`.


### Feature #19: Worker Job #9: `rollupPersonMetrics` — Evidence-Gated Individual Officer Scorecard Engine (`LOCK 7310009`)
- **Module:** `worker` | **UI:** `apps/api/src/worker/jobs.ts -> /console/#accountability`
- **In Simple Words:** Evaluating an individual human officer is serious business: what if an officer only got 2 ultra-hard cases or had one angry neighbor spam 10 ratings? `rollupPersonMetrics` only turns on individual scorecards when minimum statistical evidence exists (`minResolved` AND `minDistinctCitizens` met!). Otherwise it holds back noisy numbers fairly.
- **Purpose:** Prevents statistical bias or tiny-sample smears against frontline government employees while tracking sustained performance.
- **Pros:** Mandatory dual threshold (`minResolved` + `minDistinctCitizens`) enforces fairness by code.; Excludes quarantined bot-brigade grievances from skewing honest officer ratings.
- **Cons:** New officers with few resolved cases show "Insufficient Sample Size" until thresholds are met.
- **Who Can:** Worker daemon (`LOCK 7310009`); visible only to `DEPT_HEAD+`, Auditors, Oversight & Integrity roles.
- **Who Cannot:** Public citizens and peer junior clerks cannot view raw individual officer `person_metrics` tables.
- **UI Walkthrough:** Shows "Evidence Gate Passed / Insufficient Sample" badge beside each officer inside `/console/#accountability`.
- **Connectivity:** Reads `case.assignments`, `intake.grievances`, `integrity.quarantine` -> writes `accountability.person_metrics`.


### Feature #20: Worker Job #10: `fireSlaAlerts` — Instant Breach Alert Dispatcher (`LOCK 7310010`)
- **Module:** `worker` | **UI:** `apps/api/src/worker/jobs.ts -> Notification Bell & #accountability`
- **In Simple Words:** Instead of waiting until the end of the month to discover a complaint has been sitting overdue, `fireSlaAlerts` spots every brand-new SLA escalation row (`"case".sla_escalations`) immediately and pushes a real-time alert into `accountability.sla_alerts` and supervisor inboxes.
- **Purpose:** Bridges SLA breaches from the Case Engine directly to supervisory accountability awareness within minutes.
- **Pros:** Triggers early executive intervention on stuck emergency/water/electricity complaints.; Avoids duplicate alerts for the same escalation event.
- **Cons:** Must work alongside `escalateOverdueCases` running on schedule.
- **Who Can:** Worker daemon (`LOCK 7310010`); read by Dept Heads, DMs, State/National leaders, Auditors.
- **Who Cannot:** Junior assignees cannot silence overdue SLA alerts prematurely.
- **UI Walkthrough:** Appears in Staff Notification Bell & `/console/#accountability` Alert Feed.
- **Connectivity:** Watches `"case".sla_escalations` -> writes `accountability.sla_alerts`.


### Feature #21: Worker Job #11: `pushMonthlyRollup` — District Monthly Accountability Pack Generator (`LOCK 7310011`)
- **Module:** `worker` | **UI:** `apps/api/src/worker/jobs.ts -> /console/#accountability`
- **In Simple Words:** At the close of each monthly reporting cycle, `pushMonthlyRollup` compiles an official monthly snapshot across every district node (`accountability.monthly_pushes`) so District Magistrates, Chief Secretaries, and CAG auditors receive a frozen baseline scorecard for monthly review meetings.
- **Purpose:** Creates immutable monthly executive performance baselines across districts without manual spreadsheet compilation.
- **Pros:** Eliminates manual monthly Excel tampering between field offices and headquarters.; Logs every scheduled monthly push in audit history.
- **Cons:** Reflects snapshot at generation moment; late resolutions fall into next month’s cycle.
- **Who Can:** Worker daemon (`LOCK 7310011`); read by District/State/National Leaders, Auditors, Super Admin.
- **Who Cannot:** Local clerks cannot overwrite historical monthly rollup snapshots.
- **UI Walkthrough:** Listed inside Monthly Push History table on `/console/#accountability`.
- **Connectivity:** Summarizes `process_metrics_daily` -> writes `accountability.monthly_pushes`.


### Feature #22: Worker Job #12: `rollupAggregates` — k=20 Privacy-Preserving Federation Batcher (`LOCK 7310012`)
- **Module:** `worker` | **UI:** `apps/api/src/worker/jobs.ts -> /console/#federation`
- **In Simple Words:** Suppose a tiny village ward had only 3 harassment complaints this morning. Sending "3 complaints in Ward 7" upward might make it easy to guess who filed them! Every 15 minutes, `rollupAggregates` (`runAggregationWindow`) groups district statistics into cells, **suppresses any bucket under `k=20` citizens**, adds slight mathematical Laplace privacy noise, and signs a cryptographic Merkle tree batch (`agg.batches` & `agg.cells`).
- **Purpose:** Enables safe upward statistical sharing across District -> State -> National pods with mathematical differential/k-anonymity guarantees.
- **Pros:** Zero personal citizen data (`name`, `phone`, `text`) ever enters aggregate batches.; Merkle signatures prevent mid-transit alteration of statistics.
- **Cons:** Very small wards remain blank (`suppressed`) until volume reaches >= 20 citizens.
- **Who Can:** Worker daemon (`LOCK 7310012`); manually inspectable or triggered by operators/governors in `#federation`.
- **Who Cannot:** Any user trying to lower `k` below safe minimums cleanly hits policy guards.
- **UI Walkthrough:** Open `/console/#federation` -> see 15-minute signed batches, suppressed vs published cells.
- **Connectivity:** Feeds `hub.batches` and `mover` cross-pod envelopes.


### Feature #23: Worker Job #13: `deliverOutboundMovements` — Sovereign Cross-POD M2–M10 Dispatch & DLQ (`LOCK 7310013`)
- **Module:** `worker` | **UI:** `apps/api/src/worker/jobs.ts -> /console/#federation`
- **In Simple Words:** When a complaint filed in Noida POD actually belongs to Lucknow Municipal Corporation POD, Nagrik Pulse seals the transfer in an encrypted M2–M10 movement envelope inside `mover.outbound`. `deliverOutboundMovements` decrypts/dispatches each outbound envelope safely to the destination POD and, if repeated deliveries fail or time out, moves it cleanly into `mover.dead_letters` (DLQ) for **two-person Dual-Control approval** before replaying.
- **Purpose:** Guarantees reliable cross-jurisdiction transfer & hub delivery without silent packet loss or rogue replays.
- **Pros:** Exponential retry backoff + automatic Dead-Letter quarantine protects target pods.; Encrypted envelope payload (`decryptEnvelopePayload`) prevents snooping across network boundaries.
- **Cons:** Dead-lettered transfers stay paused until two authorized operators review & approve replay (`NP-MOV-`).
- **Who Can:** Worker daemon (`LOCK 7310013`); DLQ managed by `PLATFORM_OPERATOR` / `SUPER_ADMIN`.
- **Who Cannot:** District clerks cannot manually inject or replay unsigned outbound mover packets.
- **UI Walkthrough:** View Outbound / Inbound Sagas & Dead-Letter Queue in `/console/#federation`.
- **Connectivity:** Connects `"case".transfers`, `hub`, `agg` across independent PODs.


### Feature #24: Worker Job #14: `sweepBridgeUnanswered` — Public External Reference Overdue Monitor (`LOCK 7310014`)
- **Module:** `worker` | **UI:** `apps/api/src/worker/jobs.ts -> /citizen/#transparency & /console/#bridge`
- **In Simple Words:** Citizens can link formal references sent to external government portals (like CPGRAMS) using the Citizen Bridge. Whenever an outside ministry or department ignores an `OPEN` reference past its legal `statutory_due_on` date, `sweepBridgeUnanswered` flips its status to `OVERDUE` and logs it to `bridge.audit_outbox` so it shines brightly on the Public Unanswered Ledger!
- **Purpose:** Creates public sunlight over unanswered external statutory references without waiting on manual staff clicks.
- **Pros:** Audits every state transition (`bridge.reference.overdue`) cleanly.; Surfaces directly on Citizen Public Transparency (`#transparency`).
- **Cons:** Requires valid `statutory_due_on` populated at reference registration.
- **Who Can:** Worker daemon (`LOCK 7310014`); public ledger visible to everyone.
- **Who Cannot:** External departments cannot hide overdue status except by submitting a recorded reply.
- **UI Walkthrough:** See Overdue badges in `/console/#bridge` and `/citizen/#transparency`.
- **Connectivity:** Reads/updates `bridge.references` -> feeds `bridge.audit_outbox` and `#transparency`.


### Feature #25: Worker Job #15: `checkCaseloadAlerts` — Officer Overload Threshold Monitor (`LOCK 7310015`)
- **Module:** `worker` | **UI:** `apps/api/src/worker/jobs.ts -> /console/#officers`
- **In Simple Words:** It is unfair to punish one clerk with 150 active files while another clerk has only 3! `checkCaseloadAlerts` counts every officer’s active `NEW/ACKNOWLEDGED/IN_PROGRESS` assignments (`a.unassigned_at IS NULL`) and fires a daily overload alert (`"case".caseload_alerts`, `ON CONFLICT DO NOTHING`) whenever their queue reaches `>= 25` active cases—flagging urgent understaffing to the DM and HR desk.
- **Purpose:** Identifies overworked officers early so leaders can redistribute cases or fill vacant posts before SLAs collapse.
- **Pros:** Deduplicates once per officer/node per calendar day.; Feeds Workload Bottlenecks Dashboard cleanly.
- **Cons:** Threshold (`25`) counts active tickets equally regardless of ticket complexity unless inspected in `#workload`.
- **Who Can:** Worker daemon (`LOCK 7310015`); reviewed by Office Heads, Dept Heads, DMs, State/National Heads, Super Admin.
- **Who Cannot:** Does not automatically unassign cases without human approval.
- **UI Walkthrough:** Highlighted in `/console/#officers` Workload & Bottlenecks table.
- **Connectivity:** Joins `"case".assignments` + `intake.grievances` -> writes `"case".caseload_alerts`.


### Feature #26: Worker Job #16: `sweepQuestionDeadlines` — Formal Citizen Question Statutory Late Flag (`LOCK 7310016`)
- **Module:** `worker` | **UI:** `apps/api/src/worker/jobs.ts -> #forum`
- **In Simple Words:** In the Civic Forum, citizens can ask formal official questions ("When will Ward 4 streetlamps turn on?") with a legal answer deadline (`due_at`). If the deadline passes and `answered_at` is still empty, `sweepQuestionDeadlines` stamps `late = true` and emits `forum.question_late` so nobody can pretend the question wasn’t overdue.
- **Purpose:** Enforces transparent response timelines on public civic Q&A.
- **Pros:** Publicly distinguishes timely vs late official replies.; Fully audited via `forum.audit_outbox`.
- **Cons:** Marking `late = true` remains recorded even after a delayed reply is posted later.
- **Who Can:** Worker daemon (`LOCK 7310016`).
- **Who Cannot:** Officers cannot reset `late = false` after missing `due_at`.
- **UI Walkthrough:** Shows red "LATE" chip next to unanswered formal questions in `/citizen/#forum` & `/console/#forum`.
- **Connectivity:** Reads/updates `forum.formal_questions` -> `forum.audit_outbox`.


### Feature #27: Worker Job #17: `expireInterimCouncils` — Council Term, Appointment & Membership Auto-Sunset (`LOCK 7310017`)
- **Module:** `worker` | **UI:** `apps/api/src/worker/jobs.ts -> /console/#gov`
- **In Simple Words:** Citizen Oversight Councils and temporary interim committees are only supposed to exist for fixed legal terms (`term_end` or `interim_expires_at`). If a committee’s term expires without renewal, `expireInterimCouncils` dissolves lapsed interim councils (`DISSOLVED`), revokes ended oversight appointments, and stamps member terms closed (`removal_reason = term expired`) automatically.
- **Purpose:** Guarantees Civic Oversight Councils rotate regularly via fresh VRF lot draws rather than entrenching permanent insiders.
- **Pros:** Handles councils, governance appointments, and individual VRF member seats cleanly in one atomic pass.; Audits all 3 expiry types (`gov.interim_expired`, `gov.appointment_expired`, `gov.member_term_expired`).
- **Cons:** Expired councils must hold a fresh VRF lot draw / quorum charter to convene new voting meetings.
- **Who Can:** Worker daemon (`LOCK 7310017`); managed in `/console/#gov`.
- **Who Cannot:** Expired council members lose voting rights immediately once `removed_at` is set.
- **UI Walkthrough:** Expired councils move to Dissolved state inside `/console/#gov`; member seats reopen for new VRF selection.
- **Connectivity:** Updates `gov.councils`, `gov.appointments`, `gov.members` -> `gov.audit_outbox`.


### Feature #28: Worker Job #18: `sweepOverduePromises` — Public Promise Tracker Overdue Flagger (`LOCK 7310018`)
- **Module:** `worker` | **UI:** `apps/api/src/worker/jobs.ts -> #forum`
- **In Simple Words:** Politicians and department officers love making public promises ("We will desilt the Nala by May 15th"). `sweepOverduePromises` checks every `OPEN` public promise in `forum.promises` daily: the moment `due_on < CURRENT_DATE` passes without completion, it automatically flips the badge to `OVERDUE` (`forum.promise_overdue`) right in front of citizens!
- **Purpose:** Holds officials and representatives publicly accountable to exact completion dates they announced.
- **Pros:** Zero manual nudging needed; promise status turns red automatically on overdue day 1.
- **Cons:** Staff must actively close completed promises on time with proof before `due_on`.
- **Who Can:** Worker daemon (`LOCK 7310018`).
- **Who Cannot:** No official can quietly erase an overdue promise from the public ledger.
- **UI Walkthrough:** Citizens & Moderators see red `OVERDUE` badges on broken-deadline promises in `/citizen/#forum` & `/console/#forum`.
- **Connectivity:** Reads/updates `forum.promises` -> `forum.audit_outbox`.


### Feature #29: Worker Job #19: `sweepExpiredDebarments` — Contractor Blacklist Auto-Expiry & Restoration (`LOCK 7310019`)
- **Module:** `worker` | **UI:** `apps/api/src/worker/jobs.ts -> /console/#works`
- **In Simple Words:** When a construction company builds a faulty road, they might be banned (Debarred) for 6 months or 1 year (`effective_to`). Once that legal punishment period finishes—and ONLY if no other active debarment against that company remains open—`sweepExpiredDebarments` marks the old debarment `EXPIRED` and cleanly restores the contractor back to `ACTIVE` status with full audit logging!
- **Purpose:** Ensures fair legal rehabilitation of contractors after served suspensions without requiring manual un-blacklisting favors.
- **Pros:** Safety check (`NOT EXISTS ... status = ACTIVE`) ensures a contractor with 2 separate bans stays debarred until ALL bans expire.; Emits both `works.debarment.expired` and `works.contractor.restored` audit events.
- **Cons:** Permanent lifetime blacklists require explicit far-future/no-expiry configuration.
- **Who Can:** Worker daemon (`LOCK 7310019`); synced to `/citizen/#works` & `/console/#works`.
- **Who Cannot:** Contractors cannot restore themselves prior to `effective_to`.
- **UI Walkthrough:** Updates contractor badge from `DEBARRED` back to `ACTIVE` automatically inside Public & Staff Works registries.
- **Connectivity:** Updates `works.debarments`, `works.contractors` -> `works.audit_outbox`.


### Feature #30: Worker Job #20: `sweepExpiredPolls` — Exact-Timestamp Civic Poll Auto-Closer (`LOCK 7310020`)
- **Module:** `worker` | **UI:** `apps/api/src/worker/jobs.ts -> /citizen/#polls & /console/#polls`
- **In Simple Words:** When a city runs an opinion poll ("Should Market Road become pedestrian-only on Sundays? Vote until Friday 5 PM!"), voting must lock precisely on schedule so nobody adds midnight last-second votes after results are tallied. `sweepExpiredPolls` flips `OPEN` polls past `closes_at` to `CLOSED` automatically.
- **Purpose:** Guarantees sharp voting cutoff integrity for neighborhood and district polls.
- **Pros:** Stops post-deadline voting cleanly and logs `poll.auto_closed`.; Respects `k >= 20` anonymization rules even after closing.
- **Cons:** Vote submissions arriving 1 second past `closes_at` get clean closed rejection.
- **Who Can:** Worker daemon (`LOCK 7310020`).
- **Who Cannot:** Poll creators cannot accept late votes after `closes_at` without creating a new reviewed poll.
- **UI Walkthrough:** Poll cards automatically flip from "Vote Open" to "Closed Results" in `/citizen/#polls` & `/console/#polls`.
- **Connectivity:** Updates `poll.polls` -> `poll.audit_outbox`.


### Feature #31: Worker Job #21: `sweepExpiredCrises` — Disaster Crisis Activation Auto-Deactivation (`LOCK 7310021`)
- **Module:** `worker` | **UI:** `apps/api/src/worker/jobs.ts -> /console/#crisis`
- **In Simple Words:** During floods or heatwaves, District Magistrates activate emergency **Crisis Mode** giving fast disaster-relief powers until `active_until`. Just like emergency curfew powers shouldn’t stay switched on accidentally months after the flood ends, `sweepExpiredCrises` automatically flips elapsed activations to `ENDED` and logs `crisis.activation.expired`.
- **Purpose:** Prevents permanent drift into emergency powers after disaster periods pass.
- **Pros:** Enforces mandatory end boundaries on elevated crisis powers.; Preserves complete historical disaster logs and relief transfer history.
- **Cons:** Active disasters extending longer than expected require an explicit renewal activation (`#crisis`).
- **Who Can:** Worker daemon (`LOCK 7310021`).
- **Who Cannot:** Lower roles cannot keep Crisis Mode alive beyond `active_until`.
- **UI Walkthrough:** Top console Crisis Banner clears cleanly in `#crisis` upon expiry.
- **Connectivity:** Updates `crisis.activations` -> `crisis.audit_outbox`.


### Feature #32: Worker Job #22: `expireJitAccess` — Automated Break-Glass Elevated Access Expiry (`LOCK 7310022`)
- **Module:** `worker` | **UI:** `apps/api/src/worker/jobs.ts -> /console/#access`
- **In Simple Words:** Suppose an IT operator gets 2-hour emergency Break-Glass permission (`SUPER_ADMIN` or `DB_ADMIN` equivalent via JIT) at 2:00 AM to fix a broken State server. What if they forget to turn off their emergency badge before going to sleep? At 4:00 AM, `expireJitAccess` automatically shuts off expired `APPROVED`/`ACTIVE` JIT rows (`status = EXPIRED`) and stamps `iam.jit.expired` into `iam.audit_outbox` for mandatory post-incident audit!
- **Purpose:** Enforces strict time-boxed zero-standing-privilege security for Break-Glass emergency elevation.
- **Pros:** Zero chance of permanently elevated emergency credentials lingering.; Links directly to mandatory post-access review audit logs.
- **Cons:** Mid-repair work exceeding initial estimate needs a newly justified dual-approved JIT extension.
- **Who Can:** Worker daemon (`LOCK 7310022`); Separation of Duties (`NP-JIT-0002`) also blocks self-approval.
- **Who Cannot:** Requesters cannot extend or suppress JIT expiry.
- **UI Walkthrough:** In `/console/#access` (JIT Access Ledger), expired emergency grants show `EXPIRED` status automatically.
- **Connectivity:** Updates `iam.jit_requests` -> writes `iam.audit_outbox` -> `@np/policy` drops elevated rights.


### Feature #33: Worker Job #23: `sweepDueRetentionItems` — DPDP Retention Due Scanner & Preservation Hold Lock (`LOCK 7310023`)
- **Module:** `worker` | **UI:** `apps/api/src/worker/jobs.ts -> /console/#privacy`
- **In Simple Words:** Under India’s DPDP Act 2023, citizen personal files shouldn’t be kept forever—unless a Court, Lokayukta, or Anti-Corruption enquiry sends a legal **Preservation Order** saying "DO NOT DELETE THIS EVIDENCE!" Every sweep, `sweepDueRetentionItems` FIRST checks `consent.legal_orders` (`PRESERVATION`), locks matching items with `legal_hold = true` (`LEGAL_HOLD`), and ONLY THEN marks remaining expired items as `REVIEW_DUE` for Dual-Control Data Protection Officer disposal!
- **Purpose:** Reconciles two strict legal duties automatically: DPDP right-to-erasure/retention limits vs judicial evidence preservation.
- **Pros:** Legal Preservation Holds run FIRST in SQL before `REVIEW_DUE` flagging—making accidental evidence destruction impossible.; Supports node-wide, entity-wide, or global (`ALL`) preservation legal orders.
- **Cons:** Never deletes PII unilaterally—always waits for Dual-Control DPO disposal review (`REVIEW_DUE`).
- **Who Can:** Worker daemon (`LOCK 7310023`); overseen exclusively by `DATA_PROTECTION_OFFICER` and `SUPER_ADMIN` in `#privacy`.
- **Who Cannot:** District officers or system operators cannot un-hold or auto-purge court-held items.
- **UI Walkthrough:** Inside `/console/#privacy`, items flip to `LEGAL_HOLD` (locked shield) or `REVIEW_DUE` (awaiting two-person crypto-shredding sign-off).
- **Connectivity:** Links `consent.legal_orders` + `consent.retention_items` -> `#privacy` Dual-Control Shredder.


### Feature #34: Worker Job #24: `cleanupModuleRateLimits` — Cross-29-Schema Rate-Limit Window Sweeper
- **Module:** `worker` | **UI:** `apps/api/src/worker/jobs.ts`
- **In Simple Words:** Remember how every single one of Nagrik Pulse’s isolated modules tracks its own anti-spam speed limits (`intake.rate_limits`, `works.rate_limits`, `dropbox.rate_limits`, etc. across 29 schemas)? `cleanupModuleRateLimits` walks gently across all 29 dedicated database pools and sweeps rate-limit buckets older than 1 day so tables stay lightning-fast even during nationwide traffic spikes.
- **Purpose:** Prevents unbounded growth of per-module throttling buckets while respecting 41-pool least-privilege isolation.
- **Pros:** Cleans `intake`, `case`, `accountability`, `media`, `notify`, `consent`, `appeal`, `ai`, `mover`, `hub`, `bridge`, `geo`, `party`, `mcc`, `gov`, `forum`, `learn`, `works`, `audit_ground`, `integrity`, `emergency`, `dropbox`, `files`, `vault`, `poll`, `pub`, `channel`, `intel`, and `crisis` safely.; Deletes strictly buckets >24 hours old so active 1-minute/1-hour throttles remain unbroken.
- **Cons:** Requires each schema pool (`pools[poolKey]`) to grant `DELETE` permission on its local `rate_limits` helper table.
- **Who Can:** Worker daemon using module-scoped pools.
- **Who Cannot:** Spammers cannot clear their own current-minute rate-limit counters.
- **UI Walkthrough:** Runs silently in background keeping all Citizen & Console portals responsive.
- **Connectivity:** Operates uniformly across all 29 module `*.rate_limits` tables.


# Volume II: Realms, 14-Level Hierarchy, Multi-Tier PODs & Complete 35-Role Handbook


### Feature #35: Eight Governance Realms (5 Permanent Core Worlds + 3 Switchable Worlds)
- **Module:** `platform` | **UI:** `/console/#modules & /console/#changes`
- **In Simple Words:** Imagine dividing city digital software into 8 separate rooms (Realms): `CITIZEN` (Public & Citizen Portals), `GOVERNMENT` (Offices, Officers, Works, Grievances), `PARTY` (Political Parties & MLAs/MPs), `OBSERVER` (CAG Auditors, Lokayukta, Independent Watchdogs), `ELECTION_AUTHORITY` (ECI / Election Model Code of Conduct), `OPERATIONS` (Platform Sysadmins), `GOVERNANCE` (Realm Governors, Councils, DPO, Super Admin), and `PLATFORM` (Moderators, Integrity & Whistleblower Reviewers). Five realms are welded permanently ON so nobody can turn off elections or citizen rights, while `GOVERNMENT`, `PARTY`, and `OBSERVER` can be switched ON/OFF by a District/State Governor quorum!
- **Purpose:** Allows flexible deployment models (e.g. civic-only municipality pilot, or full multi-party + CAG oversight national rollout) without compromising core constitutional controls.
- **Pros:** Permanent realms (`CITIZEN`, `OPERATIONS`, `GOVERNANCE`, `PLATFORM`, `ELECTION_AUTHORITY`) can NEVER be voted offline.; Switchable realms require multi-governor Quorum voting (`platform.change_requests`) rather than a unilateral click.
- **Cons:** Disabling a switchable realm hides all dependent modules across the target jurisdiction immediately via PolicySnapshot SSE.
- **Who Can:** Proposed and voted only by `REALM_GOVERNOR` quorum (or `SUPER_ADMIN` root scope).
- **Who Cannot:** Clerks, DMs, Party Workers, or Citizens cannot enable or shut off realms (`403 NP-POL-0001`).
- **UI Walkthrough:** Visible in `/console/#modules` (Realm & LEGO view) and `/console/#changes` (Quorum change requests).
- **Connectivity:** Evaluated on every single HTTP request inside `@np/policy` PolicySnapshot.


### Feature #36: 14-Level Expandable Jurisdiction Tree (Nation Down to Ward & Village)
- **Module:** `platform` | **UI:** `/console/#hierarchy`
- **In Simple Words:** Real Indian governance has BOTH urban cities (Cities -> Municipal Corporations -> Development Authorities -> Wards) AND rural villages (Districts -> Subdistricts/Tehsils -> Development Blocks -> Gram Panchayats -> Villages)! Instead of hardcoding a cramped 2-level table, Nagrik Pulse stores a single fast materialized-path tree (`IN.UP.GBN.DADRI...`) supporting 14 official levels from `NATION` down to `WARD` and `VILLAGE`—pre-seeded with `4,031+` live nodes so every officer, office, and complaint lands at the exact physical place on Earth!
- **Purpose:** Unifies urban and rural Indian administrative structures inside one mathematically clean subtree (`path <@ ancestor_path`) query model.
- **Pros:** Prefix path queries let a District Magistrate query 400 villages + 3 cities under their district in milliseconds.; Supports splitting, renaming, and merging historical areas in `platform.hierarchy_history` without breaking old cases.
- **Cons:** Initial full tree rendering beyond 500 nodes requires pagination or the Searchable Jurisdiction Bar jump box.
- **Who Can:** All staff browse their subtree; DM/State/National Leaders create/edit child units; Governors/Operators/Super Admin delete.
- **Who Cannot:** Citizens cannot create fake wards or move villages across districts.
- **UI Walkthrough:** Left sidebar + `/console/#hierarchy` tree navigator + Top Searchable Jurisdiction Bar in `/console/`; cascading LocationPicker in `/citizen/`.
- **Connectivity:** Primary foreign-key backbone for grievances, offices, entities, works, polls, councils, and PODs.


### Feature #37: Multi-Tier Sovereign POD Topology (City -> District -> State -> UT -> National)
- **Module:** `platform` | **UI:** `/console/#federation & /console/#modules`
- **In Simple Words:** Think of each City, District, State, or National cluster running its own independent Nagrik Pulse computer called a **POD ("Point of Deployment")**. Local PODs store citizens’ full complaints privately inside their local jurisdiction, obey unbreakable national rules marked `mandated = true` from parent PODs, and ONLY pass privacy-safe anonymized statistics (`k >= 20`) or explicit cross-POD transfers upwards!
- **Purpose:** Solves India-scale federalism and DPDP data minimization: no single central bottleneck or giant honeypot database.
- **Pros:** If central connectivity blips, district/city PODs continue serving citizens uninterrupted.; Parent POD mandates cascade safely while letting cities customize local non-mandated LEGO blocks.
- **Cons:** Requires `mover` and `hub` sagas when moving live cases across separate sovereign city/state PODs.
- **Who Can:** Managed by `PLATFORM_OPERATOR`, `STATE_*` / `NATIONAL_*` leadership, and `SUPER_ADMIN`.
- **Who Cannot:** City pods cannot override national `mandated = true` security/privacy locks (`NP-POL-0001`).
- **UI Walkthrough:** Inspect POD hierarchy in `/console/#federation`, toggle POD-specific LEGO modules in `/console/#modules`, click "Collect from Child Pods".
- **Connectivity:** Links `platform.pod_roots` + `platform.module_settings` + `agg` + `hub` + `mover`.


### Feature #38: 35-Role RBAC + ABAC + Scope Subtree Enforcement Engine (`@np/policy`)
- **Module:** `iam` | **UI:** `Policy Resolver & /console/#access`
- **In Simple Words:** Every single time a logged-in officer clicks a button in `/console/`, the `@np/policy` judge asks four rapid questions in under 1 millisecond: (1) Are all required Realms & LEGO Modules turned ON here? (2) Does the user’s Role grant this exact action (`view`, `create`, `update`, `delete`, `approve`, `export`, `special`)? (3) Does the user satisfy ABAC attributes (e.g., `verified`, clearance tag)? (4) Is the target grievance or officer inside their assigned geographic Subtree (`path` prefix)? If even ONE check fails, the judge stops the request with `403 NP-POL-0001`!
- **Purpose:** Guarantees zero unauthorized horizontal reads across neighboring districts (IDOR) and zero vertical privilege escalation.
- **Pros:** Zero hardcoded SQL permission guesswork: unified declarative `packages/policy` engine protects all 421+ routes.; Supports instant live policy reloads across server instances via PostgreSQL NOTIFY -> SSE.
- **Cons:** Root-scoped actions at `/console/` (like Root Break-Glass JIT) strictly require an `IN` root assignment, blocking district-only admins with 403 cleanly.
- **Who Can:** Enforced identically on all 35 built-in roles plus custom roles.
- **Who Cannot:** Nobody bypasses `@np/policy`—even `demo_superadmin` goes through explicit `IN` scope & manifest checks.
- **UI Walkthrough:** Console sidebar automatically shows ONLY tabs permitted for the signed-in user; `/console/#access` edits ABAC & role grants.
- **Connectivity:** Governs every single protected endpoint across all 40 modules.


### Feature #39: No-Code Custom Role Builder & Dynamic Staff Detection (`platform.custom_roles`)
- **Module:** `iam` | **UI:** `/console/#access -> Custom Roles`
- **In Simple Words:** Suppose tomorrow Uttar Pradesh creates a brand-new post called "Riverfront Flood Warden" who needs ONLY `#works`, `#ground`, and `#emergency` access without seeing `#crime` or `#party`. Instead of hiring software developers to rewrite TypeScript code and restart servers, authorized Governors/Super Admins create a Custom Role (`platform.custom_roles`) right from the UI, pick its Realm and capability checkboxes, and assign it immediately!
- **Purpose:** Supports evolving Indian administrative designations without code deployments.
- **Pros:** Determines staff vs citizen access cleanly by checking `role.realm !== CITIZEN` (zero stale hardcoded role arrays!).; Inherits full subtree boundaries, 2FA, and audit ledger logging automatically.
- **Cons:** Custom role names must avoid colliding with reserved built-in system role codes.
- **Who Can:** Created/managed by `REALM_GOVERNOR`, `PLATFORM_OPERATOR`, `SUPER_ADMIN` inside `#access`.
- **Who Cannot:** Regular officers, clerks, and citizens cannot invent custom privileged roles.
- **UI Walkthrough:** Open `/console/#access` -> scroll to Custom Roles Builder -> set Code, Realm, Label EN/HI, pick Capabilities -> Assign to Officer.
- **Connectivity:** Feeds `iam.role_assignments` + live `@np/policy` PolicySnapshot.


### Feature #40: Multi-Region Timezone Formatting (`IST`), PII Scrubber Synergy & Ledger Audit Verification
- **Module:** `audit` | **UI:** `/console/#audit & Platform Global`
- **In Simple Words:** Have you ever seen a computer system report an afternoon complaint at 3:30 PM as "10:00 UTC", making it look like morning in India? Nagrik Pulse handles timestamps consistently in UTC internally while formatting dates/SLAs cleanly for Indian Standard Time (`Asia/Kolkata` +05:30), pairs every state transition with SHA-256 tamper verification, and guarantees that even if an auditor verifies 10,000 log lines, PII remains protected!
- **Purpose:** Ensures chronological precision across national/state dashboards, appeal hearing calendars, and tamper-evident audit proofs.
- **Pros:** Zero timezone confusion on Jan Sunwai hearing slots (`2026-12-20T05:30:00Z` -> exact local Indian morning window).; Full cryptographic proof via `/api/v1/audit/verify` available anytime.
- **Cons:** Operators inspecting raw PostgreSQL timestamps via SQL must remember Postgres stores `timestamptz` cleanly in UTC.
- **Who Can:** Audit verification accessible to `OBSERVER`, `DATA_PROTECTION_OFFICER`, `REALM_GOVERNOR`, `PLATFORM_OPERATOR`, `SUPER_ADMIN`.
- **Who Cannot:** No role can backdate audit ledger timestamps (`occurred_at`).
- **UI Walkthrough:** Click "Verify Ledger Integrity" inside `/console/#audit`; inspect SLA & Jan Sunwai timestamps across Console & Citizen Trackers.
- **Connectivity:** Spans `audit.ledger`, `forum.hearings`, `appeal.hearings`, and `intake.grievances`.


## Detailed Handbook of Every User Role (35 Built-In Roles)

- **Role #1 `CITIZEN_ANONYMOUS` (CITIZEN):** Unregistered member of the public filing civic complaints, checking area services, reporting BNS crimes/corruption privately, or auditing public works using a 43-char possession secret. *Demo:* No login required (43-char receipt). *Granted Capabilities:* 0/84.

- **Role #2 `CITIZEN_VERIFIED` (CITIZEN):** OTP-verified citizen holding personal My Portal history, creating civic polls, signing petitions, approving/rejecting party contact consent, and confirming complaint closures. *Demo:* Mobile OTP (/citizen/). *Granted Capabilities:* 0/84.

- **Role #3 `ASSISTED_AGENT` (CITIZEN):** Walk-in Public Service Center / Jan Seva Kendra operator digitizing handwritten paper slips on behalf of elderly or offline citizens and printing their 43-char receipt. *Demo:* Public Helpdesk Staff. *Granted Capabilities:* 52/84.

- **Role #4 `NAGRIK_MITRA` (CITIZEN):** Community volunteer / Nagrik Mitra assisting citizens with voice AI intake, rural ground reality photo submissions, and ward-level follow-ups. *Demo:* Community Liaison / Field Helper. *Granted Capabilities:* 52/84.

- **Role #5 `OFFICER` (GOVERNMENT):** Frontline government official (Junior Engineer, Revenue Inspector, Police SI, DIC Inspector) resolving assigned grievances, paused SLAs, works inspections, and desk files inside their office subtree. *Demo:* demo_officer (with 2FA TOTP). *Granted Capabilities:* 52/84.

- **Role #6 `OFFICE_HEAD` (GOVERNMENT):** Head of a local office (Tehsildar, Executive Engineer, BDO, CHMO) assigning grievances across staff, approving minor field actions, presiding over initial reviews, and proposing sanctions. *Demo:* demo_ohead (with 2FA TOTP). *Granted Capabilities:* 52/84.

- **Role #7 `ELECTED_REPRESENTATIVE` (GOVERNMENT):** Member of Parliament (MP), MLA, Mayor, or Corporator viewing constituent dashboards inside `#party` / `#geo` and filing trackable Rep Escalations to District Magistrates. *Demo:* demo_rep (with 2FA TOTP). *Granted Capabilities:* 54/84.

- **Role #8 `PANCHAYAT_SECRETARY` (GOVERNMENT):** Rural local body administrator handling village grievances, Gram Sabha social audits, local works oversight, and rural hearing coordination across Gram Panchayats and Villages. *Demo:* Gram Panchayat Secretary. *Granted Capabilities:* 51/84.

- **Role #9 `ULB_COMMISSIONER` (GOVERNMENT):** Urban Local Body executive overseeing city municipal complaints, city public works contracts, urban infrastructure inspections, and municipal appeals. *Demo:* Municipal Commissioner / ULB Chief. *Granted Capabilities:* 51/84.

- **Role #10 `DEPARTMENT_HEAD` (GOVERNMENT):** District Department Head (PWD Executive Head, BSA, CMO) overseeing multi-office SLAs, configuring escalation ladders, issuing appellate orders, and approving second-level works penalties. *Demo:* demo_depthead (with 2FA TOTP). *Granted Capabilities:* 52/84.

- **Role #11 `DISTRICT_MAGISTRATE` (GOVERNMENT):** District Magistrate / Collector commanding overall district SLA health, District Hierarchy CRUD, Break-Glass JIT approvals (`IN.UP.GBN`), Crisis Mode, Hub drills, and Jan Sunwai hearings. *Demo:* demo_dm (with 2FA TOTP). *Granted Capabilities:* 61/84.

- **Role #12 `AUTHORITY_CEO` (GOVERNMENT):** CEO of an Urban Development / Industrial Authority (e.g. Noida / Greater Noida Authority) exercising statutory charter, works, business, and appellate oversight inside their Authority node. *Demo:* Development Authority CEO. *Granted Capabilities:* 52/84.

- **Role #13 `STATE_DEPARTMENT_HEAD` (GOVERNMENT):** Statewide sectoral Director (Transport Commissioner, Director Health) tracking cross-district state queues, statewide KPIs, and interstate career vault transfers. *Demo:* State Head of Department (HoD). *Granted Capabilities:* 53/84.

- **Role #14 `STATE_GRIEVANCE_CELL` (GOVERNMENT):** State Chief Secretary / CM Helpline Nodal Coordinator monitoring cross-district stalled bottlenecks, state bridge syncs, and escalated 2nd-tier appeals. *Demo:* State CM / CS Grievance Cell Officer. *Granted Capabilities:* 53/84.

- **Role #15 `STATE_LEADERSHIP` (GOVERNMENT):** Executive State Leader reviewing Hub POD collections, State-wide BI leaderboards, Career Vault records, Crisis declarations, and Multi-Pod expansions. *Demo:* Chief Secretary / State Leadership. *Granted Capabilities:* 59/84.

- **Role #16 `MINISTRY_NODAL_OFFICER` (GOVERNMENT):** Central Ministry grievance & charter liaison reviewing national ministry cases, CPGRAMS bridge synchronization, and national KPI leaderboards. *Demo:* Union Ministry Nodal Officer. *Granted Capabilities:* 53/84.

- **Role #17 `NATIONAL_LEADERSHIP` (GOVERNMENT):** National leadership viewing All-India k=20 privacy aggregates, National POD hub collections, national rankings, and audited cross-pod policy escalations. *Demo:* National / Union Executive Leadership. *Granted Capabilities:* 59/84.

- **Role #18 `EMERGENCY_OPERATOR` (GOVERNMENT):** Fast-lane emergency dispatcher monitoring incoming 112/108 SOS coordinates inside `#emergency`, assigning police/ambulance units, and coordinating crisis relief. *Demo:* 112 / 108 Control Room Dispatcher. *Granted Capabilities:* 53/84.

- **Role #19 `CONTRACTOR` (GOVERNMENT):** Private construction / supply contractor viewing their assigned contracts, progress milestones, defect links, and debarment status—strictly blocked from approving milestones or closing defects. *Demo:* Registered Public Works Contractor. *Granted Capabilities:* 51/84.

- **Role #20 `PARTY_WORKER` (PARTY):** Booth/Ward political party worker browsing forensically watermarked `#party` trends and initiating opt-in Citizen Contact Requests (blocked until citizen consents). *Demo:* demo_partyworker (with 2FA TOTP). *Granted Capabilities:* 53/84.

- **Role #21 `PARTY_UNIT_ADMIN` (PARTY):** District/State party organizer onboarding booth worker rosters, auditing `party.access_log` watermarks, and managing party unit settings. *Demo:* Political Party Unit Administrator. *Granted Capabilities:* 53/84.

- **Role #22 `ELECTION_OFFICER` (ELECTION_AUTHORITY):** ECI / SEC electoral roll & Model Code of Conduct coordinator managing constituency geo overlays (`#geo`) and preparing statutory MCC freeze bundles (`#mcc`). *Demo:* Election Commission Officer. *Granted Capabilities:* 53/84.

- **Role #23 `ELECTION_APPROVER` (ELECTION_AUTHORITY):** Senior Electoral Commission Authority approving and signing cryptographic MCC freezes (`mcc.bundles`) and deciding legal exemptions on held items—protected against executive interference. *Demo:* Designated ECI / SEC Approver. *Granted Capabilities:* 53/84.

- **Role #24 `INTEGRITY_REVIEWER` (PLATFORM):** Independent Platform Integrity Judge adjudicating bot/smear clusters (`#integrity`), hearing due-process show-cause officer appeals (`#accountability`), monitoring whistleblower anti-retaliation, and verifying Citizen Tips. *Demo:* demo_integrity (with 2FA TOTP). *Granted Capabilities:* 56/84.

- **Role #25 `MODERATOR` (PLATFORM):** Independent civic forum content moderator reviewing flagged comments (`forum.moderation_cases`)—kept strictly separate from Govt officers so officials cannot censor criticism. *Demo:* demo_moderator (with 2FA TOTP). *Granted Capabilities:* 52/84.

- **Role #26 `POLL_REVIEWER` (PLATFORM):** Independent neutral reviewer certifying public survey/poll wording (`#polls`) before citizens can vote so official surveys remain unbiased. *Demo:* Poll Neutrality Certifier. *Granted Capabilities:* 51/84.

- **Role #27 `WHISTLE_REVIEWER` (PLATFORM):** Ultra-restricted Anti-Corruption Dropbox Cell adjudicator—one of only two roles permitted to decrypt anonymous citizen/staff disclosures (`dropbox.reports`) and run protected replies. *Demo:* demo_whistle (with 2FA TOTP). *Granted Capabilities:* 54/84.

- **Role #28 `REALM_GOVERNOR` (GOVERNANCE):** Independent governance guardian participating in multi-governor Quorum Change Requests (`#changes`), overseeing realm switches, custom roles, and long-term oversight rules. *Demo:* Constitutional / Platform Governor. *Granted Capabilities:* 68/84.

- **Role #29 `COUNCIL_MEMBER` (GOVERNANCE):** Citizen or stakeholder oversight panelist selected via VRF random lottery (`#gov`), voting with mandatory Quorum Attendance (`NP-COC-0001`), overseeing polls and social audits. *Demo:* VRF-Drawn Oversight Council Member. *Granted Capabilities:* 53/84.

- **Role #30 `DATA_PROTECTION_OFFICER` (GOVERNANCE):** Statutory DPDP Act 2023 Data Protection Officer deciding Citizen DSAR exports/erasures, locking court Preservation Legal Holds, co-signing Dual-Control Crypto-Shredding, and resolving privacy complaints. *Demo:* demo_dpo (with 2FA TOTP). *Granted Capabilities:* 64/84.

- **Role #31 `OBSERVER` (OBSERVER):** Non-partisan academic, press, or civil-society watchdog granted read-only forensic visibility across audit chains, VRF draws, quorum votes, and accountability summaries. *Demo:* Independent Accredited Observer. *Granted Capabilities:* 81/84.

- **Role #32 `CAG_AUDITOR` (OBSERVER):** Comptroller & Auditor General representative auditing asset disclosures (`CAG_FLAGGED`), public works spending, cross-pod Hub aggregates, BI KPIs, and immutable audit ledgers. *Demo:* CAG Financial & Performance Auditor. *Granted Capabilities:* 52/84.

- **Role #33 `LOKAYUKTA_OFFICER` (OBSERVER):** Statutory anti-corruption investigator auditing public tips on undeclared wealth (`vault.public_tips`), anti-retaliation protection (`#integrity`), and stalled statutory appeals. *Demo:* Lokayukta / Anti-Corruption Ombuds. *Granted Capabilities:* 52/84.

- **Role #34 `PLATFORM_OPERATOR` (OPERATIONS):** Infrastructure administrator monitoring 41 DB role pools (`/readyz`), managing external delta connectors (`#sources`), operating M3 Mover DLQ replays, and triggering emergency Kill Switches (`#kill`). *Demo:* System / SRE Platform Operator. *Granted Capabilities:* 68/84.

- **Role #35 `SUPER_ADMIN` (GOVERNANCE):** All-India root administrator (`IN`) overseeing full platform operations: LEGO switchboard, Five Engines, BYO Local AI/SLM setup, LGD sync, Emergency Crisis, Privacy co-signoff, and Audit Chain verification. *Demo:* demo_superadmin (Password-only, No 2FA). *Granted Capabilities:* 84/84.


# Volume III: Citizen & Public Portal — Omni-Tools & All 14 Portals


### Feature #41: Unified 3-Priority LocationPicker (GPS Primary -> India Post PIN -> 4-Tier Cascade)
- **Module:** `public` | **UI:** `/ & /citizen/ -> LocationPicker`
- **In Simple Words:** Imagine posting a letter without writing the PIN code—the postman will never know which colony to visit! In Nagrik Pulse, whenever you file a civic complaint, business dispute, BNS crime report, or legal-aid request, LocationPicker locks onto your exact area in 3 smart steps: First, click "Detect via GPS" so your phone coordinates auto-select your State, District, Tehsil/City, and Ward automatically; Second, if GPS is off, type your 6-digit India Post PIN code (like 203207 or 201301) to load real Post Offices; Third, pick manually from 4 cascading dropdowns plus Street/Landmark.
- **Purpose:** Ensures every citizen filing lands cleanly in the exact jurisdictional office and prevents misrouted cases.
- **Pros:** GPS acts as Priority 1 authoritative location, syncing cascading dropdowns automatically.; India Post integration maps real post offices, blocks, and districts across India.; Supports manual 4-level fallback + free-text landmark for desktop computers without GPS.
- **Cons:** Desktop browsers may prompt or deny location permission; strict GPS ground audits reject manual fallback cleanly.
- **Who Can:** Every public visitor, anonymous filer, verified citizen, and assisted agent.
- **Who Cannot:** Cannot skip area selection (except checking "I am not sure of my exact ward" on coarse district intake).
- **UI Walkthrough:** See GPS Detect button -> PIN search box with Post Office selector -> 4 cascading dropdowns (State/UT -> District -> Subdistrict/City -> Block/Ward/Village) -> Landmark/House box.
- **Connectivity:** Powers Grievance Filing, Business Portal, Crime Desk, Judiciary, Voice Assistant, and Polls.


### Feature #42: Conversational AI Voice & Speech Workflow Assistant (`Speak & File`)
- **Module:** `ai` | **UI:** `/ -> VoiceAssistant (Top Card)`
- **In Simple Words:** Not everyone—such as elderly grandparents or daily-wage workers—finds it easy to fill out long online forms. With Nagrik Pulse’s "Speak & File" microphone assistant, you simply talk normally in Hindi or English ("Noida Sector 16 में कूड़ा नहीं उठा है"). The AI listens, asks one friendly follow-up question at a time if your GPS or department is missing, and automatically fills or submits ANY of 7 workflows!
- **Purpose:** Provides hands-free, bilingual conversational intake across all major citizen workflows.
- **Pros:** Handles 7 distinct workflows: Grievance, Business MSME, BNS Crime, Judiciary, Jan Sunwai Request, Community Poll, and Ground Audit.; Can connect to self-hosted local Faster-Whisper + Ollama/vLLM so private voice audio never leaves government servers.
- **Cons:** Requires microphone permission or active local/cloud AI provider binding; falls back gracefully to typed conversation.
- **Who Can:** Any citizen or public visitor across / and /citizen/.
- **Who Cannot:** Staff admin configuration tabs cannot be triggered via public citizen voice assistant.
- **UI Walkthrough:** Click Mic or Type Message -> choose workflow or Auto-detect -> answer guided Q&A -> click "Apply to Form" or "Submit Directly".
- **Connectivity:** Feeds intake, business, crime, judiciary, forum hearings, polls, and ground audit routes + ai.voice_sessions.


### Feature #43: Bilingual EN / HI Switch, Visual Themes & Repeatable Portal Tour
- **Module:** `citizen` | **UI:** `/ Masthead Bar`
- **In Simple Words:** Just like changing subtitles on a movie or choosing Dark/Light reading themes in a book app, citizens can tap one button to switch the entire portal between English and Hindi, pick soothing high-contrast color themes, or click "Take a Tour" to get a step-by-step pop-up guide.
- **Purpose:** Guarantees accessibility across languages, visual needs, and first-time citizens.
- **Pros:** Persists language preference cleanly on signed-in citizen accounts.; Zero inline CSS (strict CSP theme classes).
- **Cons:** User-typed free text stays in whichever language the author typed unless translated via AI.
- **Who Can:** All visitors and citizens.
- **Who Cannot:** No restrictions.
- **UI Walkthrough:** Top bar toggles: EN/हिन्दी switch, Tour button, Theme swatch buttons, Sign In link, and direct "Admin & Staff Console ->" link.
- **Connectivity:** Calls PUT /api/v1/citizen/locale when signed in.


### Feature #44: Citizen Mobile + OTP Sign-In (`CITIZEN_VERIFIED`) & Offline PWA Banner
- **Module:** `citizen` | **UI:** `/#signin & /citizen/`
- **In Simple Words:** You can use Nagrik Pulse without signing in, just like dropping an anonymous letter. Or, if you want all your complaints, business files, and application tracking saved in one personal folder, enter your mobile number, type the 6-digit SMS OTP, and unlock verified citizen tabs.
- **Purpose:** Separates verified resident accounts cleanly from staff logins while minimizing stored PII via HMAC hashing.
- **Pros:** Zero shared session table with staff (citizen.sessions vs iam.sessions).; HMAC-SHA256 mobile lookup protects user privacy; PWA service worker warns neatly if mobile internet drops.
- **Cons:** In local Docker trial mode, OTP prints to API container logs (`docker compose logs api`) rather than sending real paid SMS unless SMS webhook is configured.
- **Who Can:** Any resident with a valid mobile number.
- **Who Cannot:** Staff accounts cannot sign into citizen OTP sessions to impersonate residents.
- **UI Walkthrough:** Click Sign In -> enter mobile (+91...) -> Request OTP -> Verify -> unlocks My Portal, Poll creation, Social checks, and Contact Consent.
- **Connectivity:** Creates session cookie verified across citizen, poll, forum, business, and privacy routes.


### Feature #45: Tab 1A: Notified Service Guide, Department Picker & Citizen Filing (`#complaints`)
- **Module:** `intake` | **UI:** `/#complaints -> FileSection`
- **In Simple Words:** Suppose your street has no drinking water. On Tab 1, you select your area, choose "Jal Nigam & Water Supply", and pick "Drinking Water Shortage". Instantly a helpful card pops up showing: "Official SLA: 3 Days | Required Proof: Photo of dry tap." You fill the description, choose Anonymous or Verified, and click Submit to get your tracking number (NP-D144-...).
- **Purpose:** Routes civic complaints directly to responsible offices with transparent legal SLA commitments.
- **Pros:** Covers municipal ULBs, Gram Panchayats, Blocks, Tehsils, Tax/Revenue, Police, Health, Education, and Central Ministries.; Supports 100% anonymous filing with zero identity capture.
- **Cons:** Anonymous submissions require solving client PoW (`x-pow`) and saving the 43-char receipt secret safely.
- **Who Can:** Anyone (anonymous + PoW) or verified citizens.
- **Who Cannot:** If admin turns off the `intake` LEGO module for a city, filing is gracefully paused.
- **UI Walkthrough:** LocationPicker -> Department & Service selector -> Inline Service Guide -> Category/Urgency -> Description -> Attachments -> Submit -> Receipt Box.
- **Connectivity:** Writes intake.grievances -> triggers case triage -> notify alerts -> accountability & analytics KPIs.


### Feature #46: Tab 1B: Evidence Attachments (Malware Scan + EXIF Scrubbing)
- **Module:** `media` | **UI:** `/#complaints -> File Upload`
- **In Simple Words:** A photo of a pothole is worth a thousand words! When you upload an image or PDF with your complaint, ClamAV checks it for viruses, the server strips hidden camera GPS/serial tags so nobody tracks your phone, encrypts the file, and attaches it to your case.
- **Purpose:** Verifies physical civic problems safely without spreading malware or leaking device fingerprints.
- **Pros:** Supports multiple images/PDFs; short-lived viewing URLs protect privacy.
- **Cons:** Uploading requires ClamAV healthy in production mode; strict size limits apply.
- **Who Can:** Complainants attaching files during submission or clarification responses.
- **Who Cannot:** Random public users cannot download evidence belonging to other citizens.
- **UI Walkthrough:** Pick image/PDF -> upload indicator shows scanned badge -> attached before Submit.
- **Connectivity:** Links media.objects to intake.grievances, works.inspections, vault.public_tips.


### Feature #47: Tab 1C: Public Tracking, "Add My Voice" & Closure Confirmation
- **Module:** `intake` | **UI:** `/#complaints -> TrackSection`
- **In Simple Words:** Instead of visiting an office ten times asking "What happened to my application?", paste your NP-D144-... reference or 43-char secret into Track. You see every step: Filed -> Assigned -> In Progress -> Resolved. If neighbors see your same issue, they click "Add My Voice" to boost priority, and when the officer marks it fixed, YOU get to click "Confirm Yes, Fixed" or appeal!
- **Purpose:** Prevents silent fake closures ("paper resolution") by giving citizens the final confirmation voice.
- **Pros:** One-support-per-person guard (`intake.supports`) prevents artificial vote padding.; Auto-close timer still prevents cases hanging forever if a citizen forgets to reply.
- **Cons:** Public lookup by reference hides personal/sealed fields unless verified owner or secret holder.
- **Who Can:** Anyone with Reference ID or 43-char secret; confirmed closures require citizen verification or secret.
- **Who Cannot:** Officers cannot click "Citizen Confirmed" on behalf of a resident.
- **UI Walkthrough:** Enter Reference or 43-char Secret -> inspect status pill, SLA pause banner, timeline -> click "Add My Voice" or "Confirm Closure".
- **Connectivity:** Reads intake + case; updates "case".closure_confirmations.


### Feature #48: Tab 1D: Statutory Appeals Filing & Citizen-Carried External Bridge Packs
- **Module:** `appeal` | **UI:** `/#complaints -> MineExtras`
- **In Simple Words:** Suppose an officer wrongly rejects your caste certificate or marks a broken road "Resolved" when nothing changed. You have two legal superpowers right on the tracking screen: (1) File a formal 1st/2nd Appeal to the higher appellate officer, or (2) Download a "Citizen Bridge Pack" with a digital seal to submit straight onto CPGRAMS / State portals so nobody can ignore it!
- **Purpose:** Enforces statutory accountability timelines and integrates smoothly with national external portals.
- **Pros:** Automatically checks appellate eligibility windows from appeal.service_rules.; Even if the appellate post is temporarily vacant, routes safely without dropping the appeal.
- **Cons:** Cannot appeal before initial decision or outside statutory act deadline unless delay condoned.
- **Who Can:** Verified owner or 43-char secret holder of an eligible grievance.
- **Who Cannot:** Unrelated visitors cannot file appeals on someone else’s complaint.
- **UI Walkthrough:** Track grievance -> if RESOLVED/REJECTED, "File Appeal" & "Generate Bridge Pack" buttons appear -> enter grounds -> submit.
- **Connectivity:** Connects intake -> appeal -> bridge -> accountability penalty register.


### Feature #49: Tab 2: Dedicated Business, Startups & MSME Ease-of-Doing-Business Portal (`#business`)
- **Module:** `business` | **UI:** `/#business`
- **In Simple Words:** A factory owner waiting on a ₹12.5 lakh GST export refund or a Pollution Board renewal has completely different urgent problems than a neighborhood park repair. Nagrik Pulse gives businesses their own separate portal with its own database (`business` schema): you pick Enterprise Type, Category (Tax/GST, Income Tax, Customs, Fire NOC, PCB NOC, Trade License, MSEFC Delayed Payment), type financial impact in Rupees, add Udyam/GSTIN numbers, and talk directly with commercial officers through a Clarification Loop.
- **Purpose:** Accelerates MSME/Startup clearance bottlenecks and tracks blocked economic capital transparently.
- **Pros:** 100% isolated from civic grievance tables and queues (`business.cases`).; Live Public Ease-of-Doing-Business scorecard shows total resolved cases, overdue bottlenecks by category, and financial impact in INR.; Built-in Inspection Date calendar and two-way Clarification Reply thread.
- **Cons:** Tax/Customs regulatory resolution may still depend on external statutory hearings outside portal control.
- **Who Can:** Any business/trader/startup anonymously (with BIZ secret) or signed-in via CITIZEN_VERIFIED profiles.
- **Who Cannot:** Civilian forum moderators or party workers cannot view commercial B2G disputes.
- **UI Walkthrough:** View EoDB KPIs -> pick Enterprise Type & Category -> enter Financial Impact INR & GSTIN/Udyam -> LocationPicker -> Submit -> track via BIZ-... -> reply to clarifications -> confirm closure.
- **Connectivity:** Feeds Business Officer Console (/console/#business), Analytics BI KPIs, and Workload Dashboard.


### Feature #50: Tab 3: BNS 2023 Confidental Crime & Suspicious Activity Intelligence Portal (`#crime`)
- **Module:** `crime` | **UI:** `/#crime`
- **In Simple Words:** Imagine you notice illegal drug selling near a college or a cyber fraud gang—you want police/NCB/Cyber Cell 1930 to act, yet you might be scared of revealing your name. Nagrik Pulse’s Crime Desk follows India’s BNS 2023 law chapters and gives you 3 exact safety choices: (1) Anonymous (zero personal info stored), (2) Semi-Anonymous (your phone number is AES-256-GCM locked so only authorized investigators can unlock it under audit log), or (3) Full Details with optional Witness Protection!
- **Purpose:** Encourages fearless reporting of cyber crimes, corruption, smuggling, narcotics, and safety threats across 12+ enforcement agencies.
- **Pros:** Covers Police, Cyber 1930, ACB Vigilance, NCB, EOW, DRI/GST Intelligence, Forest, RPF, Women/Child 181, FSSAI Food Safety, ULB, and STF.; Urgency levels (`IMMEDIATE_THREAT`, `HIGH`, `STANDARD`) prioritize emergencies immediately.; Encrypted two-way follow-up messages allow informants to add extra clues safely.
- **Cons:** Strictly anonymous tipsters cannot receive direct phone callbacks unless checking their BNS-... receipt secret.
- **Who Can:** Anyone publicly can report or follow up via BNS secret; sanitized counts visible on public dashboard.
- **Who Cannot:** General public, civic clerks, and party workers cannot read submitted BNS crime dossiers.
- **UI Walkthrough:** Pick Agency & BNS Chapter/Section -> choose Disclosure Mode (Anonymous / Semi / Full) & Urgency -> LocationPicker -> Submit -> save BNS-... reference & 43-char secret.
- **Connectivity:** Routes straight to Police/Collectorate/Vigilance triage in /console/#crime and Analytics KPIs.


### Feature #51: Tab 4: Citizen Judiciary, e-Courts & Free DLSA Legal Aid Dashboard (`#judiciary`)
- **Module:** `judiciary` | **UI:** `/#judiciary`
- **In Simple Words:** Going to court feels scary and confusing for ordinary families who cannot afford expensive lawyers. This tab shows a friendly directory of 16+ courts (Supreme Court, High Courts, District Courts, Gram Nyayalaya, Lok Adalat, Consumer NCDRC, NGT, RERA), shows platform appeal statistics, and lets citizens apply directly for a Free NALSA/DLSA Lawyer (15100), Lok Adalat settlement, or Certified Copy delay help!
- **Purpose:** Democratizes access to justice, alternative dispute resolution (Lok Adalat), and certified court document tracking.
- **Pros:** Lists national & regional courts alongside DLSA legal aid intake.; Supports CNR court reference tracking (`JUD-D144-...`).
- **Cons:** Platform facilitates legal-aid assignment and copy complaints; it does not alter judicial bench rulings or NJDG court databases directly.
- **Who Can:** Any citizen/resident can view court stats and file legal-aid requests.
- **Who Cannot:** Cannot view other litigants’ private legal-aid petitions.
- **UI Walkthrough:** Browse 16+ Court Cards & stats -> select Request Type (Free Legal Aid / Lok Adalat / Certified Copy / e-Courts / Victim Compensation) -> optional CNR -> Submit -> track JUD-... status.
- **Connectivity:** Connects judiciary.legal_requests -> /console/#judiciary -> appeal registry -> integ ecourts_njdg link.


### Feature #52: Tab 5: My Portal, External Application File Tracker & Representative Consent (`#myportal`)
- **Module:** `files` | **UI:** `/#myportal`
- **In Simple Words:** When signed in via Mobile + OTP, "My Portal" is your personal control room: see all complaints you filed, see nearby complaints in your ward so you can support them, watch exact desk-by-desk timestamps of your external government applications (e-District caste/income certificate, Nivesh Mitra business NOC, e-Nagarseva tax) showing whose desk is delaying your file, and approve or block Political/Representative requests to contact you!
- **Purpose:** Unifies personal case tracking, inter-portal desk bottleneck visibility, and citizen communication consent.
- **Pros:** Exposes exact `in_at` / `out_at` timestamps across external desks (`files.desk_visits`).; Stops spam political calls by making contact consent strictly citizen opt-in.
- **Cons:** Requires Mobile + OTP verification (`CITIZEN_VERIFIED`) to view personal histories.
- **Who Can:** Signed-in verified citizens (`CITIZEN_VERIFIED`).
- **Who Cannot:** Anonymous browsers and party workers without consent cannot open personal records.
- **UI Walkthrough:** Verify OTP -> view My Grievances -> inspect Application File Tracker step timeline -> click Nearby issues -> Accept/Decline Contact Requests.
- **Connectivity:** Pulls citizen.grievances, files.applications, intake nearby feed, and party.contact_requests.


### Feature #53: Tab 6: Civic Discussion Forum, Formal Questions, Promises & Ward Needs (`#forum`)
- **Module:** `forum` | **UI:** `/#forum`
- **In Simple Words:** Instead of shouting on private social media where officials never reply, citizens hold respectful town-hall conversations right inside Nagrik Pulse: start neighborhood threads, ask Formal Questions pinned to an official’s desk with a 7-day reply clock, track Official Promises ("Solar lights by Dec 15"), and upvote Ward Needs (e.g. "Repair school drainage first!") so leaders see what matters most to residents.
- **Purpose:** Structures constructive public-to-official dialogue and community priority ranking.
- **Pros:** Separates casual posts from formal time-bound Official Questions (`forum.formal_questions`).; Protected against abuse via independent Forum Moderation queue + appeal path.
- **Cons:** Creation/voting may enforce verification or rate limits to block bots.
- **Who Can:** Public reads; signed-in citizens/authorized participants create threads, upvote needs, and report abusive posts.
- **Who Cannot:** Government officers cannot secretly delete awkward valid questions—takedowns require formal moderation rulings.
- **UI Walkthrough:** Browse Ward Threads -> post thread or Formal Question -> inspect Official Replies -> propose or vote on Ward Needs -> track Promises.
- **Connectivity:** Connects forum -> registry offices -> moderation -> public transparency.


### Feature #54: Tab 7: Community Civic Polls (`k >= 20`) & Jan Sunwai Hearing Slot Requests (`#polls`)
- **Module:** `poll` | **UI:** `/#polls`
- **In Simple Words:** Two democracy tools live here: (1) Community Polls—residents or officers open an area poll (like "Where should new CCTV + high-mast lights go?") and vote via GPS or selected ward, while results stay hidden until at least 20 neighbors vote (`k >= 20`) so nobody can guess an individual’s vote! (2) Jan Sunwai Requests—villagers or ward residents request a public hearing with a specific department (Jal Nigam, PWD, Revenue), check live open date/time slots so nothing gets double-booked, and collect community support! Note: VIP speaking slots were permanently removed so meetings stay open-floor.
- **Purpose:** Empowers participatory ward voting and organized non-clashing public hearings.
- **Pros:** `k >= 20` anonymization & cryptographic nullifiers prevent coercion and double voting.; Live slot calendar (`NP-JAN-0001` past date block + `NP-JAN-0002` clash guard) prevents chaotic overbooked Jan Sunwais.; Discontinued VIP speaking slots (`410 NP-FORUM-0003`) ensure fair open-floor citizen voice.
- **Cons:** Small neighborhoods under 20 voters will see "Results suppressed below k=20 threshold" until participation grows.
- **Who Can:** Residents/citizens view & support hearings; verified/GPS citizens open community polls & vote.
- **Who Cannot:** Nobody can book private "speaking slot" passes (`410 Gone`), and polls under k=20 never leak individual tallies.
- **UI Walkthrough:** Top: Open or Vote on GPS/Area Community Poll -> Bottom: Select Date to check live available Jan Sunwai time slots -> pick Department + Alternate Date -> Submit or Support existing hearing request.
- **Connectivity:** Links poll + forum.hearing_requests -> /console/#forum scheduling -> notify alerts.


### Feature #55: Tab 8: GPS-Locked Ground-Truthing Audits & Village Scheme Checks (`#ground`)
- **Module:** `audit_ground` | **UI:** `/#ground`
- **In Simple Words:** Suppose an official report says a ₹20 lakh village road was built. Can someone sitting 500 km away type "Fake!"? No! On `#ground`, Nagrik Pulse forces **live Device GPS** so you can only verify a public work when you are physically near the site, capture live photos/videos, and vote Honest/Substandard/Ghost. Every vote uses a unique nullifier (1 per person) to build the public Reality Score (0–100%). Residents can also audit Ration (PDS), Jal Jeevan water taps, and Pensions!
- **Purpose:** Eliminates "ghost works" and paper-only infrastructure corruption using fraud-resistant citizen verification.
- **Pros:** Strict GPS distance calculation (`distanceM`) stops remote brigading.; Combines crowd verdicts cleanly into GREEN (`OK`), AMBER (`DISPUTED`), and RED (`RED_FLAG`) scores alongside scheme bribe checks (`money_demanded`).
- **Cons:** Users who refuse browser GPS permission cannot submit physical works verifications (by design to stop fraud!).
- **Who Can:** Citizens physically present near the site with live GPS; scheme checks across villages/wards.
- **Who Cannot:** Remote users without GPS or repeat ballot-stuffers (`nullifier_hash` unique constraint).
- **UI Walkthrough:** View active Ground Audit tasks -> Grant live GPS -> capture camera photo/video -> select verdict & observed completion % -> submit -> also submit monthly PDS/Water/Pension scheme check.
- **Connectivity:** Directly updates works Reality Scores (`audit_ground.scores`) and alerts Integrity/Works desks.


### Feature #56: Tab 9: Public Works Dossier, Contractors, Portal Sync & Debarment Register (`#works`)
- **Module:** `works` | **UI:** `/#works`
- **In Simple Words:** Every rupee spent in your ward should be open like a glass jar! In `#works`, citizens browse all local construction contracts (roads, drains, solar lights, school rooms), see the Contractor’s name and past track record, check milestones & Defect Liability Period (DLP) defects, inspect **debarred/blacklisted contractors**, view live data pulled from official portals (**eGramSwaraj, PMGSY OMMAS, GeM/CPPP, State PWD**), and click right into GPS Ground Audit!
- **Purpose:** Brings radical transparency to public procurement, contractor quality, and defect warranties.
- **Pros:** Links contracts directly to contractor penalty/debarment orders AND live citizen Reality Scores.; Syncs public tender/work catalogs (`portal_sync_runs`).
- **Cons:** External portal sync relies on configured public feeds/datasets (`works/sync-portals`).
- **Who Can:** Every citizen/public visitor can inspect all contracts, milestones, defects, and contractor debarments.
- **Who Cannot:** Public visitors cannot alter contract budgets or approve debarments.
- **UI Walkthrough:** Filter works contracts -> inspect Contractor Card, Sanctioned Budget, Timeline & Milestones -> check Debarred Contractors banner -> click "Do GPS Ground Audit".
- **Connectivity:** Connects works -> audit_ground -> appeal/penalty_register -> BI Top-10 Worst Works.


### Feature #57: Tab 10: Official Accountability, Career Lifecycle, Declared Financials & Tips (`#accountability`)
- **Module:** `accountability` | **UI:** `/#accountability`
- **In Simple Words:** Just like a cricket scoreboard shows a player’s runs and strike rate, Nagrik Pulse shows transparent scorecards for public departments, the **Top-10 Issues reported in your district**, and each officer’s **Posting Timeline + Annual Declared Financial Assets/Liabilities** (`CA_VERIFIED` or `CAG_FLAGGED`). Citizens can send an official **Staff Commendation** ("Thank you for fixing our transformer!") OR upload documentary proof if they discover an official hiding undeclared wealth!
- **Purpose:** Rewards honest performers publicly and exposes unexplained wealth or systemic neglect to citizens, CAG, Lokayukta, and leadership.
- **Pros:** Balanced incentives: celebrates honest officers via Commendations while giving citizens an evidence-backed Tip channel (`vault.public_tips`).; Financial disclosures & CAG flags visible right inside the dossier.
- **Cons:** Citizen tips enter `UNDER_REVIEW` vigilance screening rather than immediately branding an officer guilty without proof.
- **Who Can:** Public views scorecards, Top-10 issues, official dossiers, financial declarations; signed-in/citizens submit commendations, tips, and anti-retaliation alerts.
- **Who Cannot:** Public cannot alter official HR records or delete verified disclosures.
- **UI Walkthrough:** Inspect Dept Scorecards & Top-10 Issues -> Click any Officer (EMP-D144-...) to expand Career Timeline + Declared Financials -> Submit Staff Commendation or Upload Asset Tip Evidence.
- **Connectivity:** Joins accountability + vault.officials + vault.financial_disclosures + vault.public_tips + pub.commendations + integrity.retaliation.


### Feature #58: Tab 11: Public Transparency Hub, Penalty Register & Unanswered Ledger (`#transparency`)
- **Module:** `pub` | **UI:** `/#transparency`
- **In Simple Words:** This tab answers one question: "Did the government actually keep its word?" It displays verified **"You Said, We Did"** action records, the **Statutory Penalty Register** (showing fines charged for late certificates), the **Unanswered Official Channel Ledger** (showing how many CPGRAMS/State referrals are overdue), Office Charters, and Integrity Quarantine transparency stats!
- **Purpose:** Provides an open public report card across promises, statutory penalties, and inter-portal responsiveness.
- **Pros:** Pulls real resolved records (`pub.action_records`), real penalty orders (`appeal.penalty_register`), and overdue bridges (`bridge.references`).
- **Cons:** Quarantined spam clusters remain masked from details until reviewed to avoid amplifying bot campaigns.
- **Who Can:** 100% public read-only transparency dashboard.
- **Who Cannot:** Public cannot edit penalty records or official action logs.
- **UI Walkthrough:** Switch cards: You Said We Did -> Penalty Register -> Unanswered Channel Ledger -> Integrity Summary -> Office Charters.
- **Connectivity:** Synthesizes pub, appeal, bridge, registry, integrity.


### Feature #59: Tab 12: Emergency 112 / 108 Native Phone Dialer & GPS Control-Room Fast Lane (`#emergency`)
- **Module:** `emergency` | **UI:** `/#emergency`
- **In Simple Words:** In a fire, road accident, medical collapse, or violent attack, nobody has time to fill a 10-field form! Tab 12 puts big instant **`tel:112`** (Emergency Police/Fire) and **`tel:108`** (Ambulance) buttons that open your smartphone’s native phone dialer in 1 tap—OR on desktop/web opens a live **Control-Room Voice & GPS Dispatch** ticket so the emergency operator knows your exact coordinates immediately!
- **Purpose:** Provides zero-friction, life-critical emergency dialing plus GPS-tagged CAD dispatch logging.
- **Pros:** Works even without logging in (`kind: public`).; Attaches device GPS straight into emergency.events for `/console/#emergency` operators.
- **Cons:** Desktop computers without SIM/VoIP handlers cannot place carrier voice calls via `tel:` links and use the Web Control-Room dispatch path instead.
- **Who Can:** Anyone in emergency—zero login required.
- **Who Cannot:** Cannot be disabled by any governor or admin (`emergency` is an invariant module!).
- **UI Walkthrough:** Tap 112 / 108 native phone button -> OR click "Web Control-Room Dispatch" -> confirm GPS + brief crisis type -> receives dispatch confirmation.
- **Connectivity:** Creates emergency.events -> alerts EMERGENCY_OPERATOR in /console/#emergency.


### Feature #60: Tab 13: Zero-Identity AES-256-GCM Encrypted Whistleblower Dropbox (`#dropbox`)
- **Module:** `dropbox` | **UI:** `/#dropbox`
- **In Simple Words:** Imagine an honest government clerk or contractor who discovers massive bribery inside a department, or is being threatened for reporting corruption. Regular offices might leak their name! The Whistleblower Dropbox acts like a secret dark-room safe: you type your message (`CORRUPTION` or `RETALIATION`), it gets encrypted with `AES-256-GCM`, and **NOT EVEN the District Magistrate or Officer Head can open it**—only the isolated **Whistleblower Review Cell** (`WHISTLE_REVIEWER`) reads it and replies via your `43`-char secret!
- **Purpose:** Protects high-risk whistleblowers inside government and supply chains with technical isolation.
- **Pros:** Invariant module (`cannot be disabled`).; Encrypted body + zero user ID stored on anonymous dropbox submission.; Supports anonymous two-way encrypted Q&A threads (`/dropbox/thread`, `/dropbox/messages`).
- **Cons:** Losing the 43-char receipt secret prevents retrieving the encrypted reply thread.
- **Who Can:** Anyone submits anonymously or reads via their 43-char secret; ONLY WHISTLE_REVIEWER & SUPER_ADMIN read in console.
- **Who Cannot:** Local officers, District Magistrates, Party Workers, and Department Heads are strictly blocked (`403 NP-POL-0001`).
- **UI Walkthrough:** Choose Category (CORRUPTION / RETALIATION) & Scope -> type disclosure -> Submit -> save DROP_... 43-char secret -> paste secret later to read Vigilance Cell messages and reply.
- **Connectivity:** Isolated `dropbox` schema -> /console/#dropbox -> integrity.retaliation watch.


### Feature #61: Tab 14: DPDP Act 2023 Privacy, Erasure / Crypto-Shredding & Platform Charter (`#privacy`)
- **Module:** `consent` | **UI:** `/#privacy`
- **In Simple Words:** Under India’s Digital Personal Data Protection (DPDP) Act 2023, YOUR data belongs to YOU! Here citizens read the clear Privacy Notice, control opt-in consents (like SMS updates), download a copy of all personal records stored on the platform, or request full **Deletion / Crypto-Shredding**—even for anonymous filings using their 43-char secret! You can also file a complaint **against Nagrik Pulse itself** if you ever think the app broke its Data Trust Charter!
- **Purpose:** Operationalizes citizen privacy sovereignty, transparency, and legal self-governance.
- **Pros:** Invariant module—nobody can turn off citizen privacy rights.; Supports both authenticated DSAR export/erasure AND anonymous receipt secret export/erasure.; Maintains Legal Hold safeguards so criminal/Lokayukta evidence cannot be deleted to destroy proof!
- **Cons:** Records locked under active court/Lokayukta Legal Hold (`consent.legal_orders`) return protected status rather than erasing live evidence.
- **Who Can:** Verified citizens (`privacy/*`) & 43-char secret holders (`privacy/receipt/*`); Charter open to all.
- **Who Cannot:** Nobody can erase someone else’s records or delete Legal Hold evidence prematurely.
- **UI Walkthrough:** Read Privacy Notice & Data Trust Charter -> toggle SMS/consent -> click Export My Data or Request Erasure -> or enter 43-char secret for anonymous Export/Erase -> submit Platform Complaint if needed.
- **Connectivity:** Connects consent.dsr_requests & retention_items -> DATA_PROTECTION_OFFICER in /console/#privacy.


# Volume IV: Staff Console Core — Auth, BI, Hierarchy, HR, JIT & Five Engines


### Feature #62: Staff Authentication, 2FA (TOTP + WebAuthn Passkeys), `mfa_exempt` & Session Lockouts
- **Module:** `iam` | **UI:** `/console/ Sign-In & #sessions`
- **In Simple Words:** Think of logging into Nagrik Pulse Console like entering a bank control room. Normal staff type their username + password AND a 6-digit 30-second phone authenticator code (or tap a biometric Passkey). If someone guesses wrong too many times, per-IP and per-username rate limits temporarily lock them out cleanly. Meanwhile, the demo Super Admin (`demo_superadmin`) has `mfa_exempt = true` so administrators can open the console instantly with password only.
- **Purpose:** Enforces strong multi-factor authentication (`MFAChannel`) while supporting emergency password-only Super Admin access when explicitly exempted.
- **Pros:** Supports TOTP RFC 6238 AND hardware/biometric Passkeys with clone detection.; Constant-time dummy hash verification prevents attackers guessing valid usernames.; Shows active sessions list so staff can log out lost laptops immediately.
- **Cons:** Enrolled TOTP accounts require scanning QR (`demo-qr-codes.html`) or entering Base32 secrets on first trial.
- **Who Can:** All 35 staff role holders; Passkey management available once signed in.
- **Who Cannot:** Citizens (CITIZEN_ANONYMOUS / CITIZEN_VERIFIED) do not have staff accounts.
- **UI Walkthrough:** Open /console/ -> enter username/password -> complete TOTP or Passkey if required -> lands in Console Shell; visit #sessions to revoke old sessions or enroll Passkeys.
- **Connectivity:** Creates iam.sessions & verifies role_assignments loaded into @np/policy.


### Feature #63: Searchable Jurisdiction Bar, Notification Bell Drawer & Role Tour Overlay
- **Module:** `notify` | **UI:** `/console/ TopBar & Left Sidebar`
- **In Simple Words:** Once signed in, three smart helpers sit at the top of every screen: (1) a Searchable Jurisdiction Bar where typing "Dadri" or "Mumbai" jumps you cleanly across 4,031 areas inside your allowed boundary; (2) an Alerts Notification Bell showing unread approvals, SLAs, or council notices; and (3) a Take a Tour guide explaining the exact tabs your role can click.
- **Purpose:** Gives large-hierarchy users fast navigation, live in-app inbox alerts, and zero-training onboarding.
- **Pros:** Live SSE stream (/api/v1/events/stream) refreshes permissions cleanly without F5 reloads.; Search respects home boundary—district users cannot escape upwards above their district.
- **Cons:** Unread bell messages depend on rules firing into notify.in_app_messages.
- **Who Can:** Every authenticated staff user.
- **Who Cannot:** Staff cannot jump above their assigned parent nodeId.
- **UI Walkthrough:** Click top Alert Bell -> read notification -> click deep-link to jump straight to target tab -> click Mark Read.
- **Connectivity:** Polls notify.in_app_messages, /api/v1/public/areas, /api/v1/scopes/tree, /api/v1/events/stream.


### Feature #64: Acting-For Temporary Delegations (`iam.delegations`)
- **Module:** `iam` | **UI:** `/console/#sessions -> AccountExtras`
- **In Simple Words:** Suppose the District Tehsildar goes on 5 days of medical leave. Instead of sharing their secret password (which is unsafe!), they create a temporary digital Delegation assigning another trusted officer as "Acting-For Tehsildar" with an expiry date. Every action taken is stamped clearly in the audit log with both names!
- **Purpose:** Maintains continuity of public service during officer leave without password sharing.
- **Pros:** Every audited write carries actingFor tags for complete transparency.; Revocable with one click via /iam/delegations/:id/revoke.
- **Cons:** Scoped strictly within authorized subtree and expires cleanly at deadline.
- **Who Can:** Authenticated staff creating/revoking permitted delegations.
- **Who Cannot:** Cannot delegate sensitive roles upward beyond caller authority.
- **UI Walkthrough:** Open #sessions -> scroll to Delegations -> pick delegate user + dates -> Create / Revoke.
- **Connectivity:** Loaded alongside assignments inside /api/v1/auth/session.


### Feature #65: Executive BI Analytics Dashboard (20+ Live KPIs & SVG Charts)
- **Module:** `analytics` | **UI:** `/console/#analytics`
- **In Simple Words:** Imagine walking into a control room with 20 live digital scoreboards: total civic cases, % resolved on time, MSME business bottlenecks in Crores, BNS crime urgency counts, pending court legal aid, sanctioned vs vacant posts, Ground Audit Red Flags, and active emergency JIT sessions. All numbers come straight from real PostgreSQL queries—zero fake hardcoded figures!
- **Purpose:** Gives leadership and observers an immediate factual health X-ray of any ward, city, district, state, or India.
- **Pros:** Filters cleanly by nodeId subtree + timeframe (7/30/90/365 days).; Pure CSP-safe SVG Bar, Line, and Donut charts require zero external chart CDNs.
- **Cons:** Requires agg.metrics, case.inbox, or platform.modules view rights.
- **Who Can:** Authorized operational, leadership, oversight, and governance staff.
- **Who Cannot:** Citizens & non-dashboard roles.
- **UI Walkthrough:** Pick time range (30d) -> inspect 20 KPI tiles & visual SVGs across domains.
- **Connectivity:** Aggregates live across intake, case, business, crime, judiciary, appeal, works, audit_ground, registry, vault, iam.


### Feature #66: 12 Interactive Top-10 / Bottom-10 Leaderboards (`analytics/top10`)
- **Module:** `analytics` | **UI:** `/console/#analytics -> Rankings`
- **In Simple Words:** Instead of hunting through 1,000 rows to find what needs urgent attention, click a dropdown to instantly see the Top 10 Fastest Departments, Bottom 10 Most Overdue Departments, Top 10 Citizen Complaint Issues, Highest Vacancy Departments, Worst Road Works Reality Scores, or Unanswered External Portals!
- **Purpose:** Pinpoints systemic bottlenecks and top performers across every governance pillar.
- **Pros:** Supports both ascending (worst/lowest) and descending (highest/best) order across 12 metrics.
- **Cons:** Small cohorts obey privacy thresholds where applicable.
- **Who Can:** Same authorized BI Console viewers.
- **Who Cannot:** Public/unauthenticated callers.
- **UI Walkthrough:** Choose metric from 12-option dropdown + sort order -> view live horizontal bar comparison.
- **Connectivity:** Powers Public Top-10 accountability summaries and leadership reviews.


### Feature #67: Authentic OOXML Excel (`XLSX`), Binary `PDF`, `CSV`, `JSON` & Print Exports
- **Module:** `analytics` | **UI:** `/console/#analytics -> Export Bar`
- **In Simple Words:** Need to hand a neat briefing folder to the District Collector or Auditor? One click builds a genuine binary Microsoft Excel workbook (OOXML ZIP starting with PK), a real multi-row binary PDF (%PDF-), a CSV spreadsheet, JSON data, or clean paper print formatting (@media print)!
- **Purpose:** Eliminates manual screenshot/copy-pasting for official briefings and audits.
- **Pros:** Real server-built OOXML XLSX & binary PDF—opens cleanly in MS Excel, LibreOffice, and Adobe Reader without security warnings.
- **Cons:** Summary exports cap row counts cleanly for instant response time.
- **Who Can:** BI Console staff with view/export capabilities.
- **Who Cannot:** Anonymous users.
- **UI Walkthrough:** Click Export XLSX, Export PDF, Export CSV, Export JSON, or Print View.
- **Connectivity:** Reads live from /api/v1/analytics/overview + /top10.


### Feature #68: Scheduled Executive Reports Engine (`agg.scheduled_reports`)
- **Module:** `agg` | **UI:** `/console/#analytics -> Scheduled Reports`
- **In Simple Words:** Instead of remembering to download Monday morning’s SLA report every week, managers create a Scheduled Report rule ("National Weekly SLA & Vacancy Rollup in XLSX every WEEKLY") tracked centrally in Postgres.
- **Purpose:** Standardizes recurring reporting cadences across pods and leadership tiers.
- **Pros:** Supports DAILY, WEEKLY, MONTHLY schedules across CSV/XLSX/PDF.
- **Cons:** Delivery depends on configured email/notification rules.
- **Who Can:** Leadership, DM, Operators, Super Admin.
- **Who Cannot:** Clerks without analytics permissions.
- **UI Walkthrough:** Fill report title, kind, format (XLSX/PDF/CSV), frequency -> Create -> list active schedules.
- **Connectivity:** Integrates agg.scheduled_reports + notify engine.


### Feature #69: Expandable Hierarchy CRUD, Boundary History & Safe Archival (`#hierarchy`)
- **Module:** `platform` | **UI:** `/console/#hierarchy`
- **In Simple Words:** India grows constantly—new townships, municipal wards, blocks, and authorities get created. Here authorized leaders add any new City, Ward, Block, Panchayat, or Department straight into the 14-level tree, rename/reassign parents cleanly, or archive defunct units without ever breaking old complaints filed years ago!
- **Purpose:** Makes administrative boundaries 100% configurable without database redesign or downtime.
- **Pros:** Duplicate ID protection + valid parent-child level guards.; Every structural edit records a permanent snapshot in platform.hierarchy_history.
- **Cons:** Parent reassignment still requires careful operational handoff for active open cases in old zones.
- **Who Can:** DM/State/National Leaders create/update; Governors/Operators/Super Admin delete.
- **Who Cannot:** Officers, Party Workers, Contractors, Citizens.
- **UI Walkthrough:** Browse filterable node table -> Click "+ Add Entity" -> choose Level & Parent -> Save; click Edit or Toggle Active/Archived; inspect Reorganization History log.
- **Connectivity:** Immediately updates Citizen LocationPicker, Staff Jurisdiction Switcher, and PolicySnapshot.


### Feature #70: Officer Lifecycle Directory, Additional Charges & Posting History (`#officers`)
- **Module:** `vault` | **UI:** `/console/#officers`
- **In Simple Words:** Suppose an engineer handles both Water Supply AND holds "Additional Charge" of Drainage while someone is on leave, and later gets transferred. This panel stores their Employee ID, Designation, Ministry, Tenure, Service Status (ACTIVE/ON_LEAVE/SUSPENDED/RETIRED), Reporting Officer, Additional Charges, and complete Transfer/Promotion timeline!
- **Purpose:** Tracks real human capacity across posts even when staff accounts are vacant (`user_id` nullable).
- **Pros:** Separates physical employee lifecycle tracking from login credentials.; Makes additional-charge overload visible cleanly to leadership.
- **Cons:** Requires HR/Collectorate clerks to keep status/leave updates current unless HRMS feed (`/vault/hr-feed`) pushes automatically.
- **Who Can:** All staff view; Dept Head, DM, State/National Leadership, Operators, Super Admin create/update/export.
- **Who Cannot:** Party workers and regular officers cannot alter other officers’ HR histories.
- **UI Walkthrough:** Inspect Officer Roster -> Add/Update Officer -> assign Additional Responsibilities -> view Posting Timeline.
- **Connectivity:** Links vault.officials + vault.postings -> Accountability KPIs -> Public Disclosures -> BI Analytics.


### Feature #71: Officer Workload, Pending Caseload & Understaffed Bottlenecks Dashboard (`#officers` / `#workload`)
- **Module:** `vault` | **UI:** `/console/#officers -> Workload Tab`
- **In Simple Words:** If one Jal Nigam officer has 120 pending cases while another office has 0 cases and 14 vacant engineering posts, delays happen! This dashboard adds up pending Grievances + Business Cases + BNS Crimes + Judiciary Legal Aid per officer and per department, highlighting overloaded desks and understaffed teams instantly.
- **Purpose:** Enables data-driven staff deployment and anti-burnout caseload balancing.
- **Pros:** Shows live Sanctioned vs Filled vs Vacant vs Advertised numbers side-by-side with live case backlogs.
- **Cons:** Flags threshold alerts cleanly without auto-transferring files against local supervision.
- **Who Can:** All authorized console staff (`case.workload`, `vault.officers`).
- **Who Cannot:** Citizens.
- **UI Walkthrough:** View Summary KPIs (Sanctioned 22 / Filled 3 / Vacant 22 / Advertised 16) -> view Pending Assignments by Module -> view Understaffed Departments table.
- **Connectivity:** Aggregates case.assignments, intake.grievances, business.cases, crime.reports, judiciary.legal_requests, registry.vacancies.


### Feature #72: Sanctioned Strength & Multi-Stage Recruitment Vacancy Tracker (`#officers` / `#registry`)
- **Module:** `registry` | **UI:** `/console/#officers -> Vacancies`
- **In Simple Words:** Never confuse "Total Sanctioned Seats (42)" with "Actual Vacant Seats (14)" or "Advertised Recruitment Seats (10)"! This module tracks every vacancy recruitment notice (`GBN-REC-2026-01`) cleanly through 6 real stages: `ANNOUNCED` -> `APPLICATION` -> `EXAMINATION` -> `INTERVIEW` -> `FILLED` (or `CANCELLED`).
- **Purpose:** Exposes real hiring pipelines so vacant desks cannot hide behind vague excuses.
- **Pros:** Explicitly separates Sanctioned, Actual Vacant, and Advertised counts.; Soft-delete / restore supported (`/:kind/:id/restore`).
- **Cons:** Stage transitions must be updated by State/District HR nodal officers.
- **Who Can:** All staff view; Dept Head/DM/Office Head/State/National Leaders create/update; State/National/Super Admin approve & export.
- **Who Cannot:** Contractors/Party Workers cannot publish fake recruitment drives.
- **UI Walkthrough:** Create Vacancy Drive -> advance Recruitment Stage -> filter understaffed cadres.
- **Connectivity:** Feeds Officer Workload Dashboard & BI Analytics KPIs.


### Feature #73: ABAC Fine-Grained Attributes & Time-Bound Break-Glass JIT Access (`#access`)
- **Module:** `iam` | **UI:** `/console/#access`
- **In Simple Words:** Suppose an emergency strikes at midnight and an officer needs temporary CAG Auditor access for 60 minutes. They cannot just click "Give me power!" Instead, they submit a Break-Glass JIT Request explaining WHY (`NP-JIT-0001` requires reason, justification, scope, and expiry 15m–24h). Even a Super Admin **CANNOT approve their own request (`NP-JIT-0002` Separation of Duties)**—another independent governor/DPO must approve it, the Worker auto-revokes it when time expires, and everything writes to the permanent Approval Register!
- **Purpose:** Eliminates permanent "standing super privileges" while allowing audited emergency responses.
- **Pros:** Mandatory Separation-of-Duties blocks self-approval even by SUPER_ADMIN.; Automatic expiry + Post-Access Audit Review ensures temporary access leaves zero lingering backdoors.
- **Cons:** Root-scoped approvals require a National/IN approver online during Break-Glass emergencies.
- **Who Can:** Officers+ create requests; DM/Governor/DPO/Super Admin approve (never self); all staff view own requests.
- **Who Cannot:** Requesters can NEVER approve their own JIT requests (`403 NP-JIT-0002`).
- **UI Walkthrough:** Request JIT Role + Duration + Reason -> Second Approver clicks Approve -> Worker expires on timer or Revoke early -> Complete Post-Review -> Inspect Approval Register & ABAC attributes.
- **Connectivity:** Updates active @np/policy session capabilities & writes iam.access_approval_register + audit.


### Feature #74: Engine 1: Master Data Management & Non-Destructive Merge (`#engines` -> MDM)
- **Module:** `platform` | **UI:** `/console/#engines`
- **In Simple Words:** If one office writes "UP Jal Nigam" and another writes "Uttar Pradesh Jal Supply Dept", computer reports break in half! MDM keeps ONE official master spelling (`canonical_key`, Quality Score `0–100`) across 14 categories (`GLOBAL` vs `POD_LOCAL`) and lets admins merge two duplicate names safely (`mdm/merge`) without breaking old cases.
- **Purpose:** Eliminates synonym drift across ministries, departments, cities, services, and designations.
- **Pros:** Non-destructive merge logs old -> target canonical IDs cleanly in mdm_merge_log.
- **Cons:** Merging approved Global records requires governance authority.
- **Who Can:** All staff view; DM/Governor/Operator/Super Admin create/update/approve.
- **Who Cannot:** Frontline clerks cannot merge National master taxonomies.
- **UI Walkthrough:** Search 14 MDM Domains -> Create Canonical Entry -> Merge duplicate key into canonical key.
- **Connectivity:** Standardizes entities across org, registry, officers, analytics.


### Feature #75: Engine 2: Central Visual Workflow DAG Engine & Cycle Validator (`#engines` -> Workflows)
- **Module:** `platform` | **UI:** `/console/#engines`
- **In Simple Words:** A workflow is like a flowchart: Start -> Clerk Check -> Supervisor Approval -> Done! What if someone draws an arrow going backwards forever (Step A -> Step B -> Step A with no exit)? Files would stay trapped eternally! Before activating any workflow, Nagrik Pulse runs a mathematical graph checker and rejects cyclic or unreachable graphs (`NP-WFE-0001`).
- **Purpose:** Lets governments configure multi-step approval paths dynamically without risking infinite-loop bugs.
- **Pros:** Supports START, APPROVAL, PARALLEL, CONDITIONAL, ESCALATION, and END node types.; Versioned definitions keep in-flight instances on their original snapshot safely.
- **Cons:** Strict DAG rules require explicit exit edges out of escalation loops.
- **Who Can:** All staff view; DM/Operator create; REALM_GOVERNOR / SUPER_ADMIN approve/activate.
- **Who Cannot:** Broken graphs (`validationOk: false`) are blocked from activation (`400 NP-WFE-0001`).
- **UI Walkthrough:** Create workflow JSON nodes/edges -> Inspect validationOk badge -> Activate.
- **Connectivity:** Executes across case, business, works, and approval instances.


### Feature #76: Engine 3: Multi-Channel Notification Templates & Rules (`#engines` & `#notify`)
- **Module:** `notify` | **UI:** `/console/#engines & /console/#notify`
- **In Simple Words:** Instead of each module inventing messy SMS text, Engine 3 stores bilingual Hindi/English templates and trigger rules dispatching uniformly over In-App Bell, SMS, Email, Push, and Webhook while honoring citizen quiet hours (never waking people at 2:00 AM unless Emergency!) and opt-outs.
- **Purpose:** Unifies citizen and officer communications with full delivery analytics.
- **Pros:** Tracks delivery rates, failures, retries, and quiet-hour holds centrally.
- **Cons:** Actual telecom SMS/Email delivery outside local trial requires webhook credentials in environment config.
- **Who Can:** Operators, Governors, Observers, DPO, DM, Super Admin.
- **Who Cannot:** Unauthorized party/external users cannot send spoofed system alerts.
- **UI Walkthrough:** Create Template & Rule -> Test In-App Dispatch -> Monitor Delivery Analytics & Outbox.
- **Connectivity:** Listens to intake, case, appeal, jit, forum, crisis events.


### Feature #77: Engine 4: Configurable Dynamic Form Builder (`#engines` -> Forms)
- **Module:** `platform` | **UI:** `/console/#engines`
- **In Simple Words:** When a city needs a new monsoon drainage survey sheet with conditional questions ("If Flooded=Yes, ask Water Depth in Feet"), admins build it right inside Dynamic Form Builder with POD scope (`CITY` to `NATIONAL`) and DPDP retention labels—no developer coding required!
- **Purpose:** Replaces hardcoded static forms with versioned JSON-schema dynamic forms.
- **Pros:** Supports TEXT, NUMBER, DROPDOWN, DATE, conditional dependsOn fields, and submission history.
- **Cons:** Complex custom mathematical calculations still live in dedicated domain engines (e.g., reality scores).
- **Who Can:** All staff view; DM, Operator, Governor, Super Admin create/approve.
- **Who Cannot:** Citizens cannot modify form definitions (they only submit data).
- **UI Walkthrough:** Define form fields + conditional dependencies -> Publish version -> inspect Form Submissions.
- **Connectivity:** Attachable across intake, works, ground audit, and service guides.


### Feature #78: Engine 5: AI Architecture Scanner, Drift Detector, SVG DFD Studio & 4-Stage Change Gate (`#engines`)
- **Module:** `ai` | **UI:** `/console/#engines -> AI Architecture`
- **In Simple Words:** Think of this as an X-ray camera for programmers and governors! Click "Scan Live System" (`POST /api/v1/ai/architecture/scan`), and it reads live PostgreSQL tables, API routes, 40 module manifests, and PODs—showing exactly how everything connects in interactive Visual SVG Data Flow Diagrams (DFDs), flagging any undocumented drift, and forcing major engineering changes through 4 human sign-offs (Technical -> Business -> Security -> Deploy)!
- **Purpose:** Keeps living documentation, security impact analysis, and system topology permanently synchronized with real code.
- **Pros:** Zero hand-drawn stale diagrams: reads actual Postgres information_schema + live route tree.; 4-stage approval gate prevents unreviewed changes breaking security invariants.
- **Cons:** Flags informational drift (`33` items) whenever raw helper tables exist outside minimal manifest declarations.
- **Who Can:** Governors/DPO/Operators/DMs/Observers view; SUPER_ADMIN manages scans & approvals.
- **Who Cannot:** Citizens and frontline clerks.
- **UI Walkthrough:** Click Run Architecture Scan -> inspect Modules/Routes/Tables/Pods/Drift -> switch Visual SVG DFD diagrams -> submit Change Plan through Technical/Business/Security/Deploy approvals.
- **Connectivity:** Inspects entire PostgreSQL database + OpenAPI registry + ALL_MANIFESTS.


### Feature #79: Modular LEGO Feature Switchboard (`#modules`)
- **Module:** `platform` | **UI:** `/console/#modules`
- **In Simple Words:** Imagine snapping features ON or OFF in one city just like snapping LEGO bricks! From `/console/#modules`, `SUPER_ADMIN` or `REALM_GOVERNOR` can turn toggleable modules (e.g., `poll`, `forum`, `party`, `ai`) ON or OFF per City, District, State, or National POD, mark parent rules `mandated = true` so child towns cannot switch them off, and inspect automatic dependency warnings before making a change.
- **Purpose:** Delivers zero-redeploy modular customization across thousands of diverse Indian local governments.
- **Pros:** Instant live propagation across all connected servers via PostgreSQL NOTIFY -> SSE PolicySnapshot reload.; Protects critical invariant features (`audit`, `iam`, `consent`, `integrity`) so they can NEVER be toggled off.
- **Cons:** Toggling off a shared dependency (e.g. turning off `works` stops `audit_ground` inspections inside that pod).
- **Who Can:** All staff view module state; `REALM_GOVERNOR` and `SUPER_ADMIN` toggle non-invariant modules (`#modules`).
- **Who Cannot:** Clerks, DMs, Party Workers, and Citizens cannot toggle platform capabilities off.
- **UI Walkthrough:** Open `/console/#modules` -> select target Jurisdiction POD -> review Invariant vs Toggleable badges -> check Dependencies -> Toggle Module or Feature.
- **Connectivity:** Controls live Citizen Portal (`/lego-state`) + Staff Console sidebar + `@np/policy` route gates.


### Feature #80: Policy Dry-Run Simulator & Side-by-Side Scenario Compare (`#simulator`)
- **Module:** `platform` | **UI:** `/console/#simulator`
- **In Simple Words:** Before a Principal says "Let us shorten homework deadline from 7 days to 2 days across 50 classrooms!", shouldn’t they test what happens first without breaking real classes? Policy Simulator lets governors test "What if we change SLA, escalate at 24h, or toggle Party Realm OFF in Noida?"—saving snapshots (`platform.simulations`) and letting you **compare two saved scenarios side-by-side** (`GET /simulations/:id/compare`) before proposing any real change!
- **Purpose:** Prevents unintended operational shocks by simulating SLA/module/role impacts ahead of live adoption.
- **Pros:** Side-by-side comparison highlights affected workflows, roles, and conflict counts cleanly.; Stores repeatable simulation history for council review.
- **Cons:** Simulations forecast structural and sample impacts without guaranteeing future citizen traffic surges.
- **Who Can:** `REALM_GOVERNOR`, `PLATFORM_OPERATOR`, `OBSERVER`, `SUPER_ADMIN` run & compare simulations.
- **Who Cannot:** Clerks, Party Workers, Contractors, and Citizens.
- **UI Walkthrough:** Open `/console/#simulator` -> select Jurisdiction & Proposed Changes -> Click Run Simulation -> Select Simulation A & Simulation B -> Click Compare.
- **Connectivity:** Inspects `platform.module_settings`, `intake.sla_rules`, `platform.pod_roots` -> feeds `#changes` proposals.


### Feature #81: Multi-Governor Quorum Governance Change Requests (`#changes`)
- **Module:** `platform` | **UI:** `/console/#changes`
- **In Simple Words:** Changing sensitive rules—like shutting off the `PARTY` realm or changing statutory SLAs—is too dangerous for one single person clicking "Save" at midnight! Instead, any proposed change enters `/console/#changes` as a formal Quorum Vote ticket (`platform.change_requests`). Independent `REALM_GOVERNOR`s vote Approve or Reject (`platform.approvals`), and ONLY when required quorum arrives does the setting flip live (while unvoted requests expire cleanly via worker Job #3!).
- **Purpose:** Enforces constitutional collective governance and anti-rogue-admin protection on sensitive system configuration.
- **Pros:** Requires multiple independent approvers (`NP-QUO-` guards prevent self-approval).; Every vote carries a signed reason written straight into `audit.ledger`.
- **Cons:** Urgent legitimate config edits must wait for required fellow governors to sign in unless emergency Kill Switch applies.
- **Who Can:** `REALM_GOVERNOR` and `SUPER_ADMIN` propose & vote; `OBSERVER`, `CAG_AUDITOR`, `PLATFORM_OPERATOR` audit history.
- **Who Cannot:** Standard officers, DMs, or single approvers cannot force unilateral Quorum completion.
- **UI Walkthrough:** Open `/console/#changes` -> Propose Change Request -> Fellow Governors open `#changes` -> Cast Approve/Reject Vote with Note -> Auto-Applied on Quorum.
- **Connectivity:** Links `#modules` + `#classification` SLA edits -> `@np/policy` SSE broadcast -> `expireRecords` worker.


### Feature #82: Time-Bounded Emergency Module Kill Switches (`#kill`)
- **Module:** `platform` | **UI:** `/console/#kill`
- **In Simple Words:** Imagine an external connector starts flooding bad data or a specific non-core AI feature starts giving strange replies at 1:00 AM. You don’t have time to call 5 committee governors! `/console/#kill` provides emergency big red circuit breakers (`platform.kill_switches`) with mandatory reason and expiry timestamp—instantly halting ONLY that misbehaving component cleanly while worker Job #3 automatically clears expired switches on schedule!
- **Purpose:** Delivers fast surgical incident containment without bringing down citizen grievances, emergency dispatch, or privacy protections.
- **Pros:** Instant SSE kill propagation across running API pods.; Always time-bounded & publicly audited in `audit.ledger`.
- **Cons:** Cannot kill core invariant modules (`audit`, `iam`, `consent`, `emergency`).
- **Who Can:** `PLATFORM_OPERATOR`, `REALM_GOVERNOR`, `SUPER_ADMIN` activate or clear kill switches.
- **Who Cannot:** Clerks, DMs, Party Workers, and Citizens.
- **UI Walkthrough:** Open `/console/#kill` -> Pick Target Module & Duration + Incident Justification -> Activate Kill Switch -> Monitor active timer -> Clear Early or let Worker expire.
- **Connectivity:** Enforced in `@np/policy` PolicySnapshot -> monitored in `expireRecords` worker (`LOCK 7310003`).


### Feature #83: LGD National Directory Sync & Jurisdiction Coverage Tracker (`#coverage`)
- **Module:** `platform` | **UI:** `/console/#coverage`
- **In Simple Words:** India maintains an official government map database called the **Local Government Directory (LGD)** with standard government numeric codes for every State, District, Subdistrict, Block, Gram Panchayat, ULB, and Village (`platform.lgd_units`). `#coverage` tracks how many of those official LGD areas are synced into Nagrik Pulse’s `4,031+` hierarchy nodes so zero villages fall into "Unmapped Nowhere".
- **Purpose:** Prevents orphan complaints by reconciling internal scope nodes against official Indian LGD codes.
- **Pros:** Displays State/District/Block/GP/ULB coverage percentages visually.; Maps India Post PIN lookup & GPS polygons reliably to official LGD IDs.
- **Cons:** Newly notified towns/tehsils require periodic LGD directory refresh or manual admin node addition (`#hierarchy`).
- **Who Can:** All governance/operations/executive staff view `#coverage`.
- **Who Cannot:** Public visitors cannot modify LGD master directory records.
- **UI Walkthrough:** Open `/console/#coverage` -> inspect Jurisdiction Level Progress Bars -> filter by State/District gaps -> jump directly to `#hierarchy`.
- **Connectivity:** Links `platform.lgd_units` -> `platform.scope_nodes` -> `LocationPicker`.


### Feature #84: Built-In In-Console Documentation Portal & 238 Bilingual Error Code Registry (`#docs`)
- **Module:** `platform` | **UI:** `/console/#docs`
- **In Simple Words:** Suppose an officer sees error code `NP-JIT-0002` or `NP-JAN-0001` on screen and wonders "Why did the computer block this?!" Instead of hunting scattered PDFs or calling IT support, clicking `#docs` opens an offline-ready built-in guide right inside `/console/` containing the Architecture Overview, Five Engines Guide, Role Manual, and all **238 bilingual English + Hindi Error Codes** searchable by keyword or module!
- **Purpose:** Makes Nagrik Pulse self-documenting in air-gapped or slow-network district offices.
- **Pros:** Shows live HTTP status, affected module, English text, Hindi explanation, and step-by-step recommended fix.; Served straight from `GET /api/v1/public/error-codes` without external internet access.
- **Cons:** Deep developer schema diagrams require external exports or Engine 5 (`#engines -> AI Architecture`).
- **Who Can:** Every signed-in staff member (and public `/api/v1/public/error-codes` JSON consumers).
- **Who Cannot:** End users cannot alter error registry definitions via UI.
- **UI Walkthrough:** Click Docs (`#docs`) in sidebar -> switch sub-tabs (Architecture / Five Engines / Error Codes / User Manual) -> search e.g. `NP-JAN` -> read English & Hindi troubleshooting fix.
- **Connectivity:** Reads live `packages/shared/src/errors.ts` catalogue exposed via API.


# Volume V: Operational Case Execution, Vertical Desks, Works & Integrity


### Feature #85: Organization Entities Master Directory & Soft-Restore (`#org`)
- **Module:** `org` | **UI:** `/console/#org`
- **In Simple Words:** Before a school or hospital complaint can go to the right office, the computer needs a verified list of government bodies—like "Uttar Pradesh Jal Nigam", "Noida Authority", or "District Education Office" (`org.entities`). Instead of deleting an old agency name and breaking historical 2024 cases, `#org` lets authorized admins archive agencies cleanly (`archived_at`) and Restore them anytime via `/org/entities/:id/restore`!
- **Purpose:** Maintains the canonical directory of government ministries, departments, municipalities, boards, and authorities across India.
- **Pros:** Non-destructive archive + Restore keeps historical analytics and case lineage 100% intact.; Supports both Hindi (`name_hi`) and English names (`name_en`) across UI portals.
- **Cons:** Requires initial entity provisioning or seed data before new departments appear in citizen filing dropdowns.
- **Who Can:** All staff view `#org`; `OFFICE_HEAD`, `DEPT_HEAD`, `DM`, `AUTHORITY_CEO`, `STATE_*`, `NATIONAL_*`, `SUPER_ADMIN` create/update; senior heads delete/restore.
- **Who Cannot:** Clerks, Party Workers, and Citizens cannot create fake government departments (`403 NP-POL-0001`).
- **UI Walkthrough:** Open `/console/#org` -> search or filter by Scope Node -> click Create Entity -> enter Entity Code, Kind (Department/ULB/Board), EN/HI Name -> toggle Archive/Restore.
- **Connectivity:** Parent master for `registry.offices`, `registry.posts`, `intake.grievances`, `business.cases`, and `works.contracts`.


### Feature #86: Physical Offices, Sanctioned Posts, Post Holders & Office Claims (`#offices`)
- **Module:** `registry` | **UI:** `/console/#offices`
- **In Simple Words:** An entity like "Electricity Department" has dozens of real physical buildings (`registry.offices`) and official chairs inside them called **Sanctioned Posts** (`registry.posts` — e.g. "Executive Engineer, Dadri"). When an engineer transfers out, `#offices` closes their `post_holders` tenure cleanly so the computer instantly knows the chair is VACANT and escalates cases automatically instead of dropping complaints into a dead inbox! If two offices argue over jurisdiction, `#offices` settles it cleanly through `registry.office_claims`.
- **Purpose:** Links real physical rooms, official seats, human post holders, and jurisdictional ownership cleanly.
- **Pros:** Explicit `post_holders` validity dates prevent "nobody received the complaint after officer transfer" black holes.; Multi-department boundary disputes get formal resolved `office_claims` decisions.
- **Cons:** Departments must keep transfer/relieving updates fresh or cases escalate to vacant-post escalation targets.
- **Who Can:** All staff view `#offices`; `OFFICE_HEAD+` update posts/claims; `DM`, `DEPT_HEAD`, `SUPER_ADMIN` approve claims & delete/restore.
- **Who Cannot:** Regular field clerks cannot abolish sanctioned posts or grab another department’s jurisdiction unilaterally.
- **UI Walkthrough:** Open `/console/#offices` -> select Entity -> add Office Address + GPS -> define Sanctioned Posts -> assign/relieve Post Holder -> adjudicate pending Office Claims.
- **Connectivity:** Connects `org.entities` <-> `officers` HR <-> `case` assignment <-> `appeal` vacant-post fallback.


### Feature #87: Notified Citizen Charter Services, SLA Days, Geofences & Dynamic Doc Guides (`#registry`, `#classification`)
- **Module:** `registry` | **UI:** `/console/#registry & /console/#classification`
- **In Simple Words:** Why should fixing a drinking-water main burst have a 3-day deadline (SLA), while issuing a new commercial building plan gets 30 days? Inside `#registry`, administrators publish exact **Notified Services** (`registry.services`) with statutory SLA days, Geofence service areas, and Citizen Required Document checklists (`registry.service_templates`)! Inside `#classification`, taxonomy curators manage structured category trees (`classification_axes`, `classification_values`) so charts and AI classify every complaint uniformly.
- **Purpose:** Codifies statutory Right-to-Public-Services Citizen Charters directly into routing, SLA timers, and AI classifiers.
- **Pros:** Any Citizen Charter SLA update automatically sets deadlines (`sla_due_at`) on future citizen filings cleanly.; Dynamic taxonomies power Top-10 charts without schema changes.
- **Cons:** Lowering or raising statutory SLA hours on notified services may require Governor Quorum confirmation (`#changes`).
- **Who Can:** Operational staff read `#registry` & `#classification`; `DEPT_HEAD`, `DM`, `AUTHORITY_CEO`, `STATE_*`, `NATIONAL_*`, `REALM_GOVERNOR`, `SUPER_ADMIN` manage.
- **Who Cannot:** Clerks and Contractors cannot extend statutory SLA timelines to look good on scorecards.
- **UI Walkthrough:** Open `/console/#registry` -> pick Agency -> add Notified Service + SLA Hours + Appeal Authorities -> preview Citizen Guide -> inspect Axes inside `/console/#classification`.
- **Connectivity:** Appears immediately inside Citizen `#complaints` Service Guide, `intake` auto-routing, `appeal` escalation, and BI KPIs.


### Feature #88: Intake Triage Inbox & Walk-In Paper Slip Digitizer (`#intake`)
- **Module:** `intake` | **UI:** `/console/#intake`
- **In Simple Words:** Every morning at 9:30 AM, field clerks open `/console/#intake`. This is the mailroom of Citizen Voices: new grievances submitted via Web, GPS Voice AI, WhatsApp, or walk-in counter sit in priority order. Officers inspect the PII-scrubbed text, view Virus-Scanned photos via short-lived links, route misdirected files to the true office, or scan/type handwritten **Walk-In Paper Slips** (`/paper-slips`) from elderly visitors so offline citizens receive a printed 43-char receipt too!
- **Purpose:** Combines online and walk-in counter grievances inside one accountable triage inbox.
- **Pros:** Includes Walk-In Assisted Desk (`ASSISTED_AGENT` / `NAGRIK_MITRA`) receipt generation so paper visitors enjoy identical digital tracking.; Shows exact calculated `sla_due_at` countdown badge on every ticket.
- **Cons:** Unassigned grievances still count against office SLA deadlines from minute one unless assigned swiftly.
- **Who Can:** All operational & oversight staff view Inbox; `ASSISTED_AGENT`, `NAGRIK_MITRA`, `OFFICER+` log paper slips & triage.
- **Who Cannot:** Party Workers, Moderators, and Contractors are blocked (`403 NP-POL-0001`).
- **UI Walkthrough:** Open `/console/#intake` -> filter by Status (`NEW`/`ACKNOWLEDGED`) or Severity -> open Complaint Drawer -> inspect Attachments -> Route / Digitize Paper Slip.
- **Connectivity:** Receives Citizen `#complaints` & Voice AI -> passes active tickets to `/console/#case`.


### Feature #89: Fair SLA Clock Pause/Resume, Duplicate Cluster Merge & Sealed Contact Audit (`#intake`)
- **Module:** `intake` | **UI:** `/console/#intake -> Case Tools`
- **In Simple Words:** Suppose 40 neighbors all report the same broken transformer on Station Road—should officers work 40 duplicate files? No! Duplicate Merge links neighbors cleanly to one primary fix (`co_reporters`, notifying ALL 40 when resolved!). What if a resident forgot to upload their ration card copy? Officers click **Pause SLA** (`intake.sla_pauses`, stopping the clock fairly until the resident replies!). And what if an officer needs to call a citizen whose phone number was sealed? Every unseal writes a permanent entry inside `intake.access_log` so zero private snooping hides in the dark!
- **Purpose:** Prevents fake duplicate bloat, ensures fair SLA timing, and audits every view of sealed citizen contact info.
- **Pros:** Merging duplicates sends automatic unified updates to every co-reporter and combines public `"Add My Voice"` support weights.; Sealed contact reveals enforce mandatory reason codes visible to auditors.
- **Cons:** Abusing SLA Pause to falsely stall deadlines leaves an immutable public pause history on the citizen receipt tracker.
- **Who Can:** `OFFICER`, `OFFICE_HEAD`, `DEPT_HEAD`, `DM`, `AUTHORITY_CEO`, `SUPER_ADMIN` merge/pause/unseal; Auditors/DPO inspect `access_log`.
- **Who Cannot:** Unrelated department clerks outside the subtree cannot unmask sealed phone numbers (`403`).
- **UI Walkthrough:** Inside `#intake` -> click "Find Duplicates" -> Merge; click "Pause SLA" with reason -> Resume on reply; click "View Sealed Contact (Logged)" + Justification.
- **Connectivity:** Feeds `worker.escalateOverdueCases` (honoring pauses) + `citizen` trackers + `audit.ledger`.


### Feature #90: Case Assignment Execution Workspace & Joint Partner Coordination (`#case`)
- **Module:** `case` | **UI:** `/console/#case`
- **In Simple Words:** Many city problems aren’t solved by a single clerk: fixing a dark flooded alley needs BOTH the Public Works Department (drain) AND Electricity Board (streetlight)! Inside `/console/#case`, lead officers assign primary assignees (`"case".assignments`), attach **Joint Partner Departments** (`"case".case_partners`) with shared action items, log internal engineering notes, and advance status (`NEW -> ACKNOWLEDGED -> IN_PROGRESS -> RESOLVED`) cleanly.
- **Purpose:** Eliminates inter-departmental "pass-the-parcel" delays by assigning joint formal co-ownership inside one shared dossier.
- **Pros:** Stops Office A from closing a ticket by saying "Go ask Office B" without Office B signing its partner step.; Full timeline records every handover and field action cleanly.
- **Cons:** Requires active Office Heads/Officers on partner departments to clear joint steps swiftly.
- **Who Can:** Operational staff (`OFFICER`, `PANCHAYAT_SECRETARY`, `OFFICE_HEAD`, `DEPT_HEAD`, `DM`, `ULB_COMMISSIONER`, `AUTHORITY_CEO`, `SUPER_ADMIN`) manage cases within subtree.
- **Who Cannot:** Citizens, Contractors, and Party Workers cannot reassign officers or post internal staff case notes.
- **UI Walkthrough:** Open `/console/#case` -> Pick Assigned Case -> Add Joint Partner Department -> Update Field Progress -> Attach Work Notes.
- **Connectivity:** Bridges `#intake` grievances -> `"case"` execution -> `#appeals` & `#accountability` KPIs.


### Feature #91: Configurable Escalation Ladders & Manual/Auto Breach Routing (`#ladder`)
- **Module:** `case` | **UI:** `/console/#ladder`
- **In Simple Words:** Who gets notified when a Junior Engineer misses a 3-day repair deadline? And who gets alerted if the Executive Engineer ALSO ignores it after 6 days? `/console/#ladder` lets District & State Leaders draw exact **Escalation Ladders** (`"case".escalation_ladder`): Step 1 -> Office Head, Step 2 -> Department Head, Step 3 -> District Magistrate! Both automatic worker sweeps (`escalateOverdueCases`) and urgent senior manual overrides follow this exact ladder.
- **Purpose:** Replaces informal ad-hoc phone calls with predictable statutory escalation tiers.
- **Pros:** Every district or service category can customize escalation steps cleanly without altering TypeScript code.; Links seamlessly to real-time SLA Alerts (`fireSlaAlerts`).
- **Cons:** Empty sanctioned posts on higher ladder rungs route to District/State fallback responders until filled.
- **Who Can:** All staff view ladder steps; `DEPT_HEAD`, `DM`, `AUTHORITY_CEO`, `STATE_*`, `NATIONAL_*`, `SUPER_ADMIN` edit ladder tiers.
- **Who Cannot:** Frontline `OFFICER`s cannot delete upper escalation rungs above themselves.
- **UI Walkthrough:** Open `/console/#ladder` -> filter by Department / Service -> add Ladder Step (Level 1..3 -> Target Role / Post + Hours Trigger) -> test Escalation flow.
- **Connectivity:** Executed continuously by Worker #6 (`escalateOverdueCases`) + `"case".sla_escalations`.


### Feature #92: Geofenced Closure Proof, Lokayukta Links & Cross-POD Sovereign Transfers (`#case`)
- **Module:** `case` | **UI:** `/console/#case -> Closure & Transfer`
- **In Simple Words:** What stops a dishonest supervisor from sitting inside their air-conditioned office and clicking "Pothole Fixed!" without ever visiting the road? When Geofenced Closure is enabled on a service, Nagrik Pulse demands GPS coordinates + closure photo right near the complaint pin before permitting `RESOLVED`! And if a complaint turns out to live in a neighboring District POD—or belongs to external courts/Lokayukta—officers initiate an audited **Cross-POD Transfer** (`mover`) or External Referral (`case.external_referrals`) cleanly.
- **Purpose:** Prevents "paper-only" fake closures while handling jurisdictional transfers cleanly across independent PODs.
- **Pros:** Physical field coordinate verification defeats remote desk-chair closing tricks.; Citizen still retains final 7-day Disputed Reopen protection after staff closure proof.
- **Cons:** Areas with zero mobile GPS reception require offline PWA geo-caching before submitting closure proof.
- **Who Can:** Assigned operational staff submit Geofenced Closure Proof; `OFFICE_HEAD+` / `DM` initiate Cross-POD Transfers & External Referrals.
- **Who Cannot:** Offsite unauthorized clerks cannot forge closure status inside strict geofence zones.
- **UI Walkthrough:** In `#case` Case Drawer -> click "Resolve with Proof" -> attach Photo + Live Field GPS -> submit; or click "Transfer to Peer POD" / "Link External Lokayukta Reference".
- **Connectivity:** Links `case` <-> `mover` outbound transfers <-> `worker.sweepClosureConfirmations` <-> Citizen Track confirm button.


### Feature #93: 1st & 2nd Statutory Appeals Desk, Hearing Scheduler & Video VC Links (`#appeals`)
- **Module:** `appeal` | **UI:** `/console/#appeals`
- **In Simple Words:** When a citizen files a 1st or 2nd Appeal because their complaint was ignored or poorly dismissed, `#appeals` places it on the Appellate Authority’s docket (`appeal.appeals`) based on Statutory Service Rules (`appeal.service_rules`). The officer schedules a real hearing date (`appeal.hearings`) with courtroom venue OR Video Conference link, automatically handles cases even when a regular post is currently VACANT, and ensures both citizen and respondent receive alerts!
- **Purpose:** Guarantees structured, timely quasi-judicial review under Right-to-Services and statutory grievance laws.
- **Pros:** Automatically checks if appellate post is vacant and routes cleanly to acting charge / next senior tier.; Tracks adjournments cleanly without resetting original citizen wait counters silently.
- **Cons:** Original deciding officers are automatically blocked from hearing appeals against their own decisions.
- **Who Can:** Staff view appeals; `OFFICE_HEAD`, `DEPT_HEAD`, `DM`, `ULB_COMMISSIONER`, `AUTHORITY_CEO`, `STATE_*`, `NATIONAL_*`, `SUPER_ADMIN` conduct hearings.
- **Who Cannot:** Junior clerks (`OFFICER`), Party Workers, and Contractors cannot preside over appeals.
- **UI Walkthrough:** Open `/console/#appeals` -> pick Pending 1st/2nd Appeal -> Schedule Hearing (Date/Time + Place/Video Link) -> send summons notification.
- **Connectivity:** Reads `intake.grievances` + `registry.services` + `registry.post_holders` -> triggers `notify` alerts.


### Feature #94: Statutory Appellate Orders, Penalty Compensation & Public Penalty Register (`#appeals`)
- **Module:** `appeal` | **UI:** `/console/#appeals -> Issue Order`
- **In Simple Words:** Under laws like the Public Services Delivery Guarantee Act, an Appellate Authority isn’t just allowed to say "Sorry"—they can impose actual legal **Fines/Penalties (INR)** on chronically negligent offices and award **Citizen Compensation**! When an officer clicks "Issue Appellate Order" inside `#appeals`, `appeal.orders` saves the decision, reopens or directs execution cleanly, AND publishes the redacted ruling automatically into `appeal.penalty_register` (visible on Public Transparency `#transparency`)!
- **Purpose:** Gives appeals real statutory financial teeth while publishing deterrent examples transparently.
- **Pros:** Zero duplicate typing: finalized appellate penalty orders automatically populate the public Penalty Register cleanly.; Feeds official Accountability Career Vault records when legally upheld.
- **Cons:** Requires Appellate Authority verification before imposing monetary penalty deductions.
- **Who Can:** `OFFICE_HEAD` (1st tier where configured), `DEPT_HEAD`, `DM`, `AUTHORITY_CEO`, `STATE_*`, `NATIONAL_*`, `SUPER_ADMIN` issue penalty orders.
- **Who Cannot:** Regular officers cannot waive or edit finalized published penalty orders.
- **UI Walkthrough:** Inside `#appeals` Hearing -> click Issue Order -> pick Outcome (`ALLOWED`/`PARTLY_ALLOWED`/`DISMISSED`) -> enter Penalty INR + Compensation INR + Reasoning -> Sign.
- **Connectivity:** Updates `intake.grievances`, `appeal.penalty_register`, `accountability`, `pub`, and Public `#transparency`.


### Feature #95: External Portal Bridge Channel Registry & Statutory Escalation Packs (`#bridge`)
- **Module:** `bridge` | **UI:** `/console/#bridge`
- **In Simple Words:** India already uses legacy portals like CPGRAMS, CM Helpline 1076, or State Lokvani. Instead of forcing citizens to abandon those reference numbers, `#bridge` manages official External Channels (`bridge.official_channels`), logs citizen-carried Reference Packs (`bridge.packs` + `bridge.references`), tracks exact statutory due dates, and synchronizes reply receipts straight to the Citizen Transparency Unanswered Ledger (`worker.sweepBridgeUnanswered`)!
- **Purpose:** Links Nagrik Pulse cleanly with external legacy central/state portals even before direct API MoUs go live.
- **Pros:** Automatically flags ignored external references as `OVERDUE` on the public ledger after statutory deadlines.; Zero vendor lock-in: works seamlessly alongside Citizen-carried PDF packs.
- **Cons:** Requires staff entry or webhook callbacks (`sources`) when external ministries do not push live API receipts.
- **Who Can:** Govt staff + `ASSISTED_AGENT` log packs & external replies; Senior/Governance roles register official channels.
- **Who Cannot:** Party Workers, Moderators, Contractors (`403 NP-POL-0001`).
- **UI Walkthrough:** Open `/console/#bridge` -> inspect External Channels -> register/update Reference Status (`OPEN`/`REPLIED`) -> attach statutory reply reference.
- **Connectivity:** Links Citizen `#complaints` Bridge Packs -> `worker.sweepBridgeUnanswered` -> Public `#transparency`.


### Feature #96: Citizen Application & Desk-by-Desk File Movement Tracker Console (`#files`)
- **Module:** `files` | **UI:** `/console/#files`
- **In Simple Words:** Think of tracking a physical or e-District file (`UP_EDISTRICT`, `NIVESH_MITRA`, building permission, or caste certificate) as it hops from Clerk Desk 1 -> Revenue Inspector Desk 2 -> Tehsildar Desk 3. Inside `#files`, officers log every incoming application (`files.applications`) and record exact desk entry/exit timestamps & hold minutes (`files.desk_visits`), exposing where files stall longest inside office corridors!
- **Purpose:** Shines X-ray visibility on clerk-by-clerk file dwell time across routine administrative permissions and certificates.
- **Pros:** Measures exact hours/minutes sat on each desk (`files.desk_rules`) to spot process bottlenecks scientifically.; Synced straight to citizens inside My Portal (`#myportal`).
- **Cons:** Manual desk-visit entry adds light clerical steps unless integrated via `#sources` external API webhooks.
- **Who Can:** Operational government officers & `ASSISTED_AGENT` log & advance desk visits; senior supervisors view desk bottleneck stats.
- **Who Cannot:** Citizens, Party Workers, and Contractors cannot forge fake desk movement stamps.
- **UI Walkthrough:** Open `/console/#files` -> register Application / Search Reference -> click "Log Desk Visit" -> select Desk Stage, Action (`RECEIVED`/`FORWARDED`/`OBJECTION`), Note.
- **Connectivity:** Surfaces inside Citizen `#myportal` File Tracker + Analytics desk-bottleneck summaries.


### Feature #97: Official Accountability Process KPIs, Evidence-Gated Scorecards & Top-10 Issue Boards (`#accountability`)
- **Module:** `accountability` | **UI:** `/console/#accountability`
- **In Simple Words:** Before judging whether Dadri Tehsil is doing well or poorly, leaders need hard numbers instead of rumors! `#accountability` shows two distinct layers: (1) **Always-Visible Process KPIs** (`process_metrics_daily`) showing office backlog, SLA compliance %, reopen rates, and Top-10 recurring citizen issues; and (2) **Evidence-Gated Individual Officer Metrics** (`person_metrics`) that unlock ONLY when an officer resolved enough cases across enough distinct citizens so one grumpy neighbor cannot ruin someone’s career!
- **Purpose:** Drives fair data-backed performance reviews while blocking biased tiny-sample persecution.
- **Pros:** Separates organizational system bottlenecks cleanly from individual human fault.; Excludes quarantined bot-brigade attacks automatically.
- **Cons:** Officers handling tiny rural blocks show "Insufficient Evidence Gate" until sample thresholds accumulate.
- **Who Can:** All staff view office/process KPIs; strictly `DEPT_HEAD+`, `DM`, `STATE_*`, `NATIONAL_*`, `CAG_AUDITOR`, `LOKAYUKTA_OFFICER`, `INTEGRITY_REVIEWER`, `OBSERVER`, `COUNCIL_MEMBER`, `SUPER_ADMIN` inspect officer scorecards.
- **Who Cannot:** Public users & peer junior clerks cannot snoop raw individual `person_metrics`.
- **UI Walkthrough:** Open `/console/#accountability` -> toggle Department Process KPIs vs Evidence-Gated Officer Matrix -> sort Top-10 Root Causes.
- **Connectivity:** Consumes Worker #8 (`rollupProcessMetrics`) & #9 (`rollupPersonMetrics`) + `#analytics` exports.


### Feature #98: Due-Process Show-Cause Notices, Independent Integrity Adjudication & Leadership Data Pulls (`#accountability`)
- **Module:** `accountability` | **UI:** `/console/#accountability -> Notices & Pulls`
- **In Simple Words:** Suppose an officer misses 20 deadlines in a row. Can a furious boss ruin their career with zero hearing? NO! `#accountability` forces **Due Process**: the supervisor issues a formal Show-Cause Notice (`accountability.notices`), the officer gets an explicit Right-of-Reply window to explain ("My post had 80% vacancy + flood duty!"), and an **independent `INTEGRITY_REVIEWER`** (NOT the same angry supervisor!) judges whether to uphold, warn, or clear the notice! Even when a DM or CM pulls detailed officer records (`pull_requests`), the system logs WHO pulled what and WHY!
- **Purpose:** Protects honest officers from unfair scapegoating while keeping executive accountability pulls auditable.
- **Pros:** Separates prosecutor/supervisor from adjudicator (`INTEGRITY_REVIEWER`).; Logs every high-privilege leadership record export (`accountability.pull_requests`).
- **Cons:** Requires active `INTEGRITY_REVIEWER` review queue turnaround.
- **Who Can:** Supervisors (`DEPT_HEAD+`, `DM`, `STATE_*`, `NATIONAL_*`) propose notices & log pulls; target officer replies; `INTEGRITY_REVIEWER` & `SUPER_ADMIN` adjudicate.
- **Who Cannot:** Junior officers cannot dismiss their own show-cause notices.
- **UI Walkthrough:** Inside `#accountability` -> Issue Notice (Target + Evidence Links) -> Target submits Defense Reply -> Integrity Reviewer rules Uphold/Drop -> Inspect Pull Audit Log.
- **Connectivity:** Feeds verified upheld sanctions or Commendations straight into Official Career Vault (`#vault`).


### Feature #99: Official Career Hash Vault, Financial Disclosures & Right-of-Reply (`#vault`)
- **Module:** `vault` | **UI:** `/console/#vault`
- **In Simple Words:** Imagine an officer’s complete 30-year service book stored like a tamper-proof blockchain diary (`vault.record_items`)! Every verified Commendation (like Citizen "Thank You" awards), Upheld Disciplinary Penalty, Annual Asset/Financial Statement (`vault.financial_disclosures` stamped `CA_VERIFIED` or `CAG_FLAGGED`), and Officer Right-of-Reply defense statement stays linked by sequential cryptographic hashes under their permanent Officer ID (`OID`). Every single person who opens a sealed file leaves a footprint inside `vault.access_log`!
- **Purpose:** Preserves institutional memory across state/district transfers so both stars and repeat offenders are known fairly.
- **Pros:** Hash-chained per-officer timeline prevents post-facto wiping of disciplinary history.; Includes permanent Officer Right-of-Reply beside every adverse entry.
- **Cons:** Sensitive disclosures cannot be downloaded by anonymous visitors (`access_log` audited cleanly).
- **Who Can:** Senior Leaders (`STATE_*`, `NATIONAL_*`), `INTEGRITY_REVIEWER`, `WHISTLE_REVIEWER`, `LOKAYUKTA_OFFICER`, `CAG_AUDITOR`, `SUPER_ADMIN` write/audit; officers read own record & reply.
- **Who Cannot:** Transferred officers cannot erase prior district adverse remarks.
- **UI Walkthrough:** Open `/console/#vault` -> search Official by OID / Name -> inspect Career Timeline Hash Verification -> examine Financial Disclosures -> Post Official Reply or Verified Record.
- **Connectivity:** Mirrors public summary stats to Citizen `#accountability`; imports external HRMS via `/vault/hr-feed`.


### Feature #100: Citizen Integrity Tip Adjudication Queue & Merkle Posting Transfer Packs (`#vault`)
- **Module:** `vault` | **UI:** `/console/#vault -> Public Tips & Transfers`
- **In Simple Words:** What happens when a citizen submits a tip under `#accountability` ("Official X bought 3 undeclared luxury plots!") OR when an officer gets transferred from Gautam Buddha Nagar to Varanasi? First, `vault.public_tips` queues the citizen tip cleanly for `LOKAYUKTA_OFFICER` / `INTEGRITY_REVIEWER` / `WHISTLE_REVIEWER` triage (separating verified corruption leads from malicious harassment!). Second, Transfer Packaging (`/vault/packages`) exports a signed **Merkle Transfer Bundle** carrying the official’s verified integrity career across state/district boundaries cleanly!
- **Purpose:** Closes both the citizen-intelligence loop and the inter-state posting portability gap.
- **Pros:** Every public tip gets independent verification BEFORE affecting an officer’s career vault.; Merkle package proofs guarantee career records arrive unaltered at the new District/State POD.
- **Cons:** Malicious unverified tips stay isolated in `public_tips` triage without polluting verified scorecards.
- **Who Can:** `INTEGRITY_REVIEWER`, `WHISTLE_REVIEWER`, `LOKAYUKTA_OFFICER`, `STATE_*`, `NATIONAL_*`, `SUPER_ADMIN` triage tips & generate transfer bundles.
- **Who Cannot:** Target accused officials cannot inspect or delete incoming confidential public tips about themselves.
- **UI Walkthrough:** Open `/console/#vault` -> Public Tips Tab -> Review Evidence -> Mark Verified / Rejected -> Generate Signed Merkle Transfer Bundle for Posting Moves.
- **Connectivity:** Links Citizen `#accountability` Tip Form <-> `vault.public_tips` <-> Multi-POD HR Postings (`#officers`).


### Feature #101: Commercial, MSME & Ease-of-Doing-Business Triage Desk (`#business`)
- **Module:** `business` | **UI:** `/console/#business`
- **In Simple Words:** Factory owners and startups cannot wait 6 months when an inspector demands an unclear fire NOC or delays a GeM/MSEFC payment! Inside `/console/#business`—running inside its own isolated PostgreSQL `business` schema—District Industries Centre (DIC), Labour, Fire, and Municipal officers filter cases by category (`GST_TAX`, `FIRE_SAFETY_NOC`, `MSEFC_DELAYED_PAYMENT`, `LAND_ALLOTMENT`), request clarifications (`clarification-prompt`), schedule joint **Physical Site Inspection Dates**, and resolve blockages fast!
- **Purpose:** Speeds up legitimate MSME and commercial problem resolution cleanly outside general neighborhood pothole queues.
- **Pros:** Isolated `business` schema & strict `BUSINESS_TRANSITIONS` state machine prevent illegal status skips.; Inspection dates notify applicant founders clearly on `BIZ-...` receipt tracker.
- **Cons:** Only commercial entities/filings routed through `#business` appear here—individual resident home utilities stay in `#intake`.
- **Who Can:** Line Govt Officers (`OFFICER`, `OFFICE_HEAD`, `DEPT_HEAD`, `DM`, `AUTHORITY_CEO`, `ULB_COMMISSIONER`, `STATE_*`, `NATIONAL_*`, `SUPER_ADMIN`).
- **Who Cannot:** Party Workers, Moderators, Contractors (`403 NP-POL-0001`).
- **UI Walkthrough:** Open `/console/#business` -> Filter by GST / Land / MSEFC / Urgency -> Set Inspection Date or Send Clarification Question -> Transition Status (`IN_REVIEW -> RESOLVED`).
- **Connectivity:** Powers Public `/citizen/#business` Desk, BIZ tracker lookup, and Commercial BI charts.


### Feature #102: BNS 2023 Criminal Complaint & Confidential Intelligence Desk (`#crime`)
- **Module:** `crime` | **UI:** `/console/#crime`
- **In Simple Words:** Reporting a dangerous gang, drug racket, or extortion threat is terrifying compared to reporting a broken streetlamp. Inside `/console/#crime`, specially authorized Police, Vigilance, Magistrate, and Integrity officers triage reports under **Bharatiya Nyaya Sanhita (BNS 2023)** across 3 strict anonymity tiers (`FULL_ANONYMOUS`, `SEMI_ANONYMOUS` AES-256-GCM encrypted reporter callback, and `WITNESS_PROTECTED`), log formal Station/FIR references (`NP-CRIME-` safe checks), and coordinate urgent intervention safely!
- **Purpose:** Handles criminal & extortion intelligence with strict identity compartmentalization and statutory privacy.
- **Pros:** Zero overlap with civic `intake` officers who lack criminal triage clearance.; Supports anonymous two-way investigator chat via 43-char crime receipt secrets.
- **Cons:** Does NOT substitute for formal physical police station e-FIR signature where court mandates physical oath unless linked.
- **Who Can:** Authorized Crime/Vigilance Govt Officers, `DM`, `INTEGRITY_REVIEWER`, `WHISTLE_REVIEWER`, `EMERGENCY_OPERATOR`, `SUPER_ADMIN`.
- **Who Cannot:** Routine municipal sanitation clerks, Party Workers, Moderators, Contractors (`403`).
- **UI Walkthrough:** Open `/console/#crime` -> filter Urgency (`LIFE_SAFETY` / `EXTORTION`) & Mode -> send Encrypted Reply or update Dispatch/FIR Reference -> Resolve cleanly.
- **Connectivity:** Mirrors Citizen `/citizen/#crime` Portal (`CRM-...` receipts) + `#emergency` urgent escalation.


### Feature #103: Judiciary, Lok Adalat & Free DLSA Legal Aid Desk (`#judiciary`)
- **Module:** `judiciary` | **UI:** `/console/#judiciary`
- **In Simple Words:** Millions of poor citizens struggle with delayed certified court copies or cannot afford a defense lawyer! Inside `/console/#judiciary`, District Legal Services Authority (DLSA) and Court Facilitation desks manage court registries (`judiciary.courts` — `16+` seeded!), review legal-aid applications submitted from `/citizen/#judiciary`, verify eligibility (SC/ST, women, children, BPL income), assign free panel advocates, and schedule Lok Adalat conciliation dates cleanly.
- **Purpose:** Connects underprivileged citizens swiftly to constitutional free legal aid (`Article 39A`) and Lok Adalat case relief.
- **Pros:** Separates administrative/court-facilitation delays cleanly from judicial merits (preserving judicial independence).; Pre-seeded District/High Court registries speed up selection.
- **Cons:** Cannot alter judicial orders—tracks strictly administrative legal-aid & certified-copy service requests.
- **Who Can:** Authorized DLSA/Judicial Facilitation Govt Officers, `DM`, `STATE_*`, `NATIONAL_*`, `SUPER_ADMIN`.
- **Who Cannot:** Unauthorized municipal/party roles (`403 NP-POL-0001`).
- **UI Walkthrough:** Open `/console/#judiciary` -> browse Court Directory -> triage Legal Aid / Copy Requests -> Assign Panel Advocate / Schedule Lok Adalat Date -> Close cleanly.
- **Connectivity:** Links Citizen `#judiciary` Dashboard -> DLSA Registry -> `#analytics`.


### Feature #104: Public Works Contract Ledger, Progress Milestones & eGramSwaraj/GeM Sync (`#works`)
- **Module:** `works` | **UI:** `/console/#works`
- **In Simple Words:** Whenever taxpayers pay ₹50 Lakh to pave a village road, shouldn’t both engineers AND residents see the contract amount, Contractor name, Defect Liability Period (`DLP` end date), Stage Milestones, AND official inspection logs? Inside `/console/#works`, Engineers create projects (`works.contracts`), log milestone completions (`works.milestones`), log officer site inspections (`works.inspections`), link broken-road citizen complaints to open contractors, and trigger **Portal Sync** (`sync-portals`) fetching eGramSwaraj, PMGSY, GeM, and PWD tender updates cleanly!
- **Purpose:** Unifies infrastructure procurement, Defect Liability warranty enforcement, and multi-portal expenditure visibility.
- **Pros:** Tracks Defect Liability Period (`DLP`) so contractors fix early cracks free instead of municipalities re-paying twice.; Stores immutable sync run history (`works.portal_sync_runs`).
- **Cons:** Real-time GeM/eGramSwaraj sync depends on remote agency gateway credentials configured inside `#sources`.
- **Who Can:** Engineers & Govt Officers (`OFFICER+`, `PANCHAYAT_SECRETARY`, `ULB_COMMISSIONER`, `DM`, `AUTHORITY_CEO`, `STATE_*`, `NATIONAL_*`, `SUPER_ADMIN`) manage works.
- **Who Cannot:** Contractors cannot mark their own milestones "Verified Paid" (`403`).
- **UI Walkthrough:** Open `/console/#works` -> Create Contract (Contractor + Tender Amount + Road/Drain GPS + DLP Expiry) -> Add Milestone -> Record Inspection -> Click "Sync Portals".
- **Connectivity:** Feeds Public `/citizen/#works`, `#ground` Reality Audit tasks, and BI "Worst Works" Leaderboard.


### Feature #105: Dual-Control Contractor Penalties & Debarment Blacklist Gate (`#works`)
- **Module:** `works` | **UI:** `/console/#works -> Sanctions & Debarments`
- **In Simple Words:** Suppose a dishonest engineer tries to blackmail an honest contractor by threatening "Pay me a bribe or I’ll press Ban Contractor right now!" Nagrik Pulse stops that cold with **Two-Person Dual Control**: Officer A can PROPOSE a monetary penalty (`works.penalties`) or temporary/long blacklist (`works.debarments`), with written engineering defects—but the ban does NOT go live until a DIFFERENT senior Officer B verifies evidence and clicks **Approve Sanction** (`NP-WKS-` guards self-approval)! Plus Worker Job #19 automatically restores contractors cleanly once a temporary ban expires.
- **Purpose:** Prevents both corrupt extortion of honest builders AND silent under-the-table excuses for dangerous builders.
- **Pros:** Mandatory Dual-Control separation protects honest contractors against malicious lone-officer threats.; Published bans block the contractor visibly on Public `/citizen/#works` across districts.
- **Cons:** Requires two independent authorized signers (`DEPT_HEAD` / `DM` / `STATE_*` / `SUPER_ADMIN`) to activate a debarment.
- **Who Can:** Govt heads (`OFFICE_HEAD`, `DEPT_HEAD`, `DM`, `STATE_*`, `SUPER_ADMIN`) propose; DIFFERENT senior approver activates; `sweepExpiredDebarments` restores.
- **Who Cannot:** Single person (`NP-SOC-` / SoD check blocks self-approval) or `CONTRACTOR` role (`403`).
- **UI Walkthrough:** Inside `#works` -> pick Faulty Contract -> Propose Penalty / Debarment (Start Date + End Date + Defect Proof) -> Second Approver logs in -> Verify & Activate Ban.
- **Connectivity:** Links `works.debarments` <-> Worker #19 (`sweepExpiredDebarments`) <-> Public `#works` Debarred Register.


### Feature #106: Mandatory-GPS Ground Reality Audit Console & Gram Sabha Social Audits (`#ground`)
- **Module:** `audit_ground` | **UI:** `/console/#ground`
- **In Simple Words:** If contractors claim a ₹20 Lakh rural check-dam was built in Sector 12, how can officials verify it without sending expensive helicopter teams everywhere? Inside `/console/#ground`, Integrity & District teams publish **Physical Verification Tasks** (`audit_ground.tasks`) AND schedule formal **Gram Sabha Social Audits** (`audit_ground.social_audits`)! Residents and Village Auditors walk directly to the dam—enforced by strict distance geofencing—upload live GPS photos, and Nagrik Pulse automatically calculates a weighted **Reality Score %** (flagging fakes below threshold in red as `RED_FLAG`, e.g., `24.5%`!).
- **Purpose:** Detects non-existent "ghost assets" and substandard rural/urban scheme works using crowdsourced physical proof.
- **Pros:** Blocks couch-potato fake ratings cleanly via distance geofence checks and citizen cryptographic nullifiers.; Integrates citizen Reality Audits directly with formal statutory Gram Sabha Social Audit Findings.
- **Cons:** Rural blind-spot villages with zero smartphones rely on Village Auditors (`NAGRIK_MITRA`) uploading field packs.
- **Who Can:** All staff view ground audits; `INTEGRITY_REVIEWER`, `COUNCIL_MEMBER`, `OBSERVER`, `DM`, `PANCHAYAT_SECRETARY`, `SUPER_ADMIN` create tasks & finalize Social Audit findings.
- **Who Cannot:** Contractors cannot submit votes or delete unfavorable ground audit photos (`403`).
- **UI Walkthrough:** Open `/console/#ground` -> create Physical Audit Task linked to Work ID & GPS Pin -> review Incoming Citizen Evidence -> trigger `RED_FLAG` -> schedule Gram Sabha Social Audit.
- **Connectivity:** Reads `works.contracts` <-> Citizen `#ground` tab <-> feeds `#works` Sanctions & `#accountability`.


### Feature #107: Integrity Bot-Brigade Quarantine & Harassment Appeal Judge (`#integrity`)
- **Module:** `integrity` | **UI:** `/console/#integrity`
- **In Simple Words:** Imagine 30 fake spam bots suddenly filing 500 identical malicious complaints at 2:00 AM to frame an honest municipal doctor (`integrity.clusters`)! Inside `/console/#integrity`, Integrity Reviewers spot coordinated unnatural bursts (`clusters`), isolate them cleanly inside **Integrity Quarantine** (`integrity.quarantine`) so bot spam doesn’t poison genuine officer KPI metrics, tag verified labels (`integrity.labels`), AND hear real citizens’ **Quarantine Appeals** (`integrity.appeals`) in case an honest mass neighborhood petition got quarantined by mistake!
- **Purpose:** Stops coordinated troll/bot attacks from weaponizing accountability metrics while protecting real grassroots petitions via appeal.
- **Pros:** Protects honest civil servants from algorithmic mobbing without throwing away quarantined records silently.; Full human Appeal process reverses accidental false-positive quarantines cleanly.
- **Cons:** Requires `INTEGRITY_REVIEWER` discipline—ordinary DMs cannot hide inconvenient real complaints unilaterally!
- **Who Can:** Strictly `INTEGRITY_REVIEWER` and `SUPER_ADMIN` quarantine clusters & rule appeals (`#integrity`).
- **Who Cannot:** Officers, Dept Heads, DMs, Party Workers, and Contractors cannot quarantine genuine citizen complaints about themselves (`403`).
- **UI Walkthrough:** Open `/console/#integrity` -> Inspect Detected Cluster Burst -> Move to Quarantine or Mark Genuine -> Review Citizen Quarantine Appeals -> Issue Final Determination.
- **Connectivity:** Filters `accountability.person_metrics` + `intake.grievances` -> audited in `audit.ledger`.


### Feature #108: Whistleblower Anti-Retaliation Watch Cell (`#integrity`)
- **Module:** `integrity` | **UI:** `/console/#integrity -> Anti-Retaliation Watch`
- **In Simple Words:** Suppose an honest junior school clerk or citizen activist exposes a ₹5 Crore scam—and 10 days later their corrupt supervisor suddenly suspends them, transfers them 300km away, or cancels their shop license! Under **Anti-Retaliation Watch** (`integrity.retaliation_reports` & `integrity.adverse_watch`), protected disclosers are placed on an active protection shield: ANY sudden punitive punishment or adverse transfer (`adverse_watch`) automatically triggers an `INTEGRITY_REVIEWER` & `WHISTLE_REVIEWER` escalation halt check!
- **Purpose:** Defends real human whistleblowers and complainants against bureaucratic or administrative revenge.
- **Pros:** Turns whistleblower protection from paper law into an active automated alert inside HR & Inspection workflows.; Access isolated strictly to independent Integrity/Whistle cells.
- **Cons:** Covers adverse orders tracked within the platform and synced HR/enforcement registries.
- **Who Can:** `INTEGRITY_REVIEWER`, `WHISTLE_REVIEWER`, `LOKAYUKTA_OFFICER`, `SUPER_ADMIN` monitor & place watches; targeted disclosers submit retaliation alerts.
- **Who Cannot:** Accused supervisors cannot see or cancel active `adverse_watch` protection tags (`403`).
- **UI Walkthrough:** Inside `/console/#integrity` -> Anti-Retaliation Tab -> enroll Protected Subject ID -> log Adverse Action Watch -> flag Unjustified Transfer/Penalty for Stay Order.
- **Connectivity:** Links `#dropbox` whistleblower cases + `#officers` postings + `consent` legal holds.


### Feature #109: 112 / 108 Live Emergency Dispatch & Isolated Whistleblower Dropbox Cell (`#emergency`, `#dropbox`)
- **Module:** `emergency` | **UI:** `/console/#emergency & /console/#dropbox`
- **In Simple Words:** Two ultra-urgent rooms sit at the top security boundary: (1) Inside `/console/#emergency`, `EMERGENCY_OPERATOR` dispatchers and DMs watch incoming **112 Police / 108 Ambulance / Fire / Disaster SOS pings** arrive with live GPS coordinates (`emergency.events`), assign field response units immediately, and track resolution minutes; and (2) Inside `/console/#dropbox`, ONLY isolated **`WHISTLE_REVIEWER` and `SUPER_ADMIN`** staff hold the keys to decrypt anonymous high-sensitivity tips (`dropbox.reports`) and chat safely back via 43-char encrypted secrets—while regular DMs, Ministers, and Dept Heads are mathematically blocked (`403 NP-POL-0001`)!
- **Purpose:** Guarantees sub-minute emergency crisis coordination alongside leak-proof confidential anti-corruption investigation.
- **Pros:** 112/108 stays fast & exempt from slow clerical triage queues.; AES-256-GCM Dropbox + strict `np_dropbox_rw` DB pool makes internal whistleblower hunts impossible.
- **Cons:** Small dedicated `WHISTLE_REVIEWER` cells require timely duty handovers so critical tips aren’t missed.
- **Who Can:** `EMERGENCY_OPERATOR`, `DM`, `OFFICER+` on `#emergency`; strictly `WHISTLE_REVIEWER` & `SUPER_ADMIN` on `#dropbox`.
- **Who Cannot:** Ordinary Govt Heads, Party Workers, and Contractors are blocked (`403`) from `dropbox` cell decryption.
- **UI Walkthrough:** Emergency: monitor SOS Map/Queue -> Dispatch Ambulance/Police Squad -> Mark Secured. Dropbox: click Decrypted Disclosure -> examine Evidence -> Post Encrypted Reply.
- **Connectivity:** Mirrors Citizen `#emergency` SOS Dialer & Citizen `#dropbox` Encrypted Drop.


# Volume VI: Civic Engagement, Councils, Party, MCC, Federation, AI & Privacy


### Feature #110: Civic Forum Official Q&A, Public Promise Desk & Independent Moderation (`#forum`)
- **Module:** `forum` | **UI:** `/console/#forum`
- **In Simple Words:** When neighborhoods discuss broken drains or school overcrowding on `/citizen/#forum`, three separate duties run inside `/console/#forum`: (1) Government officers answer Formal Questions (`forum.formal_questions`) before `due_at` and record Official Promises (`forum.promises`) with honest due dates; (2) Only independent **`MODERATOR`s** (`PLATFORM` realm)—never angry local clerks!—handle reported hate speech/spam flags (`forum.moderation_cases`); and (3) Worker Jobs #16 & #18 automatically turn overdue questions & broken promises red!
- **Purpose:** Enables respectful public civic Q&A and public promise accountability without allowing officers to censor criticism.
- **Pros:** Clean separation: Officers answer questions cleanly, while independent `MODERATOR`s adjudicate speech takedowns.; Every moderation deletion keeps an appealed record inside `moderation_cases`.
- **Cons:** Officers cannot silently delete critical citizen comments themselves (`403`).
- **Who Can:** Officers/Panchayat/ULB/DM answer Q&A & track promises; `MODERATOR` & `SUPER_ADMIN` adjudicate flagged posts.
- **Who Cannot:** Government engineers cannot moderate away embarrassing questions; Party workers cannot edit official promise states.
- **UI Walkthrough:** Open `/console/#forum` -> Answer Formal Questions -> Update Promise Status (`COMPLETED` + Proof) -> Moderation Tab (for Moderators only: Uphold/Dismiss Flags).
- **Connectivity:** Mirrors Citizen `#forum` + connects Worker #16 (`sweepQuestionDeadlines`) & #18 (`sweepOverduePromises`).


### Feature #111: Jan Sunwai Public Hearing Slot Scheduler & Anti-Clash Guard (`#pub`)
- **Module:** `forum` | **UI:** `/console/#pub & /console/#forum -> Jan Sunwai`
- **In Simple Words:** Every Tuesday morning, a District Magistrate holds **Jan Sunwai** (Public Hearing) where residents present urgent documents face-to-face! Inside `/console/#pub`, officers review Citizen Hearing Requests (`forum.hearing_requests`), click **Approve & Assign Slot** (setting Date, Venue, Start Time, End Time), OR reschedule/decline cleanly with a mandatory reason! If an officer accidentally tries booking 11:00–11:15 AM twice for the same presiding chair, the server stops the collision with **`NP-JAN-0002`** ("Slot Already Booked")—protecting citizens from wasted travel!
- **Purpose:** Turns chaotic walk-in hearing crowds into predictable, clash-free scheduled public hearings with attendance records.
- **Pros:** Exact overlap exclusion prevents two citizens being scheduled onto the identical magistrate slot (`NP-JAN-0002`).; Complete reschedule/decline history (`NP-JAN-0001` valid transitions) builds public trust.
- **Cons:** Strict IST (`+05:30`) slot boundaries prevent overlapping emergency drop-ins unless a separate walk-in slot window is carved out.
- **Who Can:** Authorized Hearing Staff (`OFFICE_HEAD`, `DEPT_HEAD`, `DM`, `ULB_COMMISSIONER`, `AUTHORITY_CEO`, `STATE_*`, `SUPER_ADMIN`).
- **Who Cannot:** Unauthorized clerks or Party Workers cannot approve official Collectorate Jan Sunwai slots.
- **UI Walkthrough:** Open `/console/#pub` -> review Incoming Hearing Requests -> pick Venue & Free Time Slot -> Click Approve -> record Hearing Attendance & Minutes.
- **Connectivity:** Powers Citizen `/citizen/#polls` Jan Sunwai Request card + `pub.action_records` You Said We Did stories.


### Feature #112: Geo-Locked Opinion Polls Neutrality Review & Result Threshold Guard (`#polls`)
- **Module:** `poll` | **UI:** `/console/#polls`
- **In Simple Words:** Suppose an agency wants to ask citizens "Should we build a Park or Parking Lot?"—but tries phrasing it unfairly as "Don’t you agree only fools oppose our giant concrete parking mall?" Inside `/console/#polls`, before any poll opens to public voting, an independent **`POLL_REVIEWER` or `COUNCIL_MEMBER`** checks neutrality and approves publication (`poll.polls`)! Once live, GPS/location gating ensures Ward 5’s residents vote on Ward 5 issues, `k >= 20` hides tiny counts until 20 people vote, and Worker #20 locks voting sharply at `closes_at`!
- **Purpose:** Prevents manipulative push-polling while guaranteeing verifiable, privacy-safe neighborhood democracy.
- **Pros:** Neutrality review stops taxpayer funds from promoting rigged survey wording.; Cryptographic vote nullifiers guarantee 1 person = 1 vote without storing who picked Option A vs B.
- **Cons:** Below `k=20` participants, percentages display as "Protected (minimum 20 votes required)".
- **Who Can:** Govt/Council proposers draft polls; strictly `POLL_REVIEWER`, `COUNCIL_MEMBER`, `SUPER_ADMIN` review & open polls.
- **Who Cannot:** Govt officers cannot skip neutrality approval (`403 NP-POLL-`); outsiders outside target area cannot vote.
- **UI Walkthrough:** Open `/console/#polls` -> review Draft Questions & Bias Check -> Approve & Publish -> watch Closed Results after `closes_at`.
- **Connectivity:** Powers Citizen `/citizen/#polls` + connects Worker #20 (`sweepExpiredPolls`).


### Feature #113: Civic Oversight Councils — VRF Cryptographic Citizen Lot Draws (`#gov`)
- **Module:** `gov` | **UI:** `/console/#gov -> Councils & VRF Draws`
- **In Simple Words:** If local politicians pick only their best friends onto city oversight boards, will that board ever criticize bad roads? Inside `/console/#gov`, Nagrik Pulse implements modern democratic sortition (**VRF Random Lot Draws**)! Eligible verified volunteers (`gov.vrf_candidates`) enter a verifiable random cryptographic lottery producing a mathematically fair council seat list (`gov.councils` + `gov.members`) with fixed `term_end` dates (auto-sunset by Worker #17)!
- **Purpose:** Breaks cronyism in citizen oversight committees using verifiable cryptographic randomness.
- **Pros:** Publishes verifiable VRF draw proofs so anyone can verify the lottery wasn’t rigged.; Worker Job #17 (`expireInterimCouncils`) rotates seats cleanly at term expiry.
- **Cons:** Random citizen members benefit from built-in `#learn` onboarding to inspect technical reports effectively.
- **Who Can:** `COUNCIL_MEMBER`, `REALM_GOVERNOR`, `SUPER_ADMIN` convene draws & manage charters; `OBSERVER` inspects VRF proofs.
- **Who Cannot:** Government officers under oversight cannot hand-pick their own oversight committee seats (`403`).
- **UI Walkthrough:** Open `/console/#gov` -> Create Oversight Council Charter -> Verify Candidate Pool -> Click "Run VRF Random Draw" -> Publish Drawn Members.
- **Connectivity:** Links `gov.councils` <-> `worker.expireInterimCouncils` <-> `#ground` Social Audits.


### Feature #114: Council Quorum Attendance (`NP-COC-0001`), Cross-Group Majority Votes & Policy Registry (`#gov`)
- **Module:** `gov` | **UI:** `/console/#gov -> Meetings, Votes & Registry`
- **In Simple Words:** Ever heard of a tiny committee passing a huge rule at midnight when only 2 out of 15 members showed up? Nagrik Pulse blocks that cleanly! Inside `/console/#gov`, BEFORE any council vote (`gov.votes`) can be cast in a meeting, the chair MUST record **Meeting Quorum Attendance** (`gov.meeting_attendance`)—trying to vote below minimum quorum immediately returns **`NP-COC-0001`**! Votes even support Cross-Group Balance (Citizen + Independent + Official consensus) AND transparent Vote Corrections (`gov.vote_corrections`), while the **Governance Policy Registry** (`gov.registry_items`) archives every circular and scheme version cleanly.
- **Purpose:** Guarantees legitimate quorum-backed oversight rulings and versioned public policy law.
- **Pros:** Database & API guard `NP-COC-0001` makes secret under-quorum voting technically impossible.; Vote corrections append audited rows rather than erasing prior history.
- **Cons:** Requires timely attendance check-in by Council Members before resolutions can pass.
- **Who Can:** `COUNCIL_MEMBER`, `REALM_GOVERNOR`, `SUPER_ADMIN` hold quorum votes; `DM`/`STATE_*`/`NATIONAL_*`/`GOVERNOR` publish Registry circulars.
- **Who Cannot:** Single members cannot override `NP-COC-0001` missing quorum.
- **UI Walkthrough:** Open `/console/#gov` -> Schedule Meeting -> Mark Member Attendance (verify Quorum Green!) -> Open Resolution Vote -> Track Action Items -> Publish Circular to Governance Registry.
- **Connectivity:** Connects Council rulings -> `#accountability` / `#integrity` appeals -> Public Policy Registry.


### Feature #115: Parliamentary, Assembly & Ward Constituency Geo Overlay (`#geo`)
- **Module:** `geo` | **UI:** `/console/#geo`
- **In Simple Words:** A district collector’s block map doesn’t match an MLA Assembly Constituency or Lok Sabha MP boundary—one Assembly seat might cover 3 urban municipal wards plus 12 rural gram panchayats! `/console/#geo` maintains the dedicated **Electoral Constituency Cross-Walk** (`geo.election_areas`, `geo.area_nodes`, `geo.representatives`) mapping Lok Sabha, Vidhan Sabha, Municipal Wards, and Elected Representatives onto exact administrative `platform.scope_nodes`.
- **Purpose:** Enables MP/MLA constituent issue dashboards and exact constituency election freezes without corrupting administrative blocks.
- **Pros:** Clean many-to-many join (`geo.area_nodes`) lets constituencies span parts of multiple blocks or municipalities accurately.; Powers both Elected Representative escalations (`#party`) and MCC freezes (`#mcc`).
- **Cons:** Must be refreshed after official Delimitation Commission boundary revisions.
- **Who Can:** All staff view `#geo`; `ELECTION_OFFICER`, `ELECTION_APPROVER`, `PLATFORM_OPERATOR`, `REALM_GOVERNOR`, `SUPER_ADMIN` map/update areas.
- **Who Cannot:** Party Workers cannot redraw constituency boundaries themselves.
- **UI Walkthrough:** Open `/console/#geo` -> browse Lok Sabha / Vidhan Sabha / Ward Overlays -> map Administrative Nodes -> verify Elected Representative Directory.
- **Connectivity:** Joins `platform.scope_nodes` <-> `#party` Representative Desk <-> `#mcc` Election Freezes.


### Feature #116: Forensically Watermarked Party Unit Desk, Consent Outreach & Rep Escalations (`#party`)
- **Module:** `party` | **UI:** `/console/#party`
- **In Simple Words:** Suppose an MLA or political unit wants to understand voter problems ("Why are Dadri commuters angry about buses?"). Inside `#party` (only active when the switchable `PARTY` Realm is ON!), `PARTY_UNIT_ADMIN`s manage booth workers (`party.workers`), view **Forensically Watermarked Area Summaries** (with every view & CSV export logged inside `party.access_log`!), request explicit **Citizen Opt-In Consent** before messaging any resident (`party.contact_requests` — zero unsolicited spam!), and allow `ELECTED_REPRESENTATIVE`s to file trackable constituent Escalations cleanly (`party.rep_actions`).
- **Purpose:** Allows democratic constituent outreach while enforcing zero-spam citizen consent and forensic leak deterrence.
- **Pros:** Every view and CSV export carries unique actor watermarks inside `party.access_log`.; Zero access to citizens’ private grievance names/phones unless citizens click Accept Opt-In inside My Portal (`#myportal`).
- **Cons:** Unavailable across jurisdictions where `REALM_GOVERNOR` quorum turns the switchable `PARTY` realm OFF.
- **Who Can:** `PARTY_WORKER`, `PARTY_UNIT_ADMIN`, `ELECTED_REPRESENTATIVE`, `SUPER_ADMIN`.
- **Who Cannot:** Government line clerks cannot access internal party unit rosters; party workers NEVER see sealed citizen phone numbers (`403`).
- **UI Walkthrough:** Open `/console/#party` -> Manage Workers -> View Watermarked Trends -> Send Consent Request (`contact-requests`) -> MLA/MP Escalation Tab.
- **Connectivity:** Links `#geo` -> Citizen `#myportal` ContactConsentBox -> `case` escalations -> `party.access_log`.


### Feature #117: Signed Election Model Code of Conduct (MCC) Bundle Freeze (`#mcc`)
- **Module:** `mcc` | **UI:** `/console/#mcc`
- **In Simple Words:** The moment the Election Commission announces an election date in Uttar Pradesh, the **Model Code of Conduct (MCC)** strictly bans launching shiny new discretionary grants or self-promotional politician announcements! Inside `/console/#mcc`, `ELECTION_OFFICER`s upload an Ed25519-signed MCC Freeze Bundle (`mcc.bundles`) covering active constituency IDs (`geo.election_areas`). Instantly, matching discretionary schemes, ad posts, or new giveaways are caught cleanly inside `mcc.held_items`—and ONLY `ELECTION_APPROVER` can clear legal exemptions after Election Commission permission!
- **Purpose:** Automates strict electoral neutrality across government portals during general, assembly, and municipal elections.
- **Pros:** Cryptographic signature verification (`mcc.signer_keys`) ensures fake election freezes cannot be triggered maliciously.; Does NOT block essential emergency relief, repairs, or citizen grievances (`EMERGENCY` & `INTAKE` stay running!).
- **Cons:** Requires exact constituency boundary mapping in `#geo` for surgical accuracy.
- **Who Can:** `ELECTION_OFFICER` drafts/loads bundles; strictly `ELECTION_APPROVER` & `SUPER_ADMIN` activate freezes and release `mcc.held_items`.
- **Who Cannot:** Even Chief Ministers, District Magistrates, Party Workers, or Dept Heads cannot unfreeze `mcc.held_items` during MCC (`403`).
- **UI Walkthrough:** Open `/console/#mcc` -> Upload / Sign MCC Bundle with Active Constituency List -> Monitor Automatic `mcc.held_items` -> Grant Official ECI Clearance Release.
- **Connectivity:** Links `#geo` election boundaries <-> `works` / `pub` discretionary items <-> `ELECTION_AUTHORITY` permanent realm.


### Feature #118: Multi-POD Privacy Aggregator (`k >= 20`, Laplace Noise) & State/National Hub Collect (`#federation`)
- **Module:** `hub` | **UI:** `/console/#federation -> Aggregator & Hub`
- **In Simple Words:** Imagine the Prime Minister or Chief Minister wants to compare water-complaint resolution times across 700 districts WITHOUT copying millions of citizens’ home addresses into one risky mega-database! Nagrik Pulse separates **Aggregation (`agg`)** and **Hub Collection (`hub`)**: local district PODs group statistics into 15-minute buckets (`agg.batches`), automatically hide tiny groups under **k = 20 citizens**, sprinkle subtle mathematical privacy noise, sign Merkle roots, and let higher-tier State/National PODs click **"Collect Data from Child Pods"** (`POST /api/v1/hub/collect`) or log formal audited Drilldown Requests (`hub.drilldown_requests`)!
- **Purpose:** Delivers fast state & national executive situational awareness while upholding strict mathematical citizen privacy.
- **Pros:** Zero personal citizen strings leave child PODs inside aggregate feeds.; Audited Cross-Pod Drilldowns record exactly WHY an upper authority inspected a child cluster.
- **Cons:** Sparse tiny villages remain masked in aggregate cells until total volume passes `k=20`.
- **Who Can:** `PLATFORM_OPERATOR`, `DM`, `STATE_*`, `NATIONAL_*`, `CAG_AUDITOR`, `LOKAYUKTA_OFFICER`, `REALM_GOVERNOR`, `SUPER_ADMIN`.
- **Who Cannot:** City/Ward clerks and Citizens cannot inspect cross-pod Hub drilldowns (`403`).
- **UI Walkthrough:** Open `/console/#federation` -> Trigger/Inspect 15m `agg` Batch -> View Registered Child PODs (`hub.pod_roster`) -> Click "Collect Child Pod Data" -> Submit Audited Drilldown.
- **Connectivity:** Connects Worker #12 (`rollupAggregates`) -> `hub.batches` -> Executive BI Analytics.


### Feature #119: M3 Sovereign Mover Envelope Relay & Dual-Control Dead-Letter Queue (`#federation`)
- **Module:** `mover` | **UI:** `/console/#federation -> Sovereign Mover & DLQ`
- **In Simple Words:** When a citizen living in Noida accidentally files a complaint about Lucknow Airport, the Noida POD seals the dossier in an encrypted M2–M10 envelope (`mover.outbound`) and transmits it via Saga state machine (`mover.sagas`) to the destination POD (`mover.inbound`). If the receiving server is temporarily offline or fails checksum verification, the envelope lands safely in the **Dead-Letter Queue (`mover.dead_letters`)**. To prevent corrupt packet tampering or replay attacks, replaying a failed dead-letter packet requires **Dual-Control Approval** from two independent operators!
- **Purpose:** Guarantees atomic cross-jurisdiction case portability across independent databases without packet loss or unauthorized replays.
- **Pros:** Encrypted envelope payloads prevent network eavesdroppers reading sensitive transferred cases.; Two-person Dual-Control DLQ replay defeats malicious packet injection.
- **Cons:** Dead-lettered transfers remain paused in DLQ until a second authorized operator approves retry (`NP-MOV-`).
- **Who Can:** `PLATFORM_OPERATOR`, `DM` (local transfers), `STATE_*`, `NATIONAL_*`, `SUPER_ADMIN` monitor; Dual-Control operators approve DLQ replays.
- **Who Cannot:** Single operators cannot self-approve Dead-Letter Queue replays (`NP-MOV-` / SoD guard).
- **UI Walkthrough:** Open `/console/#federation` -> Mover Tab -> track Outbound/Inbound Saga status -> inspect Failed Envelopes in DLQ -> Propose Retry -> Second Operator clicks Approve Replay.
- **Connectivity:** Connects `"case".transfers` + Worker #13 (`deliverOutboundMovements`) across peer PODs.


### Feature #120: Sovereign BYO Local SLM / vLLM / Faster-Whisper AI Gateway & Canary Matrix (`#ai`)
- **Module:** `ai` | **UI:** `/console/#ai`
- **In Simple Words:** Imagine plugging an offline AI brain right inside your District Data Center so citizen voices are transcribed and summarized WITHOUT sending a single word to foreign cloud servers! Inside `/console/#ai`, `SUPER_ADMIN` can click **Add Local SLM / LLM / Voice Server** (`/ai/providers/local` — Ollama Llama-3.2, vLLM Qwen-2.5, Local Whisper ASR), test live reachability with **Probe (`/probe`)**, configure **Workload Routing Matrix** (picking Primary + Fallback AI + Canary % per task: Triage, Translation, Voice ASR, Summary), watch anonymized token & latency telemetry (`ai.invocations` — raw prompt text NEVER saved!), OR flip the AI Kill Switch immediately!
- **Purpose:** Enables AI productivity (voice triage, Hindi-English summaries, classification) under 100% sovereign air-gapped data privacy.
- **Pros:** Automatic PII Scrubber runs BEFORE every single AI request.; Zero prompt-text retention inside `ai.invocations`; Canary % & Circuit-Breaker fallback prevent single-model outages.
- **Cons:** Self-hosted Ollama / vLLM / Whisper inference requires reachable local CPU/GPU host (`docker host.docker.internal` or cluster endpoint).
- **Who Can:** Staff invoke scrubbed AI tools & view telemetry; strictly `SUPER_ADMIN` registers providers, runs live probes & edits workload matrices.
- **Who Cannot:** Citizens, clerks, and party workers cannot alter AI providers or view unredacted PII inside AI prompts (`403`).
- **UI Walkthrough:** Open `/console/#ai` -> Click Register Local Ollama/vLLM/Whisper -> Click Probe Connection -> Map Task Matrix (Primary + Fallback + Canary %) -> Test Safe Prompt Invoker.
- **Connectivity:** Powers VoiceAssistant (`/citizen/`), Intake auto-suggest, Summarization, Intel clustering, and Engine 5 scans.


### Feature #121: Omnichannel Bot/IVR Sessions & Multi-Language Voice Gateway (`#channel`)
- **Module:** `channel` | **UI:** `/console/#channel`
- **In Simple Words:** Not every villager owns a big-screen laptop! Many residents complain by dialing an IVR phone helpline, sending a WhatsApp voice note, or messaging an SMS bot. `/console/#channel` tracks those conversational sessions (`channel.sessions`, `channel.messages`) cleanly across SMS, Voice IVR, WhatsApp, and Web Voice—converting spoken Hindi/English sessions seamlessly into formal tracked `intake.grievances` tickets and pushing status replies back over the same channel!
- **Purpose:** Meets underserved, elderly, and mobile-only citizens on phone & messaging channels without breaking unified case tracking.
- **Pros:** Associates multi-turn voice/bot chats to a single verifiable 43-char receipt or mobile OTP identity.; Logs channel-specific delivery receipts safely cleanly.
- **Cons:** Production WhatsApp/SMS/Telephony SIP trunks require provider keys in deployment environment variables.
- **Who Can:** Operational officers, `ASSISTED_AGENT`, `NAGRIK_MITRA`, `PLATFORM_OPERATOR`, `DM`, `SUPER_ADMIN` monitor channel flows.
- **Who Cannot:** Party Workers, Contractors, Unauthorized clerks (`403`).
- **UI Walkthrough:** Open `/console/#channel` -> filter Sessions by Channel (`VOICE_ASR` / `WHATSAPP` / `SMS` / `IVR`) -> inspect PII-scrubbed Transcript Turns -> jump directly to linked Case ID.
- **Connectivity:** Links `ai.voice_sessions` + External Messaging Providers -> `intake.grievances` -> `notify` responses.


### Feature #122: Predictive Anomaly Intelligence & Hot-Spot Issue Clustering (`#intel`)
- **Module:** `intel` | **UI:** `/console/#intel`
- **In Simple Words:** Suppose 18 different neighborhoods quietly file small complaints mentioning "weird green tap water + stomach ache" over 48 hours—before any single engineer notices a contaminated main pipeline! `/console/#intel` runs clustering & forecasting algorithms (`intel.clusters`, `intel.predictions`) detecting sudden regional spikes, predicting upcoming SLA overload departments before queues collapse, and warning District Magistrates & Health Officers early!
- **Purpose:** Turns reactive ticket-by-ticket firefighting into early outbreak and systemic breakdown detection.
- **Pros:** PII-free pattern mining flags emerging water/power/epidemic clusters days earlier.; Feeds resource planning across `#officers` & `#crisis`.
- **Cons:** Predictions remain advisory decision-support signals requiring field inspection confirmation.
- **Who Can:** `OFFICE_HEAD+`, `DM`, `STATE_*`, `NATIONAL_*`, `OBSERVER`, `PLATFORM_OPERATOR`, `SUPER_ADMIN`.
- **Who Cannot:** Contractors, Party Workers, Citizens (`403`).
- **UI Walkthrough:** Open `/console/#intel` -> Run Cluster Detection / SLA Forecast -> review Top Spiking Problem Clusters -> click through to Area Nodes & Emergency Prep.
- **Connectivity:** Reads aggregated trends from `intake`, `works`, `emergency`, `ai` -> warns `#officers` & `#crisis`.


### Feature #123: External Sources Connector Registry, Delta Syncs & Dead-Letter Queue (`#sources`)
- **Module:** `integ` | **UI:** `/console/#sources`
- **In Simple Words:** Government runs dozens of existing software tools: India Post PIN directories, e-Courts schedules, GeM / eGramSwaraj portals, CPGRAMS, and SMS gateways (`integ.sources`). Inside `/console/#sources`, Platform Operators configure per-connector switches (`integ.connector_settings`), trigger **Delta-Only Incremental Syncs** (`/integrations/run` — fetching only changed items since the last checkpoint to save bandwidth!), inspect historical `integ.runs`, and retry stalled external payloads inside `integ.dead_letters` cleanly!
- **Purpose:** Manages reliable, observable external system integrations under strict kill-switch and delta-checkpoint control.
- **Pros:** Every external sync step logs timestamps, counts, and error codes (`integ.runs`).; Kill Switches (`#kill`) can isolate one noisy third-party connector instantly without touching core civic services.
- **Cons:** Requires valid external API tokens/certificates configured per agency connector.
- **Who Can:** Operational/Leadership staff view status; `PLATFORM_OPERATOR` and `SUPER_ADMIN` configure connectors, trigger delta runs & retry DLQ.
- **Who Cannot:** Clerks, Citizens, Party Workers, Contractors cannot inspect API secrets or alter connector destinations (`403`).
- **UI Walkthrough:** Open `/console/#sources` -> inspect External Connectors Health List -> toggle/edit Connector Endpoint Settings -> click "Run Delta Sync" -> inspect Logs / Retry Failed.
- **Connectivity:** Powers `works.portal_sync_runs`, PIN API fallback, `bridge` webhooks, and `notify` delivery gateways.


### Feature #124: Multi-Channel Notification Delivery Logs & Subscription Alerts (`#notify`)
- **Module:** `notify` | **UI:** `/console/#notify & Notification Bell`
- **In Simple Words:** Whenever a citizen’s case moves to Resolved, or a magistrate receives a Break-Glass JIT alert, Nagrik Pulse dispatches updates cleanly across In-App Bell, Email, SMS, WhatsApp, and Push (`notify.deliveries`) using Engine 3 rules (`notify.templates`, `notify.rules`)! Inside `/console/#notify`, admins track delivery success/failure receipts cleanly without exposing private mobile numbers in logs, while citizens & staff subscribe to ward updates via Notification Bell preferences.
- **Purpose:** Guarantees transparent two-way communication and debuggable alert delivery without privacy leaks.
- **Pros:** Retries transient gateway hiccups automatically cleanly.; PII-safe templates swap IDs at dispatch time cleanly (`{{refCode}}`).
- **Cons:** SMS/WhatsApp external delivery requires active telecom DLT / WhatsApp Business credentials in production.
- **Who Can:** Signed-in staff manage own Notification Bell & view filtered delivery statuses; `PLATFORM_OPERATOR` / `SUPER_ADMIN` administer `#notify` templates & failed dispatches.
- **Who Cannot:** Citizens and unauthorized clerks cannot broadcast mass notifications to entire districts (`403`).
- **UI Walkthrough:** Click Top-Right Notification Bell for instant personal alerts; open `/console/#notify` to inspect Template Catalog, Channel Rules & Delivery Receipt Logs.
- **Connectivity:** Invoked automatically by `intake`, `case`, `appeal`, `forum`, `gov`, `emergency`, and `iam` JIT alerts.


### Feature #125: DPDP Act 2023 Compliance Console — Legal Holds & Dual-Control Crypto-Shredding (`#privacy`)
- **Module:** `consent` | **UI:** `/console/#privacy`
- **In Simple Words:** This is the highest legal privacy shield inside Nagrik Pulse! When a citizen asks for data deletion under India’s **DPDP Act 2023**, `#privacy` shows `DATA_PROTECTION_OFFICER` (`DPO`) the active DSAR Queue (`consent.dsr_requests`) AND any Platform Complaints (`consent.platform_complaints`). Before anything can ever be shredded: (1) Worker Job #23 checks if a Court, Lokayukta, or Enquiry placed a **Preservation Legal Hold** (`consent.legal_orders` — blocking erasure automatically!); and (2) If no Legal Hold exists on an expired `REVIEW_DUE` item, **TWO different authorized officers (`Dual-Control`)** must sign off inside `consent.disposal_approvals` to execute **Crypto-Shredding**—destroying ONLY the row’s private decryption keys so personal details turn into unreadable noise forever while keeping empty tamper-evident hashes intact!
- **Purpose:** Satisfies strict DPDP Act 2023 citizen erasure & portability rights without destroying court-held evidence or breaking audit chains.
- **Pros:** Two-person Dual-Control (`NP-SOC-`) guarantees no single DPO can wipe evidence alone.; Court Preservation Legal Holds automatically block `REVIEW_DUE` disposal across whole districts/cases.
- **Cons:** Crypto-shredding is 100% irreversible by design once approved by two independent officers.
- **Who Can:** Strictly `DATA_PROTECTION_OFFICER` and `SUPER_ADMIN` review DSARs, place Legal Holds, and execute Dual-Control Crypto-Shredding.
- **Who Cannot:** District Magistrates, Dept Heads, Party Workers, and Operators cannot lift court Legal Holds or shred citizen files unilaterally (`403`).
- **UI Walkthrough:** Open `/console/#privacy` -> Triage Open DSAR Exports/Erasures -> Place Preservation Legal Hold on Target ID -> Inspect `REVIEW_DUE` Retention Items -> Two DPOs/Admins Sign Disposal -> Resolve Platform Complaints.
- **Connectivity:** Links Citizen `#privacy` -> Worker #23 (`sweepDueRetentionItems`) -> `KeyRing` crypto-shredding -> `audit.ledger`.


### Feature #126: Disaster & Emergency Crisis Activation Console (`#crisis`)
- **Module:** `crisis` | **UI:** `/console/#crisis`
- **In Simple Words:** When a severe cyclone, flood, bridge collapse, or lethal heatwave strikes 3 neighboring districts at once, normal bureaucratic file rules slow rescue down! Inside `/console/#crisis`, District Magistrates, State/National Leaders, and Super Admins activate a formal time-bounded **Crisis Mode** (`crisis.activations`) across selected Geo Nodes—displaying an urgent alert banner, tracking inter-district **Emergency Relief Resource Transfers** (water tankers, relief tents, generators, medical teams inside `crisis.resource_transfers`), and guaranteeing automatic shutdown when `active_until` arrives via Worker #21!
- **Purpose:** Enables rapid cross-district disaster resource coordination under strict time boundaries and full post-disaster auditability.
- **Pros:** Coordinates neighboring districts’ emergency supplies transparently.; Worker #21 (`sweepExpiredCrises`) ensures temporary emergency powers expire strictly on schedule.
- **Cons:** Must be renewed explicitly by senior authorities if natural disasters continue past initial expiry timestamp.
- **Who Can:** `DM`, `EMERGENCY_OPERATOR`, `STATE_LEADERSHIP`, `NATIONAL_LEADERSHIP`, `REALM_GOVERNOR`, `SUPER_ADMIN`.
- **Who Cannot:** Junior clerks, Contractors, Party Workers cannot trigger emergency Disaster Crisis Activations (`403`).
- **UI Walkthrough:** Open `/console/#crisis` -> Click Activate Crisis Mode -> Pick Disaster Type, Affected Nodes & Expiry -> Log Relief Resource Transfers -> End Early or monitor Worker Expiry.
- **Connectivity:** Links `#emergency` dispatch + `#intel` disaster clustering + Worker #21 (`sweepExpiredCrises`).


### Feature #127: Interactive Bilingual Role Academy & Certification Quizzes (`#learn`)
- **Module:** `learn` | **UI:** `/console/#learn`
- **In Simple Words:** With 35 distinct roles and 168+ capabilities, how does a brand-new Panchayat Secretary, DM, or Council Citizen Member learn their exact legal rules without attending a 2-week workshop in Delhi? Inside `/console/#learn`, Nagrik Pulse serves interactive **Bilingual English + Hindi Learning Modules & Short Certification Quizzes** (`learn.courses`, `learn.completions`) tailored precisely to the logged-in user’s role—tracking training completions cleanly inside HR!
- **Purpose:** Accelerates staff onboarding and reduces human mistakes around SLA rules, DPDP privacy, geofences, and ethical safeguards.
- **Pros:** Bilingual Hindi & English interactive lessons tailored per role.; Tracks verified completion badges cleanly inside HR & Council readiness checks.
- **Cons:** Recommended refresher updates whenever Governors pass major workflow changes.
- **Who Can:** Every signed-in staff user & citizen volunteer Council Member (`learn.courses` accessible console-wide); Admins publish new courses.
- **Who Cannot:** Staff cannot mark other employees’ mandatory quizzes passed without completing them.
- **UI Walkthrough:** Open `/console/#learn` -> pick Role Course Card (EN / HI toggle) -> Read Lesson Guidelines -> Pass Quick Quiz -> Earn Verified Completion Stamp.
- **Connectivity:** Supports `#officers` onboarding & `#gov` newly VRF-drawn Civic Council Members.


# Volume VII: All 40 Backend Modules & 84 Capability Features


## Module `platform` — Platform registry
- **Realm:** GOVERNANCE | **Invariant:** true | **Requires:** None (Root / Standalone)

- **Capability #1 `platform.scope` (Jurisdiction tree):** Actions: [view, create, update, delete]; Audited: [create, update, delete].

- **Capability #2 `platform.modules` (Modules and settings):** Actions: [view, update]; Audited: [update].

- **Capability #3 `platform.mdm` (Master data management):** Actions: [view, create, update, approve]; Audited: [create, update, approve].

- **Capability #4 `platform.workflows` (Central workflow engine):** Actions: [view, create, update, approve]; Audited: [create, update, approve].

- **Capability #5 `platform.forms` (Configurable form builder):** Actions: [view, create, update, approve]; Audited: [create, update, approve].

- **Capability #6 `platform.change_requests` (Change requests):** Actions: [view, create, approve]; Audited: [create, approve].

- **Capability #7 `platform.kill_switch` (Emergency stop):** Actions: [view, special]; Audited: [special].


## Module `iam` — Staff identity
- **Realm:** GOVERNANCE | **Invariant:** true | **Requires:** platform

- **Capability #8 `iam.users` (Staff accounts):** Actions: [view, create, update]; Audited: [create, update].

- **Capability #9 `iam.jit` (JIT emergency access & approval register):** Actions: [view, create, approve, update]; Audited: [create, approve, update].


## Module `audit` — Audit ledger
- **Realm:** GOVERNANCE | **Invariant:** true | **Requires:** None (Root / Standalone)

- **Capability #10 `audit.ledger` (Audit log):** Actions: [view, special]; Audited: [view, special].


## Module `registry` — Office & service registry
- **Realm:** GOVERNMENT | **Invariant:** false | **Requires:** platform, iam

- **Capability #11 `registry.offices` (Offices):** Actions: [view, create, update, delete]; Audited: [create, update, delete].

- **Capability #12 `registry.posts` (Posts & post holders):** Actions: [view, create, update, delete]; Audited: [create, update, delete].

- **Capability #13 `registry.services` (Notified services & timelines):** Actions: [view, create, update, delete]; Audited: [create, update, delete].

- **Capability #14 `registry.vacancies` (Sanctioned strength & vacancy announcements):** Actions: [view, create, update, delete, approve, export]; Audited: [create, update, delete, approve, export].


## Module `org` — Organization directory
- **Realm:** GOVERNMENT | **Invariant:** false | **Requires:** platform, iam

- **Capability #15 `org.directory` (Departments, authorities & service providers):** Actions: [view, create, update, delete]; Audited: [create, update, delete].


## Module `citizen` — Citizen identity
- **Realm:** GOVERNMENT | **Invariant:** false | **Requires:** platform

- **Capability #16 `citizen.identity` (Mobile OTP sign-in):** Actions: [view]; Audited: [Read-only (No mutation outbox writes)].


## Module `intake` — Grievance intake
- **Realm:** GOVERNMENT | **Invariant:** false | **Requires:** platform, iam, registry, org, citizen

- **Capability #17 `intake.grievances` (Grievances):** Actions: [view, update]; Audited: [update].


## Module `case` — Case engine
- **Realm:** GOVERNMENT | **Invariant:** false | **Requires:** platform, iam, intake

- **Capability #18 `case.assignments` (Assign cases to staff):** Actions: [view, update]; Audited: [update].

- **Capability #19 `case.inbox` (Responder inbox):** Actions: [view]; Audited: [Read-only (No mutation outbox writes)].

- **Capability #20 `case.escalation_ladder` (Escalation ladder):** Actions: [view, create]; Audited: [create].

- **Capability #21 `case.transfers` (Cross-pod / hub case transfers):** Actions: [view, create, update]; Audited: [create, update].

- **Capability #22 `case.partners` (Joint multi-department cases):** Actions: [view, create, update]; Audited: [create, update].

- **Capability #23 `case.workload` (Vacancy & officer caseload panel):** Actions: [view]; Audited: [Read-only (No mutation outbox writes)].


## Module `accountability` — Official accountability & leadership reporting
- **Realm:** GOVERNMENT | **Invariant:** false | **Requires:** platform, iam, org, registry, intake, case

- **Capability #24 `accountability.dashboard` (Leadership dashboard):** Actions: [view]; Audited: [Read-only (No mutation outbox writes)].

- **Capability #25 `accountability.officers` (Officer-level metrics):** Actions: [view]; Audited: [view].

- **Capability #26 `accountability.notices` (Due-process notices):** Actions: [view, create, update, approve]; Audited: [create, update, approve].

- **Capability #27 `accountability.pulls` (Leadership data pulls):** Actions: [view, create]; Audited: [create].


## Module `media` — Evidence and media
- **Realm:** GOVERNMENT | **Invariant:** false | **Requires:** platform, intake

- **Capability #28 `media.evidence` (Photos and documents):** Actions: [view]; Audited: [Read-only (No mutation outbox writes)].


## Module `notify` — Notifications
- **Realm:** GOVERNMENT | **Invariant:** false | **Requires:** platform, intake

- **Capability #29 `notify.deliveries` (Message deliveries):** Actions: [view]; Audited: [Read-only (No mutation outbox writes)].


## Module `consent` — Consent and data rights
- **Realm:** GOVERNANCE | **Invariant:** true | **Requires:** platform

- **Capability #30 `consent.notices` (Privacy notices):** Actions: [view, create]; Audited: [create].

- **Capability #31 `consent.requests` (Data rights requests):** Actions: [view, update]; Audited: [view, update].

- **Capability #32 `consent.platform_complaints` (Complaints about the platform):** Actions: [view, update]; Audited: [update].

- **Capability #33 `consent.compliance` (Legal orders and compliance):** Actions: [view, update]; Audited: [view, update].


## Module `appeal` — Statutory appeals
- **Realm:** GOVERNMENT | **Invariant:** false | **Requires:** platform, registry, intake

- **Capability #34 `appeal.appeals` (Appeals and orders):** Actions: [view, update]; Audited: [update].

- **Capability #35 `appeal.rules` (Appeal rules):** Actions: [view, create]; Audited: [create].


## Module `ai` — AI assistance
- **Realm:** GOVERNANCE | **Invariant:** false | **Requires:** platform

- **Capability #36 `ai.use` (Use AI assistance):** Actions: [view, create]; Audited: [create].

- **Capability #37 `ai.admin` (AI models and bindings):** Actions: [view, create, update]; Audited: [create, update].


## Module `integ` — Data sources
- **Realm:** GOVERNANCE | **Invariant:** false | **Requires:** platform

- **Capability #38 `integ.view` (See connectors and runs):** Actions: [view]; Audited: [Read-only (No mutation outbox writes)].

- **Capability #39 `integ.operate` (Run a connector now):** Actions: [view, create]; Audited: [create].


## Module `agg` — Privacy-preserving aggregator
- **Realm:** GOVERNANCE | **Invariant:** true | **Requires:** platform

- **Capability #40 `agg.metrics` (k=20 suppressed & noised aggregates):** Actions: [view, create, export]; Audited: [create, export].


## Module `mover` — Data Mover & federation
- **Realm:** GOVERNANCE | **Invariant:** true | **Requires:** platform

- **Capability #41 `mover.movements` (Signed inter-tier envelopes & sagas):** Actions: [view, create, special]; Audited: [create, special].

- **Capability #42 `mover.dead_letters` (Dual-control dead-letter replay):** Actions: [view, approve]; Audited: [approve].


## Module `hub` — State and national hub
- **Realm:** GOVERNMENT | **Invariant:** false | **Requires:** platform, org

- **Capability #43 `hub.dashboards` (State, department & ministry dashboards & pod collection):** Actions: [view, create]; Audited: [create].

- **Capability #44 `hub.drilldown` (Logged cross-pod drill-down requests):** Actions: [view, create]; Audited: [create].

- **Capability #45 `hub.ingest` (Pod roster, batch ingest & checkpoint anchors):** Actions: [view, create, approve]; Audited: [create, approve].


## Module `bridge` — Civic bridge & unanswered ledger
- **Realm:** CITIZEN | **Invariant:** true | **Requires:** platform

- **Capability #46 `bridge.channels` (Cited official channels directory):** Actions: [view]; Audited: [Read-only (No mutation outbox writes)].

- **Capability #47 `bridge.packs` (Citizen-carried bridge packs & tracking):** Actions: [view, create, update]; Audited: [create, update].

- **Capability #48 `bridge.unanswered` (Unanswered official channel ledger):** Actions: [view]; Audited: [Read-only (No mutation outbox writes)].


## Module `geo` — Constituency & delimitation overlay
- **Realm:** GOVERNMENT | **Invariant:** false | **Requires:** platform, iam

- **Capability #49 `geo.areas` (Election areas & node overlap map):** Actions: [view]; Audited: [Read-only (No mutation outbox writes)].

- **Capability #50 `geo.representatives` (Elected representatives directory):** Actions: [view]; Audited: [Read-only (No mutation outbox writes)].


## Module `party` — Party realm, Rep Desk & assisted agents
- **Realm:** PARTY | **Invariant:** false | **Requires:** platform, geo, intake

- **Capability #51 `party.units` (Party cadre units & agent rosters):** Actions: [view, create, update]; Audited: [create, update].

- **Capability #52 `party.area_view` (Watermarked area view, verifications & contact requests):** Actions: [view, create]; Audited: [view, create].

- **Capability #53 `party.escalations` (Elected representative escalation desk):** Actions: [view, create]; Audited: [create].


## Module `mcc` — Election Model Code of Conduct overlay
- **Realm:** ELECTION_AUTHORITY | **Invariant:** true | **Requires:** platform

- **Capability #54 `mcc.orders` (Signed election order bundles):** Actions: [view, create, approve, special]; Audited: [create, approve, special].

- **Capability #55 `mcc.held_items` (MCC hold & release queue):** Actions: [view, approve]; Audited: [approve].


## Module `gov` — Civic Oversight Councils
- **Realm:** GOVERNANCE | **Invariant:** true | **Requires:** platform, iam

- **Capability #56 `gov.councils` (Councils, lot draws, meetings & cross-group votes):** Actions: [view, create, update, approve]; Audited: [create, update, approve].

- **Capability #57 `gov.appointments` (Council appointments & civic appeals):** Actions: [view, create, approve]; Audited: [create, approve].

- **Capability #58 `gov.registry` (Governance policies, rules, circulars & schemes registry):** Actions: [view, create, update, approve]; Audited: [create, update, approve].


## Module `forum` — Public forum, Jan Sunwai & ward needs
- **Realm:** CITIZEN | **Invariant:** false | **Requires:** platform, intake, registry

- **Capability #59 `forum.threads` (Public threads, formal questions & promises):** Actions: [view, create, update]; Audited: [create, update].

- **Capability #60 `forum.moderation` (Moderation queue & independent appeals):** Actions: [view, approve, special]; Audited: [approve, special].

- **Capability #61 `forum.hearings` (Jan Sunwai hearings & slot bookings):** Actions: [view, create, update]; Audited: [create, update].


## Module `learn` — Bilingual training & certification
- **Realm:** GOVERNMENT | **Invariant:** false | **Requires:** platform

- **Capability #62 `learn.courses` (Role training modules & quizzes):** Actions: [view, create]; Audited: [create].


## Module `works` — Public works & contractor ledger
- **Realm:** GOVERNMENT | **Invariant:** false | **Requires:** platform, org, intake

- **Capability #63 `works.contracts` (Public works, milestones & DLP defects):** Actions: [view, create, update]; Audited: [create, update].

- **Capability #64 `works.inspections` (Geo-tagged works inspections):** Actions: [view, create]; Audited: [create].

- **Capability #65 `works.sanctions` (Dual-control contractor penalties & debarment):** Actions: [view, create, approve]; Audited: [create, approve].


## Module `audit_ground` — Ground-truthing, social audits & scheme checks
- **Realm:** CITIZEN | **Invariant:** false | **Requires:** platform, works

- **Capability #66 `audit_ground.tasks` (Ground verification tasks & reality scores):** Actions: [view, create]; Audited: [create].

- **Capability #67 `audit_ground.social_audits` (Social audits & village scheme checks):** Actions: [view, create]; Audited: [create].


## Module `integrity` — Integrity, quarantine & anti-retaliation
- **Realm:** PLATFORM | **Invariant:** false | **Requires:** platform, intake

- **Capability #68 `integrity.clusters` (Campaign detectors & quarantine controls):** Actions: [view, create, approve]; Audited: [create, approve].

- **Capability #69 `integrity.labels` (Abuse labels, sanctions & harassment protection):** Actions: [view, create, approve]; Audited: [create, approve].

- **Capability #70 `integrity.retaliation` (Anti-retaliation & adverse-action watch cell):** Actions: [view, create, update]; Audited: [create, update].


## Module `emergency` — Emergency 112/108 fast lane
- **Realm:** GOVERNMENT | **Invariant:** true | **Requires:** platform

- **Capability #71 `emergency.events` (Emergency dispatch monitor & outcomes):** Actions: [view, update]; Audited: [update].


## Module `dropbox` — Whistleblower encrypted dropbox
- **Realm:** PLATFORM | **Invariant:** true | **Requires:** platform

- **Capability #72 `dropbox.reports` (Isolated whistleblower review cell queue):** Actions: [view, update]; Audited: [update].


## Module `files` — Citizen application file tracker
- **Realm:** GOVERNMENT | **Invariant:** false | **Requires:** platform, registry

- **Capability #73 `files.applications` (Tracked applications & desk transit SLA):** Actions: [view, create, update]; Audited: [create, update].


## Module `vault` — Official career vault & HRMS feed
- **Realm:** GOVERNMENT | **Invariant:** false | **Requires:** platform, iam, audit

- **Capability #74 `vault.records` (OID-keyed career records, replies & access logs):** Actions: [view, create, approve]; Audited: [view, create, approve].

- **Capability #75 `vault.transfers` (Signed Merkle transfer packages & HRMS feed):** Actions: [view, create]; Audited: [create].

- **Capability #76 `vault.officers` (Officer lifecycle directory, postings & workload charges):** Actions: [view, create, update, export]; Audited: [create, update, export].


## Module `poll` — Civic polls & neutrality reviews
- **Realm:** CITIZEN | **Invariant:** false | **Requires:** platform, consent

- **Capability #77 `poll.manage` (Polls, neutrality sign-off & k=20 results):** Actions: [view, create, approve]; Audited: [create, approve].


## Module `pub` — Public action records, commendations & snapshots
- **Realm:** GOVERNMENT | **Invariant:** false | **Requires:** platform, mcc, accountability

- **Capability #78 `pub.actions` (You Said We Did entries & public snapshots):** Actions: [view, create]; Audited: [create].


## Module `channel` — Omnichannel IVR / SMS / WhatsApp gateway
- **Realm:** CITIZEN | **Invariant:** false | **Requires:** platform, intake

- **Capability #79 `channel.sessions` (Omnichannel dialogue sessions):** Actions: [view, create]; Audited: [Read-only (No mutation outbox writes)].


## Module `intel` — Advisory NLP categorization & clustering
- **Realm:** GOVERNMENT | **Invariant:** false | **Requires:** platform, intake

- **Capability #80 `intel.insights` (Advisory triage predictions & clusters):** Actions: [view, create]; Audited: [create].


## Module `crisis` — Crisis & disaster response mode
- **Realm:** OPERATIONS | **Invariant:** false | **Requires:** platform, emergency

- **Capability #81 `crisis.mode` (Crisis activation & hierarchical resource relief):** Actions: [view, create, update]; Audited: [create, update].


## Module `business` — Business & MSME Ease-of-Doing-Business desk
- **Realm:** CITIZEN | **Invariant:** false | **Requires:** platform, citizen, registry, org

- **Capability #82 `business.cases` (Business & MSME grievances, clearances & inspections):** Actions: [view, create, update]; Audited: [create, update].


## Module `crime` — BNS 2023 Crime & Suspicious Activity Desk
- **Realm:** OPERATIONS | **Invariant:** false | **Requires:** platform, citizen

- **Capability #83 `crime.reports` (Anonymous / semi-anonymous / named BNS 2023 reports & dispatch):** Actions: [view, create, update]; Audited: [create, update].


## Module `judiciary` — Citizen Judiciary Dashboard & Legal Aid (NALSA / e-Courts)
- **Realm:** CITIZEN | **Invariant:** false | **Requires:** platform, citizen, appeal

- **Capability #84 `judiciary.portal` (Court directory, pendency analytics, Lok Adalat & DLSA legal aid):** Actions: [view, create, update]; Audited: [create, update].


# Appendix D: Ten Real-Life Story Walkthroughs & Class-10 Glossary

### Story 1: How Priya Fixed Her School Lane Water Pipe
Priya (Class 10) opens http://localhost:8081/ -> clicks Detect GPS -> selects Jal Nigam Pipeline Leak (3-day SLA) -> uploads photo (ClamAV scans & scrubs EXIF) -> gets 43-char receipt secret. Dadri Engineer assigns contractor/crew -> uploads Geofenced Closure Proof -> Priya clicks Confirm Closure + sends Commendation -> KPI & BI Analytics turn green!

### Story 2: How Ramesh Recovered Rs 12.5 Lakh MSME Payment
Workshop owner Ramesh opens #business -> enters GST/MSEFC claim + PIN 201301 -> DIC officer asks invoice clarification -> Ramesh replies via BIZ-... tracker -> officer schedules inspection date -> claim paid & confirmed cleanly inside isolated business schema.

### Story 3: How Villagers Caught a Fake "Ghost" Drain Bill
Residents check #works -> stand physically at site with mandatory GPS in #ground -> upload live photos showing mud trench -> cryptographic nullifier stops fake duplicate votes -> Reality Score hits 24.5% (RED_FLAG) -> Dual-Control Debarment bans contractor cleanly.

### Story 4: How an Honest Clerk Reported Corruption Without Being Caught
Junior clerk uses #dropbox anonymously -> AES-256-GCM locks message -> only isolated WHISTLE_REVIEWER cell reads & chats via 43-char secret (ordinary DM/HOD get 403) -> Anti-Retaliation Watch (#integrity) + DPDP Legal Hold protect whistleblower.

### Story 5: How Super Admin Manages India-Wide Modules & Local AI
Sign in at http://localhost:8081/console/ using demo_superadmin / SuperAdmin@Nagrik2026! (no 2FA!) -> toggle LEGO features per city/state (#modules) -> test policies (#simulator) -> connect local Ollama/vLLM/Whisper (#ai) -> verify audit hash chain (#audit) -> download Excel XLSX & PDF reports (#analytics)!

### Story 6: How Sunita Requested Safe Jan Sunwai Hearing Without Clashes
Farmer Sunita opens #polls -> clicks Request Jan Sunwai Slot -> District Clerk opens /console/#pub -> picks Tuesday 11:00–11:15 AM -> system blocks double-booking automatically (`NP-JAN-0002`) -> Sunita arrives smoothly for scheduled Collectorate hearing.

### Story 7: How Break-Glass JIT Prevented a Corrupt Midnight Override
At 1:00 AM, IT Operator needs temporary emergency repair clearance -> requests JIT (`NP-JIT-0001`) -> tries clicking Approve themselves -> blocked with `NP-JIT-0002` Separation of Duties! Independent approver grants 2-hour window -> Worker Job #22 auto-expires grant at 3:00 AM -> logged permanently in `iam.access_approval_register`.

### Story 8: How Election Commission Froze Pre-Election Giveaways Overnight
The moment voting dates are notified, ELECTION_OFFICER uploads a signed MCC bundle in `#mcc` and ELECTION_APPROVER signs it -> discretionary publicity schemes inside matching `#geo` constituencies automatically pause inside `mcc.held_items` while emergency 112/108 and citizen water grievances keep flowing uninterrupted!

### Story 9: How a Court Legal Hold Stopped Accidental Evidence Shredding
A citizen asks for DPDP account erasure in `#privacy` -> meanwhile Lokayukta attaches a PRESERVATION legal order on that corrupt works contract -> Worker #23 (`sweepDueRetentionItems`) locks matching rows in `LEGAL_HOLD` automatically BEFORE any disposal queue opens, preserving legal evidence cleanly until court resolution!

### Story 10: How a Rural District Sent Only k>=20 Safe Stats Up to National HQ
Tiny Gram Panchayat complaints stay local inside District POD -> Worker #12 groups 15-minute buckets, suppresses categories under `k=20` citizens, adds differential privacy noise, and signs Merkle proofs -> National Hub clicks Collect Data (`#federation`) -> State/National BI views trends with zero citizen PII exposed!


# Appendix E: Core State Machines & Security Transition Guards
- **Civic Grievance Lifecycle (intake / case):** `NEW -> ACKNOWLEDGED -> IN_PROGRESS <-> SLA_PAUSED -> RESOLVED -> CLOSED (via Citizen Confirm OR Worker #7 timeout) | DISPUTED Reopen` — Closed / Final cases cannot revert silently; SLA Pauses require active status & written citizen-visible reason; Geofenced closure enforces proximity where configured.
- **Business / MSME Case (business):** `SUBMITTED -> SCRUTINY <-> CLARIFICATION_REQ -> INSPECTION_SCHED -> DEPARTMENT_ACTION -> RESOLVED -> CLOSED` — Strictly validates next states via BUSINESS_TRANSITIONS map; Clarification loops let business reply cleanly on BIZ-... receipt tracker.
- **BNS 2023 Criminal Tip (crime):** `ANONYMOUS / SEMI_ANONYMOUS / WITNESS_PROTECTED -> UNDER_REVIEW -> STATION_DISPATCHED / FIR_LINKED -> CLOSED` — Semi-anonymous reporter contact details sealed via AES-256-GCM; Municipal clerks, Party Workers & Contractors blocked (403 NP-POL-0001).
- **Jan Sunwai Hearing Request (forum):** `REQUESTED -> APPROVED / RESCHEDULED / DECLINED -> HELD (or CANCELLED)` — Strict slot-overlap exclusion blocks double-booking (NP-JAN-0002); invalid state jumps return NP-JAN-0001; full reason recorded cleanly.
- **Works Contractor Debarment (works):** `PROPOSED (Officer A) -> APPROVED / ACTIVE (Officer B) -> EXPIRED -> RESTORED ACTIVE (Worker #19)` — Mandatory Two-Person Dual Control blocks self-approval; Worker #19 restores ONLY if zero other ACTIVE bans exist for that contractor.
- **Ground Reality Audit (audit_ground):** `TASK_OPEN -> GPS_SUBMISSIONS -> OK (>=70%) / DISPUTED (40-69%) / RED_FLAG (<40%) -> SOCIAL_AUDIT` — Haversine physical distance check + nullifier stops remote or duplicate fake votes cleanly.
- **DPDP Retention & Erasure (consent):** `ACTIVE -> LEGAL_HOLD (Court Preservation First!) OR REVIEW_DUE -> DUAL_CONTROL_APPROVED -> CRYPTO_SHREDDED` — Worker #23 locks Preservation holds BEFORE REVIEW_DUE flagging; Two-person approval required before deleting KeyRing row keys.
- **Break-Glass JIT Access (iam.jit_requests):** `REQUESTED -> APPROVED -> ACTIVE -> EXPIRED (Worker #22 automatic sunset)` — Separation of Duties blocks self-approval even for SUPER_ADMIN (NP-JIT-0002); Post-access review logged in access_approval_register.
- **Quorum Governance Change (platform):** `PENDING -> APPROVED (by >= Quorum Governors) / REJECTED / EXPIRED (Worker #3)` — Permanent realms & invariant core capabilities rejected from disablement; SSE PolicySnapshot propagates changes live across servers.
- **AI Architecture Change Plan (ai):** `DRAFT -> TECH_APPROVED -> BUSINESS_APPROVED -> SECURITY_APPROVED -> DEPLOY_APPROVED` — Enforces sequential 4-stage human gate before structural platform changes deploy.
- **M3 Cross-Pod Transfer (mover):** `QUEUED -> SIGNED_OUTBOUND -> DELIVERED_INBOUND | DEAD_LETTER -> DUAL_REPLAYED` — Envelope encrypted end-to-end; failed retries isolate to DLQ requiring Two-Person approval prior to replay.
- **Civic Oversight Council Votes (gov):** `DRAWN (VRF) -> MEETING_QUORUM_VERIFIED -> CROSS_GROUP_VOTE -> ADOPTED | TERM_DISSOLVED (Worker #17)` — Blocks any resolution vote cleanly with NP-COC-0001 whenever meeting attendance falls below quorum.
