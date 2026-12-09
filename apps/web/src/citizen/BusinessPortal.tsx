/**
 * Dedicated Business, Startups, Traders & MSME Ease-of-Doing-Business Portal (`#business` tab).
 *
 * Completely isolated from citizen civic complaints at DB, workflow, and UI level:
 *   - Public Ease-of-Doing-Business & SLA KPIs Dashboard
 *   - Dedicated Business/MSME Filing with PIN/Address/GPS/LocationPicker, Enterprise Type,
 *     Category (Tax/GST, Income Tax, Customs/DGFT, Municipal License, Pollution NOC, Fire NOC,
 *     Land/Industrial Estate, Power, Labour/EPFO, MSEFC Delayed Payment), Financial Impact (INR),
 *     GSTIN / Udyam / Trade License / CIN fields & Friction reporting
 *   - Live BIZ-... Tracker + Receipt Secret Tracker + Officer Clarification Reply + Closure Confirmation
 *   - Signed-in Business Profiles & My Business Cases list
 */
import { useEffect, useState, type FormEvent } from 'react';
import { api, get, post, solvePow } from '../api';
import { ErrorBox, useAction, useAsync } from '../components';
import { useCT } from './i18n';
import { LocationPicker, type PickerArea } from './LocationPicker';

interface BizMeta {
  enterpriseTypes: readonly string[];
  categories: { code: string; slaDays: number; en: string; hi: string }[];
  statuses: readonly string[];
  priorities: readonly string[];
}

interface BizDashboard {
  kpis: {
    totalCases: number;
    resolvedCases: number;
    overdueCases: number;
    avgResolutionDays: number | null;
    financialImpactTotalInr: number;
  };
  byCategory: { category: string; total: number; resolved: number }[];
}

interface BizCaseView {
  id: string;
  referenceCode: string;
  area: { id: string; nameEn: string; nameHi: string };
  enterpriseName: string;
  enterpriseType: string;
  category: string;
  priority: string;
  subject: string;
  summary: string;
  status: string;
  slaDays: number;
  slaDueAt: string;
  pinCode: string | null;
  postOffice: string | null;
  financialImpactInr: number | null;
  inspectionDate: string | null;
  clarificationPrompt: string | null;
  clarificationReply: string | null;
  resolutionNote: string | null;
  closureConfirmed: boolean | null;
  createdAt: string;
  timeline: { status: string; at: string; note: string | null; actorKind: string }[];
}

interface EntityOpt {
  id: string;
  entityLevel: string;
  nameEn: string;
  nameHi: string;
}

interface ServiceOpt {
  id: string;
  nameEn: string;
  nameHi: string;
  departmentEn: string;
  departmentHi: string;
  slaDays: number;
}

export function BusinessPortal({
  activeArea,
  signedIn,
  onAreaChanged,
  onNeedSignIn
}: {
  activeArea: PickerArea;
  signedIn: boolean;
  onAreaChanged: (area: PickerArea) => void;
  onNeedSignIn: () => void;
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

  const meta = useAsync(() => get<BizMeta>('/api/v1/business/meta'), []);
  const dash = useAsync(() => get<BizDashboard>(`/api/v1/business/dashboard/public?nodeId=${encodeURIComponent(targetNodeId)}`), [targetNodeId]);
  const entities = useAsync(() => get<{ entities: EntityOpt[] }>(`/api/v1/public/entities?nodeId=${encodeURIComponent(targetNodeId)}`), [targetNodeId]);
  const services = useAsync(() => get<{ services: ServiceOpt[] }>(`/api/v1/public/services?nodeId=${encodeURIComponent(targetNodeId)}`), [targetNodeId]);
  const myCases = useAsync(
    () => (signedIn ? get<{ cases: { id: string; referenceCode: string; enterpriseName: string; category: string; subject: string; status: string; slaDueAt: string }[] }>('/api/v1/business/my-cases') : Promise.resolve({ cases: [] })),
    [signedIn]
  );

  // Form state
  const [anonymous, setAnonymous] = useState(!signedIn);
  const [enterpriseName, setEnterpriseName] = useState('');
  const [enterpriseType, setEnterpriseType] = useState('MICRO');
  const [category, setCategory] = useState('TAX_GST');
  const [priority, setPriority] = useState('NORMAL');
  const [sectorFormality, setSectorFormality] = useState('MSME');
  const [operatingContext, setOperatingContext] = useState('AUTHORITY_UNIT');
  const [gstin, setGstin] = useState('');
  const [udyamNumber, setUdyamNumber] = useState('');
  const [tradeLicenseNumber, setTradeLicenseNumber] = useState('');
  const [entityId, setEntityId] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [financialImpact, setFinancialImpact] = useState('');
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [frictionOccurred, setFrictionOccurred] = useState(false);
  const [frictionOther, setFrictionOther] = useState('');
  const [filedResult, setFiledResult] = useState<{ id: string; referenceCode: string; receiptSecret: string } | null>(null);

  // Tracker state
  const [trackRef, setTrackRef] = useState('');
  const [trackSecret, setTrackSecret] = useState('');
  const [trackMode, setTrackMode] = useState<'ref' | 'secret'>('ref');
  const [tracked, setTracked] = useState<BizCaseView | null>(null);
  const [clarReply, setClarReply] = useState('');
  const [closureNote, setClosureNote] = useState('');

  const fileCase = useAction(async (e: FormEvent) => {
    e.preventDefault();
    const useAnon = !signedIn || anonymous;
    let pow: string | null = null;
    if (useAnon) pow = await solvePow();
    const payload = {
      nodeId: targetNodeId,
      anonymous: useAnon,
      enterpriseName,
      enterpriseType,
      category,
      priority,
      subject,
      description,
      locale,
      ...(entityId ? { entityId } : {}),
      ...(serviceId ? { serviceId } : {}),
      ...(financialImpact.trim() ? { financialImpactInr: Number(financialImpact) } : {}),
      ...(pinCode ? { pinCode } : {}),
      ...(postOffice ? { postOffice } : {}),
      ...(addressLine.trim() ? { addressLine: addressLine.trim() } : {}),
      ...(gps ? { location: gps } : {}),
      businessProfile: {
        sectorFormality,
        operatingContext,
        ...(gstin.trim() ? { gstin: gstin.trim() } : {}),
        ...(udyamNumber.trim() ? { udyamNumber: udyamNumber.trim() } : {}),
        ...(tradeLicenseNumber.trim() ? { tradeLicenseNumber: tradeLicenseNumber.trim() } : {})
      },
      ...(frictionOccurred
        ? { frictionReport: { occurred: true, reasonCodes: ['OTHER'], otherText: frictionOther.trim() || 'Inspection / approval friction reported' } }
        : {})
    };
    const res = await api<{ id: string; referenceCode: string; receiptSecret: string }>(
      'POST', '/api/v1/business/cases', payload, locale, pow ? { 'x-pow': pow } : {}
    );
    setFiledResult(res);
    setTrackRef(res.referenceCode);
    setTrackSecret(res.receiptSecret);
    dash.reload();
    if (signedIn) myCases.reload();
  });

  const runTrack = useAction(async (e: FormEvent) => {
    e.preventDefault();
    if (trackMode === 'ref') {
      const c = await get<BizCaseView>(`/api/v1/business/cases/lookup?referenceCode=${encodeURIComponent(trackRef.trim())}&secret=${encodeURIComponent(trackSecret.trim())}`);
      setTracked(c);
    } else {
      const c = await post<BizCaseView>('/api/v1/business/receipts/lookup', { secret: trackSecret.trim() });
      setTracked(c);
    }
  });

  const sendClarification = useAction(async (e: FormEvent) => {
    e.preventDefault();
    if (!tracked) return;
    await post(`/api/v1/business/cases/${tracked.id}/clarification`, {
      replyText: clarReply.trim(),
      ...(trackSecret.trim() ? { receiptSecret: trackSecret.trim() } : {})
    });
    setClarReply('');
    const updated = await get<BizCaseView>(`/api/v1/business/cases/lookup?referenceCode=${encodeURIComponent(tracked.referenceCode)}&secret=${encodeURIComponent(trackSecret.trim())}`);
    setTracked(updated);
  });

  const answerClosure = useAction(async (confirmed: boolean) => {
    if (!tracked) return;
    await post(`/api/v1/business/cases/${tracked.id}/confirm-closure`, {
      confirmed,
      ...(closureNote.trim() ? { note: closureNote.trim() } : {}),
      ...(trackSecret.trim() ? { receiptSecret: trackSecret.trim() } : {})
    });
    const updated = await get<BizCaseView>(`/api/v1/business/cases/lookup?referenceCode=${encodeURIComponent(tracked.referenceCode)}&secret=${encodeURIComponent(trackSecret.trim())}`);
    setTracked(updated);
  });

  const k = dash.data?.kpis;

  return (
    <div className="c-stack" data-testid="business-portal">
      {/* Ease-of-Doing-Business & MSME KPI Dashboard */}
      <section className="c-card">
        <div className="c-spread">
          <div>
            <h2>{t('bizTitle')}</h2>
            <p className="muted small">{t('bizSubtitle')}</p>
          </div>
          <span className="pill">{t('bizIsolatedBadge')}</span>
        </div>
        <div className="c-kpi-row">
          <div className="c-kpi-card">
            <span className="muted small">{t('bizKpiTotal')}</span>
            <strong>{k?.totalCases ?? 0}</strong>
          </div>
          <div className="c-kpi-card">
            <span className="muted small">{t('bizKpiResolved')}</span>
            <strong>{k?.resolvedCases ?? 0}</strong>
          </div>
          <div className="c-kpi-card">
            <span className="muted small">{t('bizKpiOverdue')}</span>
            <strong>{k?.overdueCases ?? 0}</strong>
          </div>
          <div className="c-kpi-card">
            <span className="muted small">{t('bizKpiImpact')}</span>
            <strong>₹{(k?.financialImpactTotalInr ?? 0).toLocaleString('en-IN')}</strong>
          </div>
        </div>
      </section>

      <div className="c-split-main">
        {/* Left: Dedicated MSME / Business Filing Studio */}
        <section className="c-card">
          <h3>{t('bizFormTitle')}</h3>
          <p className="small muted">{t('bizFormHelp')}</p>

          {filedResult ? (
            <div className="c-filed" data-testid="biz-filed-card">
              <div className="c-tick" aria-hidden="true">✓</div>
              <h3>{t('bizFiledTitle')}</h3>
              <p className="c-ref"><code>{filedResult.referenceCode}</code></p>
              <div className="c-receipt">
                <strong>{t('receiptTitle')}</strong>
                <p className="small">{t('receiptHelp')}</p>
                <code>{filedResult.receiptSecret}</code>
              </div>
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setFiledResult(null);
                  setSubject('');
                  setDescription('');
                }}
              >
                {t('bizFileAnother')}
              </button>
            </div>
          ) : (
            <form onSubmit={(e) => void fileCase.run(e)}>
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
                  <span>{t('bizEnterpriseName')}</span>
                  <input className="c-input" required minLength={2} maxLength={200} value={enterpriseName} onChange={(e) => setEnterpriseName(e.target.value)} data-testid="biz-enterprise-name" />
                </label>
                <label className="c-field">
                  <span>{t('bizEnterpriseType')}</span>
                  <select className="c-input" value={enterpriseType} onChange={(e) => setEnterpriseType(e.target.value)}>
                    {(meta.data?.enterpriseTypes ?? ['MICRO', 'SMALL', 'MEDIUM', 'STARTUP', 'TRADER', 'STREET_VENDOR', 'COOPERATIVE', 'LARGE_INDUSTRY', 'OTHER']).map((et) => (
                      <option key={et} value={et}>{et.replace(/_/g, ' ')}</option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="c-two">
                <label className="c-field">
                  <span>{t('bizCategory')}</span>
                  <select className="c-input" value={category} onChange={(e) => setCategory(e.target.value)} data-testid="biz-category-select">
                    {(meta.data?.categories ?? []).map((c) => (
                      <option key={c.code} value={c.code}>
                        {locale === 'hi' ? c.hi : c.en} ({c.slaDays}d SLA)
                      </option>
                    ))}
                  </select>
                </label>
                <label className="c-field">
                  <span>{t('bizPriority')}</span>
                  <select className="c-input" value={priority} onChange={(e) => setPriority(e.target.value)}>
                    <option value="LOW">LOW</option>
                    <option value="NORMAL">NORMAL</option>
                    <option value="HIGH">HIGH — Production / Cashflow Blocked</option>
                    <option value="URGENT">URGENT — Notice / Sealing / Export Hold</option>
                  </select>
                </label>
              </div>

              <div className="c-two">
                <label className="c-field">
                  <span>{t('departmentOrMinistry')}</span>
                  <select className="c-input" value={entityId} onChange={(e) => setEntityId(e.target.value)}>
                    <option value="">{t('departmentNone')}</option>
                    {entities.data?.entities.map((en) => <option key={en.id} value={en.id}>{label(en)} ({en.entityLevel})</option>)}
                  </select>
                </label>
                <label className="c-field">
                  <span>{t('service')}</span>
                  <select className="c-input" value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
                    <option value="">{t('serviceNone')}</option>
                    {services.data?.services.map((s) => (
                      <option key={s.id} value={s.id}>{label(s)} · {s.slaDays}d</option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="c-two">
                <label className="c-field">
                  <span>{t('udyamNumber')}</span>
                  <input className="c-input" maxLength={30} placeholder="UDYAM-UP-00-0000000" value={udyamNumber} onChange={(e) => setUdyamNumber(e.target.value)} />
                </label>
                <label className="c-field">
                  <span>{t('gstin')}</span>
                  <input className="c-input" maxLength={20} placeholder="22AAAAA0000A1Z5" value={gstin} onChange={(e) => setGstin(e.target.value)} />
                </label>
              </div>

              <div className="c-two">
                <label className="c-field">
                  <span>{t('tradeLicenseNumber')}</span>
                  <input className="c-input" maxLength={60} value={tradeLicenseNumber} onChange={(e) => setTradeLicenseNumber(e.target.value)} />
                </label>
                <label className="c-field">
                  <span>{t('bizImpactInr')}</span>
                  <input className="c-input" type="number" min={0} step="100" placeholder="e.g. 250000" value={financialImpact} onChange={(e) => setFinancialImpact(e.target.value)} />
                </label>
              </div>

              <div className="c-two">
                <label className="c-field">
                  <span>{t('sectorFormality')}</span>
                  <select className="c-input" value={sectorFormality} onChange={(e) => setSectorFormality(e.target.value)}>
                    <option value="ORGANIZED">Registered / Organized Corporate</option>
                    <option value="MSME">MSME (Udyam Registered)</option>
                    <option value="UNORGANIZED">Unorganized / Small Trader</option>
                    <option value="HOME_BASED">Home-based / Cottage Unit</option>
                  </select>
                </label>
                <label className="c-field">
                  <span>{t('operatingContext')}</span>
                  <select className="c-input" value={operatingContext} onChange={(e) => setOperatingContext(e.target.value)}>
                    <option value="AUTHORITY_UNIT">Industrial Area / Authority Unit</option>
                    <option value="SHOP_ESTABLISHMENT">Shop / Commercial Market</option>
                    <option value="SEZ_UNIT">SEZ / Export Processing Unit</option>
                    <option value="IT_PARK_STPI">IT Park / STPI Unit</option>
                    <option value="STREET_VENDOR">Street Vendor / Haat</option>
                  </select>
                </label>
              </div>

              <label className="c-field">
                <span>{t('subject')}</span>
                <input className="c-input" required minLength={3} maxLength={300} value={subject} onChange={(e) => setSubject(e.target.value)} data-testid="biz-subject-input" />
              </label>
              <label className="c-field">
                <span>{t('description')}</span>
                <textarea className="c-input" required minLength={5} maxLength={5000} rows={4} value={description} onChange={(e) => setDescription(e.target.value)} data-testid="biz-desc-input" />
              </label>

              <label className="c-check c-check-plain small">
                <input type="checkbox" checked={frictionOccurred} onChange={(e) => setFrictionOccurred(e.target.checked)} />
                <span>{t('frictionToggle')}</span>
              </label>
              {frictionOccurred && (
                <label className="c-field">
                  <span>{t('frictionOther')}</span>
                  <input className="c-input" maxLength={500} value={frictionOther} onChange={(e) => setFrictionOther(e.target.value)} />
                </label>
              )}

              <label className="c-check small">
                <input type="checkbox" checked={!signedIn || anonymous} disabled={!signedIn} onChange={(e) => setAnonymous(e.target.checked)} />
                <span>
                  {signedIn ? t('bizFileAnonymous') : t('bizAnonFallbackNotice')}
                  {!signedIn && (
                    <>
                      {' '}
                      <button type="button" className="link" onClick={onNeedSignIn}>{t('signIn')}</button>
                    </>
                  )}
                </span>
              </label>

              <ErrorBox error={fileCase.error} />
              <button type="submit" className="c-full" disabled={fileCase.busy} data-testid="biz-submit-btn">
                {fileCase.busy ? t('submitting') : t('bizSubmitBtn')}
              </button>
            </form>
          )}
        </section>

        {/* Right: Business Tracker + Clarification + My Business Cases */}
        <section className="c-card">
          <h3>{t('bizTrackTitle')}</h3>
          <div className="c-seg" role="tablist">
            <button type="button" role="tab" aria-selected={trackMode === 'ref'} className={trackMode === 'ref' ? 'on' : ''} onClick={() => setTrackMode('ref')}>{t('trackByRef')}</button>
            <button type="button" role="tab" aria-selected={trackMode === 'secret'} className={trackMode === 'secret' ? 'on' : ''} onClick={() => setTrackMode('secret')}>{t('trackByReceipt')}</button>
          </div>
          <form onSubmit={(e) => void runTrack.run(e)}>
            {trackMode === 'ref' ? (
              <>
                <label className="c-field">
                  <span>{t('trackByRef')}</span>
                  <input className="c-input" placeholder="BIZ-D144-000001" value={trackRef} onChange={(e) => setTrackRef(e.target.value)} />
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
            <div className="c-section" data-testid="biz-tracked-card">
              <div className="c-spread">
                <strong>{tracked.enterpriseName} — {tracked.subject}</strong>
                <span className="pill">{tracked.status}</span>
              </div>
              <p className="muted small">{tracked.referenceCode} · {tracked.category} · {label(tracked.area)}</p>
              <p className="small">{tracked.summary}</p>
              {tracked.clarificationPrompt && (
                <div className="c-closure">
                  <strong>{t('bizClarificationRequested')}</strong>
                  <p className="small">{tracked.clarificationPrompt}</p>
                  {tracked.status === 'CLARIFICATION_REQUESTED' && (
                    <form onSubmit={(e) => void sendClarification.run(e)}>
                      <textarea className="c-input" rows={2} required value={clarReply} onChange={(e) => setClarReply(e.target.value)} placeholder={t('bizClarificationPlaceholder')} />
                      <ErrorBox error={sendClarification.error} />
                      <button type="submit" className="small" disabled={sendClarification.busy}>{t('submit')}</button>
                    </form>
                  )}
                </div>
              )}
              {tracked.status === 'RESOLVED' && (
                <div className="c-closure">
                  <strong>{t('closureAsk')}</strong>
                  {tracked.resolutionNote && <p className="small">{tracked.resolutionNote}</p>}
                  <textarea className="c-input" rows={2} value={closureNote} onChange={(e) => setClosureNote(e.target.value)} placeholder={t('closureNote')} />
                  <div className="c-two">
                    <button type="button" onClick={() => void answerClosure.run(true)} disabled={answerClosure.busy}>{t('closureYes')}</button>
                    <button type="button" className="danger" onClick={() => void answerClosure.run(false)} disabled={answerClosure.busy}>{t('closureNo')}</button>
                  </div>
                </div>
              )}
              <ol className="c-timeline">
                {tracked.timeline.map((ev, i) => (
                  <li key={i} className={i === tracked.timeline.length - 1 ? 'now' : ''}>
                    <span>{ev.status}{ev.note ? ` — ${ev.note}` : ''}</span>
                    <time className="muted small">{new Date(ev.at).toLocaleDateString(locale === 'hi' ? 'hi-IN' : 'en-IN')}</time>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {signedIn && (myCases.data?.cases.length ?? 0) > 0 && (
            <div className="c-section">
              <h4>{t('bizMyCases')}</h4>
              <ul className="c-list">
                {myCases.data!.cases.map((c) => (
                  <li key={c.id}>
                    <button type="button" className="c-row" onClick={() => { setTrackMode('ref'); setTrackRef(c.referenceCode); }}>
                      <span><strong>{c.enterpriseName} — {c.subject}</strong><small className="muted">{c.referenceCode} · {c.category}</small></span>
                      <span className="pill">{c.status}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
