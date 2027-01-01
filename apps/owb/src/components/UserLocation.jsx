import { useEffect, useMemo, useRef } from 'react';
import maplibregl from 'maplibre-gl';
import Icon from '@terranthro/shared/components/Icon.jsx';
import { border, interactive, ink, muted, MAP_GLASS } from '@terranthro/shared/styles/tokens.js';
import { accuracyCircle, formatDistance, nearestVineyards } from '../lib/nearbyVineyards';
import './UserLocation.css';

const SOURCE = 'user-location-accuracy';
const NEARBY_M = 16000;          // ~10 miles: beyond this, show only the closest
const ROUGH_ACCURACY_M = 800;    // worse than ~½ mile: say distances are rough

/** The blue dot and the circle showing how precise the position is. */
export function UserLocationPin({ map, position }) {
  const markerRef = useRef(null);

  useEffect(() => {
    if (!map) return;
    if (!position) {
      markerRef.current?.remove();
      markerRef.current = null;
      map.getSource(SOURCE)?.setData({ type: 'FeatureCollection', features: [] });
      return;
    }
    if (!markerRef.current) {
      const el = document.createElement('div');
      el.className = 'user-location-dot';
      el.setAttribute('role', 'img');
      el.setAttribute('aria-label', 'Your location');
      markerRef.current = new maplibregl.Marker({ element: el, opacityWhenCovered: '1' })
        .setLngLat([position.lng, position.lat]).addTo(map);
    } else {
      markerRef.current.setLngLat([position.lng, position.lat]);
    }
    const data = accuracyCircle(position);
    if (map.getSource(SOURCE)) {
      map.getSource(SOURCE).setData(data);
    } else {
      map.addSource(SOURCE, { type: 'geojson', data });
      map.addLayer({ id: SOURCE, type: 'fill', source: SOURCE, paint: { 'fill-color': '#0A6CFF', 'fill-opacity': 0.14 } });
    }
  }, [map, position]);

  // Markers only redraw when the map moves, but the ground under this one also
  // shifts on screen when 3D terrain loads after a move, so place it again then.
  useEffect(() => {
    if (!map) return undefined;
    const replace = () => markerRef.current?.setLngLat(markerRef.current.getLngLat());
    map.on('idle', replace);
    return () => map.off('idle', replace);
  }, [map]);

  useEffect(() => () => { markerRef.current?.remove(); markerRef.current = null; }, []);

  return null;
}

/** "Near you": the closest vineyards, each opening like a tap on the map. */
export function NearbyVineyards({ status, position, error, vineyards, onOpen, onClose, onStop, onRetry }) {
  // ~10 m steps: no point re-ranking for GPS jitter
  const at = position ? `${position.lng.toFixed(4)},${position.lat.toFixed(4)}` : null;
  const nearest = useMemo(() => {
    const list = nearestVineyards(vineyards, position);
    const close = list.filter((v) => v.distance <= NEARBY_M);
    return close.length ? close : list.slice(0, 1);
  }, [at, vineyards]); // eslint-disable-line react-hooks/exhaustive-deps
  const far = nearest.length > 0 && nearest[0].distance > NEARBY_M;
  const small = { fontSize: 'var(--type-ui-label-size)', color: muted, lineHeight: 1.45 };

  return (
    <div
      role="region"
      aria-label="Vineyards near you"
      className="map-glass"
      style={{
        // Beside the map buttons, where a tapped vineyard's name card also sits
        position: 'absolute', left: 68, bottom: 'calc(var(--map-inset-bottom, 0px) + 16px)', zIndex: 29,
        width: 'min(320px, calc(100% - 84px))', background: 'var(--panel-surface, var(--color-parchment))',
        border: `1px solid ${MAP_GLASS.border}`, borderRadius: MAP_GLASS.radiusCard, boxShadow: MAP_GLASS.shadow,
        fontFamily: 'var(--font-sans)', overflow: 'hidden',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 4px 4px 14px' }}>
        <span style={{ fontSize: 'var(--type-mono-size)', fontWeight: 700, color: ink }}>Near you</span>
        <button type="button" onClick={onClose} aria-label="Close" className="tx-link" style={{ width: 36, height: 36, border: 'none', background: 'none', color: muted, cursor: 'pointer', fontSize: 13 }}>
          <Icon name="close" />
        </button>
      </div>

      <div aria-live="polite">
        {status === 'locating' && <p style={{ ...small, margin: 0, padding: '0 14px 12px' }}>Finding your location…</p>}
        {status === 'error' && (
          <div style={{ padding: '0 14px 12px' }}>
            <p style={{ ...small, margin: '0 0 6px' }}>{error}</p>
            <button type="button" onClick={onRetry} className="tx-link" style={linkStyle}>Try again</button>
          </div>
        )}
        {status === 'on' && nearest.length === 0 && <p style={{ ...small, margin: 0, padding: '0 14px 12px' }}>Vineyards haven’t loaded, so the closest ones can’t be listed.</p>}
        {status === 'on' && far && <p style={{ ...small, margin: 0, padding: '0 14px 8px' }}>No mapped vineyards within 10 miles. The closest is:</p>}
      </div>

      {status === 'on' && nearest.map((v) => {
        const p = v.feature.properties || {};
        const owner = p.winery_title || p.vineyard_org || '';
        const unknown = ['', 'unknown', '?', '??'].includes(owner.trim().toLowerCase());
        const sub = !unknown && owner.trim().toLowerCase() !== v.name.toLowerCase() ? owner : p.nested_ava || p.ava_name;
        return (
          <button
            key={v.key}
            type="button"
            onClick={() => onOpen(v)}
            className="tx-row"
            style={{
              display: 'flex', alignItems: 'center', gap: 10, width: '100%', minHeight: 48, padding: '6px 14px', textAlign: 'left',
              border: 'none', borderTop: `1px solid ${border}`, background: 'none', cursor: 'pointer', fontFamily: 'var(--font-sans)',
            }}
          >
            <span style={{ flex: 1, minWidth: 0 }}>
              <span className="tx-title" style={{ ...ellipsis, fontSize: 'var(--type-mono-size)', fontWeight: 650, color: ink }}>{v.name || 'Vineyard, not yet named'}</span>
              {sub && <span style={{ ...ellipsis, ...small }}>{sub}</span>}
            </span>
            <span style={{ flexShrink: 0, fontSize: 'var(--type-ui-label-size)', fontWeight: 650, color: v.distance === 0 ? interactive : ink, fontVariantNumeric: 'tabular-nums' }}>
              {v.distance === 0 ? 'You’re here' : `${formatDistance(v.distance)} ${v.direction}`}
            </span>
          </button>
        );
      })}

      {status === 'on' && (
        <div style={{ borderTop: `1px solid ${border}`, padding: '8px 14px 10px' }}>
          {position.accuracy > ROUGH_ACCURACY_M && (
            <p style={{ ...small, margin: '0 0 4px' }}>Your location is approximate (within {formatDistance(position.accuracy)}), so distances are rough.</p>
          )}
          <button type="button" onClick={onStop} className="tx-link" style={linkStyle}>Turn off location</button>
        </div>
      )}
    </div>
  );
}

const ellipsis = { display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const linkStyle = {
  border: 'none', background: 'none', padding: '4px 0', cursor: 'pointer', fontFamily: 'var(--font-sans)',
  fontSize: 'var(--type-ui-label-size)', fontWeight: 650, color: interactive,
};
