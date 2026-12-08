import React, { useMemo, useState } from 'react';
import { get, patch, post } from '../api';
import { ConfirmButton, Dialog, Empty, ErrorBox, Field, Pill, useAction, useAsync } from '../components';
import type { Capabilities } from '../types';

interface ConsoleProps {
  nodeId: string;
  caps?: Capabilities;
  myUserId?: string;
}

const VALID_JIT_ROLES = [
  { value: 'SUPER_ADMIN', label: 'Super Administrator (National/Root)' },
  { value: 'NATIONAL_LEADERSHIP', label: 'National Leadership' },
  { value: 'MINISTRY_NODAL_OFFICER', label: 'Central Ministry Nodal Officer' },
  { value: 'STATE_LEADERSHIP', label: 'State / UT Leadership' },
  { value: 'STATE_DEPARTMENT_HEAD', label: 'State Department Head / Secretary' },
  { value: 'DISTRICT_MAGISTRATE', label: 'District Magistrate' },
  { value: 'DEPARTMENT_HEAD', label: 'Department Head (District)' },
  { value: 'OFFICE_HEAD', label: 'Office Head' },
  { value: 'OFFICER', label: 'Office Clerk / Officer' },
  { value: 'PLATFORM_OPERATOR', label: 'Platform Operator (SRE / SecOps)' },
  { value: 'REALM_GOVERNOR', label: 'Realm Governor' },
  { value: 'DATA_PROTECTION_OFFICER', label: 'Data Protection Officer' },
  { value: 'OBSERVER', label: 'Observer / Auditor' }
];

function safeList<T>(val: unknown): T[] {
  return Array.isArray(val) ? (val as T[]) : [];
}

function blockTitle(b: any): string {
  if (!b) return 'Unnamed Module';
  if (typeof b.name === 'object' && b.name) {
    return b.name.en || b.name.hi || b.moduleId || 'Module';
  }
  return b.titleEn || b.displayName || b.moduleId || 'Module';
}

function blockDeps(b: any): string[] {
  if (Array.isArray(b?.requires)) return b.requires;
  if (Array.isArray(b?.dependsOn)) return b.dependsOn;
  return [];
}

/* ═══════════════════════════════════════════════════════════════════════════
   1. HIERARCHY & POD MANAGEMENT CONSOLE
   ═══════════════════════════════════════════════════════════════════════════ */
export function HierarchyConsolePage({ nodeId }: ConsoleProps) {
  const act = useAction();
  const [selectedPod, setSelectedPod] = useState<any | null>(null);
  const [showCreatePod, setShowCreatePod] = useState(false);
  const [newPod, setNewPod] = useState({
    podId: '',
    nodeId,
    podTier: 'STATE',
    parentPodId: 'IN-NAT',
    displayNameEn: '',
    displayNameHi: '',
    description: ''
  });
  const [statusNote, setStatusNote] = useState('');

  const treeQ = useAsync(
    () => get<any>(`/api/v1/platform/hierarchy/nodes?rootId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );
  const blocksQ = useAsync(
    () => get<any>(`/api/v1/platform/lego-blocks?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );
  const podsQ = useAsync(
    () => get<any>(`/api/v1/platform/pods?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );
  const modsQ = useAsync(
    () => get<any>(`/api/v1/modules?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );

  const blocks = safeList<any>(blocksQ.data?.blocks);
  const pods = safeList<any>(podsQ.data?.pods);
  const hierarchyNodes = safeList<any>(treeQ.data?.nodes ?? treeQ.data?.tree);
  const activeModules = useMemo(() => {
    const map = new Map<string, any>();
    // GET /api/v1/modules returns each module keyed by `id`.
    for (const m of safeList<any>(modsQ.data?.modules ?? modsQ.data?.bindings)) {
      map.set(m.id || m.moduleId || m.module_id, m);
    }
    return map;
  }, [modsQ.data]);

  const reloadAll = () => {
    treeQ.reload();
    blocksQ.reload();
    podsQ.reload();
    modsQ.reload();
  };

  const handleToggleModule = (modId: string, currentlyEnabled: boolean) =>
    act.run(async () => {
      await post('/api/v1/platform/lego/toggle', {
        nodeId,
        kind: 'MODULE_SETTING',
        key: modId,
        state: currentlyEnabled ? 'DISABLED' : 'ENABLED'
      });
      reloadAll();
    });

  const handleCreatePod = () =>
    act.run(async () => {
      await post('/api/v1/platform/pods', {
        podId: newPod.podId,
        nodeId: newPod.nodeId,
        podTier: newPod.podTier,
        parentPodId: newPod.parentPodId || null,
        displayNameEn: newPod.displayNameEn,
        displayNameHi: newPod.displayNameHi || newPod.displayNameEn,
        description: newPod.description || undefined
      });
      setShowCreatePod(false);
      setNewPod({
        podId: '',
        nodeId,
        podTier: 'STATE',
        parentPodId: 'IN-NAT',
        displayNameEn: '',
        displayNameHi: '',
        description: ''
      });
      reloadAll();
    });

  const handlePodStatus = (podId: string, nextStatus: string) =>
    act.run(async () => {
      await patch(`/api/v1/platform/pods/${encodeURIComponent(podId)}/status`, {
        status: nextStatus,
        reason: statusNote || `Status updated to ${nextStatus} via Hierarchy Console`
      });
      setStatusNote('');
      setSelectedPod(null);
      reloadAll();
    });

  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h2>Hierarchy, POD Roots & LEGO Governance</h2>
          <p className="muted">
            Manage National, State/UT, District, and City PODs with independent feature overrides and inheritance.
          </p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button className="btn" onClick={reloadAll}>Refresh</button>
          <button className="btn primary" onClick={() => setShowCreatePod(true)}>Register New POD</button>
        </div>
      </div>

      <ErrorBox error={act.error || blocksQ.error || podsQ.error || treeQ.error} />

      <div className="grid3">
        <div className="card">
          <div className="muted">Registered PODs</div>
          <div className="kpi">{pods.length}</div>
        </div>
        <div className="card">
          <div className="muted">LEGO Catalog Blocks</div>
          <div className="kpi">{blocks.length}</div>
        </div>
        <div className="card">
          <div className="muted">Active Hierarchy Scope</div>
          <div className="kpi">{nodeId}</div>
        </div>
      </div>

      <div className="card">
        <h3>POD Registry & Parent-Child Links</h3>
        {pods.length === 0 ? (
          <Empty message="No POD roots registered under this scope yet." />
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>POD ID</th>
                <th>Name (EN / HI)</th>
                <th>Tier</th>
                <th>Parent POD</th>
                <th>Scope Node</th>
                <th>mTLS</th>
                <th>Status</th>
                <th>Health</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {pods.map((p: any) => (
                <tr key={p.podId}>
                  <td><code>{p.podId}</code></td>
                  <td>
                    <div><strong>{p.displayNameEn || p.podId}</strong></div>
                    {p.displayNameHi && <div className="muted">{p.displayNameHi}</div>}
                  </td>
                  <td><Pill tone="info">{p.podTier || 'STATE'}</Pill></td>
                  <td><code>{p.parentPodId || 'ROOT'}</code></td>
                  <td><code>{p.nodeId}</code></td>
                  <td><Pill tone={p.mtlsEnabled ? 'ok' : 'warn'}>{p.mtlsEnabled ? 'mTLS' : 'No mTLS'}</Pill></td>
                  <td>
                    <Pill tone={p.status === 'ACTIVE' ? 'ok' : p.status === 'SUSPENDED' ? 'warn' : 'off'}>
                      {p.status || 'PENDING'}
                    </Pill>
                  </td>
                  <td><Pill tone={p.lastHealthStatus === 'ONLINE' ? 'ok' : 'info'}>{p.lastHealthStatus || 'UNKNOWN'}</Pill></td>
                  <td className="row" style={{ gap: 6 }}>
                    <button className="btn" onClick={() => setSelectedPod(p)}>Configure</button>
                    {p.status !== 'ACTIVE' ? (
                      <ConfirmButton
                        label="Activate"
                        message={`Activate POD ${p.podId}?`}
                        onConfirm={() => handlePodStatus(p.podId, 'ACTIVE')}
                      />
                    ) : (
                      <ConfirmButton
                        label="Suspend"
                        message={`Suspend POD ${p.podId}? Subordinate overrides remain preserved.`}
                        onConfirm={() => handlePodStatus(p.podId, 'SUSPENDED')}
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {hierarchyNodes.length > 0 && (
        <div className="card">
          <h3>Jurisdiction Tree ({hierarchyNodes.length} nodes)</h3>
          <table className="table">
            <thead>
              <tr>
                <th>Node ID</th>
                <th>Name</th>
                <th>Level</th>
                <th>Parent</th>
                <th>POD Mode</th>
              </tr>
            </thead>
            <tbody>
              {hierarchyNodes.slice(0, 40).map((n: any) => (
                <tr key={n.nodeId || n.node_id}>
                  <td><code>{n.nodeId || n.node_id}</code></td>
                  <td>{n.nameEn || n.name_en || n.name || '-'}</td>
                  <td><Pill tone="info">{n.level || n.tier || '-'}</Pill></td>
                  <td><code>{n.parentNodeId || n.parent_node_id || 'IN'}</code></td>
                  <td>{n.podMode || n.pod_mode || 'SHARED'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="card">
        <h3>LEGO Module Activation & Dependency Matrix ({nodeId})</h3>
        {blocks.length === 0 ? (
          <Empty message="No LEGO blocks loaded." />
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Module ID</th>
                <th>Title (EN / HI)</th>
                <th>Realm / Category</th>
                <th>Dependencies</th>
                <th>Scope State</th>
                <th>Toggle</th>
              </tr>
            </thead>
            <tbody>
              {blocks.map((b: any) => {
                const modKey = b.moduleId;
                const deps = blockDeps(b);
                const state = activeModules.get(modKey);
                const isEnabled = state ? Boolean(state.enabled ?? state.isEnabled ?? true) : true;
                return (
                  <tr key={modKey}>
                    <td><code>{modKey}</code></td>
                    <td>
                      <div><strong>{blockTitle(b)}</strong></div>
                      {b.name?.hi && <div className="muted">{b.name.hi}</div>}
                      {b.descriptionEn && <div className="muted" style={{ fontSize: 12 }}>{b.descriptionEn}</div>}
                    </td>
                    <td>
                      <Pill tone="info">{b.realm || 'GOVERNANCE'}</Pill>{' '}
                      <span className="muted">{b.category || ''}</span>
                    </td>
                    <td>{deps.length > 0 ? deps.map((d) => <code key={d} style={{ marginRight: 4 }}>{d}</code>) : <span className="muted">None</span>}</td>
                    <td>
                      <Pill tone={isEnabled ? 'ok' : 'off'}>{isEnabled ? 'ENABLED' : 'DISABLED'}</Pill>
                    </td>
                    <td>
                      <button className="btn" disabled={act.busy} onClick={() => handleToggleModule(modKey, isEnabled)}>
                        {isEnabled ? 'Disable' : 'Enable'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <Dialog open={showCreatePod} title="Register New Governance POD" onClose={() => setShowCreatePod(false)}>
        <div className="stack">
          <Field label="POD Identifier (e.g. DL-CITY-01)">
            <input value={newPod.podId} onChange={(e) => setNewPod({ ...newPod, podId: e.target.value.toUpperCase() })} placeholder="DL-CITY-01" />
          </Field>
          <Field label="Scope Node ID">
            <input value={newPod.nodeId} onChange={(e) => setNewPod({ ...newPod, nodeId: e.target.value })} />
          </Field>
          <Field label="POD Tier">
            <select value={newPod.podTier} onChange={(e) => setNewPod({ ...newPod, podTier: e.target.value })}>
              <option value="NATIONAL">NATIONAL</option>
              <option value="STATE">STATE</option>
              <option value="UNION_TERRITORY">UNION_TERRITORY</option>
              <option value="DISTRICT">DISTRICT</option>
              <option value="CITY">CITY</option>
            </select>
          </Field>
          <Field label="Parent POD ID">
            <input value={newPod.parentPodId} onChange={(e) => setNewPod({ ...newPod, parentPodId: e.target.value })} />
          </Field>
          <Field label="Display Name (English)">
            <input value={newPod.displayNameEn} onChange={(e) => setNewPod({ ...newPod, displayNameEn: e.target.value })} />
          </Field>
          <Field label="Display Name (Hindi)">
            <input value={newPod.displayNameHi} onChange={(e) => setNewPod({ ...newPod, displayNameHi: e.target.value })} />
          </Field>
          <Field label="POD Scope Description (Optional)">
            <input value={newPod.description} onChange={(e) => setNewPod({ ...newPod, description: e.target.value })} />
          </Field>
          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <button className="btn" onClick={() => setShowCreatePod(false)}>Cancel</button>
            <button className="btn primary" disabled={act.busy || !newPod.podId || !newPod.displayNameEn} onClick={handleCreatePod}>
              Register POD
            </button>
          </div>
        </div>
      </Dialog>

      <Dialog open={Boolean(selectedPod)} title={`Configure POD: ${selectedPod?.podId || ''}`} onClose={() => setSelectedPod(null)}>
        {selectedPod && (
          <div className="stack">
            <div><strong>Tier:</strong> {selectedPod.podTier} | <strong>Parent:</strong> <code>{selectedPod.parentPodId || 'NONE'}</code></div>
            <div><strong>Config Version:</strong> {selectedPod.configVersion ?? 1} | <strong>Onboarding:</strong> {selectedPod.onboardingStatus || 'N/A'}</div>
            <Field label="Change / Audit Note">
              <input value={statusNote} onChange={(e) => setStatusNote(e.target.value)} placeholder="Reason for status update" />
            </Field>
            <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => handlePodStatus(selectedPod.podId, 'ACTIVE')}>Set ACTIVE</button>
              <button className="btn" onClick={() => handlePodStatus(selectedPod.podId, 'SUSPENDED')}>Set SUSPENDED</button>
              <button className="btn" onClick={() => handlePodStatus(selectedPod.podId, 'RETIRED')}>Set RETIRED</button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   2. OFFICERS, CADRE MOVEMENTS & 21-STAGE RECRUITMENT PIPELINE
   ═══════════════════════════════════════════════════════════════════════════ */
export function OfficersConsolePage({ nodeId }: ConsoleProps) {
  const act = useAction();
  const [tab, setTab] = useState<'officers' | 'vacancies'>('officers');
  const [selectedOfficer, setSelectedOfficer] = useState<any | null>(null);
  const [movementForm, setMovementForm] = useState({
    movementType: 'TRANSFER',
    departmentEn: 'District Administration',
    designationEn: 'Officer',
    officeName: '',
    district: '',
    stateUt: '',
    pinCode: '',
    effectiveFrom: new Date().toISOString().slice(0, 10),
    orderRef: '',
    reason: ''
  });

  const [selectedVacancy, setSelectedVacancy] = useState<any | null>(null);
  const [targetStage, setTargetStage] = useState('');
  const [advanceRemarks, setAdvanceRemarks] = useState('');
  const [financialRef, setFinancialRef] = useState('');
  const [exceptionCode, setExceptionCode] = useState('');

  const officersQ = useAsync(
    () => get<any>(`/api/v1/officers?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );
  const postingsQ = useAsync(
    () =>
      selectedOfficer
        ? get<any>(`/api/v1/officers/${encodeURIComponent(selectedOfficer.officerId || selectedOfficer.id)}/postings`)
        : Promise.resolve(null),
    [selectedOfficer?.officerId, selectedOfficer?.id]
  );
  const lifecycleQ = useAsync(() => get<any>('/api/v1/registry/vacancies/lifecycle'), []);
  const summaryQ = useAsync(
    () => get<any>(`/api/v1/registry/vacancies/summary?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );
  const vacanciesQ = useAsync(
    () => get<any>(`/api/v1/registry/vacancies?nodeId=${encodeURIComponent(nodeId)}`).catch(() => ({ vacancies: [] })),
    [nodeId]
  );
  const previewQ = useAsync(
    () =>
      selectedVacancy
        ? get<any>(`/api/v1/registry/vacancies/${encodeURIComponent(selectedVacancy.id)}/advance-preview`)
        : Promise.resolve(null),
    [selectedVacancy?.id]
  );
  const transitionsQ = useAsync(
    () =>
      selectedVacancy
        ? get<any>(`/api/v1/registry/vacancies/${encodeURIComponent(selectedVacancy.id)}/transitions`)
        : Promise.resolve(null),
    [selectedVacancy?.id]
  );

  const officers = safeList<any>(officersQ.data?.officers);
  const stages = safeList<any>(lifecycleQ.data?.stages);
  const exceptions = safeList<any>(lifecycleQ.data?.exceptions);
  const vacancies = safeList<any>(vacanciesQ.data?.vacancies ?? summaryQ.data?.items);
  const stageBreakdown = safeList<any>(summaryQ.data?.byStage ?? summaryQ.data?.stages);
  const allowedNext = safeList<any>(previewQ.data?.allowedNextStages ?? previewQ.data?.nextStages);

  const submitMovement = () =>
    act.run(async () => {
      if (!selectedOfficer) return;
      const oid = selectedOfficer.officerId || selectedOfficer.id || selectedOfficer.oid;
      const payload: Record<string, unknown> = {
        movementType: movementForm.movementType,
        nodeId,
        departmentEn: movementForm.departmentEn || selectedOfficer.ministryName || 'District Administration',
        designationEn: movementForm.designationEn || selectedOfficer.designation || 'Officer',
        requiresApproval: true,
        reason: movementForm.reason || 'Administrative transfer / posting update'
      };
      if (movementForm.officeName.trim()) payload.officeName = movementForm.officeName.trim();
      if (movementForm.district.trim()) payload.district = movementForm.district.trim();
      if (movementForm.stateUt.trim()) payload.stateUt = movementForm.stateUt.trim();
      if (/^[1-9][0-9]{5}$/.test(movementForm.pinCode.trim())) payload.pinCode = movementForm.pinCode.trim();
      if (movementForm.orderRef.trim()) payload.orderRef = movementForm.orderRef.trim();
      if (movementForm.effectiveFrom) payload.effectiveFrom = movementForm.effectiveFrom;
      await post(`/api/v1/officers/${encodeURIComponent(oid)}/movements`, payload);
      setMovementForm({
        movementType: 'TRANSFER',
        departmentEn: 'District Administration',
        designationEn: 'Officer',
        officeName: '',
        district: '',
        stateUt: '',
        pinCode: '',
        effectiveFrom: new Date().toISOString().slice(0, 10),
        orderRef: '',
        reason: ''
      });
      postingsQ.reload();
      officersQ.reload();
    });

  const decideMovement = (movementId: string, decision: 'APPROVED' | 'REJECTED') =>
    act.run(async () => {
      await post(`/api/v1/officers/movements/${encodeURIComponent(movementId)}/decide`, {
        approve: decision === 'APPROVED',
        approverDesignation: 'Competent Authority',
        decisionNote: `${decision} in Officers Console`
      });
      postingsQ.reload();
      officersQ.reload();
    });

  const executeAdvance = () =>
    act.run(async () => {
      if (!selectedVacancy) return;
      const nextStage = targetStage || exceptionCode;
      if (!nextStage) return;
      await post(`/api/v1/registry/vacancies/${encodeURIComponent(selectedVacancy.id)}/advance`, {
        toStage: nextStage,
        reason: advanceRemarks,
        transitionKind: exceptionCode ? 'EXCEPTION' : 'ADVANCE',
        approvalRef: financialRef.trim() || undefined
      });
      setAdvanceRemarks('');
      setFinancialRef('');
      setExceptionCode('');
      setTargetStage('');
      previewQ.reload();
      transitionsQ.reload();
      summaryQ.reload();
      vacanciesQ.reload();
    });

  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h2>Officers Directory, Cadre Postings & 21-Stage Recruitment Pipeline</h2>
          <p className="muted">Full geographical posting trace, SoD movement approvals, and governed vacancy transitions.</p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button className={`btn ${tab === 'officers' ? 'primary' : ''}`} onClick={() => setTab('officers')}>
            Officers & Postings ({officers.length})
          </button>
          <button className={`btn ${tab === 'vacancies' ? 'primary' : ''}`} onClick={() => setTab('vacancies')}>
            21-Stage Vacancies ({vacancies.length})
          </button>
        </div>
      </div>

      <ErrorBox error={act.error || officersQ.error || summaryQ.error || previewQ.error} />

      {tab === 'officers' && (
        <div className="stack">
          <div className="card">
            <h3>Active Officer Directory ({nodeId})</h3>
            {officers.length === 0 ? (
              <Empty message="No officers found for this scope." />
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>Officer ID / Name</th>
                    <th>Designation & Ministry</th>
                    <th>Current Posting Location</th>
                    <th>Geography (State / District / City / PIN)</th>
                    <th>Previous Posting</th>
                    <th>Status</th>
                    <th>Manage</th>
                  </tr>
                </thead>
                <tbody>
                  {officers.map((o: any) => (
                    <tr key={o.officerId || o.id}>
                      <td>
                        <div><strong>{o.fullName || o.name || o.officerId}</strong></div>
                        <code>{o.officerId || o.serviceNumber || o.id}</code>
                      </td>
                      <td>
                        <div>{o.designation || o.rankTitle || '-'}</div>
                        <div className="muted">{o.ministryName || o.departmentName || '-'}</div>
                      </td>
                      <td>
                        <div>{o.currentPostingLocation || o.officeName || '-'}</div>
                        {o.officeAddress && <div className="muted" style={{ fontSize: 12 }}>{o.officeAddress}</div>}
                      </td>
                      <td>
                        {[o.stateUt, o.district, o.city || o.municipality, o.pinCode].filter(Boolean).join(', ') || '-'}
                        {o.latitude && o.longitude && (
                          <div className="muted" style={{ fontSize: 11 }}>{o.latitude}, {o.longitude}</div>
                        )}
                      </td>
                      <td>{o.previousPostingLocation || '-'}</td>
                      <td>
                        <Pill tone={o.status === 'ACTIVE' ? 'ok' : o.status === 'DECEASED' ? 'off' : 'warn'}>
                          {o.status || 'ACTIVE'}
                        </Pill>
                      </td>
                      <td>
                        <button className="btn" onClick={() => setSelectedOfficer(o)}>Postings & Move</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {tab === 'vacancies' && (
        <div className="stack">
          <div className="grid4">
            <div className="card">
              <div className="muted">Sanctioned Total</div>
              <div className="kpi">{summaryQ.data?.totals?.sanctioned ?? summaryQ.data?.sanctionedTotal ?? '-'}</div>
            </div>
            <div className="card">
              <div className="muted">Actual Filled</div>
              <div className="kpi">{summaryQ.data?.totals?.actual ?? summaryQ.data?.actualTotal ?? '-'}</div>
            </div>
            <div className="card">
              <div className="muted">Open Vacancies</div>
              <div className="kpi">{summaryQ.data?.totals?.vacant ?? summaryQ.data?.vacantTotal ?? vacancies.length}</div>
            </div>
            <div className="card">
              <div className="muted">Defined Lifecycle Stages</div>
              <div className="kpi">{stages.length || 21}</div>
            </div>
          </div>

          {stageBreakdown.length > 0 && (
            <div className="card">
              <h3>Recruitment Funnel by Stage</h3>
              <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
                {stageBreakdown.map((s: any) => (
                  <Pill key={s.stageCode || s.stage} tone="info">
                    {s.stageName || s.stageCode || s.stage}: {s.count ?? 0}
                  </Pill>
                ))}
              </div>
            </div>
          )}

          <div className="card">
            <h3>Sanctioned vs Actual Vacancy Pipeline</h3>
            {vacancies.length === 0 ? (
              <Empty message="No vacancy records under this scope." />
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>Post / Department</th>
                    <th>Sanctioned / Actual / Gap</th>
                    <th>Current Stage</th>
                    <th>Exception State</th>
                    <th>Financial Ref</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {vacancies.map((v: any) => (
                    <tr key={v.id}>
                      <td>
                        <div><strong>{v.postTitle || v.cadrePost || v.roleTitle || v.id}</strong></div>
                        <div className="muted">{v.departmentName || v.nodeId}</div>
                      </td>
                      <td>
                        {v.sanctionedCount ?? '-'} / {v.actualCount ?? '-'} /{' '}
                        <strong>{v.vacantCount ?? Math.max(0, (v.sanctionedCount ?? 0) - (v.actualCount ?? 0))}</strong>
                      </td>
                      <td><Pill tone="info">{v.stage || v.currentStage}</Pill></td>
                      <td>{v.exceptionState ? <Pill tone="warn">{v.exceptionState}</Pill> : '-'}</td>
                      <td><code>{v.financialApprovalRef || '-'}</code></td>
                      <td>
                        <button
                          className="btn primary"
                          onClick={() => {
                            setSelectedVacancy(v);
                            setTargetStage('');
                            setExceptionCode('');
                          }}
                        >
                          Advance Stage
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      <Dialog
        open={Boolean(selectedOfficer)}
        title={`Officer Profile & Cadre History: ${selectedOfficer?.fullName || selectedOfficer?.officerId || ''}`}
        onClose={() => setSelectedOfficer(null)}
      >
        {selectedOfficer && (
          <div className="stack">
            <div className="grid2">
              <div><strong>Country / State:</strong> {[selectedOfficer.country, selectedOfficer.stateUt].filter(Boolean).join(' / ') || '-'}</div>
              <div><strong>Division / District:</strong> {[selectedOfficer.division, selectedOfficer.district].filter(Boolean).join(' / ') || '-'}</div>
              <div><strong>City / Block / Village:</strong> {[selectedOfficer.city, selectedOfficer.blockName, selectedOfficer.village].filter(Boolean).join(' / ') || '-'}</div>
              <div><strong>Ministry / Office:</strong> {[selectedOfficer.ministryName, selectedOfficer.officeName].filter(Boolean).join(' / ') || '-'}</div>
            </div>

            <h4>Initiate Cadre Movement / Transfer / Promotion</h4>
            <div className="grid2">
              <Field label="Movement Type">
                <select value={movementForm.movementType} onChange={(e) => setMovementForm({ ...movementForm, movementType: e.target.value })}>
                  {['APPOINTMENT', 'JOINING', 'TRANSFER', 'DEPUTATION', 'ADDITIONAL_CHARGE', 'PROMOTION', 'RELIEVING', 'SUSPENSION', 'REINSTATEMENT', 'RETIREMENT', 'SEPARATION'].map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </select>
              </Field>
              <Field label="Effective Date">
                <input type="date" value={movementForm.effectiveFrom} onChange={(e) => setMovementForm({ ...movementForm, effectiveFrom: e.target.value })} />
              </Field>
              <Field label="Destination Department">
                <input value={movementForm.departmentEn} onChange={(e) => setMovementForm({ ...movementForm, departmentEn: e.target.value })} />
              </Field>
              <Field label="Destination Designation">
                <input value={movementForm.designationEn} onChange={(e) => setMovementForm({ ...movementForm, designationEn: e.target.value })} />
              </Field>
              <Field label="Destination Office">
                <input value={movementForm.officeName} onChange={(e) => setMovementForm({ ...movementForm, officeName: e.target.value })} placeholder="Secretariat / District HQ" />
              </Field>
              <Field label="Order Reference">
                <input value={movementForm.orderRef} onChange={(e) => setMovementForm({ ...movementForm, orderRef: e.target.value })} placeholder="GO-2026-..." />
              </Field>
              <Field label="PIN Code (6 digits, optional)">
                <input value={movementForm.pinCode} onChange={(e) => setMovementForm({ ...movementForm, pinCode: e.target.value })} placeholder="110001" />
              </Field>
              <Field label="Remarks / Order Justification">
                <input value={movementForm.reason} onChange={(e) => setMovementForm({ ...movementForm, reason: e.target.value })} />
              </Field>
            </div>
            <button className="btn primary" disabled={act.busy} onClick={submitMovement}>Submit Movement Request</button>

            <h4>Posting History & Pending Approvals</h4>
            {safeList<any>(postingsQ.data?.postings ?? postingsQ.data?.movements).length === 0 ? (
              <Empty message="No movement records yet." />
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>Type</th>
                    <th>From → To</th>
                    <th>Order / Date</th>
                    <th>Approval</th>
                  </tr>
                </thead>
                <tbody>
                  {safeList<any>(postingsQ.data?.postings ?? postingsQ.data?.movements).map((m: any) => (
                    <tr key={m.id}>
                      <td><Pill tone="info">{m.movementType}</Pill></td>
                      <td>{m.fromLocation || '-'} → <strong>{m.toLocation || m.toOfficeName || '-'}</strong></td>
                      <td><code>{m.orderNumber || '-'}</code> ({String(m.effectiveDate || '').slice(0, 10)})</td>
                      <td>
                        {m.approvalStatus === 'PENDING' ? (
                          <div className="row" style={{ gap: 4 }}>
                            <button className="btn primary" disabled={act.busy} onClick={() => decideMovement(m.id, 'APPROVED')}>Approve</button>
                            <button className="btn" disabled={act.busy} onClick={() => decideMovement(m.id, 'REJECTED')}>Reject</button>
                          </div>
                        ) : (
                          <Pill tone={m.approvalStatus === 'APPROVED' ? 'ok' : 'off'}>{m.approvalStatus || 'RECORDED'}</Pill>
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

      <Dialog
        open={Boolean(selectedVacancy)}
        title={`Advance Recruitment Stage: ${selectedVacancy?.postTitle || selectedVacancy?.id || ''}`}
        onClose={() => setSelectedVacancy(null)}
      >
        {selectedVacancy && (
          <div className="stack">
            <div>
              <strong>Current Stage:</strong> <Pill tone="info">{previewQ.data?.currentStage || selectedVacancy.stage}</Pill>
            </div>
            <Field label="Next Permitted Stage (Strictly Validated)">
              <select value={targetStage} onChange={(e) => setTargetStage(e.target.value)}>
                <option value="">-- Select Next Stage --</option>
                {allowedNext.map((s: any) => {
                  const code = typeof s === 'string' ? s : s.code || s.stage;
                  const label = typeof s === 'string' ? s : `${s.order ?? ''}. ${s.label || s.code}`;
                  return <option key={code} value={code}>{label}</option>;
                })}
              </select>
            </Field>
            <Field label="Or Apply Exception State (Optional)">
              <select value={exceptionCode} onChange={(e) => setExceptionCode(e.target.value)}>
                <option value="">-- None (Standard Forward Transition) --</option>
                {(exceptions.length > 0 ? exceptions : ['ON_HOLD', 'DEFERRED', 'CANCELLED', 'RE_ADVERTISED', 'COURT_STAY', 'FINANCE_QUERY', 'EXPIRED']).map((ex: any) => {
                  const code = typeof ex === 'string' ? ex : ex.code;
                  return <option key={code} value={code}>{typeof ex === 'string' ? ex : ex.label || ex.code}</option>;
                })}
              </select>
            </Field>
            <Field label="Financial / Administrative Order Ref (if required)">
              <input value={financialRef} onChange={(e) => setFinancialRef(e.target.value)} placeholder="FIN-APPR-2026-..." />
            </Field>
            <Field label="Mandatory Transition Justification">
              <textarea rows={2} value={advanceRemarks} onChange={(e) => setAdvanceRemarks(e.target.value)} placeholder="Record approval note, panel decision, or deferral reason" />
            </Field>
            <button
              className="btn primary"
              disabled={act.busy || (!targetStage && !exceptionCode) || !advanceRemarks.trim()}
              onClick={executeAdvance}
            >
              Execute Stage Transition
            </button>

            <h4>Transition Audit History</h4>
            {safeList<any>(transitionsQ.data?.transitions).length === 0 ? (
              <Empty message="No prior stage transitions logged." />
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>From → To</th>
                    <th>Actor</th>
                    <th>Remarks</th>
                    <th>When</th>
                  </tr>
                </thead>
                <tbody>
                  {safeList<any>(transitionsQ.data?.transitions).map((tr: any) => (
                    <tr key={tr.id}>
                      <td><code>{tr.fromStage || 'INIT'}</code> → <strong>{tr.toStage || tr.exceptionState}</strong></td>
                      <td>{tr.actorUsername || tr.actorUserId || '-'}</td>
                      <td>{tr.remarks || '-'}</td>
                      <td>{String(tr.createdAt || '').slice(0, 19)}</td>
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

/* ═══════════════════════════════════════════════════════════════════════════
   3. ACCESS GOVERNANCE, COMPLETE JIT & ABAC PROFILE CHANGE APPROVAL
   ═══════════════════════════════════════════════════════════════════════════ */
export function AccessGovernancePage({ nodeId }: ConsoleProps) {
  const act = useAction();
  const [approverSearch, setApproverSearch] = useState('');
  const [jitForm, setJitForm] = useState({
    requesterDesignation: '',
    requesterDepartment: 'Administration',
    requestedModule: 'case',
    requestedRole: 'OFFICER',
    requestedFeatures: 'case.assignments,intake.grievances',
    requestedActions: 'view,update',
    dataScope: 'OWN_JURISDICTION',
    startsAt: new Date().toISOString().slice(0, 16),
    durationMinutes: 120,
    designatedApproverId: '',
    reason: '',
    justification: '',
    isBreakGlass: false
  });
  const [infoPromptId, setInfoPromptId] = useState<string | null>(null);
  const [infoPromptMsg, setInfoPromptMsg] = useState('');
  const [resubmitNote, setResubmitNote] = useState('');

  const [abacUserId, setAbacUserId] = useState('');
  const [abacPatch, setAbacPatch] = useState({
    departmentCode: '',
    designation: '',
    maxClassification: 'INTERNAL' as 'PUBLIC' | 'INTERNAL' | 'RESTRICTED' | 'CONFIDENTIAL',
    jurisdictionScope: 'DISTRICT',
    justification: ''
  });

  const jitsQ = useAsync(
    () => get<any>(`/api/v1/iam/jit-requests?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );
  const approversQ = useAsync(
    () => get<any>(`/api/v1/iam/jit-approvers?nodeId=${encodeURIComponent(nodeId)}&q=${encodeURIComponent(approverSearch)}`),
    [nodeId, approverSearch]
  );
  const registerQ = useAsync(
    () => get<any>(`/api/v1/iam/approval-register?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );
  const abacReqsQ = useAsync(
    () => get<any>(`/api/v1/iam/profile-change-requests?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );

  const jits = safeList<any>(jitsQ.data?.requests ?? jitsQ.data?.items);
  const approvers = safeList<any>(approversQ.data?.approvers);
  const entries = safeList<any>(registerQ.data?.entries ?? registerQ.data?.records);
  const profileReqs = safeList<any>(abacReqsQ.data?.requests ?? abacReqsQ.data?.items);

  const submitJit = () =>
    act.run(async () => {
      const parsedActions = jitForm.requestedActions
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter((s) => ['view', 'create', 'update', 'delete', 'approve', 'export', 'admin'].includes(s));
      await post('/api/v1/iam/jit-requests', {
        nodeId,
        requesterDesignation: jitForm.requesterDesignation.trim() || undefined,
        requesterDepartment: jitForm.requesterDepartment.trim() || undefined,
        requestedModule: jitForm.requestedModule.trim() || undefined,
        requestedRole: jitForm.requestedRole,
        requestedFeatures: jitForm.requestedFeatures.split(',').map((s) => s.trim()).filter(Boolean),
        requestedActions: parsedActions.length ? parsedActions : ['view'],
        dataScope: jitForm.dataScope,
        startsAt: jitForm.startsAt ? new Date(jitForm.startsAt).toISOString() : undefined,
        durationMinutes: Number(jitForm.durationMinutes) || 120,
        designatedApproverId: jitForm.designatedApproverId || undefined,
        reason: (jitForm.reason.trim() || jitForm.justification.trim()).slice(0, 500),
        justification: jitForm.justification.trim(),
        isBreakGlass: jitForm.isBreakGlass
      });
      setJitForm((f) => ({ ...f, reason: '', justification: '' }));
      jitsQ.reload();
      registerQ.reload();
    });

  const decideJit = (id: string, decision: 'APPROVED' | 'REJECTED' | 'REVOKED') =>
    act.run(async () => {
      if (decision === 'REVOKED') {
        await post(`/api/v1/iam/jit-requests/${encodeURIComponent(id)}/revoke`, {
          reason: 'Revoked via Access Governance Console'
        });
      } else {
        await post(`/api/v1/iam/jit-requests/${encodeURIComponent(id)}/decide`, {
          approve: decision === 'APPROVED',
          note: `Decided as ${decision} via Access Governance`
        });
      }
      jitsQ.reload();
      registerQ.reload();
    });

  const requestInfo = (id: string) =>
    act.run(async () => {
      await post(`/api/v1/iam/jit-requests/${encodeURIComponent(id)}/request-info`, {
        infoRequestNote: infoPromptMsg
      });
      setInfoPromptId(null);
      setInfoPromptMsg('');
      jitsQ.reload();
    });

  const resubmitJit = (id: string) =>
    act.run(async () => {
      await post(`/api/v1/iam/jit-requests/${encodeURIComponent(id)}/resubmit`, {
        justification: resubmitNote.trim() || 'Additional operational justification submitted.'
      });
      setResubmitNote('');
      jitsQ.reload();
    });

  const submitProfileChange = () =>
    act.run(async () => {
      await post('/api/v1/iam/profile-change-requests', {
        targetUserId: abacUserId.trim(),
        nodeId,
        proposedAttributes: {
          departmentCodes: abacPatch.departmentCode.split(',').map((s) => s.trim()).filter(Boolean),
          maxClassification: abacPatch.maxClassification,
          designation: abacPatch.designation.trim() || undefined,
          jurisdictionScope: abacPatch.jurisdictionScope
        },
        justification: abacPatch.justification.trim()
      });
      setAbacPatch((p) => ({ ...p, justification: '' }));
      abacReqsQ.reload();
      registerQ.reload();
    });

  const decideProfileChange = (id: string, decision: 'APPROVED' | 'REJECTED') =>
    act.run(async () => {
      await post(`/api/v1/iam/profile-change-requests/${encodeURIComponent(id)}/decide`, {
        approve: decision === 'APPROVED',
        decisionNote: `${decision} in ABAC Approval Queue`
      });
      abacReqsQ.reload();
      registerQ.reload();
    });

  return (
    <div className="stack">
      <h2>Access Governance, Complete JIT & ABAC Profile Approvals</h2>
      <ErrorBox error={act.error || jitsQ.error || registerQ.error || abacReqsQ.error} />

      <div className="grid2">
        <div className="card stack">
          <h3>Submit Complete JIT Elevation Request</h3>
          <div className="grid2">
            <Field label="Designation"><input value={jitForm.requesterDesignation} onChange={(e) => setJitForm({ ...jitForm, requesterDesignation: e.target.value })} placeholder="Nodal Officer" /></Field>
            <Field label="Department"><input value={jitForm.requesterDepartment} onChange={(e) => setJitForm({ ...jitForm, requesterDepartment: e.target.value })} /></Field>
            <Field label="Target Module ID"><input value={jitForm.requestedModule} onChange={(e) => setJitForm({ ...jitForm, requestedModule: e.target.value })} /></Field>
            <Field label="Short Reason (min 5 chars)"><input value={jitForm.reason} onChange={(e) => setJitForm({ ...jitForm, reason: e.target.value })} placeholder="Urgent inspection audit" /></Field>
            <Field label="Manifest Role">
              <select value={jitForm.requestedRole} onChange={(e) => setJitForm({ ...jitForm, requestedRole: e.target.value })}>
                {VALID_JIT_ROLES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
              </select>
            </Field>
            <Field label="Data Scope">
              <select value={jitForm.dataScope} onChange={(e) => setJitForm({ ...jitForm, dataScope: e.target.value })}>
                <option value="OWN_JURISDICTION">Own Jurisdiction</option>
                <option value="DISTRICT">District</option>
                <option value="STATE_UT">State / UT</option>
                <option value="NATIONAL">National (Restricted)</option>
              </select>
            </Field>
            <Field label="Features (comma-separated)"><input value={jitForm.requestedFeatures} onChange={(e) => setJitForm({ ...jitForm, requestedFeatures: e.target.value })} /></Field>
            <Field label="Actions (view/create/update/approve/export)"><input value={jitForm.requestedActions} onChange={(e) => setJitForm({ ...jitForm, requestedActions: e.target.value })} /></Field>
            <Field label="Start Window"><input type="datetime-local" value={jitForm.startsAt} onChange={(e) => setJitForm({ ...jitForm, startsAt: e.target.value })} /></Field>
            <Field label="Duration (Minutes)"><input type="number" min={15} max={1440} value={jitForm.durationMinutes} onChange={(e) => setJitForm({ ...jitForm, durationMinutes: Number(e.target.value) })} /></Field>
          </div>
          <Field label="Search & Select Designated Approver (Auto-Scoped)">
            <div className="row" style={{ gap: 8 }}>
              <input value={approverSearch} onChange={(e) => setApproverSearch(e.target.value)} placeholder="Filter approver by name/role" />
              <select value={jitForm.designatedApproverId} onChange={(e) => setJitForm({ ...jitForm, designatedApproverId: e.target.value })}>
                <option value="">Auto-route to Hierarchy Approver</option>
                {approvers.map((a: any) => (
                  <option key={a.userId} value={a.userId}>
                    {a.displayName || a.username} ({a.role} - {a.nodeId})
                  </option>
                ))}
              </select>
            </div>
          </Field>
          <Field label="Detailed Justification (min 10 chars)">
            <textarea rows={2} value={jitForm.justification} onChange={(e) => setJitForm({ ...jitForm, justification: e.target.value })} />
          </Field>
          <label className="row" style={{ gap: 8 }}>
            <input type="checkbox" checked={jitForm.isBreakGlass} onChange={(e) => setJitForm({ ...jitForm, isBreakGlass: e.target.checked })} />
            Emergency Break-Glass Request (triggers high-priority audit alert)
          </label>
          <button className="btn primary" disabled={act.busy || jitForm.justification.trim().length < 10} onClick={submitJit}>
            Submit JIT Request
          </button>
        </div>

        <div className="card stack">
          <h3>ABAC Profile Change & Permission Impact Approval</h3>
          <Field label="Target Officer / User UUID">
            <input value={abacUserId} onChange={(e) => setAbacUserId(e.target.value)} placeholder="User UUID" />
          </Field>
          <div className="grid2">
            <Field label="Proposed Department Codes (comma-separated)">
              <input value={abacPatch.departmentCode} onChange={(e) => setAbacPatch({ ...abacPatch, departmentCode: e.target.value })} placeholder="HEALTH,PWD" />
            </Field>
            <Field label="Proposed Designation">
              <input value={abacPatch.designation} onChange={(e) => setAbacPatch({ ...abacPatch, designation: e.target.value })} />
            </Field>
            <Field label="Clearance Level">
              <select value={abacPatch.maxClassification} onChange={(e) => setAbacPatch({ ...abacPatch, maxClassification: e.target.value as any })}>
                <option value="PUBLIC">PUBLIC</option>
                <option value="INTERNAL">INTERNAL</option>
                <option value="RESTRICTED">RESTRICTED</option>
                <option value="CONFIDENTIAL">CONFIDENTIAL</option>
              </select>
            </Field>
            <Field label="Jurisdiction Scope">
              <select value={abacPatch.jurisdictionScope} onChange={(e) => setAbacPatch({ ...abacPatch, jurisdictionScope: e.target.value })}>
                <option value="OWN_NODE">OWN_NODE</option>
                <option value="DISTRICT">DISTRICT</option>
                <option value="STATE">STATE</option>
                <option value="NATIONAL">NATIONAL</option>
              </select>
            </Field>
          </div>
          <Field label="Change Justification (min 5 chars)">
            <textarea rows={2} value={abacPatch.justification} onChange={(e) => setAbacPatch({ ...abacPatch, justification: e.target.value })} />
          </Field>
          <button className="btn primary" disabled={act.busy || !abacUserId || abacPatch.justification.trim().length < 5} onClick={submitProfileChange}>
            Request ABAC Profile Update (With Impact Preview)
          </button>

          <h4>Pending ABAC Profile Requests</h4>
          {profileReqs.length === 0 ? (
            <Empty message="No ABAC profile change requests." />
          ) : (
            <table className="table">
              <thead>
                <tr><th>User</th><th>Permission Impact</th><th>Status</th><th>Decision</th></tr>
              </thead>
              <tbody>
                {profileReqs.map((r: any) => (
                  <tr key={r.id}>
                    <td><code>{r.targetUserId}</code></td>
                    <td style={{ fontSize: 12 }}>{JSON.stringify(r.impactPreview || r.proposedAttributes || {})}</td>
                    <td><Pill tone={r.status === 'APPROVED' ? 'ok' : r.status.startsWith('PENDING') ? 'warn' : 'off'}>{r.status}</Pill></td>
                    <td>
                      {(r.status === 'PENDING_APPROVAL' || r.status === 'PENDING') ? (
                        <div className="row" style={{ gap: 4 }}>
                          <button className="btn primary" onClick={() => decideProfileChange(r.id, 'APPROVED')}>Approve</button>
                          <button className="btn" onClick={() => decideProfileChange(r.id, 'REJECTED')}>Reject</button>
                        </div>
                      ) : '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      <div className="card">
        <h3>JIT Requests Queue (SoD Enforced)</h3>
        {jits.length === 0 ? (
          <Empty message="No JIT requests found." />
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Requester</th>
                <th>Role / Module / Scope</th>
                <th>Window</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {jits.map((j: any) => (
                <tr key={j.id}>
                  <td>
                    <div><strong>{j.requesterName || j.username || j.userId}</strong></div>
                    <div className="muted">{j.requesterDesignation || ''} {j.requesterDepartment || ''}</div>
                  </td>
                  <td>
                    <Pill tone="info">{j.requestedRole}</Pill> on <code>{j.moduleId || '*'}</code> ({j.dataScope || 'NODE'})
                  </td>
                  <td>{j.durationMinutes || 60} mins</td>
                  <td>
                    <Pill tone={j.status === 'APPROVED' ? 'ok' : j.status === 'PENDING' ? 'warn' : j.status === 'INFO_REQUESTED' ? 'info' : 'off'}>
                      {j.status}
                    </Pill>
                  </td>
                  <td className="row" style={{ gap: 6 }}>
                    {j.status === 'PENDING' && (
                      <>
                        <button className="btn primary" disabled={act.busy} onClick={() => decideJit(j.id, 'APPROVED')}>Approve</button>
                        <button className="btn" disabled={act.busy} onClick={() => setInfoPromptId(j.id)}>Ask Info</button>
                        <button className="btn" disabled={act.busy} onClick={() => decideJit(j.id, 'REJECTED')}>Reject</button>
                      </>
                    )}
                    {j.status === 'INFO_REQUESTED' && (
                      <button className="btn primary" disabled={act.busy} onClick={() => resubmitJit(j.id)}>Resubmit</button>
                    )}
                    {(j.status === 'APPROVED' || j.status === 'ACTIVE') && (
                      <button className="btn" disabled={act.busy} onClick={() => decideJit(j.id, 'REVOKED')}>Revoke</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card">
        <h3>Immutable Governance Approval Register ({entries.length})</h3>
        {entries.length === 0 ? (
          <Empty message="No approval register entries recorded yet." />
        ) : (
          <table className="table">
            <thead>
              <tr><th>Category</th><th>Subject / Action</th><th>Approver</th><th>Decision</th><th>Timestamp</th></tr>
            </thead>
            <tbody>
              {entries.map((en: any, i: number) => (
                <tr key={en.id || i}>
                  <td><Pill tone="info">{en.category || en.entryType || 'GOVERNANCE'}</Pill></td>
                  <td>{en.summary || en.subject || en.targetId}</td>
                  <td>{en.approverUsername || en.approverId || '-'}</td>
                  <td><Pill tone={en.decision === 'APPROVED' ? 'ok' : 'warn'}>{en.decision || en.status}</Pill></td>
                  <td>{String(en.decidedAt || en.createdAt || '').slice(0, 19)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <Dialog open={Boolean(infoPromptId)} title="Request More Information from JIT Requester" onClose={() => setInfoPromptId(null)}>
        <div className="stack">
          <Field label="Clarification Question">
            <textarea rows={3} value={infoPromptMsg} onChange={(e) => setInfoPromptMsg(e.target.value)} />
          </Field>
          <button className="btn primary" disabled={act.busy || !infoPromptMsg.trim()} onClick={() => infoPromptId && requestInfo(infoPromptId)}>
            Send Info Request
          </button>
        </div>
      </Dialog>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   4. FIVE ENGINES & AI ARCHITECTURE CONSOLE
   ═══════════════════════════════════════════════════════════════════════════ */
export function EnginesAndArchPage({ nodeId }: ConsoleProps) {
  const act = useAction();
  const [subTab, setSubTab] = useState<'overview' | 'notify' | 'arch'>('overview');

  const notifyQ = useAsync(
    () => get<any>(`/api/v1/notify/analytics?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );
  const archQ = useAsync(() => get<any>('/api/v1/ai/architecture/latest'), []);
  const plansQ = useAsync(() => get<any>('/api/v1/ai/architecture/plans'), []);
  const providersQ = useAsync(
    () => get<any>(`/api/v1/notify/providers?nodeId=${encodeURIComponent(nodeId)}`).catch(() => ({ providers: [] })),
    [nodeId]
  );

  const smsRows = safeList<any>(notifyQ.data?.smsOutboxByStatus ?? notifyQ.data?.outbox);
  const inAppRows = safeList<any>(notifyQ.data?.inAppByCategory);
  const providers = safeList<any>(providersQ.data?.providers ?? notifyQ.data?.providers);
  const snapshot = archQ.data?.snapshot ?? archQ.data ?? {};
  const driftFindings = safeList<any>(snapshot.driftFindings);
  const plans = safeList<any>(plansQ.data?.plans);

  const runSnapshot = () =>
    act.run(async () => {
      await post('/api/v1/ai/architecture/scan', {});
      archQ.reload();
    });

  // A plan advances through named stages; the server takes the stage, not a note.
  const approvePlan = (planId: string) =>
    act.run(async () => {
      await post(`/api/v1/ai/architecture/plans/${encodeURIComponent(planId)}/approve`, { stage: 'TECHNICAL' });
      plansQ.reload();
    });

  const executePlan = (planId: string) =>
    act.run(async () => {
      await post(`/api/v1/ai/architecture/plans/${encodeURIComponent(planId)}/approve`, { stage: 'DEPLOY' });
      plansQ.reload();
    });

  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h2>5 Core Engines & AI Architecture Intelligence</h2>
          <p className="muted">Workflow, SLA, Notification (SMS/WhatsApp/Arattai/Email), Analytics, and Architecture Drift Governance.</p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button className={`btn ${subTab === 'overview' ? 'primary' : ''}`} onClick={() => setSubTab('overview')}>Overview</button>
          <button className={`btn ${subTab === 'notify' ? 'primary' : ''}`} onClick={() => setSubTab('notify')}>Notification Channels</button>
          <button className={`btn ${subTab === 'arch' ? 'primary' : ''}`} onClick={() => setSubTab('arch')}>AI Architecture & Plans</button>
        </div>
      </div>

      <ErrorBox error={act.error || notifyQ.error || archQ.error || plansQ.error} />

      <div className="grid4">
        <div className="card">
          <div className="muted">Catalog Modules</div>
          <div className="kpi">{snapshot.modulesCount ?? snapshot.totalModules ?? 0}</div>
        </div>
        <div className="card">
          <div className="muted">API Routes Mapped</div>
          <div className="kpi">{snapshot.routesCount ?? 0}</div>
        </div>
        <div className="card">
          <div className="muted">Database Tables</div>
          <div className="kpi">{snapshot.tablesCount ?? snapshot.totalTables ?? 0}</div>
        </div>
        <div className="card">
          <div className="muted">Active PODs</div>
          <div className="kpi">{snapshot.podsCount ?? 0}</div>
        </div>
      </div>

      {(subTab === 'overview' || subTab === 'notify') && (
        <div className="grid2">
          <div className="card">
            <h3>Outbox Dispatch Status</h3>
            {smsRows.length === 0 ? (
              <Empty message="No outbox dispatches recorded yet." />
            ) : (
              <table className="table">
                <thead><tr><th>Status</th><th>Count</th></tr></thead>
                <tbody>
                  {smsRows.map((r: any, i: number) => (
                    <tr key={r.status || i}>
                      <td><Pill tone={r.status === 'SENT' ? 'ok' : r.status === 'FAILED' ? 'warn' : 'info'}>{r.status}</Pill></td>
                      <td><strong>{r.count ?? 0}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="card">
            <h3>In-App Notifications by Category</h3>
            {inAppRows.length === 0 ? (
              <Empty message="No in-app notifications categorized yet." />
            ) : (
              <table className="table">
                <thead><tr><th>Category</th><th>Total</th><th>Unread</th></tr></thead>
                <tbody>
                  {inAppRows.map((c: any, i: number) => (
                    <tr key={c.category || i}>
                      <td><code>{c.category}</code></td>
                      <td>{c.total ?? 0}</td>
                      <td><Pill tone={Number(c.unread) > 0 ? 'warn' : 'ok'}>{c.unread ?? 0}</Pill></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="card" style={{ gridColumn: '1 / -1' }}>
            <h3>Configured Channels (SMS, WhatsApp, Arattai, Email, Push, Webhook)</h3>
            {providers.length === 0 ? (
              <Empty message="No notification providers configured yet. Configure under Notification Providers tab." />
            ) : (
              <table className="table">
                <thead><tr><th>Provider</th><th>Channel</th><th>Enabled</th><th>Live Status</th></tr></thead>
                <tbody>
                  {providers.map((pr: any) => (
                    <tr key={pr.code || pr.providerCode}>
                      <td><code>{pr.code || pr.providerCode}</code></td>
                      <td><Pill tone="info">{pr.channel}</Pill></td>
                      <td><Pill tone={pr.enabled ? 'ok' : 'off'}>{pr.enabled ? 'ENABLED' : 'DISABLED'}</Pill></td>
                      <td><Pill tone={pr.healthStatus === 'ONLINE' ? 'ok' : 'warn'}>{pr.healthStatus || 'NOT_CONFIGURED'}</Pill></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {(subTab === 'overview' || subTab === 'arch') && (
        <div className="stack">
          <div className="card">
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <h3>Architecture Drift Findings ({driftFindings.length})</h3>
              <button className="btn primary" disabled={act.busy} onClick={runSnapshot}>Run Live Architecture Scan</button>
            </div>
            {driftFindings.length === 0 ? (
              <Empty message="Zero structural drift findings detected in latest snapshot." />
            ) : (
              <table className="table">
                <thead><tr><th>Severity</th><th>Area</th><th>Message</th></tr></thead>
                <tbody>
                  {driftFindings.map((d: any, i: number) => (
                    <tr key={i}>
                      <td><Pill tone={d.severity === 'HIGH' ? 'warn' : 'info'}>{d.severity}</Pill></td>
                      <td><code>{d.area}</code></td>
                      <td>{d.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="card">
            <h3>Impact & Refactoring Change Plans ({plans.length})</h3>
            {plans.length === 0 ? (
              <Empty message="No AI architecture change plans generated yet." />
            ) : (
              <table className="table">
                <thead>
                  <tr><th>Title</th><th>Impacted Modules</th><th>Risk</th><th>Status</th><th>Workflow</th></tr>
                </thead>
                <tbody>
                  {plans.map((pl: any) => {
                    const impacted = safeList<string>(pl.impactedModules ?? pl.impactedComponents);
                    const canApprove = pl.status === 'ANALYZED' || pl.status === 'DRAFT';
                    return (
                      <tr key={pl.id}>
                        <td><strong>{pl.title}</strong></td>
                        <td>{impacted.length} ({impacted.slice(0, 4).join(', ')})</td>
                        <td><Pill tone={pl.riskLevel === 'HIGH' ? 'warn' : 'info'}>{pl.riskLevel}</Pill></td>
                        <td><Pill tone={pl.status === 'EXECUTED' ? 'ok' : 'info'}>{pl.status}</Pill></td>
                        <td className="row" style={{ gap: 6 }}>
                          {canApprove && (
                            <button className="btn primary" disabled={act.busy} onClick={() => approvePlan(pl.id)}>Approve Plan</button>
                          )}
                          {pl.status === 'APPROVED' && (
                            <button className="btn primary" disabled={act.busy} onClick={() => executePlan(pl.id)}>Execute Plan</button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
