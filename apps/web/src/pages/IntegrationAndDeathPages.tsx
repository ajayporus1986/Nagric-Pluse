import React, { useMemo, useState } from 'react';
import { get, post } from '../api';
import { ConfirmButton, Dialog, Empty, ErrorBox, Field, Pill, useAction, useAsync } from '../components';
import type { Capabilities } from '../types';

function asList<T = any>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

function healthTone(status?: string): 'ok' | 'warn' | 'off' | 'info' {
  const s = (status || '').toUpperCase();
  if (s === 'ONLINE' || s === 'HEALTHY' || s === 'PASSED' || s === 'CONFIRMED' || s === 'APPLIED_INTERNAL' || s === 'COMPLETED') {
    return 'ok';
  }
  if (s === 'DOWN' || s === 'FAILED' || s === 'DEGRADED' || s === 'ERROR') {
    return 'warn';
  }
  if (s === 'DISABLED' || s === 'ARCHIVED') {
    return 'off';
  }
  return 'info';
}

/* ═══════════════════════════════════════════════════════════════════════════
   1. CENTRAL INTEGRATION HEALTH CENTRE & SERVICE / MINISTRY AVAILABILITY
   ═══════════════════════════════════════════════════════════════════════════ */
export function IntegrationHealthPage({ nodeId }: { nodeId: string; caps?: Capabilities }) {
  const act = useAction();
  const [categoryFilter, setCategoryFilter] = useState<string>('');
  const [subView, setSubView] = useState<'services' | 'components' | 'incidents' | 'qa'>('services');
  const [resolveTarget, setResolveTarget] = useState<any | null>(null);
  const [resolutionNote, setResolutionNote] = useState('');
  const [statusSearch, setStatusSearch] = useState('');
  const [qaForm, setQaForm] = useState({
    gateCode: 'G1',
    taxonomyDomain: 'Functional Testing',
    testCaseId: 'TC-SMOKE-01',
    title: '',
    targetModule: 'platform.hierarchy',
    podLevel: 'NATIONAL',
    status: 'PASSED',
    expectedResult: 'API returns 200 OK with expected payload',
    actualResult: 'Verified cleanly against live environment',
    evidenceRef: ''
  });

  const healthQ = useAsync(
    () =>
      get<any>(
        `/api/v1/integ/health/summary?nodeId=${encodeURIComponent(nodeId)}${categoryFilter ? `&category=${encodeURIComponent(categoryFilter)}` : ''}`
      ),
    [nodeId, categoryFilter]
  );
  const qaQ = useAsync(() => get<any>('/api/v1/integ/qa/gates'), []);

  const summary = healthQ.data?.summary ?? {};
  const components = asList(healthQ.data?.components);
  const ministries = asList(healthQ.data?.ministriesAndDepartments);
  const servicesStatus = asList(healthQ.data?.servicesStatus);
  const pods = asList(healthQ.data?.pods);
  const aiModels = asList(healthQ.data?.aiModels);
  const notifyChannels = asList(healthQ.data?.notificationChannels);
  const incidents = asList(healthQ.data?.incidents);
  const probes = asList(healthQ.data?.recentProbes);
  const qaGates = asList(qaQ.data?.gates);
  const qaRuns = asList(qaQ.data?.testRuns);

  const filteredMinistries = useMemo(() => {
    const q = statusSearch.trim().toLowerCase();
    if (!q) return ministries;
    return ministries.filter((m) =>
      [m.nameEn, m.nameHi, m.kind, m.nodeId, m.systemStatus].some((v) => String(v || '').toLowerCase().includes(q))
    );
  }, [ministries, statusSearch]);

  const filteredServices = useMemo(() => {
    const q = statusSearch.trim().toLowerCase();
    if (!q) return servicesStatus;
    return servicesStatus.filter((s) =>
      [s.nameEn, s.code, s.departmentEn, s.nodeId, s.systemStatus].some((v) => String(v || '').toLowerCase().includes(q))
    );
  }, [servicesStatus, statusSearch]);

  const probeComponent = (componentKey = 'ALL') =>
    act.run(async () => {
      await post('/api/v1/integ/health/probe', { componentKey });
      healthQ.reload();
    });

  const submitResolve = () =>
    act.run(async () => {
      if (!resolveTarget) return;
      await post(`/api/v1/integ/health/incidents/${encodeURIComponent(resolveTarget.id)}/resolve`, {
        resolutionNote
      });
      setResolveTarget(null);
      setResolutionNote('');
      healthQ.reload();
    });

  const recordQaRun = () =>
    act.run(async () => {
      await post('/api/v1/integ/qa/test-runs', {
        ...qaForm,
        evidenceRef: qaForm.evidenceRef.trim() || undefined
      });
      setQaForm((f) => ({ ...f, title: '', evidenceRef: '' }));
      qaQ.reload();
    });

  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <div>
          <h2>Integration Health Centre & Ministry / Service Online Monitor</h2>
          <p className="muted">
            Live availability across every Ministry, Department, Citizen Service, Database, POD, AI Model, Notification Channel, and Release Gate.
          </p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button className="btn" onClick={() => { healthQ.reload(); qaQ.reload(); }}>Refresh</button>
          <button className="btn primary" disabled={act.busy} onClick={() => probeComponent('ALL')}>
            Probe All Components
          </button>
        </div>
      </div>

      <ErrorBox error={act.error || healthQ.error || qaQ.error} />

      <div className="grid4">
        <div className="card">
          <div className="muted">Ministries & Depts Online / Down</div>
          <div className="kpi">
            {summary.entitiesOnline ?? 0} <span className="muted" style={{ fontSize: 16 }}>/ {summary.entitiesDown ?? 0} down</span>
          </div>
        </div>
        <div className="card">
          <div className="muted">Public Services Online / Down</div>
          <div className="kpi">
            {summary.servicesOnline ?? 0} <span className="muted" style={{ fontSize: 16 }}>/ {summary.servicesDown ?? 0} down</span>
          </div>
        </div>
        <div className="card">
          <div className="muted">Healthy / Failed Components</div>
          <div className="kpi">
            {summary.healthyCount ?? 0} <span className="muted" style={{ fontSize: 16 }}>/ {summary.failedOrDegradedCount ?? 0} fail</span>
          </div>
        </div>
        <div className="card">
          <div className="muted">Awaiting External / Open Incidents</div>
          <div className="kpi">
            {summary.notConfiguredCount ?? 0} <span className="muted" style={{ fontSize: 16 }}>/ {summary.openIncidents ?? 0} open</span>
          </div>
        </div>
      </div>

      <div className="row" style={{ gap: 8, flexWrap: 'wrap', justifyContent: 'space-between' }}>
        <div className="row" style={{ gap: 8 }}>
          <button className={`btn ${subView === 'services' ? 'primary' : ''}`} onClick={() => setSubView('services')}>
            Ministries & Services Status ({ministries.length + servicesStatus.length})
          </button>
          <button className={`btn ${subView === 'components' ? 'primary' : ''}`} onClick={() => setSubView('components')}>
            System & External Health ({components.length})
          </button>
          <button className={`btn ${subView === 'incidents' ? 'primary' : ''}`} onClick={() => setSubView('incidents')}>
            Incidents & Probes ({incidents.length})
          </button>
          <button className={`btn ${subView === 'qa' ? 'primary' : ''}`} onClick={() => setSubView('qa')}>
            Enterprise QA Release Gates ({qaGates.length})
          </button>
        </div>
        {subView === 'services' && (
          <input
            value={statusSearch}
            onChange={(e) => setStatusSearch(e.target.value)}
            placeholder="Filter ministry, department, service, ONLINE/DOWN..."
            style={{ minWidth: 280 }}
          />
        )}
        {subView === 'components' && (
          <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
            <option value="">All Categories</option>
            <option value="SECURITY_TLS">Core Security & Database</option>
            <option value="WORKFLOW_ENGINE">Workflow & Escalation Engines</option>
            <option value="AI_MODEL">AI Providers</option>
            <option value="NOTIFICATION_CHANNEL">Notification Channels</option>
            <option value="DATA_SOURCE">Data Sources & Statutory</option>
            <option value="POD_CONNECTIVITY">POD Connectivity</option>
          </select>
        )}
      </div>

      {subView === 'services' && (
        <div className="stack">
          <div className="card">
            <h3>Ministries, Departments & Authorities Live Availability ({filteredMinistries.length})</h3>
            {filteredMinistries.length === 0 ? (
              <Empty message="No ministries or departments found under this scope." />
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>Ministry / Department</th>
                    <th>Kind</th>
                    <th>Scope Node</th>
                    <th>System Status</th>
                    <th>Diagnostic Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredMinistries.map((m: any) => (
                    <tr key={m.id}>
                      <td>
                        <div><strong>{m.nameEn}</strong></div>
                        {m.nameHi && <div className="muted">{m.nameHi}</div>}
                      </td>
                      <td><Pill tone="info">{m.kind}</Pill></td>
                      <td><code>{m.nodeId}</code></td>
                      <td><Pill tone={healthTone(m.systemStatus)}>{m.systemStatus}</Pill></td>
                      <td>{m.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="card">
            <h3>Citizen & Departmental Services Online / Down Status ({filteredServices.length})</h3>
            {filteredServices.length === 0 ? (
              <Empty message="No public services configured in this jurisdiction." />
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>Service Code & Name</th>
                    <th>Department</th>
                    <th>SLA (Days)</th>
                    <th>Node</th>
                    <th>Status</th>
                    <th>Availability Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredServices.map((s: any) => (
                    <tr key={s.id}>
                      <td>
                        <div><strong>{s.nameEn}</strong></div>
                        <code>{s.code}</code>
                      </td>
                      <td>{s.departmentEn || '-'}</td>
                      <td>{s.slaDays ?? '-'}</td>
                      <td><code>{s.nodeId}</code></td>
                      <td><Pill tone={healthTone(s.systemStatus)}>{s.systemStatus}</Pill></td>
                      <td>{s.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="grid3">
            <div className="card">
              <h4>POD Roots ({pods.length})</h4>
              {pods.map((p: any) => (
                <div key={p.pod_id} className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                  <span><code>{p.pod_id}</code> ({p.pod_tier})</span>
                  <Pill tone={healthTone(p.last_health_status || p.status)}>{p.last_health_status || p.status}</Pill>
                </div>
              ))}
            </div>
            <div className="card">
              <h4>AI Providers ({aiModels.length})</h4>
              {aiModels.map((a: any) => (
                <div key={a.code} className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                  <span><strong>{a.code}</strong> ({a.protocol})</span>
                  <Pill tone={a.last_health_ok === true ? 'ok' : a.enabled ? 'info' : 'off'}>
                    {a.last_health_ok === true ? 'HEALTHY' : a.enabled ? 'NOT_PROBED' : 'DISABLED'}
                  </Pill>
                </div>
              ))}
            </div>
            <div className="card">
              <h4>Notification Channels ({notifyChannels.length})</h4>
              {notifyChannels.map((n: any) => (
                <div key={n.code} className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                  <span><code>{n.channel}</code></span>
                  <Pill tone={healthTone(n.config_status)}>{n.config_status || 'NOT_CONFIGURED'}</Pill>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {subView === 'components' && (
        <div className="card">
          <h3>Central Health Component Registry</h3>
          {components.length === 0 ? (
            <Empty message="No health components registered." />
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Component</th>
                  <th>Category</th>
                  <th>Status</th>
                  <th>Latency / Failures</th>
                  <th>Owner & Team</th>
                  <th>Last Error / Diag ID</th>
                  <th>Probe</th>
                </tr>
              </thead>
              <tbody>
                {components.map((c: any) => (
                  <tr key={c.componentKey}>
                    <td>
                      <div><strong>{c.displayNameEn || c.componentKey}</strong></div>
                      <code>{c.componentKey}</code>
                    </td>
                    <td><Pill tone="info">{c.category}</Pill></td>
                    <td><Pill tone={healthTone(c.status)}>{c.status}</Pill></td>
                    <td>{c.latencyMs ?? '-'} ms / {c.consecutiveFailures ?? 0} fails</td>
                    <td>
                      <div>{c.ownerName || '-'}</div>
                      <div className="muted" style={{ fontSize: 12 }}>{c.ownerTeam || c.ownerRole || ''}</div>
                    </td>
                    <td style={{ fontSize: 12 }}>
                      {c.lastErrorCode && <div><code>{c.lastErrorCode}</code></div>}
                      {c.lastErrorDetail && <div className="muted">{c.lastErrorDetail}</div>}
                      {c.diagnosticId && <div><code>{c.diagnosticId}</code></div>}
                    </td>
                    <td>
                      <button className="btn" disabled={act.busy} onClick={() => probeComponent(c.componentKey)}>Probe</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {subView === 'incidents' && (
        <div className="stack">
          <div className="card">
            <h3>Health Incidents & Ownership ({incidents.length})</h3>
            {incidents.length === 0 ? (
              <Empty message="Zero active or historical health incidents." />
            ) : (
              <table className="table">
                <thead>
                  <tr><th>Component</th><th>Title / Severity</th><th>Assigned Owner</th><th>Diagnostic ID</th><th>Status</th><th>Action</th></tr>
                </thead>
                <tbody>
                  {incidents.map((inc: any) => (
                    <tr key={inc.id}>
                      <td><code>{inc.componentKey}</code></td>
                      <td>
                        <div><strong>{inc.title}</strong></div>
                        <Pill tone={inc.severity === 'CRITICAL' ? 'warn' : 'info'}>{inc.severity}</Pill>
                      </td>
                      <td>{inc.assignedOwner || inc.assignedTeam || '-'}</td>
                      <td><code>{inc.diagnosticId || '-'}</code></td>
                      <td><Pill tone={inc.status === 'RESOLVED' ? 'ok' : 'warn'}>{inc.status}</Pill></td>
                      <td>
                        {inc.status !== 'RESOLVED' ? (
                          <button className="btn primary" onClick={() => setResolveTarget(inc)}>Resolve</button>
                        ) : (
                          <span className="muted">{inc.resolutionNote || 'Resolved'}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="card">
            <h3>Recent Health Probes ({probes.length})</h3>
            <table className="table">
              <thead><tr><th>Component</th><th>Kind</th><th>Status</th><th>Latency</th><th>Diagnostic ID</th><th>Checked</th></tr></thead>
              <tbody>
                {probes.slice(0, 20).map((p: any) => (
                  <tr key={p.id}>
                    <td><code>{p.componentKey}</code></td>
                    <td>{p.probeKind}</td>
                    <td><Pill tone={healthTone(p.status)}>{p.status}</Pill></td>
                    <td>{p.latencyMs ?? '-'} ms</td>
                    <td><code>{p.diagnosticId || '-'}</code></td>
                    <td>{String(p.checkedAt || '').slice(0, 19)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subView === 'qa' && (
        <div className="stack">
          <div className="card">
            <h3>Enterprise Release Quality Gates (G1 - G10)</h3>
            {qaGates.length === 0 ? (
              <Empty message="No release gates initialized." />
            ) : (
              <table className="table">
                <thead><tr><th>Gate</th><th>Domain & Requirement</th><th>Status</th><th>Pass Rate</th><th>Evidence Summary</th></tr></thead>
                <tbody>
                  {qaGates.map((g: any) => (
                    <tr key={g.gateCode || g.gate_code}>
                      <td><code>{g.gateCode || g.gate_code}</code></td>
                      <td>
                        <div><strong>{g.gateNameEn || g.title_en}</strong></div>
                        <div className="muted" style={{ fontSize: 12 }}>{g.taxonomyScope || g.taxonomy_domain}</div>
                      </td>
                      <td><Pill tone={healthTone(g.status)}>{g.status}</Pill></td>
                      <td>{g.passRatePct ?? g.pass_rate_pct ?? 0}%</td>
                      <td>{g.evidenceSummary || g.evidence_summary || '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="card stack">
            <h3>Log Verified QA Test Run Against Gate</h3>
            <div className="grid3">
              <Field label="Release Gate">
                <select value={qaForm.gateCode} onChange={(e) => setQaForm({ ...qaForm, gateCode: e.target.value })}>
                  {['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9', 'G10'].map((gc) => (
                    <option key={gc} value={gc}>{gc}</option>
                  ))}
                </select>
              </Field>
              <Field label="Taxonomy Domain"><input value={qaForm.taxonomyDomain} onChange={(e) => setQaForm({ ...qaForm, taxonomyDomain: e.target.value })} /></Field>
              <Field label="Test Case ID"><input value={qaForm.testCaseId} onChange={(e) => setQaForm({ ...qaForm, testCaseId: e.target.value })} /></Field>
              <Field label="Target Module"><input value={qaForm.targetModule} onChange={(e) => setQaForm({ ...qaForm, targetModule: e.target.value })} /></Field>
              <Field label="Result Status">
                <select value={qaForm.status} onChange={(e) => setQaForm({ ...qaForm, status: e.target.value })}>
                  <option value="PASSED">PASSED</option>
                  <option value="AWAITING_EXTERNAL_INTEGRATION">AWAITING_EXTERNAL_INTEGRATION</option>
                  <option value="FAILED">FAILED</option>
                  <option value="BLOCKED">BLOCKED</option>
                </select>
              </Field>
              <Field label="Evidence Ref"><input value={qaForm.evidenceRef} onChange={(e) => setQaForm({ ...qaForm, evidenceRef: e.target.value })} placeholder="vitest / e2e log ref" /></Field>
            </div>
            <Field label="Test Title"><input value={qaForm.title} onChange={(e) => setQaForm({ ...qaForm, title: e.target.value })} /></Field>
            <div className="grid2">
              <Field label="Expected Result"><input value={qaForm.expectedResult} onChange={(e) => setQaForm({ ...qaForm, expectedResult: e.target.value })} /></Field>
              <Field label="Actual Observed Result"><input value={qaForm.actualResult} onChange={(e) => setQaForm({ ...qaForm, actualResult: e.target.value })} /></Field>
            </div>
            <button className="btn primary" disabled={act.busy || !qaForm.title.trim()} onClick={recordQaRun}>Record QA Evidence Run</button>

            <h4>Recent QA Evidence Executions ({qaRuns.length})</h4>
            {qaRuns.length > 0 && (
              <table className="table">
                <thead><tr><th>Case ID / Title</th><th>Gate</th><th>Domain</th><th>Status</th><th>Diagnostic ID</th></tr></thead>
                <tbody>
                  {qaRuns.slice(0, 20).map((r: any) => (
                    <tr key={r.id}>
                      <td><code>{r.testCaseId || r.test_case_id}</code> — {r.title}</td>
                      <td><code>{r.gateCode || r.gate_code}</code></td>
                      <td>{r.taxonomyDomain || r.taxonomy_domain}</td>
                      <td><Pill tone={healthTone(r.status)}>{r.status}</Pill></td>
                      <td><code>{r.diagnosticId || r.diagnostic_id}</code></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      <Dialog open={Boolean(resolveTarget)} title={`Resolve Incident: ${resolveTarget?.componentKey || ''}`} onClose={() => setResolveTarget(null)}>
        <div className="stack">
          <Field label="Resolution Note">
            <textarea rows={3} value={resolutionNote} onChange={(e) => setResolutionNote(e.target.value)} />
          </Field>
          <button className="btn primary" disabled={act.busy || !resolutionNote.trim()} onClick={submitResolve}>
            Mark Incident Resolved
          </button>
        </div>
      </Dialog>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   2. CIVIL DEATH REGISTRATION & MULTI-MINISTRY / UIDAI PROPAGATION ENGINE
   ═══════════════════════════════════════════════════════════════════════════ */
export function DeathSyncPage({ nodeId }: { nodeId: string; caps?: Capabilities }) {
  const act = useAction();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [receipts, setReceipts] = useState<Record<string, string>>({});
  const [form, setForm] = useState({
    deceasedFullName: '',
    personCategory: 'CITIZEN',
    dateOfDeath: new Date().toISOString().slice(0, 10),
    placeOfDeath: '',
    causeCategory: 'NATURAL',
    crsCertificateNo: '',
    mobileNumber: '',
    aadhaarNumber: '',
    panNumber: '',
    epicNumber: '',
    informantName: '',
    informantRelation: ''
  });

  const regsQ = useAsync(
    () => get<any>(`/api/v1/citizen/death-registrations?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );
  const detailQ = useAsync(
    () =>
      selectedId
        ? get<any>(`/api/v1/citizen/death-registrations/${encodeURIComponent(selectedId)}`)
        : Promise.resolve(null),
    [selectedId]
  );

  const registrations = asList(regsQ.data?.registrations);
  const detail = detailQ.data;
  const propagations = asList(detail?.propagations);

  const registerDeath = () =>
    act.run(async () => {
      const payload: Record<string, unknown> = {
        nodeId,
        deceasedFullName: form.deceasedFullName,
        personCategory: form.personCategory,
        dateOfDeath: form.dateOfDeath,
        placeOfDeath: form.placeOfDeath,
        causeCategory: form.causeCategory,
        crsCertificateNo: form.crsCertificateNo,
        informantName: form.informantName,
        informantRelation: form.informantRelation
      };
      if (form.mobileNumber.trim()) payload.mobileNumber = form.mobileNumber.trim();
      if (form.aadhaarNumber.trim()) payload.aadhaarNumber = form.aadhaarNumber.trim();
      if (form.panNumber.trim()) payload.panNumber = form.panNumber.trim().toUpperCase();
      if (form.epicNumber.trim()) payload.epicNumber = form.epicNumber.trim().toUpperCase();

      const res = await post<any>('/api/v1/citizen/death-registrations', payload);
      setForm({
        deceasedFullName: '',
        personCategory: 'CITIZEN',
        dateOfDeath: new Date().toISOString().slice(0, 10),
        placeOfDeath: '',
        causeCategory: 'NATURAL',
        crsCertificateNo: '',
        mobileNumber: '',
        aadhaarNumber: '',
        panNumber: '',
        epicNumber: '',
        informantName: '',
        informantRelation: ''
      });
      regsQ.reload();
      if (res?.id) setSelectedId(res.id);
    });

  const verifyCrs = (id: string) =>
    act.run(async () => {
      await post(`/api/v1/citizen/death-registrations/${encodeURIComponent(id)}/verify-crs`, {});
      regsQ.reload();
      detailQ.reload();
    });

  const approveAndPropagate = (id: string) =>
    act.run(async () => {
      await post(`/api/v1/citizen/death-registrations/${encodeURIComponent(id)}/approve-propagate`, {});
      regsQ.reload();
      detailQ.reload();
    });

  const reconcileTarget = (propId: string) =>
    act.run(async () => {
      const ref = (receipts[propId] || '').trim();
      await post(`/api/v1/citizen/death-propagations/${encodeURIComponent(propId)}/reconcile`, {
        externalReceiptRef: ref || undefined
      });
      detailQ.reload();
      regsQ.reload();
    });

  return (
    <div className="stack">
      <div>
        <h2>Civil Death Registry & Multi-Ministry / UIDAI Synchronization</h2>
        <p className="muted">
          Dual-control civil vital event pipeline: verifies CRS death certificate, deactivates citizen/officer access, updates all active Ministries/Departments, and tracks statutory external sync (UIDAI, RGI CRS, ECI, PFMS, PDS, Bhulekh, Vahan, ABDM, Passport, CBDT PAN, Municipal).
        </p>
      </div>

      <ErrorBox error={act.error || regsQ.error || detailQ.error} />

      <div className="card stack">
        <h3>Register Civil Death Event (Salted Identifier Hash — Zero Plaintext Aadhaar/PAN Stored)</h3>
        <div className="grid3">
          <Field label="Deceased Full Name"><input value={form.deceasedFullName} onChange={(e) => setForm({ ...form, deceasedFullName: e.target.value })} /></Field>
          <Field label="Person Category">
            <select value={form.personCategory} onChange={(e) => setForm({ ...form, personCategory: e.target.value })}>
              <option value="CITIZEN">CITIZEN</option>
              <option value="STAFF_OFFICER">STAFF_OFFICER</option>
              <option value="PENSIONER">PENSIONER</option>
              <option value="PROPERTY_OWNER">PROPERTY_OWNER</option>
              <option value="RATION_BENEFICIARY">RATION_BENEFICIARY</option>
            </select>
          </Field>
          <Field label="Date of Death"><input type="date" value={form.dateOfDeath} onChange={(e) => setForm({ ...form, dateOfDeath: e.target.value })} /></Field>
          <Field label="Place of Death"><input value={form.placeOfDeath} onChange={(e) => setForm({ ...form, placeOfDeath: e.target.value })} placeholder="Hospital / City" /></Field>
          <Field label="Cause Category">
            <select value={form.causeCategory} onChange={(e) => setForm({ ...form, causeCategory: e.target.value })}>
              <option value="NATURAL">NATURAL</option>
              <option value="MEDICAL">MEDICAL</option>
              <option value="ACCIDENTAL">ACCIDENTAL</option>
              <option value="COVID_EPIDEMIC">COVID_EPIDEMIC</option>
              <option value="UNDER_INQUIRY">UNDER_INQUIRY</option>
              <option value="OTHER">OTHER</option>
            </select>
          </Field>
          <Field label="RGI CRS Certificate Number"><input value={form.crsCertificateNo} onChange={(e) => setForm({ ...form, crsCertificateNo: e.target.value })} placeholder="CRS-2026-..." /></Field>
          <Field label="Registered Mobile (10-digit, hashed)"><input value={form.mobileNumber} onChange={(e) => setForm({ ...form, mobileNumber: e.target.value })} placeholder="9876543210" /></Field>
          <Field label="Aadhaar (12-digit, hashed; Last4 retained)"><input value={form.aadhaarNumber} onChange={(e) => setForm({ ...form, aadhaarNumber: e.target.value })} placeholder="12 digits" /></Field>
          <Field label="PAN / EPIC (Optional, hashed)"><input value={form.panNumber} onChange={(e) => setForm({ ...form, panNumber: e.target.value })} placeholder="ABCDE1234F" /></Field>
          <Field label="Informant Name"><input value={form.informantName} onChange={(e) => setForm({ ...form, informantName: e.target.value })} /></Field>
          <Field label="Informant Relation"><input value={form.informantRelation} onChange={(e) => setForm({ ...form, informantRelation: e.target.value })} placeholder="Son / Spouse / Medical Supt" /></Field>
        </div>
        <button
          className="btn primary"
          disabled={act.busy || !form.deceasedFullName.trim() || !form.crsCertificateNo.trim() || !form.informantName.trim()}
          onClick={registerDeath}
        >
          Register Civil Death Record
        </button>
      </div>

      <div className="card">
        <h3>Civil Death Registrations Ledger ({registrations.length})</h3>
        {registrations.length === 0 ? (
          <Empty message="No civil death registrations recorded in this scope." />
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Reg No / CRS Cert</th>
                <th>Deceased Name</th>
                <th>Date / Category</th>
                <th>Status</th>
                <th>Sync Counts (Internal / External Wait)</th>
                <th>Workflow Actions</th>
              </tr>
            </thead>
            <tbody>
              {registrations.map((r: any) => (
                <tr key={r.id}>
                  <td>
                    <div><code>{r.registrationNumber}</code></div>
                    <div className="muted" style={{ fontSize: 12 }}>CRS: {r.crsCertificateNo}</div>
                  </td>
                  <td>
                    <div><strong>{r.deceasedFullName}</strong></div>
                    {r.aadhaarLast4 && <div className="muted">Aadhaar: XXXX-XXXX-{r.aadhaarLast4}</div>}
                  </td>
                  <td>{r.dateOfDeath} / <Pill tone="info">{r.personCategory}</Pill></td>
                  <td><Pill tone={healthTone(r.verificationStatus)}>{r.verificationStatus}</Pill></td>
                  <td>
                    <strong>{r.appliedInternalCount ?? 0}</strong> applied /{' '}
                    <span className="muted">{r.awaitingExternalCount ?? 0} external wait</span>
                  </td>
                  <td className="row" style={{ gap: 6 }}>
                    {r.verificationStatus === 'SUBMITTED' && (
                      <button className="btn" disabled={act.busy} onClick={() => verifyCrs(r.id)}>Verify CRS</button>
                    )}
                    {(r.verificationStatus === 'SUBMITTED' || r.verificationStatus === 'CRS_VERIFIED') && (
                      <ConfirmButton
                        label="Approve & Propagate"
                        message="Approve & propagate to Citizen Portal, Staff Vault, all Internal Ministries/Departments, UIDAI, and Statutory Bodies? (Requires dual-control different actor from submitter)"
                        onConfirm={() => approveAndPropagate(r.id)}
                      />
                    )}
                    <button className="btn primary" onClick={() => setSelectedId(r.id)}>Sync Matrix</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <Dialog
        open={Boolean(selectedId)}
        title={`Ministry & Statutory Synchronization Matrix: ${detail?.registration?.registrationNumber || ''}`}
        onClose={() => setSelectedId(null)}
      >
        {detail && (
          <div className="stack">
            <div className="grid2">
              <div><strong>Deceased:</strong> {detail.registration.deceasedFullName}</div>
              <div><strong>Status:</strong> <Pill tone={healthTone(detail.registration.verificationStatus)}>{detail.registration.verificationStatus}</Pill></div>
            </div>
            {propagations.length === 0 ? (
              <Empty message="Propagation not yet triggered. Complete CRS verification and Dual-Control Approve & Propagate." />
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>Target System / Ministry</th>
                    <th>Kind</th>
                    <th>Sync Action</th>
                    <th>Status</th>
                    <th>Receipt / Reconcile</th>
                  </tr>
                </thead>
                <tbody>
                  {propagations.map((p: any) => (
                    <tr key={p.id}>
                      <td>
                        <div><strong>{p.targetNameEn}</strong></div>
                        <code>{p.targetCode}</code>
                      </td>
                      <td><Pill tone="info">{p.targetKind}</Pill></td>
                      <td style={{ fontSize: 12 }}>{p.actionSummary}</td>
                      <td><Pill tone={healthTone(p.syncStatus)}>{p.syncStatus}</Pill></td>
                      <td>
                        {p.externalReceiptRef ? (
                          <code>{p.externalReceiptRef}</code>
                        ) : p.syncStatus === 'AWAITING_EXTERNAL_INTEGRATION' ? (
                          <div className="row" style={{ gap: 4 }}>
                            <input
                              placeholder="External Ack Receipt"
                              value={receipts[p.id] || ''}
                              onChange={(e) => setReceipts({ ...receipts, [p.id]: e.target.value })}
                              style={{ width: 140 }}
                            />
                            <button className="btn" disabled={act.busy} onClick={() => reconcileTarget(p.id)}>Confirm</button>
                          </div>
                        ) : (
                          <span className="muted">Internal Applied</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </Dialog>
    </div>
  );
}
