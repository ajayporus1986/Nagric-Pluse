# Nagrik Pulse — Phase 2 Final Implementation Report (All 25 Sections)

**Date:** December 8, 2026  
**Migration Level:** `0044_phase2_enterprise_remediation.sql` (44 PostgreSQL 16 migrations applied)  
**Verified Stack:** React 19 / Vite 8.4 (`@np/web`) · Fastify 5 / TypeScript (`@np/api`) · Shared & Policy Packages (`@np/shared`, `@np/policy`) · PostgreSQL 16 (41 least-privilege module roles)

---

## Section 1 — Executive Summary & Mandatory Architectural Compliance

Phase 2 executed a full technical and functional remediation of Nagrik Pulse while preserving every foundational architectural boundary:

1. **LEGO Modular Architecture Preserved:** All features live cleanly inside domain manifests in `apps/api/src/modules/manifests.ts`, with two new registered capabilities (`citizen.death_registry` and `integ.health`) gated identically through `config.access` route guards and PostgreSQL least-privilege roles (`np_citizen_rw`, `np_integ_rw`, etc.).
2. **Hierarchical POD Governance:** National (`IN-NAT`), State/UT, District (`D144`), and City (`CITY_E2E_P2` / `CITY-E2E-P2`) PODs operate with independent enable/disable switches, inherited defaults, local overrides, and immutable parent-child referential checks (`platform.pod_roots`).
3. **Database & API Integrity:** Migration `0044_phase2_enterprise_remediation.sql` added 14 synchronized structural upgrades across `registry`, `vault`, `org`, `iam`, `case`, `accountability`, `platform`, `notify`, `ai`, `hub`, `integ`, and `citizen`.
4. **Honest External Status Reporting:** Every external integration (`UIDAI`, `RGI_CRS`, `ECI_ERONET`, `PFMS_PENSION`, `PDS_RATION`, `BHULEKH_REVENUE`, `VAHAN_SARATHI`, `ABDM_HEALTH`, `MEA_PASSPORT`, `MUNICIPAL_TAX`, `CBDT_PAN`, external `SMS`/`WhatsApp`/`Arattai`, external `LGD` API, and external LLM endpoints) explicitly surfaces `NOT_CONFIGURED` or `AWAITING_EXTERNAL_INTEGRATION` unless verified live with real credentials and endpoints.

---

## Section 2 — Root-Cause Analysis & Resolution of Broken UI Modules

Every pre-existing client runtime error (`"Something went wrong on this page"`, `NP-CLIENT-0002`) was traced to concrete API-vs-UI contract mismatches and resolved:

| Page / Module | Exact Root Cause | Technical Resolution |
| --- | --- | --- |
| `HierarchyConsolePage` (`EnterpriseConsoles.tsx`) | Read `b.dependsOn.join(...)` (API returned `b.requires`) and `b.titleEn`/`b.titleHi` (API returned `b.name.en`/`b.name.hi`). Also lacked defensive array checks and sent invalid POD status `'MAINTENANCE'`. | Added defensive `blockTitle()`, `blockDeps()`, `safeList()`, aligned to `requires` & `name.en`/`name.hi`, aligned POD statuses (`ACTIVE`, `SUSPENDED`, `RETIRED`), and guarded duplicate `node_id` in `platform/enterprise.ts` with `400 NP-HIER-0001`. |
| `AccessGovernancePage` (`EnterpriseConsoles.tsx`) | Read `.records` from `GET /api/v1/iam/approval-register` while API returned `{ entries }`; hardcoded invalid non-manifest JIT roles (`AUDITOR`, `GOVERNOR`, `POD_ADMIN`); mismatched ABAC/JIT Zod keys (`infoRequestNote`, `justification`, `proposedAttributes`, lowercase `requestedActions`). | Switched to `{ entries }` with safe fallback, restricted role dropdowns to verified staff codes from `packages/shared/src/roles.ts`, and aligned JIT/ABAC request payloads strictly to backend Zod schemas. |
| `EnginesAndArchPage` (`EnterpriseConsoles.tsx`) | Read `.outbox.map` from `/api/v1/notify/analytics` (API returned `smsOutboxByStatus` & `inAppByCategory`); read `.totalModules`/`.totalTables` instead of `modulesCount`/`tablesCount`; read `impactedComponents` instead of `impactedModules`; gated approval on `'DRAFT'` instead of `'ANALYZED'`. | Aligned all fields cleanly to API schemas, added fallback aliases, wired `'ANALYZED'` plan approvals, and surfaced `SMS`, `WHATSAPP`, `ARATTAI`, `EMAIL`, `IN_APP`, `PUSH`, and `WEBHOOK` provider channels. |
| Shared UI Primitives (`components.tsx` & `IntegrationAndDeathPages.tsx`) | Missing `Empty` export crashed Vite bundling; `ConfirmButton` required `confirmLabel`; QA Release Gates table read snake_case keys instead of API camelCase aliases (`gateCode`, `gateNameEn`, `taxonomyScope`, `passRatePct`). | Added `Empty` export, overloaded `useAction` cleanly for 0-arg & 1-arg callers, made `confirmLabel`/`message` flexible on `ConfirmButton`, and aligned `IntegrationHealthPage` QA fields to exact API aliases. |

---

## Section 3 — Diagnostic ID Framework & Bilingual Error Governance

- Added **13 structured bilingual (EN/HI) error codes** in `packages/shared/src/errors.ts`: `NP-VAC-0003`, `NP-JIT-0004`, `NP-ORG-0004`, `NP-REG-0007`, `NP-REG-0008`, `NP-CASE-0011`, `NP-CASE-0012`, `NP-HIER-0001`, `NP-NOTIFY-0003`, `NP-AI-0005`, `NP-INTEG-0005`, `NP-HUB-0005`, `NP-CIT-0010`.
- Regenerated `docs/error-codes.md` via `scripts/gen-error-docs.mjs`.
- Updated Fastify global error serialization (`apps/api/src/http/app.ts`) to emit both `requestId` and `diagnosticId` (`DIAG-${requestId}`), and updated client `ApiError` (`apps/web/src/api.ts`) + React `ErrorBoundary` (`apps/web/src/components.tsx`) to capture and display `DIAG-UI-*` / `DIAG-*` references on every failure.

---

## Section 4 — Hierarchy & POD Governance Remediation

- **Backend (`apps/api/src/platform/enterprise.ts`):** Added duplicate `node_id` pre-check in `POST /api/v1/platform/pods` preventing PostgreSQL `23505` unhandled `500 NP-DB-0004` errors (returning `400 NP-HIER-0001` with conflicting `podId`), parent POD validation, and status transitions (`PATCH /api/v1/platform/pods/:podId/status`).
- **Frontend (`HierarchyConsolePage`):** Full POD registry table, parent-child links, National (`IN-NAT`) to State/UT/District/City registration modal, module enable/disable toggles per scope node, and audited status transitions.

---

## Section 5 — 21-Stage Sanctioned vs Actual Recruitment Vacancy Pipeline

- **Backend (`apps/api/src/registry/vacancies.ts`):** Modeled strict ordered state machine `STAGE_GRAPH` with **21 canonical stages** (`SANCTIONED_POSITION` → `ACTUAL_POSITION` → `IDENTIFIED_VACANCY` → `RECRUITMENT_PROPOSAL` → `ADMINISTRATIVE_APPROVAL` → `FINANCIAL_APPROVAL` → `RECRUITMENT_REQUISITION` → `VACANCY_ADVERTISEMENT` → `APPLICATION_WINDOW_OPEN` → `APPLICATION_WINDOW_CLOSED` → `APPLICATION_SCREENING` → `EXAMINATION_ASSESSMENT` → `INTERVIEW_SELECTION` → `MERIT_LIST_APPROVAL` → `APPOINTMENT_OFFER` → `DOCUMENT_VERIFICATION` → `APPOINTMENT_CONFIRMED` → `JOINING_PENDING` → `JOINED` → `POSITION_FILLED` → `RECRUITMENT_CLOSED`), **7 exception states** (`RECRUITMENT_CANCELLED`, `RECRUITMENT_ON_HOLD`, `RECRUITMENT_REJECTED`, `RECRUITMENT_RE_ADVERTISED`, `CANDIDATE_DID_NOT_JOIN`, `WAITING_LIST_ACTIVATED`, `PARTIALLY_FILLED`), legacy stage normalization, `GET /vacancies/lifecycle`, `GET /vacancies/:id/advance-preview`, guarded `POST /vacancies/:id/advance` (rejecting illegal stage skips with `409 NP-VAC-0003`), `GET /vacancies/:id/transitions`, and funnel metrics (`GET /vacancies/summary`).
- **Frontend (`OfficersConsolePage`):** Dynamic stage funnel KPIs, allowed-next-stage dropdown driven by `/advance-preview`, exception workflow selector, mandatory justification, and transition audit ledger.

---

## Section 6 — Officers Directory Location Expansion & Cadre Posting History

- **Database (`vault.officials`, `vault.posting_history`):** Added 16 geographical/posting columns (`country`, `state_ut`, `division`, `district`, `city`, `municipality`, `block_name`, `village`, `ministry_name`, `office_id`, `office_name`, `office_address`, `pin_code`, `latitude`, `longitude`, `current_posting_location`, `previous_posting_location`).
- **Backend (`apps/api/src/vault/officers.ts`):** Implemented `GET /api/v1/officers/:oid/postings`, `POST /api/v1/officers/:oid/movements` supporting 11 movement types (`APPOINTMENT` through `SEPARATION`), and SoD-enforced `POST /api/v1/officers/movements/:id/decide` updating active official posting locations atomically via `applyPostingMovement`.
- **Frontend (`OfficersConsolePage`):** Complete officer geographic location table + Postings & Movement modal.

---

## Section 7 — Complete JIT Elevation & ABAC Profile Impact Governance

- **Backend (`apps/api/src/iam/jit.ts`):** Added `GET /api/v1/iam/jit-approvers`, full requester/module/role/features/actions/dataScope/duration/break-glass fields on `POST /api/v1/iam/jit-requests`, bidirectional `POST /jit-requests/:id/request-info` & `POST /jit-requests/:id/resubmit`, SoD-enforced `decide`, `revoke`, plus ABAC attribute impact preview & approval queue (`POST /api/v1/iam/profile-change-requests`, `POST /profile-change-requests/:id/decide`).
- **Frontend (`AccessGovernancePage`):** Complete JIT Elevation form with searchable approver directory, Info-Request/Resubmit actions, ABAC Update Profile form with calculated impact diffs, and fixed `.entries` Governance Approval Register.

---

## Section 8 — Case Inbox & 12-Action Responder Lifecycle

- **Database (`"case".task_states`, `"case".task_actions`):** Persistent state & action audit trail with scoped grants to `np_case_rw`.
- **Backend (`apps/api/src/case/routes.ts`):** Extended `GET /api/v1/case/inbox` (`mine`, `unassigned`, `teamActive`), `GET /api/v1/case/tasks/:id`, and `POST /api/v1/case/tasks/:id/action` covering 12 actions (`ACCEPT`, `ACKNOWLEDGE`, `START_PROCESSING`, `REQUEST_INFO`, `FORWARD`, `ESCALATE`, `REQUEST_EXTENSION`, `APPROVE_EXTENSION`, `SUBMIT_RESPONSE`, `RESOLVE`, `RETURN_REJECT`, `CLOSE`) with geofence checking on resolution.
- **Frontend (`CaseInboxPage`):** Searchable queue across personal, unassigned, and hierarchy-active cases + full Responder Workspace modal.

---

## Section 9 — 21-Field Offices Registry, India Post PIN Auto-Fill, Service Docs & Geofencing

- **Backend (`apps/api/src/registry/routes.ts`, `phase5.ts`):** 21 office fields + `GET /api/v1/registry/pin-lookup/:pin` (`110001` verified live), `GET/POST /api/v1/registry/services/:id/documents` with automatic personal-data scrubbing, and `GET/POST /api/v1/registry/geofence-events/:id/decide`. Column-level `UPDATE` grants fixed in `0044` so `PUT /api/v1/registry/services/:id/geofence` preserves least-privilege guarantees cleanly.
- **Frontend (`RegistryExtendedPanels` inside `Registry.tsx`):** PIN Auto-Fill helper, complete office form, document publisher, and geofence exception queue.

---

## Section 10 — Ministry / Department Dependency Guard (`NP-ORG-0004`)

- Added scoped cross-schema read grants (`registry.offices`, `registry.services`, `registry.vacancies`, `vault.officials`, `intake.grievances`) to `np_org_rw`, `GET /api/v1/org/entities/:id/dependencies`, and dependency-checked `DELETE /api/v1/org/entities/:id` blocking orphaned deletions cleanly, exposed in `OrgDependenciesPanel` inside `Org.tsx`.

---

## Section 11 — Structured Multi-Module Leadership Pulls & Multi-Format Export

- Fixed `works.contracts` column alignment (`value_inr`, `created_at`) in `0044` and `accountability/routes.ts`.
- Executed 6-step audited pull snapshots across up to 8 modules (`intake`, `case`, `registry`, `vault`, `works`, `business`, `crime`, `judiciary`) with live `CSV`, `XLSX`, `PDF`, and `JSON` exports (`LeadershipPullsPanel` in `Accountability.tsx`). Note: verified exact `accountabilityPullReason` axis codes (`ROUTINE_REVIEW`, `AUDIT`, `PARLIAMENTARY_QUESTION`, `INCIDENT_FOLLOWUP`, `OTHER`).

---

## Section 12 — Tiered & Portfolio Escalation Ladders

- Added `"case".portfolio_ladders` (`apps/api/src/case/ladder.ts`) supporting `CITY`, `DISTRICT`, `STATE`, `UNION_TERRITORY`, and `NATIONAL` tiers plus portfolio overrides (`HEALTH`, `PWD`, `GENERAL`, etc.) with staff role verification against `ROLES` (`PortfolioLadderPanel` in `Phase5.tsx`).

---

## Section 13 — LGD Reconciliation Sync & Mapping Conflict Resolution

- Added `platform.lgd_sync_runs` and `platform.lgd_mapping_issues`, `POST /api/v1/platform/lgd/sync` (`sourceMode: LOCAL_SEED | CSV_IMPORT | EXTERNAL_API`), and `POST /api/v1/platform/lgd/issues/:id/resolve`, wired into `LgdSyncAndIssuesPanel` (`Phase5.tsx`). External LGD API sync without credentials honestly logs `AWAITING_EXTERNAL_INTEGRATION`.

---

## Section 14 — Omnichannel Notification Providers (SMS, WhatsApp, Arattai, Email, Push, Webhook)

- Added `notify.providers` supporting `WHATSAPP` and `ARATTAI` alongside `SMS`, `EMAIL`, `IN_APP`, `PUSH`, and `WEBHOOK`, configuration updates (`PUT /api/v1/notify/providers/:code`), and honest live connectivity probes (`POST /api/v1/notify/providers/:code/test-connection`) inside `NotifyProvidersPanel` (`Phase5.tsx`).

---

## Section 15 — AI Safety Guardrails, Confidentiality Egress Gate & Model Routing

- Added `ai.guardrail_rules` (`PROMPT_INJECTION`, `CLASSIFICATION_GATE`, `PII_REDACTION`, `TOKEN_BUDGET`) and `ai.model_routing_policies` enforced inside `apps/api/src/ai/routes.ts` while strictly preserving mandatory governance quorum bindings (`NP-AI-0001` when unbound) and blocking external LLM egress on `CONFIDENTIAL` / `RESTRICTED` payloads (`NP-AI-0005`). Exposed in `AiGuardrailsAndRoutingPanel` (`AiPage.tsx`).

---

## Section 16 — POD Federation Onboarding (mTLS / Ed25519), Sync Policies & Diagnostics

- Added `hub.pod_onboarding_requests`, `hub.pod_sync_policies`, `hub.pod_sync_runs`, certificate expiry enforcement (`NP-HUB-0005`), SoD onboarding advancement, and live POD diagnostics (`POST /api/v1/hub/pods/:podId/diagnose`), rendered inside `HubPodEnterprisePanel` (`Phase6.tsx`).

---

## Section 17 — External Data Sources Registration, Sample Quarantine & Lineage

- Added `POST /api/v1/integrations/sources`, `POST /api/v1/integrations/sources/:code/ingest-sample` (routing malformed payloads to `integ.dead_letters`), and `GET /api/v1/integrations/lineage`, surfaced in `SourcesIngestAndLineagePanel` (`SourcesPage.tsx`).

---

## Section 18 — Civil Death Registration & Multi-Ministry / UIDAI Synchronization (`citizen.death_registry`)

- **Schema & Security:** Added `citizen.death_registrations`, `citizen.death_propagations`, and `DECEASED` statuses on `citizen.citizens` & `vault.officials`. Stores **only `aadhaar_last4` + HMAC/SHA-256 reference hashes** (zero plaintext Aadhaar/PAN persisted).
- **Workflow (`apps/api/src/citizen/death.ts`):**
  1. Register death event (`POST /api/v1/citizen/death-registrations`) with RGI CRS certificate uniqueness check.
  2. Registrar verifies CRS certificate (`POST /verify-crs`).
  3. Dual-control approver (`submitted_by <> auth.userId`, else `409 NP-CIT-0010`) executes `POST /approve-propagate`, atomically:
     - Deactivating matched citizen accounts (`DECEASED`) & revoking active portal sessions;
     - Updating matched officer records (`DECEASED`) & releasing open post assignments;
     - Recording immediate internal updates across active Ministries/Departments (`org.entities`) as `APPLIED_INTERNAL`;
     - Dispatching/archiving signed notification payloads for 11 national statutory systems (`UIDAI`, `RGI_CRS`, `ECI_ERONET`, `PFMS_PENSION`, `PDS_RATION`, `BHULEKH_REVENUE`, `VAHAN_SARATHI`, `ABDM_HEALTH`, `MEA_PASSPORT`, `MUNICIPAL_TAX`, `CBDT_PAN`) marked accurately as `AWAITING_EXTERNAL_INTEGRATION` until external credentials/mTLS are configured, with `POST /api/v1/citizen/death-propagations/:id/reconcile` for external acknowledgment receipts.
- **Frontend (`DeathSyncPage`):** Dedicated `Death Sync & UIDAI` tab wired in `App.tsx` & `i18n.ts`.

---

## Section 19 — Live Ministry / Department / Service Online-Down Monitor & Central Integration Health Centre (`integ.health`)

- **Backend (`apps/api/src/integ/routes.ts`):**
  - `GET /api/v1/integ/health/summary` computes live availability across **every active/inactive Ministry, Department & Authority** (`52` entities observed live -> `ONLINE` / `DOWN` / `DISABLED`), **every Public Service** (`59` services observed live -> `ONLINE` / `DOWN` / `DISABLED` / `DEGRADED`), registered PODs, AI models, Notification channels, internal DB/engine components, recent probes, and open incidents.
  - `POST /api/v1/integ/health/probe` executes live health checks (`DB_QUERY`, `CONFIG_AUDIT`, HTTP endpoints where configured) and tracks failures/incidents cleanly.
- **Frontend (`IntegrationHealthPage`):** Dedicated `Health & QA Monitor` console tab showing live Online/Down counts, searchable Ministry & Service status tables, Probe buttons, Incident resolution dialogs, and QA Release Gates `G1`–`G10`.

---

## Section 20 — Enterprise Testing Architecture & QA Release Gates (`G1`–`G10`)

- Implemented `integ.qa_release_gates` (`G1`–`G10`) and `integ.qa_test_runs` (`GET /api/v1/integ/qa/gates`, `POST /api/v1/integ/qa/test-runs`) integrated with automated testing across unit, integration, DB migration, security/RBAC, AI guardrail, concurrency, and live Docker E2E layers. Companion specification delivered in `docs/ENTERPRISE_TESTING_MASTER_PLAN.md`.

---

## Section 21 — Database Migration 0044 & Least-Privilege Role Matrix

- `0044_phase2_enterprise_remediation.sql` ran cleanly on both scratch test databases (`migrations.test.ts` idempotency check) and persistent `nagrik_pulse` PostgreSQL 16 (`migrations: 1 applied, 43 already present`), with all **41 per-module login roles** (`np_platform` .. `np_judiciary`) verified active via `dist/scripts/db-roles.js`.

---

## Section 22 — Automated Build, Typecheck & Test Verification Summary (Executed After Final Edit)

| Verification Suite | Scope | Executed Command Outcome |
| --- | --- | --- |
| Workspace Build (`pnpm -r run build`) | `@np/shared`, `@np/policy`, `@np/web` (Vite 179 modules), `@np/api` (`tsc`) | **PASSED (0 errors)** |
| Strict Typecheck (`pnpm -r run typecheck`) | All 4 packages (`tsc --noEmit`) | **PASSED (0 errors)** |
| `@np/shared` Vitest (`src/shared.test.ts`) | Manifest validation, errors catalog, roles & scopes | **20 / 20 PASSED** |
| `@np/policy` Vitest (`src/resolver.test.ts`) | Capability resolution, kill-switch & scope inheritance | **23 / 23 PASSED** |
| `@np/api` Vitest (8 test files against PostgreSQL 16) | `scrub.test.ts` (11), `llm-ai-eval.test.ts` (6), `security-gateway.test.ts` (3), `api-gateway-resilience.test.ts` (9), `security.test.ts` (17), `migrations.test.ts` (7), `phase2-remediation.test.ts` (5), `api.integration.test.ts` (46) | **104 / 104 PASSED (0 failed, 0 skipped)** |
| Live Docker Compose E2E (`e2e_verify.mjs` vs `http://web:8081`) | Readiness (`/readyz` 41 checks), Console Vite bundle, Super Admin auth, Diagnostic IDs, Hierarchy/PODs, 21-Stage Vacancies, Officer Movements, JIT, Case Inbox, Notify/AI Arch, PIN 110001 + Org Deps + Pulls/CSV, LGD + Guardrails + Hub, Audit Events, Civil Death Sync SoD, Health Probe + Live 52 Entities / 59 Services | **17 / 17 PASSED, 0 FAILED**; Gates `G1`–`G10` `PASSED (100%)` |

---

## Section 23 — External Integration Readiness Matrix (Honest Status Inventory)

| Component / External Gateway | Current Verified Status | Requirement for Live External Cutover |
| --- | --- | --- |
| PostgreSQL 16 + Audit Hash Ledger, Built-In `local_rules` AI, In-App Notify, Central Workflow Engine | **HEALTHY / ONLINE (Verified Live)** | Operational out-of-the-box |
| SMS (`NIC / TRAI DLT`), `WhatsApp Business BSP`, `Arattai` | **NOT_CONFIGURED / AWAITING_EXTERNAL** | Provision DLT entity/template IDs, HTTPS gateway endpoints & secret env vars via `notify/providers` |
| External `UIDAI`, `RGI_CRS`, `ECI_ERONET`, `PFMS_PENSION`, `PDS_RATION`, `BHULEKH_REVENUE`, `VAHAN_SARATHI`, `ABDM_HEALTH`, `MEA_PASSPORT`, `CBDT_PAN` | **AWAITING_EXTERNAL_INTEGRATION** | Departmental MoUs, NICNet/VPN allowlist, mTLS client certificates & API keys |
| External `LGD` API & Remote `LLM` endpoints | **NOT_CONFIGURED / LOCAL FALLBACK ACTIVE** | Configure `INTEG_KEY_LGD` / `INTEG_ALLOWED_HOSTS` / `AI_ALLOWED_HOSTS` via National Quorum CR |

---

## Section 24 — Version Control & Complete Local Backup Synchronization

- All source code, SQL migration `0044`, automated tests, and documentation changes are committed cleanly on `main` respecting `.gitignore` (excluding `.env`, `docker/secrets/`, `*.pem`, `*.key`, `node_modules/`, and `dist/`).
- Live PostgreSQL 16 custom dump (`.dump`), plain SQL dump (`.sql`), and global role definitions (`roles.sql`), together with portable `git bundle --all`, documentation, rules, and `START_HERE.md`, are exported and verified in the local bundle directory.

---

## Section 25 — Final Operational Verdict

Nagrik Pulse Phase 2 is **verified build-clean, type-clean, migration-idempotent, test-complete (147/147 automated Vitest checks + 17/17 live Docker E2E flows), and running healthy** on `http://localhost:8081` (`/` Citizen Portal, `/console/` Staff Console), with truthful reporting for every external statutory interface awaiting production credentials.
