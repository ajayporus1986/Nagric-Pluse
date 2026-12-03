# Nagrik Pulse — Complete User Manual, Role Guide & Platform Benefits

## 1. Who Uses Nagrik Pulse & Key Benefits

| Stakeholder | Key Modules & Features | Measurable Governance Benefits |
|---|---|---|
| **Citizens & Residents** | GPS/PIN Complaint Studio, Voice Assistant (EN/HI), My Portal, Public Works + GPS Ground Reality, Polls, Jan Sunwai Slot Booking, Accountability, Emergency 112/108 | Zero guesswork on department routing; GPS verification stops fake field photos; k-anonymized aggregation protects voters & whistleblowers; real-time SLA timers hold offices accountable. |
| **Businesses & MSMEs** | Dedicated `#business` Portal & `#business` Console Dashboard (GST, Income Tax, Trade License, Fire/Pollution NOC, MSME Credit) | Clean isolation from general citizen queues; dedicated scrutiny, inspection date scheduling, and clarification loops with rupee financial impact tracking. |
| **Police, Vigilance & Judiciary** | BNS 2023 Anonymous/Semi-Anonymous Crime Desk, Whistleblower Dropbox Cell, Official Financial Disclosure & Career Vault, Judiciary & DLSA Tracker | Encrypted identities (`AES-256-GCM`) protect informants; hash-chained Official Vault prevents tampering with transfer/asset/penalty records. |
| **Department Officers & Supervisors** | Case Inbox, Multi-Queue Workload Dashboard, Vacancy Pipeline, Forum & Jan Sunwai Slot Manager | Balanced workloads across civic, business, crime & judicial queues; transparent sanctioned vs vacant tracking eliminates invisible bottlenecks. |
| **Civic Oversight Councils, DPOs & Auditors** | Council Quorum & Attendance Manager, Vote Correction Ledger, Action Tracker, Legal Hold Retention Console, Tamper-Evident Audit Export | Quorum cannot be bypassed (`NP-COC-0001`); DPDP crypto-shredding respects active legal holds with dual-control sign-off; full CSV audit exports. |
| **Super Admins & System Architects** | Hierarchy Manager (14 tiers), Hierarchical LEGO/POD Toggles, Policy Simulator + Compare, 5 Central Engines, BI Top-10 Explorer (CSV/XLSX/PDF/JSON), AI Architecture & DFD Studio, JIT Break-Glass | Expand jurisdictions without code releases; detect policy conflicts automatically; visually audit DB & API architecture and run 4-stage gated impact analysis. |

---

## 2. Step-by-Step Operational Guides

### A. Taking the Interactive Guided Tour (Any Role)
- **Citizen Portal**: Click **Take a Tour / मार्गदर्शक टूर** in the top navigation bar. Navigate step-by-step directly to `#file`, `#business`, `#polls`, and `#emergency`.
- **Admin Console**: Click **Take a Tour / टूर देखें** in the sticky top bar. Steps automatically adapt to your assigned role (`SUPER_ADMIN`, `OFFICER`/`SUPERVISOR`, or `DEFAULT`). You can replay the tour at any time.

### B. Using BI Analytics, Top-10 Rankings & Exporting Reports
1. Open **BI & Analytics (`#/analytics`)** in the Console.
2. Pick the reporting window (`7`, `30`, `90`, or `365` days) and target Jurisdiction in the top **Active Jurisdiction** bar.
3. Review the **19 live KPI cards** and **SVG Bar / Line / Donut charts**.
4. Use the **Dynamic Top-10 Ranking Explorer** to inspect all **12 operational metrics** (`GRIEVANCE_VOLUME`, `SLA_BREACH_RATE`, `RESOLUTION_SPEED`, `NODAL_DELAYS`, `OFFICER_WORKLOAD`, `VACANCY_GAP`, `BUSINESS_IMPACT`, `CRIME_CATEGORIES`, `WORKS_VALUE`, `CONTRACTOR_FLAGS`, `APPEAL_REVERSALS`, `AUDIT_ACTIVITY`) ordered `Highest First` or `Lowest First`, alongside explicit mathematical formulae.
5. Click **CSV**, **XLSX**, **PDF**, or **JSON** in the top-right toolbar to download real binary exports, or **Print View** for formatted printouts.

### C. Managing Administrative Hierarchy & LEGO PODs
1. Open **Hierarchy & PODs (`#/hierarchy`)**.
2. Fill **Add Jurisdiction Entity** (`Node Code`, `Parent Node ID`, `Hierarchy Level`, `Name EN/HI`) — changes take effect cleanly with full lineage recorded in `platform.hierarchy_history`.
3. Use **Deactivate / Activate / Archive** actions safely without corrupting past case references.
4. Toggle **LEGO Building Blocks** or add dynamic classification values (`serviceMode`, `facility`, `settlement`) without redeploying code.

### D. Managing Break-Glass JIT Emergency Access
1. Open **Access & JIT (`#/access`)**.
2. Submit a time-bound JIT request (`15`–`1440` minutes) with incident justification and optional Break-Glass flag.
3. An independent approver (**Separation-of-Duties enforced**) clicks **Approve** or **Reject**.
4. Once completed or revoked (`Revoke Now`), an independent reviewer records the mandatory **Post-Review** verification, leaving a complete trail in the **Access Approval Register**.

### E. Running Live Architecture Scan & Approval-Gated Change Plans
1. Open **5 Engines & AI Arch (`#/engines`)** -> **5. AI Architecture & DFD**.
2. Click **Run Live Architecture Scan** to inspect all live PG tables, module manifests, and architecture drift findings, and render the interactive SVG **Data Flow Diagram (DFD)**.
3. Draft a **Proposed Requirement** and click **Analyze Impact & Draft Change Plan**, then advance it step-by-step through `Tech Approve → Biz Approve → Sec Approve → Deploy`.
