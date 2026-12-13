/**
 * Nagrik Pulse — Tabbed Citizen & General Public Portal (/ and /citizen/):
 *   - Editorial civic masthead with active area & trust bar + expandable AreaPicker
 *   - Sticky 7-tab top navigation synced cleanly with URL hashes (#file, #mine, #ground,
 *     #transparency, #emergency, #dropbox, #privacy)
 *   - Guided 4-step Complaint Studio (with Department/Ministry/Authority, Service SLA,
 *     Citizen/Business/Anonymous identity, Friction reporting, Evidence & GPS) + Live Tracker
 *   - All existing public & authenticated capabilities preserved with strict CSP compliance
 *     (zero inline style attributes, inline JSX SVGs only).
 */
import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import type { Locale } from '@np/shared';
import { api, get, post, setApiLocale, setCsrf, setSessionLostHandler, solvePow, uploadMedia } from '../api';
import { ErrorBox, useAction, useAsync } from '../components';
import { LocaleContext } from '../i18n';
import { CLocaleContext, useCT, type CKey } from './i18n';
import { CharterPage, EvidenceList, FeedbackPage, MineExtras, NearbyPage, PrivacyPage, ServiceGuidePage } from './Pages5';
import { DropboxPublicPage, EmergencyPublicPage, GroundAuditPage, TransparencyPage } from './PublicPages';
import { AccountabilityPage, ContactRequestsBox, ForumAndNeedsPage, PollsAndHearingsPage, WorksDirectoryPage } from './CivicSpaces';
import { LocationPicker } from './LocationPicker';
import { BusinessPortal } from './BusinessPortal';
import { CrimeBnsPortal, JudiciaryPortal } from './CrimeJudiciaryPortals';
import { VoiceAssistant, type VoiceCapturedState, type VoiceWorkflow } from './VoiceAssistant';
import { TourOverlay } from '../components/TourOverlay';

// ---------------------------------------------------------------------------
// Types and helpers
// ---------------------------------------------------------------------------
/** `coarse`: the area currently has child sub-areas (e.g. district/tehsil), so areaUnsure may apply. */
type Area = { id: string; nameEn: string; nameHi: string; coarse?: boolean };
type AreaRow = Area & { level: string; childCount: number; filingOpen: boolean };
type Service = { id: string; nameEn: string; nameHi: string; departmentEn: string; departmentHi: string; slaDays: number };
type Entity = {
  id: string;
  nodeId: string;
  kind: string;
  entityLevel: 'CENTRAL' | 'STATE' | 'DISTRICT' | 'LOCAL';
  canonicalCode: string | null;
  nameEn: string;
  nameHi: string;
  contactEn: string | null;
  contactHi: string | null;
};
type ClassVal = { code: string; nameEn: string; nameHi: string };
type Classifications = Record<string, ClassVal[]>;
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
type TabKey =
  | 'complaints'
  | 'business'
  | 'crime'
  | 'judiciary'
  | 'myportal'
  | 'forum'
  | 'polls'
  | 'ground'
  | 'works'
  | 'accountability'
  | 'transparency'
  | 'emergency'
  | 'dropbox'
  | 'privacy';
type ThemeKey = 'tricolor' | 'royal' | 'ocean' | 'sunrise' | 'midnight';
const THEMES: Array<{ key: ThemeKey; label: CKey }> = [
  { key: 'tricolor', label: 'themeTricolor' },
  { key: 'royal', label: 'themeRoyal' },
  { key: 'ocean', label: 'themeOcean' },
  { key: 'sunrise', label: 'themeSunrise' },
  { key: 'midnight', label: 'themeMidnight' }
];

const store = {
  get(k: string): string | null {
    try { return localStorage.getItem(k); } catch { return null; }
  },
  set(k: string, v: string | null): void {
    try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* storage unavailable */ }
  }
};

const nameOf = (a: { nameEn: string; nameHi: string }, l: Locale) => (l === 'hi' ? a.nameHi : a.nameEn);
const fmtDate = (iso: string, l: Locale) => new Date(iso).toLocaleDateString(l === 'hi' ? 'hi-IN' : 'en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

const newKey = () => {
  const b = new Uint8Array(18);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
};

function hashToTab(hash: string): TabKey {
  if (hash === 'business') return 'business';
  if (hash === 'crime') return 'crime';
  if (hash === 'judiciary') return 'judiciary';
  if (hash === 'mine' || hash.startsWith('mine-') || hash === 'signin' || hash === 'nearby') return 'myportal';
  if (hash === 'forum') return 'forum';
  if (hash === 'polls') return 'polls';
  if (hash === 'ground') return 'ground';
  if (hash === 'works') return 'works';
  if (hash === 'accountability') return 'accountability';
  if (hash === 'transparency' || hash.startsWith('office-')) return 'transparency';
  if (hash === 'emergency') return 'emergency';
  if (hash === 'dropbox') return 'dropbox';
  if (hash === 'privacy' || hash === 'feedback' || hash === 'charter') return 'privacy';
  return 'complaints';
}

function tabToHash(tab: TabKey): string {
  switch (tab) {
    case 'complaints': return 'file';
    case 'business': return 'business';
    case 'crime': return 'crime';
    case 'judiciary': return 'judiciary';
    case 'myportal': return 'mine';
    case 'forum': return 'forum';
    case 'polls': return 'polls';
    case 'ground': return 'ground';
    case 'works': return 'works';
    case 'accountability': return 'accountability';
    case 'transparency': return 'transparency';
    case 'emergency': return 'emergency';
    case 'dropbox': return 'dropbox';
    case 'privacy': return 'privacy';
  }
}

function scrollToSection(id: string) {
  requestAnimationFrame(() => {
    const el = document.getElementById(id);
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
}

function usePortalHash(): [string, TabKey, (tab: TabKey) => void, (mineId: string | null) => void] {
  const [hash, setHash] = useState(() => location.hash.slice(1));
  useEffect(() => {
    const on = () => {
      const h = location.hash.slice(1);
      setHash(h);
      if (h === 'signin' || h === 'nearby' || h === 'track' || h === 'feedback' || h === 'charter') {
        scrollToSection(h);
      }
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);

  const setTab = useCallback((tab: TabKey) => {
    const target = tabToHash(tab);
    location.hash = target;
    setHash(target);
  }, []);

  const setMineId = useCallback((mineId: string | null) => {
    const next = mineId ? `mine-${encodeURIComponent(mineId)}` : 'mine';
    location.hash = next;
    setHash(next);
  }, []);

  return [hash, hashToTab(hash), setTab, setMineId];
}

// ---------------------------------------------------------------------------
// Crisp inline SVG icons (zero external dependencies, CSP clean)
// ---------------------------------------------------------------------------
function TabIcon({ name }: { name: TabKey | 'pin' | 'shield' }) {
  const common = {
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    className: 'c-tabicon',
    'aria-hidden': true as const
  };
  switch (name) {
    case 'complaints':
      return <svg {...common}><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>;
    case 'business':
      return <svg {...common}><rect x="2" y="7" width="20" height="14" rx="2" /><path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2" /><path d="M2 13h20" /></svg>;
    case 'crime':
      return <svg {...common}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" /><path d="M12 8v4" /><path d="M12 16h.01" /></svg>;
    case 'judiciary':
      return <svg {...common}><path d="M12 3v18" /><path d="M5 7h14" /><path d="m6 7-3 7h6l-3-7Z" /><path d="m18 7-3 7h6l-3-7Z" /><path d="M8 21h8" /></svg>;
    case 'myportal':
      return <svg {...common}><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="m16 11 2 2 4-4" /></svg>;
    case 'forum':
      return <svg {...common}><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>;
    case 'polls':
      return <svg {...common}><path d="M9 11l3 3L22 4" /><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" /></svg>;
    case 'ground':
      return <svg {...common}><circle cx="12" cy="12" r="9" /><path d="m9 12 2 2 4-4" /><path d="M12 3v2M12 19v2M3 12h2M19 12h2" /></svg>;
    case 'works':
      return <svg {...common}><path d="M2 20h20" /><path d="M5 20V8l7-4 7 4v12" /><path d="M9 20v-6h6v6" /></svg>;
    case 'accountability':
      return <svg {...common}><circle cx="12" cy="8" r="6" /><path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11" /></svg>;
    case 'transparency':
      return <svg {...common}><path d="M3 3v18h18" /><path d="M7 16v-4M12 16V8M17 16v-7" /></svg>;
    case 'emergency':
      return <svg {...common}><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" /><path d="M12 9v4M12 17h.01" /></svg>;
    case 'dropbox':
      return <svg {...common}><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>;
    case 'privacy':
      return <svg {...common}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" /></svg>;
    case 'pin':
      return <svg {...common}><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" /><circle cx="12" cy="10" r="3" /></svg>;
    case 'shield':
      return <svg {...common}><path d="m9 12 2 2 4-4" /><circle cx="12" cy="12" r="9" /></svg>;
  }
}

// ---------------------------------------------------------------------------
// App shell
// ---------------------------------------------------------------------------
export function CitizenApp() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [locale, setLocaleState] = useState<Locale>(() => (store.get('np.citizen.locale') === 'en' ? 'en' : 'hi'));
  const setLocale = useCallback((l: Locale) => {
    setLocaleState(l);
    store.set('np.citizen.locale', l);
    if (session) void api('PUT', '/api/v1/citizen/locale', { locale: l }, l).catch(() => undefined);
  }, [session]);
  setApiLocale(locale);
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);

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
  const [areaOpen, setAreaOpen] = useState<boolean>(() => !store.get('np.citizen.area'));
  const setArea = (a: Area | null) => {
    setAreaState(a);
    store.set('np.citizen.area', a ? JSON.stringify(a) : null);
    if (a) setAreaOpen(false);
  };

  const [fallbackArea, setFallbackArea] = useState<Area>({ id: 'D144', nameEn: 'Gautam Buddha Nagar', nameHi: 'गौतम बुद्ध नगर', coarse: true });
  useEffect(() => {
    if (area) return;
    get<{ areas: AreaRow[] }>('/api/v1/public/areas?q=144').then((d) => {
      const hit = d.areas.find((x) => x.id === 'D144') ?? d.areas[0];
      if (hit) setFallbackArea({ id: hit.id, nameEn: hit.nameEn, nameHi: hit.nameHi, coarse: hit.childCount > 0 });
    }).catch(() => undefined);
  }, [area]);

  const activeArea = area ?? fallbackArea;
  const [theme, setThemeState] = useState<ThemeKey>(() => {
    const saved = store.get('np.citizen.theme');
    return saved && THEMES.some((x) => x.key === saved) ? (saved as ThemeKey) : 'tricolor';
  });
  const setTheme = useCallback((next: ThemeKey) => {
    setThemeState(next);
    store.set('np.citizen.theme', next);
  }, []);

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
        <Shell session={session} online={online} theme={theme} onSignedOut={() => setSession(null)}>
          <TabbedPortal
            session={session}
            onSignedIn={loadSession}
            area={area}
            activeArea={activeArea}
            setArea={setArea}
            areaOpen={areaOpen}
            setAreaOpen={setAreaOpen}
            theme={theme}
            setTheme={setTheme}
          />
        </Shell>
      </CLocaleContext.Provider>
    </LocaleContext.Provider>
  );
}

function Shell({ session, online, theme, onSignedOut, children }: { session: Session | null | undefined; online: boolean; theme: ThemeKey; onSignedOut: () => void; children: ReactNode }) {
  const { t, locale, setLocale } = useCT();
  const [tourOpen, setTourOpen] = useState(false);
  const out = useAction(async () => {
    await post('/api/v1/citizen/logout');
    setCsrf(null);
    onSignedOut();
  });

  return (
    <div className="c-page" data-theme={theme}>
      <div className="c-tricolor" aria-hidden="true" />
      <header className="c-top">
        <a className="c-brand" href="#file">
          <span className="c-mark" aria-hidden="true">◎</span>
          <span>{t('appName')}</span>
        </a>
        <div className="c-top-actions">
          <button type="button" className="c-ghost" onClick={() => setTourOpen(true)} data-testid="citizen-take-tour">
            {locale === 'hi' ? 'मार्गदर्शक टूर' : 'Take a Tour'}
          </button>
          {session ? (
            <button type="button" className="c-ghost" onClick={() => void out.run()} disabled={out.busy}>
              {t('signOut')}
            </button>
          ) : (
            <a className="c-ghost c-ghost-link" href="#signin">{t('signIn')}</a>
          )}
          <button
            type="button"
            className="c-ghost"
            data-testid="lang-toggle"
            lang={locale === 'hi' ? 'en' : 'hi'}
            onClick={() => setLocale(locale === 'hi' ? 'en' : 'hi')}
          >
            {t('langSwitch')}
          </button>
          <a className="c-ghost c-ghost-link" href="/console/">{t('staffLogin')}</a>
        </div>
      </header>
      <TourOverlay open={tourOpen} mode="citizen" locale={locale} onClose={() => setTourOpen(false)} />
      {!online && <div className="c-banner warn" role="status">{t('offline')}</div>}
      <main className="c-main">{children}</main>
      <footer className="c-foot muted">
        {t('footer')} · <a href="/console/">{t('staffLogin')}</a>
      </footer>
    </div>
  );
}

function TabbedPortal({
  session,
  onSignedIn,
  area,
  activeArea,
  setArea,
  areaOpen,
  setAreaOpen,
  theme,
  setTheme
}: {
  session: Session | null | undefined;
  onSignedIn: () => Promise<void>;
  area: Area | null;
  activeArea: Area;
  setArea: (a: Area | null) => void;
  areaOpen: boolean;
  setAreaOpen: (open: boolean) => void;
  theme: ThemeKey;
  setTheme: (next: ThemeKey) => void;
}) {
  const { t, locale } = useCT();
  const [hash, rawActiveTab, setTab, setMineHash] = usePortalHash();
  const [inlineGuideId, setInlineGuideId] = useState<string | null>(null);
  const [voiceDraft, setVoiceDraft] = useState<{ nonce: number; data: VoiceCapturedState } | null>(null);
  const selectedMineId = hash.startsWith('mine-') ? decodeURIComponent(hash.slice(5)) : null;

  const classifications = useAsync(() => get<{ classifications: Classifications }>('/api/v1/public/classifications'), []);
  const legoState = useAsync(
    () => get<{ modules: Record<string, boolean> }>(`/api/v1/public/lego-state?nodeId=${encodeURIComponent(activeArea.id)}`),
    [activeArea.id]
  );

  const openAreaSelector = useCallback(() => {
    setAreaOpen(true);
    scrollToSection('area');
  }, [setAreaOpen]);

  const allTabs: Array<{ key: TabKey; label: CKey; testId: string; tone: string; legoMod?: string }> = [
    { key: 'complaints', label: 'tabComplaints', testId: 'tab-file', tone: 'tab-file', legoMod: 'intake' },
    { key: 'business', label: 'tabBusiness', testId: 'tab-business', tone: 'tab-biz', legoMod: 'business' },
    { key: 'crime', label: 'tabCrimeBns', testId: 'tab-crime', tone: 'tab-crime', legoMod: 'crime' },
    { key: 'judiciary', label: 'tabJudiciary', testId: 'tab-judiciary', tone: 'tab-jud', legoMod: 'judiciary' },
    { key: 'myportal', label: 'tabMyPortal', testId: 'tab-mine', tone: 'tab-mine', legoMod: 'citizen' },
    { key: 'forum', label: 'tabForum', testId: 'tab-forum', tone: 'tab-forum', legoMod: 'forum' },
    { key: 'polls', label: 'tabPolls', testId: 'tab-polls', tone: 'tab-polls', legoMod: 'poll' },
    { key: 'ground', label: 'tabGroundAudit', testId: 'tab-ground', tone: 'tab-ground', legoMod: 'audit_ground' },
    { key: 'works', label: 'tabWorks', testId: 'tab-works', tone: 'tab-works', legoMod: 'works' },
    { key: 'accountability', label: 'tabAccountability', testId: 'tab-accountability', tone: 'tab-accountability', legoMod: 'accountability' },
    { key: 'transparency', label: 'tabTransparency', testId: 'tab-transparency', tone: 'tab-transparency', legoMod: 'pub' },
    { key: 'emergency', label: 'tabEmergency', testId: 'tab-emergency', tone: 'tab-emerg', legoMod: 'emergency' },
    { key: 'dropbox', label: 'tabWhistleblower', testId: 'tab-dropbox', tone: 'tab-dropbox', legoMod: 'dropbox' },
    { key: 'privacy', label: 'tabPrivacyCharter', testId: 'tab-privacy', tone: 'tab-privacy' }
  ];

  const modMap = legoState.data?.modules;
  const tabs = allTabs.filter((tb) => !tb.legoMod || !modMap || modMap[tb.legoMod] !== false);
  const activeTab: TabKey = tabs.some((tb) => tb.key === rawActiveTab) ? rawActiveTab : (tabs[0]?.key ?? 'privacy');

  const workflowHintForTab = (tKey: TabKey): VoiceWorkflow => {
    if (tKey === 'business') return 'BUSINESS_CASE';
    if (tKey === 'crime') return 'CRIME_REPORT';
    if (tKey === 'judiciary') return 'JUDICIARY_REQUEST';
    if (tKey === 'polls') return 'HEARING_REQUEST';
    if (tKey === 'ground') return 'GROUND_AUDIT';
    if (tKey === 'complaints') return 'GRIEVANCE';
    return 'AUTO';
  };

  const applyVoiceWorkflow = useCallback(
    (wf: Exclude<VoiceWorkflow, 'AUTO'>, captured: VoiceCapturedState, gpsArea?: { id: string; nameEn: string; nameHi: string } | null) => {
      if (gpsArea) setArea(gpsArea);
      if (wf === 'BUSINESS_CASE') setTab('business');
      else if (wf === 'CRIME_REPORT') setTab('crime');
      else if (wf === 'JUDICIARY_REQUEST') setTab('judiciary');
      else if (wf === 'HEARING_REQUEST' || wf === 'COMMUNITY_POLL') setTab('polls');
      else if (wf === 'GROUND_AUDIT') setTab('ground');
      else {
        setVoiceDraft({ nonce: Date.now(), data: captured });
        setTab('complaints');
      }
    },
    [setArea, setTab]
  );

  return (
    <div id="top" className="c-portal">
      {/* Masthead Card + Theme Selector + Area Switcher */}
      <section className="c-masthead-card">
        <div className="c-hero-row">
          <div className="c-hero-copy">
            <h1>{t('appName')}</h1>
            <p>{t('tagline')}</p>
            <p className="muted small">{t('portalSubtitle')}</p>
          </div>
          <div className="c-hero-tools">
            <div className="c-theme-strip" role="group" aria-label={t('themeLabel')} data-testid="theme-switcher">
              <span className="c-theme-title">{t('themeLabel')}:</span>
              {THEMES.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  data-testid={`theme-${item.key}`}
                  aria-pressed={theme === item.key}
                  className={`c-theme-btn${theme === item.key ? ' on' : ''}`}
                  onClick={() => setTheme(item.key)}
                >
                  <span className={`c-swatch sw-${item.key}`} aria-hidden="true" />
                  <span>{t(item.label)}</span>
                </button>
              ))}
            </div>
            <div className="c-trust-badges">
              <span className="c-badge c-badge-1"><TabIcon name="shield" />{t('trustDpdp')}</span>
              <span className="c-badge c-badge-2"><TabIcon name="dropbox" />{t('trustEncrypted')}</span>
              <span className="c-badge c-badge-3"><TabIcon name="complaints" />{t('trustSla')}</span>
            </div>
          </div>
        </div>

        <div id="area" className="c-area-strip">
          <div className="c-area-chip">
            <TabIcon name="pin" />
            <span>
              <strong>{nameOf(activeArea, locale)}</strong> ({activeArea.id})
              {activeArea.coarse && ` · ${t('areaUnsure')}`}
            </span>
          </div>
          <button
            type="button"
            className="secondary small"
            onClick={() => setAreaOpen(!areaOpen)}
            data-testid="toggle-area-picker"
          >
            {areaOpen ? t('areaHideAll') : t('areaShowAll')}
          </button>
        </div>

        {areaOpen && <AreaPicker onPick={setArea} />}
      </section>

      <VoiceAssistant
        nodeId={activeArea.id}
        locale={locale}
        activeWorkflowHint={workflowHintForTab(activeTab)}
        signedIn={Boolean(session)}
        onApplyToWorkflow={applyVoiceWorkflow}
      />

      {/* Sticky Top Tab Bar */}
      <div className="c-tabbar-wrap">
        <nav className="c-tabbar" role="tablist" aria-label={t('quickJump')}>
          {tabs.map((tab) => {
            const isActive = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={isActive}
                data-testid={tab.testId}
                className={`c-tabbtn${isActive ? ' active' : ''}${tab.tone ? ` ${tab.tone}` : ''}`}
                onClick={() => setTab(tab.key)}
              >
                <TabIcon name={tab.key} />
                <span>{t(tab.label)}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {session === undefined && <Loading />}

      {/* Active Tab Panel */}
      <div className="c-tabpanel" role="tabpanel" key={activeTab}>
        {activeTab === 'complaints' && (
          <div className="c-split-main">
            <FileSection
              session={session}
              area={area}
              activeArea={activeArea}
              onSelectArea={(a) => setArea(a)}
              onPickAreaClick={openAreaSelector}
              classifications={classifications.data?.classifications ?? {}}
              inlineGuideId={inlineGuideId}
              onSelectGuide={setInlineGuideId}
              voiceDraft={voiceDraft}
            />
            <TrackSection />
          </div>
        )}

        {activeTab === 'business' && (
          <BusinessPortal
            activeArea={activeArea}
            signedIn={Boolean(session)}
            onAreaChanged={(a) => setArea(a)}
            onNeedSignIn={() => {
              location.hash = 'signin';
            }}
          />
        )}

        {activeTab === 'crime' && (
          <CrimeBnsPortal
            activeArea={activeArea}
            onAreaChanged={(a) => setArea(a)}
          />
        )}

        {activeTab === 'judiciary' && (
          <JudiciaryPortal
            activeArea={activeArea}
            onAreaChanged={(a) => setArea(a)}
          />
        )}

        {activeTab === 'myportal' && (
          <>
            <div className="c-grid-2">
              <MineSection
                session={session}
                onSignedIn={onSignedIn}
                activeArea={activeArea}
                onPickAreaClick={openAreaSelector}
                selectedId={selectedMineId}
                onSelectId={setMineHash}
              />
              <NearbyPage area={activeArea} onPickAreaClick={openAreaSelector} signedIn={Boolean(session)} />
            </div>
            <ContactRequestsBox signedIn={Boolean(session)} />
          </>
        )}

        {activeTab === 'forum' && (
          <ForumAndNeedsPage
            area={activeArea}
            signedIn={Boolean(session)}
            onPickAreaClick={openAreaSelector}
            onNeedSignIn={() => {
              location.hash = 'signin';
            }}
          />
        )}

        {activeTab === 'polls' && (
          <PollsAndHearingsPage
            area={activeArea}
            signedIn={Boolean(session)}
            onPickAreaClick={openAreaSelector}
            onNeedSignIn={() => {
              location.hash = 'signin';
            }}
          />
        )}

        {activeTab === 'ground' && (
          <GroundAuditPage
            area={activeArea}
            signedIn={Boolean(session)}
            onPickAreaClick={openAreaSelector}
            onNeedSignIn={() => {
              location.hash = 'signin';
            }}
          />
        )}

        {activeTab === 'works' && (
          <WorksDirectoryPage area={activeArea} onPickAreaClick={openAreaSelector} />
        )}

        {activeTab === 'accountability' && (
          <AccountabilityPage
            area={activeArea}
            signedIn={Boolean(session)}
            onPickAreaClick={openAreaSelector}
            onNeedSignIn={() => {
              location.hash = 'signin';
            }}
          />
        )}

        {activeTab === 'transparency' && (
          <TransparencyPage
            area={activeArea}
            onPickAreaClick={openAreaSelector}
            onSelectGuide={(id) => {
              setInlineGuideId(id);
              location.hash = 'file';
            }}
          />
        )}

        {activeTab === 'emergency' && (
          <EmergencyPublicPage area={activeArea} onPickAreaClick={openAreaSelector} />
        )}

        {activeTab === 'dropbox' && <DropboxPublicPage />}

        {activeTab === 'privacy' && (
          <>
            <div className="c-grid-2">
              <PrivacyPage signedIn={Boolean(session)} />
              <FeedbackPage signedIn={Boolean(session)} />
            </div>
            <CharterPage />
          </>
        )}
      </div>
    </div>
  );
}

export function Loading() {
  const { t } = useCT();
  return <p className="muted" aria-busy="true">{t('loading')}</p>;
}

// ---------------------------------------------------------------------------
// Area picker (F05): drill down or search all areas
// ---------------------------------------------------------------------------
export function AreaPicker({ onPick }: { onPick: (a: Area) => void }) {
  const { t, locale } = useCT();
  const [parent, setParent] = useState<string | undefined>(undefined);
  const [q, setQ] = useState('');
  const qs = q.trim().length >= 2 ? `q=${encodeURIComponent(q.trim())}` : parent ? `parentId=${parent}` : '';
  const data = useAsync(() => get<{ path: Area[]; areas: AreaRow[] }>(`/api/v1/public/areas${qs ? `?${qs}` : ''}`), [qs]);
  const current = data.data?.path.at(-1);
  return (
    <div className="c-section">
      <p className="muted small">{t('areaHelp')}</p>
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
              onClick={() => { setQ(''); if (a.childCount > 0) setParent(a.id); else if (a.filingOpen) onPick({ id: a.id, nameEn: a.nameEn, nameHi: a.nameHi, coarse: false }); }}
              disabled={a.childCount === 0 && !a.filingOpen}
            >
              <span>{nameOf(a, locale)}</span>
              <span className="muted small">
                {a.childCount > 0 ? `${a.childCount} ${t('areaFiner')} ›` : a.filingOpen ? t('areaChoose') : t('areaNotOpen')}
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
// File (F01, F03, Departments/Ministries, Services, Business, Friction)
// ---------------------------------------------------------------------------
type Filed = { id: string; referenceCode: string; receiptSecret?: string; personalDataFound: string[]; shareWithheld?: boolean };
type Locality = { id: string; kind: string; nameEn: string; nameHi: string };
type IdentityMode = 'CITIZEN' | 'BUSINESS' | 'ANONYMOUS';

function FileSection({
  session,
  area,
  activeArea,
  onSelectArea,
  onPickAreaClick,
  classifications,
  inlineGuideId,
  onSelectGuide,
  voiceDraft
}: {
  session: Session | null | undefined;
  area: Area | null;
  activeArea: Area;
  onSelectArea: (a: Area) => void;
  onPickAreaClick: () => void;
  classifications: Classifications;
  inlineGuideId: string | null;
  onSelectGuide: (id: string | null) => void;
  voiceDraft?: { nonce: number; data: VoiceCapturedState } | null;
}) {
  const { t, locale } = useCT();
  const [identity, setIdentity] = useState<IdentityMode>(() => (session ? 'CITIZEN' : 'ANONYMOUS'));
  const [areaUnsure, setAreaUnsure] = useState<boolean>(() => Boolean(activeArea.coarse));
  const [serviceId, setServiceId] = useState('');
  const [entityId, setEntityId] = useState('');
  const [extraEntityIds, setExtraEntityIds] = useState<string[]>([]);
  const [subtype, setSubtype] = useState('STANDARD');
  const [localityId, setLocalityId] = useState('');
  const [pinCode, setPinCode] = useState('');
  const [postOffice, setPostOffice] = useState('');
  const [addressLine, setAddressLine] = useState('');

  const [sectorFormality, setSectorFormality] = useState('MSME');
  const [operatingContext, setOperatingContext] = useState('SHOP_ESTABLISHMENT');
  const [gstin, setGstin] = useState('');
  const [udyamNumber, setUdyamNumber] = useState('');
  const [tradeLicenseNumber, setTradeLicenseNumber] = useState('');
  const [vendingCertificateNumber, setVendingCertificateNumber] = useState('');

  const [frictionOccurred, setFrictionOccurred] = useState(false);
  const [frictionReasons, setFrictionReasons] = useState<string[]>([]);
  const [frictionOther, setFrictionOther] = useState('');

  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [shareable, setShareable] = useState(false);
  const [location, setLocation] = useState<{ lat: number; lng: number } | null>(null);
  const [locMsg, setLocMsg] = useState<string | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [stage, setStage] = useState<string | null>(null);
  const [key, setKey] = useState(newKey);
  const [filed, setFiled] = useState<Filed | null>(null);

  useEffect(() => {
    setAreaUnsure(area ? Boolean(area.coarse) : Boolean(activeArea.coarse));
    setServiceId('');
    setEntityId('');
    setExtraEntityIds([]);
    setLocalityId('');
  }, [area, activeArea.id, activeArea.coarse]);

  useEffect(() => {
    if (!session && identity !== 'ANONYMOUS') setIdentity('ANONYMOUS');
  }, [session, identity]);

  const services = useAsync(() => get<{ services: Service[] }>(`/api/v1/public/services?nodeId=${encodeURIComponent(activeArea.id)}`), [activeArea.id]);
  const entities = useAsync(() => get<{ entities: Entity[] }>(`/api/v1/public/entities?nodeId=${encodeURIComponent(activeArea.id)}`), [activeArea.id]);
  const localities = useAsync(() => get<{ localities: Locality[] }>(`/api/v1/public/localities?nodeId=${encodeURIComponent(activeArea.id)}`), [activeArea.id]);

  useEffect(() => {
    if (!voiceDraft) return;
    const d = voiceDraft.data;
    if (d.subject) setSubject(d.subject);
    if (d.description) setDescription(d.description);
    if (d.pinCode) setPinCode(d.pinCode);
    if (d.addressLine) setAddressLine(d.addressLine);
    if (d.gpsLat !== undefined && d.gpsLng !== undefined) {
      setLocation({ lat: d.gpsLat, lng: d.gpsLng });
      setLocMsg('GPS attached from Voice Assistant');
    }
    if (d.departmentName && entities.data?.entities?.length) {
      const needle = d.departmentName.toLowerCase().split(/[&\s,/]+/).filter((w) => w.length >= 4);
      const hit = entities.data.entities.find((ent) => needle.some((w) => ent.nameEn.toLowerCase().includes(w)));
      if (hit) setEntityId(hit.id);
    }
  }, [voiceDraft, entities.data]);

  const groupedEntities = useMemo(() => {
    const all = entities.data?.entities ?? [];
    return {
      CENTRAL: all.filter((e) => e.entityLevel === 'CENTRAL'),
      STATE: all.filter((e) => e.entityLevel === 'STATE'),
      DISTRICT: all.filter((e) => e.entityLevel === 'DISTRICT'),
      LOCAL: all.filter((e) => e.entityLevel === 'LOCAL')
    };
  }, [entities.data]);

  const subtypes = classifications.grievanceSubtype?.length
    ? classifications.grievanceSubtype
    : [{ code: 'STANDARD', nameEn: 'Standard', nameHi: 'सामान्य' }];
  const formalities = classifications.sectorFormality?.length
    ? classifications.sectorFormality
    : [{ code: 'MSME', nameEn: 'MSME (Udyam-registered)', nameHi: 'एमएसएमई (उद्यम-पंजीकृत)' }];
  const contexts = classifications.operatingContext?.length
    ? classifications.operatingContext
    : [{ code: 'SHOP_ESTABLISHMENT', nameEn: 'Regular shop/establishment', nameHi: 'सामान्य दुकान/प्रतिष्ठान' }];
  const frictionOpts = classifications.grievanceFrictionReason ?? [];

  const anonymous = identity === 'ANONYMOUS';

  const submit = useAction(async (e: FormEvent) => {
    e.preventDefault();
    try {
      const extraFiltered = extraEntityIds.filter((id) => id && id !== entityId).slice(0, 5);
      const complainant = {
        type: identity,
        ...(identity === 'BUSINESS'
          ? {
              businessProfile: {
                sectorFormality,
                operatingContext,
                ...(gstin.trim() ? { gstin: gstin.trim() } : {}),
                ...(udyamNumber.trim() ? { udyamNumber: udyamNumber.trim() } : {}),
                ...(tradeLicenseNumber.trim() ? { tradeLicenseNumber: tradeLicenseNumber.trim() } : {}),
                ...(vendingCertificateNumber.trim() ? { vendingCertificateNumber: vendingCertificateNumber.trim() } : {})
              }
            }
          : {}),
        ...(frictionOccurred && frictionReasons.length > 0
          ? {
              frictionReport: {
                occurred: true,
                reasonCodes: frictionReasons,
                ...(frictionReasons.includes('OTHER') && frictionOther.trim() ? { otherText: frictionOther.trim() } : {})
              }
            }
          : {})
      };

      const body = {
        nodeId: activeArea.id,
        areaUnsure,
        subtype,
        subject,
        description,
        locale,
        shareable,
        ...(serviceId ? { serviceId } : {}),
        ...(entityId ? { entityId } : {}),
        ...(extraFiltered.length ? { additionalEntityIds: extraFiltered } : {}),
        ...(localityId ? { localityId } : {}),
        ...(pinCode ? { pinCode } : {}),
        ...(postOffice ? { postOffice } : {}),
        ...(addressLine.trim() ? { addressLine: addressLine.trim() } : {}),
        ...(location ? { location } : {}),
        complainant
      };

      let pow: string | null = null;
      if (anonymous) {
        setStage(t('checking'));
        pow = await solvePow();
      }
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

  if (filed) {
    return (
      <section id="file">
        <FiledCard
          filed={filed}
          onAnother={() => {
            setFiled(null);
            setSubject('');
            setDescription('');
            setServiceId('');
            setEntityId('');
            setExtraEntityIds([]);
            setLocalityId('');
            setFrictionOccurred(false);
            setFrictionReasons([]);
            setFrictionOther('');
            setFiles([]);
            setKey(newKey());
          }}
        />
      </section>
    );
  }

  const selService = services.data?.services.find((s) => s.id === serviceId);
  const accept = anonymous ? 'image/jpeg,image/png' : 'image/jpeg,image/png,application/pdf,video/mp4,audio/mp4,audio/ogg';

  return (
    <section id="file" className="c-card">
      <form onSubmit={(e) => void submit.run(e)}>
        <div className="c-spread">
          <div>
            <h2>{t('file')}</h2>
            <p className="small muted">{t('fileHelp')}</p>
          </div>
          <button type="button" className="secondary small" onClick={onPickAreaClick}>{t('areaChange')}</button>
        </div>

        {/* Step 1: Jurisdiction & Identity */}
        <div className="c-step-block">
          <div className="c-step-head">
            <span className="c-step-num">1</span>
            <h3>{t('step1Label')}</h3>
          </div>
          <p className="small">
            <strong>{t('areaChosen')}:</strong> {nameOf(activeArea, locale)}
          </p>
          <LocationPicker
            activeArea={activeArea}
            onAreaSelected={(a) => onSelectArea(a)}
            value={{ pinCode, postOffice, addressLine, location }}
            onChange={(v) => {
              onSelectArea(v.area);
              setPinCode(v.pinCode);
              setPostOffice(v.postOffice);
              setAddressLine(v.addressLine);
              setLocation(v.location);
            }}
          />
          <label className="c-check c-check-plain">
            <input type="checkbox" checked={areaUnsure} onChange={(e) => setAreaUnsure(e.target.checked)} name="areaUnsure" />
            <span>{t('areaUnsure')}</span>
          </label>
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
            <label className={`c-choice ${identity === 'CITIZEN' ? 'on' : ''}`}>
              <input type="radio" name="who" checked={identity === 'CITIZEN'} disabled={!session} onChange={() => setIdentity('CITIZEN')} />
              <span>
                <strong>{t('named')}</strong>
                <small>{t('namedHelp')} {!session && <a href="#signin">{t('signIn')} →</a>}</small>
              </span>
            </label>
            <label className={`c-choice ${identity === 'BUSINESS' ? 'on' : ''}`}>
              <input type="radio" name="who" checked={identity === 'BUSINESS'} disabled={!session} onChange={() => setIdentity('BUSINESS')} data-testid="complainant-business" />
              <span>
                <strong>{t('business')}</strong>
                <small>{t('businessHelp')} {!session && <a href="#signin">{t('signIn')} →</a>}</small>
              </span>
            </label>
            <label className={`c-choice ${identity === 'ANONYMOUS' ? 'on' : ''}`}>
              <input type="radio" name="who" checked={identity === 'ANONYMOUS'} onChange={() => { setIdentity('ANONYMOUS'); setFiles((fs) => fs.filter((f) => f.type === 'image/jpeg' || f.type === 'image/png')); }} data-testid="anonymous" />
              <span>
                <strong>{t('anonymous')}</strong>
                <small>{t('anonymousHelp')}</small>
              </span>
            </label>
          </fieldset>
          {identity === 'BUSINESS' && (
            <div className="c-section c-subbox" data-testid="business-profile-fields">
              <div className="c-two">
                <label className="c-field">
                  <span>{t('sectorFormality')}</span>
                  <select className="c-input" name="sectorFormality" value={sectorFormality} onChange={(e) => setSectorFormality(e.target.value)}>
                    {formalities.map((v) => <option key={v.code} value={v.code}>{nameOf(v, locale)}</option>)}
                  </select>
                </label>
                <label className="c-field">
                  <span>{t('operatingContext')}</span>
                  <select className="c-input" name="operatingContext" value={operatingContext} onChange={(e) => setOperatingContext(e.target.value)}>
                    {contexts.map((v) => <option key={v.code} value={v.code}>{nameOf(v, locale)}</option>)}
                  </select>
                </label>
              </div>
              <div className="c-two">
                <label className="c-field">
                  <span>{t('gstin')}</span>
                  <input className="c-input" name="gstin" maxLength={20} value={gstin} onChange={(e) => setGstin(e.target.value)} />
                </label>
                <label className="c-field">
                  <span>{t('udyamNumber')}</span>
                  <input className="c-input" name="udyamNumber" maxLength={30} value={udyamNumber} onChange={(e) => setUdyamNumber(e.target.value)} />
                </label>
                <label className="c-field">
                  <span>{t('tradeLicenseNumber')}</span>
                  <input className="c-input" name="tradeLicenseNumber" maxLength={60} value={tradeLicenseNumber} onChange={(e) => setTradeLicenseNumber(e.target.value)} />
                </label>
                <label className="c-field">
                  <span>{t('vendingCertificateNumber')}</span>
                  <input className="c-input" name="vendingCertificateNumber" maxLength={60} value={vendingCertificateNumber} onChange={(e) => setVendingCertificateNumber(e.target.value)} />
                </label>
              </div>
            </div>
          )}
        </div>

        {/* Step 2: Department / Ministry & Notified Service */}
        <div className="c-step-block">
          <div className="c-step-head">
            <span className="c-step-num">2</span>
            <h3>{t('step2Label')}</h3>
          </div>
          <label className="c-field">
            <span>{t('departmentOrMinistry')}</span>
            <select className="c-input" name="entityId" value={entityId} onChange={(e) => setEntityId(e.target.value)} data-testid="entity-select">
              <option value="">{t('departmentNone')}</option>
              {groupedEntities.DISTRICT.length > 0 && (
                <optgroup label={t('departmentGroupDistrict')}>
                  {groupedEntities.DISTRICT.map((e) => <option key={e.id} value={e.id}>{nameOf(e, locale)}</option>)}
                </optgroup>
              )}
              {groupedEntities.LOCAL.length > 0 && (
                <optgroup label={t('departmentGroupLocal')}>
                  {groupedEntities.LOCAL.map((e) => <option key={e.id} value={e.id}>{nameOf(e, locale)}</option>)}
                </optgroup>
              )}
              {groupedEntities.STATE.length > 0 && (
                <optgroup label={t('departmentGroupState')}>
                  {groupedEntities.STATE.map((e) => <option key={e.id} value={e.id}>{nameOf(e, locale)}</option>)}
                </optgroup>
              )}
              {groupedEntities.CENTRAL.length > 0 && (
                <optgroup label={t('departmentGroupCentral')}>
                  {groupedEntities.CENTRAL.map((e) => <option key={e.id} value={e.id}>{nameOf(e, locale)}</option>)}
                </optgroup>
              )}
            </select>
          </label>
          {(entities.data?.entities.length ?? 0) > 1 && (
            <details className="c-section">
              <summary>{t('additionalDepartments')}{extraEntityIds.length > 0 ? ` (${extraEntityIds.length}/5)` : ''}</summary>
              <div className="c-dept-grid">
                {entities.data!.entities.filter((e) => e.id !== entityId).map((e) => {
                  const checked = extraEntityIds.includes(e.id);
                  return (
                    <label key={e.id} className="c-check c-check-plain small">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!checked && extraEntityIds.length >= 5}
                        onChange={(ev) =>
                          setExtraEntityIds((prev) => (ev.target.checked ? [...prev, e.id].slice(0, 5) : prev.filter((x) => x !== e.id)))
                        }
                      />
                      <span>{nameOf(e, locale)}</span>
                    </label>
                  );
                })}
              </div>
            </details>
          )}
          <div className="c-two">
            <label className="c-field">
              <span>{t('service')}</span>
              <select
                className="c-input"
                name="serviceId"
                value={serviceId}
                onChange={(e) => { setServiceId(e.target.value); if (!e.target.value) onSelectGuide(null); }}
              >
                <option value="">{t('serviceNone')}</option>
                {services.data?.services.map((s) => (
                  <option key={s.id} value={s.id}>
                    {nameOf(s, locale)} · {locale === 'hi' ? s.departmentHi : s.departmentEn}
                  </option>
                ))}
              </select>
              {selService && (
                <small className="c-sla">
                  {t('serviceSla', { n: selService.slaDays })} ·{' '}
                  <button type="button" className="link" onClick={() => onSelectGuide(inlineGuideId === selService.id ? null : selService.id)}>
                    {t('guide')}
                  </button>
                </small>
              )}
            </label>
            <label className="c-field">
              <span>{t('complaintType')}</span>
              <select className="c-input" name="subtype" value={subtype} onChange={(e) => setSubtype(e.target.value)}>
                {subtypes.map((v) => <option key={v.code} value={v.code}>{nameOf(v, locale)}</option>)}
              </select>
            </label>
          </div>
          {inlineGuideId && <ServiceGuidePage id={inlineGuideId} onClose={() => onSelectGuide(null)} />}
        </div>

        {/* Step 3: Issue & Service Friction */}
        <div className="c-step-block">
          <div className="c-step-head">
            <span className="c-step-num">3</span>
            <h3>{t('step3Label')}</h3>
          </div>
          <label className="c-field">
            <span>{t('subject')}</span>
            <input className="c-input" name="subject" required minLength={3} maxLength={300} value={subject} onChange={(e) => setSubject(e.target.value)} />
            <small className="muted">{t('subjectHelp')}</small>
          </label>
          <label className="c-field">
            <span>{t('description')}</span>
            <textarea className="c-input" name="description" required maxLength={5000} rows={5} value={description} onChange={(e) => setDescription(e.target.value)} />
            <small className="muted">{t('descriptionHelp')} {description.length}/5000</small>
          </label>
          <label className="c-check c-check-plain">
            <input type="checkbox" checked={frictionOccurred} onChange={(e) => setFrictionOccurred(e.target.checked)} name="frictionOccurred" />
            <span>{t('frictionToggle')}<br /><small className="muted">{t('frictionHelp')}</small></span>
          </label>
          {frictionOccurred && (
            <div className="c-subbox">
              <div className="c-dept-grid">
                {frictionOpts.map((r) => (
                  <label key={r.code} className="c-check c-check-plain small">
                    <input
                      type="checkbox"
                      checked={frictionReasons.includes(r.code)}
                      onChange={(e) =>
                        setFrictionReasons((prev) => (e.target.checked ? [...prev, r.code] : prev.filter((x) => x !== r.code)))
                      }
                    />
                    <span>{nameOf(r, locale)}</span>
                  </label>
                ))}
              </div>
              {frictionReasons.includes('OTHER') && (
                <label className="c-field">
                  <span>{t('frictionOther')}</span>
                  <input className="c-input" maxLength={1000} value={frictionOther} onChange={(e) => setFrictionOther(e.target.value)} required />
                </label>
              )}
            </div>
          )}
        </div>

        {/* Step 4: Evidence, GPS & Submission */}
        <div className="c-step-block">
          <div className="c-step-head">
            <span className="c-step-num">4</span>
            <h3>{t('step4Label')}</h3>
          </div>
          <label className="c-field">
            <span>{t('attach')}</span>
            <input className="c-input" type="file" name="files" multiple accept={accept} onChange={(e) => setFiles([...(e.target.files ?? [])].slice(0, 10))} />
            <small className="muted">{anonymous ? t('attachAnonHelp') : t('attachHelp')}</small>
            {files.length > 0 && <small>{t('attached')}: {files.map((f) => f.name).join(', ')}</small>}
          </label>
          <div className="c-field">
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setLocMsg(null);
                navigator.geolocation?.getCurrentPosition(
                  (p) => { setLocation({ lat: Math.round(p.coords.latitude * 1e6) / 1e6, lng: Math.round(p.coords.longitude * 1e6) / 1e6 }); setLocMsg(t('locationAdded')); },
                  () => setLocMsg(t('locationFail')),
                  { enableHighAccuracy: true, timeout: 10_000 }
                );
              }}
            >
              {t('useLocation')}
            </button>
            {locMsg && <small className={location ? 'ok' : 'muted'}>{locMsg}</small>}
          </div>
          <label className="c-check c-check-plain">
            <input type="checkbox" name="shareable" checked={shareable} onChange={(e) => setShareable(e.target.checked)} />
            <span>{t('shareable')}<br /><small className="muted">{t('shareableHelp')}</small></span>
          </label>
          <ErrorBox error={submit.error} />
          {stage && <p className="muted small" role="status">{stage}</p>}
          <button type="submit" className="c-full" disabled={submit.busy}>{submit.busy ? t('submitting') : t('submit')}</button>
        </div>
      </form>
    </section>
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
// Track (F03, F09)
// ---------------------------------------------------------------------------
type RefView = { referenceCode: string; status: string; subject: string; createdAt: string; slaDueAt: string | null };

function TrackSection() {
  const { t } = useCT();
  const [mode, setMode] = useState<'ref' | 'receipt'>('ref');
  const [value, setValue] = useState('');
  const [receiptUsed, setReceiptUsed] = useState('');
  const [ref, setRef] = useState<RefView | null>(null);
  const [full, setFull] = useState<PublicView | null>(null);
  const go = useAction(async (e: FormEvent) => {
    e.preventDefault();
    setRef(null);
    setFull(null);
    const v = value.trim();
    if (mode === 'ref') setRef(await get<RefView>(`/api/v1/intake/grievances/lookup?referenceCode=${encodeURIComponent(v)}`));
    else {
      setFull(await post<PublicView>('/api/v1/receipts/lookup', { secret: v }));
      setReceiptUsed(v);
    }
  });
  return (
    <section id="track" className="c-card">
      <form onSubmit={(e) => void go.run(e)}>
        <h2>{t('track')}</h2>
        <p className="small muted">{t('trackHelp')}</p>
        <div className="c-seg" role="tablist">
          {(['ref', 'receipt'] as const).map((m) => (
            <button key={m} type="button" role="tab" aria-selected={mode === m} className={mode === m ? 'on' : ''} onClick={() => { setMode(m); setValue(''); setReceiptUsed(''); setRef(null); setFull(null); }}>
              {t(m === 'ref' ? 'trackByRef' : 'trackByReceipt')}
            </button>
          ))}
        </div>
        <input className="c-input" name="track" required aria-label={t(mode === 'ref' ? 'trackByRef' : 'trackByReceipt')} value={value} onChange={(e) => setValue(e.target.value)} placeholder={mode === 'ref' ? 'NP-…-000001' : ''} autoComplete="off" spellCheck={false} />
        <ErrorBox error={go.error} />
        <button type="submit" className="c-full" disabled={go.busy}>{t('trackGo')}</button>
      </form>
      {ref && <StatusCard v={{ ...ref, timeline: [], closure: null }} />}
      {full && <StatusCard v={full}><EvidenceList items={full.evidence ?? []} receiptSecret={receiptUsed} /></StatusCard>}
    </section>
  );
}

export function StatusPill({ status }: { status: string }) {
  const { t } = useCT();
  const tone = status === 'CLOSED' || status === 'RESOLVED' ? 'ok' : status === 'REJECTED' ? 'off' : status === 'NEW' ? 'info' : 'warn';
  return <span className={`pill pill-${tone}`} data-status={status}>{t(`s_${status}` as CKey)}</span>;
}

function StatusCard({ v, children }: { v: { referenceCode: string; subject: string; status: string; createdAt: string; slaDueAt: string | null; area?: Area; supports?: number; mergedInto?: string | null; timeline: { status: string; at: string }[]; closure: PublicView['closure'] }; children?: ReactNode }) {
  const { t, locale } = useCT();
  const overdue = v.slaDueAt && !['RESOLVED', 'CLOSED', 'REJECTED', 'MERGED'].includes(v.status) && new Date(v.slaDueAt).getTime() < Date.now();
  return (
    <div className="c-section" data-testid="status-card">
      <div className="c-spread">
        <span className="mono">{v.referenceCode}</span>
        <StatusPill status={v.status} />
      </div>
      <h3>{v.subject}</h3>
      <dl className="c-facts">
        {v.area && (<><dt>{t('areaChosen')}</dt><dd>{nameOf(v.area, locale)}</dd></>)}
        <dt>{t('filedOn')}</dt><dd>{fmtDate(v.createdAt, locale)}</dd>
        {v.slaDueAt && (<><dt>{t('dueBy')}</dt><dd>{fmtDate(v.slaDueAt, locale)}{overdue && <span className="pill pill-off c-ml">{t('overdue')}</span>}</dd></>)}
        {typeof v.supports === 'number' && v.supports > 0 && (<><dt>{locale === 'hi' ? 'समर्थन' : 'Supporters'}</dt><dd>{v.supports}</dd></>)}
        {v.mergedInto && (<><dt>{locale === 'hi' ? 'मुख्य शिकायत' : 'Joined with'}</dt><dd className="mono">{v.mergedInto}</dd></>)}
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
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sign in (F02) + My Complaints
// ---------------------------------------------------------------------------
function MineSection({
  session,
  onSignedIn,
  activeArea,
  onPickAreaClick,
  selectedId,
  onSelectId
}: {
  session: Session | null | undefined;
  onSignedIn: () => Promise<void>;
  activeArea: Area;
  onPickAreaClick: () => void;
  selectedId: string | null;
  onSelectId: (id: string | null) => void;
}) {
  const { t, locale } = useCT();
  const [mobile, setMobile] = useState('');
  const [otp, setOtp] = useState('');
  const [sent, setSent] = useState(false);
  const send = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/citizen/otp/request', { mobileNumber: mobile, nodeId: activeArea.id });
    setSent(true);
  });
  const verify = useAction(async (e: FormEvent) => {
    e.preventDefault();
    const r = await post<{ csrfToken: string }>('/api/v1/citizen/otp/verify', { mobileNumber: mobile, nodeId: activeArea.id, otp });
    setCsrf(r.csrfToken);
    setSent(false);
    setOtp('');
    await onSignedIn();
  });

  if (!session) {
    return (
      <section id="mine" className="c-card">
        <div id="signin" className="c-spread">
          <h2>{t('mine')} · {t('signIn')}</h2>
          <button type="button" className="secondary small" onClick={onPickAreaClick}>{t('areaChange')}</button>
        </div>
        <p className="small muted">{t('mineHelp')}</p>
        <p className="muted small">{t('areaChosen')}: {nameOf(activeArea, locale)}</p>
        {!sent ? (
          <form onSubmit={(e) => void send.run(e)} className="c-narrow-inline">
            <label className="c-field">
              <span>{t('mobile')}</span>
              <input className="c-input" name="mobile" inputMode="numeric" autoComplete="tel-national" maxLength={14} required value={mobile} onChange={(e) => setMobile(e.target.value)} />
              <small className="muted">{t('mobileHelp')}</small>
            </label>
            <ErrorBox error={send.error} />
            <button type="submit" className="c-full" disabled={send.busy}>{t('sendCode')}</button>
          </form>
        ) : (
          <form onSubmit={(e) => void verify.run(e)} className="c-narrow-inline">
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
      </section>
    );
  }

  return <SignedInMine selectedId={selectedId} onSelectId={onSelectId} />;
}

function SignedInMine({ selectedId, onSelectId }: { selectedId: string | null; onSelectId: (id: string | null) => void }) {
  const { t, locale } = useCT();
  const data = useAsync(() => get<{ grievances: MineRow[] }>('/api/v1/citizen/grievances'), []);
  return (
    <section id="mine" className="c-card">
      <div className="c-spread">
        <h2>{t('mine')}</h2>
        <button type="button" className="secondary small" onClick={data.reload}>{t('open')}</button>
      </div>
      <ErrorBox error={data.error} onRetry={data.reload} />
      {data.loading && <Loading />}
      {data.data?.grievances.length === 0 && <p className="muted">{t('noComplaints')}</p>}
      <ul className="c-list c-mine" data-testid="mine-list">
        {data.data?.grievances.map((g) => (
          <li key={g.id}>
            <button type="button" className="c-row" onClick={() => onSelectId(selectedId === g.id ? null : g.id)}>
              <span>
                <strong>{g.subject}</strong>
                <small className="muted">{g.referenceCode} · {nameOf(g.area, locale)} · {fmtDate(g.createdAt, locale)}</small>
              </span>
              <span className="c-col-end">
                <StatusPill status={g.status} />
                {g.awaitingConfirmation && <span className="pill pill-warn">{t('awaiting')}</span>}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {selectedId && <MineDetail id={selectedId} onClose={() => onSelectId(null)} />}
    </section>
  );
}

function MineDetail({ id, onClose }: { id: string; onClose: () => void }) {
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
    <div className="c-section">
      <div className="c-spread">
        <span className="muted small">{t('mine')}</span>
        <button type="button" className="secondary small" onClick={onClose}>{t('closeDetail')}</button>
      </div>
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
    </div>
  );
}

export type { Area, PublicView };
export { nameOf, fmtDate };
