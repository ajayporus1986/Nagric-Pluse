/**
 * Built-in Architecture, Data Flow Diagram, Workflow Reference, User Manual & Live Error Code Dictionary.
 */
import { useState } from 'react';
import { get } from '../api';
import { ErrorBox, Pill, useAsync } from '../components';
import { useT } from '../i18n';

export function DocsPortalPage() {
  const { locale } = useT();
  const L = (en: string, hi: string) => (locale === 'hi' ? hi : en);
  const [section, setSection] = useState<'overview' | 'manual' | 'engines' | 'errors'>('overview');
  const [errFilter, setErrFilter] = useState('');

  const catalog = useAsync(
    () =>
      get<{ total: number; codes: Array<{ code: string; http: number; category: string; messageEn: string; messageHi: string; remediation: string }> }>(
        '/api/v1/public/error-codes',
        locale
      ),
    [locale]
  );

  const filteredErrors = (catalog.data?.codes ?? []).filter(
    (c) =>
      !errFilter.trim() ||
      c.code.toLowerCase().includes(errFilter.toLowerCase()) ||
      c.category.toLowerCase().includes(errFilter.toLowerCase()) ||
      c.messageEn.toLowerCase().includes(errFilter.toLowerCase())
  );

  return (
    <div className="stack" data-testid="docs-portal">
      <div className="spread">
        <h2>{L('Platform Documentation, Architecture & Error Reference', 'प्लेटफ़ॉर्म प्रलेखन, वास्तुकला एवं त्रुटि संदर्भ')}</h2>
        <div className="tabs">
          <button type="button" className={section === 'overview' ? 'active' : ''} onClick={() => setSection('overview')}>{L('Architecture & PODs', 'वास्तुकला व POD')}</button>
          <button type="button" className={section === 'manual' ? 'active' : ''} onClick={() => setSection('manual')}>{L('User Manual & Portals', 'उपयोगकर्ता मैनुअल')}</button>
          <button type="button" className={section === 'engines' ? 'active' : ''} onClick={() => setSection('engines')}>{L('5 Central Engines', '5 केंद्रीय इंजन')}</button>
          <button type="button" className={section === 'errors' ? 'active' : ''} onClick={() => setSection('errors')}>{L('Error Catalogue', 'त्रुटि सूची')} ({catalog.data?.total ?? 0})</button>
        </div>
      </div>

      <ErrorBox error={catalog.error} />

      {section === 'overview' && (
        <div className="grid-2">
          <div className="card">
            <h3>{L('Hierarchical LEGO + Multi-Tier POD Architecture', 'LEGO एवं बहु-स्तरीय POD वास्तुकला')}</h3>
            <p className="small">
              Nagrik Pulse spans 14 administrative tiers (<code>NATION → STATE / UNION_TERRITORY → DIVISION → DISTRICT → CITY / MUNICIPALITY → SUBDISTRICT → BLOCK → GRAM_PANCHAYAT / URBAN_BODY → WARD → VILLAGE</code>).
              Parent nodes enforce mandatory security baselines (<code>mandated=true</code>) while allowing non-mandatory settings to be customized cleanly by child PODs via dual-control Change Requests or LEGO Dependency-checked toggles.
            </p>
            <ul className="plain small">
              <li><Pill tone="ok">Strict Data Isolation</Pill> Role-based PG pools (<code>np_iam_rw</code>, <code>np_case_rw</code>, <code>np_biz_rw</code>, <code>np_audit_rw</code>, etc.) isolate Citizen, Business/MSME, Crime, Judiciary, and Official Career Vault records.</li>
              <li><Pill tone="info">AI Local Privacy First</Pill> Zero PII leaves a POD during local SLM/LLM inference; audit trails record every access decision and configuration change.</li>
            </ul>
          </div>
          <div className="card">
            <h3>{L('End-to-End Request & Approval Lifecycle', 'एंड-टू-एंड अनुरोध व अनुमोदन प्रवाह')}</h3>
            <svg viewBox="0 0 540 240" className="dfd-svg" role="img" aria-label="Core System Data Flow">
              <rect x="20" y="30" width="120" height="44" rx="8" className="dfd-node" />
              <text x="80" y="56" textAnchor="middle" className="chart-value-text">Citizen / Biz UI</text>
              <rect x="200" y="30" width="130" height="44" rx="8" className="dfd-node" />
              <text x="265" y="56" textAnchor="middle" className="chart-value-text">API & RBAC/ABAC</text>
              <rect x="390" y="30" width="130" height="44" rx="8" className="dfd-node" />
              <text x="455" y="56" textAnchor="middle" className="chart-value-text">Workflow & DB Pools</text>
              <rect x="200" y="140" width="130" height="44" rx="8" className="dfd-node" />
              <text x="265" y="166" textAnchor="middle" className="chart-value-text">Audit Hash Chain</text>
              <rect x="390" y="140" width="130" height="44" rx="8" className="dfd-node" />
              <text x="455" y="166" textAnchor="middle" className="chart-value-text">Notify & BI Pods</text>
              <line x1="140" y1="52" x2="200" y2="52" className="dfd-edge" />
              <line x1="330" y1="52" x2="390" y2="52" className="dfd-edge" />
              <line x1="265" y1="74" x2="265" y2="140" className="dfd-edge" />
              <line x1="330" y1="162" x2="390" y2="162" className="dfd-edge" />
            </svg>
          </div>
        </div>
      )}

      {section === 'manual' && (
        <div className="card">
          <h3>{L('Portal & Role User Manual', 'पोर्टल एवं भूमिका उपयोगकर्ता मार्गदर्शिका')}</h3>
          <table className="table">
            <thead><tr><th>Role / Portal</th><th>Primary Modules</th><th>Key Controls & Governance Guarantees</th></tr></thead>
            <tbody>
              <tr><td><strong>Citizen Portal</strong></td><td>File, Track, Voice Assistant, Business/MSME, BNS Crime, Judiciary, Polls, Jan Sunwai, Works, Transparency</td><td>GPS-first jurisdiction lock, PIN Code lookup, double-booking guard on Jan Sunwai slots, GPS-enforced media audit, direct 112/108 dialing.</td></tr>
              <tr><td><strong>Officer / Supervisor</strong></td><td>Case Inbox, Escalation Ladder, Appeals, Officer Workload & Vacancies, Ground Audit</td><td>Strict SLA deadlines, escalation timers, dual-check on closure proofs, multi-queue load balancing.</td></tr>
              <tr><td><strong>Oversight / DPO / Auditor</strong></td><td>Oversight Councils, Accountability, Privacy Retention, Audit Ledger, Access Governance</td><td>Quorum enforcement (<code>NP-COC-0001</code>) blocking invalid council votes, Legal Hold & Dual-Control Crypto-Shredding, Separation-of-Duties JIT break-glass.</td></tr>
              <tr><td><strong>Super Admin / Platform Architect</strong></td><td>Hierarchy Manager, Policy Simulator, 5 Central Engines, AI Architecture & BI Analytics</td><td>Live schema & route scanner, SVG DFD modeling, 4-stage Change Approval Gate, zero-downtime hierarchy expansion, CSV/XLSX/PDF exports.</td></tr>
            </tbody>
          </table>
        </div>
      )}

      {section === 'engines' && (
        <div className="card">
          <h3>{L('Five Centralised Architecture Engines Reference', 'पाँच केंद्रीय वास्तुकला इंजन संदर्भ')}</h3>
          <table className="table">
            <thead><tr><th>Engine</th><th>Core Tables</th><th>Capabilities & APIs</th></tr></thead>
            <tbody>
              <tr><td><strong>1. Master Data Management (MDM)</strong></td><td className="mono">platform.mdm_records, mdm_merge_log</td><td>Canonical Ministries, Departments, Designations, Jurisdictions & Services with golden key deduplication & safe merge.</td></tr>
              <tr><td><strong>2. Visual Workflow Engine</strong></td><td className="mono">platform.workflow_definitions, workflow_instances</td><td>Cycle-checked DAG builder (START/APPROVAL/PARALLEL/CONDITIONAL/ESCALATION/END), SLA hours & execution history.</td></tr>
              <tr><td><strong>3. Multi-Channel Notify</strong></td><td className="mono">notify.templates, rules, in_app_messages, outbox</td><td>Unified delivery across <code>IN_APP</code>, <code>SMS</code>, <code>EMAIL</code>, <code>PUSH</code> & <code>WEBHOOK</code> plus live TopBar Bell drawer.</td></tr>
              <tr><td><strong>4. Configurable Form Builder</strong></td><td className="mono">platform.form_definitions, form_submissions</td><td>POD-scoped & versioned dynamic forms supporting conditional dependencies and retention classification metadata.</td></tr>
              <tr><td><strong>5. AI Architecture Discovery</strong></td><td className="mono">ai.architecture_snapshots, data_flow_diagrams, change_plans</td><td>Introspects live PG tables & manifests, renders SVGs, scores drift, and gates structural changes through Tech/Biz/Sec/Deploy sign-offs.</td></tr>
            </tbody>
          </table>
        </div>
      )}

      {section === 'errors' && (
        <div className="card">
          <div className="spread mb-xs">
            <h3>{L('Structured Platform Error & Remediation Catalogue', 'संरचित त्रुटि एवं समाधान सूची')}</h3>
            <input value={errFilter} onChange={(e) => setErrFilter(e.target.value)} placeholder="Search code (e.g. NP-COC, NP-JIT)..." />
          </div>
          <table className="table">
            <thead><tr><th>Code</th><th>HTTP</th><th>Category</th><th>Message</th><th>Remediation</th></tr></thead>
            <tbody>
              {filteredErrors.map((e) => (
                <tr key={e.code}>
                  <td className="mono"><strong>{e.code}</strong></td>
                  <td>{e.http}</td>
                  <td><Pill tone="info">{e.category}</Pill></td>
                  <td className="small">{locale === 'hi' ? e.messageHi : e.messageEn}</td>
                  <td className="small muted">{e.remediation}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
