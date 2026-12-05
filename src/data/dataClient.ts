import { LA_AGENCIES, LA_BBOX } from '../shared/agencies';
import type {
  LiveBikeStation,
  LiveMicromobilityVehicle,
  LiveSnapshot,
  LiveVehicle,
  RouteScheduleRecord,
  ScheduleCatalogIndex,
  StopDirectoryEntry,
} from '../shared/types';

/**
 * Resolves the candidate data base URLs in priority order:
 * 1. Explicit VITE_DATA_BASE_URL env override (if provided at build time)
 * 2. When hosted on GitHub Pages (<owner>.github.io/<repo>/), automatically fetches
 *    from the `live-data` orphan branch via raw.githubusercontent.com so 7-minute
 *    GitHub Action snapshots appear immediately without rebuilding Pages!
 * 3. Bundled static `./data` fallback (works in local dev, preview, and initial deploy)
 */
export function getDataBaseUrls(): string[] {
  const urls: string[] = [];
  const envBase = (import.meta.env.VITE_DATA_BASE_URL as string | undefined)?.trim();
  if (envBase) {
    urls.push(envBase.replace(/\/+$/, ''));
  }

  if (typeof window !== 'undefined') {
    const { hostname, pathname } = window.location;
    if (hostname.endsWith('.github.io')) {
      const owner = hostname.replace(/\.github\.io$/, '');
      const segs = pathname.split('/').filter(Boolean);
      const repo = segs[0] || `${owner}.github.io`;
      urls.push(`https://raw.githubusercontent.com/${owner}/${repo}/live-data`);
    }
  }

  urls.push('./data');
  return urls;
}

async function fetchJsonWithFallback<T>(relativePath: string, cacheBust = false): Promise<T> {
  const bases = getDataBaseUrls();
  const suffix = cacheBust ? `?t=${Math.floor(Date.now() / 30000)}` : '';
  let lastError: unknown;

  for (const base of bases) {
    const url = `${base}/${relativePath.replace(/^\/+/, '')}${suffix}`;
    try {
      const res = await fetch(url, { cache: cacheBust ? 'no-store' : 'default' });
      if (!res.ok) continue;
      return (await res.json()) as T;
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(`Unable to fetch ${relativePath} from any data source`);
}

export function fetchLiveSnapshot(): Promise<LiveSnapshot> {
  return fetchJsonWithFallback<LiveSnapshot>('live.json', true);
}

export function fetchScheduleIndex(): Promise<ScheduleCatalogIndex> {
  return fetchJsonWithFallback<ScheduleCatalogIndex>('schedules/index.json', false);
}

export function fetchRoutesGeoJson(): Promise<GeoJSON.FeatureCollection> {
  return fetchJsonWithFallback<GeoJSON.FeatureCollection>('schedules/routes-geojson.json', false);
}

export function fetchStopsDirectory(): Promise<StopDirectoryEntry[]> {
  return fetchJsonWithFallback<StopDirectoryEntry[]>('schedules/stops.json', false);
}

const routeCache = new Map<string, RouteScheduleRecord[]>();

export async function fetchAgencyRoutes(agencyId: string): Promise<RouteScheduleRecord[]> {
  const cached = routeCache.get(agencyId);
  if (cached) return cached;
  const data = await fetchJsonWithFallback<RouteScheduleRecord[]>(
    `schedules/routes/${agencyId}.json`,
    false
  );
  routeCache.set(agencyId, data);
  return data;
}

function inLABbox(lat: number, lng: number): boolean {
  const [minLng, minLat, maxLng, maxLat] = LA_BBOX;
  return lng >= minLng && lng <= maxLng && lat >= minLat && lat <= maxLat;
}

/**
 * Optional "Direct Browser Live Boost" — refreshes CORS-open public feeds directly
 * from the browser (Metro Bike Share GBFS + Amtraker v3) between 7-min GitHub Action runs.
 */
export async function fetchDirectBrowserBoost(): Promise<{
  amtrakVehicles?: LiveVehicle[];
  metroBikeStations?: LiveBikeStation[];
  birdScooters?: LiveMicromobilityVehicle[];
  fetchedAt: number;
}> {
  const result: {
    amtrakVehicles?: LiveVehicle[];
    metroBikeStations?: LiveBikeStation[];
    birdScooters?: LiveMicromobilityVehicle[];
    fetchedAt: number;
  } = { fetchedAt: Date.now() };

  const tasks: Promise<void>[] = [];

  // 1. Amtraker v3 live trains
  tasks.push(
    (async () => {
      try {
        const res = await fetch('https://api.amtraker.com/v3/trains');
        if (!res.ok) return;
        const data = (await res.json()) as Record<
          string,
          Array<{
            trainID?: string;
            trainNum?: string;
            routeName?: string;
            lat?: number;
            lon?: number;
            velocity?: number;
            destName?: string;
            origName?: string;
            updatedAt?: string;
          }>
        >;
        const list: LiveVehicle[] = [];
        for (const group of Object.values(data)) {
          if (!Array.isArray(group)) continue;
          for (const t of group) {
            if (t.lat == null || t.lon == null || !inLABbox(t.lat, t.lon)) continue;
            list.push({
              id: `amtrak:${t.trainID || t.trainNum}`,
              agencyId: 'amtrak-socal',
              mode: 'rail',
              routeId: 'amtrak-surfliner',
              routeShortName: `${t.routeName || 'Amtrak'} #${t.trainNum || ''}`.trim(),
              routeLongName: t.origName && t.destName ? `${t.origName} → ${t.destName}` : t.routeName,
              routeColor: '#00537E',
              headsign: t.destName ? `To ${t.destName}` : undefined,
              label: `Train ${t.trainNum || ''}`.trim(),
              lat: t.lat,
              lng: t.lon,
              speedMph: t.velocity != null ? Math.round(t.velocity) : undefined,
              status: 'IN_TRANSIT_TO',
              timestamp: t.updatedAt ? Date.parse(t.updatedAt) || Date.now() : Date.now(),
            });
          }
        }
        result.amtrakVehicles = list;
      } catch {
        // ignore CORS/network hiccup
      }
    })()
  );

  // 2. Metro Bike Share GBFS
  tasks.push(
    (async () => {
      try {
        const mbs = LA_AGENCIES.find((a) => a.id === 'metro-bike-share');
        if (!mbs?.feeds.gbfsDiscoveryUrl) return;
        const disc = (await (await fetch(mbs.feeds.gbfsDiscoveryUrl)).json()) as {
          data?: { en?: { feeds?: Array<{ name: string; url: string }> } };
        };
        const feeds = Object.fromEntries(
          (disc.data?.en?.feeds || []).map((f) => [f.name, f.url])
        );
        if (!feeds.station_information || !feeds.station_status) return;
        const [info, status] = await Promise.all([
          fetch(feeds.station_information).then((r) => r.json()),
          fetch(feeds.station_status).then((r) => r.json()),
        ]);
        const sMap = new Map<string, Record<string, number | boolean>>(
          (status.data?.stations || []).map((s: Record<string, number | boolean>) => [
            String(s.station_id),
            s,
          ])
        );
        const stations: LiveBikeStation[] = [];
        for (const st of info.data?.stations || []) {
          if (!inLABbox(st.lat, st.lon)) continue;
          const s = sMap.get(String(st.station_id));
          if (!s) continue;
          const total = Number(s.num_bikes_available ?? 0);
          const ebikes = s.num_ebikes_available != null ? Number(s.num_ebikes_available) : undefined;
          stations.push({
            id: `metro-bike-share:${st.station_id}`,
            agencyId: 'metro-bike-share',
            name: st.name,
            address: st.address,
            lat: st.lat,
            lng: st.lon,
            bikesAvailable: total,
            ebikesAvailable: ebikes,
            classicBikesAvailable: ebikes != null ? Math.max(0, total - ebikes) : undefined,
            docksAvailable: Number(s.num_docks_available ?? 0),
            capacity: st.capacity,
            isRenting: Boolean(s.is_renting ?? true),
            isReturning: Boolean(s.is_returning ?? true),
            lastReported: s.last_reported ? Number(s.last_reported) * 1000 : Date.now(),
          });
        }
        if (stations.length > 0) result.metroBikeStations = stations;
      } catch {
        // ignore CORS/network hiccup
      }
    })()
  );

  await Promise.all(tasks);
  return result;
}
