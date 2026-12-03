# Nagrik Pulse — Complete Application Reference, Architecture & User Documentation

**Version:** Platform Schema `0043` · API `1.0.0` · Last Updated: `2026-12-04`  
**Portals:** Public & Citizen App (`/` and `/citizen/`) · Staff & Executive Admin Console (`/console/`, `/admin`)

---

## Table of Contents
1. [Platform Purpose & Executive Overview](#1-platform-purpose--executive-overview)
2. [System Architecture & Technical Internals](#2-system-architecture--technical-internals)
3. [Realms, Hierarchy, PODs, Roles & Access Matrix (`35` Roles across `8` Realms)](#3-realms-hierarchy-pods-roles--access-matrix)
4. [Citizen & Public Portal — All `14` Tabs & Omni-Tools (Purpose, Pros/Cons, Permissions, UI & Workflows)](#4-citizen--public-portal--all-14-tabs--omni-tools)
5. [Staff & Executive Admin Console — All Modules & Consoles (`40` Modules / `50` Navigation Tabs)](#5-staff--executive-admin-console--all-modules--consoles)
6. [Five Centralised Enterprise Engines & Cross-Feature Connectivity](#6-five-centralised-enterprise-engines--cross-feature-connectivity)
7. [Step-by-Step How-To Guides & End-to-End Playbooks](#7-step-by-step-how-to-guides--end-to-end-playbooks)

---

## 1. Platform Purpose & Executive Overview

**Nagrik Pulse** is a multi-tier, privacy-preserving civic grievance redressal, Ease-of-Doing-Business (MSME), BNS 2023 confidential reporting, judicial legal-aid integration, officer accountability, public works transparency, and federated analytics platform spanning Local Wards/Villages up to National Ministries.

### Why Nagrik Pulse Exists (Platform Pros vs Trade-offs)
- **Pros:**
  - **Strict Separation of Domains:** Citizen civic complaints (`intake`), Business/MSME clearances (`business`), BNS 2023 crime intelligence (`crime`), Judiciary/DLSA requests (`judiciary`), and Whistleblower disclosures (`dropbox`) live in **separate database schemas with separate PostgreSQL credentials** (`np_intake_rw`, `np_business_rw`, `np_crime_rw`, `np_judiciary_rw`, `np_dropbox_rw`).
  - **Tamper-Evident Trust:** Critical writes append asynchronously from module-local `audit_outbox` tables into a SHA-256 hash-chained `audit.ledger` verified by checkpoints (`/api/v1/audit/verify`).
  - **LEGO Modularity + Governance Safety:** Administrators can toggle non-invariant features per jurisdiction pod (`CITY` to `NATION`), while core constitutional/security controls (`platform`, `iam`, `audit`, `consent`, `agg`, `mover`, `bridge`, `mcc`, `gov`, `emergency`, `dropbox`) are **invariant** so nobody can disable audit trails or lock out platform admins.
  - **DPDP Act 2023 Privacy by Design:** Automatic PII scrubbing, AES-256-GCM field encryption, HMAC-SHA256 citizen lookup keys, `k >= 20` suppression on polls and cross-pod statistics, statutory erasure (`crypto-shredding`), and Legal Hold locks.
- **Cons / Operational Trade-offs:**
  - **Setup & Secret Management Overhead:** Running 41 isolated PostgreSQL roles, encrypted media volumes, audit signing keys, and CSRF origin rules is stricter than a single-DB monolith.
  - **Quorum Latency on Structural Changes:** Sensitive actions (toggling switchable realms, changing SLAs, debarring contractors, replaying dead letters, approving JIT access) enforce two-person/quorum or Separation-of-Duties (`NP-JIT-0002`, `NP-QUO-*`) rather than instant single-click overrides, slowing down emergency exceptions unless break-glass JIT or Super Admin is legitimately used.
  - **`k >= 20` Suppression in Small Wards:** Polls and cross-pod aggregates hide fine-grained breakdowns until at least `20` participants respond, protecting voter anonymity at the cost of immediate visibility in tiny clusters.

---

## 2. System Architecture & Technical Internals

### 2.1 Runtime Containers & Network Topology (`docker/compose.yaml`)
1. **`web` (`nginxinc/nginx-unprivileged:1.27-alpine`, port `8081`):**
   - Serves Vite static SPAs for `/` (Public Home), `/citizen/` (Citizen PWA), and `/console/` (Staff/Admin Console).
   - Redirects `/console`, `/admin`, `/admin/` -> `/console/` and `/citizen` -> `/citizen/`.
   - Reverse-proxies `/api/*`, `/healthz`, `/readyz` to `api:8080`, attaching `X-Request-Id`.
   - Enforces strict Content Security Policy (`default-src 'self'; style-src 'self'; script-src 'self'; object-src 'none'; frame-ancestors 'none'`) — zero inline CSS (`style=`) or inline `<script>`.
2. **`api` (`nagrik-pulse/api:local`, Node 22 + Fastify 5 + Zod):**
   - Enforces global `onRoute` guard (`NP-CFG-0004`: every route must explicitly declare `access` metadata: `'public'`, `'citizen'`, `'session'`, or `{ kind: 'feature', feature, action, node }`).
   - Enforces `onRequest` rate-limiting, `Origin` + `Sec-Fetch-Site` CSRF defense (`NP-CSRF-0002`, allowing `PUBLIC_ORIGIN` plus same-port HTTP loopback aliases `localhost`/`127.0.0.1`/`[::1]` in local HTTP mode), session loading, capability checks, and `x-csrf-token` validation.
3. **`worker` (`nagrik-pulse/api:local`, background scheduler):**
   - Relays module `*.audit_outbox` rows into `audit.ledger` with Ed25519/SHA-256 checkpoints, processes SLA escalation ladders, dispatches notification retries, expires interim/JIT elevated sessions (`expireJitAccess`), runs retention sweeps respecting Legal Holds, and runs cross-pod data movement sagas.
4. **`db` (`postgres:16`):**
   - Hosts **41 schemas** with **41 dedicated least-privilege PostgreSQL roles** configured by `db-roles.js` across **43 SQL migrations** (`0001`–`0043`). Write roles on `*.audit_outbox` only hold `INSERT` (using client-side `randomUUID()` `event_id` without `RETURNING`), preventing application code from altering or forging audit outbox records.
5. **`clamav` (`clamav/clamav:1.4`):**
   - Scans citizen/staff file attachments before encrypted persistence (`/var/lib/nagrik-pulse/media`). Mandatory in `NODE_ENV=production`.

### 2.2 Schema Map (`41` Live Schemas in PostgreSQL 16)
| Schema Group | Schemas & Table Count (`docker-db-1`) |
|---|---|
| **Core Governance & Security** | `platform` (32), `iam` (11), `audit` (3), `consent` (9), `public` (1) |
| **Directory, Org & HR** | `registry` (10), `org` (2), `vault` (12) |
| **Citizen Intake & Lifecycle** | `citizen` (5), `intake` (14), `case` (12), `appeal` (8), `accountability` (8), `media` (4), `notify` (8), `files` (5), `bridge` (5) |
| **Vertical Specialised Portals** | `business` (5), `crime` (4), `judiciary` (4), `emergency` (3), `dropbox` (4) |
| **Civic Participation & Works** | `forum` (15), `poll` (6), `pub` (6), `works` (12), `audit_ground` (8) |
| **Integrity, Governance & AI** | `integrity` (11), `gov` (17), `geo` (5), `party` (10), `mcc` (6), `learn` (4), `channel` (4), `intel` (5), `crisis` (4), `ai` (10) |
| **Federation & Integrations** | `agg` (4), `hub` (9), `mover` (6), `integ` (9) |

---

## 3. Realms, Hierarchy, PODs, Roles & Access Matrix

### 3.1 Realms (`8` Total; `3` Switchable)
- **Permanent Governance & Citizen Realms (cannot be switched off):** `CITIZEN`, `PLATFORM`, `GOVERNANCE`, `OPERATIONS`, `ELECTION_AUTHORITY`.
- **Switchable Realms (can be enabled/disabled by `REALM_GOVERNOR` quorum / `SUPER_ADMIN`):** `GOVERNMENT`, `PARTY`, `OBSERVER`.

### 3.2 Administrative Hierarchy (`14` Jurisdiction Levels) & Multi-Tier PODs
- **14 Hierarchy Levels (`platform.scope_nodes`):** `NATION` → `STATE` → `UNION_TERRITORY` → `DIVISION` → `DISTRICT` → `CITY` → `MUNICIPALITY` → `SUBDISTRICT` → `BLOCK` → `GRAM_PANCHAYAT` → `URBAN_BODY` → `AUTHORITY` → `WARD` → `VILLAGE`.
- **Multi-Tier POD Topology (`platform.pod_roots`, `hub.pod_roster`):** `CITY`, `DISTRICT`, `STATE`, `UNION_TERRITORY`, and `NATIONAL` PODs exchange signed telemetry via `agg`/`mover`/`hub` with parent mandate ceilings (`mandated = true` overrides child toggles).

### 3.3 All `35` Roles & Who Can Access What
| Realm | Roles | Access & Auth Rules |
|---|---|---|
| **`CITIZEN`** | `CITIZEN_ANONYMOUS`, `CITIZEN_VERIFIED` | **Cannot access** `/console/` Staff APIs (`403 NP-POL-0001`). Use `/` and `/citizen/` portals via anonymous receipt secrets (`43`-char URL-safe tokens + Proof-of-Work) or Mobile + OTP (`CITIZEN_VERIFIED`). |
| **`CITIZEN` (Staff)** | `ASSISTED_AGENT`, `NAGRIK_MITRA` | Sign into `/console/` (`LOCAL` scope). Can assist filing, view registries/public stats; `ASSISTED_AGENT` can triage assigned intake/bridge packs; **cannot** approve policies, delete entities, or access DPDP DSRs / whistleblower dropbox. |
| **`GOVERNMENT`** | `OFFICER`, `OFFICE_HEAD`, `PANCHAYAT_SECRETARY`, `ULB_COMMISSIONER`, `DEPARTMENT_HEAD`, `DISTRICT_MAGISTRATE`, `AUTHORITY_CEO`, `STATE_DEPARTMENT_HEAD`, `STATE_GRIEVANCE_CELL`, `STATE_LEADERSHIP`, `MINISTRY_NODAL_OFFICER`, `NATIONAL_LEADERSHIP`, `EMERGENCY_OPERATOR`, `CONTRACTOR`, `ELECTED_REPRESENTATIVE` | Hierarchical staff access scoped strictly to their assigned `node_id` subtree (`policy.subtree()`). Field `CONTRACTOR` / `OFFICER` view works & inbox; `DEPARTMENT_HEAD` / `DISTRICT_MAGISTRATE` / `ULB_COMMISSIONER` / `AUTHORITY_CEO` manage vacancies, notices, appeals, works sanctions, business/crime/judiciary desks, emergency & crisis response; `STATE_*` / `MINISTRY_NODAL_OFFICER` / `NATIONAL_LEADERSHIP` manage state/national hubs, cross-pod drilldowns, and officer KPIs. |
| **`PARTY`** | `PARTY_WORKER`, `PARTY_UNIT_ADMIN`, *(shared rep desk with `ELECTED_REPRESENTATIVE`)* | **Watermarked & Consent-Gated Access (`party.area_view`):** Only see citizen details after citizen consent (`party.contact_requests`). Every screen view logs an audit trail. `PARTY_UNIT_ADMIN` manages worker rosters (`party.units`) and poll drafts. **Cannot** touch citizen PII, intake queues, or accountability penalties. |
| **`ELECTION_AUTHORITY`** | `ELECTION_OFFICER`, `ELECTION_APPROVER` | Manage Model Code of Conduct (`mcc.orders`) bundles and release/hold items (`mcc.held_items`) across `DISTRICT` / `SUBDISTRICT` / `STATE` / `NATION`. |
| **`PLATFORM`** | `INTEGRITY_REVIEWER`, `MODERATOR`, `POLL_REVIEWER`, `WHISTLE_REVIEWER` | Independent oversight cells (`INTEGRITY_REVIEWER` quarantine/abuse/due-process notices; `MODERATOR` forum takedowns/appeals; `POLL_REVIEWER` poll neutrality sign-off before publication; `WHISTLE_REVIEWER` sole staff reader of encrypted `dropbox` disclosures). |
| **`OPERATIONS`** | `PLATFORM_OPERATOR` | SRE/SecOps: view/manage hierarchy, MDM, workflows, forms, AI/LLM bindings, integrations, `mover` sagas/DLQ, kill switches (`platform.kill_switch`), crisis mode, and audit verification. **Cannot** unilaterally erase DPDP data or impersonate governors. |
| **`GOVERNANCE`** | `REALM_GOVERNOR`, `COUNCIL_MEMBER`, `DATA_PROTECTION_OFFICER`, `SUPER_ADMIN` | `REALM_GOVERNOR` participates in quorum votes (`platform.change_requests`, JIT approvals, council appointments); `COUNCIL_MEMBER` runs VRF-drawn Civic Oversight Councils, meetings, cross-group votes & governance registry; `DATA_PROTECTION_OFFICER` is sole gatekeeper for DSAR exports, DPDP crypto-shredding erasure, and dual-control retention disposal; `SUPER_ADMIN` holds `mfa_exempt = true` capability (when configured) and full feature control across `IN`. |
| **`OBSERVER`** | `OBSERVER`, `CAG_AUDITOR`, `LOKAYUKTA_OFFICER` | Read-only + export oversight across accountability, officer KPIs (`accountability.officers`), works/penalties, hub dashboards, and audit ledger (`audit.ledger`). `LOKAYUKTA_OFFICER` also approves career vault reviews (`vault.records`). **Cannot** mutate operational case records or approve political change requests. |

---

## 4. Citizen & Public Portal — All `14` Tabs & Omni-Tools

### 4.0 Cross-Portal Citizen Omni-Tools
- **`LocationPicker` ([LocationPicker.tsx](file:///d:/Claude/Nagrik%20Pulse/Nagric-Pluse_code_2026-12-01/Nagric-Pluse/apps/web/src/citizen/LocationPicker.tsx)):**
  - *What it does:* Strictly enforces 3-tier location capture across Grievances, Business, Crime, and Judiciary forms: **(1) Priority 1 Device GPS** (`GET /api/v1/public/gps/resolve`) auto-selecting State → District → Sub-district/City → Ward/Village; **(2) Priority 2 India Post 6-digit PIN lookup** (`GET /api/v1/public/pincode/:pin`); **(3) Priority 3 Manual 4-level cascading dropdowns + Street/Landmark**.
  - *Why use it (Pros/Cons):* Prevents jurisdictional misrouting and spoofing; *Con:* Browser GPS prompt denial falls back to PIN/manual selection (except on strict GPS-locked ground audits).
- **`VoiceAssistant` ([VoiceAssistant.tsx](file:///d:/Claude/Nagrik%20Pulse/Nagric-Pluse_code_2026-12-01/Nagric-Pluse/apps/web/src/citizen/VoiceAssistant.tsx)):**
  - *What it does:* Conversational speech-to-workflow assistant (`/api/v1/public/voice/transcribe`, `/api/v1/public/voice/converse`) supporting **7 workflows** (Civic Grievance, Business/MSME, BNS Crime, Judiciary Legal Aid, Jan Sunwai Hearing Request, Community Poll, Ground Audit) in English & Hindi. Captures microphone audio or typed speech, asks clarifying follow-up questions (location, department, details), and pre-fills or directly submits the target workflow.
  - *Pros/Cons:* Zero-literacy/hands-free intake; *Con:* Accuracy depends on browser microphone permission and active Local Whisper/SLM/LLM provider binding.
- **Themes & Accessibility:** Public masthead offers switchable high-contrast themes, bilingual English/Hindi toggle (`locale`), and repeatable interactive tour (`Take a Tour`).

### 4.1 Tab 1: File & Track Civic Grievances (`#complaints`, module `intake` + `appeal` + `bridge`)
- **What it does & Purpose:** Core public grievance filing & tracking portal for civic services (water, roads, sanitation, revenue certificates, municipal services, etc.).
- **Pros / Cons:** *Pros:* Supports named verified filing (Mobile OTP), `100%` anonymous filing with a `43`-character URL-safe receipt secret (`NP_...`), "Add My Voice" duplicate support (`POST /api/v1/intake/grievances/:id/support`), PoW bot protection (`x-pow`), evidence upload with EXIF stripping & ClamAV scan, SLA tracking, statutory appeals (`appeal`), and citizen-carried bridge packs (`bridge`). *Cons:* Losing an anonymous 43-char secret makes recovery impossible by design (server stores only SHA-256 hash).
- **Who can use / Cannot:** *Any public visitor* (anonymous + PoW) or *signed-in `CITIZEN_VERIFIED`*. Staff cannot file as fake verified citizens using their staff session cookie.
- **UI & Workflow:** Pick jurisdiction (`LocationPicker`), select Organization/Service (`public/entities`, `public/services`, Service Guide SLA preview), upload evidence (`media/uploads`), solve PoW cleanly in background, submit -> receive reference `NP-D144-...` + receipt secret -> track status timeline (`NEW` → `ACKNOWLEDGED` → `IN_PROGRESS` / `SLA_PAUSED` → `RESOLVED` → `CLOSED`, `REJECTED`, `MERGED`, `TRANSFERRED`) -> confirm closure or file 1st/2nd statutory appeal (`MineExtras`).
- **Connectivity:** Feeds `intake.grievances` → `case.assignments` → `appeal.appeals` → `accountability` KPI rollups → `pub.action_records` → `analytics`.

### 4.2 Tab 2: Business & MSME Ease-of-Doing-Business (`#business`, module `business`)
- **What it does & Purpose:** Completely segregated workflow and database schema (`business`) for traders, startups, factories, and MSMEs.
- **Pros / Cons:** *Pros:* Isolates commercial disputes (GST RFD-01 refunds, CBDT Sec 80-IAC, Customs/ICEGATE, Fire NOC, UPPCB Pollution CTE/CTO, Municipal Trade License, Industrial Land, MSEFC Delayed Payments) with INR financial impact tracking, GSTIN/Udyam/CIN metadata, dedicated inspection dates, and clarification loop. *Cons:* Public dashboard masks claimant identity while exposing category-level overdue SLA bottlenecks.
- **Who can use / Cannot:** Unauthenticated business filers (receipt secret tracking), signed-in `CITIZEN_VERIFIED` business owners (`business/my-cases`, `business/profiles`), and `GOVERNMENT` commercial officers in `/console/#business`. Non-authorized roles (e.g., `PARTY_WORKER`, `MODERATOR`) cannot view/transition cases.
- **UI & Workflow:** Displays public EoDB KPIs & category chart (`GET /api/v1/business/dashboard/public`) → Filing form with Enterprise Type, Category SLA preview, Financial Impact (INR), LocationPicker, optional Friction/Bribery indicator → Tracker by `BIZ-...` reference or 43-char secret → Reply to Officer Clarification (`POST /api/v1/business/cases/:id/clarification`) → Confirm Closure (`confirm-closure`).

### 4.3 Tab 3: BNS 2023 Crime & Suspicious Activity Desk (`#crime`, module `crime`)
- **What it does & Purpose:** Confidential crime and vigilance reporting aligned to **Bharatiya Nyaya Sanhita (BNS 2023)** chapters/sections across Law Enforcement & Regulatory agencies (`STATE_POLICE`, `CYBER_CELL_1930`, `ACB_VIGILANCE`, `NARCOTICS_NCB`, `EOW`, `CUSTOMS_DRI_GST_INT`, `FOREST_WILDLIFE`, `WOMEN_CHILD_181`, `FOOD_SAFETY_FSSAI`, `STF`, etc.).
- **Pros / Cons:** *Pros:* Three privacy tiers — **`ANONYMOUS`**, **`SEMI_ANONYMOUS`** (AES-256-GCM encrypted reporter contact sealed in `crime.reports`, accessible only by authorized officers under audit), and **`FULL_DETAILS`** (with Witness Protection flag) + Urgency levels (`IMMEDIATE_THREAT` / `HIGH` / `STANDARD`). *Cons:* Anonymous reports cannot receive outbound phone calls unless the reporter returns with their `BNS-...` secret via `POST /api/v1/crime/reports/:id/follow-up`.
- **Who can use / Cannot:** Anyone may file publicly (`POST /api/v1/crime/reports`); receipt secret holders can send encrypted follow-up notes; only police/collectorate/integrity roles see full triage in `/console/#crime`. Citizens can view sanitized aggregate counts (`crime/dashboard/public`), never individual victims/informants.

### 4.4 Tab 4: Judiciary, e-Courts & DLSA Legal Aid (`#judiciary`, module `judiciary` + `appeal`)
- **What it does & Purpose:** Bridges citizens to **16+ courts/tribunals** (Supreme Court, High Courts, District & Sessions, Gram Nyayalaya, Lok Adalat, NCDRC, NGT, UP-RERA, NALSA/DLSA `15100`) and surfaces platform pendency/disposal telemetry.
- **Pros / Cons:** *Pros:* Single portal for Free Legal Aid (DLSA), Lok Adalat referral, Certified Copy delay complaints, e-Courts filing help, and BNS Victim Compensation (`JUD-...`). *Cons:* Does not directly mutate external e-Courts NJDG judicial orders; operates as an integrated facilitation/legal-aid gateway (`integ.sources` `LINK_ONLY` / tracking).
- **Who can use / Cannot:** Public visitors browse court directories & aggregate stats (`GET /api/v1/judiciary/dashboard`) and file legal-aid requests (`POST /api/v1/judiciary/requests`); DLSA/Magistrate officers manage assignments & statuses (`PANEL_LAWYER_ASSIGNED` → `SCHEDULED` → `RESOLVED`) in `/console/#judiciary`.

### 4.5 Tab 5: My Portal & Nearby Activity (`#myportal`, modules `citizen`, `files`, `party`)
- **What it does & Purpose:** Personalized citizen workspace (`CITIZEN_VERIFIED` via Mobile OTP).
- **UI & Workflow:** Sign in via Mobile + OTP (`/api/v1/citizen/otp/request`, `verify`) → View all personal grievances (`citizen/grievances`), Application File Tracker (`files/applications` across e-District / Nivesh Mitra / e-Nagarseva desk visits), nearby ward complaints/heatmap (`NearbyPage`), and approve/decline Political/Representative contact requests (`ContactRequestsBox` enforcing opt-in privacy before `PARTY_WORKER` sees contact details).

### 4.6 Tab 6: Civic Discussion Forum & Ward Needs (`#forum`, module `forum`)
- **What it does & Purpose:** Open civic discussion threads, formal questions to named offices (`forum.formal_questions`), public promise tracker (`forum.promises`), and **Ward Need Prioritization** (`forum.needs`).
- **Pros / Cons:** *Pros:* Structured civic deliberation backed by independent moderation (`forum.moderation`) and citizen upvotes (`support`); *Con:* Unverified visitors can browse and ask/support depending on rate limits, while formal moderation appeals enforce queue review rather than instant re-instatement.

### 4.7 Tab 7: Community Civic Polls & Jan Sunwai Hearings (`#polls`, modules `poll` + `forum`)
- **What it does & Purpose:** Dual civic democracy hub: **(A) Community Polls** where citizens open ward/district polls and residents vote (`GPS`-verified or area-selected) with strict **`k >= 20` anonymization threshold** before results publish (`NP-POLL-*`), and **(B) Jan Sunwai Public Hearing Requests** where citizens request a hearing from a specific department/ministry with **preferred & alternate date/time slots** checked live against `GET /api/v1/public/hearings/slots`. **Speaking slot bookings were deliberately removed** (`POST /api/v1/forum/hearings/:id/book` returns `410 NP-FORUM-0003`: Jan Sunwais follow an open-floor format).
- **Pros / Cons:** *Pros:* Prevents double-booked hearings (`NP-JAN-0002`), past-date requests (`NP-JAN-0001`), and coerced ballot-counting on small voter pools (`k >= 20`); *Con:* Poll neutrality requires `POLL_REVIEWER` / `COUNCIL_MEMBER` sign-off unless flagged as citizen community poll review.

### 4.8 Tab 8: Ground-Truthing & Village Scheme Checks (`#ground`, module `audit_ground`)
- **What it does & Purpose:** GPS-locked citizen field auditing of public infrastructure works and public schemes (`PDS_RATION`, `JAL_JEEVAN`, `PENSION`).
- **Pros / Cons:** *Pros:* Enforces **strict live device GPS geofencing (`distanceM`) + camera/video evidence + cryptographic nullifier hash** so nobody can submit fake off-site reviews or ballot-stuff Reality Scores (`0–100` mapped to `OK`, `DISPUTED`, `RED_FLAG`). *Cons:* Cannot submit works ground verification without granting device GPS (`LocationPicker` GPS lock required).

### 4.9 Tab 9: Public Works & Detailed Contractor Dossier (`#works`, module `works`)
- **What it does & Purpose:** Full public transparency ledger of civic contracts (`PWD`, `JAL_NIGAM`, `SLR`, etc.), milestones, Defect Liability Period (DLP) defects, portal sync status (`eGramSwaraj`, `PMGSY OMMAS`, `GeM/CPPP`, `State PWD` via `/api/v1/works/sync-portals`), and contractor debarments/sanctions.
- **Pros / Cons:** *Pros:* Exposes exact sanctioned budgets, contractors, debarment orders, and linked ground-truth reality scores in one place, allowing citizens to click directly into GPS-verified ground inspection.

### 4.10 Tab 10: Official Accountability, Lifecycle, Financials & Public Tips (`#accountability`, modules `accountability`, `vault`, `pub`, `integrity`)
- **What it does & Purpose:** Public accountability scorecard for departments, **Top-10 Issue Categories**, official career lifecycle snapshots (`EMP-...`), **Declared Annual Financial Assets/Liabilities Disclosures (`CA_VERIFIED` / `CAG_FLAGGED`)**, Citizen Commendations (`POST /api/v1/pub/commendations`), and Public Whistleblower/Asset Tips with evidence uploads (`POST /api/v1/public/officials/:oid/tips`) + anti-retaliation reporting.
- **Pros / Cons:** *Pros:* Gives citizens direct visibility to both commend honest officers and attach documentary evidence against undeclared assets; *Con:* Submitted tips enter `UNDER_REVIEW` inside oversight/vigilance queues before affecting official records (protecting officers against malicious unverified defamation).

### 4.11 Tab 11: Public Transparency Hub (`#transparency`, modules `pub`, `bridge`, `gov`)
- **What it does & Purpose:** Unified civic scorecard showing "You Said, We Did" (`pub.action_records`), Statutory Penalty Register (`pub` / `accountability`), Unanswered Official Channel Ledger (`bridge.unanswered` vs CPGRAMS / State portals), Office Charters (`registry`), Notified Service Guides, and Integrity Abuse/Quarantine Transparency Summary (`public/transparency/overview`).

### 4.12 Tab 12: Emergency 112 / 108 Fast Lane (`#emergency`, module `emergency`)
- **What it does & Purpose:** Direct one-tap emergency helpline launcher (`tel:112`, `tel:108`) on mobile/native phone apps + browser **Control-Room Voice Dispatch / Emergency Dispatch Event** (`POST /api/v1/emergency/dispatch`) attaching live GPS coordinates for `EMERGENCY_OPERATOR` triage in `/console/#emergency`.
- **Pros / Cons:** *Pros:* Works even when signed out, prioritizing life safety with native `tel:` dialing + instant GPS CAD ticket creation; *Con:* Desktop browsers without telephony handlers route through the control-room dispatch modal rather than carrier dialing.

### 4.13 Tab 13: Encrypted Whistleblower Dropbox (`#dropbox`, module `dropbox`)
- **What it does & Purpose:** Zero-identity, end-to-end encrypted (`AES-256-GCM`) disclosure dropbox for severe **CORRUPTION**, **RETALIATION**, or procurement fraud (`POST /api/v1/dropbox/reports`). Generates a one-time `43`-character receipt secret for anonymous two-way messaging (`POST /api/v1/dropbox/thread`, `/dropbox/messages`).
- **Who can use / Cannot:** Anyone can submit anonymously; **ONLY `WHISTLE_REVIEWER` and `SUPER_ADMIN`** (`dropbox.reports`) can decrypt and respond in `/console/#dropbox` — regular officers, DMs, department heads, and party roles are completely isolated (`403 NP-POL-0001`).

### 4.14 Tab 14: DPDP Data Rights, Privacy & Platform Charter (`#privacy`, module `consent`)
- **What it does & Purpose:** Enforces DPDP Act 2023 rights: view Privacy Notice (`consent/notice`), manage opt-in consents (`privacy/consents`), export personal data (`privacy/export` & anonymous `receipt/export`), nominate an authorized representative, request full **Erasure / Crypto-Shredding** (`privacy/requests` / `receipt/erase`), file complaints about the platform itself (`platform-complaints`), and inspect the immutable Data Trust Charter (`public/data-trust-charter`).

---

## 5. Staff & Executive Admin Console — All `40` Modules & `50` Navigation Tabs (`/console/`)

The Staff & Executive Admin Console ([App.tsx](file:///d:/Claude/Nagrik%20Pulse/Nagric-Pluse_code_2026-12-01/Nagric-Pluse/apps/web/src/App.tsx)) is **100% capability-driven**: upon sign-in (`/api/v1/auth/session` + `/api/v1/capabilities?nodeId=...`), the left sidebar shows the user's role assignments & jurisdiction tree, the header displays a **Searchable Jurisdiction Switcher**, **Notification Bell** (`/api/v1/notify/in-app`), **Take a Tour**, **Language Switch (HI/EN)**, and renders **only** the tabs authorized for that user's roles at the selected `nodeId`.

### 5.1 Executive BI, Hierarchy, HR & Access Governance Consoles (`0042`–`0043` Upgrades)

1. **Analytics & BI Dashboard (`#analytics` · `AnalyticsConsole.tsx`)**
   - *Features checked:* `agg.metrics` (`view`) OR `case.inbox` (`view`) OR `platform.modules` (`view`).
   - *What it does & Purpose:* Live KPI intelligence across grievances, Business/MSME, BNS Crime, Judiciary, Officer Workload, Vacancies, Appeals, Penalties, Works Reality Scores, and JIT Events.
   - *What users see & do:* View `20+` live KPIs (`/api/v1/analytics/overview`), SVG Bar/Line/Donut charts, switch **all `12` Top-10 / Bottom-10 Rankings** (`/api/v1/analytics/top10` across departments, officers, bottlenecks, districts, contractors), trigger **CSV / OOXML XLSX (`PK`) / Binary PDF (`%PDF-`) / JSON** exports (`/api/v1/analytics/export`), print reports (`@media print`), and manage scheduled reports (`/api/v1/analytics/scheduled-reports`).
   - *Pros / Cons:* *Pros:* Zero hardcoded numbers; genuine binary exports & role/scope filtering. *Cons:* Cross-pod cells respect `k >= 20` anonymization floors.

2. **Administrative Hierarchy & POD Manager (`#hierarchy` · `EnterpriseConsoles.tsx` · Feature `platform.scope`)**
   - *Who can use / Cannot:* All `35` staff roles can `view` their subtree; `create/update` allowed for `DISTRICT_MAGISTRATE`, `STATE_LEADERSHIP`, `NATIONAL_LEADERSHIP`, `REALM_GOVERNOR`, `PLATFORM_OPERATOR`, `SUPER_ADMIN`; `delete` restricted to `REALM_GOVERNOR`, `PLATFORM_OPERATOR`, `SUPER_ADMIN`. Citizens blocked (`403`).
   - *What it does & What users see:* Add/edit/activate/deactivate/reassign organizational entities across all `14` levels (`/api/v1/platform/hierarchy/nodes`, `/:id`, `/:id/status`), view historical boundary changes (`/api/v1/platform/hierarchy/history`), and prevent orphan/circular parent loops without touching historical grievances.

3. **Officer Directory, Workload & Recruitment Vacancies (`#officers` & `#workload` · `EnterpriseConsoles.tsx` / `Phase6.tsx` · Features `vault.officers`, `registry.vacancies`, `case.workload`)**
   - *Who can use / Cannot:* All staff can `view` workload summary (`case.workload`, `vault.officers`); officer lifecycle & posting edits require `DEPARTMENT_HEAD`, `DISTRICT_MAGISTRATE`, `STATE_*`, `NATIONAL_LEADERSHIP`, `PLATFORM_OPERATOR`, or `SUPER_ADMIN`; vacancy `approve`/`export` requires `STATE_LEADERSHIP`, `NATIONAL_LEADERSHIP`, or `SUPER_ADMIN`.
   - *What it does & UI:* Tracks Officer Profiles (`/api/v1/officers` — EMP ID, designation, department, ministry, tenure, additional charges, transfer history), Workload Bottlenecks (`/api/v1/officers/workload-dashboard` showing Sanctioned vs Filled vs Vacant vs Advertised vs Pending Cases across Grievances/Business/Crime/Judiciary), and **Vacancy Announcements** (`/api/v1/registry/vacancies` across `ANNOUNCED` → `APPLICATION` → `EXAMINATION` → `INTERVIEW` → `FILLED`).
   - *Connectivity:* Linked directly to `registry.posts` (detecting vacant appeal/case posts), `accountability` KPIs, and Public Accountability disclosures.

4. **Access Governance, ABAC & Break-Glass JIT (`#access` · `EnterpriseConsoles.tsx` · Features `iam.jit`, `iam.users`)**
   - *Who can use / Cannot:* All staff can `view` own requests; `OFFICER`/`OFFICE_HEAD`/`DEPARTMENT_HEAD`/`DISTRICT_MAGISTRATE`/`REALM_GOVERNOR`/`SUPER_ADMIN` can submit JIT requests; `approve` requires `DISTRICT_MAGISTRATE` / `REALM_GOVERNOR` / `DATA_PROTECTION_OFFICER` / `SUPER_ADMIN` at root scope (`IN`), with **Separation of Duties (`NP-JIT-0002`) strictly blocking self-approval**.
   - *What users see & do:* Request time-bound (`15m–1440m`) elevated/break-glass access with mandatory reason & justification (`NP-JIT-0001`), approve/reject peer requests, revoke active grants early, run post-access reviews (`/api/v1/iam/jit-requests/:id/post-review`), manage ABAC attributes (`/api/v1/iam/attributes/:id`), and audit the immutable Approval Register (`/api/v1/iam/approval-register`).

5. **Five Enterprise Engines & AI Architecture Studio (`#engines` · `EnterpriseConsoles.tsx` · Features `platform.mdm`, `platform.workflows`, `platform.forms`, `ai.admin`)**
   - *Who can use / Cannot:* Staff view catalog records; MDM & Form writes require `DISTRICT_MAGISTRATE`, `REALM_GOVERNOR`, `PLATFORM_OPERATOR`, or `SUPER_ADMIN`; Workflow `approve` requires `REALM_GOVERNOR` / `SUPER_ADMIN`.
   - *What users see & do:* Manage canonical MDM records & non-destructive merges, create/validate/activate Visual DAG Workflows, design versioned Forms, configure Notification Templates/Rules, run **Live DB + Manifest Architecture Scan** (`POST /api/v1/ai/architecture/scan`), inspect **Interactive SVG DFDs** (`/api/v1/ai/architecture/diagrams`), and submit Change Impact Analysis plans through the 4-stage Approval Gate.

---

### 5.2 LEGO Modules, Policy Governance, Users & Security Operations

| Tab ID & Component | Module / Feature(s) | Purpose, UI & Workflow | Who Can / Cannot Use |
|---|---|---|---|
| **`modules`** (`Modules.tsx`) | `platform.modules` | **LEGO Switchboard & City/State/National POD Settings:** Enable/disable/inherit non-invariant modules (`intake`, `business`, `works`, etc.) per pod, inspect dependency mandates & switchable realms. | `REALM_GOVERNOR`, `PLATFORM_OPERATOR`, `OBSERVER`, `DPO`, `DM`, `STATE_*`, `NATIONAL_*` (`view`); `SUPER_ADMIN` (`view, update` direct toggle) or via Quorum Change Requests. |
| **`simulator`** (`Phase6.tsx`) | `platform.modules` (`platform.simulations`) | **Policy Impact Simulator & Conflict Detector:** Simulate financial/SLA/stakeholder impacts (`save: true`), promote `DRAFT` → `APPROVED` → `IMPLEMENTED`, run side-by-side Scenario Compare (`/api/v1/platform/simulations/compare`), and detect LEGO policy conflicts (`/api/v1/platform/conflicts`). | Read/create/compare scoped to `platform.modules`; citizens blocked. |
| **`changes`** (`Changes.tsx`) & **`coverage`** (`Phase5.tsx`) | `platform.change_requests`, `lgd` (`coverage`) | **Quorum Governance & LGD District Coverage:** Propose structural changes (`REALM`, `SLA`, `ROLE_GRANT`, `USER_DISABLE`, `AI_MODEL`), cast multi-governor quorum votes (`/api/v1/change-requests/:id/votes`), and monitor Local Government Directory (`LGD`) sync coverage (`/api/v1/platform/coverage`). | `REALM_GOVERNOR` & `SUPER_ADMIN` (`view, create, approve`); `OBSERVER` & `DPO` (`view`). Single governor cannot bypass quorum threshold. |
| **`users`** (`Users.tsx`) | `iam.users` | **Staff Account Directory:** Inspect staff accounts, role assignments, 2FA/Passkey enrollment status, create staff accounts (`/api/v1/users`), or initiate quorum-gated disablement of oversight users (`/api/v1/users/:id/disable`). | `REALM_GOVERNOR` & `SUPER_ADMIN` (`view, create, update`); `PLATFORM_OPERATOR`, `DPO`, `OBSERVER` (`view`). |
| **`kill`** (`Kill.tsx`) | `platform.kill_switch` | **Emergency Circuit Breaker:** Halt compromised AI models, connectors, or non-invariant workflows (`POST /api/v1/kill-switches`, `/:id/clear`). | `PLATFORM_OPERATOR` & `SUPER_ADMIN` (`view, special`); `REALM_GOVERNOR` & `OBSERVER` (`view`). |
| **`audit`** (`Audit.tsx`) | `audit.ledger` | **Tamper-Evident Audit Ledger & Verifier:** Browse immutable events, check Audit Coverage metrics (`/api/v1/audit/coverage`), run full SHA-256 hash-chain verification (`/api/v1/audit/verify`), and export signed CSV/JSON bundles (`/api/v1/audit/export`). | **Strictly Oversight:** `OBSERVER`, `DPO`, `REALM_GOVERNOR`, `PLATFORM_OPERATOR`, `SUPER_ADMIN`. Regular officers/party workers blocked (`403`). |
| **`sessions`** (`Sessions.tsx`, `Phase5.tsx`) | `session` (all authenticated staff) | **Account Security, Passkeys & Delegations:** View active sessions, revoke sessions, change password, manage WebAuthn Passkeys (`/api/v1/auth/passkeys/*`), and create/revoke "Acting-For" Delegations (`/api/v1/iam/delegations`). | Every signed-in staff user for their own account/delegations. |
| **`docs`** (`DocsPortal.tsx`) | Public/Staff Reference | **Interactive Architecture & Error Dictionary:** Built-in platform architecture notes, 5 engines guide, user manual, and filterable live error code catalog (`/api/v1/public/error-codes`). | Every signed-in staff user. |

---

### 5.3 Registry, Directories, Service Delivery & Case Operations

| Tab ID & Component | Module / Feature(s) | Purpose, UI & Workflow | Who Can / Cannot Use |
|---|---|---|---|
| **`registry`** & **`offices`** (`Registry.tsx`, `Phase5.tsx`) | `registry.offices`, `registry.posts`, `registry.services`, `registry.vacancies` | **Notified Services, Offices & Posts:** CRUD offices, sanctioned posts & acting holders (catching vacant posts gracefully on escalation/appeals), notified Citizen Charter services & SLA days, geofence radius (`registry/services/:id/geofence`), office charters, and office ownership claims (`/api/v1/registry/office-claims`). | All staff (`view`); `OFFICE_HEAD` (`create, update`); `DEPARTMENT_HEAD`, `DM`, `AUTHORITY_CEO`, `SUPER_ADMIN` (`create, update, delete`). |
| **`org`** (`Org.tsx`) | `org.directory` | **Departments, Ministries & Authorities:** Manage canonical ministries/departments/ULBs (`/api/v1/org/entities`), toggle `includeInactive`, and restore deactivated units (`/:id/restore`). | Same hierarchy write guard as `registry`. |
| **`classification`** (`Classification.tsx`) | `platform.scope` | **Classification Axes & Values:** Inspect and add taxonomy values (`orgEntityKind`, policing models, issue categories via `/api/v1/platform/classifications/values`). | Viewable by all staff; taxonomy updates governed by DM/Governor/Platform Operator/Super Admin. |
| **`intake`** (`Grievances.tsx`) | `intake.grievances` | **Intake Queue & Triage:** View jurisdiction grievances, inspect PII-scrubbed summaries, request sealed contact access log, pause/resume SLA awaiting citizen documents (`/pause`, `/resume`), mark duplicates/merges, and view evidence via short-lived signed URLs (`media/:id/link`). | Viewable by operational/oversight staff; `update` granted to `ASSISTED_AGENT`, `OFFICER`, `OFFICE_HEAD`, `DEPARTMENT_HEAD`, `DM`, `AUTHORITY_CEO`, `SUPER_ADMIN`. |
| **`case`** (`CaseInbox.tsx`) & **`ladder`** (`Phase5.tsx`) | `case.inbox`, `case.assignments`, `case.escalation_ladder`, `case.transfers`, `case.partners` | **Case Execution Engine:** Assign officers (`/api/v1/case/assignments`), add Joint Partner departments (`/partners`), transition states with **Geofenced Closure Proof** (`case/grievances/:id`), configure custom Escalation Ladders (`/api/v1/case/escalation-ladder`), escalate cross-pod (`/transfer`), and record Lokayukta/external referrals (`/external-referrals`). | Operational staff assign & execute; `case.escalation_ladder` (`create`) requires `DM`, `STATE_LEADERSHIP`, `SUPER_ADMIN`; `case.transfers` requires `DM`, `STATE_*`, `MINISTRY_*`, `NATIONAL_*`, `SUPER_ADMIN`. |
| **`appeals`** (`Phase5.tsx`) | `appeal.appeals`, `appeal.rules` | **1st & 2nd Statutory Appeals:** Configure service appeal rules & windows (`/api/v1/appeal/rules/:serviceId`), schedule hearings (`/:id/hearings`), issue formal appellate orders awarding penalties/compensation (`/:id/order`), and publish redacted orders to public register. | All staff `view`; `update` restricted to `OFFICE_HEAD`, `DEPARTMENT_HEAD`, `DM`, `AUTHORITY_CEO`, `SUPER_ADMIN`; rule creation `DEPARTMENT_HEAD`, `DM`, `SUPER_ADMIN`. |
| **`bridge`** (`Phase6.tsx`) | `bridge.channels`, `bridge.packs`, `bridge.unanswered` | **Citizen-Carried External Bridge (CPGRAMS / State Portals):** Maintain official cited channels, track citizen-generated escalation packs (`/bridge/packs`), record external reference IDs, and log responses vs overdue unanswered channels. | All staff & `ASSISTED_AGENT` (`create/update` packs); citizens see public unanswered scoreboard. |
| **`files`** (`Phase8.tsx`) | `files.applications` | **Citizen Application Desk-Transit Tracker:** Ingest & update multi-step service applications (`e-District`, `Nivesh Mitra`, `e-Nagarseva`) and desk visit timestamps (`/files/applications/:id/visits`). | All staff `view`; operational government roles `create/update`. |

---

### 5.4 Accountability, Specialized Portals, Integrity, Oversight & Works

| Tab ID & Component | Module / Feature(s) | Purpose, UI & Workflow | Who Can / Cannot Use |
|---|---|---|---|
| **`accountability`** (`Accountability.tsx`) | `accountability.dashboard`, `.officers`, `.notices`, `.pulls` | **Performance KPIs & Due-Process Notices:** Evidence-gated officer metrics, **Top-10 Issue Breakdown**, SLA alerts, **Due-Process Show-Cause Notices** (issue → officer reply → independent `INTEGRITY_REVIEWER` review → appeal), and logged **Leadership Data Pulls** (`accountability/pulls`). | Dashboard `view` for all staff; officer-level drilldown restricted to `DEPARTMENT_HEAD+`, oversight (`CAG_AUDITOR`, `LOKAYUKTA_OFFICER`, `COUNCIL_MEMBER`, `INTEGRITY_REVIEWER`, `WHISTLE_REVIEWER`, `OBSERVER`). Due-process notice `approve` strictly requires `INTEGRITY_REVIEWER` / `SUPER_ADMIN`. |
| **`vault`** (`Phase9.tsx`) | `vault.records`, `.transfers`, `.officers` | **Official Career Vault & Disclosures:** Immutable SHA-256 hash-chained service records (`/api/v1/vault/officials/:oid/record`), employee right-of-reply (`/replies`), asset disclosures (`/disclosures`), public tip review queue (`/vault/tips/:id/review`), and Merkle HRMS transfers (`/vault/transfers`). Every access to a sealed OID logs to `access-log`. | `STATE_*` / `NATIONAL_*` / `INTEGRITY_REVIEWER` / `WHISTLE_REVIEWER` / `LOKAYUKTA_OFFICER` / `SUPER_ADMIN` (`approve`); access audited. |
| **`business`** (`ExtensionPages.tsx`) | `business.cases` | **Commercial / MSME Case Console:** Dedicated MSME dashboard (`/api/v1/business/console/dashboard`), category filters, inspection date scheduling, clarification requests, and guarded state transitions (`SUBMITTED` → `SCRUTINY` → `INSPECTION_SCHEDULED` → `DEPARTMENT_ACTION` → `RESOLVED` → `CLOSED` / `REJECTED`). | Commercial/Government officers (`OFFICER` through `NATIONAL_LEADERSHIP`, `ULB_COMMISSIONER`, `AUTHORITY_CEO`, `SUPER_ADMIN`). Non-govt roles blocked (`403`). |
| **`crime`** (`ExtensionPages.tsx`) | `crime.reports` | **BNS 2023 Confidental Triage Console:** Review incoming BNS tips across disclosure modes (`ANONYMOUS`, `SEMI_ANONYMOUS`, `FULL_DETAILS`), assign law-enforcement tracking references, and transition investigation statuses. | Government officers/magistrates, `EMERGENCY_OPERATOR`, `INTEGRITY_REVIEWER`, `WHISTLE_REVIEWER`, `SUPER_ADMIN`. Citizens & Party roles blocked. |
| **`judiciary`** (`ExtensionPages.tsx`) | `judiciary.portal` | **Judicial Liaison & DLSA Console:** Review incoming citizen Legal Aid, Lok Adalat, and Certified Copy requests and update `PANEL_LAWYER_ASSIGNED` / `SCHEDULED` / `RESOLVED` statuses. | `OFFICER`, `OFFICE_HEAD`, `DM`, `STATE_LEADERSHIP`, `NATIONAL_LEADERSHIP`, `SUPER_ADMIN`. |
| **`works`** (`Phase8.tsx`) | `works.contracts`, `.inspections`, `.sanctions` | **Contracts, Milestones, Inspections & Debarments:** Manage contracts, milestones, DLP defects, geo-tagged staff inspections, **Portal Sync** (`eGramSwaraj`/`PMGSY`/`GeM`/`PWD`), and **Dual-Control Financial Penalties & Contractor Debarment** (`/debar`, `debarments/:id/approve`). | `OFFICE_HEAD`/`PANCHAYAT_SECRETARY`/`ULB_COMMISSIONER`/`DEPARTMENT_HEAD`/`DM`/`AUTHORITY_CEO`/`SUPER_ADMIN` (`create/update`); sanctions `approve` restricted to senior officers (`OFFICE_HEAD`, `DEPT_HEAD`, `DM`, `STATE_DEPT_HEAD`, `SUPER_ADMIN`). |
| **`ground`** (`Phase8.tsx`) | `audit_ground.tasks`, `.social_audits` | **Ground-Truthing & Gram Sabha Social Audits:** Publish ground inspection tasks linked to works, review nullified GPS crowd verdicts (`realityScore`), facilitate social audits, and log Gram Sabha findings. | `OFFICE_HEAD`, `PANCHAYAT_SECRETARY`, `ULB_COMMISSIONER`, `DEPT_HEAD`, `DM`, `INTEGRITY_REVIEWER`, `COUNCIL_MEMBER`, `SUPER_ADMIN`. |
| **`integrity`** (`Phase8.tsx`) | `integrity.clusters`, `.labels`, `.retaliation` | **Anti-Gamification, Abuse & Retaliation Watch:** Detect coordinated campaign clusters (`/clusters`), quarantine abusive targets, review public/staff harassment & anti-retaliation alerts (`/retaliation`). | Strictly `INTEGRITY_REVIEWER`, `WHISTLE_REVIEWER`, `SUPER_ADMIN` (`view` for `OBSERVER`/`DM`). |
| **`emergency`** (`Phase8.tsx`) | `emergency.events` | **112/108 Dispatch Monitor:** Live triage queue for citizen GPS emergency dispatches, assignment, and resolution outcomes. | `EMERGENCY_OPERATOR`, `DM`, `OFFICE_HEAD`, `OFFICER`, `SUPER_ADMIN` (`view` for `STATE_GRIEVANCE_CELL`/`OBSERVER`). |
| **`dropbox`** (`Phase8.tsx`) | `dropbox.reports` | **Encrypted Whistleblower Cell Mailbox:** Decrypt two-way whistleblower disclosures (`AES-256-GCM`), reply safely using receipt linkage without knowing reporter identity, and escalate internally. | **ONLY `WHISTLE_REVIEWER` & `SUPER_ADMIN`**. All other roles strictly blocked (`403`). |

---

### 5.5 Civic Spaces, Elections, Party, Federation, AI & Crisis Modules

| Tab ID & Component | Module / Feature(s) | Purpose, UI & Workflow | Who Can / Cannot Use |
|---|---|---|---|
| **`forum`** (`Phase7.tsx`) | `forum.threads`, `.moderation`, `.hearings` | **Forum, Moderation & Jan Sunwai Scheduler:** Answer citizen formal questions, publish official promises, run independent moderation takedown/appeal decisions, **Approve / Schedule / Reschedule / Decline Jan Sunwai requests** (with anti-double-booking slot validation). | Answers/Hearings by Govt officers/representatives/`ULB`/`PANCHAYAT`; Moderation strictly `MODERATOR`, `INTEGRITY_REVIEWER`, `SUPER_ADMIN`. |
| **`polls`** (`Phase9.tsx`) | `poll.manage` | **Civic Poll Neutrality & Publishing:** Create district/state polls, conduct mandatory **Neutrality Sign-Off** (`/polls/:id/review`), close polls, and publish results only where cohort size `>= 20`. | `DM`, `STATE_*`, `NATIONAL_*`, `PARTY_UNIT_ADMIN` can draft; **`POLL_REVIEWER`, `COUNCIL_MEMBER`, `SUPER_ADMIN` approve neutrality**. |
| **`pub`** (`Phase9.tsx`) | `pub.actions` | **"You Said, We Did" & Public Snapshots:** Publish closed-loop resolution stories and verified public scorecards shown on citizen `/#transparency`. | `OFFICE_HEAD`, `PANCHAYAT_SECRETARY`, `ULB_COMMISSIONER`, `DEPT_HEAD`, `DM`, `STATE_*`, `NATIONAL_*`, `SUPER_ADMIN`. |
| **`gov`** (`Phase7.tsx`) | `gov.councils`, `.appointments`, `.registry` | **Civic Oversight Councils:** Manage Citizen Charters, VRF random lot member draws, Meetings & Quorum Attendance tracking (`NP-COC-0001`), Cross-Group Majority Votes & Vote Corrections, Action Item Trackers, and Governance Policy/Circular Registry. | `COUNCIL_MEMBER` & `REALM_GOVERNOR` & `SUPER_ADMIN`; Governance Registry writes scoped to `DM`, `STATE_LEADERSHIP`, `NATIONAL_LEADERSHIP`, `REALM_GOVERNOR`, `SUPER_ADMIN`. |
| **`geo`** (`Phase7.tsx`) | `geo.areas`, `.representatives` | **Constituency & Elected Representatives Overlay:** Map MP/MLA/Ward constituencies overlapping administrative nodes and maintain official representative directories. | All staff (`view`); managed cleanly alongside `platform.scope`. |
| **`party`** (`Phase7.tsx`) | `party.units`, `.area_view`, `.escalations` | **Party Cadre, Watermarked Area View & Rep Escalation Desk:** Manage party units/workers/CSV export (`PARTY_UNIT_ADMIN`), request citizen contact consent, inspect watermarked aggregated metrics (`party/audit-views`), and escalate constituent cases (`ELECTED_REPRESENTATIVE` + `DM`). | Scoped strictly to `PARTY` realm (`PARTY_WORKER`, `PARTY_UNIT_ADMIN`), `ELECTED_REPRESENTATIVE`, `DM`, `REALM_GOVERNOR`, `OBSERVER`, `SUPER_ADMIN`. Government clerks & moderators blocked. |
| **`mcc`** (`Phase7.tsx`) | `mcc.orders`, `.held_items` | **Election Model Code of Conduct (MCC):** Publish cryptographically signed election freeze bundles, automatically holding/freezing discretionary announcements/grants in affected constituencies, and manage dual-approval release queues. | **Strictly Election Authority:** `ELECTION_OFFICER` (`create`), `ELECTION_APPROVER` (`approve, special`), `SUPER_ADMIN`; `REALM_GOVERNOR`/`OBSERVER` (`view`). Regular govt/party roles cannot release MCC holds. |
| **`federation`** (`Phase6.tsx`) | `agg.metrics`, `mover.*`, `hub.*` | **Multi-Pod Federation, Differentially-Private Aggregator & M3 Data Mover:** Trigger `k >= 20` Merkle rollups (`agg/run`), collect data across child City/District/State PODs (`/api/v1/hub/collect`, `/hub/pods`), log cross-pod drilldowns, and run **Dual-Control Dead-Letter Replay** (`/api/v1/mover/dead-letters/:id/replay`). | `PLATFORM_OPERATOR`, `DM`, `STATE_*`, `NATIONAL_*`, `CAG_AUDITOR`, `LOKAYUKTA_OFFICER`, `SUPER_ADMIN`. |
| **`ai`** & **`channel`** (`AiPage.tsx`, `Phase9.tsx`) | `ai.*`, `channel.sessions`, `intel.insights` | **BYO Local SLM/LLM AI Gateway & Omnichannel / Intel:** Configure Ollama, vLLM, Faster-Whisper ASR & cloud LLM presets (`/api/v1/ai/providers/local`, `/probe`, `/bindings`, `/workloads/assign`), monitor anonymized token/latency logs (`/ai/usage`), inspect IVR/SMS/WhatsApp sessions (`/channel/sessions`), and review advisory NLP clusters & predictive SLA alerts (`/intel/*`). | `ai.admin` writes limited to `SUPER_ADMIN` (with `REALM_GOVERNOR`/`DPO`/`PLATFORM_OPERATOR`/`OBSERVER` view); operational AI usage across officers. |
| **`sources`** (`SourcesPage.tsx`) | `integ.view`, `integ.operate` | **External Data Connectors & Webhooks:** Catalog India Post PIN API, e-Courts NJDG, CPGRAMS, eGramSwaraj, PMGSY, GeM; trigger manual delta sync runs & monitor dead letters. | `PLATFORM_OPERATOR` & `SUPER_ADMIN` (`operate`); Governors/DMs/Observers (`view`). |
| **`notify`** (`Phase5.tsx`) | `notify.deliveries` | **Notification Outbox & Rules Monitor:** Audit multi-channel SMS/Email/Push/Webhook delivery attempts, retries, quiet-hour queues, and opt-outs. | `PLATFORM_OPERATOR`, `REALM_GOVERNOR`, `OBSERVER`, `DPO`, `DM`, `SUPER_ADMIN`. |
| **`privacy`** (`Phase5.tsx`) | `consent.*` | **DPDP Privacy & Compliance Desk:** Publish privacy notices, process citizen DSAR export/erasure requests, place **Retention Legal Holds** (`/retention/:id/hold`), execute **Dual-Control Crypto-Shredding Disposals** (`/disposal-decide`), execute judicial compliance orders (`/compliance/orders`), and answer platform complaints. | **Strictly `DATA_PROTECTION_OFFICER`** & `SUPER_ADMIN` (with `PLATFORM_OPERATOR` handling platform complaints and `OBSERVER` read-only). |
| **`crisis`** (`Phase9.tsx`) | `crisis.mode` | **Disaster & Crisis Response Mode:** Activate declared district/state/national crisis modes (flood, heatwave, epidemic) and track emergency relief allocations (`Water Tankers`, medical supplies) across jurisdictions. | `DM`, `EMERGENCY_OPERATOR`, `STATE_LEADERSHIP`, `NATIONAL_LEADERSHIP`, `PLATFORM_OPERATOR`, `SUPER_ADMIN`. |
| **`learn`** (`Phase7.tsx`) | `learn.courses` | **Bilingual Role Training & Quizzes:** Deliver Hindi/English onboarding courses and completion certifications tailored by role. | Operational, party, moderator, council & platform roles. |

---

## 6. Five Centralised Enterprise Engines & Cross-Feature Connectivity

Every module in Nagrik Pulse integrates seamlessly through **5 centralized platform engines** rather than isolated silos:

1. **Master Data Management (`MDM`) Engine (`platform.mdm_records`, `platform.mdm_merge_log`):** Provides single source-of-truth canonical codes (`GLOBAL` national/state codes vs `POD_LOCAL` local overrides) across `MINISTRY`, `DEPARTMENT`, `SUB_DEPARTMENT`, `CITY`, `DISTRICT`, `BLOCK`, `VILLAGE`, `SERVICE`, `OFFICER`, `DESIGNATION`, `VACANCY_CATEGORY`, `COUNCIL`, `PARTY_ORG`. Prevents duplicate entities (`India Post` / `LGD`) from breaking intake routing, officer directories, or analytics rollups.
2. **Central Visual Workflow DAG Engine (`platform.workflow_definitions`, `platform.workflow_instances`):** Declarative graph engine (`START`, `APPROVAL`, `PARALLEL`, `CONDITIONAL`, `ESCALATION`, `END`) validating reachability & acyclicity (`NP-WFE-0001` rejects broken cycles before activation). Coordinates multi-step approvals across Grievances, Business clearances, Works sanctions, and Councils without redeploying API code.
3. **Multi-Channel Notification Engine (`notify.templates`, `notify.rules`, `notify.in_app_messages`, `notify.outbox`):** Event-driven engine delivering status changes, SLA escalation warnings, Jan Sunwai approvals, and JIT alerts uniformly over `IN_APP` (real-time Header Notification Bell), `SMS`, `EMAIL`, `PUSH`, and `WEBHOOK`, honoring quiet hours and citizen opt-out preferences.
4. **Configurable Dynamic Form Builder (`platform.form_definitions`, `platform.form_submissions`):** Scoped by POD tier (`CITY`–`NATIONAL`) and DPDP retention classification, enabling districts and departments to deploy bilingual dynamic intake/audit checklists with conditional field visibility (`dependsOn`) cleanly pinned to schema versions.
5. **AI Architecture Discovery, Drift Detection & DFD Studio (`ai.architecture_snapshots`, `ai.data_flow_diagrams`, `ai.change_plans`):** Introspects live PostgreSQL `information_schema` tables, Fastify routes, and `ALL_MANIFESTS` (`POST /api/v1/ai/architecture/scan`), highlights unmapped schema/route drift, renders interactive SVG DFDs tracing **User → API → Workflow → DB/Outbox → Notify → Immutable Audit Ledger**, and runs Change Impact Analysis with a strict 4-stage human approval pipeline (`TECHNICAL → BUSINESS → SECURITY → DEPLOY`).

### High-Level Inter-Module Connectivity Flow
`Citizen / Voice / Business / Crime / Judiciary` → **`LocationPicker` (`geo` + `platform.scope_nodes` + India Post PIN)** → **`intake` / `business` / `crime` / `judiciary` (`+ clamav / media`)** → **`case` (`assignments` + `escalation_ladder` + `workflow_engine`)** → **`notify` (SMS / In-App Bell)** → **`appeal` / `gov` (if disputed)** → **`accountability` KPIs + `vault.records` + `pub.action_records`** → **`agg` (`k >= 20`) + `mover` + `hub`** → **`analytics` (Overview, Top-10, XLSX/PDF)**, with **every critical write hashed into `audit_outbox` → `audit.ledger`**, governed across **all `14` levels** by **`platform.lego` toggles + `mcc` election holds + `consent` DPDP retention**.

---

## 7. Step-by-Step How-To Guides & End-to-End Playbooks

### 7.1 Citizen / Public How-To Guide
1. **Open the Portal:** Visit `http://localhost:8081/` (or `http://127.0.0.1:8081/citizen/`). Switch EN/HI or visual theme cleanly from the top header.
2. **Set Your Area (`LocationPicker`):** Click **Detect via GPS** (primary source — auto-populates State, District, Sub-district/City, Ward & PIN), or enter a **6-digit India Post PIN** (`201301`, `203207`, `110001`), or use the **4-tier cascading dropdowns**.
3. **File Any Request (Text or Speech):**
   - Use **Speak & File (Conversational AI Assistant)** at the top to speak in English/Hindi and auto-fill any of the 7 workflows, OR select the dedicated tab (`Civic Grievances`, `Business & MSME`, `BNS Crime`, `Judiciary & DLSA`, `Whistleblower Dropbox`).
   - Save your **`43`-character receipt secret** immediately if filing anonymously — the system never stores plain secrets, so anonymous tracking, evidence export, or DPDP receipt erasure requires that token.
4. **Sign In (Optional Verified Citizen Flow):** Go to `#signin` / `My Portal`, enter mobile (e.g., `+919876543210`), read the trial OTP from API container logs (`docker compose logs api`), and unlock `My Grievances`, `Application File Tracker`, `Ground Audit`, `Community Poll Creation`, `Jan Sunwai Requests`, and `Representative Contact Consent`.
5. **Ground Audit & Polls:** On `#ground`, grant GPS permission (`Mandatory` for public works audit) -> capture real-time photo/video -> submit verified ground verdict. On `#polls`, check open hearing slots on your chosen date before submitting a Jan Sunwai request.
6. **Emergency 112 / 108:** On `#emergency`, tap `112` / `108` on mobile for native dialing or click **Dispatch Control Room with GPS** on web.

### 7.2 Staff, Super Admin & Auditor How-To Guide (`/console/`)
1. **Sign In:** Open `http://localhost:8081/console/` (or `http://127.0.0.1:8081/console/`, `/console`, `/admin`).
   - **Instant Super Admin (No 2FA):** Enter `demo_superadmin` / `SuperAdmin@Nagrik2026!`.
   - **Role-Specific Demo Accounts (2FA):** Enter e.g. `demo_dm`, `demo_officer`, `demo_national`, `demo_dpo`, `demo_whistle` with password `Demo@NagrikPulse2026!`, then enter the 6-digit TOTP from `docker/secrets/demo-qr-codes.html`.
2. **Navigate Scope & Modules:**
   - Select your active jurisdiction in the **Left Sidebar** or use the top **Jurisdiction Search** (`State / District / City / Ward`) to jump to any node inside your authorized subtree.
   - Click **Take a Tour** for role-guided walkthroughs or open the **Notification Bell (`Alerts`)** for unread action items.
3. **Common Operational Playbooks:**
   - **Configure LEGO Features & BYO Local SLM:** Go to `#modules` to toggle features/realms per POD, `#simulator` to compare policy scenarios & detect conflicts, and `#ai` to probe Ollama/vLLM/Whisper endpoints and bind workloads (`SUMMARIZE`, `CLASSIFY`, `ASR`, etc.).
   - **Manage Hierarchy, Officers & Vacancies:** Use `#hierarchy` to add/deactivate cities/blocks/departments; `#officers` to assign additional charges, monitor caseload bottlenecks, and update recruitment stages.
   - **Approve Break-Glass JIT Access (SoD):** Officer requests JIT on `#access` → second authorized DM/Governor/DPO approves (`NP-JIT-0002` blocks self-approval) → worker auto-revokes on expiry → post-access review logged in Approval Register.
   - **Triage & Close Grievances / Business / Crime / Works:** Work queues in `#intake`, `#case`, `#business`, `#crime`, `#judiciary`, `#works`, and `#forum` (approve Jan Sunwai slots without double-booking).
   - **Audit, DPDP Disposal & BI Reporting:** Run `#audit` hash-chain verification, place Legal Holds or dual-control crypto-shredding approvals in `#privacy`, collect child POD metrics in `#federation`, and download `XLSX`/`PDF` executive packets from `#analytics`.
