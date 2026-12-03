/**
 * Console screens for Phase 8 (Works, Ground Audits, Integrity, Emergency,
 * Isolated Whistleblower Dropbox Cell & Application File Tracker):
 *
 *   WorksPage        public works ledger, contractors, geo-inspections & DLP links (F61–F64, F126)
 *   GroundAuditPage  ground verification tasks, reality scores & social audits (F65)
 *   IntegrityPage    campaign clusters, quarantine release, abuse transparency & anti-retaliation (F70/F75/F106)
 *   EmergencyPage    112/108 control-room dispatch queue & response outcome updates
 *   DropboxCellPage  isolated WHISTLE_REVIEWER cell inbox + encrypted two-way reply
 *   FilesPage        tracked applications & desk transit SLA visits (F66)
 */
import { useState, type FormEvent, type ReactNode } from 'react';
import { get, patch, post } from '../api';
import { ErrorBox, Field, Pill, useAction, useAsync } from '../components';
import { useT } from '../i18n';
import type { Capabilities } from '../types';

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

export function WorksPage({ nodeId }: { nodeId: string }) {
  const { L, locale } = useL();
  const works = useAsync(
    () =>
      get<{
        works: { id: string; contractNumber: string; titleEn: string; titleHi: string; contractorName: string; contractorStatus: string; valueInr: number; fundSource: string | null; status: string }[];
      }>(`/api/v1/public/works?nodeId=${encodeURIComponent(nodeId)}`, locale),
    [nodeId, locale]
  );

  return (
    <div className="stack">
      <h2>{L('Public Works & Contractors', 'सार्वजनिक निर्माण एवं ठेकेदार')}</h2>
      <ErrorBox error={works.error} />
      <Card title={L('Works Ledger in Area', 'क्षेत्र के सार्वजनिक कार्य')}>
        {(works.data?.works ?? []).length === 0 ? (
          <p className="muted">{L('No public works recorded in this area.', 'इस क्षेत्र में कोई सार्वजनिक कार्य दर्ज नहीं है।')}</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{L('Contract', 'अनुबंध')}</th>
                <th>{L('Work', 'कार्य')}</th>
                <th>{L('Contractor', 'ठेकेदार')}</th>
                <th>{L('Fund', 'कोष')}</th>
                <th>{L('Value (INR)', 'लागत (₹)')}</th>
                <th>{L('Status', 'स्थिति')}</th>
              </tr>
            </thead>
            <tbody>
              {(works.data?.works ?? []).map((w) => (
                <tr key={w.id}>
                  <td className="mono small">{w.contractNumber}</td>
                  <td>{locale === 'hi' ? w.titleHi : w.titleEn}</td>
                  <td>
                    {w.contractorName}{' '}
                    {w.contractorStatus === 'DEBARRED' && <Pill tone="warn">DEBARRED</Pill>}
                  </td>
                  <td className="small">{w.fundSource ?? '—'}</td>
                  <td>{w.valueInr.toLocaleString('en-IN')}</td>
                  <td><Pill tone="info">{w.status}</Pill></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}

export function GroundAuditPage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { L, locale } = useL();
  const canCreate = Boolean(caps['audit_ground.tasks']?.create);
  const tasks = useAsync(
    () =>
      get<{ tasks: { id: string; subjectType: string; paperClaim: string; closesAt: string; verdictCount: number; realityScore: number | null; alertLevel: string; published: boolean }[] }>(
        `/api/v1/ground/tasks?nodeId=${encodeURIComponent(nodeId)}`,
        locale
      ),
    [nodeId, locale]
  );
  const [subjectId, setSubjectId] = useState('');
  const [paperClaim, setPaperClaim] = useState('');

  const addTask = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/ground/tasks', { nodeId, subjectType: 'WORK', subjectId: subjectId.trim(), paperClaim: paperClaim.trim() });
    setSubjectId('');
    setPaperClaim('');
    tasks.reload();
  });

  return (
    <div className="stack">
      <h2>{L('Ground-Truthing & Reality Scores', 'स्थल सत्यापन एवं वास्तविकता स्कोर')}</h2>
      <ErrorBox error={tasks.error ?? addTask.error} />
      {canCreate && (
        <Card title={L('Open Ground Verification Task', 'स्थल सत्यापन कार्य खोलें')}>
          <form className="row wrap" onSubmit={(e) => void addTask.run(e)}>
            <Field label={L('Work / Case UUID', 'कार्य / शिकायत UUID')}>
              <input value={subjectId} onChange={(e) => setSubjectId(e.target.value)} required />
            </Field>
            <Field label={L('Paper claim', 'कागजी दावा')}>
              <input value={paperClaim} onChange={(e) => setPaperClaim(e.target.value)} required />
            </Field>
            <button type="submit" disabled={addTask.busy}>{L('Open task', 'कार्य खोलें')}</button>
          </form>
        </Card>
      )}
      <Card title={L('Active & Completed Ground Tasks', 'सक्रिय व पूर्ण स्थल सत्यापन')}>
        <table className="table">
          <thead>
            <tr>
              <th>{L('Type', 'प्रकार')}</th>
              <th>{L('Claim', 'दावा')}</th>
              <th>{L('Verdicts', 'रिपोर्ट')}</th>
              <th>{L('Score', 'स्कोर')}</th>
              <th>{L('Alert', 'चेतावनी')}</th>
            </tr>
          </thead>
          <tbody>
            {(tasks.data?.tasks ?? []).map((t) => (
              <tr key={t.id}>
                <td>{t.subjectType}</td>
                <td>{t.paperClaim}</td>
                <td>{t.verdictCount}</td>
                <td>{t.published && t.realityScore !== null ? `${t.realityScore}%` : L('Pending (k>=3)', 'प्रतीक्षित')}</td>
                <td><Pill tone={t.alertLevel === 'RED_FLAG' ? 'warn' : t.alertLevel === 'OK' ? 'ok' : 'info'}>{t.alertLevel}</Pill></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

export function IntegrityPage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { L, locale } = useL();
  const canClusters = Boolean(caps['integrity.clusters']?.view);
  const canApprove = Boolean(caps['integrity.clusters']?.approve);
  const canRetal = Boolean(caps['integrity.retaliation']?.view);

  const clusters = useAsync(
    () =>
      canClusters
        ? get<{ clusters: { id: string; subjectKind: string; detector: string; direction: string; membersCount: number; decision: string; openedAt: string }[] }>(
            `/api/v1/integrity/clusters?nodeId=${encodeURIComponent(nodeId)}`,
            locale
          )
        : Promise.resolve({ clusters: [] }),
    [nodeId, locale, canClusters]
  );
  const retaliation = useAsync(
    () =>
      canRetal
        ? get<{ reports: { id: string; relatedCaseId: string | null; status: string; createdAt: string }[] }>(
            `/api/v1/integrity/retaliation?nodeId=${encodeURIComponent(nodeId)}`,
            locale
          )
        : Promise.resolve({ reports: [] }),
    [nodeId, locale, canRetal]
  );

  const decideCluster = useAction(async (id: string, decision: 'CONFIRMED_CAMPAIGN' | 'BENIGN') => {
    await post(`/api/v1/integrity/clusters/${id}/decide`, { decision });
    clusters.reload();
  });

  return (
    <div className="stack">
      <h2>{L('Integrity, Quarantine & Anti-Retaliation', 'सत्यनिष्ठा, क्वारंटीन एवं प्रतिशोध सुरक्षा')}</h2>
      <ErrorBox error={clusters.error ?? retaliation.error ?? decideCluster.error} />
      {canClusters && (
        <Card title={L('Detected Behaviour Clusters', 'संदिग्ध व्यवहार क्लस्टर')}>
          {(clusters.data?.clusters ?? []).map((c) => (
            <div key={c.id} className="row wrap small">
              <Pill tone="info">{c.detector}</Pill> ({c.direction}, {c.membersCount}) · <Pill tone={c.decision === 'OPEN' ? 'warn' : 'ok'}>{c.decision}</Pill>
              {c.decision === 'OPEN' && canApprove && (
                <>
                  <button type="button" className="secondary small" onClick={() => void decideCluster.run(c.id, 'BENIGN')}>{L('Release (Benign)', 'सामान्य — मुक्त करें')}</button>
                  <button type="button" className="danger small" onClick={() => void decideCluster.run(c.id, 'CONFIRMED_CAMPAIGN')}>{L('Confirm campaign', 'अभियान पुष्टि करें')}</button>
                </>
              )}
            </div>
          ))}
        </Card>
      )}
      {canRetal && (
        <Card title={L('Anti-Retaliation Protection Queue', 'प्रतिशोध-रोधी प्रकोष्ठ')}>
          {(retaliation.data?.reports ?? []).map((r) => (
            <div key={r.id} className="small">
              <span className="mono">{r.id.slice(0, 8)}</span> · <Pill tone="warn">{r.status}</Pill> · {dt(r.createdAt, locale)}
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}

export function EmergencyPage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { L, locale } = useL();
  const canUpdate = Boolean(caps['emergency.events']?.update);
  const events = useAsync(
    () =>
      get<{ events: { id: string; category: string; dispatchedTo: string; locationConsent: boolean; lat: number | null; lng: number | null; summary: string; responseMs: number | null; status: string; createdAt: string }[] }>(
        `/api/v1/emergency/events?nodeId=${encodeURIComponent(nodeId)}`,
        locale
      ),
    [nodeId, locale]
  );
  const markResponded = useAction(async (id: string) => {
    await patch(`/api/v1/emergency/events/${id}`, { status: 'RESPONDED' });
    events.reload();
  });

  return (
    <div className="stack">
      <h2>{L('Emergency 112/108 Control Room', 'आपातकालीन 112/108 नियंत्रण कक्ष')}</h2>
      <ErrorBox error={events.error ?? markResponded.error} />
      <Card title={L('Dispatched Emergency Events', 'प्रेषित आपातकालीन घटनाएँ')}>
        {(events.data?.events ?? []).map((e) => (
          <div key={e.id} className="row wrap small">
            <Pill tone={e.status === 'DISPATCHED' ? 'warn' : 'ok'}>{e.category} → {e.dispatchedTo}</Pill>
            <span>{e.summary}</span>
            {e.locationConsent && e.lat !== null && <span className="mono">{e.lat},{e.lng}</span>}
            {e.status === 'DISPATCHED' && canUpdate && (
              <button type="button" className="small" onClick={() => void markResponded.run(e.id)}>{L('Mark responded', 'प्रतिक्रिया दर्ज करें')}</button>
            )}
          </div>
        ))}
      </Card>
    </div>
  );
}

export function DropboxCellPage({ caps }: { caps: Capabilities }) {
  const { L, locale } = useL();
  const canUpdate = Boolean(caps['dropbox.reports']?.update);
  const reports = useAsync(
    () =>
      get<{ reports: { id: string; category: string; scopeLevel: string; state: string; body: string; createdAt: string }[] }>(
        '/api/v1/dropbox/cell/reports',
        locale
      ),
    [locale]
  );
  const [replyTarget, setReplyTarget] = useState('');
  const [replyBody, setReplyBody] = useState('');
  const sendReply = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/dropbox/messages', { reportId: replyTarget, body: replyBody });
    setReplyBody('');
  });

  return (
    <div className="stack">
      <h2>{L('Whistleblower Encrypted Cell', 'व्हिसलब्लोअर गोपनीय समीक्षा प्रकोष्ठ')}</h2>
      <ErrorBox error={reports.error ?? sendReply.error} />
      {(reports.data?.reports ?? []).map((r) => (
        <Card key={r.id} title={`${r.category} · ${r.scopeLevel} (${r.state})`}>
          <p className="small">{r.body}</p>
          {canUpdate && (
            <button type="button" className="secondary small" onClick={() => setReplyTarget(r.id)}>
              {L('Reply via encrypted dropbox', 'एन्क्रिप्टेड उत्तर भेजें')}
            </button>
          )}
        </Card>
      ))}
      {replyTarget && (
        <Card title={`${L('Reply to report', 'रिपोर्ट का उत्तर')}: ${replyTarget.slice(0, 8)}`}>
          <form className="stack" onSubmit={(e) => void sendReply.run(e)}>
            <textarea rows={3} value={replyBody} onChange={(e) => setReplyBody(e.target.value)} required />
            <button type="submit" disabled={sendReply.busy}>{L('Send encrypted reply', 'सुरक्षित उत्तर भेजें')}</button>
          </form>
        </Card>
      )}
    </div>
  );
}

export function FilesPage({ nodeId }: { nodeId: string }) {
  const { L, locale } = useL();
  const apps = useAsync(
    () =>
      get<{ applications: { id: string; sourceSystem: string; externalRef: string; status: string; statutoryDueAt: string; deskVisitsCount: number }[] }>(
        `/api/v1/files/applications?nodeId=${encodeURIComponent(nodeId)}`,
        locale
      ),
    [nodeId, locale]
  );

  return (
    <div className="stack">
      <h2>{L('Citizen Application File Tracker', 'आवेदन फ़ाइल ट्रैकर')}</h2>
      <ErrorBox error={apps.error} />
      <Card title={L('Tracked Service Applications', 'ट्रैक किए गए सेवा आवेदन')}>
        <table className="table">
          <thead>
            <tr>
              <th>{L('Source / Ref', 'प्रणाली / संदर्भ')}</th>
              <th>{L('Status', 'स्थिति')}</th>
              <th>{L('Statutory Due', 'नियत तिथि')}</th>
              <th>{L('Desk Hops', 'डेस्क चरण')}</th>
            </tr>
          </thead>
          <tbody>
            {(apps.data?.applications ?? []).map((a) => (
              <tr key={a.id}>
                <td className="mono small">{a.sourceSystem}: {a.externalRef}</td>
                <td><Pill tone="info">{a.status}</Pill></td>
                <td className="small">{dt(a.statutoryDueAt, locale)}</td>
                <td>{a.deskVisitsCount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
