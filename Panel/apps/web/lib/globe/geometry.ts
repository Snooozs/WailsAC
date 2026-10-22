const D2R = Math.PI / 180;
export const EARTH_KM = 6371;

/** Great-circle distance in kilometres. */
export function haversineKm(latA: number, lonA: number, latB: number, lonB: number): number {
  const dLat = (latB - latA) * D2R;
  const dLon = (lonB - lonA) * D2R;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(latA * D2R) * Math.cos(latB * D2R) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.sqrt(x));
}

/** The point `km` away from (lat, lon) along the bearing (radians, 0 = north). Returns [lat, lon]. */
export function destination(lat: number, lon: number, bearing: number, km: number): [number, number] {
  const d = km / EARTH_KM;
  const p1 = lat * D2R;
  const l1 = lon * D2R;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(bearing));
  const l2 = l1 + Math.atan2(Math.sin(bearing) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [p2 / D2R, ((l2 / D2R + 540) % 360) - 180];
}

/** A closed ring of `segments + 1` [lon, lat] points around a centre, as GeoJSON wants them. */
export function circleRing(lat: number, lon: number, km: number, segments = 72): [number, number][] {
  return Array.from({ length: segments + 1 }, (_, index) => {
    const [pointLat, pointLon] = destination(lat, lon, (2 * Math.PI * index) / segments, km);
    return [pointLon, pointLat];
  });
}

export type ScreenPoint<T> = { item: T; x: number; y: number };
export type Cluster<T> = { members: T[]; x: number; y: number; sumX: number; sumY: number };

/**
 * Merges points that sit on top of each other on the screen into one circle. Greedy and order
 * dependent on purpose: it is the same pass the map runs on every frame, and a point joins the first
 * circle whose centre is closer than `radius` pixels. With radius 0 nothing merges.
 */
export function clusterOnScreen<T>(points: ScreenPoint<T>[], radius: number): Cluster<T>[] {
  const clusters: Cluster<T>[] = [];
  for (const point of points) {
    let hit: Cluster<T> | null = null;
    if (radius > 0) {
      for (const cluster of clusters) {
        const dx = cluster.x - point.x;
        const dy = cluster.y - point.y;
        if (dx * dx + dy * dy < radius * radius) {
          hit = cluster;
          break;
        }
      }
    }
    if (hit) {
      hit.members.push(point.item);
      hit.sumX += point.x;
      hit.sumY += point.y;
      hit.x = hit.sumX / hit.members.length;
      hit.y = hit.sumY / hit.members.length;
    } else {
      clusters.push({ members: [point.item], x: point.x, y: point.y, sumX: point.x, sumY: point.y });
    }
  }
  return clusters;
}
