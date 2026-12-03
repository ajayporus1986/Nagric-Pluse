/**
 * Unauthenticated & Community General Public Tab Pages for / and /citizen/:
 *   - GroundAuditPage: Open Ground-Truthing tasks, GPS/verdict submissions, and Scheme Delivery checks
 *   - TransparencyPage: District KPI Scorecard, Public Works (+ inline Ground Reality),
 *                       Offices Directory, Action Records, Unanswered Ledger,
 *                       Representatives, Jan Sunwai Hearings & Promises
 *   - EmergencyPublicPage: 112/108/100/101/1098 interactive helpline dispatch
 *   - DropboxPublicPage: Isolated AES-256-GCM whistleblower vault & 43-char receipt thread
 */
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { get, post, uploadMedia } from '../api';
import { ErrorBox, useAction, useAsync } from '../components';
import { Loading, fmtDate, nameOf, type Area } from './CitizenApp';
import { OfficeCharterPage } from './Pages5';
import { useCT, type CKey } from './i18n';

interface GroundTask {
  id: string;
  subjectType: string;
  subjectId: string;
  nodeId: string;
  paperClaim: string;
  openedAt: string;
  closesAt: string;
  verdictCount: number;
  realityScore: number | null;
  alertLevel: string;
  published: boolean;
}

interface GroundScoreSummary {
  verdictCount: number;
  realityScore: number | null;
  alertLevel: string;
  published: boolean;
}

interface SchemeSummaryRow {
  schemeCode: string;
  outcome: string;
  count: number;
  moneyDemandedCount: number;
}

const VERDICTS = ['REAL', 'SUBSTANDARD', 'INCOMPLETE', 'GHOST'] as const;
const SCHEME_OUTCOMES = ['RECEIVED', 'PARTIAL', 'NOT_RECEIVED', 'POOR_QUALITY'] as const;
const SCHEME_CODES = [
  { code: 'PDS_RATION', en: 'PDS Ration Distribution', hi: 'पीडीएस राशन वितरण' },
  { code: 'MGNREGA_WAGE', en: 'MGNREGA Wage Payment', hi: 'मनरेगा मजदूरी भुगतान' },
  { code: 'JAL_JEEVAN', en: 'Jal Jeevan Tap Water', hi: 'जल जीवन नल जल' },
  { code: 'PM_AWAS', en: 'Rural Housing Grant', hi: 'ग्रामीण आवास सहायता' },
  { code: 'SCHOLARSHIP', en: 'Student Scholarship', hi: 'छात्रवृत्ति योजना' }
] as const;

const HELPLINES: Array<{
  code: '112' | '108' | '100' | '101' | '1098';
  category: 'SAFETY' | 'MEDICAL' | 'POLICE' | 'FIRE';
  en: string;
  hi: string;
}> = [
  { code: '112', category: 'SAFETY', en: 'All-in-One SOS', hi: 'एकीकृत आपातकाल' },
  { code: '108', category: 'MEDICAL', en: 'Ambulance', hi: 'एम्बुलेंस' },
  { code: '100', category: 'POLICE', en: 'Police', hi: 'पुलिस सहायता' },
  { code: '101', category: 'FIRE', en: 'Fire Brigade', hi: 'अग्निशमन' },
  { code: '1098', category: 'SAFETY', en: 'Childline', hi: 'चाइल्डलाइन' }
];

export function GroundAuditPage({
  area,
  signedIn,
  onPickAreaClick,
  onNeedSignIn
}: {
  area: Area | null;
  signedIn: boolean;
  onPickAreaClick?: () => void;
  onNeedSignIn: () => void;
}) {
  const { t, locale } = useCT();
  const nodeId = area?.id ?? 'D144';

  const tasks = useAsync(
    () => get<{ tasks: GroundTask[] }>(`/api/v1/public/ground/tasks?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );
  const summary = useAsync(
    () => get<{ summary: SchemeSummaryRow[] }>(`/api/v1/public/scheme-checks/summary?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );

  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [verdict, setVerdict] = useState<(typeof VERDICTS)[number]>('REAL');
  const [observedPct, setObservedPct] = useState('100');
  const [comment, setComment] = useState('');
  const [verdictOk, setVerdictOk] = useState<string | null>(null);
  const [gps, setGps] = useState<{ lat: number; lng: number } | null>(null);
  const [gpsMsg, setGpsMsg] = useState<string | null>(null);
  const [mediaIds, setMediaIds] = useState<Array<{ id: string; name: string }>>([]);
  const [mediaBusy, setMediaBusy] = useState(false);
  const [mediaError, setMediaError] = useState<unknown>(null);

  const [schemeCode, setSchemeCode] = useState<string>(SCHEME_CODES[0].code);
  const [period, setPeriod] = useState('2026-Q4');
  const [outcome, setOutcome] = useState<(typeof SCHEME_OUTCOMES)[number]>('RECEIVED');
  const [moneyDemanded, setMoneyDemanded] = useState(false);
  const [schemeOk, setSchemeOk] = useState<string | null>(null);

  const activeTask =
    tasks.data?.tasks.find((item) => item.id === selectedTaskId) ??
    tasks.data?.tasks[0] ??
    null;

  const captureGroundGps = () => {
    if (!navigator.geolocation) {
      setGpsMsg(t('locGpsUnsupported'));
      return;
    }
    setGpsMsg(t('locGpsWaiting'));
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords = {
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6))
        };
        setGps(coords);
        setGpsMsg(`${t('groundGpsLocked')} (${coords.lat}, ${coords.lng})`);
      },
      () => setGpsMsg(t('locGpsDenied')),
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  const handleGroundFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []).slice(0, 4);
    if (!files.length) return;
    setMediaBusy(true);
    setMediaError(null);
    try {
      const uploaded: Array<{ id: string; name: string }> = [];
      for (const f of files) {
        const res = await uploadMedia(f, {
          purpose: 'GROUND_AUDIT',
          anonymous: !signedIn,
          ...(gps ? { location: gps } : {})
        });
        uploaded.push({ id: res.id, name: f.name });
      }
      setMediaIds((prev) => [...prev, ...uploaded].slice(0, 6));
    } catch (err) {
      setMediaError(err);
    } finally {
      setMediaBusy(false);
      e.target.value = '';
    }
  };

  const submitVerdict = useAction(async (e: FormEvent) => {
    e.preventDefault();
    if (!activeTask || !gps) return;
    setVerdictOk(null);
    const pct = Number(observedPct);
    const res = await post<{ id: string; distanceM: number | null; score: GroundScoreSummary }>('/api/v1/ground/reports', {
      taskId: activeTask.id,
      verdict,
      observedPct: Number.isFinite(pct) ? Math.max(0, Math.min(100, Math.round(pct))) : undefined,
      lat: gps.lat,
      lng: gps.lng,
      locationSource: 'GPS',
      mediaIds: mediaIds.map((m) => m.id),
      comment: comment.trim() || undefined
    });
    setComment('');
    setMediaIds([]);
    const distInfo = res.distanceM !== null ? ` · ${t('groundDistanceLabel')}: ${res.distanceM}m` : '';
    setVerdictOk(`${t('groundVerdictSent')} (${res.id}${distInfo})`);
    tasks.reload();
  });

  const submitScheme = useAction(async (e: FormEvent) => {
    e.preventDefault();
    setSchemeOk(null);
    const res = await post<{ id: string }>('/api/v1/scheme-checks', {
      schemeCode,
      villageNodeId: nodeId,
      period: period.trim() || '2026-Q4',
      outcome,
      moneyDemanded
    });
    setSchemeOk(`${t('schemeSent')} (${res.id})`);
    summary.reload();
  });

  return (
    <section id="ground" className="c-card c-card-ground" data-testid="ground-audit-panel">
      <div className="c-spread">
        <div>
          <h2>{t('groundAuditTitle')}</h2>
          <p className="small muted">{t('groundAuditHelp')}</p>
        </div>
        {onPickAreaClick && (
          <button type="button" className="secondary small" onClick={onPickAreaClick}>
            {t('areaChange')}
          </button>
        )}
      </div>

      <p className="small">
        <strong>{t('areaChosen')}:</strong> {area ? nameOf(area, locale) : 'D144'}
      </p>

      <div className="c-grid-2">
        <div className="c-step-block">
          <div className="c-step-head">
            <span className="c-step-num">1</span>
            <h3>{t('groundOpenTasks')}</h3>
          </div>
          <ErrorBox error={tasks.error} onRetry={tasks.reload} />
          {tasks.loading && !tasks.data && <Loading />}
          {tasks.data && !tasks.data.tasks.length && (
            <p className="small muted">{t('noRecordsYet')}</p>
          )}
          {tasks.data && tasks.data.tasks.length > 0 && (
            <ul className="c-list">
              {tasks.data.tasks.map((task) => {
                const isSelected = activeTask?.id === task.id;
                const scorePct =
                  task.published && task.realityScore !== null
                    ? Math.max(0, Math.min(100, Math.round(task.realityScore * 100)))
                    : 0;
                return (
                  <li key={task.id}>
                    <button
                      type="button"
                      className={`c-row${isSelected ? ' on' : ''}`}
                      onClick={() => {
                        setSelectedTaskId(task.id);
                        setVerdictOk(null);
                      }}
                    >
                      <span>
                        <strong>{task.subjectId} · {task.subjectType}</strong>
                        <span className="small">{t('groundPaperClaim')}: {task.paperClaim}</span>
                        <small className="muted">
                          {t('groundVerdictCount')}: {task.verdictCount} · {t('groundScoreLabel')}:{' '}
                          {task.published && task.realityScore !== null ? `${scorePct}% (${task.alertLevel})` : 'k < 3'}
                        </small>
                        {task.published && task.realityScore !== null && (
                          <progress className="c-progress" value={scorePct} max={100} />
                        )}
                      </span>
                      <span className="pill">{isSelected ? '✓' : '→'}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {activeTask && (
            <div className="c-section">
              <h3>{t('groundSubmitVerdict')}: {activeTask.subjectId}</h3>
              {!signedIn ? (
                <div className="c-subbox">
                  <p className="small">{t('groundSignInPrompt')}</p>
                  <button type="button" className="secondary small" onClick={onNeedSignIn}>
                    {t('signIn')}
                  </button>
                </div>
              ) : (
                <form onSubmit={(e) => void submitVerdict.run(e)}>
                  <label className="c-field">
                    <span>{t('groundVerdictSelect')}</span>
                    <select
                      className="c-input"
                      value={verdict}
                      onChange={(e) => setVerdict(e.target.value as (typeof VERDICTS)[number])}
                    >
                      {VERDICTS.map((v) => (
                        <option key={v} value={v}>{t(`verdict_${v}`)}</option>
                      ))}
                    </select>
                  </label>
                  <label className="c-field">
                    <span>{t('groundObservedPct')}</span>
                    <input
                      className="c-input"
                      type="number"
                      min={0}
                      max={100}
                      value={observedPct}
                      onChange={(e) => setObservedPct(e.target.value)}
                    />
                  </label>
                  <label className="c-field">
                    <span>{t('groundComment')}</span>
                    <textarea
                      className="c-input"
                      rows={2}
                      maxLength={500}
                      value={comment}
                      onChange={(e) => setComment(e.target.value)}
                    />
                  </label>
                  <div className="c-gps-bar" data-testid="ground-gps-bar">
                    <div>
                      <strong>{gps ? t('groundGpsLocked') : t('groundGpsRequired')}</strong>
                      {gpsMsg && <div className="small muted">{gpsMsg}</div>}
                    </div>
                    <button type="button" className="c-btn-primary small" onClick={captureGroundGps} data-testid="ground-gps-btn">
                      {gps ? t('locResyncGps') : t('groundGpsLockBtn')}
                    </button>
                  </div>
                  {!gps && <div className="c-warn-box">{t('groundGpsRequired')}</div>}
                  <label className="c-field">
                    <span>{t('groundMediaLabel')}</span>
                    <input
                      type="file"
                      className="c-input"
                      accept="image/jpeg,image/png,image/webp,video/mp4,video/webm"
                      multiple
                      disabled={mediaBusy}
                      data-testid="ground-media-input"
                      onChange={(e) => void handleGroundFiles(e)}
                    />
                    {mediaBusy && <small className="muted">{t('groundMediaUploading')}</small>}
                    {mediaIds.length > 0 && (
                      <div className="c-media-chips">
                        <span className="pill pill-ok">{t('groundMediaCount', { n: mediaIds.length })}</span>
                        {mediaIds.map((m) => (
                          <span key={m.id} className="c-media-chip">{m.name}</span>
                        ))}
                      </div>
                    )}
                  </label>
                  <ErrorBox error={submitVerdict.error ?? mediaError} />
                  {verdictOk && <p className="ok small" role="status">{verdictOk}</p>}
                  <button type="submit" className="c-full" disabled={submitVerdict.busy || mediaBusy || !gps} data-testid="ground-submit-btn">
                    {t('groundSubmitVerdict')}
                  </button>
                </form>
              )}
            </div>
          )}
        </div>

        <div className="c-step-block">
          <div className="c-step-head">
            <span className="c-step-num">2</span>
            <h3>{t('schemeCheckTitle')}</h3>
          </div>
          <p className="small muted">{t('schemeCheckHelp')}</p>
          {!signedIn ? (
            <div className="c-subbox">
              <p className="small">{t('groundSignInPrompt')}</p>
              <button type="button" className="secondary small" onClick={onNeedSignIn}>
                {t('signIn')}
              </button>
            </div>
          ) : (
            <form onSubmit={(e) => void submitScheme.run(e)}>
              <label className="c-field">
                <span>{t('schemeCodeLabel')}</span>
                <select className="c-input" value={schemeCode} onChange={(e) => setSchemeCode(e.target.value)}>
                  {SCHEME_CODES.map((s) => (
                    <option key={s.code} value={s.code}>
                      {locale === 'hi' ? s.hi : s.en} ({s.code})
                    </option>
                  ))}
                </select>
              </label>
              <label className="c-field">
                <span>{t('schemePeriodLabel')}</span>
                <input
                  className="c-input"
                  value={period}
                  required
                  minLength={4}
                  maxLength={20}
                  onChange={(e) => setPeriod(e.target.value)}
                />
              </label>
              <label className="c-field">
                <span>{t('schemeOutcomeLabel')}</span>
                <select
                  className="c-input"
                  value={outcome}
                  onChange={(e) => setOutcome(e.target.value as (typeof SCHEME_OUTCOMES)[number])}
                >
                  {SCHEME_OUTCOMES.map((o) => (
                    <option key={o} value={o}>{t(`outcome_${o}`)}</option>
                  ))}
                </select>
              </label>
              <label className="c-check">
                <input
                  type="checkbox"
                  checked={moneyDemanded}
                  onChange={(e) => setMoneyDemanded(e.target.checked)}
                />
                <span>{t('schemeMoneyDemanded')}</span>
              </label>
              <ErrorBox error={submitScheme.error} />
              {schemeOk && <p className="ok small" role="status">{schemeOk}</p>}
              <button type="submit" className="secondary c-full" disabled={submitScheme.busy}>
                {t('schemeSubmit')}
              </button>
            </form>
          )}

          <div className="c-section">
            <h3>{t('schemeSummaryTitle')}</h3>
            <ErrorBox error={summary.error} />
            {summary.loading && !summary.data && <Loading />}
            {!summary.data?.summary.length ? (
              <p className="small muted">{t('noRecordsYet')}</p>
            ) : (
              <ul className="c-list">
                {summary.data.summary.map((row, idx) => {
                  const key = SCHEME_OUTCOMES.includes(row.outcome as (typeof SCHEME_OUTCOMES)[number])
                    ? (`outcome_${row.outcome}` as CKey)
                    : null;
                  return (
                    <li key={`${row.schemeCode}-${row.outcome}-${idx}`} className="c-row-static">
                      <strong>{row.schemeCode} · {key ? t(key) : row.outcome}</strong>
                      <small className="muted">
                        {row.count} reports · {t('schemeMoneyDemanded')}: {row.moneyDemandedCount}
                      </small>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

export function TransparencyPage({
  area,
  onPickAreaClick,
  onSelectGuide
}: {
  area: Area | null;
  onPickAreaClick?: () => void;
  onSelectGuide?: (serviceId: string) => void;
}) {
  const { t, locale } = useCT();
  const nodeId = area?.id ?? 'D144';
  const score = useAsync(
    () =>
      get<{
        actionRecordsPublished: number;
        commendationsCount: number;
        recentMetrics: { date: string; filedCount: number }[];
      }>(`/api/v1/public/districts/${encodeURIComponent(nodeId)}`),
    [nodeId]
  );
  const actions = useAsync(
    () =>
      get<{
        actions: { id: string; sourceType: string; titleEn: string; titleHi: string; summaryEn: string; summaryHi: string; publishedAt: string }[];
      }>(`/api/v1/public/actions?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );
  const works = useAsync(
    () =>
      get<{
        works: { id: string; contractNumber: string; titleEn: string; titleHi: string; contractorName: string; valueInr: number; status: string }[];
      }>(`/api/v1/public/works?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );
  const unanswered = useAsync(
    () =>
      get<{
        unanswered: { id: string; referenceCode: string; channelKind: string; officialReference: string; daysOverdue: number }[];
      }>(`/api/v1/public/unanswered?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );
  const reps = useAsync(
    () =>
      get<{
        representatives: { id: string; areaNameEn: string; areaNameHi: string; nameEn: string; nameHi: string; officeTitle: string; partyCode: string | null }[];
      }>(`/api/v1/public/representatives?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );
  const hearings = useAsync(
    () =>
      get<{
        hearings: { id: string; titleEn: string; titleHi: string; place: string; startsAt: string; status: string }[];
      }>(`/api/v1/public/hearings?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );
  const promises = useAsync(
    () =>
      get<{
        promises: { id: string; madeByKind: string; text: string; dueOn: string; status: string }[];
      }>(`/api/v1/public/promises?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );
  const offices = useAsync(
    () =>
      get<{
        offices: { id: string; nameEn: string; nameHi: string; departmentEn: string; departmentHi: string }[];
      }>(`/api/v1/public/offices?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );

  const [selectedOffice, setSelectedOffice] = useState<string | null>(null);
  const [workGrounds, setWorkGrounds] = useState<Record<string, GroundScoreSummary>>({});
  const [openWorkId, setOpenWorkId] = useState<string | null>(null);
  const [workGroundError, setWorkGroundError] = useState<unknown>(null);
  const [transFilter, setTransFilter] = useState<
    'ALL' | 'TOP_ISSUES' | 'COMPLAINTS' | 'COMMENDATIONS' | 'PENALTIES_ACTIONS' | 'QUESTIONS_PROMISES' | 'OFFICIALS' | 'CRIME_JUDICIARY'
  >('ALL');

  const overview = useAsync(
    () =>
      get<{
        topIssues: Array<{
          rank: number;
          source: string;
          issueKey: string;
          titleEn: string;
          titleHi: string;
          departmentEn: string;
          departmentHi: string;
          totalCount: number;
          overdueCount: number;
          resolvedCount: number;
          avgResolutionHours: number | null;
        }>;
        recentComplaints: Array<{
          referenceCode: string;
          status: string;
          subject: string;
          summary: string;
          complainantType: string;
          department: string | null;
          createdAt: string;
        }>;
        commendations: Array<{ id: string; nodeId: string; note: string; createdAt: string }>;
        penalties: Array<{ kind: string; amountInr: number; orderReference: string; enteredAt: string }>;
        needs: Array<{ id: string; title: string; body: string; status: string; createdAt: string }>;
        summaries: {
          worksCount: number;
          worksValueInr: number;
          terminatedContracts: number;
          debarredContractors: number;
          bnsReportsTotal: number;
          bnsReportsActioned: number;
          judiciaryRequestsTotal: number;
          judiciaryRequestsActioned: number;
          trackedOfficials: number;
          declaredFinancialsCount: number;
          publicEvidenceTipsCount: number;
        };
      }>(`/api/v1/public/transparency/overview?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );

  async function toggleWorkGround(workId: string) {
    if (openWorkId === workId) {
      setOpenWorkId(null);
      return;
    }
    setOpenWorkId(workId);
    setWorkGroundError(null);
    try {
      const res = await get<{ tasks?: GroundScoreSummary[] }>(`/api/v1/public/works/${encodeURIComponent(workId)}/ground`);
      const summary: GroundScoreSummary = res.tasks?.[0] ?? {
        verdictCount: 0,
        realityScore: null,
        alertLevel: 'INSUFFICIENT',
        published: false
      };
      setWorkGrounds((prev) => ({ ...prev, [workId]: summary }));
    } catch (err) {
      setWorkGroundError(err);
    }
  }

  return (
    <section id="transparency" className="c-card">
      <div className="c-spread">
        <div>
          <h2>{t('transparency')}</h2>
          <p className="small muted">{t('transparencyHelp')}</p>
        </div>
        {onPickAreaClick && (
          <button type="button" className="secondary small" onClick={onPickAreaClick}>
            {t('areaChange')}
          </button>
        )}
      </div>

      <p className="small">
        <strong>{t('areaChosen')}:</strong> {area ? nameOf(area, locale) : 'D144'}
      </p>

      <div className="c-filter-bar" role="group" aria-label={t('transparency')} data-testid="transparency-filters">
        {([
          ['ALL', 'transFilterAll'],
          ['TOP_ISSUES', 'transTopIssues'],
          ['COMPLAINTS', 'transComplaintsFeed'],
          ['COMMENDATIONS', 'transCommendations'],
          ['PENALTIES_ACTIONS', 'transPenaltiesActions'],
          ['QUESTIONS_PROMISES', 'transPromisesNeeds'],
          ['OFFICIALS', 'transOfficialsSummary'],
          ['CRIME_JUDICIARY', 'transCrimeJudiciary']
        ] as const).map(([key, labelKey]) => (
          <button
            key={key}
            type="button"
            className={`c-filter-pill${transFilter === key ? ' on' : ''}`}
            onClick={() => setTransFilter(key)}
          >
            {t(labelKey)}
          </button>
        ))}
      </div>

      <div className="c-section" data-testid="public-scorecard">
        <h3>{t('districtScore')}</h3>
        <ErrorBox error={score.error ?? overview.error} onRetry={score.reload} />
        {score.loading && !score.data && <Loading />}
        {score.data && (
          <div className="c-kpi-grid">
            <div className="c-kpi">
              <div className="c-kpi-val">{score.data.actionRecordsPublished}</div>
              <div className="c-kpi-lbl">{t('actionRecords')}</div>
            </div>
            <div className="c-kpi">
              <div className="c-kpi-val">{overview.data?.commendations.length ?? score.data.commendationsCount}</div>
              <div className="c-kpi-lbl">{locale === 'hi' ? 'सराहनाएँ' : 'Commendations'}</div>
            </div>
            <div className="c-kpi">
              <div className="c-kpi-val">{overview.data?.summaries.worksCount ?? works.data?.works.length ?? 0}</div>
              <div className="c-kpi-lbl">{t('publicWorks')}</div>
            </div>
            <div className="c-kpi">
              <div className="c-kpi-val">{offices.data?.offices.length ?? 0}</div>
              <div className="c-kpi-lbl">{t('officesDirectory')}</div>
            </div>
            <div className="c-kpi">
              <div className="c-kpi-val">{overview.data?.summaries.trackedOfficials ?? 0}</div>
              <div className="c-kpi-lbl">{t('transOfficialsSummary')}</div>
            </div>
            <div className="c-kpi">
              <div className="c-kpi-val">{overview.data?.summaries.declaredFinancialsCount ?? 0}</div>
              <div className="c-kpi-lbl">{t('officialsDisclosures')}</div>
            </div>
          </div>
        )}
      </div>

      {(transFilter === 'ALL' || transFilter === 'TOP_ISSUES') && overview.data && overview.data.topIssues.length > 0 && (
        <div className="c-section" data-testid="transparency-top-issues">
          <h3>{t('transTopIssues')}</h3>
          <div className="c-table-wrap">
            <table className="c-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Source</th>
                  <th>Issue</th>
                  <th>Department</th>
                  <th>Total</th>
                  <th>Overdue</th>
                  <th>Resolved</th>
                </tr>
              </thead>
              <tbody>
                {overview.data.topIssues.map((it) => (
                  <tr key={`${it.source}-${it.issueKey}`}>
                    <td><span className="c-rank-badge">{it.rank}</span></td>
                    <td><span className="pill pill-info">{it.source}</span></td>
                    <td><strong>{locale === 'hi' ? it.titleHi : it.titleEn}</strong></td>
                    <td className="small muted">{locale === 'hi' ? it.departmentHi : it.departmentEn}</td>
                    <td><strong>{it.totalCount}</strong></td>
                    <td>{it.overdueCount}</td>
                    <td>{it.resolvedCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {(transFilter === 'ALL' || transFilter === 'COMPLAINTS') && overview.data && (
        <div className="c-section" data-testid="transparency-complaints-feed">
          <h3>{t('transComplaintsFeed')}</h3>
          {!overview.data.recentComplaints.length ? (
            <p className="muted small">{t('noRecordsYet')}</p>
          ) : (
            <ul className="c-list">
              {overview.data.recentComplaints.map((c) => (
                <li key={c.referenceCode} className="c-row-static">
                  <div className="c-spread">
                    <strong>{c.referenceCode} · {c.subject}</strong>
                    <span className="pill pill-info">{c.status}</span>
                  </div>
                  <small className="muted">
                    {c.complainantType}{c.department ? ` · ${c.department}` : ''} · {fmtDate(c.createdAt, locale)}
                  </small>
                  <span className="small">{c.summary}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {(transFilter === 'ALL' || transFilter === 'COMMENDATIONS') && overview.data && (
        <div className="c-section" data-testid="transparency-commendations">
          <h3>{t('transCommendations')}</h3>
          {!overview.data.commendations.length ? (
            <p className="muted small">{t('noRecordsYet')}</p>
          ) : (
            <ul className="c-list">
              {overview.data.commendations.map((cm) => (
                <li key={cm.id} className="c-row-static">
                  <span>{cm.note}</span>
                  <small className="muted">{cm.nodeId} · {fmtDate(cm.createdAt, locale)}</small>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {(transFilter === 'ALL' || transFilter === 'OFFICIALS' || transFilter === 'CRIME_JUDICIARY') && overview.data && (
        <div className="c-grid-2">
          <div className="c-section">
            <h3>{t('transOfficialsSummary')}</h3>
            <p className="small muted">{t('officialsOversightBadge')}</p>
            <dl className="c-facts small">
              <dt>Tracked Officials</dt><dd>{overview.data.summaries.trackedOfficials}</dd>
              <dt>Financial Declarations</dt><dd>{overview.data.summaries.declaredFinancialsCount}</dd>
              <dt>Public Evidence Tips</dt><dd>{overview.data.summaries.publicEvidenceTipsCount}</dd>
              <dt>Debarred Contractors</dt><dd>{overview.data.summaries.debarredContractors}</dd>
            </dl>
          </div>
          <div className="c-section">
            <h3>{t('transCrimeJudiciary')}</h3>
            <dl className="c-facts small">
              <dt>BNS 2023 Tips Logged</dt><dd>{overview.data.summaries.bnsReportsTotal}</dd>
              <dt>BNS Action Initiated</dt><dd>{overview.data.summaries.bnsReportsActioned}</dd>
              <dt>Legal Aid / Court Requests</dt><dd>{overview.data.summaries.judiciaryRequestsTotal}</dd>
              <dt>Courts / DLSA Actioned</dt><dd>{overview.data.summaries.judiciaryRequestsActioned}</dd>
            </dl>
          </div>
        </div>
      )}

      {(transFilter === 'ALL' || transFilter === 'PENALTIES_ACTIONS') && overview.data && overview.data.penalties.length > 0 && (
        <div className="c-section">
          <h3>{t('transPenaltiesActions')}</h3>
          <ul className="c-list">
            {overview.data.penalties.map((p, idx) => (
              <li key={`${p.orderReference}-${idx}`} className="c-row-static small">
                <strong>{p.kind} · ₹{p.amountInr.toLocaleString('en-IN')}</strong>
                <span className="muted">Order: {p.orderReference} · {fmtDate(p.enteredAt, locale)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="c-grid-2">
        <div className="c-section">
          <h3>{t('publicWorks')}</h3>
          <ErrorBox error={works.error ?? workGroundError} />
          {!works.data?.works.length ? (
            <p className="muted small">{t('noRecordsYet')}</p>
          ) : (
            <ul className="c-list">
              {works.data.works.map((w) => {
                const ground = workGrounds[w.id];
                const isExpanded = openWorkId === w.id;
                const scorePct =
                  ground?.published && ground.realityScore !== null
                    ? Math.max(0, Math.min(100, Math.round(ground.realityScore)))
                    : 0;
                return (
                  <li key={w.id} className="c-row-static">
                    <div className="c-spread">
                      <strong>{w.contractNumber} · {locale === 'hi' ? w.titleHi : w.titleEn}</strong>
                      <button
                        type="button"
                        className="link small"
                        onClick={() => void toggleWorkGround(w.id)}
                      >
                        {t('viewGroundStatus')} {isExpanded ? '▲' : '▼'}
                      </button>
                    </div>
                    <small className="muted">
                      {w.contractorName} · ₹{w.valueInr.toLocaleString('en-IN')} · {w.status}
                    </small>
                    {isExpanded && ground && (
                      <div className="c-subbox">
                        <span className="small">
                          <strong>{t('groundScoreLabel')}:</strong>{' '}
                          {ground.published && ground.realityScore !== null
                            ? `${scorePct}% (${ground.alertLevel})`
                            : 'k < 3'}{' '}
                          · {t('groundVerdictCount')}: {ground.verdictCount}
                        </span>
                        {ground.published && ground.realityScore !== null && (
                          <progress className="c-progress" value={scorePct} max={100} />
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="c-section">
          <h3>{t('officesDirectory')}</h3>
          <ErrorBox error={offices.error} />
          {!offices.data?.offices.length ? (
            <p className="muted small">{t('noRecordsYet')}</p>
          ) : (
            <ul className="c-list">
              {offices.data.offices.map((o) => (
                <li key={o.id}>
                  <button
                    type="button"
                    className={`c-row${selectedOffice === o.id ? ' on' : ''}`}
                    onClick={() => setSelectedOffice((cur) => (cur === o.id ? null : o.id))}
                  >
                    <span>
                      <strong>{nameOf(o, locale)}</strong>
                      <small className="muted">{locale === 'hi' ? o.departmentHi : o.departmentEn}</small>
                    </span>
                    <span className="muted small">{selectedOffice === o.id ? '▲' : '▼'}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {selectedOffice && (
            <OfficeCharterPage
              id={selectedOffice}
              onClose={() => setSelectedOffice(null)}
              onSelectGuide={onSelectGuide}
            />
          )}
        </div>
      </div>

      <div className="c-grid-2">
        <div className="c-section">
          <h3>{t('actionRecords')}</h3>
          <ErrorBox error={actions.error} />
          {!actions.data?.actions.length ? (
            <p className="muted small">{t('noRecordsYet')}</p>
          ) : (
            <ul className="c-list">
              {actions.data.actions.map((a) => (
                <li key={a.id} className="c-row-static">
                  <strong>{locale === 'hi' ? a.titleHi : a.titleEn}</strong>
                  <span className="small">{locale === 'hi' ? a.summaryHi : a.summaryEn}</span>
                  <small className="muted">{a.sourceType} · {fmtDate(a.publishedAt, locale)}</small>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="c-section">
          <h3>{t('unansweredLedger')}</h3>
          <ErrorBox error={unanswered.error} />
          {!unanswered.data?.unanswered.length ? (
            <p className="muted small">{t('noRecordsYet')}</p>
          ) : (
            <ul className="c-list">
              {unanswered.data.unanswered.map((u) => (
                <li key={u.id} className="c-row-static">
                  <strong>{u.channelKind}: {u.officialReference}</strong>
                  <small className="muted">{u.referenceCode} · {u.daysOverdue}d</small>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="c-grid-2">
        <div className="c-section">
          <h3>{t('representatives')}</h3>
          <ErrorBox error={reps.error} />
          {!reps.data?.representatives.length ? (
            <p className="muted small">{t('noRecordsYet')}</p>
          ) : (
            <ul className="c-list">
              {reps.data.representatives.map((r) => (
                <li key={r.id} className="c-row-static">
                  <strong>{locale === 'hi' ? r.nameHi : r.nameEn}</strong>
                  <small className="muted">
                    {r.officeTitle} ({locale === 'hi' ? r.areaNameHi : r.areaNameEn})
                    {r.partyCode ? ` · ${r.partyCode}` : ''}
                  </small>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="c-section">
          <h3>{t('hearingsAndPromises')}</h3>
          <ErrorBox error={hearings.error ?? promises.error} />
          {!hearings.data?.hearings.length && !promises.data?.promises.length ? (
            <p className="muted small">{t('noRecordsYet')}</p>
          ) : (
            <ul className="c-list">
              {hearings.data?.hearings.map((h) => (
                <li key={h.id} className="c-row-static">
                  <strong>{locale === 'hi' ? h.titleHi : h.titleEn}</strong>
                  <small className="muted">{h.place} · {fmtDate(h.startsAt, locale)} · {h.status}</small>
                </li>
              ))}
              {promises.data?.promises.map((p) => (
                <li key={p.id} className="c-row-static">
                  <span>{p.text}</span>
                  <small className="muted">{p.madeByKind} · {p.dueOn} · {p.status}</small>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}

export function EmergencyPublicPage({ area, onPickAreaClick }: { area: Area | null; onPickAreaClick?: () => void }) {
  const { t, locale } = useCT();
  const [category, setCategory] = useState<'MEDICAL' | 'FIRE' | 'POLICE' | 'DISASTER' | 'SAFETY'>('MEDICAL');
  const [dispatchedTo, setDispatchedTo] = useState<'112' | '108' | '100' | '101' | '1098'>('112');
  const [summary, setSummary] = useState('');
  const [sent, setSent] = useState<{ id: string; dispatchedTo: string } | null>(null);

  const [callState, setCallState] = useState<'IDLE' | 'CONNECTING' | 'MIC_ACTIVE' | 'FALLBACK_ACTIVE' | 'ENDED'>('IDLE');
  const [callSeconds, setCallSeconds] = useState(0);
  const [callGpsLabel, setCallGpsLabel] = useState<string>('');
  const [callRef, setCallRef] = useState<string | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    if (callState !== 'MIC_ACTIVE' && callState !== 'FALLBACK_ACTIVE') return;
    const id = window.setInterval(() => setCallSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [callState]);

  useEffect(() => {
    return () => {
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((tr) => tr.stop());
      }
    };
  }, []);

  const stopTracks = () => {
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((tr) => tr.stop());
      mediaStreamRef.current = null;
    }
  };

  const endWebCall = () => {
    stopTracks();
    setCallState('ENDED');
  };

  const startWebCall = async (targetCode: '112' | '108' | '100' | '101' | '1098') => {
    stopTracks();
    setDispatchedTo(targetCode);
    setCallSeconds(0);
    setCallRef(null);
    setCallState('CONNECTING');

    let coords: { lat: number; lng: number } | null = null;
    if (navigator.geolocation) {
      coords = await new Promise<{ lat: number; lng: number } | null>((resolve) => {
        navigator.geolocation.getCurrentPosition(
          (pos) => resolve({ lat: Number(pos.coords.latitude.toFixed(6)), lng: Number(pos.coords.longitude.toFixed(6)) }),
          () => resolve(null),
          { enableHighAccuracy: true, timeout: 4500 }
        );
      });
    }
    setCallGpsLabel(
      coords ? `${t('emergWebCallGpsShared')}: ${coords.lat}, ${coords.lng}` : t('emergWebCallGpsArea')
    );

    try {
      const dispatch = await post<{ id: string; dispatchedTo: string }>('/api/v1/emergency/dispatch', {
        nodeId: area?.id ?? 'D144',
        category,
        dispatchedTo: targetCode,
        locationConsent: Boolean(coords),
        ...(coords ? { lat: coords.lat, lng: coords.lng } : {}),
        summary: summary.trim() || `Live web/voice call initiated to helpline ${targetCode}`
      });
      setCallRef(dispatch.id);
      setSent({ id: dispatch.id, dispatchedTo: dispatch.dispatchedTo });
    } catch {
      /* Continue call bridge UI even if dispatch logging is rate-limited */
    }

    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = 440;
        gain.gain.value = 0.04;
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        setTimeout(() => {
          try { osc.stop(); void ctx.close(); } catch { /* noop */ }
        }, 400);
      }
    } catch { /* audio tone optional */ }

    if (navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function') {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        mediaStreamRef.current = stream;
        setCallState('MIC_ACTIVE');
        return;
      } catch {
        setCallState('FALLBACK_ACTIVE');
        return;
      }
    }
    setCallState('FALLBACK_ACTIVE');
  };

  const send = useAction(async (e: FormEvent) => {
    e.preventDefault();
    const res = await post<{ id: string; status: string; dispatchedTo: string }>('/api/v1/emergency/dispatch', {
      nodeId: area?.id ?? 'D144',
      category,
      dispatchedTo,
      locationConsent: false,
      summary
    });
    setSent(res);
    setSummary('');
  });

  const mm = String(Math.floor(callSeconds / 60)).padStart(2, '0');
  const ss = String(callSeconds % 60).padStart(2, '0');

  return (
    <section id="emergency" className="c-card c-card-emerg">
      <div className="c-spread">
        <div>
          <h2>{t('emergency')}</h2>
          <p className="small muted">{t('emergencyHelp')}</p>
        </div>
        {onPickAreaClick && (
          <button type="button" className="secondary small" onClick={onPickAreaClick}>
            {t('areaChange')}
          </button>
        )}
      </div>
      <p className="small">
        <strong>{t('areaChosen')}:</strong> {area ? nameOf(area, locale) : 'D144'}
      </p>

      {/* Direct Native Phone Calls (Mobile / App Dialer) + In-App Browser Web Call */}
      <div className="c-call-bar" data-testid="emergency-call-bar">
        <a href="tel:112" className="c-btn-call" data-testid="call-tel-112">
          {t('emergCall112')}
        </a>
        <a href="tel:108" className="c-btn-call c-btn-call-alt" data-testid="call-tel-108">
          {t('emergCall108')}
        </a>
        <a href={`tel:${dispatchedTo}`} className="c-btn-call c-btn-call-selected" data-testid="call-tel-selected">
          {t('emergCallSelected', { n: dispatchedTo })}
        </a>
        <button
          type="button"
          className="c-btn-webcall"
          data-testid="emerg-web-call-btn"
          onClick={() => void startWebCall(dispatchedTo)}
        >
          {t('emergWebCallBtn')}
        </button>
      </div>

      {callState !== 'IDLE' && (
        <div className="c-webcall-panel" role="region" aria-live="polite" data-testid="emerg-webcall-panel">
          <div className="c-webcall-head">
            <div>
              <strong>{t('emergWebCallTitle')} ({dispatchedTo})</strong>
              <div className="c-webcall-pulse small">
                {callState === 'CONNECTING' && t('emergWebCallConnecting')}
                {callState === 'MIC_ACTIVE' && t('emergWebCallMicActive')}
                {callState === 'FALLBACK_ACTIVE' && t('emergWebCallFallback')}
                {callState === 'ENDED' && t('emergWebCallEnded')}
              </div>
              {callGpsLabel && <small className="muted">{callGpsLabel}</small>}
              {callRef && <div className="small muted">Dispatch ID: {callRef}</div>}
            </div>
            <div className="c-gap-sm">
              <span className="c-webcall-timer">{mm}:{ss}</span>
              {(callState === 'CONNECTING' || callState === 'MIC_ACTIVE' || callState === 'FALLBACK_ACTIVE') && (
                <button type="button" className="danger small" onClick={endWebCall} data-testid="emerg-webcall-end">
                  {t('emergWebCallEndBtn')}
                </button>
              )}
              <a href={`tel:${dispatchedTo}`} className="c-btn-call c-btn-call-selected">
                {t('emergCallSelected', { n: dispatchedTo })}
              </a>
            </div>
          </div>
        </div>
      )}

      <div className="c-emerg-grid" role="group" aria-label={t('emergTarget')}>
        {HELPLINES.map((h) => (
          <button
            key={h.code}
            type="button"
            className={`c-emerg-tile${dispatchedTo === h.code ? ' on' : ''}`}
            onClick={() => {
              setDispatchedTo(h.code);
              setCategory(h.category);
            }}
          >
            <strong>{h.code}</strong>
            <span>{locale === 'hi' ? h.hi : h.en}</span>
          </button>
        ))}
      </div>

      <form onSubmit={(e) => void send.run(e)}>
        <div className="c-grid-2">
          <label className="c-field">
            <span>{t('emergCategory')}</span>
            <select className="c-input" value={category} onChange={(e) => setCategory(e.target.value as typeof category)}>
              <option value="MEDICAL">MEDICAL</option>
              <option value="FIRE">FIRE</option>
              <option value="POLICE">POLICE</option>
              <option value="DISASTER">DISASTER</option>
              <option value="SAFETY">SAFETY</option>
            </select>
          </label>
          <label className="c-field">
            <span>{t('emergTarget')}</span>
            <select className="c-input" value={dispatchedTo} onChange={(e) => setDispatchedTo(e.target.value as typeof dispatchedTo)}>
              <option value="112">112 (All-in-One Emergency)</option>
              <option value="108">108 (Ambulance)</option>
              <option value="100">100 (Police)</option>
              <option value="101">101 (Fire)</option>
              <option value="1098">1098 (Childline)</option>
            </select>
          </label>
        </div>
        <label className="c-field">
          <span>{t('emergSummary')}</span>
          <textarea
            className="c-input"
            name="emergencySummary"
            rows={3}
            required
            minLength={3}
            maxLength={1000}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
          />
        </label>
        <ErrorBox error={send.error} />
        {sent && (
          <p className="ok small" role="status">
            {t('emergSent')} ({sent.dispatchedTo} · {sent.id})
          </p>
        )}
        <button type="submit" className="danger c-full" disabled={send.busy}>
          {t('emergency')}
        </button>
      </form>
    </section>
  );
}

export function DropboxPublicPage() {
  const { t, locale } = useCT();
  const [category, setCategory] = useState<'CORRUPTION' | 'RETALIATION' | 'COVERUP' | 'COERCION' | 'OTHER'>('CORRUPTION');
  const [scopeLevel, setScopeLevel] = useState<'DISTRICT' | 'STATE' | 'NATIONAL'>('STATE');
  const [body, setBody] = useState('');
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);

  const [lookupSecret, setLookupSecret] = useState('');
  const [thread, setThread] = useState<{
    id: string;
    category: string;
    state: string;
    body: string;
    messages: { id: string; senderKind: string; body: string; createdAt: string }[];
  } | null>(null);
  const [followUp, setFollowUp] = useState('');

  const submit = useAction(async (e: FormEvent) => {
    e.preventDefault();
    const res = await post<{ id: string; receiptSecret: string }>('/api/v1/dropbox/reports', {
      category,
      scopeLevel,
      body
    });
    setCreatedSecret(res.receiptSecret);
    setLookupSecret(res.receiptSecret);
    setBody('');
  });

  const loadThread = useAction(async (e: FormEvent) => {
    e.preventDefault();
    setThread(await post('/api/v1/dropbox/thread', { receiptSecret: lookupSecret.trim() }));
  });

  const sendReply = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/dropbox/messages', { receiptSecret: lookupSecret.trim(), body: followUp });
    setFollowUp('');
    setThread(await post('/api/v1/dropbox/thread', { receiptSecret: lookupSecret.trim() }));
  });

  return (
    <section id="dropbox" className="c-card c-card-vault">
      <h2>{t('dropbox')}</h2>
      <p className="small muted">{t('dropboxHelp')}</p>

      <div className="c-grid-2">
        <form onSubmit={(e) => void submit.run(e)} className="c-step-block">
          <div className="c-step-head">
            <span className="c-step-num">1</span>
            <h3>{t('dropboxSubmit')}</h3>
          </div>
          <label className="c-field">
            <span>{t('feedbackCategory')}</span>
            <select className="c-input" value={category} onChange={(e) => setCategory(e.target.value as typeof category)}>
              <option value="CORRUPTION">CORRUPTION</option>
              <option value="RETALIATION">RETALIATION</option>
              <option value="COVERUP">COVERUP</option>
              <option value="COERCION">COERCION</option>
              <option value="OTHER">OTHER</option>
            </select>
          </label>
          <label className="c-field">
            <span>{t('dropboxScope')}</span>
            <select className="c-input" value={scopeLevel} onChange={(e) => setScopeLevel(e.target.value as typeof scopeLevel)}>
              <option value="STATE">STATE</option>
              <option value="NATIONAL">NATIONAL</option>
              <option value="DISTRICT">DISTRICT</option>
            </select>
          </label>
          <label className="c-field">
            <span>{t('dropboxBody')}</span>
            <textarea
              className="c-input"
              name="dropboxBody"
              rows={4}
              required
              minLength={10}
              maxLength={15000}
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
          </label>
          <ErrorBox error={submit.error} />
          <button type="submit" className="c-full" disabled={submit.busy}>
            {t('dropboxSubmit')}
          </button>
          {createdSecret && (
            <div className="c-receipt" data-testid="dropbox-receipt">
              <p className="small">{t('dropboxReceipt')}</p>
              <code>{createdSecret}</code>
            </div>
          )}
        </form>

        <div className="c-step-block">
          <div className="c-step-head">
            <span className="c-step-num">2</span>
            <h3>{t('dropboxLookup')}</h3>
          </div>
          <form className="c-inline-form" onSubmit={(e) => void loadThread.run(e)}>
            <input
              className="c-input"
              aria-label={t('dropboxLookup')}
              required
              minLength={43}
              maxLength={43}
              value={lookupSecret}
              onChange={(e) => setLookupSecret(e.target.value)}
              placeholder="43-char receipt"
            />
            <button type="submit" className="secondary" disabled={loadThread.busy}>
              {t('dropboxOpen')}
            </button>
          </form>
          <ErrorBox error={loadThread.error ?? sendReply.error} />
          {thread && (
            <div className="c-section">
              <p className="small">
                <strong>{thread.category}</strong> · {thread.state}
              </p>
              <p className="small">{thread.body}</p>
              <ul className="c-list">
                {thread.messages.map((m) => (
                  <li key={m.id} className="c-row-static">
                    <strong>{m.senderKind}</strong>
                    <span className="small">{m.body}</span>
                    <small className="muted">{fmtDate(m.createdAt, locale)}</small>
                  </li>
                ))}
              </ul>
              {thread.state !== 'CLOSED' && (
                <form className="c-inline-form" onSubmit={(e) => void sendReply.run(e)}>
                  <input
                    className="c-input"
                    aria-label={t('dropboxReply')}
                    required
                    minLength={2}
                    value={followUp}
                    onChange={(e) => setFollowUp(e.target.value)}
                  />
                  <button type="submit" disabled={sendReply.busy}>
                    {t('dropboxReply')}
                  </button>
                </form>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
