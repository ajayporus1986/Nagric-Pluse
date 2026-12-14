/**
 * Modules screen ("Lego Switchboard"):
 *   - Displays effective state of every module and feature at the active area.
 *   - Super Administrators (`platform.modules:update`) can enable, disable, or reset
 *     to Inherit in one click across modules, features, and realms (propagates live).
 *   - Realm Governors can continue raising quorum change requests (`ProposeDialog`).
 */
import { useMemo, useState } from 'react';
import { get, post } from '../api';
import { ErrorBox, Pill, useAction, useAsync } from '../components';
import { fmtTime, pick, useT } from '../i18n';
import type { Capabilities, ModuleState } from '../types';
import { ProposeDialog, type Proposal } from './Propose';

export function ModulesPage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { t, locale } = useT();
  const L = (en: string, hi: string) => (locale === 'hi' ? hi : en);
  const { data, error, loading, reload } = useAsync(
    () => get<{ modules: (ModuleState & { realm?: string; defaultEnabled?: boolean })[] }>(`/api/v1/modules?nodeId=${encodeURIComponent(nodeId)}`, locale),
    [nodeId, locale]
  );
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [openTrace, setOpenTrace] = useState<string | null>(null);
  const [realmFilter, setRealmFilter] = useState<string>('ALL');
  const [searchQ, setSearchQ] = useState('');
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);

  const canPropose = Boolean(caps['platform.change_requests']?.create);
  const canInstantToggle = Boolean(caps['platform.modules']?.update);

  /** Triggers an immediate Super Admin Lego module/feature toggle and notifies the shell. */
  const instantToggle = useAction(async (kind: 'MODULE_SETTING' | 'FEATURE_SETTING', key: string, label: string, state: 'ENABLED' | 'DISABLED' | 'INHERIT') => {
    setBannerMsg(null);
    await post('/api/v1/platform/lego/toggle', { nodeId, kind, key, state }, locale);
    setBannerMsg(L(`Lego updated: ${label} → ${state} @ ${nodeId}`, `लेगो अपडेट: ${label} → ${state} (${nodeId})`));
    window.dispatchEvent(new CustomEvent('np:policy-changed'));
    reload();
  });

  /** Opens the quorum proposal dialog for a module or feature setting. */
  const propose = (kind: 'MODULE_SETTING' | 'FEATURE_SETTING', key: string, label: string, state: 'ENABLED' | 'DISABLED' | 'INHERIT') =>
    setProposal({
      title: `${t('proposeChange')}: ${label} → ${state === 'ENABLED' ? t('enabled') : state === 'DISABLED' ? t('disabled') : t('inherit')}`,
      nodeId,
      kind,
      payload: kind === 'MODULE_SETTING' ? { moduleId: key, state } : { featureCode: key, state }
    });

  /** The two states a setting can move to from its current one. */
  const options = (cur: string) => (['ENABLED', 'DISABLED', 'INHERIT'] as const).filter((s) => s !== cur);

  const modules = data?.modules ?? [];
  const filteredModules = useMemo(() => {
    const q = searchQ.trim().toLowerCase();
    return modules.filter((m) => {
      if (realmFilter !== 'ALL' && m.realm !== realmFilter) return false;
      if (!q) return true;
      return (
        m.id.toLowerCase().includes(q) ||
        pick(m.name, locale).toLowerCase().includes(q) ||
        m.features.some((f) => f.code.toLowerCase().includes(q) || pick(f.name, locale).toLowerCase().includes(q))
      );
    });
  }, [modules, realmFilter, searchQ, locale]);

  const activeCount = modules.filter((m) => m.features.some((f) => f.available)).length;

  return (
    <section>
      <h2>{t('modulesTitle')}</h2>
      <p className="help">{t('modulesHelp')}</p>

      <div className="card">
        <div className="row spread">
          <div>
            <Pill tone="ok">{activeCount} / {modules.length} {L('Lego modules active here', 'लेगो मॉड्यूल यहाँ सक्रिय')}</Pill>{' '}
            {canInstantToggle && (
              <Pill tone="info">{L('Super Admin Instant Switchboard Active', 'सुपर एडमिन त्वरित स्विचबोर्ड सक्रिय')}</Pill>
            )}
          </div>
          <div className="row">
            <input
              type="search"
              placeholder={L('Filter module or feature...', 'मॉड्यूल खोजें...')}
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
            />
            <select value={realmFilter} onChange={(e) => setRealmFilter(e.target.value)}>
              <option value="ALL">{L('All Realms', 'सभी क्षेत्र')}</option>
              <option value="CITIZEN">CITIZEN</option>
              <option value="GOVERNMENT">GOVERNMENT</option>
              <option value="OPERATIONS">OPERATIONS</option>
              <option value="GOVERNANCE">GOVERNANCE</option>
              <option value="OBSERVER">OBSERVER</option>
              <option value="PARTY">PARTY</option>
            </select>
          </div>
        </div>
        {bannerMsg && <p className="ok">{bannerMsg}</p>}
        <ErrorBox error={instantToggle.error} />
      </div>

      {loading && <p>{t('loading')}</p>}
      <ErrorBox error={error} onRetry={reload} />
      {filteredModules.map((m) => (
        <article key={m.id} className="card module" data-module={m.id}>
          <header className="row spread">
            <h3>
              {pick(m.name, locale)} <small className="mono">{m.id}</small> <small>v{m.version}</small>
            </h3>
            <div className="row">
              {m.invariant && <Pill tone="info">{t('protected')}</Pill>}
              <span className="muted">
                {t('setting')}: {m.explicit === 'INHERIT' ? t('inherit') : m.explicit === 'ENABLED' ? t('enabled') : t('disabled')}
              </span>
              {canInstantToggle &&
                !m.invariant &&
                options(m.explicit).map((s) => (
                  <button
                    key={`inst-${s}`}
                    type="button"
                    data-testid={`instant-set-${m.id}-${s}`}
                    className={s === 'DISABLED' ? 'danger small' : 'small'}
                    disabled={instantToggle.busy}
                    onClick={() => void instantToggle.run('MODULE_SETTING', m.id, pick(m.name, locale), s)}
                  >
                    {s === 'ENABLED' ? L('Enable Now', 'सक्रिय करें') : s === 'DISABLED' ? L('Disable Now', 'बंद करें') : t('inherit')}
                  </button>
                ))}
              {!canInstantToggle && canPropose &&
                !m.invariant &&
                options(m.explicit).map((s) => (
                  <button key={s} type="button" data-testid={`set-${s}`} className="secondary small" onClick={() => propose('MODULE_SETTING', m.id, pick(m.name, locale), s)}>
                    {s === 'ENABLED' ? t('enabled') : s === 'DISABLED' ? t('disabled') : t('inherit')}
                  </button>
                ))}
            </div>
          </header>
          {m.killSwitch && (
            <p className="warn">
              {t('killActive')} {fmtTime(m.killSwitch.expiresAt, locale)}
            </p>
          )}
          <table>
            <tbody>
              {m.features.map((f) => (
                <tr key={f.code} data-feature={f.code}>
                  <td>
                    {pick(f.name, locale)}
                    <div className="muted mono">{f.code}</div>
                  </td>
                  <td>{f.available ? <Pill tone="ok">{t('available')}</Pill> : <Pill tone="off">{t('unavailable')}</Pill>}</td>
                  <td className="muted">{f.explicit === 'INHERIT' ? t('inherit') : f.explicit === 'ENABLED' ? t('enabled') : t('disabled')}</td>
                  <td>
                    <button type="button" className="link" onClick={() => setOpenTrace(openTrace === f.code ? null : f.code)} aria-expanded={openTrace === f.code}>
                      {t('why')}
                    </button>
                    {openTrace === f.code && (
                      <ol className="trace">
                        {f.trace.map((s, i) => (
                          <li key={i}>
                            <span className={`dec dec-${s.decision}`}>{s.decision}</span> {s.detail}
                          </li>
                        ))}
                      </ol>
                    )}
                  </td>
                  <td>
                    {canInstantToggle &&
                      !f.invariant &&
                      options(f.explicit).map((s) => (
                        <button
                          key={`inst-f-${s}`}
                          type="button"
                          className="secondary small"
                          disabled={instantToggle.busy}
                          onClick={() => void instantToggle.run('FEATURE_SETTING', f.code, pick(f.name, locale), s)}
                        >
                          {s === 'ENABLED' ? t('enabled') : s === 'DISABLED' ? t('disabled') : t('inherit')}
                        </button>
                      ))}
                    {!canInstantToggle && canPropose &&
                      !f.invariant &&
                      options(f.explicit).map((s) => (
                        <button key={s} type="button" data-testid={`set-feature-${s}`} className="secondary small" onClick={() => propose('FEATURE_SETTING', f.code, pick(f.name, locale), s)}>
                          {s === 'ENABLED' ? t('enabled') : s === 'DISABLED' ? t('disabled') : t('inherit')}
                        </button>
                      ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </article>
      ))}
      <ProposeDialog
        proposal={proposal}
        onClose={(submitted) => {
          setProposal(null);
          if (submitted) reload();
        }}
      />
    </section>
  );
}
