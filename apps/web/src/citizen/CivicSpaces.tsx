/**
 * Dedicated Citizen Public Participation & Accountability Tabs:
 *   - ForumAndNeedsPage (#forum): Civic Discussion Forum, Formal Questions, Support/Report & Ward Need Prioritization
 *   - PollsAndHearingsPage (#polls): Community Polls (Vote + k>=20 Results + Publisher Opt-Ins) & Jan Sunwai Hearing Booking + Promises
 *   - WorksDirectoryPage (#works): Detailed Works Contract Dossier, Milestones, Inspections, Defects, Ground Reality & Contractor Record
 *   - AccountabilityPage (#accountability): Staff Commendations, Statutory Penalty Register, Geo Electoral Overlay, Charters,
 *                                           Legal Orders Compliance, Abuse Transparency & Anti-Retaliation Cell
 */
import { useState, type ChangeEvent, type FormEvent } from 'react';
import { get, post, put, uploadMedia } from '../api';
import { ErrorBox, useAction, useAsync } from '../components';
import { Loading, fmtDate, nameOf, type Area } from './CitizenApp';
import { useCT } from './i18n';

// ---------------------------------------------------------------------------
// 1. Civic Discussion Forum + Ward Need Prioritization
// ---------------------------------------------------------------------------
interface ForumThreadSummary {
  id: string;
  subjectKind: string;
  subjectId: string;
  nodeId: string;
  title: string;
  status: string;
  createdAt: string;
  postCount: number;
  openQuestions: number;
}

interface ForumThreadDetail {
  thread: { id: string; subjectKind: string; subjectId: string; nodeId: string; title: string; status: string; createdAt: string };
  posts: Array<{
    id: string;
    authorKind: string;
    partyTag: string | null;
    badge: string | null;
    body: string;
    lang: string;
    isOfficial: boolean;
    supports: number;
    createdAt: string;
  }>;
  questions: Array<{
    id: string;
    postId: string;
    officeId: string | null;
    dueAt: string;
    answeredPostId: string | null;
    answeredAt: string | null;
    late: boolean;
  }>;
}

interface WardNeed {
  id: string;
  nodeId: string;
  title: string;
  body: string;
  status: string;
  supporters: number;
  createdAt: string;
}

export function ForumAndNeedsPage({
  area,
  signedIn,
  onPickAreaClick,
  onNeedSignIn
}: {
  area: Area | null;
  signedIn: boolean;
  onPickAreaClick?: () => void;
  onNeedSignIn: () => void;
}) {
  const { t, locale } = useCT();
  const nodeId = area?.id ?? 'D144';
  const [kindFilter, setKindFilter] = useState<string>('');
  const threads = useAsync(
    () =>
      get<{ threads: ForumThreadSummary[] }>(
        `/api/v1/public/threads?nodeId=${encodeURIComponent(nodeId)}${kindFilter ? `&subjectKind=${encodeURIComponent(kindFilter)}` : ''}`
      ),
    [nodeId, kindFilter]
  );
  const needs = useAsync(
    () => get<{ needs: WardNeed[] }>(`/api/v1/forum/needs?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const activeThreadId = selectedId ?? threads.data?.threads[0]?.id ?? null;
  const detail = useAsync(
    () => (activeThreadId ? get<ForumThreadDetail>(`/api/v1/public/threads/${encodeURIComponent(activeThreadId)}`) : Promise.resolve(null)),
    [activeThreadId]
  );

  const [newSubjectKind, setNewSubjectKind] = useState<'ISSUE' | 'WORK' | 'WARD' | 'LOCALITY'>('ISSUE');
  const [newSubjectId, setNewSubjectId] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [replyBody, setReplyBody] = useState('');
  const [questionBody, setQuestionBody] = useState('');
  const [questionDays, setQuestionDays] = useState('7');
  const [postSupported, setPostSupported] = useState<Record<string, boolean>>({});
  const [postReported, setPostReported] = useState<Record<string, boolean>>({});

  const [needTitle, setNeedTitle] = useState('');
  const [needBody, setNeedBody] = useState('');
  const [endorsedNeeds, setEndorsedNeeds] = useState<Record<string, boolean>>({});

  const createThread = useAction(async (e: FormEvent) => {
    e.preventDefault();
    const res = await post<{ id: string }>('/api/v1/forum/threads', {
      nodeId,
      subjectKind: newSubjectKind,
      subjectId: newSubjectId.trim() || `${nodeId}-${Date.now()}`,
      title: newTitle
    });
    setNewTitle('');
    setNewSubjectId('');
    setSelectedId(res.id);
    threads.reload();
  });

  const postReply = useAction(async (e: FormEvent) => {
    e.preventDefault();
    if (!activeThreadId) return;
    await post(`/api/v1/forum/threads/${encodeURIComponent(activeThreadId)}/posts`, {
      body: replyBody,
      lang: locale
    });
    setReplyBody('');
    detail.reload();
    threads.reload();
  });

  const askQuestion = useAction(async (e: FormEvent) => {
    e.preventDefault();
    if (!activeThreadId) return;
    await post(`/api/v1/forum/threads/${encodeURIComponent(activeThreadId)}/questions`, {
      body: questionBody,
      dueDays: Math.max(1, Math.min(60, Number(questionDays) || 7)),
      lang: locale
    });
    setQuestionBody('');
    detail.reload();
    threads.reload();
  });

  const supportPost = useAction(async (postId: string) => {
    await post(`/api/v1/forum/posts/${encodeURIComponent(postId)}/support`);
    setPostSupported((m) => ({ ...m, [postId]: true }));
    detail.reload();
  });

  const reportPost = useAction(async (postId: string) => {
    await post(`/api/v1/forum/posts/${encodeURIComponent(postId)}/report`, { reasonCode: 'SPAM' });
    setPostReported((m) => ({ ...m, [postId]: true }));
  });

  const createNeed = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/forum/needs', { nodeId, title: needTitle, body: needBody });
    setNeedTitle('');
    setNeedBody('');
    needs.reload();
  });

  const supportNeed = useAction(async (needId: string) => {
    await post(`/api/v1/forum/needs/${encodeURIComponent(needId)}/support`);
    setEndorsedNeeds((m) => ({ ...m, [needId]: true }));
    needs.reload();
  });

  const sortedNeeds = [...(needs.data?.needs ?? [])].sort((a, b) => b.supporters - a.supporters);

  return (
    <section id="forum" className="c-card c-card-forum" data-testid="forum-panel">
      <div className="c-spread">
        <div>
          <h2>{t('forumTitle')} &amp; {t('needsTitle')}</h2>
          <p className="small muted">{t('forumHelp')}</p>
        </div>
        {onPickAreaClick && (
          <button type="button" className="secondary small" onClick={onPickAreaClick}>{t('areaChange')}</button>
        )}
      </div>
      <p className="small"><strong>{t('areaChosen')}:</strong> {area ? nameOf(area, locale) : 'D144'}</p>

      <div className="c-grid-2">
        {/* Left: Discussion Forum */}
        <div className="c-step-block">
          <div className="c-spread">
            <h3>{t('forumTitle')}</h3>
            <select
              className="c-input small"
              aria-label={t('forumSubjectKind')}
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value)}
            >
              <option value="">All Topics</option>
              <option value="ISSUE">ISSUE</option>
              <option value="WORK">WORK</option>
              <option value="WARD">WARD</option>
              <option value="LOCALITY">LOCALITY</option>
            </select>
          </div>

          <ErrorBox error={threads.error} onRetry={threads.reload} />
          {threads.loading && !threads.data && <Loading />}
          {threads.data && threads.data.threads.length === 0 && <p className="small muted">{t('noRecordsYet')}</p>}

          <ul className="c-list">
            {threads.data?.threads.map((th) => (
              <li key={th.id}>
                <button
                  type="button"
                  className={`c-row${activeThreadId === th.id ? ' on' : ''}`}
                  onClick={() => setSelectedId(th.id)}
                >
                  <span>
                    <strong>{th.title}</strong>
                    <small className="muted">
                      {th.subjectKind} ({th.subjectId}) · {th.postCount} {t('forumPostsCount')} · {th.openQuestions} {t('forumQuestionsOpen')}
                    </small>
                  </span>
                  <span className="pill pill-info">{th.status}</span>
                </button>
              </li>
            ))}
          </ul>

          {detail.data && (
            <div className="c-section">
              <h4>{detail.data.thread.title}</h4>
              <ErrorBox error={supportPost.error ?? reportPost.error} />
              <ul className="c-list">
                {detail.data.posts.map((p) => (
                  <li key={p.id} className="c-row-static">
                    <div>
                      <span className={`pill ${p.isOfficial ? 'pill-ok' : 'pill-info'}`}>
                        {p.badge ?? p.authorKind}
                      </span>{' '}
                      <strong>{p.body}</strong>
                      <br />
                      <small className="muted">{fmtDate(p.createdAt, locale)} · {p.supports} ▲</small>
                    </div>
                    {signedIn && (
                      <div className="c-inline-form">
                        <button
                          type="button"
                          className="secondary small"
                          disabled={supportPost.busy || postSupported[p.id]}
                          onClick={() => void supportPost.run(p.id)}
                        >
                          {postSupported[p.id] ? '✓' : t('forumSupportPost')}
                        </button>
                        <button
                          type="button"
                          className="secondary small"
                          disabled={reportPost.busy || postReported[p.id]}
                          onClick={() => void reportPost.run(p.id)}
                        >
                          {postReported[p.id] ? '✓' : t('forumReportPost')}
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>

              {detail.data.questions.length > 0 && (
                <div className="c-subbox">
                  <strong className="small">{t('forumQuestionsOpen')}: {detail.data.questions.length}</strong>
                  {detail.data.questions.map((q) => (
                    <p key={q.id} className="small muted">
                      Due: {fmtDate(q.dueAt, locale)} · {q.answeredAt ? `Answered (${fmtDate(q.answeredAt, locale)})` : 'Pending'}{q.late ? ' · LATE' : ''}
                    </p>
                  ))}
                </div>
              )}

              {signedIn ? (
                <>
                  <form onSubmit={(e) => void postReply.run(e)} className="c-section">
                    <textarea
                      className="c-input"
                      rows={2}
                      required
                      minLength={2}
                      placeholder={t('forumReplyPlaceholder')}
                      value={replyBody}
                      onChange={(e) => setReplyBody(e.target.value)}
                    />
                    <ErrorBox error={postReply.error} />
                    <button type="submit" className="c-full" disabled={postReply.busy}>{t('forumPostReply')}</button>
                  </form>
                  <details className="c-section">
                    <summary>{t('forumAskQuestion')}</summary>
                    <form onSubmit={(e) => void askQuestion.run(e)}>
                      <textarea className="c-input" rows={2} required minLength={5} value={questionBody} onChange={(e) => setQuestionBody(e.target.value)} />
                      <label className="c-field">
                        <span>{t('forumQuestionDueDays')}</span>
                        <input className="c-input" type="number" min={1} max={60} value={questionDays} onChange={(e) => setQuestionDays(e.target.value)} />
                      </label>
                      <ErrorBox error={askQuestion.error} />
                      <button type="submit" className="secondary c-full" disabled={askQuestion.busy}>{t('forumAskQuestion')}</button>
                    </form>
                  </details>
                </>
              ) : (
                <div className="c-subbox">
                  <p className="small">{t('groundSignInPrompt')}</p>
                  <button type="button" className="secondary small" onClick={onNeedSignIn}>{t('signIn')}</button>
                </div>
              )}
            </div>
          )}

          {signedIn && (
            <details className="c-section">
              <summary>{t('forumNewThread')}</summary>
              <form onSubmit={(e) => void createThread.run(e)}>
                <div className="c-two">
                  <label className="c-field">
                    <span>{t('forumSubjectKind')}</span>
                    <select className="c-input" value={newSubjectKind} onChange={(e) => setNewSubjectKind(e.target.value as typeof newSubjectKind)}>
                      <option value="ISSUE">ISSUE</option>
                      <option value="WORK">WORK</option>
                      <option value="WARD">WARD</option>
                      <option value="LOCALITY">LOCALITY</option>
                    </select>
                  </label>
                  <label className="c-field">
                    <span>{t('forumSubjectId')}</span>
                    <input className="c-input" value={newSubjectId} onChange={(e) => setNewSubjectId(e.target.value)} placeholder="WARD-01" />
                  </label>
                </div>
                <label className="c-field">
                  <span>{t('forumThreadTitle')}</span>
                  <input className="c-input" required minLength={3} maxLength={300} value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
                </label>
                <ErrorBox error={createThread.error} />
                <button type="submit" className="c-full" disabled={createThread.busy}>{t('forumNewThread')}</button>
              </form>
            </details>
          )}
        </div>

        {/* Right: Ward Need Prioritization */}
        <div className="c-step-block">
          <h3>{t('needsTitle')}</h3>
          <p className="small muted">{t('needsHelp')}</p>
          <ErrorBox error={needs.error ?? supportNeed.error} onRetry={needs.reload} />
          {needs.loading && !needs.data && <Loading />}
          {!needs.loading && sortedNeeds.length === 0 && <p className="small muted">{t('noRecordsYet')}</p>}

          <ul className="c-list">
            {sortedNeeds.map((n) => (
              <li key={n.id} className="c-problem">
                <div>
                  <strong>{n.title}</strong>
                  <span className="small">{n.body}</span>
                  <small className="muted">{n.status} · {n.supporters} supporters · {fmtDate(n.createdAt, locale)}</small>
                </div>
                {endorsedNeeds[n.id] ? (
                  <span className="pill pill-ok">{t('needsSupported')}</span>
                ) : signedIn ? (
                  <button
                    type="button"
                    className="secondary small"
                    disabled={supportNeed.busy}
                    onClick={() => void supportNeed.run(n.id)}
                  >
                    {t('needsSupport')}
                  </button>
                ) : (
                  <button type="button" className="secondary small" onClick={onNeedSignIn}>{t('signIn')}</button>
                )}
              </li>
            ))}
          </ul>

          <div className="c-section">
            <h4>{t('needsPropose')}</h4>
            {!signedIn ? (
              <div className="c-subbox">
                <p className="small">{t('groundSignInPrompt')}</p>
                <button type="button" className="secondary small" onClick={onNeedSignIn}>{t('signIn')}</button>
              </div>
            ) : (
              <form onSubmit={(e) => void createNeed.run(e)}>
                <label className="c-field">
                  <span>{t('needsTitleInput')}</span>
                  <input className="c-input" required minLength={3} maxLength={240} value={needTitle} onChange={(e) => setNeedTitle(e.target.value)} />
                </label>
                <label className="c-field">
                  <span>{t('needsBodyInput')}</span>
                  <textarea className="c-input" rows={3} required minLength={5} maxLength={4000} value={needBody} onChange={(e) => setNeedBody(e.target.value)} />
                </label>
                <ErrorBox error={createNeed.error} />
                <button type="submit" className="c-full" disabled={createNeed.busy}>{t('needsPropose')}</button>
              </form>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// 2. Community Polls + Jan Sunwai Hearing Booking & Promises
// ---------------------------------------------------------------------------
interface PollQuestion {
  id: string;
  qEn: string;
  qHi: string;
  optionsEn: string[];
  optionsHi: string[];
}

interface CivicPoll {
  id: string;
  nodeId: string;
  publisherClass: 'GOVT' | 'PARTY' | 'SYSTEM';
  titleEn: string;
  titleHi: string;
  questions: PollQuestion[];
  closesAt: string;
  neutralityOk: boolean;
  status: string;
  createdByKind?: string;
  locationSource?: string;
  responseCount?: number;
  gpsVerifiedVotes?: number;
}

interface HearingRequestItem {
  id: string;
  nodeId: string;
  departmentName: string;
  titleEn: string;
  titleHi: string;
  topic: string;
  proposedPlace: string | null;
  preferredWindow: string | null;
  requestedDate?: string | null;
  requestedTimeSlot?: string | null;
  altDate?: string | null;
  altTimeSlot?: string | null;
  scheduledStart?: string | null;
  decisionNote?: string | null;
  status: string;
  supporters: number;
  createdAt: string;
}

const HEARING_TIME_SLOTS = ['10:00', '11:30', '14:00', '16:00'] as const;

export function PollsAndHearingsPage({
  area,
  signedIn,
  onPickAreaClick,
  onNeedSignIn
}: {
  area: Area | null;
  signedIn: boolean;
  onPickAreaClick?: () => void;
  onNeedSignIn: () => void;
}) {
  const { t, locale } = useCT();
  const nodeId = area?.id ?? 'D144';
  const polls = useAsync(() => get<{ polls: CivicPoll[] }>(`/api/v1/polls?nodeId=${encodeURIComponent(nodeId)}`), [nodeId]);
  const hearings = useAsync(
    () =>
      get<{ hearings: { id: string; titleEn: string; titleHi: string; hostTitle?: string; place: string; startsAt: string; status: string }[] }>(
        `/api/v1/public/hearings?nodeId=${encodeURIComponent(nodeId)}`
      ),
    [nodeId]
  );
  const hearingReqs = useAsync(
    () =>
      get<{ requests: HearingRequestItem[] }>(`/api/v1/public/hearings/requests?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );
  const entities = useAsync(
    () =>
      get<{ entities: Array<{ id: string; nameEn: string; nameHi: string }> }>(`/api/v1/public/entities?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );
  const promises = useAsync(
    () =>
      get<{ promises: { id: string; madeByKind: string; text: string; dueOn: string; status: string }[] }>(
        `/api/v1/public/promises?nodeId=${encodeURIComponent(nodeId)}`
      ),
    [nodeId]
  );

  const [answersByPoll, setAnswersByPoll] = useState<Record<string, Record<string, number>>>({});
  const [votedPoll, setVotedPoll] = useState<Record<string, boolean>>({});
  const [resultsByPoll, setResultsByPoll] = useState<Record<string, { totalResponses: number; counts: Record<string, Record<string, number>> }>>({});
  const [resultError, setResultError] = useState<unknown>(null);
  const [optInMsg, setOptInMsg] = useState<string | null>(null);

  // GPS-Primary Verification for Polls
  const [pollGps, setPollGps] = useState<{ lat: number; lng: number } | null>(null);
  const [pollGpsMsg, setPollGpsMsg] = useState<string | null>(null);

  // Open Community Poll state
  const [newPollTitle, setNewPollTitle] = useState('');
  const [newPollQuestion, setNewPollQuestion] = useState('');
  const [newPollOpts, setNewPollOpts] = useState<string[]>(['Option A / विकल्प क', 'Option B / विकल्प ख']);
  const [newPollDays, setNewPollDays] = useState('14');
  const [newPollOk, setNewPollOk] = useState(false);

  // Jan Sunwai Dept/Ministry Request state
  const [reqDeptId, setReqDeptId] = useState('');
  const [reqDeptCustom, setReqDeptCustom] = useState('');
  const [reqTitle, setReqTitle] = useState('');
  const [reqTopic, setReqTopic] = useState('');
  const [reqPlace, setReqPlace] = useState('');
  const [reqDate, setReqDate] = useState(() => new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10));
  const [reqTimeSlot, setReqTimeSlot] = useState('11:30');
  const [altDate, setAltDate] = useState('');
  const [altTimeSlot, setAltTimeSlot] = useState('');
  const [reqWindow, setReqWindow] = useState('Next Saturday 11:30 AM');
  const [reqSent, setReqSent] = useState(false);
  const [endorsedReqs, setEndorsedReqs] = useState<Record<string, boolean>>({});

  const slotsQuery = useAsync(
    () =>
      reqDate
        ? get<{ date: string; bookedSlots: string[]; availableSlots: string[] }>(
            `/api/v1/public/hearings/slots?nodeId=${encodeURIComponent(nodeId)}&date=${encodeURIComponent(reqDate)}`
          )
        : Promise.resolve({ date: '', bookedSlots: [], availableSlots: [...HEARING_TIME_SLOTS] }),
    [nodeId, reqDate]
  );

  const capturePollGps = () => {
    if (!navigator.geolocation) {
      setPollGpsMsg(t('locGpsUnsupported'));
      return;
    }
    setPollGpsMsg(t('locGpsWaiting'));
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords = { lat: Number(pos.coords.latitude.toFixed(6)), lng: Number(pos.coords.longitude.toFixed(6)) };
        setPollGps(coords);
        setPollGpsMsg(`${t('groundGpsLocked')} (${coords.lat}, ${coords.lng})`);
      },
      () => setPollGpsMsg(t('locGpsDenied')),
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  const createCommunityPoll = useAction(async (e: FormEvent) => {
    e.preventDefault();
    setNewPollOk(false);
    const cleanOpts = newPollOpts.map((o) => o.trim()).filter(Boolean);
    if (cleanOpts.length < 2) return;
    const days = Math.max(1, Math.min(90, Number(newPollDays) || 14));
    const closesAt = new Date(Date.now() + days * 86_400_000).toISOString();
    await post('/api/v1/poll/community', {
      nodeId,
      titleEn: newPollTitle.trim(),
      titleHi: newPollTitle.trim(),
      questions: [{ id: 'q1', qEn: newPollQuestion.trim(), qHi: newPollQuestion.trim(), optionsEn: cleanOpts, optionsHi: cleanOpts }],
      closesAt,
      locationSource: pollGps ? 'GPS' : 'MANUAL',
      ...(pollGps ? { location: pollGps } : {})
    });
    setNewPollTitle('');
    setNewPollQuestion('');
    setNewPollOpts(['', '']);
    setNewPollOk(true);
    polls.reload();
  });

  const submitVote = useAction(async (pollId: string) => {
    const answers = answersByPoll[pollId] ?? {};
    await post(`/api/v1/polls/${encodeURIComponent(pollId)}/responses`, {
      answers,
      locationSource: pollGps ? 'GPS' : 'AREA_SELECT',
      voterNodeId: nodeId,
      ...(pollGps ? { location: pollGps } : {})
    });
    setVotedPoll((v) => ({ ...v, [pollId]: true }));
    polls.reload();
  });

  const loadResults = useAction(async (pollId: string) => {
    setResultError(null);
    try {
      const r = await get<{ totalResponses: number; counts: Record<string, Record<string, number>> }>(
        `/api/v1/polls/${encodeURIComponent(pollId)}/results`
      );
      setResultsByPoll((m) => ({ ...m, [pollId]: r }));
    } catch (err) {
      setResultError(err);
    }
  });

  const toggleOptIn = useAction(async (cls: 'GOVT' | 'PARTY' | 'SYSTEM', optedIn: boolean) => {
    await put(`/api/v1/polls/optins/${cls}`, { optedIn });
    setOptInMsg(`${cls}: ${optedIn ? 'ON' : 'OFF'}`);
  });

  const submitHearingRequest = useAction(async (e: FormEvent) => {
    e.preventDefault();
    setReqSent(false);
    const chosenEnt = (entities.data?.entities ?? []).find((en) => en.id === reqDeptId);
    const departmentName = chosenEnt ? (locale === 'hi' ? chosenEnt.nameHi : chosenEnt.nameEn) : reqDeptCustom.trim() || 'District Administration';
    await post('/api/v1/public/hearings/requests', {
      nodeId,
      ...(reqDeptId ? { entityId: reqDeptId } : {}),
      departmentName,
      titleEn: reqTitle.trim(),
      titleHi: reqTitle.trim(),
      topic: reqTopic.trim(),
      ...(reqPlace.trim() ? { proposedPlace: reqPlace.trim() } : {}),
      ...(reqDate ? { requestedDate: reqDate } : {}),
      ...(reqTimeSlot ? { requestedTimeSlot: reqTimeSlot } : {}),
      ...(altDate ? { altDate } : {}),
      ...(altTimeSlot ? { altTimeSlot } : {}),
      ...(reqWindow.trim() ? { preferredWindow: reqWindow.trim() } : {})
    });
    setReqTitle('');
    setReqTopic('');
    setReqPlace('');
    setAltDate('');
    setAltTimeSlot('');
    setReqSent(true);
    slotsQuery.reload();
    hearingReqs.reload();
  });

  const endorseHearingRequest = useAction(async (id: string) => {
    await post(`/api/v1/public/hearings/requests/${encodeURIComponent(id)}/support`, {});
    setEndorsedReqs((prev) => ({ ...prev, [id]: true }));
    hearingReqs.reload();
  });

  return (
    <section id="polls" className="c-card c-card-polls" data-testid="polls-panel">
      <div className="c-spread">
        <div>
          <h2>{t('pollsTitle')} &amp; {t('hearingsTitle')}</h2>
          <p className="small muted">{t('pollsHelp')}</p>
        </div>
        {onPickAreaClick && (
          <button type="button" className="secondary small" onClick={onPickAreaClick}>{t('areaChange')}</button>
        )}
      </div>
      <div className="c-gps-bar" data-testid="poll-gps-bar">
        <div>
          <span className="small"><strong>{t('areaChosen')}:</strong> {area ? nameOf(area, locale) : 'D144'}</span>
          {' · '}
          <span className={`pill ${pollGps ? 'pill-ok' : 'pill-info'}`}>
            {pollGps ? t('locSourceGpsLocked') : t('pollVerifyAreaFallback')}
          </span>
          {pollGpsMsg && <div className="small muted">{pollGpsMsg}</div>}
        </div>
        <button type="button" className="c-btn-primary small" onClick={capturePollGps} data-testid="poll-gps-btn">
          {pollGps ? t('locResyncGps') : t('pollVerifyGps')}
        </button>
      </div>

      <div className="c-grid-2">
        {/* Left: Polls (Vote via GPS or Area + Open Community Poll) */}
        <div className="c-step-block">
          <h3>{t('pollsTitle')}</h3>
          <ErrorBox error={polls.error ?? submitVote.error ?? createCommunityPoll.error ?? resultError} onRetry={polls.reload} />
          {polls.loading && !polls.data && <Loading />}
          {!polls.loading && !polls.data?.polls.length && <p className="small muted">{t('noRecordsYet')}</p>}

          {(polls.data?.polls ?? []).map((poll) => {
            const qList = Array.isArray(poll.questions) ? poll.questions : [];
            const selectedMap = answersByPoll[poll.id] ?? {};
            const pollRes = resultsByPoll[poll.id];
            return (
              <div key={poll.id} className="c-card">
                <div className="c-spread">
                  <strong>{locale === 'hi' ? poll.titleHi : poll.titleEn}</strong>
                  <span className="pill pill-info">{poll.createdByKind === 'CITIZEN' ? 'CITIZEN' : poll.publisherClass} · {poll.status}</span>
                </div>
                <small className="muted">
                  Closes: {fmtDate(poll.closesAt, locale)}
                  {poll.responseCount !== undefined ? ` · Votes: ${poll.responseCount} (${poll.gpsVerifiedVotes ?? 0} GPS)` : ''}
                </small>

                {qList.map((q) => {
                  const opts = locale === 'hi' ? q.optionsHi : q.optionsEn;
                  return (
                    <fieldset key={q.id} className="c-section">
                      <legend className="small"><strong>{locale === 'hi' ? q.qHi : q.qEn}</strong></legend>
                      {opts.map((opt, idx) => (
                        <label key={idx} className="c-check c-check-plain small">
                          <input
                            type="radio"
                            name={`poll-${poll.id}-${q.id}`}
                            checked={selectedMap[q.id] === idx}
                            onChange={() =>
                              setAnswersByPoll((prev) => ({
                                ...prev,
                                [poll.id]: { ...(prev[poll.id] ?? {}), [q.id]: idx }
                              }))
                            }
                          />
                          <span>
                            {opt}
                            {pollRes && pollRes.counts[q.id] && (
                              <strong className="c-ml">({pollRes.counts[q.id]?.[String(idx)] ?? 0})</strong>
                            )}
                          </span>
                        </label>
                      ))}
                    </fieldset>
                  );
                })}

                {votedPoll[poll.id] ? (
                  <p className="ok small" role="status">{t('pollsVoted')}</p>
                ) : signedIn ? (
                  <button
                    type="button"
                    className="c-btn-primary c-full"
                    disabled={submitVote.busy || qList.some((q) => selectedMap[q.id] === undefined)}
                    onClick={() => void submitVote.run(poll.id)}
                  >
                    {t('pollsVote')} ({pollGps ? 'GPS' : nameOf(area ?? { nameEn: nodeId, nameHi: nodeId }, locale)})
                  </button>
                ) : (
                  <button type="button" className="secondary c-full" onClick={onNeedSignIn}>{t('signIn')}</button>
                )}

                <button
                  type="button"
                  className="secondary small c-full c-mt"
                  disabled={loadResults.busy}
                  onClick={() => void loadResults.run(poll.id)}
                >
                  {t('pollsViewResults')}
                </button>
              </div>
            );
          })}

          <div className="c-section">
            <h4>{t('pollCreateTitle')}</h4>
            {!signedIn ? (
              <div className="c-subbox">
                <p className="small">{t('groundSignInPrompt')}</p>
                <button type="button" className="secondary small" onClick={onNeedSignIn}>{t('signIn')}</button>
              </div>
            ) : (
              <form onSubmit={(e) => void createCommunityPoll.run(e)} data-testid="community-poll-form">
                <label className="c-field">
                  <span>{t('pollCreateTitleInput')}</span>
                  <input className="c-input" required minLength={3} maxLength={240} value={newPollTitle} onChange={(e) => setNewPollTitle(e.target.value)} />
                </label>
                <label className="c-field">
                  <span>{t('pollCreateQuestionInput')}</span>
                  <input className="c-input" required minLength={3} maxLength={400} value={newPollQuestion} onChange={(e) => setNewPollQuestion(e.target.value)} />
                </label>
                <div className="c-field">
                  <span>{t('pollCreateOptionsLabel')}</span>
                  {newPollOpts.map((opt, idx) => (
                    <input
                      key={idx}
                      className="c-input c-mt"
                      required
                      maxLength={200}
                      placeholder={`Option ${idx + 1}`}
                      value={opt}
                      onChange={(e) => {
                        const next = [...newPollOpts];
                        next[idx] = e.target.value;
                        setNewPollOpts(next);
                      }}
                    />
                  ))}
                  {newPollOpts.length < 5 && (
                    <button type="button" className="secondary small c-mt" onClick={() => setNewPollOpts([...newPollOpts, ''])}>
                      {t('pollCreateAddOption')}
                    </button>
                  )}
                </div>
                <label className="c-field">
                  <span>{t('pollCreateDays')}</span>
                  <input type="number" className="c-input" min={1} max={90} value={newPollDays} onChange={(e) => setNewPollDays(e.target.value)} />
                </label>
                {newPollOk && <p className="ok small" role="status">{t('pollCreateSuccess')}</p>}
                <button type="submit" className="c-btn-primary c-full" disabled={createCommunityPoll.busy} data-testid="community-poll-submit">
                  {t('pollCreateSubmit')}
                </button>
              </form>
            )}
          </div>

          {signedIn && (
            <div className="c-section">
              <h4>{t('pollsOptIns')}</h4>
              <ErrorBox error={toggleOptIn.error} />
              <div className="c-inline-form">
                {(['GOVT', 'PARTY', 'SYSTEM'] as const).map((cls) => (
                  <button key={cls} type="button" className="secondary small" onClick={() => void toggleOptIn.run(cls, true)}>
                    Opt-in {cls}
                  </button>
                ))}
              </div>
              {optInMsg && <p className="ok small">{optInMsg}</p>}
            </div>
          )}
        </div>

        {/* Right: Jan Sunwai Hearings + Citizen Dept/Ministry Jan Sunwai Requests (Speaking Slots Removed) & Promises */}
        <div className="c-step-block">
          <h3>{t('hearingsTitle')}</h3>
          <p className="small muted">{t('hearingsHelp')}</p>
          <ErrorBox error={hearings.error ?? hearingReqs.error ?? submitHearingRequest.error ?? endorseHearingRequest.error} />
          {!hearings.data?.hearings.length ? (
            <p className="small muted">{t('noRecordsYet')}</p>
          ) : (
            <ul className="c-list">
              {hearings.data.hearings.map((h) => (
                <li key={h.id} className="c-row-static">
                  <div className="c-spread">
                    <strong>{locale === 'hi' ? h.titleHi : h.titleEn}</strong>
                    <span className="pill pill-info">{h.status}</span>
                  </div>
                  <small className="muted">
                    {h.hostTitle ? `${h.hostTitle} · ` : ''}{h.place} · {fmtDate(h.startsAt, locale)}
                  </small>
                </li>
              ))}
            </ul>
          )}

          <div className="c-section">
            <h4>{t('hearingReqTitle')}</h4>
            <form onSubmit={(e) => void submitHearingRequest.run(e)} data-testid="hearing-request-form">
              <label className="c-field">
                <span>{t('hearingReqDept')}</span>
                <select className="c-input" value={reqDeptId} onChange={(e) => setReqDeptId(e.target.value)} data-testid="hearing-req-dept">
                  <option value="">{locale === 'hi' ? 'विभाग / मंत्रालय चुनें (या नीचे लिखें)' : 'Select Department / Ministry (or enter below)'}</option>
                  {(entities.data?.entities ?? []).map((en) => (
                    <option key={en.id} value={en.id}>{locale === 'hi' ? en.nameHi : en.nameEn}</option>
                  ))}
                </select>
              </label>
              {!reqDeptId && (
                <label className="c-field">
                  <input
                    className="c-input"
                    maxLength={200}
                    placeholder={locale === 'hi' ? 'कस्टम विभाग या मंत्रालय का नाम' : 'Custom Department / Ministry Name'}
                    value={reqDeptCustom}
                    onChange={(e) => setReqDeptCustom(e.target.value)}
                  />
                </label>
              )}
              <label className="c-field">
                <span>{t('hearingReqTitleInput')}</span>
                <input className="c-input" required minLength={3} maxLength={240} value={reqTitle} onChange={(e) => setReqTitle(e.target.value)} />
              </label>
              <label className="c-field">
                <span>{t('hearingReqTopicInput')}</span>
                <textarea className="c-input" rows={2} required minLength={5} maxLength={2000} value={reqTopic} onChange={(e) => setReqTopic(e.target.value)} />
              </label>
              <div className="c-two">
                <label className="c-field">
                  <span>{locale === 'hi' ? 'पसंदीदा दिनांक' : 'Preferred Date'}</span>
                  <input type="date" className="c-input" required value={reqDate} onChange={(e) => setReqDate(e.target.value)} data-testid="hearing-req-date" />
                </label>
                <label className="c-field">
                  <span>{locale === 'hi' ? 'उपलब्ध समय स्लॉट' : 'Time Slot (Live Availability)'}</span>
                  <select className="c-input" value={reqTimeSlot} onChange={(e) => setReqTimeSlot(e.target.value)} data-testid="hearing-req-slot">
                    {HEARING_TIME_SLOTS.map((slot) => {
                      const booked = (slotsQuery.data?.bookedSlots ?? []).includes(slot);
                      return (
                        <option key={slot} value={slot} disabled={booked}>
                          {slot} {booked ? (locale === 'hi' ? '(बुक)' : '(Booked)') : (locale === 'hi' ? '(उपलब्ध)' : '(Available)')}
                        </option>
                      );
                    })}
                  </select>
                </label>
              </div>
              <div className="c-two">
                <label className="c-field">
                  <span>{locale === 'hi' ? 'वैकल्पिक दिनांक (ऐच्छिक)' : 'Alternate Date (Optional)'}</span>
                  <input type="date" className="c-input" value={altDate} onChange={(e) => setAltDate(e.target.value)} />
                </label>
                <label className="c-field">
                  <span>{locale === 'hi' ? 'वैकल्पिक समय स्लॉट' : 'Alternate Slot'}</span>
                  <select className="c-input" value={altTimeSlot} onChange={(e) => setAltTimeSlot(e.target.value)}>
                    <option value="">{locale === 'hi' ? 'कोई नहीं' : 'None'}</option>
                    {HEARING_TIME_SLOTS.map((slot) => (
                      <option key={slot} value={slot}>{slot}</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="c-two">
                <label className="c-field">
                  <span>{t('hearingReqPlaceInput')}</span>
                  <input className="c-input" maxLength={300} value={reqPlace} onChange={(e) => setReqPlace(e.target.value)} />
                </label>
                <label className="c-field">
                  <span>{t('hearingReqWindowInput')}</span>
                  <input className="c-input" maxLength={120} value={reqWindow} onChange={(e) => setReqWindow(e.target.value)} />
                </label>
              </div>
              {reqSent && <p className="ok small" role="status">{t('hearingReqSent')}</p>}
              <button type="submit" className="c-full" disabled={submitHearingRequest.busy} data-testid="hearing-req-submit">
                {t('hearingReqSubmit')}
              </button>
            </form>
          </div>

          <div className="c-section">
            <h4>{t('hearingReqListTitle')}</h4>
            {!hearingReqs.data?.requests.length ? (
              <p className="small muted">{t('noRecordsYet')}</p>
            ) : (
              <ul className="c-list">
                {hearingReqs.data.requests.map((hr) => (
                  <li key={hr.id} className="c-problem">
                    <div>
                      <strong>{locale === 'hi' ? hr.titleHi : hr.titleEn}</strong>
                      <div className="small">{hr.topic}</div>
                      <small className="muted">
                        {hr.departmentName} · {hr.status} · {hr.supporters} supporters
                        {hr.proposedPlace ? ` · ${hr.proposedPlace}` : ''}
                      </small>
                    </div>
                    {endorsedReqs[hr.id] ? (
                      <span className="pill pill-ok">{t('hearingReqEndorsed')}</span>
                    ) : (
                      <button
                        type="button"
                        className="secondary small"
                        disabled={endorseHearingRequest.busy}
                        onClick={() => void endorseHearingRequest.run(hr.id)}
                      >
                        {t('hearingReqEndorse')}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="c-section">
            <h3>{t('promisesTitle')}</h3>
            <ErrorBox error={promises.error} />
            {!promises.data?.promises.length ? (
              <p className="small muted">{t('noRecordsYet')}</p>
            ) : (
              <ul className="c-list">
                {promises.data.promises.map((p) => (
                  <li key={p.id} className="c-row-static">
                    <span>{p.text}</span>
                    <small className="muted">{p.madeByKind} · {p.dueOn} · {p.status}</small>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// 3. Detailed Public Works, Portal Sync & Expandable Contractor Dossier
// ---------------------------------------------------------------------------
interface WorkDetailResponse {
  work: {
    id: string;
    contractNumber: string;
    titleEn: string;
    titleHi: string;
    nodeId: string;
    contractorId: string;
    contractorName: string;
    valueInr: number;
    awardedOn: string;
    completedOn: string | null;
    dlpMonths: number;
    fundSource: string | null;
    fundRef: string | null;
    sourcePortal?: string | null;
    sourceUrl?: string | null;
    siteLat?: number | null;
    siteLng?: number | null;
    status: string;
  };
  milestones: Array<{ id: string; name: string; dueOn: string; claimedPct: number; paidAmount: number }>;
  inspections: Array<{ id: string; inspectedAt: string; distanceM: number | null; progressPct: number; grade: string; notes: string }>;
  defects: Array<{ grievanceId: string; withinDlp: boolean }>;
}

interface ContractorProfileResponse {
  contractor: {
    id: string;
    legalName: string;
    grade: string;
    status: string;
    registrationNo?: string | null;
    cinGstMasked?: string | null;
    yearsActive?: number;
  };
  contracts?: Array<{
    id: string;
    contractNumber: string;
    titleEn: string;
    titleHi: string;
    nodeId: string;
    valueInr: number;
    awardedOn: string;
    dlpMonths: number;
    sourcePortal?: string | null;
    status: string;
  }>;
  penalties?: Array<{ id: string; contractId: string; clauseRef: string; amountInr: number; orderRef: string | null; status: string; createdAt: string }>;
  debarments?: Array<{ id: string; orderRef: string; effectiveFrom: string; effectiveTo: string; status: string }>;
  replies: Array<{ id: string; subjectKind: string; subjectId: string; body: string; createdAt: string }>;
}

export function WorksDirectoryPage({ area, onPickAreaClick }: { area: Area | null; onPickAreaClick?: () => void }) {
  const { t, locale } = useCT();
  const nodeId = area?.id ?? 'D144';
  const works = useAsync(
    () =>
      get<{
        works: Array<{
          id: string;
          contractNumber: string;
          titleEn: string;
          titleHi: string;
          contractorName: string;
          valueInr: number;
          sourcePortal?: string | null;
          status: string;
        }>;
      }>(`/api/v1/public/works?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );
  const areaContractors = useAsync(
    () =>
      get<{
        contractors: Array<{
          id: string;
          legalName: string;
          grade: string;
          status: string;
          contractsCount: number;
          totalValueInr: number;
          approvedPenaltiesInr: number;
          activeDebarments: number;
        }>;
      }>(`/api/v1/public/contractors?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dossierOpen, setDossierOpen] = useState(true);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const activeId = selectedId ?? works.data?.works[0]?.id ?? null;

  const detail = useAsync(
    () => (activeId ? get<WorkDetailResponse>(`/api/v1/public/works/${encodeURIComponent(activeId)}`) : Promise.resolve(null)),
    [activeId]
  );
  const ground = useAsync(
    async () => {
      if (!activeId) return null;
      const res = await get<{ tasks?: { verdictCount: number; realityScore: number | null; alertLevel: string; published: boolean }[] }>(
        `/api/v1/public/works/${encodeURIComponent(activeId)}/ground`
      );
      return res.tasks?.[0] ?? { verdictCount: 0, realityScore: null, alertLevel: 'INSUFFICIENT', published: false };
    },
    [activeId]
  );
  const contractorId = detail.data?.work.contractorId;
  const contractor = useAsync(
    () => (contractorId ? get<ContractorProfileResponse>(`/api/v1/public/contractors/${encodeURIComponent(contractorId)}`) : Promise.resolve(null)),
    [contractorId]
  );

  const syncPortals = useAction(async () => {
    setSyncMsg(null);
    try {
      const res = await post<{ recordsUpserted: number; syncedContracts: string[] }>('/api/v1/works/sync-portals', {
        nodeId,
        portals: ['EGRAMSWARAJ', 'PMGSY_OMMAS', 'GEM_CPP', 'STATE_PWD']
      });
      setSyncMsg(`${t('worksSyncSuccess')}: ${res.recordsUpserted} (${res.syncedContracts.join(', ')})`);
      works.reload();
      areaContractors.reload();
    } catch {
      works.reload();
      areaContractors.reload();
      setSyncMsg(t('worksSyncStaffNote'));
    }
  });

  const scorePct =
    ground.data?.published && ground.data.realityScore !== null
      ? Math.max(0, Math.min(100, Math.round(ground.data.realityScore)))
      : 0;

  return (
    <section id="works" className="c-card c-card-works" data-testid="works-panel">
      <div className="c-spread">
        <div>
          <h2>{t('worksTitle')}</h2>
          <p className="small muted">{t('worksHelp')}</p>
        </div>
        <div className="c-gap-sm">
          <button
            type="button"
            className="secondary small"
            disabled={syncPortals.busy}
            onClick={() => void syncPortals.run()}
            data-testid="works-sync-portals-btn"
          >
            {syncPortals.busy ? t('loading') : t('worksSyncPortals')}
          </button>
          {onPickAreaClick && (
            <button type="button" className="secondary small" onClick={onPickAreaClick}>{t('areaChange')}</button>
          )}
        </div>
      </div>
      <p className="small"><strong>{t('areaChosen')}:</strong> {area ? nameOf(area, locale) : 'D144'}</p>
      {syncMsg && <p className="ok small" role="status">{syncMsg}</p>}

      <div className="c-grid-2">
        <div className="c-step-block">
          <h3>{t('publicWorks')}</h3>
          <ErrorBox error={works.error} onRetry={works.reload} />
          {works.loading && !works.data && <Loading />}
          {!works.loading && !works.data?.works.length && <p className="small muted">{t('noRecordsYet')}</p>}
          <ul className="c-list">
            {works.data?.works.map((w) => (
              <li key={w.id}>
                <button
                  type="button"
                  className={`c-row${activeId === w.id ? ' on' : ''}`}
                  onClick={() => setSelectedId(w.id)}
                >
                  <span>
                    <strong>{w.contractNumber} · {locale === 'hi' ? w.titleHi : w.titleEn}</strong>
                    <small className="muted">
                      {w.contractorName} · ₹{w.valueInr.toLocaleString('en-IN')}
                      {w.sourcePortal ? ` · Portal: ${w.sourcePortal}` : ''}
                    </small>
                  </span>
                  <span className="pill pill-info">{w.status}</span>
                </button>
              </li>
            ))}
          </ul>

          {(areaContractors.data?.contractors.length ?? 0) > 0 && (
            <div className="c-section">
              <h4>{t('contractorProfile')} ({areaContractors.data?.contractors.length})</h4>
              <ul className="c-list">
                {areaContractors.data!.contractors.map((ctr) => (
                  <li key={ctr.id} className="c-row-static small">
                    <div className="c-spread">
                      <strong>{ctr.legalName} ({ctr.grade})</strong>
                      <span className={`pill ${ctr.status === 'DEBARRED' ? 'pill-warn' : 'pill-info'}`}>{ctr.status}</span>
                    </div>
                    <span className="muted">
                      {ctr.contractsCount} contracts · ₹{ctr.totalValueInr.toLocaleString('en-IN')}
                      {ctr.approvedPenaltiesInr > 0 ? ` · Penalties: ₹${ctr.approvedPenaltiesInr.toLocaleString('en-IN')}` : ''}
                      {ctr.activeDebarments > 0 ? ` · Debarred (${ctr.activeDebarments})` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="c-step-block">
          {!detail.data ? (
            <p className="small muted">{detail.loading ? t('loading') : t('worksSelectPrompt')}</p>
          ) : (
            <>
              <div className="c-spread">
                <h3>{detail.data.work.contractNumber}</h3>
                <a href="#ground" className="c-btn-primary small" data-testid="works-report-gps-link">
                  {t('worksReportGroundGps')}
                </a>
              </div>
              <p className="small"><strong>{locale === 'hi' ? detail.data.work.titleHi : detail.data.work.titleEn}</strong></p>
              <dl className="c-facts small">
                <dt>Status</dt><dd>{detail.data.work.status}</dd>
                <dt>Value</dt><dd>₹{detail.data.work.valueInr.toLocaleString('en-IN')}</dd>
                <dt>Awarded</dt><dd>{detail.data.work.awardedOn}</dd>
                {detail.data.work.completedOn && (<><dt>Completed</dt><dd>{detail.data.work.completedOn}</dd></>)}
                <dt>DLP</dt><dd>{detail.data.work.dlpMonths} months</dd>
                {detail.data.work.fundSource && (<><dt>Fund</dt><dd>{detail.data.work.fundSource} {detail.data.work.fundRef ? `(${detail.data.work.fundRef})` : ''}</dd></>)}
                {detail.data.work.sourcePortal && (<><dt>Govt Portal</dt><dd>{detail.data.work.sourcePortal}</dd></>)}
                {detail.data.work.siteLat !== undefined && detail.data.work.siteLat !== null && (
                  <><dt>Site GPS</dt><dd>{detail.data.work.siteLat}, {detail.data.work.siteLng}</dd></>
                )}
              </dl>

              {ground.data && (
                <div className="c-subbox">
                  <strong className="small">{t('groundScoreLabel')}: </strong>
                  <span className="small">
                    {ground.data.published && ground.data.realityScore !== null
                      ? `${scorePct}% (${ground.data.alertLevel})`
                      : `k < 3 (${ground.data.verdictCount} verdicts)`}
                  </span>
                  {ground.data.published && ground.data.realityScore !== null && (
                    <progress className="c-progress" value={scorePct} max={100} />
                  )}
                </div>
              )}

              {contractor.data && (
                <div className="c-dossier-box" data-testid="contractor-dossier-box">
                  <div className="c-spread">
                    <h4>{t('contractorDossier')}</h4>
                    <button type="button" className="link small" onClick={() => setDossierOpen((o) => !o)}>
                      {dossierOpen ? '▲' : '▼'}
                    </button>
                  </div>
                  <p className="small">
                    <strong>{contractor.data.contractor.legalName}</strong> · Grade: {contractor.data.contractor.grade} ·{' '}
                    <span className="pill pill-info">{contractor.data.contractor.status}</span>
                    {contractor.data.contractor.registrationNo ? ` · Reg: ${contractor.data.contractor.registrationNo}` : ''}
                    {contractor.data.contractor.cinGstMasked ? ` · ${contractor.data.contractor.cinGstMasked}` : ''}
                  </p>
                  {dossierOpen && (
                    <>
                      {(contractor.data.contracts?.length ?? 0) > 0 && (
                        <div className="c-section">
                          <strong className="small">{t('contractorContracts')} ({contractor.data.contracts!.length})</strong>
                          <ul className="c-list">
                            {contractor.data.contracts!.map((cw) => (
                              <li key={cw.id} className="c-row-static small">
                                <span>{cw.contractNumber} · ₹{cw.valueInr.toLocaleString('en-IN')} · {cw.status}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {(contractor.data.penalties?.length ?? 0) > 0 && (
                        <div className="c-section">
                          <strong className="small">{t('contractorPenalties')} ({contractor.data.penalties!.length})</strong>
                          <ul className="c-list">
                            {contractor.data.penalties!.map((pn) => (
                              <li key={pn.id} className="c-row-static small">
                                <span>{pn.clauseRef} · ₹{pn.amountInr.toLocaleString('en-IN')} · {pn.status}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {(contractor.data.debarments?.length ?? 0) > 0 && (
                        <div className="c-section">
                          <strong className="small">{t('contractorDebarments')} ({contractor.data.debarments!.length})</strong>
                          <ul className="c-list">
                            {contractor.data.debarments!.map((db) => (
                              <li key={db.id} className="c-row-static small">
                                <span>{db.orderRef} ({db.effectiveFrom} → {db.effectiveTo}) · {db.status}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {contractor.data.replies.map((r) => (
                        <p key={r.id} className="small muted">{r.subjectKind}: {r.body} ({fmtDate(r.createdAt, locale)})</p>
                      ))}
                    </>
                  )}
                </div>
              )}

              <div className="c-section">
                <h4>{t('worksMilestones')}</h4>
                {!detail.data.milestones.length ? <p className="small muted">{t('noRecordsYet')}</p> : (
                  <ul className="c-list">
                    {detail.data.milestones.map((m) => (
                      <li key={m.id} className="c-row-static small">
                        <strong>{m.name}</strong>
                        <span>Due: {m.dueOn} · {m.claimedPct}% · ₹{m.paidAmount.toLocaleString('en-IN')}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="c-section">
                <h4>{t('worksInspections')}</h4>
                {!detail.data.inspections.length ? <p className="small muted">{t('noRecordsYet')}</p> : (
                  <ul className="c-list">
                    {detail.data.inspections.map((ins) => (
                      <li key={ins.id} className="c-row-static small">
                        <strong>Grade: {ins.grade} ({ins.progressPct}%)</strong>
                        <span>{ins.notes}{ins.distanceM !== null ? ` · GPS offset: ${ins.distanceM}m` : ''}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {detail.data.defects.length > 0 && (
                <div className="c-section">
                  <h4>{t('worksDefects')}</h4>
                  <p className="small muted">{detail.data.defects.length} linked defect grievance(s)</p>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// 4. Employee / Officer / Contractor Lifecycle, Financials, Tips, Top 10 Issues + Commendations + Penalties
// ---------------------------------------------------------------------------
interface OfficialOverviewItem {
  oid: string;
  employeeCode: string;
  cadre: string;
  designationEn: string;
  designationHi: string;
  departmentEn: string;
  departmentHi: string;
  status: string;
  custodian: string;
  kpiCitizenRating: number;
  postingsCount: number;
  recordItemsCount: number;
  financialDisclosuresCount: number;
  latestFiscalYear: string | null;
  latestNetAssetsInr: number | null;
  publicTipsCount: number;
  verifiedTipsCount: number;
  metrics: {
    assignedCount: number;
    resolvedCount: number;
    slaMetCount: number;
    slaBreachedCount: number;
    avgResolutionHours: number | null;
    slaCompliancePct: number | null;
  } | null;
}

interface OfficialDossierResponse {
  official: {
    oid: string;
    employeeCode: string;
    cadre: string;
    designationEn: string;
    designationHi: string;
    departmentEn: string;
    departmentHi: string;
    status: string;
    custodian: string;
    joiningDate: string | null;
    kpiCitizenRating: number;
  };
  chainValid: boolean;
  metrics: {
    assignedCount: number;
    resolvedCount: number;
    slaMetCount: number;
    slaBreachedCount: number;
    avgResolutionHours: number | null;
    distinctCitizens: number;
    slaCompliancePct: number | null;
  } | null;
  postings: Array<{ id: string; officeRef: string; nodeId: string; fromDate: string; toDate: string | null; chargeType: string; orderRef: string }>;
  financialDisclosures: Array<{
    id: string;
    fiscalYear: string;
    immovableAssetsInr: number;
    movableAssetsInr: number;
    liabilitiesInr: number;
    annualIncomeInr: number;
    netWorthInr: number;
    propertySummary: string;
    businessInterests: string | null;
    declarationRef: string;
    verificationStatus: string;
  }>;
  publicTips: Array<{
    id: string;
    category: string;
    summary: string;
    reporterAlias: string | null;
    mediaIds: string[];
    status: string;
    reviewNote: string | null;
    createdAt: string;
  }>;
}

export function AccountabilityPage({
  area,
  signedIn,
  onPickAreaClick,
  onNeedSignIn
}: {
  area: Area | null;
  signedIn: boolean;
  onPickAreaClick?: () => void;
  onNeedSignIn: () => void;
}) {
  const { t, locale } = useCT();
  const nodeId = area?.id ?? 'D144';
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));

  const officialsData = useAsync(
    () =>
      get<{
        officials: OfficialOverviewItem[];
        topIssues: Array<{
          rank: number;
          source: string;
          issueKey: string;
          titleEn: string;
          titleHi: string;
          departmentEn: string;
          departmentHi: string;
          totalCount: number;
          overdueCount: number;
          resolvedCount: number;
        }>;
      }>(`/api/v1/public/officials?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );

  const [selectedOid, setSelectedOid] = useState<string | null>(null);
  const activeOid = selectedOid ?? officialsData.data?.officials[0]?.oid ?? null;
  const dossier = useAsync(
    () => (activeOid ? get<OfficialDossierResponse>(`/api/v1/public/officials/${encodeURIComponent(activeOid)}/dossier`) : Promise.resolve(null)),
    [activeOid]
  );

  // Public Citizen Information / Financial & Evidence Upload Tip on Official / Employee / Contractor
  const [tipCat, setTipCat] = useState<'UNDECLARED_ASSET' | 'DISPROPORTIONATE_WEALTH' | 'CONFLICT_OF_INTEREST' | 'BRIBERY_EVIDENCE' | 'SERVICE_LAPSE' | 'WORK_DEFECT' | 'COMMENDATION'>('UNDECLARED_ASSET');
  const [tipAlias, setTipAlias] = useState('');
  const [tipSummary, setTipSummary] = useState('');
  const [tipFiles, setTipFiles] = useState<Array<{ id: string; name: string }>>([]);
  const [tipUploading, setTipUploading] = useState(false);
  const [tipUploadErr, setTipUploadErr] = useState<unknown>(null);
  const [tipReceipt, setTipReceipt] = useState<string | null>(null);

  const handleTipFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    const chosen = Array.from(e.target.files ?? []).slice(0, 4);
    if (!chosen.length) return;
    setTipUploading(true);
    setTipUploadErr(null);
    try {
      const next: Array<{ id: string; name: string }> = [];
      for (const f of chosen) {
        const up = await uploadMedia(f, { purpose: 'OFFICIAL_TIP', anonymous: !signedIn });
        next.push({ id: up.id, name: f.name });
      }
      setTipFiles((prev) => [...prev, ...next].slice(0, 6));
    } catch (err) {
      setTipUploadErr(err);
    } finally {
      setTipUploading(false);
      e.target.value = '';
    }
  };

  const submitTip = useAction(async (e: FormEvent) => {
    e.preventDefault();
    if (!activeOid) return;
    setTipReceipt(null);
    const res = await post<{ id: string; receiptSecret: string }>(`/api/v1/public/officials/${encodeURIComponent(activeOid)}/tips`, {
      targetKind: 'OFFICIAL',
      nodeId,
      category: tipCat,
      summary: tipSummary,
      ...(tipAlias.trim() ? { reporterAlias: tipAlias.trim() } : {}),
      mediaIds: tipFiles.map((m) => m.id)
    });
    setTipSummary('');
    setTipAlias('');
    setTipFiles([]);
    setTipReceipt(res.receiptSecret);
    dossier.reload();
    officialsData.reload();
  });

  const commendations = useAsync(
    () =>
      get<{ commendations: Array<{ id: string; nodeId: string; officeId: string | null; note: string; createdAt: string }> }>(
        `/api/v1/public/commendations?nodeId=${encodeURIComponent(nodeId)}`
      ),
    [nodeId]
  );
  const offices = useAsync(
    () =>
      get<{ offices: Array<{ id: string; nameEn: string; nameHi: string }> }>(
        `/api/v1/public/offices?nodeId=${encodeURIComponent(nodeId)}`
      ),
    [nodeId]
  );
  const penalties = useAsync(
    () =>
      get<{
        entries: Array<{
          kind: string;
          amountPaise: number;
          orderReference: string;
          orderedOn: string;
          post: { titleEn: string; titleHi: string | null; officeEn: string | null; officeHi: string | null } | null;
          service: { nameEn: string; nameHi: string };
        }>;
      }>(`/api/v1/public/penalty-register?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );
  const geo = useAsync(
    () =>
      get<{ areas: Array<{ id: string; kind: string; code: string; nameEn: string; nameHi: string; overlapShare: number }> }>(
        `/api/v1/geo/resolve?nodeId=${encodeURIComponent(nodeId)}`
      ),
    [nodeId]
  );
  const charters = useAsync(
    () =>
      get<{ charters: Array<{ id: string; kind: string; version: number; textEn: string; textHi: string }> }>(
        '/api/v1/gov/charters'
      ),
    []
  );
  const compliance = useAsync(
    () =>
      get<{ month: string; rows: Array<{ kind: string; status: string; count: number; decidedOnTime: number }> }>(
        `/api/v1/public/compliance-report?month=${encodeURIComponent(month)}`
      ),
    [month]
  );
  const abuse = useAsync(
    () =>
      get<{ month: string; clusters: Array<{ detector: string; decision: string; count: number }>; labels: Array<{ label: string; count: number }> }>(
        `/api/v1/public/transparency/abuse?nodeId=${encodeURIComponent(nodeId)}&month=${encodeURIComponent(month)}`
      ),
    [nodeId, month]
  );

  const [officeId, setOfficeId] = useState('');
  const [note, setNote] = useState('');
  const [commSent, setCommSent] = useState(false);

  const [retalBody, setRetalBody] = useState('');
  const [retalSent, setRetalSent] = useState<string | null>(null);

  const sendCommendation = useAction(async (e: FormEvent) => {
    e.preventDefault();
    setCommSent(false);
    await post('/api/v1/pub/commendations', {
      nodeId,
      ...(officeId ? { officeId } : {}),
      note
    });
    setNote('');
    setCommSent(true);
    commendations.reload();
  });

  const sendRetaliation = useAction(async (e: FormEvent) => {
    e.preventDefault();
    const res = await post<{ id: string }>('/api/v1/retaliation/reports', { nodeId, body: retalBody });
    setRetalBody('');
    setRetalSent(`${t('retaliationSent')} (${res.id})`);
  });

  return (
    <section id="accountability" className="c-card c-card-acc" data-testid="accountability-panel">
      <div className="c-spread">
        <div>
          <h2>{t('officialsTitle')}</h2>
          <p className="small muted">{t('penaltyHelp')}</p>
        </div>
        {onPickAreaClick && (
          <button type="button" className="secondary small" onClick={onPickAreaClick}>{t('areaChange')}</button>
        )}
      </div>
      <div className="c-oversight-banner" data-testid="oversight-visibility-banner">
        <span>⚖️ {t('officialsOversightBadge')}</span>
        <span>·</span>
        <span>{t('areaChosen')}: {area ? nameOf(area, locale) : 'D144'}</span>
      </div>

      {/* Employee / Officer Full Lifecycle + KPIs + Financial Disclosures + Evidence Uploads */}
      <div className="c-grid-2" data-testid="officials-lifecycle-section">
        <div className="c-step-block">
          <h3>{t('officialsTitle')}</h3>
          <ErrorBox error={officialsData.error} onRetry={officialsData.reload} />
          {officialsData.loading && !officialsData.data && <Loading />}
          {!officialsData.loading && !officialsData.data?.officials.length ? (
            <p className="small muted">{t('noRecordsYet')}</p>
          ) : (
            <ul className="c-list">
              {(officialsData.data?.officials ?? []).map((off) => (
                <li key={off.oid}>
                  <button
                    type="button"
                    className={`c-row${activeOid === off.oid ? ' on' : ''}`}
                    onClick={() => setSelectedOid(off.oid)}
                    data-testid={`official-row-${off.employeeCode}`}
                  >
                    <span>
                      <strong>{off.employeeCode} · {locale === 'hi' ? off.designationHi : off.designationEn}</strong>
                      <small className="muted">
                        {locale === 'hi' ? off.departmentHi : off.departmentEn} ({off.cadre}) · KPI Rating: {off.kpiCitizenRating.toFixed(1)}★
                        {off.metrics?.slaCompliancePct !== null && off.metrics?.slaCompliancePct !== undefined
                          ? ` · SLA: ${off.metrics.slaCompliancePct}%`
                          : ''}
                      </small>
                    </span>
                    <span className="pill pill-info">{off.financialDisclosuresCount} Disclosures</span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {/* Top 10 Reported Issues Driving Employee Workflow */}
          {(officialsData.data?.topIssues.length ?? 0) > 0 && (
            <div className="c-section" data-testid="accountability-top-issues">
              <h4>{t('transTopIssues')}</h4>
              <div className="c-table-wrap">
                <table className="c-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Issue</th>
                      <th>Total</th>
                      <th>Overdue</th>
                    </tr>
                  </thead>
                  <tbody>
                    {officialsData.data!.topIssues.map((iss) => (
                      <tr key={`${iss.source}-${iss.issueKey}`}>
                        <td><span className="c-rank-badge">{iss.rank}</span></td>
                        <td>
                          <strong>{locale === 'hi' ? iss.titleHi : iss.titleEn}</strong>
                          <div className="small muted">{iss.source} · {locale === 'hi' ? iss.departmentHi : iss.departmentEn}</div>
                        </td>
                        <td><strong>{iss.totalCount}</strong></td>
                        <td>{iss.overdueCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        <div className="c-step-block">
          {!dossier.data ? (
            <p className="small muted">{dossier.loading ? t('loading') : t('noRecordsYet')}</p>
          ) : (
            <>
              <div className="c-spread">
                <h3>{dossier.data.official.employeeCode} · {locale === 'hi' ? dossier.data.official.designationHi : dossier.data.official.designationEn}</h3>
                <span className={`pill ${dossier.data.chainValid ? 'pill-ok' : 'pill-warn'}`}>
                  {dossier.data.chainValid ? 'SHA-256 Vault Verified ✓' : 'Hash Alert'}
                </span>
              </div>
              <p className="small muted">
                {dossier.data.official.cadre} · {dossier.data.official.custodian}
                {dossier.data.official.joiningDate ? ` · Joined: ${dossier.data.official.joiningDate}` : ''}
              </p>

              <h4>{t('officialsKpis')}</h4>
              <div className="c-kpi-grid">
                <div className="c-kpi">
                  <div className="c-kpi-val">{dossier.data.metrics?.assignedCount ?? 0}</div>
                  <div className="c-kpi-lbl">Assigned</div>
                </div>
                <div className="c-kpi">
                  <div className="c-kpi-val">{dossier.data.metrics?.resolvedCount ?? 0}</div>
                  <div className="c-kpi-lbl">Resolved</div>
                </div>
                <div className="c-kpi">
                  <div className="c-kpi-val">{dossier.data.metrics?.slaCompliancePct ?? 100}%</div>
                  <div className="c-kpi-lbl">SLA Compliance</div>
                </div>
                <div className="c-kpi">
                  <div className="c-kpi-val">{dossier.data.official.kpiCitizenRating.toFixed(1)}★</div>
                  <div className="c-kpi-lbl">Citizen Score</div>
                </div>
              </div>

              <div className="c-section">
                <h4>{t('officialsPostings')}</h4>
                <ul className="c-list">
                  {dossier.data.postings.map((p) => (
                    <li key={p.id} className="c-row-static small">
                      <strong>{p.officeRef} ({p.nodeId})</strong>
                      <span className="muted">{p.fromDate} → {p.toDate ?? 'Present'} · {p.chargeType} · {p.orderRef}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="c-section" data-testid="official-financial-disclosures">
                <h4>{t('officialsDisclosures')}</h4>
                {!dossier.data.financialDisclosures.length ? (
                  <p className="small muted">{t('noRecordsYet')}</p>
                ) : (
                  <div className="c-table-wrap">
                    <table className="c-table">
                      <thead>
                        <tr>
                          <th>FY</th>
                          <th>Immovable</th>
                          <th>Movable</th>
                          <th>Liabilities</th>
                          <th>Income</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {dossier.data.financialDisclosures.map((fd) => (
                          <tr key={fd.id}>
                            <td><strong>{fd.fiscalYear}</strong></td>
                            <td>₹{fd.immovableAssetsInr.toLocaleString('en-IN')}</td>
                            <td>₹{fd.movableAssetsInr.toLocaleString('en-IN')}</td>
                            <td>₹{fd.liabilitiesInr.toLocaleString('en-IN')}</td>
                            <td>₹{fd.annualIncomeInr.toLocaleString('en-IN')}</td>
                            <td>
                              <span className={`pill ${fd.verificationStatus === 'CAG_FLAGGED' ? 'pill-warn' : 'pill-ok'}`}>
                                {fd.verificationStatus}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="c-section">
                <h4>{t('officialsTipTitle')}</h4>
                <form onSubmit={(e) => void submitTip.run(e)} data-testid="official-tip-form">
                  <div className="c-two">
                    <label className="c-field">
                      <span>{t('officialsTipCategory')}</span>
                      <select className="c-input" value={tipCat} onChange={(e) => setTipCat(e.target.value as typeof tipCat)}>
                        <option value="UNDECLARED_ASSET">Undeclared Asset / Benami Property</option>
                        <option value="DISPROPORTIONATE_WEALTH">Disproportionate Wealth</option>
                        <option value="CONFLICT_OF_INTEREST">Conflict of Interest</option>
                        <option value="BRIBERY_EVIDENCE">Bribery Evidence / Sting Proof</option>
                        <option value="SERVICE_LAPSE">Citizen Service / Delay Lapse</option>
                        <option value="WORK_DEFECT">Contract / Work Collusion</option>
                        <option value="COMMENDATION">Exemplary Service Commendation</option>
                      </select>
                    </label>
                    <label className="c-field">
                      <span>{t('officialsTipAlias')}</span>
                      <input className="c-input" maxLength={100} value={tipAlias} onChange={(e) => setTipAlias(e.target.value)} />
                    </label>
                  </div>
                  <label className="c-field">
                    <span>{t('officialsTipBody')}</span>
                    <textarea className="c-input" rows={2} required minLength={5} maxLength={3000} value={tipSummary} onChange={(e) => setTipSummary(e.target.value)} />
                  </label>
                  <label className="c-field">
                    <span>{t('officialsTipFiles')}</span>
                    <input
                      type="file"
                      className="c-input"
                      accept="application/pdf,image/jpeg,image/png,image/webp,video/mp4,video/webm"
                      multiple
                      disabled={tipUploading}
                      data-testid="official-tip-files"
                      onChange={(e) => void handleTipFiles(e)}
                    />
                    {tipFiles.length > 0 && (
                      <div className="c-media-chips">
                        {tipFiles.map((tf) => (
                          <span key={tf.id} className="c-media-chip">{tf.name}</span>
                        ))}
                      </div>
                    )}
                  </label>
                  <ErrorBox error={submitTip.error ?? tipUploadErr} />
                  {tipReceipt && (
                    <p className="ok small" role="status">
                      {t('officialsTipSent')} <code>{tipReceipt}</code>
                    </p>
                  )}
                  <button type="submit" className="c-btn-primary c-full" disabled={submitTip.busy || tipUploading} data-testid="official-tip-submit">
                    {t('officialsTipSubmit')}
                  </button>
                </form>

                {dossier.data.publicTips.length > 0 && (
                  <ul className="c-list c-mt">
                    {dossier.data.publicTips.map((tp) => (
                      <li key={tp.id} className="c-row-static small">
                        <div className="c-spread">
                          <strong>{tp.category}</strong>
                          <span className="pill pill-info">{tp.status} ({tp.mediaIds.length} docs)</span>
                        </div>
                        <span>{tp.summary}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      <div className="c-grid-2">
        {/* Staff Commendations */}
        <div className="c-step-block">
          <h3>{t('commendationsTitle')}</h3>
          <p className="small muted">{t('commendationsHelp')}</p>
          <ErrorBox error={commendations.error ?? sendCommendation.error} />
          {!commendations.data?.commendations.length ? (
            <p className="small muted">{t('noRecordsYet')}</p>
          ) : (
            <ul className="c-list">
              {commendations.data.commendations.map((c) => (
                <li key={c.id} className="c-row-static">
                  <span>{c.note}</span>
                  <small className="muted">{c.nodeId} · {fmtDate(c.createdAt, locale)}</small>
                </li>
              ))}
            </ul>
          )}

          <div className="c-section">
            {!signedIn ? (
              <div className="c-subbox">
                <p className="small">{t('groundSignInPrompt')}</p>
                <button type="button" className="secondary small" onClick={onNeedSignIn}>{t('signIn')}</button>
              </div>
            ) : (
              <form onSubmit={(e) => void sendCommendation.run(e)}>
                <label className="c-field">
                  <span>{t('commendationOffice')}</span>
                  <select className="c-input" value={officeId} onChange={(e) => setOfficeId(e.target.value)}>
                    <option value="">All offices ({nodeId})</option>
                    {(offices.data?.offices ?? []).map((o) => (
                      <option key={o.id} value={o.id}>{nameOf(o, locale)}</option>
                    ))}
                  </select>
                </label>
                <label className="c-field">
                  <span>{t('commendationNote')}</span>
                  <textarea className="c-input" rows={2} required minLength={5} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
                </label>
                {commSent && <p className="ok small" role="status">{t('commendationSent')}</p>}
                <button type="submit" className="c-full" disabled={sendCommendation.busy}>{t('commendationSubmit')}</button>
              </form>
            )}
          </div>
        </div>

        {/* Statutory Penalty Register */}
        <div className="c-step-block">
          <h3>{t('penaltyTitle')}</h3>
          <p className="small muted">{t('penaltyHelp')}</p>
          <ErrorBox error={penalties.error} />
          {!penalties.data?.entries.length ? (
            <p className="small muted">{t('noRecordsYet')}</p>
          ) : (
            <ul className="c-list">
              {penalties.data.entries.map((e, i) => (
                <li key={`${e.orderReference}-${i}`} className="c-row-static">
                  <div>
                    <strong>{e.kind} · ₹{(e.amountPaise / 100).toLocaleString('en-IN')}</strong>
                    <br />
                    <small className="muted">
                      {nameOf(e.service, locale)} · {e.orderReference} ({e.orderedOn})
                      {e.post ? ` · ${e.post.titleEn}` : ''}
                    </small>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Geo Electoral Overlay + Governance Charters + Compliance / Anti-Retaliation */}
      <div className="c-grid-2">
        <div className="c-step-block">
          <h3>{t('geoOverlayTitle')}</h3>
          <ErrorBox error={geo.error ?? charters.error} />
          {(geo.data?.areas ?? []).length > 0 && (
            <ul className="c-list">
              {geo.data!.areas.map((a) => (
                <li key={a.id} className="c-row-static small">
                  <strong>{a.kind} · {nameOf(a, locale)}</strong>
                  <span className="muted">{a.code} ({Math.round(a.overlapShare * 100)}%)</span>
                </li>
              ))}
            </ul>
          )}
          {(charters.data?.charters ?? []).map((ch) => (
            <details key={ch.id} className="c-section">
              <summary>{ch.kind} Charter v{ch.version}</summary>
              <p className="small">{locale === 'hi' ? ch.textHi : ch.textEn}</p>
            </details>
          ))}
        </div>

        <div className="c-step-block">
          <div className="c-spread">
            <h3>{t('complianceTitle')}</h3>
            <input
              type="month"
              className="c-input small"
              aria-label={t('complianceMonth')}
              value={month}
              onChange={(e) => /^\d{4}-\d{2}$/.test(e.target.value) && setMonth(e.target.value)}
            />
          </div>
          <ErrorBox error={compliance.error ?? abuse.error} />
          <p className="small">
            <strong>Legal Orders ({month}):</strong> {compliance.data?.rows.length ?? 0} categories ·{' '}
            <strong>Abuse Clusters:</strong> {abuse.data?.clusters?.length ?? 0}
          </p>

          <div className="c-section">
            <h4>{t('retaliationTitle')}</h4>
            <p className="small muted">{t('retaliationHelp')}</p>
            {!signedIn ? (
              <button type="button" className="secondary small" onClick={onNeedSignIn}>{t('signIn')}</button>
            ) : (
              <form onSubmit={(e) => void sendRetaliation.run(e)}>
                <textarea
                  className="c-input"
                  rows={2}
                  required
                  minLength={10}
                  maxLength={5000}
                  value={retalBody}
                  onChange={(e) => setRetalBody(e.target.value)}
                />
                <ErrorBox error={sendRetaliation.error} />
                {retalSent && <p className="ok small" role="status">{retalSent}</p>}
                <button type="submit" className="danger c-full" disabled={sendRetaliation.busy}>{t('retaliationSubmit')}</button>
              </form>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// 5. Citizen Representative Contact Request Consent Decisions (for My Portal tab)
// ---------------------------------------------------------------------------
export function ContactRequestsBox({ signedIn }: { signedIn: boolean }) {
  const { t } = useCT();
  const reqs = useAsync(
    () =>
      signedIn
        ? get<{ requests: Array<{ id: string; referenceCode: string; subject: string; purpose: string; decision: string }> }>(
            '/api/v1/citizen/contact-requests'
          )
        : Promise.resolve({ requests: [] }),
    [signedIn]
  );
  const decide = useAction(async (id: string, decision: 'GRANTED' | 'DENIED') => {
    await post(`/api/v1/citizen/contact-requests/${encodeURIComponent(id)}/decide`, { decision });
    reqs.reload();
  });
  if (!signedIn || !reqs.data?.requests.length) return null;
  return (
    <div className="c-section">
      <h3>{t('contactReqTitle')}</h3>
      <p className="small muted">{t('contactReqHelp')}</p>
      <ErrorBox error={reqs.error ?? decide.error} />
      <ul className="c-list">
        {reqs.data.requests.map((r) => (
          <li key={r.id} className="c-row-static small">
            <div>
              <strong>{r.referenceCode} · {r.subject}</strong>
              <br />
              <span className="muted">{r.purpose} · {r.decision}</span>
            </div>
            {r.decision === 'PENDING' && (
              <div className="c-inline-form">
                <button type="button" className="secondary small" onClick={() => void decide.run(r.id, 'GRANTED')}>Approve</button>
                <button type="button" className="danger small" onClick={() => void decide.run(r.id, 'DENIED')}>Deny</button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
