# Nagrik Pulse — End-to-End Data Flows, Operational Workflows & Error Reference

## 1. Visual Architecture & Request Data Flow (DFD)

```mermaid
flowchart LR
  C["Citizen / Business / Voice Portal"] -->|HTTPS + CSRF + GPS/PIN| GW["API Gateway & Security Policy (@np/policy)"]
  A["Executive Admin & BI Console"] -->|HTTPS + CSRF + 2FA/JIT| GW
  GW -->|Check Capabilities + ABAC + Mandated POD Flags| ENG["5 Centralised Engines (MDM, Workflow, Notify, Forms, AI Arch)"]
  GW -->|Domain Writes| DB["PostgreSQL 16 (35 Isolated Schemas & Least-Privilege Pools)"]
  ENG --> DB
  DB -->|Transactional Outbox| AUD["Tamper-Evident Audit Hash Chain (audit.events)"]
  AUD --> BI["BI & Top-10 Analytics Engine (CSV / XLSX / PDF / JSON)"]
  GW -->|Differential Privacy k>=20 Aggregates| POD["Hierarchical State / National POD Federation (M3 Mover)"]
```

---

## 2. Core Functional Workflows & Lifecycle Rules

### A. Expandable Administrative Hierarchy
- **Create**: Admin selects parent node and level (`STATE`, `UNION_TERRITORY`, `DIVISION`, `DISTRICT`, `CITY`, `MUNICIPALITY`, `SUBDISTRICT`, `BLOCK`, `GRAM_PANCHAYAT`, `URBAN_BODY`, `AUTHORITY`, `WARD`, `VILLAGE`). System validates uniqueness & parent-child integrity, updates `scope_nodes`, and appends an immutable lineage record into `platform.hierarchy_history`.
- **Deactivate / Archive / Restore**: Updates `active` / `archived_at` cleanly without deleting historical foreign keys in `intake`, `case`, `works`, or `vault`.

### B. Citizen Portal — GPS-First Filing, Voice Assistant & Jan Sunwai Scheduling
1. **Area Lock**: GPS coordinates take priority over PIN code (India Post) or manual selection (`LocationPicker`).
2. **Speech Intake (`VoiceAssistant`)**: Captures transcript in Hindi/English and routes cleanly to Grievance (`complainant: { type: 'ANONYMOUS' }`, `areaUnsure: true`), Business, Crime, or Works verification.
3. **Jan Sunwai Slot Booking (`Forum` & `Polls`)**:
   - Citizens pick `requestedDate` + live `requestedTimeSlot` fetched from `/api/v1/public/hearings/slots` (+ optional alternate date/slot).
   - Server enforces double-booking protection (`NP-JAN-0001` / `NP-JAN-0002`).
   - Officers schedule, reschedule, or decline requests (`/api/v1/forum/hearings/requests/:id/manage`) and transition hearings (`/api/v1/forum/hearings/:id/status`).

### C. Business & MSME Isolated Workflow
- Separate schema (`business.*`) for GST, Income Tax, Licensing, MSME Credit, Fire NOC, and Pollution NOC.
- Enforces strict state machine (`SUBMITTED → SCRUTINY ↔ CLARIFICATION_REQUESTED / INSPECTION_SCHEDULED → DEPARTMENT_ACTION → RESOLVED → CLOSED`).

### D. Officer Management, Multi-Queue Workload & Recruitment Vacancies
- **Officer Directory (`vault.officials`)**: Tracks Employee ID, Designation, Ministry/Dept, Jurisdiction, Reporting Officer, Additional Charge, Transfer/Promotion history.
- **Workload Dashboard**: Live counts across `intake`, `business`, `crime`, `judiciary`, `appeal` queues plus SLA overdues.
- **Vacancy Pipeline (`registry.vacancies`)**: Tracks Sanctioned vs Filled vs Actual Vacant positions through `ANNOUNCED → APPLICATION → EXAMINATION → SELECTION → APPOINTMENT → FILLED`.

### E. Civic Oversight Councils & Governance Registry
- Citizens hold majority/parity representation via VRF sortition (`gov.members`).
- **Attendance Quorum Guard**: Council decisions (`PATCH /api/v1/gov/decisions/:id`) verify `quorum_met = true` (`NP-COC-0001`).
- **Immutable Vote Corrections & Action Tracker**: Post-vote adjustments log to `gov.vote_corrections`; follow-up deliverables track via `gov.decision_actions`.

### F. DPDP Retention, Legal Holds & Dual-Control Crypto-Shredding
- Any `PRESERVATION` court order or active `legal_hold = true` strictly blocks crypto-shredding (`NP-RET-0001`).
- Sensitive data disposal requires dual-control DPO approval (`disposal-decide`) before wiping encryption keys (`consent.retention_items`, `dsr` shredding). Both `sweepDueRetentionItems` and worker jobs record exact `ledger_event_id`.

### G. Policy Simulator & Hierarchy Conflict Detector
- Persists simulated policy changes (`platform.simulations`) with non-invariant blast calculations, compares up to 5 scenarios side-by-side (`/simulations/compare`), and tracks projected vs actual outcomes.
- Hierarchy conflicts (`GET /api/v1/platform/conflicts`) detect any child override conflicting with parent security mandates.

---

## 3. Structured Error Code Families (`GET /api/v1/public/error-codes`)

| Prefix | Domain | Key Guardrail Example |
|---|---|---|
| `NP-AUTH-*` / `NP-SESS-*` | Authentication & MFA | 2FA verification, password policy, session expiry |
| `NP-POL-*` | Policy & Mandates | Blocks child POD overriding a parent `mandated=true` security control |
| `NP-JIT-*` | Break-Glass Emergency Access | Separation-of-Duties prevents self-approval (`NP-JIT-0002`) & enforces expiry |
| `NP-COC-*` | Civic Oversight Councils | Blocks invalid council decision without verified meeting quorum (`NP-COC-0001`) |
| `NP-RET-*` | DPDP Privacy & Retention | Blocks disposal while Legal Hold or Preservation Order is active |
| `NP-JAN-*` | Jan Sunwai Hearing Slots | Prevents overlapping time slots & double-bookings |
| `NP-SIM-*` | Policy Simulator | Validates JSON payloads & scenario transitions |
| `NP-MDM-*` / `NP-WFE-*` / `NP-FRM-*` | Centralised Engines | Rejects cyclic workflow graphs, duplicate canonical MDM keys, invalid forms |
| `NP-ARCH-*` / `NP-ANA-*` | AI Discovery & BI Analytics | Validates DFD nodes/edges, plan approval gates & export parameters |
