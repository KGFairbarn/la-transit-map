import type { StyleSpecification } from 'maplibre-gl';

export type BasemapId =
  | 'dark'
  | 'light'
  | 'osm'
  | 'liberty'
  | 'satellite'
  | 'hybrid'
  | 'topo'
  | 'cyclosm';

export interface BasemapOption {
  id: BasemapId;
  name: string;
  shortName: string;
  description: string;
  uiTheme: 'dark' | 'light';
  swatch: string;
  style: string | StyleSpecification;
}

const GLYPHS_URL = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';

function makeRasterStyle(
  id: string,
  tiles: string[],
  attribution: string,
  maxzoom = 19,
  extraOverlays?: Array<{ id: string; tiles: string[]; attribution?: string; maxzoom?: number }>
): StyleSpecification {
  const sources: StyleSpecification['sources'] = {
    [id]: {
      type: 'raster',
      tiles,
      tileSize: 256,
      maxzoom,
      attribution,
    },
  };
  const layers: StyleSpecification['layers'] = [
    {
      id: `${id}-layer`,
      type: 'raster',
      source: id,
    },
  ];

  for (const ov of extraOverlays || []) {
    sources[ov.id] = {
      type: 'raster',
      tiles: ov.tiles,
      tileSize: 256,
      maxzoom: ov.maxzoom ?? 19,
      ...(ov.attribution ? { attribution: ov.attribution } : {}),
    };
    layers.push({
      id: `${ov.id}-layer`,
      type: 'raster',
      source: ov.id,
    });
  }

  return {
    version: 8,
    glyphs: GLYPHS_URL,
    sources,
    layers,
  };
}

export const BASEMAPS: BasemapOption[] = [
  {
    id: 'dark',
    name: 'Dark Transit',
    shortName: 'Dark',
    description: 'High-contrast dark vector basemap for live transit lines',
    uiTheme: 'dark',
    swatch: 'linear-gradient(135deg, #0f172a 0%, #1e293b 55%, #0284c7 100%)',
    style: 'https://tiles.openfreemap.org/styles/dark',
  },
  {
    id: 'light',
    name: 'Light Minimal',
    shortName: 'Light',
    description: 'Clean neutral daytime vector map',
    uiTheme: 'light',
    swatch: 'linear-gradient(135deg, #f8fafc 0%, #e2e8f0 60%, #94a3b8 100%)',
    style: 'https://tiles.openfreemap.org/styles/positron',
  },
  {
    id: 'osm',
    name: 'OpenStreetMap',
    shortName: 'OSM',
    description: 'Classic OSM street detail, POIs, exits & landmarks',
    uiTheme: 'light',
    swatch: 'linear-gradient(135deg, #f2efe9 0%, #c8facc 50%, #f9b29c 100%)',
    style: makeRasterStyle(
      'osm',
      ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
      '© OpenStreetMap contributors',
      19
    ),
  },
  {
    id: 'liberty',
    name: 'Streets & 3D',
    shortName: 'Streets',
    description: 'Detailed OpenFreeMap Liberty vector streets & buildings',
    uiTheme: 'light',
    swatch: 'linear-gradient(135deg, #fef3c7 0%, #bbf7d0 50%, #93c5fd 100%)',
    style: 'https://tiles.openfreemap.org/styles/liberty',
  },
  {
    id: 'hybrid',
    name: 'Satellite + Roads',
    shortName: 'Sat Hybrid',
    description: 'Aerial imagery with street names, freeways & place labels',
    uiTheme: 'dark',
    swatch: 'linear-gradient(135deg, #14532d 0%, #1e3a5f 55%, #eab308 100%)',
    style: makeRasterStyle(
      'esri-sat',
      [
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{x}/{y}',
      ],
      'Imagery © Esri, Maxar, Earthstar Geographics',
      19,
      [
        {
          id: 'esri-roads',
          tiles: [
            'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{x}/{y}',
          ],
          maxzoom: 19,
        },
        {
          id: 'esri-labels',
          tiles: [
            'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{x}/{y}',
          ],
          maxzoom: 19,
        },
      ]
    ),
  },
  {
    id: 'satellite',
    name: 'Satellite Pure',
    shortName: 'Satellite',
    description: 'Uncluttered high-res aerial imagery',
    uiTheme: 'dark',
    swatch: 'linear-gradient(135deg, #064e3b 0%, #1f2937 60%, #1e3a8a 100%)',
    style: makeRasterStyle(
      'esri-sat-pure',
      [
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{x}/{y}',
      ],
      'Imagery © Esri, Maxar, Earthstar Geographics',
      19
    ),
  },
  {
    id: 'topo',
    name: 'Terrain & Topo',
    shortName: 'Topo',
    description: 'Topographic hills, canyons, parks & freeway corridors',
    uiTheme: 'light',
    swatch: 'linear-gradient(135deg, #dcfce7 0%, #d6d3d1 55%, #a16207 100%)',
    style: makeRasterStyle(
      'esri-topo',
      [
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{x}/{y}',
      ],
      '© Esri, HERE, Garmin, OpenStreetMap contributors',
      19
    ),
  },
  {
    id: 'cyclosm',
    name: 'Bike Paths (CyclOSM)',
    shortName: 'Bike Map',
    description: 'Protected bike lanes, greenways & coastal trails',
    uiTheme: 'light',
    swatch: 'linear-gradient(135deg, #ecfccb 0%, #6ee7b7 50%, #3b82f6 100%)',
    style: makeRasterStyle(
      'cyclosm',
      [
        'https://a.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png',
        'https://b.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png',
        'https://c.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png',
      ],
      '© OpenStreetMap contributors, CyclOSM',
      18
    ),
  },
];

export const BASEMAP_BY_ID: Record<BasemapId, BasemapOption> = Object.fromEntries(
  BASEMAPS.map((b) => [b.id, b])
) as Record<BasemapId, BasemapOption>;
