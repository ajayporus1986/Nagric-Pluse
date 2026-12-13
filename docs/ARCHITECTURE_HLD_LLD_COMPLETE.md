# Nagrik Pulse — Complete Architecture Document (HLD, LLD, DFD, Security & Process Flows)

Verified against PostgreSQL Schema 0043 (`41` schemas, `319` tables, `3,125` columns), OpenAPI 3.1 (`421` routes), `40` Domain Services, `84` Capabilities, and `238` Error Codes.


## Part I: High-Level Design (HLD)
- **Containers:** `docker-web-1` (Nginx `:8081`), `docker-api-1` (Fastify 5 `:8080`), `docker-worker-1` (`24` jobs), `docker-db-1` (`41` schemas / `319` tables), `docker-clamav-1` (`:3310`).
- **Federal Model:** `14` hierarchy levels across `5` POD tiers with `mandated` parent ceilings and `k >= 20` upward privacy rollup.
- **Modular Realms:** `5` Permanent Realms + `3` Switchable Realms governing `40` modules.


## Part II: Data Flow Diagrams (L0 / L1 / L2)
- Traces end-to-end 8-stage Fastify request pipeline, `PUBLIC_LEGO_GATES`, `@np/policy` resolution, PII scrubbing, AES-256-GCM AAD sealing, and 4-level DataClassification boundaries.


## Part III: Security Architecture
- Implements Scrypt (`N=32768`), AES-256-GCM + row AAD, keyed HMAC-SHA256 mobile lookup, Ed25519 ledger checkpoints, 6-step `@np/policy` resolver, 41 PostgreSQL role pools, and 6 Separation-of-Duties / Dual-Control gates.


## Part IV: Worker Daemon & Shared Services LLD
- Verified all `23` advisory-locked worker jobs (`7310001`–`7310023`) + `cleanupModuleRateLimits` across `29` module pools.


## Part V: Service-by-Service Low-Level Design (Services #1–#40)


### SVC-01: `platform` — Platform registry
- **Realm:** GOVERNANCE | **Source:** `apps/api/src/platform/` | **Pool:** `np_platform_rw` | **Tables:** 32 | **Routes:** 41
- **Capabilities:** `platform.scope`, `platform.modules`, `platform.mdm`, `platform.workflows`, `platform.forms`, `platform.change_requests`, `platform.kill_switch`
- **Sub-Features:** 14-Level Scope Tree & History Splits/Merges; Multi-Tier POD Roots & Mandated Ceilings; LEGO Module/Feature Switchboard + Conflict Detector; Policy Impact Simulator & Side-by-Side Compare; Quorum Change Requests & Auto-Expiry; Emergency Time-Bounded Kill Switches; No-Code Custom Role Builder; Engine 1: MDM Golden Records & Quality Scorer; Engine 2: Visual Workflow DAG & Cycle Validator; Engine 4: Configurable Dynamic Forms Builder; LGD National Coverage Tracker & SSE Live Policy Reload
- **Security:** Invariant module protection prevents disabling core safety modules; Quorum Change Requests block self-approval (NP-QUO-*); Cycle Validator rejects malformed DAGs (NP-WFE-0001); LISTEN/NOTIFY + SSE refreshes all pods live.


### SVC-02: `iam` — Staff identity
- **Realm:** GOVERNANCE | **Source:** `apps/api/src/iam/` | **Pool:** `np_iam_rw` | **Tables:** 11 | **Routes:** 32
- **Capabilities:** `iam.users`, `iam.jit`
- **Sub-Features:** Scrypt (N=32768) Staff Authentication; Timing-Safe Dummy Hash Check; TOTP RFC 6238 Authenticator Enrollment & Verification; WebAuthn FIDO2 Passkey Login; Password-Only mfa_exempt Flag for Designated Emergency Demo Super Admin; Per-Session HMAC CSRF Token Validation; Acting-For Temporary Delegations (ROLE@acting-for); ABAC Principal Attributes (entityIds, Dept, MaxClassification); Break-Glass Emergency JIT Requests & SoD Guard (NP-JIT-0002); Session Revocation & Access Approval Register
- **Security:** scrypt (N=32768, r=8, p=1, keylen=64) + timingSafeEqual + getDummyHash(); encrypted TOTP secrets with AAD "iam.users.totp:<userId>"; Strict Separation of Duties blocks self-approval on Break-Glass JIT (NP-JIT-0002).


### SVC-03: `audit` — Audit ledger
- **Realm:** GOVERNANCE | **Source:** `apps/api/src/audit/` | **Pool:** `np_audit_rw` | **Tables:** 3 | **Routes:** 4
- **Capabilities:** `audit.ledger`
- **Sub-Features:** 39-Schema INSERT-Only Outbox Capture; Atomic Outbox-to-Ledger Relay; Sequential SHA-256 Cryptographic Hash Chaining; Periodic Ed25519 Signed Checkpoints; On-Demand Full Chain Mathematical Verification (/verify); Audit Coverage Health & Relay Lag Telemetry; Structured CSV/JSON Audit Log Export
- **Security:** Application pools only hold INSERT on *.audit_outbox (no UPDATE/DELETE/SELECT); audit.ledger chains every seq hash; Ed25519 private signing key signs checkpoints; non-oversight roles blocked (403).


### SVC-06: `registry` — Office & service registry
- **Realm:** GOVERNMENT | **Source:** `apps/api/src/registry/` | **Pool:** `np_registry_rw` | **Tables:** 10 | **Routes:** 35
- **Capabilities:** `registry.offices`, `registry.posts`, `registry.services`, `registry.vacancies`
- **Sub-Features:** Physical Office Directory & GPS Coordinates; Sanctioned Posts & Current Holder Tenures; Automated Vacant Post Detection (/vacancies); Officer Posting History & Additional Charges; Officer Workload & Caseload Bottlenecks; Notified Citizen Charter Services & SLA Hours; Service Document Checklist Templates; Multi-Dept Office Claim Arbitration; Urban/Rural Locality Master (PIN-linked)
- **Security:** Post holder overlap checks preserve audit history; Vacant posts trigger automatic escalation awareness; Entity merges preserve old IDs via MDM aliases.


### SVC-05: `org` — Organization directory
- **Realm:** GOVERNMENT | **Source:** `apps/api/src/org/` | **Pool:** `np_org_rw` | **Tables:** 2 | **Routes:** 6
- **Capabilities:** `org.directory`
- **Sub-Features:** Government Entity Catalog (Ministries, ULBs, Boards, Tax Offices); Entity-to-Scope-Node Mappings (org.entity_nodes); Bilingual Name & Canonical Code Uniqueness; Non-Destructive Archive & One-Click Restore
- **Security:** Soft archival (archived_at) prevents orphaned historical foreign keys in intake, business, or works; strictly role-gated creation/deletion.


### SVC-04: `citizen` — Citizen identity
- **Realm:** GOVERNMENT | **Source:** `apps/api/src/citizen/` | **Pool:** `np_citizen_rw` | **Tables:** 5 | **Routes:** 13
- **Capabilities:** `citizen.identity`
- **Sub-Features:** Mobile Number Keyed HMAC-SHA256 Lookup (Zero Plaintext); Unbiased 6-Digit CSPRNG OTP Challenge Generation; SMS/Console OtpSender Pluggable Provider; HttpOnly SameSite=Strict Citizen Session Cookies; Verified Citizen My Grievances History; Citizen Party Contact Request Consent Inbox; Bilingual EN/HI Locale Persistence
- **Security:** lookupHash(CITIZEN_LOOKUP_KEY, purpose, phone) prevents rainbow-table phone reversal; generateNumericOtp uses crypto.randomInt; Worker #5 purges spent OTP challenges after 24h.


### SVC-07: `intake` — Grievance intake
- **Realm:** GOVERNMENT | **Source:** `apps/api/src/intake/` | **Pool:** `np_intake_rw` | **Tables:** 14 | **Routes:** 28
- **Capabilities:** `intake.grievances`
- **Sub-Features:** Unified GPS/PIN/Cascade Area Resolution; Conversational 7-Workflow Speech AI Guided Intake; Client Proof-of-Work Challenge (intake.pow_used); Deterministic PII Scrubber (Phone/Email/Aadhaar/PAN); 256-bit 43-Char Anonymous Receipt Secret; Walk-In Assisted Agent Paper Slip Digitizer; Duplicate Clustering & Co-Reporter Merge; SLA Clock Pause/Resume with Public Note; Audited Sealed Contact Unmask (intake.access_log); Neighbor "Add My Voice" Priority Amplifier
- **Security:** Mandatory x-pow single-use nonce + per-IP PG rate limit; PII scrubbed public text; original contact sealed separately; every contact view writes immutable intake.access_log + outbox row.


### SVC-08: `case` — Case engine
- **Realm:** GOVERNMENT | **Source:** `apps/api/src/case/` | **Pool:** `np_case_rw` | **Tables:** 12 | **Routes:** 18
- **Capabilities:** `case.assignments`, `case.inbox`, `case.escalation_ladder`, `case.transfers`, `case.partners`, `case.workload`
- **Sub-Features:** Officer Queue Assignment & Reassignment; Multi-Dept Joint Partners Coordination; Configurable Multi-Rung Escalation Ladders; Geofenced Physical Closure Proof Verification; Post-Resolution 7-Day Citizen Confirmation Window; Citizen Disputed Reopen Flow; Cross-POD Sovereign Transfer Trigger (-> mover); External Lokayukta / Vigilance Referral Links; Caseload Overload Alerts (Worker #15 >= 25)
- **Security:** Transition state machine forbids jumping closed tickets back illegally; Geofence checks field lat/lng against complaint node when enabled; Sensitivity flags restrict non-cleared clerks.


### SVC-09: `accountability` — Official accountability & leadership reporting
- **Realm:** GOVERNMENT | **Source:** `apps/api/src/accountability/` | **Pool:** `np_accountability_rw` | **Tables:** 8 | **Routes:** 11
- **Capabilities:** `accountability.dashboard`, `accountability.officers`, `accountability.notices`, `accountability.pulls`
- **Sub-Features:** Always-On Daily Office Process Metrics; Evidence-Gated Officer Person Scorecards (Min Thresholds); Top-10 Chronic Issue Root-Cause Explorer; Real-Time Breach SLA Alert Feed; Formal Due-Process Show-Cause Notices; Target Officer Defense Reply Window; Independent INTEGRITY_REVIEWER Adjudication; Audited Leadership Data Pull Register; Automated Monthly District Push Archive
- **Security:** Person scorecards gated behind minResolved & minDistinctCitizens + exclude integrity.quarantine spam; Supervisors propose notices while DIFFERENT INTEGRITY_REVIEWER judges them; Leadership pulls logged unconditionally.


### SVC-10: `media` — Evidence and media
- **Realm:** GOVERNMENT | **Source:** `apps/api/src/media/` | **Pool:** `np_media_rw` | **Tables:** 4 | **Routes:** 4
- **Capabilities:** `media.evidence`
- **Sub-Features:** Multipart Streaming Upload Ingress; ClamAV Daemon TCP (:3310) Malware Scan; Magic-Byte MIME Type Verification (Blocks Disguised Scripts); Automated Image EXIF GPS/Camera Tag Stripping; Encrypted Disk Object Storage; Short-Lived HMAC Signed View/Download Links
- **Security:** Rejects infected files prior to permanent storage (NP-MED-*); strips hidden EXIF smartphone GPS tags so citizen home addresses never leak; signed links expire rapidly.


### SVC-11: `notify` — Notifications
- **Realm:** GOVERNMENT | **Source:** `apps/api/src/notify/` | **Pool:** `np_notify_rw` | **Tables:** 8 | **Routes:** 11
- **Capabilities:** `notify.deliveries`
- **Sub-Features:** PII-Free Bilingual Parameterized Templates; Channel Routing Rules (In-App, SMS, Email, WhatsApp, Push); Quiet-Hours Scheduling & Digest Batching; Real-Time In-App Notification Bell Feed; User Notification Channel Preferences; Delivery Status Tracking & Retry Analytics
- **Security:** Templates never log citizen phone numbers or raw grievance PII inside notify.deliveries diagnostics; respects citizen & staff channel opt-outs.


### SVC-12: `consent` — Consent and data rights
- **Realm:** GOVERNANCE | **Source:** `apps/api/src/consent/` | **Pool:** `np_consent_rw` | **Tables:** 9 | **Routes:** 25
- **Capabilities:** `consent.notices`, `consent.requests`, `consent.platform_complaints`, `consent.compliance`
- **Sub-Features:** Public Multilingual DPDP Privacy Notices; Citizen Self-Service Data JSON Export (DSAR); Citizen Erasure Request via OTP or 43-Char Secret; Judicial / Lokayukta Preservation Legal Hold Registry; Automated Retention Expiry Sweeper (Worker #23); Two-Person Dual-Control Crypto-Shredding Approval; Independent Platform Grievances Against System Conduct; Live Data Trust Charter & Compliance Report
- **Security:** Worker #23 locks Preservation legal orders BEFORE flagging REVIEW_DUE items; Crypto-shredding requires Two-Person Dual Control (NP-SOC-); DPO cannot destroy court-held evidence; empty audit hashes stay intact.


### SVC-13: `appeal` — Statutory appeals
- **Realm:** GOVERNMENT | **Source:** `apps/api/src/appeal/` | **Pool:** `np_appeal_rw` | **Tables:** 8 | **Routes:** 8
- **Capabilities:** `appeal.appeals`, `appeal.rules`
- **Sub-Features:** Statutory Service Appeal Window Validation (appeal.service_rules); 1st & 2nd Appellate Tier Routing; Automatic Vacant Appellate Post Escalation Fallback; In-Person & Video Conference Hearing Scheduler; Appellate Orders (Allow / Partly Allow / Dismiss); Statutory Officer Penalty INR & Citizen Compensation Awards; Automatic Redacted Public Penalty Register Feed
- **Security:** Blocks junior clerk self-hearings cleanly; enforces service rule statutory delays; publishes redacted penalties automatically cleanly without manual duplication.


### SVC-14: `ai` — AI assistance
- **Realm:** GOVERNANCE | **Source:** `apps/api/src/ai/` | **Pool:** `np_ai_rw` | **Tables:** 10 | **Routes:** 16
- **Capabilities:** `ai.use`, `ai.admin`
- **Sub-Features:** BYO Local Ollama / vLLM / Faster-Whisper Registration; Live Provider Health & Endpoint Probe (/probe); Task Workload Routing Matrix (Triage, Summary, Translate, Voice); Canary Traffic % Splits & Circuit-Breaker Fallback; Deterministic Pre-Prompt PII Scrubbing; Zero Prompt Text Storage Telemetry (ai.invocations); Engine 5 Live System Scanner (DB + Routes + Manifests); Architecture Drift Detector & Visual SVG DFD Generator; Sequential 4-Stage Structural Change Approval Gate
- **Security:** Mandatory PII Scrubber runs BEFORE sending text to external/local LLMs; ai.invocations NEVER persists raw prompt strings; Kill Switch (#kill) halts AI instantly; 4-Stage Gate separates Technical/Business/Security/Deploy sign-offs.


### SVC-15: `integ` — Data sources
- **Realm:** GOVERNANCE | **Source:** `apps/api/src/integ/` | **Pool:** `np_integ_rw` | **Tables:** 9 | **Routes:** 6
- **Capabilities:** `integ.view`, `integ.operate`
- **Sub-Features:** External System Connector Registry (India Post, e-Courts, CPGRAMS, GeM, eGramSwaraj); Per-Connector Endpoint & Throttle Settings; Delta-Only Incremental Checkpoint Syncs; Sync Execution Audit History (integ.runs); Connector Failed Payload Dead-Letter Queue & Retry
- **Security:** Managed exclusively by PLATFORM_OPERATOR / SUPER_ADMIN; Kill switches (#kill) can halt an external adapter in milliseconds without rebooting API.


### SVC-16: `agg` — Privacy-preserving aggregator
- **Realm:** GOVERNANCE | **Source:** `apps/api/src/agg/` | **Pool:** `np_agg_rw` | **Tables:** 4 | **Routes:** 8
- **Capabilities:** `agg.metrics`
- **Sub-Features:** 15-Minute Tumbling Aggregation Windows (Worker #12); Strict k >= 20 Small-Cohort Cell Suppression; Calibrated Differential-Privacy Laplace Noise Injection; Cryptographic Merkle Batch Root Signing; BI Analytics Overview & 12 Top-10 Leaderboards; OOXML Excel (XLSX), Binary PDF, CSV & JSON Exports; Scheduled Executive Reports Engine (agg.scheduled_reports)
- **Security:** Suppresses any geographic/demographic cell under 20 distinct reporters so individual identities cannot be inferred from macro statistics; authenticates every batch with Merkle roots.


### SVC-17: `mover` — Data Mover & federation
- **Realm:** GOVERNANCE | **Source:** `apps/api/src/mover/` | **Pool:** `np_mover_rw` | **Tables:** 6 | **Routes:** 5
- **Capabilities:** `mover.movements`, `mover.dead_letters`
- **Sub-Features:** Encrypted Signed M2–M10 Inter-POD Envelopes; Long-Running Transfer Saga State Tracking (mover.sagas); Outbound Retry Backoff Engine (Worker #13); Inbound Cryptographic Envelope Verification; Dead-Letter Queue (mover.dead_letters) Quarantine; Two-Person Dual-Control DLQ Replay Authorization
- **Security:** All inter-POD payloads encrypted in transit & rest (`decryptEnvelopePayload`); failed batches quarantine in DLQ requiring Two-Person Dual Control before replay (blocks lone replay tampering).


### SVC-18: `hub` — State and national hub
- **Realm:** GOVERNMENT | **Source:** `apps/api/src/hub/` | **Pool:** `np_hub_rw` | **Tables:** 9 | **Routes:** 13
- **Capabilities:** `hub.dashboards`, `hub.drilldown`, `hub.ingest`
- **Sub-Features:** Child POD Connectivity Roster (hub.pod_roster); Manual & Scheduled Collect Data from Child PODs (/hub/collect); Hub Aggregated Cells & Signed Checkpoints Mirror; Mandatory-Reason Cross-POD Drilldown Audit Log (hub.drilldown_requests); Read-Only Multi-POD Executive Overview Consolidation
- **Security:** Upper PODs CANNOT silently peek raw child district citizen identities; every upper-tier drilldown into child metrics creates a mandatory logged request inside hub.drilldown_requests.


### SVC-19: `bridge` — Civic bridge & unanswered ledger
- **Realm:** CITIZEN | **Source:** `apps/api/src/bridge/` | **Pool:** `np_bridge_rw` | **Tables:** 5 | **Routes:** 5
- **Capabilities:** `bridge.channels`, `bridge.packs`, `bridge.unanswered`
- **Sub-Features:** Official External Channels Directory (CPGRAMS, CM Helpline, Lokvani); Tamper-Hashed Citizen-Carried Escalation Packs (bridge.packs); External Reference Link & Statutory Due-Date Registration; Worker #14 Overdue Reference Sweeper (OPEN -> OVERDUE); Public Unanswered Statutory References Ledger
- **Security:** Once statutory_due_on expires without recorded reply, Worker #14 flips OPEN -> OVERDUE unconditionally with bridge.audit_outbox trail.


### SVC-20: `geo` — Constituency & delimitation overlay
- **Realm:** GOVERNMENT | **Source:** `apps/api/src/geo/` | **Pool:** `np_geo_rw` | **Tables:** 5 | **Routes:** 5
- **Capabilities:** `geo.areas`, `geo.representatives`
- **Sub-Features:** Parliamentary, Assembly & Municipal Ward Boundaries (geo.election_areas); Many-to-Many Electoral-to-Admin Node Crosswalk (geo.area_nodes); Current Elected Representatives Directory (MP / MLA / Corporator); Automated Geo Lookup for Party Trends & MCC Electoral Freezes
- **Security:** Read-only to citizens and clerks; Electoral & Governance admins control constituency geometry mappings so MCC freezes target exact overlapping administrative nodes.


### SVC-21: `party` — Party realm, Rep Desk & assisted agents
- **Realm:** PARTY | **Source:** `apps/api/src/party/` | **Pool:** `np_party_rw` | **Tables:** 10 | **Routes:** 16
- **Capabilities:** `party.units`, `party.area_view`, `party.escalations`
- **Sub-Features:** Party Unit Roster & Booth Worker Management; Forensically Watermarked Constituency Problem Trends; Unconditional View & CSV Export Forensic Access Log (party.access_log); Verified Citizen Opt-In Contact Permission Requests; MP / MLA Constituent Case Escalation Actions (party.rep_actions); Runtime Switchable PARTY Realm Gate
- **Security:** Zero raw citizen names, phones, or grievance text visible; every trend screen & CSV export embeds actor watermark + writes party.access_log; contact disabled unless Citizen explicitly Approves inside #myportal; Realm Governors can disable entire PARTY realm via Quorum.


### SVC-22: `mcc` — Election Model Code of Conduct overlay
- **Realm:** ELECTION_AUTHORITY | **Source:** `apps/api/src/mcc/` | **Pool:** `np_mcc_rw` | **Tables:** 6 | **Routes:** 7
- **Capabilities:** `mcc.orders`, `mcc.held_items`
- **Sub-Features:** Cryptographic Signer Key Registry (mcc.signer_keys); Ed25519-Signed MCC Constituency Freeze Bundles (mcc.bundles); Automatic Held Discretionary Items Ledger (mcc.held_items); Live PolicyResolver ElectionOverlay Integration; ELECTION_APPROVER Exemption Release Workflow
- **Security:** Permanent ELECTION_AUTHORITY realm guarantees govt executives CANNOT shut down MCC; signed bundles verified mathematically; ONLY ELECTION_APPROVER (never DMs or Party admins) releases held items.


### SVC-23: `gov` — Civic Oversight Councils
- **Realm:** GOVERNANCE | **Source:** `apps/api/src/gov/` | **Pool:** `np_gov_rw` | **Tables:** 17 | **Routes:** 24
- **Capabilities:** `gov.councils`, `gov.appointments`, `gov.registry`
- **Sub-Features:** Council Charters & Interim Committee Terms; VRF Cryptographic Random Citizen Selection Lot Draws; Mandatory Meeting Quorum Attendance Verification (NP-COC-0001); Cross-Group Consensus Resolution Voting; Transparent Audited Vote Corrections; Decision Action Item Tracker (gov.decision_actions); Versioned Governance Policy & Circular Registry; Worker #17 Automated Council & Term Sunset
- **Security:** Vote API checks live gov.meeting_attendance quorum strictly and throws 409 NP-COC-0001 if below quorum; Vote updates append correction rows rather than mutating past ballots.


### SVC-24: `forum` — Public forum, Jan Sunwai & ward needs
- **Realm:** CITIZEN | **Source:** `apps/api/src/forum/` | **Pool:** `np_forum_rw` | **Tables:** 15 | **Routes:** 26
- **Capabilities:** `forum.threads`, `forum.moderation`, `forum.hearings`
- **Sub-Features:** Neighborhood Discussion Threads & PII Scrubbing; Ward / Village Community Infrastructure Needs Board; Formal Official Questions with Statutory Deadline (Worker #16); Official Public Promises with Overdue Enforcement (Worker #18); Jan Sunwai Hearing Request Queue & Anti-Clash Slot Scheduler; Hearing Attendance & Minutes Logging; Independent MODERATOR Content Takedown Queue
- **Security:** Anti-double-booking exclusion blocks overlapping Jan Sunwai hearing slots with NP-JAN-0002; Transition validator blocks invalid hearing state jumps (NP-JAN-0001); Govt officers CANNOT delete forum posts—only independent MODERATORs can.


### SVC-25: `learn` — Bilingual training & certification
- **Realm:** GOVERNMENT | **Source:** `apps/api/src/learn/` | **Pool:** `np_learn_rw` | **Tables:** 4 | **Routes:** 3
- **Capabilities:** `learn.courses`
- **Sub-Features:** Role-Targeted Bilingual (EN / HI) Courses; SLA, Privacy & Ethics Micro-Lessons; Interactive Multiple-Choice Certification Quizzes; Immutable Training Completion Badges (learn.completions)
- **Security:** Users only earn completion stamps on verified quiz pass scores; admins cannot forge completions for external colleagues silently.


### SVC-26: `works` — Public works & contractor ledger
- **Realm:** GOVERNMENT | **Source:** `apps/api/src/works/` | **Pool:** `np_works_rw` | **Tables:** 12 | **Routes:** 16
- **Capabilities:** `works.contracts`, `works.inspections`, `works.sanctions`
- **Sub-Features:** Public Infrastructure Contracts Registry & Cost/GPS/DLP Terms; Milestone Progress & Engineering Inspection Logs; Citizen Defect Links During Defect Liability Period (DLP); Multi-Portal Sync Engine (eGramSwaraj, PMGSY, GeM, PWD); Dual-Control Contractor Penalties & Debarment Workflow; Worker #19 Automatic Ban Expiry & Contractor Restoration
- **Security:** Self-approval on debarments strictly blocked (Two-Person Dual Control between Proposer and Approver); CONTRACTOR role strictly read-only on works status/milestones.


### SVC-27: `audit_ground` — Ground-truthing, social audits & scheme checks
- **Realm:** CITIZEN | **Source:** `apps/api/src/audit_ground/` | **Pool:** `np_audit_ground_rw` | **Tables:** 8 | **Routes:** 7
- **Capabilities:** `audit_ground.tasks`, `audit_ground.social_audits`
- **Sub-Features:** Physical Verification Tasks Linked to Works Contracts; Strict Live-GPS Haversine Proximity Enforcement; Live Camera Photo Upload with EXIF Scrubbing; Cryptographic Anti-Brigading Nullifier (1 Vote / Person / Task); Weighted Reality Score Engine (VERIFIED_OK / DISPUTED / RED_FLAG); Village Essential Scheme Audits (Ration PDS, Water, Roads, Pensions); Statutory Gram Sabha Social Audits & Official Findings
- **Security:** Rejects submissions whose GPS distance exceeds allowed radius around target site; prevents ballot stuffing via HMAC voter nullifier per user/device.


### SVC-28: `integrity` — Integrity, quarantine & anti-retaliation
- **Realm:** PLATFORM | **Source:** `apps/api/src/integrity/` | **Pool:** `np_integrity_rw` | **Tables:** 11 | **Routes:** 9
- **Capabilities:** `integrity.clusters`, `integrity.labels`, `integrity.retaliation`
- **Sub-Features:** Coordinated Smear / Bot Burst Cluster Detector (integrity.clusters); KPI-Excluding Complaint Quarantine Queue; Citizen False-Quarantine Appeal Review; Verified Integrity Labels Directory; Harassment & Abuse Investigation Cases; Protected Discloser Anti-Retaliation Watch Cell (adverse_watch)
- **Security:** Ordinary Govt officers & DMs are strictly blocked (403) from quarantining inconvenient complaints or viewing/lifting active adverse_watch shields over whistleblowers.


### SVC-29: `emergency` — Emergency 112/108 fast lane
- **Realm:** GOVERNMENT | **Source:** `apps/api/src/emergency/` | **Pool:** `np_emergency_rw` | **Tables:** 3 | **Routes:** 3
- **Capabilities:** `emergency.events`
- **Sub-Features:** Invariant Always-ON Availability Guard; Mobile Native tel:112 / tel:108 One-Tap SOS Launcher; Zero-Login Web GPS Emergency Broadcast Form; Live Control-Room GPS Triage Queue; Responder Unit Dispatch & Resolution Time Tracking
- **Security:** Invariant module cannot be disabled via LEGO switches, MCC freezes, or kill switches; zero OTP barrier on citizen SOS creation.


### SVC-30: `dropbox` — Whistleblower encrypted dropbox
- **Realm:** PLATFORM | **Source:** `apps/api/src/dropbox/` | **Pool:** `np_dropbox_rw` | **Tables:** 4 | **Routes:** 5
- **Capabilities:** `dropbox.reports`
- **Sub-Features:** Zero User-Identity Submission (No Phone/IP/Session Saved); Row-AAD AES-256-GCM Payload & Message Encryption; 43-Char Cryptographic Two-Way Anonymous Investigation Thread; Strict DB + RBAC Compartmentalization Cell; Cross-Link to #integrity Retaliation Watch
- **Security:** Invariant module; encrypted via encryptField(..., "dropbox.reports:<id>"); isolated PostgreSQL np_dropbox_rw login; WHISTLE_REVIEWER + SUPER_ADMIN ONLY—DMs, Dept Heads, Ministers & clerks receive 403.


### SVC-31: `files` — Citizen application file tracker
- **Realm:** GOVERNMENT | **Source:** `apps/api/src/files/` | **Pool:** `np_files_rw` | **Tables:** 5 | **Routes:** 4
- **Capabilities:** `files.applications`
- **Sub-Features:** External Portal Application Linking (UP e-District, Nivesh Mitra, Passport, Municipal); Clerk-by-Clerk Desk Visit Check-In/Out History; Standard Expected Desk Dwell Rules (files.desk_rules); Citizen My Portal Live Desk Bottleneck Progress Timeline
- **Security:** Citizens view own matched applications cleanly via OTP/receipt; only authorized officers append verified desk movement stamps (no erasing historical dwell minutes).


### SVC-32: `vault` — Official career vault & HRMS feed
- **Realm:** GOVERNMENT | **Source:** `apps/api/src/vault/` | **Pool:** `np_vault_rw` | **Tables:** 12 | **Routes:** 13
- **Capabilities:** `vault.records`, `vault.transfers`, `vault.officers`
- **Sub-Features:** Permanent Non-Erasable Official Directory (OID); Sequential SHA-256 Hash-Chained Career Service Ledger (computeVaultItemHash); Officer Permanent Right-of-Reply Statement; Annual Declared Asset & Financial Disclosures (CA_VERIFIED / CAG_FLAGGED); Citizen Undeclared Asset Tip Queue (vault.public_tips); Signed Merkle Cross-District Posting Transfer Packages (vault.packages); Audited Dossier Read Log (vault.access_log); External HRMS Feed Ingestion Log
- **Security:** Each record item hashes previous item hash + sequence per official (computeVaultItemHash); every sensitive vault inspection writes vault.access_log; target officials cannot edit or erase incoming public tips.


### SVC-33: `poll` — Civic polls & neutrality reviews
- **Realm:** CITIZEN | **Source:** `apps/api/src/poll/` | **Pool:** `np_poll_rw` | **Tables:** 6 | **Routes:** 8
- **Capabilities:** `poll.manage`
- **Sub-Features:** Citizen Community Poll Drafting & Geo Targeting; Independent POLL_REVIEWER / COUNCIL_MEMBER Neutrality Sign-Off; Optional Strict Live-GPS Proximity Voting Lock; HMAC Ballot Nullifier Guaranteeing Single Vote Without Identity Leak; k >= 20 Vote Count Privacy Suppression Threshold; Worker #20 Exact-Timestamp Poll Closing Sweep
- **Security:** Draft questions blocked from voting until POLL_REVIEWER/COUNCIL_MEMBER certifies neutrality; poll.nullifiers guarantees 1 person = 1 ballot without storing option pick beside user identity; counts < 20 masked publicly.


### SVC-34: `pub` — Public action records, commendations & snapshots
- **Realm:** GOVERNMENT | **Source:** `apps/api/src/pub/` | **Pool:** `np_pub_rw` | **Tables:** 6 | **Routes:** 6
- **Capabilities:** `pub.actions`
- **Sub-Features:** "You Said, We Did" Verified Action Records (pub.action_records); Unified District Public Transparency Portal Aggregation; Citizen Official Appreciation & Thank-You Commendations; Anonymized Case Outcome Publication Streams
- **Security:** All published action records pass deterministic PII scrubbing and respect MCC freezes when promotional/discretionary awards trigger electoral rules.


### SVC-35: `channel` — Omnichannel IVR / SMS / WhatsApp gateway
- **Realm:** CITIZEN | **Source:** `apps/api/src/channel/` | **Pool:** `np_channel_rw` | **Tables:** 4 | **Routes:** 4
- **Capabilities:** `channel.sessions`
- **Sub-Features:** Multi-Channel Turn-Based Dialogue Store (SMS, IVR, WhatsApp, Web ASR); Session-to-Grievance Reference Linking; PII-Scrubbed Transcript Audit Viewer; Outbound Two-Way Status Update Delivery via Channel Adapter
- **Security:** Scrubs sensitive IDs cleanly before storing transcripts; restricts cross-district channel session browsing via subtree policy.


### SVC-36: `intel` — Advisory NLP categorization & clustering
- **Realm:** GOVERNMENT | **Source:** `apps/api/src/intel/` | **Pool:** `np_intel_rw` | **Tables:** 5 | **Routes:** 5
- **Capabilities:** `intel.insights`
- **Sub-Features:** Regional Chronic Hotspot Clustering (intel.clusters); Department SLA Overload Early-Warning Predictions (intel.predictions); Outbreak / Utility Failure Early Anomaly Alerts; PII-Free Pattern Mining Over Scrubbed Telemetry
- **Security:** Operates strictly on anonymized aggregated grievance topics & temporal counts—zero personal citizen strings used; output remains advisory human decision support.


### SVC-37: `crisis` — Crisis & disaster response mode
- **Realm:** OPERATIONS | **Source:** `apps/api/src/crisis/` | **Pool:** `np_crisis_rw` | **Tables:** 4 | **Routes:** 5
- **Capabilities:** `crisis.mode`
- **Sub-Features:** Geo-Scoped Disaster Activation (Flood, Cyclone, Heatwave, Epidemic); Mandatory Time-Bounded active_until Expiry Boundary; Cross-District Emergency Relief Resource Transfers (Tankers, Generators, Medical Kits); Worker #21 Automatic Crisis Deactivation Sweep
- **Security:** Requires senior Executive / Emergency / Governor clearance to activate; cannot persist past active_until indefinitely thanks to Worker #21.


### SVC-38: `business` — Business & MSME Ease-of-Doing-Business desk
- **Realm:** CITIZEN | **Source:** `apps/api/src/business/` | **Pool:** `np_business_rw` | **Tables:** 5 | **Routes:** 13
- **Capabilities:** `business.cases`
- **Sub-Features:** Dedicated MSME & Trade Category Classifier (GST, PCB, Fire NOC, MSEFC, Land); Udyam / GSTIN / Financial INR Impact Capture; BIZ-... 43-Char Secret Anonymous & Identified Tracking; Strict BUSINESS_TRANSITIONS State Machine; Two-Way Clarification Prompt <-> Business Reply Loop; Joint Field Inspection Scheduler & Closure Confirm
- **Security:** Isolated PostgreSQL business schema & np_business_rw login; strict BUSINESS_TRANSITIONS map prevents illegal state skipping; blocked to Party Workers/Moderators/Contractors.


### SVC-39: `crime` — BNS 2023 Crime & Suspicious Activity Desk
- **Realm:** OPERATIONS | **Source:** `apps/api/src/crime/` | **Pool:** `np_crime_rw` | **Tables:** 4 | **Routes:** 8
- **Capabilities:** `crime.reports`
- **Sub-Features:** Bharatiya Nyaya Sanhita (BNS 2023) Structured Offense Taxonomy; 12+ Specialist Agency Directory (112, 1930 Cyber, ACB, NCB, EOW, STF); Three Disclosure Modes (Full Anonymous, Semi-Anonymous AES-GCM, Witness Protected); 43-Char Secret Encrypted Investigator Follow-Up Chat; Urgent Life-Safety Flagging & Station/FIR Cross-Linking
- **Security:** Semi-anonymous callback phone sealed with AES-256-GCM; isolated np_crime_rw pool; municipal clerks, party workers, and contractors blocked strictly (403 NP-POL-0001).


### SVC-40: `judiciary` — Citizen Judiciary Dashboard & Legal Aid (NALSA / e-Courts)
- **Realm:** CITIZEN | **Source:** `apps/api/src/judiciary/` | **Pool:** `np_judiciary_rw` | **Tables:** 4 | **Routes:** 5
- **Capabilities:** `judiciary.portal`
- **Sub-Features:** 16+ Seeded Courts & Tribunals Registry (Supreme, High, District, Gram Nyayalaya, Lok Adalat); Article 39A Free DLSA Legal Aid Application Workflow; 15100 Legal Aid Helpline Quick Access & Eligibility Check; Lok Adalat Pre-Litigation Conciliation Request Flow; Certified Court Copy Delay & Victim Compensation Tracker
- **Security:** Strictly isolates judicial administrative facilitation in judiciary schema (zero tampering with court judicial merits); restricted to designated DLSA/executive staff.


## System Cross-Cutting Endpoints
Mapped 472 routes directly to the 40 domain services and 5 runtime system routes (477 total live endpoints).
