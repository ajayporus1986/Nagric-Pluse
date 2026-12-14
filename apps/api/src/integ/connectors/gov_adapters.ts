/**
 * Official Indian e-Governance adapters (`cpgrams`, `state_portal`, `eoffice`,
 * `hrms`, `digilocker`, `lgd`, `eci`).
 *
 * Every adapter communicates exclusively through `ctx.fetch` (which enforces
 * HTTPS + `INTEG_ALLOWED_HOSTS` + redirect blocking + timeout) and reads API
 * credentials via `ctx.key()` (`INTEG_KEY_*` server env var). Missing URLs,
 * missing credentials on authenticated portals, non-2xx HTTP responses, or
 * unexpected response payloads fail closed with an error recorded in `integ.runs`.
 */
import type { Connector, ConnectorBatch, ConnectorContext, FetchedRecord } from '../connector.js';

interface AdapterSpec {
  code: string;
  sources: string[];
  description: string;
  defaultIntervalMinutes: number;
  endpointPath: string;
  requireApiKey: boolean;
  authHeader?: 'Bearer' | 'X-API-Key';
  idField: string;
  itemsField?: string;
}

function extractRecords(data: Record<string, unknown>, idField: string, itemsField?: string): FetchedRecord[] {
  const rawList =
    (itemsField && Array.isArray(data[itemsField]) ? data[itemsField] : null) ??
    (Array.isArray(data.items) ? data.items : null) ??
    (Array.isArray(data.records) ? data.records : null) ??
    (Array.isArray(data.data) ? data.data : null);
  if (!rawList) {
    throw Object.assign(new Error('unexpected connector JSON envelope: expected array under items/records/data'), { code: 'NP-INTEG-0003' });
  }
  const out: FetchedRecord[] = [];
  for (const row of rawList) {
    if (!row || typeof row !== 'object') continue;
    const rec = row as Record<string, unknown>;
    const rawId = rec[idField] ?? rec.id ?? rec.externalId ?? rec.code;
    if (rawId === undefined || rawId === null || String(rawId).trim() === '') continue;
    out.push({ externalId: String(rawId), payload: rec });
  }
  return out;
}

function createGovernmentAdapter(spec: AdapterSpec): Connector {
  return {
    code: spec.code,
    sources: spec.sources,
    description: spec.description,
    defaultIntervalMinutes: spec.defaultIntervalMinutes,
    maxBatches: 25,
    async fetchBatch(ctx: ConnectorContext): Promise<ConnectorBatch> {
      if (!ctx.settings.baseUrl) {
        throw Object.assign(new Error(`${spec.code}: base_url not configured via CONNECTOR_SET`), { code: 'NP-INTEG-0003' });
      }
      const apiKey = ctx.key();
      if (spec.requireApiKey && !apiKey) {
        throw Object.assign(new Error(`${spec.code}: credential env ${ctx.settings.authEnv ?? '(unset)'} missing`), { code: 'NP-INTEG-0003' });
      }
      const base = ctx.settings.baseUrl.endsWith('/') ? ctx.settings.baseUrl : `${ctx.settings.baseUrl}/`;
      const relPath = spec.endpointPath.replace(/^\/+/, '');
      const target = new URL(relPath, base);
      if (ctx.cursor) target.searchParams.set('cursor', ctx.cursor);
      target.searchParams.set('limit', '100');

      const headers: Record<string, string> = { accept: 'application/json' };
      if (apiKey) {
        if (spec.authHeader === 'X-API-Key') headers['x-api-key'] = apiKey;
        else headers.authorization = `Bearer ${apiKey}`;
      }

      const res = await ctx.fetch(target.toString(), { method: 'GET', headers });
      if (!res.ok) {
        throw Object.assign(new Error(`${spec.code}: HTTP ${res.status} from ${target.host}`), { code: 'NP-INTEG-0003' });
      }
      const json = (await res.json()) as unknown;
      if (!json || typeof json !== 'object') {
        throw Object.assign(new Error(`${spec.code}: response body is not a JSON object`), { code: 'NP-INTEG-0003' });
      }
      const body = json as Record<string, unknown>;
      const records = extractRecords(body, spec.idField, spec.itemsField);
      const next = typeof body.nextCursor === 'string'
        ? body.nextCursor
        : typeof body.next_cursor === 'string'
          ? body.next_cursor
          : null;
      return {
        records,
        cursorAfter: next,
        partial: Boolean(body.hasMore)
      };
    }
  };
}

const ADAPTER_SPECS: readonly AdapterSpec[] = [
  {
    code: 'cpgrams',
    sources: ['cpgrams'],
    description: 'CPGRAMS DARPG centralized grievance sync (status, action history, escalations)',
    defaultIntervalMinutes: 30,
    endpointPath: '/api/v1/grievances/deltas',
    requireApiKey: true,
    authHeader: 'Bearer',
    idField: 'registrationNo',
    itemsField: 'grievances'
  },
  {
    code: 'state_portal',
    sources: ['state_cm_helpline'],
    description: 'State CM Helpline / Jan Sunwai / Sampark bi-directional delta feed',
    defaultIntervalMinutes: 30,
    endpointPath: '/api/v1/complaints/deltas',
    requireApiKey: true,
    authHeader: 'X-API-Key',
    idField: 'ticketNo',
    itemsField: 'complaints'
  },
  {
    code: 'eoffice',
    sources: ['nic_eoffice'],
    description: 'NIC eOffice digital file movement & receipt tracking feed',
    defaultIntervalMinutes: 60,
    endpointPath: '/api/v1/files/movements',
    requireApiKey: true,
    authHeader: 'Bearer',
    idField: 'fileNumber',
    itemsField: 'movements'
  },
  {
    code: 'hrms',
    sources: ['sparrow_hrms'],
    description: 'State/All-India HRMS posting, cadre transfer & officer master deltas',
    defaultIntervalMinutes: 360,
    endpointPath: '/api/v1/postings/deltas',
    requireApiKey: true,
    authHeader: 'Bearer',
    idField: 'employeeCode',
    itemsField: 'postings'
  },
  {
    code: 'digilocker',
    sources: ['digilocker_issuer'],
    description: 'DigiLocker / API Setu issued civic credential & acknowledgement index',
    defaultIntervalMinutes: 120,
    endpointPath: '/api/v1/issuances/recent',
    requireApiKey: true,
    authHeader: 'Bearer',
    idField: 'docUri',
    itemsField: 'documents'
  },
  {
    code: 'lgd',
    sources: ['lgd'],
    description: 'Local Government Directory (LGD) administrative & local body master sync',
    defaultIntervalMinutes: 1440,
    endpointPath: '/api/v1/entities/updates',
    requireApiKey: false,
    idField: 'lgdCode',
    itemsField: 'entities'
  },
  {
    code: 'eci',
    sources: ['eci_delimitation'],
    description: 'Election Commission PC / AC / polling booth delimitation and model code advisories',
    defaultIntervalMinutes: 1440,
    endpointPath: '/api/v1/constituencies/updates',
    requireApiKey: false,
    idField: 'acCode',
    itemsField: 'constituencies'
  }
];

export const GOV_CONNECTORS: Connector[] = ADAPTER_SPECS.map(createGovernmentAdapter);
