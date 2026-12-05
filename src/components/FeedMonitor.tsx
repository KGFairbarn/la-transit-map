import { Activity, CheckCircle2, KeyRound, RefreshCw, Radio, XCircle } from 'lucide-react';
import type { LiveSnapshot } from '../shared/types';

interface FeedMonitorProps {
  snapshot: LiveSnapshot | null;
  secondsUntilRefresh: number;
  refreshing: boolean;
  directBoostEnabled: boolean;
  lastBoostAt: number | null;
  onToggleBoost: () => void;
  onRefreshNow: () => void;
}

export function FeedMonitor({
  snapshot,
  secondsUntilRefresh,
  refreshing,
  directBoostEnabled,
  lastBoostAt,
  onToggleBoost,
  onRefreshNow,
}: FeedMonitorProps) {
  const mins = Math.floor(secondsUntilRefresh / 60);
  const secs = secondsUntilRefresh % 60;

  return (
    <div className="panel-body">
      <div className="refresh-card">
        <div className="refresh-top">
          <div>
            <div className="mini-stat-label">GitHub Snapshot Cycle</div>
            <strong>
              Every {snapshot?.refreshIntervalMinutes ?? 7} min • Next in {mins}:
              {String(secs).padStart(2, '0')}
            </strong>
          </div>
          <button className="btn-primary-sm" onClick={onRefreshNow} disabled={refreshing}>
            <RefreshCw size={13} className={refreshing ? 'spin' : ''} /> Refresh
          </button>
        </div>
        <div className="muted-xs">
          Last snapshot:{' '}
          {snapshot ? new Date(snapshot.generatedAt).toLocaleString() : 'Loading…'}
        </div>

        <label className="boost-toggle">
          <input type="checkbox" checked={directBoostEnabled} onChange={onToggleBoost} />
          <div>
            <div className="boost-title">
              <Radio size={13} /> Direct Browser Live Boost (60s)
            </div>
            <div className="muted-xs">
              Directly polls CORS-open feeds (Metro Bike Share &amp; Amtrak) from your browser
              between 7-minute GitHub Action runs.
              {lastBoostAt ? ` Last boost: ${new Date(lastBoostAt).toLocaleTimeString()}` : ''}
            </div>
          </div>
        </label>
      </div>

      <div className="section-title">
        <Activity size={14} /> Feed Health ({snapshot?.summary.healthyFeeds ?? 0}/
        {snapshot?.summary.totalFeeds ?? 0} live feeds active)
      </div>

      <div className="health-list">
        {(snapshot?.feedHealth || []).map((f) => (
          <div key={f.agencyId} className={`health-row status-${f.status}`}>
            <div className="health-icon">
              {f.status === 'ok' ? (
                <CheckCircle2 size={15} />
              ) : f.status === 'needs_key' ? (
                <KeyRound size={15} />
              ) : (
                <XCircle size={15} />
              )}
            </div>
            <div className="health-main">
              <div className="health-top">
                <strong>{f.agencyName}</strong>
                <span className="health-count">
                  {f.itemCount > 0 ? `${f.itemCount} live` : f.status.replace('_', ' ')}
                </span>
              </div>
              <div className="muted-xs">{f.message || f.protocol.toUpperCase()}</div>
            </div>
          </div>
        ))}
      </div>

      <div className="tip-card">
        <strong>Unlock Optional API-Keyed Live Feeds</strong>
        <p>
          All open GBFS, Amtraker, Big Blue Bus, Foothill, Long Beach, Pasadena, Norwalk, and OCTA
          feeds run automatically with zero API keys. To add live GPS positions for LA Metro Rail/Bus
          and Metrolink, add <code>SWIFTLY_API_KEY</code> and <code>METROLINK_API_KEY</code> in
          GitHub Repository Settings → Secrets → Actions.
        </p>
      </div>
    </div>
  );
}
