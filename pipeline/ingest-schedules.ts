import path from 'node:path';
import AdmZip from 'adm-zip';
import { parse as parseCsv } from 'csv-parse/sync';
import { LA_AGENCIES } from '../src/shared/agencies';
import { CURATED_ROUTE_SCHEDULES, SPECIAL_LANDMARKS } from '../src/shared/curated';
import type {
  AgencyDefinition,
  AgencyScheduleSummary,
  DirectionSchedule,
  RouteScheduleRecord,
  RouteStopRef,
  ScheduleCatalogIndex,
  ServiceDay,
  StopDirectoryEntry,
  TransitMode,
} from '../src/shared/types';
import {
  computeHeadways,
  fetchWithTimeout,
  gtfsTimeToMinutes,
  isInLABbox,
  minutesToHHMM,
  normalizeHexColor,
  roundCoord,
  simplifyCoords,
  writeJsonFile,
} from './utils';

const SCHEDULES_DIR = path.resolve(process.cwd(), 'public', 'data', 'schedules');
const MAX_STOPS_PER_DIRECTION = 60;
const MAX_DEPARTURES_STORED = 120;

function readZipEntryText(zip: AdmZip, filename: string): string | null {
  const entry = zip.getEntries().find((e) => path.basename(e.entryName).toLowerCase() === filename.toLowerCase());
  if (!entry) return null;
  return entry.getData().toString('utf8').replace(/^\uFEFF/, '');
}

function parseSmallCsv(text: string | null): Record<string, string>[] {
  if (!text || !text.trim()) return [];
  try {
    return parseCsv(text, {
      columns: true,
      skip_empty_lines: true,
      relax_column_count: true,
      relax_quotes: true,
      trim: true,
    }) as Record<string, string>[];
  } catch {
    return [];
  }
}

/** Fast CSV line splitter supporting quoted fields without loading millions of objects into RAM */
function splitCsvLine(line: string): string[] {
  const result: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  result.push(cur);
  return result;
}

function inferModeFromGtfsRouteType(routeTypeRaw: string | undefined, fallback: TransitMode): TransitMode {
  const rt = Number(routeTypeRaw);
  if (rt === 0 || rt === 1 || rt === 2 || rt === 12 || (rt >= 100 && rt < 200)) return 'rail';
  if (rt === 4 || rt === 1000) return 'ferry';
  if (rt === 7) return 'funicular';
  if (rt === 3 || (rt >= 700 && rt < 800)) return 'bus';
  return fallback;
}

function classifyServiceIds(
  calendarRows: Record<string, string>[],
  calendarDateRows: Record<string, string>[]
): Map<string, Set<ServiceDay>> {
  const map = new Map<string, Set<ServiceDay>>();

  for (const row of calendarRows) {
    const sid = row.service_id;
    if (!sid) continue;
    const days = new Set<ServiceDay>();
    if (
      row.monday === '1' ||
      row.tuesday === '1' ||
      row.wednesday === '1' ||
      row.thursday === '1' ||
      row.friday === '1'
    ) {
      days.add('weekday');
    }
    if (row.saturday === '1') days.add('saturday');
    if (row.sunday === '1') days.add('sunday');
    if (days.size > 0) map.set(sid, days);
  }

  // Agencies that only use calendar_dates.txt (exception_type = 1)
  if (map.size === 0 && calendarDateRows.length > 0) {
    for (const row of calendarDateRows) {
      if (row.exception_type !== '1') continue;
      const sid = row.service_id;
      const dStr = row.date;
      if (!sid || !dStr || dStr.length !== 8) continue;
      const y = Number(dStr.slice(0, 4));
      const m = Number(dStr.slice(4, 6)) - 1;
      const d = Number(dStr.slice(6, 8));
      const dow = new Date(Date.UTC(y, m, d)).getUTCDay();
      const set = map.get(sid) || new Set<ServiceDay>();
      if (dow === 0) set.add('sunday');
      else if (dow === 6) set.add('saturday');
      else set.add('weekday');
      map.set(sid, set);
    }
  }

  return map;
}

async function downloadGtfsZip(agency: AgencyDefinition): Promise<Buffer | null> {
  const urls = [agency.feeds.gtfsStaticUrl, ...(agency.feeds.gtfsStaticFallbacks || [])].filter(
    (u): u is string => Boolean(u)
  );
  for (const url of urls) {
    try {
      const res = await fetchWithTimeout(url, { timeoutMs: 45000 });
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      // ZIP magic bytes PK\x03\x04
      if (buf.length > 100 && buf[0] === 0x50 && buf[1] === 0x4b) {
        return buf;
      }
    } catch {
      // try fallback
    }
  }
  return null;
}

interface ParsedGtfsAgencyResult {
  routes: RouteScheduleRecord[];
  stops: StopDirectoryEntry[];
}

function parseGtfsZip(agency: AgencyDefinition, zipBuf: Buffer): ParsedGtfsAgencyResult {
  const zip = new AdmZip(zipBuf);
  const routeRows = parseSmallCsv(readZipEntryText(zip, 'routes.txt'));
  const stopRows = parseSmallCsv(readZipEntryText(zip, 'stops.txt'));
  const calendarRows = parseSmallCsv(readZipEntryText(zip, 'calendar.txt'));
  const calendarDateRows = parseSmallCsv(readZipEntryText(zip, 'calendar_dates.txt'));
  const tripRows = parseSmallCsv(readZipEntryText(zip, 'trips.txt'));

  const serviceDaysMap = classifyServiceIds(calendarRows, calendarDateRows);

  // Stop lookup
  const stopById = new Map<string, { name: string; code?: string; lat: number; lng: number }>();
  for (const s of stopRows) {
    const lat = Number(s.stop_lat);
    const lng = Number(s.stop_lon);
    if (!s.stop_id || !isInLABbox(lat, lng)) continue;
    stopById.set(s.stop_id, {
      name: s.stop_name || s.stop_id,
      code: s.stop_code || undefined,
      lat: roundCoord(lat, 5),
      lng: roundCoord(lng, 5),
    });
  }

  // Map trips to route + direction + service days + shape
  interface TripInfo {
    tripId: string;
    routeId: string;
    directionId: string;
    headsign: string;
    shapeId?: string;
    days: ServiceDay[];
  }
  const tripById = new Map<string, TripInfo>();
  const shapeCountByRouteDir = new Map<string, Map<string, number>>();

  for (const t of tripRows) {
    if (!t.trip_id || !t.route_id) continue;
    const daySet = serviceDaysMap.get(t.service_id);
    const days: ServiceDay[] = daySet ? Array.from(daySet) : ['weekday'];
    const dirId = t.direction_id || '0';
    tripById.set(t.trip_id, {
      tripId: t.trip_id,
      routeId: t.route_id,
      directionId: dirId,
      headsign: t.trip_headsign || '',
      shapeId: t.shape_id || undefined,
      days,
    });
    if (t.shape_id) {
      const key = `${t.route_id}::${dirId}`;
      const counts = shapeCountByRouteDir.get(key) || new Map<string, number>();
      counts.set(t.shape_id, (counts.get(t.shape_id) || 0) + 1);
      shapeCountByRouteDir.set(key, counts);
    }
  }

  // Pick top 1 representative shape per route+direction (keeps GeoJSON crisp & compact)
  const wantedShapes = new Set<string>();
  const routeShapes = new Map<string, string[]>();
  for (const [rdKey, counts] of shapeCountByRouteDir.entries()) {
    const routeId = rdKey.split('::')[0];
    let bestShape = '';
    let bestCount = -1;
    for (const [shId, cnt] of counts.entries()) {
      if (cnt > bestCount) {
        bestCount = cnt;
        bestShape = shId;
      }
    }
    if (bestShape) {
      wantedShapes.add(bestShape);
      const list = routeShapes.get(routeId) || [];
      if (!list.includes(bestShape)) list.push(bestShape);
      routeShapes.set(routeId, list);
    }
  }

  // Fast scan shapes.txt ONLY for wantedShapes
  const shapePts = new Map<string, Array<{ seq: number; lng: number; lat: number }>>();
  const shapesText = readZipEntryText(zip, 'shapes.txt');
  if (shapesText && wantedShapes.size > 0) {
    const lines = shapesText.split(/\r?\n/);
    const header = splitCsvLine(lines[0]).map((h) => h.trim());
    const iId = header.indexOf('shape_id');
    const iLat = header.indexOf('shape_pt_lat');
    const iLon = header.indexOf('shape_pt_lon');
    const iSeq = header.indexOf('shape_pt_sequence');
    if (iId >= 0 && iLat >= 0 && iLon >= 0 && iSeq >= 0) {
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        if (!line) continue;
        const cols = splitCsvLine(line);
        const sid = cols[iId];
        if (!wantedShapes.has(sid)) continue;
        const lat = Number(cols[iLat]);
        const lng = Number(cols[iLon]);
        if (!isInLABbox(lat, lng)) continue;
        const arr = shapePts.get(sid) || [];
        arr.push({ seq: Number(cols[iSeq]) || arr.length, lng, lat });
        shapePts.set(sid, arr);
      }
    }
  }

  // Fast scan stop_times.txt:
  // 1) Track earliest departure minute for every trip
  // 2) Track full stop list for 1 representative trip per (routeId, directionId, serviceDay)
  const tripFirstDep = new Map<string, { seq: number; min: number }>();
  const repTripForBucket = new Map<string, string>();
  const repTripSet = new Set<string>();

  for (const trip of tripById.values()) {
    for (const day of trip.days) {
      const bucket = `${trip.routeId}::${trip.directionId}::${day}`;
      if (!repTripForBucket.has(bucket)) {
        repTripForBucket.set(bucket, trip.tripId);
        repTripSet.add(trip.tripId);
      }
    }
  }

  const repTripStops = new Map<string, Array<{ seq: number; stopId: string }>>();
  const stopRoutesMap = new Map<string, Set<string>>();

  const stopTimesText = readZipEntryText(zip, 'stop_times.txt');
  if (stopTimesText) {
    const lines = stopTimesText.split(/\r?\n/);
    const header = splitCsvLine(lines[0]).map((h) => h.trim());
    const iTrip = header.indexOf('trip_id');
    const iDep = header.indexOf('departure_time');
    const iArr = header.indexOf('arrival_time');
    const iStop = header.indexOf('stop_id');
    const iSeq = header.indexOf('stop_sequence');

    if (iTrip >= 0 && iStop >= 0 && iSeq >= 0) {
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        if (!line) continue;
        const cols = splitCsvLine(line);
        const tripId = cols[iTrip];
        const trip = tripById.get(tripId);
        if (!trip) continue;
        const seq = Number(cols[iSeq]);
        const rawTime = (iDep >= 0 ? cols[iDep] : '') || (iArr >= 0 ? cols[iArr] : '');
        const mins = gtfsTimeToMinutes(rawTime);

        if (mins != null) {
          const cur = tripFirstDep.get(tripId);
          if (!cur || seq < cur.seq) {
            tripFirstDep.set(tripId, { seq, min: mins });
          }
        }

        if (repTripSet.has(tripId)) {
          const stopId = cols[iStop];
          const arr = repTripStops.get(tripId) || [];
          arr.push({ seq, stopId });
          repTripStops.set(tripId, arr);

          const rSet = stopRoutesMap.get(stopId) || new Set<string>();
          rSet.add(trip.routeId);
          stopRoutesMap.set(stopId, rSet);
        }
      }
    }
  }

  // Group departures & headsigns by (routeId, day, directionId)
  interface BucketAccum {
    headsignCounts: Map<string, number>;
    depMinutes: number[];
    repTripId?: string;
  }
  const buckets = new Map<string, BucketAccum>();

  for (const trip of tripById.values()) {
    const first = tripFirstDep.get(trip.tripId);
    for (const day of trip.days) {
      const key = `${trip.routeId}::${day}::${trip.directionId}`;
      let acc = buckets.get(key);
      if (!acc) {
        acc = {
          headsignCounts: new Map(),
          depMinutes: [],
          repTripId: repTripForBucket.get(`${trip.routeId}::${trip.directionId}::${day}`),
        };
        buckets.set(key, acc);
      }
      if (trip.headsign) {
        acc.headsignCounts.set(trip.headsign, (acc.headsignCounts.get(trip.headsign) || 0) + 1);
      }
      if (first) {
        acc.depMinutes.push(first.min);
      }
    }
  }

  const routeShortById = new Map<string, string>();
  const routes: RouteScheduleRecord[] = [];

  for (const r of routeRows) {
    if (!r.route_id) continue;
    const shortName = (r.route_short_name || r.route_id).trim();
    const longName = (r.route_long_name || r.route_desc || shortName).trim();
    routeShortById.set(r.route_id, shortName);

    const mode = inferModeFromGtfsRouteType(r.route_type, agency.primaryMode);
    const color = normalizeHexColor(r.route_color, agency.color);
    const textColor = normalizeHexColor(r.route_text_color, '#FFFFFF');

    // Simplified geometries for this route
    const shapeIds = routeShapes.get(r.route_id) || [];
    const geometry: [number, number][][] = [];
    for (const sid of shapeIds) {
      const pts = shapePts.get(sid);
      if (!pts || pts.length < 2) continue;
      pts.sort((a, b) => a.seq - b.seq);
      const simp = simplifyCoords(
        pts.map((p) => [p.lng, p.lat]),
        mode === 'rail' ? 0.0002 : 0.00045
      );
      if (simp.length >= 2) geometry.push(simp);
    }

    const schedules: Partial<Record<ServiceDay, DirectionSchedule[]>> = {};
    for (const day of ['weekday', 'saturday', 'sunday'] as ServiceDay[]) {
      const dirList: DirectionSchedule[] = [];
      for (const dirId of ['0', '1']) {
        const acc = buckets.get(`${r.route_id}::${day}::${dirId}`);
        if (!acc || acc.depMinutes.length === 0) continue;

        acc.depMinutes.sort((a, b) => a - b);
        // Deduplicate exact identical departure minutes
        const uniqueMins = acc.depMinutes.filter((m, idx) => idx === 0 || m !== acc.depMinutes[idx - 1]);
        const { peakHeadwayMin, offPeakHeadwayMin } = computeHeadways(uniqueMins);

        let topHeadsign = dirId === '0' ? 'Outbound / Direction 0' : 'Inbound / Direction 1';
        let topCnt = 0;
        for (const [hs, cnt] of acc.headsignCounts.entries()) {
          if (cnt > topCnt) {
            topCnt = cnt;
            topHeadsign = hs;
          }
        }

        const rawStops = (acc.repTripId ? repTripStops.get(acc.repTripId) : []) || [];
        rawStops.sort((a, b) => a.seq - b.seq);
        const stops: RouteStopRef[] = [];
        const step = rawStops.length > MAX_STOPS_PER_DIRECTION ? rawStops.length / MAX_STOPS_PER_DIRECTION : 1;
        for (let idx = 0; idx < rawStops.length; idx = Math.floor(idx + step)) {
          const rs = rawStops[idx];
          const st = stopById.get(rs.stopId);
          if (!st) continue;
          stops.push({
            stopId: `${agency.id}::${rs.stopId}`,
            name: st.name,
            lat: st.lat,
            lng: st.lng,
            sequence: rs.seq,
          });
          if (stops.length >= MAX_STOPS_PER_DIRECTION) break;
        }

        // Sample departures evenly if > MAX_DEPARTURES_STORED
        let depSample = uniqueMins;
        if (uniqueMins.length > MAX_DEPARTURES_STORED) {
          const s = uniqueMins.length / MAX_DEPARTURES_STORED;
          depSample = [];
          for (let i = 0; i < MAX_DEPARTURES_STORED; i++) {
            depSample.push(uniqueMins[Math.floor(i * s)]);
          }
        }

        dirList.push({
          directionId: dirId,
          headsign: topHeadsign,
          firstDeparture: minutesToHHMM(uniqueMins[0]),
          lastDeparture: minutesToHHMM(uniqueMins[uniqueMins.length - 1]),
          peakHeadwayMin,
          offPeakHeadwayMin,
          tripCount: acc.depMinutes.length,
          departures: depSample.map(minutesToHHMM),
          stops,
        });
      }
      if (dirList.length > 0) schedules[day] = dirList;
    }

    routes.push({
      routeId: r.route_id,
      agencyId: agency.id,
      shortName,
      longName,
      mode,
      color,
      textColor,
      description: r.route_desc || undefined,
      routeUrl: r.route_url || agency.scheduleUrl,
      geometry: geometry.length > 0 ? geometry : undefined,
      schedules,
    });
  }

  // Sort routes naturally (numeric first, then alpha)
  routes.sort((a, b) =>
    a.shortName.localeCompare(b.shortName, undefined, { numeric: true, sensitivity: 'base' })
  );

  // Build searchable stop directory (stops served by at least 1 route, capped per agency)
  const stops: StopDirectoryEntry[] = [];
  for (const [stopId, routeIds] of stopRoutesMap.entries()) {
    const st = stopById.get(stopId);
    if (!st) continue;
    stops.push({
      stopId: `${agency.id}::${stopId}`,
      agencyId: agency.id,
      name: st.name,
      code: st.code,
      lat: st.lat,
      lng: st.lng,
      mode: agency.primaryMode,
      routes: Array.from(routeIds)
        .map((rid) => routeShortById.get(rid) || rid)
        .slice(0, 12),
    });
  }

  return { routes, stops };
}

async function main() {
  const startedAt = Date.now();
  console.log('[ingest-schedules] Building Greater LA schedule catalog, route geometries, and stops...');

  const agencySummaries: AgencyScheduleSummary[] = [];
  const geoFeatures: Array<{
    type: 'Feature';
    properties: {
      agencyId: string;
      agencyName: string;
      routeId: string;
      shortName: string;
      longName: string;
      mode: TransitMode;
      color: string;
    };
    geometry: { type: 'MultiLineString'; coordinates: [number, number][][] };
  }> = [];
  const allStops: StopDirectoryEntry[] = [];

  for (const agency of LA_AGENCIES) {
    let routes: RouteScheduleRecord[] = [];
    let stops: StopDirectoryEntry[] = [];
    let dataSource: AgencyScheduleSummary['dataSource'] =
      agency.protocol === 'gbfs' ? 'gbfs' : 'curated';

    if (agency.feeds.gtfsStaticUrl) {
      process.stdout.write(`  Fetching GTFS for ${agency.name}... `);
      const zipBuf = await downloadGtfsZip(agency);
      if (zipBuf) {
        try {
          const parsed = parseGtfsZip(agency, zipBuf);
          if (parsed.routes.length > 0) {
            routes = parsed.routes;
            stops = parsed.stops;
            dataSource = 'gtfs';
            console.log(`OK (${routes.length} routes, ${stops.length} stops)`);
          } else {
            console.log('parsed 0 routes -> using fallback');
          }
        } catch (err) {
          console.log(`parse error (${(err as Error).message.slice(0, 60)}) -> using fallback`);
        }
      } else {
        console.log('unavailable -> using fallback');
      }
    }

    if (routes.length === 0 && CURATED_ROUTE_SCHEDULES[agency.id]) {
      routes = CURATED_ROUTE_SCHEDULES[agency.id];
      dataSource = 'curated';
      // Extract curated stops
      const seen = new Set<string>();
      for (const r of routes) {
        for (const dirs of Object.values(r.schedules)) {
          for (const d of dirs || []) {
            for (const st of d.stops) {
              if (seen.has(st.stopId)) continue;
              seen.add(st.stopId);
              stops.push({
                stopId: st.stopId,
                agencyId: agency.id,
                name: st.name,
                lat: st.lat,
                lng: st.lng,
                mode: r.mode,
                routes: [r.shortName],
              });
            }
          }
        }
      }
    }

    // Write per-agency detailed schedule file
    if (routes.length > 0) {
      writeJsonFile(path.join(SCHEDULES_DIR, 'routes', `${agency.id}.json`), routes, false);
    }

    // Add route polylines to combined GeoJSON (cap bus polylines cleanly per route)
    for (const r of routes) {
      if (r.geometry && r.geometry.length > 0) {
        geoFeatures.push({
          type: 'Feature',
          properties: {
            agencyId: agency.id,
            agencyName: agency.shortName,
            routeId: r.routeId,
            shortName: r.shortName,
            longName: r.longName,
            mode: r.mode,
            color: r.color,
          },
          geometry: {
            type: 'MultiLineString',
            coordinates: r.geometry,
          },
        });
      }
    }

    allStops.push(...stops);

    agencySummaries.push({
      agencyId: agency.id,
      name: agency.name,
      shortName: agency.shortName,
      primaryMode: agency.primaryMode,
      modes: agency.modes,
      color: agency.color,
      serviceArea: agency.serviceArea,
      description: agency.description,
      website: agency.website,
      scheduleUrl: agency.scheduleUrl,
      phone: agency.phone,
      operatingHours: agency.operatingHours,
      bikesAllowed: agency.bikesAllowed,
      accessibility: agency.accessibility,
      fare: agency.fare,
      routeCount: routes.length,
      stopCount: stops.length,
      dataSource,
      lastUpdated: new Date().toISOString(),
      routes: routes.map((r) => {
        const primaryDir =
          r.schedules.weekday?.[0] || r.schedules.saturday?.[0] || r.schedules.sunday?.[0];
        return {
          routeId: r.routeId,
          shortName: r.shortName,
          longName: r.longName,
          mode: r.mode,
          color: r.color,
          textColor: r.textColor,
          firstDeparture: primaryDir?.firstDeparture,
          lastDeparture: primaryDir?.lastDeparture,
          peakHeadwayMin: primaryDir?.peakHeadwayMin,
          tripCount: primaryDir?.tripCount,
        };
      }),
    });
  }

  const index: ScheduleCatalogIndex = {
    generatedAt: new Date().toISOString(),
    totalAgencies: agencySummaries.length,
    totalRoutes: agencySummaries.reduce((s, a) => s + a.routeCount, 0),
    totalStops: allStops.length,
    agencies: agencySummaries,
    landmarks: SPECIAL_LANDMARKS,
  };

  writeJsonFile(path.join(SCHEDULES_DIR, 'index.json'), index, false);
  writeJsonFile(
    path.join(SCHEDULES_DIR, 'routes-geojson.json'),
    { type: 'FeatureCollection', features: geoFeatures },
    false
  );
  // Keep top 4,000 multi-route hubs + rail/ferry stops for fast client-side search
  allStops.sort((a, b) => {
    const modeBoost = (m: TransitMode) => (m === 'rail' || m === 'ferry' || m === 'funicular' ? 50 : 0);
    return b.routes.length + modeBoost(b.mode) - (a.routes.length + modeBoost(a.mode));
  });
  writeJsonFile(path.join(SCHEDULES_DIR, 'stops.json'), allStops.slice(0, 4500), false);

  console.log(
    `[ingest-schedules] Completed in ${((Date.now() - startedAt) / 1000).toFixed(1)}s — ` +
      `${index.totalAgencies} agencies, ${index.totalRoutes} routes, ${geoFeatures.length} route geometries, ` +
      `${Math.min(allStops.length, 4500)} indexed stops.`
  );
}

main().catch((err) => {
  console.error('[ingest-schedules] Fatal error:', err);
  process.exit(1);
});
