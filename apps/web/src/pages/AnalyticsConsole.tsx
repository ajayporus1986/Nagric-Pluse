/**
 * Executive BI Analytics, Interactive SVG Charts, Top-10 Rankings & Export Hub.
 * Strictly aligned with `/api/v1/analytics/*` backend contracts & strict CSP (zero inline styles).
 */
import { useState, type FormEvent } from 'react';
import { get, post } from '../api';
import { ErrorBox, Field, Pill, useAction, useAsync } from '../components';
import { useT } from '../i18n';
import type { Capabilities } from '../types';

interface OverviewResponse {
  nodeId: string;
  days: number;
  kpis: {
    totalRegisteredUsers: number;
    totalCitizensServed: number;
    totalDepartments: number;
    totalMinistries: number;
    totalServices: number;
    totalJurisdictions: number;
    totalOfficers: number;
    totalVacancies: number;
    advertisedVacancies: number;
    totalGrievances: number;
    pendingGrievances: number;
    resolvedGrievances: number;
    overdueGrievances: number;
    slaCompliancePct: number;
    avgResolutionHours: number;
    pendingApprovals: number;
    policyImplementationCount: number;
    totalPolicies: number;
    councilDecisionsTotal: number;
    councilDecisionsImplemented: number;
    recruitmentProgressPct: number;
    businessCases: number;
    bnsCrimeReports: number;
    judiciaryRequests: number;
  };
  timeSeries: Array<{ day: string; filed: number; resolved: number }>;
  departmentBreakdown: Array<{ department: string; total: number; pending: number; resolved: number; overdue: number }>;
}

interface Top10Response {
  metric: string;
  order: 'asc' | 'desc';
  nodeId: string;
  formula: string;
  rows: Array<{ rank: number; label: string; score: number; unit: string; numerator: number; denominator: number; drilldownKey: string }>;
}

const TOP10_METRICS = [
  { id: 'TOP_PERFORMING_DEPARTMENTS', en: 'Top 10 Performing Departments (SLA %)', hi: 'शीर्ष 10 विभाग (SLA %)' },
  { id: 'TOP_PERFORMING_DISTRICTS', en: 'Top 10 Performing Districts / Nodes', hi: 'शीर्ष 10 जिले / क्षेत्र' },
  { id: 'TOP_SERVICE_DELIVERY_UNITS', en: 'Top 10 Service Delivery Units', hi: 'शीर्ष 10 सेवा प्रदाता इकाइयाँ' },
  { id: 'TOP_OFFICERS_WORKLOAD', en: 'Top 10 Officers by Verified SLA Workload', hi: 'शीर्ष 10 अधिकारी (SLA कार्यभार)' },
  { id: 'FASTEST_GRIEVANCE_DEPARTMENTS', en: 'Top 10 Fastest Grievance Resolution Depts', hi: 'सबसे तेज निस्तारण वाले 10 विभाग' },
  { id: 'MOST_PENDING_DEPARTMENTS', en: 'Top 10 Most Pending Departments', hi: 'शीर्ष 10 लंबित शिकायत विभाग' },
  { id: 'UNDERSTAFFED_DEPARTMENTS', en: 'Top 10 Understaffed Departments', hi: 'शीर्ष 10 कम स्टाफ वाले विभाग' },
  { id: 'MOST_VACANT_DEPARTMENTS', en: 'Top 10 Departments by Vacant Positions', hi: 'शीर्ष 10 सर्वाधिक रिक्त पद विभाग' },
  { id: 'MOST_REQUESTED_SERVICES', en: 'Top 10 Most Requested Citizen Services', hi: 'शीर्ष 10 सर्वाधिक मांग वाली सेवाएँ' },
  { id: 'LONGEST_PROCESSING_SERVICES', en: 'Top 10 Longest Processing Services', hi: 'सबसे अधिक समय लेने वाली 10 सेवाएँ' },
  { id: 'HIGHEST_PENDING_JURISDICTIONS', en: 'Top 10 Highest Pending Jurisdictions', hi: 'शीर्ष 10 सर्वाधिक लंबित क्षेत्र' },
  { id: 'POLICY_IMPLEMENTATION_INDICATORS', en: 'Top 10 Policy Feasibility Indicators', hi: 'शीर्ष 10 नीति कार्यान्वयन सूचक' }
] as const;

export function AnalyticsConsolePage({ nodeId, caps }: { nodeId: string; caps: Capabilities }) {
  const { locale } = useT();
  const L = (en: string, hi: string) => (locale === 'hi' ? hi : en);
  const [days, setDays] = useState(30);
  const [metric, setMetric] = useState<string>('TOP_PERFORMING_DEPARTMENTS');
  const [order, setOrder] = useState<'desc' | 'asc'>('desc');

  const [repTitle, setRepTitle] = useState('Weekly Collectorate SLA & Vacancy Digest');
  const [repFormat, setRepFormat] = useState<'CSV' | 'XLSX' | 'PDF' | 'JSON'>('PDF');
  const [repFreq, setRepFreq] = useState<'DAILY' | 'WEEKLY' | 'MONTHLY'>('WEEKLY');

  const overview = useAsync(
    () => get<OverviewResponse>(`/api/v1/analytics/overview?nodeId=${encodeURIComponent(nodeId)}&days=${days}`, locale),
    [nodeId, days, locale]
  );

  const top10 = useAsync(
    () => get<Top10Response>(`/api/v1/analytics/top10?nodeId=${encodeURIComponent(nodeId)}&metric=${encodeURIComponent(metric)}&order=${order}`, locale),
    [nodeId, metric, order, locale]
  );

  const schedules = useAsync(
    () => get<{ schedules: Array<{ id: string; title: string; reportKind: string; format: string; frequency: string; createdAt: string }> }>(`/api/v1/analytics/scheduled-reports?nodeId=${encodeURIComponent(nodeId)}`, locale),
    [nodeId, locale]
  );

  const addSchedule = useAction(async (e: FormEvent) => {
    e.preventDefault();
    await post('/api/v1/analytics/scheduled-reports', {
      nodeId,
      title: repTitle.trim(),
      reportKind: 'EXECUTIVE_SUMMARY',
      format: repFormat,
      frequency: repFreq
    });
    schedules.reload();
  });

  const k = overview.data?.kpis;
  const deptBars = overview.data?.departmentBreakdown ?? [];
  const maxDept = Math.max(1, ...deptBars.map((d) => d.total));
  const topRows = top10.data?.rows ?? [];
  const maxTop = Math.max(1, ...topRows.map((r) => Math.abs(r.score)));
  const trendPts = overview.data?.timeSeries ?? [];
  const maxTrend = Math.max(1, ...trendPts.flatMap((t) => [t.filed, t.resolved]));

  // Status distribution donut across Resolved, Pending, Overdue
  const donutSegments = [
    { label: L('Resolved', 'निस्तारित'), count: k?.resolvedGrievances ?? 0, color: '#0f766e' },
    { label: L('Pending (In-SLA)', 'लंबित (समयबद्ध)'), count: Math.max(0, (k?.pendingGrievances ?? 0) - (k?.overdueGrievances ?? 0)), color: '#4338ca' },
    { label: L('Overdue SLA', 'अतिदेय SLA'), count: k?.overdueGrievances ?? 0, color: '#be123c' },
    { label: L('Business/MSME', 'व्यापार/MSME'), count: k?.businessCases ?? 0, color: '#d97706' },
    { label: L('Crime & Judiciary', 'अपराध व न्याय'), count: (k?.bnsCrimeReports ?? 0) + (k?.judiciaryRequests ?? 0), color: '#0284c7' }
  ];
  const donutTotal = Math.max(1, donutSegments.reduce((s, r) => s + r.count, 0));
  let cumulativeDeg = 0;

  return (
    <div className="stack" data-testid="analytics-console">
      <div className="spread">
        <div>
          <h2>{L('Executive BI Dashboard, Top-10 Rankings & Export Hub', 'कार्यकारी BI डैशबोर्ड, शीर्ष-10 विश्लेषण एवं निर्यात केंद्र')}</h2>
          <p className="muted small">
            {L('Live database aggregations across Civic, Business/MSME, BNS Crime, Judiciary, Officers, Vacancies & Policies.', 'नागरिक, व्यापार, अपराध, न्याय, अधिकारी एवं रिक्ति डेटाबेस से लाइव आंकड़े।')}
          </p>
        </div>
        <div className="row">
          <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={7}>Last 7 Days</option>
            <option value={30}>Last 30 Days</option>
            <option value={90}>Last 90 Days</option>
            <option value={365}>Last 365 Days</option>
          </select>
          {(['CSV', 'XLSX', 'PDF', 'JSON'] as const).map((fmt) => (
            <a
              key={fmt}
              className="secondary small"
              href={`/api/v1/analytics/export?nodeId=${encodeURIComponent(nodeId)}&days=${days}&format=${fmt}`}
              download={`nagrik-pulse-bi-${nodeId}.${fmt.toLowerCase()}`}
              data-testid={`export-${fmt.toLowerCase()}`}
            >
              {fmt}
            </a>
          ))}
          <button type="button" className="secondary small" onClick={() => window.print()}>
            {L('Print View', 'प्रिंट करें')}
          </button>
        </div>
      </div>

      <ErrorBox error={overview.error ?? top10.error ?? schedules.error ?? addSchedule.error} onRetry={overview.reload} />

      {/* 20 Live Executive KPI Cards */}
      <div className="grid-4">
        <div className="stat-card"><span>{L('Registered Staff', 'पंजीकृत कर्मचारी')}</span><strong>{k?.totalRegisteredUsers ?? 0}</strong></div>
        <div className="stat-card accent-indigo"><span>{L('Citizens & MSMEs Served', 'सेवित नागरिक व उद्यम')}</span><strong>{k?.totalCitizensServed ?? 0}</strong></div>
        <div className="stat-card"><span>{L('Depts / Ministries', 'विभाग / मंत्रालय')}</span><strong>{k?.totalDepartments ?? 0} / {k?.totalMinistries ?? 0}</strong></div>
        <div className="stat-card accent-ok"><span>{L('Notified Services', 'अधिसूचित सेवाएँ')}</span><strong>{k?.totalServices ?? 0}</strong></div>

        <div className="stat-card"><span>{L('Active Jurisdictions', 'सक्रिय क्षेत्र स्तर')}</span><strong>{k?.totalJurisdictions ?? 0}</strong></div>
        <div className="stat-card accent-ok"><span>{L('Active Officers', 'कार्यरत अधिकारी')}</span><strong>{k?.totalOfficers ?? 0}</strong></div>
        <div className="stat-card accent-warn"><span>{L('Actual / Advertised Vac', 'वास्तविक / विज्ञापित रिक्तियाँ')}</span><strong>{k?.totalVacancies ?? 0} / {k?.advertisedVacancies ?? 0}</strong></div>
        <div className="stat-card accent-indigo"><span>{L('Recruitment Progress', 'भर्ती प्रगति %')}</span><strong>{k?.recruitmentProgressPct ?? 0}%</strong></div>

        <div className="stat-card"><span>{L('Total Grievances', 'कुल नागरिक शिकायतें')}</span><strong>{k?.totalGrievances ?? 0}</strong></div>
        <div className="stat-card accent-warn"><span>{L('Pending Queue', 'लंबित कतार')}</span><strong>{k?.pendingGrievances ?? 0}</strong></div>
        <div className="stat-card accent-ok"><span>{L('Resolved Grievances', 'निस्तारित शिकायतें')}</span><strong>{k?.resolvedGrievances ?? 0}</strong></div>
        <div className="stat-card accent-off"><span>{L('Overdue SLA Breaches', 'अतिदेय SLA')}</span><strong>{k?.overdueGrievances ?? 0}</strong></div>

        <div className="stat-card accent-ok"><span>{L('SLA Compliance %', 'SLA अनुपालन %')}</span><strong>{k?.slaCompliancePct ?? 100}%</strong></div>
        <div className="stat-card accent-indigo"><span>{L('Avg Resolution Time', 'औसत निस्तारण समय')}</span><strong>{k?.avgResolutionHours ?? 0}h</strong></div>
        <div className="stat-card accent-warn"><span>{L('Pending CR / JIT Approvals', 'लंबित अनुमोदन')}</span><strong>{k?.pendingApprovals ?? 0}</strong></div>
        <div className="stat-card accent-ok"><span>{L('Policies Implemented', 'लागू नीतियाँ')}</span><strong>{k?.policyImplementationCount ?? 0} / {k?.totalPolicies ?? 0}</strong></div>

        <div className="stat-card"><span>{L('Council Decisions Done', 'परिषद निर्णय प्रगति')}</span><strong>{k?.councilDecisionsImplemented ?? 0} / {k?.councilDecisionsTotal ?? 0}</strong></div>
        <div className="stat-card accent-indigo"><span>{L('Business & MSME Cases', 'व्यापार व MSME')}</span><strong>{k?.businessCases ?? 0}</strong></div>
        <div className="stat-card accent-off"><span>{L('BNS Crime Alerts', 'BNS अपराध सूचनाएँ')}</span><strong>{k?.bnsCrimeReports ?? 0}</strong></div>
        <div className="stat-card"><span>{L('Judiciary / DLSA Cases', 'न्यायालय / DLSA')}</span><strong>{k?.judiciaryRequests ?? 0}</strong></div>
      </div>

      {/* Interactive SVG Charts */}
      <div className="grid-2">
        <div className="chart-box">
          <h3>{L('Department Workload vs Resolution (SVG Bar Chart)', 'विभागवार कार्यभार बनाम निस्तारण')}</h3>
          {deptBars.length === 0 ? (
            <p className="muted small">No department grievance data in selected window.</p>
          ) : (
            <svg viewBox="0 0 560 240" className="chart-svg" role="img" aria-label="Department load chart">
              {deptBars.slice(0, 7).map((d, i) => {
                const y = 20 + i * 30;
                const wTot = Math.max(4, Math.round((d.total / maxDept) * 320));
                const wRes = Math.round((d.resolved / maxDept) * 320);
                return (
                  <g key={d.department}>
                    <text x="4" y={y + 13} className="chart-axis-text">{d.department.slice(0, 20)}</text>
                    <rect x="150" y={y} width={wTot} height="10" rx="3" className="chart-bar-alt" />
                    <rect x="150" y={y + 11} width={wRes} height="8" rx="3" className="chart-bar-rect" />
                    <text x={156 + wTot} y={y + 13} className="chart-value-text">{d.total} ({d.resolved} ok / {d.overdue} late)</text>
                  </g>
                );
              })}
            </svg>
          )}
        </div>

        <div className="chart-box">
          <h3>{L('Daily Filed vs Resolution Trend (SVG Line Chart)', 'दैनिक शिकायत बनाम समाधान रुझान')}</h3>
          {trendPts.length === 0 ? (
            <p className="muted small">No daily trend points in selected window.</p>
          ) : (
            <svg viewBox="0 0 560 220" className="chart-svg" role="img" aria-label="Daily trend line chart">
              <line x1="36" y1="185" x2="540" y2="185" className="chart-grid-line" />
              <line x1="36" y1="25" x2="540" y2="25" className="chart-grid-line" />
              <polyline
                fill="none"
                stroke="#4338ca"
                strokeWidth="2.5"
                points={trendPts
                  .slice(-14)
                  .map((p, idx, arr) => {
                    const x = 40 + Math.round((idx / Math.max(1, arr.length - 1)) * 490);
                    const y = 185 - Math.round((p.filed / maxTrend) * 155);
                    return `${x},${y}`;
                  })
                  .join(' ')}
              />
              <polyline
                fill="none"
                stroke="#0f766e"
                strokeWidth="2.5"
                points={trendPts
                  .slice(-14)
                  .map((p, idx, arr) => {
                    const x = 40 + Math.round((idx / Math.max(1, arr.length - 1)) * 490);
                    const y = 185 - Math.round((p.resolved / maxTrend) * 155);
                    return `${x},${y}`;
                  })
                  .join(' ')}
              />
              {trendPts.slice(-14).map((p, idx, arr) => {
                const x = 40 + Math.round((idx / Math.max(1, arr.length - 1)) * 490);
                return (
                  <text key={p.day} x={x - 14} y="205" className="chart-axis-text">
                    {p.day.slice(5)}
                  </text>
                );
              })}
            </svg>
          )}
          <div className="row small muted">
            <Pill tone="info">Indigo: Filed</Pill>
            <Pill tone="ok">Teal: Resolved</Pill>
          </div>
        </div>
      </div>

      {/* Status Distribution Donut + Top-10 Dynamic Engine */}
      <div className="grid-2">
        <div className="chart-box">
          <h3>{L('Multi-Queue Case Distribution (SVG Donut & Formulae)', 'बहु-कतार वितरण व गणना सूत्र')}</h3>
          <div className="row">
            <svg viewBox="0 0 180 180" width="170" height="170" role="img" aria-label="Status donut chart">
              {donutSegments.map((s) => {
                if (s.count <= 0) return null;
                const frac = s.count / donutTotal;
                const deg = Math.min(359.9, frac * 360);
                const startRad = ((cumulativeDeg - 90) * Math.PI) / 180;
                cumulativeDeg += deg;
                const endRad = ((cumulativeDeg - 90) * Math.PI) / 180;
                const x1 = 90 + 68 * Math.cos(startRad);
                const y1 = 90 + 68 * Math.sin(startRad);
                const x2 = 90 + 68 * Math.cos(endRad);
                const y2 = 90 + 68 * Math.sin(endRad);
                const large = deg > 180 ? 1 : 0;
                return (
                  <path
                    key={s.label}
                    d={`M 90 90 L ${x1.toFixed(1)} ${y1.toFixed(1)} A 68 68 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z`}
                    fill={s.color}
                  />
                );
              })}
              <circle cx="90" cy="90" r="38" fill="var(--surface)" />
              <text x="90" y="94" textAnchor="middle" className="chart-value-text">{donutTotal}</text>
            </svg>
            <ul className="plain small">
              {donutSegments.map((s) => (
                <li key={s.label}><strong>{s.label}</strong>: {s.count} ({Math.round((s.count / donutTotal) * 100)}%)</li>
              ))}
            </ul>
          </div>
          <div className="box small">
            <strong>{L('Standardized BI Calculation Formulae:', 'मानक BI गणना सूत्र:')}</strong>
            <ul className="plain">
              <li><code>SLA Compliance %</code> = Resolved within SLA ÷ Total Resolved × 100</li>
              <li><code>Vacancy Gap %</code> = (Sanctioned − Filled) ÷ Sanctioned × 100</li>
              <li><code>Policy Realisation</code> = (Enacted Charters + Implemented Sims) ÷ Total</li>
            </ul>
          </div>
        </div>

        <div className="chart-box">
          <div className="spread">
            <h3>{L('Dynamic Top-10 Ranking & Extremes Explorer', 'डायनामिक शीर्ष-10 रैंकिंग')}</h3>
            <div className="row">
              <select value={metric} onChange={(e) => setMetric(e.target.value)} data-testid="top10-metric">
                {TOP10_METRICS.map((m) => (
                  <option key={m.id} value={m.id}>{locale === 'hi' ? m.hi : m.en}</option>
                ))}
              </select>
              <select value={order} onChange={(e) => setOrder(e.target.value as 'asc' | 'desc')}>
                <option value="desc">Highest First</option>
                <option value="asc">Lowest First</option>
              </select>
            </div>
          </div>
          {top10.data?.formula && <p className="muted small">Formula: <code>{top10.data.formula}</code></p>}
          {topRows.length === 0 ? (
            <p className="muted small">No ranking rows available for this node yet.</p>
          ) : (
            <svg viewBox="0 0 540 220" className="chart-svg" role="img" aria-label="Top 10 horizontal bar chart">
              {topRows.slice(0, 10).map((r, i) => {
                const y = 8 + i * 21;
                const barW = Math.max(4, Math.round((Math.abs(r.score) / maxTop) * 240));
                return (
                  <g key={r.drilldownKey + i}>
                    <text x="4" y={y + 13} className="chart-axis-text">#{r.rank} {r.label.slice(0, 22)}</text>
                    <rect x="180" y={y + 2} width={barW} height="13" rx="3" className="chart-bar-rect" />
                    <text x={186 + barW} y={y + 13} className="chart-value-text">{r.score} {r.unit} ({r.numerator}/{r.denominator})</text>
                  </g>
                );
              })}
            </svg>
          )}
        </div>
      </div>

      {/* Scheduled Digest Reports */}
      {(caps['agg.metrics']?.export || caps['agg.metrics']?.view) && (
        <div className="card">
          <h3>{L('Automated Scheduled BI Report Subscriptions', 'स्वचालित अनुसूचित रिपोर्ट वितरण')}</h3>
          <form className="row wrap mb-xs" onSubmit={(e) => void addSchedule.run(e)}>
            <Field label={L('Report Name', 'रिपोर्ट नाम')}><input value={repTitle} onChange={(e) => setRepTitle(e.target.value)} required /></Field>
            <Field label={L('Format', 'प्रारूप')}>
              <select value={repFormat} onChange={(e) => setRepFormat(e.target.value as typeof repFormat)}>
                <option value="PDF">PDF</option>
                <option value="XLSX">XLSX</option>
                <option value="CSV">CSV</option>
                <option value="JSON">JSON</option>
              </select>
            </Field>
            <Field label={L('Frequency', 'आवृत्ति')}>
              <select value={repFreq} onChange={(e) => setRepFreq(e.target.value as typeof repFreq)}>
                <option value="DAILY">DAILY</option>
                <option value="WEEKLY">WEEKLY</option>
                <option value="MONTHLY">MONTHLY</option>
              </select>
            </Field>
            <button type="submit" disabled={addSchedule.busy}>{L('Create Schedule', 'शेड्यूल जोड़ें')}</button>
          </form>
          {(schedules.data?.schedules ?? []).length > 0 && (
            <table className="table">
              <thead><tr><th>Title</th><th>Kind</th><th>Format</th><th>Frequency</th></tr></thead>
              <tbody>
                {(schedules.data?.schedules ?? []).map((sr) => (
                  <tr key={sr.id}>
                    <td><strong>{sr.title}</strong></td>
                    <td className="mono small">{sr.reportKind}</td>
                    <td><Pill tone="info">{sr.format}</Pill></td>
                    <td><Pill tone="ok">{sr.frequency}</Pill></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
