import React, { useState } from 'react';
import { del, get, post, put } from '../api';
import { ConfirmButton, Empty, ErrorBox, Field, Pill, useAction, useAsync } from '../components';

function asList<T = any>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

/* ── 1. REGISTRY: PIN Lookup + 21-Field Office Registration + Service Docs + Geofence ── */
export function RegistryExtendedPanels({
  nodeId,
  services,
  onReloadOffices
}: {
  nodeId: string;
  services: any[];
  onReloadOffices: () => void;
}) {
  const act = useAction();
  const [pinQuery, setPinQuery] = useState('');
  const [pinInfo, setPinInfo] = useState<any | null>(null);
  const [officeForm, setOfficeForm] = useState({
    nameEn: '',
    nameHi: '',
    departmentEn: '',
    departmentHi: '',
    officeCode: '',
    officeType: 'ADMINISTRATIVE',
    departmentCode: '',
    ministryName: '',
    country: 'India',
    stateUt: '',
    division: '',
    district: '',
    city: '',
    municipality: '',
    blockName: '',
    village: '',
    pinCode: '',
    addressEn: '',
    phone: '',
    officialEmail: '',
    headDesignation: '',
    latitude: '',
    longitude: ''
  });

  const [docServiceId, setDocServiceId] = useState('');
  const [docForm, setDocForm] = useState({
    docCode: 'DOC_CHECKLIST_01',
    titleEn: '',
    titleHi: '',
    category: 'CHECKLIST',
    format: 'PDF',
    descriptionEn: '',
    externalUrl: ''
  });

  const targetSvcId = docServiceId || services[0]?.id || '';
  const docsQ = useAsync(
    () => (targetSvcId ? get<any>(`/api/v1/registry/services/${encodeURIComponent(targetSvcId)}/documents`) : Promise.resolve({ documents: [] })),
    [targetSvcId]
  );
  const geoQ = useAsync(
    () => get<any>(`/api/v1/registry/geofence-events?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );
  const [geoNote, setGeoNote] = useState<Record<string, string>>({});

  const lookupPin = () =>
    act.run(async () => {
      const p = pinQuery.trim() || officeForm.pinCode.trim();
      if (!/^[1-9][0-9]{5}$/.test(p)) throw new Error('Enter valid 6-digit India PIN code');
      const res = await get<any>(`/api/v1/registry/pin-lookup/${encodeURIComponent(p)}`);
      setPinInfo(res);
      const d = res?.pin || res;
      if (d) {
        setOfficeForm((f) => ({
          ...f,
          pinCode: p,
          stateUt: d.stateUt || d.state_ut || f.stateUt,
          division: d.division || f.division,
          district: d.district || f.district,
          city: d.city || f.city,
          municipality: d.municipality || f.municipality,
          blockName: d.blockName || d.block_name || f.blockName
        }));
      }
    });

  const createFullOffice = () =>
    act.run(async () => {
      const payload: Record<string, unknown> = {
        nodeId,
        nameEn: officeForm.nameEn,
        nameHi: officeForm.nameHi || officeForm.nameEn,
        departmentEn: officeForm.departmentEn,
        departmentHi: officeForm.departmentHi || officeForm.departmentEn,
        officeType: officeForm.officeType,
        country: officeForm.country
      };
      for (const k of [
        'officeCode', 'departmentCode', 'ministryName', 'stateUt', 'division', 'district',
        'city', 'municipality', 'blockName', 'village', 'pinCode', 'addressEn', 'phone',
        'officialEmail', 'headDesignation'
      ] as const) {
        if (officeForm[k].trim()) payload[k] = officeForm[k].trim();
      }
      if (officeForm.latitude.trim()) payload.latitude = Number(officeForm.latitude);
      if (officeForm.longitude.trim()) payload.longitude = Number(officeForm.longitude);
      await post('/api/v1/registry/offices', payload);
      onReloadOffices();
      setOfficeForm((f) => ({ ...f, nameEn: '', nameHi: '', officeCode: '' }));
    });

  const publishDoc = () =>
    act.run(async () => {
      if (!targetSvcId) return;
      await post(`/api/v1/registry/services/${encodeURIComponent(targetSvcId)}/documents`, {
        docCode: docForm.docCode,
        titleEn: docForm.titleEn,
        titleHi: docForm.titleHi || docForm.titleEn,
        category: docForm.category,
        format: docForm.format,
        descriptionEn: docForm.descriptionEn || undefined,
        externalUrl: docForm.externalUrl || undefined
      });
      setDocForm((f) => ({ ...f, titleEn: '', titleHi: '', descriptionEn: '' }));
      docsQ.reload();
    });

  const decideGeo = (id: string, approve: boolean) =>
    act.run(async () => {
      await post(`/api/v1/registry/geofence-events/${encodeURIComponent(id)}/decide`, {
        approve,
        note: geoNote[id] || (approve ? 'Approved exception via Registry panel' : 'Rejected: responder outside geofence')
      });
      geoQ.reload();
    });

  const geoEvents = asList(geoQ.data?.events);
  const docs = asList(docsQ.data?.documents);

  return (
    <div className="stack" style={{ marginTop: 16 }}>
      <ErrorBox error={act.error || docsQ.error || geoQ.error} />

      <div className="card stack">
        <h3>Register Full 21-Field Office & India Post PIN Auto-Enrichment</h3>
        <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
          <Field label="India Post PIN Lookup (6 digits)">
            <input value={pinQuery} onChange={(e) => setPinQuery(e.target.value)} placeholder="110001" />
          </Field>
          <button type="button" disabled={act.busy} onClick={lookupPin}>Auto-Fill Geo From PIN</button>
          {pinInfo && <span className="muted">Resolved: {JSON.stringify(pinInfo.pin || pinInfo)}</span>}
        </div>
        <div className="grid3">
          <Field label="Office Name (EN)"><input value={officeForm.nameEn} onChange={(e) => setOfficeForm({ ...officeForm, nameEn: e.target.value })} /></Field>
          <Field label="Office Name (HI)"><input value={officeForm.nameHi} onChange={(e) => setOfficeForm({ ...officeForm, nameHi: e.target.value })} /></Field>
          <Field label="Office Code"><input value={officeForm.officeCode} onChange={(e) => setOfficeForm({ ...officeForm, officeCode: e.target.value })} placeholder="OFF-DEL-01" /></Field>
          <Field label="Department (EN)"><input value={officeForm.departmentEn} onChange={(e) => setOfficeForm({ ...officeForm, departmentEn: e.target.value })} /></Field>
          <Field label="Ministry Name"><input value={officeForm.ministryName} onChange={(e) => setOfficeForm({ ...officeForm, ministryName: e.target.value })} /></Field>
          <Field label="Head Designation"><input value={officeForm.headDesignation} onChange={(e) => setOfficeForm({ ...officeForm, headDesignation: e.target.value })} placeholder="District Magistrate" /></Field>
          <Field label="State / UT"><input value={officeForm.stateUt} onChange={(e) => setOfficeForm({ ...officeForm, stateUt: e.target.value })} /></Field>
          <Field label="District"><input value={officeForm.district} onChange={(e) => setOfficeForm({ ...officeForm, district: e.target.value })} /></Field>
          <Field label="City / Municipality"><input value={officeForm.city} onChange={(e) => setOfficeForm({ ...officeForm, city: e.target.value })} /></Field>
          <Field label="Block / Village"><input value={officeForm.blockName} onChange={(e) => setOfficeForm({ ...officeForm, blockName: e.target.value })} /></Field>
          <Field label="PIN Code"><input value={officeForm.pinCode} onChange={(e) => setOfficeForm({ ...officeForm, pinCode: e.target.value })} /></Field>
          <Field label="Official Email"><input value={officeForm.officialEmail} onChange={(e) => setOfficeForm({ ...officeForm, officialEmail: e.target.value })} placeholder="office@gov.in" /></Field>
          <Field label="Latitude"><input value={officeForm.latitude} onChange={(e) => setOfficeForm({ ...officeForm, latitude: e.target.value })} placeholder="28.6139" /></Field>
          <Field label="Longitude"><input value={officeForm.longitude} onChange={(e) => setOfficeForm({ ...officeForm, longitude: e.target.value })} placeholder="77.2090" /></Field>
          <Field label="Address (EN)"><input value={officeForm.addressEn} onChange={(e) => setOfficeForm({ ...officeForm, addressEn: e.target.value })} /></Field>
        </div>
        <button
          type="button"
          className="primary"
          disabled={act.busy || !officeForm.nameEn.trim() || !officeForm.departmentEn.trim()}
          onClick={createFullOffice}
        >
          Save Complete 21-Field Office
        </button>
      </div>

      <div className="grid2">
        <div className="card stack">
          <h3>Centralized Service Document Repository (PII Auto-Scrubbed)</h3>
          <Field label="Select Service">
            <select value={targetSvcId} onChange={(e) => setDocServiceId(e.target.value)}>
              {services.map((s: any) => <option key={s.id} value={s.id}>{s.nameEn} ({s.code})</option>)}
            </select>
          </Field>
          <div className="grid2">
            <Field label="Doc Code"><input value={docForm.docCode} onChange={(e) => setDocForm({ ...docForm, docCode: e.target.value.toUpperCase() })} /></Field>
            <Field label="Category">
              <select value={docForm.category} onChange={(e) => setDocForm({ ...docForm, category: e.target.value })}>
                {['APPLICATION_FORM', 'CHECKLIST', 'WORKFLOW', 'ELIGIBILITY_CRITERIA', 'FEE_STRUCTURE', 'STATUTORY_ACT', 'SAMPLE_FORM', 'CIRCULAR', 'FAQ'].map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </Field>
            <Field label="Title (EN)"><input value={docForm.titleEn} onChange={(e) => setDocForm({ ...docForm, titleEn: e.target.value })} /></Field>
            <Field label="Format">
              <select value={docForm.format} onChange={(e) => setDocForm({ ...docForm, format: e.target.value })}>
                {['PDF', 'DOCX', 'XLSX', 'HTML', 'LINK'].map((fmt) => <option key={fmt} value={fmt}>{fmt}</option>)}
              </select>
            </Field>
          </div>
          <Field label="Description / Sample Instructions (Aadhaar/Mobile/Email auto-scrubbed)">
            <textarea rows={2} value={docForm.descriptionEn} onChange={(e) => setDocForm({ ...docForm, descriptionEn: e.target.value })} />
          </Field>
          <button type="button" className="primary" disabled={act.busy || !targetSvcId || !docForm.titleEn.trim()} onClick={publishDoc}>
            Publish Versioned Document
          </button>
          {docs.length === 0 ? (
            <Empty message="No documents published for selected service." />
          ) : (
            <table className="table">
              <thead><tr><th>Code / Title</th><th>Category</th><th>Ver</th><th>Status</th></tr></thead>
              <tbody>
                {docs.map((d: any) => (
                  <tr key={d.id}>
                    <td><code>{d.docCode || d.doc_code}</code> — {d.titleEn || d.title_en}</td>
                    <td>{d.category}</td>
                    <td>v{d.versionNo || d.version_no || 1}</td>
                    <td><Pill tone={d.status === 'PUBLISHED' ? 'ok' : 'off'}>{d.status}</Pill></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="card stack">
          <h3>Geofence Closure Exceptions ({geoEvents.length})</h3>
          {geoEvents.length === 0 ? (
            <Empty message="No geofence closure events logged under this scope." />
          ) : (
            <table className="table">
              <thead><tr><th>Distance / Radius</th><th>Reason</th><th>Status</th><th>Decision</th></tr></thead>
              <tbody>
                {geoEvents.map((g: any) => (
                  <tr key={g.id}>
                    <td>{g.distanceM ?? '-'}m / {g.radiusM ?? '-'}m <Pill tone={g.withinGeofence ? 'ok' : 'warn'}>{g.withinGeofence ? 'OK' : 'OUT'}</Pill></td>
                    <td>{g.exceptionReason || '-'}</td>
                    <td><Pill tone={g.exceptionStatus === 'APPROVED' ? 'ok' : g.exceptionStatus === 'REJECTED' ? 'off' : 'warn'}>{g.exceptionStatus || 'NONE'}</Pill></td>
                    <td>
                      {g.exceptionStatus === 'PENDING' && (
                        <div className="stack">
                          <input placeholder="Decision note" value={geoNote[g.id] || ''} onChange={(e) => setGeoNote({ ...geoNote, [g.id]: e.target.value })} />
                          <div className="row" style={{ gap: 4 }}>
                            <button type="button" onClick={() => decideGeo(g.id, true)}>Approve</button>
                            <button type="button" onClick={() => decideGeo(g.id, false)}>Reject</button>
                          </div>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

/* ── 2. ORG: Dependency Graph Checker & Safe Delete ── */
export function OrgDependenciesPanel({
  entities,
  onDeleted
}: {
  entities: any[];
  onDeleted: () => void;
}) {
  const act = useAction();
  const [selectedId, setSelectedId] = useState('');
  const [deps, setDeps] = useState<any | null>(null);

  const inspectDeps = (id: string) =>
    act.run(async () => {
      setSelectedId(id);
      const res = await get<any>(`/api/v1/org/entities/${encodeURIComponent(id)}/dependencies`);
      setDeps(res);
    });

  const safeDelete = (id: string) =>
    act.run(async () => {
      await del(`/api/v1/org/entities/${encodeURIComponent(id)}`);
      setDeps(null);
      onDeleted();
    });

  return (
    <div className="card stack" style={{ marginTop: 16 }}>
      <h3>Ministry / Department Dependency Guard (Prevents Orphaned References)</h3>
      <ErrorBox error={act.error} />
      <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
        <Field label="Select Ministry / Department / Authority">
          <select value={selectedId} onChange={(e) => e.target.value && inspectDeps(e.target.value)}>
            <option value="">-- Select Entity to Inspect Dependencies --</option>
            {entities.map((e) => <option key={e.id} value={e.id}>{e.nameEn} ({e.kind})</option>)}
          </select>
        </Field>
        {selectedId && (
          <ConfirmButton
            label="Retire Entity (Dependency Checked)"
            message="API will block deletion with NP-ORG-0004 if dependent offices, services, child entities, or grievances remain."
            onConfirm={() => safeDelete(selectedId)}
          />
        )}
      </div>
      {deps && (
        <div className="grid4">
          <div className="card"><div className="muted">Child Entities</div><div className="kpi">{deps.childEntities ?? 0}</div></div>
          <div className="card"><div className="muted">Offices Linked</div><div className="kpi">{deps.offices ?? 0}</div></div>
          <div className="card"><div className="muted">Services Linked</div><div className="kpi">{deps.services ?? 0}</div></div>
          <div className="card"><div className="muted">Open Grievances</div><div className="kpi">{deps.grievances ?? 0}</div></div>
        </div>
      )}
    </div>
  );
}

/* ── 3. ACCOUNTABILITY: Structured Multi-Module Leadership Pull & Export ── */
export function LeadershipPullsPanel({ nodeId, onPulled }: { nodeId: string; onPulled: () => void }) {
  const act = useAction();
  const [title, setTitle] = useState('');
  const [reasonCode, setReasonCode] = useState('ROUTINE_REVIEW');
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [note, setNote] = useState('');
  const [mods, setMods] = useState<string[]>(['intake', 'case', 'registry', 'works']);
  const [lastPull, setLastPull] = useState<any | null>(null);

  const toggleMod = (m: string) =>
    setMods((cur) => (cur.includes(m) ? cur.filter((x) => x !== m) : [...cur, m]));

  const runPull = () =>
    act.run(async () => {
      const res = await post<any>('/api/v1/accountability/pulls', {
        nodeId,
        reasonCode,
        title: title.trim() || undefined,
        departmentFilter: departmentFilter.trim() || undefined,
        note: note.trim() || undefined,
        modules: mods.length ? mods : ['intake', 'case'],
        priority: 'HIGH'
      });
      setLastPull(res);
      onPulled();
    });

  const exportUrl = (pullId: string, format: 'csv' | 'xlsx' | 'pdf' | 'json') =>
    `/api/v1/accountability/pulls/${encodeURIComponent(pullId)}/export?format=${format}`;

  return (
    <div className="card stack" style={{ marginTop: 12 }}>
      <h4>Execute Multi-Module Structured Leadership Pull (6-Step Audited Snapshot)</h4>
      <ErrorBox error={act.error} />
      <div className="grid3">
        <Field label="Pull Title"><input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Parliamentary / CS Review Snapshot" /></Field>
        <Field label="Reason Code">
          <select value={reasonCode} onChange={(e) => setReasonCode(e.target.value)}>
            <option value="ROUTINE_REVIEW">ROUTINE_REVIEW</option>
            <option value="AUDIT">AUDIT</option>
            <option value="PARLIAMENTARY_QUESTION">PARLIAMENTARY_QUESTION</option>
            <option value="INCIDENT_FOLLOWUP">INCIDENT_FOLLOWUP</option>
            <option value="OTHER">OTHER</option>
          </select>
        </Field>
        <Field label="Department Filter (Optional)"><input value={departmentFilter} onChange={(e) => setDepartmentFilter(e.target.value)} placeholder="Health / Municipal" /></Field>
      </div>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        {(['intake', 'case', 'registry', 'vault', 'works', 'business', 'crime', 'judiciary'] as const).map((m) => (
          <label key={m} className="row" style={{ gap: 4 }}>
            <input type="checkbox" checked={mods.includes(m)} onChange={() => toggleMod(m)} /> {m}
          </label>
        ))}
      </div>
      <Field label="Audited Justification Note"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <button type="button" className="primary" disabled={act.busy} onClick={runPull}>Run Multi-Module Pull & Generate Snapshots</button>

      {lastPull && (
        <div className="card stack" style={{ padding: 10 }}>
          <div><strong>Executed Pull ID:</strong> <code>{lastPull.id}</code></div>
          {asList(lastPull.executionSteps ?? lastPull.stepLog).map((st: any) => (
            <div key={st.step} className="muted" style={{ fontSize: 12 }}>
              Step {st.step}: {st.label} — <Pill tone="ok">{st.status}</Pill> {st.count !== undefined ? `(${st.count})` : ''}
            </div>
          ))}
          <div className="row" style={{ gap: 8 }}>
            <a className="btn" href={exportUrl(lastPull.id, 'csv')} target="_blank" rel="noreferrer">Download CSV</a>
            <a className="btn" href={exportUrl(lastPull.id, 'xlsx')} target="_blank" rel="noreferrer">Download XLSX</a>
            <a className="btn" href={exportUrl(lastPull.id, 'pdf')} target="_blank" rel="noreferrer">Download PDF</a>
            <a className="btn" href={exportUrl(lastPull.id, 'json')} target="_blank" rel="noreferrer">View JSON</a>
          </div>
        </div>
      )}
    </div>
  );
}

/* ── 4. NOTIFY: Omnichannel Providers (SMS / WhatsApp / Arattai / Email) ── */
export function NotifyProvidersPanel({ nodeId }: { nodeId: string }) {
  const act = useAction();
  const q = useAsync(() => get<any>(`/api/v1/notify/providers?nodeId=${encodeURIComponent(nodeId)}`), [nodeId]);
  const [endpointByCode, setEndpointByCode] = useState<Record<string, string>>({});
  const providers = asList(q.data?.providers);

  const saveProvider = (p: any, toggleEnabled?: boolean) =>
    act.run(async () => {
      await put(`/api/v1/notify/providers/${encodeURIComponent(p.code)}`, {
        endpointUrl: endpointByCode[p.code] !== undefined ? endpointByCode[p.code] || null : p.endpointUrl ?? null,
        enabled: toggleEnabled !== undefined ? !p.enabled : p.enabled
      });
      q.reload();
    });

  const testConn = (code: string) =>
    act.run(async () => {
      await post(`/api/v1/notify/providers/${encodeURIComponent(code)}/test-connection`, {});
      q.reload();
    });

  return (
    <div className="card stack" style={{ marginTop: 14 }}>
      <h3>Omnichannel Notification Gateways (SMS, WhatsApp Business, Arattai, Email, Push, Webhook)</h3>
      <ErrorBox error={act.error || q.error} />
      {providers.length === 0 ? (
        <Empty message="No notification providers configured." />
      ) : (
        <table className="table">
          <thead><tr><th>Code & Channel</th><th>Provider</th><th>Endpoint / Secret Ref</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>
            {providers.map((p: any) => (
              <tr key={p.code}>
                <td><code>{p.code}</code><br /><Pill tone="info">{p.channel}</Pill></td>
                <td>{p.providerName}</td>
                <td>
                  <input
                    value={endpointByCode[p.code] ?? p.endpointUrl ?? ''}
                    onChange={(e) => setEndpointByCode({ ...endpointByCode, [p.code]: e.target.value })}
                    placeholder="https://gateway.example.gov.in"
                  />
                  {p.secretEnvVar && <div className="muted" style={{ fontSize: 11 }}>Env Secret: <code>{p.secretEnvVar}</code></div>}
                </td>
                <td>
                  <Pill tone={p.configStatus === 'HEALTHY' ? 'ok' : p.configStatus === 'TESTED_FAILED' ? 'warn' : 'info'}>
                    {p.configStatus || 'NOT_CONFIGURED'}
                  </Pill>
                </td>
                <td className="row" style={{ gap: 6 }}>
                  <button type="button" disabled={act.busy} onClick={() => saveProvider(p)}>Save</button>
                  <button type="button" disabled={act.busy} onClick={() => saveProvider(p, true)}>{p.enabled ? 'Disable' : 'Enable'}</button>
                  <button type="button" className="primary" disabled={act.busy} onClick={() => testConn(p.code)}>Test Connection</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/* ── 5. LADDER: Multi-Tier & Portfolio Escalation Rules ── */
export function PortfolioLadderPanel({ nodeId }: { nodeId: string }) {
  const act = useAction();
  const [tier, setTier] = useState<'CITY' | 'DISTRICT' | 'STATE' | 'UNION_TERRITORY' | 'NATIONAL'>('STATE');
  const [portfolioCode, setPortfolioCode] = useState('HEALTH');
  const [roleL1, setRoleL1] = useState('OFFICER');
  const [roleL2, setRoleL2] = useState('OFFICE_HEAD');
  const [roleL3, setRoleL3] = useState('DEPARTMENT_HEAD');
  const [sourceRule, setSourceRule] = useState('State Citizen Charter Rule 2026');

  const q = useAsync(
    () => get<any>(`/api/v1/case/portfolio-ladders?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );

  const savePortfolioLadder = () =>
    act.run(async () => {
      await put('/api/v1/case/portfolio-ladders', {
        nodeId,
        governanceTier: tier,
        portfolioCode: portfolioCode.toUpperCase(),
        steps: [
          { level: 1, escalationRole: roleL1, slaThresholdHours: 24, autoEscalate: true, sourceRule },
          { level: 2, escalationRole: roleL2, slaThresholdHours: 48, autoEscalate: true, sourceRule },
          { level: 3, escalationRole: roleL3, slaThresholdHours: 96, autoEscalate: true, sourceRule }
        ]
      });
      q.reload();
    });

  const ladders = asList(q.data?.ladders);

  return (
    <div className="card stack" style={{ marginTop: 14 }}>
      <h3>Tiered & Ministry/Portfolio Escalation Matrix (City / District / State / UT / National)</h3>
      <ErrorBox error={act.error || q.error} />
      <div className="grid3">
        <Field label="Governance Tier">
          <select value={tier} onChange={(e) => setTier(e.target.value as any)}>
            {['CITY', 'DISTRICT', 'STATE', 'UNION_TERRITORY', 'NATIONAL'].map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </Field>
        <Field label="Portfolio / Sector Code"><input value={portfolioCode} onChange={(e) => setPortfolioCode(e.target.value.toUpperCase())} placeholder="HEALTH" /></Field>
        <Field label="Statutory Rule Reference"><input value={sourceRule} onChange={(e) => setSourceRule(e.target.value)} /></Field>
        <Field label="Level 1 Role"><input value={roleL1} onChange={(e) => setRoleL1(e.target.value)} /></Field>
        <Field label="Level 2 Role"><input value={roleL2} onChange={(e) => setRoleL2(e.target.value)} /></Field>
        <Field label="Level 3 Role"><input value={roleL3} onChange={(e) => setRoleL3(e.target.value)} /></Field>
      </div>
      <button type="button" className="primary" disabled={act.busy} onClick={savePortfolioLadder}>Save Portfolio Escalation Ladder</button>

      {ladders.length > 0 && (
        <table className="table">
          <thead><tr><th>Tier</th><th>Portfolio</th><th>Level</th><th>Role</th><th>SLA (h)</th><th>Rule</th></tr></thead>
          <tbody>
            {ladders.slice(0, 30).map((l: any) => (
              <tr key={l.id}>
                <td><Pill tone="info">{l.governanceTier}</Pill></td>
                <td><code>{l.portfolioCode}</code></td>
                <td>L{l.level}</td>
                <td><code>{l.escalationRole}</code></td>
                <td>{l.slaThresholdHours}h</td>
                <td>{l.sourceRule}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/* ── 6. COVERAGE: LGD Reconciliation Sync & Mapping Conflict Resolution ── */
export function LgdSyncAndIssuesPanel({ nodeId }: { nodeId: string }) {
  const act = useAction();
  const [lgdOverride, setLgdOverride] = useState<Record<string, string>>({});
  const runsQ = useAsync(() => get<any>('/api/v1/platform/lgd/sync-runs'), []);
  const issuesQ = useAsync(() => get<any>(`/api/v1/platform/lgd/issues?nodeId=${encodeURIComponent(nodeId)}`), [nodeId]);

  const triggerSync = () =>
    act.run(async () => {
      await post('/api/v1/platform/lgd/sync', { sourceMode: 'LOCAL_SEED' });
      runsQ.reload();
      issuesQ.reload();
    });

  const resolveIssue = (id: string, action: 'RESOLVED' | 'DISMISSED') =>
    act.run(async () => {
      await post(`/api/v1/platform/lgd/issues/${encodeURIComponent(id)}/resolve`, {
        action,
        lgdCode: lgdOverride[id]?.trim() || undefined,
        note: `Resolved via LGD Coverage Console as ${action}`
      });
      issuesQ.reload();
    });

  const runs = asList(runsQ.data?.runs);
  const issues = asList(issuesQ.data?.issues);

  return (
    <div className="stack" style={{ marginTop: 14 }}>
      <ErrorBox error={act.error || runsQ.error || issuesQ.error} />
      <div className="card stack">
        <div className="row spread">
          <h3>LGD Directory Synchronization & Mismatch Audit</h3>
          <button type="button" className="primary" disabled={act.busy} onClick={triggerSync}>Run LGD Sync & Detect Conflicts</button>
        </div>
        {runs.length > 0 && (
          <table className="table">
            <thead><tr><th>Run ID</th><th>Status</th><th>Matched / Issues</th><th>Executed</th></tr></thead>
            <tbody>
              {runs.slice(0, 8).map((r: any) => (
                <tr key={r.id}>
                  <td><code>{r.id.slice(0, 8)}</code></td>
                  <td><Pill tone={r.status === 'COMPLETED' ? 'ok' : 'warn'}>{r.status}</Pill></td>
                  <td>{r.mappedCount ?? r.mapped_count ?? 0} mapped / {r.unmappedCount ?? r.unmapped_count ?? 0} unmapped / {r.conflictCount ?? r.conflict_count ?? 0} conflicts</td>
                  <td>{String(r.startedAt || r.started_at || r.createdAt || '').slice(0, 19)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <h4>Unresolved / Audited LGD Mapping Issues ({issues.length})</h4>
        {issues.length === 0 ? (
          <Empty message="Zero LGD mapping conflicts detected under this subtree." />
        ) : (
          <table className="table">
            <thead><tr><th>Unit</th><th>Issue Kind</th><th>Current / Candidate LGD</th><th>Status</th><th>Resolve</th></tr></thead>
            <tbody>
              {issues.map((iss: any) => (
                <tr key={iss.id}>
                  <td><strong>{iss.unitNameEn}</strong> ({iss.unitLevel})</td>
                  <td><Pill tone="warn">{iss.issueKind}</Pill></td>
                  <td><code>{iss.currentLgdCode || 'NONE'}</code> → <code>{iss.candidateLgdCode || '?'}</code></td>
                  <td><Pill tone={iss.resolutionStatus === 'RESOLVED' ? 'ok' : 'info'}>{iss.resolutionStatus}</Pill></td>
                  <td>
                    {iss.resolutionStatus === 'OPEN' && (
                      <div className="row" style={{ gap: 4 }}>
                        <input
                          placeholder="Verified LGD Code"
                          value={lgdOverride[iss.id] || ''}
                          onChange={(e) => setLgdOverride({ ...lgdOverride, [iss.id]: e.target.value })}
                          style={{ width: 120 }}
                        />
                        <button type="button" onClick={() => resolveIssue(iss.id, 'RESOLVED')}>Apply</button>
                        <button type="button" onClick={() => resolveIssue(iss.id, 'DISMISSED')}>Dismiss</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

/* ── 7. HUB FEDERATION: POD Onboarding, mTLS Certs, Sync Policies & Probe ── */
export function HubPodEnterprisePanel({ nodeId }: { nodeId: string }) {
  const act = useAction();
  const [onb, setOnb] = useState({
    podId: '',
    nodeId,
    podTier: 'STATE' as 'CITY' | 'DISTRICT' | 'STATE' | 'UNION_TERRITORY' | 'NATIONAL',
    parentPodId: 'IN-NAT',
    displayNameEn: '',
    displayNameHi: '',
    endpointUrl: 'https://pod.state.gov.in/api',
    authMode: 'MTLS' as 'MTLS' | 'ED25519_SIGNED' | 'TOKEN_AND_MTLS',
    certFingerprint: 'ab:cd:ef:12:34:56:78:90:ab:cd:ef:12:34:56:78:90'
  });
  const [diagResult, setDiagResult] = useState<any | null>(null);
  const onbQ = useAsync(() => get<any>('/api/v1/hub/onboarding'), []);

  const submitOnboarding = () =>
    act.run(async () => {
      await post('/api/v1/hub/onboarding', {
        ...onb,
        displayNameHi: onb.displayNameHi || onb.displayNameEn,
        certExpiresAt: new Date(Date.now() + 365 * 86400 * 1000).toISOString(),
        dataScope: ['AGGREGATED', 'MASKED_CASE']
      });
      setOnb((f) => ({ ...f, podId: '', displayNameEn: '', displayNameHi: '' }));
      onbQ.reload();
    });

  const advanceOnb = (id: string, nextStatus: 'KEY_VERIFIED' | 'APPROVED' | 'ACTIVE') =>
    act.run(async () => {
      await post(`/api/v1/hub/onboarding/${encodeURIComponent(id)}/advance`, {
        nextStatus,
        reviewNotes: `Advanced to ${nextStatus} via Hub Enterprise Console`
      });
      onbQ.reload();
    });

  const diagnosePod = (podId: string) =>
    act.run(async () => {
      const res = await post<any>(`/api/v1/hub/pods/${encodeURIComponent(podId)}/diagnose`, {});
      setDiagResult(res);
    });

  const requests = asList(onbQ.data?.requests ?? onbQ.data?.items);

  return (
    <div className="card stack" style={{ marginTop: 14 }}>
      <h3>Enterprise POD Onboarding (mTLS / Ed25519), Sync Policy & Live Probe</h3>
      <ErrorBox error={act.error || onbQ.error} />
      <div className="grid3">
        <Field label="POD ID"><input value={onb.podId} onChange={(e) => setOnb({ ...onb, podId: e.target.value })} placeholder="STATE-MH-01" /></Field>
        <Field label="POD Tier">
          <select value={onb.podTier} onChange={(e) => setOnb({ ...onb, podTier: e.target.value as any })}>
            {['CITY', 'DISTRICT', 'STATE', 'UNION_TERRITORY', 'NATIONAL'].map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </Field>
        <Field label="Auth Mode">
          <select value={onb.authMode} onChange={(e) => setOnb({ ...onb, authMode: e.target.value as any })}>
            <option value="MTLS">MTLS</option>
            <option value="TOKEN_AND_MTLS">TOKEN_AND_MTLS</option>
            <option value="ED25519_SIGNED">ED25519_SIGNED</option>
          </select>
        </Field>
        <Field label="Display Name (EN)"><input value={onb.displayNameEn} onChange={(e) => setOnb({ ...onb, displayNameEn: e.target.value })} /></Field>
        <Field label="HTTPS Endpoint URL"><input value={onb.endpointUrl} onChange={(e) => setOnb({ ...onb, endpointUrl: e.target.value })} /></Field>
        <Field label="mTLS Cert SHA-256 Fingerprint"><input value={onb.certFingerprint} onChange={(e) => setOnb({ ...onb, certFingerprint: e.target.value })} /></Field>
      </div>
      <button type="button" className="primary" disabled={act.busy || !onb.podId.trim() || !onb.displayNameEn.trim()} onClick={submitOnboarding}>
        Submit Secure POD Onboarding Request
      </button>

      {diagResult && (
        <div className="card" style={{ padding: 10 }}>
          <strong>Diagnostic Result:</strong> <code>{JSON.stringify(diagResult)}</code>
        </div>
      )}

      {requests.length > 0 && (
        <table className="table">
          <thead><tr><th>POD</th><th>Tier / Auth</th><th>Status</th><th>Workflow</th></tr></thead>
          <tbody>
            {requests.map((r: any) => (
              <tr key={r.id}>
                <td><code>{r.podId}</code> — {r.displayNameEn}</td>
                <td>{r.podTier} / <code>{r.authMode}</code></td>
                <td><Pill tone={r.status === 'ACTIVE' ? 'ok' : 'info'}>{r.status}</Pill></td>
                <td className="row" style={{ gap: 6 }}>
                  {r.status === 'SUBMITTED' && <button type="button" onClick={() => advanceOnb(r.id, 'KEY_VERIFIED')}>Verify Key/Cert</button>}
                  {(r.status === 'SUBMITTED' || r.status === 'KEY_VERIFIED') && <button type="button" className="primary" onClick={() => advanceOnb(r.id, 'ACTIVE')}>Approve & Activate</button>}
                  <button type="button" onClick={() => diagnosePod(r.podId)}>Diagnose</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/* ── 8. AI GATEWAY: Guardrails & Data Classification Routing Policies ── */
export function AiGuardrailsAndRoutingPanel() {
  const act = useAction();
  const guardQ = useAsync(() => get<any>('/api/v1/ai/guardrails'), []);
  const routeQ = useAsync(() => get<any>('/api/v1/ai/routing-policies'), []);

  const [rule, setRule] = useState({
    code: 'GUARD_INJECT_01',
    nameEn: 'Block Prompt Injection Override',
    nameHi: 'प्रॉम्प्ट इंजेक्शन रोक नियम',
    ruleKind: 'PROMPT_INJECTION',
    severity: 'BLOCK',
    targetClassification: 'ALL'
  });
  const [policyForm, setPolicyForm] = useState({
    dataClassification: 'CONFIDENTIAL',
    taskKind: 'ALL',
    primaryProviderCode: 'local_rules',
    fallbackProviderCode: 'local_rules',
    allowExternalEgress: false
  });

  const saveRule = () =>
    act.run(async () => {
      await post('/api/v1/ai/guardrails', { ...rule, enabled: true, patternOrConfig: {} });
      guardQ.reload();
    });

  const saveRouting = () =>
    act.run(async () => {
      await post('/api/v1/ai/routing-policies', { ...policyForm, preferredModelClass: 'SLM', maxLatencyMs: 5000 });
      routeQ.reload();
    });

  return (
    <div className="stack" style={{ marginTop: 14 }}>
      <ErrorBox error={act.error || guardQ.error || routeQ.error} />
      <div className="grid2">
        <div className="card stack">
          <h3>AI Safety & Guardrail Rules ({asList(guardQ.data?.rules ?? guardQ.data?.guardrails).length})</h3>
          <div className="grid2">
            <Field label="Rule Code"><input value={rule.code} onChange={(e) => setRule({ ...rule, code: e.target.value.toUpperCase() })} /></Field>
            <Field label="Kind">
              <select value={rule.ruleKind} onChange={(e) => setRule({ ...rule, ruleKind: e.target.value })}>
                {['PII_REDACTION', 'PROMPT_INJECTION', 'TOXICITY_SAFETY', 'CLASSIFICATION_GATE', 'MINISTRY_SENSITIVITY', 'TOKEN_BUDGET'].map((k) => (
                  <option key={k} value={k}>{k}</option>
                ))}
              </select>
            </Field>
            <Field label="Name (EN)"><input value={rule.nameEn} onChange={(e) => setRule({ ...rule, nameEn: e.target.value })} /></Field>
            <Field label="Severity">
              <select value={rule.severity} onChange={(e) => setRule({ ...rule, severity: e.target.value })}>
                {['BLOCK', 'REDACT', 'WARN', 'LOG'].map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </Field>
          </div>
          <button type="button" className="primary" disabled={act.busy} onClick={saveRule}>Save Guardrail Policy</button>
          <table className="table">
            <thead><tr><th>Code</th><th>Kind</th><th>Severity</th><th>Enabled</th></tr></thead>
            <tbody>
              {asList(guardQ.data?.rules ?? guardQ.data?.guardrails).map((r: any) => (
                <tr key={r.id || r.code}>
                  <td><code>{r.code}</code></td>
                  <td>{r.ruleKind || r.rule_kind}</td>
                  <td><Pill tone={r.severity === 'BLOCK' ? 'warn' : 'info'}>{r.severity}</Pill></td>
                  <td><Pill tone={r.enabled ? 'ok' : 'off'}>{r.enabled ? 'ON' : 'OFF'}</Pill></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="card stack">
          <h3>Classification Model Routing & Sovereignty Egress Gate</h3>
          <div className="grid2">
            <Field label="Data Classification">
              <select value={policyForm.dataClassification} onChange={(e) => setPolicyForm({ ...policyForm, dataClassification: e.target.value })}>
                {['PUBLIC', 'INTERNAL', 'RESTRICTED', 'CONFIDENTIAL'].map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </Field>
            <Field label="Primary Provider Code"><input value={policyForm.primaryProviderCode} onChange={(e) => setPolicyForm({ ...policyForm, primaryProviderCode: e.target.value })} /></Field>
          </div>
          <label className="row" style={{ gap: 6 }}>
            <input type="checkbox" checked={policyForm.allowExternalEgress} onChange={(e) => setPolicyForm({ ...policyForm, allowExternalEgress: e.target.checked })} />
            Allow External Non-Local Egress
          </label>
          <button type="button" className="primary" disabled={act.busy} onClick={saveRouting}>Save Routing Rule</button>
          <table className="table">
            <thead><tr><th>Classification</th><th>Primary</th><th>Fallback</th><th>External Egress</th></tr></thead>
            <tbody>
              {asList(routeQ.data?.policies).map((p: any) => (
                <tr key={p.id}>
                  <td><Pill tone="info">{p.dataClassification}</Pill></td>
                  <td><code>{p.primaryProviderCode}</code></td>
                  <td><code>{p.fallbackProviderCode}</code></td>
                  <td><Pill tone={p.allowExternalEgress ? 'warn' : 'ok'}>{p.allowExternalEgress ? 'ALLOWED' : 'LOCAL ONLY'}</Pill></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/* ── 9. SOURCES: External Source Registration, Sample Quarantine & Lineage ── */
export function SourcesIngestAndLineagePanel({ nodeId, onSaved }: { nodeId: string; onSaved: () => void }) {
  const act = useAction();
  const lineageQ = useAsync(() => get<any>(`/api/v1/integrations/lineage?nodeId=${encodeURIComponent(nodeId)}`), [nodeId]);
  const [srcForm, setSrcForm] = useState({
    code: 'state_works_api',
    name: 'State Public Works API',
    domain: 'WORKS',
    ownerOrg: 'PWD Directorate',
    url: 'https://works.example.gov.in/api/v1',
    access: 'API_KEY',
    provides: 'Sanctioned public works contracts and geo-coordinates'
  });
  const [sampleCode, setSampleCode] = useState('state_works_api');
  const [sampleJson, setSampleJson] = useState('[{"externalId":"PW-101","title":"Main Drain Desilting"},{"title":"Malformed row without ID"}]');
  const [lastIngest, setLastIngest] = useState<any | null>(null);

  const registerSource = () =>
    act.run(async () => {
      await post('/api/v1/integrations/sources', srcForm);
      onSaved();
    });

  const runSampleIngest = () =>
    act.run(async () => {
      const parsed = JSON.parse(sampleJson);
      const res = await post<any>(`/api/v1/integrations/sources/${encodeURIComponent(sampleCode)}/ingest-sample?nodeId=${encodeURIComponent(nodeId)}`, {
        targetModule: 'registry',
        targetTable: 'staging_records',
        classification: 'PUBLIC',
        records: parsed
      });
      setLastIngest(res);
      lineageQ.reload();
    });

  return (
    <div className="stack" style={{ marginTop: 14 }}>
      <ErrorBox error={act.error || lineageQ.error} />
      <div className="grid2">
        <div className="card stack">
          <h3>Register External API / Database / File Source</h3>
          <div className="grid2">
            <Field label="Connector Code"><input value={srcForm.code} onChange={(e) => setSrcForm({ ...srcForm, code: e.target.value })} /></Field>
            <Field label="Name"><input value={srcForm.name} onChange={(e) => setSrcForm({ ...srcForm, name: e.target.value })} /></Field>
            <Field label="Domain">
              <select value={srcForm.domain} onChange={(e) => setSrcForm({ ...srcForm, domain: e.target.value })}>
                {['GEOGRAPHY', 'GOVERNMENT_DIRECTORY', 'PROCUREMENT', 'WORKS', 'SCHEMES', 'JUDICIARY', 'POLICE', 'ANTI_CORRUPTION', 'REPRESENTATIVES', 'ELECTIONS', 'AUDIT', 'OTHER'].map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </Field>
            <Field label="Owner Org"><input value={srcForm.ownerOrg} onChange={(e) => setSrcForm({ ...srcForm, ownerOrg: e.target.value })} /></Field>
            <Field label="Endpoint URL"><input value={srcForm.url} onChange={(e) => setSrcForm({ ...srcForm, url: e.target.value })} /></Field>
            <Field label="Access Mode">
              <select value={srcForm.access} onChange={(e) => setSrcForm({ ...srcForm, access: e.target.value })}>
                {['OPEN_DOWNLOAD', 'OPEN_API', 'API_KEY', 'MOU_REQUIRED', 'PUBLIC_PAGES_ONLY', 'NO_MACHINE_ACCESS'].map((a) => (
                  <option key={a} value={a}>{a}</option>
                ))}
              </select>
            </Field>
          </div>
          <Field label="Provides"><input value={srcForm.provides} onChange={(e) => setSrcForm({ ...srcForm, provides: e.target.value })} /></Field>
          <button type="button" className="primary" disabled={act.busy} onClick={registerSource}>Register Source & Initialize Health Probe</button>
        </div>

        <div className="card stack">
          <h3>Test Ingestion Sample (Auto-Quarantine & Lineage Check)</h3>
          <Field label="Target Connector Code"><input value={sampleCode} onChange={(e) => setSampleCode(e.target.value)} /></Field>
          <Field label="Sample JSON Array">
            <textarea rows={4} value={sampleJson} onChange={(e) => setSampleJson(e.target.value)} />
          </Field>
          <button type="button" className="primary" disabled={act.busy} onClick={runSampleIngest}>Ingest & Validate Batch</button>
          {lastIngest && (
            <div className="muted">
              Run #{lastIngest.runId}: <strong>{lastIngest.clean}</strong> clean, <strong>{lastIngest.quarantined}</strong> quarantined to Dead-Letter Queue.
            </div>
          )}
        </div>
      </div>

      <div className="card">
        <h3>Pipeline Lineage Ledger ({asList(lineageQ.data?.lineage).length})</h3>
        {asList(lineageQ.data?.lineage).length === 0 ? (
          <Empty message="No ingestion lineage rows recorded yet." />
        ) : (
          <table className="table">
            <thead><tr><th>Connector</th><th>Source Ref</th><th>Target Module / Table</th><th>Quarantine Status</th><th>Reason</th><th>Ingested</th></tr></thead>
            <tbody>
              {asList(lineageQ.data?.lineage).slice(0, 25).map((l: any) => (
                <tr key={l.id}>
                  <td><code>{l.connector}</code></td>
                  <td><code>{l.sourceRecordRef}</code></td>
                  <td>{l.targetModule}.{l.targetTable}</td>
                  <td><Pill tone={l.quarantineStatus === 'CLEAN' ? 'ok' : 'warn'}>{l.quarantineStatus}</Pill></td>
                  <td>{l.quarantineReason || '-'}</td>
                  <td>{String(l.ingestedAt || '').slice(0, 19)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
