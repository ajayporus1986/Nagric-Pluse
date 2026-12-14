/**
 * Console screens for Phase 9 & 10:
 *   VaultPage         official OID-keyed career vault, Merkle M4 transfer & HRMS feed
 *   PollsPage         neutrality-reviewed civic polls, nullifier votes & k=20 results
 *   PubPage           public "You Said, We Did" action records, commendations & district snapshots
 *   ChannelIntelPage  omnichannel IVR/SMS/WhatsApp dialogue & advisory NLP triage/clusters
 *   CrisisPage        disaster/crisis activations, hierarchical relief dispatch & integ dead-letters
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

export function VaultPage({ caps }: { caps: Capabilities }) {
  const { L, locale } = useL();
  const [oid, setOid] = useState('');
  const [purpose, setPurpose] = useState('supervisory_review');
  const [userId, setUserId] = useState('');
  const [cadre, setCadre] = useState('IAS');
  const [custodian, setCustodian] = useState('State Personnel Dept');
  const [summary, setSummary] = useState('');
  const [record, setRecord] = useState<{
    official: { oid: string; cadre: string; status: string; custodian: string };
    chainValid: boolean;
    items: { id: string; seq: number; kind: string; summary: string; status: string; hashHex: string; createdAt: string }[];
  } | null>(null);

  const act = useAction(async (fn: () => Promise<void>) => {
    await fn();
  });

  const lookup = (e: FormEvent) => {
    e.preventDefault();
    if (!oid.trim()) return;
    void act.run(async () => {
      const r = await get<NonNullable<typeof record>>(
        `/api/v1/vault/officials/${encodeURIComponent(oid.trim())}/record?purpose=${encodeURIComponent(purpose)}`,
        locale
      );
      setRecord(r);
    });
  };

  const registerOfficial = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      const res = await post<{ oid: string }>('/api/v1/vault/officials', { userId: userId.trim(), cadre, custodian }, locale);
      setOid(res.oid);
    });
  };

  const appendItem = (e: FormEvent) => {
    e.preventDefault();
    if (!oid.trim()) return;
    void act.run(async () => {
      await post(
        `/api/v1/vault/officials/${encodeURIComponent(oid.trim())}/items`,
        { kind: 'ATTRIBUTED_REVIEW', evidenceRef: { ref: 'console-review' }, summary, status: 'FINAL' },
        locale
      );
      setSummary('');
      const r = await get<NonNullable<typeof record>>(
        `/api/v1/vault/officials/${encodeURIComponent(oid.trim())}/record?purpose=${encodeURIComponent(purpose)}`,
        locale
      );
      setRecord(r);
    });
  };

  const canCreate = Boolean(caps['vault.records']?.create);
  return (
    <div className="stack">
      <h2>{L('Official Career Vault (OID & Hash Chain)', 'अधिकारी सेवा वॉल्ट (OID एवं हैश-शृंखला)')}</h2>
      <ErrorBox error={act.error} />
      <Card title={L('Inspect Official Vault by OID', 'OID द्वारा सेवा अभिलेख देखें')}>
        <form onSubmit={lookup} className="row">
          <Field label={L('Official OID (hex)', 'अधिकारी OID')}>
            <input value={oid} onChange={(e) => setOid(e.target.value)} placeholder="64-char hex OID" />
          </Field>
          <Field label={L('Audit Purpose', 'पहुँच उद्देश्य')}>
            <input value={purpose} onChange={(e) => setPurpose(e.target.value)} />
          </Field>
          <button type="submit" disabled={act.busy}>{L('Verify & Read', 'सत्यापित कर पढ़ें')}</button>
        </form>
        {record && (
          <div className="stack mt-sm">
            <div className="row">
              <strong>{record.official.cadre}</strong>
              <span className="muted">{record.official.custodian}</span>
              <Pill tone={record.chainValid ? 'ok' : 'warn'}>{record.chainValid ? L('Chain Valid', 'शृंखला वैध') : L('Tampered', 'छेड़छाड़')}</Pill>
            </div>
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>{L('Kind', 'प्रकार')}</th>
                  <th>{L('Summary', 'सारांश')}</th>
                  <th>{L('Status', 'स्थिति')}</th>
                  <th>{L('Hash', 'हैश')}</th>
                </tr>
              </thead>
              <tbody>
                {record.items.map((it) => (
                  <tr key={it.id}>
                    <td>{it.seq}</td>
                    <td>{it.kind}</td>
                    <td>{it.summary}</td>
                    <td>{it.status}</td>
                    <td><code>{it.hashHex.slice(0, 12)}…</code></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {canCreate && (
        <div className="grid two">
          <Card title={L('Register / Update Official OID', 'अधिकारी OID पंजीकृत करें')}>
            <form onSubmit={registerOfficial} className="stack">
              <Field label={L('Staff User UUID', 'कर्मचारी UUID')}>
                <input value={userId} onChange={(e) => setUserId(e.target.value)} required />
              </Field>
              <Field label={L('Cadre', 'संवर्ग')}>
                <input value={cadre} onChange={(e) => setCadre(e.target.value)} required />
              </Field>
              <Field label={L('Custodian Authority', 'अभिरक्षक प्राधिकरण')}>
                <input value={custodian} onChange={(e) => setCustodian(e.target.value)} required />
              </Field>
              <button type="submit" disabled={act.busy}>{L('Register OID', 'OID दर्ज करें')}</button>
            </form>
          </Card>
          <Card title={L('Append Hash-Chained Record Item', 'हैश-श्रृंखलित अभिलेख जोड़ें')}>
            <form onSubmit={appendItem} className="stack">
              <Field label={L('Summary (evidence-backed)', 'सारांश (साक्ष्य-आधारित)')}>
                <textarea rows={3} value={summary} onChange={(e) => setSummary(e.target.value)} required />
              </Field>
              <button type="submit" disabled={act.busy || !oid}>{L('Append Item', 'अभिलेख जोड़ें')}</button>
            </form>
          </Card>
        </div>
      )}
    </div>
  );
}

export function PollsPage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { L, locale } = useL();
  const [reload, setReload] = useState(0);
  const [titleEn, setTitleEn] = useState('');
  const [titleHi, setTitleHi] = useState('');
  const [publisherClass, setPublisherClass] = useState<'GOVT' | 'PARTY' | 'SYSTEM'>('GOVT');
  const [results, setResults] = useState<{ pollId: string; totalResponses: number; counts: Record<string, Record<string, number>> } | null>(null);
  const act = useAction(async (fn: () => Promise<void>) => {
    await fn();
  });

  const polls = useAsync(
    () =>
      get<{
        polls: { id: string; publisherClass: string; titleEn: string; titleHi: string; closesAt: string; neutralityOk: boolean; status: string }[];
      }>(`/api/v1/polls?nodeId=${encodeURIComponent(nodeId)}`, locale),
    [nodeId, locale, reload]
  );

  const createPoll = (e: FormEvent) => {
    e.preventDefault();
    const closesAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
    void act.run(async () => {
      await post(
        '/api/v1/polls',
        {
          nodeId,
          publisherClass,
          titleEn,
          titleHi,
          closesAt,
          questions: [{ id: 'q1', qEn: titleEn, qHi: titleHi, optionsEn: ['Satisfied', 'Needs work'], optionsHi: ['संतुष्ट', 'सुधार आवश्यक'] }]
        },
        locale
      );
      setTitleEn('');
      setTitleHi('');
      setReload((n) => n + 1);
    });
  };

  const canCreate = Boolean(caps['poll.manage']?.create);
  const canApprove = Boolean(caps['poll.manage']?.approve);

  return (
    <div className="stack">
      <h2>{L('Civic Polls & Neutrality Review (k=20)', 'नागरिक सर्वेक्षण व तटस्थता समीक्षा (k=20)')}</h2>
      <ErrorBox error={polls.error ?? act.error} />
      <Card title={L('Area Polls', 'क्षेत्रीय सर्वेक्षण')}>
        {(polls.data?.polls ?? []).length === 0 ? (
          <p className="muted">{L('No polls in this area yet.', 'इस क्षेत्र में अभी कोई सर्वेक्षण नहीं है।')}</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>{L('Title', 'शीर्षक')}</th>
                <th>{L('Publisher', 'प्रकाशक')}</th>
                <th>{L('Neutrality', 'तटस्थता')}</th>
                <th>{L('Status', 'स्थिति')}</th>
                <th>{L('Closes', 'समाप्ति')}</th>
                <th>{L('Actions', 'कार्रवाई')}</th>
              </tr>
            </thead>
            <tbody>
              {(polls.data?.polls ?? []).map((p) => (
                <tr key={p.id}>
                  <td>{locale === 'hi' ? p.titleHi : p.titleEn}</td>
                  <td>{p.publisherClass}</td>
                  <td><Pill tone={p.neutralityOk ? 'ok' : 'warn'}>{p.neutralityOk ? L('Approved', 'अनुमोदित') : L('Pending', 'लंबित')}</Pill></td>
                  <td>{p.status}</td>
                  <td>{dt(p.closesAt, locale)}</td>
                  <td className="row gap-xs">
                    {canApprove && !p.neutralityOk && (
                      <button type="button" onClick={() => void act.run(async () => { await post(`/api/v1/polls/${p.id}/review`, { neutralityOk: true }, locale); setReload((n) => n + 1); })}>
                        {L('Approve Neutrality', 'तटस्थता अनुमोदन')}
                      </button>
                    )}
                    {p.status === 'OPEN' && (
                      <button type="button" onClick={() => void act.run(async () => { await post(`/api/v1/polls/${p.id}/responses`, { answers: { q1: 0 } }, locale); })}>
                        {L('Vote Option 1', 'विकल्प 1 चुनें')}
                      </button>
                    )}
                    {canCreate && p.status === 'OPEN' && (
                      <button type="button" onClick={() => void act.run(async () => { await post(`/api/v1/polls/${p.id}/close`, {}, locale); setReload((n) => n + 1); })}>
                        {L('Close', 'बंद करें')}
                      </button>
                    )}
                    {p.status === 'CLOSED' && (
                      <button type="button" onClick={() => void act.run(async () => { const r = await get<{ totalResponses: number; counts: Record<string, Record<string, number>> }>(`/api/v1/polls/${p.id}/results`, locale); setResults({ pollId: p.id, ...r }); })}>
                        {L('Results', 'परिणाम')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {results && (
          <div className="mt-sm">
            <strong>{L('Results', 'परिणाम')} ({L('Total', 'कुल')}: {results.totalResponses}): </strong>
            <code>{JSON.stringify(results.counts)}</code>
          </div>
        )}
      </Card>

      {canCreate && (
        <Card title={L('Create Civic Poll Draft', 'नया सर्वेक्षण मसौदा बनाएँ')}>
          <form onSubmit={createPoll} className="stack">
            <Field label={L('Publisher Class', 'प्रकाशक वर्ग')}>
              <select value={publisherClass} onChange={(e) => setPublisherClass(e.target.value as 'GOVT' | 'PARTY' | 'SYSTEM')}>
                <option value="GOVT">GOVT</option>
                <option value="PARTY">PARTY</option>
                <option value="SYSTEM">SYSTEM</option>
              </select>
            </Field>
            <Field label={L('Question / Title (English)', 'प्रश्न / शीर्षक (अंग्रेज़ी)')}>
              <input value={titleEn} onChange={(e) => setTitleEn(e.target.value)} required />
            </Field>
            <Field label={L('Question / Title (Hindi)', 'प्रश्न / शीर्षक (हिन्दी)')}>
              <input value={titleHi} onChange={(e) => setTitleHi(e.target.value)} required />
            </Field>
            <button type="submit" disabled={act.busy}>{L('Create Draft Poll', 'मसौदा सहेजें')}</button>
          </form>
        </Card>
      )}
    </div>
  );
}

export function PubPage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { L, locale } = useL();
  const [reload, setReload] = useState(0);
  const [titleEn, setTitleEn] = useState('');
  const [titleHi, setTitleHi] = useState('');
  const [summaryEn, setSummaryEn] = useState('');
  const [summaryHi, setSummaryHi] = useState('');
  const act = useAction(async (fn: () => Promise<void>) => {
    await fn();
  });

  const actions = useAsync(
    () =>
      get<{
        actions: { id: string; sourceType: string; titleEn: string; titleHi: string; costInr: number | null; publishedAt: string }[];
      }>(`/api/v1/public/actions?nodeId=${encodeURIComponent(nodeId)}`, locale),
    [nodeId, locale, reload]
  );

  const district = useAsync(
    () =>
      get<{
        nodeId: string;
        suppressed: boolean;
        actionRecordsPublished: number;
        commendationsCount: number;
        recentMetrics: { metricDate: string; countValue: number }[];
      }>(`/api/v1/public/districts/${encodeURIComponent(nodeId)}`, locale),
    [nodeId, locale, reload]
  );

  const publish = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      await post(
        '/api/v1/pub/action-records',
        {
          nodeId,
          sourceType: 'GRIEVANCE_CLUSTER',
          sourceId: crypto.randomUUID(),
          titleEn,
          titleHi,
          summaryEn,
          summaryHi
        },
        locale
      );
      setTitleEn('');
      setTitleHi('');
      setSummaryEn('');
      setSummaryHi('');
      setReload((n) => n + 1);
    });
  };

  const canCreate = Boolean(caps['pub.actions']?.create);
  return (
    <div className="stack">
      <h2>{L('Public Action Records & District Scorecard', 'सार्वजनिक कार्रवाई अभिलेख एवं ज़िला स्कोरकार्ड')}</h2>
      <ErrorBox error={actions.error ?? district.error ?? act.error} />
      {district.data && (
        <div className="row">
          <Pill tone="ok">{`${L('Published Actions', 'प्रकाशित कार्य')}: ${district.data.actionRecordsPublished}`}</Pill>
          <Pill tone="ok">{`${L('Citizen Commendations', 'नागरिक प्रशंसा')}: ${district.data.commendationsCount}`}</Pill>
        </div>
      )}
      <Card title={L('You Said, We Did — Published Records', 'आपने कहा, हमने किया — प्रकाशित अभिलेख')}>
        {(actions.data?.actions ?? []).length === 0 ? (
          <p className="muted">{L('No public action records published yet.', 'अभी कोई सार्वजनिक अभिलेख प्रकाशित नहीं है।')}</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>{L('Title', 'शीर्षक')}</th>
                <th>{L('Source', 'स्रोत')}</th>
                <th>{L('Published', 'प्रकाशन तिथि')}</th>
              </tr>
            </thead>
            <tbody>
              {(actions.data?.actions ?? []).map((a) => (
                <tr key={a.id}>
                  <td>{locale === 'hi' ? a.titleHi : a.titleEn}</td>
                  <td>{a.sourceType}</td>
                  <td>{dt(a.publishedAt, locale)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {canCreate && (
        <Card title={L('Publish Public Action Record (MCC Protected)', 'सार्वजनिक कार्रवाई अभिलेख प्रकाशित करें')}>
          <form onSubmit={publish} className="stack">
            <Field label={L('Title (English)', 'शीर्षक (अंग्रेज़ी)')}>
              <input value={titleEn} onChange={(e) => setTitleEn(e.target.value)} required />
            </Field>
            <Field label={L('Title (Hindi)', 'शीर्षक (हिन्दी)')}>
              <input value={titleHi} onChange={(e) => setTitleHi(e.target.value)} required />
            </Field>
            <Field label={L('Summary (English)', 'सारांश (अंग्रेज़ी)')}>
              <textarea rows={2} value={summaryEn} onChange={(e) => setSummaryEn(e.target.value)} required />
            </Field>
            <Field label={L('Summary (Hindi)', 'सारांश (हिन्दी)')}>
              <textarea rows={2} value={summaryHi} onChange={(e) => setSummaryHi(e.target.value)} required />
            </Field>
            <button type="submit" disabled={act.busy}>{L('Publish Action Record', 'अभिलेख प्रकाशित करें')}</button>
          </form>
        </Card>
      )}
    </div>
  );
}

export function ChannelIntelPage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { L, locale } = useL();
  const [reload, setReload] = useState(0);
  const [channelKind, setChannelKind] = useState<'WHATSAPP' | 'SMS' | 'IVR' | 'USSD' | 'WEB_KIOSK'>('WHATSAPP');
  const [sessionRef, setSessionRef] = useState('');
  const [initialMessage, setInitialMessage] = useState('');
  const act = useAction(async (fn: () => Promise<void>) => {
    await fn();
  });

  const canViewChan = Boolean(caps['channel.sessions']?.view);
  const canViewIntel = Boolean(caps['intel.insights']?.view);

  const sessions = useAsync(
    () =>
      canViewChan
        ? get<{
            sessions: { id: string; channelKind: string; sessionRef: string; state: string; updatedAt: string }[];
          }>(`/api/v1/channel/sessions?nodeId=${encodeURIComponent(nodeId)}`, locale)
        : Promise.resolve({ sessions: [] }),
    [nodeId, locale, reload, canViewChan]
  );

  const clusters = useAsync(
    () =>
      canViewIntel
        ? get<{ clusters: { id: string; topicLabel: string; severity: string; memberCount: number; createdAt: string }[] }>(
            `/api/v1/intel/clusters?nodeId=${encodeURIComponent(nodeId)}`,
            locale
          )
        : Promise.resolve({ clusters: [] }),
    [nodeId, locale, reload, canViewIntel]
  );

  const openSession = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      await post('/api/v1/channel/sessions', { nodeId, channelKind, sessionRef, locale, initialMessage }, locale);
      setSessionRef('');
      setInitialMessage('');
      setReload((n) => n + 1);
    });
  };

  const canChan = Boolean(caps['channel.sessions']?.create);
  const canIntel = Boolean(caps['intel.insights']?.create);

  return (
    <div className="stack">
      <h2>{L('Omnichannel Gateway & Advisory NLP Intelligence', 'ओमनीचैनल गेटवे एवं सलाहकार AI विश्लेषण')}</h2>
      <ErrorBox error={sessions.error ?? clusters.error ?? act.error} />
      <div className="grid two">
        <Card title={L('Omnichannel Sessions (SMS/IVR/WhatsApp)', 'ओमनीचैनल संवाद सत्र')}>
          {(sessions.data?.sessions ?? []).length === 0 ? (
            <p className="muted">{L('No active channel sessions.', 'कोई सक्रिय चैनल सत्र नहीं है।')}</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>{L('Channel', 'माध्यम')}</th>
                  <th>{L('Ref', 'संदर्भ')}</th>
                  <th>{L('State', 'स्थिति')}</th>
                </tr>
              </thead>
              <tbody>
                {(sessions.data?.sessions ?? []).map((s) => (
                  <tr key={s.id}>
                    <td>{s.channelKind}</td>
                    <td><code>{s.sessionRef}</code></td>
                    <td><Pill tone={s.state === 'EMERGENCY_TRANSFER' ? 'warn' : 'ok'}>{s.state}</Pill></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {canChan && (
            <form onSubmit={openSession} className="stack mt-sm">
              <Field label={L('Channel', 'माध्यम')}>
                <select value={channelKind} onChange={(e) => setChannelKind(e.target.value as typeof channelKind)}>
                  <option value="WHATSAPP">WHATSAPP</option>
                  <option value="SMS">SMS</option>
                  <option value="IVR">IVR</option>
                  <option value="USSD">USSD</option>
                  <option value="WEB_KIOSK">WEB_KIOSK</option>
                </select>
              </Field>
              <Field label={L('Session Reference', 'सत्र संदर्भ')}>
                <input value={sessionRef} onChange={(e) => setSessionRef(e.target.value)} required />
              </Field>
              <Field label={L('Message (scrubbed before storage)', 'संदेश (डेटा स्क्रब के साथ)')}>
                <input value={initialMessage} onChange={(e) => setInitialMessage(e.target.value)} required />
              </Field>
              <button type="submit" disabled={act.busy}>{L('Ingest Turn', 'संदेश दर्ज करें')}</button>
            </form>
          )}
        </Card>

        <Card title={L('Advisory Topic Clusters (Human Triage Only)', 'सलाहकार विषय क्लस्टर (केवल सहायता हेतु)')}>
          {canIntel && (
            <div className="mb-xs">
              <button type="button" onClick={() => void act.run(async () => { await post('/api/v1/intel/clusters/build', { nodeId }, locale); setReload((n) => n + 1); })}>
                {L('Recompute Advisory Clusters', 'सलाहकार क्लस्टर पुनः बनाएँ')}
              </button>
            </div>
          )}
          {(clusters.data?.clusters ?? []).length === 0 ? (
            <p className="muted">{L('No advisory clusters generated yet.', 'अभी कोई क्लस्टर नहीं बना है।')}</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>{L('Topic', 'विषय')}</th>
                  <th>{L('Severity', 'गंभीरता')}</th>
                  <th>{L('Cases', 'मामले')}</th>
                </tr>
              </thead>
              <tbody>
                {(clusters.data?.clusters ?? []).map((cl) => (
                  <tr key={cl.id}>
                    <td>{cl.topicLabel}</td>
                    <td><Pill tone={cl.severity === 'CRITICAL' || cl.severity === 'HIGH' ? 'warn' : 'info'}>{cl.severity}</Pill></td>
                    <td>{cl.memberCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
    </div>
  );
}

export function CrisisPage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { L, locale } = useL();
  const [reload, setReload] = useState(0);
  const [kind, setKind] = useState<'FLOOD' | 'CYCLONE' | 'EARTHQUAKE' | 'EPIDEMIC' | 'HEATWAVE' | 'INFRA_COLLAPSE' | 'OTHER'>('FLOOD');
  const [titleEn, setTitleEn] = useState('');
  const [titleHi, setTitleHi] = useState('');
  const act = useAction(async (fn: () => Promise<void>) => {
    await fn();
  });

  const crisis = useAsync(
    () =>
      get<{
        activations: { id: string; kind: string; nodeIds: string[]; titleEn: string; titleHi: string; status: string; activeFrom: string }[];
        transfers: { id: string; activationId: string; fromNodeId: string; toNodeId: string; resourceKind: string; quantity: number; status: string }[];
      }>(`/api/v1/crisis/activations?nodeId=${encodeURIComponent(nodeId)}`, locale),
    [nodeId, locale, reload]
  );

  const activate = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      await post('/api/v1/crisis/activations', { nodeId, kind, nodeIds: [nodeId], titleEn, titleHi }, locale);
      setTitleEn('');
      setTitleHi('');
      setReload((n) => n + 1);
    });
  };

  const canCreate = Boolean(caps['crisis.mode']?.create);
  const canUpdate = Boolean(caps['crisis.mode']?.update);

  return (
    <div className="stack">
      <h2>{L('Crisis & Disaster Response Coordination', 'आपदा एवं संकट प्रतिक्रिया समन्वय')}</h2>
      <ErrorBox error={crisis.error ?? act.error} />
      <Card title={L('Active & Past Crisis Declarations', 'आपदा घोषणाएँ एवं राहत वितरण')}>
        {(crisis.data?.activations ?? []).length === 0 ? (
          <p className="muted">{L('No crisis mode declarations in this area.', 'इस क्षेत्र में कोई आपदा घोषणा नहीं है।')}</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>{L('Kind', 'प्रकार')}</th>
                <th>{L('Title', 'शीर्षक')}</th>
                <th>{L('Status', 'स्थिति')}</th>
                <th>{L('Since', 'प्रारंभ')}</th>
                <th>{L('Action', 'कार्रवाई')}</th>
              </tr>
            </thead>
            <tbody>
              {(crisis.data?.activations ?? []).map((a) => (
                <tr key={a.id}>
                  <td>{a.kind}</td>
                  <td>{locale === 'hi' ? a.titleHi : a.titleEn}</td>
                  <td><Pill tone={a.status === 'ACTIVE' ? 'warn' : 'ok'}>{a.status}</Pill></td>
                  <td>{dt(a.activeFrom, locale)}</td>
                  <td>
                    {canUpdate && a.status === 'ACTIVE' && (
                      <button type="button" onClick={() => void act.run(async () => { await patch(`/api/v1/crisis/activations/${a.id}`, { nodeId, status: 'ENDED' }, locale); setReload((n) => n + 1); })}>
                        {L('End Crisis', 'संकट समाप्त करें')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {canCreate && (
        <Card title={L('Activate Crisis Coordination Mode', 'संकट समन्वय मोड सक्रिय करें')}>
          <form onSubmit={activate} className="stack">
            <Field label={L('Disaster Kind', 'आपदा प्रकार')}>
              <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
                <option value="FLOOD">FLOOD</option>
                <option value="CYCLONE">CYCLONE</option>
                <option value="EARTHQUAKE">EARTHQUAKE</option>
                <option value="EPIDEMIC">EPIDEMIC</option>
                <option value="HEATWAVE">HEATWAVE</option>
                <option value="INFRA_COLLAPSE">INFRA_COLLAPSE</option>
                <option value="OTHER">OTHER</option>
              </select>
            </Field>
            <Field label={L('Title (English)', 'शीर्षक (अंग्रेज़ी)')}>
              <input value={titleEn} onChange={(e) => setTitleEn(e.target.value)} required />
            </Field>
            <Field label={L('Title (Hindi)', 'शीर्षक (हिन्दी)')}>
              <input value={titleHi} onChange={(e) => setTitleHi(e.target.value)} required />
            </Field>
            <button type="submit" disabled={act.busy}>{L('Activate Crisis Mode', 'आपात मोड चालू करें')}</button>
          </form>
        </Card>
      )}
    </div>
  );
}
