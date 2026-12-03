/**
 * Enterprise Governance Consoles:
 *  1. HierarchyConsolePage : Expandable Admin Hierarchy, Boundary Lineage, Classification Axis Values & Hierarchical LEGO/POD Matrix
 *  2. OfficersConsolePage  : Officer Lifecycle Directory, Multi-Queue Workload Dashboard & Recruitment Vacancy Pipeline
 *  3. AccessGovernancePage : ABAC Attributes, Break-Glass JIT Emergency Access (SoD/Expiry/Post-Review) & Approval Register
 *  4. EnginesAndArchPage   : MDM Registry & Merge, Visual Workflow Engine, Multi-Channel Notify Engine, Form Builder & AI Architecture / SVG DFD Studio
 */
import { useState, type FormEvent } from 'react';
import { get, patch, post, put } from '../api';
import { ConfirmButton, ErrorBox, Field, Pill, useAction, useAsync } from '../components';
import { useT } from '../i18n';
import type { Capabilities } from '../types';
import { SCOPE_LEVELS } from '@np/shared';

function useL() {
  const { locale } = useT();
  return { locale, L: (en: string, hi: string) => (locale === 'hi' ? hi : en) };
}

// ===========================================================================
// 1. Expandable Administrative Hierarchy & LEGO/POD Governance Console
// ===========================================================================
export function HierarchyConsolePage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { L, locale } = useL();
  const canManage = Boolean(caps['platform.scope']?.create || caps['platform.modules']?.update);
  const [includeInactive, setIncludeInactive] = useState(true);
  const [searchQ, setSearchQ] = useState('');

  // Create node form
  const [newId, setNewId] = useState('');
  const [newParentId, setNewParentId] = useState(nodeId);
  const [newLevel, setNewLevel] = useState<string>('CITY');
  const [newLgd, setNewLgd] = useState('');
  const [newNameEn, setNewNameEn] = useState('');
  const [newNameHi, setNewNameHi] = useState('');
  const [newReason, setNewReason] = useState('Added administrative jurisdiction');

  // Edit node inline state
  const [editId, setEditId] = useState('');
  const [editNameEn, setEditNameEn] = useState('');
  const [editNameHi, setEditNameHi] = useState('');

  // Classification Value form
  const [axisCode, setAxisCode] = useState('serviceMode');
  const [valCode, setValCode] = useState('');
  const [valEn, setValEn] = useState('');
  const [valHi, setValHi] = useState('');

  const nodes = useAsync(
    () =>
      get<{ nodes: Array<{ id: string; parentId: string | null; level: string; lgdCode: string | null; nameEn: string; nameHi: string; path: string; active: boolean; archivedAt: string | null }> }>(
        `/api/v1/platform/hierarchy/nodes?rootId=${encodeURIComponent(nodeId)}&includeInactive=${includeInactive}${searchQ ? `&q=${encodeURIComponent(searchQ)}` : ''}`,
        locale
      ),
    [nodeId, includeInactive, searchQ, locale]
  );

  const history = useAsync(
    () =>
      get<{ history: Array<{ id: string; entityKind: string; entityId: string; nodeId: string; action: string; reason: string; createdAt: string }> }>(
        `/api/v1/platform/hierarchy/history?nodeId=${encodeURIComponent(nodeId)}`,
        locale
      ),
    [nodeId, locale]
  );

  const lego = useAsync(
    () =>
      get<{ blocks: Array<{ moduleId: string; titleEn: string; titleHi: string; category: string; dependsOn: string[]; activeCount: number }> }>(
        '/api/v1/platform/lego-blocks',
        locale
      ),
    [locale]
  );

  const createNode = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/platform/hierarchy/nodes', {
      id: newId.trim(),
      parentId: newParentId.trim() || nodeId,
      level: newLevel,
      ...(newLgd.trim() ? { lgdCode: newLgd.trim() } : {}),
      nameEn: newNameEn.trim(),
      nameHi: newNameHi.trim(),
      reason: newReason.trim()
    });
    setNewId('');
    setNewLgd('');
    setNewNameEn('');
    setNewNameHi('');
    nodes.reload();
    history.reload();
  });

  const saveEdit = useAction(async (e: FormEvent) => {
    e.preventDefault();
    if (!editId) return;
    await patch(`/api/v1/platform/hierarchy/nodes/${encodeURIComponent(editId)}`, {
      nameEn: editNameEn.trim(),
      nameHi: editNameHi.trim(),
      reason: 'Updated jurisdiction metadata'
    });
    setEditId('');
    nodes.reload();
    history.reload();
  });

  const changeNodeStatus = useAction(async (id: string, status: 'ACTIVATE' | 'DEACTIVATE' | 'ARCHIVE') => {
    await post(`/api/v1/platform/hierarchy/nodes/${encodeURIComponent(id)}/status`, {
      status,
      reason: `Administrative lifecycle action: ${status}`
    });
    nodes.reload();
    history.reload();
  });

  const addClassVal = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/platform/classifications/values', {
      axisCode,
      code: valCode.trim().toUpperCase(),
      nameEn: valEn.trim(),
      nameHi: valHi.trim()
    });
    setValCode('');
    setValEn('');
    setValHi('');
  });

  const toggleLego = useAction(async (moduleId: string, enable: boolean) => {
    await post('/api/v1/platform/lego/toggle', {
      nodeId,
      kind: 'MODULE_SETTING',
      key: moduleId,
      state: enable ? 'ENABLED' : 'DISABLED'
    });
    lego.reload();
  });

  return (
    <div className="stack" data-testid="hierarchy-console">
      <div className="spread">
        <h2>{L('Expandable Administrative Hierarchy & LEGO POD Architecture', 'विस्तारित प्रशासनिक पदानुक्रम एवं LEGO/POD वास्तुकला')}</h2>
        <div className="row">
          <input value={searchQ} onChange={(e) => setSearchQ(e.target.value)} placeholder={L('Search node / code...', 'क्षेत्र खोजें...')} />
          <label className="row small">
            <input type="checkbox" checked={includeInactive} onChange={(e) => setIncludeInactive(e.target.checked)} />
            <span>{L('Include inactive', 'निष्क्रिय दिखाएँ')}</span>
          </label>
        </div>
      </div>

      <ErrorBox error={nodes.error ?? history.error ?? lego.error ?? createNode.error ?? saveEdit.error ?? changeNodeStatus.error ?? addClassVal.error ?? toggleLego.error} onRetry={nodes.reload} />

      {canManage && (
        <div className="card">
          <h3>{L('Add Jurisdiction Entity at Any Level (No Code Changes Required)', 'नया प्रशासनिक क्षेत्र जोड़ें')}</h3>
          <form className="row wrap" onSubmit={(e) => void createNode.run(e)}>
            <Field label={L('Node Code (e.g. C_INDORE)', 'नोड कोड')}><input value={newId} onChange={(e) => setNewId(e.target.value)} placeholder="C_JAIPUR_NEW" required /></Field>
            <Field label={L('Parent Node ID', 'मूल नोड ID')}><input value={newParentId} onChange={(e) => setNewParentId(e.target.value)} required /></Field>
            <Field label={L('Hierarchy Level', 'स्तर')}>
              <select value={newLevel} onChange={(e) => setNewLevel(e.target.value)}>
                {SCOPE_LEVELS.filter((l) => l !== 'NATION').map((l) => (
                  <option key={l} value={l}>{l}</option>
                ))}
              </select>
            </Field>
            <Field label={L('LGD Code (optional)', 'LGD कोड')}><input value={newLgd} onChange={(e) => setNewLgd(e.target.value)} pattern="[0-9]{1,12}" /></Field>
            <Field label={L('Name (EN)', 'नाम (EN)')}><input value={newNameEn} onChange={(e) => setNewNameEn(e.target.value)} required /></Field>
            <Field label={L('Name (HI)', 'नाम (HI)')}><input value={newNameHi} onChange={(e) => setNewNameHi(e.target.value)} required /></Field>
            <Field label={L('Reason', 'कारण')}><input value={newReason} onChange={(e) => setNewReason(e.target.value)} required /></Field>
            <button type="submit" disabled={createNode.busy}>{L('Create Jurisdiction Node', 'क्षेत्र बनाएँ')}</button>
          </form>
        </div>
      )}

      {editId && (
        <div className="card">
          <h3>{L(`Edit Node: ${editId}`, `नोड संपादन: ${editId}`)}</h3>
          <form className="row wrap" onSubmit={(e) => void saveEdit.run(e)}>
            <Field label="Name (EN)"><input value={editNameEn} onChange={(e) => setEditNameEn(e.target.value)} required /></Field>
            <Field label="Name (HI)"><input value={editNameHi} onChange={(e) => setEditNameHi(e.target.value)} required /></Field>
            <button type="submit" disabled={saveEdit.busy}>Save Changes</button>
            <button type="button" className="secondary" onClick={() => setEditId('')}>Cancel</button>
          </form>
        </div>
      )}

      <div className="card">
        <h3>{L('Jurisdiction Tree & Lifecycle Directory', 'पदानुक्रम वृक्ष एवं जीवनचक्र')}</h3>
        <table className="table">
          <thead>
            <tr><th>ID</th><th>Level</th><th>Name</th><th>Path</th><th>Status</th><th /></tr>
          </thead>
          <tbody>
            {(nodes.data?.nodes ?? []).slice(0, 80).map((n) => (
              <tr key={n.id}>
                <td className="mono">{n.id}</td>
                <td><Pill tone="info">{n.level}</Pill></td>
                <td>{locale === 'hi' ? n.nameHi : n.nameEn}</td>
                <td className="mono small muted">{n.path}</td>
                <td><Pill tone={n.active ? 'ok' : n.archivedAt ? 'off' : 'warn'}>{n.active ? 'ACTIVE' : n.archivedAt ? 'ARCHIVED' : 'INACTIVE'}</Pill></td>
                <td className="row">
                  {canManage && (
                    <>
                      <button type="button" className="secondary small" onClick={() => { setEditId(n.id); setEditNameEn(n.nameEn); setEditNameHi(n.nameHi); }}>Edit</button>
                      {n.active ? (
                        <button type="button" className="secondary small" onClick={() => void changeNodeStatus.run(n.id, 'DEACTIVATE')}>Deactivate</button>
                      ) : (
                        <button type="button" className="small" onClick={() => void changeNodeStatus.run(n.id, 'ACTIVATE')}>Activate</button>
                      )}
                      {!n.archivedAt && (
                        <ConfirmButton label="Archive" confirmLabel="Confirm Archive" busy={changeNodeStatus.busy} className="danger small" onConfirm={() => void changeNodeStatus.run(n.id, 'ARCHIVE')} />
                      )}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid-2">
        <div className="card">
          <h3>{L('LEGO Building Blocks & POD Dependency Registry', 'LEGO मॉड्यूल एवं POD निर्भरता')}</h3>
          <table className="table">
            <thead><tr><th>Module</th><th>Depends On</th><th>Action</th></tr></thead>
            <tbody>
              {(lego.data?.blocks ?? []).slice(0, 20).map((b) => (
                <tr key={b.moduleId}>
                  <td><strong>{locale === 'hi' ? b.titleHi : b.titleEn}</strong><div className="mono small muted">{b.moduleId} ({b.category})</div></td>
                  <td className="mono small">{b.dependsOn.join(', ') || 'None'}</td>
                  <td className="row">
                    {canManage && (
                      <>
                        <button type="button" className="small" onClick={() => void toggleLego.run(b.moduleId, true)}>Enable</button>
                        <button type="button" className="secondary small" onClick={() => void toggleLego.run(b.moduleId, false)}>Disable</button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="card">
          <h3>{L('Dynamic Classification Value Editor & Boundary Lineage', 'वर्गीकरण मूल्य एवं ऐतिहासिक अभिलेख')}</h3>
          {canManage && (
            <form className="row wrap mb-xs" onSubmit={(e) => void addClassVal.run(e)}>
              <Field label="Axis">
                <select value={axisCode} onChange={(e) => setAxisCode(e.target.value)}>
                  <option value="serviceMode">serviceMode</option>
                  <option value="facility">facility</option>
                  <option value="settlement">settlement</option>
                </select>
              </Field>
              <Field label="Code"><input value={valCode} onChange={(e) => setValCode(e.target.value)} placeholder="HYBRID_KIOSK" required /></Field>
              <Field label="Label (EN)"><input value={valEn} onChange={(e) => setValEn(e.target.value)} required /></Field>
              <Field label="Label (HI)"><input value={valHi} onChange={(e) => setValHi(e.target.value)} required /></Field>
              <button type="submit" className="small">Add Value</button>
            </form>
          )}
          <ul className="plain small">
            {(history.data?.history ?? []).slice(0, 12).map((h) => (
              <li key={h.id}>
                <Pill tone="info">{h.action}</Pill> <strong>{h.entityKind}:{h.entityId}</strong> — {h.reason}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

// ===========================================================================
// 2. Officer Management, Workload & Vacancy Pipeline Console
// ===========================================================================
export function OfficersConsolePage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { L, locale } = useL();
  const canEdit = Boolean(caps['vault.officers']?.create || caps['vault.records']?.create || caps['registry.vacancies']?.create);

  const [empCode, setEmpCode] = useState('');
  const [desigEn, setDesigEn] = useState('');
  const [desigHi, setDesigHi] = useState('');
  const [deptEn, setDeptEn] = useState('');
  const [deptHi, setDeptHi] = useState('');
  const [cadre, setCadre] = useState('STATE_CIVIL_SERVICE');
  const [empStatus, setEmpStatus] = useState<'ACTIVE' | 'ADDITIONAL_CHARGE' | 'ON_LEAVE' | 'TRANSFERRED'>('ACTIVE');

  // Vacancy creation form
  const [vTitleEn, setVTitleEn] = useState('');
  const [vTitleHi, setVTitleHi] = useState('');
  const [vDesig, setVDesig] = useState('');
  const [vDept, setVDept] = useState('');
  const [vSanctioned, setVSanctioned] = useState('5');
  const [vActual, setVActual] = useState('2');
  const [vCategory, setVCategory] = useState<'DIRECT' | 'PROMOTION' | 'DEPUTATION' | 'CONTRACT' | 'ADDITIONAL_CHARGE'>('DIRECT');

  const officers = useAsync(
    () => get<{ officers: Array<{ oid: string; employeeCode: string; designationEn: string; departmentEn: string; cadre: string; employmentStatus: string; nodeId: string; activeAssignments: number }> }>(`/api/v1/officers?nodeId=${encodeURIComponent(nodeId)}`, locale),
    [nodeId, locale]
  );

  const dash = useAsync(
    () =>
      get<{
        kpis: {
          sanctionedPositions: number;
          filledPositions: number;
          vacantPositions: number;
          advertisedPositions: number;
          totalOfficers: number;
          officersDeployed: number;
          officersOnLeave: number;
          officersAdditionalCharge: number;
          pendingAssignments: { grievances: number; businessCases: number; bnsCrimeReports: number; judiciaryRequests: number };
        };
      }>(`/api/v1/officers/workload-dashboard?nodeId=${encodeURIComponent(nodeId)}`, locale),
    [nodeId, locale]
  );

  const vacancies = useAsync(
    () => get<{ vacancies: Array<{ id: string; titleEn: string; designation: string; departmentName: string; category: string; sanctionedPosts: number; actualVacancies: number; advertisedPosts: number; stage: string }> }>(`/api/v1/registry/vacancies?nodeId=${encodeURIComponent(nodeId)}`, locale),
    [nodeId, locale]
  );

  const addOfficer = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/officers', {
      employeeCode: empCode.trim(),
      cadre,
      designationEn: desigEn.trim(),
      designationHi: desigHi.trim() || desigEn.trim(),
      departmentEn: deptEn.trim(),
      departmentHi: deptHi.trim() || deptEn.trim(),
      nodeId,
      employmentStatus: empStatus
    });
    setEmpCode('');
    setDesigEn('');
    setDesigHi('');
    setDeptEn('');
    setDeptHi('');
    officers.reload();
    dash.reload();
  });

  const addVacancy = useAction(async (e: FormEvent) => {
    e.preventDefault();
    const sanc = Math.max(1, Number(vSanctioned) || 1);
    const act = Math.max(0, Number(vActual) || 0);
    await post('/api/v1/registry/vacancies', {
      nodeId,
      titleEn: vTitleEn.trim(),
      titleHi: vTitleHi.trim() || vTitleEn.trim(),
      designation: vDesig.trim(),
      departmentName: vDept.trim(),
      category: vCategory,
      sanctionedPosts: sanc,
      actualVacancies: act,
      advertisedPosts: Math.min(sanc, act)
    });
    setVTitleEn('');
    setVTitleHi('');
    setVDesig('');
    setVDept('');
    vacancies.reload();
    dash.reload();
  });

  const advanceVacancy = useAction(async (id: string, stage: string) => {
    await patch(`/api/v1/registry/vacancies/${encodeURIComponent(id)}/stage`, { stage, note: `Pipeline stage advanced to ${stage}` });
    vacancies.reload();
    dash.reload();
  });

  const d = dash.data?.kpis;

  return (
    <div className="stack" data-testid="officers-console">
      <h2>{L('Officer Lifecycle, Multi-Queue Workload & Recruitment Vacancies', 'अधिकारी प्रबंधन, कार्यभार एवं भर्ती रिक्ति पाइपलाइन')}</h2>
      <ErrorBox error={officers.error ?? dash.error ?? vacancies.error ?? addOfficer.error ?? addVacancy.error ?? advanceVacancy.error} />

      <div className="grid-4">
        <div className="stat-card"><span>{L('Sanctioned Posts', 'स्वीकृत पद')}</span><strong>{d?.sanctionedPositions ?? 0}</strong></div>
        <div className="stat-card accent-ok"><span>{L('Filled Positions', 'भरे हुए पद')}</span><strong>{d?.filledPositions ?? 0}</strong></div>
        <div className="stat-card accent-warn"><span>{L('Vacant Positions', 'रिक्त पद')}</span><strong>{d?.vacantPositions ?? 0}</strong></div>
        <div className="stat-card accent-indigo"><span>{L('Deployed / Addl Charge', 'तैनात / अतिरिक्त प्रभार')}</span><strong>{d?.officersDeployed ?? 0} / {d?.officersAdditionalCharge ?? 0}</strong></div>
        <div className="stat-card accent-indigo"><span>{L('Civic Intake Queue', 'नागरिक कतार')}</span><strong>{d?.pendingAssignments.grievances ?? 0}</strong></div>
        <div className="stat-card accent-indigo"><span>{L('Business/MSME Queue', 'व्यापार कतार')}</span><strong>{d?.pendingAssignments.businessCases ?? 0}</strong></div>
        <div className="stat-card accent-off"><span>{L('BNS Crime Alerts', 'अपराध जांच')}</span><strong>{d?.pendingAssignments.bnsCrimeReports ?? 0}</strong></div>
        <div className="stat-card"><span>{L('Judiciary & Advertised', 'न्यायालय / विज्ञापित')}</span><strong>{d?.pendingAssignments.judiciaryRequests ?? 0} / {d?.advertisedPositions ?? 0}</strong></div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h3>{L('Officer Lifecycle Directory', 'अधिकारी जीवनचक्र निर्देशिका')}</h3>
          <table className="table mb-xs">
            <thead><tr><th>Emp Code</th><th>Designation & Dept</th><th>Cadre</th><th>Status</th></tr></thead>
            <tbody>
              {(officers.data?.officers ?? []).slice(0, 30).map((o) => (
                <tr key={o.oid}>
                  <td className="mono">{o.employeeCode}</td>
                  <td><strong>{o.designationEn}</strong><div className="small muted">{o.departmentEn} ({o.nodeId})</div></td>
                  <td className="small">{o.cadre}</td>
                  <td><Pill tone={o.employmentStatus === 'ACTIVE' ? 'ok' : 'warn'}>{o.employmentStatus}</Pill></td>
                </tr>
              ))}
            </tbody>
          </table>
          {canEdit && (
            <form className="row wrap" onSubmit={(e) => void addOfficer.run(e)}>
              <Field label="Employee ID"><input value={empCode} onChange={(e) => setEmpCode(e.target.value)} placeholder="IAS-UP-2026-01" required /></Field>
              <Field label="Cadre"><input value={cadre} onChange={(e) => setCadre(e.target.value)} required /></Field>
              <Field label="Designation (EN)"><input value={desigEn} onChange={(e) => setDesigEn(e.target.value)} required /></Field>
              <Field label="Designation (HI)"><input value={desigHi} onChange={(e) => setDesigHi(e.target.value)} /></Field>
              <Field label="Department (EN)"><input value={deptEn} onChange={(e) => setDeptEn(e.target.value)} required /></Field>
              <Field label="Status">
                <select value={empStatus} onChange={(e) => setEmpStatus(e.target.value as typeof empStatus)}>
                  <option value="ACTIVE">ACTIVE</option>
                  <option value="ADDITIONAL_CHARGE">ADDITIONAL_CHARGE</option>
                  <option value="ON_LEAVE">ON_LEAVE</option>
                  <option value="TRANSFERRED">TRANSFERRED</option>
                </select>
              </Field>
              <button type="submit" disabled={addOfficer.busy}>{L('Register Officer', 'अधिकारी जोड़ें')}</button>
            </form>
          )}
        </div>

        <div className="card">
          <h3>{L('Sanctioned vs Actual Recruitment Vacancy Pipeline', 'भर्ती एवं रिक्ति पाइपलाइन')}</h3>
          <table className="table mb-xs">
            <thead><tr><th>Position</th><th>Category</th><th>Sanct / Vac</th><th>Stage</th><th /></tr></thead>
            <tbody>
              {(vacancies.data?.vacancies ?? []).map((v) => (
                <tr key={v.id}>
                  <td><strong>{v.designation}</strong><div className="small muted">{v.departmentName}</div></td>
                  <td>{v.category}</td>
                  <td>{v.sanctionedPosts} / <strong>{v.actualVacancies}</strong></td>
                  <td><Pill tone={v.stage === 'FILLED' ? 'ok' : v.stage === 'CANCELLED' ? 'off' : 'info'}>{v.stage}</Pill></td>
                  <td>
                    {canEdit && v.stage !== 'FILLED' && v.stage !== 'CANCELLED' && (
                      <button type="button" className="secondary small" onClick={() => void advanceVacancy.run(v.id, v.stage === 'ANNOUNCED' ? 'EXAMINATION' : v.stage === 'EXAMINATION' ? 'SELECTION' : 'FILLED')}>
                        Advance Stage
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {canEdit && (
            <form className="row wrap" onSubmit={(e) => void addVacancy.run(e)}>
              <Field label="Notification Title"><input value={vTitleEn} onChange={(e) => setVTitleEn(e.target.value)} required /></Field>
              <Field label="Designation"><input value={vDesig} onChange={(e) => setVDesig(e.target.value)} required /></Field>
              <Field label="Department"><input value={vDept} onChange={(e) => setVDept(e.target.value)} required /></Field>
              <Field label="Mode">
                <select value={vCategory} onChange={(e) => setVCategory(e.target.value as typeof vCategory)}>
                  <option value="DIRECT">DIRECT</option>
                  <option value="PROMOTION">PROMOTION</option>
                  <option value="DEPUTATION">DEPUTATION</option>
                  <option value="CONTRACT">CONTRACT</option>
                  <option value="ADDITIONAL_CHARGE">ADDITIONAL_CHARGE</option>
                </select>
              </Field>
              <Field label="Sanctioned"><input type="number" value={vSanctioned} onChange={(e) => setVSanctioned(e.target.value)} /></Field>
              <Field label="Vacant"><input type="number" value={vActual} onChange={(e) => setVActual(e.target.value)} /></Field>
              <button type="submit" disabled={addVacancy.busy}>{L('Publish Vacancy', 'रिक्ति जारी करें')}</button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

// ===========================================================================
// 3. Access Governance, ABAC & JIT Break-Glass Console
// ===========================================================================
export function AccessGovernancePage({ nodeId, myUserId }: { nodeId: string; myUserId: string }) {
  const { L, locale } = useL();
  const [reqRole, setReqRole] = useState('AUDITOR');
  const [duration, setDuration] = useState('120');
  const [reason, setReason] = useState('');
  const [justif, setJustif] = useState('');
  const [breakGlass, setBreakGlass] = useState(true);

  // ABAC attribute updater
  const [attrUserId, setAttrUserId] = useState(myUserId);
  const [deptCodes, setDeptCodes] = useState('REVENUE,WORKS');
  const [maxClass, setMaxClass] = useState<'PUBLIC' | 'INTERNAL' | 'RESTRICTED' | 'CONFIDENTIAL'>('RESTRICTED');

  const jits = useAsync(
    () => get<{ requests: Array<{ id: string; requesterId: string; requesterName: string; requestedRole: string; nodeId: string; durationMinutes: number; reason: string; isBreakGlass: boolean; status: string; expiresAt: string | null }> }>(`/api/v1/iam/jit-requests?nodeId=${encodeURIComponent(nodeId)}`, locale),
    [nodeId, locale]
  );

  const register = useAsync(
    () => get<{ records: Array<{ id: string; eventKind: string; permissionsSummary: string; justification: string; approverDesignation: string | null; approvalStatus: string; nodeId: string; effectiveAt: string | null }> }>(`/api/v1/iam/approval-register?nodeId=${encodeURIComponent(nodeId)}`, locale),
    [nodeId, locale]
  );

  const submitJit = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/iam/jit-requests', {
      requestedRole: reqRole,
      nodeId,
      durationMinutes: Math.max(15, Math.min(1440, Number(duration) || 120)),
      reason: reason.trim(),
      justification: justif.trim(),
      isBreakGlass: breakGlass
    });
    setReason('');
    setJustif('');
    jits.reload();
    register.reload();
  });

  const decideJit = useAction(async (id: string, approve: boolean) => {
    await post(`/api/v1/iam/jit-requests/${encodeURIComponent(id)}/decide`, { approve, approverDesignation: 'Chief Vigilance / Super Admin' });
    jits.reload();
    register.reload();
  });

  const revokeJit = useAction(async (id: string) => {
    await post(`/api/v1/iam/jit-requests/${encodeURIComponent(id)}/revoke`, { reason: 'Emergency access window closed early' });
    jits.reload();
    register.reload();
  });

  const reviewJit = useAction(async (id: string) => {
    await post(`/api/v1/iam/jit-requests/${encodeURIComponent(id)}/post-review`, { reviewNote: 'Post-incident audit logs verified clean; scope aligned with ticket.' });
    jits.reload();
    register.reload();
  });

  const updateAbac = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await put(`/api/v1/iam/attributes/${encodeURIComponent(attrUserId)}`, {
      departmentCodes: deptCodes.split(',').map((s) => s.trim()).filter(Boolean),
      maxClassification: maxClass
    });
  });

  return (
    <div className="stack" data-testid="access-governance">
      <h2>{L('RBAC/ABAC Policy, JIT Break-Glass Access & Approval Register', 'अभिगम नियंत्रण, ABAC, JIT आपात पहुँच एवं अनुमोदन पंजिका')}</h2>
      <ErrorBox error={jits.error ?? register.error ?? submitJit.error ?? decideJit.error ?? revokeJit.error ?? reviewJit.error ?? updateAbac.error} />

      <div className="grid-2">
        <div className="card">
          <h3>{L('Request Break-Glass / JIT Temporary Elevation', 'आपातकालीन JIT अस्थायी अधिकार अनुरोध')}</h3>
          <form className="stack" onSubmit={(e) => void submitJit.run(e)}>
            <div className="row wrap">
              <Field label="Target Role">
                <select value={reqRole} onChange={(e) => setReqRole(e.target.value)}>
                  <option value="AUDITOR">AUDITOR</option>
                  <option value="SUPERVISOR">SUPERVISOR</option>
                  <option value="GOVERNOR">GOVERNOR</option>
                  <option value="STATE_NODAL">STATE_NODAL</option>
                </select>
              </Field>
              <Field label="Duration (minutes)">
                <input type="number" min={15} max={1440} value={duration} onChange={(e) => setDuration(e.target.value)} />
              </Field>
              <label className="row small">
                <input type="checkbox" checked={breakGlass} onChange={(e) => setBreakGlass(e.target.checked)} />
                <span>Break-Glass Emergency Mode</span>
              </label>
            </div>
            <Field label="Incident / Ticket Reason"><input value={reason} onChange={(e) => setReason(e.target.value)} minLength={5} required /></Field>
            <Field label="Detailed Justification"><textarea rows={2} value={justif} onChange={(e) => setJustif(e.target.value)} minLength={10} required /></Field>
            <button type="submit" disabled={submitJit.busy}>{L('Submit JIT Request (SoD Enforced)', 'JIT अनुरोध दर्ज करें')}</button>
          </form>
        </div>

        <div className="card">
          <h3>{L('ABAC User Attribute Bindings', 'ABAC उपयोगकर्ता विशेषता सेटिंग')}</h3>
          <form className="stack" onSubmit={(e) => void updateAbac.run(e)}>
            <Field label="Target User UUID"><input value={attrUserId} onChange={(e) => setAttrUserId(e.target.value)} required /></Field>
            <Field label="Department Codes (comma-separated)"><input value={deptCodes} onChange={(e) => setDeptCodes(e.target.value)} /></Field>
            <Field label="Max Data Classification">
              <select value={maxClass} onChange={(e) => setMaxClass(e.target.value as typeof maxClass)}>
                <option value="PUBLIC">PUBLIC</option>
                <option value="INTERNAL">INTERNAL</option>
                <option value="RESTRICTED">RESTRICTED</option>
                <option value="CONFIDENTIAL">CONFIDENTIAL</option>
              </select>
            </Field>
            <button type="submit" disabled={updateAbac.busy}>{L('Update ABAC Profile', 'ABAC प्रोफ़ाइल अपडेट करें')}</button>
          </form>
        </div>
      </div>

      <div className="card">
        <h3>{L('JIT Requests Queue (Separation-of-Duties Enforced)', 'सक्रिय व लंबित JIT अनुरोध')}</h3>
        <table className="table">
          <thead><tr><th>Requester</th><th>Role</th><th>Reason</th><th>Status</th><th /></tr></thead>
          <tbody>
            {(jits.data?.requests ?? []).map((j) => (
              <tr key={j.id}>
                <td><strong>{j.requesterName}</strong><div className="small muted">{j.durationMinutes} min</div></td>
                <td className="mono">{j.requestedRole} {j.isBreakGlass && <Pill tone="off">BREAK-GLASS</Pill>}</td>
                <td className="small">{j.reason}</td>
                <td><Pill tone={j.status === 'ACTIVE' || j.status === 'APPROVED' ? 'ok' : j.status === 'PENDING' ? 'warn' : 'info'}>{j.status}</Pill></td>
                <td className="row">
                  {j.status === 'PENDING' && j.requesterId !== myUserId && (
                    <>
                      <button type="button" className="small" onClick={() => void decideJit.run(j.id, true)}>Approve</button>
                      <button type="button" className="danger small" onClick={() => void decideJit.run(j.id, false)}>Reject</button>
                    </>
                  )}
                  {(j.status === 'ACTIVE' || j.status === 'APPROVED') && (
                    <button type="button" className="danger small" onClick={() => void revokeJit.run(j.id)}>Revoke Now</button>
                  )}
                  {(j.status === 'EXPIRED' || j.status === 'REVOKED') && j.requesterId !== myUserId && (
                    <button type="button" className="secondary small" onClick={() => void reviewJit.run(j.id)}>Complete Post-Review</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card">
        <h3>{L('Unified Access Approval Register (Who · What · Why · Approved By · Expiry)', 'एकीकृत पहुँच अनुमोदन पंजिका')}</h3>
        <table className="table">
          <thead><tr><th>Event</th><th>Permissions</th><th>Justification</th><th>Approved By</th><th>Status</th></tr></thead>
          <tbody>
            {(register.data?.records ?? []).slice(0, 30).map((r) => (
              <tr key={r.id}>
                <td className="mono small">{r.eventKind}</td>
                <td className="mono small">{r.permissionsSummary}</td>
                <td className="small">{r.justification}</td>
                <td className="small">{r.approverDesignation ?? '—'}</td>
                <td><Pill tone={r.approvalStatus === 'ACTIVE' || r.approvalStatus === 'APPROVED' ? 'ok' : 'info'}>{r.approvalStatus}</Pill></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ===========================================================================
// 4. Five Centralised Engines + AI Architecture Discovery & DFD Studio
// ===========================================================================
export function EnginesAndArchPage({ nodeId }: { nodeId: string }) {
  const { L, locale } = useL();
  const [subTab, setSubTab] = useState<'mdm' | 'workflow' | 'notify' | 'forms' | 'arch'>('arch');

  // MDM state
  const [mdmDomain, setMdmDomain] = useState<'DEPARTMENT' | 'SERVICE' | 'DESIGNATION' | 'JURISDICTION'>('DEPARTMENT');
  const [mdmKey, setMdmKey] = useState('');
  const [mdmEn, setMdmEn] = useState('');
  const [mdmHi, setMdmHi] = useState('');
  const mdm = useAsync(() => get<{ records: Array<{ id: string; domain: string; canonicalKey: string; nameEn: string; status: string }> }>(`/api/v1/platform/mdm?nodeId=${encodeURIComponent(nodeId)}`, locale), [nodeId, locale]);

  // Workflow state
  const [wfCode, setWfCode] = useState('WF_GRIEVANCE_SLA');
  const [wfEn, setWfEn] = useState('Standard Department Resolution Flow');
  const wfs = useAsync(() => get<{ workflows: Array<{ id: string; code: string; version: number; nameEn: string; status: string; validationOk: boolean }> }>(`/api/v1/platform/workflows?nodeId=${encodeURIComponent(nodeId)}`, locale), [nodeId, locale]);

  // Notify multi-channel state
  const [tplCode, setTplCode] = useState('GRIEV_RESOLVED_INAPP');
  const [tplCh, setTplCh] = useState<'IN_APP' | 'SMS' | 'EMAIL' | 'PUSH' | 'WEBHOOK'>('IN_APP');
  const [tplBody, setTplBody] = useState('Case {{ref}} has been resolved.');
  const tpls = useAsync(() => get<{ templates: Array<{ code: string; channel: string; locale: string; body: string; approved: boolean }> }>('/api/v1/notify/templates', locale), [locale]);
  const nAnalytics = useAsync(() => get<{ outbox: Array<{ status: string; n: string }>; inApp: Array<{ category: string; total: string; unread: string }> }>(`/api/v1/notify/analytics?nodeId=${encodeURIComponent(nodeId)}`, locale), [nodeId, locale]);

  // Forms state
  const [frmCode, setFrmCode] = useState('FORM_WORKS_AUDIT');
  const [frmEn, setFrmEn] = useState('Field Ground Verification Checklist');
  const frms = useAsync(() => get<{ forms: Array<{ id: string; code: string; version: number; nameEn: string; podTier: string; status: string }> }>(`/api/v1/platform/forms?nodeId=${encodeURIComponent(nodeId)}`, locale), [nodeId, locale]);

  // AI Architecture & DFD state
  const [planTitle, setPlanTitle] = useState('Integrate Ward Solar IoT Telemetry');
  const [planReq, setPlanReq] = useState('Capture solar streetlight metrics into telemetry table, add workflow trigger and dashboard KPI with full audit logging.');
  const archLatest = useAsync(() => get<{ snapshot: { id: string; totalTables: number; totalModules: number; driftCount: number; summaryMarkdown: string; driftFindings: Array<{ severity: string; issue: string }> } | null }>('/api/v1/ai/architecture/latest', locale), [locale]);
  const dfds = useAsync(() => get<{ diagrams: Array<{ id: string; code: string; titleEn: string; nodes: Array<{ id: string; label: string; kind: string; x: number; y: number }>; edges: Array<{ source: string; destination: string; dataExchanged: string; classification: string }> }> }>('/api/v1/ai/architecture/diagrams', locale), [locale]);
  const plans = useAsync(() => get<{ plans: Array<{ id: string; title: string; status: string; complexityScore: number; impactedComponents: unknown[] }> }>('/api/v1/ai/architecture/plans', locale), [locale]);

  const addMdm = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/platform/mdm', { domain: mdmDomain, canonicalKey: mdmKey.trim(), nameEn: mdmEn.trim(), nameHi: mdmHi.trim() || mdmEn.trim(), ownerNodeId: nodeId });
    setMdmKey(''); setMdmEn(''); setMdmHi(''); mdm.reload();
  });

  const addWf = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/platform/workflows', {
      code: wfCode.trim().toUpperCase(), nameEn: wfEn.trim(), nameHi: wfEn.trim(), moduleId: 'case', nodeId,
      nodes: [{ id: 's', label: 'Intake Submitted', kind: 'START' }, { id: 'a', label: 'Officer Scrutiny', kind: 'APPROVAL', role: 'OFFICER' }, { id: 'e', label: 'Resolved', kind: 'END' }],
      edges: [{ from: 's', to: 'a' }, { from: 'a', to: 'e' }]
    });
    wfs.reload();
  });

  const activateWf = useAction(async (id: string) => { await post(`/api/v1/platform/workflows/${encodeURIComponent(id)}/activate`, {}); wfs.reload(); });

  const addTpl = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/notify/templates', { code: tplCode.trim().toUpperCase(), locale: 'en', channel: tplCh, body: tplBody.trim(), approved: true });
    tpls.reload();
  });

  const addForm = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/platform/forms', {
      code: frmCode.trim().toUpperCase(), nameEn: frmEn.trim(), nameHi: frmEn.trim(), moduleId: 'works', nodeId, podTier: 'CITY',
      fields: [
        { key: 'gpsLat', labelEn: 'GPS Latitude', labelHi: 'अक्षांश', type: 'NUMBER', required: true },
        { key: 'siteObservation', labelEn: 'Site Condition', labelHi: 'स्थल स्थिति', type: 'TEXT', required: true }
      ]
    });
    frms.reload();
  });

  const runScan = useAction(async () => { await post('/api/v1/ai/architecture/scan', {}); archLatest.reload(); dfds.reload(); });
  const runPlan = useAction(async (e: FormEvent) => { e.preventDefault(); await post('/api/v1/ai/architecture/analyze-plan', { title: planTitle.trim(), requirementText: planReq.trim() }); plans.reload(); });
  const gatePlan = useAction(async (id: string, stage: 'TECHNICAL' | 'BUSINESS' | 'SECURITY' | 'DEPLOY') => { await post(`/api/v1/ai/architecture/plans/${encodeURIComponent(id)}/approve`, { stage }); plans.reload(); });

  const activeDfd = dfds.data?.diagrams[0];

  return (
    <div className="stack" data-testid="engines-arch-console">
      <h2>{L('Centralised Enterprise Engines & AI Architecture Discovery', 'पाँच केंद्रीय इंजन एवं AI वास्तुकला खोज स्टूडियो')}</h2>
      <div className="tabs">
        <button type="button" className={subTab === 'arch' ? 'active' : ''} onClick={() => setSubTab('arch')}>5. AI Architecture & DFD</button>
        <button type="button" className={subTab === 'mdm' ? 'active' : ''} onClick={() => setSubTab('mdm')}>1. Master Data (MDM)</button>
        <button type="button" className={subTab === 'workflow' ? 'active' : ''} onClick={() => setSubTab('workflow')}>2. Visual Workflow Engine</button>
        <button type="button" className={subTab === 'notify' ? 'active' : ''} onClick={() => setSubTab('notify')}>3. Multi-Channel Notify</button>
        <button type="button" className={subTab === 'forms' ? 'active' : ''} onClick={() => setSubTab('forms')}>4. Form Builder</button>
      </div>

      <ErrorBox error={mdm.error ?? wfs.error ?? tpls.error ?? frms.error ?? archLatest.error ?? dfds.error ?? plans.error ?? runScan.error ?? runPlan.error} />

      {subTab === 'arch' && (
        <div className="stack">
          <div className="card">
            <div className="spread mb-xs">
              <h3>{L('Live System Scanner & Drift Detection', 'लाइव सिस्टम स्कैनर एवं ड्रिफ्ट पहचान')}</h3>
              <button type="button" onClick={() => void runScan.run()} disabled={runScan.busy}>{L('Run Live Architecture Scan', 'लाइव स्कैन चलाएँ')}</button>
            </div>
            {archLatest.data?.snapshot ? (
              <div className="grid-4 mb-xs">
                <div className="stat-card"><span>Modules Discovered</span><strong>{archLatest.data.snapshot.totalModules}</strong></div>
                <div className="stat-card accent-indigo"><span>PostgreSQL Tables</span><strong>{archLatest.data.snapshot.totalTables}</strong></div>
                <div className="stat-card accent-warn"><span>Architecture Drifts</span><strong>{archLatest.data.snapshot.driftCount}</strong></div>
                <div className="stat-card accent-ok"><span>DFD Graphs Stored</span><strong>{dfds.data?.diagrams.length ?? 0}</strong></div>
              </div>
            ) : <p className="muted small">Click "Run Live Architecture Scan" to inspect live schema & module manifests.</p>}
            {activeDfd && (
              <div>
                <h4>{activeDfd.titleEn} ({activeDfd.code})</h4>
                <svg viewBox="0 0 920 340" className="dfd-svg" role="img" aria-label="Interactive Data Flow Diagram">
                  {activeDfd.edges.map((ed, i) => {
                    const src = activeDfd.nodes.find((n) => n.id === ed.source);
                    const dst = activeDfd.nodes.find((n) => n.id === ed.destination);
                    if (!src || !dst) return null;
                    return (
                      <g key={i}>
                        <line x1={src.x + 70} y1={src.y + 22} x2={dst.x + 70} y2={dst.y + 22} className="dfd-edge" />
                        <text x={(src.x + dst.x) / 2 + 50} y={(src.y + dst.y) / 2 + 16} className="chart-axis-text">{ed.dataExchanged}</text>
                      </g>
                    );
                  })}
                  {activeDfd.nodes.map((nd) => (
                    <g key={nd.id}>
                      <rect x={nd.x} y={nd.y} width="140" height="44" rx="8" className="dfd-node" />
                      <text x={nd.x + 70} y={nd.y + 20} textAnchor="middle" className="chart-value-text">{nd.label.slice(0, 18)}</text>
                      <text x={nd.x + 70} y={nd.y + 34} textAnchor="middle" className="chart-axis-text">{nd.kind}</text>
                    </g>
                  ))}
                </svg>
              </div>
            )}
          </div>

          <div className="card">
            <h3>{L('AI Impact Analysis & Multi-Stage Human Approval Gate', 'AI प्रभाव विश्लेषण एवं मानव अनुमोदन गेट')}</h3>
            <form className="stack mb-xs" onSubmit={(e) => void runPlan.run(e)}>
              <Field label="Change Title"><input value={planTitle} onChange={(e) => setPlanTitle(e.target.value)} required /></Field>
              <Field label="Proposed Requirement"><textarea rows={2} value={planReq} onChange={(e) => setPlanReq(e.target.value)} required minLength={10} /></Field>
              <button type="submit" disabled={runPlan.busy}>Analyze Impact & Draft Change Plan</button>
            </form>
            <table className="table">
              <thead><tr><th>Plan</th><th>Impacted Components</th><th>Status</th><th /></tr></thead>
              <tbody>
                {(plans.data?.plans ?? []).map((pl) => (
                  <tr key={pl.id}>
                    <td><strong>{pl.title}</strong></td>
                    <td>{pl.impactedComponents.length} components</td>
                    <td><Pill tone={pl.status === 'DEPLOYED' ? 'ok' : 'info'}>{pl.status}</Pill></td>
                    <td className="row">
                      {pl.status === 'DRAFT' && <button type="button" className="small" onClick={() => void gatePlan.run(pl.id, 'TECHNICAL')}>Tech Approve</button>}
                      {pl.status === 'TECH_APPROVED' && <button type="button" className="small" onClick={() => void gatePlan.run(pl.id, 'BUSINESS')}>Biz Approve</button>}
                      {pl.status === 'BUSINESS_APPROVED' && <button type="button" className="small" onClick={() => void gatePlan.run(pl.id, 'SECURITY')}>Sec Approve</button>}
                      {pl.status === 'SECURITY_APPROVED' && <button type="button" className="small" onClick={() => void gatePlan.run(pl.id, 'DEPLOY')}>Deploy</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'mdm' && (
        <div className="card">
          <h3>{L('Master Data Management (Golden Canonical Registry)', 'मास्टर डेटा प्रबंधन')}</h3>
          <form className="row wrap mb-xs" onSubmit={(e) => void addMdm.run(e)}>
            <Field label="Domain">
              <select value={mdmDomain} onChange={(e) => setMdmDomain(e.target.value as typeof mdmDomain)}>
                <option value="DEPARTMENT">DEPARTMENT</option>
                <option value="SERVICE">SERVICE</option>
                <option value="DESIGNATION">DESIGNATION</option>
                <option value="JURISDICTION">JURISDICTION</option>
              </select>
            </Field>
            <Field label="Canonical Key"><input value={mdmKey} onChange={(e) => setMdmKey(e.target.value)} placeholder="DEPT_REV_TAX" required /></Field>
            <Field label="Name (EN)"><input value={mdmEn} onChange={(e) => setMdmEn(e.target.value)} required /></Field>
            <Field label="Name (HI)"><input value={mdmHi} onChange={(e) => setMdmHi(e.target.value)} /></Field>
            <button type="submit" disabled={addMdm.busy}>Register Golden Record</button>
          </form>
          <table className="table">
            <thead><tr><th>Domain</th><th>Canonical Key</th><th>Name</th><th>Status</th></tr></thead>
            <tbody>
              {(mdm.data?.records ?? []).map((r) => (
                <tr key={r.id}><td><Pill tone="info">{r.domain}</Pill></td><td className="mono">{r.canonicalKey}</td><td>{r.nameEn}</td><td>{r.status}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {subTab === 'workflow' && (
        <div className="card">
          <h3>{L('Central Visual Workflow Engine (Cycle-Validated DAGs)', 'केंद्रीय वर्कफ़्लो इंजन')}</h3>
          <form className="row wrap mb-xs" onSubmit={(e) => void addWf.run(e)}>
            <Field label="Workflow Code"><input value={wfCode} onChange={(e) => setWfCode(e.target.value)} required /></Field>
            <Field label="Workflow Title"><input value={wfEn} onChange={(e) => setWfEn(e.target.value)} required /></Field>
            <button type="submit" disabled={addWf.busy}>Create Validated DAG Flow</button>
          </form>
          <table className="table">
            <thead><tr><th>Code</th><th>Version</th><th>Title</th><th>DAG Valid</th><th>Status</th><th /></tr></thead>
            <tbody>
              {(wfs.data?.workflows ?? []).map((w) => (
                <tr key={w.id}>
                  <td className="mono">{w.code}</td><td>v{w.version}</td><td>{w.nameEn}</td>
                  <td><Pill tone={w.validationOk ? 'ok' : 'off'}>{w.validationOk ? 'VALID DAG' : 'INVALID'}</Pill></td>
                  <td><Pill tone={w.status === 'ACTIVE' ? 'ok' : 'warn'}>{w.status}</Pill></td>
                  <td>{w.status === 'DRAFT' && w.validationOk && <button type="button" className="small" onClick={() => void activateWf.run(w.id)}>Activate</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {subTab === 'notify' && (
        <div className="card">
          <h3>{L('Multi-Channel Notification Engine (IN_APP / SMS / EMAIL / PUSH / WEBHOOK)', 'बहु-चैनल अधिसूचना इंजन')}</h3>
          {nAnalytics.data && (
            <div className="row wrap mb-xs">
              {nAnalytics.data.outbox.map((o) => <Pill key={o.status} tone="info">SMS Outbox {o.status}: {o.n}</Pill>)}
              {nAnalytics.data.inApp.map((i) => <Pill key={i.category} tone="ok">In-App {i.category}: {i.total} ({i.unread} unread)</Pill>)}
            </div>
          )}
          <form className="row wrap mb-xs" onSubmit={(e) => void addTpl.run(e)}>
            <Field label="Template Code"><input value={tplCode} onChange={(e) => setTplCode(e.target.value)} required /></Field>
            <Field label="Channel">
              <select value={tplCh} onChange={(e) => setTplCh(e.target.value as typeof tplCh)}>
                <option value="IN_APP">IN_APP</option><option value="SMS">SMS</option><option value="EMAIL">EMAIL</option><option value="PUSH">PUSH</option><option value="WEBHOOK">WEBHOOK</option>
              </select>
            </Field>
            <Field label="Template Body"><input value={tplBody} onChange={(e) => setTplBody(e.target.value)} required /></Field>
            <button type="submit" disabled={addTpl.busy}>Save Template</button>
          </form>
          <table className="table">
            <thead><tr><th>Code</th><th>Channel</th><th>Body</th><th>Approved</th></tr></thead>
            <tbody>
              {(tpls.data?.templates ?? []).map((t) => (
                <tr key={t.code + t.channel + t.locale}><td className="mono">{t.code}</td><td><Pill tone="info">{t.channel}</Pill></td><td className="small">{t.body}</td><td>{t.approved ? 'YES' : 'NO'}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {subTab === 'forms' && (
        <div className="card">
          <h3>{L('Configurable Dynamic Form Builder (Versioned & POD-Aware)', 'डायनामिक फ़ॉर्म बिल्डर')}</h3>
          <form className="row wrap mb-xs" onSubmit={(e) => void addForm.run(e)}>
            <Field label="Form Code"><input value={frmCode} onChange={(e) => setFrmCode(e.target.value)} required /></Field>
            <Field label="Form Title"><input value={frmEn} onChange={(e) => setFrmEn(e.target.value)} required /></Field>
            <button type="submit" disabled={addForm.busy}>Publish Versioned Form</button>
          </form>
          <table className="table">
            <thead><tr><th>Code</th><th>Ver</th><th>Name</th><th>POD Tier</th><th>Status</th></tr></thead>
            <tbody>
              {(frms.data?.forms ?? []).map((f) => (
                <tr key={f.id}><td className="mono">{f.code}</td><td>v{f.version}</td><td>{f.nameEn}</td><td><Pill tone="info">{f.podTier}</Pill></td><td><Pill tone="ok">{f.status}</Pill></td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
