/**
 * Conversational Speech-First Workflow Assistant (`VoiceAssistant`):
 *   - Lets any citizen or business speak naturally in Hindi, English, or Hinglish
 *     using browser Web Speech API (`SpeechRecognition`) OR microphone recording
 *     (`MediaRecorder` -> `/api/v1/public/voice/transcribe` local Whisper ASR).
 *   - Runs multi-turn Q&A with `/api/v1/public/voice/converse`, asks missing
 *     clarifying questions one at a time (and optionally speaks them aloud via
 *     `window.speechSynthesis`), captures structured fields across ALL workflows
 *     (`GRIEVANCE`, `BUSINESS_CASE`, `CRIME_REPORT`, `JUDICIARY_REQUEST`,
 *     `HEARING_REQUEST`, `COMMUNITY_POLL`, `GROUND_AUDIT`), and can either
 *     auto-populate the target form or submit the application directly.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { Locale } from '@np/shared';
import { api, get, post, solvePow } from '../api';
import { ErrorBox } from '../components';

export type VoiceWorkflow =
  | 'AUTO'
  | 'GRIEVANCE'
  | 'BUSINESS_CASE'
  | 'CRIME_REPORT'
  | 'JUDICIARY_REQUEST'
  | 'HEARING_REQUEST'
  | 'COMMUNITY_POLL'
  | 'GROUND_AUDIT';

export interface VoiceCapturedState {
  subject?: string;
  description?: string;
  departmentName?: string;
  category?: string;
  pinCode?: string;
  addressLine?: string;
  urgency?: string;
  disclosureMode?: 'ANONYMOUS' | 'SEMI_ANONYMOUS' | 'FULL_DETAILS';
  bnsChapter?: string;
  bnsSection?: string;
  targetDepartment?: string;
  enterpriseName?: string;
  enterpriseType?: 'MICRO' | 'SMALL' | 'MEDIUM' | 'TRADER' | 'STARTUP';
  financialImpactInr?: number;
  requestType?: string;
  caseCnrNumber?: string;
  proposedPlace?: string;
  preferredWindow?: string;
  pollOptions?: string[];
  verdict?: 'REAL' | 'GHOST' | 'SUBSTANDARD' | 'INCOMPLETE';
  gpsLat?: number;
  gpsLng?: number;
}

type ConverseResponse = {
  sessionId: string;
  /** Returned once, when the session is created; required to continue or read it. */
  sessionSecret?: string;
  providerUsed: string;
  workflow: Exclude<VoiceWorkflow, 'AUTO'>;
  captured: VoiceCapturedState;
  missingFields: string[];
  completionPct: number;
  readyToSubmit: boolean;
  assistantReply: string;
  questionToAsk: string;
  quickReplies: string[];
  turns: { role: 'user' | 'assistant'; text: string }[];
};

interface SpeechRecInstance {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((ev: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type SpeechRecConstructor = new () => SpeechRecInstance;

function getSpeechRec(): SpeechRecConstructor | null {
  const w = window as unknown as { SpeechRecognition?: SpeechRecConstructor; webkitSpeechRecognition?: SpeechRecConstructor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function VoiceAssistant({
  nodeId,
  locale,
  activeWorkflowHint,
  signedIn,
  onApplyToWorkflow
}: {
  nodeId: string;
  locale: Locale;
  activeWorkflowHint: VoiceWorkflow;
  signedIn: boolean;
  onApplyToWorkflow: (workflow: Exclude<VoiceWorkflow, 'AUTO'>, captured: VoiceCapturedState, gpsArea?: { id: string; nameEn: string; nameHi: string } | null) => void;
}) {
  const L = useCallback((en: string, hi: string) => (locale === 'hi' ? hi : en), [locale]);
  const [open, setOpen] = useState(false);
  const [workflow, setWorkflow] = useState<VoiceWorkflow>(activeWorkflowHint);
  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const [sessionSecret, setSessionSecret] = useState<string | undefined>(undefined);
  const [utterance, setUtterance] = useState('');
  const [listening, setListening] = useState(false);
  const [recording, setRecording] = useState(false);
  const [speakReplies, setSpeakReplies] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [state, setState] = useState<ConverseResponse | null>(null);
  const [gpsCoords, setGpsCoords] = useState<{ lat: number; lng: number; pinCode?: string; addressLine?: string } | null>(null);
  const [gpsArea, setGpsArea] = useState<{ id: string; nameEn: string; nameHi: string } | null>(null);
  const [submittedRef, setSubmittedRef] = useState<{ ref: string; secret?: string } | null>(null);

  const recRef = useRef<SpeechRecInstance | null>(null);
  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<BlobPart[]>([]);

  useEffect(() => {
    setWorkflow(activeWorkflowHint);
  }, [activeWorkflowHint]);

  /** Speaks assistant prompt aloud when TTS is enabled and supported by browser. */
  const speakAloud = useCallback((text: string) => {
    if (!speakReplies || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = locale === 'hi' ? 'hi-IN' : 'en-IN';
      window.speechSynthesis.speak(u);
    } catch { /* browser TTS optional */ }
  }, [speakReplies, locale]);

  /** Sends one spoken or typed citizen utterance to the conversational engine. */
  const sendTurn = useCallback(async (textToSend: string, resetSession = false) => {
    const clean = textToSend.trim();
    if (!clean) return;
    setBusy(true);
    setErr(null);
    setSubmittedRef(null);
    try {
      const res = await post<ConverseResponse>('/api/v1/public/voice/converse', {
        ...(sessionId && !resetSession && sessionSecret ? { sessionId, sessionSecret } : {}),
        nodeId,
        locale,
        workflow,
        utterance: clean,
        ...(gpsCoords ? { gps: gpsCoords } : {}),
        reset: resetSession
      }, locale);
      setSessionId(res.sessionId);
      if (res.sessionSecret) setSessionSecret(res.sessionSecret);
      setState(res);
      setUtterance('');
      speakAloud(res.questionToAsk);
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  }, [sessionId, sessionSecret, nodeId, locale, workflow, gpsCoords, speakAloud]);

  /** Captures browser GPS coordinates and resolves cascading India Post / admin hierarchy. */
  const captureGpsForVoice = useCallback(() => {
    if (!navigator.geolocation) return;
    setBusy(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const r = await get<{
            pinCode?: string;
            addressLine?: string;
            matchedDistrict?: { id: string; nameEn: string; nameHi: string } | null;
            matchedSubArea?: { id: string; nameEn: string; nameHi: string } | null;
          }>(`/api/v1/public/gps/resolve?lat=${pos.coords.latitude}&lng=${pos.coords.longitude}`);
          const resolved = r.matchedSubArea ?? r.matchedDistrict ?? null;
          if (resolved) setGpsArea(resolved);
          setGpsCoords({
            lat: Number(pos.coords.latitude.toFixed(6)),
            lng: Number(pos.coords.longitude.toFixed(6)),
            ...(r.pinCode ? { pinCode: r.pinCode } : {}),
            ...(r.addressLine ? { addressLine: r.addressLine } : {})
          });
        } catch {
          setGpsCoords({ lat: Number(pos.coords.latitude.toFixed(6)), lng: Number(pos.coords.longitude.toFixed(6)) });
        } finally {
          setBusy(false);
        }
      },
      () => setBusy(false),
      { enableHighAccuracy: true, timeout: 8000 }
    );
  }, []);

  /** Starts live browser speech recognition (`hi-IN` or `en-IN`), or falls back to audio clip upload. */
  const toggleMic = () => {
    if (listening && recRef.current) {
      recRef.current.stop();
      setListening(false);
      return;
    }
    const Rec = getSpeechRec();
    if (Rec) {
      const r = new Rec();
      r.lang = locale === 'hi' ? 'hi-IN' : 'en-IN';
      r.interimResults = false;
      r.continuous = false;
      r.onresult = (ev) => {
        const transcript = ev.results?.[0]?.[0]?.transcript ?? '';
        if (transcript) {
          setUtterance(transcript);
          void sendTurn(transcript);
        }
      };
      r.onerror = () => setListening(false);
      r.onend = () => setListening(false);
      recRef.current = r;
      setListening(true);
      r.start();
      return;
    }

    // Fallback: record raw audio and upload to local Whisper ASR endpoint
    if (recording && mediaRecRef.current) {
      mediaRecRef.current.stop();
      setRecording(false);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setErr(new Error(L('Microphone speech input unavailable in this browser; please type below.', 'इस ब्राउज़र में माइक उपलब्ध नहीं है; कृपया नीचे टाइप करें।')));
      return;
    }
    void navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
      const mr = new MediaRecorder(stream);
      audioChunksRef.current = [];
      mr.ondataavailable = (ev) => { if (ev.data.size > 0) audioChunksRef.current.push(ev.data); };
      mr.onstop = async () => {
        stream.getTracks().forEach((tr) => tr.stop());
        const blob = new Blob(audioChunksRef.current, { type: mr.mimeType || 'audio/webm' });
        setBusy(true);
        try {
          const trRes = await api<{ transcript: string; note?: string }>('POST', `/api/v1/public/voice/transcribe?nodeId=${encodeURIComponent(nodeId)}`, blob, locale, { 'content-type': blob.type });
          if (trRes.transcript) {
            setUtterance(trRes.transcript);
            await sendTurn(trRes.transcript);
          } else if (trRes.note) {
            setErr(new Error(trRes.note));
          }
        } catch (e) {
          setErr(e);
        } finally {
          setBusy(false);
        }
      };
      mediaRecRef.current = mr;
      setRecording(true);
      mr.start();
    }).catch((e) => setErr(e));
  };

  /** Submits captured conversational payload straight into the resolved backend workflow. */
  const submitDirectFromVoice = async () => {
    if (!state) return;
    setBusy(true);
    setErr(null);
    const c = state.captured;
    const wf = state.workflow;
    const targetNode = gpsArea?.id ?? nodeId;
    try {
      if (wf === 'GROUND_AUDIT') {
        onApplyToWorkflow(wf, c, gpsArea);
        return;
      }
      if (wf === 'HEARING_REQUEST') {
        const res = await post<{ id: string }>('/api/v1/public/hearings/requests', {
          nodeId: targetNode,
          departmentName: c.departmentName || 'District Administration & Collectorate',
          titleEn: c.subject || 'Citizen Requested Jan Sunwai Hearing',
          topic: c.description || 'Citizen voice-submitted public hearing request.',
          ...(c.proposedPlace ? { proposedPlace: c.proposedPlace } : {}),
          ...(c.preferredWindow ? { preferredWindow: c.preferredWindow } : {})
        }, locale);
        setSubmittedRef({ ref: `SUNWAI-${res.id.slice(0, 8).toUpperCase()}` });
        return;
      }
      if (wf === 'JUDICIARY_REQUEST') {
        const res = await post<{ referenceCode: string; receiptSecret: string }>('/api/v1/judiciary/requests', {
          nodeId: targetNode,
          requestType: (c.requestType as 'FREE_LEGAL_AID_DLSA') || 'FREE_LEGAL_AID_DLSA',
          ...(c.caseCnrNumber ? { caseCnrNumber: c.caseCnrNumber } : {}),
          subject: c.subject || 'Citizen voice legal aid request',
          description: c.description || 'Submitted via conversational speech intake.',
          ...(c.pinCode ? { pinCode: c.pinCode } : {}),
          locale
        }, locale);
        setSubmittedRef({ ref: res.referenceCode, secret: res.receiptSecret });
        return;
      }
      const powToken = await solvePow();
      const powHeaders: Record<string, string> = powToken ? { 'x-pow': powToken } : {};
      if (wf === 'BUSINESS_CASE') {
        const res = await api<{ referenceCode: string; receiptSecret: string }>('POST', '/api/v1/business/cases', {
          nodeId: targetNode,
          anonymous: true,
          enterpriseName: c.enterpriseName || 'Voice MSME Applicant Unit',
          enterpriseType: c.enterpriseType || 'MICRO',
          category: (c.category as 'TAX_GST') || 'TAX_GST',
          priority: 'NORMAL',
          subject: c.subject || 'MSME voice application',
          description: c.description && c.description.length >= 10 ? c.description : 'Detailed MSME voice grievance submission.',
          ...(c.financialImpactInr ? { financialImpactInr: c.financialImpactInr } : {}),
          ...(c.pinCode ? { pinCode: c.pinCode } : {}),
          ...(c.gpsLat && c.gpsLng ? { location: { lat: c.gpsLat, lng: c.gpsLng } } : {}),
          locale,
          businessProfile: { sectorFormality: 'MSME_REGISTERED', operatingContext: 'SHOP_MARKET' }
        }, locale, powHeaders);
        setSubmittedRef({ ref: res.referenceCode, secret: res.receiptSecret });
        return;
      }
      if (wf === 'CRIME_REPORT') {
        const res = await api<{ referenceCode: string; receiptSecret: string }>('POST', '/api/v1/crime/reports', {
          nodeId: targetNode,
          targetDepartment: (c.targetDepartment as 'STATE_POLICE') || 'STATE_POLICE',
          disclosureMode: 'ANONYMOUS',
          bnsChapter: c.bnsChapter || 'GENERAL_BNS_OFFENCE',
          bnsSection: c.bnsSection || 'BNS Preliminary Intelligence',
          urgency: (c.urgency as 'HIGH') || 'STANDARD',
          subject: c.subject || 'Confidential citizen voice tip',
          description: c.description && c.description.length >= 10 ? c.description : 'Confidential voice intelligence report submitted by citizen.',
          ...(c.pinCode ? { pinCode: c.pinCode } : {}),
          locale
        }, locale, powHeaders);
        setSubmittedRef({ ref: res.referenceCode, secret: res.receiptSecret });
        return;
      }
      if (wf === 'COMMUNITY_POLL') {
        if (!signedIn) {
          onApplyToWorkflow(wf, c, gpsArea);
          return;
        }
        const opts = c.pollOptions && c.pollOptions.length >= 2 ? c.pollOptions : ['Priority Fix Option A', 'Alternative Option B'];
        const res = await post<{ id: string }>('/api/v1/poll/community', {
          nodeId: targetNode,
          titleEn: c.subject || 'Community Citizen Voice Poll',
          titleHi: c.subject || 'नागरिक आवाज़ सर्वेक्षण',
          questions: [{ id: 'q1', qEn: c.subject || 'Which option has community support?', qHi: c.subject || 'आपका मत क्या है?', optionsEn: opts, optionsHi: opts }],
          closesAt: new Date(Date.now() + 14 * 86400 * 1000).toISOString(),
          locationSource: c.gpsLat && c.gpsLng ? 'GPS' : 'MANUAL',
          ...(c.gpsLat && c.gpsLng ? { location: { lat: c.gpsLat, lng: c.gpsLng } } : {})
        }, locale);
        setSubmittedRef({ ref: `POLL-${res.id.slice(0, 8).toUpperCase()}` });
        return;
      }

      // Default: GRIEVANCE submission
      const res = await api<{ referenceCode: string; receiptSecret?: string }>('POST', '/api/v1/intake/grievances', {
        nodeId: targetNode,
        areaUnsure: true,
        complainant: { type: 'ANONYMOUS' },
        subtype: 'STANDARD',
        subject: c.subject || 'Citizen voice grievance',
        description: c.description && c.description.length >= 10 ? c.description : 'Detailed civic grievance captured via conversational speech intake.',
        ...(c.pinCode ? { pinCode: c.pinCode } : {}),
        ...(c.addressLine ? { addressLine: c.addressLine } : {}),
        ...(c.gpsLat && c.gpsLng ? { location: { lat: c.gpsLat, lng: c.gpsLng } } : {}),
        attachments: [],
        locale
      }, locale, powHeaders);
      setSubmittedRef({ ref: res.referenceCode, secret: res.receiptSecret });
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };

  const handleTextSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendTurn(utterance);
  };

  return (
    <section className="c-voice-bar" aria-label={L('Conversational Speech Assistant', 'वॉइस संवाद सहायक')}>
      <div className="c-spread">
        <div>
          <strong>{L('Speak & File (Conversational AI Assistant)', 'बोलकर दर्ज करें (वॉइस संवाद सहायक)')}</strong>
          <p className="muted small">
            {L(
              'Speak naturally about any complaint, MSME case, BNS crime tip, court aid, poll, or Jan Sunwai — the system asks follow-up questions like a conversation and fills/submits your application.',
              'किसी भी शिकायत, MSME, अपराध सूचना, न्यायालय सहायता, पोल या जन सुनवाई के बारे में बोलें — सिस्टम संवाद की तरह प्रश्न पूछकर आपका आवेदन भर देगा।'
            )}
          </p>
        </div>
        <button
          type="button"
          className={open ? 'secondary small' : 'small'}
          data-testid="toggle-voice-assistant"
          onClick={() => setOpen(!open)}
        >
          {open ? L('Hide Voice Studio', 'वॉइस बंद करें') : L('Start Speaking / Talk', 'बोलकर शुरू करें')}
        </button>
      </div>

      {open && (
        <div className="c-voice-drawer">
          <div className="c-voice-controls">
            <label className="c-field">
              <span>{L('Workflow', 'प्रक्रिया')}</span>
              <select className="c-select" value={workflow} onChange={(e) => setWorkflow(e.target.value as VoiceWorkflow)}>
                <option value="AUTO">{L('Auto-Detect from Speech', 'आवाज़ से स्वतः पहचानें')}</option>
                <option value="GRIEVANCE">{L('Citizen Complaint', 'नागरिक शिकायत')}</option>
                <option value="BUSINESS_CASE">{L('Business / MSME Case', 'व्यापार / MSME')}</option>
                <option value="CRIME_REPORT">{L('BNS Crime Tip', 'BNS अपराध सूचना')}</option>
                <option value="JUDICIARY_REQUEST">{L('Judiciary & Legal Aid', 'न्यायपालिका सहायता')}</option>
                <option value="HEARING_REQUEST">{L('Request Jan Sunwai', 'जन सुनवाई अनुरोध')}</option>
                <option value="COMMUNITY_POLL">{L('Open Community Poll', 'सामुदायिक पोल')}</option>
                <option value="GROUND_AUDIT">{L('GPS Ground Audit', 'GPS ज़मीनी सत्यापन')}</option>
              </select>
            </label>
            <button type="button" className={listening || recording ? 'danger small' : 'small'} onClick={toggleMic} disabled={busy}>
              {listening
                ? L('Stop Mic', 'माइक रोकें')
                : recording
                  ? L('Finish Audio', 'रिकॉर्डिंग रोकें')
                  : L('Speak into Mic', 'माइक से बोलें')}
            </button>
            <button type="button" className="secondary small" onClick={captureGpsForVoice} disabled={busy}>
              {gpsCoords ? L(`GPS Locked (${gpsCoords.pinCode ?? 'OK'})`, `GPS लॉक (${gpsCoords.pinCode ?? 'सही'})`) : L('Attach GPS', 'GPS जोड़ें')}
            </button>
            <label className="c-check small">
              <input type="checkbox" checked={speakReplies} onChange={(e) => setSpeakReplies(e.target.checked)} />
              <span>{L('Read questions aloud', 'प्रश्न बोलकर सुनाएँ')}</span>
            </label>
          </div>

          <form onSubmit={handleTextSubmit} className="c-voice-form">
            <input
              className="c-input"
              value={utterance}
              onChange={(e) => setUtterance(e.target.value)}
              placeholder={L('Speak or type what happened (e.g., "Dirty tap water in Dadri PIN 203207 for 5 days")...', 'जो हुआ उसे बोलें या लिखें (जैसे "दादरी पिन 203207 में 5 दिन से गंदा पानी आ रहा है")...')}
            />
            <button type="submit" disabled={busy || !utterance.trim()}>
              {busy ? L('Thinking...', 'समझ रहे हैं...') : L('Send', 'भेजें')}
            </button>
          </form>

          <ErrorBox error={err} />

          {state && (
            <div className="c-voice-state">
              <div className="c-voice-chat">
                {state.turns.map((turn, idx) => (
                  <div key={idx} className={`c-turn c-turn-${turn.role}`}>
                    <strong>{turn.role === 'user' ? L('You', 'आप') : L('Nagrik Assistant', 'नागरिक सहायक')}:</strong> {turn.text}
                  </div>
                ))}
              </div>

              {state.quickReplies.length > 0 && (
                <div className="c-quick-replies">
                  {state.quickReplies.map((qr) => (
                    <button key={qr} type="button" className="secondary small" onClick={() => void sendTurn(qr)}>
                      {qr}
                    </button>
                  ))}
                </div>
              )}

              <div className="c-voice-captured">
                <div className="c-spread">
                  <strong>{L('Captured Application Data', 'एकत्रित आवेदन विवरण')} ({state.workflow} · {state.completionPct}%)</strong>
                  <span className="muted small mono">AI: {state.providerUsed}</span>
                </div>
                <pre className="c-captured-json">{JSON.stringify(state.captured, null, 2)}</pre>
                <div className="c-voice-actions">
                  <button
                    type="button"
                    className="secondary small"
                    onClick={() => {
                      onApplyToWorkflow(state.workflow, state.captured, gpsArea);
                      setOpen(false);
                    }}
                  >
                    {L('Populate Target Form', 'संबंधित फॉर्म में भरें')}
                  </button>
                  <button type="button" className="small" disabled={busy} onClick={() => void submitDirectFromVoice()}>
                    {L('Submit Directly Now', 'सीधे सबमिट करें')}
                  </button>
                  <button
                    type="button"
                    className="link small"
                    onClick={() => { setSessionId(undefined); setState(null); setSubmittedRef(null); }}
                  >
                    {L('New Conversation', 'नई बातचीत')}
                  </button>
                </div>
              </div>
            </div>
          )}

          {submittedRef && (
            <div className="c-section ok" role="status">
              <strong>{L('Submitted via Voice Assistant!', 'आवाज़ से आवेदन सफलतापूर्वक दर्ज!')}</strong> ·{' '}
              <span className="mono">{submittedRef.ref}</span>
              {submittedRef.secret && (
                <div className="small">{L('Save secret receipt:', 'गुप्त रसीद सुरक्षित रखें:')} <code className="mono">{submittedRef.secret}</code></div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
