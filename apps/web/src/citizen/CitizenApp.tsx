/**
 * Citizen web app (spec: Citizen web app / PWA, F01 file, F02 sign-in,
 * F03 anonymous receipt, F05 area picker, F09 tracking, closure confirmation).
 *
 * Hash routes: #file, #track, #mine, #mine-<id>, #signin, and the home page.
 * Mobile-first, Hindi by default, no third-party requests, no inline styles
 * (the production CSP forbids them).
 */
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { Locale } from '@np/shared';
import { api, ApiError, get, post, setApiLocale, setCsrf, setSessionLostHandler, solvePow, uploadMedia } from '../api';
import { ErrorBox, useAction, useAsync } from '../components';
import { LocaleContext } from '../i18n';
import { CLocaleContext, useCT, type CKey } from './i18n';
import { CharterPage, EvidenceList, FeedbackPage, MineExtras, NearbyPage, OfficeCharterPage, PrivacyPage, ServiceGuidePage } from './Pages5';

// ---------------------------------------------------------------------------
// Types and small helpers
// ---------------------------------------------------------------------------
/** `coarse`: the filer stopped above the finest level available (the "not sure" path). */
type Area = { id: string; nameEn: string; nameHi: string; coarse?: boolean };
type AreaRow = Area & { level: string; childCount: number; filingOpen: boolean };
type Service = { id: string; nameEn: string; nameHi: string; departmentEn: string; departmentHi: string; slaDays: number };
type PublicView = {
  id: string; referenceCode: string; subject: string; status: string; complainantType: string; area: Area;
  createdAt: string; slaDueAt: string | null; resolvedAt: string | null;
  timeline: { status: string; at: string }[];
  closure: { windowExpiresAt: string; confirmed: boolean | null; autoClosed: boolean } | null;
  evidence?: { id: string; purpose: string; mime: string; size: number; addedAt: string; byOffice: boolean }[];
  paused?: { documents: string; since: string } | null;
  supports?: number; mergedInto?: string | null; hasService?: boolean;
  appeals?: { id: string; level: number; status: string; decisionDueAt: string; postVacant: boolean; order: { decision: string; orderReference: string; orderedOn: string } | null }[];
};
type MineRow = { id: string; referenceCode: string; subject: string; status: string; createdAt: string; slaDueAt: string | null; area: Area; awaitingConfirmation: boolean };
type Session = { citizen: { id: string; displayName: string | null; locale: Locale }; csrfToken: string };

const store = {
  get(k: string): string | null {
    try { return localStorage.getItem(k); } catch { return null; }
  },
  set(k: string, v: string | null): void {
    try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* storage unavailable: fine */ }
  }
};

function useHash(): [string, (h: string) => void] {
  const [h, setH] = useState(() => location.hash.slice(1));
  useEffect(() => {
    const on = () => { setH(location.hash.slice(1)); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return [h, (next) => { location.hash = next; }];
}

const nameOf = (a: { nameEn: string; nameHi: string }, l: Locale) => (l === 'hi' ? a.nameHi : a.nameEn);
const fmtDate = (iso: string, l: Locale) => new Date(iso).toLocaleDateString(l === 'hi' ? 'hi-IN' : 'en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

/** A random Idempotency-Key per filing attempt: a retried submit returns the first result. */
const newKey = () => {
  const b = new Uint8Array(18);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
};

// ---------------------------------------------------------------------------
// App shell
// ---------------------------------------------------------------------------
export function CitizenApp() {
  const [locale, setLocaleState] = useState<Locale>(() => (store.get('np.citizen.locale') === 'en' ? 'en' : 'hi'));
  const setLocale = useCallback((l: Locale) => { setLocaleState(l); store.set('np.citizen.locale', l); }, []);
  setApiLocale(locale);
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);

  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const loadSession = useCallback(async () => {
    try {
      const s = await get<Session>('/api/v1/citizen/session');
      setCsrf(s.csrfToken);
      setSession(s);
    } catch {
      setCsrf(null);
      setSession(null);
    }
  }, []);
  useEffect(() => {
    setSessionLostHandler(() => { setCsrf(null); setSession(null); });
    void loadSession();
  }, [loadSession]);

  const [area, setAreaState] = useState<Area | null>(() => {
    try { return JSON.parse(store.get('np.citizen.area') ?? 'null') as Area | null; } catch { return null; }
  });
  const setArea = (a: Area | null) => { setAreaState(a); store.set('np.citizen.area', a ? JSON.stringify(a) : null); };

  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(navigator.onLine);
    window.addEventListener('online', on);
    window.addEventListener('offline', on);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', on); };
  }, []);

  return (
    <LocaleContext.Provider value={{ locale, setLocale }}>
      <CLocaleContext.Provider value={{ locale, setLocale }}>
        <Shell session={session} online={online} onSignedOut={() => setSession(null)}>
          <Router session={session} onSignedIn={loadSession} area={area} setArea={setArea} />
        </Shell>
      </CLocaleContext.Provider>
    </LocaleContext.Provider>
  );
}

function Shell({ session, online, onSignedOut, children }: { session: Session | null | undefined; online: boolean; onSignedOut: () => void; children: ReactNode }) {
  const { t, locale, setLocale } = useCT();
  const out = useAction(async () => {
    await post('/api/v1/citizen/logout');
    setCsrf(null);
    onSignedOut();
    location.hash = '';
  });
  return (
    <div className="c-page">
      <header className="c-top">
        <a className="c-brand" href="#">
          <span className="c-mark" aria-hidden="true">◎</span>
          <span>{t('appName')}</span>
        </a>
        <div className="c-top-actions">
          {session && (
            <button type="button" className="c-ghost" onClick={() => void out.run()} disabled={out.busy}>
              {t('signOut')}
            </button>
          )}
          <button type="button" className="c-ghost" lang={locale === 'hi' ? 'en' : 'hi'} onClick={() => setLocale(locale === 'hi' ? 'en' : 'hi')}>
            {t('langSwitch')}
          </button>
        </div>
      </header>
      {!online && <div className="c-banner warn" role="status">{t('offline')}</div>}
      <main className="c-main">{children}</main>
      <footer className="c-foot muted">{t('footer')}</footer>
    </div>
  );
}

/** An id taken from the address bar goes into API paths only URL-encoded, so it can never change which endpoint is called. */
function routeId(raw: string): string {
  return encodeURIComponent(raw);
}

function Router(props: { session: Session | null | undefined; onSignedIn: () => Promise<void>; area: Area | null; setArea: (a: Area | null) => void }) {
  const [hash] = useHash();
  if (props.session === undefined) return <Loading />;
  if (hash === 'file') return <FilePage {...props} />;
  if (hash === 'track') return <TrackPage />;
  if (hash === 'signin') return <SignInPage {...props} next="mine" />;
  if (hash === 'mine') return props.session ? <MinePage /> : <SignInPage {...props} next="mine" />;
  if (hash.startsWith('mine-')) return props.session ? <MineDetail id={routeId(hash.slice(5))} /> : <SignInPage {...props} next={hash} />;
  if (hash === 'nearby') return <NearbyPage area={props.area} setArea={props.setArea} signedIn={Boolean(props.session)} />;
  if (hash === 'privacy') return <PrivacyPage signedIn={Boolean(props.session)} />;
  if (hash === 'feedback') return <FeedbackPage signedIn={Boolean(props.session)} />;
  if (hash === 'charter') return <CharterPage />;
  if (hash.startsWith('office-')) return <OfficeCharterPage id={routeId(hash.slice(7))} />;
  if (hash.startsWith('guide-')) return <ServiceGuidePage id={routeId(hash.slice(6))} />;
  return <Home signedIn={Boolean(props.session)} />;
}

function Loading() {
  const { t } = useCT();
  return <p className="muted" aria-busy="true">{t('loading')}</p>;
}

function Back({ to = '' }: { to?: string }) {
  const { t } = useCT();
  return <a className="c-back" href={`#${to}`}>← {t('back')}</a>;
}

// ---------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------
function Home({ signedIn }: { signedIn: boolean }) {
  const { t } = useCT();
  const tiles: { href: string; title: CKey; help: CKey; tone: string }[] = [
    { href: '#file', title: 'file', help: 'fileHelp', tone: 'c-tile-primary' },
    { href: '#track', title: 'track', help: 'trackHelp', tone: '' },
    { href: '#mine', title: 'mine', help: 'mineHelp', tone: '' },
    { href: '#nearby', title: 'nearby', help: 'nearbyHelp', tone: '' },
    { href: '#privacy', title: 'privacy', help: 'privacyHelp', tone: '' },
    { href: '#feedback', title: 'feedback', help: 'feedbackHelp', tone: '' },
    { href: '#charter', title: 'charter', help: 'charterHelp', tone: '' }
  ];
  return (
    <>
      <section className="c-hero">
        <h1>{t('appName')}</h1>
        <p>{t('tagline')}</p>
      </section>
      <nav className="c-tiles" aria-label={t('home')}>
        {tiles.map((x) => (
          <a key={x.href} href={x.href} className={`c-tile ${x.tone}`} data-testid={`tile-${x.title}`}>
            <strong>{t(x.title)}</strong>
            <span>{t(x.help)}</span>
          </a>
        ))}
      </nav>
      {!signedIn && (
        <p className="c-center">
          <a href="#signin">{t('signIn')}</a>
        </p>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Area picker (F05): drill down, or search by name / LGD code
// ---------------------------------------------------------------------------
function AreaPicker({ onPick }: { onPick: (a: Area) => void }) {
  const { t, locale } = useCT();
  const [parent, setParent] = useState<string | undefined>(undefined);
  const [q, setQ] = useState('');
  const qs = q.trim().length >= 2 ? `q=${encodeURIComponent(q.trim())}` : parent ? `parentId=${parent}` : '';
  const data = useAsync(() => get<{ path: Area[]; areas: AreaRow[] }>(`/api/v1/public/areas${qs ? `?${qs}` : ''}`), [qs]);
  const current = data.data?.path.at(-1);
  return (
    <div className="c-card">
      <h2>{t('areaTitle')}</h2>
      <p className="muted">{t('areaHelp')}</p>
      <input className="c-input" type="search" placeholder={t('areaSearch')} aria-label={t('areaSearch')} value={q} onChange={(e) => setQ(e.target.value)} />
      {!q && data.data && data.data.path.length > 0 && (
        <div className="c-crumbs">
          {data.data.path.map((p, i) => (
            <span key={p.id}>
              {i > 0 && ' › '}
              <button type="button" className="link" onClick={() => setParent(p.id)}>{nameOf(p, locale)}</button>
            </span>
          ))}
        </div>
      )}
      <ErrorBox error={data.error} onRetry={data.reload} />
      {data.loading && <Loading />}
      <ul className="c-list" data-testid="area-list">
        {data.data?.areas.map((a) => (
          <li key={a.id}>
            <button
              type="button" className="c-row"
              onClick={() => { setQ(''); if (a.childCount > 0) setParent(a.id); else if (a.filingOpen) onPick({ id: a.id, nameEn: a.nameEn, nameHi: a.nameHi }); }}
              disabled={a.childCount === 0 && !a.filingOpen}
            >
              <span>{nameOf(a, locale)}</span>
              <span className="muted small">
                {a.childCount > 0 ? `${a.childCount} ${t('areaFiner')} ›` : a.filingOpen ? '' : t('areaNotOpen')}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {!q && current && data.data?.areas.some((a) => a.filingOpen || a.childCount > 0) && (
        <button type="button" className="secondary c-full" onClick={() => onPick({ ...current, coarse: true })} data-testid="area-choose-here">
          {t('areaChoose')}: {nameOf(current, locale)}
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sign in (F02): mobile number → OTP
// ---------------------------------------------------------------------------
function SignInPage({ onSignedIn, area, setArea, next }: { onSignedIn: () => Promise<void>; area: Area | null; setArea: (a: Area | null) => void; next: string }) {
  const { t, locale } = useCT();
  const [mobile, setMobile] = useState('');
  const [otp, setOtp] = useState('');
  const [sent, setSent] = useState(false);
  const send = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/citizen/otp/request', { mobileNumber: mobile, nodeId: area!.id });
    setSent(true);
  });
  const verify = useAction(async (e: FormEvent) => {
    e.preventDefault();
    const r = await post<{ csrfToken: string }>('/api/v1/citizen/otp/verify', { mobileNumber: mobile, nodeId: area!.id, otp });
    setCsrf(r.csrfToken);
    await onSignedIn();
    location.hash = next;
  });
  if (!area)
    return (
      <>
        <Back />
        <p className="c-banner info">{t('needArea')}</p>
        <AreaPicker onPick={setArea} />
      </>
    );
  return (
    <>
      <Back />
      <div className="c-card c-narrow">
        <h2>{t('signIn')}</h2>
        <p className="muted small">
          {t('areaChosen')}: {nameOf(area, locale)} · <button type="button" className="link" onClick={() => setArea(null)}>{t('areaChange')}</button>
        </p>
        {!sent ? (
          <form onSubmit={(e) => void send.run(e)}>
            <label className="c-field">
              <span>{t('mobile')}</span>
              <input className="c-input" name="mobile" inputMode="numeric" autoComplete="tel-national" maxLength={14} required value={mobile} onChange={(e) => setMobile(e.target.value)} />
              <small className="muted">{t('mobileHelp')}</small>
            </label>
            <ErrorBox error={send.error} />
            <button type="submit" className="c-full" disabled={send.busy}>{t('sendCode')}</button>
          </form>
        ) : (
          <form onSubmit={(e) => void verify.run(e)}>
            <p className="ok small" role="status">{t('codeSent')}</p>
            <label className="c-field">
              <span>{t('code')}</span>
              <input className="c-input c-otp" name="otp" inputMode="numeric" autoComplete="one-time-code" maxLength={8} required value={otp} onChange={(e) => setOtp(e.target.value)} />
            </label>
            <ErrorBox error={verify.error} />
            <button type="submit" className="c-full" disabled={verify.busy}>{t('verify')}</button>
            <button type="button" className="link" onClick={() => { setSent(false); setOtp(''); }}>{t('changeNumber')}</button>
          </form>
        )}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// File (F01, F03)
// ---------------------------------------------------------------------------
type Filed = { id: string; referenceCode: string; receiptSecret?: string; personalDataFound: string[]; shareWithheld?: boolean };
type Locality = { id: string; kind: string; nameEn: string; nameHi: string };

function FilePage({ session, area, setArea }: { session: Session | null | undefined; area: Area | null; setArea: (a: Area | null) => void }) {
  const { t, locale } = useCT();
  const [anonymous, setAnonymous] = useState(!session);
  const [areaUnsure, setAreaUnsure] = useState(Boolean(area?.coarse));
  useEffect(() => setAreaUnsure(Boolean(area?.coarse)), [area?.id, area?.coarse]);
  const [serviceId, setServiceId] = useState('');
  const [localityId, setLocalityId] = useState('');
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [shareable, setShareable] = useState(false);
  const [location, setLocation] = useState<{ lat: number; lng: number } | null>(null);
  const [locMsg, setLocMsg] = useState<string | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [stage, setStage] = useState<string | null>(null);
  const [key, setKey] = useState(newKey);
  const [filed, setFiled] = useState<Filed | null>(null);
  const services = useAsync(() => (area ? get<{ services: Service[] }>(`/api/v1/public/services?nodeId=${area.id}`) : Promise.resolve({ services: [] })), [area?.id]);
  const localities = useAsync(() => (area ? get<{ localities: Locality[] }>(`/api/v1/public/localities?nodeId=${area.id}`) : Promise.resolve({ localities: [] })), [area?.id]);
  const submit = useAction(async (e: FormEvent) => {
    e.preventDefault();
    try {
      const body = {
        nodeId: area!.id, areaUnsure, subject, description, locale, shareable,
        ...(serviceId ? { serviceId } : {}), ...(localityId ? { localityId } : {}), ...(location ? { location } : {}),
        complainant: { type: anonymous ? 'ANONYMOUS' : 'CITIZEN' }
      };
      // F97: a small proof of work for anonymous filing (none for a named complaint).
      let pow: string | null = null;
      if (anonymous) { setStage(t('checking')); pow = await solvePow(); }
      const r = await api<Filed>('POST', '/api/v1/intake/grievances', body, locale, { 'idempotency-key': key, ...(pow ? { 'x-pow': pow } : {}) });
      if (files.length) {
        setStage(t('filesUploading'));
        for (const f of files) {
          const m = await uploadMedia(f, { anonymous });
          await api('POST', `/api/v1/intake/grievances/${r.id}/evidence`, { mediaId: m.id, ...(r.receiptSecret ? { receiptSecret: r.receiptSecret } : {}) }, locale, m.uploadToken ? { 'x-upload-token': m.uploadToken } : {});
        }
      }
      setFiled(r);
    } finally {
      setStage(null);
    }
  });

  if (filed) return <FiledCard filed={filed} onAnother={() => { setFiled(null); setSubject(''); setDescription(''); setServiceId(''); setFiles([]); setKey(newKey()); }} />;
  if (!area) return (<><Back /><AreaPicker onPick={setArea} /></>);
  const sel = services.data?.services.find((s) => s.id === serviceId);
  const areaCoarse = submit.error instanceof ApiError && submit.error.code === 'NP-INTAKE-0006';
  const accept = anonymous ? 'image/jpeg,image/png' : 'image/jpeg,image/png,application/pdf,video/mp4,audio/mp4,audio/ogg';
  return (
    <>
      <Back />
      <form className="c-card" onSubmit={(e) => void submit.run(e)}>
        <h2>{t('file')}</h2>
        <p className="small">
          <strong>{t('areaChosen')}:</strong> {nameOf(area, locale)} · <button type="button" className="link" onClick={() => setArea(null)}>{t('areaChange')}</button>
        </p>
        {(areaCoarse || areaUnsure) && (
          <label className="c-check">
            <input type="checkbox" checked={areaUnsure} onChange={(e) => setAreaUnsure(e.target.checked)} name="areaUnsure" />
            <span>{t('areaUnsure')}</span>
          </label>
        )}
        {(localities.data?.localities.length ?? 0) > 0 && (
          <label className="c-field">
            <span>{t('locality')}</span>
            <select className="c-input" name="localityId" value={localityId} onChange={(e) => setLocalityId(e.target.value)}>
              <option value="">{t('localityNone')}</option>
              {localities.data!.localities.map((l) => <option key={l.id} value={l.id}>{nameOf(l, locale)}</option>)}
            </select>
          </label>
        )}

        <fieldset className="c-who">
          <label className={`c-choice ${!anonymous ? 'on' : ''}`}>
            <input type="radio" name="who" checked={!anonymous} disabled={!session} onChange={() => setAnonymous(false)} />
            <span>
              <strong>{t('named')}</strong>
              <small>{t('namedHelp')} {!session && <a href="#signin">{t('signIn')} →</a>}</small>
            </span>
          </label>
          <label className={`c-choice ${anonymous ? 'on' : ''}`}>
            <input type="radio" name="who" checked={anonymous} onChange={() => { setAnonymous(true); setFiles((fs) => fs.filter((f) => f.type === 'image/jpeg' || f.type === 'image/png')); }} data-testid="anonymous" />
            <span>
              <strong>{t('anonymous')}</strong>
              <small>{t('anonymousHelp')}</small>
            </span>
          </label>
        </fieldset>

        <label className="c-field">
          <span>{t('service')}</span>
          <select className="c-input" name="serviceId" value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
            <option value="">{t('serviceNone')}</option>
            {services.data?.services.map((s) => (
              <option key={s.id} value={s.id}>
                {nameOf(s, locale)} · {locale === 'hi' ? s.departmentHi : s.departmentEn}
              </option>
            ))}
          </select>
          {sel && <small className="c-sla">{t('serviceSla', { n: sel.slaDays })} · <a href={`#guide-${sel.id}`}>{t('guide')}</a></small>}
        </label>
        <label className="c-field">
          <span>{t('subject')}</span>
          <input className="c-input" name="subject" required minLength={3} maxLength={300} value={subject} onChange={(e) => setSubject(e.target.value)} />
          <small className="muted">{t('subjectHelp')}</small>
        </label>
        <label className="c-field">
          <span>{t('description')}</span>
          <textarea className="c-input" name="description" required maxLength={5000} rows={6} value={description} onChange={(e) => setDescription(e.target.value)} />
          <small className="muted">{t('descriptionHelp')} {description.length}/5000</small>
        </label>
        <label className="c-field">
          <span>{t('attach')}</span>
          <input className="c-input" type="file" name="files" multiple accept={accept} onChange={(e) => setFiles([...(e.target.files ?? [])].slice(0, 10))} />
          <small className="muted">{anonymous ? t('attachAnonHelp') : t('attachHelp')}</small>
          {files.length > 0 && <small>{t('attached')}: {files.map((f) => f.name).join(', ')}</small>}
        </label>
        <div className="c-field">
          <button type="button" className="secondary" onClick={() => {
            setLocMsg(null);
            navigator.geolocation?.getCurrentPosition(
              (p) => { setLocation({ lat: Math.round(p.coords.latitude * 1e6) / 1e6, lng: Math.round(p.coords.longitude * 1e6) / 1e6 }); setLocMsg(t('locationAdded')); },
              () => setLocMsg(t('locationFail')), { enableHighAccuracy: true, timeout: 10_000 }
            );
          }}>{t('useLocation')}</button>
          {locMsg && <small className={location ? 'ok' : 'muted'}>{locMsg}</small>}
        </div>
        <label className="c-check c-check-plain">
          <input type="checkbox" name="shareable" checked={shareable} onChange={(e) => setShareable(e.target.checked)} />
          <span>{t('shareable')}<br /><small className="muted">{t('shareableHelp')}</small></span>
        </label>
        <ErrorBox error={submit.error} />
        {stage && <p className="muted small" role="status">{stage}</p>}
        <button type="submit" className="c-full" disabled={submit.busy}>{submit.busy ? t('submitting') : t('submit')}</button>
      </form>
    </>
  );
}

function CopyButton({ text }: { text: string }) {
  const { t } = useCT();
  const [done, setDone] = useState(false);
  return (
    <button
      type="button" className="secondary small"
      onClick={() => {
        navigator.clipboard?.writeText(text).then(() => setDone(true), () => setDone(false));
      }}
    >
      {done ? t('copied') : t('copy')}
    </button>
  );
}

function FiledCard({ filed, onAnother }: { filed: Filed; onAnother: () => void }) {
  const { t } = useCT();
  return (
    <div className="c-card c-filed" data-testid="filed">
      <div className="c-tick" aria-hidden="true">✓</div>
      <h2>{t('filedTitle')}</h2>
      <p className="muted">{t('filedRef')}</p>
      <p className="c-ref" data-testid="reference">{filed.referenceCode} <CopyButton text={filed.referenceCode} /></p>
      <p>{t('filedNext')}</p>
      {filed.receiptSecret && (
        <div className="c-receipt" role="alert">
          <strong>{t('receiptTitle')}</strong>
          <p className="small">{t('receiptHelp')}</p>
          <code data-testid="receipt">{filed.receiptSecret}</code>
          <CopyButton text={filed.receiptSecret} />
        </div>
      )}
      {filed.shareWithheld && <p className="warn small">{t('shareWithheld')}</p>}
      {filed.personalDataFound.length > 0 && <p className="warn small">{t('pdWarning', { kinds: filed.personalDataFound.join(', ') })}</p>}
      <button type="button" className="secondary c-full" onClick={onAnother}>{t('fileAnother')}</button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Track (F03, F09): by reference (status only) or by receipt (full timeline)
// ---------------------------------------------------------------------------
type RefView = { referenceCode: string; status: string; subject: string; createdAt: string; slaDueAt: string | null };

function TrackPage() {
  const { t } = useCT();
  const [mode, setMode] = useState<'ref' | 'receipt'>('ref');
  const [value, setValue] = useState('');
  const [ref, setRef] = useState<RefView | null>(null);
  const [full, setFull] = useState<PublicView | null>(null);
  const go = useAction(async (e: FormEvent) => {
    e.preventDefault();
    setRef(null);
    setFull(null);
    const v = value.trim();
    if (mode === 'ref') setRef(await get<RefView>(`/api/v1/intake/grievances/lookup?referenceCode=${encodeURIComponent(v)}`));
    else setFull(await post<PublicView>('/api/v1/receipts/lookup', { secret: v }));
  });
  return (
    <>
      <Back />
      <form className="c-card" onSubmit={(e) => void go.run(e)}>
        <h2>{t('track')}</h2>
        <div className="c-seg" role="tablist">
          {(['ref', 'receipt'] as const).map((m) => (
            <button key={m} type="button" role="tab" aria-selected={mode === m} className={mode === m ? 'on' : ''} onClick={() => { setMode(m); setValue(''); setRef(null); setFull(null); }}>
              {t(m === 'ref' ? 'trackByRef' : 'trackByReceipt')}
            </button>
          ))}
        </div>
        <input className="c-input" name="track" required value={value} onChange={(e) => setValue(e.target.value)} placeholder={mode === 'ref' ? 'NP-…-000001' : ''} autoComplete="off" spellCheck={false} />
        <ErrorBox error={go.error} />
        <button type="submit" className="c-full" disabled={go.busy}>{t('trackGo')}</button>
      </form>
      {ref && <StatusCard v={{ ...ref, timeline: [], closure: null }} />}
      {full && <StatusCard v={full}><EvidenceList items={full.evidence ?? []} receiptSecret={value.trim()} /></StatusCard>}
    </>
  );
}

function StatusPill({ status }: { status: string }) {
  const { t } = useCT();
  const tone = status === 'CLOSED' || status === 'RESOLVED' ? 'ok' : status === 'REJECTED' ? 'off' : status === 'NEW' ? 'info' : 'warn';
  return <span className={`pill pill-${tone}`} data-status={status}>{t(`s_${status}` as CKey)}</span>;
}

function StatusCard({ v, children }: { v: { referenceCode: string; subject: string; status: string; createdAt: string; slaDueAt: string | null; area?: Area; timeline: { status: string; at: string }[]; closure: PublicView['closure'] }; children?: ReactNode }) {
  const { t, locale } = useCT();
  const overdue = v.slaDueAt && !['RESOLVED', 'CLOSED', 'REJECTED'].includes(v.status) && new Date(v.slaDueAt).getTime() < Date.now();
  return (
    <section className="c-card" data-testid="status-card">
      <div className="c-spread">
        <span className="mono">{v.referenceCode}</span>
        <StatusPill status={v.status} />
      </div>
      <h3>{v.subject}</h3>
      <dl className="c-facts">
        {v.area && (<><dt>{t('areaChosen')}</dt><dd>{nameOf(v.area, locale)}</dd></>)}
        <dt>{t('filedOn')}</dt><dd>{fmtDate(v.createdAt, locale)}</dd>
        {v.slaDueAt && (<><dt>{t('dueBy')}</dt><dd>{fmtDate(v.slaDueAt, locale)}{overdue && <span className="pill pill-off c-ml">{t('overdue')}</span>}</dd></>)}
      </dl>
      {v.timeline.length > 0 && (
        <>
          <h4>{t('timeline')}</h4>
          <ol className="c-timeline">
            {v.timeline.map((e, i) => (
              <li key={i} className={i === v.timeline.length - 1 ? 'now' : ''}>
                <span>{t(`s_${e.status}` as CKey)}</span>
                <time className="muted small">{fmtDate(e.at, locale)}</time>
              </li>
            ))}
          </ol>
        </>
      )}
      {v.closure?.confirmed === true && <p className="ok small">{t('closureConfirmed')}</p>}
      {v.closure?.confirmed === false && <p className="warn small">{t('closureDisputed')}</p>}
      {v.closure?.autoClosed && <p className="muted small">{t('closureAuto')}</p>}
      {children}
    </section>
  );
}

// ---------------------------------------------------------------------------
// My complaints and closure confirmation
// ---------------------------------------------------------------------------
function MinePage() {
  const { t, locale } = useCT();
  const data = useAsync(() => get<{ grievances: MineRow[] }>('/api/v1/citizen/grievances'), []);
  return (
    <>
      <Back />
      <div className="c-spread">
        <h2>{t('mine')}</h2>
        <a href="#file" className="c-btnlink">{t('file')}</a>
      </div>
      <ErrorBox error={data.error} onRetry={data.reload} />
      {data.loading && <Loading />}
      {data.data?.grievances.length === 0 && <p className="muted">{t('noComplaints')}</p>}
      <ul className="c-list c-mine" data-testid="mine-list">
        {data.data?.grievances.map((g) => (
          <li key={g.id}>
            <a className="c-row" href={`#mine-${g.id}`}>
              <span>
                <strong>{g.subject}</strong>
                <small className="muted">{g.referenceCode} · {nameOf(g.area, locale)} · {fmtDate(g.createdAt, locale)}</small>
              </span>
              <span className="c-col-end">
                <StatusPill status={g.status} />
                {g.awaitingConfirmation && <span className="pill pill-warn">{t('awaiting')}</span>}
              </span>
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}

function MineDetail({ id }: { id: string }) {
  const { t, locale } = useCT();
  const data = useAsync(() => get<PublicView>(`/api/v1/citizen/grievances/${encodeURIComponent(id)}`), [id]);
  const [note, setNote] = useState('');
  const [done, setDone] = useState(false);
  const answer = useAction(async (confirmed: boolean) => {
    await post(`/api/v1/case/grievances/${id}/confirm-closure`, { confirmed, ...(confirmed || !note.trim() ? {} : { note: note.trim() }) });
    setDone(true);
    data.reload();
  });
  const v = data.data;
  const awaiting = v && v.status === 'RESOLVED' && v.closure && v.closure.confirmed === null && new Date(v.closure.windowExpiresAt).getTime() > Date.now();
  return (
    <>
      <Back to="mine" />
      <ErrorBox error={data.error} onRetry={data.reload} />
      {data.loading && !v && <Loading />}
      {v && (
        <StatusCard v={v}>
          <EvidenceList items={v.evidence ?? []} />
          {done && <p className="ok small" role="status">{t('closureThanks')}</p>}
          {awaiting && (
            <div className="c-closure" data-testid="closure">
              <strong>{t('closureAsk')}</strong>
              <p className="small muted">{t('closureUntil', { d: fmtDate(v.closure!.windowExpiresAt, locale) })}</p>
              <label className="c-field">
                <span className="small">{t('closureNote')}</span>
                <textarea className="c-input" rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
              </label>
              <ErrorBox error={answer.error} />
              <div className="c-two">
                <button type="button" onClick={() => void answer.run(true)} disabled={answer.busy}>{t('closureYes')}</button>
                <button type="button" className="danger" onClick={() => void answer.run(false)} disabled={answer.busy}>{t('closureNo')}</button>
              </div>
            </div>
          )}
          <MineExtras v={v} onChanged={data.reload} />
        </StatusCard>
      )}
    </>
  );
}

export type { Area, PublicView };
export { AreaPicker, Back, Loading, StatusPill, nameOf, fmtDate };
