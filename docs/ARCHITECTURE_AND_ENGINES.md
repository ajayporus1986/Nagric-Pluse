# Nagrik Pulse — Enterprise Architecture, Multi-Tier PODs, LEGO Governance & Five Central Engines

## 1. Executive Architecture Overview

Nagrik Pulse is a privacy-preserving, audit-verified civic governance and administration platform spanning **Citizen Portal**, **Business & MSME Ease-of-Doing-Business Desk**, **BNS 2023 Confidental Crime & Vigilance Desk**, **Judiciary / DLSA Integration**, **Oversight Councils**, **Officer Career Vault & Recruitment**, and an **Executive Admin & BI Console**.

Key architectural invariants:
1. **Multi-Pool Least-Privilege PostgreSQL Architecture**: Dedicated schemas (`platform`, `iam`, `org`, `registry`, `intake`, `case`, `appeal`, `accountability`, `consent`, `notify`, `audit`, `ai`, `agg`, `hub`, `mover`, `bridge`, `gov`, `party`, `forum`, `works`, `audit_ground`, `integrity`, `emergency`, `dropbox`, `files`, `vault`, `poll`, `pub`, `channel`, `intel`, `crisis`, `business`, `crime`, `judiciary`) with isolated database roles (`np_iam_rw`, `np_case_rw`, `np_platform_rw`, etc.).
2. **Hierarchical LEGO + Multi-Tier POD Architecture**:
   - **14 Jurisdiction Levels**: `NATION`, `STATE`, `UNION_TERRITORY`, `DIVISION`, `DISTRICT`, `CITY`, `MUNICIPALITY`, `SUBDISTRICT`, `BLOCK`, `GRAM_PANCHAYAT`, `URBAN_BODY`, `AUTHORITY`, `WARD`, `VILLAGE`.
   - **Mandatory Security Ceilings vs Child Customisation**: Parent settings marked `mandated = true` (e.g. audit hash chains, SoD enforcement, DPDP PII protection, encryption keys) cannot be disabled by child PODs (`NP-POL-0001`). Non-mandatory modules/features support explicit child overrides with dependency validation (`POST /api/v1/platform/lego/toggle`) and automated conflict detection (`GET /api/v1/platform/conflicts`).
   - **POD Tiers**: `CITY`, `DISTRICT`, `STATE`, `UNION_TERRITORY`, and `NATIONAL` PODs register public signing keys via `/api/v1/hub/pods`, emit differential-privacy `k >= 20` metrics upwards, and sync asynchronously over `mover.inbound` (M3).
3. **RBAC + ABAC + Time-Bound JIT Emergency Access**:
   - Runtime hydration of `platform.custom_roles` inside `@np/policy`.
   - Attribute-Based Access Control (`iam.user_attributes`): `entityIds`, `departmentCodes`, and `maxClassification` (`PUBLIC`, `INTERNAL`, `RESTRICTED`, `CONFIDENTIAL`).
   - Break-Glass / JIT elevation (`iam.jit_requests`): Mandatory Separation-of-Duties (SoD) blocks self-approval (`NP-JIT-0002`), auto-expires via background worker (`expireJitAccess`), requires post-access audit review, and logs all decisions to `iam.access_approval_register`.

---

## 2. Five Centralised Enterprise Engines

| # | Engine | Tables & Routes | Architectural Responsibilities |
|---|---|---|---|
| **1** | **Master Data Management (MDM)** | `platform.mdm_records`, `mdm_merge_log`; `/api/v1/platform/mdm`, `/api/v1/platform/mdm/merge` | Canonical registries across `MINISTRY`, `DEPARTMENT`, `SUB_DEPARTMENT`, `JURISDICTION`, `CITY`, `DISTRICT`, `BLOCK`, `VILLAGE`, `SERVICE`, `OFFICER`, `DESIGNATION`, `VACANCY_CATEGORY`, `COUNCIL`, `PARTY_ORG`. Prevents synonym drift and logs non-destructive duplicate merges. |
| **2** | **Central Visual Workflow Engine** | `platform.workflow_definitions`, `workflow_instances`; `/api/v1/platform/workflows`, `/:id/activate`, `/workflow-instances` | Supports DAG graphs (`START`, `APPROVAL`, `PARALLEL`, `CONDITIONAL`, `ESCALATION`, `END`). Rejects unreachable nodes or unbreakable cycles before activation (`NP-WFE-0001`). |
| **3** | **Multi-Channel Notification Engine** | `notify.templates`, `rules`, `in_app_messages`, `outbox`; `/api/v1/notify/templates`, `/rules`, `/in-app`, `/analytics` | Dispatches notifications uniformly across `IN_APP`, `SMS`, `EMAIL`, `PUSH`, and `WEBHOOK`, powers the real-time TopBar Notification Bell, and tracks delivery/unread metrics. |
| **4** | **Configurable Dynamic Form Builder** | `platform.form_definitions`, `form_submissions`; `/api/v1/platform/forms` | Versioned JSON schema forms scoped by POD tier (`CITY`–`NATIONAL`) and retention classification, supporting conditional field dependencies (`dependsOn`). |
| **5** | **AI Architecture Discovery & DFD Studio** | `ai.architecture_snapshots`, `data_flow_diagrams`, `change_plans`; `/api/v1/ai/architecture/*` | Introspects live PostgreSQL `information_schema` tables and API manifests, detects schema/route drift, visualizes interactive SVGs, scores change impact, and enforces a 4-stage Human Approval Gate (`TECHNICAL → BUSINESS → SECURITY → DEPLOY`). |

---

## 3. Security, Tamper-Evident Audit & Deployment Strategy

- **Strict CSP**: `style-src 'self'` (zero inline styles), CSRF protection on state changes, Argon2id password hashing, TOTP/Passkey 2FA, HttpOnly SameSite cookies, encrypted sensitive fields (`AES-256-GCM`).
- **Tamper-Evident Hash Chained Ledger**: All critical writes call `writeAudit()` returning an immutable `event_id` chained via SHA-256 checkpoints (`/api/v1/audit/verify`, `/api/v1/audit/coverage`, `/api/v1/audit/export`).
- **Zero-Downtime Rollout & Rollback Plan**:
  1. All database expansions (`0042_hierarchy_hr_governance_access.sql`, `0043_five_engines_and_ai_architecture.sql`) are strictly additive (`CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`).
  2. Migrations apply cleanly before rolling `api`, `worker`, and `web` containers.
  3. Rollback procedure: Stop incoming traffic at nginx, revert container image tags, and leave additive columns dormant without data loss.
