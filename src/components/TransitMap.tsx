import { useEffect, useRef } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { AGENCY_BY_ID, LA_CENTER } from '../shared/agencies';
import { BASEMAP_BY_ID, type BasemapId } from '../shared/basemaps';
import type {
  LiveBikeStation,
  LiveMicromobilityVehicle,
  LiveVehicle,
  RouteScheduleRecord,
  SpecialLandmark,
  TransitMode,
} from '../shared/types';

export interface FlyToTarget {
  lng: number;
  lat: number;
  zoom?: number;
  nonce: number;
}

interface TransitMapProps {
  basemap: BasemapId;
  enabledModes: Record<TransitMode, boolean>;
  selectedAgencies: Set<string>;
  showRouteLines: boolean;
  vehicles: LiveVehicle[];
  bikeStations: LiveBikeStation[];
  micromobility: LiveMicromobilityVehicle[];
  landmarks: SpecialLandmark[];
  routesGeoJson: GeoJSON.FeatureCollection | null;
  selectedRoute: RouteScheduleRecord | null;
  flyTo: FlyToTarget | null;
  onSelectRoute: (agencyId: string, routeId: string) => void;
}

const getStyleForBasemap = (id: BasemapId) =>
  (BASEMAP_BY_ID[id] || BASEMAP_BY_ID.dark).style;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function timeAgo(epochMs: number): string {
  const sec = Math.max(0, Math.round((Date.now() - epochMs) / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  return `${Math.round(min / 60)}h ago`;
}

export function TransitMap({
  basemap,
  enabledModes,
  selectedAgencies,
  showRouteLines,
  vehicles,
  bikeStations,
  micromobility,
  landmarks,
  routesGeoJson,
  selectedRoute,
  flyTo,
  onSelectRoute,
}: TransitMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const styleLoadedRef = useRef(false);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const onSelectRouteRef = useRef(onSelectRoute);
  onSelectRouteRef.current = onSelectRoute;

  // Store latest data in refs so style switches re-hydrate cleanly
  const latestDataRef = useRef({
    enabledModes,
    selectedAgencies,
    showRouteLines,
    vehicles,
    bikeStations,
    micromobility,
    landmarks,
    routesGeoJson,
    selectedRoute,
  });
  latestDataRef.current = {
    enabledModes,
    selectedAgencies,
    showRouteLines,
    vehicles,
    bikeStations,
    micromobility,
    landmarks,
    routesGeoJson,
    selectedRoute,
  };

  function syncLayers(map: maplibregl.Map) {
    if (!styleLoadedRef.current) return;
    const d = latestDataRef.current;
    const agencyAllowed = (agencyId: string) =>
      d.selectedAgencies.size === 0 || d.selectedAgencies.has(agencyId);

    // 1. Route polylines
    const routeFeatures =
      d.showRouteLines && d.routesGeoJson
        ? d.routesGeoJson.features.filter((f) => {
            const p = f.properties as { mode?: TransitMode; agencyId?: string } | null;
            if (!p?.mode || !p?.agencyId) return false;
            return Boolean(d.enabledModes[p.mode]) && agencyAllowed(p.agencyId);
          })
        : [];
    const routesSrc = map.getSource('routes-src') as maplibregl.GeoJSONSource | undefined;
    routesSrc?.setData({ type: 'FeatureCollection', features: routeFeatures });

    // 2. Selected route highlight + stops
    const highlightFeatures: GeoJSON.Feature[] = [];
    const highlightStops: GeoJSON.Feature[] = [];
    if (d.selectedRoute) {
      if (d.selectedRoute.geometry?.length) {
        highlightFeatures.push({
          type: 'Feature',
          properties: { color: d.selectedRoute.color },
          geometry: {
            type: 'MultiLineString',
            coordinates: d.selectedRoute.geometry,
          },
        });
      }
      const dirs =
        d.selectedRoute.schedules.weekday ||
        d.selectedRoute.schedules.saturday ||
        d.selectedRoute.schedules.sunday ||
        [];
      const seenStop = new Set<string>();
      for (const dir of dirs) {
        for (const st of dir.stops) {
          if (seenStop.has(st.stopId)) continue;
          seenStop.add(st.stopId);
          highlightStops.push({
            type: 'Feature',
            properties: {
              name: st.name,
              stopId: st.stopId,
              color: d.selectedRoute.color,
            },
            geometry: { type: 'Point', coordinates: [st.lng, st.lat] },
          });
        }
      }
    }
    (map.getSource('selected-route-src') as maplibregl.GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: highlightFeatures,
    });
    (map.getSource('selected-stops-src') as maplibregl.GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: highlightStops,
    });

    // 3. Live transit vehicles (Rail + Bus + Ferry)
    const vehicleFeatures: GeoJSON.Feature[] = d.vehicles
      .filter((v) => d.enabledModes[v.mode] && agencyAllowed(v.agencyId))
      .map((v) => ({
        type: 'Feature',
        properties: {
          id: v.id,
          agencyId: v.agencyId,
          agencyName: AGENCY_BY_ID[v.agencyId]?.shortName || v.agencyId,
          mode: v.mode,
          routeId: v.routeId,
          routeShortName: v.routeShortName,
          routeLongName: v.routeLongName || '',
          color: v.routeColor || AGENCY_BY_ID[v.agencyId]?.color || '#f97316',
          headsign: v.headsign || '',
          label: v.label || '',
          bearing: v.bearing ?? 0,
          speedMph: v.speedMph ?? -1,
          nextStopName: v.nextStopName || '',
          occupancy: v.occupancy || '',
          timestamp: v.timestamp,
        },
        geometry: { type: 'Point', coordinates: [v.lng, v.lat] },
      }));
    (map.getSource('vehicles-src') as maplibregl.GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: vehicleFeatures,
    });

    // 4. Bike share stations
    const bikeFeatures: GeoJSON.Feature[] = d.enabledModes.bike
      ? d.bikeStations
          .filter((b) => agencyAllowed(b.agencyId))
          .map((b) => ({
            type: 'Feature',
            properties: {
              id: b.id,
              agencyId: b.agencyId,
              agencyName: AGENCY_BY_ID[b.agencyId]?.shortName || b.agencyId,
              name: b.name,
              address: b.address || '',
              bikes: b.bikesAvailable,
              classic: b.classicBikesAvailable ?? -1,
              ebikes: b.ebikesAvailable ?? -1,
              docks: b.docksAvailable,
              capacity: b.capacity ?? 0,
              lastReported: b.lastReported,
            },
            geometry: { type: 'Point', coordinates: [b.lng, b.lat] },
          }))
      : [];
    (map.getSource('bikes-src') as maplibregl.GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: bikeFeatures,
    });

    // 5. Dockless scooters & e-bikes
    const scooterFeatures: GeoJSON.Feature[] = d.enabledModes.scooter
      ? d.micromobility
          .filter((m) => agencyAllowed(m.agencyId))
          .map((m) => ({
            type: 'Feature',
            properties: {
              id: m.id,
              agencyId: m.agencyId,
              operator: m.operatorName,
              vehicleType: m.vehicleType,
              batteryPct: m.batteryPct ?? -1,
              rangeMeters: m.rangeMeters ?? -1,
              color: AGENCY_BY_ID[m.agencyId]?.color || '#a855f7',
              deepLink: m.deepLink || '',
            },
            geometry: { type: 'Point', coordinates: [m.lng, m.lat] },
          }))
      : [];
    (map.getSource('scooters-src') as maplibregl.GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: scooterFeatures,
    });

    // 6. Special transit landmarks (Angels Flight, Ferries, FlyAway, Metro Micro)
    const landmarkFeatures: GeoJSON.Feature[] = d.landmarks
      .filter((lm) => d.enabledModes[lm.mode] && agencyAllowed(lm.agencyId))
      .map((lm) => ({
        type: 'Feature',
        properties: {
          id: lm.id,
          agencyId: lm.agencyId,
          name: lm.name,
          mode: lm.mode,
          subtitle: lm.subtitle,
          hours: lm.hours,
          fare: lm.fare,
          frequency: lm.frequency,
          url: lm.url,
          color: AGENCY_BY_ID[lm.agencyId]?.color || '#14b8a6',
        },
        geometry: { type: 'Point', coordinates: [lm.lng, lm.lat] },
      }));
    (map.getSource('landmarks-src') as maplibregl.GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: landmarkFeatures,
    });
  }

  function setupSourcesAndLayers(map: maplibregl.Map) {
    const emptyFC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

    if (!map.getSource('routes-src')) {
      map.addSource('routes-src', { type: 'geojson', data: emptyFC });
    }
    if (!map.getSource('selected-route-src')) {
      map.addSource('selected-route-src', { type: 'geojson', data: emptyFC });
    }
    if (!map.getSource('selected-stops-src')) {
      map.addSource('selected-stops-src', { type: 'geojson', data: emptyFC });
    }
    if (!map.getSource('vehicles-src')) {
      map.addSource('vehicles-src', { type: 'geojson', data: emptyFC });
    }
    if (!map.getSource('bikes-src')) {
      map.addSource('bikes-src', { type: 'geojson', data: emptyFC });
    }
    if (!map.getSource('scooters-src')) {
      map.addSource('scooters-src', {
        type: 'geojson',
        data: emptyFC,
        cluster: true,
        clusterMaxZoom: 14,
        clusterRadius: 42,
      });
    }
    if (!map.getSource('landmarks-src')) {
      map.addSource('landmarks-src', { type: 'geojson', data: emptyFC });
    }

    // Bus & ferry route lines
    if (!map.getLayer('routes-bus')) {
      map.addLayer({
        id: 'routes-bus',
        type: 'line',
        source: 'routes-src',
        filter: ['!=', ['get', 'mode'], 'rail'],
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1.0, 13, 2.2, 16, 3.4],
          'line-opacity': 0.55,
        },
      });
    }

    // Rail route lines (more prominent)
    if (!map.getLayer('routes-rail')) {
      map.addLayer({
        id: 'routes-rail',
        type: 'line',
        source: 'routes-src',
        filter: ['==', ['get', 'mode'], 'rail'],
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['interpolate', ['linear'], ['zoom'], 8, 2.4, 12, 4.2, 16, 5.5],
          'line-opacity': 0.9,
        },
      });
    }

    // Selected route glow + line + stops
    if (!map.getLayer('selected-route-glow')) {
      map.addLayer({
        id: 'selected-route-glow',
        type: 'line',
        source: 'selected-route-src',
        paint: {
          'line-color': '#ffffff',
          'line-width': 9,
          'line-opacity': 0.65,
        },
      });
    }
    if (!map.getLayer('selected-route-line')) {
      map.addLayer({
        id: 'selected-route-line',
        type: 'line',
        source: 'selected-route-src',
        paint: {
          'line-color': ['get', 'color'],
          'line-width': 5,
          'line-opacity': 1,
        },
      });
    }
    if (!map.getLayer('selected-stops-dots')) {
      map.addLayer({
        id: 'selected-stops-dots',
        type: 'circle',
        source: 'selected-stops-src',
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 3.5, 14, 6],
          'circle-color': '#ffffff',
          'circle-stroke-color': ['get', 'color'],
          'circle-stroke-width': 2.5,
        },
      });
    }

    // Scooter clusters
    if (!map.getLayer('scooters-clusters')) {
      map.addLayer({
        id: 'scooters-clusters',
        type: 'circle',
        source: 'scooters-src',
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': [
            'step',
            ['get', 'point_count'],
            '#9333ea',
            25,
            '#7c3aed',
            100,
            '#6d28d9',
          ],
          'circle-radius': ['step', ['get', 'point_count'], 13, 25, 17, 100, 22],
          'circle-opacity': 0.85,
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 1.5,
        },
      });
    }
    if (!map.getLayer('scooters-cluster-count')) {
      map.addLayer({
        id: 'scooters-cluster-count',
        type: 'symbol',
        source: 'scooters-src',
        filter: ['has', 'point_count'],
        layout: {
          'text-field': '{point_count_abbreviated}',
          'text-size': 11,
          'text-font': ['Noto Sans Bold'],
        },
        paint: { 'text-color': '#ffffff' },
      });
    }
    if (!map.getLayer('scooters-points')) {
      map.addLayer({
        id: 'scooters-points',
        type: 'circle',
        source: 'scooters-src',
        filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-color': ['get', 'color'],
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 4, 16, 7],
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 1.5,
        },
      });
    }

    // Bike share stations
    if (!map.getLayer('bikes-dots')) {
      map.addLayer({
        id: 'bikes-dots',
        type: 'circle',
        source: 'bikes-src',
        paint: {
          'circle-color': [
            'case',
            ['==', ['get', 'bikes'], 0],
            '#64748b',
            ['<=', ['get', 'bikes'], 3],
            '#eab308',
            '#16a34a',
          ],
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 5.5, 14, 10],
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 1.8,
        },
      });
    }
    if (!map.getLayer('bikes-labels')) {
      map.addLayer({
        id: 'bikes-labels',
        type: 'symbol',
        source: 'bikes-src',
        minzoom: 12.2,
        layout: {
          'text-field': ['to-string', ['get', 'bikes']],
          'text-size': 10,
          'text-font': ['Noto Sans Bold'],
        },
        paint: { 'text-color': '#ffffff' },
      });
    }

    // Special landmarks (Angels Flight, Ferries, FlyAway, Metro Micro)
    if (!map.getLayer('landmarks-dots')) {
      map.addLayer({
        id: 'landmarks-dots',
        type: 'circle',
        source: 'landmarks-src',
        paint: {
          'circle-color': ['get', 'color'],
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 6.5, 13, 9.5],
          'circle-stroke-color': '#fef08a',
          'circle-stroke-width': 2.2,
        },
      });
    }

    // Live vehicles (buses & trains)
    if (!map.getLayer('vehicles-dots')) {
      map.addLayer({
        id: 'vehicles-dots',
        type: 'circle',
        source: 'vehicles-src',
        paint: {
          'circle-color': ['get', 'color'],
          'circle-radius': [
            'interpolate',
            ['linear'],
            ['zoom'],
            9,
            ['case', ['==', ['get', 'mode'], 'rail'], 7, 4.5],
            13,
            ['case', ['==', ['get', 'mode'], 'rail'], 11, 8.5],
          ],
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 2,
        },
      });
    }
    if (!map.getLayer('vehicles-labels')) {
      map.addLayer({
        id: 'vehicles-labels',
        type: 'symbol',
        source: 'vehicles-src',
        minzoom: 11.5,
        layout: {
          'text-field': ['get', 'routeShortName'],
          'text-size': 10,
          'text-font': ['Noto Sans Bold'],
          'text-offset': [0, -1.55],
          'text-allow-overlap': false,
        },
        paint: {
          'text-color': '#ffffff',
          'text-halo-color': '#0f172a',
          'text-halo-width': 1.4,
        },
      });
    }

    styleLoadedRef.current = true;
    syncLayers(map);
  }

  // Initialize MapLibre instance
  useEffect(() => {
    if (!containerRef.current) return;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: getStyleForBasemap(basemap),
      center: LA_CENTER,
      zoom: 10.6,
      maxBounds: [
        [-119.5, 33.1],
        [-116.8, 35.1],
      ],
    });
    mapRef.current = map;

    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
    map.addControl(
      new maplibregl.GeolocateControl({
        positionOptions: { enableHighAccuracy: true },
        trackUserLocation: false,
      }),
      'bottom-right'
    );

    map.on('style.load', () => {
      setupSourcesAndLayers(map);
    });

    const showPopup = (lngLat: maplibregl.LngLatLike, html: string) => {
      popupRef.current?.remove();
      popupRef.current = new maplibregl.Popup({ offset: 14, maxWidth: '300px' })
        .setLngLat(lngLat)
        .setHTML(html)
        .addTo(map);
    };

    // Vehicle click popup
    map.on('click', 'vehicles-dots', (e) => {
      const f = e.features?.[0];
      if (!f || f.geometry.type !== 'Point') return;
      const p = f.properties as Record<string, string | number>;
      const speedText = Number(p.speedMph) >= 0 ? `${p.speedMph} mph` : 'Live GPS';
      const html = `
        <div class="map-popup">
          <div class="map-popup-head">
            <span class="route-pill" style="background:${escapeHtml(String(p.color))}">${escapeHtml(String(p.routeShortName))}</span>
            <strong>${escapeHtml(String(p.agencyName))}</strong>
          </div>
          ${p.routeLongName ? `<div class="map-popup-sub">${escapeHtml(String(p.routeLongName))}</div>` : ''}
          ${p.headsign ? `<div class="map-popup-row">Direction: <b>${escapeHtml(String(p.headsign))}</b></div>` : ''}
          ${p.nextStopName ? `<div class="map-popup-row">Next Stop: <b>${escapeHtml(String(p.nextStopName))}</b></div>` : ''}
          <div class="map-popup-meta">
            <span>${escapeHtml(speedText)}</span>
            ${p.label ? `<span>Veh #${escapeHtml(String(p.label))}</span>` : ''}
            <span>${timeAgo(Number(p.timestamp))}</span>
          </div>
          ${p.occupancy ? `<div class="map-popup-row">Crowding: ${escapeHtml(String(p.occupancy))}</div>` : ''}
          <button class="map-popup-btn" data-agency="${escapeHtml(String(p.agencyId))}" data-route="${escapeHtml(String(p.routeId))}">
            View Route Schedule →
          </button>
        </div>
      `;
      showPopup(f.geometry.coordinates as [number, number], html);
      setTimeout(() => {
        const btn = document.querySelector('.map-popup-btn') as HTMLButtonElement | null;
        btn?.addEventListener('click', () => {
          onSelectRouteRef.current(String(p.agencyId), String(p.routeId));
          popupRef.current?.remove();
        });
      }, 0);
    });

    // Bike station popup
    map.on('click', 'bikes-dots', (e) => {
      const f = e.features?.[0];
      if (!f || f.geometry.type !== 'Point') return;
      const p = f.properties as Record<string, string | number>;
      const html = `
        <div class="map-popup">
          <div class="map-popup-head">
            <span class="route-pill" style="background:#16a34a">BIKE</span>
            <strong>${escapeHtml(String(p.name))}</strong>
          </div>
          ${p.address ? `<div class="map-popup-sub">${escapeHtml(String(p.address))}</div>` : ''}
          <div class="bike-grid">
            <div><span class="bike-num">${p.bikes}</span><span>Bikes</span></div>
            ${Number(p.ebikes) >= 0 ? `<div><span class="bike-num">${p.ebikes}</span><span>E-Bikes</span></div>` : ''}
            <div><span class="bike-num">${p.docks}</span><span>Open Docks</span></div>
          </div>
          <div class="map-popup-meta">
            <span>Metro Bike Share (TAP enabled)</span>
            <span>${timeAgo(Number(p.lastReported))}</span>
          </div>
        </div>
      `;
      showPopup(f.geometry.coordinates as [number, number], html);
    });

    // Scooter cluster zoom-in
    map.on('click', 'scooters-clusters', async (e) => {
      const f = e.features?.[0];
      if (!f || f.geometry.type !== 'Point') return;
      const clusterId = f.properties?.cluster_id;
      const src = map.getSource('scooters-src') as maplibregl.GeoJSONSource;
      const zoom = await src.getClusterExpansionZoom(clusterId);
      map.easeTo({ center: f.geometry.coordinates as [number, number], zoom: zoom + 0.5 });
    });

    // Individual scooter popup
    map.on('click', 'scooters-points', (e) => {
      const f = e.features?.[0];
      if (!f || f.geometry.type !== 'Point') return;
      const p = f.properties as Record<string, string | number>;
      const batt = Number(p.batteryPct) >= 0 ? `${p.batteryPct}% battery` : 'Available';
      const rangeMi =
        Number(p.rangeMeters) > 0 ? ` • ${(Number(p.rangeMeters) / 1609.34).toFixed(1)} mi range` : '';
      const html = `
        <div class="map-popup">
          <div class="map-popup-head">
            <span class="route-pill" style="background:${escapeHtml(String(p.color))}">${escapeHtml(String(p.operator))}</span>
            <strong>${escapeHtml(String(p.vehicleType).toUpperCase())}</strong>
          </div>
          <div class="map-popup-row">${escapeHtml(batt)}${escapeHtml(rangeMi)}</div>
          ${p.deepLink ? `<a class="map-popup-link" href="${escapeHtml(String(p.deepLink))}" target="_blank" rel="noreferrer">Open ${escapeHtml(String(p.operator))} →</a>` : ''}
        </div>
      `;
      showPopup(f.geometry.coordinates as [number, number], html);
    });

    // Special landmark popup
    map.on('click', 'landmarks-dots', (e) => {
      const f = e.features?.[0];
      if (!f || f.geometry.type !== 'Point') return;
      const p = f.properties as Record<string, string | number>;
      const html = `
        <div class="map-popup">
          <div class="map-popup-head">
            <span class="route-pill" style="background:${escapeHtml(String(p.color))}">${escapeHtml(String(p.mode).toUpperCase())}</span>
            <strong>${escapeHtml(String(p.name))}</strong>
          </div>
          <div class="map-popup-sub">${escapeHtml(String(p.subtitle))}</div>
          <div class="map-popup-row">Hours: <b>${escapeHtml(String(p.hours))}</b></div>
          <div class="map-popup-row">Fare: <b>${escapeHtml(String(p.fare))}</b> • ${escapeHtml(String(p.frequency))}</div>
          <a class="map-popup-link" href="${escapeHtml(String(p.url))}" target="_blank" rel="noreferrer">Official Schedule & Info →</a>
        </div>
      `;
      showPopup(f.geometry.coordinates as [number, number], html);
    });

    // Route polyline click -> open schedule drawer
    for (const layerId of ['routes-rail', 'routes-bus']) {
      map.on('click', layerId, (e) => {
        // Ignore if user clicked a higher-priority marker right on top
        const hits = map.queryRenderedFeatures(e.point, {
          layers: ['vehicles-dots', 'bikes-dots', 'landmarks-dots', 'scooters-points'],
        });
        if (hits.length > 0) return;
        const f = e.features?.[0];
        const p = f?.properties as { agencyId?: string; routeId?: string } | undefined;
        if (p?.agencyId && p?.routeId) {
          onSelectRouteRef.current(p.agencyId, p.routeId);
        }
      });
    }

    // Selected stop popup
    map.on('click', 'selected-stops-dots', (e) => {
      const f = e.features?.[0];
      if (!f || f.geometry.type !== 'Point') return;
      const p = f.properties as { name?: string };
      showPopup(
        f.geometry.coordinates as [number, number],
        `<div class="map-popup"><strong>${escapeHtml(p.name || 'Transit Stop')}</strong></div>`
      );
    });

    // Pointer cursor on interactive layers
    const interactiveLayers = [
      'vehicles-dots',
      'bikes-dots',
      'scooters-clusters',
      'scooters-points',
      'landmarks-dots',
      'routes-rail',
      'routes-bus',
      'selected-stops-dots',
    ];
    for (const lid of interactiveLayers) {
      map.on('mouseenter', lid, () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', lid, () => {
        map.getCanvas().style.cursor = '';
      });
    }

    return () => {
      popupRef.current?.remove();
      map.remove();
      mapRef.current = null;
      styleLoadedRef.current = false;
    };
  }, []);

  // Switch basemap style dynamically (preserving all live transit layers)
  const prevBasemapRef = useRef<BasemapId>(basemap);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || prevBasemapRef.current === basemap) return;
    prevBasemapRef.current = basemap;
    styleLoadedRef.current = false;
    map.setStyle(getStyleForBasemap(basemap));
  }, [basemap]);

  // Sync data layers whenever filters or live data update
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    syncLayers(map);
  }, [
    enabledModes,
    selectedAgencies,
    showRouteLines,
    vehicles,
    bikeStations,
    micromobility,
    landmarks,
    routesGeoJson,
    selectedRoute,
  ]);

  // Fit bounds when a route is selected
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !selectedRoute?.geometry?.length) return;
    const bounds = new maplibregl.LngLatBounds();
    let count = 0;
    for (const line of selectedRoute.geometry) {
      for (const pt of line) {
        bounds.extend(pt);
        count++;
      }
    }
    if (count >= 2) {
      map.fitBounds(bounds, { padding: { top: 80, right: 60, bottom: 80, left: 420 }, maxZoom: 13.5, duration: 750 });
    }
  }, [selectedRoute]);

  // Handle explicit flyTo requests (from stop click or global search)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !flyTo) return;
    map.flyTo({ center: [flyTo.lng, flyTo.lat], zoom: flyTo.zoom ?? 14.5, duration: 850 });
  }, [flyTo]);

  return <div ref={containerRef} className="map-canvas" />;
}
