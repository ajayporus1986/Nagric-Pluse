/**
 * Console root: decides between the sign-in flow and the main shell, owns the
 * selected area (jurisdiction node), and builds navigation from the caller's
 * capability map, so the UI never shows functions the API would refuse.
 */
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api, get, setApiLocale, setCsrf, setSessionLostHandler } from './api';
import { ErrorBoundary, ErrorBox, useAsync } from './components';
import { DICTS, LocaleContext, useT, type TKey } from './i18n';
import { ChangePasswordForm, LoginForm, MfaEnrollForm, MfaVerifyForm, type NextStep } from './pages/SignIn';
import { ModulesPage } from './pages/Modules';
import { RegistryPage } from './pages/Registry';
import { OrgPage } from './pages/Org';
import { ClassificationPage } from './pages/Classification';
import { GrievancesPage } from './pages/Grievances';
import { CaseInboxPage } from './pages/CaseInbox';
import { AccountabilityPage } from './pages/Accountability';
import { ChangesPage } from './pages/Changes';
import { UsersPage } from './pages/Users';
import { KillPage } from './pages/Kill';
import { AuditPage } from './pages/Audit';
import { SessionsPage } from './pages/Sessions';
import { AiPage } from './pages/AiPage';
import { SourcesPage } from './pages/SourcesPage';
import { AccountExtras, AppealsPage, CoveragePage, LadderPage, NotifyPage, OfficesPage, PrivacyDeskPage } from './pages/Phase5';
import { BridgePage, FederationPage, SimulatorPage, WorkloadPage } from './pages/Phase6';
import { ForumPage, GeoPage, GovCouncilPage, LearnPage, MccPage, PartyDeskPage } from './pages/Phase7';
import { DropboxCellPage, EmergencyPage, FilesPage, GroundAuditPage, IntegrityPage, WorksPage } from './pages/Phase8';
import { ChannelIntelPage, CrisisPage, PollsPage, PubPage, VaultPage } from './pages/Phase9';
import { BusinessDashboardPage, CrimeConsolePage, JudiciaryConsolePage } from './pages/ExtensionPages';
import { AnalyticsConsolePage } from './pages/AnalyticsConsole';
import { AccessGovernancePage, EnginesAndArchPage, HierarchyConsolePage, OfficersConsolePage } from './pages/EnterpriseConsoles';
import { DeathSyncPage, IntegrationHealthPage } from './pages/IntegrationAndDeathPages';
import { DocsPortalPage } from './pages/DocsPortal';
import { TourOverlay } from './components/TourOverlay';
import type { Capabilities, SessionInfo, TreeNode } from './types';
import { getRole, ERRORS, type Locale } from '@np/shared';

/** Tabs and the capability that makes each visible. */
const TABS: { id: string; label: TKey; needs?: [string, string]; anyNeeds?: [string, string][] }[] = [
  { id: 'analytics', label: 'nav_analytics', anyNeeds: [['agg.metrics', 'view'], ['case.inbox', 'view'], ['platform.modules', 'view']] },
  { id: 'hierarchy', label: 'nav_hierarchy', needs: ['platform.scope', 'view'] },
  { id: 'officers', label: 'nav_officers', anyNeeds: [['vault.officers', 'view'], ['registry.vacancies', 'view'], ['case.workload', 'view']] },
  { id: 'access', label: 'nav_access', anyNeeds: [['iam.jit', 'view'], ['iam.users', 'view']] },
  { id: 'engines', label: 'nav_engines', anyNeeds: [['platform.mdm', 'view'], ['platform.workflows', 'view'], ['platform.forms', 'view'], ['ai.admin', 'view']] },
  { id: 'modules', label: 'nav_modules', needs: ['platform.modules', 'view'] },
  { id: 'registry', label: 'nav_registry', needs: ['registry.offices', 'view'] },
  { id: 'org', label: 'nav_org', needs: ['org.directory', 'view'] },
  { id: 'classification', label: 'nav_classification', needs: ['platform.scope', 'view'] },
  { id: 'intake', label: 'nav_intake', needs: ['intake.grievances', 'view'] },
  { id: 'case', label: 'nav_case', needs: ['case.inbox', 'view'] },
  { id: 'accountability', label: 'nav_accountability', needs: ['accountability.dashboard', 'view'] },
  { id: 'appeals', label: 'nav_appeals', needs: ['appeal.appeals', 'view'] },
  { id: 'ladder', label: 'nav_ladder', needs: ['case.escalation_ladder', 'view'] },
  { id: 'offices', label: 'nav_offices', needs: ['registry.offices', 'view'] },
  { id: 'notify', label: 'nav_notify', needs: ['notify.deliveries', 'view'] },
  { id: 'privacy', label: 'nav_privacy', needs: ['consent.platform_complaints', 'view'] },
  { id: 'coverage', label: 'nav_coverage', needs: ['platform.change_requests', 'view'] },
  { id: 'ai', label: 'nav_ai', needs: ['ai.use', 'view'] },
  { id: 'sources', label: 'nav_sources', needs: ['integ.view', 'view'] },
  { id: 'federation', label: 'nav_federation', anyNeeds: [['agg.metrics', 'view'], ['hub.dashboards', 'view'], ['hub.ingest', 'view'], ['mover.dead_letters', 'view']] },
  { id: 'bridge', label: 'nav_bridge', needs: ['bridge.packs', 'view'] },
  { id: 'workload', label: 'nav_workload', needs: ['case.workload', 'view'] },
  { id: 'simulator', label: 'nav_simulator', needs: ['platform.modules', 'view'] },
  { id: 'geo', label: 'nav_geo', needs: ['geo.areas', 'view'] },
  { id: 'party', label: 'nav_party', anyNeeds: [['party.area_view', 'view'], ['party.units', 'view'], ['party.escalations', 'view']] },
  { id: 'mcc', label: 'nav_mcc', needs: ['mcc.orders', 'view'] },
  { id: 'gov', label: 'nav_gov', needs: ['gov.councils', 'view'] },
  { id: 'forum', label: 'nav_forum', needs: ['forum.threads', 'view'] },
  { id: 'learn', label: 'nav_learn', needs: ['learn.courses', 'view'] },
  { id: 'works', label: 'nav_works', needs: ['works.contracts', 'view'] },
  { id: 'ground', label: 'nav_ground', needs: ['audit_ground.tasks', 'view'] },
  { id: 'integrity', label: 'nav_integrity', anyNeeds: [['integrity.clusters', 'view'], ['integrity.labels', 'view'], ['integrity.retaliation', 'view']] },
  { id: 'emergency', label: 'nav_emergency', needs: ['emergency.events', 'view'] },
  { id: 'dropbox', label: 'nav_dropbox', needs: ['dropbox.reports', 'view'] },
  { id: 'files', label: 'nav_files', needs: ['files.applications', 'view'] },
  { id: 'vault', label: 'nav_vault', anyNeeds: [['vault.records', 'view'], ['vault.transfers', 'view']] },
  { id: 'polls', label: 'nav_polls', needs: ['poll.manage', 'view'] },
  { id: 'pub', label: 'nav_pub', needs: ['pub.actions', 'view'] },
  { id: 'channel', label: 'nav_channel', anyNeeds: [['channel.sessions', 'view'], ['intel.insights', 'view']] },
  { id: 'crisis', label: 'nav_crisis', needs: ['crisis.mode', 'view'] },
  { id: 'business', label: 'nav_business', needs: ['business.cases', 'view'] },
  { id: 'crime', label: 'nav_crime', needs: ['crime.reports', 'view'] },
  { id: 'judiciary', label: 'nav_judiciary', needs: ['judiciary.portal', 'view'] },
  { id: 'changes', label: 'nav_changes', needs: ['platform.change_requests', 'view'] },
  { id: 'users', label: 'nav_users', needs: ['iam.users', 'view'] },
  { id: 'kill', label: 'nav_kill', needs: ['platform.kill_switch', 'view'] },
  { id: 'audit', label: 'nav_audit', needs: ['audit.ledger', 'view'] },
  { id: 'health', label: 'nav_health', needs: ['integ.health', 'view'] },
  { id: 'death_sync', label: 'nav_death_sync', needs: ['citizen.death_registry', 'view'] },
  { id: 'docs', label: 'nav_docs' },
  { id: 'sessions', label: 'nav_sessions' }
];

/** Reads the tab from the URL hash so reloads keep the screen. */
const tabFromHash = () => location.hash.replace(/^#\/?/, '') || 'modules';

export function App() {
  const [locale, setLocaleState] = useState<Locale>(() => {
    try {
      return (localStorage.getItem('np.locale') as Locale) === 'en' ? 'en' : 'hi';
    } catch {
      return 'hi';
    }
  });
  /** Changes language locally and, when signed in, on the account (best effort). */
  const setLocale = useCallback((l: Locale) => {
    setLocaleState(l);
    try {
      localStorage.setItem('np.locale', l);
    } catch {
      /* storage unavailable: preference lasts for this page only */
    }
    void api('PUT', '/api/v1/auth/locale', { locale: l }).catch(() => undefined);
  }, []);
  setApiLocale(locale);
  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = `${DICTS[locale].appName} · ${DICTS[locale].appTagline}`;
  }, [locale]);

  // undefined = still checking; null = signed out.
  const [step, setStep] = useState<NextStep | null | undefined>(undefined);
  const [session, setSession] = useState<SessionInfo | null>(null);

  /** Loads the current session (also refreshes the CSRF token after reloads). */
  const loadSession = useCallback(async () => {
    try {
      const s = await get<SessionInfo>('/api/v1/auth/session', locale);
      setCsrf(s.csrfToken);
      setSession(s);
      setStep(s.next);
    } catch (e) {
      if (!(e instanceof ApiError) || e.code !== 'NP-AUTH-0001') console.warn('session check failed', e);
      setSession(null);
      setStep(null);
    }
  }, [locale]);

  useEffect(() => {
    setSessionLostHandler(() => {
      setCsrf(null);
      setSession(null);
      setStep(null);
    });
    void loadSession();
    // Only on first mount; later loads happen after sign-in steps.
  }, []);

  /** After each sign-in step: READY loads the session, other steps render their form. */
  const onNext = (n: NextStep) => {
    if (n === 'READY') void loadSession();
    else setStep(n);
  };
  const signedOut = () => {
    setCsrf(null);
    setSession(null);
    setStep(null);
  };

  return (
    <LocaleContext.Provider value={{ locale, setLocale }}>
      <ErrorBoundary fallback={(reset, info) => <Crash reset={reset} info={info} />}>
        <TopBar session={step === 'READY' ? session : null} onSignedOut={signedOut} />
        <main>
          {step === undefined && <p className="center">{DICTS[locale].loading}</p>}
          {step === null && <LoginForm onNext={onNext} />}
          {step === 'CHANGE_PASSWORD' && <ChangePasswordForm onNext={onNext} />}
          {step === 'MFA_ENROLL' && <MfaEnrollForm onNext={onNext} />}
          {step === 'MFA_VERIFY' && <MfaVerifyForm onNext={onNext} onSignOut={signedOut} />}
          {step === 'READY' && session && <Shell session={session} />}
        </main>
      </ErrorBoundary>
    </LocaleContext.Provider>
  );
}

/** Shown when a screen crashes; reports real error context + Diagnostic ID. */
function Crash({ reset, info }: { reset: () => void; info?: { message: string; diagnosticId: string } }) {
  const { t, locale } = useT();
  const detailMsg = info?.message ? `${ERRORS['NP-CLIENT-0002'][locale]} — ${info.message}` : ERRORS['NP-CLIENT-0002'][locale];
  return (
    <div className="card narrow">
      <ErrorBox error={new ApiError('NP-CLIENT-0002', detailMsg, 0, info?.diagnosticId, undefined, info?.diagnosticId)} />
      <button type="button" onClick={reset}>
        {t('retry')}
      </button>
    </div>
  );
}

/** Header: app name, notification bell, repeatable role tour, language switch, user and sign-out. */
function TopBar({ session, onSignedOut }: { session: SessionInfo | null; onSignedOut: () => void }) {
  const { t, locale, setLocale } = useT();
  const [bellOpen, setBellOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const [messages, setMessages] = useState<Array<{ id: string; titleEn: string; titleHi: string; bodyEn: string; bodyHi: string; priority: string; readAt: string | null; linkHash: string | null; createdAt: string }>>([]);

  useEffect(() => {
    if (!session) { setMessages([]); return; }
    get<{ messages: typeof messages }>('/api/v1/notify/in-app', locale)
      .then((d) => setMessages(d.messages ?? []))
      .catch(() => undefined);
  }, [session, locale, bellOpen]);

  const unread = messages.filter((m) => !m.readAt).length;
  const primaryRole = session?.assignments[0]?.role;

  const markRead = async (id: string, linkHash: string | null) => {
    await api('POST', `/api/v1/notify/in-app/${encodeURIComponent(id)}/read`, {}, locale).catch(() => undefined);
    setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, readAt: new Date().toISOString() } : m)));
    if (linkHash) window.location.hash = linkHash;
    setBellOpen(false);
  };

  return (
    <>
      <header className="topbar">
        <div>
          <strong>{t('appName')}</strong> <span className="muted">{t('appTagline')}</span>
        </div>
        <div className="row">
          {session && (
            <>
              <button type="button" className="secondary small" onClick={() => setTourOpen(true)} data-testid="console-take-tour">
                {locale === 'hi' ? 'टूर देखें' : 'Take a Tour'}
              </button>
              <div className="bell-wrap">
                <button type="button" className="secondary small" onClick={() => setBellOpen((o) => !o)} data-testid="notify-bell">
                  {locale === 'hi' ? 'सूचनाएँ' : 'Alerts'}
                  {unread > 0 && <span className="bell-badge">{unread}</span>}
                </button>
              </div>
            </>
          )}
          <button type="button" data-testid="lang-toggle" className="link" onClick={() => setLocale(locale === 'hi' ? 'en' : 'hi')} lang={locale === 'hi' ? 'en' : 'hi'}>
            {t('language')}
          </button>
          {session && (
            <>
              <span data-testid="whoami">{session.user.displayName}</span>
              <button type="button" className="secondary small" onClick={() => void api('POST', '/api/v1/auth/logout', {}).catch(() => undefined).finally(onSignedOut)}>
                {t('signOut')}
              </button>
            </>
          )}
        </div>
      </header>

      {bellOpen && session && (
        <div className="bell-drawer" role="dialog" aria-label="In-App Notifications">
          <div className="spread mb-xs">
            <strong>{locale === 'hi' ? 'सूचना केंद्र' : 'Notification Center'} ({unread} unread)</strong>
            <button type="button" className="secondary small" onClick={() => setBellOpen(false)}>{t('close')}</button>
          </div>
          {messages.length === 0 ? (
            <p className="muted small">{locale === 'hi' ? 'कोई नई सूचना नहीं है।' : 'No notifications yet.'}</p>
          ) : (
            <ul className="plain">
              {messages.map((m) => (
                <li key={m.id} className="box">
                  <div className="spread small">
                    <strong>{locale === 'hi' ? m.titleHi : m.titleEn}</strong>
                    <span className={m.priority === 'EMERGENCY' ? 'pill pill-off' : 'pill pill-info'}>{m.priority}</span>
                  </div>
                  <p className="small muted">{locale === 'hi' ? m.bodyHi : m.bodyEn}</p>
                  {!m.readAt && (
                    <button type="button" className="secondary small" onClick={() => void markRead(m.id, m.linkHash)}>
                      {locale === 'hi' ? 'पठित मानें' : 'Mark Read'}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <TourOverlay open={tourOpen} mode="console" roleCode={primaryRole} locale={locale} onClose={() => setTourOpen(false)} />
    </>
  );
}

/** Main shell: area picker, capability-driven tabs, current page. */
function Shell({ session }: { session: SessionInfo }) {
  const { t, locale } = useT();
  const homes = [...new Map(session.assignments.map((a) => [a.nodeId, a])).values()];
  const [nodeId, setNodeId] = useState<string>(homes[0]?.nodeId ?? '');
  const [tab, setTab] = useState(tabFromHash());
  useEffect(() => {
    const onHash = () => setTab(tabFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const tree = useAsync(() => (nodeId ? get<{ path: { id: string; nameEn: string; nameHi: string }[]; node: TreeNode }>(`/api/v1/scopes/tree?rootId=${encodeURIComponent(nodeId)}&depth=1`, locale) : Promise.resolve(null)), [nodeId, locale]);
  const caps = useAsync(() => (nodeId ? get<{ capabilities: Capabilities }>(`/api/v1/capabilities?nodeId=${encodeURIComponent(nodeId)}`, locale) : Promise.resolve({ capabilities: {} })), [nodeId, locale]);
  useEffect(() => {
    const refresh = () => {
      caps.reload();
      tree.reload();
    };
    window.addEventListener('np:policy-changed', refresh);
    if (typeof EventSource === 'undefined') {
      return () => window.removeEventListener('np:policy-changed', refresh);
    }
    const es = new EventSource('/api/v1/events/stream');
    es.addEventListener('policy_changed', refresh);
    return () => {
      window.removeEventListener('np:policy-changed', refresh);
      es.close();
    };
  }, [caps.reload, tree.reload]);
  const c: Capabilities = caps.data?.capabilities ?? {};
  const visible = TABS.filter((x) => {
    if (x.anyNeeds) return x.anyNeeds.some(([f, a]) => c[f]?.[a as 'view']);
    return !x.needs || c[x.needs[0]]?.[x.needs[1] as 'view'];
  });
  const current = visible.find((x) => x.id === tab) ? tab : (visible[0]?.id ?? 'sessions');
  // The user's home areas bound how far up the tree they can navigate.
  const homeIds = new Set(homes.map((h) => h.nodeId));
  const path = tree.data?.path ?? [];
  const homeIndex = path.findIndex((p) => homeIds.has(p.id));

  const [nodeSearch, setNodeSearch] = useState('');
  const searchNodes = useAsync(
    () =>
      nodeSearch.trim().length >= 2
        ? get<{ areas: Array<{ id: string; level: string; nameEn: string; nameHi: string }> }>(`/api/v1/public/areas?q=${encodeURIComponent(nodeSearch.trim())}`, locale)
        : Promise.resolve({ areas: [] }),
    [nodeSearch, locale]
  );

  if (homes.length === 0) {
    return (
      <div className="card narrow">
        <p>{t('noAccess')}</p>
        <SessionsPage />
      </div>
    );
  }

  return (
    <div className="shell">
      <aside>
        <h3>{t('yourRoles')}</h3>
        <ul className="plain">
          {session.assignments.map((a) => (
            <li key={`${a.role}@${a.nodeId}:${a.actingFor ?? 'self'}`}>
              <button type="button" className={a.nodeId === nodeId ? 'link active' : 'link'} onClick={() => setNodeId(a.nodeId)}>
                {(locale === 'hi' ? getRole(a.role)?.nameHi : getRole(a.role)?.nameEn) ?? a.role} · {locale === 'hi' ? a.nodeNameHi : a.nodeNameEn}
              </button>
            </li>
          ))}
        </ul>
        <h3>{t('area')}</h3>
        <nav aria-label={t('area')} className="crumbs">
          {path.map((p, i) => (
            <span key={p.id}>
              {i >= homeIndex && homeIndex >= 0 ? (
                <button type="button" className="link" onClick={() => setNodeId(p.id)}>
                  {locale === 'hi' ? p.nameHi : p.nameEn}
                </button>
              ) : (
                <span className="muted">{locale === 'hi' ? p.nameHi : p.nameEn}</span>
              )}
              {i < path.length - 1 ? ' › ' : ''}
            </span>
          ))}
        </nav>
        {tree.data?.node.children && tree.data.node.children.length > 0 && (
          <>
            <h4>{t('subAreas')}</h4>
            <ul className="plain">
              {tree.data.node.children.map((ch) => (
                <li key={ch.id}>
                  <button type="button" className="link" onClick={() => setNodeId(ch.id)}>
                    {locale === 'hi' ? ch.nameHi : ch.nameEn} <span className="muted">({ch.level})</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        <ErrorBox error={tree.error ?? caps.error} />
      </aside>
      <section className="content">
        <div className="jurisdiction-bar">
          <div className="row">
            <strong>{locale === 'hi' ? 'सक्रिय क्षेत्र:' : 'Active Jurisdiction:'}</strong>
            <span className="pill pill-info">{tree.data?.node.level ?? '...'} · {nodeId}</span>
            <span className="small muted">{path.map((p) => (locale === 'hi' ? p.nameHi : p.nameEn)).join(' › ')}</span>
          </div>
          <div className="row">
            <input
              className="jurisdiction-search"
              value={nodeSearch}
              onChange={(e) => setNodeSearch(e.target.value)}
              placeholder={locale === 'hi' ? 'राज्य / जिला / शहर / ग्राम खोजें...' : 'Switch jurisdiction (State/District/City/Ward)...'}
            />
            {(searchNodes.data?.areas ?? []).length > 0 && (
              <select value={nodeId} onChange={(e) => { setNodeId(e.target.value); setNodeSearch(''); }}>
                <option value={nodeId}>Jump to result...</option>
                {(searchNodes.data?.areas ?? []).slice(0, 20).map((ar) => (
                  <option key={ar.id} value={ar.id}>{ar.level}: {locale === 'hi' ? ar.nameHi : ar.nameEn} ({ar.id})</option>
                ))}
              </select>
            )}
          </div>
        </div>
        <nav className="tabs" aria-label="sections">
          {visible.map((x) => (
            <a key={x.id} href={`#/${x.id}`} className={x.id === current ? 'active' : ''} aria-current={x.id === current ? 'page' : undefined}>
              {t(x.label)}
            </a>
          ))}
        </nav>
        {caps.loading && !caps.data ? (
          <p>{t('loading')}</p>
        ) : (
          <ErrorBoundary key={`${current}:${nodeId}`} fallback={(reset, info) => <Crash reset={reset} info={info} />}>
            {current === 'analytics' && <AnalyticsConsolePage nodeId={nodeId} caps={c} />}
            {current === 'hierarchy' && <HierarchyConsolePage nodeId={nodeId} caps={c} />}
            {current === 'officers' && <OfficersConsolePage nodeId={nodeId} caps={c} />}
            {current === 'access' && <AccessGovernancePage nodeId={nodeId} myUserId={session.user.id} />}
            {current === 'engines' && <EnginesAndArchPage nodeId={nodeId} />}
            {current === 'modules' && <ModulesPage nodeId={nodeId} caps={c} />}
            {current === 'registry' && <RegistryPage nodeId={nodeId} caps={c} />}
            {current === 'org' && <OrgPage nodeId={nodeId} caps={c} />}
            {current === 'classification' && <ClassificationPage nodeId={nodeId} caps={c} />}
            {current === 'intake' && <GrievancesPage nodeId={nodeId} caps={c} />}
            {current === 'case' && <CaseInboxPage nodeId={nodeId} caps={c} myUserId={session.user.id} />}
            {current === 'accountability' && <AccountabilityPage nodeId={nodeId} caps={c} myUserId={session.user.id} />}
            {current === 'changes' && <ChangesPage nodeId={nodeId} caps={c} myUserId={session.user.id} />}
            {current === 'users' && <UsersPage nodeId={nodeId} nodeLevel={tree.data?.node.level ?? ''} caps={c} myUserId={session.user.id} />}
            {current === 'kill' && <KillPage nodeId={nodeId} caps={c} />}
            {current === 'audit' && <AuditPage nodeId={nodeId} caps={c} />}
            {current === 'docs' && <DocsPortalPage />}
            {current === 'appeals' && <AppealsPage nodeId={nodeId} caps={c} />}
            {current === 'ladder' && <LadderPage nodeId={nodeId} caps={c} />}
            {current === 'ai' && <AiPage nodeId={nodeId} caps={c} />}
            {current === 'sources' && <SourcesPage nodeId={nodeId} caps={c} />}
            {current === 'federation' && <FederationPage nodeId={nodeId} caps={c} />}
            {current === 'bridge' && <BridgePage nodeId={nodeId} caps={c} />}
            {current === 'workload' && <WorkloadPage nodeId={nodeId} />}
            {current === 'simulator' && <SimulatorPage nodeId={nodeId} caps={c} />}
            {current === 'geo' && <GeoPage nodeId={nodeId} />}
            {current === 'party' && <PartyDeskPage nodeId={nodeId} caps={c} />}
            {current === 'mcc' && <MccPage nodeId={nodeId} caps={c} />}
            {current === 'gov' && <GovCouncilPage nodeId={nodeId} caps={c} />}
            {current === 'forum' && <ForumPage nodeId={nodeId} caps={c} />}
            {current === 'learn' && <LearnPage />}
            {current === 'works' && <WorksPage nodeId={nodeId} />}
            {current === 'ground' && <GroundAuditPage nodeId={nodeId} caps={c} />}
            {current === 'integrity' && <IntegrityPage nodeId={nodeId} caps={c} />}
            {current === 'emergency' && <EmergencyPage nodeId={nodeId} caps={c} />}
            {current === 'dropbox' && <DropboxCellPage caps={c} />}
            {current === 'files' && <FilesPage nodeId={nodeId} />}
            {current === 'vault' && <VaultPage caps={c} />}
            {current === 'polls' && <PollsPage nodeId={nodeId} caps={c} />}
            {current === 'pub' && <PubPage nodeId={nodeId} caps={c} />}
            {current === 'channel' && <ChannelIntelPage nodeId={nodeId} caps={c} />}
            {current === 'crisis' && <CrisisPage nodeId={nodeId} caps={c} />}
            {current === 'business' && <BusinessDashboardPage nodeId={nodeId} caps={c} />}
            {current === 'crime' && <CrimeConsolePage nodeId={nodeId} caps={c} />}
            {current === 'judiciary' && <JudiciaryConsolePage nodeId={nodeId} caps={c} />}
            {current === 'offices' && <OfficesPage nodeId={nodeId} caps={c} />}
            {current === 'notify' && <NotifyPage nodeId={nodeId} />}
            {current === 'privacy' && <PrivacyDeskPage nodeId={nodeId} caps={c} />}
            {current === 'coverage' && <CoveragePage nodeId={nodeId} caps={c} />}
            {current === 'health' && <IntegrationHealthPage nodeId={nodeId} caps={c} />}
            {current === 'death_sync' && <DeathSyncPage nodeId={nodeId} caps={c} />}
            {current === 'sessions' && (
              <>
                <SessionsPage />
                <AccountExtras myRoles={session.assignments} />
              </>
            )}
          </ErrorBoundary>
        )}
      </section>
    </div>
  );
}
