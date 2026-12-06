import type { SessionDetails } from '../../types/session';

type GpsPoint = NonNullable<SessionDetails['gps']>[number];
export type RoutePosition = [latitude: number, longitude: number];
export interface SessionRoute {
  /** Positions d'affichage : les longitudes peuvent dépasser 180° pour cadrer l'antiméridien. */
  segments: RoutePosition[][];
  start: RoutePosition | null;
  end: RoutePosition | null;
  bounds: [RoutePosition, RoutePosition] | null;
  pointCount: number;
  /** Points valides mais isolés, loin du reste du parcours : non affichés, mesures conservées. */
  isolatedPointCount: number;
}
/** Au-delà, un point est jugé isolé du parcours (coordonnées par défaut avant l'accroche GPS, saut aberrant). */
export const ISOLATED_POINT_DISTANCE_METERS = 500_000;
const EARTH_RADIUS_METERS = 6_371_000;
const radians = (value: number) => value * Math.PI / 180;
function distanceMeters([lat1, lon1]: RoutePosition, [lat2, lon2]: RoutePosition) {
  const a = Math.sin(radians(lat2 - lat1) / 2) ** 2 + Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(radians(lon2 - lon1) / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(a)));
}
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b), middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

export function validGpsCoordinates(point: GpsPoint): boolean {
  return typeof point.latitude === 'number' && Number.isFinite(point.latitude) && Math.abs(point.latitude) <= 90
    && typeof point.longitude === 'number' && Number.isFinite(point.longitude) && Math.abs(point.longitude) <= 180;
}
const validTime = (point: GpsPoint) => Number.isFinite(point.timeSeconds) && point.timeSeconds >= 0;

/** Copie chronologique stable, sans déplacer une mesure au-delà d'une rupture temporelle inconnue. */
function chronological(points: readonly GpsPoint[]): GpsPoint[] {
  const ordered: GpsPoint[] = [];
  let run: GpsPoint[] = [];
  const flush = () => { run.sort((a, b) => a.timeSeconds - b.timeSeconds); for (const point of run) ordered.push(point); run = []; };
  for (const point of points) {
    if (validTime(point)) run.push(point);
    else { flush(); ordered.push(point); }
  }
  flush();
  return ordered;
}

/** Lecture seule ; aucune interpolation ni réduction des mesures enregistrées.
 * Les trous restent dans la séquence triée et interrompent les lignes.
 * On coupe aussi aux franchissements de ±180°, puis on cadre dans le plus petit arc de longitude.
 */
export function prepareSessionRoute(points: readonly GpsPoint[] = []): SessionRoute {
  const ordered = chronological(points);
  const valid = ordered.filter(point => validTime(point) && validGpsCoordinates(point));
  if (!valid.length) return { segments: [], start: null, end: null, bounds: null, pointCount: 0, isolatedPointCount: 0 };
  const longitudes = valid.map(point => (point.longitude! + 360) % 360).sort((a, b) => a - b);
  let west = longitudes[0], largestGap = -1;
  for (let i = 0; i < longitudes.length; i++) {
    const next = i + 1 < longitudes.length ? longitudes[i + 1] : longitudes[0] + 360;
    if (next - longitudes[i] > largestGap) { largestGap = next - longitudes[i]; west = next % 360; }
  }
  const shift = west > 180 ? -360 : 0;
  const position = (point: GpsPoint): RoutePosition => {
    const longitude = (point.longitude! + 360) % 360;
    return [point.latitude!, longitude + (longitude < west ? 360 : 0) + shift];
  };
  const segments: RoutePosition[][] = [];
  let segment: RoutePosition[] = [], previous: GpsPoint | undefined;
  let south = Infinity, north = -Infinity, east = -Infinity, left = Infinity;
  const flush = () => { if (segment.length) segments.push(segment); segment = []; previous = undefined; };
  for (const point of ordered) {
    if (!validTime(point) || !validGpsCoordinates(point)) { flush(); continue; }
    const current = position(point);
    // Aucune ligne à travers le monde, même pour une trace couvrant un très grand arc.
    if (previous && (Math.abs(point.longitude! - previous.longitude!) > 180
      || Math.abs(current[1] - segment[segment.length - 1][1]) > 180)) flush();
    segment.push(current); previous = point;
    south = Math.min(south, current[0]); north = Math.max(north, current[0]);
    left = Math.min(left, current[1]); east = Math.max(east, current[1]);
  }
  flush();
  // Affichage seulement : les points loin de la majorité du parcours sont masqués et coupent le tracé.
  const positions = valid.map(position), center: RoutePosition = [median(positions.map(p => p[0])), median(positions.map(p => p[1]))];
  const isolated = new Set(valid.filter((_, index) => distanceMeters(positions[index], center) > ISOLATED_POINT_DISTANCE_METERS));
  if (isolated.size && valid.length - isolated.size > valid.length / 2) {
    const route = prepareSessionRoute(ordered.map(point => isolated.has(point) ? { timeSeconds: point.timeSeconds, latitude: null, longitude: null } : point));
    return { ...route, isolatedPointCount: route.isolatedPointCount + isolated.size };
  }
  return { segments, start: position(valid[0]), end: position(valid[valid.length - 1]),
    bounds: [[south, left], [north, east]], pointCount: valid.length, isolatedPointCount: 0 };
}
