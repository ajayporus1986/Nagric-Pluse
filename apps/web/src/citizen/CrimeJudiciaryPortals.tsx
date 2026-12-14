/**
 * Two dedicated citizen-facing public portals requested by the user:
 *   1. CrimeBnsPortal (#crime): Report suspicious activities & crimes under BNS 2023
 *      (Bharatiya Nyaya Sanhita) in ANONYMOUS, SEMI_ANONYMOUS (sealed encrypted contact),
 *      or FULL_DETAILS (with Witness Protection option) across Police, Cyber 1930, ACB,
 *      NCB, EOW, DRI/DGGI, Forest, RPF, Women/Child 181, FSSAI, ULB & STF, with tracking.
 *   2. JudiciaryPortal (#judiciary): Citizen Judiciary Dashboard with Supreme Court,
 *      High Courts, District & Sessions, Consumer, Family, Commercial, Gram Nyayalaya,
 *      Lok Adalat & NALSA/DLSA (15100) metrics, pendency/disposal stats, statutory appeal
 *      overview, and Free Legal Aid / e-Courts / Certified Copy request portal.
 */
import { useEffect, useState, type FormEvent } from 'react';
import { api, get, post, solvePow } from '../api';
import { ErrorBox, useAction, useAsync } from '../components';
import { useCT } from './i18n';
import { LocationPicker, type PickerArea } from './LocationPicker';

// ===========================================================================
// 1. BNS 2023 Crime & Suspicious Activity Intelligence Portal
// ===========================================================================
interface CrimeMeta {
  chapters: { code: string; en: string; hi: string; sections: { code: string; en: string; hi: string }[] }[];
  departments: { code: string; helpline: string; en: string; hi: string }[];
  disclosureModes: readonly string[];
  urgencies: readonly string[];
}

interface CrimeReportView {
  id: string;
  referenceCode: string;
  area: { id: string; nameEn: string; nameHi: string };
  targetDepartment: string;
  disclosureMode: string;
  bnsChapter: string;
  bnsSection: string;
  urgency: string;
  subject: string;
  summary: string;
  status: string;
  assignedDepartmentRef: string | null;
  createdAt: string;
  timeline: { status: string; note: string | null; actorKind: string; at: string }[];
}

export function CrimeBnsPortal({
  activeArea,
  onAreaChanged
}: {
  activeArea: PickerArea;
  onAreaChanged: (area: PickerArea) => void;
}) {
  const { t, locale } = useCT();
  const label = (x: { nameEn: string; nameHi: string }) => (locale === 'hi' ? x.nameHi : x.nameEn);
  const [targetNodeId, setTargetNodeId] = useState(activeArea.id);
  const [pinCode, setPinCode] = useState('');
  const [postOffice, setPostOffice] = useState('');
  const [addressLine, setAddressLine] = useState('');
  const [gps, setGps] = useState<{ lat: number; lng: number } | null>(null);

  useEffect(() => {
    setTargetNodeId(activeArea.id);
  }, [activeArea.id]);

  const meta = useAsync(() => get<CrimeMeta>('/api/v1/crime/meta'), []);
  const dash = useAsync(
    () => get<{ kpis: { totalReports: number; actionedReports: number; urgentAlerts: number; protectedIdentityPct: number } }>(
      `/api/v1/crime/dashboard/public?nodeId=${encodeURIComponent(targetNodeId)}`
    ),
    [targetNodeId]
  );

  const [disclosureMode, setDisclosureMode] = useState<'ANONYMOUS' | 'SEMI_ANONYMOUS' | 'FULL_DETAILS'>('ANONYMOUS');
  const [targetDepartment, setTargetDepartment] = useState('STATE_POLICE');
  const [chapterCode, setChapterCode] = useState('CH_VI_ORGANISED_TERROR');
  const [sectionCode, setSectionCode] = useState('BNS 111');
  const [urgency, setUrgency] = useState('STANDARD');
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [suspectDescription, setSuspectDescription] = useState('');
  const [reporterAlias, setReporterAlias] = useState('');
  const [reporterName, setReporterName] = useState('');
  const [reporterContact, setReporterContact] = useState('');
  const [witnessProtection, setWitnessProtection] = useState(false);
  const [submitted, setSubmitted] = useState<{ id: string; referenceCode: string; receiptSecret: string } | null>(null);

  const [trackMode, setTrackMode] = useState<'ref' | 'secret'>('ref');
  const [trackRef, setTrackRef] = useState('');
  const [trackSecret, setTrackSecret] = useState('');
  const [tracked, setTracked] = useState<CrimeReportView | null>(null);
  const [followUpTip, setFollowUpTip] = useState('');

  const selectedChapter = meta.data?.chapters.find((c) => c.code === chapterCode) ?? meta.data?.chapters[0];

  const submitReport = useAction(async (e: FormEvent) => {
    e.preventDefault();
    const pow = await solvePow();
    const res = await api<{ id: string; referenceCode: string; receiptSecret: string }>(
      'POST',
      '/api/v1/crime/reports',
      {
        nodeId: targetNodeId,
        targetDepartment,
        disclosureMode,
        bnsChapter: chapterCode,
        bnsSection: sectionCode,
        urgency,
        subject,
        description,
        locale,
        ...(suspectDescription.trim() ? { suspectDescription: suspectDescription.trim() } : {}),
        ...(pinCode ? { pinCode } : {}),
        ...(postOffice ? { postOffice } : {}),
        ...(addressLine.trim() ? { addressLine: addressLine.trim() } : {}),
        ...(gps ? { location: gps } : {}),
        ...(disclosureMode !== 'ANONYMOUS' && reporterAlias.trim() ? { reporterAlias: reporterAlias.trim() } : {}),
        ...(disclosureMode === 'FULL_DETAILS' && reporterName.trim() ? { reporterName: reporterName.trim() } : {}),
        ...(disclosureMode !== 'ANONYMOUS' && reporterContact.trim() ? { reporterContact: reporterContact.trim() } : {}),
        ...(disclosureMode !== 'ANONYMOUS' ? { witnessProtectionRequested: witnessProtection } : {})
      },
      locale,
      pow ? { 'x-pow': pow } : undefined
    );
    setSubmitted(res);
    setTrackRef(res.referenceCode);
    setTrackSecret(res.receiptSecret);
    dash.reload();
  });

  const runTrack = useAction(async (e: FormEvent) => {
    e.preventDefault();
    // The reference code alone no longer opens a report: the receipt proves it
    // is yours. Reference codes are a visible sequence, so the code on its own
    // let anyone walk the corpus.
    const c =
      trackMode === 'ref'
        ? await get<CrimeReportView>(
            `/api/v1/crime/reports/lookup?referenceCode=${encodeURIComponent(trackRef.trim())}&secret=${encodeURIComponent(trackSecret.trim())}`
          )
        : await post<CrimeReportView>('/api/v1/crime/receipts/lookup', { secret: trackSecret.trim() });
    setTracked(c);
  });

  const sendFollowUp = useAction(async (e: FormEvent) => {
    e.preventDefault();
    if (!tracked || !trackSecret.trim()) return;
    await post(`/api/v1/crime/reports/${tracked.id}/follow-up`, { secret: trackSecret.trim(), tip: followUpTip.trim() });
    setFollowUpTip('');
    const updated = await get<CrimeReportView>(
      `/api/v1/crime/reports/lookup?referenceCode=${encodeURIComponent(tracked.referenceCode)}&secret=${encodeURIComponent(trackSecret.trim())}`
    );
    setTracked(updated);
  });

  return (
    <div className="c-stack" data-testid="crime-portal">
      <section className="c-card">
        <div className="c-spread">
          <div>
            <h2>{t('crimeTitle')}</h2>
            <p className="muted small">{t('crimeSubtitle')}</p>
          </div>
          <span className="pill">BNS 2023 · BNSS · 112 / 1930</span>
        </div>
        <div className="c-kpi-row">
          <div className="c-kpi-card"><span className="muted small">{t('crimeKpiTotal')}</span><strong>{dash.data?.kpis.totalReports ?? 0}</strong></div>
          <div className="c-kpi-card"><span className="muted small">{t('crimeKpiActioned')}</span><strong>{dash.data?.kpis.actionedReports ?? 0}</strong></div>
          <div className="c-kpi-card"><span className="muted small">{t('crimeKpiUrgent')}</span><strong>{dash.data?.kpis.urgentAlerts ?? 0}</strong></div>
          <div className="c-kpi-card"><span className="muted small">{t('crimeKpiProtected')}</span><strong>{dash.data?.kpis.protectedIdentityPct ?? 0}%</strong></div>
        </div>
      </section>

      <div className="c-split-main">
        <section className="c-card">
          <h3>{t('crimeFormTitle')}</h3>
          {submitted ? (
            <div className="c-filed" data-testid="crime-filed-card">
              <div className="c-tick" aria-hidden="true">✓</div>
              <h3>{t('crimeFiledTitle')}</h3>
              <p className="c-ref"><code>{submitted.referenceCode}</code></p>
              <div className="c-receipt">
                <strong>{t('receiptTitle')}</strong>
                <p className="small">{t('crimeReceiptHelp')}</p>
                <code>{submitted.receiptSecret}</code>
              </div>
              <button type="button" className="secondary" onClick={() => { setSubmitted(null); setSubject(''); setDescription(''); }}>
                {t('crimeFileAnother')}
              </button>
            </div>
          ) : (
            <form onSubmit={(e) => void submitReport.run(e)}>
              <fieldset className="c-who">
                <label className={`c-choice${disclosureMode === 'ANONYMOUS' ? ' on' : ''}`}>
                  <input type="radio" name="disclosure" checked={disclosureMode === 'ANONYMOUS'} onChange={() => setDisclosureMode('ANONYMOUS')} />
                  <span><strong>{t('crimeModeAnon')}</strong><small>{t('crimeModeAnonHelp')}</small></span>
                </label>
                <label className={`c-choice${disclosureMode === 'SEMI_ANONYMOUS' ? ' on' : ''}`}>
                  <input type="radio" name="disclosure" checked={disclosureMode === 'SEMI_ANONYMOUS'} onChange={() => setDisclosureMode('SEMI_ANONYMOUS')} />
                  <span><strong>{t('crimeModeSemi')}</strong><small>{t('crimeModeSemiHelp')}</small></span>
                </label>
                <label className={`c-choice${disclosureMode === 'FULL_DETAILS' ? ' on' : ''}`}>
                  <input type="radio" name="disclosure" checked={disclosureMode === 'FULL_DETAILS'} onChange={() => setDisclosureMode('FULL_DETAILS')} />
                  <span><strong>{t('crimeModeFull')}</strong><small>{t('crimeModeFullHelp')}</small></span>
                </label>
              </fieldset>

              <LocationPicker
                activeArea={activeArea}
                onAreaSelected={(a) => {
                  setTargetNodeId(a.id);
                  onAreaChanged(a);
                }}
                value={{ pinCode, postOffice, addressLine, location: gps }}
                onChange={(v) => {
                  setTargetNodeId(v.nodeId);
                  setPinCode(v.pinCode);
                  setPostOffice(v.postOffice);
                  setAddressLine(v.addressLine);
                  setGps(v.location);
                }}
              />

              <div className="c-two">
                <label className="c-field">
                  <span>{t('crimeDeptLabel')}</span>
                  <select className="c-input" value={targetDepartment} onChange={(e) => setTargetDepartment(e.target.value)} data-testid="crime-dept-select">
                    {(meta.data?.departments ?? []).map((d) => (
                      <option key={d.code} value={d.code}>{locale === 'hi' ? d.hi : d.en} ({d.helpline})</option>
                    ))}
                  </select>
                </label>
                <label className="c-field">
                  <span>{t('crimeUrgencyLabel')}</span>
                  <select className="c-input" value={urgency} onChange={(e) => setUrgency(e.target.value)}>
                    <option value="LOW">LOW — Intelligence / Suspicious Pattern</option>
                    <option value="STANDARD">STANDARD — Timely Investigation</option>
                    <option value="HIGH">HIGH — Active Crime / Organized Ring</option>
                    <option value="IMMEDIATE_THREAT">IMMEDIATE THREAT (Also Dial 112)</option>
                  </select>
                </label>
              </div>

              <div className="c-two">
                <label className="c-field">
                  <span>{t('crimeChapterLabel')}</span>
                  <select
                    className="c-input"
                    value={chapterCode}
                    onChange={(e) => {
                      const next = e.target.value;
                      setChapterCode(next);
                      const ch = meta.data?.chapters.find((x) => x.code === next);
                      if (ch?.sections[0]) setSectionCode(ch.sections[0].code);
                    }}
                  >
                    {(meta.data?.chapters ?? []).map((c) => (
                      <option key={c.code} value={c.code}>{locale === 'hi' ? c.hi : c.en}</option>
                    ))}
                  </select>
                </label>
                <label className="c-field">
                  <span>{t('crimeSectionLabel')}</span>
                  <select className="c-input" value={sectionCode} onChange={(e) => setSectionCode(e.target.value)}>
                    {(selectedChapter?.sections ?? []).map((s) => (
                      <option key={s.code} value={s.code}>{locale === 'hi' ? s.hi : s.en}</option>
                    ))}
                  </select>
                </label>
              </div>

              {disclosureMode !== 'ANONYMOUS' && (
                <div className="c-subbox">
                  <div className="c-two">
                    {disclosureMode === 'FULL_DETAILS' ? (
                      <label className="c-field">
                        <span>{t('crimeReporterName')}</span>
                        <input className="c-input" required maxLength={150} value={reporterName} onChange={(e) => setReporterName(e.target.value)} />
                      </label>
                    ) : (
                      <label className="c-field">
                        <span>{t('crimeReporterAlias')}</span>
                        <input className="c-input" maxLength={100} placeholder="e.g. Citizen-Alpha" value={reporterAlias} onChange={(e) => setReporterAlias(e.target.value)} />
                      </label>
                    )}
                    <label className="c-field">
                      <span>{t('crimeReporterContact')}</span>
                      <input className="c-input" required={disclosureMode === 'FULL_DETAILS'} maxLength={160} placeholder="Phone or email (encrypted)" value={reporterContact} onChange={(e) => setReporterContact(e.target.value)} />
                    </label>
                  </div>
                  <label className="c-check c-check-plain small">
                    <input type="checkbox" checked={witnessProtection} onChange={(e) => setWitnessProtection(e.target.checked)} />
                    <span>{t('crimeWitnessProtection')}</span>
                  </label>
                </div>
              )}

              <label className="c-field">
                <span>{t('subject')}</span>
                <input className="c-input" required minLength={3} maxLength={300} value={subject} onChange={(e) => setSubject(e.target.value)} data-testid="crime-subject-input" />
              </label>
              <label className="c-field">
                <span>{t('description')}</span>
                <textarea className="c-input" required minLength={10} maxLength={5000} rows={4} value={description} onChange={(e) => setDescription(e.target.value)} data-testid="crime-desc-input" />
              </label>
              <label className="c-field">
                <span>{t('crimeSuspectLabel')}</span>
                <input className="c-input" maxLength={2000} placeholder={t('crimeSuspectHelp')} value={suspectDescription} onChange={(e) => setSuspectDescription(e.target.value)} />
              </label>

              <ErrorBox error={submitReport.error} />
              <button type="submit" className="c-full danger" disabled={submitReport.busy} data-testid="crime-submit-btn">
                {submitReport.busy ? t('submitting') : t('crimeSubmitBtn')}
              </button>
            </form>
          )}
        </section>

        <section className="c-card">
          <h3>{t('crimeTrackTitle')}</h3>
          <div className="c-seg" role="tablist">
            <button type="button" role="tab" aria-selected={trackMode === 'ref'} className={trackMode === 'ref' ? 'on' : ''} onClick={() => setTrackMode('ref')}>{t('trackByRef')}</button>
            <button type="button" role="tab" aria-selected={trackMode === 'secret'} className={trackMode === 'secret' ? 'on' : ''} onClick={() => setTrackMode('secret')}>{t('trackByReceipt')}</button>
          </div>
          <form onSubmit={(e) => void runTrack.run(e)}>
            {trackMode === 'ref' ? (
              <>
                <label className="c-field">
                  <span>{t('trackByRef')}</span>
                  <input className="c-input" placeholder="BNS-D144-000001" value={trackRef} onChange={(e) => setTrackRef(e.target.value)} />
                </label>
                <label className="c-field">
                  <span>{t('trackByReceipt')}</span>
                  <input className="c-input" value={trackSecret} onChange={(e) => setTrackSecret(e.target.value)} />
                </label>
                <p className="muted small">{t('trackRefNeedsReceipt')}</p>
              </>
            ) : (
              <label className="c-field">
                <span>{t('trackByReceipt')}</span>
                <input className="c-input" value={trackSecret} onChange={(e) => setTrackSecret(e.target.value)} />
              </label>
            )}
            <ErrorBox error={runTrack.error} />
            <button type="submit" className="c-full secondary" disabled={runTrack.busy}>{t('trackGo')}</button>
          </form>

          {tracked && (
            <div className="c-section" data-testid="crime-tracked-card">
              <div className="c-spread">
                <strong>{tracked.bnsSection} — {tracked.subject}</strong>
                <span className="pill">{tracked.status}</span>
              </div>
              <p className="muted small">{tracked.referenceCode} · {tracked.targetDepartment} · {label(tracked.area)}</p>
              <p className="small">{tracked.summary}</p>
              {tracked.assignedDepartmentRef && <p className="small ok">{t('crimeUnitRef')}: {tracked.assignedDepartmentRef}</p>}
              <ol className="c-timeline">
                {tracked.timeline.map((ev, i) => (
                  <li key={i} className={i === tracked.timeline.length - 1 ? 'now' : ''}>
                    <span>{ev.status}{ev.note ? ` — ${ev.note}` : ''}</span>
                    <time className="muted small">{new Date(ev.at).toLocaleDateString(locale === 'hi' ? 'hi-IN' : 'en-IN')}</time>
                  </li>
                ))}
              </ol>
              {trackSecret.trim() && (
                <form onSubmit={(e) => void sendFollowUp.run(e)} className="c-section">
                  <label className="c-field">
                    <span>{t('crimeFollowUpLabel')}</span>
                    <textarea className="c-input" rows={2} required minLength={5} value={followUpTip} onChange={(e) => setFollowUpTip(e.target.value)} />
                  </label>
                  <button type="submit" className="small" disabled={sendFollowUp.busy}>{t('submit')}</button>
                </form>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

// ===========================================================================
// 2. Citizen Judiciary & Legal Aid Dashboard Portal
// ===========================================================================
interface CourtRow {
  id: string;
  area: { id: string; nameEn: string; nameHi: string };
  courtTier: string;
  code: string;
  nameEn: string;
  nameHi: string;
  complexAddress: string | null;
  helpline: string | null;
  ecourtsUrl: string | null;
  pendingCivil: number;
  pendingCriminal: number;
  disposedLast12m: number;
  oldestPendingYears: number;
  nextLokAdalat: string | null;
}

interface JudiciaryDashResp {
  kpis: {
    courtsCount: number;
    pendingCivil: number;
    pendingCriminal: number;
    disposedLast12m: number;
    clearanceRatePct: number;
    statutoryAppealsTotal: number;
    statutoryAppealsDecided: number;
    statutoryAppealsPending: number;
    legalAidRequestsTotal: number;
    legalAidResolved: number;
  };
  courts: CourtRow[];
}

export function JudiciaryPortal({
  activeArea,
  onAreaChanged
}: {
  activeArea: PickerArea;
  onAreaChanged: (area: PickerArea) => void;
}) {
  const { t, locale } = useCT();
  const label = (x: { nameEn: string; nameHi: string }) => (locale === 'hi' ? x.nameHi : x.nameEn);
  const [targetNodeId, setTargetNodeId] = useState(activeArea.id);
  const [pinCode, setPinCode] = useState('');
  const [addressLine, setAddressLine] = useState('');

  useEffect(() => {
    setTargetNodeId(activeArea.id);
  }, [activeArea.id]);

  const dash = useAsync(() => get<JudiciaryDashResp>(`/api/v1/judiciary/dashboard?nodeId=${encodeURIComponent(targetNodeId)}`), [targetNodeId]);

  const [courtId, setCourtId] = useState('');
  const [requestType, setRequestType] = useState('FREE_LEGAL_AID_DLSA');
  const [cnrNumber, setCnrNumber] = useState('');
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [createdReq, setCreatedReq] = useState<{ referenceCode: string; receiptSecret: string } | null>(null);
  const [trackRef, setTrackRef] = useState('');
  const [trackSecret, setTrackSecret] = useState('');
  const [tracked, setTracked] = useState<{ referenceCode: string; requestType: string; subject: string; status: string; note: string | null } | null>(null);

  const fileReq = useAction(async (e: FormEvent) => {
    e.preventDefault();
    const res = await post<{ referenceCode: string; receiptSecret: string }>('/api/v1/judiciary/requests', {
      nodeId: targetNodeId,
      requestType,
      subject,
      description,
      locale,
      ...(courtId ? { courtId } : {}),
      ...(cnrNumber.trim() ? { caseCnrNumber: cnrNumber.trim() } : {}),
      ...(pinCode ? { pinCode } : {}),
      ...(addressLine.trim() ? { addressLine: addressLine.trim() } : {})
    });
    setCreatedReq(res);
    setTrackRef(res.referenceCode);
    setTrackSecret(res.receiptSecret);
    dash.reload();
  });

  const lookupReq = useAction(async (e: FormEvent) => {
    e.preventDefault();
    const res = await get<{ referenceCode: string; requestType: string; subject: string; status: string; note: string | null }>(
      `/api/v1/judiciary/requests/lookup?referenceCode=${encodeURIComponent(trackRef.trim())}&secret=${encodeURIComponent(trackSecret.trim())}`
    );
    setTracked(res);
  });

  const k = dash.data?.kpis;

  return (
    <div className="c-stack" data-testid="judiciary-portal">
      <section className="c-card">
        <div className="c-spread">
          <div>
            <h2>{t('judTitle')}</h2>
            <p className="muted small">{t('judSubtitle')}</p>
          </div>
          <span className="pill">NALSA Legal Aid: 15100 · e-Courts NJDG</span>
        </div>
        <div className="c-kpi-row">
          <div className="c-kpi-card"><span className="muted small">{t('judKpiCourts')}</span><strong>{k?.courtsCount ?? 0}</strong></div>
          <div className="c-kpi-card"><span className="muted small">{t('judKpiPendingCivil')}</span><strong>{(k?.pendingCivil ?? 0).toLocaleString('en-IN')}</strong></div>
          <div className="c-kpi-card"><span className="muted small">{t('judKpiPendingCrim')}</span><strong>{(k?.pendingCriminal ?? 0).toLocaleString('en-IN')}</strong></div>
          <div className="c-kpi-card"><span className="muted small">{t('judKpiDisposed')}</span><strong>{(k?.disposedLast12m ?? 0).toLocaleString('en-IN')} ({k?.clearanceRatePct ?? 0}%)</strong></div>
          <div className="c-kpi-card"><span className="muted small">{t('judKpiAppeals')}</span><strong>{k?.statutoryAppealsDecided ?? 0}/{k?.statutoryAppealsTotal ?? 0}</strong></div>
        </div>
      </section>

      <div className="c-split-main">
        {/* Courts Directory & Pendency */}
        <section className="c-card">
          <h3>{t('judDirectoryTitle')}</h3>
          <p className="small muted">{t('judDirectoryHelp')}</p>
          <ErrorBox error={dash.error} onRetry={dash.reload} />
          <ul className="c-list">
            {(dash.data?.courts ?? []).map((ct) => (
              <li key={ct.id} className="c-row-static">
                <div>
                  <strong>{label(ct)}</strong>
                  <div className="small muted">{ct.courtTier.replace(/_/g, ' ')} · {ct.complexAddress ?? label(ct.area)}</div>
                  <div className="small">
                    Civil: {ct.pendingCivil.toLocaleString('en-IN')} · Criminal: {ct.pendingCriminal.toLocaleString('en-IN')} · 12m Disposed: {ct.disposedLast12m.toLocaleString('en-IN')}
                    {ct.nextLokAdalat ? ` · Next Lok Adalat: ${ct.nextLokAdalat}` : ''}
                  </div>
                </div>
                <div className="c-col-end">
                  {ct.helpline && <span className="pill">☎ {ct.helpline}</span>}
                  {ct.ecourtsUrl && (
                    <a href={ct.ecourtsUrl} target="_blank" rel="noreferrer" className="small">
                      e-Courts / Official ↗
                    </a>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>

        {/* Legal Aid (NALSA/DLSA), Certified Copy & Court Desk */}
        <section className="c-card">
          <h3>{t('judReqTitle')}</h3>
          <p className="small muted">{t('judReqHelp')}</p>
          {createdReq ? (
            <div className="c-filed" data-testid="jud-filed-card">
              <div className="c-tick" aria-hidden="true">✓</div>
              <h3>{t('judFiledTitle')}</h3>
              <p className="c-ref"><code>{createdReq.referenceCode}</code></p>
              <button type="button" className="secondary" onClick={() => { setCreatedReq(null); setSubject(''); setDescription(''); }}>
                {t('fileAnother')}
              </button>
            </div>
          ) : (
            <form onSubmit={(e) => void fileReq.run(e)}>
              <LocationPicker
                activeArea={activeArea}
                onAreaSelected={(a) => {
                  setTargetNodeId(a.id);
                  onAreaChanged(a);
                }}
                value={{ pinCode, postOffice: '', addressLine, location: null }}
                onChange={(v) => {
                  setTargetNodeId(v.nodeId);
                  setPinCode(v.pinCode);
                  setAddressLine(v.addressLine);
                }}
                compact
              />
              <label className="c-field">
                <span>{t('judReqType')}</span>
                <select className="c-input" value={requestType} onChange={(e) => setRequestType(e.target.value)}>
                  <option value="FREE_LEGAL_AID_DLSA">Free Legal Aid & Panel Advocate (NALSA / DLSA 15100)</option>
                  <option value="LOK_ADALAT_REFERRAL">Lok Adalat Pre-Litigation Settlement Referral</option>
                  <option value="CERTIFIED_COPY_DELAY">Certified Copy Issue Delay (Administrative Desk)</option>
                  <option value="ECOURTS_FILING_HELP">e-Courts e-Filing / Virtual Hearing / CNR Help</option>
                  <option value="COURT_INFRASTRUCTURE">Court Complex Accessibility, Washrooms & Drinking Water</option>
                  <option value="VICTIM_COMPENSATION_BNS">Victim Compensation Scheme Application (BNSS §396)</option>
                </select>
              </label>
              <div className="c-two">
                <label className="c-field">
                  <span>{t('judCourtOptional')}</span>
                  <select className="c-input" value={courtId} onChange={(e) => setCourtId(e.target.value)}>
                    <option value="">{t('departmentNone')}</option>
                    {(dash.data?.courts ?? []).map((c) => <option key={c.id} value={c.id}>{label(c)}</option>)}
                  </select>
                </label>
                <label className="c-field">
                  <span>{t('judCnrLabel')}</span>
                  <input className="c-input" maxLength={32} placeholder="e.g. UPGB010012342026" value={cnrNumber} onChange={(e) => setCnrNumber(e.target.value)} />
                </label>
              </div>
              <label className="c-field">
                <span>{t('subject')}</span>
                <input className="c-input" required minLength={3} maxLength={300} value={subject} onChange={(e) => setSubject(e.target.value)} />
              </label>
              <label className="c-field">
                <span>{t('description')}</span>
                <textarea className="c-input" required minLength={5} maxLength={4000} rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
              </label>
              <ErrorBox error={fileReq.error} />
              <button type="submit" className="c-full" disabled={fileReq.busy} data-testid="jud-submit-btn">{t('submit')}</button>
            </form>
          )}

          <form onSubmit={(e) => void lookupReq.run(e)} className="c-section">
            <h4>{t('judTrackTitle')}</h4>
            <div className="c-inline-form">
              <input className="c-input" placeholder="JUD-D144-000001" value={trackRef} onChange={(e) => setTrackRef(e.target.value)} />
              <input className="c-input" aria-label={t('trackByReceipt')} placeholder={t('trackByReceipt')} value={trackSecret} onChange={(e) => setTrackSecret(e.target.value)} />
              <button type="submit" className="secondary" disabled={lookupReq.busy}>{t('trackGo')}</button>
            </div>
            <p className="muted small">{t('trackRefNeedsReceipt')}</p>
            <ErrorBox error={lookupReq.error} />
            {tracked && (
              <div className="c-subbox">
                <div className="c-spread"><strong>{tracked.subject}</strong><span className="pill">{tracked.status}</span></div>
                <p className="muted small">{tracked.referenceCode} · {tracked.requestType}</p>
                {tracked.note && <p className="small">{tracked.note}</p>}
              </div>
            )}
          </form>
        </section>
      </div>
    </div>
  );
}
