import path from 'node:path';
import GtfsRealtimeBindings from 'gtfs-realtime-bindings';
import { LA_AGENCIES, LA_BBOX } from '../src/shared/agencies';
import type {
  AgencyDefinition,
  FeedHealthEntry,
  LiveArrivalPrediction,
  LiveBikeStation,
  LiveMicromobilityVehicle,
  LiveSnapshot,
  LiveVehicle,
  RouteScheduleRecord,
  ScheduleCatalogIndex,
  ServiceAlert,
} from '../src/shared/types';
import { fetchWithTimeout, isInLABbox, readJsonIfExists, roundCoord, writeJsonFile } from './utils';

const DATA_DIR = path.resolve(process.cwd(), 'public', 'data');
const MAX_MICROMOBILITY_PER_OPERATOR = 1500;
const MAX_ARRIVALS_PER_STOP = 6;
const MAX_STOPS_WITH_ARRIVALS = 2500;

interface RouteLookup {
  shortName: string;
  longName: string;
  color: string;
}

function buildRouteLookup(): Map<string, RouteLookup> {
  const map = new Map<string, RouteLookup>();
  const idx = readJsonIfExists<ScheduleCatalogIndex>(path.join(DATA_DIR, 'schedules', 'index.json'));
  if (!idx) return map;
  for (const agency of idx.agencies) {
    for (const r of agency.routes) {
      map.set(`${agency.agencyId}::${r.routeId}`, {
        shortName: r.shortName,
        longName: r.longName,
        color: r.color,
      });
    }
  }
  return map;
}

function buildStopNameLookup(): Map<string, string> {
  const map = new Map<string, string>();
  const idx = readJsonIfExists<ScheduleCatalogIndex>(path.join(DATA_DIR, 'schedules', 'index.json'));
  if (!idx) return map;
  for (const agency of idx.agencies) {
    const routes = readJsonIfExists<RouteScheduleRecord[]>(
      path.join(DATA_DIR, 'schedules', 'routes', `${agency.agencyId}.json`)
    );
    if (!routes) continue;
    for (const route of routes) {
      for (const dayDirs of Object.values(route.schedules)) {
        if (!dayDirs) continue;
        for (const dir of dayDirs) {
          for (const st of dir.stops) {
            map.set(`${agency.agencyId}::${st.stopId}`, st.name);
          }
        }
      }
    }
  }
  return map;
}

function mapVehicleStatus(status?: number | null): LiveVehicle['status'] {
  switch (status) {
    case 0:
      return 'INCOMING_AT';
    case 1:
      return 'STOPPED_AT';
    case 2:
      return 'IN_TRANSIT_TO';
    default:
      return 'ACTIVE';
  }
}

function mapOccupancy(occ?: number | null): string | undefined {
  const labels: Record<number, string> = {
    0: 'Empty',
    1: 'Many seats available',
    2: 'Few seats available',
    3: 'Standing room only',
    4: 'Crushed standing room',
    5: 'Full',
    6: 'Not accepting passengers',
  };
  return occ != null ? labels[occ] : undefined;
}

function extractLocalizedText(
  translated?: { translation?: Array<{ text?: string | null; language?: string | null }> | null } | null
): string {
  if (!translated?.translation?.length) return '';
  const en = translated.translation.find((t) => t.language?.toLowerCase().startsWith('en'));
  return (en?.text || translated.translation[0]?.text || '').trim();
}

async function ingestGtfsRtAgency(
  agency: AgencyDefinition,
  routeLookup: Map<string, RouteLookup>,
  stopLookup: Map<string, string>
): Promise<{
  vehicles: LiveVehicle[];
  arrivals: LiveArrivalPrediction[];
  alerts: ServiceAlert[];
  health: FeedHealthEntry;
}> {
  const start = Date.now();
  const vehicles: LiveVehicle[] = [];
  const arrivals: LiveArrivalPrediction[] = [];
  const alerts: ServiceAlert[] = [];

  if (!agency.feeds.gtfsRtVehiclePositionsUrl && !agency.feeds.gtfsRtTripUpdatesUrl) {
    return {
      vehicles,
      arrivals,
      alerts,
      health: {
        agencyId: agency.id,
        agencyName: agency.shortName,
        mode: agency.primaryMode,
        protocol: agency.protocol,
        status: 'static_only',
        itemCount: 0,
        fetchedAt: Date.now(),
        message: 'Static schedule & rider info only (no open GTFS-RT URL configured)',
      },
    };
  }

  if (agency.feeds.apiKeyEnvVar && !process.env[agency.feeds.apiKeyEnvVar]?.trim()) {
    return {
      vehicles,
      arrivals,
      alerts,
      health: {
        agencyId: agency.id,
        agencyName: agency.shortName,
        mode: agency.primaryMode,
        protocol: agency.protocol,
        status: 'needs_key',
        itemCount: 0,
        fetchedAt: Date.now(),
        message: `Set repository secret ${agency.feeds.apiKeyEnvVar} to enable live GTFS-RT vehicles`,
      },
    };
  }

  const fetchOpts = {
    timeoutMs: 14000,
    apiKeyEnvVar: agency.feeds.apiKeyEnvVar,
    apiKeyHeader: agency.feeds.apiKeyHeader,
    apiKeyQueryParam: agency.feeds.apiKeyQueryParam,
  };

  let vpOk = false;
  let errorNote: string | undefined;

  // 1. Vehicle Positions
  if (agency.feeds.gtfsRtVehiclePositionsUrl) {
    try {
      const res = await fetchWithTimeout(agency.feeds.gtfsRtVehiclePositionsUrl, fetchOpts);
      if (!res.ok) {
        errorNote = `VP HTTP ${res.status}`;
      } else {
        const buf = new Uint8Array(await res.arrayBuffer());
        const feed = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(buf);
        vpOk = true;
        for (const entity of feed.entity) {
          const vp = entity.vehicle;
          const pos = vp?.position;
          if (!vp || !pos || pos.latitude == null || pos.longitude == null) continue;
          if (!isInLABbox(pos.latitude, pos.longitude)) continue;

          const routeId = vp.trip?.routeId || '';
          const meta = routeLookup.get(`${agency.id}::${routeId}`);
          const ts = vp.timestamp ? Number(vp.timestamp) * 1000 : Date.now();
          const stopId = vp.stopId || undefined;

          vehicles.push({
            id: `${agency.id}:${vp.vehicle?.id || entity.id}`,
            agencyId: agency.id,
            mode: agency.primaryMode,
            routeId: routeId || 'unknown',
            routeShortName: meta?.shortName || routeId || agency.shortName,
            routeLongName: meta?.longName,
            routeColor: meta?.color || agency.color,
            tripId: vp.trip?.tripId || undefined,
            label: vp.vehicle?.label || vp.vehicle?.id || undefined,
            lat: roundCoord(pos.latitude, 5),
            lng: roundCoord(pos.longitude, 5),
            bearing: pos.bearing != null && Number.isFinite(pos.bearing) ? Math.round(pos.bearing) : undefined,
            speedMph:
              pos.speed != null && Number.isFinite(pos.speed) && pos.speed > 0
                ? Math.round(pos.speed * 2.23694)
                : undefined,
            status: mapVehicleStatus(vp.currentStatus),
            nextStopId: stopId,
            nextStopName: stopId ? stopLookup.get(`${agency.id}::${stopId}`) : undefined,
            occupancy: mapOccupancy(vp.occupancyStatus),
            timestamp: ts,
          });
        }
      }
    } catch (err) {
      errorNote = `VP ${(err as Error).message.slice(0, 80)}`;
    }
  }

  // 2. Trip Updates (live arrival predictions)
  if (agency.feeds.gtfsRtTripUpdatesUrl) {
    try {
      const res = await fetchWithTimeout(agency.feeds.gtfsRtTripUpdatesUrl, fetchOpts);
      if (res.ok) {
        const buf = new Uint8Array(await res.arrayBuffer());
        const feed = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(buf);
        const nowMs = Date.now();
        const horizonMs = nowMs + 90 * 60 * 1000; // next 90 min
        for (const entity of feed.entity) {
          const tu = entity.tripUpdate;
          if (!tu?.stopTimeUpdate?.length) continue;
          const routeId = tu.trip?.routeId || '';
          const meta = routeLookup.get(`${agency.id}::${routeId}`);
          for (const stu of tu.stopTimeUpdate) {
            const stopId = stu.stopId;
            if (!stopId) continue;
            const rawTime = stu.arrival?.time ?? stu.departure?.time;
            if (!rawTime) continue;
            const arrMs = Number(rawTime) * 1000;
            if (arrMs < nowMs - 60_000 || arrMs > horizonMs) continue;
            arrivals.push({
              agencyId: agency.id,
              routeId: routeId || 'unknown',
              routeShortName: meta?.shortName || routeId || agency.shortName,
              stopId: `${agency.id}::${stopId}`,
              stopName: stopLookup.get(`${agency.id}::${stopId}`),
              tripId: tu.trip?.tripId || undefined,
              arrivalTime: arrMs,
              delaySeconds: stu.arrival?.delay ?? stu.departure?.delay ?? undefined,
              isRealtime: true,
            });
          }
        }
      }
    } catch {
      // Trip updates are optional enhancement; vehicle positions still succeed
    }
  }

  // 3. Service Alerts
  if (agency.feeds.gtfsRtAlertsUrl) {
    try {
      const res = await fetchWithTimeout(agency.feeds.gtfsRtAlertsUrl, fetchOpts);
      if (res.ok) {
        const buf = new Uint8Array(await res.arrayBuffer());
        const feed = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(buf);
        for (const entity of feed.entity) {
          const al = entity.alert;
          if (!al) continue;
          const header = extractLocalizedText(al.headerText);
          const description = extractLocalizedText(al.descriptionText);
          if (!header && !description) continue;
          const routeIds = Array.from(
            new Set(
              (al.informedEntity || [])
                .map((ie) => ie.routeId)
                .filter((id): id is string => Boolean(id))
            )
          );
          const sev =
            al.effect === 1 || al.effect === 2
              ? 'severe'
              : al.effect === 3 || al.effect === 4
              ? 'warning'
              : 'info';
          alerts.push({
            id: `${agency.id}:${entity.id}`,
            agencyId: agency.id,
            severity: sev,
            header: header || description.slice(0, 120),
            description: description || header,
            routeIds,
            url: extractLocalizedText(al.url) || agency.website,
          });
        }
      }
    } catch {
      // Alerts optional
    }
  }

  return {
    vehicles,
    arrivals,
    alerts,
    health: {
      agencyId: agency.id,
      agencyName: agency.shortName,
      mode: agency.primaryMode,
      protocol: agency.protocol,
      status: vpOk ? 'ok' : 'error',
      itemCount: vehicles.length,
      fetchedAt: Date.now(),
      latencyMs: Date.now() - start,
      message: vpOk
        ? `${vehicles.length} live vehicles, ${alerts.length} alerts`
        : errorNote || 'Feed unavailable',
    },
  };
}

interface AmtrakerTrain {
  trainID?: string;
  trainNum?: string;
  routeName?: string;
  lat?: number;
  lon?: number;
  heading?: string;
  velocity?: number;
  destName?: string;
  origName?: string;
  trainState?: string;
  statusMsg?: string;
  updatedAt?: string;
  stations?: Array<{ name?: string; status?: string; schArr?: string; arr?: string }>;
}

const HEADING_TO_BEARING: Record<string, number> = {
  N: 0,
  NE: 45,
  E: 90,
  SE: 135,
  S: 180,
  SW: 225,
  W: 270,
  NW: 315,
};

async function ingestAmtraker(agency: AgencyDefinition): Promise<{
  vehicles: LiveVehicle[];
  health: FeedHealthEntry;
}> {
  const start = Date.now();
  const vehicles: LiveVehicle[] = [];
  try {
    const res = await fetchWithTimeout('https://api.amtraker.com/v3/trains', { timeoutMs: 14000 });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const payload = (await res.json()) as Record<string, AmtrakerTrain[]>;
    for (const trainList of Object.values(payload)) {
      if (!Array.isArray(trainList)) continue;
      for (const t of trainList) {
        if (t.lat == null || t.lon == null) continue;
        if (!isInLABbox(t.lat, t.lon)) continue;
        const nextSt = t.stations?.find((s) => s.status === 'Enroute' || s.status === 'Station');
        vehicles.push({
          id: `amtrak:${t.trainID || t.trainNum}`,
          agencyId: agency.id,
          mode: 'rail',
          routeId: 'amtrak-surfliner',
          routeShortName: `${t.routeName || 'Amtrak'} #${t.trainNum || ''}`.trim(),
          routeLongName: t.origName && t.destName ? `${t.origName} → ${t.destName}` : t.routeName,
          routeColor: agency.color,
          headsign: t.destName ? `To ${t.destName}` : undefined,
          label: `Train ${t.trainNum || ''}`.trim(),
          lat: roundCoord(t.lat, 5),
          lng: roundCoord(t.lon, 5),
          bearing: t.heading ? HEADING_TO_BEARING[t.heading.toUpperCase()] : undefined,
          speedMph: t.velocity != null ? Math.round(t.velocity) : undefined,
          status: t.trainState === 'Active' ? 'IN_TRANSIT_TO' : 'ACTIVE',
          nextStopName: nextSt?.name,
          timestamp: t.updatedAt ? Date.parse(t.updatedAt) || Date.now() : Date.now(),
        });
      }
    }
    return {
      vehicles,
      health: {
        agencyId: agency.id,
        agencyName: agency.shortName,
        mode: 'rail',
        protocol: 'amtraker',
        status: 'ok',
        itemCount: vehicles.length,
        fetchedAt: Date.now(),
        latencyMs: Date.now() - start,
        message: `${vehicles.length} active Amtrak trains in Greater LA`,
      },
    };
  } catch (err) {
    return {
      vehicles,
      health: {
        agencyId: agency.id,
        agencyName: agency.shortName,
        mode: 'rail',
        protocol: 'amtraker',
        status: 'error',
        itemCount: 0,
        fetchedAt: Date.now(),
        latencyMs: Date.now() - start,
        message: (err as Error).message.slice(0, 90),
      },
    };
  }
}

interface GbfsDiscovery {
  data?: Record<string, { feeds?: Array<{ name: string; url: string }> }> & {
    feeds?: Array<{ name: string; url: string }>;
  };
}

function resolveGbfsFeeds(discovery: GbfsDiscovery): Record<string, string> {
  const map: Record<string, string> = {};
  const data = discovery.data;
  if (!data) return map;
  let feedList = data.feeds;
  if (!feedList) {
    const langObj = data.en || data['en-US'] || Object.values(data)[0];
    feedList = langObj?.feeds;
  }
  if (Array.isArray(feedList)) {
    for (const f of feedList) {
      if (f.name && f.url) map[f.name] = f.url;
    }
  }
  return map;
}

async function ingestGbfsAgency(agency: AgencyDefinition): Promise<{
  bikeStations: LiveBikeStation[];
  micromobility: LiveMicromobilityVehicle[];
  health: FeedHealthEntry;
}> {
  const start = Date.now();
  const bikeStations: LiveBikeStation[] = [];
  const micromobility: LiveMicromobilityVehicle[] = [];

  if (!agency.feeds.gbfsDiscoveryUrl) {
    return {
      bikeStations,
      micromobility,
      health: {
        agencyId: agency.id,
        agencyName: agency.shortName,
        mode: agency.primaryMode,
        protocol: 'gbfs',
        status: 'static_only',
        itemCount: 0,
        fetchedAt: Date.now(),
      },
    };
  }

  try {
    const discRes = await fetchWithTimeout(agency.feeds.gbfsDiscoveryUrl, { timeoutMs: 12000 });
    if (!discRes.ok) throw new Error(`Discovery HTTP ${discRes.status}`);
    const discJson = (await discRes.json()) as GbfsDiscovery;
    const feeds = resolveGbfsFeeds(discJson);

    // Optional vehicle_types lookup (to distinguish classic bikes, e-bikes, scooters)
    const vehicleTypeMap = new Map<string, string>();
    if (feeds.vehicle_types) {
      try {
        const vtRes = await fetchWithTimeout(feeds.vehicle_types, { timeoutMs: 10000 });
        if (vtRes.ok) {
          const vtJson = (await vtRes.json()) as {
            data?: {
              vehicle_types?: Array<{
                vehicle_type_id: string;
                form_factor?: string;
                propulsion_type?: string;
              }>;
            };
          };
          for (const vt of vtJson.data?.vehicle_types || []) {
            const ff = (vt.form_factor || '').toLowerCase();
            const prop = (vt.propulsion_type || '').toLowerCase();
            if (ff.includes('scooter')) vehicleTypeMap.set(vt.vehicle_type_id, 'scooter');
            else if (ff.includes('moped')) vehicleTypeMap.set(vt.vehicle_type_id, 'moped');
            else if (prop.includes('electric')) vehicleTypeMap.set(vt.vehicle_type_id, 'ebike');
            else vehicleTypeMap.set(vt.vehicle_type_id, 'bike');
          }
        }
      } catch {
        // optional
      }
    }

    // Station-based bike share (e.g. Metro Bike Share)
    if (feeds.station_information && feeds.station_status) {
      const [infoRes, statusRes] = await Promise.all([
        fetchWithTimeout(feeds.station_information, { timeoutMs: 12000 }),
        fetchWithTimeout(feeds.station_status, { timeoutMs: 12000 }),
      ]);
      if (infoRes.ok && statusRes.ok) {
        const infoJson = (await infoRes.json()) as {
          data?: {
            stations?: Array<{
              station_id: string;
              name: string;
              address?: string;
              lat: number;
              lon: number;
              capacity?: number;
            }>;
          };
        };
        const statusJson = (await statusRes.json()) as {
          data?: {
            stations?: Array<{
              station_id: string;
              num_bikes_available?: number;
              num_ebikes_available?: number;
              num_docks_available?: number;
              is_renting?: boolean | number;
              is_returning?: boolean | number;
              last_reported?: number;
              vehicle_types_available?: Array<{ vehicle_type_id: string; count: number }>;
            }>;
          };
        };

        const statusById = new Map(
          (statusJson.data?.stations || []).map((s) => [String(s.station_id), s])
        );

        for (const st of infoJson.data?.stations || []) {
          if (!isInLABbox(st.lat, st.lon)) continue;
          const s = statusById.get(String(st.station_id));
          if (!s) continue;

          let ebikes = s.num_ebikes_available;
          let classic: number | undefined;
          if (s.vehicle_types_available?.length) {
            let eCount = 0;
            let cCount = 0;
            for (const vta of s.vehicle_types_available) {
              const kind = vehicleTypeMap.get(vta.vehicle_type_id);
              if (kind === 'ebike') eCount += vta.count;
              else cCount += vta.count;
            }
            if (ebikes == null) ebikes = eCount;
            classic = cCount;
          }

          const totalBikes = s.num_bikes_available ?? (classic ?? 0) + (ebikes ?? 0);
          if (classic == null && ebikes != null) {
            classic = Math.max(0, totalBikes - ebikes);
          }

          bikeStations.push({
            id: `${agency.id}:${st.station_id}`,
            agencyId: agency.id,
            name: st.name,
            address: st.address,
            lat: roundCoord(st.lat, 5),
            lng: roundCoord(st.lon, 5),
            bikesAvailable: totalBikes,
            classicBikesAvailable: classic,
            ebikesAvailable: ebikes,
            docksAvailable: s.num_docks_available ?? 0,
            capacity: st.capacity,
            isRenting: Boolean(s.is_renting ?? true),
            isReturning: Boolean(s.is_returning ?? true),
            lastReported: s.last_reported ? s.last_reported * 1000 : Date.now(),
          });
        }
      }
    }

    // Free-floating scooters & dockless e-bikes (Bird, Lime, Veo, Spin)
    const freeUrl = feeds.free_bike_status || feeds.vehicle_status;
    if (freeUrl) {
      const freeRes = await fetchWithTimeout(freeUrl, { timeoutMs: 14000 });
      if (freeRes.ok) {
        const freeJson = (await freeRes.json()) as {
          data?: {
            bikes?: Array<{
              bike_id?: string;
              vehicle_id?: string;
              lat?: number;
              lon?: number;
              is_reserved?: boolean | number;
              is_disabled?: boolean | number;
              vehicle_type_id?: string;
              current_fuel_percent?: number;
              current_range_meters?: number;
              rental_uris?: { web?: string; ios?: string; android?: string };
            }>;
            vehicles?: Array<{
              bike_id?: string;
              vehicle_id?: string;
              lat?: number;
              lon?: number;
              is_reserved?: boolean | number;
              is_disabled?: boolean | number;
              vehicle_type_id?: string;
              current_fuel_percent?: number;
              current_range_meters?: number;
              rental_uris?: { web?: string; ios?: string; android?: string };
            }>;
          };
        };
        const rawList = freeJson.data?.bikes || freeJson.data?.vehicles || [];
        for (const item of rawList) {
          if (micromobility.length >= MAX_MICROMOBILITY_PER_OPERATOR) break;
          if (item.is_disabled || item.is_reserved) continue;
          if (item.lat == null || item.lon == null) continue;
          if (!isInLABbox(item.lat, item.lon)) continue;
          const vTypeRaw = item.vehicle_type_id
            ? vehicleTypeMap.get(item.vehicle_type_id)
            : undefined;
          const vehicleType: LiveMicromobilityVehicle['vehicleType'] =
            vTypeRaw === 'ebike' || vTypeRaw === 'bike' || vTypeRaw === 'moped'
              ? vTypeRaw
              : agency.primaryMode === 'bike'
              ? 'bike'
              : 'scooter';

          const fuel = item.current_fuel_percent;
          const batteryPct =
            fuel != null && Number.isFinite(fuel)
              ? Math.round(fuel <= 1 ? fuel * 100 : fuel)
              : undefined;

          micromobility.push({
            id: `${agency.id}:${item.bike_id || item.vehicle_id || micromobility.length}`,
            agencyId: agency.id,
            operatorName: agency.shortName,
            vehicleType,
            lat: roundCoord(item.lat, 5),
            lng: roundCoord(item.lon, 5),
            batteryPct,
            rangeMeters: item.current_range_meters ? Math.round(item.current_range_meters) : undefined,
            deepLink: item.rental_uris?.web || agency.website,
          });
        }
      }
    }

    const count = bikeStations.length + micromobility.length;
    return {
      bikeStations,
      micromobility,
      health: {
        agencyId: agency.id,
        agencyName: agency.shortName,
        mode: agency.primaryMode,
        protocol: 'gbfs',
        status: count > 0 ? 'ok' : 'degraded',
        itemCount: count,
        fetchedAt: Date.now(),
        latencyMs: Date.now() - start,
        message:
          bikeStations.length > 0
            ? `${bikeStations.length} bike stations live`
            : `${micromobility.length} free-floating vehicles live`,
      },
    };
  } catch (err) {
    return {
      bikeStations,
      micromobility,
      health: {
        agencyId: agency.id,
        agencyName: agency.shortName,
        mode: agency.primaryMode,
        protocol: 'gbfs',
        status: 'error',
        itemCount: 0,
        fetchedAt: Date.now(),
        latencyMs: Date.now() - start,
        message: (err as Error).message.slice(0, 90),
      },
    };
  }
}

async function main() {
  const startedAt = Date.now();
  console.log('[ingest-live] Starting Greater LA live transit snapshot ingestion...');

  const routeLookup = buildRouteLookup();
  const stopLookup = buildStopNameLookup();

  const allVehicles: LiveVehicle[] = [];
  const allBikeStations: LiveBikeStation[] = [];
  const allMicromobility: LiveMicromobilityVehicle[] = [];
  const allArrivals: LiveArrivalPrediction[] = [];
  const allAlerts: ServiceAlert[] = [];
  const feedHealth: FeedHealthEntry[] = [];

  await Promise.all(
    LA_AGENCIES.map(async (agency) => {
      if (agency.protocol === 'amtraker') {
        const res = await ingestAmtraker(agency);
        allVehicles.push(...res.vehicles);
        feedHealth.push(res.health);
      } else if (agency.protocol === 'gbfs') {
        const res = await ingestGbfsAgency(agency);
        allBikeStations.push(...res.bikeStations);
        allMicromobility.push(...res.micromobility);
        feedHealth.push(res.health);
      } else if (agency.protocol === 'gtfs-rt') {
        const res = await ingestGtfsRtAgency(agency, routeLookup, stopLookup);
        allVehicles.push(...res.vehicles);
        allArrivals.push(...res.arrivals);
        allAlerts.push(...res.alerts);
        feedHealth.push(res.health);
      } else {
        feedHealth.push({
          agencyId: agency.id,
          agencyName: agency.shortName,
          mode: agency.primaryMode,
          protocol: agency.protocol,
          status: 'static_only',
          itemCount: 0,
          fetchedAt: Date.now(),
          message: 'Curated schedule & terminal directory',
        });
      }
    })
  );

  // Group arrivals by stopId (keep soonest MAX_ARRIVALS_PER_STOP per stop, cap total stops)
  const arrivalsGrouped = new Map<string, LiveArrivalPrediction[]>();
  for (const arr of allArrivals) {
    const list = arrivalsGrouped.get(arr.stopId) || [];
    list.push(arr);
    arrivalsGrouped.set(arr.stopId, list);
  }
  const arrivalsByStop: Record<string, LiveArrivalPrediction[]> = {};
  let stopCount = 0;
  for (const [stopId, list] of arrivalsGrouped.entries()) {
    if (stopCount >= MAX_STOPS_WITH_ARRIVALS) break;
    list.sort((a, b) => a.arrivalTime - b.arrivalTime);
    arrivalsByStop[stopId] = list.slice(0, MAX_ARRIVALS_PER_STOP);
    stopCount++;
  }

  // Sort health cleanly
  feedHealth.sort((a, b) => {
    const rank = { ok: 0, degraded: 1, needs_key: 2, static_only: 3, error: 4 };
    return rank[a.status] - rank[b.status] || a.agencyName.localeCompare(b.agencyName);
  });

  const now = new Date();
  const totalBikesAvailable = allBikeStations.reduce((s, st) => s + st.bikesAvailable, 0);
  const totalEbikesAvailable = allBikeStations.reduce((s, st) => s + (st.ebikesAvailable ?? 0), 0);

  const snapshot: LiveSnapshot = {
    generatedAt: now.toISOString(),
    generatedAtEpoch: now.getTime(),
    refreshIntervalMinutes: 7,
    bbox: LA_BBOX,
    summary: {
      totalVehicles: allVehicles.length,
      railVehicles: allVehicles.filter((v) => v.mode === 'rail').length,
      busVehicles: allVehicles.filter((v) => v.mode === 'bus').length,
      ferryVehicles: allVehicles.filter((v) => v.mode === 'ferry').length,
      bikeStations: allBikeStations.length,
      totalBikesAvailable,
      totalEbikesAvailable,
      scootersAvailable: allMicromobility.length,
      activeAlerts: allAlerts.length,
      healthyFeeds: feedHealth.filter((f) => f.status === 'ok').length,
      totalFeeds: feedHealth.filter((f) => f.status !== 'static_only').length,
    },
    vehicles: allVehicles,
    bikeStations: allBikeStations,
    micromobility: allMicromobility,
    arrivalsByStop,
    alerts: allAlerts.slice(0, 100),
    feedHealth,
  };

  writeJsonFile(path.join(DATA_DIR, 'live.json'), snapshot, false);
  writeJsonFile(
    path.join(DATA_DIR, 'live-status.json'),
    {
      generatedAt: snapshot.generatedAt,
      refreshIntervalMinutes: snapshot.refreshIntervalMinutes,
      summary: snapshot.summary,
      feedHealth: snapshot.feedHealth,
    },
    true
  );

  console.log(
    `[ingest-live] Done in ${((Date.now() - startedAt) / 1000).toFixed(1)}s — ` +
      `${snapshot.summary.totalVehicles} vehicles, ${snapshot.summary.bikeStations} bike stations ` +
      `(${snapshot.summary.totalBikesAvailable} bikes), ${snapshot.summary.scootersAvailable} scooters/ebikes, ` +
      `${snapshot.summary.activeAlerts} alerts (${snapshot.summary.healthyFeeds}/${snapshot.summary.totalFeeds} live feeds OK)`
  );
  for (const h of feedHealth) {
    console.log(`  [${h.status.padEnd(11)}] ${h.agencyName.padEnd(16)} ${h.message || ''}`);
  }
}

main().catch((err) => {
  console.error('[ingest-live] Fatal error:', err);
  process.exit(1);
});
