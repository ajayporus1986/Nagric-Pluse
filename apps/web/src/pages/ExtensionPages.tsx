/**
 * Staff Console Dashboards for Business/MSME, BNS 2023 Crime Triage, and Judiciary/DLSA Desk.
 */
import { useState, type FormEvent } from 'react';
import { api, get } from '../api';
import { ErrorBox, Field, useAction, useAsync } from '../components';
import type { Capabilities } from '../types';
import { useT } from '../i18n';

// ===========================================================================
// 1. Staff Console Business / MSME Dashboard (#/business)
// ===========================================================================
interface BizConsoleDash {
  kpis: {
    total: number;
    submitted: number;
    active: number;
    resolved: number;
    overdue: number;
    financialImpactTotalInr: number;
  };
  byCategory: { category: string; count: number; impactInr: number }[];
}

interface BizCaseItem {
  id: string;
  referenceCode: string;
  area: { id: string; nameEn: string; nameHi: string };
  enterpriseName: string;
  enterpriseType: string;
  category: string;
  priority: string;
  subject: string;
  status: string;
  slaDueAt: string;
  financialImpactInr: number | null;
  pinCode: string | null;
  createdAt: string;
}

const BUSINESS_TRANSITIONS: Record<string, string[]> = {
  SUBMITTED: ['SCRUTINY', 'CLARIFICATION_REQUESTED', 'REJECTED'],
  SCRUTINY: ['DEPARTMENT_ACTION', 'INSPECTION_SCHEDULED', 'CLARIFICATION_REQUESTED', 'RESOLVED', 'REJECTED'],
  CLARIFICATION_REQUESTED: ['SCRUTINY', 'DEPARTMENT_ACTION', 'RESOLVED', 'REJECTED'],
  INSPECTION_SCHEDULED: ['DEPARTMENT_ACTION', 'CLARIFICATION_REQUESTED', 'RESOLVED', 'REJECTED'],
  DEPARTMENT_ACTION: ['INSPECTION_SCHEDULED', 'CLARIFICATION_REQUESTED', 'RESOLVED', 'REJECTED'],
  RESOLVED: ['CLOSED', 'DEPARTMENT_ACTION'],
  CLOSED: [],
  REJECTED: ['SCRUTINY']
};

export function BusinessDashboardPage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { locale } = useT();
  const canUpdate = Boolean(caps['business.cases']?.update);
  const [statusFilter, setStatusFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [toStatus, setToStatus] = useState('SCRUTINY');
  const [inspectionDate, setInspectionDate] = useState('');
  const [note, setNote] = useState('');
  const [clarPrompt, setClarPrompt] = useState('');
  const [resNote, setResNote] = useState('');

  const dash = useAsync(
    () => get<BizConsoleDash>(`/api/v1/business/console/dashboard?nodeId=${encodeURIComponent(nodeId)}`, locale),
    [nodeId, locale]
  );
  const list = useAsync(
    () =>
      get<{ cases: BizCaseItem[] }>(
        `/api/v1/business/console/cases?nodeId=${encodeURIComponent(nodeId)}${statusFilter ? `&status=${encodeURIComponent(statusFilter)}` : ''}`,
        locale
      ),
    [nodeId, statusFilter, locale]
  );

  const act = useAction(async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedId) return;
    await api(
      'PATCH',
      `/api/v1/business/console/cases/${selectedId}/transition`,
      {
        toStatus,
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(inspectionDate ? { inspectionDate } : {}),
        ...(toStatus === 'CLARIFICATION_REQUESTED' && clarPrompt.trim() ? { clarificationPrompt: clarPrompt.trim() } : {}),
        ...(toStatus === 'RESOLVED' && resNote.trim() ? { resolutionNote: resNote.trim() } : {})
      },
      locale
    );
    setNote('');
    setInspectionDate('');
    setClarPrompt('');
    setResNote('');
    dash.reload();
    list.reload();
  });

  const k = dash.data?.kpis;
  const sel = list.data?.cases.find((c) => c.id === selectedId);

  return (
    <div className="stack">
      <section className="card">
        <h2>{locale === 'hi' ? 'व्यापार एवं MSME सुगमता डैशबोर्ड' : 'Business & MSME Ease-of-Doing-Business Console'}</h2>
        <p className="help">
          {locale === 'hi'
            ? 'नागरिक शिकायतों से पृथक व्यावसायिक, कर (GST/आयकर), लाइसेंस एवं MSME मामले।'
            : 'Isolated Business, Tax (GST/Income Tax), Clearance & MSME workflow separated from citizen civic queues.'}
        </p>
        <div className="row">
          <div className="stat"><span>Total</span><strong>{k?.total ?? 0}</strong></div>
          <div className="stat"><span>Submitted</span><strong>{k?.submitted ?? 0}</strong></div>
          <div className="stat"><span>In Action</span><strong>{k?.active ?? 0}</strong></div>
          <div className="stat"><span>Resolved</span><strong>{k?.resolved ?? 0}</strong></div>
          <div className="stat"><span>Overdue SLA</span><strong>{k?.overdue ?? 0}</strong></div>
          <div className="stat"><span>Financial Impact</span><strong>₹{(k?.financialImpactTotalInr ?? 0).toLocaleString('en-IN')}</strong></div>
        </div>
      </section>

      <section className="card">
        <div className="spread">
          <h3>{locale === 'hi' ? 'व्यापार मामले कतार' : 'Business & MSME Queue'}</h3>
          <div className="row">
            <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
              <option value="">All Categories</option>
              <option value="TAX_GST">TAX_GST</option>
              <option value="INCOME_TAX">INCOME_TAX</option>
              <option value="LICENSING">LICENSING</option>
              <option value="MSME_CREDIT">MSME_CREDIT</option>
              <option value="FIRE_NOC">FIRE_NOC</option>
              <option value="POLLUTION_NOC">POLLUTION_NOC</option>
              <option value="OTHER">OTHER</option>
            </select>
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="">All Statuses</option>
              <option value="SUBMITTED">SUBMITTED</option>
              <option value="SCRUTINY">SCRUTINY</option>
              <option value="DEPARTMENT_ACTION">DEPARTMENT_ACTION</option>
              <option value="INSPECTION_SCHEDULED">INSPECTION_SCHEDULED</option>
              <option value="CLARIFICATION_REQUESTED">CLARIFICATION_REQUESTED</option>
              <option value="RESOLVED">RESOLVED</option>
              <option value="CLOSED">CLOSED</option>
            </select>
          </div>
        </div>
        <ErrorBox error={list.error ?? dash.error} onRetry={list.reload} />
        <table className="tbl">
          <thead>
            <tr>
              <th>Ref</th>
              <th>Enterprise</th>
              <th>Category</th>
              <th>Priority</th>
              <th>Impact</th>
              <th>Status</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {(list.data?.cases ?? [])
              .filter((c) => !categoryFilter || c.category === categoryFilter)
              .map((c) => (
              <tr key={c.id}>
                <td><code>{c.referenceCode}</code></td>
                <td>
                  <strong>{c.enterpriseName}</strong> ({c.enterpriseType})
                  <div className="muted small">{c.subject}</div>
                </td>
                <td>{c.category}</td>
                <td><span className="pill">{c.priority}</span></td>
                <td>{c.financialImpactInr ? `₹${c.financialImpactInr.toLocaleString('en-IN')}` : '—'}</td>
                <td><span className="pill">{c.status}</span></td>
                <td>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      setSelectedId(c.id);
                      const valid = BUSINESS_TRANSITIONS[c.status];
                      if (valid?.[0]) setToStatus(valid[0]);
                    }}
                  >
                    {locale === 'hi' ? 'चुनें' : 'Select'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {sel && canUpdate && (
        <section className="card">
          <h3>Update Case: {sel.referenceCode} ({sel.enterpriseName})</h3>
          <form onSubmit={(e) => void act.run(e)}>
            <div className="row">
              <Field label="Next Status">
                <select value={toStatus} onChange={(e) => setToStatus(e.target.value)}>
                  {(BUSINESS_TRANSITIONS[sel.status] ?? ['SCRUTINY', 'DEPARTMENT_ACTION', 'INSPECTION_SCHEDULED', 'CLARIFICATION_REQUESTED', 'RESOLVED', 'CLOSED', 'REJECTED']).map((st) => (
                    <option key={st} value={st}>{st}</option>
                  ))}
                </select>
              </Field>
              {toStatus === 'INSPECTION_SCHEDULED' && (
                <Field label="Inspection Date">
                  <input type="date" value={inspectionDate} onChange={(e) => setInspectionDate(e.target.value)} />
                </Field>
              )}
              <Field label="Officer Note">
                <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} />
              </Field>
            </div>
            {toStatus === 'CLARIFICATION_REQUESTED' && (
              <Field label="Clarification Prompt to Business">
                <textarea rows={2} value={clarPrompt} onChange={(e) => setClarPrompt(e.target.value)} required />
              </Field>
            )}
            {toStatus === 'RESOLVED' && (
              <Field label="Resolution Summary">
                <textarea rows={2} value={resNote} onChange={(e) => setResNote(e.target.value)} required />
              </Field>
            )}
            <ErrorBox error={act.error} />
            <button type="submit" disabled={act.busy}>Apply Status Update</button>
          </form>
        </section>
      )}
    </div>
  );
}

// ===========================================================================
// 2. Staff Console BNS 2023 Crime & Suspicious Activity Dispatch (#/crime)
// ===========================================================================
export function CrimeConsolePage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { locale } = useT();
  const canUpdate = Boolean(caps['crime.reports']?.update);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [toStatus, setToStatus] = useState('DISPATCHED_TO_DEPARTMENT');
  const [deptRef, setDeptRef] = useState('');
  const [note, setNote] = useState('');

  const list = useAsync(
    () =>
      get<{
        reports: {
          id: string;
          referenceCode: string;
          targetDepartment: string;
          disclosureMode: string;
          bnsSection: string;
          urgency: string;
          subject: string;
          description: string;
          informantLabel: string;
          status: string;
          assignedDepartmentRef: string | null;
        }[];
      }>(`/api/v1/crime/console/reports?nodeId=${encodeURIComponent(nodeId)}`, locale),
    [nodeId, locale]
  );

  const act = useAction(async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedId) return;
    await api(
      'PATCH',
      `/api/v1/crime/console/reports/${selectedId}/status`,
      {
        toStatus,
        ...(deptRef.trim() ? { assignedDepartmentRef: deptRef.trim() } : {}),
        ...(note.trim() ? { note: note.trim() } : {})
      },
      locale
    );
    setDeptRef('');
    setNote('');
    list.reload();
  });

  const sel = list.data?.reports.find((r) => r.id === selectedId);

  return (
    <div className="stack">
      <section className="card">
        <h2>{locale === 'hi' ? 'BNS 2023 अपराध व संदिग्ध गतिविधि नियंत्रण कक्ष' : 'BNS 2023 Crime & Suspicious Activity Triage Console'}</h2>
        <ErrorBox error={list.error} onRetry={list.reload} />
        <table className="tbl">
          <thead>
            <tr>
              <th>Ref</th>
              <th>BNS Section</th>
              <th>Department</th>
              <th>Informant Tier</th>
              <th>Urgency</th>
              <th>Status</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {(list.data?.reports ?? []).map((r) => (
              <tr key={r.id}>
                <td><code>{r.referenceCode}</code></td>
                <td><strong>{r.bnsSection}</strong><div className="muted small">{r.subject}</div></td>
                <td>{r.targetDepartment}</td>
                <td>{r.informantLabel}</td>
                <td><span className="pill">{r.urgency}</span></td>
                <td><span className="pill">{r.status}</span></td>
                <td><button type="button" className="secondary" onClick={() => setSelectedId(r.id)}>Triage</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {sel && canUpdate && (
        <section className="card">
          <h3>Dispatch / Update: {sel.referenceCode}</h3>
          <p>{sel.description}</p>
          <form onSubmit={(e) => void act.run(e)}>
            <div className="row">
              <Field label="Status">
                <select value={toStatus} onChange={(e) => setToStatus(e.target.value)}>
                  <option value="TRIAGED">TRIAGED</option>
                  <option value="DISPATCHED_TO_DEPARTMENT">DISPATCHED_TO_DEPARTMENT</option>
                  <option value="PRELIMINARY_INQUIRY">PRELIMINARY_INQUIRY</option>
                  <option value="ACTION_INITIATED">ACTION_INITIATED</option>
                  <option value="CLOSED">CLOSED</option>
                  <option value="UNSUBSTANTIATED">UNSUBSTANTIATED</option>
                </select>
              </Field>
              <Field label="Assigned Police Station / Agency Unit Ref">
                <input value={deptRef} onChange={(e) => setDeptRef(e.target.value)} maxLength={120} />
              </Field>
            </div>
            <Field label="Officer Action Note">
              <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} />
            </Field>
            <ErrorBox error={act.error} />
            <button type="submit" disabled={act.busy}>Save Dispatch</button>
          </form>
        </section>
      )}
    </div>
  );
}

// ===========================================================================
// 3. Staff Console Judiciary & DLSA Desk (#/judiciary)
// ===========================================================================
export function JudiciaryConsolePage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { locale } = useT();
  const canUpdate = Boolean(caps['judiciary.portal']?.update);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [toStatus, setToStatus] = useState('PANEL_LAWYER_ASSIGNED');
  const [note, setNote] = useState('');

  const list = useAsync(
    () =>
      get<{
        requests: {
          id: string; referenceCode: string; requestType: string; caseCnrNumber: string | null;
          subject: string; description: string; status: string; note: string | null;
        }[];
      }>(`/api/v1/judiciary/console/requests?nodeId=${encodeURIComponent(nodeId)}`, locale),
    [nodeId, locale]
  );

  const act = useAction(async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedId) return;
    await api(
      'PATCH',
      `/api/v1/judiciary/console/requests/${selectedId}/status`,
      { toStatus, ...(note.trim() ? { note: note.trim() } : {}) },
      locale
    );
    setNote('');
    list.reload();
  });

  const sel = list.data?.requests.find((r) => r.id === selectedId);

  return (
    <div className="stack">
      <section className="card">
        <h2>{locale === 'hi' ? 'न्यायालय प्रशासन एवं DLSA विधिक सहायता डेस्क' : 'Judiciary Admin & DLSA Legal Aid Desk'}</h2>
        <ErrorBox error={list.error} onRetry={list.reload} />
        <table className="tbl">
          <thead>
            <tr>
              <th>Ref</th>
              <th>Type</th>
              <th>CNR No.</th>
              <th>Subject</th>
              <th>Status</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {(list.data?.requests ?? []).map((r) => (
              <tr key={r.id}>
                <td><code>{r.referenceCode}</code></td>
                <td>{r.requestType}</td>
                <td>{r.caseCnrNumber ?? '—'}</td>
                <td>{r.subject}</td>
                <td><span className="pill">{r.status}</span></td>
                <td><button type="button" className="secondary" onClick={() => setSelectedId(r.id)}>Manage</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {sel && canUpdate && (
        <section className="card">
          <h3>Update Request: {sel.referenceCode}</h3>
          <p>{sel.description}</p>
          <form onSubmit={(e) => void act.run(e)}>
            <div className="row">
              <Field label="Status">
                <select value={toStatus} onChange={(e) => setToStatus(e.target.value)}>
                  <option value="DLSA_REVIEW">DLSA_REVIEW</option>
                  <option value="PANEL_LAWYER_ASSIGNED">PANEL_LAWYER_ASSIGNED</option>
                  <option value="SCHEDULED">SCHEDULED</option>
                  <option value="RESOLVED">RESOLVED</option>
                  <option value="CLOSED">CLOSED</option>
                </select>
              </Field>
              <Field label="DLSA / Registry Note">
                <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} />
              </Field>
            </div>
            <ErrorBox error={act.error} />
            <button type="submit" disabled={act.busy}>Save Update</button>
          </form>
        </section>
      )}
    </div>
  );
}
