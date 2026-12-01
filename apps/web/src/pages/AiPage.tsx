/**
 * AI assistance (console): which model serves which AI feature in this area,
 * a place to try each feature, proposing a change of model (a quorum change
 * request), registered models, and usage counts. No prompt or answer is stored.
 */
import { useState, type FormEvent } from 'react';
import { api, get, post } from '../api';
import { ErrorBox, Field, Pill, useAction, useAsync } from '../components';
import { useT } from '../i18n';
import type { Capabilities } from '../types';

type Feature = { code: string; module: string; name: { en: string; hi: string }; input: 'TEXT' | 'GRIEVANCE' | 'STATS' | 'AUDIO'; modelClasses: string[]; enabled: boolean; provider: { code: string; name: string; modelClass: string; hostedInIndia: boolean } | null; boundAt: string | null };
type Provider = { code: string; name: string; modelClass: string; protocol: string; endpoint: string | null; model: string; hostedInIndia: boolean; keyEnv: string | null; keyPresent: boolean | null; enabled: boolean; hostAllowed: boolean | null };
type Answer = { answer: string; provider: { code: string; name: string }; outcome: string; latencyMs: number; scrubbed: string[] };

export function AiPage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { locale } = useT();
  const L = (en: string, hi: string) => (locale === 'hi' ? hi : en);
  const q = `nodeId=${encodeURIComponent(nodeId)}`;
  const feats = useAsync(() => get<{ features: Feature[] }>(`/api/v1/ai/features?${q}`), [nodeId]);
  const admin = Boolean(caps['ai.admin']?.view);
  const provs = useAsync(() => (admin ? get<{ providers: Provider[]; allowedHosts: string[] }>(`/api/v1/ai/providers?${q}`) : Promise.resolve(null)), [nodeId, admin]);
  const usage = useAsync(() => (admin ? get<{ usage: { feature: string; provider: string; outcome: string; calls: number; avgLatencyMs: number }[] }>(`/api/v1/ai/usage?${q}`) : Promise.resolve(null)), [nodeId, admin]);

  // Try a feature
  const [feature, setFeature] = useState('intake.classify');
  const [text, setText] = useState('');
  const [grievanceId, setGrievanceId] = useState('');
  const [stats, setStats] = useState('Water, 12, 5\nRoads, 30, 2\nStreetlights, 8, 0');
  const [lang, setLang] = useState<'hi' | 'en'>('hi');
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [audio, setAudio] = useState<File | null>(null);
  const f = feats.data?.features.find((x) => x.code === feature);
  const run = useAction(async (e: FormEvent) => {
    e.preventDefault();
    setAnswer(null);
    if (f?.input === 'AUDIO') {
      if (!audio) return;
      setAnswer(await api<Answer>('POST', `/api/v1/ai/transcribe?${q}`, audio, undefined, { 'content-type': audio.type || 'audio/webm' }));
      return;
    }
    const body: Record<string, unknown> = { feature, nodeId };
    if (f?.input === 'GRIEVANCE') body.grievanceId = grievanceId.trim();
    else if (f?.input === 'STATS') body.stats = stats.split('\n').map((l) => l.split(',').map((s) => s.trim())).filter((r) => r[0]).map(([label, open, overdue]) => ({ label: label!, open: Number(open) || 0, overdue: Number(overdue) || 0 }));
    else { body.text = text; if (feature === 'citizen.translate') body.targetLang = lang; }
    setAnswer(await post<Answer>('/api/v1/ai/invoke', body));
  });

  // Propose a binding (quorum)
  const [bFeature, setBFeature] = useState('case.summarise');
  const [bProvider, setBProvider] = useState('local_rules');
  const [bFallback, setBFallback] = useState('');
  const [reason, setReason] = useState('');
  const [proposed, setProposed] = useState<string | null>(null);
  const propose = useAction(async (e: FormEvent) => {
    e.preventDefault();
    const r = await post<{ id: string }>('/api/v1/change-requests', {
      nodeId, kind: 'AI_BINDING_SET', reason,
      payload: { feature: bFeature, providerCode: bProvider || null, ...(bFallback ? { fallbackCode: bFallback } : {}) }
    });
    setProposed(r.id);
  });

  return (
    <section>
      <h2>{L('AI assistance', 'एआई सहायता')}</h2>
      <p className="muted">{L('Each AI feature uses the model chosen for this area by a quorum change request. Names, phone numbers, Aadhaar, PAN and e-mail are removed before anything is sent. Answers are suggestions: a person decides.', 'हर एआई सुविधा इस क्षेत्र के लिए कोरम परिवर्तन अनुरोध से चुने गए मॉडल का उपयोग करती है। भेजने से पहले नाम, फ़ोन, आधार, PAN और ईमेल हटाए जाते हैं। उत्तर केवल सुझाव हैं: निर्णय व्यक्ति करता है।')}</p>

      <div className="card">
        <h3>{L('Features in this area', 'इस क्षेत्र में सुविधाएँ')}</h3>
        <ErrorBox error={feats.error} onRetry={feats.reload} />
        <table className="list">
          <thead><tr><th>{L('Feature', 'सुविधा')}</th><th>{L('Module', 'मॉड्यूल')}</th><th>{L('Model', 'मॉडल')}</th><th>{L('Set at', 'कहाँ तय')}</th></tr></thead>
          <tbody>
            {feats.data?.features.map((x) => (
              <tr key={x.code}>
                <td>{x.name[locale]} <span className="muted small mono">{x.code}</span></td>
                <td>{x.module}</td>
                <td>{x.provider ? <>{x.provider.name} <Pill tone="info">{x.provider.modelClass}</Pill> {x.provider.hostedInIndia && <Pill tone="ok">{L('India', 'भारत')}</Pill>}</> : <Pill tone="warn">{L('Off', 'बंद')}</Pill>}</td>
                <td className="mono">{x.boundAt ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {caps['ai.use']?.create && (
        <div className="card">
          <h3>{L('Try a feature', 'सुविधा आज़माएँ')}</h3>
          <form onSubmit={(e) => void run.run(e)}>
            <Field label={L('Feature', 'सुविधा')}>
              <select value={feature} onChange={(e) => { setFeature(e.target.value); setAnswer(null); }}>
                {feats.data?.features.map((x) => <option key={x.code} value={x.code}>{x.name[locale]}{x.enabled ? '' : ` (${L('off', 'बंद')})`}</option>)}
              </select>
            </Field>
            {f?.input === 'TEXT' && <Field label={L('Text', 'पाठ')}><textarea required rows={3} maxLength={5000} value={text} onChange={(e) => setText(e.target.value)} /></Field>}
            {feature === 'citizen.translate' && (
              <Field label={L('Into', 'किस भाषा में')}>
                <select value={lang} onChange={(e) => setLang(e.target.value as 'hi' | 'en')}><option value="hi">हिंदी</option><option value="en">English</option></select>
              </Field>
            )}
            {f?.input === 'GRIEVANCE' && <Field label={L('Complaint id', 'शिकायत आईडी')}><input required pattern="[0-9a-fA-F-]{36}" value={grievanceId} onChange={(e) => setGrievanceId(e.target.value)} /></Field>}
            {f?.input === 'STATS' && <Field label={L('One row per line: label, open, overdue', 'हर पंक्ति: नाम, खुली, देर वाली')}><textarea rows={4} value={stats} onChange={(e) => setStats(e.target.value)} /></Field>}
            {f?.input === 'AUDIO' && <Field label={L('Voice note', 'वॉइस नोट')}><input type="file" accept="audio/*" onChange={(e) => setAudio(e.target.files?.[0] ?? null)} /></Field>}
            <button type="submit" disabled={run.busy}>{L('Run', 'चलाएँ')}</button>
            <ErrorBox error={run.error} />
          </form>
          {answer && (
            <div className="ai-answer" aria-live="polite">
              <p><Pill tone="info">{L('AI suggestion', 'एआई सुझाव')}</Pill> {answer.answer}</p>
              <p className="muted small">
                {answer.provider.name} · {answer.outcome === 'FALLBACK' ? L('fallback model used', 'वैकल्पिक मॉडल') : answer.outcome} · {answer.latencyMs} ms
                {answer.scrubbed.length > 0 && <> · {L('removed before sending', 'भेजने से पहले हटाया')}: {answer.scrubbed.join(', ')}</>}
              </p>
            </div>
          )}
        </div>
      )}

      {caps['platform.change_requests']?.create && (
        <div className="card">
          <h3>{L('Choose the model for a feature (needs quorum)', 'किसी सुविधा का मॉडल चुनें (कोरम आवश्यक)')}</h3>
          <form onSubmit={(e) => void propose.run(e)}>
            <div className="row">
              <Field label={L('Feature', 'सुविधा')}>
                <select value={bFeature} onChange={(e) => setBFeature(e.target.value)}>{feats.data?.features.map((x) => <option key={x.code} value={x.code}>{x.name[locale]}</option>)}</select>
              </Field>
              <Field label={L('Model', 'मॉडल')}>
                <select value={bProvider} onChange={(e) => setBProvider(e.target.value)}>
                  <option value="">{L('Off', 'बंद')}</option>
                  {provs.data?.providers.filter((p) => p.enabled).map((p) => <option key={p.code} value={p.code}>{p.name} ({p.modelClass})</option>)}
                  {!provs.data && <option value="local_rules">local_rules</option>}
                </select>
              </Field>
              <Field label={L('Fallback', 'विकल्प')}>
                <select value={bFallback} onChange={(e) => setBFallback(e.target.value)}>
                  <option value="">—</option>
                  {provs.data?.providers.filter((p) => p.enabled).map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}
                </select>
              </Field>
            </div>
            <Field label={L('Reason', 'कारण')}><input required minLength={5} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
            <button type="submit" disabled={propose.busy}>{L('Propose', 'प्रस्ताव दें')}</button>
            <ErrorBox error={propose.error} />
            {proposed && <p className="ok">{L('Proposed. Another governor must approve it under Change requests.', 'प्रस्ताव दिया गया। परिवर्तन अनुरोध में दूसरे गवर्नर की स्वीकृति आवश्यक है।')}</p>}
          </form>
        </div>
      )}

      {admin && (
        <>
          <div className="card">
            <h3>{L('Registered models', 'पंजीकृत मॉडल')}</h3>
            <ErrorBox error={provs.error} />
            <table className="list">
              <thead><tr><th>{L('Code', 'कोड')}</th><th>{L('Model', 'मॉडल')}</th><th>{L('Where', 'कहाँ')}</th><th>{L('Ready', 'तैयार')}</th></tr></thead>
              <tbody>
                {provs.data?.providers.map((p) => (
                  <tr key={p.code}>
                    <td className="mono">{p.code}</td>
                    <td>{p.name} <span className="muted small">{p.modelClass} · {p.model}</span></td>
                    <td>{p.protocol === 'LOCAL_RULES' ? L('inside the platform', 'प्लेटफ़ॉर्म के भीतर') : p.endpoint} {p.hostedInIndia && <Pill tone="ok">{L('India', 'भारत')}</Pill>}</td>
                    <td>{!p.enabled ? <Pill tone="warn">{L('disabled', 'बंद')}</Pill> : p.protocol === 'LOCAL_RULES' ? <Pill tone="ok">✓</Pill> : (
                      <>{p.hostAllowed ? <Pill tone="ok">{L('host allowed', 'होस्ट अनुमत')}</Pill> : <Pill tone="warn">{L('host not allowed', 'होस्ट अनुमत नहीं')}</Pill>} {p.keyEnv && (p.keyPresent ? <Pill tone="ok">{L('key set', 'कुंजी है')}</Pill> : <Pill tone="warn">{p.keyEnv} {L('missing', 'नहीं')}</Pill>)}</>
                    )}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted small">{L('New models are added by a national quorum change request (AI_PROVIDER_SET). Keys are never stored in the database.', 'नए मॉडल राष्ट्रीय कोरम परिवर्तन अनुरोध (AI_PROVIDER_SET) से जुड़ते हैं। कुंजियाँ डेटाबेस में कभी नहीं रखी जातीं।')}</p>
          </div>
          <div className="card">
            <h3>{L('Usage, last 30 days', 'उपयोग, पिछले 30 दिन')}</h3>
            <ErrorBox error={usage.error} />
            {usage.data?.usage.length === 0 && <p className="muted">{L('No AI calls yet.', 'अभी कोई एआई कॉल नहीं।')}</p>}
            <table className="list">
              <tbody>{usage.data?.usage.map((u) => <tr key={`${u.feature}${u.provider}${u.outcome}`}><td className="mono">{u.feature}</td><td>{u.provider}</td><td>{u.outcome}</td><td>{u.calls}</td><td>{u.avgLatencyMs} ms</td></tr>)}</tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
