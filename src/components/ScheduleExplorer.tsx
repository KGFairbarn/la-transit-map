import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Clock,
  ExternalLink,
  MapPin,
  Navigation,
  Search,
  Sparkles,
} from 'lucide-react';
import { MODE_META } from '../shared/agencies';
import type {
  LiveArrivalPrediction,
  RouteScheduleRecord,
  ScheduleCatalogIndex,
  ServiceDay,
  TransitMode,
} from '../shared/types';

interface ScheduleExplorerProps {
  catalog: ScheduleCatalogIndex | null;
  arrivalsByStop: Record<string, LiveArrivalPrediction[]>;
  selectedRoute: RouteScheduleRecord | null;
  loadingRoute: boolean;
  onSelectRoute: (agencyId: string, routeId: string) => void;
  onClearRoute: () => void;
  onFlyTo: (lng: number, lat: number, zoom?: number) => void;
}

function getCurrentLAMinutes(): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 12) % 24;
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return h * 60 + m;
}

function getCurrentServiceDay(): ServiceDay {
  const dayName = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    weekday: 'short',
  }).format(new Date());
  if (dayName === 'Sat') return 'saturday';
  if (dayName === 'Sun') return 'sunday';
  return 'weekday';
}

function formatHHMM12h(hhmm: string): string {
  const [hStr, mStr] = hhmm.split(':');
  const h = Number(hStr);
  if (!Number.isFinite(h)) return hhmm;
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${mStr} ${period}`;
}

export function ScheduleExplorer({
  catalog,
  arrivalsByStop,
  selectedRoute,
  loadingRoute,
  onSelectRoute,
  onClearRoute,
  onFlyTo,
}: ScheduleExplorerProps) {
  const [modeFilter, setModeFilter] = useState<'all' | TransitMode>('all');
  const [agencyFilter, setAgencyFilter] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [serviceDay, setServiceDay] = useState<ServiceDay>(getCurrentServiceDay);
  const [directionIdx, setDirectionIdx] = useState(0);

  const agenciesWithRoutes = useMemo(() => {
    if (!catalog) return [];
    return catalog.agencies.filter((a) => a.routes.length > 0);
  }, [catalog]);

  const filteredAgencies = useMemo(() => {
    const q = query.trim().toLowerCase();
    return agenciesWithRoutes
      .filter((a) => modeFilter === 'all' || a.modes.includes(modeFilter))
      .filter((a) => agencyFilter === 'all' || a.agencyId === agencyFilter)
      .map((a) => ({
        ...a,
        routes: a.routes.filter(
          (r) =>
            !q ||
            r.shortName.toLowerCase().includes(q) ||
            r.longName.toLowerCase().includes(q) ||
            a.name.toLowerCase().includes(q)
        ),
      }))
      .filter((a) => a.routes.length > 0);
  }, [agenciesWithRoutes, modeFilter, agencyFilter, query]);

  // Detail view for a selected route
  if (selectedRoute || loadingRoute) {
    if (loadingRoute) {
      return (
        <div className="panel-body">
          <button className="back-btn" onClick={onClearRoute}>
            <ArrowLeft size={15} /> Back to Schedules
          </button>
          <div className="empty-state">Loading route timetable and stops…</div>
        </div>
      );
    }

    const route = selectedRoute!;
    const agencySummary = catalog?.agencies.find((a) => a.agencyId === route.agencyId);
    const availableDays = (['weekday', 'saturday', 'sunday'] as ServiceDay[]).filter(
      (d) => (route.schedules[d]?.length ?? 0) > 0
    );
    const activeDay = availableDays.includes(serviceDay) ? serviceDay : availableDays[0] || 'weekday';
    const directions = route.schedules[activeDay] || [];
    const activeDir = directions[Math.min(directionIdx, Math.max(0, directions.length - 1))];

    const nowMin = getCurrentLAMinutes();
    const upcomingDepartures = (activeDir?.departures || []).filter((hhmm) => {
      const [h, m] = hhmm.split(':').map(Number);
      return h * 60 + m >= nowMin;
    });

    return (
      <div className="panel-body">
        <button className="back-btn" onClick={onClearRoute}>
          <ArrowLeft size={15} /> All Routes & Schedules
        </button>

        <div className="route-detail-header">
          <span
            className="route-pill-lg"
            style={{ background: route.color, color: route.textColor || '#fff' }}
          >
            {route.shortName}
          </span>
          <div>
            <h3 className="route-detail-title">{route.longName}</h3>
            <div className="muted-sm">
              {agencySummary?.name || route.agencyId} • {MODE_META[route.mode]?.label || route.mode}
            </div>
          </div>
        </div>

        {route.description && <p className="route-desc">{route.description}</p>}

        {/* Service Day Switcher */}
        <div className="segmented-row">
          {(['weekday', 'saturday', 'sunday'] as ServiceDay[]).map((d) => {
            const has = (route.schedules[d]?.length ?? 0) > 0;
            return (
              <button
                key={d}
                disabled={!has}
                className={`seg-btn ${activeDay === d ? 'active' : ''}`}
                onClick={() => {
                  setServiceDay(d);
                  setDirectionIdx(0);
                }}
              >
                {d === 'weekday' ? 'Weekday' : d === 'saturday' ? 'Saturday' : 'Sunday'}
              </button>
            );
          })}
        </div>

        {/* Direction Switcher */}
        {directions.length > 1 && (
          <div className="direction-row">
            {directions.map((dir, i) => (
              <button
                key={dir.directionId}
                className={`dir-btn ${i === directionIdx ? 'active' : ''}`}
                onClick={() => setDirectionIdx(i)}
              >
                <Navigation size={13} /> {dir.headsign}
              </button>
            ))}
          </div>
        )}

        {activeDir ? (
          <>
            <div className="stat-grid-3">
              <div className="mini-stat">
                <span className="mini-stat-label">Service Span</span>
                <strong>
                  {formatHHMM12h(activeDir.firstDeparture)} – {formatHHMM12h(activeDir.lastDeparture)}
                </strong>
              </div>
              <div className="mini-stat">
                <span className="mini-stat-label">Peak Freq</span>
                <strong>
                  {activeDir.peakHeadwayMin ? `Every ${activeDir.peakHeadwayMin} min` : 'Scheduled'}
                </strong>
              </div>
              <div className="mini-stat">
                <span className="mini-stat-label">Daily Trips</span>
                <strong>{activeDir.tripCount}</strong>
              </div>
            </div>

            {/* Upcoming departures relative to LA time */}
            {upcomingDepartures.length > 0 && (
              <div className="section-box">
                <div className="section-title">
                  <Sparkles size={14} /> Next Departures from Origin (LA Time)
                </div>
                <div className="chip-grid">
                  {upcomingDepartures.slice(0, 8).map((t, idx) => (
                    <span key={`${t}-${idx}`} className={`time-chip ${idx === 0 ? 'next' : ''}`}>
                      {formatHHMM12h(t)}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Full timetable */}
            <div className="section-box">
              <div className="section-title">
                <Clock size={14} /> Full Departure Timetable ({activeDir.departures.length} times)
              </div>
              <div className="timetable-grid">
                {activeDir.departures.map((t, idx) => (
                  <span key={`${t}-${idx}`} className="time-cell">
                    {formatHHMM12h(t)}
                  </span>
                ))}
              </div>
            </div>

            {/* Stop Sequence + Live Predictions */}
            {activeDir.stops.length > 0 && (
              <div className="section-box">
                <div className="section-title">
                  <MapPin size={14} /> Stops Along Route ({activeDir.stops.length}) — Click to Fly
                </div>
                <div className="stop-timeline">
                  {activeDir.stops.map((st) => {
                    const liveArr = (arrivalsByStop[st.stopId] || []).filter(
                      (a) => a.routeId === route.routeId || a.routeShortName === route.shortName
                    );
                    return (
                      <button
                        key={st.stopId}
                        className="stop-row"
                        onClick={() => onFlyTo(st.lng, st.lat, 15.2)}
                      >
                        <span className="stop-dot" style={{ borderColor: route.color }} />
                        <div className="stop-row-main">
                          <span className="stop-name">{st.name}</span>
                          {liveArr.length > 0 && (
                            <span className="live-eta-badge">
                              Live:{' '}
                              {liveArr
                                .slice(0, 2)
                                .map((a) => {
                                  const mins = Math.max(
                                    0,
                                    Math.round((a.arrivalTime - Date.now()) / 60000)
                                  );
                                  return mins <= 1 ? 'Due' : `${mins}m`;
                                })
                                .join(', ')}
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="empty-state">No structured timetable available for this service day.</div>
        )}

        {agencySummary && (
          <div className="section-box">
            <div className="section-title">Fare & Rider Info</div>
            <div className="muted-sm">
              <strong>Fare:</strong> {agencySummary.fare.baseFare}
            </div>
            <div className="muted-sm">
              <strong>Transfers:</strong> {agencySummary.fare.transfers}
            </div>
            <div className="muted-sm">
              <strong>Bikes:</strong> {agencySummary.bikesAllowed}
            </div>
            <a
              className="ext-link"
              href={route.routeUrl || agencySummary.scheduleUrl}
              target="_blank"
              rel="noreferrer"
            >
              Official {agencySummary.shortName} Schedule <ExternalLink size={13} />
            </a>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="panel-body">
      <div className="search-input-wrap">
        <Search size={15} />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter routes (e.g. A Line, 720, Surfliner, FlyAway)…"
        />
      </div>

      <div className="filter-pills">
        {(['all', 'rail', 'bus', 'ferry', 'funicular', 'microtransit'] as const).map((m) => (
          <button
            key={m}
            className={`pill-btn ${modeFilter === m ? 'active' : ''}`}
            onClick={() => setModeFilter(m)}
          >
            {m === 'all' ? 'All Modes' : MODE_META[m]?.shortLabel || m}
          </button>
        ))}
      </div>

      <select
        className="agency-select"
        value={agencyFilter}
        onChange={(e) => setAgencyFilter(e.target.value)}
      >
        <option value="all">All Agencies ({agenciesWithRoutes.length})</option>
        {agenciesWithRoutes.map((a) => (
          <option key={a.agencyId} value={a.agencyId}>
            {a.name} ({a.routeCount} routes)
          </option>
        ))}
      </select>

      <div className="schedule-list">
        {filteredAgencies.map((agency) => (
          <div key={agency.agencyId} className="agency-route-group">
            <div className="agency-group-head">
              <span className="agency-dot" style={{ background: agency.color }} />
              <strong>{agency.name}</strong>
              <span className="badge-subtle">{agency.routes.length}</span>
            </div>
            <div className="route-cards">
              {agency.routes.slice(0, agencyFilter === 'all' && !query ? 12 : 200).map((r) => (
                <button
                  key={`${agency.agencyId}:${r.routeId}`}
                  className="route-card"
                  onClick={() => onSelectRoute(agency.agencyId, r.routeId)}
                >
                  <span
                    className="route-pill"
                    style={{ background: r.color, color: r.textColor || '#fff' }}
                  >
                    {r.shortName}
                  </span>
                  <div className="route-card-info">
                    <div className="route-card-name">{r.longName}</div>
                    <div className="route-card-meta">
                      {r.firstDeparture && r.lastDeparture
                        ? `${formatHHMM12h(r.firstDeparture)} – ${formatHHMM12h(r.lastDeparture)}`
                        : agency.operatingHours}
                      {r.peakHeadwayMin ? ` • Every ${r.peakHeadwayMin}m` : ''}
                    </div>
                  </div>
                </button>
              ))}
              {agencyFilter === 'all' && !query && agency.routes.length > 12 && (
                <button
                  className="show-more-btn"
                  onClick={() => setAgencyFilter(agency.agencyId)}
                >
                  Show all {agency.routes.length} {agency.shortName} routes →
                </button>
              )}
            </div>
          </div>
        ))}
        {filteredAgencies.length === 0 && (
          <div className="empty-state">No matching routes found.</div>
        )}
      </div>
    </div>
  );
}
