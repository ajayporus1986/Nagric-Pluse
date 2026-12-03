/**
 * Public, read-only lookups the citizen & business web apps need before anyone signs in:
 *
 *   GET /public/areas?parentId=&level=&q=  children of an area (optionally filtered by level), or search
 *   GET /public/pincode/:pin               official India Post PIN code lookup + matched State/District nodes
 *   GET /public/gps/resolve?lat=&lng=      GPS reverse geocode + India Post + matched jurisdiction hierarchy
 *   GET /public/services?nodeId=           notified services offered in an area (at it or any ancestor)
 *   GET /public/entities?nodeId=           departments/ministries/authorities/municipal bodies in scope
 *   GET /public/classifications?axes=      domain classification dictionaries
 */
import { z } from 'zod';
import { SCOPE_LEVELS, type ScopeLevel } from '@np/shared';
import { AppError } from '../core/errors.js';
import { query } from '../db/pools.js';
import type { App, AppDeps } from '../http/app.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const pinCodeParam = z.object({ pin: z.string().regex(/^[1-9][0-9]{5}$/) }).strict();

interface IndiaPostOfficeRaw {
  Name: string;
  Description: string | null;
  BranchType: string;
  DeliveryStatus: string;
  Circle: string;
  District: string;
  Division: string;
  Region: string;
  Block: string;
  State: string;
  Country: string;
  Pincode: string;
}

interface IndiaPostApiEntry {
  Message: string;
  Status: string;
  PostOffice: IndiaPostOfficeRaw[] | null;
}

export interface PinPostOffice {
  name: string;
  branchType: string;
  deliveryStatus: string;
  circle: string;
  district: string;
  division: string;
  region: string;
  block: string;
  state: string;
  pincode: string;
}

interface PinCacheEntry {
  expiresAt: number;
  postOffices: PinPostOffice[];
}

const PIN_CACHE = new Map<string, PinCacheEntry>();
const PIN_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

interface GpsCentroid {
  lat: number;
  lng: number;
  stateName: string;
  districtName: string;
  subName?: string;
  pinCode: string;
  poName: string;
  address: string;
}

const INDIA_GPS_FALLBACKS: readonly GpsCentroid[] = [
  { lat: 28.5355, lng: 77.3910, stateName: 'Uttar Pradesh', districtName: 'Gautam Buddha Nagar', subName: 'NOIDA', pinCode: '201301', poName: 'Noida Sector 16 SO', address: 'NOIDA / Surajpur Sector Corridor, Gautam Buddha Nagar, UP' },
  { lat: 28.5506, lng: 77.5535, stateName: 'Uttar Pradesh', districtName: 'Gautam Buddha Nagar', subName: 'Dadri', pinCode: '203207', poName: 'Dadri SO', address: 'Dadri Tehsil & GT Road, Gautam Buddha Nagar, UP' },
  { lat: 28.4744, lng: 77.5040, stateName: 'Uttar Pradesh', districtName: 'Gautam Buddha Nagar', subName: 'Greater Noida', pinCode: '201306', poName: 'Surajpur SO', address: 'Surajpur Collectorate & Knowledge Park, Greater Noida, UP' },
  { lat: 28.6315, lng: 77.2167, stateName: 'Delhi', districtName: 'Central Delhi', pinCode: '110001', poName: 'Connaught Place SO', address: 'Connaught Place / Parliament Street, New Delhi' },
  { lat: 26.8467, lng: 80.9462, stateName: 'Uttar Pradesh', districtName: 'Lucknow', pinCode: '226001', poName: 'Lucknow GPO', address: 'Hazratganj / Vidhan Sabha Marg, Lucknow, UP' },
  { lat: 18.9322, lng: 72.8336, stateName: 'Maharashtra', districtName: 'Mumbai City', pinCode: '400001', poName: 'Fort GPO', address: 'Horniman Circle, Fort, Mumbai, Maharashtra' },
  { lat: 12.9716, lng: 77.5946, stateName: 'Karnataka', districtName: 'Bengaluru Urban', pinCode: '560001', poName: 'Bengaluru GPO', address: 'Vidhana Soudha / MG Road, Bengaluru, Karnataka' },
  { lat: 13.0827, lng: 80.2707, stateName: 'Tamil Nadu', districtName: 'Chennai', pinCode: '600001', poName: 'Chennai GPO', address: 'Parrys / George Town, Chennai, Tamil Nadu' },
  { lat: 22.5726, lng: 88.3639, stateName: 'West Bengal', districtName: 'Kolkata', pinCode: '700001', poName: 'Kolkata GPO', address: 'BBD Bagh, Kolkata, West Bengal' },
  { lat: 17.3850, lng: 78.4867, stateName: 'Telangana', districtName: 'Hyderabad', pinCode: '500001', poName: 'Hyderabad GPO', address: 'Abids / Secretariat Road, Hyderabad, Telangana' },
  { lat: 23.0225, lng: 72.5714, stateName: 'Gujarat', districtName: 'Ahmedabad', pinCode: '380001', poName: 'Ahmedabad GPO', address: 'Lal Darwaja, Ahmedabad, Gujarat' },
  { lat: 26.9124, lng: 75.7873, stateName: 'Rajasthan', districtName: 'Jaipur', pinCode: '302001', poName: 'Jaipur GPO', address: 'MI Road, Jaipur, Rajasthan' },
  { lat: 25.5941, lng: 85.1376, stateName: 'Bihar', districtName: 'Patna', pinCode: '800001', poName: 'Patna GPO', address: 'Dakbungalow Chowk, Patna, Bihar' },
  { lat: 23.2599, lng: 77.4126, stateName: 'Madhya Pradesh', districtName: 'Bhopal', pinCode: '462001', poName: 'Bhopal GPO', address: 'New Market / TT Nagar, Bhopal, MP' },
  { lat: 30.7333, lng: 76.7794, stateName: 'Chandigarh', districtName: 'Chandigarh', pinCode: '160001', poName: 'Sector 17 GPO', address: 'Sector 17 Plaza, Chandigarh' }
];

function degSq(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const d1 = lat1 - lat2;
  const d2 = lng1 - lng2;
  return d1 * d1 + d2 * d2;
}

function normalizeGeoName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/\b(nct of|nct|the|district|state|union territory|ut|city)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const GEO_ALIASES: Record<string, string> = {
  'nct of delhi': 'delhi',
  'new delhi': 'new delhi',
  'bangalore': 'bengaluru urban',
  'bangalore urban': 'bengaluru urban',
  'bangalore rural': 'bengaluru rural',
  'gurgaon': 'gurugram',
  'allahabad': 'prayagraj',
  'faizabad': 'ayodhya',
  'mysore': 'mysuru',
  'mangalore': 'dakshina kannada',
  'pondicherry': 'puducherry',
  'orissa': 'odisha',
  'uttaranchal': 'uttarakhand',
  'gautam buddh nagar': 'gautam buddha nagar',
  'gautam budh nagar': 'gautam buddha nagar',
  'dadra and nagar haveli': 'dadra and nagar haveli and daman and diu',
  'daman and diu': 'dadra and nagar haveli and daman and diu',
  'andaman and nicobar islands': 'andaman and nicobar',
  'jammu and kashmir': 'jammu and kashmir'
};

function aliasGeo(raw: string): string {
  const n = normalizeGeoName(raw);
  return GEO_ALIASES[n] ?? n;
}

export function registerPublicIntakeRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  type Area = {
    id: string;
    parentId: string | null;
    level: ScopeLevel;
    lgdCode: string | null;
    nameEn: string;
    nameHi: string;
    childCount: number;
    filingOpen: boolean;
  };

  const areaOf = (id: string): Area => {
    const st = policy.current();
    const n = st.nodes.get(id)!;
    const kids = (st.children.get(id) ?? []).filter((k) => st.nodes.get(k)?.active);
    return {
      id,
      parentId: n.parentId,
      level: n.level,
      lgdCode: n.lgdCode,
      nameEn: n.nameEn,
      nameHi: n.nameHi,
      childCount: kids.length,
      filingOpen: policy.featureAvailable('intake.grievances', id)
    };
  };

  app.get(
    '/api/v1/public/areas',
    {
      config: { access: { kind: 'public' } },
      schema: {
        querystring: z
          .object({
            parentId: nodeIdField.optional(),
            level: z.enum(SCOPE_LEVELS).optional(),
            q: z.string().trim().min(2).max(60).optional()
          })
          .strict()
      }
    },
    async (req) => {
      const st = policy.current();
      const { parentId, level, q } = req.query;
      if (q) {
        const needle = q.toLowerCase();
        const hits: Area[] = [];
        for (const n of st.nodes.values()) {
          if (!n.active || n.level === 'NATION') continue;
          if (level && n.level !== level) continue;
          if (parentId && !n.path.includes(parentId)) continue;
          if (n.nameEn.toLowerCase().includes(needle) || n.nameHi.includes(q) || n.lgdCode === q) hits.push(areaOf(n.id));
          if (hits.length >= 40) break;
        }
        return { path: [], areas: hits.sort((a, b) => a.nameEn.localeCompare(b.nameEn)) };
      }
      if (level && !parentId) {
        const matched: Area[] = [];
        for (const n of st.nodes.values()) {
          if (!n.active || n.level !== level) continue;
          matched.push(areaOf(n.id));
        }
        return { path: [], areas: matched.sort((a, b) => a.nameEn.localeCompare(b.nameEn)) };
      }
      let parent = parentId;
      if (!parent) {
        // No parent: start at the single root's children (the states/UTs), skipping the nation node.
        parent = [...st.nodes.values()].find((n) => n.parentId === null)?.id;
        if (!parent) return { path: [], areas: [] };
      }
      const p = st.nodes.get(parent);
      if (!p || !p.active) throw new AppError('NP-SCOPE-0001', { nodeId: parent });
      const kids = (st.children.get(parent) ?? [])
        .filter((k) => {
          const kn = st.nodes.get(k);
          return Boolean(kn?.active && (!level || kn.level === level));
        })
        .map(areaOf);
      return {
        path: p.path
          .filter((id) => st.nodes.get(id)?.level !== 'NATION')
          .map((id) => ({ id, nameEn: st.nodes.get(id)!.nameEn, nameHi: st.nodes.get(id)!.nameHi })),
        areas: kids.sort((a, b) => a.nameEn.localeCompare(b.nameEn))
      };
    }
  );

  app.get(
    '/api/v1/public/pincode/:pin',
    {
      config: { access: { kind: 'public' } },
      schema: { params: pinCodeParam }
    },
    async (req) => {
      const { pin } = req.params;
      const now = Date.now();
      const cached = PIN_CACHE.get(pin);
      let postOffices: PinPostOffice[] | null = cached && cached.expiresAt > now ? cached.postOffices : null;

      if (!postOffices) {
        try {
          const res = await fetch(`https://api.postalpincode.in/pincode/${pin}`, {
            signal: AbortSignal.timeout(5000),
            headers: { Accept: 'application/json', 'User-Agent': 'NagrikPulse/1.0' }
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const payload = (await res.json()) as IndiaPostApiEntry[];
          const entry = Array.isArray(payload) ? payload[0] : undefined;
          if (!entry || entry.Status !== 'Success' || !Array.isArray(entry.PostOffice) || entry.PostOffice.length === 0) {
            return { pin, found: false, source: 'India Post', postOffices: [], matchedState: null, matchedDistrict: null, matchedSubArea: null };
          }
          postOffices = entry.PostOffice.map((po) => ({
            name: po.Name,
            branchType: po.BranchType,
            deliveryStatus: po.DeliveryStatus,
            circle: po.Circle,
            district: po.District,
            division: po.Division,
            region: po.Region,
            block: po.Block,
            state: po.State,
            pincode: po.Pincode || pin
          }));
          if (PIN_CACHE.size >= 1000) {
            const firstKey = PIN_CACHE.keys().next().value;
            if (firstKey) PIN_CACHE.delete(firstKey);
          }
          PIN_CACHE.set(pin, { expiresAt: now + PIN_CACHE_TTL_MS, postOffices });
        } catch {
          throw new AppError('NP-BIZ-0003', { pin });
        }
      }

      const first = postOffices[0]!;
      const st = policy.current();
      const targetState = aliasGeo(first.state);
      const targetDistrict = aliasGeo(first.district);
      const targetBlock = aliasGeo(first.block);

      let matchedState: Area | null = null;
      let matchedDistrict: Area | null = null;
      let matchedSubArea: Area | null = null;

      for (const n of st.nodes.values()) {
        if (!n.active) continue;
        if (n.level === 'STATE' && aliasGeo(n.nameEn) === targetState) {
          matchedState = areaOf(n.id);
          break;
        }
      }

      for (const n of st.nodes.values()) {
        if (!n.active || n.level !== 'DISTRICT') continue;
        if (matchedState && !n.path.includes(matchedState.id)) continue;
        const nName = aliasGeo(n.nameEn);
        if (nName === targetDistrict) {
          matchedDistrict = areaOf(n.id);
          break;
        }
      }
      if (!matchedDistrict) {
        for (const n of st.nodes.values()) {
          if (!n.active || n.level !== 'DISTRICT') continue;
          if (matchedState && !n.path.includes(matchedState.id)) continue;
          const nName = aliasGeo(n.nameEn);
          const nWords = nName.split(' ').filter((w) => w.length >= 4);
          const tWords = targetDistrict.split(' ').filter((w) => w.length >= 4);
          if (nWords.some((w) => tWords.includes(w))) {
            matchedDistrict = areaOf(n.id);
            break;
          }
        }
      }

      if (matchedDistrict) {
        const subLevels = new Set<ScopeLevel>(['SUBDISTRICT', 'BLOCK', 'URBAN_BODY', 'AUTHORITY']);
        for (const n of st.nodes.values()) {
          if (!n.active || !subLevels.has(n.level) || !n.path.includes(matchedDistrict.id)) continue;
          const nName = aliasGeo(n.nameEn);
          if (targetBlock && targetBlock !== 'na' && (nName === targetBlock || nName.includes(targetBlock))) {
            matchedSubArea = areaOf(n.id);
            break;
          }
        }
      }

      return {
        pin,
        found: true,
        source: 'India Post (Department of Posts)',
        state: first.state,
        district: first.district,
        block: first.block,
        postOffices,
        matchedState,
        matchedDistrict,
        matchedSubArea
      };
    }
  );

  app.get(
    '/api/v1/public/gps/resolve',
    {
      config: { access: { kind: 'public' } },
      schema: { querystring: z.object({ lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180) }).strict() }
    },
    async (req) => {
      const { lat, lng } = req.query;
      let rawState = '';
      let rawDistrict = '';
      let rawSub = '';
      let pinCode = '';
      let addressLine = '';
      let source = 'GPS Centroid Resolver';

      try {
        const geoRes = await fetch(
          `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(String(lat))}&lon=${encodeURIComponent(String(lng))}&addressdetails=1`,
          { signal: AbortSignal.timeout(4000), headers: { Accept: 'application/json', 'User-Agent': 'NagrikPulse/1.0' } }
        );
        if (geoRes.ok) {
          const data = (await geoRes.json()) as {
            display_name?: string;
            address?: {
              state?: string;
              state_district?: string;
              county?: string;
              city?: string;
              suburb?: string;
              town?: string;
              village?: string;
              city_district?: string;
              postcode?: string;
            };
          };
          const a = data.address ?? {};
          rawState = a.state ?? '';
          rawDistrict = a.state_district ?? a.county ?? a.city ?? '';
          rawSub = a.suburb ?? a.town ?? a.village ?? a.city_district ?? '';
          pinCode = typeof a.postcode === 'string' && /^[1-9][0-9]{5}$/.test(a.postcode.trim()) ? a.postcode.trim() : '';
          addressLine = (data.display_name ?? '').slice(0, 300);
          if (rawState || rawDistrict) source = 'GPS + OpenStreetMap Nominatim';
        }
      } catch {
        // Offline / blocked upstream: fall back cleanly to deterministic India coordinate matching below.
      }

      if (!rawState && !rawDistrict) {
        let best = INDIA_GPS_FALLBACKS[0]!;
        let bestDist = degSq(lat, lng, best.lat, best.lng);
        for (const c of INDIA_GPS_FALLBACKS) {
          const d = degSq(lat, lng, c.lat, c.lng);
          if (d < bestDist) {
            best = c;
            bestDist = d;
          }
        }
        rawState = best.stateName;
        rawDistrict = best.districtName;
        rawSub = best.subName ?? '';
        pinCode = best.pinCode;
        addressLine = `${best.address} (GPS ${lat.toFixed(5)}, ${lng.toFixed(5)})`;
        source = 'GPS Coordinate Match (Offline Fallback)';
      }

      let postOffices: PinPostOffice[] = [];
      if (pinCode) {
        try {
          const cached = PIN_CACHE.get(pinCode);
          if (cached && cached.expiresAt > Date.now()) {
            postOffices = cached.postOffices;
          } else {
            const pRes = await fetch(`https://api.postalpincode.in/pincode/${pinCode}`, {
              signal: AbortSignal.timeout(3500),
              headers: { Accept: 'application/json', 'User-Agent': 'NagrikPulse/1.0' }
            });
            if (pRes.ok) {
              const pJson = (await pRes.json()) as IndiaPostApiEntry[];
              const e = Array.isArray(pJson) ? pJson[0] : undefined;
              if (e?.Status === 'Success' && Array.isArray(e.PostOffice)) {
                postOffices = e.PostOffice.map((po) => ({
                  name: po.Name, branchType: po.BranchType, deliveryStatus: po.DeliveryStatus,
                  circle: po.Circle, district: po.District, division: po.Division, region: po.Region,
                  block: po.Block, state: po.State, pincode: po.Pincode || pinCode
                }));
                PIN_CACHE.set(pinCode, { expiresAt: Date.now() + PIN_CACHE_TTL_MS, postOffices });
                source = 'GPS + Nominatim + India Post';
              }
            }
          }
        } catch { /* retain GPS-derived state/district cleanly */ }
      }

      const st = policy.current();
      const tState = aliasGeo(postOffices[0]?.state || rawState);
      const tDist = aliasGeo(postOffices[0]?.district || rawDistrict);
      const tSub = aliasGeo(rawSub || postOffices[0]?.block || '');

      let matchedState: Area | null = null;
      let matchedDistrict: Area | null = null;
      let matchedSubArea: Area | null = null;
      let matchedLeafArea: Area | null = null;

      for (const n of st.nodes.values()) {
        if (n.active && n.level === 'STATE' && aliasGeo(n.nameEn) === tState) {
          matchedState = areaOf(n.id);
          break;
        }
      }
      for (const n of st.nodes.values()) {
        if (!n.active || n.level !== 'DISTRICT') continue;
        if (matchedState && !n.path.includes(matchedState.id)) continue;
        if (aliasGeo(n.nameEn) === tDist) {
          matchedDistrict = areaOf(n.id);
          break;
        }
      }
      if (!matchedDistrict && tDist) {
        const tWords = tDist.split(' ').filter((w) => w.length >= 4);
        for (const n of st.nodes.values()) {
          if (!n.active || n.level !== 'DISTRICT') continue;
          if (matchedState && !n.path.includes(matchedState.id)) continue;
          const nWords = aliasGeo(n.nameEn).split(' ').filter((w) => w.length >= 4);
          if (nWords.some((w) => tWords.includes(w))) {
            matchedDistrict = areaOf(n.id);
            break;
          }
        }
      }
      if (matchedDistrict) {
        const subLevels = new Set<ScopeLevel>(['SUBDISTRICT', 'BLOCK', 'URBAN_BODY', 'AUTHORITY']);
        for (const n of st.nodes.values()) {
          if (!n.active || !subLevels.has(n.level) || !n.path.includes(matchedDistrict.id)) continue;
          const nName = aliasGeo(n.nameEn);
          if (tSub && tSub !== 'na' && (nName === tSub || nName.includes(tSub) || tSub.includes(nName))) {
            matchedSubArea = areaOf(n.id);
            break;
          }
        }
        if (matchedSubArea) {
          for (const n of st.nodes.values()) {
            if (!n.active || (n.level !== 'WARD' && n.level !== 'GRAM_PANCHAYAT' && n.level !== 'VILLAGE')) continue;
            if (!n.path.includes(matchedSubArea.id)) continue;
            if (tSub && aliasGeo(n.nameEn).includes(tSub)) {
              matchedLeafArea = areaOf(n.id);
              break;
            }
          }
        }
      }

      return {
        lat,
        lng,
        source,
        displayName: addressLine || `${rawDistrict || 'Location'}, ${rawState || 'India'}`,
        pinCode,
        postOffices,
        addressLine,
        matchedState,
        matchedDistrict,
        matchedSubArea,
        matchedLeafArea
      };
    }
  );

  app.get(
    '/api/v1/public/services',
    { config: { access: { kind: 'public' } }, schema: { querystring: z.object({ nodeId: nodeIdField }).strict() } },
    async (req) => {
      const path = policy.pathOf(req.query.nodeId);
      const { rows } = await query<{ id: string; code: string; name_en: string; name_hi: string; department_en: string; department_hi: string; sla_days: number; node_id: string }>(
        pools.intake,
        `SELECT id, code, name_en, name_hi, department_en, department_hi, sla_days, node_id
           FROM registry.services WHERE active AND node_id = ANY($1::text[]) ORDER BY name_en LIMIT 1500`,
        [path]
      );
      return {
        services: rows.map((r) => ({
          id: r.id, code: r.code, nameEn: r.name_en, nameHi: r.name_hi, departmentEn: r.department_en, departmentHi: r.department_hi, slaDays: r.sla_days, nodeId: r.node_id
        }))
      };
    }
  );

  app.get(
    '/api/v1/public/entities',
    { config: { access: { kind: 'public' } }, schema: { querystring: z.object({ nodeId: nodeIdField }).strict() } },
    async (req) => {
      const ids = [...new Set([...policy.pathOf(req.query.nodeId), ...policy.subtree(req.query.nodeId, 500)])];
      const { rows } = await query<{
        id: string;
        node_id: string;
        kind: string;
        entity_level: string;
        canonical_code: string | null;
        name_en: string;
        name_hi: string;
        contact_en: string | null;
        contact_hi: string | null;
      }>(
        pools.intake,
        `SELECT id, node_id, kind, entity_level, canonical_code, name_en, name_hi, contact_en, contact_hi
           FROM org.entities
          WHERE active AND node_id = ANY($1::text[])
          ORDER BY CASE entity_level WHEN 'DISTRICT' THEN 0 WHEN 'LOCAL' THEN 1 WHEN 'STATE' THEN 2 ELSE 3 END, kind, name_en
          LIMIT 1000`,
        [ids]
      );
      return {
        entities: rows.map((r) => ({
          id: r.id,
          nodeId: r.node_id,
          kind: r.kind,
          entityLevel: r.entity_level,
          canonicalCode: r.canonical_code,
          nameEn: r.name_en,
          nameHi: r.name_hi,
          contactEn: r.contact_en,
          contactHi: r.contact_hi
        }))
      };
    }
  );

  const DEFAULT_PUBLIC_AXES = ['grievanceSubtype', 'sectorFormality', 'operatingContext', 'grievanceFrictionReason', 'orgEntityKind'] as const;
  app.get(
    '/api/v1/public/classifications',
    {
      config: { access: { kind: 'public' } },
      schema: { querystring: z.object({ axes: z.string().max(300).optional() }).strict() }
    },
    async (req) => {
      const requested = req.query.axes
        ? req.query.axes.split(',').map((s) => s.trim()).filter((s) => (DEFAULT_PUBLIC_AXES as readonly string[]).includes(s))
        : [...DEFAULT_PUBLIC_AXES];
      const axes = requested.length ? requested : [...DEFAULT_PUBLIC_AXES];
      const { rows } = await query<{ axis_code: string; code: string; name_en: string; name_hi: string }>(
        pools.intake,
        `SELECT axis_code, code, name_en, name_hi
           FROM platform.classification_values
          WHERE active AND axis_code = ANY($1::text[])
          ORDER BY axis_code, code`,
        [axes]
      );
      const out: Record<string, { code: string; nameEn: string; nameHi: string }[]> = {};
      for (const a of axes) out[a] = [];
      for (const r of rows) {
        (out[r.axis_code] ??= []).push({ code: r.code, nameEn: r.name_en, nameHi: r.name_hi });
      }
      return { classifications: out };
    }
  );
}
