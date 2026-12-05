import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bike,
  BookOpen,
  Bus,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Compass,
  Layers,
  Map as MapIcon,
  Moon,
  RefreshCw,
  Search,
  Ship,
  Sparkles,
  Sun,
  TrainFront,
  Zap,
} from 'lucide-react';
import { AgencyGuide } from './components/AgencyGuide';
import { FeedMonitor } from './components/FeedMonitor';
import { ScheduleExplorer } from './components/ScheduleExplorer';
import { TransitMap, type FlyToTarget } from './components/TransitMap';
import {
  fetchAgencyRoutes,
  fetchDirectBrowserBoost,
  fetchLiveSnapshot,
  fetchRoutesGeoJson,
  fetchScheduleIndex,
  fetchStopsDirectory,
} from './data/dataClient';
import { LA_AGENCIES, MODE_META } from './shared/agencies';
import { BASEMAPS, BASEMAP_BY_ID, type BasemapId } from './shared/basemaps';
import type {
  LiveSnapshot,
  RouteScheduleRecord,
  ScheduleCatalogIndex,
  StopDirectoryEntry,
  TransitMode,
} from './shared/types';

type SidebarTab = 'layers' | 'schedules' | 'agencies' | 'feeds';

const REFRESH_INTERVAL_SEC = 7 * 60;

function getInitialBasemap(): BasemapId {
  try {
    const saved = window.localStorage.getItem('la-transit-basemap') as BasemapId | null;
    if (saved && BASEMAP_BY_ID[saved]) return saved;
  } catch {
    // ignore storage errors
  }
  return 'dark';
}

export function App() {
  const [basemap, setBasemap] = useState<BasemapId>(getInitialBasemap);
  const [basemapMenuOpen, setBasemapMenuOpen] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => BASEMAP_BY_ID[getInitialBasemap()].uiTheme);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [activeTab, setActiveTab] = useState<SidebarTab>('layers');

  const selectBasemap = useCallback((id: BasemapId) => {
    setBasemap(id);
    setTheme(BASEMAP_BY_ID[id].uiTheme);
    setBasemapMenuOpen(false);
    try {
      window.localStorage.setItem('la-transit-basemap', id);
    } catch {
      // ignore
    }
  }, []);

  const [snapshot, setSnapshot] = useState<LiveSnapshot | null>(null);
  const [catalog, setCatalog] = useState<ScheduleCatalogIndex | null>(null);
  const [routesGeoJson, setRoutesGeoJson] = useState<GeoJSON.FeatureCollection | null>(null);
  const [stopsDir, setStopsDir] = useState<StopDirectoryEntry[]>([]);

  const [refreshing, setRefreshing] = useState(false);
  const [secondsUntilRefresh, setSecondsUntilRefresh] = useState(REFRESH_INTERVAL_SEC);
  const [directBoostEnabled, setDirectBoostEnabled] = useState(true);
  const [lastBoostAt, setLastBoostAt] = useState<number | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [enabledModes, setEnabledModes] = useState<Record<TransitMode, boolean>>({
    rail: true,
    bus: true,
    bike: true,
    scooter: true,
    ferry: true,
    funicular: true,
    microtransit: true,
  });
  const [selectedAgencies, setSelectedAgencies] = useState<Set<string>>(new Set());
  const [showRouteLines, setShowRouteLines] = useState(true);

  const [selectedRoute, setSelectedRoute] = useState<RouteScheduleRecord | null>(null);
  const [loadingRoute, setLoadingRoute] = useState(false);
  const [flyTo, setFlyTo] = useState<FlyToTarget | null>(null);

  const [globalQuery, setGlobalQuery] = useState('');

  const refreshLive = useCallback(async () => {
    setRefreshing(true);
    try {
      const live = await fetchLiveSnapshot();
      setSnapshot(live);
      setLoadError(null);
      setSecondsUntilRefresh(REFRESH_INTERVAL_SEC);
    } catch (err) {
      setLoadError((err as Error).message);
    } finally {
      setRefreshing(false);
    }
  }, []);

  // Initial load: static schedule catalog + route shapes + stops + live snapshot
  useEffect(() => {
    refreshLive();
    fetchScheduleIndex()
      .then(setCatalog)
      .catch(() => {});
    fetchRoutesGeoJson()
      .then(setRoutesGeoJson)
      .catch(() => {});
    fetchStopsDirectory()
      .then(setStopsDir)
      .catch(() => {});
  }, [refreshLive]);

  // 7-minute auto-refresh countdown loop
  useEffect(() => {
    const id = window.setInterval(() => {
      setSecondsUntilRefresh((prev) => {
        if (prev <= 1) {
          refreshLive();
          return REFRESH_INTERVAL_SEC;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [refreshLive]);

  // Optional 60-second Direct Browser Live Boost for CORS-open feeds (Metro Bike + Amtrak)
  useEffect(() => {
    if (!directBoostEnabled) return;
    let cancelled = false;
    const runBoost = async () => {
      const boost = await fetchDirectBrowserBoost();
      if (cancelled) return;
      if (boost.amtrakVehicles || boost.metroBikeStations) {
        setLastBoostAt(boost.fetchedAt);
        setSnapshot((cur) => {
          if (!cur) return cur;
          const nextVehicles = boost.amtrakVehicles
            ? [
                ...cur.vehicles.filter((v) => v.agencyId !== 'amtrak-socal'),
                ...boost.amtrakVehicles,
              ]
            : cur.vehicles;
          const nextBikes = boost.metroBikeStations
            ? [
                ...cur.bikeStations.filter((b) => b.agencyId !== 'metro-bike-share'),
                ...boost.metroBikeStations,
              ]
            : cur.bikeStations;
          return {
            ...cur,
            vehicles: nextVehicles,
            bikeStations: nextBikes,
            summary: {
              ...cur.summary,
              totalVehicles: nextVehicles.length,
              railVehicles: nextVehicles.filter((v) => v.mode === 'rail').length,
              busVehicles: nextVehicles.filter((v) => v.mode === 'bus').length,
              bikeStations: nextBikes.length,
              totalBikesAvailable: nextBikes.reduce((s, b) => s + b.bikesAvailable, 0),
              totalEbikesAvailable: nextBikes.reduce((s, b) => s + (b.ebikesAvailable ?? 0), 0),
            },
          };
        });
      }
    };
    const timer = window.setInterval(runBoost, 60_000);
    // Run first boost 5s after mount so initial paint is instant
    const initial = window.setTimeout(runBoost, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.clearTimeout(initial);
    };
  }, [directBoostEnabled]);

  const handleSelectRoute = useCallback(async (agencyId: string, routeId: string) => {
    setActiveTab('schedules');
    setSidebarOpen(true);
    setLoadingRoute(true);
    try {
      const routes = await fetchAgencyRoutes(agencyId);
      const found =
        routes.find((r) => r.routeId === routeId) ||
        routes.find((r) => r.shortName.toLowerCase() === routeId.toLowerCase());
      setSelectedRoute(found || null);
    } catch {
      setSelectedRoute(null);
    } finally {
      setLoadingRoute(false);
    }
  }, []);

  const handleFlyTo = useCallback((lng: number, lat: number, zoom = 14.5) => {
    setFlyTo({ lng, lat, zoom, nonce: Date.now() });
  }, []);

  const toggleMode = (mode: TransitMode) => {
    setEnabledModes((prev) => ({ ...prev, [mode]: !prev[mode] }));
  };

  const toggleAgency = (agencyId: string) => {
    setSelectedAgencies((prev) => {
      const next = new Set(prev);
      if (next.has(agencyId)) next.delete(agencyId);
      else next.add(agencyId);
      return next;
    });
  };

  // Global quick search across routes, stops, landmarks & bike stations
  const searchResults = useMemo(() => {
    const q = globalQuery.trim().toLowerCase();
    if (q.length < 2) return null;

    const routes: Array<{ agencyId: string; agencyShort: string; routeId: string; shortName: string; longName: string; color: string }> = [];
    for (const ag of catalog?.agencies || []) {
      for (const r of ag.routes) {
        if (
          r.shortName.toLowerCase().includes(q) ||
          r.longName.toLowerCase().includes(q) ||
          ag.shortName.toLowerCase().includes(q)
        ) {
          routes.push({
            agencyId: ag.agencyId,
            agencyShort: ag.shortName,
            routeId: r.routeId,
            shortName: r.shortName,
            longName: r.longName,
            color: r.color,
          });
          if (routes.length >= 6) break;
        }
      }
      if (routes.length >= 6) break;
    }

    const stops = stopsDir
      .filter((s) => s.name.toLowerCase().includes(q))
      .slice(0, 6);

    const landmarks = (catalog?.landmarks || [])
      .filter((lm) => lm.name.toLowerCase().includes(q) || lm.subtitle.toLowerCase().includes(q))
      .slice(0, 4);

    const bikes = (snapshot?.bikeStations || [])
      .filter((b) => b.name.toLowerCase().includes(q) || (b.address || '').toLowerCase().includes(q))
      .slice(0, 4);

    return { routes, stops, landmarks, bikes };
  }, [globalQuery, catalog, stopsDir, snapshot]);

  const minsLeft = Math.floor(secondsUntilRefresh / 60);
  const secsLeft = secondsUntilRefresh % 60;

  return (
    <div className={`app-shell theme-${theme}`}>
      {/* Full-bleed MapLibre GL Map */}
      <TransitMap
        basemap={basemap}
        enabledModes={enabledModes}
        selectedAgencies={selectedAgencies}
        showRouteLines={showRouteLines}
        vehicles={snapshot?.vehicles || []}
        bikeStations={snapshot?.bikeStations || []}
        micromobility={snapshot?.micromobility || []}
        landmarks={catalog?.landmarks || []}
        routesGeoJson={routesGeoJson}
        selectedRoute={selectedRoute}
        flyTo={flyTo}
        onSelectRoute={handleSelectRoute}
      />

      {/* Top Floating Header & Live KPI Bar */}
      <header className="top-bar">
        <div className="brand-cluster">
          <div className="brand-icon">
            <Compass size={19} />
          </div>
          <div>
            <div className="brand-title">LA Transit Live</div>
            <div className="brand-sub">Greater Los Angeles Multimodal Network</div>
          </div>
        </div>

        {/* Global Search */}
        <div className="global-search-wrap">
          <Search size={15} />
          <input
            type="text"
            value={globalQuery}
            onChange={(e) => setGlobalQuery(e.target.value)}
            placeholder="Search routes, stations, stops, bike hubs, ferries…"
          />
          {searchResults && (
            <div className="search-dropdown">
              {searchResults.routes.length > 0 && (
                <div className="sd-group">
                  <div className="sd-label">Routes &amp; Schedules</div>
                  {searchResults.routes.map((r) => (
                    <button
                      key={`${r.agencyId}:${r.routeId}`}
                      className="sd-item"
                      onClick={() => {
                        handleSelectRoute(r.agencyId, r.routeId);
                        setGlobalQuery('');
                      }}
                    >
                      <span className="route-pill" style={{ background: r.color }}>
                        {r.shortName}
                      </span>
                      <span className="sd-text">
                        {r.longName} <small>({r.agencyShort})</small>
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {searchResults.stops.length > 0 && (
                <div className="sd-group">
                  <div className="sd-label">Stops &amp; Stations</div>
                  {searchResults.stops.map((s) => (
                    <button
                      key={s.stopId}
                      className="sd-item"
                      onClick={() => {
                        handleFlyTo(s.lng, s.lat, 15.2);
                        setGlobalQuery('');
                      }}
                    >
                      <span className="sd-text">
                        {s.name} <small>• {s.routes.slice(0, 4).join(', ')}</small>
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {searchResults.landmarks.length > 0 && (
                <div className="sd-group">
                  <div className="sd-label">Ferries, FlyAway, Angels Flight &amp; Micro</div>
                  {searchResults.landmarks.map((lm) => (
                    <button
                      key={lm.id}
                      className="sd-item"
                      onClick={() => {
                        handleFlyTo(lm.lng, lm.lat, 15);
                        setGlobalQuery('');
                      }}
                    >
                      <span className="sd-text">{lm.name}</span>
                    </button>
                  ))}
                </div>
              )}
              {searchResults.bikes.length > 0 && (
                <div className="sd-group">
                  <div className="sd-label">Metro Bike Share Stations</div>
                  {searchResults.bikes.map((b) => (
                    <button
                      key={b.id}
                      className="sd-item"
                      onClick={() => {
                        handleFlyTo(b.lng, b.lat, 16);
                        setGlobalQuery('');
                      }}
                    >
                      <span className="sd-text">
                        {b.name} <small>• {b.bikesAvailable} bikes</small>
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {searchResults.routes.length === 0 &&
                searchResults.stops.length === 0 &&
                searchResults.landmarks.length === 0 &&
                searchResults.bikes.length === 0 && (
                  <div className="sd-empty">No matches for “{globalQuery}”</div>
                )}
            </div>
          )}
        </div>

        {/* Live Telemetry Chips */}
        <div className="kpi-strip">
          <div className="kpi-chip" title="Live Rail Vehicles">
            <TrainFront size={14} className="c-rail" />
            <span>{snapshot?.summary.railVehicles ?? 0}</span>
          </div>
          <div className="kpi-chip" title="Live Buses">
            <Bus size={14} className="c-bus" />
            <span>{snapshot?.summary.busVehicles ?? 0}</span>
          </div>
          <div className="kpi-chip" title="Metro Bike Share Bikes Available">
            <Bike size={14} className="c-bike" />
            <span>{snapshot?.summary.totalBikesAvailable ?? 0}</span>
          </div>
          <div className="kpi-chip" title="Shared Scooters & E-Bikes">
            <Zap size={14} className="c-scooter" />
            <span>{snapshot?.summary.scootersAvailable ?? 0}</span>
          </div>
          {(snapshot?.summary.activeAlerts ?? 0) > 0 && (
            <button
              className="kpi-chip kpi-alert"
              onClick={() => {
                setActiveTab('agencies');
                setSidebarOpen(true);
              }}
              title="Active Service Alerts"
            >
              <AlertTriangle size={14} />
              <span>{snapshot?.summary.activeAlerts}</span>
            </button>
          )}
          <button
            className="kpi-chip kpi-refresh"
            onClick={refreshLive}
            disabled={refreshing}
            title="Click to refresh live snapshot now"
          >
            <RefreshCw size={13} className={refreshing ? 'spin' : ''} />
            <span>
              {minsLeft}:{String(secsLeft).padStart(2, '0')}
            </span>
          </button>
          <button
            className="icon-btn"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            title="Toggle dark / light UI panels"
          >
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>
        </div>
      </header>

      {/* Floating Basemap / Background Switcher */}
      <div className="basemap-control">
        <button
          className={`basemap-trigger ${basemapMenuOpen ? 'open' : ''}`}
          onClick={() => setBasemapMenuOpen((o) => !o)}
          title="Switch map background (OpenStreetMap, Satellite, Hybrid, Topo, Bike Map)"
        >
          <span
            className="basemap-swatch-sm"
            style={{ background: BASEMAP_BY_ID[basemap].swatch }}
          />
          <MapIcon size={14} />
          <span>{BASEMAP_BY_ID[basemap].shortName}</span>
        </button>

        {basemapMenuOpen && (
          <div className="basemap-popover">
            <div className="basemap-popover-head">
              <strong>Map Background</strong>
              <span className="muted-xs">Free • No API key</span>
            </div>
            <div className="basemap-grid">
              {BASEMAPS.map((b) => (
                <button
                  key={b.id}
                  className={`basemap-card ${basemap === b.id ? 'active' : ''}`}
                  onClick={() => selectBasemap(b.id)}
                >
                  <span className="basemap-swatch" style={{ background: b.swatch }} />
                  <div className="basemap-card-meta">
                    <strong>{b.name}</strong>
                    <span>{b.description}</span>
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Collapsible Left Control Panel */}
      <aside className={`sidebar ${sidebarOpen ? 'open' : 'collapsed'}`}>
        <button
          className="sidebar-toggle"
          onClick={() => setSidebarOpen((o) => !o)}
          title={sidebarOpen ? 'Collapse panel' : 'Expand panel'}
        >
          {sidebarOpen ? <ChevronLeft size={16} /> : <ChevronRight size={16} />}
        </button>

        <nav className="tab-bar">
          <button
            className={`tab-btn ${activeTab === 'layers' ? 'active' : ''}`}
            onClick={() => setActiveTab('layers')}
          >
            <Layers size={15} />
            <span>Layers</span>
          </button>
          <button
            className={`tab-btn ${activeTab === 'schedules' ? 'active' : ''}`}
            onClick={() => setActiveTab('schedules')}
          >
            <CalendarClock size={15} />
            <span>Schedules</span>
          </button>
          <button
            className={`tab-btn ${activeTab === 'agencies' ? 'active' : ''}`}
            onClick={() => setActiveTab('agencies')}
          >
            <BookOpen size={15} />
            <span>Agencies</span>
          </button>
          <button
            className={`tab-btn ${activeTab === 'feeds' ? 'active' : ''}`}
            onClick={() => setActiveTab('feeds')}
          >
            <Activity size={15} />
            <span>Feeds</span>
          </button>
        </nav>

        {loadError && (
          <div className="error-banner">
            Live snapshot notice: {loadError}
          </div>
        )}

        {activeTab === 'layers' && (
          <div className="panel-body">
            <div className="section-title">Transportation Modes</div>
            <div className="mode-grid">
              {(
                [
                  { mode: 'rail', icon: TrainFront, count: snapshot?.summary.railVehicles ?? 0 },
                  { mode: 'bus', icon: Bus, count: snapshot?.summary.busVehicles ?? 0 },
                  { mode: 'bike', icon: Bike, count: snapshot?.summary.bikeStations ?? 0 },
                  { mode: 'scooter', icon: Zap, count: snapshot?.summary.scootersAvailable ?? 0 },
                  { mode: 'ferry', icon: Ship, count: 6 },
                  { mode: 'funicular', icon: Sparkles, count: 2 },
                  { mode: 'microtransit', icon: Compass, count: 8 },
                ] as const
              ).map(({ mode, icon: Icon, count }) => {
                const active = enabledModes[mode];
                const meta = MODE_META[mode];
                return (
                  <button
                    key={mode}
                    className={`mode-card ${active ? 'active' : ''}`}
                    style={active ? { borderColor: meta.color } : undefined}
                    onClick={() => toggleMode(mode)}
                  >
                    <span className="mode-icon" style={{ background: active ? meta.color : '#475569' }}>
                      <Icon size={15} />
                    </span>
                    <div className="mode-info">
                      <strong>{meta.plural}</strong>
                      <span className="muted-xs">
                        {mode === 'bike'
                          ? `${count} stations`
                          : mode === 'ferry' || mode === 'funicular' || mode === 'microtransit'
                          ? `${count} hubs`
                          : `${count} live`}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            <label className="switch-row">
              <input
                type="checkbox"
                checked={showRouteLines}
                onChange={(e) => setShowRouteLines(e.target.checked)}
              />
              <span>Show Rail &amp; Bus Route Polylines ({routesGeoJson?.features.length ?? 0} lines)</span>
            </label>

            <div className="section-title-row">
              <span className="section-title">Filter by Agency ({LA_AGENCIES.length})</span>
              {selectedAgencies.size > 0 && (
                <button className="link-btn" onClick={() => setSelectedAgencies(new Set())}>
                  Reset All
                </button>
              )}
            </div>
            <div className="agency-chip-wrap">
              {LA_AGENCIES.map((a) => {
                const isSelected = selectedAgencies.size === 0 || selectedAgencies.has(a.id);
                const explicit = selectedAgencies.has(a.id);
                return (
                  <button
                    key={a.id}
                    className={`agency-chip ${explicit ? 'explicit' : isSelected ? 'included' : 'dim'}`}
                    onClick={() => toggleAgency(a.id)}
                  >
                    <span className="chip-dot" style={{ background: a.color }} />
                    {a.shortName}
                  </button>
                );
              })}
            </div>

            <div className="quick-jump-box">
              <div className="section-title">Quick Fly To LA Hubs</div>
              <div className="filter-pills">
                {[
                  { name: 'Union Station', lng: -118.2342, lat: 34.0562, z: 14 },
                  { name: 'DTLA / Angels Flight', lng: -118.2504, lat: 34.0516, z: 15 },
                  { name: 'Santa Monica', lng: -118.4912, lat: 34.014, z: 13.5 },
                  { name: 'LAX Transit', lng: -118.385, lat: 33.946, z: 13 },
                  { name: 'Long Beach / Ferries', lng: -118.1945, lat: 33.7611, z: 13.5 },
                  { name: 'Pasadena', lng: -118.1445, lat: 34.1478, z: 13.2 },
                  { name: 'NoHo / Burbank', lng: -118.3768, lat: 34.1685, z: 13 },
                ].map((hub) => (
                  <button
                    key={hub.name}
                    className="pill-btn"
                    onClick={() => handleFlyTo(hub.lng, hub.lat, hub.z)}
                  >
                    {hub.name}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'schedules' && (
          <ScheduleExplorer
            catalog={catalog}
            arrivalsByStop={snapshot?.arrivalsByStop || {}}
            selectedRoute={selectedRoute}
            loadingRoute={loadingRoute}
            onSelectRoute={handleSelectRoute}
            onClearRoute={() => setSelectedRoute(null)}
            onFlyTo={handleFlyTo}
          />
        )}

        {activeTab === 'agencies' && (
          <AgencyGuide
            catalog={catalog}
            alerts={snapshot?.alerts || []}
            onBrowseAgencySchedules={(agencyId) => {
              setActiveTab('schedules');
              const ag = catalog?.agencies.find((a) => a.agencyId === agencyId);
              if (ag?.routes[0]) {
                handleSelectRoute(agencyId, ag.routes[0].routeId);
              }
            }}
          />
        )}

        {activeTab === 'feeds' && (
          <FeedMonitor
            snapshot={snapshot}
            secondsUntilRefresh={secondsUntilRefresh}
            refreshing={refreshing}
            directBoostEnabled={directBoostEnabled}
            lastBoostAt={lastBoostAt}
            onToggleBoost={() => setDirectBoostEnabled((v) => !v)}
            onRefreshNow={refreshLive}
          />
        )}
      </aside>
    </div>
  );
}
export default App;
