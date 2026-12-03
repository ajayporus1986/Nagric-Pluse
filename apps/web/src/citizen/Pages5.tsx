/**
 * Citizen web app, Phase 5 screens:
 *   EvidenceList, MineExtras   files, document request reply (F32), appeals (F11), access log (F102), official-record pack (F109)
 *   NearbyPage                 problems near you and "this affects me too" (F08)
 *   PrivacyPage                notice, consent, export, correction, erasure, nominee, SMS settings, receipt rights (F12, F09)
 *   FeedbackPage               complaints about the platform itself (F18)
 *   CharterPage                data trust charter (F117)
 *   OfficeCharterPage          an office's citizen charter (F17, F107)
 *   ServiceGuidePage           "what do I need" for a service (F06)
 */
import { useState, type FormEvent } from 'react';
import { api, get, openMedia, post, put } from '../api';
import { ErrorBox, useAction, useAsync } from '../components';
import { Loading, StatusPill, fmtDate, nameOf, type Area, type PublicView } from './CitizenApp';
import { useCT, type CKey } from './i18n';

// ---------------------------------------------------------------------------
// Files on a complaint
// ---------------------------------------------------------------------------
export function EvidenceList({ items, receiptSecret }: { items: NonNullable<PublicView['evidence']>; receiptSecret?: string }) {
  const { t, locale } = useCT();
  const open = useAction((id: string) => openMedia(id, receiptSecret));
  if (!items.length) return null;
  return (
    <div className="c-section">
      <h4>{t('evidence')}</h4>
      <ul className="c-list">
        {items.map((e) => (
          <li key={e.id}>
            <button type="button" className="c-row" onClick={() => void open.run(e.id)}>
              <span>{e.mime.split('/')[1]?.toUpperCase()} · {Math.max(1, Math.round(e.size / 1024))} KB{e.byOffice ? ` · ${t('office')}` : ''}</span>
              <span className="muted small">{fmtDate(e.addedAt, locale)} · {t('open')} ↗</span>
            </button>
          </li>
        ))}
      </ul>
      <ErrorBox error={open.error} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Extras on my own complaint
// ---------------------------------------------------------------------------
type Pack = {
  onPlatform: boolean; office: { nameEn: string; nameHi: string; participationLevel: string } | null; text: string;
  destinations: { channel: string; url?: string; address?: string; organisation?: string | null; addressedTo?: string }[];
  references: { channel: string; reference: string; submittedOn: string; remindAfter: string | null }[];
};

export function MineExtras({ v, onChanged }: { v: PublicView; onChanged: () => void }) {
  const { t, locale } = useCT();
  const [reply, setReply] = useState('');
  const [grounds, setGrounds] = useState('');
  const [showLog, setShowLog] = useState(false);
  const [showPack, setShowPack] = useState(false);
  const respond = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post(`/api/v1/citizen/grievances/${v.id}/respond`, { response: reply });
    setReply('');
    onChanged();
  });
  const appeals = v.appeals ?? [];
  const level = appeals.length === 0 ? 1 : appeals.length === 1 && appeals[0]!.status === 'DECIDED' ? 2 : null;
  const appeal = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/appeals', { grievanceId: v.id, grounds, level });
    setGrounds('');
    onChanged();
  });
  const log = useAsync(() => (showLog ? get<{ entries: { roles: string[]; kind: string; reason: string | null; at: string }[] }>(`/api/v1/citizen/grievances/${v.id}/access-log`) : Promise.resolve({ entries: [] })), [showLog, v.id]);
  return (
    <>
      {v.paused && (
        <form className="c-closure" onSubmit={(e) => void respond.run(e)} data-testid="paused">
          <strong>{t('paused')}</strong>
          <p className="small">{v.paused.documents}</p>
          <p className="small muted">{t('pausedHelp')}</p>
          <label className="c-field">
            <span className="small">{t('respond')}</span>
            <textarea className="c-input" required minLength={2} maxLength={4000} rows={3} value={reply} onChange={(e) => setReply(e.target.value)} />
          </label>
          <ErrorBox error={respond.error} />
          <button type="submit" disabled={respond.busy}>{t('respondSend')}</button>
        </form>
      )}

      {appeals.length > 0 && (
        <div className="c-section">
          {appeals.map((a) => (
            <p key={a.id} className="small">
              <strong>{t('appealLevel', { n: a.level })}</strong> · <StatusPill status={a.status === 'DECIDED' ? 'CLOSED' : 'IN_PROGRESS'} />{' '}
              {a.order ? `${t('order')}: ${a.order.decision} (${a.order.orderReference}, ${t('orderedOn')} ${a.order.orderedOn})` : t('appealFiled', { d: fmtDate(a.decisionDueAt, locale) })}
              {a.postVacant && <><br /><span className="warn">{t('appealVacant')}</span></>}
            </p>
          ))}
        </div>
      )}
      {v.hasService && level !== null && (
        <details className="c-section">
          <summary>{level === 1 ? t('appeal') : t('appealSecond')}</summary>
          <p className="small muted">{t('appealHelp')}</p>
          <form onSubmit={(e) => void appeal.run(e)}>
            <label className="c-field">
              <span className="small">{t('appealGrounds')}</span>
              <textarea className="c-input" required minLength={10} maxLength={4000} rows={3} value={grounds} onChange={(e) => setGrounds(e.target.value)} />
            </label>
            <ErrorBox error={appeal.error} />
            <button type="submit" disabled={appeal.busy}>{t('appealSubmit')}</button>
          </form>
        </details>
      )}

      <details className="c-section" onToggle={(e) => setShowPack((e.target as HTMLDetailsElement).open)}>
        <summary>{t('bridge')}</summary>
        {showPack && <BridgePack id={v.id} />}
      </details>

      <details className="c-section" onToggle={(e) => setShowLog((e.target as HTMLDetailsElement).open)}>
        <summary>{t('accessLog')}</summary>
        <p className="small muted">{t('accessLogHelp')}</p>
        <ErrorBox error={log.error} />
        <ul className="c-list">
          {log.data?.entries.map((x, i) => (
            <li key={i} className="small c-row-static">
              <span>{x.kind === 'CONTACT_UNSEALED' ? t('accessUnsealed') : t('accessViewed')}: {x.roles.join(', ')}{x.reason ? ` · “${x.reason}”` : ''}</span>
              <span className="muted">{new Date(x.at).toLocaleString(locale === 'hi' ? 'hi-IN' : 'en-IN')}</span>
            </li>
          ))}
        </ul>
      </details>
    </>
  );
}

function BridgePack({ id }: { id: string }) {
  const { t, locale } = useCT();
  const pack = useAsync(() => get<Pack>(`/api/v1/citizen/grievances/${id}/bridge-pack`), [id]);
  const [channel, setChannel] = useState('CPGRAMS');
  const [reference, setReference] = useState('');
  const [submittedOn, setSubmittedOn] = useState(() => new Date().toISOString().slice(0, 10));
  const add = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post(`/api/v1/citizen/grievances/${id}/external-refs`, { channel, reference, submittedOn });
    setReference('');
    pack.reload();
  });
  const p = pack.data;
  if (pack.loading && !p) return <Loading />;
  if (!p) return <ErrorBox error={pack.error} onRetry={pack.reload} />;
  if (p.onPlatform) return <p className="ok small">{t('bridgeOnPlatform')}</p>;
  return (
    <div>
      <p className="small muted">{t('bridgeHelp')}</p>
      {p.office && <p className="small"><strong>{t('office')}:</strong> {nameOf(p.office, locale)} · {t(`lvl_${p.office.participationLevel}` as CKey)}</p>}
      <pre className="c-pack">{p.text}</pre>
      <button type="button" className="secondary small" onClick={() => void navigator.clipboard?.writeText(p.text).catch(() => undefined)}>{t('bridgeCopy')}</button>
      <ul className="c-list">
        {p.destinations.map((d, i) => (
          <li key={i} className="small c-row-static">
            <strong>{d.channel}</strong>
            <span>{d.url ? <a href={d.url} target="_blank" rel="noopener noreferrer">{d.url}</a> : (d.address ?? d.addressedTo ?? '')}{d.organisation ? ` · ${d.organisation}` : ''}</span>
          </li>
        ))}
      </ul>
      {p.references.map((r, i) => <p key={i} className="small">✓ {r.channel}: <span className="mono">{r.reference}</span> ({r.submittedOn})</p>)}
      <form onSubmit={(e) => void add.run(e)} className="c-inline-form">
        <select className="c-input" value={channel} onChange={(e) => setChannel(e.target.value)} aria-label={t('bridgeChannel')}>
          {['CPGRAMS', 'STATE_PORTAL', 'RTI', 'POST', 'OTHER'].map((c) => <option key={c}>{c}</option>)}
        </select>
        <input className="c-input" required maxLength={200} placeholder={t('bridgeRef')} value={reference} onChange={(e) => setReference(e.target.value)} />
        <input className="c-input" type="date" required value={submittedOn} onChange={(e) => setSubmittedOn(e.target.value)} aria-label={t('bridgeSubmittedOn')} />
        <button type="submit" disabled={add.busy}>{t('bridgeAdd')}</button>
      </form>
      <ErrorBox error={add.error} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// F08 problems near you
// ---------------------------------------------------------------------------
type Problem = { id: string; title: string; status: string; createdAt: string; supports: number; area: Area; service: { nameEn: string; nameHi: string } | null };

export function NearbyPage({ area, onPickAreaClick, signedIn }: { area: Area | null; onPickAreaClick?: () => void; signedIn: boolean }) {
  const { t, locale } = useCT();
  const nodeId = area?.id ?? 'D144';
  const list = useAsync(() => get<{ problems: Problem[] }>(`/api/v1/public/grievances?nodeId=${encodeURIComponent(nodeId)}`), [nodeId]);
  const [done, setDone] = useState<Record<string, number>>({});
  const support = useAction(async (id: string) => {
    const r = await post<{ supports: number }>(`/api/v1/intake/grievances/${id}/support`);
    setDone((d) => ({ ...d, [id]: r.supports }));
  });
  return (
    <section id="nearby" className="c-card">
      <div className="c-spread">
        <h2>{t('nearby')}</h2>
        {onPickAreaClick && (
          <button type="button" className="link small" onClick={onPickAreaClick}>{t('areaChange')}</button>
        )}
      </div>
      <p className="small muted">{t('nearbyHelp')}</p>
      <p className="small"><strong>{t('areaChosen')}:</strong> {area ? nameOf(area, locale) : 'D144'}</p>
      <ErrorBox error={list.error ?? support.error} onRetry={list.reload} />
      {list.loading && <Loading />}
      {!list.loading && list.data?.problems.length === 0 && <p className="muted small">{t('noRecordsYet')}</p>}
      <ul className="c-list" data-testid="nearby-list">
        {list.data?.problems.map((p) => (
          <li key={p.id} className="c-problem">
            <div>
              <strong>{p.title}</strong>
              <small className="muted">{nameOf(p.area, locale)}{p.service ? ` · ${nameOf(p.service, locale)}` : ''} · {fmtDate(p.createdAt, locale)}</small>
              <small>{t('supports', { n: done[p.id] ?? p.supports })}</small>
            </div>
            {done[p.id] !== undefined ? (
              <span className="ok small">{t('supported')}</span>
            ) : signedIn ? (
              <button type="button" className="secondary small" disabled={support.busy} onClick={() => void support.run(p.id)}>{t('supportThis')}</button>
            ) : (
              <a className="small" href="#signin">{t('signIn')}</a>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------------------
// F12 privacy and my data (+ F09 SMS settings)
// ---------------------------------------------------------------------------
type Notice = { version: number; textEn: string; textHi: string; purposes: { code: string; required: boolean; en: string; hi: string }[] };

export function PrivacyPage({ signedIn }: { signedIn: boolean }) {
  const { t, locale } = useCT();
  const notice = useAsync(() => get<Notice>('/api/v1/privacy/notice'), []);
  return (
    <section id="privacy" className="c-card">
      <h2>{t('privacy')}</h2>
      <p className="small muted">{t('privacyHelp')}</p>
      <ErrorBox error={notice.error} onRetry={notice.reload} />
      {notice.data && (
        <details className="c-section">
          <summary><strong>{t('noticeTitle')}</strong> (v{notice.data.version})</summary>
          <p className="small">{locale === 'hi' ? notice.data.textHi : notice.data.textEn}</p>
        </details>
      )}
      {signedIn ? <SignedInPrivacy notice={notice.data} /> : <p className="small"><a href="#signin">{t('signIn')} →</a></p>}
      <ReceiptPrivacy />
    </section>
  );
}

function SignedInPrivacy({ notice }: { notice: Notice | undefined }) {
  const { t, locale } = useCT();
  const cons = useAsync(() => get<{ noticeVersion: number; consents: { code: string; required: boolean; en: string; hi: string; granted: boolean | null }[] }>('/api/v1/privacy/consents'), []);
  const prefs = useAsync(() => get<{ smsEnabled: boolean; everyUpdate: boolean }>('/api/v1/notify/preferences'), []);
  const reqs = useAsync(() => get<{ requests: { id: string; kind: string; status: string; dueAt: string; outcome: string | null }[] }>('/api/v1/privacy/requests'), []);
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [nom, setNom] = useState({ name: '', mobile: '' });
  const saveConsent = useAction(async () => {
    await put('/api/v1/privacy/consents', { noticeVersion: cons.data!.noticeVersion, decisions: choices });
    setMsg(t('saved'));
    cons.reload();
  });
  const savePrefs = useAction(async (p: { smsEnabled: boolean; everyUpdate: boolean }) => { await put('/api/v1/notify/preferences', p); prefs.reload(); });
  const exportData = useAction(async () => {
    const data = await get<unknown>('/api/v1/privacy/export');
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'nagrik-pulse-my-data.json';
    a.click();
    URL.revokeObjectURL(url);
    reqs.reload();
  });
  const request = useAction(async (kind: string, body: object = {}) => {
    await post('/api/v1/privacy/requests', { kind, ...body });
    setText('');
    reqs.reload();
  });
  void notice;
  return (
    <>
      <section className="c-card">
        <h3>{t('consentSave')}</h3>
        {cons.data?.consents.map((c) => (
          <label key={c.code} className="c-check c-check-plain">
            <input type="checkbox" checked={choices[c.code] ?? c.granted ?? false} onChange={(e) => setChoices((x) => ({ ...x, [c.code]: e.target.checked }))} />
            <span>{locale === 'hi' ? c.hi : c.en}</span>
          </label>
        ))}
        <ErrorBox error={cons.error ?? saveConsent.error} />
        <button type="button" disabled={saveConsent.busy || !Object.keys(choices).length} onClick={() => void saveConsent.run()}>{t('consentSave')}</button>
        {msg && <span className="ok small"> {msg}</span>}
      </section>

      <section className="c-card">
        <h3>{t('smsSettings')}</h3>
        {prefs.data && (
          <>
            <label className="c-check c-check-plain">
              <input type="checkbox" checked={prefs.data.smsEnabled} onChange={(e) => void savePrefs.run({ ...prefs.data!, smsEnabled: e.target.checked })} />
              <span>{t('smsOn')}</span>
            </label>
            <label className="c-check c-check-plain">
              <input type="checkbox" checked={prefs.data.everyUpdate} disabled={!prefs.data.smsEnabled} onChange={(e) => void savePrefs.run({ ...prefs.data!, everyUpdate: e.target.checked })} />
              <span>{t('everyUpdate')}</span>
            </label>
          </>
        )}
        <ErrorBox error={prefs.error ?? savePrefs.error} />
      </section>

      <section className="c-card">
        <button type="button" className="c-full secondary" onClick={() => void exportData.run()} disabled={exportData.busy}>{t('exportData')}</button>
        <ErrorBox error={exportData.error} />
        <label className="c-field">
          <span>{t('requestCorrection')} / {t('dpoGrievance')}</span>
          <textarea className="c-input" rows={2} maxLength={4000} placeholder={t('correctionHelp')} value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <div className="c-two">
          <button type="button" className="secondary" disabled={!text.trim() || request.busy} onClick={() => void request.run('CORRECTION', { detail: text })}>{t('requestCorrection')}</button>
          <button type="button" className="secondary" disabled={!text.trim() || request.busy} onClick={() => void request.run('GRIEVANCE', { detail: text })}>{t('dpoGrievance')}</button>
        </div>
        <h4>{t('nominee')}</h4>
        <p className="small muted">{t('nomineeHelp')}</p>
        <div className="c-inline-form">
          <input className="c-input" placeholder={t('nomineeName')} value={nom.name} onChange={(e) => setNom({ ...nom, name: e.target.value })} />
          <input className="c-input" inputMode="numeric" placeholder={t('nomineeMobile')} value={nom.mobile} onChange={(e) => setNom({ ...nom, mobile: e.target.value })} />
          <button type="button" className="secondary" disabled={request.busy || nom.name.length < 2} onClick={() => void request.run('NOMINEE', { nominee: nom })}>{t('saveNominee')}</button>
        </div>
        <h4>{t('requestErasure')}</h4>
        <p className="small muted">{t('erasureHelp')}</p>
        <button type="button" className="danger" disabled={request.busy} onClick={() => void request.run('ERASURE', { detail: 'Requested from the Privacy page.' })}>{t('requestErasure')}</button>
        <ErrorBox error={request.error} />
        <h4>{t('myRequests')}</h4>
        <ul className="c-list">
          {reqs.data?.requests.map((r) => (
            <li key={r.id} className="small c-row-static">
              <span>{r.kind} · <StatusPill status={r.status === 'OPEN' ? 'IN_PROGRESS' : r.status === 'DONE' ? 'CLOSED' : 'REJECTED'} /></span>
              <span className="muted">{r.outcome ?? fmtDate(r.dueAt, locale)}</span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

function ReceiptPrivacy() {
  const { t } = useCT();
  const [secret, setSecret] = useState('');
  const [held, setHeld] = useState<unknown>(null);
  const [erased, setErased] = useState(false);
  const exp = useAction(async () => setHeld(await post('/api/v1/privacy/receipt/export', { secret: secret.trim() })));
  const erase = useAction(async () => { await post('/api/v1/privacy/receipt/erase', { secret: secret.trim() }); setErased(true); });
  return (
    <section className="c-card">
      <h3>{t('receiptPrivacy')}</h3>
      <input className="c-input" aria-label={t('trackByReceipt')} value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={t('trackByReceipt')} autoComplete="off" spellCheck={false} />
      <div className="c-two">
        <button type="button" className="secondary" disabled={secret.trim().length !== 43 || exp.busy} onClick={() => void exp.run()}>{t('receiptExport')}</button>
        <button type="button" className="danger" disabled={secret.trim().length !== 43 || erase.busy} onClick={() => void erase.run()}>{t('receiptErase')}</button>
      </div>
      <ErrorBox error={exp.error ?? erase.error} />
      {held !== null && <pre className="c-pack">{JSON.stringify(held, null, 2)}</pre>}
      {erased && <p className="ok small">{t('saved')}</p>}
    </section>
  );
}

// ---------------------------------------------------------------------------
// F18 complaints about the platform
// ---------------------------------------------------------------------------
export function FeedbackPage({ signedIn }: { signedIn: boolean }) {
  const { t, locale } = useCT();
  const [category, setCategory] = useState('BUG');
  const [text, setText] = useState('');
  const [sent, setSent] = useState(false);
  const mine = useAsync(() => (signedIn ? get<{ complaints: { id: string; category: string; text: string; status: string; response: string | null; createdAt: string }[] }>('/api/v1/platform-complaints/mine') : Promise.resolve({ complaints: [] })), [signedIn, sent]);
  const send = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/platform-complaints', { category, text });
    setText('');
    setSent(true);
  });
  return (
    <section id="feedback" className="c-card">
      <form onSubmit={(e) => void send.run(e)}>
        <h2>{t('feedback')}</h2>
        <p className="small muted">{t('feedbackHelp')}</p>
        <label className="c-field">
          <span>{t('feedbackCategory')}</span>
          <select className="c-input" value={category} onChange={(e) => setCategory(e.target.value)}>
            {['BUG', 'ACCESS', 'MISUSE', 'PRIVACY', 'OTHER'].map((c) => <option key={c} value={c}>{t(`cat_${c}` as CKey)}</option>)}
          </select>
        </label>
        <textarea className="c-input" name="feedbackText" aria-label={t('feedback')} required minLength={10} maxLength={4000} rows={4} value={text} onChange={(e) => setText(e.target.value)} />
        <ErrorBox error={send.error} />
        <button type="submit" className="c-full" disabled={send.busy}>{t('feedbackSend')}</button>
        {sent && <p className="ok small" role="status">{t('feedbackThanks')}</p>}
      </form>
      {signedIn && (mine.data?.complaints.length ?? 0) > 0 && (
        <div className="c-section">
          <h3>{t('myFeedback')}</h3>
          {mine.data!.complaints.map((c) => (
            <div key={c.id} className="c-section">
              <p className="small"><strong>{t(`cat_${c.category}` as CKey)}</strong> · {fmtDate(c.createdAt, locale)}</p>
              <p className="small">{c.text}</p>
              {c.response && <p className="small ok">↳ {c.response}</p>}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// F117 data trust charter
// ---------------------------------------------------------------------------
export function CharterPage() {
  const { t, locale } = useCT();
  const c = useAsync(() => get<{ current: { version: number; textEn: string; textHi: string; publishedAt: string } | null }>('/api/v1/public/data-trust-charter'), []);
  return (
    <section id="charter" className="c-card">
      <h2>{t('charter')}</h2>
      <ErrorBox error={c.error} onRetry={c.reload} />
      {c.data?.current && (
        <>
          <p className="muted small">v{c.data.current.version} · {fmtDate(c.data.current.publishedAt, locale)}</p>
          {(locale === 'hi' ? c.data.current.textHi : c.data.current.textEn).split(/(?=\s\d+\.\s)/).map((para, i) => <p key={i}>{para.trim()}</p>)}
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// F17 office charter, F06 service guide
// ---------------------------------------------------------------------------
type OfficeCharter = {
  nameEn: string; nameHi: string; departmentEn: string; departmentHi: string; area: Area; addressEn: string | null; addressHi: string | null; phone: string | null;
  timingsEn: string | null; timingsHi: string | null; grievanceOfficer: { en: string; hi: string } | null; participationLevel: string;
  posts: { titleEn: string; titleHi: string; filled: boolean }[]; services: { id: string; nameEn: string; nameHi: string; slaDays: number; hasGuide: boolean }[];
};

export function OfficeCharterPage({ id, onClose, onSelectGuide }: { id: string; onClose?: () => void; onSelectGuide?: (serviceId: string) => void }) {
  const { t, locale } = useCT();
  const o = useAsync(() => get<OfficeCharter>(`/api/v1/public/offices/${encodeURIComponent(id)}/charter`), [id]);
  const c = o.data;
  const L = (en: string | null, hi: string | null) => (locale === 'hi' ? hi ?? en : en ?? hi);
  return (
    <div className="c-section" data-testid="office-charter">
      <div className="c-spread">
        <h3>{c ? nameOf(c, locale) : t('office')}</h3>
        {onClose && <button type="button" className="secondary small" onClick={onClose}>{t('closeDetail')}</button>}
      </div>
      <ErrorBox error={o.error} onRetry={o.reload} />
      {o.loading && <Loading />}
      {c && (
        <>
          <p className="muted">{locale === 'hi' ? c.departmentHi : c.departmentEn} · {nameOf(c.area, locale)}</p>
          <p><strong>{t('participation')}:</strong> {t(`lvl_${c.participationLevel}` as CKey)}</p>
          {(c.addressEn || c.addressHi) && <p>{L(c.addressEn, c.addressHi)}{c.phone ? ` · ${c.phone}` : ''}</p>}
          {(c.timingsEn || c.timingsHi) && <p><strong>{t('officeTimings')}:</strong> {L(c.timingsEn, c.timingsHi)}</p>}
          {c.grievanceOfficer && <p><strong>{t('grievanceOfficer')}:</strong> {L(c.grievanceOfficer.en, c.grievanceOfficer.hi)}</p>}
          <h4>{t('officeServices')}</h4>
          <ul className="c-list">
            {c.services.map((s) => (
              <li key={s.id} className="c-row-static">
                <span>
                  {nameOf(s, locale)}
                  {s.hasGuide && (
                    <> · <button type="button" className="link" onClick={() => onSelectGuide?.(s.id)}>{t('guide')}</button></>
                  )}
                </span>
                <span className="c-sla">{t('serviceSla', { n: s.slaDays })}</span>
              </li>
            ))}
          </ul>
          <h4>{t('officePosts')}</h4>
          <ul className="c-list">
            {c.posts.map((p, i) => <li key={i} className="c-row-static small"><span>{L(p.titleEn, p.titleHi)}</span>{!p.filled && <span className="warn">{t('vacant')}</span>}</li>)}
          </ul>
        </>
      )}
    </div>
  );
}

type Guide = {
  nameEn: string; nameHi: string; departmentEn: string; departmentHi: string; slaDays: number; actEn: string; actHi: string;
  decidedBy: { en: string; hi: string } | null; firstAppealTo: { en: string; hi: string } | null;
  template: { documentsEn: string[]; documentsHi: string[]; feeEn: string | null; feeHi: string | null; howToApplyEn: string | null; howToApplyHi: string | null; citation: string } | null;
  appeal: { firstWindowDays: number; sourceReference: string } | null;
};

export function ServiceGuidePage({ id, onClose }: { id: string; onClose?: () => void }) {
  const { t, locale } = useCT();
  const g = useAsync(() => get<Guide>(`/api/v1/public/services/${encodeURIComponent(id)}/guide`), [id]);
  const d = g.data;
  const hi = locale === 'hi';
  return (
    <div className="c-section c-pack" data-testid="service-guide">
      <div className="c-spread">
        <h4>{d ? nameOf(d, locale) : t('guide')}</h4>
        {onClose && <button type="button" className="secondary small" onClick={onClose}>{t('closeDetail')}</button>}
      </div>
      <ErrorBox error={g.error} onRetry={g.reload} />
      {g.loading && <Loading />}
      {d && (
        <>
          <p className="muted small">{hi ? d.departmentHi : d.departmentEn}</p>
          <p className="c-sla small">{t('serviceSla', { n: d.slaDays })} · {hi ? d.actHi : d.actEn}</p>
          {d.decidedBy && <p className="small"><strong>{t('guideDecides')}:</strong> {hi ? d.decidedBy.hi : d.decidedBy.en}</p>}
          {d.firstAppealTo && <p className="small"><strong>{t('guideAppeal')}:</strong> {hi ? d.firstAppealTo.hi : d.firstAppealTo.en}{d.appeal ? ` (${d.appeal.firstWindowDays} ${hi ? 'दिन' : 'days'})` : ''}</p>}
          {d.template ? (
            <>
              <strong>{t('guideDocs')}</strong>
              <ul>{(hi ? d.template.documentsHi : d.template.documentsEn).map((x, i) => <li key={i}>{x}</li>)}</ul>
              {(d.template.feeEn || d.template.feeHi) && <p className="small"><strong>{t('guideFee')}:</strong> {hi ? d.template.feeHi ?? d.template.feeEn : d.template.feeEn ?? d.template.feeHi}</p>}
              {(d.template.howToApplyEn || d.template.howToApplyHi) && <p className="small"><strong>{t('guideHow')}:</strong> {hi ? d.template.howToApplyHi ?? d.template.howToApplyEn : d.template.howToApplyEn ?? d.template.howToApplyHi}</p>}
              <p className="small muted">{t('guideCitation')}: {d.template.citation}</p>
            </>
          ) : (
            <p className="muted small">{t('guideNone')}</p>
          )}
        </>
      )}
    </div>
  );
}

// Used by the submit flow for anonymous evidence (kept here to avoid a second import path).
export const attachEvidence = (grievanceId: string, mediaId: string, receiptSecret?: string, uploadToken?: string) =>
  api('POST', `/api/v1/intake/grievances/${grievanceId}/evidence`, { mediaId, ...(receiptSecret ? { receiptSecret } : {}) }, undefined, uploadToken ? { 'x-upload-token': uploadToken } : {});
