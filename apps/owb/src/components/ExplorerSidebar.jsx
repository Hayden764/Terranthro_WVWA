import { Fragment, useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from 'react';
import { alpha, border, crimson, interactive, interactiveSoft, ink, muted, parchment, TOKENS, TYPE } from '@terranthro/shared/styles/tokens.js';
import { REGION_AVAS, TOPO_LAYER_TYPES } from '../config/topographyConfig';
import { EARTH_LAYER_TYPES, TERROIR_CLASS_COLORS, earthLegendGroups } from '../config/earthLayersConfig';
import AvaTerroirComposition from '@terranthro/shared/components/AvaTerroirComposition.jsx';
import AvaTerrain from '@terranthro/shared/components/AvaTerrain.jsx';
import { VINEYARD_THEMES, NO_DATA_COLOR, vineyardThemeLegend } from '../config/vineyardThemes';
import SearchBar from './SearchBar';
import { LISTING_FILTER_MODES } from './WVWAMap';
import { CLIMATE_MAP_LAYERS, VINTAGE_FIRST_YEAR, VINTAGE_LAST_YEAR, climateLegendGroups, isClimateMapLayer, isVintageLayer, CLIMATE_MAP_GROUPS } from '../config/climateMapConfig';
import LegendFilter from './LegendFilter';
import TopoRangeControl from './TopoRangeControl';
import { TOPO_CLASSES, topoLegendGroups } from '../config/topoClasses';
import TerroirDataChips from '@terranthro/shared/components/TerroirDataChips.jsx';
import SlopeRangeBar from '@terranthro/shared/components/SlopeRangeBar.jsx';
import AspectCompass, { summariseAspect } from '@terranthro/shared/components/AspectCompass.jsx';
import TerroirFactRows from './TerroirFactRows';
import { terroirFactRows } from '../lib/terroirFacts';
import ClimateVintages from './climate/ClimateVintages';
import { useVintagePlayback } from './climate/VintageYearControls';
import { apiJson } from '@terranthro/shared/lib/api.js';

const API_KEY_HEADERS = import.meta.env.VITE_INTERNAL_API_KEY
  ? { 'x-api-key': import.meta.env.VITE_INTERNAL_API_KEY }
  : {};
import { TERM_GROUPS, TERROIR_TERM_IDS, VINTAGE_TERM_IDS, AVA_TERM_IDS, CLIMATE_LAYER_TERM_IDS, TOPO_LAYER_TERM_IDS, EARTH_LAYER_TERM_IDS } from '../config/wineTerms';
import TermHelp, { TermItem } from './TermHelp';

// ── Design tokens (light‑mode, eggshell base) ────────────────────────────
const T = {
  sidebarBg:     parchment,
  headerBg:      ink,
  headerText:    parchment,
  border:        border,
  sectionLabel:  { ...TYPE.uiLabel, color: muted },
  itemText:      { fontSize: 'var(--type-mono-size)', color: ink, lineHeight: 1.45 },
  itemTextMuted: { fontSize: 'var(--type-body-size)', color: muted, lineHeight: 1.4 },
  accent:        crimson,
  hoverBg:       parchment,
  activeBg:      TOKENS.dangerDim,
  // Shared hover color for card name text (vineyard groups, AVA cards, winery cards)
  cardNameHover: interactive,
};

const UI = {
  mapped: TOKENS.vividGreen,
  refParcel: TOKENS.violet,
  parchment55: alpha(TOKENS.parchment, 0.55),
  parchment52: alpha(TOKENS.parchment, 0.52),
  parchment68: alpha(TOKENS.parchment, 0.68),
  parchment12: alpha(TOKENS.parchment, 0.12),
  parchment10: alpha(TOKENS.parchment, 0.1),
  danger20: alpha(TOKENS.danger, 0.2),
  danger13: alpha(TOKENS.danger, 0.13),
  danger08: alpha(TOKENS.danger, 0.08),
  danger15: alpha(TOKENS.danger, 0.15),
  danger75: alpha(TOKENS.danger, 0.75),
  electric08: alpha(TOKENS.electricBlue, 0.08),
  electric15: alpha(TOKENS.electricBlue, 0.15),
  electric75: alpha(TOKENS.electricBlue, 0.75),
  viewAllBtnBg: alpha(TOKENS.success, 0.1),
  viewAllBtnBorder: alpha(TOKENS.success, 0.35),
  vineyardGroupHoverBorder: alpha(TOKENS.success, 0.45),
  vineyardGroupHoverBg: alpha(TOKENS.success, 0.06),
  mobileShadow: alpha('black', 0.22),
  backBtnBg: `var(--bar-button, ${alpha(TOKENS.parchment, 0.12)})`,
  backBtnBorder: alpha(TOKENS.parchment, 0.2),
  decorativeCircle: alpha(TOKENS.parchment, 0.05),
  mappedChipBg: alpha(TOKENS.success, 0.14),
  mappedChipBorder: alpha(TOKENS.success, 0.3),
  buttonBg1: alpha(TOKENS.ink, 0.08),
  buttonBg2: alpha(TOKENS.ink, 0.06),
};

const SIDEBAR_W = '25vw';
const SIDEBAR_MIN_W = 260;
const SIDEBAR_MAX_W = 420;

// ── Mobile bottom sheet ──────────────────────────────────────────────────
// On a phone the panel is a bottom sheet, not a side drawer: a side drawer
// wide enough to read covers the map, so every selection hid the thing the
// user had just tapped. The sheet rests at `peek` (search bar + grab handle),
// rises to `half` when something is selected, and `full` is the old
// full-screen panel. The map is inset above the peek height, so it is never
// completely covered and its attribution stays visible.
export const SHEET_PEEK_PX = 86;    // handle strip + search row, measured
const SHEET_FULL_FRACTION = 0.92;
const SHEET_HALF_FRACTION = 0.55;
export const SHEET_DETENTS = ['peek', 'half', 'full'];

/** Pixel height of each detent for a given viewport height. */
function sheetHeights(viewportH) {
  return {
    peek: SHEET_PEEK_PX,
    half: Math.round(viewportH * SHEET_HALF_FRACTION),
    full: Math.round(viewportH * SHEET_FULL_FRACTION),
  };
}

/**
 * Visible viewport height in px, tracking the mobile URL bar.
 *
 * `100vh` is the *largest* the viewport ever gets, so a sheet sized in vh
 * hangs below the browser chrome and its bottom controls become unreachable.
 * visualViewport reports what is actually on screen.
 */
/**
 * How much of the page's bottom edge the on-screen keyboard covers, in px.
 * Fixed elements are laid out against the page, not the visible part, so the
 * sheet has to be lifted by this much to stay above the keyboard.
 */
function useKeyboardInset() {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return undefined;
    const read = () => {
      const hidden = Math.round(window.innerHeight - vv.height - vv.offsetTop);
      setInset(vv.scale <= 1.01 && hidden > 80 ? hidden : 0);   // smaller = browser bars
    };
    vv.addEventListener('resize', read);
    vv.addEventListener('scroll', read);
    return () => { vv.removeEventListener('resize', read); vv.removeEventListener('scroll', read); };
  }, []);
  return inset;
}

function useViewportHeight() {
  const [h, setH] = useState(() => (
    typeof window === 'undefined' ? 800 : (window.visualViewport?.height ?? window.innerHeight)
  ));
  useEffect(() => {
    const read = () => setH(window.visualViewport?.height ?? window.innerHeight);
    window.addEventListener('resize', read);
    window.visualViewport?.addEventListener('resize', read);
    return () => {
      window.removeEventListener('resize', read);
      window.visualViewport?.removeEventListener('resize', read);
    };
  }, []);
  return h;
}

// ── Helpers ───────────────────────────────────────────────────────────────
const Chevron = ({ open, size = 12 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
    style={{ transform: open ? 'rotate(0deg)' : 'rotate(-90deg)', transition: 'transform 0.18s', flexShrink: 0 }}>
    <path d="M19 9l-7 7-7-7" />
  </svg>
);

const BackBtn = ({ onClick }) => (
  <button
    onClick={onClick}
    style={{
      display: 'flex', alignItems: 'center', gap: 6,
      background: 'none', border: 'none', cursor: 'pointer',
      color: muted, fontSize: 'var(--type-body-size)', padding: '8px 16px',
      fontFamily: 'var(--font-sans)', width: '100%', textAlign: 'left',
      borderBottom: `1px solid ${border}`,
    }}
    className="tx-link"
  >
    <span style={{ fontSize: 'var(--type-body-size)', lineHeight: 1 }}>‹</span> Back
  </button>
);

function SectionHeader({ label, open, onToggle, count }) {
  return (
    <button
      onClick={onToggle}
      aria-expanded={open}
      className={`tx-row${open ? ' is-active' : ''}`}
      style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        width: '100%', padding: '10px 16px',
        background: 'none', border: 'none', borderBottom: `1px solid ${border}`,
        cursor: 'pointer', fontFamily: 'var(--font-sans)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span className="tx-title" style={T.sectionLabel}>{label}</span>
        {count != null && (
          <span style={{ fontSize: 'var(--type-ui-label-size)', background: parchment, borderRadius: 10, padding: '1px 7px', color: muted, fontWeight: 600 }}>
            {count}
          </span>
        )}
      </div>
      <Chevron open={open} />
    </button>
  );
}

// ── AVA detail view ───────────────────────────────────────────────────────
// `acres` = official TTB AVA size (total land area). "Mapped Vineyard Acres" —
// the sum of digitized block polygons inside each AVA — is NOT stored here; it's
// fetched live from GET /api/avas/acres so it stays current as blocks are edited.
const AVA_META = {
  'chehalem-mountains':  { acres: '~68,000', established: 1983, highlights: 'Diverse soils including Jory, Laurelwood forest, and Willakenzie. Three nested AVAs.' },
  'dundee-hills':        { acres: '~6,490',  established: 1983, highlights: 'Famous red Jory soil, premier Pinot Noir. Notable south/southwest exposures, 200–1,000 ft elevation.' },
  'eola-amity-hills':    { acres: '~39,000', established: 2006, highlights: 'Volcanic basalt soils mixed with marine sediments and alluvium. Afternoon winds through the Van Duzer Corridor cool the vines and keep acids firm.' },
  'laurelwood-district': { acres: '~8,400',  established: 2015, highlights: 'Nested in Chehalem Mountains. Unique Laurelwood soils — windblown Missoula Flood deposits over Columbia River Basalt.' },
  'lower-long-tom':      { acres: '~30,000', established: 2020, highlights: 'Southern Willamette Valley. Warmer climate, broader variety potential.' },
  'mcminnville':         { acres: '~40,000', established: 2005, highlights: 'Marine sediment soils. Pacific influence. Cool, fog-prone mornings.' },
  'mount-pisgah-polk-county': { acres: '~11,000', established: 2022, highlights: 'Newest AVA. Silty loam soils derived from airborne sediment. Moderate maritime influence.' },
  'ribbon-ridge':        { acres: '~1,075',  established: 2005, highlights: 'Smallest and oldest nested AVA in Chehalem Mountains. Calcareous marine soils — rare in Oregon.' },
  'tualatin-hills':      { acres: '~55,000', established: 2020, highlights: 'Northern Willamette Valley. Volcanic and alluvial soils. Protected from marine influence by the Coast Range.' },
  'van-duzer-corridor':  { acres: '~60,000', established: 2019, highlights: 'A Pacific Ocean wind corridor that channels afternoon cooling into the Willamette Valley.' },
  'yamhill-carlton':     { acres: '~60,000', established: 2005, highlights: 'Ancient marine sediment soils. Warm days, cool nights. Exceptional Pinot Noir structure.' },
};

// Formatters for the live mapped-acres figures from GET /api/avas/acres.
// Established year and acreage come from the database (TTB records, via the
// generated AVA list); AVA_META only contributes the hand-written highlights.
// Acreage is the AVA's Oregon portion; for the AVAs that cross a state line,
// `outOfState` names the other states and `totalAcres` is the whole AVA.
const STATE_NAMES = { ID: 'Idaho', WA: 'Washington', CA: 'California', NV: 'Nevada' };
const avaMeta = (ava) => {
  const outOfState = (ava.states || []).filter((s) => s !== 'OR').map((s) => STATE_NAMES[s] || s);
  return {
    ...AVA_META[ava.slug],
    acres: ava.acres ? `~${ava.acres.toLocaleString()}` : undefined,
    established: ava.established ?? undefined,
    outOfState,
    totalAcres: outOfState.length && ava.totalAcres ? `~${ava.totalAcres.toLocaleString()}` : undefined,
  };
};

const fmtAcres = (n) => (Number.isFinite(n) ? Math.round(n).toLocaleString() : null);          // 2887.07 → "2,887"
const fmtAcresApprox = (n) => (Number.isFinite(n) ? `${(Math.floor(n / 100) * 100).toLocaleString()}+` : null); // 16622 → "16,600+"

// Section → map layer for the AVA snapshot's "Show on map" toggles
const AVA_SECTION_LAYERS = { soils: 'soils', bedrock: 'geology', elevation: 'elevation', slope: 'slope', aspect: 'aspect' };

// Small toggle beside an AVA snapshot section: shows that data as the map
// layer, or hides it again when it is already showing.
function MapLayerToggle({ layerId, activeLayer, onLayerChange }) {
  if (!layerId || !onLayerChange) return null;
  const on = activeLayer === layerId;
  return (
    <button
      type="button"
      onClick={() => onLayerChange(on ? null : layerId)}
      aria-pressed={on}
      title={on ? 'Hide this layer on the map' : 'Show this data as a map layer'}
      className={`tx-box tx-link${on ? ' is-active' : ''}`}
      style={{
        flexShrink: 0, fontSize: 'var(--type-ui-label-size)', fontFamily: 'var(--font-sans)',
        padding: '3px 8px', borderRadius: 6, cursor: 'pointer',
        border: `1px solid ${on ? interactive : border}`,
        background: on ? interactiveSoft : 'transparent',
        color: on ? interactive : ink,
        textTransform: 'none', letterSpacing: 0,
      }}
    >
      {on ? 'On map · hide' : 'Show on map'}
    </button>
  );
}

function AvaDetailView({ ava, onBack, listings, insideIds, vineyardRecidSet, mappedAcres, climateYear, onClimateYearChange, vintageMapActive, onShowVintageMap, onListingClick, onListingHover, activeLayer, onLayerChange }) {
  const mapToggle = (key) => (
    <MapLayerToggle layerId={AVA_SECTION_LAYERS[key]} activeLayer={activeLayer} onLayerChange={onLayerChange} />
  );
  const meta = avaMeta(ava);
  const inside = insideIds
    ? listings.filter(l => l.category === 'winery' && insideIds.includes(l.id))
    : listings.filter(l => l.category === 'winery');
  const withPolygons = inside.filter(l => vineyardRecidSet.has(l.id));

  return (
    <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', paddingBottom: 16 }}>
      {onBack && <BackBtn onClick={onBack} />}

      <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 14 }}>

        <div>
          <TermHelp label="AVA Snapshot" ids={AVA_TERM_IDS} style={{ marginBottom: 8 }} />
          <TerroirDataChips chips={[
            { label: 'Established', value: meta.established ? String(meta.established) : '—', tone: 'amber', glow: false },
            { label: meta.outOfState.length ? 'Acres in Oregon' : 'Acres', value: meta.acres || '—', tone: 'parchment', glow: false },
            { label: 'Mapped Vineyard Acres', value: fmtAcres(mappedAcres) || '—', tone: 'parchment', glow: false },
            { label: 'Wineries', value: String(inside.length), tone: 'green', glow: true },
            { label: 'Mapped', value: String(withPolygons.length), tone: 'blue', glow: true },
          ]} />
          {meta.outOfState.length > 0 && (
            <p style={{ fontSize: 'var(--type-ui-label-size)', color: muted, lineHeight: 1.5, margin: '8px 0 0' }}>
              This AVA continues into {meta.outOfState.join(' and ')}{meta.totalAcres ? ` (${meta.totalAcres} ac in all)` : ''}.
              The atlas covers the Oregon side only — every figure here is for that part.
            </p>
          )}
        </div>

        {/* Highlights */}
        {meta.highlights && (
          <div>
            <div style={{ ...T.sectionLabel, marginBottom: 6 }}>About</div>
            <p style={{ fontSize: 'var(--type-mono-size)', color: ink, lineHeight: 1.65, margin: 0 }}>{meta.highlights}</p>
          </div>
        )}

        {/* Soil + bedrock make-up (ava_terroir_composition) */}
        <AvaTerroirComposition slug={ava.slug} colors={TERROIR_CLASS_COLORS}
          fallbackColor={NO_DATA_COLOR} labelStyle={T.sectionLabel} renderAction={mapToggle} />

        {/* Elevation / slope / aspect make-up (ava_terrain_distribution) */}
        <AvaTerrain slug={ava.slug} classes={TOPO_CLASSES} labelStyle={T.sectionLabel} renderAction={mapToggle} />

        {/* Vintage climate (PRISM monthly, 1991 onward) */}
        <div>
          <TermHelp label="Vintage Climate" ids={VINTAGE_TERM_IDS} style={{ marginBottom: 8 }} />
          <ClimateVintages
            type="ava"
            entityKey={ava.slug}
            year={climateYear}
            onYearChange={onClimateYearChange}
            mapActive={vintageMapActive}
            onShowOnMap={onShowVintageMap}
          />
        </div>

        {/* Winery list inside AVA */}
        {inside.length > 0 && (
          <div>
            <div style={{ ...T.sectionLabel, marginBottom: 8 }}>Wineries in this AVA</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {inside.map(l => {
                const vineyardCount = vineyardRecidSet.get(l.id) ?? 0;
                const vineyardLabel = vineyardCount === 0 ? 'No vineyard map'
                  : vineyardCount === 1 ? 'Vineyard mapped'
                  : `${vineyardCount} vineyards mapped`;
                return (
                  <div
                    key={l.id}
                    onClick={() => onListingClick(l)}
                    className="tx-box"
                    style={{
                      border: `1px solid ${border}`,
                      borderRadius: 10, background: parchment,
                      cursor: 'pointer', overflow: 'hidden',
                      transition: 'border-color 0.15s',
                    }}
                    onMouseEnter={() => onListingHover?.(l)}
                    onMouseLeave={() => onListingHover?.(null)}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '9px 12px 8px' }}>
                      <div style={{ flex: 1, minWidth: 0, paddingRight: 8 }}>
                        <div className="winery-card-name tx-title" style={{ fontSize: 'var(--type-mono-size)', fontWeight: 600, color: ink, transition: 'color 0.15s', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {l.title}
                        </div>
                        <div style={{ fontSize: 'var(--type-ui-label-size)', color: muted, marginTop: 2 }}>
                          {vineyardLabel}
                        </div>
                      </div>
                      <span style={{
                        width: 7, height: 7, borderRadius: '50%', flexShrink: 0,
                        background: vineyardCount > 0 ? UI.mapped : muted,
                      }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Winery detail view ────────────────────────────────────────────────────
// Map AVA slug → display name for section headers
const AVA_DISPLAY_NAMES = {
  'chehalem-mountains':       'Chehalem Mountains',
  'dundee-hills':             'Dundee Hills',
  'eola-amity-hills':         'Eola-Amity Hills',
  'laurelwood-district':      'Laurelwood District',
  'lower-long-tom':           'Lower Long Tom',
  'mcminnville':              'McMinnville',
  'mount-pisgah-polk-county': 'Mt. Pisgah–Polk County',
  'ribbon-ridge':             'Ribbon Ridge',
  'tualatin-hills':           'Tualatin Hills',
  'van-duzer-corridor':       'Van Duzer Corridor',
  'willamette-valley':        'Willamette Valley',
  'yamhill-carlton':          'Yamhill-Carlton',
};

// Sort key for AVAs (roughly south→north for geographic flow)
const AVA_SORT_ORDER = [
  'lower-long-tom','mount-pisgah-polk-county','van-duzer-corridor','eola-amity-hills',
  'mcminnville','yamhill-carlton','dundee-hills','ribbon-ridge','chehalem-mountains',
  'laurelwood-district','tualatin-hills','willamette-valley',
];

function primaryAva(avas) {
  if (!avas || avas.size === 0) return null;
  const arr = Array.from(avas);
  const sorted = arr.slice().sort((a, b) => {
    const ia = AVA_SORT_ORDER.indexOf(a.toLowerCase().replace(/,?\s*oregon$/, '').replace(/[^a-z0-9]+/g, '-'));
    const ib = AVA_SORT_ORDER.indexOf(b.toLowerCase().replace(/,?\s*oregon$/, '').replace(/[^a-z0-9]+/g, '-'));
    return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
  });
  return sorted[0];
}

function avaDisplayLabel(ava) {
  if (!ava) return null;
  const slug = ava.toLowerCase().replace(/,?\s*oregon$/, '').replace(/[^a-z0-9]+/g, '-');
  return AVA_DISPLAY_NAMES[slug] || ava;
}

function degToCardinal(deg) {
  if (deg == null) return null;
  const dirs = ['N','NE','E','SE','S','SW','W','NW'];
  return dirs[Math.round(deg / 45) % 8];
}

// Vineyards describe elevation as a range, never an average: "334–378 ft".
function fmtElevRange(min, max) {
  if (min == null || max == null) return null;
  const lo = Math.round(Number(min)), hi = Math.round(Number(max));
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
  return lo === hi ? `${lo.toLocaleString()} ft` : `${lo.toLocaleString()}–${hi.toLocaleString()} ft`;
}

function WineryDetailView({ listing, selectedVineyards, parcelTopoStats, focusedVineyard, onBack, onVineyardHover, onVineyardSelect, onViewAllVineyards, onParcelClick, activeLayer, onLayerChange }) {
  const [expandedGroupKey, setExpandedGroupKey] = useState(null);
  const [hoveredGroup, setHoveredGroup] = useState(null);
  const [sourcedFrom, setSourcedFrom] = useState([]);

  // Fetch buyer relationships (blocks at other vineyards that this winery
  // sources fruit from) when the listing changes.
  useEffect(() => {
    let cancelled = false;
    setSourcedFrom([]);
    if (!listing?.id || listing.vineyardOnly) return;
    // listing.id is the organization id (statewide map) — growers have no recid.
    apiJson(`/api/wineries/organizations/${listing.id}`, { headers: API_KEY_HEADERS })
      .then(data => { if (!cancelled && Array.isArray(data?.sourced_from)) setSourcedFrom(data.sourced_from); })
      .catch(() => { /* ignore */ });
    return () => { cancelled = true; };
  }, [listing?.id]);

  // Group vineyard features by name
  const vineyardGroups = Object.values(
    (selectedVineyards || []).reduce((acc, feature, index) => {
      const p = feature.properties || {};
      const rawName = (p.vineyard_name || p.Vineyard_Name || p.A1_VineyardName || '').trim();
      const key = rawName ? `name:${rawName.toLowerCase()}` : `block:${index}`;
      if (!acc[key]) {
        acc[key] = { key, name: rawName || `Vineyard ${index + 1}`, features: [], acresTotal: 0, acresCount: 0, polygonCount: 0, avas: new Set() };
      }
      const g = acc[key];
      g.features.push(feature);
      // Polygons = shapes we mapped from imagery (not the grower's own blocks)
      g.polygonCount += Number(p.polygon_count) || 0;
      const acresRaw = p.acres ?? p.Acres ?? p.VA0_TotalVineAcres;
      const acresVal = Number(acresRaw);
      if (Number.isFinite(acresVal) && acresVal > 0) { g.acresTotal += acresVal; g.acresCount += 1; }
      const ava = p.nested_nested_ava || p.nested_ava || p.Nested_Nested_AVA || p.Nested_AVA || p.C3_NestNestAVA || p.C2_NestAVA || p.C1_AVA || p.ava_name || null;
      if (ava) g.avas.add(ava);
      return acc;
    }, {})
  ).sort((a, b) => {
    // Sort by primary AVA first, then alphabetically within AVA
    const aSlug = (primaryAva(a.avas) || '').toLowerCase().replace(/,?\s*oregon$/, '').replace(/[^a-z0-9]+/g, '-');
    const bSlug = (primaryAva(b.avas) || '').toLowerCase().replace(/,?\s*oregon$/, '').replace(/[^a-z0-9]+/g, '-');
    const ai = AVA_SORT_ORDER.indexOf(aSlug), bi = AVA_SORT_ORDER.indexOf(bSlug);
    const avaOrder = (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
    return avaOrder !== 0 ? avaOrder : a.name.localeCompare(b.name);
  });

  // A map click names the vineyard it landed on: open that one straight away
  // instead of making the user find it in the list.
  //
  // One effect, not two: the panel receives the new listing one render after
  // the click (the sidebar sets detailWinery from an effect), so a separate
  // "collapse on winery change" effect would fire second and close the very
  // vineyard the click just opened. Re-deriving on either change, and only
  // keeping a name this winery actually has, collapses stale selections too.
  // `at` is the click timestamp, so re-clicking the same vineyard re-opens it.
  useEffect(() => {
    const name = (focusedVineyard?.name || '').trim().toLowerCase();
    const key = name ? `name:${name}` : null;
    setExpandedGroupKey(key && vineyardGroups.some(g => g.key === key) ? key : null);
    // vineyardGroups.length is a dep because selectedVineyards reaches this
    // panel a render AFTER the listing does (map → page → sidebar). Without it
    // the effect ran once against an empty group list, found no match, and the
    // tapped vineyard silently stayed collapsed.
  }, [listing?.id, focusedVineyard?.name, focusedVineyard?.at, vineyardGroups.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // The open card is the selected vineyard: the map keeps it outlined in blue
  // until the card closes or this winery page goes away.
  useEffect(() => {
    const open = vineyardGroups.find(g => g.key === expandedGroupKey);
    onVineyardSelect?.(open ? open.features : null);
  }, [expandedGroupKey, listing?.id, vineyardGroups.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onVineyardSelect?.(null), []); // eslint-disable-line react-hooks/exhaustive-deps

  const totalAcres = vineyardGroups.reduce((sum, g) => sum + g.acresTotal, 0);
  const headerAvas = new Set();
  vineyardGroups.forEach(g => { const a = primaryAva(g.avas); if (a) headerAvas.add(avaDisplayLabel(a)); });
  const headerSub = [
    // A vineyard opened on its own (no linked winery) names its owner instead
    listing.vineyardOnly ? (listing.owner && listing.owner.toLowerCase() !== listing.title.toLowerCase()
      ? `Owner: ${listing.owner}` : 'Independent vineyard') : null,
    !listing.vineyardOnly && vineyardGroups.length
      ? `${vineyardGroups.length} vineyard${vineyardGroups.length !== 1 ? 's' : ''}`
      : null,
    totalAcres > 0 ? `${Math.round(totalAcres).toLocaleString()} ac` : null,
    headerAvas.size === 1 ? [...headerAvas][0] : headerAvas.size > 1 ? `${headerAvas.size} AVAs` : null,
  ].filter(Boolean).join(' · ');

  return (
    <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', paddingBottom: 16 }}>
      {onBack && <BackBtn onClick={onBack} />}

      {/* Winery identity — pinned to the top of the panel so the name is always
          on screen, however far down the vineyard list the user scrolls. */}
      <div className="map-glass" style={{
        position: 'sticky', top: 0, zIndex: 3,
        background: 'var(--sticky-surface, var(--color-parchment))', borderBottom: `1px solid ${border}`,
        padding: '12px 16px 10px', flexShrink: 0,
      }}>
        <div style={{ fontSize: 'var(--type-display-italic-size)', fontWeight: 700, color: ink, lineHeight: 1.2 }}>
          {listing.title}
        </div>
        {headerSub && (
          <div style={{ fontSize: 'var(--type-ui-label-size)', color: muted, marginTop: 3 }}>
            {headerSub}
          </div>
        )}
      </div>

      <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 14 }}>

        {/* Vineyards */}
        {vineyardGroups.length > 0 && (
          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
              <span style={T.sectionLabel}>🍇 {listing.vineyardOnly ? 'Vineyard' : 'Estate Vineyard'}{vineyardGroups.length !== 1 ? 's' : ''}</span>
              {vineyardGroups.length > 1 && (
                <button
                  onClick={() => onViewAllVineyards?.(selectedVineyards)}
                  className="tx-box tx-link"
                  style={{
                    background: UI.viewAllBtnBg, border: `1px solid ${UI.viewAllBtnBorder}`,
                    borderRadius: 6, color: UI.mapped, fontSize: 'var(--type-ui-label-size)', fontWeight: 700,
                    padding: '3px 8px', cursor: 'pointer', fontFamily: 'var(--font-sans)',
                  }}
                >
                  ⌖ View all {vineyardGroups.length}
                </button>
              )}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
              {(() => {
                const rendered = [];
                let lastAvaLabel = null;

                vineyardGroups.forEach((group, i) => {
                  const acres = group.acresCount > 0 ? group.acresTotal.toFixed(1) : null;
                  const pAva = primaryAva(group.avas);
                  const avaLabel = pAva ? avaDisplayLabel(pAva) : (group.avas.size > 1 ? 'Multiple AVAs' : null);
                  const isExpanded = expandedGroupKey === group.key;
                  const isHovered = hoveredGroup === i;

                  // Compute topo stats
                  const groupTopoStats = (() => {
                    const rows = group.features.map(f => parcelTopoStats?.[f.properties?.id]).filter(Boolean);
                    if (!rows.length) return null;
                    const vals = k => rows.map(r => r[k]).filter(x => x != null);
                    const avg = k => { const v = vals(k); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
                    const mn  = k => { const v = vals(k); return v.length ? Math.min(...v) : null; };
                    const mx  = k => { const v = vals(k); return v.length ? Math.max(...v) : null; };
                    const aspectMeanDeg = avg('aspect_mean_deg');
                    const aspectDomDeg  = avg('aspect_dominant_deg');
                    // Soil, AVA rank and vintage climate come from the largest parcel (most LiDAR pixels)
                    const largestId = group.features.map(f => f.properties?.id).filter(id => parcelTopoStats?.[id])
                      .reduce((a, b) => ((parcelTopoStats[b].pixel_count ?? 0) > (parcelTopoStats[a].pixel_count ?? 0) ? b : a));
                    const largest = parcelTopoStats[largestId];
                    return {
                      largestId,
                      terroir:        largest.terroir ?? null,
                      rank:           largest.rank ?? null,
                      parcelCount:    rows.length,
                      elev_min:       mn('elevation_min_ft'),
                      elev_max:       mx('elevation_max_ft'),
                      slope_mean:     avg('slope_mean_deg'),
                      slope_p10:      mn('slope_p10_deg'),
                      slope_p90:      mx('slope_p90_deg'),
                      slope_max:      mx('slope_max_deg'),
                      // each mapped polygon's facing + acres, for the aspect compass
                      polygons:       rows.flatMap(r => (Array.isArray(r.polygons) ? r.polygons : [])),
                      aspect_card:    degToCardinal(aspectMeanDeg),
                      aspect_dom_deg: aspectDomDeg,
                      aspect_mean_deg: aspectMeanDeg,
                    };
                  })();

                  // The Polygons box opens the polygon (and grower block) list
                  const parcelIds = group.features.map(f => f.properties?.id).filter(Boolean);
                  const openPolygons = onParcelClick && parcelIds.length ? (e) => {
                    e.stopPropagation();
                    onParcelClick({
                      ids: parcelIds,
                      parcel_label: group.name,
                      vineyard_name: group.features[0]?.properties?.vineyard_name || group.name,
                      acres: group.acresCount > 0 ? group.acresTotal : null,
                    });
                    onVineyardHover?.(null);
                  } : null;

                  // Elevation / Aspect / Slope tiles switch that terrain layer on (or
                  // off again). It replaces any other background layer, and the map
                  // greys out everything outside the open vineyard while it is on.
                  const terrainToggle = (layer, label) => (onLayerChange ? {
                    onClick: (e) => { e.stopPropagation(); onLayerChange(activeLayer === layer ? null : layer); },
                    active: activeLayer === layer,
                    title: activeLayer === layer ? `Hide ${label} on the map` : `Show ${label} on the map`,
                  } : {});

                  const terroirChips = [
                    // Top-left: Polygons (clickable: opens the list)
                    {
                      label: 'Polygons',
                      value: group.polygonCount > 0 ? String(group.polygonCount) : '—',
                      subValue: openPolygons ? 'view list' : null,
                      onClick: openPolygons,
                      title: openPolygons ? 'Show each polygon' : undefined,
                      tone: 'amber',
                      glow: false,
                    },
                    // Top-right: Elevation
                    {
                      label: 'Elevation',
                      value: fmtElevRange(groupTopoStats?.elev_min, groupTopoStats?.elev_max) || '—',
                      subValue: groupTopoStats?.elev_min != null ? 'lowest to highest point' : null,
                      ...terrainToggle('elevation', 'elevation'),
                      tone: 'parchment',
                      glow: false,
                    },
                    // Bottom-left: Aspect
                    // Which way the polygons face: the tightest compass range that
                    // holds them all, the main direction(s), and a dot per polygon.
                    ...(() => {
                      const facing = summariseAspect(groupTopoStats?.polygons);
                      return [{
                        label: 'Aspect',
                        value: facing?.range || groupTopoStats?.aspect_card || '—',
                        subValue: !facing ? null
                          : facing.points > 1 ? `mostly ${facing.mostly.join(', ')}`
                          : facing.count > 1 ? `all ${facing.count} polygons`
                          : 'one polygon',
                        ...terrainToggle('aspect', 'aspect'),
                        aside: groupTopoStats ? (
                          <AspectCompass
                            polygons={groupTopoStats.polygons}
                            fallbackDeg={groupTopoStats.aspect_dom_deg}
                            size={52}
                          />
                        ) : null,
                        tone: 'blue',
                        glow: true,
                      }];
                    })(),
                    // Bottom-right: Slope
                    {
                      label: 'Slope',
                      // Middle 80% of the vineyard (10th–90th percentile), not an average
                      value: (() => {
                        const p10 = groupTopoStats?.slope_p10, p90 = groupTopoStats?.slope_p90;
                        if (p10 == null || p90 == null) return '—';
                        const lo = Math.round(p10), hi = Math.round(p90);
                        return lo === hi ? `${p10.toFixed(1)}–${p90.toFixed(1)}°` : `${lo}–${hi}°`;
                      })(),
                      visual: groupTopoStats?.slope_p10 != null ? (
                        <SlopeRangeBar
                          p10={groupTopoStats.slope_p10}
                          p90={groupTopoStats.slope_p90}
                          mean={groupTopoStats.slope_mean}
                          max={groupTopoStats.slope_max}
                        />
                      ) : null,
                      subValue: groupTopoStats?.slope_max != null ? `steepest ${Math.round(groupTopoStats.slope_max)}°` : null,
                      ...terrainToggle('slope', 'slope'),
                      tone: 'green',
                      glow: true,
                    },
                  ];

                  // AVA section divider
                  if (avaLabel !== lastAvaLabel) {
                    lastAvaLabel = avaLabel;
                    rendered.push(
                      <div key={`ava-divider-${avaLabel || i}`} style={{
                        ...TYPE.uiLabel, color: muted,
                        padding: i === 0 ? '0 2px 6px' : '12px 2px 6px',
                        borderTop: i === 0 ? 'none' : `1px solid ${border}`,
                        marginTop: i === 0 ? 0 : 6,
                      }}>
                        {avaLabel || 'Unmapped AVA'}
                      </div>
                    );
                  }

                  rendered.push(
                    <div
                      key={group.key}
                      className={`tx-box${isExpanded ? ' is-active' : ''}`}
                      style={{
                        border: `1px solid ${border}`,
                        borderRadius: 10, background: parchment,
                        overflow: 'hidden', marginBottom: 6, cursor: 'default',
                      }}
                      onMouseEnter={() => { setHoveredGroup(i); onVineyardHover?.(group.features); }}
                      onMouseLeave={() => { setHoveredGroup(null); onVineyardHover?.(null); }}
                    >
                      {/* Collapsed header — the only toggle, so clicks inside the
                          expanded body (vintage stripes, links) don't collapse the card */}
                      <div
                        role="button"
                        tabIndex={0}
                        aria-expanded={isExpanded}
                        className="tx-row"
                        // Only opening a card moves the camera; closing it leaves the map where it is
                        onClick={() => { setExpandedGroupKey(isExpanded ? null : group.key); if (!isExpanded) onViewAllVineyards?.(group.features); }}
                        onKeyDown={(e) => {
                          if (e.key !== 'Enter' && e.key !== ' ') return;
                          e.preventDefault();
                          setExpandedGroupKey(isExpanded ? null : group.key);
                          if (!isExpanded) onViewAllVineyards?.(group.features);
                        }}
                        style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '9px 12px 8px', cursor: 'pointer' }}
                      >
                        <div style={{ flex: 1, paddingRight: 8, minWidth: 0 }}>
                          <div className="tx-title" style={{ fontSize: 'var(--type-mono-size)', fontWeight: 600, color: isHovered ? T.cardNameHover : ink, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {group.name}
                          </div>
                          {acres && (
                            <div style={{ fontSize: 'var(--type-ui-label-size)', color: muted, marginTop: 2 }}>
                              {acres} ac
                              {group.polygonCount > 0 && ` · ${group.polygonCount} polygon${group.polygonCount !== 1 ? 's' : ''}`}
                            </div>
                          )}
                        </div>
                        <span style={{ fontSize: 'var(--type-ui-label-size)', color: muted, flexShrink: 0 }}>{isExpanded ? '▾' : '▸'}</span>
                      </div>

                      {/* Expanded content */}
                      {isExpanded && (
                        <div style={{ padding: '0 12px 12px', borderTop: `1px solid ${border}` }}>
                          {/* Terroir: tiles for the numbers, rows for the facts */}
                          <div style={{ paddingTop: 10 }}>
                            <TermHelp label="Terroir Snapshot" ids={TERROIR_TERM_IDS} style={{ marginBottom: 8 }} />
                            <TerroirDataChips chips={terroirChips} columns={2} />
                          </div>

                          {groupTopoStats?.largestId != null && (
                            <div style={{ paddingTop: 10 }}>
                              <TermHelp label="Vintage Climate" ids={VINTAGE_TERM_IDS} style={{ marginBottom: 8 }} />
                              <ClimateVintages type="vineyard" entityKey={groupTopoStats.largestId} compact />
                            </div>
                          )}

                          {/* Soil, bedrock and how the site ranks in its AVA */}
                          <div style={{ paddingTop: 10 }}>
                            <TerroirFactRows rows={terroirFactRows(groupTopoStats)} />
                            {groupTopoStats?.parcelCount > 1 && (
                              <div style={{ fontSize: 'var(--type-ui-label-size)', color: muted, marginTop: 6 }}>
                                Soil, ranking and climate for the largest of {groupTopoStats.parcelCount} parcels
                              </div>
                            )}
                          </div>

                        </div>
                      )}
                    </div>
                  );
                });

                return rendered;
              })()}
            </div>
          </div>
        )}

        {(!selectedVineyards || selectedVineyards.length === 0) && (
          <div style={{ textAlign: 'center', padding: '16px 0', color: muted, fontSize: 'var(--type-mono-size)' }}>
            No mapped vineyard parcels
          </div>
        )}

        {sourcedFrom.length > 0 && (
          <div style={{ marginTop: 8 }}>
            <div style={{ marginBottom: 8 }}>
              <span style={T.sectionLabel}>🍷 Sourced From</span>
            </div>
            {(() => {
              // Group by source winery
              const bySource = sourcedFrom.reduce((acc, b) => {
                const key = `${b.source_winery_id || 'x'}|${b.source_winery_name}`;
                if (!acc[key]) acc[key] = { name: b.source_winery_name, recid: b.source_winery_recid, blocks: [] };
                acc[key].blocks.push(b);
                return acc;
              }, {});
              return Object.values(bySource).map((src) => (
                <div key={src.name} style={{
                  padding: '8px 10px',
                  borderRadius: 6,
                  border: `1px solid ${border}`,
                  marginBottom: 6,
                  background: parchment,
                }}>
                  <div style={{ fontWeight: 600, fontSize: 'var(--type-mono-size)', color: ink }}>
                    {src.name}
                  </div>
                  <div style={{ fontSize: 'var(--type-ui-label-size)', color: muted, marginTop: 2 }}>
                    {src.blocks.length} block{src.blocks.length !== 1 ? 's' : ''}:
                    {' '}
                    {src.blocks.map(b => `${b.parcel_label || b.vineyard_name} · ${b.block_name}`).join(' • ')}
                  </div>
                </div>
              ));
            })()}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Data layers section ───────────────────────────────────────────────────
// ── AvaListView ───────────────────────────────────────────────────────────
// Every Oregon AVA, grouped under its top-level AVA (Willamette Valley first —
// it is mapped in the most detail) and indented by nesting depth. Scrolls;
// rows keep their natural height however many AVAs there are.
const AVA_GROUP_FIRST = 'willamette-valley';

function avaGroups() {
  const bySlug = new Map(REGION_AVAS.map(a => [a.slug, a]));
  const depthOf = (a) => {
    let d = 0, p = a.parentAva;
    while (p && bySlug.has(p) && d < 6) { d++; p = bySlug.get(p).parentAva; }
    return d;
  };
  const groups = [];
  for (const ava of REGION_AVAS) {          // tree order: parent then its subs
    const depth = depthOf(ava);
    if (depth === 0) groups.push({ top: ava, subs: [] });
    else if (groups.length) groups[groups.length - 1].subs.push({ ava, depth });
  }
  return groups.sort((a, b) =>
    (a.top.slug === AVA_GROUP_FIRST ? -1 : 0) - (b.top.slug === AVA_GROUP_FIRST ? -1 : 0));
}

function AvaListView({ selectedAva, onAvaClick, onAvaHover }) {
  const groups = useMemo(avaGroups, []);

  const row = (ava, { depth = 0, top = false, count = 0 } = {}) => {
    const isSelected = selectedAva === ava.slug;
    const meta = avaMeta(ava);
    const subtitle = [
      meta.established ? `Est. ${meta.established}` : null,
      meta.acres ? `${meta.acres} ac${meta.outOfState.length ? ' in OR' : ''}` : null,
      top && count ? `${count} nested AVA${count !== 1 ? 's' : ''}` : null,
    ].filter(Boolean).join(' · ') || 'AVA';
    return (
      <div
        key={ava.slug}
        role="button"
        tabIndex={0}
        onClick={() => onAvaClick(ava)}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onAvaClick(ava); } }}
        onMouseEnter={() => onAvaHover(ava.slug)}
        onMouseLeave={() => onAvaHover(null)}
        className={`ava-card tx-box${isSelected ? ' is-active' : ''}`}
        style={{
          flexShrink: 0,
          marginLeft: depth * 14,
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
          padding: top ? '9px 12px' : '7px 12px',
          border: `1px solid ${border}`,
          borderRadius: 10,
          background: isSelected ? interactiveSoft : parchment,
          cursor: 'pointer',
        }}
      >
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="ava-card-name tx-title" style={{
            fontSize: top ? 'var(--type-body-size)' : 'var(--type-mono-size)',
            fontWeight: top ? 700 : 600, color: ink,
            whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
          }}>
            {ava.name}
          </div>
          <div style={{ fontSize: 'var(--type-ui-label-size)', color: muted, marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {subtitle}
          </div>
        </div>
        <span style={{ fontSize: 'var(--type-ui-label-size)', color: muted, flexShrink: 0 }}>›</span>
      </div>
    );
  };

  return (
    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '10px 12px 16px', display: 'flex', flexDirection: 'column', gap: 14 }}>
      {groups.map(({ top, subs }) => (
        <div key={top.slug} style={{ display: 'flex', flexDirection: 'column', gap: 5, flexShrink: 0 }}>
          {row(top, { top: true, count: subs.length })}
          {subs.length > 0 && (
            // guide line ties the nested AVAs to their parent
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginLeft: 8, paddingLeft: 6, borderLeft: `1px solid ${border}` }}>
              {subs.map(({ ava, depth }) => row(ava, { depth: depth - 1 }))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}


// ── ParcelBlockView ───────────────────────────────────────────────────────
/**
 * Full-panel view of a vineyard's polygons — the planted areas we mapped
 * from imagery — and, only where a grower has supplied them, their own
 * blocks (variety, clone, rootstock…). Both live in vineyard_blocks today:
 * rows with a shape are polygons; rows carrying grower facts are blocks.
 * Reached by clicking the Polygons box on an expanded vineyard card.
 */
function ParcelBlockView({ parcel, onBack, onVineyardHover, onViewAllVineyards }) {
  const [rows, setRows]   = useState(null); // null = loading
  const [error, setError] = useState(null);
  const [sort, setSort]   = useState({ key: 'block_name', dir: 1 });
  const [hoveredRow, setHoveredRow] = useState(null);

  useEffect(() => {
    const ids = parcel?.ids?.length ? parcel.ids : (parcel?.id ? [parcel.id] : []);
    if (!ids.length) return;
    let cancelled = false;
    setRows(null);
    setError(null);
    Promise.all(
      ids.map(id =>
        // apiJson targets the API server in production; a bare '/api/...'
        // fetch would hit this site and get its HTML page back
        apiJson(`/api/vineyards/parcels/${id}/blocks`)
          .then(data => Array.isArray(data?.blocks) ? data.blocks : (Array.isArray(data) ? data : []))
      )
    )
      .then(results => { if (!cancelled) setRows(results.flat()); })
      .catch(e => { if (!cancelled) setError(`Could not load polygons (${e.message || e})`); });
    return () => { cancelled = true; };
  }, [parcel?.ids?.join(','), parcel?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onVineyardHover?.(null), []); // eslint-disable-line react-hooks/exhaustive-deps

  // Largest first, numbered in that order (our polygons have no names)
  const polygons = (rows || [])
    .filter(r => r.geometry)
    .sort((a, b) => (Number(b.acres) || 0) - (Number(a.acres) || 0))
    .map((r, i) => ({ ...r, label: `Polygon ${i + 1}`, feature: { type: 'Feature', geometry: r.geometry, properties: { id: r.id, polygon_hover: true } } }));
  const hasGrowerFacts = r => r.variety || r.clone || r.rootstock || r.year_planted || r.vines
    || (Array.isArray(r.buyers) && r.buyers.length > 0);
  const growerBlocks = (rows || []).filter(r => !r.geometry || hasGrowerFacts(r));

  function toggleSort(key) {
    setSort(s => s.key === key ? { key, dir: s.dir * -1 } : { key, dir: 1 });
  }
  const sortedBlocks = [...growerBlocks].sort((a, b) => {
    const av = a[sort.key] ?? '';
    const bv = b[sort.key] ?? '';
    if (av === '' && bv !== '') return 1;
    if (bv === '' && av !== '') return -1;
    return typeof av === 'number'
      ? (av - bv) * sort.dir
      : String(av).localeCompare(String(bv), undefined, { numeric: true }) * sort.dir;
  });

  const polygonAcres = polygons.reduce((s, p) => s + (Number(p.acres) || 0), 0);

  const COL_DEFS = [
    { key: 'block_name',    label: 'Block',       width: 110, bold: true },
    { key: 'variety',       label: 'Variety',     width: 120 },
    { key: 'clone',         label: 'Clone',       width: 70  },
    { key: 'rootstock',     label: 'Rootstock',   width: 80  },
    { key: 'year_planted',  label: 'Yr',          width: 44  },
    { key: 'acres',         label: 'Acres',       width: 54, num: true, fmt: v => v != null ? Number(v).toFixed(2) : '—' },
  ];

  const thStyle = (key) => ({
    padding: '6px 8px',
    textAlign: 'left',
    fontSize: 'var(--type-ui-label-size)',
    fontWeight: 700,
    color: sort.key === key ? ink : muted,
    background: 'var(--solid-surface, color-mix(in srgb, var(--color-ink) 3%, transparent))',
    borderBottom: `1px solid ${border}`,
    cursor: 'pointer',
    userSelect: 'none',
    position: 'sticky',
    top: 0,
    whiteSpace: 'nowrap',
  });
  const tdStyle = (bold) => ({
    padding: '6px 8px',
    fontSize: 'var(--type-mono-size)',
    color: bold ? ink : muted,
    fontWeight: bold ? 600 : 400,
    borderBottom: `1px solid ${alpha(border, 0.5)}`,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    maxWidth: 140,
  });
  const note = { padding: '24px 16px', textAlign: 'center', color: muted, fontSize: 'var(--type-mono-size)' };

  return (
    <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', paddingBottom: 16 }}>
      <BackBtn onClick={onBack} />

      {/* Header */}
      <div style={{ padding: '10px 16px 0' }}>
        <div style={{ fontSize: 'var(--type-display-italic-size)', fontWeight: 700, color: ink, lineHeight: 1.2 }}>
          {parcel.parcel_label || parcel.vineyard_name}
        </div>
        {rows && (
          <div style={{ fontSize: 'var(--type-mono-size)', color: muted, marginTop: 2 }}>
            {[
              `${polygons.length} polygon${polygons.length !== 1 ? 's' : ''}`,
              polygonAcres > 0 ? `${polygonAcres.toFixed(1)} ac mapped` : null,
              growerBlocks.length ? `${growerBlocks.length} grower block${growerBlocks.length !== 1 ? 's' : ''}` : null,
            ].filter(Boolean).join(' · ')}
          </div>
        )}
      </div>

      {error && <div style={{ padding: '12px 16px', color: crimson, fontSize: 'var(--type-mono-size)' }}>{error}</div>}
      {!error && rows === null && <div style={note}>Loading…</div>}

      {/* Polygons — hover outlines one on the map, click zooms to it */}
      {!error && rows !== null && (
        <div style={{ padding: '14px 16px 0' }}>
          <div style={{ ...T.sectionLabel, marginBottom: 4 }}>Polygons</div>
          <div style={{ fontSize: 'var(--type-ui-label-size)', color: muted, marginBottom: 8 }}>
            Planted areas mapped from aerial imagery. These are not the grower's own blocks.
          </div>
          {polygons.length === 0 ? (
            <div style={{ ...note, padding: '8px 0' }}>No polygons mapped for this vineyard.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {polygons.map(p => (
                <button
                  key={p.id}
                  onMouseEnter={() => { setHoveredRow(p.id); onVineyardHover?.([p.feature]); }}
                  onMouseLeave={() => { setHoveredRow(null); onVineyardHover?.(null); }}
                  onClick={() => onViewAllVineyards?.([p.feature])}
                  className="tx-box"
                  title="Zoom to this polygon"
                  style={{
                    display: 'flex', justifyContent: 'space-between', alignItems: 'baseline',
                    textAlign: 'left', border: `1px solid ${border}`, borderRadius: 7,
                    padding: '7px 10px', cursor: 'pointer', fontFamily: 'var(--font-sans)',
                    background: hoveredRow === p.id ? interactiveSoft : parchment,
                    transition: 'background 0.12s',
                  }}
                >
                  <span style={{ fontSize: 'var(--type-mono-size)', fontWeight: 600, color: ink }}>{p.label}</span>
                  <span style={{ fontSize: 'var(--type-ui-label-size)', color: muted }}>
                    {p.acres != null ? `${Number(p.acres).toFixed(2)} ac` : '—'}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Grower blocks — only where a grower's own block data exists */}
      {!error && sortedBlocks.length > 0 && (
        <div style={{ padding: '16px 0 0' }}>
          <div style={{ ...T.sectionLabel, margin: '0 16px 8px' }}>Grower blocks</div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--type-mono-size)' }}>
              <thead>
                <tr>
                  {COL_DEFS.map(c => (
                    <th key={c.key} className={`tx-link${sort.key === c.key ? ' is-active' : ''}`} style={thStyle(c.key)} onClick={() => toggleSort(c.key)}>
                      {c.label}{sort.key === c.key ? (sort.dir === 1 ? ' ▴' : ' ▾') : ''}
                    </th>
                  ))}
                  <th style={{ ...thStyle(null), cursor: 'default' }}>Sold To</th>
                </tr>
              </thead>
              <tbody>
                {sortedBlocks.map(block => (
                  <tr key={block.id}>
                    {COL_DEFS.map(c => (
                      <td key={c.key} style={tdStyle(c.bold)}>
                        {c.fmt ? c.fmt(block[c.key]) : (block[c.key] ?? '—')}
                      </td>
                    ))}
                    <td style={{ ...tdStyle(false), maxWidth: 120 }}>
                      {Array.isArray(block.buyers) && block.buyers.length > 0 ? (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3 }}>
                          {block.buyers.map(buyer => (
                            <span key={buyer.name} style={{
                              padding: '1px 6px', borderRadius: 10, fontSize: '10px',
                              background: alpha(ink, 0.07), color: muted, fontWeight: 500, whiteSpace: 'nowrap',
                            }}>
                              {buyer.winery_title || buyer.name}
                            </span>
                          ))}
                        </div>
                      ) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// Year scrubber for the vintage map layers: step buttons and a slider
// (both touch-sized), plus play to sweep through every vintage.
function VintageYearPicker({ year, onChange }) {
  const { playing, step, setYear, togglePlay } = useVintagePlayback(year, onChange);
  const btn = {
    width: 36, height: 36, borderRadius: 8, border: `1px solid ${border}`, background: parchment,
    color: ink, cursor: 'pointer', fontSize: 15, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
  };
  return (
    <div style={{ padding: '8px 4px 2px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <button type="button" aria-label="Previous vintage" className="tx-box tx-link" style={btn} onClick={() => step(-1)} disabled={year <= VINTAGE_FIRST_YEAR}>‹</button>
        <div style={{ flex: 1, textAlign: 'center' }}>
          <div style={T.sectionLabel}>Vintage</div>
          <div style={{ fontSize: 20, fontWeight: 700, color: ink, fontVariantNumeric: 'tabular-nums' }}>{year}</div>
        </div>
        <button type="button" aria-label="Next vintage" className="tx-box tx-link" style={btn} onClick={() => step(1)} disabled={year >= VINTAGE_LAST_YEAR}>›</button>
        <button
          type="button"
          aria-label={playing ? 'Pause' : 'Play through every vintage'}
          aria-pressed={playing}
          className={`tx-fill${playing ? ' is-active' : ''}`}
          style={btn}
          onClick={togglePlay}
        >{playing ? '❚❚' : '▶'}</button>
      </div>
      <input
        type="range" min={VINTAGE_FIRST_YEAR} max={VINTAGE_LAST_YEAR} value={year}
        aria-label="Vintage year"
        onChange={(e) => setYear(Number(e.target.value))}
        style={{ width: '100%', accentColor: interactive, cursor: 'pointer', marginTop: 6, height: 24 }}
      />
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--type-ui-label-size)', color: muted }}>
        <span>{VINTAGE_FIRST_YEAR}</span><span>{VINTAGE_LAST_YEAR}</span>
      </div>
    </div>
  );
}

const TOPO_LAYERS = [
  { id: 'elevation', label: 'Elevation',   sub: 'Height above sea level' },
  { id: 'slope',     label: 'Slope',       sub: 'Steepness in degrees' },
  { id: 'aspect',    label: 'Aspect',      sub: 'Direction slope faces' },
];

function LayerSection({ activeLayer, onLayerChange, climateYear = VINTAGE_LAST_YEAR, onClimateYearChange, legendSelection = {}, onLegendSelectionChange, topoRanges = {}, onTopoRangeChange, vineyardTheme = 'ownership', onVineyardThemeChange, vineyardThemeValues, vineyardOutline = false, onVineyardOutlineChange }) {
  const [climateOpen, setClimateOpen] = useState(true);
  const [topoOpen, setTopoOpen] = useState(true);
  const [earthOpen, setEarthOpen] = useState(true);
  const earthConfig = activeLayer ? EARTH_LAYER_TYPES[activeLayer] : null;

  const topoConfig = activeLayer ? TOPO_LAYER_TYPES[activeLayer] : null;

  // Each layer's controls + legend render directly under its own button
  const climateExtras = (
    <>
      {isVintageLayer(activeLayer) && (
        <VintageYearPicker year={climateYear} onChange={onClimateYearChange} />
      )}

      {isClimateMapLayer(activeLayer) && (
        <div style={{ border: `1px solid ${border}`, borderRadius: 8, padding: '10px 12px', background: parchment, marginTop: 4 }}>
          <div style={{ ...T.sectionLabel, marginBottom: 8 }}>
            Legend — {isVintageLayer(activeLayer) ? `${climateYear} vs 1991–2020` : CLIMATE_MAP_LAYERS[activeLayer].sub}
          </div>
          <LegendFilter
            groups={climateLegendGroups(activeLayer)}
            selected={legendSelection[activeLayer]}
            onChange={(keys) => onLegendSelectionChange?.(activeLayer, keys)}
          />
          <div style={{ fontSize: 'var(--type-ui-label-size)', color: muted, marginTop: 8 }}>
            {CLIMATE_MAP_LAYERS[activeLayer].period}. Tap the map for the value there.
          </div>
        </div>
      )}
    </>
  );
  const topoExtras = (
    <>
      {/* Custom range + filterable legend for the active topo layer */}
      {topoConfig && activeLayer && (
        <div style={{ border: `1px solid ${border}`, borderRadius: 8, padding: '10px 12px', background: parchment, marginTop: 4, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={T.sectionLabel}>Legend — {topoConfig.label}</div>
          <TopoRangeControl
            layerId={activeLayer}
            range={topoRanges[activeLayer]}
            onChange={(range) => onTopoRangeChange?.(activeLayer, range)}
          />
          <LegendFilter
            groups={topoLegendGroups(activeLayer)}
            selected={legendSelection[activeLayer]}
            onChange={(keys) => onLegendSelectionChange?.(activeLayer, keys)}
          />
          <div style={{ fontSize: 'var(--type-ui-label-size)', color: muted }}>
            DOGAMI lidar, 3 m. Pick bands or set a custom range; everything else fades.
          </div>
        </div>
      )}
    </>
  );
  const earthExtras = (
    <>
      {earthConfig && (
        <div style={{ border: `1px solid ${border}`, borderRadius: 8, padding: '10px 12px', background: parchment, marginTop: 4 }}>
          <div style={{ ...T.sectionLabel, marginBottom: 8 }}>Legend — {earthConfig.label}</div>
          <LegendFilter
            groups={earthLegendGroups(activeLayer)}
            selected={legendSelection[activeLayer]}
            onChange={(keys) => onLegendSelectionChange?.(activeLayer, keys)}
          />
          <div style={{ fontSize: 'var(--type-ui-label-size)', color: muted, marginTop: 8 }}>Click the map for series, texture and formation details.</div>
        </div>
      )}
    </>
  );

  return (
    <div style={{ padding: '8px 0', display: 'flex', flexDirection: 'column', gap: 0 }}>

      {/* Colour vineyards by */}
      <div style={{ borderBottom: `1px solid ${border}` }}>
        <div style={{ padding: '8px 16px 0' }}>
          <span style={T.sectionLabel}>Colour vineyards by</span>
        </div>
        <div style={{ padding: '6px 12px 10px', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <select
            aria-label="Colour vineyards by"
            value={vineyardTheme}
            onChange={(e) => onVineyardThemeChange?.(e.target.value)}
            className={`tx-box${vineyardTheme === 'ownership' ? '' : ' is-active'}`}
            style={{
              width: '100%', padding: '7px 9px', borderRadius: 8, cursor: 'pointer',
              border: `1.5px solid ${border}`,
              background: parchment, color: ink, fontFamily: 'var(--font-sans)',
              fontSize: 'var(--type-mono-size)', fontWeight: 600,
            }}
          >
            {Object.values(VINEYARD_THEMES).map((t) => (
              <option key={t.id} value={t.id}>{t.label}</option>
            ))}
          </select>
          <div style={{ fontSize: 'var(--type-ui-label-size)', color: muted }}>
            {VINEYARD_THEMES[vineyardTheme]?.description}
          </div>

          {/* Filled blocks, or borders only so the data layer underneath shows through */}
          <div role="group" aria-label="Vineyard style" style={{ display: 'flex', border: `1px solid ${border}`, borderRadius: 8, overflow: 'hidden' }}>
            {[{ id: false, label: 'Filled' }, { id: true, label: 'Outline only' }].map(({ id, label }) => {
              const on = vineyardOutline === id;
              return (
                <button
                  key={label}
                  type="button"
                  aria-pressed={on}
                  onClick={() => onVineyardOutlineChange?.(id)}
                  className={`tx-fill${on ? ' is-active' : ''}`}
                  style={{
                    flex: 1, minHeight: 32, border: 'none', cursor: 'pointer', fontFamily: 'var(--font-sans)',
                    fontSize: 'var(--type-ui-label-size)', fontWeight: 600,
                    background: parchment, color: ink,
                  }}
                >{label}</button>
              );
            })}
          </div>

          {VINEYARD_THEMES[vineyardTheme]?.legend && (() => {
            const { items, showNoData } = vineyardThemeLegend(vineyardTheme, vineyardThemeValues);
            return (
            <div style={{ border: `1px solid ${border}`, borderRadius: 8, padding: '10px 12px', background: parchment }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '5px 10px' }}>
                {items.map((item) => (
                  <div key={item.label} style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    <span style={{ width: 11, height: 11, borderRadius: 3, flexShrink: 0, background: item.color }} />
                    <span style={{ fontSize: 'var(--type-ui-label-size)', color: ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.label}</span>
                  </div>
                ))}
                {showNoData && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    <span style={{ width: 11, height: 11, borderRadius: 3, flexShrink: 0, background: NO_DATA_COLOR }} />
                    <span style={{ fontSize: 'var(--type-ui-label-size)', color: muted }}>No data</span>
                  </div>
                )}
              </div>
            </div>
            );
          })()}
        </div>
      </div>

      {/* Climate */}
      <div style={{ borderBottom: `1px solid ${border}` }}>
        <button
          onClick={() => setClimateOpen(p => !p)}
          aria-expanded={climateOpen}
          className={`tx-row${climateOpen ? ' is-active' : ''}`}
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', padding: '8px 16px', background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'var(--font-sans)' }}
        >
          <span className="tx-title" style={T.sectionLabel}>Climate</span>
          <Chevron open={climateOpen} />
        </button>

        {climateOpen && (
          <div style={{ padding: '0 12px 10px', display: 'flex', flexDirection: 'column', gap: 5 }}>
            <TermHelp ids={CLIMATE_LAYER_TERM_IDS} style={{ padding: '0 2px 2px' }} />
            {CLIMATE_MAP_GROUPS.map(group => [
              <div key={group.id} style={{ fontSize: 'var(--type-ui-label-size)', color: muted, fontWeight: 650, padding: group.id === CLIMATE_MAP_GROUPS[0].id ? '0 2px' : '6px 2px 0' }}>{group.label}</div>,
              ...Object.values(CLIMATE_MAP_LAYERS).filter(l => l.group === group.id).map(layer => {
                const active = activeLayer === layer.id;
                return (
                  <Fragment key={layer.id}>
                    <button
                      onClick={() => onLayerChange(active ? null : layer.id)}
                      aria-pressed={active}
                      className={`tx-box${active ? ' is-active' : ''}`}
                      style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                        width: '100%', padding: '8px 10px', borderRadius: 8, textAlign: 'left',
                        border: `1.5px solid ${border}`,
                        background: active ? interactiveSoft : parchment,
                        cursor: 'pointer', fontFamily: 'var(--font-sans)',
                      }}
                    >
                      <div>
                        <div className="tx-title" style={{ fontSize: 'var(--type-mono-size)', fontWeight: 600, color: ink }}>{layer.label}</div>
                        <div style={{ fontSize: 'var(--type-ui-label-size)', color: muted, marginTop: 1 }}>{layer.sub}</div>
                      </div>
                      <div style={{
                        width: 20, height: 20, borderRadius: '50%', border: `2px solid ${active ? interactive : border}`,
                        display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                      }}>
                        {active && <div style={{ width: 10, height: 10, borderRadius: '50%', background: interactive }} />}
                      </div>
                    </button>
                    {active && climateExtras}
                  </Fragment>
                );
              }),
            ])}

          </div>
        )}
      </div>

      {/* Topography */}
      <div style={{ borderBottom: `1px solid ${border}` }}>
        <button
          onClick={() => setTopoOpen(p => !p)}
          aria-expanded={topoOpen}
          className={`tx-row${topoOpen ? ' is-active' : ''}`}
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', padding: '8px 16px', background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'var(--font-sans)' }}
        >
          <span className="tx-title" style={T.sectionLabel}>Topography</span>
          <Chevron open={topoOpen} />
        </button>

        {topoOpen && (
          <div style={{ padding: '0 12px 10px', display: 'flex', flexDirection: 'column', gap: 5 }}>
            <TermHelp ids={TOPO_LAYER_TERM_IDS} style={{ padding: '0 2px 2px' }} />
            {TOPO_LAYERS.map(layer => {
              const active = activeLayer === layer.id;
              return (
                <Fragment key={layer.id}>
                  <button
                    onClick={() => onLayerChange(active ? null : layer.id)}
                    aria-pressed={active}
                    className={`tx-box${active ? ' is-active' : ''}`}
                    style={{
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                      width: '100%', padding: '8px 10px', borderRadius: 8, textAlign: 'left',
                      border: `1.5px solid ${border}`,
                      background: active ? interactiveSoft : parchment,
                      cursor: 'pointer', fontFamily: 'var(--font-sans)',
                    }}
                  >
                    <div>
                      <div className="tx-title" style={{ fontSize: 'var(--type-mono-size)', fontWeight: 600, color: ink }}>{layer.label}</div>
                      <div style={{ fontSize: 'var(--type-ui-label-size)', color: muted, marginTop: 1 }}>{layer.sub}</div>
                    </div>
                    <div style={{
                      width: 20, height: 20, borderRadius: '50%', border: `2px solid ${active ? interactive : border}`,
                      display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                    }}>
                      {active && <div style={{ width: 10, height: 10, borderRadius: '50%', background: interactive }} />}
                    </div>
                  </button>
                  {active && topoExtras}
                </Fragment>
              );
            })}

          </div>
        )}
      </div>

      {/* Soils & Geology */}
      <div style={{ borderBottom: `1px solid ${border}` }}>
        <button
          onClick={() => setEarthOpen(p => !p)}
          aria-expanded={earthOpen}
          className={`tx-row${earthOpen ? ' is-active' : ''}`}
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', padding: '8px 16px', background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'var(--font-sans)' }}
        >
          <span className="tx-title" style={T.sectionLabel}>Soils &amp; Geology</span>
          <Chevron open={earthOpen} />
        </button>

        {earthOpen && (
          <div style={{ padding: '0 12px 10px', display: 'flex', flexDirection: 'column', gap: 5 }}>
            <TermHelp ids={EARTH_LAYER_TERM_IDS} style={{ padding: '0 2px 2px' }} />
            {Object.values(EARTH_LAYER_TYPES).map(layer => {
              const active = activeLayer === layer.id;
              return (
                <Fragment key={layer.id}>
                  <button
                    onClick={() => onLayerChange(active ? null : layer.id)}
                    aria-pressed={active}
                    className={`tx-box${active ? ' is-active' : ''}`}
                    style={{
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                      width: '100%', padding: '8px 10px', borderRadius: 8, textAlign: 'left',
                      border: `1.5px solid ${border}`,
                      background: active ? interactiveSoft : parchment,
                      cursor: 'pointer', fontFamily: 'var(--font-sans)',
                    }}
                  >
                    <div>
                      <div className="tx-title" style={{ fontSize: 'var(--type-mono-size)', fontWeight: 600, color: ink }}>{layer.label}</div>
                      <div style={{ fontSize: 'var(--type-ui-label-size)', color: muted, marginTop: 1 }}>{layer.description} · {layer.attribution}</div>
                    </div>
                    <div style={{
                      width: 20, height: 20, borderRadius: '50%', border: `2px solid ${active ? interactive : border}`,
                      display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                    }}>
                      {active && <div style={{ width: 10, height: 10, borderRadius: '50%', background: interactive }} />}
                    </div>
                  </button>
                  {active && earthExtras}
                </Fragment>
              );
            })}

          </div>
        )}
      </div>
    </div>
  );
}

// ── Wineries section ──────────────────────────────────────────────────────
function WineriesSection({ listings, listingFilterMode, onListingFilterModeChange, vineyardRecidSet, insideIds, selectedAva, onListingClick, onListingHover, vineyardFilterResult }) {
  const ava = selectedAva ? REGION_AVAS.find(a => a.slug === selectedAva) : null;

  // Sort key: 'name' | 'parcels' | 'acres' | 'elevation' | 'ava'
  const [sortKey, setSortKey] = useState('name');

  // Optional rollup data from active vineyard filters. When present, listings
  // are restricted to those wineries, and the extra metrics (acres / elevation
  // / parcel count / ava names) are merged onto each row for display & sort.
  const filterActive = !!(vineyardFilterResult && Array.isArray(vineyardFilterResult.wineries));
  const rollupByRecid = useMemo(() => {
    if (!filterActive) return null;
    const map = new Map();
    for (const w of vineyardFilterResult.wineries) {
      if (w.id != null) map.set(w.id, w);  // listings are keyed by organization id
    }
    return map;
  }, [filterActive, vineyardFilterResult]);

  const baseListings = useMemo(() => {
    return listings.filter(l => {
      if (l.category !== 'winery') return false;
      if (listingFilterMode === LISTING_FILTER_MODES.withVineyardPolygons && !vineyardRecidSet.has(l.id)) return false;
      if (listingFilterMode === LISTING_FILTER_MODES.withoutVineyardPolygons && vineyardRecidSet.has(l.id)) return false;
      if (listingFilterMode === LISTING_FILTER_MODES.noWineriesVisualized) return false;
      if (insideIds && !insideIds.includes(l.id)) return false;
      // When a vineyard-stat filter is active, only show wineries that matched
      if (filterActive && !rollupByRecid.has(l.id)) return false;
      return true;
    }).map(l => {
      const r = filterActive ? rollupByRecid.get(l.id) : null;
      return {
        ...l,
        _matching_vineyard_count: r ? r.matching_vineyard_count : (vineyardRecidSet.get?.(l.id) ?? 0),
        _matching_acres:        r ? r.matching_acres        : null,
        _elevation_mean_ft:     r ? r.elevation_mean_ft     : null,   // sort key only
        _elevation_range:       r ? fmtElevRange(r.elevation_low_ft, r.elevation_high_ft) : null,
        _ava_names:             r ? (Array.isArray(r.ava_names) ? r.ava_names : []) : [],
      };
    });
  }, [listings, listingFilterMode, vineyardRecidSet, insideIds, filterActive, rollupByRecid]);

  const visible = useMemo(() => {
    const arr = baseListings.slice();
    const cmpStr = (a, b) => String(a || '').localeCompare(String(b || ''));
    const cmpNum = (a, b, dir = 1) => {
      const av = a == null ? -Infinity : Number(a);
      const bv = b == null ? -Infinity : Number(b);
      return dir * (bv - av); // higher first by default
    };
    switch (sortKey) {
      case 'parcels':   arr.sort((a, b) => cmpNum(a._matching_vineyard_count, b._matching_vineyard_count) || cmpStr(a.title, b.title)); break;
      case 'acres':     arr.sort((a, b) => cmpNum(a._matching_acres,        b._matching_acres)        || cmpStr(a.title, b.title)); break;
      case 'elevation': arr.sort((a, b) => cmpNum(a._elevation_mean_ft,     b._elevation_mean_ft)     || cmpStr(a.title, b.title)); break;
      case 'ava':       arr.sort((a, b) => cmpStr(a._ava_names?.[0],        b._ava_names?.[0])        || cmpStr(a.title, b.title)); break;
      case 'name':
      default:          arr.sort((a, b) => cmpStr(a.title, b.title)); break;
    }
    return arr;
  }, [baseListings, sortKey]);

  const pills = [
    { id: LISTING_FILTER_MODES.allWineries, label: 'All' },
    { id: LISTING_FILTER_MODES.withVineyardPolygons, label: 'Mapped' },
    { id: LISTING_FILTER_MODES.withoutVineyardPolygons, label: 'Unmapped' },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      {/* Filter pills */}
      <div style={{ padding: '10px 16px 8px', display: 'flex', gap: 6, flexWrap: 'wrap', borderBottom: `1px solid ${border}` }}>
        {pills.map(p => {
          const isActive = listingFilterMode === p.id;
          return (
            <button
              key={p.id}
              onClick={() => onListingFilterModeChange(p.id)}
              aria-pressed={isActive}
              className={`tx-box tx-link${isActive ? ' is-active' : ''}`}
              style={{
                padding: '4px 12px', borderRadius: 'var(--map-radius-pill, 20px)', fontSize: 'var(--type-ui-label-size)', fontWeight: 600,
                border: `1px solid ${border}`,
                background: isActive ? interactiveSoft : parchment,
                color: muted,
                cursor: 'pointer', fontFamily: 'var(--font-sans)',
              }}
            >
              {p.label}
            </button>
          );
        })}
      </div>

      {ava && (
        <div style={{ padding: '6px 16px', background: interactiveSoft, borderBottom: `1px solid ${border}` }}>
          <span style={{ fontSize: 'var(--type-ui-label-size)', color: interactive }}>Showing {ava.name} only — {visible.length} winer{visible.length === 1 ? 'y' : 'ies'}</span>
        </div>
      )}

      {/* Filter-results banner */}
      {filterActive && (
        <div style={{ padding: '6px 16px', background: interactiveSoft, borderBottom: `1px solid ${border}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span style={{ fontSize: 'var(--type-ui-label-size)', color: interactive, fontWeight: 600 }}>
            {vineyardFilterResult.winery_total_count} winer{vineyardFilterResult.winery_total_count === 1 ? 'y' : 'ies'} match · {vineyardFilterResult.matching_vineyard_total_count} vineyard{vineyardFilterResult.matching_vineyard_total_count === 1 ? '' : 's'}
          </span>
        </div>
      )}

      {/* Sort row */}
      <div style={{ padding: '8px 16px', borderBottom: `1px solid ${border}`, display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: 'var(--type-ui-label-size)', color: muted, textTransform: 'uppercase', letterSpacing: '0.08em', fontWeight: 600 }}>
          Sort
        </span>
        <select
          value={sortKey}
          onChange={(e) => setSortKey(e.target.value)}
          className="tx-box"
          style={{
            flex: 1,
            background: parchment,
            border: `1px solid ${border}`,
            borderRadius: 6,
            color: ink,
            padding: '4px 6px',
            fontSize: 'var(--type-ui-label-size)',
            fontFamily: 'var(--font-sans)',
            cursor: 'pointer',
            outline: 'none',
          }}
        >
          <option value="name">Name (A–Z)</option>
          <option value="parcels">{filterActive ? 'Matching parcels' : '# Parcels'} (high → low)</option>
          {filterActive && <option value="acres">Matching acres (high → low)</option>}
          {filterActive && <option value="elevation">Elevation (high → low)</option>}
          {filterActive && <option value="ava">AVA</option>}
        </select>
      </div>

      {/* Winery list */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '8px 12px' }}>
        {visible.length === 0 && (
          <div style={{ padding: '20px 4px', textAlign: 'center', color: muted, fontSize: 'var(--type-mono-size)' }}>
            {listings.length === 0 ? 'Loading…' : (filterActive ? 'No wineries match the active filters.' : 'No wineries match this filter.')}
          </div>
        )}
        {visible.map((l) => {
          const vineyardCount = vineyardRecidSet.get(l.id) ?? 0;
          const baseLabel = vineyardCount === 0 ? 'No vineyard map'
            : vineyardCount === 1 ? 'Vineyard mapped'
            : `${vineyardCount} vineyards mapped`;
          // When a stat-filter is active, show match metrics inline
          const meta = filterActive
            ? [
                `${l._matching_vineyard_count} vineyard${l._matching_vineyard_count === 1 ? '' : 's'}`,
                l._matching_acres != null ? `${l._matching_acres} ac` : null,
                l._elevation_range,
              ].filter(Boolean).join(' · ')
            : baseLabel;
          return (
            <div
              key={l.id}
              onClick={() => onListingClick(l)}
              className="tx-box"
              style={{
                border: `1px solid ${border}`,
                borderRadius: 10, background: parchment,
                cursor: 'pointer', overflow: 'hidden',
                transition: 'border-color 0.15s',
                marginBottom: 6,
              }}
              onMouseEnter={() => onListingHover?.(l)}
              onMouseLeave={() => onListingHover?.(null)}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '9px 12px 8px' }}>
                <div style={{ flex: 1, minWidth: 0, paddingRight: 8 }}>
                  <div className="winery-card-name tx-title" style={{ fontSize: 'var(--type-mono-size)', fontWeight: 600, color: ink, transition: 'color 0.15s', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {l.title}
                  </div>
                  <div style={{ fontSize: 'var(--type-ui-label-size)', color: muted, marginTop: 2 }}>
                    {meta}
                  </div>
                </div>
                <span style={{
                  width: 7, height: 7, borderRadius: '50%', flexShrink: 0,
                  background: filterActive ? interactive : (vineyardCount > 0 ? UI.mapped : muted),
                }} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── About section ─────────────────────────────────────────────────────────
function AboutSection({ totalAcres }) {
  const acresPhrase = fmtAcresApprox(totalAcres) || '16,000+';
  return (
    <div style={{ padding: '14px 16px', fontSize: 'var(--type-mono-size)', color: muted, lineHeight: 1.75 }}>
      <p style={{ margin: '0 0 12px' }}>
        <strong style={{ color: ink }}>The Oregon Vineyard Atlas</strong> maps vineyards across all {REGION_AVAS.length} American Viticultural Areas that reach into Oregon — {acresPhrase} acres of vineyard mapped so far, starting with the Willamette Valley.
      </p>
      <p style={{ margin: '0 0 12px' }}>
        Vineyard boundaries, terrain, soils and climate are added region by region; the Willamette Valley has the most complete coverage today.
      </p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ width: 10, height: 10, borderRadius: '50%', background: UI.mapped, flexShrink: 0 }} />
          <span style={{ fontSize: 'var(--type-body-size)' }}>Mapped vineyard parcels</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ width: 10, height: 10, borderRadius: '50%', background: UI.refParcel, flexShrink: 0 }} />
          <span style={{ fontSize: 'var(--type-body-size)' }}>Reference parcels (no winery link)</span>
        </div>
      </div>
      <p style={{ margin: '14px 0 0', fontSize: 'var(--type-ui-label-size)', color: muted }}>
        Prepared for the Oregon Wine Board. Data: PRISM Climate Group, USGS, USDA SSURGO.<br />
        Boundary data: TTB (Tax &amp; Trade Bureau).
      </p>
    </div>
  );
}

// Glossary of the words the explorer uses. Each term expands in place to a
// plain-language explanation; the filter matches term names and summaries.
function TermsSection() {
  const [query, setQuery] = useState('');
  const [openId, setOpenId] = useState(null);
  const q = query.trim().toLowerCase();
  const groups = TERM_GROUPS
    .map(g => ({ ...g, terms: q ? g.terms.filter(t => `${t.term} ${t.short}`.toLowerCase().includes(q)) : g.terms }))
    .filter(g => g.terms.length > 0);
  return (
    <div style={{ padding: '12px 16px 14px', borderBottom: `1px solid ${border}` }}>
      <input
        type="search"
        value={query}
        onChange={e => setQuery(e.target.value)}
        placeholder="Filter terms…"
        aria-label="Filter terms"
        className="tx-input"
        style={{
          width: '100%', boxSizing: 'border-box', padding: '7px 10px', borderRadius: 7,
          border: `1px solid ${border}`, background: 'transparent', color: ink,
          fontSize: 'var(--type-body-size)', fontFamily: 'var(--font-sans)', marginBottom: 4,
        }}
      />
      {groups.length === 0 && (
        <div style={{ fontSize: 'var(--type-body-size)', color: muted, padding: '10px 2px 0' }}>No matching terms.</div>
      )}
      {groups.map(g => (
        <div key={g.id}>
          <div style={{ ...T.sectionLabel, padding: '12px 2px 6px' }}>{g.label}</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {g.terms.map(t => (
              <TermItem key={t.id} term={t} open={openId === t.id} onToggle={() => setOpenId(openId === t.id ? null : t.id)} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Main ExplorerSidebar ──────────────────────────────────────────────────
export default function ExplorerSidebar({
  mapRef,
  selectedAva,
  onSelectAva,
  listings,
  selectedListing,
  onListingSelect,
  insideIds,
  vineyardRecidSet,
  activeLayer,
  onLayerChange,
  currentMonth,
  onMonthChange,
  climateYear,
  onClimateYearChange,
  legendSelection,
  onLegendSelectionChange,
  topoRanges,
  onTopoRangeChange,
  topoStats,
  vineyardTheme,
  vineyardOutline,
  onVineyardOutlineChange,
  onVineyardThemeChange,
  vineyardThemeValues,
  listingFilterMode,
  onListingFilterModeChange,
  selectedVineyards,
  parcelTopoStats,
  focusedVineyard = null,   // { name, at } — vineyard a map click landed on
  onVineyardHover,
  onVineyardSelect,
  onViewAllVineyards,
  onVineyardScopeChange,
  isMobile = false,
  sheetDetent = 'peek',       // mobile only: 'peek' | 'half' | 'full'
  onSheetDetentChange,
  layersOpen = false,         // mobile only: the Layers panel over the map
  onLayersOpenChange,
  isOpen = false,
  onClose,
  // Vineyard filter modal hooks (optional)
  onOpenFilters,
  filterActiveCount = 0,
  vineyardFilterResult = null,
}) {
  const [sections, setSections] = useState({ layers: false, terms: false, about: false });

  // Live mapped-vineyard-acres per AVA + valley total (GET /api/avas/acres).
  // Fetched once; feeds the overview tile, the About blurb, and each AVA's
  // snapshot chip so the numbers track block edits without code changes.
  const [acresData, setAcresData] = useState(null); // { avas: { slug: acres }, total }
  useEffect(() => {
    let cancelled = false;
    apiJson('/api/avas/acres?state=OR')
      .then((d) => { if (!cancelled) setAcresData(d); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // Navigation stack: 'home' | 'ava-list' | 'winery-list' | 'ava-detail' | 'winery-detail' | 'parcel-blocks'
  const [viewStack, setViewStack] = useState(['home']);
  const [detailAva, setDetailAva] = useState(null);
  const [detailWinery, setDetailWinery] = useState(null);
  const [detailParcel, setDetailParcel] = useState(null); // { id, parcel_label, vineyard_name, acres }
  // Tracks what to render in panel 2 (preserved during slide-out animations)
  const [panel2Type, setPanel2Type] = useState(null); // 'ava' | 'winery'
  // Skip-count refs: incremented before an internal setter call so the
  // corresponding external-sync effect knows to ignore that one bounce-back.
  const skipListingRef = useRef(0);
  const skipAvaRef    = useRef(0);

  const currentView = viewStack[viewStack.length - 1];

  // The map's single vineyard-emphasis authority reads this: on a winery page
  // (and the block deep-dive under it) every other vineyard is hushed so the
  // selected estate is unmistakable; everywhere else all vineyards read equally.
  useEffect(() => {
    const onWineryPage = viewStack.includes('winery-detail');
    onVineyardScopeChange?.(onWineryPage ? 'winery' : 'all');
  }, [viewStack, onVineyardScopeChange]);

  // ── Mobile sheet drag ──────────────────────────────────────────────────
  // Dragging sets an explicit pixel height so the sheet tracks the finger;
  // releasing snaps to the nearest detent and hands control back to the
  // transition. draggedRef stops the handle's click from also toggling.
  const viewportH = useViewportHeight();
  const keyboardInset = useKeyboardInset();
  const [dragHeight, setDragHeight] = useState(null);
  const draggedRef = useRef(false);
  // Measured, not assumed: the header grows a row when a back button appears.
  const chromeRef = useRef(null);
  const [chromeH, setChromeH] = useState(0);
  useLayoutEffect(() => {
    const el = chromeRef.current;
    if (!isMobile || !el) return undefined;
    setChromeH(el.offsetHeight);
    const ro = new ResizeObserver(([entry]) => setChromeH(entry.contentRect.height));
    ro.observe(el);
    return () => ro.disconnect();
  }, [isMobile]);

  const onHandlePointerDown = useCallback((e) => {
    if (!isMobile) return;
    const heights = sheetHeights(viewportH);
    const startY = e.clientY;
    const startH = heights[sheetDetent] ?? heights.peek;
    draggedRef.current = false;
    e.currentTarget.setPointerCapture?.(e.pointerId);

    const move = (ev) => {
      const dy = startY - ev.clientY;             // up is positive
      if (Math.abs(dy) > 4) draggedRef.current = true;
      setDragHeight(Math.max(48, Math.min(heights.full, startH + dy)));
    };
    const up = (ev) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      const dy = startY - ev.clientY;
      const finalH = Math.max(48, Math.min(heights.full, startH + dy));
      setDragHeight(null);
      if (!draggedRef.current) return;            // a tap; let onClick decide
      const nearest = SHEET_DETENTS.reduce((best, d) => (
        Math.abs(heights[d] - finalH) < Math.abs(heights[best] - finalH) ? d : best
      ), 'peek');
      onSheetDetentChange?.(nearest);
      // Let the click that follows pointerup see the drag, then clear it.
      setTimeout(() => { draggedRef.current = false; }, 0);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }, [isMobile, sheetDetent, viewportH, onSheetDetentChange]);

  // Column index for the 3-panel (+ parcel-blocks) sliding track
  const VIEW_COL = { home: 0, 'ava-list': 1, 'winery-list': 1, 'ava-detail': 2, 'winery-detail': 2, 'parcel-blocks': 3 };
  const col = VIEW_COL[currentView] ?? 0;

  // Panel 1 shows whichever list type is currently in the stack (last one wins)
  const panel1Type = [...viewStack].reverse().find(v => v === 'winery-list' || v === 'ava-list') === 'winery-list'
    ? 'winery' : 'ava';

  const toggleSection = useCallback((key) => {
    setSections(prev => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const handleBack = useCallback(() => {
    if (viewStack.length <= 1) return;
    const leaving = viewStack[viewStack.length - 1];
    const destination = viewStack[viewStack.length - 2];

    // Increment skip count BEFORE calling the parent setter so the bounce-back
    // prop change is ignored by the external sync effects below.
    if (leaving === 'winery-detail') { skipListingRef.current++; onListingSelect?.(null); mapRef.current?.clearSelectedListing?.(); }
    if (leaving === 'ava-detail')    { skipAvaRef.current++;    onSelectAva(null); }
    if (leaving === 'ava-list')      { skipAvaRef.current++;    onSelectAva(null); }

    // Restore panel2 content to match where we're going back to
    if (destination === 'ava-detail') {
      setPanel2Type('ava');
      // Re-fly to the AVA — the prop hasn't changed so the map effect won't auto-fire
      if (detailAva) mapRef.current?.flyToAva?.(detailAva.slug);
    } else if (destination === 'winery-detail') setPanel2Type('winery');

    setViewStack(prev => prev.slice(0, -1));
  }, [viewStack, onListingSelect, onSelectAva, detailAva, mapRef]);

  // External selectedListing change (e.g. map click on winery dot).
  // Pushes winery-detail onto whatever the current stack is, preserving
  // the user's existing navigation context.
  useEffect(() => {
    if (skipListingRef.current > 0) { skipListingRef.current--; return; }
    if (selectedListing) {
      setDetailWinery(selectedListing);
      setPanel2Type('winery');
      setViewStack(prev => {
        const top = prev[prev.length - 1];
        if (top === 'winery-detail') return prev; // already showing, just update detail
        return [...prev, 'winery-detail'];
      });
    } else {
      // Deselected externally — pop winery-detail if it's on top
      setViewStack(prev =>
        prev[prev.length - 1] === 'winery-detail' ? prev.slice(0, -1) : prev
      );
    }
  }, [selectedListing]); // eslint-disable-line react-hooks/exhaustive-deps

  // External selectedAva change (e.g. map click on AVA boundary).
  useEffect(() => {
    if (skipAvaRef.current > 0) { skipAvaRef.current--; return; }
    if (selectedAva) {
      const ava = REGION_AVAS.find(a => a.slug === selectedAva);
      if (ava) {
        setDetailAva(ava);
        setPanel2Type('ava');
        setViewStack(prev => {
          const top = prev[prev.length - 1];
          if (top === 'ava-detail') return prev;
          return [...prev, 'ava-detail'];
        });
      }
    } else {
      // Deselected externally — pop ava-detail or ava-list if on top
      setViewStack(prev => {
        const top = prev[prev.length - 1];
        if (top === 'ava-detail' || top === 'ava-list') return prev.slice(0, -1);
        return prev;
      });
    }
  }, [selectedAva]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleAvaClick = useCallback((ava) => {
    setDetailAva(ava);
    setPanel2Type('ava');
    setViewStack(prev => [...prev, 'ava-detail']);
    skipAvaRef.current++;
    onSelectAva(ava.slug);
  }, [onSelectAva]);

  const handleListingClick = useCallback((listing) => {
    setDetailWinery(listing);
    setPanel2Type('winery');
    setViewStack(prev => [...prev, 'winery-detail']);
    // selectListingById already calls onListingSelectProp internally — don't double-fire
    skipListingRef.current++;
    mapRef.current?.selectListingById(listing.id);
  }, [mapRef]);

  const handleParcelClick = useCallback((parcel) => {
    setDetailParcel(parcel);
    setViewStack(prev => {
      const top = prev[prev.length - 1];
      if (top === 'parcel-blocks') return [...prev.slice(0, -1), 'parcel-blocks'];
      return [...prev, 'parcel-blocks'];
    });
  }, []);

  const isOnHome = currentView === 'home';
  const wineryCount = listings.filter(l => l.category === 'winery').length;
  // Wineries that own a vineyard polygon — only listed organizations count, so
  // hotels/restaurants that own vineyards (AtTheJoy, The Ground) don't inflate it.
  const mappedCount = vineyardRecidSet
    ? listings.filter(l => l.category === 'winery' && vineyardRecidSet.has(l.id)).length
    : 0;
  const viewTitle = currentView === 'ava-list' ? 'Nested AVAs'
    : currentView === 'winery-list' ? 'Wineries'
    : currentView === 'ava-detail' ? (detailAva?.name ?? '')
    : currentView === 'winery-detail' ? (detailWinery?.title ?? '')
    : currentView === 'parcel-blocks' ? (detailParcel?.parcel_label ?? 'Polygons')
    : '';

  // Sheet geometry: the sheet is always full height and slid down to expose
  // only the active detent, so the content below never reflows while dragging.
  const heights = sheetHeights(viewportH);
  const visibleH = dragHeight ?? heights[sheetDetent] ?? heights.peek;
  const sheetStyle = isMobile ? {
    width: '100%', minWidth: 'unset', maxWidth: 'unset',
    height: heights.full,
    position: 'fixed', left: 0, right: 0, bottom: keyboardInset,
    border: `1px solid ${border}`,
    borderBottom: 'none',
    borderRadius: '14px 14px 0 0',
    zIndex: 200,
    transform: `translateY(${heights.full - visibleH}px)`,
    transition: dragHeight == null ? 'transform 260ms cubic-bezier(0.4, 0, 0.2, 1)' : 'none',
    boxShadow: 'var(--map-shadow)',
    background: 'var(--panel-surface)',
  } : {
    width: SIDEBAR_W,
    minWidth: SIDEBAR_MIN_W,
    maxWidth: SIDEBAR_MAX_W,
    height: '100%',
    borderRight: `1px solid ${border}`,
    position: 'relative',
    zIndex: 10,
  };

  return (
    <>
    {/* Invisible grab strip sitting ON the map, directly above the sheet's top
        edge. Reaching for a 5px handle means starting the gesture on the map,
        and MapLibre claimed the drag as a pan. This widens the target upward
        without widening the visible handle. */}
    {isMobile && !layersOpen && (
      <div
        onPointerDown={onHandlePointerDown}
        onClick={() => {
          if (draggedRef.current) return;
          onSheetDetentChange?.(sheetDetent === 'peek' ? 'half' : 'peek');
        }}
        style={{
          position: 'fixed', left: 0, right: 0,
          bottom: visibleH + keyboardInset, height: 26,
          zIndex: 201, touchAction: 'none', background: 'transparent',
        }}
        aria-hidden="true"
      />
    )}
    <div className={isMobile ? 'map-glass' : undefined} style={{
      background: T.sidebarBg,
      display: 'flex',
      flexDirection: 'column',
      overflow: 'hidden',
      ...sheetStyle,
    }}>

      {/* Handle + header measured together: the scrolling area below is sized
          to the visible part of the sheet, so its last row is always reachable. */}
      <div ref={chromeRef} style={{ flexShrink: 0 }}>

      {/* Grab handle — drag to any detent, tap to toggle peek ↔ half */}
      {isMobile && (
        <div
          onPointerDown={onHandlePointerDown}
          onClick={() => {
            if (draggedRef.current) return;   // the drag already chose a detent
            onSheetDetentChange?.(sheetDetent === 'peek' ? 'half' : 'peek');
          }}
          style={{
            padding: '10px 0 5px', cursor: 'grab', touchAction: 'none',
            display: 'flex', justifyContent: 'center',
          }}
          aria-label={sheetDetent === 'peek' ? 'Expand panel' : 'Collapse panel'}
          role="button"
        >
          <div style={{ width: 40, height: 4, borderRadius: 2, background: alpha(ink, 0.45) }} />
        </div>
      )}

      {/* Sidebar header — search bar + optional back button on same line */}
      <div className="on-dark" style={{ background: isMobile ? 'transparent' : T.headerBg, padding: isMobile ? '6px 12px 16px' : '10px 12px', flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {!isOnHome && (
            <button
              onClick={handleBack}
              aria-label="Back"
              className="tx-box tx-link"
              style={{
                background: UI.backBtnBg, border: `1px solid ${UI.backBtnBorder}`,
                borderRadius: 7, color: T.headerText, cursor: 'pointer',
                width: isMobile ? 44 : 30, height: isMobile ? 44 : 30,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: 'var(--type-display-italic-size)', flexShrink: 0,
              }}
            >
              ‹
            </button>
          )}
          <div style={{ flex: 1, minWidth: 0 }}>
            <SearchBar
              inline
              isMobile={isMobile}
              // Results drop down inside the sheet, so searching raises it
              onFocus={() => { if (isMobile) onSheetDetentChange?.('full'); }}
              onPicked={() => { if (isMobile) onSheetDetentChange?.('half'); }}
              mapRef={mapRef} onOpenFilters={onOpenFilters} activeFilterCount={filterActiveCount} onSelectAva={(slug) => {
              const ava = REGION_AVAS.find(a => a.slug === slug);
              if (ava) handleAvaClick(ava);
              else onSelectAva(slug);
            }} />
          </div>
          {/* The one way into colours, layers and their legend on a phone */}
          {isMobile && (
            <button
              type="button"
              onClick={() => onLayersOpenChange?.(!layersOpen)}
              aria-expanded={layersOpen}
              aria-label={activeLayer ? 'Layers and legend (a layer is on)' : 'Layers and legend'}
              className={`tx-box tx-link${layersOpen ? ' is-active' : ''}`}
              style={{
                position: 'relative',
                background: UI.backBtnBg, border: `1px solid ${UI.backBtnBorder}`,
                borderRadius: 10, color: T.headerText, cursor: 'pointer',
                height: 44, minWidth: 44, padding: sheetDetent === 'peek' && isOnHome ? '0 13px' : 0,
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7,
                fontFamily: 'var(--font-sans)', fontSize: 'var(--type-body-size)', fontWeight: 600, flexShrink: 0,
              }}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polygon points="12 3 21 8 12 13 3 8" /><polyline points="3 12.5 12 17.5 21 12.5" /><polyline points="3 17 12 22 21 17" />
              </svg>
              {sheetDetent === 'peek' && isOnHome && 'Layers'}
              {activeLayer && (
                <span aria-hidden="true" style={{ position: 'absolute', top: 5, right: 5, width: 7, height: 7, borderRadius: '50%', background: interactive }} />
              )}
            </button>
          )}
        </div>
      </div>

      </div>{/* /chrome */}

      {/* 4-panel sliding content area.
          On the sheet this is sized to the *visible* height rather than left to
          flex inside a full-height sheet — otherwise the bottom of the scroll
          container sat below the fold and the last rows of a long vineyard list
          could never be scrolled into view. */}
      <div style={{
        overflow: 'hidden', position: 'relative',
        ...(isMobile
          ? { height: Math.max(0, (heights[sheetDetent] ?? heights.peek) - chromeH), flex: '0 0 auto' }
          : { flex: 1 }),
      }}>
        <div style={{
          display: 'flex',
          width: '400%',
          height: '100%',
          transform: `translateX(${-(col * (100 / 4)).toFixed(4)}%)`,
          transition: 'transform 0.28s cubic-bezier(0.4, 0, 0.2, 1)',
          willChange: 'transform',
        }}>

          {/* ── Panel 0: Home menu ── */}
          <div style={{ width: '25%', height: '100%', overflowY: 'auto', overflowX: 'hidden', flexShrink: 0, display: 'flex', flexDirection: 'column', scrollbarWidth: 'thin', scrollbarColor: `${alpha(ink, 0.18)} transparent` }}>

            {/* Hero welcome card — stretches to fill the desktop sidebar, but on
                the mobile sheet it sits below the navigation instead of pushing
                it off the bottom of a half-height sheet. */}
            <div style={{
              background: isMobile ? 'transparent' : parchment,
              padding: '16px 16px 14px',
              borderBottom: `1px solid ${border}`,
              order: isMobile ? 2 : 0,
              flex: isMobile ? '0 0 auto' : 1,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
            }}>
              <p style={{ fontSize: 'var(--type-body-size)', color: muted, margin: '0 0 14px', lineHeight: 1.65 }}>
                Explore every American Viticultural Area in Oregon — vineyard mapping, terrain, soils and climate, with the Willamette Valley mapped in the most detail so far.
              </p>

              {/* Stat chips grid */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div style={{ background: parchment, borderRadius: 8, padding: '9px 12px', border: `1px solid ${border}` }}>
                  <div style={{ fontSize: 'var(--type-display-italic-size)', fontWeight: 700, color: ink, fontFamily: 'var(--font-display)', lineHeight: 1 }}>{REGION_AVAS.length}</div>
                  <div style={{ ...T.sectionLabel, marginTop: 3, fontWeight: 600 }}>Oregon AVAs</div>
                </div>
                <div style={{ background: parchment, borderRadius: 8, padding: '9px 12px', border: `1px solid ${border}` }}>
                  <div style={{ fontSize: 'var(--type-display-italic-size)', fontWeight: 700, color: ink, fontFamily: 'var(--font-display)', lineHeight: 1 }}>{wineryCount > 0 ? wineryCount : '—'}</div>
                  <div style={{ ...T.sectionLabel, marginTop: 3, fontWeight: 600 }}>Wineries</div>
                </div>
                <div style={{ background: alpha(TOKENS.success, 0.07), borderRadius: 8, padding: '9px 12px', border: `1px solid ${alpha(TOKENS.success, 0.25)}` }}>
                  <div style={{ fontSize: 'var(--type-display-italic-size)', fontWeight: 700, color: UI.mapped, fontFamily: 'var(--font-display)', lineHeight: 1 }}>{mappedCount > 0 ? mappedCount : '—'}</div>
                  <div style={{ ...T.sectionLabel, marginTop: 3, fontWeight: 600 }}>Mapped</div>
                </div>
                <div style={{ background: parchment, borderRadius: 8, padding: '9px 12px', border: `1px solid ${border}` }}>
                  <div style={{ fontSize: 'var(--type-display-italic-size)', fontWeight: 700, color: ink, fontFamily: 'var(--font-display)', lineHeight: 1 }}>{fmtAcres(acresData?.total) || '—'}</div>
                  <div style={{ ...T.sectionLabel, marginTop: 3, fontWeight: 600 }}>Mapped Vineyard Acres</div>
                </div>
              </div>
            </div>

            {/* Enhanced: Nested AVAs nav row */}
            <button
              onClick={() => setViewStack(prev => prev[prev.length - 1] === 'home' ? [...prev, 'ava-list'] : prev)}
              className="tx-row"
              style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                width: '100%', padding: '13px 16px', background: 'none', border: 'none',
                borderBottom: `1px solid ${border}`, cursor: 'pointer', fontFamily: 'var(--font-sans)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <div style={{
                  width: 36, height: 36, borderRadius: 10, flexShrink: 0,
                  background: UI.buttonBg1, border: `1px solid ${border}`,
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                }}>
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke={ink} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6"/><line x1="8" y1="2" x2="8" y2="18"/><line x1="16" y1="6" x2="16" y2="22"/></svg>
                </div>
                <div style={{ textAlign: 'left' }}>
                  <div className="tx-title" style={{ fontSize: 'var(--type-mono-size)', fontWeight: 600, color: ink }}>Oregon AVAs</div>
                  <div style={{ fontSize: 'var(--type-ui-label-size)', color: muted, marginTop: 2 }}>{REGION_AVAS.length} viticultural areas</div>
                </div>
              </div>
              <span style={{ fontSize: 'var(--type-display-italic-size)', color: muted }}>›</span>
            </button>

            {/* Enhanced: Wineries nav row */}
            <button
              onClick={() => setViewStack(prev => prev[prev.length - 1] === 'home' ? [...prev, 'winery-list'] : prev)}
              className="tx-row"
              style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                width: '100%', padding: '13px 16px', background: 'none', border: 'none',
                borderBottom: `1px solid ${border}`, cursor: 'pointer', fontFamily: 'var(--font-sans)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <div style={{
                  width: 36, height: 36, borderRadius: 10, flexShrink: 0,
                  background: UI.danger08, border: `1px solid ${UI.danger15}`,
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                }}>
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke={UI.danger75} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d="M8 22h8"/><path d="M12 11v11"/><path d="M6 2h12l-3 9a5 5 0 0 1-6 0L6 2z"/></svg>
                </div>
                <div style={{ textAlign: 'left' }}>
                  <div className="tx-title" style={{ fontSize: 'var(--type-mono-size)', fontWeight: 600, color: ink }}>Wineries</div>
                  <div style={{ fontSize: 'var(--type-ui-label-size)', color: muted, marginTop: 2 }}>{wineryCount > 0 ? `${wineryCount} in Oregon` : 'Browse all wineries'}</div>
                </div>
              </div>
              <span style={{ fontSize: 'var(--type-display-italic-size)', color: muted }}>›</span>
            </button>

            {/* Enhanced: Data Layers nav row */}
            <button
              // Phones have one Layers panel (over the map); this row opens it too
              onClick={() => (isMobile ? onLayersOpenChange?.(true) : toggleSection('layers'))}
              aria-expanded={isMobile ? layersOpen : sections.layers}
              className={`tx-row${sections.layers && !isMobile ? ' is-active' : ''}`}
              style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                width: '100%', padding: '13px 16px', background: 'none', border: 'none',
                borderBottom: `1px solid ${border}`, cursor: 'pointer', fontFamily: 'var(--font-sans)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <div style={{
                  width: 36, height: 36, borderRadius: 10, flexShrink: 0,
                  background: UI.electric08, border: `1px solid ${UI.electric15}`,
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                }}>
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke={UI.electric75} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>
                </div>
                <div style={{ textAlign: 'left' }}>
                  <div className="tx-title" style={{ fontSize: 'var(--type-mono-size)', fontWeight: 600, color: ink }}>Data Layers</div>
                  <div style={{ fontSize: 'var(--type-ui-label-size)', color: muted, marginTop: 2 }}>Climate, terrain, soils &amp; bedrock</div>
                </div>
              </div>
              {isMobile
                ? <span style={{ fontSize: 'var(--type-display-italic-size)', color: muted }}>›</span>
                : <Chevron open={sections.layers} size={13} />}
            </button>
            {sections.layers && !isMobile && (
              <div style={{ borderBottom: `1px solid ${border}` }}>
                <LayerSection
                  activeLayer={activeLayer}
                  onLayerChange={onLayerChange}
                  climateYear={climateYear}
                  onClimateYearChange={onClimateYearChange}
                  legendSelection={legendSelection}
                  onLegendSelectionChange={onLegendSelectionChange}
                  topoRanges={topoRanges}
                  onTopoRangeChange={onTopoRangeChange}
                  topoStats={topoStats}
                  vineyardTheme={vineyardTheme}
                  onVineyardThemeChange={onVineyardThemeChange}
                  vineyardOutline={vineyardOutline}
                  onVineyardOutlineChange={onVineyardOutlineChange}
                  vineyardThemeValues={vineyardThemeValues}
                />
              </div>
            )}

            {/* Wine Terms accordion */}
            <button
              onClick={() => toggleSection('terms')}
              className={`tx-row${sections.terms ? ' is-active' : ''}`}
              aria-expanded={sections.terms}
              style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                width: '100%', padding: '13px 16px', background: 'none', border: 'none',
                borderBottom: `1px solid ${border}`, cursor: 'pointer', fontFamily: 'var(--font-sans)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <div style={{
                  width: 36, height: 36, borderRadius: 10, flexShrink: 0,
                  background: UI.buttonBg1, border: `1px solid ${border}`,
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                }}>
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke={ink} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d="M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z"/><path d="M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z"/></svg>
                </div>
                <div style={{ textAlign: 'left' }}>
                  <div className="tx-title" style={{ fontSize: 'var(--type-mono-size)', fontWeight: 600, color: ink }}>Wine Terms</div>
                  <div style={{ fontSize: 'var(--type-ui-label-size)', color: muted, marginTop: 2 }}>Soils, climate &amp; vineyard vocabulary</div>
                </div>
              </div>
              <Chevron open={sections.terms} size={13} />
            </button>
            {sections.terms && <TermsSection />}

            {/* About accordion */}
            <div>
              <button
                onClick={() => toggleSection('about')}
                aria-expanded={sections.about}
                className={`tx-row${sections.about ? ' is-active' : ''}`}
                style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  width: '100%', padding: '13px 16px', background: 'none', border: 'none',
                  borderBottom: sections.about ? `1px solid ${border}` : 'none',
                  cursor: 'pointer', fontFamily: 'var(--font-sans)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <div style={{
                    width: 36, height: 36, borderRadius: 10, flexShrink: 0,
                    background: UI.buttonBg2, border: `1px solid ${border}`,
                    display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 'var(--type-display-italic-size)',
                  }}>ℹ️</div>
                  <div style={{ textAlign: 'left' }}>
                    <div className="tx-title" style={{ fontSize: 'var(--type-mono-size)', fontWeight: 600, color: ink }}>{isMobile ? 'About' : 'About & Legend'}</div>
                    <div style={{ fontSize: 'var(--type-ui-label-size)', color: muted, marginTop: 2 }}>{isMobile ? 'What’s mapped and data sources' : 'Data sources & map key'}</div>
                  </div>
                </div>
                <Chevron open={sections.about} size={13} />
              </button>
              {sections.about && <AboutSection totalAcres={acresData?.total} />}
            </div>
          </div>

          {/* ── Panel 1: List view ── */}
          <div style={{ width: '25%', height: '100%', overflow: 'hidden', flexShrink: 0, display: 'flex', flexDirection: 'column' }}>
            {panel1Type === 'winery' ? (
              <WineriesSection
                listings={listings}
                listingFilterMode={listingFilterMode}
                onListingFilterModeChange={onListingFilterModeChange}
                vineyardRecidSet={vineyardRecidSet}
                insideIds={insideIds}
                selectedAva={selectedAva}
                onListingClick={handleListingClick}
                onListingHover={(l) => mapRef.current?.hoverListing(l)}
                vineyardFilterResult={vineyardFilterResult}
              />
            ) : (
              <AvaListView
                selectedAva={selectedAva}
                onAvaClick={handleAvaClick}
                onAvaHover={(slug) => mapRef.current?.hoverAva(slug)}
              />
            )}
          </div>

          {/* ── Panel 2: Detail view ── */}
          <div style={{ width: '25%', height: '100%', overflowY: 'auto', flexShrink: 0, display: 'flex', flexDirection: 'column' }}>
            {/* Desktop names the AVA in a badge on the map; a phone has no room there */}
            {isMobile && panel2Type === 'ava' && detailAva && (
              <div className="map-glass" style={{
                position: 'sticky', top: 0, zIndex: 3, flexShrink: 0, padding: '12px 16px 10px',
                background: 'var(--sticky-surface, var(--color-parchment))', borderBottom: `1px solid ${border}`,
                fontSize: 'var(--type-display-italic-size)', fontWeight: 700, color: ink, lineHeight: 1.2,
              }}>
                {detailAva.name}
              </div>
            )}
            {panel2Type === 'ava' && detailAva && (
              <AvaDetailView
                ava={detailAva}
                listings={listings}
                insideIds={insideIds}
                vineyardRecidSet={vineyardRecidSet}
                mappedAcres={acresData?.avas?.[detailAva.slug]}
                climateYear={climateYear}
                onClimateYearChange={onClimateYearChange}
                vintageMapActive={activeLayer === 'gdd_vintage'}
                onShowVintageMap={() => onLayerChange?.('gdd_vintage')}
                activeLayer={activeLayer}
                onLayerChange={onLayerChange}
                onListingClick={handleListingClick}
                onListingHover={(l) => mapRef.current?.hoverListing(l)}
              />
            )}
            {panel2Type === 'winery' && detailWinery && (
              <WineryDetailView
                listing={detailWinery}
                selectedVineyards={selectedVineyards}
                parcelTopoStats={parcelTopoStats}
                focusedVineyard={focusedVineyard}
                onVineyardHover={onVineyardHover}
                onVineyardSelect={onVineyardSelect}
                onViewAllVineyards={onViewAllVineyards}
                onParcelClick={handleParcelClick}
                activeLayer={activeLayer}
                onLayerChange={onLayerChange}
              />
            )}
          </div>

          {/* ── Panel 3: Parcel blocks ── */}
          <div style={{ width: '25%', height: '100%', overflowY: 'auto', flexShrink: 0, display: 'flex', flexDirection: 'column' }}>
            {detailParcel && (
              <ParcelBlockView
                parcel={detailParcel}
                onBack={() => setViewStack(prev => prev.slice(0, -1))}
                onVineyardHover={onVineyardHover}
                onViewAllVineyards={onViewAllVineyards}
              />
            )}
          </div>

        </div>
      </div>
    </div>
    </>
  );
}
