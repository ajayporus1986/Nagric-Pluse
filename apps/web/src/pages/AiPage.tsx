/**
 * AI Gateway & BYO Local SLM / LLM Admin Screen:
 *   - Displays active AI tasks/workloads (`intake.classify`, `case.summarise`,
 *     `voice.conversation`, `triage.route`, `work.audit_summary`, `legal.aid_assist`,
 *     `voice.transcribe`, `citizen.translate`, `dashboard.narrate`).
 *   - Enables admins (`ai.admin:create` / `update`) to bring their own locally hosted
 *     SLM or LLM (Ollama, vLLM, llama.cpp, LM Studio, Faster-Whisper), probe live
 *     connectivity, and bind specific tasks/workloads cleanly to local models.
 *   - All prompt inputs are automatically PII-scrubbed; raw text is never stored.
 */
import { useState, type FormEvent } from 'react';
import { api, get, post } from '../api';
import { ErrorBox, Field, Pill, useAction, useAsync } from '../components';
import { useT } from '../i18n';
import type { Capabilities } from '../types';
import { AiGuardrailsAndRoutingPanel } from './Phase2Panels';

type Feature = {
  code: string;
  module: string;
  name: { en: string; hi: string };
  input: 'TEXT' | 'GRIEVANCE' | 'STATS' | 'AUDIO';
  modelClasses: string[];
  enabled: boolean;
  provider: { code: string; name: string; modelClass: string; hostedInIndia: boolean } | null;
  boundAt: string | null;
};

type Provider = {
  code: string;
  name: string;
  modelClass: 'LLM' | 'SLM' | 'ASR';
  protocol: string;
  endpoint: string | null;
  model: string;
  hostedInIndia: boolean;
  keyEnv: string | null;
  keyPresent: boolean | null;
  enabled: boolean;
  isLocal?: boolean;
  runtimeKind?: string;
  workloadTags?: string[];
  lastHealthOk?: boolean | null;
  lastHealthAt?: string | null;
  lastLatencyMs?: number | null;
  description?: string | null;
  hostAllowed: boolean | null;
};

type Answer = { answer: string; provider: { code: string; name: string }; outcome: string; latencyMs: number; scrubbed: string[] };

export function AiPage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { locale } = useT();
  const L = (en: string, hi: string) => (locale === 'hi' ? hi : en);
  const q = `nodeId=${encodeURIComponent(nodeId)}`;
  const feats = useAsync(() => get<{ features: Feature[] }>(`/api/v1/ai/features?${q}`), [nodeId]);
  const admin = Boolean(caps['ai.admin']?.view);
  const canManageLocalAi = Boolean(caps['ai.admin']?.create);
  const canAssignWorkload = Boolean(caps['ai.admin']?.update);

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

  // BYO Local SLM / LLM / ASR registration
  const [lCode, setLCode] = useState('my_local_ollama');
  const [lName, setLName] = useState('Local Pod Ollama SLM (Qwen 2.5)');
  const [lClass, setLClass] = useState<'SLM' | 'LLM' | 'ASR'>('SLM');
  const [lRuntime, setLRuntime] = useState<'OLLAMA' | 'VLLM' | 'LLAMACPP' | 'LMSTUDIO' | 'WHISPER_LOCAL' | 'HOSTED'>('OLLAMA');
  const [lEndpoint, setLEndpoint] = useState('http://host.docker.internal:11434/v1');
  const [lModel, setLModel] = useState('qwen2.5:3b');
  const [lWorkloads, setLWorkloads] = useState('intake.classify,voice.conversation,triage.route');
  const [lMsg, setLMsg] = useState<string | null>(null);
  const [probeMsg, setProbeMsg] = useState<string | null>(null);

  const applyPreset = (kind: 'OLLAMA' | 'VLLM' | 'LLAMACPP' | 'WHISPER_LOCAL') => {
    setLRuntime(kind);
    if (kind === 'OLLAMA') {
      setLCode('local_slm_ollama');
      setLName('Local Ollama SLM (Qwen 2.5 3B)');
      setLClass('SLM');
      setLEndpoint('http://host.docker.internal:11434/v1');
      setLModel('qwen2.5:3b');
      setLWorkloads('intake.classify,voice.conversation,triage.route');
    } else if (kind === 'VLLM') {
      setLCode('local_llm_vllm');
      setLName('Local vLLM Server (Llama 3.1 8B)');
      setLClass('LLM');
      setLEndpoint('http://host.docker.internal:8000/v1');
      setLModel('meta-llama/Llama-3.1-8B-Instruct');
      setLWorkloads('case.summarise,dashboard.narrate,work.audit_summary,legal.aid_assist');
    } else if (kind === 'LLAMACPP') {
      setLCode('local_llamacpp_slm');
      setLName('Local llama.cpp GGUF Server');
      setLClass('SLM');
      setLEndpoint('http://127.0.0.1:8080/v1');
      setLModel('phi-4-mini-instruct.gguf');
      setLWorkloads('intake.classify,voice.conversation');
    } else {
      setLCode('local_whisper_asr');
      setLName('Local Faster-Whisper Speech ASR');
      setLClass('ASR');
      setLEndpoint('http://host.docker.internal:8001/v1');
      setLModel('Systran/faster-whisper-small');
      setLWorkloads('voice.transcribe');
    }
  };

  const registerLocalModel = useAction(async (e: FormEvent) => {
    e.preventDefault();
    setLMsg(null);
    await post('/api/v1/ai/providers/local', {
      nodeId,
      code: lCode.trim(),
      name: lName.trim(),
      modelClass: lClass,
      runtimeKind: lRuntime,
      endpoint: lEndpoint.trim(),
      model: lModel.trim(),
      isLocal: lRuntime !== 'HOSTED',
      hostedInIndia: true,
      workloadTags: lWorkloads.split(',').map((s) => s.trim()).filter(Boolean),
      enabled: true
    });
    setLMsg(L(`Saved local ${lClass} model "${lCode}" cleanly.`, `स्थानीय ${lClass} मॉडल "${lCode}" सहेजा गया।`));
    provs.reload();
  });

  const probeModel = useAction(async (code: string) => {
    setProbeMsg(null);
    const r = await post<{ code: string; reachable: boolean; latencyMs: number; models: string[]; detail: string }>(
      `/api/v1/ai/providers/${encodeURIComponent(code)}/probe?${q}`,
      {}
    );
    setProbeMsg(
      r.reachable
        ? `${r.code}: OK (${r.latencyMs}ms) — Models: ${r.models.join(', ') || 'ready'}`
        : `${r.code}: Offline (${r.detail})`
    );
    provs.reload();
  });

  const assignWorkload = useAction(async (featureCode: string, providerCode: string) => {
    await post('/api/v1/ai/workloads/assign', {
      nodeId,
      feature: featureCode,
      providerCode: providerCode || null,
      fallbackCode: 'local_rules',
      maxOutputTokens: 500
    });
    feats.reload();
  });

  // Propose a binding (quorum fallback)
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
      <h2>{L('AI Gateway & BYO Local SLM / LLM Manager', 'एआई गेटवे व स्थानीय SLM / LLM प्रबंधन')}</h2>
      <p className="muted">
        {L(
          'Bring your own locally hosted SLM, LLM, or Whisper ASR (Ollama, vLLM, llama.cpp, LM Studio) and assign specific tasks & workloads per jurisdiction node. Names, phones, Aadhaar, PAN and emails are scrubbed before any inference.',
          'स्थानीय SLM, LLM या Whisper ASR (Ollama, vLLM, llama.cpp, LM Studio) जोड़ें और प्रत्येक कार्य/वर्कलोड को अलग-अलग मॉडल सौंपें। भेजने से पहले सभी व्यक्तिगत विवरण स्वतः हटा दिए जाते हैं।'
        )}
      </p>

      <div className="card">
        <h3>{L('Workloads & Task-to-Model Assignment Matrix', 'कार्य एवं मॉडल असाइनमेंट तालिका')}</h3>
        <ErrorBox error={feats.error ?? assignWorkload.error} onRetry={feats.reload} />
        <table className="list">
          <thead>
            <tr>
              <th>{L('Task / Workload', 'कार्य / वर्कलोड')}</th>
              <th>{L('Module', 'मॉड्यूल')}</th>
              <th>{L('Assigned Model', 'सौंपा गया मॉडल')}</th>
              <th>{L('Set at', 'नोड')}</th>
              {canAssignWorkload && <th>{L('Direct Workload Switch', 'त्वरित असाइन')}</th>}
            </tr>
          </thead>
          <tbody>
            {feats.data?.features.map((x) => (
              <tr key={x.code}>
                <td>{x.name[locale]} <span className="muted small mono">{x.code}</span></td>
                <td>{x.module}</td>
                <td>
                  {x.provider ? (
                    <>
                      {x.provider.name} <Pill tone="info">{x.provider.modelClass}</Pill>{' '}
                      {x.provider.hostedInIndia && <Pill tone="ok">{L('India/Local', 'भारत/स्थानीय')}</Pill>}
                    </>
                  ) : (
                    <Pill tone="warn">{L('Off', 'बंद')}</Pill>
                  )}
                </td>
                <td className="mono">{x.boundAt ?? '—'}</td>
                {canAssignWorkload && (
                  <td>
                    <select
                      aria-label={`Assign ${x.code}`}
                      value={x.provider?.code ?? ''}
                      onChange={(e) => void assignWorkload.run(x.code, e.target.value)}
                    >
                      <option value="">{L('Off', 'बंद')}</option>
                      {(provs.data?.providers ?? [])
                        .filter((p) => p.enabled && x.modelClasses.includes(p.modelClass))
                        .map((p) => (
                          <option key={p.code} value={p.code}>
                            {p.name} ({p.modelClass})
                          </option>
                        ))}
                    </select>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {canManageLocalAi && (
        <div className="card">
          <h3>{L('Bring Your Own Local SLM / LLM / ASR Endpoint', 'अपना स्थानीय SLM / LLM / ASR मॉडल जोड़ें')}</h3>
          <div className="row wrap">
            <button type="button" className="secondary small" onClick={() => applyPreset('OLLAMA')}>Ollama SLM Preset</button>
            <button type="button" className="secondary small" onClick={() => applyPreset('VLLM')}>vLLM LLM Preset</button>
            <button type="button" className="secondary small" onClick={() => applyPreset('LLAMACPP')}>llama.cpp Preset</button>
            <button type="button" className="secondary small" onClick={() => applyPreset('WHISPER_LOCAL')}>Local Whisper ASR Preset</button>
          </div>
          <form onSubmit={(e) => void registerLocalModel.run(e)}>
            <div className="row wrap">
              <Field label={L('Provider Code', 'कोड')}><input required pattern="[a-z][a-z0-9_]{1,40}" value={lCode} onChange={(e) => setLCode(e.target.value)} /></Field>
              <Field label={L('Display Name', 'नाम')}><input required value={lName} onChange={(e) => setLName(e.target.value)} /></Field>
              <Field label={L('Class', 'वर्ग')}>
                <select value={lClass} onChange={(e) => setLClass(e.target.value as 'SLM' | 'LLM' | 'ASR')}>
                  <option value="SLM">SLM (Small Language Model)</option>
                  <option value="LLM">LLM (Large Language Model)</option>
                  <option value="ASR">ASR (Speech Recognition)</option>
                </select>
              </Field>
              <Field label={L('Runtime', 'रनटाइम')}>
                <select value={lRuntime} onChange={(e) => setLRuntime(e.target.value as typeof lRuntime)}>
                  <option value="OLLAMA">Ollama (OpenAI /v1)</option>
                  <option value="VLLM">vLLM Server</option>
                  <option value="LLAMACPP">llama.cpp HTTP Server</option>
                  <option value="LMSTUDIO">LM Studio</option>
                  <option value="WHISPER_LOCAL">Faster-Whisper Local ASR</option>
                  <option value="HOSTED">Hosted HTTPS Endpoint</option>
                </select>
              </Field>
            </div>
            <div className="row wrap">
              <Field label={L('Base URL (OpenAI /v1)', 'एंडपॉइंट URL')}><input required type="url" value={lEndpoint} onChange={(e) => setLEndpoint(e.target.value)} /></Field>
              <Field label={L('Model ID / Tag', 'मॉडल टैग')}><input required value={lModel} onChange={(e) => setLModel(e.target.value)} /></Field>
              <Field label={L('Workload Tags (comma-separated)', 'कार्य टैग')}><input value={lWorkloads} onChange={(e) => setLWorkloads(e.target.value)} /></Field>
            </div>
            <button type="submit" disabled={registerLocalModel.busy}>{L('Register / Update Model', 'मॉडल सहेजें')}</button>
            {lMsg && <p className="ok">{lMsg}</p>}
            <ErrorBox error={registerLocalModel.error} />
          </form>
        </div>
      )}

      {caps['ai.use']?.create && (
        <div className="card">
          <h3>{L('Try an AI Workload', 'एआई कार्य आज़माएँ')}</h3>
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

      {caps['platform.change_requests']?.create && !canAssignWorkload && (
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
            <h3>{L('Registered Models (Local SLM/LLM + Hosted)', 'पंजीकृत मॉडल (स्थानीय SLM/LLM व होस्टेड)')}</h3>
            <ErrorBox error={provs.error ?? probeModel.error} />
            {probeMsg && <p className="ok">{probeMsg}</p>}
            <table className="list">
              <thead>
                <tr>
                  <th>{L('Code', 'कोड')}</th>
                  <th>{L('Model & Runtime', 'मॉडल व रनटाइम')}</th>
                  <th>{L('Endpoint', 'एंडपॉइंट')}</th>
                  <th>{L('Status & Health', 'स्थिति')}</th>
                  <th>{L('Probe', 'जाँच')}</th>
                </tr>
              </thead>
              <tbody>
                {provs.data?.providers.map((p) => (
                  <tr key={p.code}>
                    <td className="mono">{p.code}</td>
                    <td>
                      {p.name} <span className="muted small">{p.modelClass} · {p.runtimeKind ?? p.protocol} · {p.model}</span>
                      {p.workloadTags && p.workloadTags.length > 0 && <div className="muted small mono">{p.workloadTags.join(', ')}</div>}
                    </td>
                    <td>
                      {p.protocol === 'LOCAL_RULES' ? L('inside API', 'प्लेटफ़ॉर्म के भीतर') : p.endpoint}{' '}
                      {p.isLocal ? <Pill tone="ok">LOCAL</Pill> : p.hostedInIndia && <Pill tone="ok">{L('India', 'भारत')}</Pill>}
                    </td>
                    <td>
                      {!p.enabled ? (
                        <Pill tone="warn">{L('disabled', 'बंद')}</Pill>
                      ) : p.protocol === 'LOCAL_RULES' ? (
                        <Pill tone="ok">✓</Pill>
                      ) : (
                        <>
                          {p.hostAllowed ? <Pill tone="ok">{L('allowed', 'अनुमत')}</Pill> : <Pill tone="warn">{L('blocked', 'अवरुद्ध')}</Pill>}{' '}
                          {p.lastHealthOk === true && <Pill tone="ok">Online ({p.lastLatencyMs ?? 0}ms)</Pill>}
                          {p.lastHealthOk === false && <Pill tone="warn">Offline (fallback active)</Pill>}
                        </>
                      )}
                    </td>
                    <td>
                      <button type="button" className="secondary small" disabled={probeModel.busy} onClick={() => void probeModel.run(p.code)}>
                        {L('Probe', 'जाँचें')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="card">
            <h3>{L('Usage, last 30 days', 'उपयोग, पिछले 30 दिन')}</h3>
            <ErrorBox error={usage.error} />
            {usage.data?.usage.length === 0 && <p className="muted">{L('No AI calls yet.', 'अभी कोई एआई कॉल नहीं।')}</p>}
            <table className="list">
              <tbody>{usage.data?.usage.map((u) => <tr key={`${u.feature}${u.provider}${u.outcome}`}><td className="mono">{u.feature}</td><td>{u.provider}</td><td>{u.outcome}</td><td>{u.calls}</td><td>{u.avgLatencyMs} ms</td></tr>)}</tbody>
            </table>
          </div>
          <AiGuardrailsAndRoutingPanel />
        </>
      )}
    </section>
  );
}
