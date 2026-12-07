import React, { useMemo, useState } from 'react';
import { get, post } from '../api';
import { Dialog, Empty, ErrorBox, Field, Pill, useAction, useAsync } from '../components';
import type { Capabilities } from '../types';

const RESPONDER_ACTIONS = [
  { kind: 'ACCEPT', label: 'Accept Task' },
  { kind: 'ACKNOWLEDGE', label: 'Acknowledge' },
  { kind: 'START_PROCESSING', label: 'Start Processing' },
  { kind: 'REQUEST_INFO', label: 'Request Citizen Info' },
  { kind: 'FORWARD', label: 'Forward to Officer / Dept' },
  { kind: 'ESCALATE', label: 'Escalate Tier' },
  { kind: 'REQUEST_EXTENSION', label: 'Request SLA Extension' },
  { kind: 'APPROVE_EXTENSION', label: 'Approve SLA Extension' },
  { kind: 'SUBMIT_RESPONSE', label: 'Submit Official Response' },
  { kind: 'RESOLVE', label: 'Resolve (Geofence Checked)' },
  { kind: 'RETURN_REJECT', label: 'Return / Reject' },
  { kind: 'CLOSE', label: 'Close Case' }
] as const;

function asList(v: unknown): any[] {
  return Array.isArray(v) ? v : [];
}

function statusTone(state?: string): 'ok' | 'warn' | 'off' | 'info' {
  const s = (state || '').toUpperCase();
  if (s === 'RESOLVED' || s === 'CLOSED' || s === 'COMPLETED') return 'ok';
  if (s.includes('ESCALAT') || s.includes('OVERDUE') || s.includes('REJECT')) return 'warn';
  if (s.includes('PENDING') || s.includes('INFO')) return 'info';
  return 'info';
}

export function CaseInboxPage({ nodeId }: { nodeId: string; caps?: Capabilities; myUserId?: string }) {
  const act = useAction();
  const [bucket, setBucket] = useState<'mine' | 'unassigned' | 'teamActive'>('mine');
  const [search, setSearch] = useState('');
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);

  const [actionKind, setActionKind] = useState<string>('SUBMIT_RESPONSE');
  const [comment, setComment] = useState('');
  const [targetUserId, setTargetUserId] = useState('');
  const [targetEntityId, setTargetEntityId] = useState('');
  const [extendHours, setExtendHours] = useState<number>(24);
  const [officerLat, setOfficerLat] = useState<string>('28.6139');
  const [officerLng, setOfficerLng] = useState<string>('77.2090');
  const [exceptionReason, setExceptionReason] = useState('');

  const inboxQ = useAsync(
    () => get<any>(`/api/v1/case/inbox?nodeId=${encodeURIComponent(nodeId)}`),
    [nodeId]
  );

  const detailQ = useAsync(
    () =>
      selectedTaskId
        ? get<any>(`/api/v1/case/tasks/${encodeURIComponent(selectedTaskId)}`)
        : Promise.resolve(null),
    [selectedTaskId]
  );

  const mine = asList(inboxQ.data?.mine);
  const unassigned = asList(inboxQ.data?.unassigned);
  const teamActive = asList(inboxQ.data?.teamActive);

  const rows = useMemo(() => {
    const base = bucket === 'mine' ? mine : bucket === 'unassigned' ? unassigned : teamActive;
    const q = search.trim().toLowerCase();
    if (!q) return base;
    return base.filter((t) =>
      [t.trackingNo, t.tracking_no, t.id, t.subject, t.title, t.workflowState, t.latestResponseSummary]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q))
    );
  }, [bucket, mine, unassigned, teamActive, search]);

  const executeAction = () =>
    act.run(async () => {
      if (!selectedTaskId) return;
      const body: Record<string, unknown> = {
        actionKind,
        comment: comment.trim() || undefined
      };
      if (actionKind === 'FORWARD' || actionKind === 'ESCALATE') {
        if (targetUserId.trim()) body.targetUserId = targetUserId.trim();
        if (targetEntityId.trim()) body.targetEntityId = targetEntityId.trim();
      }
      if (actionKind === 'REQUEST_EXTENSION' || actionKind === 'APPROVE_EXTENSION') {
        body.extendHours = Number(extendHours) || 24;
      }
      if (actionKind === 'RESOLVE') {
        if (officerLat && officerLng) {
          body.officerLat = Number(officerLat);
          body.officerLng = Number(officerLng);
        }
        if (exceptionReason.trim()) body.exceptionReason = exceptionReason.trim();
      }
      await post(`/api/v1/case/tasks/${encodeURIComponent(selectedTaskId)}/action`, body);
      setComment('');
      setExceptionReason('');
      await Promise.all([detailQ.reload(), inboxQ.reload()]);
    });

  const claimTask = (taskId: string) =>
    act.run(async () => {
      await post(`/api/v1/case/tasks/${encodeURIComponent(taskId)}/action`, {
        actionKind: 'ACCEPT',
        comment: 'Claimed from unassigned queue'
      });
      inboxQ.reload();
      setSelectedTaskId(taskId);
    });

  const detail = detailQ.data;
  const task = detail?.task;
  const workflow = detail?.workflow;
  const timeline = asList(detail?.timeline);
  const geofenceEvents = asList(detail?.geofenceEvents);

  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h2>Officer Case Inbox & Responder Action Workspace</h2>
          <p className="muted">
            Full lifecycle handling: accept, process, request citizen clarification, forward/escalate, SLA extensions, and geofence-verified closure.
          </p>
        </div>
        <button className="btn" onClick={() => inboxQ.reload()}>Refresh Inbox</button>
      </div>

      <ErrorBox error={act.error || inboxQ.error || detailQ.error} />

      <div className="row" style={{ justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div className="row" style={{ gap: 8 }}>
          <button className={`btn ${bucket === 'mine' ? 'primary' : ''}`} onClick={() => setBucket('mine')}>
            My Queue ({mine.length})
          </button>
          <button className={`btn ${bucket === 'unassigned' ? 'primary' : ''}`} onClick={() => setBucket('unassigned')}>
            Unassigned Pool ({unassigned.length})
          </button>
          <button className={`btn ${bucket === 'teamActive' ? 'primary' : ''}`} onClick={() => setBucket('teamActive')}>
            Team / Active Hierarchy ({teamActive.length})
          </button>
        </div>
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search tracking no (e.g. NP-D144-900007), subject, state..."
          style={{ minWidth: 300 }}
        />
      </div>

      <div className="card">
        {rows.length === 0 ? (
          <Empty message={`No tasks in "${bucket}" queue under scope ${nodeId}.`} />
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Case / Tracking ID</th>
                <th>Subject & Latest Response</th>
                <th>Workflow State</th>
                <th>Priority / SLA</th>
                <th>Assignee</th>
                <th>Open Workspace</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t: any) => {
                const tid = t.id || t.taskId;
                return (
                  <tr key={tid}>
                    <td>
                      <code>{t.trackingNo || t.tracking_no || tid}</code>
                      {t.slaExtensionCount > 0 && (
                        <div className="muted" style={{ fontSize: 11 }}>
                          SLA Extensions: {t.slaExtensionCount}
                        </div>
                      )}
                    </td>
                    <td>
                      <div><strong>{t.subject || t.title || 'Citizen Case Task'}</strong></div>
                      {t.latestResponseSummary && (
                        <div className="muted" style={{ fontSize: 12 }}>{t.latestResponseSummary}</div>
                      )}
                    </td>
                    <td>
                      <Pill tone={statusTone(t.workflowState || t.status)}>
                        {t.workflowState || t.status || 'OPEN'}
                      </Pill>
                    </td>
                    <td>
                      <Pill tone={t.priority === 'HIGH' || t.priority === 'CRITICAL' ? 'warn' : 'info'}>
                        {t.priority || 'NORMAL'}
                      </Pill>
                      {t.dueAt && <div className="muted" style={{ fontSize: 11 }}>Due: {String(t.dueAt).slice(0, 16)}</div>}
                    </td>
                    <td>{t.assigneeUsername || t.assigneeId || <span className="muted">Unassigned</span>}</td>
                    <td className="row" style={{ gap: 6 }}>
                      <button className="btn primary" onClick={() => setSelectedTaskId(tid)}>
                        Open Case
                      </button>
                      {bucket === 'unassigned' && (
                        <button className="btn" disabled={act.busy} onClick={() => claimTask(tid)}>
                          Claim
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <Dialog
        open={Boolean(selectedTaskId)}
        title={`Case Workspace: ${task?.trackingNo || task?.tracking_no || selectedTaskId || ''}`}
        onClose={() => setSelectedTaskId(null)}
      >
        {detail && (
          <div className="stack">
            <div className="grid2">
              <div><strong>Subject:</strong> {task?.subject || task?.title || '-'}</div>
              <div>
                <strong>Workflow State:</strong>{' '}
                <Pill tone={statusTone(workflow?.state || task?.workflowState || task?.status)}>
                  {workflow?.state || task?.workflowState || task?.status}
                </Pill>
              </div>
              <div><strong>Scope Node:</strong> <code>{task?.nodeId || nodeId}</code></div>
              <div><strong>Extensions Used:</strong> {workflow?.slaExtensionCount ?? task?.slaExtensionCount ?? 0}</div>
            </div>

            {task?.latestResponseSummary && (
              <div className="card" style={{ padding: 10 }}>
                <strong>Latest Official Response:</strong> {task.latestResponseSummary}
              </div>
            )}

            <div className="card stack" style={{ padding: 12 }}>
              <h4>Execute Responder Action</h4>
              <div className="grid2">
                <Field label="Action">
                  <select value={actionKind} onChange={(e) => setActionKind(e.target.value)}>
                    {RESPONDER_ACTIONS.map((a) => (
                      <option key={a.kind} value={a.kind}>{a.label}</option>
                    ))}
                  </select>
                </Field>
                {(actionKind === 'REQUEST_EXTENSION' || actionKind === 'APPROVE_EXTENSION') && (
                  <Field label="Extension Duration (Hours)">
                    <input type="number" min={1} max={720} value={extendHours} onChange={(e) => setExtendHours(Number(e.target.value))} />
                  </Field>
                )}
              </div>

              {(actionKind === 'FORWARD' || actionKind === 'ESCALATE') && (
                <div className="grid2">
                  <Field label="Target Officer User ID (Optional)">
                    <input value={targetUserId} onChange={(e) => setTargetUserId(e.target.value)} placeholder="Officer UUID or username" />
                  </Field>
                  <Field label="Target Department / Entity ID (Optional)">
                    <input value={targetEntityId} onChange={(e) => setTargetEntityId(e.target.value)} placeholder="Department / Ministry entity ID" />
                  </Field>
                </div>
              )}

              {actionKind === 'RESOLVE' && (
                <div className="grid3">
                  <Field label="Responder GPS Latitude">
                    <input value={officerLat} onChange={(e) => setOfficerLat(e.target.value)} placeholder="28.6139" />
                  </Field>
                  <Field label="Responder GPS Longitude">
                    <input value={officerLng} onChange={(e) => setOfficerLng(e.target.value)} placeholder="77.2090" />
                  </Field>
                  <Field label="Geofence Exception Reason (if outside radius)">
                    <input value={exceptionReason} onChange={(e) => setExceptionReason(e.target.value)} placeholder="Remote verification / HQ closure" />
                  </Field>
                </div>
              )}

              <Field label="Official Remarks / Citizen Response Note">
                <textarea
                  rows={3}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder="Enter verified inspection details, directions, or response summary..."
                />
              </Field>
              <button className="btn primary" disabled={act.busy || !comment.trim()} onClick={executeAction}>
                Submit Action ({actionKind})
              </button>
            </div>

            {geofenceEvents.length > 0 && (
              <div>
                <h4>Geofence Closure Verifications ({geofenceEvents.length})</h4>
                <table className="table">
                  <thead><tr><th>Result</th><th>Distance (m)</th><th>Exception Status</th><th>When</th></tr></thead>
                  <tbody>
                    {geofenceEvents.map((g: any) => (
                      <tr key={g.id}>
                        <td><Pill tone={g.withinGeofence ? 'ok' : 'warn'}>{g.withinGeofence ? 'IN_RADIUS' : 'OUTSIDE_RADIUS'}</Pill></td>
                        <td>{g.distanceMeters ?? '-'}</td>
                        <td>{g.approvalStatus || 'AUTO'}</td>
                        <td>{String(g.createdAt || '').slice(0, 19)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div>
              <h4>Chronological Action & Audit Timeline ({timeline.length})</h4>
              {timeline.length === 0 ? (
                <Empty message="No responder actions recorded yet." />
              ) : (
                <table className="table">
                  <thead><tr><th>Action</th><th>Actor</th><th>Note</th><th>Timestamp</th></tr></thead>
                  <tbody>
                    {timeline.map((ev: any, i: number) => (
                      <tr key={ev.id || i}>
                        <td><Pill tone="info">{ev.actionKind || ev.action}</Pill></td>
                        <td>{ev.actorUsername || ev.actorUserId || '-'}</td>
                        <td>{ev.comment || ev.note || '-'}</td>
                        <td>{String(ev.createdAt || '').slice(0, 19)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
