/**
 * Unified India LocationPicker for Nagrik Pulse Citizen, Business, Crime & Judiciary portals:
 *   Priority 1 (Primary): Device GPS -> auto-cascades via GET /api/v1/public/gps/resolve
 *   Priority 2: Official India Post 6-digit PIN code search -> GET /api/v1/public/pincode/:pin
 *   Priority 3: Manual 4-level Cascading Administrative Dropdowns + Street / Landmark Address
 */
import { useEffect, useState } from 'react';
import { get } from '../api';
import { useCT } from './i18n';

export type LocationSource = 'GPS' | 'PIN' | 'MANUAL';

export interface PickerArea {
  id: string;
  parentId?: string | null;
  level?: string;
  nameEn: string;
  nameHi: string;
  childCount?: number;
  coarse?: boolean;
  locationSource?: LocationSource;
}

export interface PinOffice {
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

interface PinLookupResp {
  pin: string;
  found: boolean;
  source: string;
  state?: string;
  district?: string;
  block?: string;
  postOffices: PinOffice[];
  matchedState: PickerArea | null;
  matchedDistrict: PickerArea | null;
  matchedSubArea: PickerArea | null;
}

interface GpsResolveResp {
  lat: number;
  lng: number;
  matchedState?: PickerArea | null;
  matchedDistrict?: PickerArea | null;
  matchedSubArea?: PickerArea | null;
  matchedLeafArea?: PickerArea | null;
  pinCode?: string | null;
  postOffices?: PinOffice[];
  addressLine?: string | null;
  source?: string;
}

export interface LocationValue {
  nodeId: string;
  area: PickerArea;
  pinCode: string;
  postOffice: string;
  addressLine: string;
  location: { lat: number; lng: number } | null;
  locationSource?: LocationSource;
}

function formatPoLabel(po: PinOffice): string {
  return `${po.name} (${po.branchType}${po.block && po.block !== 'NA' ? ` · ${po.block}` : ''})`;
}

export function LocationPicker({
  activeArea,
  onAreaSelected,
  value,
  onChange,
  compact = false
}: {
  activeArea: PickerArea;
  onAreaSelected?: (area: PickerArea) => void;
  value?: {
    pinCode: string;
    postOffice: string;
    addressLine: string;
    location: { lat: number; lng: number } | null;
    locationSource?: LocationSource;
  };
  onChange?: (next: LocationValue) => void;
  compact?: boolean;
}) {
  const { t, locale } = useCT();
  const label = (a: { nameEn: string; nameHi: string }) => (locale === 'hi' ? a.nameHi : a.nameEn);

  const [states, setStates] = useState<PickerArea[]>([]);
  const [districts, setDistricts] = useState<PickerArea[]>([]);
  const [subAreas, setSubAreas] = useState<PickerArea[]>([]);
  const [leafAreas, setLeafAreas] = useState<PickerArea[]>([]);

  const [stateId, setStateId] = useState('');
  const [districtId, setDistrictId] = useState('');
  const [subAreaId, setSubAreaId] = useState('');
  const [leafId, setLeafId] = useState('');

  const [pinInput, setPinInput] = useState(value?.pinCode ?? '');
  const [pinBusy, setPinBusy] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinMeta, setPinMeta] = useState<string | null>(null);
  const [postOffices, setPostOffices] = useState<PinOffice[]>([]);
  const [selectedPo, setSelectedPo] = useState(value?.postOffice ?? '');
  const [addressLine, setAddressLine] = useState(value?.addressLine ?? '');
  const [addressOrigin, setAddressOrigin] = useState<'EMPTY' | 'GPS' | 'PIN' | 'USER'>(() =>
    value?.addressLine ? 'USER' : 'EMPTY'
  );
  const [gps, setGps] = useState<{ lat: number; lng: number } | null>(value?.location ?? null);
  const [gpsBusy, setGpsBusy] = useState(false);
  const [gpsStatus, setGpsStatus] = useState<string | null>(
    value?.location ? `${value.location.lat}, ${value.location.lng}` : null
  );
  const [gpsMeta, setGpsMeta] = useState<string | null>(null);
  const [locationSource, setLocationSource] = useState<LocationSource>(
    value?.locationSource ?? (value?.location ? 'GPS' : 'MANUAL')
  );

  // Load States / UTs once
  useEffect(() => {
    void get<{ areas: PickerArea[] }>('/api/v1/public/areas?level=STATE')
      .then((r) => setStates(r.areas))
      .catch(() => undefined);
  }, []);

  // Load Districts whenever stateId changes
  useEffect(() => {
    if (!stateId) {
      setDistricts([]);
      return;
    }
    void get<{ areas: PickerArea[] }>(`/api/v1/public/areas?parentId=${encodeURIComponent(stateId)}&level=DISTRICT`)
      .then((r) => setDistricts((prev) => (r.areas.length ? r.areas : prev.filter((x) => x.id === districtId))))
      .catch(() => setDistricts((prev) => prev.filter((x) => x.id === districtId)));
  }, [stateId, districtId]);

  // Load Cities / ULBs / Tehsils / Blocks / Authorities whenever districtId changes
  useEffect(() => {
    if (!districtId) {
      setSubAreas([]);
      return;
    }
    void get<{ areas: PickerArea[] }>(`/api/v1/public/areas?parentId=${encodeURIComponent(districtId)}`)
      .then((r) => setSubAreas((prev) => (r.areas.length ? r.areas : prev.filter((x) => x.id === subAreaId))))
      .catch(() => setSubAreas((prev) => prev.filter((x) => x.id === subAreaId)));
  }, [districtId, subAreaId]);

  // Load Wards / Gram Panchayats / Villages whenever subAreaId changes
  useEffect(() => {
    if (!subAreaId) {
      setLeafAreas([]);
      return;
    }
    void get<{ areas: PickerArea[] }>(`/api/v1/public/areas?parentId=${encodeURIComponent(subAreaId)}`)
      .then((r) => setLeafAreas((prev) => (r.areas.length ? r.areas : prev.filter((x) => x.id === leafId))))
      .catch(() => setLeafAreas((prev) => prev.filter((x) => x.id === leafId)));
  }, [subAreaId, leafId]);

  const emitArea = (
    picked: PickerArea,
    overrides?: Partial<{
      pinCode: string;
      postOffice: string;
      addressLine: string;
      location: { lat: number; lng: number } | null;
      locationSource: LocationSource;
    }>
  ) => {
    const source = overrides?.locationSource ?? locationSource;
    const resolved: PickerArea = { ...picked, coarse: (picked.childCount ?? 0) > 0, locationSource: source };
    if (onAreaSelected) onAreaSelected(resolved);
    if (onChange) {
      onChange({
        nodeId: resolved.id,
        area: resolved,
        pinCode: overrides?.pinCode ?? pinInput.trim(),
        postOffice: overrides?.postOffice ?? selectedPo,
        addressLine: overrides?.addressLine ?? addressLine,
        location: overrides?.location !== undefined ? overrides.location : gps,
        locationSource: source
      });
    }
  };

  const emitTextOnly = (
    overrides: Partial<{
      pinCode: string;
      postOffice: string;
      addressLine: string;
      location: { lat: number; lng: number } | null;
      locationSource: LocationSource;
    }>
  ) => {
    if (!onChange) return;
    const source = overrides.locationSource ?? locationSource;
    onChange({
      nodeId: activeArea.id,
      area: { ...activeArea, locationSource: source },
      pinCode: overrides.pinCode ?? pinInput.trim(),
      postOffice: overrides.postOffice ?? selectedPo,
      addressLine: overrides.addressLine ?? addressLine,
      location: overrides.location !== undefined ? overrides.location : gps,
      locationSource: source
    });
  };

  const lookupPin = async () => {
    const clean = pinInput.replace(/\D/g, '').slice(0, 6);
    setPinInput(clean);
    setPinError(null);
    setPinMeta(null);
    if (clean.length !== 6) {
      setPinError(t('locPinInvalid'));
      return;
    }
    setPinBusy(true);
    try {
      const resp = await get<PinLookupResp>(`/api/v1/public/pincode/${clean}`);
      if (!resp.found || resp.postOffices.length === 0) {
        setPostOffices([]);
        setPinError(t('locPinNotFound'));
        return;
      }
      setPostOffices(resp.postOffices);
      const firstPo = resp.postOffices[0]!;
      const poLabel = formatPoLabel(firstPo);
      setSelectedPo(poLabel);
      setPinMeta(
        `${firstPo.district}, ${firstPo.state}${firstPo.block && firstPo.block !== 'NA' ? ` · ${firstPo.block}` : ''} — ${resp.source}`
      );
      setLocationSource('PIN');

      const pinAddress = `${firstPo.name}, ${firstPo.district}, ${firstPo.state} - ${clean}`;
      const shouldFillAddress = !addressLine.trim() || addressOrigin === 'GPS' || addressOrigin === 'PIN';
      const nextAddress = shouldFillAddress ? pinAddress : addressLine;
      if (shouldFillAddress) {
        setAddressLine(nextAddress);
        setAddressOrigin('PIN');
      }

      if (resp.matchedState) {
        setStates((prev) => (prev.some((s) => s.id === resp.matchedState!.id) ? prev : [...prev, resp.matchedState!]));
        setStateId(resp.matchedState.id);
      }
      if (resp.matchedDistrict) {
        setDistricts((prev) =>
          prev.some((d) => d.id === resp.matchedDistrict!.id) ? prev : [...prev, resp.matchedDistrict!]
        );
        setDistrictId(resp.matchedDistrict.id);
      }
      if (resp.matchedSubArea) {
        setSubAreas((prev) =>
          prev.some((s) => s.id === resp.matchedSubArea!.id) ? prev : [...prev, resp.matchedSubArea!]
        );
        setSubAreaId(resp.matchedSubArea.id);
        setLeafId('');
        emitArea(resp.matchedSubArea, {
          pinCode: clean,
          postOffice: poLabel,
          addressLine: nextAddress,
          locationSource: 'PIN'
        });
      } else if (resp.matchedDistrict) {
        setSubAreaId('');
        setLeafId('');
        emitArea(resp.matchedDistrict, {
          pinCode: clean,
          postOffice: poLabel,
          addressLine: nextAddress,
          locationSource: 'PIN'
        });
      } else if (resp.matchedState) {
        emitArea(resp.matchedState, {
          pinCode: clean,
          postOffice: poLabel,
          addressLine: nextAddress,
          locationSource: 'PIN'
        });
      } else {
        emitTextOnly({ pinCode: clean, postOffice: poLabel, addressLine: nextAddress, locationSource: 'PIN' });
      }
    } catch {
      setPinError(t('locPinError'));
    } finally {
      setPinBusy(false);
    }
  };

  const captureGps = () => {
    if (!navigator.geolocation) {
      setGpsStatus(t('locGpsUnsupported'));
      return;
    }
    setGpsBusy(true);
    setGpsStatus(t('locGpsWaiting'));
    setGpsMeta(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords = {
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6))
        };
        setGps(coords);
        setGpsStatus(`${coords.lat}, ${coords.lng}`);
        setLocationSource('GPS');

        void get<GpsResolveResp>(`/api/v1/public/gps/resolve?lat=${coords.lat}&lng=${coords.lng}`)
          .then((resp) => {
            const nextPin = resp.pinCode ? resp.pinCode.replace(/\D/g, '').slice(0, 6) : pinInput;
            const nextPos = resp.postOffices ?? [];
            const firstPo = nextPos[0];
            const nextPoLabel = firstPo ? formatPoLabel(firstPo) : selectedPo;

            if (resp.pinCode) {
              setPinInput(nextPin);
              setPinError(null);
            }
            if (nextPos.length > 0) {
              setPostOffices(nextPos);
              setSelectedPo(nextPoLabel);
              if (firstPo) {
                setPinMeta(
                  `${firstPo.district}, ${firstPo.state}${firstPo.block && firstPo.block !== 'NA' ? ` · ${firstPo.block}` : ''} — ${resp.source ?? 'GPS'}`
                );
              }
            }

            const shouldFillAddress =
              Boolean(resp.addressLine?.trim()) &&
              (!addressLine.trim() || addressOrigin === 'GPS' || addressOrigin === 'PIN');
            const nextAddress = shouldFillAddress && resp.addressLine ? resp.addressLine.trim() : addressLine;
            if (shouldFillAddress && resp.addressLine) {
              setAddressLine(nextAddress);
              setAddressOrigin('GPS');
            }

            if (resp.matchedState) {
              setStates((prev) =>
                prev.some((s) => s.id === resp.matchedState!.id) ? prev : [...prev, resp.matchedState!]
              );
              setStateId(resp.matchedState.id);
            } else {
              setStateId('');
            }

            if (resp.matchedDistrict) {
              setDistricts((prev) =>
                prev.some((d) => d.id === resp.matchedDistrict!.id) ? prev : [...prev, resp.matchedDistrict!]
              );
              setDistrictId(resp.matchedDistrict.id);
            } else {
              setDistrictId('');
            }

            if (resp.matchedSubArea) {
              setSubAreas((prev) =>
                prev.some((s) => s.id === resp.matchedSubArea!.id) ? prev : [...prev, resp.matchedSubArea!]
              );
              setSubAreaId(resp.matchedSubArea.id);
            } else {
              setSubAreaId('');
            }

            if (resp.matchedLeafArea) {
              setLeafAreas((prev) =>
                prev.some((l) => l.id === resp.matchedLeafArea!.id) ? prev : [...prev, resp.matchedLeafArea!]
              );
              setLeafId(resp.matchedLeafArea.id);
            } else {
              setLeafId('');
            }

            const deepest =
              resp.matchedLeafArea ?? resp.matchedSubArea ?? resp.matchedDistrict ?? resp.matchedState ?? null;

            setGpsMeta(deepest ? `${t('locGpsResolved')}: ${label(deepest)}` : t('locGpsResolveFallback'));

            if (deepest) {
              emitArea(deepest, {
                pinCode: nextPin,
                postOffice: nextPoLabel,
                addressLine: nextAddress,
                location: coords,
                locationSource: 'GPS'
              });
            } else {
              emitTextOnly({
                pinCode: nextPin,
                postOffice: nextPoLabel,
                addressLine: nextAddress,
                location: coords,
                locationSource: 'GPS'
              });
            }
          })
          .catch(() => {
            setGpsMeta(t('locGpsResolveFallback'));
            emitTextOnly({ location: coords, locationSource: 'GPS' });
          })
          .finally(() => {
            setGpsBusy(false);
          });
      },
      () => {
        setGpsBusy(false);
        setGpsStatus(t('locGpsDenied'));
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  const clearGps = () => {
    const fallbackSource: LocationSource = pinInput.length === 6 && postOffices.length > 0 ? 'PIN' : 'MANUAL';
    setGps(null);
    setGpsStatus(null);
    setGpsMeta(null);
    setLocationSource(fallbackSource);
    emitTextOnly({ location: null, locationSource: fallbackSource });
  };

  const sourceBadgeLabel =
    locationSource === 'GPS'
      ? t('locSourceGpsLocked')
      : locationSource === 'PIN'
        ? t('locSourcePin')
        : t('locSourceManual');

  const sourceBadgeClass =
    locationSource === 'GPS' ? 'pill-ok' : locationSource === 'PIN' ? 'pill-info' : 'pill-warn';

  return (
    <div className="c-loc-box" data-testid="location-picker">
      {/* Priority Bar: 1. GPS (Primary) -> 2. India Post PIN -> 3. Manual */}
      <div className="c-loc-priority-bar" data-testid="location-priority-bar">
        <div className="c-loc-steps" aria-label={t('locPriorityLabel')}>
          <strong className="small">{t('locPriorityLabel')}:</strong>
          <span className={`c-loc-step${locationSource === 'GPS' ? ' on' : ''}`}>{t('locPriorityGps')}</span>
          <span className="c-loc-arrow" aria-hidden="true">→</span>
          <span className={`c-loc-step${locationSource === 'PIN' ? ' on' : ''}`}>{t('locPriorityPin')}</span>
          <span className="c-loc-arrow" aria-hidden="true">→</span>
          <span className={`c-loc-step${locationSource === 'MANUAL' ? ' on' : ''}`}>{t('locPriorityManual')}</span>
        </div>
        <div className="c-loc-actions">
          <span className={`c-loc-source-badge ${sourceBadgeClass}`} data-testid="loc-source-badge">
            {sourceBadgeLabel}
          </span>
          <button
            type="button"
            className="c-btn-primary small"
            onClick={captureGps}
            disabled={gpsBusy}
            data-testid="loc-priority-gps-btn"
          >
            {gpsBusy ? t('locGpsWaiting') : gps ? t('locResyncGps') : t('locGpsBtn')}
          </button>
          {gps && (
            <button
              type="button"
              className="secondary small"
              onClick={clearGps}
              data-testid="loc-clear-gps-btn"
            >
              {t('locClearGps')}
            </button>
          )}
        </div>
      </div>

      {(gpsStatus || gpsMeta) && (
        <p className="small muted" role="status" data-testid="loc-gps-status">
          {gpsStatus ? `${gpsStatus}` : ''}
          {gpsStatus && gpsMeta ? ' · ' : ''}
          {gpsMeta ?? ''}
        </p>
      )}

      {/* Row 1: Official India Post PIN Code Lookup + Post Office Selector */}
      <div className="c-loc-pin-row">
        <label className="c-field c-loc-pin-field">
          <span>{t('locPinLabel')}</span>
          <div className="c-inline-form">
            <input
              className="c-input"
              inputMode="numeric"
              maxLength={6}
              placeholder="e.g. 201301 / 110001 / 400001"
              value={pinInput}
              data-testid="pin-input"
              onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
            />
            <button type="button" className="secondary" onClick={() => void lookupPin()} disabled={pinBusy} data-testid="pin-search-btn">
              {pinBusy ? t('loading') : t('locPinBtn')}
            </button>
          </div>
          {pinMeta && <small className="ok">{pinMeta}</small>}
          {pinError && <small className="warn">{pinError}</small>}
        </label>

        {postOffices.length > 0 && (
          <label className="c-field c-loc-pin-field">
            <span>{t('locPostOfficeLabel')}</span>
            <select
              className="c-input"
              value={selectedPo}
              data-testid="pin-po-select"
              onChange={(e) => {
                setSelectedPo(e.target.value);
                setLocationSource('PIN');
                emitTextOnly({ postOffice: e.target.value, locationSource: 'PIN' });
              }}
            >
              {postOffices.map((po) => {
                const text = formatPoLabel(po);
                return <option key={`${po.name}-${po.branchType}`} value={text}>{text}</option>;
              })}
            </select>
          </label>
        )}
      </div>

      {/* Row 2: 4-Tier Cascading Administrative Dropdowns (Manual Fallback) */}
      <div className="c-loc-grid">
        <label className="c-field">
          <span>{t('locStateLabel')}</span>
          <select
            className="c-input"
            value={stateId}
            data-testid="loc-state-select"
            onChange={(e) => {
              const id = e.target.value;
              setStateId(id);
              setDistrictId('');
              setSubAreaId('');
              setLeafId('');
              setLocationSource('MANUAL');
              const found = states.find((s) => s.id === id);
              if (found) emitArea(found, { locationSource: 'MANUAL' });
            }}
          >
            <option value="">{t('locSelectState')}</option>
            {states.map((s) => <option key={s.id} value={s.id}>{label(s)}</option>)}
          </select>
        </label>

        <label className="c-field">
          <span>{t('locDistrictLabel')}</span>
          <select
            className="c-input"
            value={districtId}
            disabled={!stateId}
            data-testid="loc-district-select"
            onChange={(e) => {
              const id = e.target.value;
              setDistrictId(id);
              setSubAreaId('');
              setLeafId('');
              setLocationSource('MANUAL');
              const found = districts.find((d) => d.id === id);
              if (found) emitArea(found, { locationSource: 'MANUAL' });
            }}
          >
            <option value="">{t('locSelectDistrict')}</option>
            {districts.map((d) => <option key={d.id} value={d.id}>{label(d)}</option>)}
          </select>
        </label>

        <label className="c-field">
          <span>{t('locSubAreaLabel')}</span>
          <select
            className="c-input"
            value={subAreaId}
            disabled={!districtId}
            data-testid="loc-subarea-select"
            onChange={(e) => {
              const id = e.target.value;
              setSubAreaId(id);
              setLeafId('');
              setLocationSource('MANUAL');
              const found = subAreas.find((s) => s.id === id);
              if (found) emitArea(found, { locationSource: 'MANUAL' });
            }}
          >
            <option value="">{t('locSelectSubArea')}</option>
            {subAreas.map((s) => (
              <option key={s.id} value={s.id}>
                {label(s)} {s.level ? `(${s.level})` : ''}
              </option>
            ))}
          </select>
        </label>

        {leafAreas.length > 0 && (
          <label className="c-field">
            <span>{t('locWardVillageLabel')}</span>
            <select
              className="c-input"
              value={leafId}
              data-testid="loc-leaf-select"
              onChange={(e) => {
                const id = e.target.value;
                setLeafId(id);
                setLocationSource('MANUAL');
                const found = leafAreas.find((l) => l.id === id);
                if (found) emitArea(found, { locationSource: 'MANUAL' });
              }}
            >
              <option value="">{t('locSelectWardVillage')}</option>
              {leafAreas.map((l) => <option key={l.id} value={l.id}>{label(l)}</option>)}
            </select>
          </label>
        )}
      </div>

      {/* Row 3: Detailed Address + GPS Coordinates */}
      {!compact && (
        <div className="c-loc-addr-row">
          <label className="c-field c-loc-addr-field">
            <span>{t('locAddressLabel')}</span>
            <input
              className="c-input"
              maxLength={500}
              placeholder={t('locAddressPlaceholder')}
              value={addressLine}
              data-testid="loc-address-input"
              onChange={(e) => {
                const val = e.target.value;
                setAddressLine(val);
                setAddressOrigin(val.trim() ? 'USER' : 'EMPTY');
                emitTextOnly({ addressLine: val });
              }}
            />
          </label>
          <div className="c-loc-gps-wrap">
            <button type="button" className="secondary" onClick={captureGps} disabled={gpsBusy} data-testid="loc-gps-btn">
              {gps ? t('locGpsCaptured') : t('locGpsBtn')}
            </button>
            {gpsStatus && <small className="muted">{gpsStatus}</small>}
          </div>
        </div>
      )}
    </div>
  );
}
