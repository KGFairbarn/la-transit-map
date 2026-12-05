import { useState } from 'react';
import {
  AlertTriangle,
  Bike,
  Clock,
  CreditCard,
  ExternalLink,
  Phone,
  ShieldCheck,
} from 'lucide-react';
import { AGENCY_BY_ID, LA_AGENCIES, MODE_META } from '../shared/agencies';
import type { ScheduleCatalogIndex, ServiceAlert, TransitMode } from '../shared/types';

interface AgencyGuideProps {
  catalog: ScheduleCatalogIndex | null;
  alerts: ServiceAlert[];
  onBrowseAgencySchedules: (agencyId: string) => void;
}

export function AgencyGuide({
  catalog,
  alerts,
  onBrowseAgencySchedules,
}: AgencyGuideProps) {
  const [modeFilter, setModeFilter] = useState<'all' | TransitMode>('all');
  const [expandedId, setExpandedId] = useState<string | null>('lametro-rail');

  const routeCounts = new Map(
    (catalog?.agencies || []).map((a) => [a.agencyId, { routes: a.routeCount, stops: a.stopCount }])
  );

  const visibleAgencies = LA_AGENCIES.filter(
    (a) => modeFilter === 'all' || a.modes.includes(modeFilter)
  );

  return (
    <div className="panel-body">
      {/* Live Service Alerts */}
      {alerts.length > 0 && (
        <div className="alerts-box">
          <div className="section-title alert-head">
            <AlertTriangle size={15} /> Active Service Alerts ({alerts.length})
          </div>
          <div className="alerts-list">
            {alerts.slice(0, 8).map((al) => {
              const ag = AGENCY_BY_ID[al.agencyId];
              return (
                <div key={al.id} className={`alert-card sev-${al.severity}`}>
                  <div className="alert-meta">
                    <span className="agency-tag" style={{ background: ag?.color || '#64748b' }}>
                      {ag?.shortName || al.agencyId}
                    </span>
                    {al.routeIds.length > 0 && (
                      <span className="muted-xs">Routes: {al.routeIds.slice(0, 5).join(', ')}</span>
                    )}
                  </div>
                  <div className="alert-title">{al.header}</div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Regional TAP Card & Rider Tip */}
      <div className="tip-card">
        <strong>LA Regional Payment Tip: TAP Card & Fare Capping</strong>
        <p>
          One TAP card (physical or Apple/Google Wallet) works across 25+ LA County agencies
          including LA Metro, Big Blue Bus, Culver CityBus, Foothill, Long Beach Transit, LADOT,
          Pasadena, Metro Bike Share, Angels Flight (50% off), and LAX FlyAway. Metrolink &amp;
          Amtrak Pacific Surfliner tickets also include free transfers to LA Metro!
        </p>
      </div>

      <div className="filter-pills">
        {(['all', 'rail', 'bus', 'bike', 'scooter', 'ferry', 'funicular', 'microtransit'] as const).map(
          (m) => (
            <button
              key={m}
              className={`pill-btn ${modeFilter === m ? 'active' : ''}`}
              onClick={() => setModeFilter(m)}
            >
              {m === 'all' ? `All (${LA_AGENCIES.length})` : MODE_META[m]?.shortLabel || m}
            </button>
          )
        )}
      </div>

      <div className="agency-cards">
        {visibleAgencies.map((a) => {
          const isOpen = expandedId === a.id;
          const counts = routeCounts.get(a.id);
          return (
            <div key={a.id} className="agency-card">
              <button
                className="agency-card-head"
                onClick={() => setExpandedId(isOpen ? null : a.id)}
              >
                <span className="agency-dot-lg" style={{ background: a.color }} />
                <div className="agency-card-title-wrap">
                  <div className="agency-card-title">{a.name}</div>
                  <div className="muted-xs">
                    {MODE_META[a.primaryMode]?.label}
                    {counts && counts.routes > 0 ? ` • ${counts.routes} routes` : ''}
                    {a.fare.tapCardAccepted ? ' • TAP' : ''}
                  </div>
                </div>
              </button>

              {isOpen && (
                <div className="agency-card-body">
                  <p className="muted-sm">{a.description}</p>
                  <div className="info-line">
                    <CreditCard size={14} />
                    <span>
                      <strong>Fare:</strong> {a.fare.baseFare}
                      {a.fare.dayPassOrCap ? ` — ${a.fare.dayPassOrCap}` : ''}
                    </span>
                  </div>
                  <div className="info-line">
                    <Clock size={14} />
                    <span>
                      <strong>Hours:</strong> {a.operatingHours}
                    </span>
                  </div>
                  <div className="info-line">
                    <Bike size={14} />
                    <span>
                      <strong>Bikes:</strong> {a.bikesAllowed}
                    </span>
                  </div>
                  <div className="info-line">
                    <ShieldCheck size={14} />
                    <span>
                      <strong>Accessibility:</strong> {a.accessibility}
                    </span>
                  </div>
                  {a.phone && (
                    <div className="info-line">
                      <Phone size={14} />
                      <span>
                        <strong>Support:</strong> {a.phone}
                      </span>
                    </div>
                  )}
                  <div className="agency-actions">
                    {counts && counts.routes > 0 && (
                      <button
                        className="btn-primary-sm"
                        onClick={() => onBrowseAgencySchedules(a.id)}
                      >
                        Browse Schedules
                      </button>
                    )}
                    <a className="btn-outline-sm" href={a.scheduleUrl} target="_blank" rel="noreferrer">
                      Official Site <ExternalLink size={12} />
                    </a>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
