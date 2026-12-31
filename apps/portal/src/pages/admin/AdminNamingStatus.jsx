/**
 * AdminNamingStatus — every vineyard in the database, coloured by naming state.
 *
 *   green   named, with an org
 *   yellow  named, no org yet
 *   red     no name
 *
 * Data: GET /api/admin/naming-status (live from the database, so a staging
 * load or a rename shows on refresh). Filters: source dataset, AVA, staging
 * load, name/org search; each state can be hidden. Click a vineyard for its
 * name, org, number of polygons and acres.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import maplibregl from 'maplibre-gl';
import { alpha, ink, muted, border, parchment } from '@terranthro/shared/styles/tokens.js';
import { apiJson } from '@terranthro/shared/lib/api.js';
import 'maplibre-gl/dist/maplibre-gl.css';
import Icon from '@terranthro/shared/components/Icon.jsx';

const MAPTILER_KEY = import.meta.env.VITE_MAPTILER_KEY;

// audit-ignore-start naming-status-map-colors
// MapLibre paint needs literal colours; CSS variables do not resolve inside the map.
const STATES = [
  { key: 'named', label: 'Named', color: '#2FA84F' },
  { key: 'no_org', label: 'Named, no org', color: '#E8B21A' },
  { key: 'unnamed', label: 'Unnamed', color: '#D7263D' },
];
const SELECTED_LINE = '#FFFFFF';
const MAP_STYLE = MAPTILER_KEY
  ? `https://api.maptiler.com/maps/satellite/style.json?key=${MAPTILER_KEY}`
  : {
      version: 8,
      sources: {
        esri: {
          type: 'raster',
          tiles: ['https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
          tileSize: 256,
          attribution: 'Esri',
        },
      },
      layers: [{ id: 'esri-bg', type: 'raster', source: 'esri' }],
    };
// audit-ignore-end
const COLOR_BY_STATE = Object.fromEntries(STATES.map((s) => [s.key, s.color]));
const ALL = '';

function bbox(features) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const walk = (c) => {
    if (typeof c[0] === 'number') {
      if (c[0] < x0) x0 = c[0];
      if (c[0] > x1) x1 = c[0];
      if (c[1] < y0) y0 = c[1];
      if (c[1] > y1) y1 = c[1];
    } else c.forEach(walk);
  };
  features.forEach((f) => f.geometry && walk(f.geometry.coordinates));
  return x0 === Infinity ? null : [[x0, y0], [x1, y1]];
}

const fmtAcres = (a) => Math.round(a).toLocaleString();

export default function AdminNamingStatus() {
  const navigate = useNavigate();
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const [mapReady, setMapReady] = useState(false);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [hidden, setHidden] = useState({});            // state key → true when hidden
  const [source, setSource] = useState(ALL);
  const [ava, setAva] = useState(ALL);
  const [loadTag, setLoadTag] = useState(ALL);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState(null);

  // ── data ─────────────────────────────────────────────────────────────────
  useEffect(() => {
    apiJson('/api/admin/naming-status')
      .then(setData)
      .catch((err) => {
        // apiJson throws a plain Error: treat auth failures as "sign in again"
        if (/401|403|auth|token|login/i.test(err?.message || '')) navigate('/admin', { replace: true });
        else setError(err?.message || 'Could not load vineyards');
      });
  }, [navigate]);

  const options = useMemo(() => {
    const f = data?.features || [];
    const uniq = (k) => [...new Set(f.map((x) => x.properties[k]).filter(Boolean))].sort();
    return { sources: uniq('source'), avas: uniq('ava'), loads: uniq('load_tag') };
  }, [data]);

  // features passing the dropdown/search filters (state toggles apply on top)
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.features || []).filter(({ properties: p }) =>
      (source === ALL || p.source === source)
      && (ava === ALL || p.ava === ava)
      && (loadTag === ALL || p.load_tag === loadTag)
      && (!q || (p.name || '').toLowerCase().includes(q) || (p.org || '').toLowerCase().includes(q)));
  }, [data, source, ava, loadTag, search]);

  const counts = useMemo(() => {
    const c = Object.fromEntries(STATES.map((s) => [s.key, { n: 0, acres: 0 }]));
    filtered.forEach(({ properties: p }) => {
      c[p.status].n += 1;
      c[p.status].acres += p.acres || 0;
    });
    return c;
  }, [filtered]);
  const total = STATES.reduce((t, s) => t + counts[s.key].n, 0);

  // ── map ──────────────────────────────────────────────────────────────────
  useEffect(() => {
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: MAP_STYLE,
      center: [-123.1, 45.0],
      zoom: 8,
      attributionControl: false,
    });
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    map.on('load', () => {
      map.addSource('naming', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({
        id: 'naming-fill', type: 'fill', source: 'naming',
        paint: {
          'fill-color': ['match', ['get', 'status'], ...STATES.flatMap((s) => [s.key, s.color]), COLOR_BY_STATE.unnamed],
          'fill-opacity': 0.6,
        },
      });
      map.addLayer({
        id: 'naming-line', type: 'line', source: 'naming',
        paint: {
          'line-color': ['match', ['get', 'status'], ...STATES.flatMap((s) => [s.key, s.color]), COLOR_BY_STATE.unnamed],
          'line-width': 1,
        },
      });
      map.addLayer({
        id: 'naming-selected', type: 'line', source: 'naming',
        filter: ['==', ['id'], -1],
        paint: { 'line-color': SELECTED_LINE, 'line-width': 2.5 },
      });
      map.on('click', 'naming-fill', (e) => setSelected(e.features[0]?.properties || null));
      map.on('mouseenter', 'naming-fill', () => { map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', 'naming-fill', () => { map.getCanvas().style.cursor = ''; });
      setMapReady(true);
    });
    // keep the canvas matched to its box (window resizes, stacked layout on phones)
    const ro = new ResizeObserver(() => map.resize());
    ro.observe(containerRef.current);
    return () => { ro.disconnect(); map.remove(); };
  }, []);

  // push filtered data
  useEffect(() => {
    if (!mapReady) return;
    mapRef.current.getSource('naming').setData({ type: 'FeatureCollection', features: filtered });
  }, [mapReady, filtered]);

  // zoom to the filtered set when a dropdown filter changes (not on every keystroke)
  const filterKey = `${source}|${ava}|${loadTag}`;
  const lastFit = useRef(null);
  useEffect(() => {
    if (!mapReady || !data || lastFit.current === filterKey) return;
    lastFit.current = filterKey;
    const b = bbox(filtered);
    if (!b) return;
    const map = mapRef.current;
    const { clientWidth: w, clientHeight: h } = map.getContainer();
    const padding = Math.round(Math.min(60, w * 0.08, h * 0.08));
    map.fitBounds(b, { padding, maxZoom: 15, duration: 600 });
  }, [mapReady, data, filterKey, filtered]);

  // hide states
  useEffect(() => {
    if (!mapReady) return;
    const shown = STATES.filter((s) => !hidden[s.key]).map((s) => s.key);
    const f = ['in', ['get', 'status'], ['literal', shown]];
    mapRef.current.setFilter('naming-fill', f);
    mapRef.current.setFilter('naming-line', f);
  }, [mapReady, hidden]);

  useEffect(() => {
    if (!mapReady) return;
    mapRef.current.setFilter('naming-selected', ['==', ['id'], selected ? selected.id : -1]);
  }, [mapReady, selected]);

  // ── layout ───────────────────────────────────────────────────────────────
  return (
    <div className="naming-status" style={{ fontFamily: 'var(--font-sans)', background: parchment }}>
      {/* side panel on wide screens; map on top, panel below on narrow ones */}
      <style>{`
        .naming-status { display: flex; height: 100vh; }
        .naming-status__panel { width: 320px; flex-shrink: 0; overflow-y: auto; }
        .naming-status__map { flex: 1; position: relative; }
        @media (max-width: 720px) {
          .naming-status { flex-direction: column-reverse; height: auto; }
          .naming-status__panel { width: 100%; overflow: visible; }
          .naming-status__map { flex: none; height: 60vh; }
        }
      `}</style>
      <aside className="naming-status__panel" style={{
        padding: '24px 20px', borderRight: `1px solid ${border}`, boxSizing: 'border-box', color: ink,
      }}>
        <Link to="/admin/dashboard" style={{ color: muted, fontSize: 'var(--type-mono-size)', textDecoration: 'none' }}>
          ← Dashboard
        </Link>
        <h1 style={{ fontSize: 'var(--type-display-italic-size)', margin: '10px 0 4px' }}>Naming status</h1>
        <p style={{ color: muted, fontSize: 'var(--type-mono-size)', margin: '0 0 20px' }}>
          {data ? `${total.toLocaleString()} of ${data.features.length.toLocaleString()} vineyards` : error || 'Loading…'}
        </p>

        {/* states: click to hide/show */}
        <div style={{ display: 'grid', gap: 8, marginBottom: 22 }}>
          {STATES.map((s) => {
            const c = counts[s.key];
            const off = hidden[s.key];
            return (
              <button
                key={s.key}
                type="button"
                onClick={() => setHidden((h) => ({ ...h, [s.key]: !h[s.key] }))}
                title={off ? 'Show on map' : 'Hide from map'}
                aria-pressed={!off}
                style={{
                  display: 'flex', alignItems: 'center', gap: 10, padding: '9px 12px',
                  borderRadius: 8, border: `1px solid ${border}`, cursor: 'pointer',
                  background: off ? 'transparent' : alpha(ink, 0.04), opacity: off ? 0.45 : 1,
                  color: ink, textAlign: 'left', fontFamily: 'inherit',
                }}
              >
                <span style={{ width: 14, height: 14, borderRadius: 3, background: s.color, flexShrink: 0 }} />
                <span style={{ flex: 1, fontWeight: 600, fontSize: 'var(--type-body-size)' }}>{s.label}</span>
                <span style={{ fontSize: 'var(--type-mono-size)', color: muted, textAlign: 'right' }}>
                  {c.n.toLocaleString()}<br />{fmtAcres(c.acres)} ac
                </span>
              </button>
            );
          })}
        </div>

        <Field label="Search name or org">
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} style={inputStyle} />
        </Field>
        <Field label="Source">
          <Select value={source} onChange={setSource} options={options.sources} />
        </Field>
        <Field label="AVA">
          <Select value={ava} onChange={setAva} options={options.avas} />
        </Field>
        <Field label="Staging load">
          <Select value={loadTag} onChange={setLoadTag} options={options.loads} />
        </Field>

        {selected && (
          <div style={{ marginTop: 22, padding: 14, borderRadius: 10, border: `1px solid ${border}`, background: alpha(ink, 0.03) }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <span style={{ width: 10, height: 10, borderRadius: 2, background: COLOR_BY_STATE[selected.status] }} />
              <strong style={{ fontSize: 'var(--type-body-size)', flex: 1 }}>{selected.name || 'Not yet named'}</strong>
              <button type="button" onClick={() => setSelected(null)} aria-label="Close"
                style={{ border: 'none', background: 'none', color: muted, cursor: 'pointer', fontSize: 16 }}><Icon name="close" /></button>
            </div>
            <Row k="Org" v={selected.org || '—'} />
            <Row k="Polygons" v={selected.polygons} />
            <Row k="Acres" v={Number(selected.acres).toFixed(1)} />
            <Row k="AVA" v={selected.ava || '—'} />
            <Row k="Source" v={selected.source || '—'} />
            {selected.load_tag && <Row k="Staging load" v={selected.load_tag} />}
            <Link to={`/admin/blocks/${selected.id}`}
              style={{ display: 'inline-block', marginTop: 10, fontSize: 'var(--type-mono-size)', color: ink }}>
              Open vineyard #{selected.id} →
            </Link>
          </div>
        )}
      </aside>
      <div ref={containerRef} className="naming-status__map" />
    </div>
  );
}

const inputStyle = {
  width: '100%', padding: '8px 10px', borderRadius: 6, border: `1px solid ${border}`,
  background: parchment, color: ink, fontSize: 'var(--type-body-size)', fontFamily: 'inherit', boxSizing: 'border-box',
};

function Field({ label, children }) {
  return (
    <label style={{ display: 'block', marginBottom: 12 }}>
      <span style={{ display: 'block', fontSize: 'var(--type-ui-label-size)', color: muted, marginBottom: 4 }}>{label}</span>
      {children}
    </label>
  );
}

function Select({ value, onChange, options }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} style={inputStyle}>
      <option value={ALL}>All</option>
      {options.map((o) => <option key={o} value={o}>{o}</option>)}
    </select>
  );
}

function Row({ k, v }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 'var(--type-mono-size)', padding: '3px 0' }}>
      <span style={{ color: muted }}>{k}</span>
      <span style={{ textAlign: 'right' }}>{v}</span>
    </div>
  );
}
