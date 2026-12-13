/**
 * Console screens for Phase 7 (Reach & Civic Governance):
 *
 *   GeoPage         election areas, node overlap resolution & elected representatives (F20)
 *   PartyDeskPage   party units, workers, watermarked area view, contact requests & Rep Desk (F21)
 *   MccPage         signed Election MCC order bundles, dual-control approve/lift & hold queue
 *   GovCouncilPage  Civic Oversight Councils, citizen>=party seats, VRF lot draws, CROSS_GROUP votes & charters
 *   ForumPage       public threads, formal questions, needs, Jan Sunwai hearings, promises & moderation
 *   LearnPage       bilingual role certification courses & server-scored quizzes (F38)
 */
import { useState, type FormEvent, type ReactNode } from 'react';
import { get, patch, post } from '../api';
import { ConfirmButton, ErrorBox, Field, Pill, useAction, useAsync } from '../components';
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

// ===========================================================================
// Constituency & Representatives Overlay
// ===========================================================================
export function GeoPage({ nodeId }: { nodeId: string }) {
  const { L, locale } = useL();
  const resolved = useAsync(
    () =>
      get<{ areas: { id: string; kind: string; code: string; nameEn: string; nameHi: string; matchedNodeId: string; overlapShare: number }[] }>(
        `/api/v1/geo/resolve?nodeId=${encodeURIComponent(nodeId)}`,
        locale
      ),
    [nodeId, locale]
  );
  const allAreas = useAsync(
    () =>
      get<{ areas: { id: string; kind: string; code: string; nameEn: string; nameHi: string; sourceRef: string }[] }>(
        `/api/v1/geo/areas?nodeId=${encodeURIComponent(nodeId)}`,
        locale
      ),
    [nodeId, locale]
  );
  const reps = useAsync(
    () =>
      get<{ representatives: { id: string; areaId: string; nameEn: string; nameHi: string; officeTitle: string; partyCode: string | null; officeAddress: string | null; officePhone: string | null; sourceRef: string }[] }>(
        `/api/v1/geo/representatives?nodeId=${encodeURIComponent(nodeId)}`,
        locale
      ),
    [nodeId, locale]
  );

  return (
    <div className="stack">
      <h2>{L('Constituencies & Elected Representatives', 'निर्वाचन क्षेत्र एवं जनप्रतिनिधि')}</h2>
      <ErrorBox error={resolved.error ?? allAreas.error ?? reps.error} />

      <Card title={L('Election Areas Covering Selected Node', 'इस क्षेत्र को समाहित करने वाले निर्वाचन क्षेत्र')}>
        {(resolved.data?.areas ?? []).length === 0 ? (
          <p className="muted">{L('No mapped constituencies cover this node yet.', 'इस क्षेत्र से कोई निर्वाचन क्षेत्र अभी जुड़ा नहीं है।')}</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{L('Kind', 'प्रकार')}</th>
                <th>{L('Code / Name', 'कोड / नाम')}</th>
                <th>{L('Matched Node', 'संबंधित नोड')}</th>
                <th>{L('Overlap Share', 'हिस्सा')}</th>
              </tr>
            </thead>
            <tbody>
              {(resolved.data?.areas ?? []).map((a) => (
                <tr key={`${a.id}:${a.matchedNodeId}`}>
                  <td><Pill tone="info">{a.kind}</Pill></td>
                  <td><span className="mono">{a.code}</span> · {locale === 'hi' ? a.nameHi : a.nameEn}</td>
                  <td>{a.matchedNodeId}</td>
                  <td>{Math.round(a.overlapShare * 100)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <Card title={L('All Electoral Areas in Jurisdiction Subtree', 'अधिकार क्षेत्र के समस्त निर्वाचन क्षेत्र')}>
        {(allAreas.data?.areas ?? []).length === 0 ? (
          <p className="muted">{L('No electoral areas found.', 'कोई निर्वाचन क्षेत्र नहीं मिला।')}</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{L('Kind', 'प्रकार')}</th>
                <th>{L('Code', 'कोड')}</th>
                <th>{L('Name', 'नाम')}</th>
                <th>{L('Source', 'स्रोत')}</th>
              </tr>
            </thead>
            <tbody>
              {(allAreas.data?.areas ?? []).map((a) => (
                <tr key={a.id}>
                  <td><Pill tone="info">{a.kind}</Pill></td>
                  <td className="mono">{a.code}</td>
                  <td>{locale === 'hi' ? a.nameHi : a.nameEn}</td>
                  <td className="small muted">{a.sourceRef}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <Card title={L('Elected Representatives Directory', 'जनप्रतिनिधि निर्देशिका')}>
        {(reps.data?.representatives ?? []).length === 0 ? (
          <p className="muted">{L('No elected representatives registered in this subtree.', 'इस उप-क्षेत्र में कोई जनप्रतिनिधि दर्ज नहीं है।')}</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{L('Office', 'पद')}</th>
                <th>{L('Representative', 'जनप्रतिनिधि')}</th>
                <th>{L('Party', 'दल')}</th>
                <th>{L('Contact', 'संपर्क')}</th>
                <th>{L('Source', 'स्रोत')}</th>
              </tr>
            </thead>
            <tbody>
              {(reps.data?.representatives ?? []).map((r) => (
                <tr key={r.id}>
                  <td>{r.officeTitle} <span className="muted small">({r.areaId})</span></td>
                  <td>{locale === 'hi' ? r.nameHi : r.nameEn}</td>
                  <td>{r.partyCode ?? 'IND'}</td>
                  <td className="small">{r.officeAddress ?? '—'} {r.officePhone ? `· ${r.officePhone}` : ''}</td>
                  <td className="small muted">{r.sourceRef}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}

// ===========================================================================
// Party Realm & Representative Escalation Desk
// ===========================================================================
export function PartyDeskPage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { L, locale } = useL();
  const canUnits = Boolean(caps['party.units']?.view);
  const canView = Boolean(caps['party.area_view']?.view);
  const canCreate = Boolean(caps['party.area_view']?.create);
  const canEscView = Boolean(caps['party.escalations']?.view);
  const canEscCreate = Boolean(caps['party.escalations']?.create);

  const areaView = useAsync(
    () =>
      canView
        ? get<{
            watermark: { viewerId: string; issuedAt: string } | null;
            issues: { id: string; referenceCode: string; nodeId: string; subject: string; summary: string; status: string; escalationLevel: number; createdAt: string }[];
          }>(`/api/v1/party/area-view?nodeId=${encodeURIComponent(nodeId)}`, locale)
        : Promise.resolve({ watermark: null, issues: [] }),
    [nodeId, locale, canView]
  );
  const units = useAsync(
    () => (canUnits ? get<{ units: { id: string; partyCode: string; nameEn: string; nameHi: string; status: string }[] }>(`/api/v1/party/units?nodeId=${encodeURIComponent(nodeId)}`, locale) : Promise.resolve({ units: [] })),
    [nodeId, locale, canUnits]
  );
  const escalations = useAsync(
    () => (canEscView ? get<{ escalations: { id: string; grievanceId: string; referenceCode: string; subject: string; areaId: string; actionKind: string; note: string; createdAt: string }[] }>(`/api/v1/party/escalations?nodeId=${encodeURIComponent(nodeId)}`, locale) : Promise.resolve({ escalations: [] })),
    [nodeId, locale, canEscView]
  );

  const [reqGrievId, setReqGrievId] = useState('');
  const [reqPurpose, setReqPurpose] = useState('');
  const [escAreaId, setEscAreaId] = useState('');
  const [escGrievId, setEscGrievId] = useState('');
  const [escNote, setEscNote] = useState('');

  // Party Cadre & Assisted Agent Directory state
  const [wUnitId, setWUnitId] = useState('');
  const [wName, setWName] = useState('');
  const [wDesig, setWDesig] = useState('BOOTH_AGENT');
  const [wRoleKind, setWRoleKind] = useState('CADRE_WORKER');
  const [wElected, setWElected] = useState<'NOMINATED' | 'ELECTED'>('NOMINATED');
  const [wTenureEnd, setWTenureEnd] = useState('2028-12-31');
  const [wPhone, setWPhone] = useState('');
  const [wEmail, setWEmail] = useState('');

  const workers = useAsync(
    () =>
      canUnits
        ? get<{ workers: Array<{ id: string; unitId: string; fullName: string; designationCode: string; roleKind: string; electedOrNominated: string; tenureEnd: string | null; status: string; phone?: string | null; email?: string | null }> }>(
            `/api/v1/party/workers?nodeId=${encodeURIComponent(nodeId)}`,
            locale
          )
        : Promise.resolve({ workers: [] }),
    [nodeId, locale, canUnits]
  );

  const addWorker = useAction(async (e: FormEvent) => {
    e.preventDefault();
    const unitId = wUnitId || units.data?.units[0]?.id || '';
    if (!unitId) return;
    await post('/api/v1/party/workers', {
      nodeId,
      unitId,
      fullName: wName.trim(),
      designationCode: wDesig.trim().toUpperCase(),
      roleKind: wRoleKind,
      electedOrNominated: wElected,
      ...(wTenureEnd ? { tenureEnd: wTenureEnd } : {}),
      ...(wPhone.trim() ? { phone: wPhone.trim() } : {}),
      ...(wEmail.trim() ? { email: wEmail.trim() } : {})
    });
    setWName('');
    setWPhone('');
    setWEmail('');
    workers.reload();
  });

  const archiveWorker = useAction(async (id: string, nextStatus: 'ACTIVE' | 'ARCHIVED') => {
    await patch(`/api/v1/party/workers/${encodeURIComponent(id)}`, { status: nextStatus });
    workers.reload();
  });

  const sendContactReq = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/party/contact-requests', { nodeId, grievanceId: reqGrievId.trim(), purpose: reqPurpose.trim() });
    setReqGrievId('');
    setReqPurpose('');
  });

  const sendEsc = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/party/escalations', { nodeId, areaId: escAreaId.trim(), grievanceId: escGrievId.trim(), actionKind: 'ESCALATE', note: escNote.trim() });
    setEscGrievId('');
    setEscNote('');
    escalations.reload();
  });

  return (
    <div className="stack">
      <h2>{L('Party Cadre, Assisted Agents & Representative Desk', 'दल कार्यकर्ता, सहायक एजेंट एवं जनप्रतिनिधि डेस्क')}</h2>
      {areaView.data?.watermark && (
        <p className="muted small">
          <strong>{L('Watermarked View', 'वॉटरमार्क दृश्य')}:</strong> {areaView.data.watermark.viewerId} · {dt(areaView.data.watermark.issuedAt, locale)} —{' '}
          {L('Equal fields across all parties; personal phone numbers hidden pending citizen opt-in.', 'सभी दलों के लिए समान विवरण; नागरिक सहमति के बिना फोन नंबर छिपाए गए हैं।')}
        </p>
      )}
      <ErrorBox error={areaView.error ?? units.error ?? workers.error ?? addWorker.error ?? archiveWorker.error ?? escalations.error ?? sendContactReq.error ?? sendEsc.error} />

      {canUnits && (
        <Card title={L('Registered Party Units', 'पंजीकृत दल इकाइयाँ')}>
          {(units.data?.units ?? []).length === 0 ? (
            <p className="muted">{L('No party units registered here.', 'यहाँ कोई दल इकाई पंजीकृत नहीं है।')}</p>
          ) : (
            <ul className="plain">
              {(units.data?.units ?? []).map((u) => (
                <li key={u.id} className="small">
                  <span className="mono">{u.partyCode}</span> · {locale === 'hi' ? u.nameHi : u.nameEn} · <Pill tone={u.status === 'ACTIVE' ? 'ok' : 'warn'}>{u.status}</Pill>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {canUnits && (
        <Card title={L('Party Cadre & Assisted Agent Directory', 'दल कार्यकर्ता एवं सहायक एजेंट निर्देशिका')}>
          <div className="row spread mb-xs">
            <span className="small muted">{L('Encrypted phone/email (masked), designation types & tenure tracking.', 'एन्क्रिप्टेड संपर्क, पदनाम एवं कार्यकाल ट्रैकिंग।')}</span>
            <a className="secondary small" href={`/api/v1/party/workers/export?nodeId=${encodeURIComponent(nodeId)}`} download="party-cadre.csv">
              {L('Export CSV', 'CSV निर्यात')}
            </a>
          </div>
          {(workers.data?.workers ?? []).length > 0 && (
            <table className="table mb-xs">
              <thead>
                <tr>
                  <th>{L('Name', 'नाम')}</th>
                  <th>{L('Designation', 'पद')}</th>
                  <th>{L('Mode', 'प्रकार')}</th>
                  <th>{L('Tenure End', 'कार्यकाल')}</th>
                  <th>{L('Contact (Encrypted)', 'संपर्क')}</th>
                  <th>{L('Status', 'स्थिति')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {(workers.data?.workers ?? []).map((w) => (
                  <tr key={w.id}>
                    <td><strong>{w.fullName}</strong></td>
                    <td className="mono">{w.designationCode}</td>
                    <td>{w.electedOrNominated}</td>
                    <td className="small">{w.tenureEnd ?? '—'}</td>
                    <td className="small muted">{w.phone ?? '—'} {w.email ? `· ${w.email}` : ''}</td>
                    <td><Pill tone={w.status === 'ACTIVE' ? 'ok' : 'off'}>{w.status}</Pill></td>
                    <td>
                      <button type="button" className="secondary small" disabled={archiveWorker.busy} onClick={() => void archiveWorker.run(w.id, w.status === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE')}>
                        {w.status === 'ACTIVE' ? L('Archive', 'अभिलेखित') : L('Restore', 'पुनर्स्थापित')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <form className="row wrap" onSubmit={(e) => void addWorker.run(e)}>
            <Field label={L('Party Unit', 'दल इकाई')}>
              <select value={wUnitId} onChange={(e) => setWUnitId(e.target.value)}>
                {(units.data?.units ?? []).map((u) => (
                  <option key={u.id} value={u.id}>{u.partyCode} · {locale === 'hi' ? u.nameHi : u.nameEn}</option>
                ))}
              </select>
            </Field>
            <Field label={L('Full Name', 'पूरा नाम')}><input value={wName} onChange={(e) => setWName(e.target.value)} required /></Field>
            <Field label={L('Designation', 'पदनाम')}><input value={wDesig} onChange={(e) => setWDesig(e.target.value)} required /></Field>
            <Field label={L('Role Type', 'भूमिका प्रकार')}>
              <select value={wRoleKind} onChange={(e) => setWRoleKind(e.target.value)}>
                <option value="CADRE_WORKER">CADRE_WORKER</option>
                <option value="ASSISTED_AGENT">ASSISTED_AGENT</option>
                <option value="REP_SECRETARY">REP_SECRETARY</option>
              </select>
            </Field>
            <Field label={L('Selection', 'चयन')}>
              <select value={wElected} onChange={(e) => setWElected(e.target.value as 'NOMINATED' | 'ELECTED')}>
                <option value="NOMINATED">NOMINATED</option>
                <option value="ELECTED">ELECTED</option>
              </select>
            </Field>
            <Field label={L('Tenure End', 'अवधि समाप्ति')}><input type="date" value={wTenureEnd} onChange={(e) => setWTenureEnd(e.target.value)} /></Field>
            <Field label={L('Phone', 'फोन')}><input value={wPhone} onChange={(e) => setWPhone(e.target.value)} placeholder="+91..." /></Field>
            <Field label={L('Email', 'ईमेल')}><input value={wEmail} onChange={(e) => setWEmail(e.target.value)} placeholder="worker@party.in" /></Field>
            <button type="submit" disabled={addWorker.busy}>{L('Register Cadre', 'कार्यकर्ता जोड़ें')}</button>
          </form>
        </Card>
      )}

      {canView && (
        <Card title={L('Scrubbed Area Issues', 'क्षेत्र की गोपनीयता-संरक्षित समस्याएँ')}>
          {(areaView.data?.issues ?? []).length === 0 ? (
            <p className="muted">{L('No issues in this area.', 'इस क्षेत्र में कोई शिकायत नहीं है।')}</p>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>{L('Ref', 'कोड')}</th>
                  <th>{L('Area', 'क्षेत्र')}</th>
                  <th>{L('Summary', 'सारांश')}</th>
                  <th>{L('Status', 'स्थिति')}</th>
                  <th>{L('Level', 'स्तर')}</th>
                </tr>
              </thead>
              <tbody>
                {(areaView.data?.issues ?? []).slice(0, 50).map((g) => (
                  <tr key={g.id}>
                    <td className="mono small">
                      {g.referenceCode}{' '}
                      <button type="button" className="link small" onClick={() => setReqGrievId(g.id)}>[contact]</button>{' '}
                      <button type="button" className="link small" onClick={() => setEscGrievId(g.id)}>[escalate]</button>
                    </td>
                    <td>{g.nodeId}</td>
                    <td><strong>{g.subject}</strong><div className="small muted">{g.summary}</div></td>
                    <td><Pill tone="info">{g.status}</Pill></td>
                    <td>L{g.escalationLevel}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {(canCreate || canEscCreate) && (
            <div className="row wrap mt-sm">
              {canCreate && (
                <form className="row wrap" onSubmit={(e) => void sendContactReq.run(e)}>
                  <Field label={L('Contact Grievance UUID', 'संपर्क शिकायत UUID')}>
                    <input value={reqGrievId} onChange={(e) => setReqGrievId(e.target.value)} required />
                  </Field>
                  <Field label={L('Opt-in contact purpose', 'संपर्क का उद्देश्य')}>
                    <input value={reqPurpose} onChange={(e) => setReqPurpose(e.target.value)} required />
                  </Field>
                  <button type="submit" disabled={sendContactReq.busy}>{L('Request citizen contact', 'संपर्क सहमति माँगें')}</button>
                </form>
              )}
              {canEscCreate && (
                <form className="row wrap" onSubmit={(e) => void sendEsc.run(e)}>
                  <Field label={L('Escalation Grievance UUID', 'एस्केलेशन शिकायत UUID')}>
                    <input value={escGrievId} onChange={(e) => setEscGrievId(e.target.value)} required />
                  </Field>
                  <Field label={L('Election Area ID', 'निर्वाचन क्षेत्र ID')}>
                    <input value={escAreaId} onChange={(e) => setEscAreaId(e.target.value)} required />
                  </Field>
                  <Field label={L('Rep escalation note', 'जनप्रतिनिधि टिप्पणी')}>
                    <input value={escNote} onChange={(e) => setEscNote(e.target.value)} required />
                  </Field>
                  <button type="submit" disabled={sendEsc.busy}>{L('Escalate case', 'मामला ऊपर भेजें')}</button>
                </form>
              )}
            </div>
          )}
        </Card>
      )}

      {canEscView && (
        <Card title={L('Representative Escalation Log', 'जनप्रतिनिधि उच्च-स्तरीय अभिलेख')}>
          {(escalations.data?.escalations ?? []).length === 0 ? (
            <p className="muted">{L('No representative actions recorded yet.', 'अभी कोई जनप्रतिनिधि कार्रवाई दर्ज नहीं है।')}</p>
          ) : (
            <ul className="plain">
              {(escalations.data?.escalations ?? []).map((e) => (
                <li key={e.id} className="small">
                  <span className="mono">{e.referenceCode}</span> ({e.areaId}) · <Pill tone="warn">{e.actionKind}</Pill> · {e.note} · {dt(e.createdAt, locale)}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </div>
  );
}

// ===========================================================================
// Election Model Code of Conduct (MCC) Overlay
// ===========================================================================
export function MccPage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { L, locale } = useL();
  const canMccView = Boolean(caps['mcc.orders']?.view);
  const canHeldView = Boolean(caps['mcc.held_items']?.view);
  const canApprove = Boolean(caps['mcc.orders']?.approve);
  const canLift = Boolean(caps['mcc.orders']?.special);
  const canRelease = Boolean(caps['mcc.held_items']?.approve);

  const bundles = useAsync(
    () =>
      canMccView
        ? get<{ bundles: { id: string; bundleSeq: number; nodeId: string; orderRef: string; validFrom: string; validTo: string; state: string }[] }>(
            `/api/v1/mcc/bundles?nodeId=${encodeURIComponent(nodeId)}`,
            locale
          )
        : Promise.resolve({ bundles: [] }),
    [nodeId, locale, canMccView]
  );
  const held = useAsync(
    () =>
      canHeldView
        ? get<{ heldItems: { id: string; featureCode: string; nodeId: string; payloadRef: string; state: string; createdAt: string }[] }>(
            `/api/v1/mcc/held-items?nodeId=${encodeURIComponent(nodeId)}`,
            locale
          )
        : Promise.resolve({ heldItems: [] }),
    [nodeId, locale, canHeldView]
  );

  const approve = useAction(async (id: string) => { await post(`/api/v1/mcc/bundles/${id}/approve`, {}); bundles.reload(); });
  const lift = useAction(async (id: string) => { await post(`/api/v1/mcc/bundles/${id}/lift`, {}); bundles.reload(); });
  const release = useAction(async (id: string) => { await post(`/api/v1/mcc/held-items/${id}/release`, {}); held.reload(); });

  return (
    <div className="stack">
      <h2>{L('Election Code of Conduct (MCC) Enforcement', 'आदर्श आचार संहिता (MCC) प्रवर्तन')}</h2>
      <ErrorBox error={bundles.error ?? held.error ?? approve.error ?? lift.error ?? release.error} />

      <Card title={L('Signed Election Order Bundles', 'हस्ताक्षरित निर्वाचन आदेश बंडल')}>
        {(bundles.data?.bundles ?? []).length === 0 ? (
          <p className="muted">{L('No MCC bundles staged or active.', 'कोई आचार संहिता बंडल सक्रिय या प्रतीक्षित नहीं है।')}</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>#</th>
                <th>{L('Order Ref', 'आदेश संख्या')}</th>
                <th>{L('Node', 'क्षेत्र')}</th>
                <th>{L('Window', 'अवधि')}</th>
                <th>{L('Status', 'स्थिति')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(bundles.data?.bundles ?? []).map((b) => (
                <tr key={b.id}>
                  <td>{b.bundleSeq}</td>
                  <td className="mono">{b.orderRef}</td>
                  <td>{b.nodeId}</td>
                  <td className="small">{dt(b.validFrom, locale)} → {dt(b.validTo, locale)}</td>
                  <td><Pill tone={b.state === 'ACTIVE' ? 'warn' : b.state === 'LIFTED' ? 'ok' : 'info'}>{b.state}</Pill></td>
                  <td className="row">
                    {b.state === 'STAGED' && canApprove && (
                      <ConfirmButton label={L('Activate', 'सक्रिय करें')} confirmLabel={L('Confirm activation', 'पुष्टि करें')} busy={approve.busy} className="small" onConfirm={() => void approve.run(b.id)} />
                    )}
                    {b.state === 'ACTIVE' && canLift && (
                      <ConfirmButton label={L('Lift order', 'आदेश समाप्त करें')} confirmLabel={L('Confirm lift', 'पुष्टि करें')} busy={lift.busy} className="secondary small" onConfirm={() => void lift.run(b.id)} />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <Card title={L('MCC Hold Queue', 'आचार संहिता रोक कतार')}>
        {(held.data?.heldItems ?? []).length === 0 ? (
          <p className="muted">{L('No items currently held under MCC orders.', 'अभी कोई सामग्री रोकी नहीं गई है।')}</p>
        ) : (
          <ul className="plain">
            {(held.data?.heldItems ?? []).map((h) => (
              <li key={h.id} className="row small">
                <span className="mono">{h.featureCode}</span> · {h.payloadRef} · <Pill tone={h.state === 'HELD' ? 'warn' : 'ok'}>{h.state}</Pill>
                {h.state === 'HELD' && canRelease && (
                  <button type="button" className="secondary small" disabled={release.busy} onClick={() => void release.run(h.id)}>
                    {L('Release', 'मुक्त करें')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

// ===========================================================================
// Civic Oversight Councils (VRF lot draws, Meetings, Quorum, Decisions & Governance Registry)
// ===========================================================================
export function GovCouncilPage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { L, locale } = useL();
  const canCreate = Boolean(caps['gov.councils']?.create);
  const canUpdate = Boolean(caps['gov.councils']?.update);
  const [selectedId, setSelectedId] = useState<string>('');
  const [level, setLevel] = useState<'DISTRICT' | 'STATE' | 'NATIONAL' | 'WARD_COMMITTEE'>('DISTRICT');

  const [mTitle, setMTitle] = useState('');
  const [mPlace, setMPlace] = useState('District Collectorate Hall');
  const [mStart, setMStart] = useState('');
  const [selectedMeetingId, setSelectedMeetingId] = useState('');
  const [voteDecisionId, setVoteDecisionId] = useState('');
  // A correction records one named member's revised vote, not a tally delta.
  const [voteMemberId, setVoteMemberId] = useState('');
  const [voteNewVote, setVoteNewVote] = useState<'APPROVE' | 'REJECT' | 'ABSTAIN'>('APPROVE');
  const [voteReason, setVoteReason] = useState('');
  const [actDecisionId, setActDecisionId] = useState('');
  const [actText, setActText] = useState('');
  const [actOwner, setActOwner] = useState('');

  // Central Governance Registry
  const [regCode, setRegCode] = useState('');
  // Must be one of gov.registry's item kinds; the server rejects anything else.
  const [regKind, setRegKind] = useState('POLICY');
  const [regTitleEn, setRegTitleEn] = useState('');
  const [regTitleHi, setRegTitleHi] = useState('');
  const [regSummary, setRegSummary] = useState('');

  const list = useAsync(
    () => get<{ councils: { id: string; level: string; nodeId: string; status: string; interim: boolean }[] }>(`/api/v1/gov/councils?nodeId=${encodeURIComponent(nodeId)}`, locale),
    [nodeId, locale]
  );

  const activeId = selectedId || list.data?.councils[0]?.id || '';
  const detail = useAsync(
    () =>
      activeId
        ? get<{
            council: { id: string; level: string; nodeId: string; status: string };
            seats: { id: string; seatGroup: string; partyCode: string | null; termMonths: number }[];
            members: { id: string; personKind: string; selectedBy: string; drawSeed: string | null; poolHashHex: string | null; termEnd: string; status?: string }[];
            conflicts: { id: string; kind: string; description: string }[];
            decisions: { id: string; subjectKind: string; subjectRef: string; summary: string; outcome: string; changeRequestId: string | null }[];
          }>(`/api/v1/public/gov/councils/${activeId}`, locale)
        : Promise.resolve(null),
    [activeId, locale]
  );

  const ops = useAsync(
    () =>
      activeId
        ? get<{
            meetings: Array<{ id: string; title: string; place: string; scheduledAt: string; status: string; quorumMet: boolean; presentCount: number; totalCount: number }>;
            actions: Array<{ id: string; decisionId: string; actionText: string; ownerLabel: string; status: string; dueDate: string | null }>;
            voteCorrections: Array<{ id: string; decisionId: string; seatGroup: string; correctedDelta: number; reason: string; createdAt: string }>;
          }>(`/api/v1/gov/councils/${encodeURIComponent(activeId)}/operations`, locale)
        : Promise.resolve({ meetings: [], actions: [], voteCorrections: [] }),
    [activeId, locale]
  );

  const registry = useAsync(
    () => get<{ items: Array<{ id: string; itemCode: string; category: string; titleEn: string; titleHi: string; version: number; status: string }> }>(`/api/v1/gov/registry?nodeId=${encodeURIComponent(nodeId)}`, locale),
    [nodeId, locale]
  );

  const createCouncil = useAction(async (e: FormEvent) => {
    e.preventDefault();
    const res = await post<{ id: string }>('/api/v1/gov/councils', { nodeId, level });
    setSelectedId(res.id);
    list.reload();
  });

  const scheduleMeeting = useAction(async (e: FormEvent) => {
    e.preventDefault();
    if (!activeId) return;
    // gov.meetings records an agenda and the time it is held; there is no
    // separate place column, so the place is folded into the agenda text.
    const place = mPlace.trim();
    await post(`/api/v1/gov/councils/${encodeURIComponent(activeId)}/meetings`, {
      heldAt: new Date(mStart).toISOString(),
      agenda: place ? `${mTitle.trim()} · ${place}` : mTitle.trim()
    });
    setMTitle('');
    ops.reload();
  });

  const markAllPresent = useAction(async (meetingId: string) => {
    const members = detail.data?.members ?? [];
    await post(`/api/v1/gov/meetings/${encodeURIComponent(meetingId)}/attendance`, {
      attendance: members.map((m) => ({ memberId: m.id, present: true }))
    });
    ops.reload();
  });

  const decideCouncilOutcome = useAction(async (decisionId: string, outcome: 'PASSED' | 'REJECTED') => {
    await patch(`/api/v1/gov/decisions/${encodeURIComponent(decisionId)}`, { outcome, ...(selectedMeetingId ? { meetingId: selectedMeetingId } : {}) });
    detail.reload();
  });

  const submitVoteCorrection = useAction(async (e: FormEvent) => {
    e.preventDefault();
    if (!voteDecisionId || !voteMemberId) return;
    await post(`/api/v1/gov/decisions/${encodeURIComponent(voteDecisionId)}/votes/correct`, {
      memberId: voteMemberId, newVote: voteNewVote, reason: voteReason.trim()
    });
    setVoteReason('');
    ops.reload();
  });

  const addActionItem = useAction(async (e: FormEvent) => {
    e.preventDefault();
    if (!actDecisionId) return;
    await post(`/api/v1/gov/decisions/${encodeURIComponent(actDecisionId)}/actions`, {
      title: actText.trim(),
      ...(actOwner.trim() ? { assignedOfficerName: actOwner.trim() } : {})
    });
    setActText('');
    setActOwner('');
    ops.reload();
  });

  const toggleActionStatus = useAction(async (id: string, status: string) => {
    await patch(`/api/v1/gov/actions/${encodeURIComponent(id)}`, { status });
    ops.reload();
  });

  const addRegItem = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/gov/registry', {
      nodeId,
      itemKind: regKind,
      code: regCode.trim().toUpperCase(),
      titleEn: regTitleEn.trim(),
      titleHi: regTitleHi.trim(),
      summary: regSummary.trim()
    });
    setRegCode('');
    setRegTitleEn('');
    setRegTitleHi('');
    setRegSummary('');
    registry.reload();
  });

  return (
    <div className="stack">
      <h2>{L('Civic Oversight Councils & Governance Registry', 'नागरिक निगरानी परिषद एवं शासन पंजी')}</h2>
      <ErrorBox error={list.error ?? detail.error ?? ops.error ?? registry.error ?? createCouncil.error ?? scheduleMeeting.error ?? markAllPresent.error ?? decideCouncilOutcome.error ?? submitVoteCorrection.error ?? addActionItem.error ?? addRegItem.error} />

      <Card title={L('Councils in Area', 'क्षेत्र की परिषदें')}>
        <div className="row wrap mb-xs">
          {(list.data?.councils ?? []).map((c) => (
            <button key={c.id} type="button" className={c.id === activeId ? 'small' : 'secondary small'} onClick={() => setSelectedId(c.id)}>
              {c.level} · {c.nodeId} ({c.status})
            </button>
          ))}
        </div>
        {canCreate && (
          <form className="row wrap" onSubmit={(e) => void createCouncil.run(e)}>
            <Field label={L('Level', 'स्तर')}>
              <select value={level} onChange={(e) => setLevel(e.target.value as typeof level)}>
                <option value="DISTRICT">DISTRICT</option>
                <option value="WARD_COMMITTEE">WARD_COMMITTEE</option>
                <option value="STATE">STATE</option>
                <option value="NATIONAL">NATIONAL</option>
              </select>
            </Field>
            <button type="submit" disabled={createCouncil.busy}>{L('Create Oversight Council', 'निगरानी परिषद बनाएँ')}</button>
          </form>
        )}
      </Card>

      {detail.data && (
        <div className="grid-2">
          <Card title={`${detail.data.council.level} · ${detail.data.council.nodeId} Members & Quorum`}>
            <p className="small">
              {L('Seats', 'सीटें')}: {detail.data.seats.length} · {L('Members', 'सदस्य')}: {detail.data.members.length} · {L('Conflicts', 'हित-टकराव')}: {detail.data.conflicts.length}
            </p>
            <ul className="plain">
              {detail.data.members.map((m) => (
                <li key={m.id} className="small">
                  <Pill tone="info">{m.personKind}</Pill> · {m.selectedBy} · {m.termEnd}
                  {m.drawSeed && <span className="mono muted"> · draw:{m.drawSeed.slice(0, 10)}…</span>}
                </li>
              ))}
            </ul>
            <h4>{L('Council Meetings & Attendance Quorum', 'बैठकें एवं उपस्थिति कोरम')}</h4>
            <ul className="plain mb-xs">
              {(ops.data?.meetings ?? []).map((mt) => (
                <li key={mt.id} className="row small">
                  <button type="button" className={selectedMeetingId === mt.id ? 'link active' : 'link'} onClick={() => setSelectedMeetingId(mt.id)}>
                    {mt.title}
                  </button>
                  <span>· {dt(mt.scheduledAt, locale)} · {mt.presentCount}/{mt.totalCount}</span>
                  <Pill tone={mt.quorumMet ? 'ok' : 'warn'}>{mt.quorumMet ? 'QUORUM MET' : 'NO QUORUM'}</Pill>
                  {canUpdate && (
                    <button type="button" className="secondary small" disabled={markAllPresent.busy} onClick={() => void markAllPresent.run(mt.id)}>
                      {L('Verify Full Quorum', 'पूर्ण उपस्थिति दर्ज करें')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {canUpdate && (
              <form className="row wrap" onSubmit={(e) => void scheduleMeeting.run(e)}>
                <Field label={L('Meeting Title', 'बैठक विषय')}><input value={mTitle} onChange={(e) => setMTitle(e.target.value)} required /></Field>
                <Field label={L('Venue', 'स्थान')}><input value={mPlace} onChange={(e) => setMPlace(e.target.value)} required /></Field>
                <Field label={L('Date/Time', 'दिनांक व समय')}><input type="datetime-local" value={mStart} onChange={(e) => setMStart(e.target.value)} required /></Field>
                <button type="submit" disabled={scheduleMeeting.busy}>{L('Schedule Meeting', 'बैठक तय करें')}</button>
              </form>
            )}
          </Card>

          <Card title={L('Decisions, Vote Corrections & Action Tracker', 'निर्णय, मत संशोधन एवं कार्य ट्रैकर')}>
            <ul className="plain mb-xs">
              {detail.data.decisions.map((d) => (
                <li key={d.id} className="small row spread">
                  <span>
                    <strong>{d.subjectKind}</strong> ({d.subjectRef}): {d.summary} · <Pill tone={d.outcome === 'PASSED' ? 'ok' : 'info'}>{d.outcome}</Pill>
                  </span>
                  {canUpdate && (
                    <span className="row">
                      <button type="button" className="small" onClick={() => void decideCouncilOutcome.run(d.id, 'PASSED')}>Pass (Quorum Check)</button>
                      <button type="button" className="secondary small" onClick={() => { setVoteDecisionId(d.id); setActDecisionId(d.id); }}>Select</button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
            {canUpdate && detail.data.decisions.length > 0 && (
              <>
                <h4>{L('Immutable Vote Correction Log', 'अपरिवर्तनीय मत सुधार लॉग')}</h4>
                <form className="row wrap mb-xs" onSubmit={(e) => void submitVoteCorrection.run(e)}>
                  <select value={voteDecisionId} onChange={(e) => setVoteDecisionId(e.target.value)}>
                    <option value="">Select Decision</option>
                    {detail.data.decisions.map((d) => <option key={d.id} value={d.id}>{d.subjectRef}</option>)}
                  </select>
                  <select value={voteMemberId} onChange={(e) => setVoteMemberId(e.target.value)} required>
                    <option value="">{L('Select Member', 'सदस्य चुनें')}</option>
                    {detail.data.members.map((m) => (
                      <option key={m.id} value={m.id}>{m.personKind} · {m.id.slice(0, 8)}</option>
                    ))}
                  </select>
                  <select value={voteNewVote} onChange={(e) => setVoteNewVote(e.target.value as 'APPROVE' | 'REJECT' | 'ABSTAIN')}>
                    <option value="APPROVE">APPROVE</option>
                    <option value="REJECT">REJECT</option>
                    <option value="ABSTAIN">ABSTAIN</option>
                  </select>
                  <input value={voteReason} onChange={(e) => setVoteReason(e.target.value)} placeholder="Audit correction reason" required minLength={5} />
                  <button type="submit" className="small">Log Vote Correction</button>
                </form>
                <h4>{L('Decision Action Tracker', 'निर्णय कार्यान्वयन ट्रैकर')}</h4>
                <form className="row wrap mb-xs" onSubmit={(e) => void addActionItem.run(e)}>
                  <select value={actDecisionId} onChange={(e) => setActDecisionId(e.target.value)}>
                    <option value="">Select Decision</option>
                    {detail.data.decisions.map((d) => <option key={d.id} value={d.id}>{d.subjectRef}</option>)}
                  </select>
                  <input value={actText} onChange={(e) => setActText(e.target.value)} placeholder="Action item deliverable" required />
                  <input value={actOwner} onChange={(e) => setActOwner(e.target.value)} placeholder="Responsible Officer" required />
                  <button type="submit" className="small">Add Action</button>
                </form>
              </>
            )}
            <ul className="plain">
              {(ops.data?.actions ?? []).map((ac) => (
                <li key={ac.id} className="row spread small">
                  <span>{ac.actionText} · <em>{ac.ownerLabel}</em> · <Pill tone={ac.status === 'COMPLETED' ? 'ok' : 'warn'}>{ac.status}</Pill></span>
                  {canUpdate && ac.status !== 'COMPLETED' && (
                    <button type="button" className="secondary small" onClick={() => void toggleActionStatus.run(ac.id, 'COMPLETED')}>Mark Done</button>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}

      <Card title={L('Central Governance Registry (Versioned Policies & Charters)', 'केंद्रीय शासन पंजी (संस्करण-नियंत्रित नीतियाँ)')}>
        {(registry.data?.items ?? []).length > 0 && (
          <table className="table mb-xs">
            <thead>
              <tr><th>{L('Code', 'कोड')}</th><th>{L('Category', 'श्रेणी')}</th><th>{L('Title', 'शीर्षक')}</th><th>{L('Ver', 'संस्करण')}</th><th>{L('Status', 'स्थिति')}</th></tr>
            </thead>
            <tbody>
              {(registry.data?.items ?? []).map((r) => (
                <tr key={r.id}>
                  <td className="mono">{r.itemCode}</td>
                  <td><Pill tone="info">{r.category}</Pill></td>
                  <td>{locale === 'hi' ? r.titleHi : r.titleEn}</td>
                  <td>v{r.version}</td>
                  <td><Pill tone={r.status === 'ACTIVE' ? 'ok' : 'warn'}>{r.status}</Pill></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {canCreate && (
          <form className="row wrap" onSubmit={(e) => void addRegItem.run(e)}>
            <Field label={L('Registry Code', 'पंजी कोड')}><input value={regCode} onChange={(e) => setRegCode(e.target.value)} placeholder="CHARTER-SLA-2026" required /></Field>
            <Field label={L('Item Kind', 'मद प्रकार')}>
              <select value={regKind} onChange={(e) => setRegKind(e.target.value)}>
                {['POLICY', 'RULE', 'REGULATION', 'ORDER', 'CIRCULAR', 'NOTIFICATION', 'SCHEME', 'DECISION'].map((k) => (
                  <option key={k} value={k}>{k}</option>
                ))}
              </select>
            </Field>
            <Field label={L('Title (EN)', 'शीर्षक (EN)')}><input value={regTitleEn} onChange={(e) => setRegTitleEn(e.target.value)} required minLength={3} /></Field>
            <Field label={L('Title (HI)', 'शीर्षक (HI)')}><input value={regTitleHi} onChange={(e) => setRegTitleHi(e.target.value)} required minLength={3} /></Field>
            <Field label={L('Summary', 'सारांश')}><input value={regSummary} onChange={(e) => setRegSummary(e.target.value)} required minLength={5} /></Field>
            <button type="submit" disabled={addRegItem.busy}>{L('Register Policy Item', 'पंजी प्रविष्टि जोड़ें')}</button>
          </form>
        )}
      </Card>
    </div>
  );
}

// ===========================================================================
// Public Forum, Jan Sunwai Hearings, Requests & Moderation
// ===========================================================================
export function ForumPage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { L, locale } = useL();
  const canCreate = Boolean(caps['forum.threads']?.create);
  const canModView = Boolean(caps['forum.moderation']?.view);
  const canModApprove = Boolean(caps['forum.moderation']?.approve);
  const canHearingCreate = Boolean(caps['forum.hearings']?.create);

  const threads = useAsync(
    () => get<{ threads: { id: string; subjectKind: string; title: string; postCount: number; openQuestions: number; createdAt: string }[] }>(`/api/v1/public/threads?nodeId=${encodeURIComponent(nodeId)}`, locale),
    [nodeId, locale]
  );
  const hearings = useAsync(
    () => get<{ hearings: { id: string; titleEn: string; titleHi: string; hostTitle?: string; place: string; startsAt: string; status: string }[] }>(`/api/v1/public/hearings?nodeId=${encodeURIComponent(nodeId)}`, locale),
    [nodeId, locale]
  );
  const hearingReqs = useAsync(
    () => get<{ requests: { id: string; departmentName: string; titleEn: string; titleHi: string; requestedDate?: string | null; requestedTimeSlot?: string | null; status: string; supporters: number }[] }>(`/api/v1/public/hearings/requests?nodeId=${encodeURIComponent(nodeId)}`, locale),
    [nodeId, locale]
  );
  const modCases = useAsync(
    () =>
      canModView
        ? get<{ cases: { id: string; postId: string; reasonCode: string; decision: string; decidedBy: string | null; appealDecision: string | null }[] }>(
            `/api/v1/forum/moderation/cases?nodeId=${encodeURIComponent(nodeId)}`,
            locale
          )
        : Promise.resolve({ cases: [] }),
    [nodeId, locale, canModView]
  );

  const [title, setTitle] = useState('');
  const [hTitle, setHTitle] = useState('');
  const [hPlace, setHPlace] = useState('');
  const [hStart, setHStart] = useState('');
  const [slotDate, setSlotDate] = useState(() => new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10));
  const [slotTime, setSlotTime] = useState('11:30');

  const addThread = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/forum/threads', { nodeId, subjectKind: 'WARD', subjectId: nodeId, title: title.trim() });
    setTitle('');
    threads.reload();
  });

  const addHearing = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/forum/hearings', {
      nodeId, titleEn: hTitle.trim(), titleHi: hTitle.trim(), hostTitle: 'Magistrate / Ward Officer',
      place: hPlace.trim(), startsAt: new Date(hStart).toISOString()
    });
    setHTitle('');
    setHPlace('');
    hearings.reload();
  });

  const manageRequest = useAction(async (id: string, decision: 'SCHEDULE' | 'RESCHEDULE' | 'DECLINE') => {
    await post(`/api/v1/forum/hearings/requests/${encodeURIComponent(id)}/manage`, {
      decision,
      ...(decision !== 'DECLINE' ? { date: slotDate, timeSlot: slotTime, place: hPlace.trim() || 'Town Hall Jan Sunwai Kendra' } : { note: 'Reschedule requested / insufficient details' })
    });
    hearingReqs.reload();
    hearings.reload();
  });

  const updateHearingStatus = useAction(async (id: string, status: string) => {
    await patch(`/api/v1/forum/hearings/${encodeURIComponent(id)}/status`, { status });
    hearings.reload();
  });

  const decideMod = useAction(async (id: string, decision: 'KEEP' | 'HIDE') => {
    await post(`/api/v1/forum/moderation/cases/${id}/decide`, { decision });
    modCases.reload();
  });

  return (
    <div className="stack">
      <h2>{L('Public Forum, Jan Sunwai & Moderation', 'सार्वजनिक मंच, जन सुनवाई एवं मॉडरेशन')}</h2>
      <ErrorBox error={threads.error ?? hearings.error ?? hearingReqs.error ?? modCases.error ?? addThread.error ?? addHearing.error ?? manageRequest.error ?? decideMod.error} />

      <Card title={L('Ward & Civic Forum Threads', 'वार्ड एवं नागरिक मंच सूत्र')}>
        {canCreate && (
          <form className="row wrap mb-xs" onSubmit={(e) => void addThread.run(e)}>
            <Field label={L('Thread title', 'चर्चा विषय')}>
              <input value={title} onChange={(e) => setTitle(e.target.value)} required />
            </Field>
            <button type="submit" disabled={addThread.busy}>{L('Open thread', 'चर्चा शुरू करें')}</button>
          </form>
        )}
        <ul className="plain">
          {(threads.data?.threads ?? []).map((t) => (
            <li key={t.id} className="small">
              <Pill tone="info">{t.subjectKind}</Pill> <strong>{t.title}</strong> · {t.postCount} {L('posts', 'पोस्ट')} · {t.openQuestions} {L('open Qs', 'लंबित प्रश्न')}
            </li>
          ))}
        </ul>
      </Card>

      <Card title={L('Jan Sunwai Public Hearings & Citizen Slot Management', 'जन सुनवाई बैठकें एवं स्लॉट प्रबंधन')}>
        {canHearingCreate && (
          <form className="row wrap mb-xs" onSubmit={(e) => void addHearing.run(e)}>
            <Field label={L('Title', 'शीर्षक')}>
              <input value={hTitle} onChange={(e) => setHTitle(e.target.value)} required />
            </Field>
            <Field label={L('Venue', 'स्थान')}>
              <input value={hPlace} onChange={(e) => setHPlace(e.target.value)} required />
            </Field>
            <Field label={L('Date/Time', 'दिनांक व समय')}>
              <input type="datetime-local" value={hStart} onChange={(e) => setHStart(e.target.value)} required />
            </Field>
            <button type="submit" disabled={addHearing.busy}>{L('Schedule Jan Sunwai', 'जन सुनवाई तय करें')}</button>
          </form>
        )}
        <ul className="plain mb-xs">
          {(hearings.data?.hearings ?? []).map((h) => (
            <li key={h.id} className="row spread small">
              <span><strong>{locale === 'hi' ? h.titleHi : h.titleEn}</strong> · {h.place} · {dt(h.startsAt, locale)} · <Pill tone="info">{h.status}</Pill></span>
              {canHearingCreate && h.status === 'OPEN' && (
                <button type="button" className="secondary small" onClick={() => void updateHearingStatus.run(h.id, 'COMPLETED')}>Mark Completed</button>
              )}
            </li>
          ))}
        </ul>
        <h4>{L('Incoming Citizen Jan Sunwai Requests', 'नागरिक जन सुनवाई अनुरोध')}</h4>
        {canHearingCreate && (
          <div className="row wrap mb-xs">
            <Field label={L('Approval Date', 'स्वीकृत दिनांक')}><input type="date" value={slotDate} onChange={(e) => setSlotDate(e.target.value)} /></Field>
            <Field label={L('Time Slot', 'समय स्लॉट')}>
              <select value={slotTime} onChange={(e) => setSlotTime(e.target.value)}>
                <option value="10:00">10:00</option>
                <option value="11:30">11:30</option>
                <option value="14:00">14:00</option>
                <option value="16:00">16:00</option>
              </select>
            </Field>
          </div>
        )}
        <ul className="plain">
          {(hearingReqs.data?.requests ?? []).map((r) => (
            <li key={r.id} className="row spread small">
              <span><strong>{locale === 'hi' ? r.titleHi : r.titleEn}</strong> · {r.departmentName} · {r.supporters} supporters · {r.requestedDate ?? 'Flexible'} {r.requestedTimeSlot ?? ''} · <Pill tone="info">{r.status}</Pill></span>
              {canHearingCreate && r.status === 'REQUESTED' && (
                <span className="row">
                  <button type="button" className="small" onClick={() => void manageRequest.run(r.id, 'SCHEDULE')}>Approve Slot</button>
                  <button type="button" className="secondary small" onClick={() => void manageRequest.run(r.id, 'RESCHEDULE')}>Reschedule</button>
                  <button type="button" className="danger small" onClick={() => void manageRequest.run(r.id, 'DECLINE')}>Decline</button>
                </span>
              )}
            </li>
          ))}
        </ul>
      </Card>

      {canModView && (
        <Card title={L('Moderation Cases (Dual-Moderator Appeal Safe)', 'मॉडरेशन कतार')}>
          {(modCases.data?.cases ?? []).map((m) => (
            <div key={m.id} className="row small">
              <span className="mono">{m.reasonCode}</span> · <Pill tone={m.decision === 'PENDING' ? 'warn' : 'info'}>{m.decision}</Pill>
              {m.decision === 'PENDING' && canModApprove && (
                <>
                  <button type="button" className="secondary small" onClick={() => void decideMod.run(m.id, 'KEEP')}>{L('Keep', 'रखें')}</button>
                  <button type="button" className="danger small" onClick={() => void decideMod.run(m.id, 'HIDE')}>{L('Hide', 'छिपाएँ')}</button>
                </>
              )}
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}

// ===========================================================================
// Bilingual Role Training & Certification
// ===========================================================================
export function LearnPage() {
  const { L, locale } = useL();
  const courses = useAsync(
    () =>
      get<{
        courses: {
          id: string; code: string; role: string; titleEn: string; titleHi: string;
          modules: { id: string; headingEn: string; headingHi: string; bodyEn: string; bodyHi: string }[];
          quiz: { qEn: string; qHi: string; choicesEn: string[]; choicesHi: string[] }[];
          passScore: number; completion: { score: number; passed: boolean; completedAt: string } | null;
        }[];
      }>('/api/v1/learn/courses', locale),
    [locale]
  );

  const [answers, setAnswers] = useState<Record<string, number[]>>({});
  const submitQuiz = useAction(async (code: string, count: number) => {
    const picked = answers[code] ?? Array.from({ length: count }, () => 0);
    await post(`/api/v1/learn/courses/${code}/submit`, { answers: picked });
    courses.reload();
  });

  return (
    <div className="stack">
      <h2>{L('Role Training & Certification', 'भूमिका प्रशिक्षण एवं प्रमाणन')}</h2>
      <ErrorBox error={courses.error ?? submitQuiz.error} />
      {(courses.data?.courses ?? []).map((c) => (
        <Card key={c.id} title={`${locale === 'hi' ? c.titleHi : c.titleEn} (${c.role})`}>
          {c.completion && (
            <p>
              <Pill tone={c.completion.passed ? 'ok' : 'warn'}>
                {c.completion.passed ? L('Certified', 'प्रमाणित') : L('Retake needed', 'पुनः प्रयास आवश्यक')} · {c.completion.score}%
              </Pill>
            </p>
          )}
          {c.modules.map((m) => (
            <div key={m.id} className="small">
              <strong>{locale === 'hi' ? m.headingHi : m.headingEn}:</strong> {locale === 'hi' ? m.bodyHi : m.bodyEn}
            </div>
          ))}
          {c.quiz.map((q, qi) => (
            <div key={qi} className="stack small">
              <strong>{locale === 'hi' ? q.qHi : q.qEn}</strong>
              {(locale === 'hi' ? q.choicesHi : q.choicesEn).map((ch, ci) => (
                <label key={ci} className="row">
                  <input
                    type="radio"
                    name={`${c.code}-${qi}`}
                    checked={(answers[c.code]?.[qi] ?? 0) === ci}
                    onChange={() => {
                      const next = [...(answers[c.code] ?? Array.from({ length: c.quiz.length }, () => 0))];
                      next[qi] = ci;
                      setAnswers({ ...answers, [c.code]: next });
                    }}
                  />
                  <span>{ch}</span>
                </label>
              ))}
            </div>
          ))}
          <button type="button" disabled={submitQuiz.busy} onClick={() => void submitQuiz.run(c.code, c.quiz.length)}>
            {L('Submit certification quiz', 'प्रशिक्षण प्रश्नोत्तरी जमा करें')}
          </button>
        </Card>
      ))}
    </div>
  );
}
