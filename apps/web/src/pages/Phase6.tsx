/**
 * Console screens for Phase 6 (National & State Federation, Privacy-Preserving
 * Aggregation, Data Mover DLQ, Civic Bridge, Workload & Policy Simulator):
 *
 *   FederationPage  k=20 + Laplace agg batches/cells, hub roster & dashboards,
 *                   vertical entity tracking, logged drilldowns, transparency checkpoints,
 *                   and dual-control Data Mover dead-letter replay
 *   BridgePage      official external channels, consent-bound submission packs,
 *                   external reference/reply tracking & public unanswered ledger (F109/F111)
 *   WorkloadPage    supervisor officer caseloads, vacant posts & overload alerts (F122/F123)
 *   SimulatorPage   standalone policy impact simulator, custom roles, pod roots,
 *                   and DPDP DPO retention schedule dashboard & sweep (F71/F72/F138)
 */
import { useState, type FormEvent, type ReactNode } from 'react';
import { get, patch, post } from '../api';
import { ConfirmButton, ErrorBox, Field, Pill, useAction, useAsync } from '../components';
import { useT } from '../i18n';
import type { Capabilities } from '../types';
import { HubPodEnterprisePanel } from './Phase2Panels';

function useL() {
  const { locale } = useT();
  return { locale, L: (en: string, hi: string) => (locale === 'hi' ? hi : en) };
}

const dt = (s: string | null | undefined, locale: string) =>
  s ? new Date(s).toLocaleString(locale === 'hi' ? 'hi-IN' : 'en-IN', { timeZone: 'Asia/Kolkata' }) : '—';

const Card = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="card">
    <h3>{title}</h3>
    {children}
  </div>
);

// ===========================================================================
// Federation: Aggregator + Hub + Data Mover DLQ
// ===========================================================================
export function FederationPage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { L, locale } = useL();
  const canAggView = Boolean(caps['agg.metrics']?.view);
  const canAggCreate = Boolean(caps['agg.metrics']?.create);
  const canHubIngest = Boolean(caps['hub.ingest']?.view);
  const canHubDash = Boolean(caps['hub.dashboards']?.view);
  const canDrillCreate = Boolean(caps['hub.drilldown']?.create);
  const canDrillView = Boolean(caps['hub.drilldown']?.view);
  const canDlqView = Boolean(caps['mover.dead_letters']?.view);
  const canDlqApprove = Boolean(caps['mover.dead_letters']?.approve);
  const canCollectPods = Boolean(caps['hub.dashboards']?.create);
  const canRegisterPod = Boolean(caps['hub.ingest']?.create);

  const [periodKind, setPeriodKind] = useState<'15M' | 'DAILY'>('DAILY');
  const [hubLevel, setHubLevel] = useState<'DISTRICT' | 'STATE' | 'NATION'>('STATE');
  const [entityCode, setEntityCode] = useState('');
  const [drillReasonCode, setDrillReasonCode] = useState('ROUTINE_REVIEW');
  const [drillNote, setDrillNote] = useState('');
  const [dlqMsg, setDlqMsg] = useState<string | null>(null);
  const [collectedData, setCollectedData] = useState<{
    id: string;
    collectorPodId: string;
    governanceLevel: string;
    podsPolled: number;
    totals: Record<string, number>;
    pods: {
      podId: string; podTier: string; parentPodId: string | null; rootNodeId: string; nameEn: string; nameHi: string;
      grievancesTotal: number; grievancesResolved: number; grievancesOverdue: number;
      businessCases: number; bnsCrimeReports: number; judiciaryRequests: number; publicWorksCount: number; emergencyDispatches: number;
    }[];
  } | null>(null);
  const [newPodId, setNewPodId] = useState('');
  const [newPodTier, setNewPodTier] = useState<'CITY' | 'DISTRICT' | 'STATE' | 'NATIONAL'>('CITY');
  const [newPodParent, setNewPodParent] = useState('UP-144');
  const [newPodNameEn, setNewPodNameEn] = useState('');
  const [newPodNameHi, setNewPodNameHi] = useState('');

  const batches = useAsync(
    () =>
      canAggView
        ? get<{
            batches: { id: string; periodStart: string; periodEnd: string; periodKind: string; merkleRootHex: string; keyId: string | null; rowCount: number; sentAt: string | null }[];
          }>(`/api/v1/agg/batches?nodeId=${encodeURIComponent(nodeId)}`, locale)
        : Promise.resolve({ batches: [] }),
    [nodeId, locale, canAggView]
  );

  const cells = useAsync(
    () =>
      canAggView
        ? get<{
            cells: { id: string; periodStart: string; periodKind: string; nodeId: string; entityCode: string; category: string; filedCount: number | null; resolvedCount: number | null; overdueCount: number | null; escalatedCount: number | null; suppressed: boolean; epsilon: number }[];
          }>(`/api/v1/agg/cells?nodeId=${encodeURIComponent(nodeId)}&periodKind=${periodKind}`, locale)
        : Promise.resolve({ cells: [] }),
    [nodeId, periodKind, locale, canAggView]
  );

  const roster = useAsync(
    () =>
      canHubIngest
        ? get<{ pods: { podId: string; rootNodeId: string; keyId: string; status: string; lastBatchAt: string | null }[] }>(
            `/api/v1/hub/roster?nodeId=${encodeURIComponent(nodeId)}`,
            locale
          )
        : Promise.resolve({ pods: [] }),
    [nodeId, locale, canHubIngest]
  );

  const checkpoints = useAsync(
    () =>
      canHubIngest
        ? get<{ checkpoints: { id: number; podId: string; checkpointSeq: number; ledgerHashHex: string; keyId: string; receivedAt: string }[] }>(
            `/api/v1/hub/checkpoints?nodeId=${encodeURIComponent(nodeId)}`,
            locale
          )
        : Promise.resolve({ checkpoints: [] }),
    [nodeId, locale, canHubIngest]
  );

  const hubDash = useAsync(
    () =>
      canHubDash
        ? get<{ rows: { podId: string; entityCode: string; category: string; filedCount: number; resolvedCount: number; overdueCount: number; escalatedCount: number; avgResolutionHours: number | null; suppressedCells: number }[] }>(
            `/api/v1/hub/dashboards/${hubLevel}/${encodeURIComponent(nodeId)}`,
            locale
          )
        : Promise.resolve({ rows: [] }),
    [nodeId, hubLevel, locale, canHubDash]
  );

  const drilldowns = useAsync(
    () =>
      canDrillView
        ? get<{ requests: { id: string; requesterId: string; nodeId: string; reasonCode: string; note: string | null; targetPods: string[]; status: string; createdAt: string }[] }>(
            `/api/v1/hub/drilldown-requests?nodeId=${encodeURIComponent(nodeId)}`,
            locale
          )
        : Promise.resolve({ requests: [] }),
    [nodeId, locale, canDrillView]
  );

  const deadLetters = useAsync(
    () =>
      canDlqView
        ? get<{ deadLetters: { id: string; outboundId: string | null; contractId: string; failureClass: string; errorCode: string; detail: string | null; replayedBy: string | null; approvedBy: string | null; replayedAt: string | null; createdAt: string }[] }>(
            '/api/v1/mover/dead-letters',
            locale
          )
        : Promise.resolve({ deadLetters: [] }),
    [locale, canDlqView]
  );

  const entityDash = useAction(async (e: FormEvent) => {
    e.preventDefault();
    if (!entityCode.trim()) return null;
    return get<{ entityCode: string; rows: { podId: string; nodeId: string; category: string; filedCount: number; resolvedCount: number; overdueCount: number; escalatedCount: number }[] }>(
      `/api/v1/hub/dashboards/entity/${encodeURIComponent(entityCode.trim().toUpperCase())}?nodeId=${encodeURIComponent(nodeId)}`,
      locale
    );
  });
  const [entityResult, setEntityResult] = useState<{ entityCode: string; rows: { podId: string; nodeId: string; category: string; filedCount: number; resolvedCount: number; overdueCount: number; escalatedCount: number }[] } | null>(null);

  const runAgg = useAction(async () => {
    await post('/api/v1/agg/run', { nodeId, periodKind });
    batches.reload();
    cells.reload();
  });

  const requestDrill = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/hub/drilldown-requests', {
      nodeId,
      reasonCode: drillReasonCode,
      ...(drillNote.trim() ? { note: drillNote.trim() } : {})
    });
    setDrillNote('');
    drilldowns.reload();
  });

  const replayDlq = useAction(async (id: string) => {
    const r = await post<{ status: string }>(`/api/v1/mover/dead-letters/${id}/replay`, {});
    setDlqMsg(r.status === 'REPLAYED' ? L('Replayed after second-operator sign-off.', 'दूसरे ऑपरेटर की स्वीकृति के बाद पुनः भेजा गया।') : L('First operator sign-off recorded; awaiting second operator.', 'प्रथम ऑपरेटर की स्वीकृति दर्ज; दूसरे ऑपरेटर की प्रतीक्षा है।'));
    deadLetters.reload();
  });

  const hierarchy = useAsync(
    () =>
      canHubDash
        ? get<{
            nodeId: string;
            governanceLevel: string;
            pods: { podId: string; rootNodeId: string; nodeNameEn: string; nodeNameHi: string; scopeLevel: string; podTier: string; parentPodId: string | null; status: string; lastBatchAt: string | null }[];
            collections: { id: string; collectorPodId: string; collectorNodeId: string; governanceLevel: string; podsPolled: number; collectedAt: string }[];
          }>(`/api/v1/hub/pods/hierarchy?nodeId=${encodeURIComponent(nodeId)}`, locale)
        : Promise.resolve(null),
    [nodeId, locale, canHubDash]
  );

  const collectPods = useAction(async () => {
    const res = await post<typeof collectedData>('/api/v1/hub/collect', { nodeId }, locale);
    setCollectedData(res);
    hierarchy.reload();
  });

  const registerPod = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/hub/pods', {
      podId: newPodId.trim(),
      rootNodeId: nodeId,
      podTier: newPodTier,
      parentPodId: newPodParent.trim() || null,
      displayNameEn: newPodNameEn.trim(),
      displayNameHi: newPodNameHi.trim() || newPodNameEn.trim()
    }, locale);
    setNewPodId('');
    setNewPodNameEn('');
    setNewPodNameHi('');
    hierarchy.reload();
    roster.reload();
  });

  return (
    <div className="stack">
      <h2>{L('Federation, Privacy Aggregates & Hub', 'संघीय एकत्रीकरण, गोपनीय डेटा और हब')}</h2>

      {canHubDash && (
        <Card title={L('City, District, State & National Pod Hierarchy & Live Governance Collector', 'शहर, ज़िला, राज्य एवं राष्ट्रीय पॉड पदानुक्रम व लाइव डेटा संग्रह')}>
          <div className="row spread">
            <div>
              <Pill tone="info">{L('Governance Scope', 'शासन स्तर')}: {hierarchy.data?.governanceLevel ?? '—'} @ {nodeId}</Pill>{' '}
              <Pill tone="ok">{hierarchy.data?.pods.length ?? 0} {L('Pods in Subtree', 'अधीनस्थ पॉड')}</Pill>
            </div>
            {canCollectPods && (
              <button type="button" disabled={collectPods.busy} onClick={() => void collectPods.run()}>
                {collectPods.busy ? L('Collecting...', 'संग्रह जारी...') : L('Collect Data from Child Pods', 'अधीनस्थ पॉड्स से डेटा एकत्र करें')}
              </button>
            )}
          </div>
          <ErrorBox error={hierarchy.error ?? collectPods.error} />

          {collectedData && (
            <div className="stack">
              <p className="ok">
                {L(
                  `Collected from ${collectedData.podsPolled} pods at ${collectedData.governanceLevel} governance level (${collectedData.collectorPodId}).`,
                  `${collectedData.governanceLevel} स्तर पर ${collectedData.podsPolled} पॉड्स से डेटा एकत्रित (${collectedData.collectorPodId})।`
                )}
              </p>
              <table className="table">
                <thead>
                  <tr>
                    <th>{L('Pod', 'पॉड')}</th>
                    <th>{L('Tier', 'स्तर')}</th>
                    <th>{L('Grievances (Resolved/Overdue)', 'शिकायतें (निस्तारित/लंबित)')}</th>
                    <th>{L('Business / MSME', 'व्यापार / MSME')}</th>
                    <th>{L('BNS Crime', 'BNS अपराध')}</th>
                    <th>{L('Judiciary', 'न्यायपालिका')}</th>
                    <th>{L('Works / Emerg.', 'निर्माण / आपात')}</th>
                  </tr>
                </thead>
                <tbody>
                  {collectedData.pods.map((p) => (
                    <tr key={p.podId}>
                      <td><strong>{p.podId}</strong> <span className="muted small">({locale === 'hi' ? p.nameHi : p.nameEn})</span></td>
                      <td><Pill tone="info">{p.podTier}</Pill></td>
                      <td>{p.grievancesTotal} ({p.grievancesResolved} / {p.grievancesOverdue})</td>
                      <td>{p.businessCases}</td>
                      <td>{p.bnsCrimeReports}</td>
                      <td>{p.judiciaryRequests}</td>
                      <td>{p.publicWorksCount} / {p.emergencyDispatches}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {(hierarchy.data?.pods ?? []).length > 0 && (
            <table className="table">
              <thead>
                <tr>
                  <th>{L('Pod ID', 'पॉड आईडी')}</th>
                  <th>{L('Governance Tier', 'शासन स्तर')}</th>
                  <th>{L('Parent Pod', 'मूल पॉड')}</th>
                  <th>{L('Area Node', 'क्षेत्र नोड')}</th>
                  <th>{L('Status', 'स्थिति')}</th>
                  <th>{L('Last Sync', 'अंतिम सिंक')}</th>
                </tr>
              </thead>
              <tbody>
                {hierarchy.data?.pods.map((p) => (
                  <tr key={p.podId}>
                    <td className="mono">{p.podId}</td>
                    <td><Pill tone={p.podTier === 'NATIONAL' ? 'info' : 'ok'}>{p.podTier}</Pill></td>
                    <td className="mono">{p.parentPodId ?? 'ROOT'}</td>
                    <td>{locale === 'hi' ? p.nodeNameHi : p.nodeNameEn} <span className="muted small mono">({p.rootNodeId})</span></td>
                    <td>{p.status}</td>
                    <td>{dt(p.lastBatchAt, locale)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {canRegisterPod && (
            <form onSubmit={(e) => void registerPod.run(e)} className="row wrap">
              <Field label={L('New Pod ID', 'नया पॉड ID')}><input required pattern="[A-Za-z0-9_-]{2,64}" placeholder="CITY-NOIDA-W4" value={newPodId} onChange={(e) => setNewPodId(e.target.value)} /></Field>
              <Field label={L('Tier', 'स्तर')}>
                <select value={newPodTier} onChange={(e) => setNewPodTier(e.target.value as 'CITY' | 'DISTRICT' | 'STATE' | 'NATIONAL')}>
                  <option value="CITY">CITY</option>
                  <option value="DISTRICT">DISTRICT</option>
                  <option value="STATE">STATE</option>
                  <option value="NATIONAL">NATIONAL</option>
                </select>
              </Field>
              <Field label={L('Parent Pod ID', 'मूल पॉड')}><input placeholder="STATE-UP" value={newPodParent} onChange={(e) => setNewPodParent(e.target.value)} /></Field>
              <Field label={L('Name (EN)', 'नाम (EN)')}><input required value={newPodNameEn} onChange={(e) => setNewPodNameEn(e.target.value)} /></Field>
              <Field label={L('Name (HI)', 'नाम (HI)')}><input value={newPodNameHi} onChange={(e) => setNewPodNameHi(e.target.value)} /></Field>
              <button type="submit" disabled={registerPod.busy}>{L('Register / Update Pod', 'पॉड जोड़ें/अपडेट करें')}</button>
              <ErrorBox error={registerPod.error} />
            </form>
          )}
        </Card>
      )}

      {canAggView && (
        <Card title={L('Privacy-Preserving Aggregates (k=20, Laplace ε=1.0, Merkle Root)', 'गोपनीयता-संरक्षित आँकड़े (k=20, लैप्लेस ε=1.0, मर्कल रूट)')}>
          <div className="row wrap">
            <Field label={L('Window', 'अवधि')}>
              <select value={periodKind} onChange={(e) => setPeriodKind(e.target.value as '15M' | 'DAILY')}>
                <option value="DAILY">{L('Daily', 'दैनिक')}</option>
                <option value="15M">{L('15 minutes', '15 मिनट')}</option>
              </select>
            </Field>
            {canAggCreate && (
              <button type="button" disabled={runAgg.busy} onClick={() => void runAgg.run()}>
                {L('Compute & seal window', 'वर्तमान अवधि की गणना व सील करें')}
              </button>
            )}
          </div>
          <ErrorBox error={runAgg.error ?? batches.error ?? cells.error} />
          <h4>{L('Sealed Merkle Batches', 'सील किए गए मर्कल बैच')}</h4>
          {batches.data?.batches.length === 0 ? (
            <p className="muted">{L('No batches computed yet.', 'अभी कोई बैच नहीं बना है।')}</p>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>{L('Period', 'अवधि')}</th>
                  <th>{L('Kind', 'प्रकार')}</th>
                  <th>{L('Rows', 'पंक्तियाँ')}</th>
                  <th>{L('Merkle root', 'मर्कल रूट')}</th>
                  <th>{L('Key', 'कुंजी')}</th>
                </tr>
              </thead>
              <tbody>
                {(batches.data?.batches ?? []).slice(0, 10).map((b) => (
                  <tr key={b.id}>
                    <td>{dt(b.periodStart, locale)}</td>
                    <td>{b.periodKind}</td>
                    <td>{b.rowCount}</td>
                    <td className="mono small">{b.merkleRootHex.slice(0, 16)}…</td>
                    <td className="mono small">{b.keyId ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <h4>{L('Published Cells', 'प्रकाशित सेल')}</h4>
          {(cells.data?.cells ?? []).length === 0 ? (
            <p className="muted">{L('No cells in this area.', 'इस क्षेत्र में कोई सेल नहीं है।')}</p>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>{L('Area', 'क्षेत्र')}</th>
                  <th>{L('Entity', 'विभाग')}</th>
                  <th>{L('Filed', 'दर्ज')}</th>
                  <th>{L('Resolved', 'निस्तारित')}</th>
                  <th>{L('Overdue', 'अवधि-पार')}</th>
                  <th>{L('Status', 'स्थिति')}</th>
                </tr>
              </thead>
              <tbody>
                {(cells.data?.cells ?? []).slice(0, 25).map((c) => (
                  <tr key={c.id}>
                    <td>{c.nodeId}</td>
                    <td className="mono">{c.entityCode}</td>
                    <td>{c.suppressed ? '—' : c.filedCount}</td>
                    <td>{c.suppressed ? '—' : c.resolvedCount}</td>
                    <td>{c.suppressed ? '—' : c.overdueCount}</td>
                    <td>{c.suppressed ? <Pill tone="warn">{L('k<20 suppressed', 'k<20 छिपाया गया')}</Pill> : <Pill tone="ok">ε={c.epsilon}</Pill>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}

      {canHubDash && (
        <Card title={L('State & National Hub Rollup', 'राज्य एवं राष्ट्रीय हब सारांश')}>
          <div className="row wrap">
            <Field label={L('Tier view', 'स्तर')}>
              <select value={hubLevel} onChange={(e) => setHubLevel(e.target.value as 'DISTRICT' | 'STATE' | 'NATION')}>
                <option value="STATE">{L('State', 'राज्य')}</option>
                <option value="NATION">{L('Nation', 'राष्ट्रीय')}</option>
                <option value="DISTRICT">{L('District', 'जनपद')}</option>
              </select>
            </Field>
          </div>
          <ErrorBox error={hubDash.error} />
          {(hubDash.data?.rows ?? []).length === 0 ? (
            <p className="muted">{L('No hub cells ingested yet.', 'अभी हब में कोई डेटा नहीं आया है।')}</p>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>{L('Pod', 'पॉड')}</th>
                  <th>{L('Entity', 'विभाग')}</th>
                  <th>{L('Category', 'श्रेणी')}</th>
                  <th>{L('Filed', 'दर्ज')}</th>
                  <th>{L('Resolved', 'निस्तारित')}</th>
                  <th>{L('Overdue', 'अवधि-पार')}</th>
                  <th>{L('Suppressed', 'छिपाए गए')}</th>
                </tr>
              </thead>
              <tbody>
                {(hubDash.data?.rows ?? []).map((r, i) => (
                  <tr key={`${r.podId}:${r.entityCode}:${r.category}:${i}`}>
                    <td className="mono">{r.podId}</td>
                    <td className="mono">{r.entityCode}</td>
                    <td>{r.category}</td>
                    <td>{r.filedCount}</td>
                    <td>{r.resolvedCount}</td>
                    <td>{r.overdueCount}</td>
                    <td>{r.suppressedCells}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <form
            className="row wrap"
            onSubmit={(e) => {
              void entityDash.run(e).then((d) => {
                if (d) setEntityResult(d);
              });
            }}
          >
            <Field label={L('Vertical entity code (e.g. PWD, HEALTH)', 'ऊर्ध्वाधर विभाग कोड (जैसे PWD, HEALTH)')}>
              <input value={entityCode} onChange={(e) => setEntityCode(e.target.value)} placeholder="PWD" />
            </Field>
            <button type="submit" disabled={entityDash.busy}>{L('View vertical slice', 'विभागीय तुलना देखें')}</button>
          </form>
          <ErrorBox error={entityDash.error} />
          {entityResult && (
            <table className="table">
              <thead>
                <tr>
                  <th>{L('Pod', 'पॉड')}</th>
                  <th>{L('Node', 'क्षेत्र')}</th>
                  <th>{L('Filed', 'दर्ज')}</th>
                  <th>{L('Resolved', 'निस्तारित')}</th>
                  <th>{L('Overdue', 'अवधि-पार')}</th>
                </tr>
              </thead>
              <tbody>
                {entityResult.rows.map((r, idx) => (
                  <tr key={`${r.podId}:${r.nodeId}:${idx}`}>
                    <td className="mono">{r.podId}</td>
                    <td>{r.nodeId}</td>
                    <td>{r.filedCount}</td>
                    <td>{r.resolvedCount}</td>
                    <td>{r.overdueCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}

      {canHubIngest && (
        <Card title={L('Registered Pods & Transparency Log', 'पंजीकृत पॉड और पारदर्शिता लॉग')}>
          <ErrorBox error={roster.error ?? checkpoints.error} />
          <div className="row wrap">
            <div>
              <strong>{L('Active Pod Roster', 'सक्रिय पॉड सूची')}</strong>
              <ul className="plain">
                {(roster.data?.pods ?? []).map((p) => (
                  <li key={p.podId}>
                    <span className="mono">{p.podId}</span> · {p.rootNodeId} · <Pill tone={p.status === 'ACTIVE' ? 'ok' : 'warn'}>{p.status}</Pill>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <strong>{L('Recent Anchored Checkpoints', 'हालिया अंकित चेकपॉइंट')}</strong>
              <ul className="plain">
                {(checkpoints.data?.checkpoints ?? []).slice(0, 8).map((c) => (
                  <li key={c.id} className="small">
                    <span className="mono">{c.podId}</span> #{c.checkpointSeq} · <span className="mono">{c.ledgerHashHex.slice(0, 12)}…</span> ({dt(c.receivedAt, locale)})
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </Card>
      )}

      {(canDrillCreate || canDrillView) && (
        <Card title={L('Logged Drilldown Requests (F74)', 'दर्ज ड्रिलडाउन अनुरोध (F74)')}>
          {canDrillCreate && (
            <form className="row wrap" onSubmit={(e) => void requestDrill.run(e)}>
              <Field label={L('Reason code', 'कारण कोड')}>
                <select value={drillReasonCode} onChange={(e) => setDrillReasonCode(e.target.value)}>
                  <option value="ROUTINE_REVIEW">{L('Routine review', 'नियमित समीक्षा')}</option>
                  <option value="AUDIT">{L('Audit', 'ऑडिट')}</option>
                  <option value="PARLIAMENTARY_QUESTION">{L('Parliamentary question', 'संसदीय प्रश्न')}</option>
                  <option value="INCIDENT_FOLLOWUP">{L('Incident follow-up', 'घटना अनुवर्ती')}</option>
                </select>
              </Field>
              <Field label={L('Justification note', 'टिप्पणी')}>
                <input value={drillNote} onChange={(e) => setDrillNote(e.target.value)} />
              </Field>
              <button type="submit" disabled={requestDrill.busy}>{L('Request logged drilldown', 'लॉग किया हुआ ड्रिलडाउन माँगें')}</button>
            </form>
          )}
          <ErrorBox error={requestDrill.error ?? drilldowns.error} />
          <ul className="plain">
            {(drilldowns.data?.requests ?? []).map((d) => (
              <li key={d.id} className="small">
                <strong>{d.reasonCode}</strong> · {d.nodeId} · {dt(d.createdAt, locale)} · <Pill tone="info">{d.status}</Pill> {d.note ?? ''}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {canDlqView && (
        <Card title={L('Data Mover Dead-Letter Queue (Dual-Control Replay)', 'डेटा मूवर डेड-लेटर कतार (दोहरी स्वीकृति)')}>
          {dlqMsg && <p className="ok">{dlqMsg}</p>}
          <ErrorBox error={deadLetters.error ?? replayDlq.error} />
          {(deadLetters.data?.deadLetters ?? []).length === 0 ? (
            <p className="muted">{L('No dead-letter envelopes.', 'कोई डेड-लेटर लिफाफा नहीं है।')}</p>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>{L('Contract', 'अनुबंध')}</th>
                  <th>{L('Class', 'श्रेणी')}</th>
                  <th>{L('Error', 'त्रुटि')}</th>
                  <th>{L('First / Second Operator', 'प्रथम / द्वितीय ऑपरेटर')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {(deadLetters.data?.deadLetters ?? []).map((d) => (
                  <tr key={d.id}>
                    <td className="mono">{d.contractId}</td>
                    <td><Pill tone="warn">{d.failureClass}</Pill></td>
                    <td className="mono small">{d.errorCode} {d.detail ? `· ${d.detail}` : ''}</td>
                    <td className="small">{d.replayedAt ? `${L('Replayed', 'पुनः भेजा गया')} (${dt(d.replayedAt, locale)})` : d.replayedBy ? L('1/2 approved', '1/2 स्वीकृत') : '0/2'}</td>
                    <td>
                      {!d.replayedAt && canDlqApprove && (
                        <ConfirmButton
                          label={d.replayedBy ? L('Approve replay (2/2)', 'द्वितीय स्वीकृति दें (2/2)') : L('Initiate replay (1/2)', 'पुनः प्रेषण शुरू करें (1/2)')}
                          confirmLabel={L('Sign off replay', 'पुनः प्रेषण पुष्टि')}
                          busy={replayDlq.busy}
                          className="small"
                          onConfirm={() => void replayDlq.run(d.id)}
                        />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}
      <HubPodEnterprisePanel nodeId={nodeId} />
    </div>
  );
}

// ===========================================================================
// Civic Bridge (Official channels, citizen-carried packs, unanswered ledger)
// ===========================================================================
export function BridgePage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { L, locale } = useL();
  const canCreate = Boolean(caps['bridge.packs']?.create);
  const canUpdate = Boolean(caps['bridge.packs']?.update);

  const channels = useAsync(
    () =>
      get<{ channels: { id: string; nodeId: string; entityCode: string | null; channelKind: string; addressOrUrl: string; sourceCitation: string }[] }>(
        `/api/v1/bridge/channels?nodeId=${encodeURIComponent(nodeId)}`,
        locale
      ),
    [nodeId, locale]
  );

  const unanswered = useAsync(
    () =>
      get<{ unanswered: { id: string; nodeId: string; referenceCode: string; summary: string; channelKind: string; officialReference: string; submittedOn: string; statutoryDueOn: string; daysOverdue: number }[] }>(
        `/api/v1/public/unanswered?nodeId=${encodeURIComponent(nodeId)}`,
        locale
      ),
    [nodeId, locale]
  );

  const [grievanceId, setGrievanceId] = useState('');
  const [channelId, setChannelId] = useState('');
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [packOut, setPackOut] = useState<{ id: string; bodyRendered: string } | null>(null);
  const [officialRef, setOfficialRef] = useState('');
  const [packIdForRef, setPackIdForRef] = useState('');

  const createPack = useAction(async (e: FormEvent) => {
    e.preventDefault();
    const res = await post<{ id: string; bodyRendered: string }>('/api/v1/bridge/packs', {
      grievanceId: grievanceId.trim(),
      channelId: channelId || channels.data?.channels[0]?.id,
      lang: locale,
      consentConfirmed
    });
    setPackOut(res);
    setPackIdForRef(res.id);
  });

  const recordRef = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post(`/api/v1/bridge/packs/${packIdForRef.trim()}/reference`, {
      officialReference: officialRef.trim(),
      submittedByKind: 'AGENT'
    });
    setOfficialRef('');
    unanswered.reload();
  });

  const markReply = useAction(async (refId: string) => {
    await post(`/api/v1/bridge/references/${refId}/reply`, {});
    unanswered.reload();
  });

  return (
    <div className="stack">
      <h2>{L('Civic Bridge & Public Unanswered Ledger', 'नागरिक ब्रिज व अनुत्तरित पंजिका')}</h2>

      <Card title={L('Verified Official Channels', 'सत्यापित आधिकारिक माध्यम')}>
        <ErrorBox error={channels.error} />
        {(channels.data?.channels ?? []).length === 0 ? (
          <p className="muted">{L('No official bridge channels configured here yet.', 'यहाँ अभी कोई आधिकारिक माध्यम पंजीकृत नहीं है।')}</p>
        ) : (
          <ul className="plain">
            {(channels.data?.channels ?? []).map((ch) => (
              <li key={ch.id} className="small">
                <Pill tone="info">{ch.channelKind}</Pill> <strong>{ch.addressOrUrl}</strong> · {ch.sourceCitation} {ch.entityCode ? `(${ch.entityCode})` : ''}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {canCreate && (
        <Card title={L('Generate Consent-Bound Submission Pack', 'सहमति-आधारित सबमिशन पैक बनाएँ')}>
          <form className="stack" onSubmit={(e) => void createPack.run(e)}>
            <div className="row wrap">
              <Field label={L('Grievance UUID', 'शिकायत UUID')}>
                <input value={grievanceId} onChange={(e) => setGrievanceId(e.target.value)} required />
              </Field>
              <Field label={L('Official channel', 'आधिकारिक माध्यम')}>
                <select value={channelId} onChange={(e) => setChannelId(e.target.value)}>
                  <option value="">{L('Select channel', 'माध्यम चुनें')}</option>
                  {(channels.data?.channels ?? []).map((ch) => (
                    <option key={ch.id} value={ch.id}>{ch.channelKind} · {ch.addressOrUrl}</option>
                  ))}
                </select>
              </Field>
            </div>
            <label className="row small">
              <input type="checkbox" checked={consentConfirmed} onChange={(e) => setConsentConfirmed(e.target.checked)} />
              <span>{L('Citizen explicitly consented to send scrubbed complaint data to this external official portal/address.', 'नागरिक ने यह डेटा इस आधिकारिक पोर्टल/पते पर भेजने की स्पष्ट सहमति दी है।')}</span>
            </label>
            <button type="submit" disabled={createPack.busy || !consentConfirmed}>{L('Build Pack', 'पैक बनाएँ')}</button>
          </form>
          <ErrorBox error={createPack.error} />
          {packOut && (
            <pre className="box small">{packOut.bodyRendered}</pre>
          )}
          {canUpdate && packIdForRef && (
            <form className="row wrap" onSubmit={(e) => void recordRef.run(e)}>
              <Field label={L('Pack UUID', 'पैक UUID')}>
                <input value={packIdForRef} onChange={(e) => setPackIdForRef(e.target.value)} required />
              </Field>
              <Field label={L('Official Receipt / Reference No.', 'आधिकारिक रसीद / संदर्भ संख्या')}>
                <input value={officialRef} onChange={(e) => setOfficialRef(e.target.value)} required />
              </Field>
              <button type="submit" disabled={recordRef.busy}>{L('Record External Reference', 'आधिकारिक संदर्भ दर्ज करें')}</button>
            </form>
          )}
          <ErrorBox error={recordRef.error} />
        </Card>
      )}

      <Card title={L('Public Unanswered Ledger (F111)', 'सार्वजनिक अनुत्तरित पंजिका (F111)')}>
        <ErrorBox error={unanswered.error ?? markReply.error} />
        {(unanswered.data?.unanswered ?? []).length === 0 ? (
          <p className="muted">{L('No overdue unanswered official references in this area.', 'इस क्षेत्र में कोई अवधि-पार अनुत्तरित संदर्भ नहीं है।')}</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{L('Ref Code', 'शिकायत कोड')}</th>
                <th>{L('Channel / Receipt', 'माध्यम / रसीद')}</th>
                <th>{L('Summary', 'सारांश')}</th>
                <th>{L('Due Date', 'नियत तिथि')}</th>
                <th>{L('Days Overdue', 'विलंब (दिन)')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(unanswered.data?.unanswered ?? []).map((u) => (
                <tr key={u.id}>
                  <td className="mono">{u.referenceCode}</td>
                  <td>{u.channelKind} · <span className="mono">{u.officialReference}</span></td>
                  <td>{u.summary}</td>
                  <td>{u.statutoryDueOn}</td>
                  <td><Pill tone={u.daysOverdue > 0 ? 'warn' : 'info'}>{u.daysOverdue}</Pill></td>
                  <td>
                    {canUpdate && (
                      <button type="button" className="secondary small" disabled={markReply.busy} onClick={() => void markReply.run(u.id)}>
                        {L('Mark answered', 'उत्तर प्राप्त दर्ज करें')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}

// ===========================================================================
// Supervisor Workload & Caseload Alerts (F122 / F123)
// ===========================================================================
export function WorkloadPage({ nodeId }: { nodeId: string }) {
  const { L, locale } = useL();
  const data = useAsync(
    () =>
      get<{
        officers: { userId: string; displayName: string; openCases: number; overdueCases: number }[];
        posts: { total: number; vacant: number };
        alerts: { id: string; assigneeUserId: string; nodeId: string; openCount: number; overdueCount: number; threshold: number; alertDate: string }[];
      }>(`/api/v1/case/workload?nodeId=${encodeURIComponent(nodeId)}`, locale),
    [nodeId, locale]
  );

  return (
    <div className="stack">
      <h2>{L('Officer Workload & Vacancy Panel', 'अधिकारी कार्यभार व रिक्त पद पैनल')}</h2>
      <ErrorBox error={data.error} />
      {data.data && (
        <>
          <Card title={L('Sanctioned Posts Coverage', 'स्वीकृत पदों की स्थिति')}>
            <p>
              <strong>{L('Total active posts', 'कुल सक्रिय पद')}:</strong> {data.data.posts.total} ·{' '}
              <strong>{L('Vacant posts', 'रिक्त पद')}:</strong> <Pill tone={data.data.posts.vacant > 0 ? 'warn' : 'ok'}>{data.data.posts.vacant}</Pill>
            </p>
          </Card>

          <Card title={L('Active Officer Caseloads', 'अधिकारियों का सक्रिय कार्यभार')}>
            {data.data.officers.length === 0 ? (
              <p className="muted">{L('No assigned open cases.', 'कोई सक्रिय सौंपा गया प्रकरण नहीं है।')}</p>
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>{L('Officer', 'अधिकारी')}</th>
                    <th>{L('Open Cases', 'सक्रिय प्रकरण')}</th>
                    <th>{L('Overdue', 'अवधि-पार')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.data.officers.map((o) => (
                    <tr key={o.userId}>
                      <td>{o.displayName}</td>
                      <td>{o.openCases}</td>
                      <td>{o.overdueCases > 0 ? <Pill tone="warn">{o.overdueCases}</Pill> : 0}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>

          <Card title={L('Caseload Overload Alerts', 'अत्यधिक कार्यभार चेतावनी')}>
            {data.data.alerts.length === 0 ? (
              <p className="muted">{L('No overload alerts triggered.', 'कोई कार्यभार चेतावनी नहीं है।')}</p>
            ) : (
              <ul className="plain">
                {data.data.alerts.map((a) => (
                  <li key={a.id} className="small">
                    {a.alertDate} · {a.nodeId} · <Pill tone="warn">{a.openCount} / {a.threshold}</Pill> ({a.overdueCount} {L('overdue', 'अवधि-पार')})
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
    </div>
  );
}

// ===========================================================================
// Policy Simulator, Custom Roles, Pod Roots & DPO Retention Schedule
// ===========================================================================
export function SimulatorPage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { L, locale } = useL();
  const canConsentView = Boolean(caps['consent.requests']?.view);
  const canConsentUpdate = Boolean(caps['consent.requests']?.update);
  const canPropose = Boolean(caps['platform.change_requests']?.create);

  const [simTitle, setSimTitle] = useState('Enable Bridge & Civic Feedback Packs');
  const [simKind, setSimKind] = useState<'MODULE_SETTING' | 'FEATURE_SETTING' | 'REALM_SETTING' | 'PERMISSION'>('MODULE_SETTING');
  const [selectedModId, setSelectedModId] = useState('bridge');
  const [selectedState, setSelectedState] = useState<'ENABLED' | 'DISABLED'>('ENABLED');
  const [simPayloadText, setSimPayloadText] = useState('{"moduleId":"bridge","state":"ENABLED"}');
  const [simResult, setSimResult] = useState<unknown>(null);
  const [compareA, setCompareA] = useState('');
  const [compareB, setCompareB] = useState('');
  const [compareOut, setCompareOut] = useState<unknown>(null);

  const [roleCode, setRoleCode] = useState('');
  const [roleNameEn, setRoleNameEn] = useState('');
  const [roleNameHi, setRoleNameHi] = useState('');
  const [roleReason, setRoleReason] = useState('');
  const [holdReason, setHoldReason] = useState('Active litigation / CAG inquiry preservation');

  const sims = useAsync(
    () => get<{ simulations: Array<{ id: string; title: string; changeKind: string; status: string; blastCount?: number; createdAt: string }> }>(`/api/v1/platform/simulations?nodeId=${encodeURIComponent(nodeId)}`, locale),
    [nodeId, locale]
  );

  const conflicts = useAsync(
    () => get<{ conflicts: Array<{ key: string; nodeId: string; parentNodeId: string; message: string; severity: string }> }>(`/api/v1/platform/conflicts?nodeId=${encodeURIComponent(nodeId)}`, locale),
    [nodeId, locale]
  );

  const customRoles = useAsync(
    () =>
      get<{ roles: { code: string; realm: string; nameEn: string; nameHi: string; levels: string[]; sensitive: boolean; active: boolean }[] }>(
        `/api/v1/platform/custom-roles?nodeId=${encodeURIComponent(nodeId)}`,
        locale
      ),
    [nodeId, locale]
  );

  const podRoots = useAsync(
    () =>
      get<{ podRoots: { podId: string; nodeId: string; status: string; endpointUrl: string | null }[] }>(
        `/api/v1/platform/pod-roots?nodeId=${encodeURIComponent(nodeId)}`,
        locale
      ),
    [nodeId, locale]
  );

  const retention = useAsync(
    () =>
      canConsentView
        ? get<{ counts: { due: number; scheduled: number; shredded: number }; items: { id: string; entityKind: string; entityId: string; nodeId: string; dueAt: string; shreddedAt: string | null; legalHold?: boolean; holdReason?: string | null; disposalStatus?: string }[] }>(
            `/api/v1/privacy/retention?nodeId=${encodeURIComponent(nodeId)}`,
            locale
          )
        : Promise.resolve({ counts: { due: 0, scheduled: 0, shredded: 0 }, items: [] }),
    [nodeId, locale, canConsentView]
  );

  const runSim = useAction(async (e: FormEvent) => {
    e.preventDefault();
    const parsed = JSON.parse(simPayloadText) as Record<string, unknown>;
    const r = await post('/api/v1/platform/simulate', { nodeId, kind: simKind, payload: parsed, title: simTitle.trim(), save: true });
    setSimResult(r);
    sims.reload();
  });

  const decideSim = useAction(async (id: string, status: 'REVIEWED' | 'APPROVED' | 'IMPLEMENTED' | 'ARCHIVED') => {
    await patch(`/api/v1/platform/simulations/${encodeURIComponent(id)}`, { status });
    sims.reload();
  });

  const compareSims = useAction(async () => {
    if (!compareA || !compareB || compareA === compareB) return;
    const out = await post('/api/v1/platform/simulations/compare', { ids: [compareA, compareB] });
    setCompareOut(out);
  });

  const proposeCustomRole = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/change-requests', {
      nodeId,
      kind: 'CUSTOM_ROLE_SET',
      reason: roleReason.trim(),
      payload: {
        code: roleCode.trim().toUpperCase(),
        realm: 'GOVERNMENT',
        nameEn: roleNameEn.trim(),
        nameHi: roleNameHi.trim(),
        levels: ['DISTRICT', 'STATE'],
        sensitive: true,
        active: true
      }
    });
    setRoleCode('');
    setRoleNameEn('');
    setRoleNameHi('');
    setRoleReason('');
    customRoles.reload();
  });

  const runRetentionSweep = useAction(async () => {
    await post('/api/v1/privacy/retention/sweep', { nodeId, maxItems: 50 });
    retention.reload();
  });

  const toggleLegalHold = useAction(async (id: string, hold: boolean) => {
    await post(`/api/v1/privacy/retention/${encodeURIComponent(id)}/hold`, { hold, reason: holdReason.trim() || 'Preservation order' });
    retention.reload();
  });

  const decideDisposal = useAction(async (id: string, decision: 'APPROVE' | 'REJECT') => {
    await post(`/api/v1/privacy/retention/${encodeURIComponent(id)}/disposal-decide`, {
      approve: decision === 'APPROVE',
      reason: 'Dual-control DPO review'
    });
    retention.reload();
  });

  return (
    <div className="stack">
      <h2>{L('Policy Simulator, Governance Registry & Retention', 'नीति सिम्युलेटर, भूमिका पंजी व अवधारण')}</h2>
      <ErrorBox error={sims.error ?? conflicts.error ?? customRoles.error ?? podRoots.error ?? compareSims.error ?? decideSim.error ?? toggleLegalHold.error ?? decideDisposal.error} />

      {(conflicts.data?.conflicts ?? []).length > 0 && (
        <Card title={L('Hierarchy Configuration & Mandatory-Control Conflicts', 'पदानुक्रम नीति एवं अनिवार्य सुरक्षा संघर्ष')}>
          <ul className="plain">
            {(conflicts.data?.conflicts ?? []).map((c, idx) => (
              <li key={idx} className="warn small">
                <strong>[{c.severity}] {c.key}</strong> · Node {c.nodeId} vs Parent {c.parentNodeId}: {c.message}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title={L('Policy Impact Simulator — Persistent Scenarios & Side-by-Side Comparison (F71)', 'नीति प्रभाव सिम्युलेटर व तुलना (F71)')}>
        <form className="stack" onSubmit={(e) => void runSim.run(e)}>
          <div className="row wrap">
            <Field label={L('Scenario Title', 'परिदृश्य शीर्षक')}>
              <input value={simTitle} onChange={(e) => setSimTitle(e.target.value)} required />
            </Field>
            <Field label={L('Change kind', 'परिवर्तन प्रकार')}>
              <select value={simKind} onChange={(e) => {
                const k = e.target.value as typeof simKind;
                setSimKind(k);
                if (k === 'MODULE_SETTING') setSimPayloadText(JSON.stringify({ moduleId: selectedModId, state: selectedState }));
                else if (k === 'FEATURE_SETTING') setSimPayloadText(JSON.stringify({ featureCode: 'ai.use', state: selectedState }));
                else if (k === 'REALM_SETTING') setSimPayloadText(JSON.stringify({ realm: 'PARTY', state: selectedState }));
                else setSimPayloadText(JSON.stringify({ role: 'DISTRICT_MAGISTRATE', featureCode: 'case.inbox', actions: ['view', 'approve'] }));
              }}>
                <option value="MODULE_SETTING">MODULE_SETTING</option>
                <option value="FEATURE_SETTING">FEATURE_SETTING</option>
                <option value="REALM_SETTING">REALM_SETTING</option>
                <option value="PERMISSION">PERMISSION</option>
              </select>
            </Field>
            <Field label={L('Quick Module', 'त्वरित मॉड्यूल')}>
              <select value={selectedModId} onChange={(e) => {
                setSelectedModId(e.target.value);
                if (simKind === 'MODULE_SETTING') setSimPayloadText(JSON.stringify({ moduleId: e.target.value, state: selectedState }));
              }}>
                {['bridge', 'ai', 'polls', 'forum', 'works', 'crime', 'business', 'judiciary', 'analytics', 'mdm'].map((m) => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </select>
            </Field>
            <Field label={L('Target State', 'लक्ष्य स्थिति')}>
              <select value={selectedState} onChange={(e) => {
                const st = e.target.value as 'ENABLED' | 'DISABLED';
                setSelectedState(st);
                if (simKind === 'MODULE_SETTING') setSimPayloadText(JSON.stringify({ moduleId: selectedModId, state: st }));
              }}>
                <option value="ENABLED">ENABLED</option>
                <option value="DISABLED">DISABLED</option>
              </select>
            </Field>
          </div>
          <Field label={L('Payload JSON', 'पेलोड JSON')}>
            <textarea rows={2} value={simPayloadText} onChange={(e) => setSimPayloadText(e.target.value)} className="mono" />
          </Field>
          <button type="submit" disabled={runSim.busy}>{L('Run & Persist Simulation', 'अनुकरण चलाएँ व सहेजें')}</button>
        </form>
        <ErrorBox error={runSim.error} />
        {simResult !== null && <pre className="box small mt-sm">{JSON.stringify(simResult, null, 2)}</pre>}

        {(sims.data?.simulations ?? []).length > 0 && (
          <div className="mt-sm">
            <h4>{L('Saved Simulation Scenarios', 'सहेजे गए परिदृश्य')}</h4>
            <table className="table mb-xs">
              <thead>
                <tr><th>Title</th><th>Kind</th><th>Blast</th><th>Status</th><th /></tr>
              </thead>
              <tbody>
                {(sims.data?.simulations ?? []).slice(0, 12).map((s) => (
                  <tr key={s.id}>
                    <td><strong>{s.title}</strong></td>
                    <td className="mono">{s.changeKind}</td>
                    <td>{s.blastCount ?? '—'}</td>
                    <td><Pill tone={s.status === 'EXECUTED' || s.status === 'APPROVED' ? 'ok' : 'info'}>{s.status}</Pill></td>
                    <td className="row">
                      {s.status === 'DRAFT' && (
                        <>
                          <button type="button" className="small" onClick={() => void decideSim.run(s.id, 'APPROVED')}>Approve</button>
                          <button type="button" className="secondary small" onClick={() => void decideSim.run(s.id, 'IMPLEMENTED')}>Mark Implemented</button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="row wrap">
              <select value={compareA} onChange={(e) => setCompareA(e.target.value)}>
                <option value="">Scenario A</option>
                {(sims.data?.simulations ?? []).map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
              </select>
              <select value={compareB} onChange={(e) => setCompareB(e.target.value)}>
                <option value="">Scenario B</option>
                {(sims.data?.simulations ?? []).map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
              </select>
              <button type="button" className="secondary" disabled={!compareA || !compareB || compareSims.busy} onClick={() => void compareSims.run()}>
                {L('Compare Scenarios', 'दोनों की तुलना करें')}
              </button>
            </div>
            {compareOut !== null && <pre className="box small mt-sm">{JSON.stringify(compareOut, null, 2)}</pre>}
          </div>
        )}
      </Card>

      <Card title={L('Custom Roles & Pod Roots', 'कस्टम भूमिकाएँ और पॉड रूट्स')}>
        <ErrorBox error={proposeCustomRole.error} />
        <h4>{L('Registered Custom Roles (F72)', 'पंजीकृत कस्टम भूमिकाएँ (F72)')}</h4>
        {(customRoles.data?.roles ?? []).length === 0 ? (
          <p className="muted">{L('No custom roles defined.', 'कोई कस्टम भूमिका नहीं है।')}</p>
        ) : (
          <ul className="plain mb-xs">
            {(customRoles.data?.roles ?? []).map((r) => (
              <li key={r.code} className="small">
                <span className="mono">{r.code}</span> · {locale === 'hi' ? r.nameHi : r.nameEn} ({r.levels.join(', ')}) · <Pill tone={r.active ? 'ok' : 'off'}>{r.active ? L('Active', 'सक्रिय') : L('Inactive', 'निष्क्रिय')}</Pill>
              </li>
            ))}
          </ul>
        )}
        {canPropose && (
          <form className="row wrap" onSubmit={(e) => void proposeCustomRole.run(e)}>
            <Field label={L('Role code', 'कोड')}>
              <input value={roleCode} onChange={(e) => setRoleCode(e.target.value)} placeholder="WARD_NODAL" required />
            </Field>
            <Field label={L('English name', 'अंग्रेजी नाम')}>
              <input value={roleNameEn} onChange={(e) => setRoleNameEn(e.target.value)} required />
            </Field>
            <Field label={L('Hindi name', 'हिंदी नाम')}>
              <input value={roleNameHi} onChange={(e) => setRoleNameHi(e.target.value)} required />
            </Field>
            <Field label={L('Reason', 'कारण')}>
              <input value={roleReason} onChange={(e) => setRoleReason(e.target.value)} minLength={10} required />
            </Field>
            <button type="submit" disabled={proposeCustomRole.busy}>{L('Propose custom role CR', 'कस्टम भूमिका प्रस्तावित करें')}</button>
          </form>
        )}

        <h4>{L('Federation Pod Roots', 'संघीय पॉड रूट्स')}</h4>
        {(podRoots.data?.podRoots ?? []).length === 0 ? (
          <p className="muted">{L('No pod roots registered.', 'कोई पॉड रूट पंजीकृत नहीं है।')}</p>
        ) : (
          <ul className="plain">
            {(podRoots.data?.podRoots ?? []).map((p) => (
              <li key={p.podId} className="small">
                <span className="mono">{p.podId}</span> → {p.nodeId} ({p.endpointUrl ?? L('local', 'स्थानीय')}) · <Pill tone={p.status === 'ACTIVE' ? 'ok' : 'warn'}>{p.status}</Pill>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {canConsentView && (
        <Card title={L('DPDP Retention, Legal Holds & Dual-Control Disposal (F138)', 'DPDP डेटा अवधारण, कानूनी रोक व दोहरा नियंत्रण (F138)')}>
          <div className="row wrap mb-xs">
            <Pill tone={retention.data && retention.data.counts.due > 0 ? 'warn' : 'ok'}>
              {L('Due', 'देय')}: {retention.data?.counts.due ?? 0}
            </Pill>
            <Pill tone="info">{L('Scheduled', 'निर्धारित')}: {retention.data?.counts.scheduled ?? 0}</Pill>
            <Pill tone="ok">{L('Shredded', 'नष्ट')}: {retention.data?.counts.shredded ?? 0}</Pill>
            <input value={holdReason} onChange={(e) => setHoldReason(e.target.value)} placeholder="Legal hold justification" />
            {canConsentUpdate && (
              <ConfirmButton
                label={L('Run due retention sweep', 'देय डेटा नष्ट करें')}
                confirmLabel={L('Confirm crypto-shredding', 'क्रिप्टो-श्रेडिंग की पुष्टि')}
                busy={runRetentionSweep.busy}
                className="small"
                onConfirm={() => void runRetentionSweep.run()}
              />
            )}
          </div>
          <ErrorBox error={retention.error ?? runRetentionSweep.error} />
          <table className="table">
            <thead>
              <tr><th>Entity</th><th>Due</th><th>Status</th><th>Legal Hold</th><th /></tr>
            </thead>
            <tbody>
              {(retention.data?.items ?? []).slice(0, 20).map((it) => (
                <tr key={it.id}>
                  <td><span className="mono">{it.entityKind}</span> · {it.entityId.slice(0, 8)}…</td>
                  <td className="small">{dt(it.dueAt, locale)}</td>
                  <td>{it.shreddedAt ? <Pill tone="ok">Shredded</Pill> : <Pill tone="warn">{it.disposalStatus ?? 'Pending'}</Pill>}</td>
                  <td>{it.legalHold ? <Pill tone="off">HOLD: {it.holdReason ?? 'Active'}</Pill> : <span className="muted small">None</span>}</td>
                  <td className="row">
                    {canConsentUpdate && !it.shreddedAt && (
                      <>
                        <button type="button" className="secondary small" onClick={() => void toggleLegalHold.run(it.id, !it.legalHold)}>
                          {it.legalHold ? 'Release Hold' : 'Legal Hold'}
                        </button>
                        <button type="button" className="small" onClick={() => void decideDisposal.run(it.id, 'APPROVE')}>Approve Disposal</button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
