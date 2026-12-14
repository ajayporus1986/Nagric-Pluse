/**
 * Console screens for Phase 5:
 *   GrievanceExtras   evidence, closure proof, duplicates and merge, document request (pause), contact unsealing  (F07 F08 F32 F34 F102)
 *   AppealsPage       appellate queue, hearings, orders and register entries, appeal rules per service          (F11)
 *   PrivacyDeskPage   data-rights requests, platform complaints, legal orders, privacy notices                  (F12 F18 F116)
 *   NotifyPage        SMS outbox: queued, sent, failed, suppressed                                              (F09)
 *   OfficesPage       participation level, office claims, charter details, service guide and geofence          (F06 F17 F34 F107 F110)
 *   LadderPage        escalation ladder for the area and "escalated to me"                                      (F33)
 *   CoveragePage      LGD units missing from the tree, one click to propose                                     (F81)
 *   AccountExtras     delegations (acting charge) and passkeys                                                  (F35 F73)
 *
 * Text is inline in both languages (L(en, hi)) to keep each screen self-contained.
 */
import { startRegistration } from '@simplewebauthn/browser';
import { useState, type FormEvent, type ReactNode } from 'react';
import { api, del, get, openMedia, post, put, uploadMedia } from '../api';
import { ConfirmButton, ErrorBox, Field, Pill, useAction, useAsync } from '../components';
import { useT } from '../i18n';
import type { Capabilities } from '../types';
import { LgdSyncAndIssuesPanel, NotifyProvidersPanel, PortfolioLadderPanel } from './Phase2Panels';

function useL() {
  const { locale } = useT();
  return { locale, L: (en: string, hi: string) => (locale === 'hi' ? hi : en) };
}
const dt = (s: string | null | undefined, locale: string) => (s ? new Date(s).toLocaleString(locale === 'hi' ? 'hi-IN' : 'en-IN') : '—');
const Card = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="card">
    <h3>{title}</h3>
    {children}
  </div>
);

// ===========================================================================
// Grievance detail extras
// ===========================================================================
type Evidence = { id: string; purpose: string; mime: string; size: number; addedAt: string; byOffice: boolean; offSite: boolean | null; distanceM: number | null };
export type GrievanceP5 = {
  id: string; status: string; evidence?: Evidence[]; location?: { lat: number; lng: number } | null; locality?: string | null; slaPausedAt?: string | null;
  pauses?: { documents: string; pausedAt: string; citizenResponse: string | null; resumedAt: string | null }[]; complainantType: string;
};

export function GrievanceExtras({ g, canTriage, onChanged }: { g: GrievanceP5; canTriage: boolean; onChanged: () => void }) {
  const { L, locale } = useL();
  const [docs, setDocs] = useState('');
  const [reason, setReason] = useState('');
  const [mobile, setMobile] = useState<string | null>(null);
  const [proof, setProof] = useState<File | null>(null);
  const open = useAction((id: string) => openMedia(id));
  const pause = useAction(async (e: FormEvent) => { e.preventDefault(); await post(`/api/v1/intake/grievances/${g.id}/pause`, { documents: docs }); setDocs(''); onChanged(); });
  const resume = useAction(async () => { await post(`/api/v1/intake/grievances/${g.id}/resume`); onChanged(); });
  const contact = useAction(async (e: FormEvent) => { e.preventDefault(); setMobile((await post<{ mobile: string }>(`/api/v1/intake/grievances/${g.id}/contact`, { reason })).mobile); });
  const upload = useAction(async (e: FormEvent) => {
    e.preventDefault();
    if (!proof) return;
    const loc = await new Promise<{ lat: number; lng: number } | undefined>((res) =>
      navigator.geolocation ? navigator.geolocation.getCurrentPosition((p) => res({ lat: p.coords.latitude, lng: p.coords.longitude }), () => res(undefined), { timeout: 8000 }) : res(undefined)
    );
    const m = await uploadMedia(proof, { purpose: 'CLOSURE_PROOF', ...(loc ? { location: loc } : {}) });
    await post(`/api/v1/intake/grievances/${g.id}/evidence`, { mediaId: m.id });
    setProof(null);
    onChanged();
  });
  const dups = useAsync(() => (canTriage && ['NEW', 'ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED'].includes(g.status) ? get<{ candidates: { id: string; referenceCode: string; subject: string; score: number; supports: number }[] }>(`/api/v1/intake/grievances/${g.id}/duplicates`) : Promise.resolve({ candidates: [] })), [g.id, g.status]);
  const merge = useAction(async (intoId: string) => { await post(`/api/v1/intake/grievances/${g.id}/merge`, { intoId }); onChanged(); });
  const open5 = g.pauses?.find((p) => !p.resumedAt);
  return (
    <>
      {(g.location || g.locality) && (
        <p className="small">
          {g.locality && <><strong>{L('Locality', 'मोहल्ला')}:</strong> {g.locality} &nbsp;</>}
          {g.location && <><strong>{L('Location', 'स्थान')}:</strong> <a href={`https://www.openstreetmap.org/?mlat=${g.location.lat}&mlon=${g.location.lng}#map=18/${g.location.lat}/${g.location.lng}`} target="_blank" rel="noopener noreferrer">{g.location.lat.toFixed(5)}, {g.location.lng.toFixed(5)}</a></>}
        </p>
      )}
      <Card title={L('Files', 'फ़ाइलें')}>
        {(g.evidence ?? []).length === 0 && <p className="muted">{L('No files.', 'कोई फ़ाइल नहीं।')}</p>}
        <ul className="plain">
          {(g.evidence ?? []).map((e) => (
            <li key={e.id}>
              <button type="button" className="link" onClick={() => void open.run(e.id)}>{e.mime} · {Math.max(1, Math.round(e.size / 1024))} KB</button>{' '}
              {e.purpose === 'CLOSURE_PROOF' && <Pill tone={e.offSite ? 'warn' : 'ok'}>{L('closure proof', 'समापन प्रमाण')}{e.distanceM !== null ? ` · ${e.distanceM} m` : ''}{e.offSite ? ` · ${L('off-site', 'स्थल से बाहर')}` : ''}</Pill>}
              <span className="muted small"> {dt(e.addedAt, locale)}</span>
            </li>
          ))}
        </ul>
        <ErrorBox error={open.error} />
        {canTriage && (
          <form className="row" onSubmit={(e) => void upload.run(e)}>
            <Field label={L('Closure proof (taken at the site)', 'समापन प्रमाण (स्थल पर लिया गया)')}>
              <input type="file" accept="image/jpeg,image/png,application/pdf" onChange={(e) => setProof(e.target.files?.[0] ?? null)} />
            </Field>
            <button type="submit" disabled={!proof || upload.busy}>{L('Attach', 'जोड़ें')}</button>
            <ErrorBox error={upload.error} />
          </form>
        )}
      </Card>

      {canTriage && (
        <Card title={L('Document request (pauses the deadline)', 'दस्तावेज़ अनुरोध (समय-सीमा रुकती है)')}>
          {(g.pauses ?? []).map((p, i) => (
            <p key={i} className="small">
              {dt(p.pausedAt, locale)}: {p.documents}
              {p.citizenResponse && <><br />↳ {L('Citizen', 'नागरिक')}: {p.citizenResponse}</>}
              {p.resumedAt && <span className="muted"> · {L('resumed', 'फिर शुरू')} {dt(p.resumedAt, locale)}</span>}
            </p>
          ))}
          {open5 ? (
            <button type="button" className="secondary" onClick={() => void resume.run()} disabled={resume.busy}>{L('Resume deadline', 'समय-सीमा फिर शुरू करें')}</button>
          ) : (
            g.complainantType === 'CITIZEN' && ['ACKNOWLEDGED', 'IN_PROGRESS'].includes(g.status) && (
              <form className="row" onSubmit={(e) => void pause.run(e)}>
                <Field label={L('What the citizen must provide', 'नागरिक को क्या देना है')}>
                  <input required minLength={5} maxLength={1000} value={docs} onChange={(e) => setDocs(e.target.value)} />
                </Field>
                <button type="submit" disabled={pause.busy}>{L('Request and pause', 'अनुरोध करें और रोकें')}</button>
              </form>
            )
          )}
          <ErrorBox error={pause.error ?? resume.error} />
        </Card>
      )}

      {canTriage && g.complainantType === 'CITIZEN' && (
        <Card title={L("Contact the filer (logged and shown to them)", 'शिकायतकर्ता से संपर्क (दर्ज होता है और उन्हें दिखता है)')}>
          {mobile ? (
            <p className="mono">{mobile}</p>
          ) : (
            <form className="row" onSubmit={(e) => void contact.run(e)}>
              <Field label={L('Reason', 'कारण')}>
                <input required minLength={10} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
              </Field>
              <button type="submit" className="secondary" disabled={contact.busy}>{L('Reveal number', 'नंबर दिखाएँ')}</button>
            </form>
          )}
          <ErrorBox error={contact.error} />
        </Card>
      )}

      {canTriage && (dups.data?.candidates.length ?? 0) > 0 && (
        <Card title={L('Possible duplicates', 'संभावित दोहराव')}>
          <table className="list">
            <tbody>
              {dups.data!.candidates.map((c) => (
                <tr key={c.id}>
                  <td className="mono">{c.referenceCode}</td>
                  <td>{c.subject}</td>
                  <td>{Math.round(c.score * 100)}%</td>
                  <td className="actions">
                    <ConfirmButton className="secondary small" label={L('Merge this into it', 'इसे उसमें मिलाएँ')} confirmLabel={L('Confirm merge', 'विलय की पुष्टि')} busy={merge.busy} onConfirm={() => void merge.run(c.id)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <ErrorBox error={merge.error ?? dups.error} />
        </Card>
      )}
    </>
  );
}

// ===========================================================================
// F11 appeals
// ===========================================================================
type AppealRow = { id: string; referenceCode: string; subject: string; level: number; status: string; decisionDueAt: string; overdue: boolean; postVacant: boolean; grounds: string; routedUserId: string | null };
type AppealDetail = AppealRow & { hearings: { id: string; scheduledAt: string; mode: string; placeOrNote: string | null }[]; order: { decision: string; textEn: string; orderReference: string; orderedOn: string } | null; register: { kind: string; amountPaise: number }[] };

export function AppealsPage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { L, locale } = useL();
  const [status, setStatus] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const list = useAsync(() => get<{ appeals: AppealRow[] }>(`/api/v1/appeals?nodeId=${encodeURIComponent(nodeId)}${status ? `&status=${status}` : ''}`), [nodeId, status]);
  const canDecide = Boolean(caps['appeal.appeals']?.update);
  if (sel) return <AppealDetailView id={sel} canDecide={canDecide} onBack={() => { setSel(null); list.reload(); }} />;
  return (
    <section>
      <h2>{L('Statutory appeals', 'वैधानिक अपील')}</h2>
      <p className="muted">{L('First and second appeals under the service guarantee Act, routed to the post named for each service. Orders are final once recorded.', 'सेवा गारंटी अधिनियम के तहत पहली और दूसरी अपील, प्रत्येक सेवा के लिए नामित पद को। दर्ज होने के बाद आदेश अंतिम हैं।')}</p>
      <div className="card">
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">{L('All', 'सभी')}</option>
          {['FILED', 'HEARING', 'DECIDED'].map((s) => <option key={s}>{s}</option>)}
        </select>
        <ErrorBox error={list.error} onRetry={list.reload} />
        <table className="list">
          <thead><tr><th>{L('Complaint', 'शिकायत')}</th><th>{L('Level', 'स्तर')}</th><th>{L('Status', 'स्थिति')}</th><th>{L('Decide by', 'निर्णय तिथि')}</th><th /></tr></thead>
          <tbody>
            {list.data?.appeals.map((a) => (
              <tr key={a.id}>
                <td><span className="mono">{a.referenceCode}</span> {a.subject}</td>
                <td>{a.level}{a.postVacant && <> <Pill tone="warn">{L('post vacant', 'पद रिक्त')}</Pill></>}</td>
                <td>{a.status}</td>
                <td>{dt(a.decisionDueAt, locale)} {a.overdue && <Pill tone="off">{L('overdue', 'विलंबित')}</Pill>}</td>
                <td className="actions"><button type="button" className="secondary small" onClick={() => setSel(a.id)}>{L('Open', 'खोलें')}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {caps['appeal.rules']?.create && <AppealRulesCard nodeId={nodeId} />}
    </section>
  );
}

function AppealDetailView({ id, canDecide, onBack }: { id: string; canDecide: boolean; onBack: () => void }) {
  const { L, locale } = useL();
  const d = useAsync(() => get<AppealDetail>(`/api/v1/appeals/${id}`), [id]);
  const [h, setH] = useState({ scheduledAt: '', mode: 'IN_PERSON', placeOrNote: '' });
  const [o, setO] = useState({ decision: 'ALLOWED', textEn: '', textHi: '', orderReference: '', orderedOn: new Date().toISOString().slice(0, 10), penalty: '', penaltyPost: '', compensation: '' });
  const hearing = useAction(async (e: FormEvent) => { e.preventDefault(); await post(`/api/v1/appeals/${id}/hearings`, { ...h, scheduledAt: new Date(h.scheduledAt).toISOString(), placeOrNote: h.placeOrNote || undefined }); d.reload(); });
  const order = useAction(async (e: FormEvent) => {
    e.preventDefault();
    const entries = [
      ...(o.penalty && Number(o.penalty) > 0 ? [{ kind: 'PENALTY', amountPaise: Math.round(Number(o.penalty) * 100), ...(o.penaltyPost ? { officerPostId: o.penaltyPost } : {}) }] : []),
      ...(o.compensation && Number(o.compensation) > 0 ? [{ kind: 'COMPENSATION', amountPaise: Math.round(Number(o.compensation) * 100) }] : [])
    ];
    await post(`/api/v1/appeals/${id}/order`, { decision: o.decision, textEn: o.textEn, textHi: o.textHi, orderReference: o.orderReference, orderedOn: o.orderedOn, entries });
    d.reload();
  });
  const a = d.data;
  return (
    <section>
      <button type="button" className="link" onClick={onBack}>← {L('Back', 'वापस')}</button>
      <ErrorBox error={d.error} onRetry={d.reload} />
      {a && (
        <div className="card">
          <h2>{L('Appeal', 'अपील')} · {L('level', 'स्तर')} {a.level} · {a.status}</h2>
          <p><strong>{L('Grounds', 'आधार')}:</strong> {a.grounds}</p>
          <p><strong>{L('Decide by', 'निर्णय तिथि')}:</strong> {dt(a.decisionDueAt, locale)}</p>
          {a.hearings.map((x) => <p key={x.id} className="small">{L('Hearing', 'सुनवाई')}: {dt(x.scheduledAt, locale)} · {x.mode} {x.placeOrNote ?? ''}</p>)}
          {a.order ? (
            <div className="card narrow">
              <h3>{L('Order', 'आदेश')} {a.order.orderReference} ({a.order.orderedOn}): {a.order.decision}</h3>
              <p>{a.order.textEn}</p>
              {a.register.map((r, i) => <p key={i}>{r.kind}: ₹{(r.amountPaise / 100).toLocaleString('en-IN')}</p>)}
            </div>
          ) : canDecide && (
            <>
              <form className="row" onSubmit={(e) => void hearing.run(e)}>
                <Field label={L('Hearing at', 'सुनवाई')}><input type="datetime-local" required value={h.scheduledAt} onChange={(e) => setH({ ...h, scheduledAt: e.target.value })} /></Field>
                <Field label={L('Mode', 'माध्यम')}><select value={h.mode} onChange={(e) => setH({ ...h, mode: e.target.value })}>{['IN_PERSON', 'PHONE', 'VIDEO'].map((m) => <option key={m}>{m}</option>)}</select></Field>
                <Field label={L('Place / note', 'स्थान / टिप्पणी')}><input maxLength={500} value={h.placeOrNote} onChange={(e) => setH({ ...h, placeOrNote: e.target.value })} /></Field>
                <button type="submit" className="secondary" disabled={hearing.busy}>{L('Schedule', 'तय करें')}</button>
              </form>
              <ErrorBox error={hearing.error} />
              <form onSubmit={(e) => void order.run(e)}>
                <h3>{L('Record the order (final)', 'आदेश दर्ज करें (अंतिम)')}</h3>
                <div className="row">
                  <Field label={L('Decision', 'निर्णय')}><select value={o.decision} onChange={(e) => setO({ ...o, decision: e.target.value })}>{['ALLOWED', 'PARTLY_ALLOWED', 'DISMISSED', 'REMANDED'].map((m) => <option key={m}>{m}</option>)}</select></Field>
                  <Field label={L('Order no.', 'आदेश संख्या')}><input required maxLength={200} value={o.orderReference} onChange={(e) => setO({ ...o, orderReference: e.target.value })} /></Field>
                  <Field label={L('Ordered on', 'आदेश तिथि')}><input type="date" required value={o.orderedOn} onChange={(e) => setO({ ...o, orderedOn: e.target.value })} /></Field>
                </div>
                <Field label={L('Order text (English)', 'आदेश (अंग्रेज़ी)')}><textarea required minLength={10} maxLength={8000} rows={3} value={o.textEn} onChange={(e) => setO({ ...o, textEn: e.target.value })} /></Field>
                <Field label={L('Order text (Hindi)', 'आदेश (हिन्दी)')}><textarea required minLength={10} maxLength={8000} rows={3} value={o.textHi} onChange={(e) => setO({ ...o, textHi: e.target.value })} /></Field>
                <div className="row">
                  <Field label={L('Penalty ordered (₹)', 'अर्थदंड (₹)')}><input inputMode="decimal" value={o.penalty} onChange={(e) => setO({ ...o, penalty: e.target.value })} /></Field>
                  <Field label={L('On post (id)', 'पद (id)')}><input value={o.penaltyPost} onChange={(e) => setO({ ...o, penaltyPost: e.target.value })} /></Field>
                  <Field label={L('Compensation ordered (₹)', 'क्षतिपूर्ति (₹)')}><input inputMode="decimal" value={o.compensation} onChange={(e) => setO({ ...o, compensation: e.target.value })} /></Field>
                </div>
                <p className="muted small">{L('Enter amounts exactly as ordered. The platform never calculates or deducts them.', 'राशि ठीक आदेश अनुसार दर्ज करें। प्लेटफ़ॉर्म इन्हें कभी गणना या कटौती नहीं करता।')}</p>
                <button type="submit" disabled={order.busy}>{L('Record order', 'आदेश दर्ज करें')}</button>
                <ErrorBox error={order.error} />
              </form>
            </>
          )}
        </div>
      )}
    </section>
  );
}

function AppealRulesCard({ nodeId }: { nodeId: string }) {
  const { L, locale } = useL();
  const svcs = useAsync(() => get<{ services: { id: string; nameEn: string; nameHi: string }[] }>(`/api/v1/registry/services?nodeId=${encodeURIComponent(nodeId)}`), [nodeId]);
  const [r, setR] = useState({ serviceId: '', firstAppealWindowDays: 30, firstAppealDecisionDays: 30, secondAppealWindowDays: 60, secondAppealDecisionDays: 60, sourceReference: '' });
  const [ok, setOk] = useState(false);
  const save = useAction(async (e: FormEvent) => { e.preventDefault(); const { serviceId, ...b } = r; await put(`/api/v1/appeal/rules/${serviceId}`, b); setOk(true); });
  const num = (k: keyof typeof r) => <input type="number" min={1} max={365} required value={r[k] as number} onChange={(e) => setR({ ...r, [k]: Number(e.target.value) })} />;
  return (
    <Card title={L('Appeal rules per service (from the Act)', 'सेवावार अपील नियम (अधिनियम से)')}>
      <form onSubmit={(e) => void save.run(e)}>
        <div className="row">
          <Field label={L('Service', 'सेवा')}>
            <select required value={r.serviceId} onChange={(e) => { setR({ ...r, serviceId: e.target.value }); setOk(false); }}>
              <option value="">—</option>
              {svcs.data?.services.map((s) => <option key={s.id} value={s.id}>{locale === 'hi' ? s.nameHi : s.nameEn}</option>)}
            </select>
          </Field>
          <Field label={L('1st appeal window (days)', 'पहली अपील अवधि (दिन)')}>{num('firstAppealWindowDays')}</Field>
          <Field label={L('1st decision (days)', 'पहला निर्णय (दिन)')}>{num('firstAppealDecisionDays')}</Field>
          <Field label={L('2nd appeal window', 'दूसरी अपील अवधि')}>{num('secondAppealWindowDays')}</Field>
          <Field label={L('2nd decision', 'दूसरा निर्णय')}>{num('secondAppealDecisionDays')}</Field>
        </div>
        <Field label={L('Section / rule / notification cited', 'धारा / नियम / अधिसूचना')}><input required minLength={3} maxLength={300} value={r.sourceReference} onChange={(e) => setR({ ...r, sourceReference: e.target.value })} /></Field>
        <button type="submit" disabled={save.busy}>{L('Load rule', 'नियम लोड करें')}</button> {ok && <span className="ok">✓</span>}
        <ErrorBox error={save.error ?? svcs.error} />
      </form>
    </Card>
  );
}

// ===========================================================================
// F12 / F18 / F116 privacy desk
// ===========================================================================
export function PrivacyDeskPage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { L, locale } = useL();
  const q = `nodeId=${encodeURIComponent(nodeId)}`;
  const dsr = useAsync(() => (caps['consent.requests']?.view ? get<{ requests: { id: string; kind: string; status: string; detail: string | null; dueAt: string; outcome: string | null; overdue: boolean; anonymous: boolean }[] }>(`/api/v1/privacy/dsr?${q}`) : Promise.resolve({ requests: [] })), [nodeId]);
  const pc = useAsync(() => (caps['consent.platform_complaints']?.view ? get<{ complaints: { id: string; category: string; text: string; status: string; response: string | null; createdAt: string }[] }>(`/api/v1/platform-complaints?${q}`) : Promise.resolve({ complaints: [] })), [nodeId]);
  const orders = useAsync(() => (caps['consent.compliance']?.view ? get<{ orders: { id: string; kind: string; issuingAuthority: string; legalBasis: string; referenceNo: string; targetRef: string; dueAt: string; status: string; overdue: boolean; gag: boolean }[] }>(`/api/v1/compliance/orders?${q}`) : Promise.resolve({ orders: [] })), [nodeId]);
  const [outcome, setOutcome] = useState<Record<string, string>>({});
  const decide = useAction(async (id: string, approve: boolean) => { await post(`/api/v1/privacy/dsr/${id}/decide?${q}`, { approve, outcome: outcome[id] || (approve ? 'Approved.' : 'Rejected.') }); dsr.reload(); });
  const answer = useAction(async (id: string) => { await post(`/api/v1/platform-complaints/${id}/answer?${q}`, { response: outcome[id] ?? '' }); pc.reload(); });
  const result = useAction(async (id: string, status: string) => { await post(`/api/v1/compliance/orders/${id}/outcome?${q}`, { status, actionNote: outcome[id] ?? '' }); orders.reload(); });
  const [lo, setLo] = useState({ kind: 'TAKEDOWN', issuingAuthority: '', legalBasis: '', referenceNo: '', targetRef: '', receivedAt: '', dueAt: '', gag: false });
  const record = useAction(async (e: FormEvent) => { e.preventDefault(); await post(`/api/v1/compliance/orders?${q}`, { ...lo, receivedAt: new Date(lo.receivedAt).toISOString(), dueAt: new Date(lo.dueAt).toISOString() }); orders.reload(); });
  const note = (id: string, ph: string) => <input placeholder={ph} value={outcome[id] ?? ''} onChange={(e) => setOutcome({ ...outcome, [id]: e.target.value })} />;
  return (
    <section>
      <h2>{L('Privacy and compliance desk', 'गोपनीयता और अनुपालन डेस्क')}</h2>
      {caps['consent.requests']?.view && (
        <Card title={L('Data-rights requests', 'डेटा अधिकार अनुरोध')}>
          <ErrorBox error={dsr.error ?? decide.error} onRetry={dsr.reload} />
          <table className="list">
            <tbody>
              {dsr.data?.requests.map((r) => (
                <tr key={r.id}>
                  <td>{r.kind}{r.anonymous && <> <Pill tone="info">{L('receipt', 'रसीद')}</Pill></>}</td>
                  <td>{r.detail ?? '—'}</td>
                  <td>{dt(r.dueAt, locale)} {r.overdue && <Pill tone="off">{L('overdue', 'विलंबित')}</Pill>}</td>
                  <td>{r.status}{r.outcome ? `: ${r.outcome}` : ''}</td>
                  <td className="actions">
                    {r.status === 'OPEN' && caps['consent.requests']?.update && (
                      <>
                        {note(r.id, L('Outcome / reasons', 'परिणाम / कारण'))}
                        <ConfirmButton className="small" label={L('Approve', 'स्वीकार')} confirmLabel={r.kind === 'ERASURE' ? L('Erase now', 'अभी मिटाएँ') : L('Confirm', 'पुष्टि')} busy={decide.busy} onConfirm={() => void decide.run(r.id, true)} />
                        <button type="button" className="secondary small" onClick={() => void decide.run(r.id, false)}>{L('Reject', 'अस्वीकार')}</button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {caps['consent.platform_complaints']?.view && (
        <Card title={L('Complaints about the platform', 'प्लेटफ़ॉर्म संबंधी शिकायतें')}>
          <ErrorBox error={pc.error ?? answer.error} />
          <table className="list">
            <tbody>
              {pc.data?.complaints.map((c) => (
                <tr key={c.id}>
                  <td>{c.category}</td><td>{c.text}</td><td>{c.status}{c.response ? `: ${c.response}` : ''}</td>
                  <td className="actions">
                    {c.status !== 'CLOSED' && caps['consent.platform_complaints']?.update && <>{note(c.id, L('Reply', 'उत्तर'))}<button type="button" className="small" disabled={(outcome[c.id] ?? '').length < 3} onClick={() => void answer.run(c.id)}>{L('Answer', 'उत्तर दें')}</button></>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {caps['consent.compliance']?.view && (
        <Card title={L('Legal orders (intermediary compliance)', 'कानूनी आदेश (मध्यस्थ अनुपालन)')}>
          <ErrorBox error={orders.error ?? result.error} />
          <table className="list">
            <tbody>
              {orders.data?.orders.map((o) => (
                <tr key={o.id}>
                  <td>{o.kind}{o.gag && <> <Pill tone="warn">gag</Pill></>}</td>
                  <td>{o.issuingAuthority} · {o.referenceNo}<br /><span className="muted small">{o.legalBasis}</span></td>
                  <td>{o.targetRef}</td>
                  <td>{dt(o.dueAt, locale)} {o.overdue && <Pill tone="off">{L('overdue', 'विलंबित')}</Pill>}</td>
                  <td className="actions">
                    {o.status === 'RECEIVED' && caps['consent.compliance']?.update ? (
                      <>{note(o.id, L('Action taken', 'की गई कार्रवाई'))}
                        <select defaultValue="" onChange={(e) => e.target.value && void result.run(o.id, e.target.value)} disabled={(outcome[o.id] ?? '').length < 3}>
                          <option value="">{L('Record outcome…', 'परिणाम…')}</option>
                          {['COMPLIED', 'PARTLY_COMPLIED', 'CHALLENGED', 'REJECTED'].map((s) => <option key={s}>{s}</option>)}
                        </select></>
                    ) : o.status}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {caps['consent.compliance']?.update && (
            <form onSubmit={(e) => void record.run(e)}>
              <h4>{L('Record a received order', 'प्राप्त आदेश दर्ज करें')}</h4>
              <div className="row">
                <Field label={L('Kind', 'प्रकार')}><select value={lo.kind} onChange={(e) => setLo({ ...lo, kind: e.target.value })}>{['TAKEDOWN', 'INFORMATION', 'BLOCKING', 'PRESERVATION'].map((k) => <option key={k}>{k}</option>)}</select></Field>
                <Field label={L('Issuing authority', 'जारीकर्ता')}><input required value={lo.issuingAuthority} onChange={(e) => setLo({ ...lo, issuingAuthority: e.target.value })} /></Field>
                <Field label={L('Legal basis cited', 'कानूनी आधार')}><input required value={lo.legalBasis} onChange={(e) => setLo({ ...lo, legalBasis: e.target.value })} /></Field>
                <Field label={L('Order no.', 'आदेश सं.')}><input required value={lo.referenceNo} onChange={(e) => setLo({ ...lo, referenceNo: e.target.value })} /></Field>
              </div>
              <div className="row">
                <Field label={L('About (target)', 'विषय')}><input required value={lo.targetRef} onChange={(e) => setLo({ ...lo, targetRef: e.target.value })} /></Field>
                <Field label={L('Received', 'प्राप्त')}><input type="datetime-local" required value={lo.receivedAt} onChange={(e) => setLo({ ...lo, receivedAt: e.target.value })} /></Field>
                <Field label={L('Due', 'अंतिम समय')}><input type="datetime-local" required value={lo.dueAt} onChange={(e) => setLo({ ...lo, dueAt: e.target.value })} /></Field>
                <label className="field"><span>{L('Gag (do not tell the person)', 'गोपनीय (व्यक्ति को न बताएँ)')}</span><input type="checkbox" checked={lo.gag} onChange={(e) => setLo({ ...lo, gag: e.target.checked })} /></label>
              </div>
              <button type="submit" disabled={record.busy}>{L('Record', 'दर्ज करें')}</button>
              <ErrorBox error={record.error} />
            </form>
          )}
        </Card>
      )}
    </section>
  );
}

// ===========================================================================
// F09 notifications outbox
// ===========================================================================
export function NotifyPage({ nodeId }: { nodeId: string }) {
  const { L, locale } = useL();
  const [status, setStatus] = useState('');
  const list = useAsync(() => get<{ messages: { id: string; referenceCode: string; template: string; status: string; reason: string | null; attempts: number; createdAt: string; sentAt: string | null }[] }>(`/api/v1/notify/outbox?nodeId=${encodeURIComponent(nodeId)}${status ? `&status=${status}` : ''}`), [nodeId, status]);
  return (
    <section>
      <h2>{L('Citizen SMS updates', 'नागरिक SMS अपडेट')}</h2>
      <p className="muted">{L('Template messages about complaint progress. Phone numbers and text are never shown here.', 'शिकायत की प्रगति के टेम्पलेट संदेश। फ़ोन नंबर और पाठ यहाँ कभी नहीं दिखते।')}</p>
      <div className="card">
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">{L('All', 'सभी')}</option>
          {['QUEUED', 'SENT', 'FAILED', 'SUPPRESSED'].map((s) => <option key={s}>{s}</option>)}
        </select>
        <ErrorBox error={list.error} onRetry={list.reload} />
        <table className="list">
          <thead><tr><th>{L('Complaint', 'शिकायत')}</th><th>{L('Message', 'संदेश')}</th><th>{L('Status', 'स्थिति')}</th><th>{L('Attempts', 'प्रयास')}</th><th>{L('Created', 'बना')}</th><th>{L('Sent', 'भेजा')}</th></tr></thead>
          <tbody>
            {list.data?.messages.map((m) => (
              <tr key={m.id}>
                <td className="mono">{m.referenceCode}</td><td>{m.template}</td>
                <td><Pill tone={m.status === 'SENT' ? 'ok' : m.status === 'FAILED' ? 'off' : m.status === 'QUEUED' ? 'info' : 'warn'}>{m.status}</Pill> {m.reason && <span className="muted small">{m.reason}</span>}</td>
                <td>{m.attempts}</td><td>{dt(m.createdAt, locale)}</td><td>{dt(m.sentAt, locale)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <NotifyProvidersPanel nodeId={nodeId} />
    </section>
  );
}

// ===========================================================================
// F06 F17 F34 F107 F110 offices and services
// ===========================================================================
export function OfficesPage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { L, locale } = useL();
  const q = `nodeId=${encodeURIComponent(nodeId)}`;
  const offices = useAsync(() => get<{ offices: { id: string; nameEn: string; nameHi: string; departmentEn: string; participationLevel: string }[] }>(`/api/v1/public/offices?${q}`), [nodeId]);
  const claims = useAsync(() => (caps['registry.offices']?.update ? get<{ claims: { id: string; officeName: string; evidence: string; evidenceRef: string; status: string; claimant: string; createdAt: string }[] }>(`/api/v1/registry/office-claims?${q}`) : Promise.resolve({ claims: [] })), [nodeId]);
  const decide = useAction(async (id: string, verify: boolean) => { await post(`/api/v1/registry/office-claims/${id}/decide`, { verify }); claims.reload(); offices.reload(); });
  const claim = useAction(async (id: string, evidenceRef: string) => { await post(`/api/v1/registry/offices/${id}/claim`, { evidence: evidenceRef.includes('@') ? 'OFFICIAL_EMAIL' : 'OFFICE_ORDER', evidenceRef }); claims.reload(); });
  const [ref, setRef] = useState<Record<string, string>>({});
  const [edit, setEdit] = useState<string | null>(null);
  return (
    <section>
      <h2>{L('Offices on the platform', 'प्लेटफ़ॉर्म पर कार्यालय')}</h2>
      <p className="muted">{L('Participation level, claims to answer in the app, and what citizens see on each office page.', 'भागीदारी स्तर, ऐप में उत्तर देने के दावे, और हर कार्यालय पृष्ठ पर नागरिक क्या देखते हैं।')}</p>
      <div className="card">
        <ErrorBox error={offices.error ?? claim.error} onRetry={offices.reload} />
        <table className="list">
          <tbody>
            {offices.data?.offices.map((o) => (
              <tr key={o.id}>
                <td>{locale === 'hi' ? o.nameHi : o.nameEn}<br /><span className="muted small">{o.departmentEn}</span></td>
                <td><Pill tone={o.participationLevel >= 'L2' ? 'ok' : 'warn'}>{o.participationLevel}</Pill></td>
                <td className="actions">
                  <a className="small" href={`/citizen/#office-${o.id}`} target="_blank" rel="noopener">{L('Public page', 'सार्वजनिक पृष्ठ')} ↗</a>{' '}
                  {caps['registry.offices']?.update && <button type="button" className="secondary small" onClick={() => setEdit(edit === o.id ? null : o.id)}>{L('Charter', 'चार्टर')}</button>}{' '}
                  {o.participationLevel < 'L2' && (
                    <span className="row inline">
                      <input placeholder={L('official email or order no.', 'आधिकारिक ईमेल या आदेश सं.')} value={ref[o.id] ?? ''} onChange={(e) => setRef({ ...ref, [o.id]: e.target.value })} />
                      <button type="button" className="small" disabled={(ref[o.id] ?? '').length < 3 || claim.busy} onClick={() => void claim.run(o.id, ref[o.id]!)}>{L('Claim inbox', 'इनबॉक्स का दावा')}</button>
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {edit && <CharterEdit officeId={edit} onDone={() => setEdit(null)} />}
      </div>
      {(claims.data?.claims.length ?? 0) > 0 && (
        <Card title={L('Claims to verify', 'सत्यापन हेतु दावे')}>
          <ErrorBox error={decide.error} />
          <table className="list">
            <tbody>
              {claims.data!.claims.map((c) => (
                <tr key={c.id}>
                  <td>{c.officeName}</td><td>{c.claimant}</td><td>{c.evidence}: {c.evidenceRef}</td><td>{c.status}</td>
                  <td className="actions">{c.status === 'PENDING' && <><button type="button" className="small" onClick={() => void decide.run(c.id, true)}>{L('Verify (L2)', 'सत्यापित (L2)')}</button> <button type="button" className="secondary small" onClick={() => void decide.run(c.id, false)}>{L('Reject', 'अस्वीकार')}</button></>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {caps['registry.services']?.update && <ServiceGuideEdit nodeId={nodeId} />}
    </section>
  );
}

function CharterEdit({ officeId, onDone }: { officeId: string; onDone: () => void }) {
  const { L } = useL();
  const [f, setF] = useState({ timingsEn: '', timingsHi: '', officialEmail: '', cpgramsOrg: '', statePortalUrl: '' });
  const save = useAction(async (e: FormEvent) => {
    e.preventDefault();
    const body = Object.fromEntries(Object.entries(f).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim()]));
    await api('PATCH', `/api/v1/registry/offices/${officeId}/charter`, body);
    onDone();
  });
  return (
    <form className="card narrow" onSubmit={(e) => void save.run(e)}>
      {(['timingsEn', 'timingsHi', 'officialEmail', 'cpgramsOrg', 'statePortalUrl'] as const).map((k) => (
        <Field key={k} label={{ timingsEn: L('Timings (English)', 'समय (अंग्रेज़ी)'), timingsHi: L('Timings (Hindi)', 'समय (हिन्दी)'), officialEmail: L('Official email', 'आधिकारिक ईमेल'), cpgramsOrg: L('CPGRAMS organisation', 'CPGRAMS संगठन'), statePortalUrl: L('State portal (https://…)', 'राज्य पोर्टल (https://…)') }[k]}>
          <input value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
        </Field>
      ))}
      <button type="submit" disabled={save.busy}>{L('Save', 'सहेजें')}</button>
      <ErrorBox error={save.error} />
    </form>
  );
}

function ServiceGuideEdit({ nodeId }: { nodeId: string }) {
  const { L, locale } = useL();
  const svcs = useAsync(() => get<{ services: { id: string; nameEn: string; nameHi: string }[] }>(`/api/v1/registry/services?nodeId=${encodeURIComponent(nodeId)}`), [nodeId]);
  const [f, setF] = useState({ serviceId: '', documentsEn: '', documentsHi: '', feeEn: '', feeHi: '', howToApplyEn: '', howToApplyHi: '', citation: '', radius: '' });
  const [ok, setOk] = useState(false);
  const save = useAction(async (e: FormEvent) => {
    e.preventDefault();
    const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);
    await put(`/api/v1/registry/services/${f.serviceId}/template`, {
      documentsEn: lines(f.documentsEn), documentsHi: lines(f.documentsHi), feeEn: f.feeEn || null, feeHi: f.feeHi || null,
      howToApplyEn: f.howToApplyEn || null, howToApplyHi: f.howToApplyHi || null, citation: f.citation
    });
    await put(`/api/v1/registry/services/${f.serviceId}/geofence`, { radiusM: f.radius ? Number(f.radius) : null });
    setOk(true);
  });
  return (
    <Card title={L('Service guide and closure geofence', 'सेवा मार्गदर्शिका और समापन जियोफ़ेंस')}>
      <form onSubmit={(e) => void save.run(e)}>
        <Field label={L('Service', 'सेवा')}>
          <select required value={f.serviceId} onChange={(e) => { setF({ ...f, serviceId: e.target.value }); setOk(false); }}>
            <option value="">—</option>
            {svcs.data?.services.map((s) => <option key={s.id} value={s.id}>{locale === 'hi' ? s.nameHi : s.nameEn}</option>)}
          </select>
        </Field>
        <div className="row">
          <Field label={L('Documents (one per line, English)', 'दस्तावेज़ (प्रति पंक्ति, अंग्रेज़ी)')}><textarea rows={3} value={f.documentsEn} onChange={(e) => setF({ ...f, documentsEn: e.target.value })} /></Field>
          <Field label={L('Documents (Hindi)', 'दस्तावेज़ (हिन्दी)')}><textarea rows={3} value={f.documentsHi} onChange={(e) => setF({ ...f, documentsHi: e.target.value })} /></Field>
        </div>
        <div className="row">
          <Field label={L('Fee (English)', 'शुल्क (अंग्रेज़ी)')}><input value={f.feeEn} onChange={(e) => setF({ ...f, feeEn: e.target.value })} /></Field>
          <Field label={L('Fee (Hindi)', 'शुल्क (हिन्दी)')}><input value={f.feeHi} onChange={(e) => setF({ ...f, feeHi: e.target.value })} /></Field>
        </div>
        <div className="row">
          <Field label={L('How to apply (English)', 'आवेदन कैसे (अंग्रेज़ी)')}><textarea rows={2} value={f.howToApplyEn} onChange={(e) => setF({ ...f, howToApplyEn: e.target.value })} /></Field>
          <Field label={L('How to apply (Hindi)', 'आवेदन कैसे (हिन्दी)')}><textarea rows={2} value={f.howToApplyHi} onChange={(e) => setF({ ...f, howToApplyHi: e.target.value })} /></Field>
        </div>
        <div className="row">
          <Field label={L('Source (notification / G.O.)', 'स्रोत (अधिसूचना / शासनादेश)')}><input required minLength={3} value={f.citation} onChange={(e) => setF({ ...f, citation: e.target.value })} /></Field>
          <Field label={L('Closure proof radius (m, blank = none)', 'समापन प्रमाण त्रिज्या (मी, खाली = नहीं)')}><input type="number" min={10} max={50000} value={f.radius} onChange={(e) => setF({ ...f, radius: e.target.value })} /></Field>
        </div>
        <button type="submit" disabled={save.busy}>{L('Save', 'सहेजें')}</button> {ok && <span className="ok">✓</span>}
        <ErrorBox error={save.error ?? svcs.error} />
      </form>
    </Card>
  );
}

// ===========================================================================
// F33 escalation ladder
// ===========================================================================
export function LadderPage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { L, locale } = useL();
  const ladder = useAsync(() => get<{ steps: { level: number; role: string; sourceRule: string; definedAt: string }[] }>(`/api/v1/case/escalation-ladder?nodeId=${encodeURIComponent(nodeId)}`), [nodeId]);
  const mine = useAsync(() => get<{ escalations: { id: string; referenceCode: string; subject: string; level: number; slaDueAt: string; sourceRule: string }[] }>('/api/v1/case/escalations/mine'), []);
  const [rows, setRows] = useState([{ level: 1, role: 'OFFICE_HEAD' }, { level: 2, role: 'DEPARTMENT_HEAD' }, { level: 3, role: 'DISTRICT_MAGISTRATE' }, { level: 4, role: 'STATE_LEADERSHIP' }]);
  const [rule, setRule] = useState('');
  const save = useAction(async (e: FormEvent) => { e.preventDefault(); await put(`/api/v1/case/escalation-ladder/${nodeId}`, { steps: rows.filter((r) => r.role).map((r) => ({ ...r, sourceRule: rule })) }); ladder.reload(); });
  return (
    <section>
      <h2>{L('Escalation ladder', 'वृद्धि सीढ़ी')}</h2>
      <Card title={L('Escalated to me', 'मुझ तक पहुँचे मामले')}>
        <ErrorBox error={mine.error} onRetry={mine.reload} />
        {mine.data?.escalations.length === 0 && <p className="muted">{L('Nothing escalated to you.', 'आप तक कुछ नहीं पहुँचा।')}</p>}
        <table className="list">
          <tbody>{mine.data?.escalations.map((x) => <tr key={x.id}><td className="mono">{x.referenceCode}</td><td>{x.subject}</td><td>L{x.level}</td><td>{dt(x.slaDueAt, locale)}</td></tr>)}</tbody>
        </table>
      </Card>
      <Card title={L('Ladder for this area', 'इस क्षेत्र की सीढ़ी')}>
        <ErrorBox error={ladder.error} />
        <ul className="plain">{ladder.data?.steps.map((s) => <li key={s.level}>L{s.level} → {s.role} <span className="muted small">({s.sourceRule}; {s.definedAt})</span></li>)}</ul>
        {caps['case.escalation_ladder']?.create && (
          <form onSubmit={(e) => void save.run(e)}>
            <div className="row">
              {rows.map((r, i) => (
                <Field key={r.level} label={`L${r.level}`}>
                  <select value={r.role} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, role: e.target.value } : x)))}>
                    <option value="">—</option>
                    {['OFFICER', 'OFFICE_HEAD', 'DEPARTMENT_HEAD', 'DISTRICT_MAGISTRATE', 'AUTHORITY_CEO', 'STATE_LEADERSHIP', 'NATIONAL_LEADERSHIP'].map((x) => <option key={x}>{x}</option>)}
                  </select>
                </Field>
              ))}
            </div>
            <Field label={L('State rule cited', 'राज्य नियम')}><input required minLength={3} value={rule} onChange={(e) => setRule(e.target.value)} /></Field>
            <button type="submit" disabled={save.busy}>{L('Set ladder', 'सीढ़ी तय करें')}</button>
            <ErrorBox error={save.error} />
          </form>
        )}
      </Card>
      <PortfolioLadderPanel nodeId={nodeId} />
    </section>
  );
}

// ===========================================================================
// F81 coverage
// ===========================================================================
export function CoveragePage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { L } = useL();
  const cov = useAsync(() => get<{ lgdCode: string | null; loadedAt: string | null; total: number; present: number; missing: { lgdCode: string; level: string; nameEn: string; proposal: { nodeId: string; kind: string; payload: object } | null }[] }>(`/api/v1/platform/coverage?nodeId=${encodeURIComponent(nodeId)}`), [nodeId]);
  const propose = useAction(async (p: { nodeId: string; kind: string; payload: object }) => { await post('/api/v1/change-requests', { ...p, reason: 'LGD coverage: unit missing from the area tree' }); cov.reload(); });
  const d = cov.data;
  return (
    <section>
      <h2>{L('LGD coverage', 'LGD कवरेज')}</h2>
      <ErrorBox error={cov.error ?? propose.error} onRetry={cov.reload} />
      {d && !d.lgdCode && <p className="muted">{L('This area has no LGD code.', 'इस क्षेत्र का LGD कोड नहीं है।')}</p>}
      {d?.lgdCode && (
        <div className="card">
          <p>{L('In the tree', 'वृक्ष में')}: {d.present} / {d.total} · LGD {d.lgdCode}</p>
          <table className="list">
            <tbody>
              {d.missing.map((m) => (
                <tr key={m.lgdCode}>
                  <td className="mono">{m.lgdCode}</td><td>{m.level}</td><td>{m.nameEn}</td>
                  <td className="actions">{m.proposal && caps['platform.change_requests']?.create ? <button type="button" className="small" disabled={propose.busy} onClick={() => void propose.run(m.proposal!)}>{L('Propose adding', 'जोड़ने का प्रस्ताव')}</button> : <span className="muted small">{L('parent first', 'पहले मूल')}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <LgdSyncAndIssuesPanel nodeId={nodeId} />
    </section>
  );
}

// ===========================================================================
// F35 delegations and F73 passkeys (account page)
// ===========================================================================
export function AccountExtras({ myRoles }: { myRoles: { role: string; nodeId: string; actingFor?: string }[] }) {
  const { L, locale } = useL();
  const dl = useAsync(() => get<{ delegations: { id: string; direction: string; fromName: string; toName: string; role: string; nodeId: string; startsAt: string; endsAt: string; reason: string; active: boolean; revokedAt: string | null }[] }>('/api/v1/iam/delegations'), []);
  const pk = useAsync(() => get<{ passkeys: { id: string; name: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null; revokeReason: string | null }[] }>('/api/v1/auth/passkeys'), []);
  const [f, setF] = useState({ toUsername: '', pick: '', startsAt: '', endsAt: '', reason: '' });
  const [pkName, setPkName] = useState('');
  const delegate = useAction(async (e: FormEvent) => {
    e.preventDefault();
    const [role, nodeId] = f.pick.split('@');
    await post('/api/v1/iam/delegations', { toUsername: f.toUsername, role, nodeId, startsAt: new Date(f.startsAt).toISOString(), endsAt: new Date(f.endsAt).toISOString(), reason: f.reason });
    dl.reload();
  });
  const revoke = useAction(async (id: string) => { await post(`/api/v1/iam/delegations/${id}/revoke`); dl.reload(); });
  const addPasskey = useAction(async () => {
    const opts = await post<Parameters<typeof startRegistration>[0]['optionsJSON']>('/api/v1/auth/passkeys/register/options');
    const response = await startRegistration({ optionsJSON: opts });
    await post('/api/v1/auth/passkeys/register/verify', { name: pkName || 'Passkey', response });
    setPkName('');
    pk.reload();
  });
  const removePk = useAction(async (id: string) => { await del(`/api/v1/auth/passkeys/${id}`); pk.reload(); });
  const own = myRoles.filter((r) => !r.actingFor);
  return (
    <>
      <Card title={L('Acting charge (delegation)', 'कार्यभार सौंपना')}>
        <p className="muted small">{L('Hand one of your roles to a colleague while you are away (up to 90 days). Their actions are recorded as acting for you.', 'अनुपस्थिति में अपनी कोई भूमिका सहकर्मी को सौंपें (90 दिन तक)। उनके कार्य आपकी ओर से दर्ज होते हैं।')}</p>
        <ErrorBox error={dl.error ?? revoke.error} />
        <table className="list">
          <tbody>
            {dl.data?.delegations.map((d) => (
              <tr key={d.id}>
                <td>{d.direction === 'GIVEN' ? `→ ${d.toName}` : `← ${d.fromName}`}</td><td>{d.role} @ {d.nodeId}</td>
                <td>{dt(d.startsAt, locale)} – {dt(d.endsAt, locale)}</td><td>{d.active ? <Pill tone="ok">{L('active', 'सक्रिय')}</Pill> : d.revokedAt ? L('ended', 'समाप्त') : ''}</td>
                <td className="actions">{!d.revokedAt && <button type="button" className="secondary small" onClick={() => void revoke.run(d.id)}>{L('End', 'समाप्त')}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <form className="row" onSubmit={(e) => void delegate.run(e)}>
          <Field label={L('Colleague username', 'सहकर्मी उपयोगकर्ता नाम')}><input required value={f.toUsername} onChange={(e) => setF({ ...f, toUsername: e.target.value })} /></Field>
          <Field label={L('Role', 'भूमिका')}>
            <select required value={f.pick} onChange={(e) => setF({ ...f, pick: e.target.value })}>
              <option value="">—</option>
              {own.map((r) => <option key={`${r.role}@${r.nodeId}`} value={`${r.role}@${r.nodeId}`}>{r.role} @ {r.nodeId}</option>)}
            </select>
          </Field>
          <Field label={L('From', 'से')}><input type="datetime-local" required value={f.startsAt} onChange={(e) => setF({ ...f, startsAt: e.target.value })} /></Field>
          <Field label={L('To', 'तक')}><input type="datetime-local" required value={f.endsAt} onChange={(e) => setF({ ...f, endsAt: e.target.value })} /></Field>
          <Field label={L('Reason', 'कारण')}><input required minLength={5} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
          <button type="submit" disabled={delegate.busy}>{L('Delegate', 'सौंपें')}</button>
        </form>
        <ErrorBox error={delegate.error} />
      </Card>
      <Card title={L('Passkeys', 'पासकी')}>
        <p className="muted small">{L('Sign in with your fingerprint, face or security key instead of the authenticator code.', 'प्रमाणक कोड के बजाय फ़िंगरप्रिंट, चेहरे या सुरक्षा कुंजी से साइन इन करें।')}</p>
        <ul className="plain">
          {pk.data?.passkeys.map((p) => (
            <li key={p.id}>
              {p.name} <span className="muted small">{dt(p.createdAt, locale)}</span>{' '}
              {p.revokedAt ? <Pill tone="off">{p.revokeReason === 'clone_suspected' ? L('blocked: possible copy', 'अवरुद्ध: संभावित प्रतिलिपि') : L('removed', 'हटाया')}</Pill> : <button type="button" className="secondary small" onClick={() => void removePk.run(p.id)}>{L('Remove', 'हटाएँ')}</button>}
            </li>
          ))}
        </ul>
        <div className="row">
          <input placeholder={L('Name, e.g. office laptop', 'नाम, जैसे कार्यालय लैपटॉप')} value={pkName} onChange={(e) => setPkName(e.target.value)} />
          <button type="button" onClick={() => void addPasskey.run()} disabled={addPasskey.busy}>{L('Add passkey', 'पासकी जोड़ें')}</button>
        </div>
        <ErrorBox error={addPasskey.error ?? removePk.error ?? pk.error} />
      </Card>
    </>
  );
}
