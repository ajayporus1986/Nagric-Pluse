/**
 * Data sources (console): every outside source the platform needs, how it can be
 * reached, and the connectors that pull from it, with their last run.
 */
import { useMemo, useState } from 'react';
import { get, post } from '../api';
import { ErrorBox, Pill, useAction, useAsync } from '../components';
import { useT } from '../i18n';
import type { Capabilities } from '../types';
import { SourcesIngestAndLineagePanel } from './Phase2Panels';

type Source = { code: string; name: string; domain: string; ownerOrg: string; url: string; access: string; status: string; connector: string | null; provides: string; notes: string | null };
type Conn = { code: string; description: string; enabled: boolean; intervalMinutes: number; baseUrl: string | null; authEnv: string | null; hostAllowed: boolean | null; keyPresent: boolean | null; records: number; lastRun: { status: string; started_at: string; fetched: number; inserted: number; changed: number; error_code: string | null } | null };

const STATUS_TONE: Record<string, 'ok' | 'info' | 'warn'> = { LIVE: 'ok', READY_NEEDS_CREDENTIALS: 'info', NEEDS_MOU: 'warn', PLANNED: 'info', LINK_ONLY: 'warn' };

export function SourcesPage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { locale } = useT();
  const L = (en: string, hi: string) => (locale === 'hi' ? hi : en);
  const src = useAsync(() => get<{ sources: Source[] }>('/api/v1/integrations/sources'), []);
  const conns = useAsync(() => get<{ connectors: Conn[] }>(`/api/v1/integrations/connectors?nodeId=${encodeURIComponent(nodeId)}`), [nodeId]);
  const [domain, setDomain] = useState('');
  const domains = useMemo(() => [...new Set(src.data?.sources.map((s) => s.domain) ?? [])], [src.data]);
  const run = useAction(async (code: string) => {
    await post(`/api/v1/integrations/connectors/${encodeURIComponent(code)}/run?nodeId=${encodeURIComponent(nodeId)}`, {});
    conns.reload();
  });

  return (
    <section>
      <h2>{L('Data sources', 'डेटा स्रोत')}</h2>
      <p className="muted">{L('Every outside source the platform needs, and how it can be reached. The platform never bypasses a CAPTCHA or login: where a source offers no machine access, people are linked to the official page.', 'प्लेटफ़ॉर्म को चाहिए हर बाहरी स्रोत, और उस तक पहुँच का तरीका। प्लेटफ़ॉर्म कभी CAPTCHA या लॉगिन को नहीं लाँघता: जहाँ मशीन पहुँच नहीं है, वहाँ आधिकारिक पेज का लिंक दिया जाता है।')}</p>

      {caps['integ.view']?.view && (
        <div className="card">
          <h3>{L('Connectors', 'कनेक्टर')}</h3>
          <ErrorBox error={conns.error ?? run.error} onRetry={conns.reload} />
          {conns.data?.connectors.length === 0 && <p className="muted">{L('No connectors installed yet.', 'अभी कोई कनेक्टर नहीं।')}</p>}
          <table className="list">
            <tbody>
              {conns.data?.connectors.map((c) => (
                <tr key={c.code}>
                  <td className="mono">{c.code}<div className="muted small">{c.description}</div></td>
                  <td>{c.enabled ? <Pill tone="ok">{L('on', 'चालू')}</Pill> : <Pill tone="warn">{L('off', 'बंद')}</Pill>} {c.enabled && <span className="muted small">{L('every', 'हर')} {c.intervalMinutes} min</span>}</td>
                  <td>{c.records} {L('records', 'रिकॉर्ड')}</td>
                  <td>{c.lastRun ? <>{c.lastRun.status} · {new Date(c.lastRun.started_at).toLocaleString(locale === 'hi' ? 'hi-IN' : 'en-IN')}{c.lastRun.error_code && <span className="muted small"> · {c.lastRun.error_code}</span>}</> : '—'}</td>
                  <td>{caps['integ.operate']?.create && c.enabled && <button type="button" disabled={run.busy} onClick={() => void run.run(c.code)}>{L('Run now', 'अभी चलाएँ')}</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">{L('A connector is switched on, and its address set, only by a national quorum change request (CONNECTOR_SET).', 'कनेक्टर केवल राष्ट्रीय कोरम परिवर्तन अनुरोध (CONNECTOR_SET) से चालू होता है।')}</p>
        </div>
      )}

      <div className="card">
        <h3>{L('Source catalogue', 'स्रोत सूची')}</h3>
        <ErrorBox error={src.error} onRetry={src.reload} />
        <label>{L('Area', 'क्षेत्र')} <select value={domain} onChange={(e) => setDomain(e.target.value)}><option value="">{L('All', 'सभी')}</option>{domains.map((d) => <option key={d} value={d}>{d}</option>)}</select></label>
        <table className="list">
          <thead><tr><th>{L('Source', 'स्रोत')}</th><th>{L('Gives', 'क्या मिलता है')}</th><th>{L('Access', 'पहुँच')}</th><th>{L('Status', 'स्थिति')}</th></tr></thead>
          <tbody>
            {src.data?.sources.filter((s) => !domain || s.domain === domain).map((s) => (
              <tr key={s.code}>
                <td><a href={s.url} target="_blank" rel="noreferrer noopener">{s.name}</a><div className="muted small">{s.ownerOrg}</div></td>
                <td>{s.provides}{s.notes && <div className="muted small">{s.notes}</div>}</td>
                <td className="small">{s.access.replace(/_/g, ' ').toLowerCase()}</td>
                <td><Pill tone={STATUS_TONE[s.status] ?? 'info'}>{s.status.replace(/_/g, ' ').toLowerCase()}</Pill></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <SourcesIngestAndLineagePanel nodeId={nodeId} onSaved={() => { src.reload(); conns.reload(); }} />
    </section>
  );
}
