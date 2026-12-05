export type TransitMode =
  | 'rail'
  | 'bus'
  | 'bike'
  | 'scooter'
  | 'ferry'
  | 'funicular'
  | 'microtransit';

export type FeedProtocol =
  | 'gtfs-rt'
  | 'gbfs'
  | 'amtraker'
  | 'metro-api'
  | 'curated';

export interface AgencyFeedConfig {
  gtfsStaticUrl?: string;
  gtfsRtVehiclePositionsUrl?: string;
  gtfsRtTripUpdatesUrl?: string;
  gtfsRtAlertsUrl?: string;
  /** Optional header or query parameter name for an API key read from env */
  apiKeyEnvVar?: string;
  apiKeyHeader?: string;
  apiKeyQueryParam?: string;
  /** GBFS auto-discovery gbfs.json URL */
  gbfsDiscoveryUrl?: string;
  /** Whether direct browser fetch is typically CORS-friendly */
  corsFriendly?: boolean;
  /** Alternate fallback GTFS static URLs */
  gtfsStaticFallbacks?: string[];
}

export interface AgencyFareInfo {
  baseFare: string;
  tapCardAccepted: boolean;
  transfers: string;
  dayPassOrCap?: string;
  reducedFare?: string;
  fareUrl?: string;
}

export interface AgencyDefinition {
  id: string;
  name: string;
  shortName: string;
  modes: TransitMode[];
  primaryMode: TransitMode;
  color: string;
  textColor?: string;
  serviceArea: string;
  description: string;
  website: string;
  scheduleUrl: string;
  phone?: string;
  operatingHours: string;
  bikesAllowed: string;
  accessibility: string;
  fare: AgencyFareInfo;
  protocol: FeedProtocol;
  feeds: AgencyFeedConfig;
  /** Optional regional hub / terminal landmarks (used for ferries, funicular, FlyAway, microtransit) */
  tags?: string[];
}

export interface LiveVehicle {
  id: string;
  agencyId: string;
  mode: TransitMode;
  routeId: string;
  routeShortName: string;
  routeLongName?: string;
  routeColor?: string;
  headsign?: string;
  tripId?: string;
  label?: string;
  lat: number;
  lng: number;
  bearing?: number;
  speedMph?: number;
  status?: 'INCOMING_AT' | 'STOPPED_AT' | 'IN_TRANSIT_TO' | 'ACTIVE';
  nextStopId?: string;
  nextStopName?: string;
  occupancy?: string;
  delaySeconds?: number;
  timestamp: number; // unix epoch ms
}

export interface LiveBikeStation {
  id: string;
  agencyId: string;
  name: string;
  address?: string;
  lat: number;
  lng: number;
  bikesAvailable: number;
  classicBikesAvailable?: number;
  ebikesAvailable?: number;
  docksAvailable: number;
  capacity?: number;
  isRenting: boolean;
  isReturning: boolean;
  lastReported: number; // unix epoch ms
}

export interface LiveMicromobilityVehicle {
  id: string;
  agencyId: string;
  operatorName: string;
  vehicleType: 'scooter' | 'ebike' | 'bike' | 'moped';
  lat: number;
  lng: number;
  batteryPct?: number;
  rangeMeters?: number;
  pricingPlan?: string;
  deepLink?: string;
}

export interface LiveArrivalPrediction {
  agencyId: string;
  routeId: string;
  routeShortName: string;
  stopId: string;
  stopName?: string;
  tripId?: string;
  headsign?: string;
  arrivalTime: number; // unix epoch ms
  delaySeconds?: number;
  isRealtime: boolean;
}

export interface ServiceAlert {
  id: string;
  agencyId: string;
  severity: 'info' | 'warning' | 'severe';
  effect?: string;
  header: string;
  description: string;
  routeIds: string[];
  url?: string;
  activeFrom?: number;
  activeUntil?: number;
}

export interface FeedHealthEntry {
  agencyId: string;
  agencyName: string;
  mode: TransitMode;
  protocol: FeedProtocol;
  status: 'ok' | 'degraded' | 'needs_key' | 'static_only' | 'error';
  itemCount: number;
  fetchedAt: number;
  latencyMs?: number;
  message?: string;
}

export interface LiveSnapshot {
  generatedAt: string;
  generatedAtEpoch: number;
  refreshIntervalMinutes: number;
  bbox: [number, number, number, number];
  summary: {
    totalVehicles: number;
    railVehicles: number;
    busVehicles: number;
    ferryVehicles: number;
    bikeStations: number;
    totalBikesAvailable: number;
    totalEbikesAvailable: number;
    scootersAvailable: number;
    activeAlerts: number;
    healthyFeeds: number;
    totalFeeds: number;
  };
  vehicles: LiveVehicle[];
  bikeStations: LiveBikeStation[];
  micromobility: LiveMicromobilityVehicle[];
  arrivalsByStop: Record<string, LiveArrivalPrediction[]>;
  alerts: ServiceAlert[];
  feedHealth: FeedHealthEntry[];
}

export type ServiceDay = 'weekday' | 'saturday' | 'sunday';

export interface RouteStopRef {
  stopId: string;
  name: string;
  lat: number;
  lng: number;
  sequence: number;
}

export interface DirectionSchedule {
  directionId: string;
  headsign: string;
  firstDeparture: string;
  lastDeparture: string;
  peakHeadwayMin?: number;
  offPeakHeadwayMin?: number;
  tripCount: number;
  /** Sample departure times (HH:MM) from the route origin */
  departures: string[];
  stops: RouteStopRef[];
}

export interface RouteScheduleRecord {
  routeId: string;
  agencyId: string;
  shortName: string;
  longName: string;
  mode: TransitMode;
  color: string;
  textColor: string;
  description?: string;
  routeUrl?: string;
  /** Simplified polyline segments [[lng, lat], ...] */
  geometry?: [number, number][][];
  schedules: Partial<Record<ServiceDay, DirectionSchedule[]>>;
}

export interface AgencyScheduleSummary {
  agencyId: string;
  name: string;
  shortName: string;
  primaryMode: TransitMode;
  modes: TransitMode[];
  color: string;
  serviceArea: string;
  description: string;
  website: string;
  scheduleUrl: string;
  phone?: string;
  operatingHours: string;
  bikesAllowed: string;
  accessibility: string;
  fare: AgencyFareInfo;
  routeCount: number;
  stopCount: number;
  dataSource: 'gtfs' | 'curated' | 'gbfs';
  lastUpdated: string;
  routes: Array<{
    routeId: string;
    shortName: string;
    longName: string;
    mode: TransitMode;
    color: string;
    textColor: string;
    firstDeparture?: string;
    lastDeparture?: string;
    peakHeadwayMin?: number;
    tripCount?: number;
  }>;
}

export interface SpecialLandmark {
  id: string;
  agencyId: string;
  name: string;
  mode: TransitMode;
  lat: number;
  lng: number;
  subtitle: string;
  hours: string;
  fare: string;
  frequency: string;
  url: string;
}

export interface ScheduleCatalogIndex {
  generatedAt: string;
  totalAgencies: number;
  totalRoutes: number;
  totalStops: number;
  agencies: AgencyScheduleSummary[];
  landmarks: SpecialLandmark[];
}

export interface StopDirectoryEntry {
  stopId: string;
  agencyId: string;
  name: string;
  code?: string;
  lat: number;
  lng: number;
  mode: TransitMode;
  routes: string[];
}
