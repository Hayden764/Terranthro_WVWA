function getFeatureRings(feature) {
  const geometry = feature?.geometry;
  if (!geometry) return [];

  if (geometry.type === 'Polygon') {
    return geometry.coordinates || [];
  }

  if (geometry.type === 'MultiPolygon') {
    return (geometry.coordinates || []).flat();
  }

  return [];
}

export function getVineyardFeatureBounds(features) {
  if (!Array.isArray(features) || !features.length) return null;

  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;

  for (const feature of features) {
    const rings = getFeatureRings(feature);
    for (const ring of rings) {
      for (const [lng, lat] of ring) {
        if (lng < minLng) minLng = lng;
        if (lat < minLat) minLat = lat;
        if (lng > maxLng) maxLng = lng;
        if (lat > maxLat) maxLat = lat;
      }
    }
  }

  if (![minLng, minLat, maxLng, maxLat].every(Number.isFinite)) {
    return null;
  }

  return [[minLng, minLat], [maxLng, maxLat]];
}

// Twice the signed area (shoelace); > 0 means counter-clockwise in lng/lat.
function ringArea2(ring) {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    sum += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
  }
  return -sum;
}

/**
 * One polygon covering a wide box around the vineyards, with each vineyard
 * polygon cut out as a hole: fill it to grey out everything except the
 * vineyards. MapLibre tells holes from outer rings by winding, so the box is
 * counter-clockwise and every hole is forced clockwise. `padDeg` is how far
 * the box reaches past the vineyards, in degrees.
 */
export function buildOutsideMask(features, padDeg = 3) {
  const bounds = getVineyardFeatureBounds(features);
  if (!bounds) return null;
  const [[w, s], [e, n]] = bounds;
  const box = [[w - padDeg, s - padDeg], [e + padDeg, s - padDeg], [e + padDeg, n + padDeg], [w - padDeg, n + padDeg], [w - padDeg, s - padDeg]];
  const holes = [];
  for (const feature of features) {
    const g = feature?.geometry;
    const outers = g?.type === 'Polygon' ? [g.coordinates?.[0]]
      : g?.type === 'MultiPolygon' ? (g.coordinates || []).map((p) => p?.[0])
      : [];
    for (const ring of outers) {
      if (!Array.isArray(ring) || ring.length < 4) continue;
      holes.push(ringArea2(ring) > 0 ? [...ring].reverse() : ring);
    }
  }
  return {
    type: 'Feature',
    properties: {},
    geometry: { type: 'Polygon', coordinates: [box, ...holes] },
  };
}
