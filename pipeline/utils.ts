import fs from 'node:fs';
import path from 'node:path';
import { LA_BBOX } from '../src/shared/agencies';

export const USER_AGENT =
  'LA-Transit-Live/1.0 (+https://github.com; open-source Los Angeles public transit map)';

export function isInLABbox(lat: number, lng: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat === 0 && lng === 0) return false;
  const [minLng, minLat, maxLng, maxLat] = LA_BBOX;
  return lng >= minLng && lng <= maxLng && lat >= minLat && lat <= maxLat;
}

export function roundCoord(n: number, decimals = 5): number {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

export async function fetchWithTimeout(
  url: string,
  options: {
    timeoutMs?: number;
    headers?: Record<string, string>;
    apiKeyEnvVar?: string;
    apiKeyHeader?: string;
    apiKeyQueryParam?: string;
  } = {}
): Promise<Response> {
  const { timeoutMs = 15000, headers = {}, apiKeyEnvVar, apiKeyHeader, apiKeyQueryParam } = options;
  let finalUrl = url;
  const finalHeaders: Record<string, string> = {
    'User-Agent': USER_AGENT,
    Accept: '*/*',
    ...headers,
  };

  if (apiKeyEnvVar) {
    const key = process.env[apiKeyEnvVar]?.trim();
    if (key) {
      if (apiKeyHeader) {
        finalHeaders[apiKeyHeader] = key;
      } else if (apiKeyQueryParam) {
        const u = new URL(finalUrl);
        u.searchParams.set(apiKeyQueryParam, key);
        finalUrl = u.toString();
      }
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(finalUrl, {
      headers: finalHeaders,
      signal: controller.signal,
      redirect: 'follow',
    });
  } finally {
    clearTimeout(timer);
  }
}

export function writeJsonFile(filePath: string, data: unknown, pretty = false): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, pretty ? JSON.stringify(data, null, 2) : JSON.stringify(data), 'utf8');
}

export function readJsonIfExists<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

/** Parse GTFS HH:MM:SS (can be >= 24:00:00) into minutes since service-day midnight */
export function gtfsTimeToMinutes(raw: string): number | null {
  if (!raw) return null;
  const parts = raw.trim().split(':');
  if (parts.length < 2) return null;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
}

export function minutesToHHMM(totalMin: number): string {
  const normalized = ((totalMin % 1440) + 1440) % 1440;
  const h = Math.floor(normalized / 60);
  const m = normalized % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function computeHeadways(sortedMinutes: number[]): {
  peakHeadwayMin?: number;
  offPeakHeadwayMin?: number;
} {
  if (sortedMinutes.length < 2) return {};
  const peakDiffs: number[] = [];
  const offPeakDiffs: number[] = [];
  for (let i = 1; i < sortedMinutes.length; i++) {
    const diff = sortedMinutes[i] - sortedMinutes[i - 1];
    if (diff <= 0 || diff > 240) continue;
    const hr = Math.floor((sortedMinutes[i] % 1440) / 60);
    if ((hr >= 7 && hr < 9) || (hr >= 16 && hr < 19)) {
      peakDiffs.push(diff);
    } else if (hr >= 9 && hr < 16) {
      offPeakDiffs.push(diff);
    }
  }
  const median = (arr: number[]): number | undefined => {
    if (arr.length === 0) return undefined;
    const s = [...arr].sort((a, b) => a - b);
    return Math.round(s[Math.floor(s.length / 2)]);
  };
  const allDiffs = sortedMinutes
    .slice(1)
    .map((m, i) => m - sortedMinutes[i])
    .filter((d) => d > 0 && d <= 240);
  return {
    peakHeadwayMin: median(peakDiffs) ?? median(allDiffs),
    offPeakHeadwayMin: median(offPeakDiffs) ?? median(allDiffs),
  };
}

function perpendicularDistance(
  pt: [number, number],
  lineStart: [number, number],
  lineEnd: [number, number]
): number {
  const [x, y] = pt;
  const [x1, y1] = lineStart;
  const [x2, y2] = lineEnd;
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) {
    return Math.hypot(x - x1, y - y1);
  }
  const t = ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy);
  const clamped = Math.max(0, Math.min(1, t));
  return Math.hypot(x - (x1 + clamped * dx), y - (y1 + clamped * dy));
}

/** Iterative Douglas-Peucker polyline simplification for compact GeoJSON routes */
export function simplifyCoords(
  points: [number, number][],
  epsilon = 0.00035
): [number, number][] {
  if (points.length <= 2) {
    return points.map(([lng, lat]) => [roundCoord(lng, 4), roundCoord(lat, 4)]);
  }
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];

  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    let maxDist = 0;
    let index = start;
    for (let i = start + 1; i < end; i++) {
      const d = perpendicularDistance(points[i], points[start], points[end]);
      if (d > maxDist) {
        maxDist = d;
        index = i;
      }
    }
    if (maxDist > epsilon && index !== start) {
      keep[index] = 1;
      stack.push([start, index], [index, end]);
    }
  }

  const out: [number, number][] = [];
  for (let i = 0; i < points.length; i++) {
    if (keep[i]) {
      out.push([roundCoord(points[i][0], 4), roundCoord(points[i][1], 4)]);
    }
  }
  return out;
}

export function normalizeHexColor(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback;
  const cleaned = raw.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) return `#${cleaned.toUpperCase()}`;
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return `#${cleaned
      .split('')
      .map((c) => c + c)
      .join('')
      .toUpperCase()}`;
  }
  return fallback;
}
