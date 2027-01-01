import { getVineyardFeatureBounds } from './vineyardBounds';

/**
 * Closest vineyards to a point, worked out in the browser from the polygons
 * the map has already loaded — the user's position is never sent anywhere.
 */

/** ~10 miles: what counts as "near you". */
export const NEARBY_M = 16000;

const M_PER_DEG_LAT = 111320;
const M_PER_MILE = 1609.344;
const FT_PER_M = 3.28084;

const boundsCache = new WeakMap();
function boundsOf(feature) {
  if (!boundsCache.has(feature)) boundsCache.set(feature, getVineyardFeatureBounds([feature]));
  return boundsCache.get(feature);
}

// Everything below works in metres on a flat plane centred on the user, which
// is accurate to well under 1% at the distances that matter here.
function boundsDistance([[w, s], [e, n]], p, kx) {
  const dx = Math.max(w - p.lng, 0, p.lng - e) * kx;
  const dy = Math.max(s - p.lat, 0, p.lat - n) * M_PER_DEG_LAT;
  return Math.hypot(dx, dy);
}

/** { distance, dx, dy } to the nearest edge; distance 0 when inside. */
function polygonDistance(feature, p, kx) {
  const g = feature.geometry;
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  let best = { distance: Infinity, dx: 0, dy: 0 };
  for (const rings of polys) {
    let inside = false;
    for (const ring of rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const ax = (ring[j][0] - p.lng) * kx, ay = (ring[j][1] - p.lat) * M_PER_DEG_LAT;
        const bx = (ring[i][0] - p.lng) * kx, by = (ring[i][1] - p.lat) * M_PER_DEG_LAT;
        // Even-odd over every ring, so a point in a hole counts as outside
        if ((ay > 0) !== (by > 0) && ax + ((0 - ay) / (by - ay)) * (bx - ax) > 0) inside = !inside;
        const vx = bx - ax, vy = by - ay;
        const len2 = vx * vx + vy * vy;
        const t = len2 ? Math.max(0, Math.min(1, -(ax * vx + ay * vy) / len2)) : 0;
        const dx = ax + t * vx, dy = ay + t * vy;
        const distance = Math.hypot(dx, dy);
        if (distance < best.distance) best = { distance, dx, dy };
      }
    }
    if (inside) return { distance: 0, dx: 0, dy: 0 };
  }
  return best;
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const compass = (dx, dy) => COMPASS[Math.round(((Math.atan2(dx, dy) * 180) / Math.PI + 360) / 45) % 8];

/**
 * The `limit` closest vineyards: [{ key, name, feature, distance (m), direction }].
 * Polygons of one vineyard (same name and owner) count once, at their closest.
 */
export function nearestVineyards(features, position, limit = 3) {
  if (!position || !features?.length) return [];
  const kx = M_PER_DEG_LAT * Math.cos((position.lat * Math.PI) / 180);
  const candidates = [];
  for (const feature of features) {
    const b = boundsOf(feature);
    if (b) candidates.push({ feature, min: boundsDistance(b, position, kx) });
  }
  candidates.sort((a, b) => a.min - b.min);

  const found = new Map();
  let cutoff = Infinity;   // distance of the current last place
  for (const { feature, min } of candidates) {
    if (min > cutoff) break;
    const { distance, dx, dy } = polygonDistance(feature, position, kx);
    const props = feature.properties || {};
    const name = (props.vineyard_name || '').trim();
    const key = name ? `${name.toLowerCase()}|${props.winery_id ?? ''}` : `id:${props.id}`;
    if (distance < (found.get(key)?.distance ?? Infinity)) {
      found.set(key, { key, name, feature, distance, direction: distance > 0 ? compass(dx, dy) : null });
    }
    if (found.size >= limit) {
      cutoff = [...found.values()].map((v) => v.distance).sort((a, b) => a - b)[limit - 1];
    }
  }
  return [...found.values()].sort((a, b) => a.distance - b.distance).slice(0, limit);
}

/** "250 ft", "0.4 mi", "12 mi" */
export function formatDistance(m) {
  const miles = m / M_PER_MILE;
  if (miles < 0.1) return `${Math.max(50, Math.round((m * FT_PER_M) / 50) * 50)} ft`;
  return miles < 10 ? `${miles.toFixed(1)} mi` : `${Math.round(miles).toLocaleString()} mi`;
}

/** A circle of `radius` metres around the position, for the accuracy halo. */
export function accuracyCircle({ lng, lat, accuracy }) {
  const kx = M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);
  const ring = Array.from({ length: 65 }, (_, i) => {
    const a = (i / 64) * 2 * Math.PI;
    return [lng + (Math.cos(a) * accuracy) / kx, lat + (Math.sin(a) * accuracy) / M_PER_DEG_LAT];
  });
  return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } };
}
