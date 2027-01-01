import { useEffect, useRef, useState, useCallback, useMemo, forwardRef, useImperativeHandle } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Protocol } from 'pmtiles';

// Register pmtiles:// protocol with MapLibre (must happen before any map is created)
const pmtilesProtocol = new Protocol();
maplibregl.addProtocol('pmtiles', pmtilesProtocol.tile.bind(pmtilesProtocol));
import ClimateMapLayer from './ClimateMapLayer';
import TopographyLayer from './TopographyLayer';
import EarthLayer from './EarthLayer';
import MapControls from './MapControls';
import { UserLocationPin, NearbyVineyards } from './UserLocation';
import { readLocationOff, useUserLocation, writeLocationOff } from '../lib/useUserLocation';
import { NEARBY_M, nearestVineyards } from '../lib/nearbyVineyards';
import CameraDebug from './CameraDebug';
import TerroirDataChips from '@terranthro/shared/components/TerroirDataChips.jsx';
import TerroirFactRows from './TerroirFactRows';
import { terroirFactRows } from '../lib/terroirFacts';
import ClimateVintages from './climate/ClimateVintages';
import TermHelp from './TermHelp';
import { TERROIR_TERM_IDS, VINTAGE_TERM_IDS } from '../config/wineTerms';
import HoverPill from './map/HoverPill';
import { REGION_AVAS, TOPO_LAYER_TYPES } from '../config/topographyConfig';
import { EARTH_LAYER_TYPES, TERROIR_CLASS_COLORS, isEarthLayer } from '../config/earthLayersConfig';
import { CLIMATE_MAP_LAYERS, VINTAGE_LAST_YEAR, climateLegend, isClimateMapLayer } from '../config/climateMapConfig';
import { VINEYARD_THEMES, overlayContrastColor } from '../config/vineyardThemes';
import { placeBelowVineyards } from '../lib/mapLayerOrder';
import { ASSOCIATION, REGION_BOUNDARY_FILE } from '../config/regionConfig';
import { FLY_PRESETS, flyToAva, flyToCoords, flyToVineyardBounds, flyToWillamette, flyToIntro, regionCamera, WV_BOUNDS, moveAndSettle } from '../config/flyTo';
import { alpha, border, crimson, ink, MAP_GLASS, muted, parchment, TOKENS, TYPE } from '@terranthro/shared/styles/tokens.js';
import { buildOutsideMask, getVineyardFeatureBounds } from '../lib/vineyardBounds';
import {
  buildPassiveReferenceVineyardFilter,
} from '../lib/datasetFilters';
import Icon from '@terranthro/shared/components/Icon.jsx';

// In dev, always use relative API paths through the Vite proxy.
// In production, use VITE_API_BASE_URL if provided.
const API_BASE = import.meta.env.DEV
  ? ''
  : (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');
const API_HEADERS = import.meta.env.VITE_INTERNAL_API_KEY
  ? { 'x-api-key': import.meta.env.VITE_INTERNAL_API_KEY }
  : {};
const MAPTILER_KEY = import.meta.env.VITE_MAPTILER_KEY;
// Vineyard reference layer is served as live Mapbox Vector Tiles straight from
// PostGIS (ST_AsMVT) — so DB edits appear on the map with no tile regeneration.
// Same endpoint in dev and prod; the API key (if any) is injected via the map's
// transformRequest below.
// MapLibre fetches tiles from a worker, which cannot resolve a root-relative
// URL, so the origin is always spelled out. In dev API_BASE is '' (Vite proxies
// /api), which previously left this relative and broke vineyard tiles locally.
const VINEYARD_TILES_URL =
  `${API_BASE || (typeof window !== 'undefined' ? window.location.origin : '')}/api/vineyards/tiles/{z}/{x}/{y}?association=${ASSOCIATION}`;
const FALLBACK_STYLE = {
  version: 8,
  sources: {
    esriWorldImagery: {
      type: 'raster',
      tiles: ['https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
      tileSize: 256,
      attribution: 'Sources: Esri, Maxar, Earthstar Geographics, and the GIS User Community',
    },
  },
  layers: [
    {
      id: 'esri-world-imagery',
      type: 'raster',
      source: 'esriWorldImagery',
      minzoom: 0,
      maxzoom: 19,
    },
  ],
};
const MAP_STYLE = MAPTILER_KEY
  ? `https://api.maptiler.com/maps/019d98dc-0865-7ac5-a184-a072f37b9509/style.json?key=${MAPTILER_KEY}`
  : FALLBACK_STYLE;

// ── Vineyard parcel data (fetched at map load, indexed here at runtime) ──
// Keyed by winery_id (organization id) → array of GeoJSON Feature objects
// so a single organization can map to multiple parcels. Statewide, growers
// have no WVWA recid, so everything here keys on the organization id.
// Populated from /api/vineyards/parcels during map load.
let VINEYARD_BY_ORG = {};
let LINKED_VINEYARD_BY_ORG = {};
let ALL_VINEYARDS = [];             // every vineyard feature, for "Near you"
let VINEYARD_FEATURES_BY_NAME = {}; // keyed by normalized vineyard_name → [feature, ...]
let VINEYARD_ALL_BY_NAME = {};      // keyed by normalized vineyard_name → [feature, ...] (all datasets)

function getVineyardNameFromProperties(properties = {}) {
  return properties.vineyard_name || properties.Vineyard_Name || properties.A1_VineyardName || '';
}

// White AVA boundary lines. Half strength so they frame the vineyards
// without competing with them; the blue hover outline stays at full.
const AVA_LINE_OPACITY = 0.5;

function normalizeVineyardName(name) {
  return (typeof name === 'string' ? name : '').trim().toLowerCase();
}

// A vineyard with no linked winery (an independent grower) opens in the same
// sidebar panel as a winery, standing in as a "listing" whose only vineyard is
// itself. Its parcels are registered under the pseudo id in VINEYARD_BY_ORG so
// the selection, highlight and "view all" code paths work unchanged.
function vineyardOnlyListing(name, props = {}) {
  const key = normalizeVineyardName(name);
  const id = `vineyard:${key}`;
  VINEYARD_BY_ORG[id] = VINEYARD_ALL_BY_NAME[key] || [];
  const owner = String(props.vineyard_org || '').trim();
  return {
    id,
    title: name,
    vineyardOnly: true,
    owner: owner && !['unknown', '?', '??'].includes(owner.toLowerCase()) ? owner : null,
  };
}

// Layers a tap can land on and still count as "on a vineyard".
const VINEYARD_CLICK_HIT_LAYERS = ['vineyards-linked-fill', 'vineyards-reference-passive-fill'];

/** How many distinct vineyards a set of parcels covers (parcels ≠ vineyards). */
function countVineyardGroups(features = []) {
  const names = new Set();
  let unnamed = 0;
  for (const f of features) {
    const key = normalizeVineyardName(getVineyardNameFromProperties(f?.properties || {}));
    if (key) names.add(key); else unnamed += 1;
  }
  return names.size + unnamed;
}

// ── Listing categories ────────────────────────────────────────────────────
export const LISTING_CATEGORIES = {
  hotel:      { label: 'Hotel / Inn',        color: TOKENS.amber, icon: 'bed' },
  restaurant: { label: 'Restaurant / Dining', color: TOKENS.vividGreen, icon: 'utensils' },
  tasting:    { label: 'Tasting Room',        color: TOKENS.violet, icon: 'wine' },
  winery:     { label: 'Winery / Vineyard',   color: crimson, icon: 'grapes' },
  other:      { label: 'Other',               color: muted, icon: 'pin' },
};

const UI = {
  white: parchment,
  panelBg: alpha(TOKENS.ink, 0.92),
  panelBorder: alpha(TOKENS.parchment, 0.12),
  panelShadow: alpha(TOKENS.ink, 0.45),
  panelDivider: alpha(TOKENS.parchment, 0.08),
  tabActiveBg: alpha(TOKENS.parchment, 0.06),
  tabActiveText: alpha(TOKENS.parchment, 0.95),
  tabIdleText: alpha(TOKENS.parchment, 0.4),
  closeBtnBg: alpha(TOKENS.ink, 0.7),
  closeBtnBorder: alpha(TOKENS.parchment, 0.15),
  closeBtnText: alpha(TOKENS.parchment, 0.7),
  scrollbar: alpha(TOKENS.parchment, 0.15),
  cardBg: alpha(TOKENS.parchment, 0.06),
  cardBorder: alpha(TOKENS.parchment, 0.08),
  labelText: alpha(TOKENS.parchment, 0.4),
  valueText: alpha(TOKENS.parchment, 0.85),
  titleText: alpha(TOKENS.parchment, 0.95),
  bodyText: alpha(TOKENS.parchment, 0.6),
  sectionLabel: alpha(TOKENS.parchment, 0.35),
  vineyardAccent: TOKENS.vividGreen,
  vineyardAccentSoft: alpha(TOKENS.vividGreen, 0.12),
  vineyardAccentBorder: alpha(TOKENS.vividGreen, 0.35),
  vineyardAccentMuted: alpha(TOKENS.vividGreen, 0.5),
  hoverAccent: TOKENS.interactive,
  hoverAccentSoft: alpha(TOKENS.interactive, 0.1),
  hoverAccentBorder: TOKENS.interactive,
  hoverAccentMuted: alpha(TOKENS.interactive, 0.9),
  subtleDivider: alpha(TOKENS.parchment, 0.06),
  faintText: alpha(TOKENS.parchment, 0.45),
  cardTextStrong: alpha(TOKENS.parchment, 0.9),
  blockBg: alpha(TOKENS.parchment, 0.03),
  blockBorder: alpha(TOKENS.parchment, 0.1),
  spinnerBorder: alpha(TOKENS.parchment, 0.15),
  spinnerTop: alpha(TOKENS.parchment, 0.9),
  devGroupBg: alpha(TOKENS.ink, 0.8),
  devGroupBorder: alpha(TOKENS.parchment, 0.14),
  devPanelBg: alpha(TOKENS.ink, 0.84),
  devPanelBorder: alpha(TOKENS.parchment, 0.2),
  devPanelShadow: alpha('black', 0.34),
  devPanelText: alpha(TOKENS.parchment, 0.96),
  devHeaderBorder: alpha(TOKENS.parchment, 0.14),
  devButtonBorder: alpha(TOKENS.parchment, 0.2),
  devButtonText: alpha(TOKENS.parchment, 0.84),
  devResetBg: alpha(TOKENS.parchment, 0.08),
  devResetText: alpha(TOKENS.parchment, 0.92),
  // Map chrome — raw atmospheric/earth-tone values not derivable from tokens
  // audit-ignore-start map-chrome-atmosphere
  mapContainerBg: 'black',
  popupLabelColor: '#1e293b',
  // audit-ignore-end
};

// MapLibre paint properties require concrete color values, not CSS var() tokens.
const MAP_PARCHMENT = '#FFFFFF';
const MAP_AMBER = '#C28A3A';
const toMapLibreColor = (color, fallback) => (
  typeof color === 'string' && color.startsWith('var(') ? fallback : color
);

// ── Vineyard identity colors ────────────────────────────────────────────────
// Statewide (OWB): every vineyard with an owner on record gets one of these 15
// palette slots, assigned by geographic graph-colouring in the data pipeline
// (assign-vineyard-colors.py --scope all) so no two neighbouring vineyards
// share a slot. The `color_index` property (0..14) carries the slot; -1 means
// "no slot". Named vineyards with no owner are grey, unnamed parcels white.
// Blues are in the palette because the highlight is a stripe pattern, not a
// blue outline. The WVWA map has its own, member-only colouring (scope wvwa).
// audit-ignore-start map-chrome-atmosphere
export const VINEYARD_PALETTE = [
  '#E58606', '#5D69B1', '#52BCA3', '#99C945', '#CC61B0',
  '#24796C', '#DAA51B', '#2F8AC4', '#764E9F', '#ED645A',
  '#CC3A8E', '#8B5E3C', '#7B2D43', '#1D3F8F', '#3FC1D0',
];
// Owned vineyard the colouring run hasn't reached yet (no 'all' row).
export const VINEYARD_OWNED = '#7FAE4E';
export const VINEYARD_GREY = '#ABABAB';   // named, no owner on record
export const VINEYARD_WHITE = '#FFFFFF';  // unnamed — "help us name it" (plain white)
// Highlight: white diagonal stripes (with a thin dark edge so they read on
// white vineyards too) plus a white outline mark the vineyard being hovered or
// opened. White also traces all of a winery's vineyards on its page.
export const VINEYARD_STRIPE = '#FFFFFF';
export const VINEYARD_STRIPE_EDGE = 'rgba(20, 20, 20, 0.55)';
export const VINEYARD_OUTLINE_WHITE = '#FFFFFF';
// The open vineyard, and the one hovered in the winery panel (--color-interactive)
export const VINEYARD_OUTLINE_BLUE = '#2E9BFF';

/**
 * Put features in the hovered-vineyard source. While anything is hovered the
 * open vineyard's blue border steps aside, so only one vineyard is ever blue;
 * it comes back as soon as the hover ends.
 */
function setHoveredVineyards(map, features) {
  const src = map?.getSource?.('vineyards-hovered');
  if (!src) return false;
  src.setData({ type: 'FeatureCollection', features: features || [] });
  if (map.getLayer('vineyards-focused-line')) {
    map.setPaintProperty('vineyards-focused-line', 'line-opacity', features?.length ? 0 : 1);
  }
  return true;
}
// audit-ignore-end

/**
 * MapLibre fill-color expression for the vineyard reference layer:
 *   color_index >= 0              → palette slot
 *   else, empty/absent name       → white (unnamed)
 *   else, owner on record         → vine green (awaiting a palette slot)
 *   else                          → grey (named, no owner)
 */
function buildVineyardFillColorExpression() {
  const match = ['match', ['get', 'color_index']];
  VINEYARD_PALETTE.forEach((hex, i) => { match.push(i, hex); });
  match.push(VINEYARD_GREY); // out-of-range index falls back to grey
  return [
    'case',
    ['>=', ['coalesce', ['get', 'color_index'], -1], 0], match,
    ['==', ['coalesce', ['get', 'vineyard_name'], ''], ''], VINEYARD_WHITE,
    ['boolean', ['get', 'is_member'], false], VINEYARD_OWNED,
    VINEYARD_GREY,
  ];
}

// Shared listing hover/selection accent — used by the on-map dot/glow paint
// AND the bottom-center HoverPill so both stay visually linked.
// audit-ignore-start map-chrome-atmosphere
export const LISTING_HOVER_COLOR = '#38BDF8';
// audit-ignore-end

export const LISTING_FILTER_MODES = {
  allWineries: 'allWineries',
  withVineyardPolygons: 'withVineyardPolygons',
  withoutVineyardPolygons: 'withoutVineyardPolygons',
  noVineyardsVisualized: 'noVineyardsVisualized',
  noWineriesVisualized: 'noWineriesVisualized',
};

export const LISTING_SYMBOLOGY_PRESETS = {
  estateMinimal: 'estateMinimal',
  topoModern: 'topoModern',
  heritagePremium: 'heritagePremium',
};

const LISTING_SYMBOLOGY_OPTIONS = [];

// audit-ignore-start centralized-listing-symbology
const LISTING_SYMBOLOGY_PALETTES = {
  [LISTING_SYMBOLOGY_PRESETS.estateMinimal]: {
    markerFillColor: '#304437',
    markerStrokeColor: 'rgba(255,255,255,0.82)',
    markerTextColor: '#F5EFE3',
    markerTextHaloColor: 'rgba(16,22,18,0.42)',
    focusAccentColor: '#6FB78D',
  },
  [LISTING_SYMBOLOGY_PRESETS.topoModern]: {
    markerFillColor: '#255A73',
    markerStrokeColor: 'rgba(235,246,252,0.86)',
    markerTextColor: '#EDF8FF',
    markerTextHaloColor: 'rgba(16,38,49,0.44)',
    focusAccentColor: '#38BDF8',
  },
  [LISTING_SYMBOLOGY_PRESETS.heritagePremium]: {
    markerFillColor: '#6A4C2D',
    markerStrokeColor: 'rgba(255,255,255,0.86)',
    markerTextColor: '#FFF6E8',
    markerTextHaloColor: 'rgba(40,26,14,0.44)',
    focusAccentColor: '#B88A4A',
  },
};

const LISTING_SYMBOLOGY_CONFIG = {
  [LISTING_SYMBOLOGY_PRESETS.estateMinimal]: {
    ...LISTING_SYMBOLOGY_PALETTES[LISTING_SYMBOLOGY_PRESETS.estateMinimal],
    markerRadius: ['interpolate', ['linear'], ['zoom'], 10, 5.8, 14, 8.4],
    markerStrokeWidth: 1.6,
  },
  [LISTING_SYMBOLOGY_PRESETS.topoModern]: {
    ...LISTING_SYMBOLOGY_PALETTES[LISTING_SYMBOLOGY_PRESETS.topoModern],
    markerRadius: ['interpolate', ['linear'], ['zoom'], 10, 5.7, 14, 8.2],
    markerStrokeWidth: 1.6,
  },
  [LISTING_SYMBOLOGY_PRESETS.heritagePremium]: {
    ...LISTING_SYMBOLOGY_PALETTES[LISTING_SYMBOLOGY_PRESETS.heritagePremium],
    markerRadius: ['interpolate', ['linear'], ['zoom'], 10, 6.2, 14, 8.9],
    markerStrokeWidth: 1.7,
  },
};
// audit-ignore-end centralized-listing-symbology

const DEFAULT_LISTING_SYMBOLOGY = LISTING_SYMBOLOGY_PRESETS.topoModern;
const LISTING_BASE_LAYER_IDS = [
  'listings-unclustered',
];


function getListingSymbologyConfig(preset) {
  return LISTING_SYMBOLOGY_CONFIG[preset] || LISTING_SYMBOLOGY_CONFIG[DEFAULT_LISTING_SYMBOLOGY];
}

function removeListingsBaseLayersAndSource(map) {
  for (const layerId of LISTING_BASE_LAYER_IDS) {
    if (map.getLayer(layerId)) map.removeLayer(layerId);
  }
  if (map.getSource('listings')) map.removeSource('listings');
}

// True once the style document has loaded, which is all addSource/addLayer
// need. map.isStyleLoaded() also waits on every source's tiles, and with
// streaming satellite/terrain tiles it can stay false indefinitely.
function isStyleReady(map) {
  return !!map?.style?._loaded;
}

// Tasting-room dots start hidden; the map key's "Tasting rooms" switch shows
// them. Hidden by filter, not visibility, because several effects own the
// marker layers' visibility (intro, filters, dev toggles).
const TASTING_ROOMS_HIDDEN_FILTER = ['literal', false];

function addListingsSourceAndBaseLayers(map, geojsonData, preset, isVisible, showTastingRooms = false) {
  if (!map || !isStyleReady(map)) return false;
  const config = getListingSymbologyConfig(preset);
  map.addSource('listings', {
    type: 'geojson',
    data: geojsonData,
  });

  map.addLayer({
    id: 'listings-unclustered',
    type: 'circle',
    source: 'listings',
    ...(showTastingRooms ? {} : { filter: TASTING_ROOMS_HIDDEN_FILTER }),
    layout: { visibility: isVisible ? 'visible' : 'none' },
    paint: {
      'circle-color': config.markerFillColor,
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 3.5, 14, 5.5],
      'circle-stroke-width': 1.5,
      // MapLibre needs a literal colour, not a CSS var() token
      'circle-stroke-color': config.markerStrokeColor,
      'circle-opacity': 0.2,
      'circle-stroke-opacity': 0.85,
    },
  });

  return true;
}

function applyListingFocusAccent(map, preset) {
  // accent color is still used by the glow ring circle layers
  const accent = getListingSymbologyConfig(preset).focusAccentColor;

  if (map.getLayer('listings-selected-glow')) {
    map.setPaintProperty('listings-selected-glow', 'circle-stroke-color', accent);
  }
  if (map.getLayer('listings-hovered-glow')) {
    map.setPaintProperty('listings-hovered-glow', 'circle-stroke-color', accent);
  }
}


// Willamette Valley approximate bounding box
// WV_BOUNDS is imported from '../config/flyTo'

// One point per tasting room (migration 036) — a winery can pour in several
// places, and every point carries the organization's id so selecting it
// lights all of them. Organizations with no tasting room have no point.
function listingRoomFeatures(listing, properties) {
  return (listing.rooms || []).map((room) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [room.lng, room.lat] },
    properties: { ...properties, room: room.name || '' },
  }));
}

// Build a GeoJSON FeatureCollection for the listings source, filtered to
// winery records with optional vineyard polygon and AVA restrictions.
function buildListingsGeoJSON(listings, listingFilterMode, vineyardRecidSet, insideIds = null) {
  if (listingFilterMode === LISTING_FILTER_MODES.noWineriesVisualized) {
    return { type: 'FeatureCollection', features: [] };
  }
  const features = listings
    .filter(l => {
      if (l.category !== 'winery') return false;
      if (listingFilterMode === LISTING_FILTER_MODES.withVineyardPolygons && !vineyardRecidSet.has(l.id)) return false;
      if (listingFilterMode === LISTING_FILTER_MODES.withoutVineyardPolygons && vineyardRecidSet.has(l.id)) return false;
      if (insideIds && !insideIds.includes(l.id)) return false;
      return true;
    })
    .flatMap(listing => listingRoomFeatures(listing, {
      id:       listing.id,
      num:      listing.num,
      title:    listing.title,
      category: listing.category,
      color:    LISTING_CATEGORIES[listing.category].color,
      catLabel: LISTING_CATEGORIES[listing.category].label,
    }));
  return { type: 'FeatureCollection', features };
}


// Ordered list of listing layers — always kept on top of AVA boundary layers.
// Vineyard-selected layers sit just below the dot layers so dots are visible
// on top of highlighted parcels.
const LISTING_LAYER_ORDER = [
  'vineyards-reference-line',
  'vineyards-linked-fill',
  'vineyards-linked-line',
  'vineyards-reference-hover-stripes',
  'vineyards-reference-hover-line',
  'vineyards-passive-hover-line',
  'vineyards-selected-fill',
  'vineyards-selected-line',
  'vineyards-hovered-fill',
  'vineyards-focused-line',
  'vineyards-hovered-line',
  'listings-unclustered',
  'listings-hovered-glow',
  'listings-hovered-dot',
  'listings-selected-glow',
  'listings-selected-dot',
];

const LISTING_LAYERS_HIDDEN_IN_VINEYARD_FOCUS = [
  'listings-unclustered',
  'listings-hovered-glow',
  'listings-hovered-dot',
];

const LISTING_MARKER_LAYERS = [
  'listings-unclustered',
  'listings-hovered-glow',
  'listings-hovered-dot',
  'listings-selected-glow',
  'listings-selected-dot',
];

const DEV_LAYER_DEFAULTS = {
  wvMask: true,
  wvBoundary: true,
  avaBoundaries: true,
  vineyardsDundeeChehalem: true,
  vineyardsYC: true,
  vineyardsAdelsheimReference: true,
  vineyardsLinked: true,
  vineyardHighlights: true,
  wineries: true,
  climate: true,
  topography: true,
};

const VINEYARD_HATCH_PATTERN_ID = 'vineyard-diagonal-hatch';
const VINEYARD_STRIPE_PATTERN_ID = 'vineyard-highlight-stripes';

// ── World wine region callout data (shown on rotating globe entrance) ────────
// offset: [x, y] in ems — diagonal values spread labels apart vertically.
// anchor: MapLibre text-anchor — positions the text box edge at the offset point.
const WORLD_WINE_REGIONS = [
  // Europe — stagger vertically so clustered regions don't collide
  { id: 'bordeaux',     name: 'Bordeaux',       country: 'France',        lng: -0.57,  lat: 44.84,  offset: [-2.0, -0.6], anchor: 'right'  },
  { id: 'champagne',    name: 'Champagne',      country: 'France',        lng: 4.03,   lat: 49.05,  offset: [2.0,  0.6],  anchor: 'left'   },
  { id: 'tuscany',      name: 'Tuscany',        country: 'Italy',         lng: 11.25,  lat: 43.45,  offset: [2.0,  0.0],  anchor: 'left'   },
  { id: 'rioja',        name: 'Rioja',          country: 'Spain',         lng: -2.44,  lat: 42.47,  offset: [-2.0, 0.6],  anchor: 'right'  },
  { id: 'douro',        name: 'Douro Valley',   country: 'Portugal',      lng: -7.67,  lat: 41.18,  offset: [-2.0, -0.6], anchor: 'right'  },
  { id: 'mosel',        name: 'Mosel',          country: 'Germany',       lng: 7.05,   lat: 50.00,  offset: [2.0,  -0.6], anchor: 'left'   },
  // North America
  { id: 'napa',         name: 'Napa Valley',    country: 'California',    lng: -122.3, lat: 38.5,   offset: [-2.0, 0.6],  anchor: 'right'  },
  { id: 'walla_walla',  name: 'Walla Walla',    country: 'Washington',    lng: -118.3, lat: 46.1,   offset: [2.0,  0.0],  anchor: 'left'   },
  { id: 'finger_lakes', name: 'Finger Lakes',   country: 'New York',      lng: -76.9,  lat: 42.7,   offset: [2.0,  0.6],  anchor: 'left'   },
  // South America
  { id: 'mendoza',      name: 'Mendoza',        country: 'Argentina',     lng: -68.83, lat: -32.89, offset: [2.0,  0.0],  anchor: 'left'   },
  // Southern Hemisphere
  { id: 'barossa',      name: 'Barossa Valley', country: 'Australia',     lng: 138.90, lat: -34.52, offset: [-2.0, 0.0],  anchor: 'right'  },
  { id: 'capewine',     name: 'Cape Winelands', country: 'South Africa',  lng: 18.97,  lat: -33.92, offset: [2.0,  0.0],  anchor: 'left'   },
  { id: 'marlborough',  name: 'Marlborough',    country: 'New Zealand',   lng: 173.95, lat: -41.51, offset: [-2.0, 0.0],  anchor: 'right'  },
];

function setLayerVisibility(map, layerId, isVisible) {
  if (!map.getLayer(layerId)) return;
  map.setLayoutProperty(layerId, 'visibility', isVisible ? 'visible' : 'none');
}

function ensureVineyardHatchPattern(map) {
  if (map.hasImage(VINEYARD_HATCH_PATTERN_ID)) return;

  const size = 8;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  // Transparent tile with repeated diagonal strokes.
  ctx.clearRect(0, 0, size, size);
  ctx.strokeStyle = 'rgba(165, 165, 165, 0.9)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(-2, 6);
  ctx.lineTo(2, 10);
  ctx.moveTo(2, 2);
  ctx.lineTo(6, 6);
  ctx.moveTo(6, -2);
  ctx.lineTo(10, 2);
  ctx.stroke();

  const image = ctx.getImageData(0, 0, size, size);
  map.addImage(VINEYARD_HATCH_PATTERN_ID, image, { pixelRatio: 2 });
}

// Highlight pattern: bold white diagonal stripes, each with a thin dark edge.
// The tile is drawn at 2x and wraps seamlessly (stripes cross the corners).
function ensureVineyardStripePattern(map) {
  if (map.hasImage(VINEYARD_STRIPE_PATTERN_ID)) return;

  const size = 16;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.clearRect(0, 0, size, size);
  const stripe = (width, color) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    for (const offset of [-size, 0, size]) {
      ctx.moveTo(offset, size);
      ctx.lineTo(offset + size, 0);
    }
    ctx.stroke();
  };
  stripe(6, VINEYARD_STRIPE_EDGE);
  stripe(4, VINEYARD_STRIPE);

  const image = ctx.getImageData(0, 0, size, size);
  map.addImage(VINEYARD_STRIPE_PATTERN_ID, image, { pixelRatio: 2 });
}

function addStripeLayer(map, { id, source }) {
  ensureVineyardStripePattern(map);
  map.addLayer({
    id, type: 'fill', source,
    paint: { 'fill-pattern': VINEYARD_STRIPE_PATTERN_ID, 'fill-opacity': 0.9 },
  });
}

/** Re-raise all listing (+ vineyard-selected) layers to the top of the map stack. */
function raiseListingLayers(map) {
  for (const layerId of LISTING_LAYER_ORDER) {
    if (map.getLayer(layerId)) map.moveLayer(layerId);
  }
}

function raiseBasemapLabelLayers(map, basemapLabelLayerIds = []) {
  for (const layerId of basemapLabelLayerIds) {
    if (map.getLayer(layerId)) map.moveLayer(layerId);
  }
}

function normalizeOverlayAndLabelOrder(map, basemapLabelLayerIds = []) {
  raiseListingLayers(map);
  raiseBasemapLabelLayers(map, basemapLabelLayerIds);
}

// flyToVineyardBounds, flyToAva, flyToCoords, flyToWillamette, flyToIntro
// are imported from '../config/flyTo'.

/**
 * blinkMapLayer — pulse a paint property through a sequence of timed values.
 * beats: [{ delay: ms, value: any }, ...]
 */
/** A highlight outline layer (round joins, single colour). */
function addOutlineLayer(map, { id, source, color, width, opacity = 1 }) {
  map.addLayer({
    id, type: 'line', source,
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': color, 'line-width': width, 'line-opacity': opacity },
  });
}

function blinkMapLayer(map, layerId, property, beats) {
  beats.forEach(({ delay, value }) => {
    setTimeout(() => {
      if (!map || !map.getLayer(layerId)) return;
      try { map.setPaintProperty(layerId, property, value); } catch { /* ignore */ }
    }, delay);
  });
}

function setListingVisibilityForVineyardFocus(map, isFocused) {
  const visibility = isFocused ? 'none' : 'visible';
  for (const layerId of LISTING_LAYERS_HIDDEN_IN_VINEYARD_FOCUS) {
    if (map.getLayer(layerId)) {
      map.setLayoutProperty(layerId, 'visibility', visibility);
    }
  }
}

function setListingVisibilityForIntro(map, isIntroComplete) {
  const visibility = isIntroComplete ? 'visible' : 'none';
  for (const layerId of LISTING_MARKER_LAYERS) {
    if (map.getLayer(layerId)) {
      map.setLayoutProperty(layerId, 'visibility', visibility);
    }
  }
}

function setListingVisualizationVisibility(map, isVisible) {
  const visibility = isVisible ? 'visible' : 'none';
  for (const layerId of LISTING_MARKER_LAYERS) {
    if (map.getLayer(layerId)) {
      map.setLayoutProperty(layerId, 'visibility', visibility);
    }
  }
}

function setListingSoftFocus(map, isSoftFocused) {
  const unclusteredOpacity = isSoftFocused ? 0.24 : 0.92;
  const unclusteredStrokeOpacity = isSoftFocused ? 0.3 : 0.55;
  const unclusteredNumOpacity = isSoftFocused ? 0.32 : 1;
  const hoveredGlowOpacity = isSoftFocused ? 0.22 : 0.22;
  const hoveredDotOpacity = isSoftFocused ? 0.3 : 0.3;
  const hoveredNumOpacity = isSoftFocused ? 0.38 : 1;
  const hoveredGlowRadius = ['interpolate', ['linear'], ['zoom'], 10, 10, 14, 14];
  const hoveredGlowStrokeWidth = 1.5;
  const hoveredDotRadius = ['interpolate', ['linear'], ['zoom'], 9, 4, 14, 6];
  const hoveredDotStrokeWidth = 1;

  if (map.getLayer('listings-unclustered')) {
    map.setPaintProperty('listings-unclustered', 'circle-opacity', unclusteredOpacity);
    map.setPaintProperty('listings-unclustered', 'circle-stroke-opacity', unclusteredStrokeOpacity);
  }
  if (map.getLayer('listings-unclustered-num')) {
    map.setPaintProperty('listings-unclustered-num', 'text-opacity', unclusteredNumOpacity);
  }
  if (map.getLayer('listings-hovered-glow')) {
    map.setPaintProperty('listings-hovered-glow', 'circle-radius', hoveredGlowRadius);
    map.setPaintProperty('listings-hovered-glow', 'circle-stroke-width', hoveredGlowStrokeWidth);
    map.setPaintProperty('listings-hovered-glow', 'circle-stroke-opacity', hoveredGlowOpacity);
  }
  if (map.getLayer('listings-hovered-dot')) {
    map.setPaintProperty('listings-hovered-dot', 'circle-radius', hoveredDotRadius);
    map.setPaintProperty('listings-hovered-dot', 'circle-stroke-width', hoveredDotStrokeWidth);
    map.setPaintProperty('listings-hovered-dot', 'circle-opacity', hoveredDotOpacity);
  }
  if (map.getLayer('listings-hovered-num')) {
    map.setPaintProperty('listings-hovered-num', 'text-opacity', hoveredNumOpacity);
  }
}

// ── Vineyard overview stroke ──────────────────────────────────────────────
// At the statewide opening zoom a block is about a pixel across, so its fill
// alone is too faint to see. A stroke in the fill colour thickens every block
// into a readable speck (the tile route pads sub-pixel blocks to a pixel) and
// fades out as the fills take over. `k` lets soft focus / filters hush it.
const vineyardOverviewLineOpacity = (k = 1) => [
  'interpolate', ['linear'], ['zoom'],
  5, 0.95 * k, 9.5, 0.9 * k, 11, 0.4 * k, 11.8, 0,
];

function setVineyardOverviewStrength(map, k) {
  if (map.getLayer('vineyards-overview-line')) {
    map.setPaintProperty('vineyards-overview-line', 'line-opacity', vineyardOverviewLineOpacity(k));
  }
}

// ── Outline-only vineyards ────────────────────────────────────────────────
// "Outline only" keeps vineyards-reference-fill (it is the hover/click target)
// but makes it transparent; vineyards-outline-line draws each block's border in
// the colour the fill would have had. Every writer of the reference fill's
// opacity goes through setReferenceFillOpacity so outline mode always wins.
const vineyardOutlineOnly = new WeakMap(); // map → boolean

function setReferenceFillOpacity(map, opacity) {
  if (!map.getLayer('vineyards-reference-fill')) return;
  map.setPaintProperty('vineyards-reference-fill', 'fill-opacity', vineyardOutlineOnly.get(map) ? 0 : opacity);
}

function setVineyardOutlineOpacity(map, opacity) {
  if (map.getLayer('vineyards-outline-line')) map.setPaintProperty('vineyards-outline-line', 'line-opacity', opacity);
}

function setVineyardReferenceSoftFocus(map, isSoftFocused) {
  // A selected winery is its own highlight; the statewide specks would compete.
  // Fully off, not just faint: zooming out to frame a spread-out winery crosses
  // below zoom 11.8 where these thick strokes take over, and even a faint
  // stroke there made the neighbours read brighter than their 9% fills.
  setVineyardOverviewStrength(map, isSoftFocused ? 0 : 1);
  // Identity-color fill: keep the palette clearly visible when bright. With one
  // winery selected the neighbours drop to a whisper — still readable as "there
  // is a vineyard here", but with no hue left to compete with the selection.
  const referenceFillOpacity = isSoftFocused ? 0.09 : 0.82;
  const referenceLineOpacity = isSoftFocused ? 0.12 : 0.55;
  // passive-fill is now an invisible hit-target only; keep it barely-there.
  const passiveFillOpacity = 0.01;
  const passivePatternOpacity = isSoftFocused ? 0.02 : 0.2;
  const passiveLineOpacity = isSoftFocused ? 0.05 : 0.34;
  const passiveLineWidth = isSoftFocused ? 0.5 : 0.85;
  // Green linked line retired (membership shown by fill color now).
  const linkedLineOpacity = 0;
  // Linked fill is a near-invisible pointer hit-target only.
  const linkedFillOpacity = 0.01;
  const hoverLineOpacity = isSoftFocused ? 0.35 : 1;
  const passiveHoverLineOpacity = isSoftFocused ? 0.22 : 0.7;
  const referenceLineWidth = isSoftFocused ? 0.6 : 0.8;
  const linkedLineWidth = isSoftFocused ? 0.6 : 1.4;
  const hoverLineWidth = isSoftFocused ? 2.0 : 3.0;
  const passiveHoverLineWidth = isSoftFocused ? 1.6 : 2.8;
  const referenceLineColor = '#FFFFFF';
  const passiveLineColor = '#FFFFFF';
  const linkedLineColor = isSoftFocused ? '#D2DDD5' : '#3FAF79';
  const linkedFillColor = '#22C55E';

  setReferenceFillOpacity(map, referenceFillOpacity);
  setVineyardOutlineOpacity(map, isSoftFocused ? 0.15 : 1);
  if (map.getLayer('vineyards-reference-line')) {
    map.setPaintProperty('vineyards-reference-line', 'line-color', referenceLineColor);
    map.setPaintProperty('vineyards-reference-line', 'line-width', referenceLineWidth);
    map.setPaintProperty('vineyards-reference-line', 'line-opacity', referenceLineOpacity);
  }
  if (map.getLayer('vineyards-reference-passive-fill')) {
    map.setPaintProperty('vineyards-reference-passive-fill', 'fill-opacity', passiveFillOpacity);
  }
  // The data-theme outline traces every vineyard, so it has to hush too or the
  // muted neighbours keep their shapes at full strength.
  if (map.getLayer('vineyards-theme-line')) {
    map.setPaintProperty('vineyards-theme-line', 'line-opacity', isSoftFocused ? 0.12 : 1);
  }
  if (map.getLayer('vineyards-reference-passive-hatch')) {
    map.setPaintProperty('vineyards-reference-passive-hatch', 'fill-opacity', passivePatternOpacity);
  }
  if (map.getLayer('vineyards-reference-passive-line')) {
    map.setPaintProperty('vineyards-reference-passive-line', 'line-color', passiveLineColor);
    map.setPaintProperty('vineyards-reference-passive-line', 'line-width', passiveLineWidth);
    map.setPaintProperty('vineyards-reference-passive-line', 'line-opacity', passiveLineOpacity);
  }
  if (map.getLayer('vineyards-linked-line')) {
    map.setPaintProperty('vineyards-linked-line', 'line-color', linkedLineColor);
    map.setPaintProperty('vineyards-linked-line', 'line-width', linkedLineWidth);
    map.setPaintProperty('vineyards-linked-line', 'line-opacity', linkedLineOpacity);
  }
  if (map.getLayer('vineyards-linked-fill')) {
    map.setPaintProperty('vineyards-linked-fill', 'fill-color', linkedFillColor);
    map.setPaintProperty('vineyards-linked-fill', 'fill-opacity', linkedFillOpacity);
  }
  // Inside a winery the vineyard view has no fills at all: a hovered card is
  // marked by its outline alone. Outside (e.g. the touch preview) it keeps its stripes.
  if (map.getLayer('vineyards-hovered-fill')) {
    map.setPaintProperty('vineyards-hovered-fill', 'fill-opacity', isSoftFocused ? 0 : 0.9);
  }
  // Inside a winery a hovered vineyard is blue, like the open one it stands in
  // for; a single polygon hovered in the polygon list stays yellow.
  if (map.getLayer('vineyards-hovered-line')) {
    map.setPaintProperty('vineyards-hovered-line', 'line-color', [
      'case', ['boolean', ['get', 'polygon_hover'], false], '#F5C518',
      isSoftFocused ? VINEYARD_OUTLINE_BLUE : VINEYARD_OUTLINE_WHITE,
    ]);
  }
  if (map.getLayer('vineyards-reference-hover-line')) {
    map.setPaintProperty('vineyards-reference-hover-line', 'line-width', hoverLineWidth);
    map.setPaintProperty('vineyards-reference-hover-line', 'line-opacity', hoverLineOpacity);
  }
  if (map.getLayer('vineyards-passive-hover-line')) {
    map.setPaintProperty('vineyards-passive-hover-line', 'line-width', passiveHoverLineWidth);
    map.setPaintProperty('vineyards-passive-hover-line', 'line-opacity', passiveHoverLineOpacity);
  }
}

/**
 * Run `fn` once the map style is ready to accept paint/layout writes.
 *
 * Soft-focus writes used to be guarded by a bare `isStyleLoaded()` check and
 * silently dropped when the style wasn't ready (e.g. mid-flyTo). That left the
 * reference vineyards stuck dimmed after leaving a winery. Deferring to the
 * next `idle` guarantees the write always lands.
 */
function runWhenStyleReady(map, fn) {
  if (!map) return;
  if (map.isStyleLoaded?.()) { fn(); return; }
  map.once('idle', () => fn());
}

/**
 * Dim the reference vineyard layers behind an active vineyard filter so the
 * crimson `vineyards-matched-*` overlay reads against a hushed background.
 * Opacity-only — callers reset colors/widths via setVineyardReferenceSoftFocus
 * first so this can layer cleanly on top of either visual state.
 */
function applyVineyardFilterDim(map) {
  setVineyardOverviewStrength(map, 0.2);
  setReferenceFillOpacity(map, 0.12);
  setVineyardOutlineOpacity(map, 0.25);
  if (map.getLayer('vineyards-reference-line'))          map.setPaintProperty('vineyards-reference-line', 'line-opacity', 0.18);
  if (map.getLayer('vineyards-reference-passive-fill'))  map.setPaintProperty('vineyards-reference-passive-fill', 'fill-opacity', 0.01);
  if (map.getLayer('vineyards-reference-passive-hatch')) map.setPaintProperty('vineyards-reference-passive-hatch', 'fill-opacity', 0.07);
  if (map.getLayer('vineyards-reference-passive-line'))  map.setPaintProperty('vineyards-reference-passive-line', 'line-opacity', 0.12);
  if (map.getLayer('vineyards-linked-fill'))             map.setPaintProperty('vineyards-linked-fill', 'fill-opacity', 0.012);
  if (map.getLayer('vineyards-linked-line'))             map.setPaintProperty('vineyards-linked-line', 'line-opacity', 0.32);
}

/**
 * Single authority for how the reference ("all") vineyards are emphasized.
 *
 * Precedence:
 *   1. filters active  → bright baseline reset, then filter-dim (filters win)
 *   2. scope 'winery'  → heavy soft-focus so only the selected winery reads
 *   3. otherwise       → bright; every vineyard visible
 *
 * `scope` is derived from the sidebar's current page level, so there is exactly
 * one input deciding bright-vs-dimmed instead of several racing writers.
 */
function applyVineyardEmphasis(map, { scope, filtersActive }) {
  if (!map || !map.getLayer?.('vineyards-reference-fill')) return;
  if (filtersActive) {
    setVineyardReferenceSoftFocus(map, false);
    applyVineyardFilterDim(map);
  } else {
    setVineyardReferenceSoftFocus(map, scope === 'winery');
  }
}

// The statewide ("reference") vineyard layers: everything except the open
// winery's own vineyards (vineyards-selected/-hovered/-focused). The "Hidden"
// theme switches these off. Filter matches (vineyards-matched-*) stay, since a
// filter is an explicit request to see those vineyards; vineyards-outline-line
// is handled by the outline-mode effect.
const REFERENCE_VINEYARD_LAYERS = [
  'vineyards-overview-line',
  'vineyards-reference-fill',
  'vineyards-theme-line',
  'vineyards-reference-passive-fill',
  'vineyards-linked-fill',
  'vineyards-linked-line',
  'vineyards-reference-hover-stripes',
  'vineyards-reference-hover-line',
  'vineyards-passive-hover-line',
];

function hideReferenceVineyards(map) {
  for (const layerId of REFERENCE_VINEYARD_LAYERS) {
    if (map.getLayer(layerId)) map.setLayoutProperty(layerId, 'visibility', 'none');
  }
}

function setVineyardVisualizationVisibility(map, isVisible) {
  const visibility = isVisible ? 'visible' : 'none';
  const vineyardLayerIds = [
    'vineyards-overview-line',
    'vineyards-reference-fill',
    'vineyards-reference-line',
    'vineyards-reference-passive-fill',
    'vineyards-reference-passive-hatch',
    'vineyards-reference-passive-line',
    'vineyards-linked-fill',
    'vineyards-linked-line',
    'vineyards-reference-hover-stripes',
    'vineyards-reference-hover-line',
    'vineyards-passive-hover-line',
    'vineyards-selected-fill',
    'vineyards-selected-line',
    'vineyards-hovered-fill',
    'vineyards-focused-line',
    'vineyards-hovered-line',
  ];
  for (const layerId of vineyardLayerIds) {
    if (map.getLayer(layerId)) {
      map.setLayoutProperty(layerId, 'visibility', visibility);
    }
  }
}

/**
 * Apply the user's vineyard filter to the map.
 *
 * - Sets feature-state `matched: true` on every parcel whose id is in
 *   `matchedIds`, and clears it for ids that were previously matched but
 *   are no longer (passed in `prevMatchedIds`).
 * Background dimming for the active-filter state lives in applyVineyardEmphasis
 * (the single vineyard-emphasis authority); this function only manages the
 * per-parcel `matched` feature-state that drives the crimson overlay.
 *
 * Returns the new "previous matched ids" set so the caller can store it.
 */
function setVineyardMatchedFeatureStates(map, matchedIds, prevMatchedIds) {
  if (!map || !map.isStyleLoaded?.()) return prevMatchedIds;

  const sourceId = 'vineyards-reference';
  if (!map.getSource(sourceId)) return prevMatchedIds;

  const sourceLayer = 'vineyard_blocks';
  const newSet = new Set(matchedIds || []);

  // Clear feature-state for ids that were matched before but aren't now
  if (prevMatchedIds) {
    for (const oldId of prevMatchedIds) {
      if (!newSet.has(oldId)) {
        try {
          map.removeFeatureState(
            sourceLayer ? { source: sourceId, sourceLayer, id: oldId } : { source: sourceId, id: oldId }
          );
        } catch (_) { /* feature may not be loaded yet */ }
      }
    }
  }

  // Set feature-state for currently-matched ids
  for (const id of newSet) {
    try {
      map.setFeatureState(
        sourceLayer ? { source: sourceId, sourceLayer, id } : { source: sourceId, id },
        { matched: true }
      );
    } catch (_) { /* feature may not be loaded yet — will be reapplied on sourcedata */ }
  }

  // Background dimming for the active-filter state is handled by the single
  // vineyard-emphasis authority (applyVineyardEmphasis), so this writer only
  // owns the per-parcel `matched` feature-state used by the crimson overlay.
  return newSet;
}

// ── Right-side tabbed context panel ──────────────────────────────────────
// Shown whenever a listing is selected, a layer is active, or both.
// When both are present a tab bar appears; when only one is present no tabs
// are shown (the single content fills the panel directly).
function RightContextPanel({ listing, activeLayer, topoStats, selectedAva, vineyards, parcelTopoStats, onCloseListing, onCloseLayer, onVineyardHover, onViewAllVineyards }) {
  const hasBoth = !!(listing && activeLayer);
  // Default tab: winery when a listing is selected, otherwise layer
  const [tab, setTab] = useState(listing ? 'listing' : 'layer');

  // Keep the active tab valid when content changes
  const resolvedTab = hasBoth ? tab : (listing ? 'listing' : 'layer');

  const cat = listing ? LISTING_CATEGORIES[listing.category] : null;

  // ── Shared shell ──────────────────────────────────────────────────────
  return (
    <div style={{
      position: 'absolute',
      right: 16,
      top: '50%',
      transform: 'translateY(-50%)',
      width: 288,
      maxHeight: 'calc(100vh - 120px)',
      background: UI.panelBg,
      backdropFilter: 'blur(20px)',
      WebkitBackdropFilter: 'blur(20px)',
      border: `1px solid ${UI.panelBorder}`,
      borderRadius: 14,
      boxShadow: `0 8px 40px ${UI.panelShadow}`,
      fontFamily: 'var(--font-sans)',
      display: 'flex',
      flexDirection: 'column',
      overflow: 'hidden',
      zIndex: 40,
    }}>

      {/* ── Header / tab bar ─────────────────────────────────────────── */}
      <div style={{
        padding: hasBoth ? '0' : '12px 14px 0',
        borderBottom: `1px solid ${UI.panelDivider}`,
        flexShrink: 0,
      }}>
        {hasBoth ? (
          /* Tab bar */
          <div style={{ display: 'flex' }}>
            {[
              { id: 'listing', icon: cat?.icon ?? 'pin', label: 'Listing' },
              { id: 'layer',   icon: getLayerIcon(activeLayer), label: getLayerLabel(activeLayer) },
            ].map(t => {
              const isActive = resolvedTab === t.id;
              return (
                <button
                  key={t.id}
                  onClick={() => setTab(t.id)}
                  className={`tx-link${isActive ? ' is-active' : ''}`}
                  style={{
                    flex: 1,
                    padding: '10px 8px',
                    background: isActive ? UI.tabActiveBg : 'transparent',
                    border: 'none',
                    borderBottom: isActive ? `2px solid ${TOKENS.interactive}` : '2px solid transparent',
                    color: isActive ? UI.tabActiveText : UI.tabIdleText,
                    cursor: 'pointer',
                    fontSize: 'var(--type-ui-label-size)',
                    fontWeight: 700,
                    fontFamily: 'var(--font-sans)',
                    letterSpacing: '0.04em',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 5,
                    transition: 'color 0.15s, border-color 0.15s, background 0.15s',
                  }}
                >
                  <span style={{ fontSize: 'var(--type-mono-size)' }}><Icon name={t.icon} /></span>
                  {t.label}
                  {/* Per-tab close × */}
                  <span
                    role="button"
                    title={`Close ${t.label}`}
                    onClick={e => { e.stopPropagation(); t.id === 'listing' ? onCloseListing() : onCloseLayer(); }}
                    className="tx-link"
                    style={{
                      marginLeft: 4,
                      fontSize: 'var(--type-ui-label-size)',
                      opacity: 0.5,
                      lineHeight: 1,
                      cursor: 'pointer',
                      padding: '1px 3px',
                      borderRadius: 3,
                    }}
                    onMouseEnter={e => e.currentTarget.style.opacity = '1'}
                    onMouseLeave={e => e.currentTarget.style.opacity = '0.5'}
                  ><Icon name="close" /></span>
                </button>
              );
            })}
          </div>
        ) : (
          /* Single-mode header row */
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 'var(--type-display-italic-size)' }}>
                <Icon name={resolvedTab === 'listing' ? (cat?.icon ?? 'pin') : getLayerIcon(activeLayer)} />
              </span>
              <div>
                <div style={{ ...TYPE.uiLabel, color: UI.tabIdleText, lineHeight: 1, marginBottom: 2 }}>
                  {resolvedTab === 'listing' ? cat?.label : 'Active Layer'}
                </div>
                <div style={{ fontSize: 'var(--type-mono-size)', fontWeight: 700, color: UI.tabActiveText, lineHeight: 1.2 }}>
                  {resolvedTab === 'listing' ? listing.title : getLayerLabel(activeLayer)}
                </div>
              </div>
            </div>
            <button
              onClick={resolvedTab === 'listing' ? onCloseListing : onCloseLayer}
              aria-label="Close"
              className="tx-box tx-link"
              style={{
                background: UI.closeBtnBg,
                border: `1px solid ${UI.closeBtnBorder}`,
                borderRadius: 8,
                color: UI.closeBtnText,
                width: 28, height: 28,
                cursor: 'pointer', fontSize: 'var(--type-body-size)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                lineHeight: 1, flexShrink: 0,
              }}
            ><Icon name="close" /></button>
          </div>
        )}
      </div>

      {/* ── Body ─────────────────────────────────────────────────────── */}
      <div style={{ overflowY: 'auto', flex: 1, scrollbarWidth: 'thin', scrollbarColor: `${UI.scrollbar} transparent` }}>
        {resolvedTab === 'listing' && listing && (
          <ListingTabContent listing={listing} cat={cat} vineyards={vineyards} parcelTopoStats={parcelTopoStats} onVineyardHover={onVineyardHover} onViewAllVineyards={onViewAllVineyards} />
        )}
        {resolvedTab === 'layer' && activeLayer && (
          <LayerTabContent activeLayer={activeLayer} topoStats={topoStats} />
        )}
      </div>
    </div>
  );
}

/* ── Helpers ──────────────────────────────────────────────────────────── */
const LAYER_META = {
  elevation: { icon: 'mountain',  label: 'Elevation' },
  slope:     { icon: 'slope', label: 'Slope' },
  aspect:    { icon: 'compass', label: 'Aspect' },
  ...Object.fromEntries(Object.values(EARTH_LAYER_TYPES).map(t => [t.id, { icon: t.icon, label: t.label }])),
  ...Object.fromEntries(Object.values(CLIMATE_MAP_LAYERS).map(t => [t.id, { icon: t.icon, label: t.label }])),
};
function getLayerIcon(id)  { return LAYER_META[id]?.icon  ?? 'map'; }
function getLayerLabel(id) { return LAYER_META[id]?.label ?? id; }

/* ── Listing tab ──────────────────────────────────────────────────────── */
function ListingTabContent({ listing, cat, vineyards, parcelTopoStats, onVineyardHover, onViewAllVineyards }) {
  const CARD = { background: UI.cardBg, border: `1px solid ${UI.cardBorder}`, borderRadius: 10, padding: '12px 14px', marginBottom: 8 };
  const LBL  = { ...TYPE.uiLabel, color: UI.labelText, marginBottom: 4 };
  const VAL  = { fontSize: 'var(--type-body-size)', color: UI.valueText, lineHeight: 1.5 };

  const [hoveredIdx, setHoveredIdx] = useState(null);
  const [expandedGroupKey, setExpandedGroupKey] = useState(null);

  // Phase 1 grouping: one modal card per vineyard name, combining all polygons
  // with that name for the selected winery.
  const vineyardGroups = Object.values((vineyards || []).reduce((acc, feature, index) => {
    const p = feature.properties || {};
    const rawName = (p.vineyard_name || p.Vineyard_Name || p.A1_VineyardName || '').trim();
    const key = rawName ? `name:${rawName.toLowerCase()}` : `block:${index}`;

    if (!acc[key]) {
      acc[key] = {
        key,
        name: rawName || `Vineyard Block Group ${index + 1}`,
        features: [],
        acresTotal: 0,
        acresCount: 0,
        avas: new Set(),
      };
    }

    const g = acc[key];
    g.features.push(feature);

    const acresRaw = p.acres ?? p.Acres ?? p.VA0_TotalVineAcres;
    const acresVal = Number(acresRaw);
    if (Number.isFinite(acresVal) && acresVal > 0) {
      g.acresTotal += acresVal;
      g.acresCount += 1;
    }

    const ava = p.nested_nested_ava || p.nested_ava || p.Nested_Nested_AVA || p.Nested_AVA || p.C3_NestNestAVA || p.C2_NestAVA || p.C1_AVA || p.ava_name || null;
    if (ava) g.avas.add(ava);

    return acc;
  }, {})).sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div>
      <div style={{ padding: '14px 16px 18px' }}>
        {/* Number + title */}
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, marginBottom: 10 }}>
          <span style={{
            width: 24, height: 24, borderRadius: '50%', background: cat.color,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: 'var(--type-ui-label-size)', fontWeight: 700, color: UI.white, flexShrink: 0, marginTop: 2,
          }}>
            {listing.num}
          </span>
          <div style={{ fontSize: 'var(--type-body-size)', fontWeight: 700, color: UI.titleText, lineHeight: 1.3 }}>
            {listing.title}
          </div>
        </div>

        {/* ── Vineyard parcels ─────────────────────────────────────── */}
        {vineyards && vineyards.length > 0 && (
          <div style={{ marginTop: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
              <div style={{ ...TYPE.uiLabel, color: UI.sectionLabel }}>
                <Icon name="grapes" size={15} /> Estate Vineyard{vineyards.length > 1 ? 's' : ''}
              </div>
              {vineyards.length > 1 && (
                <button
                  onClick={() => onViewAllVineyards?.(vineyards)}
                  style={{
                    background: UI.vineyardAccentSoft,
                    border: `1px solid ${UI.vineyardAccentBorder}`,
                    borderRadius: 6,
                    color: UI.vineyardAccent,
                    fontSize: 'var(--type-ui-label-size)',
                    fontWeight: 700,
                    fontFamily: 'var(--font-sans)',
                    letterSpacing: '0.04em',
                    padding: '3px 8px',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    transition: 'background 0.15s, border-color 0.15s, color 0.15s',
                    whiteSpace: 'nowrap',
                  }}
                  className="tx-box tx-link"
                  title="Fit map to all estate parcels"
                >
                  <Icon name="focus" /> View All
                </button>
              )}
            </div>
            {vineyardGroups.map((group, i) => {
              const blockMap = new Map();
              for (const f of group.features) {
                const blocks = Array.isArray(f.properties?.blocks) ? f.properties.blocks : [];
                for (const b of blocks) {
                  const blockName = (b.Block || '').trim();
                  if (!blockName) continue;

                  if (!blockMap.has(blockName)) {
                    blockMap.set(blockName, {
                      name: blockName,
                      varieties: new Set(),
                      clones: new Set(),
                      acres: [],
                    });
                  }

                  const row = blockMap.get(blockName);
                  if (b.Variety) row.varieties.add(String(b.Variety).trim());
                  if (b.Clone) row.clones.add(String(b.Clone).trim());
                  const acresNum = Number(b.Acres);
                  if (Number.isFinite(acresNum) && acresNum > 0) row.acres.push(acresNum);
                }
              }

              const blockRows = Array.from(blockMap.values()).sort((a, b) => a.name.localeCompare(b.name));

              const blockCount = blockRows.length > 0 ? blockRows.length : group.features.length;
              const acres = group.acresCount > 0 ? group.acresTotal.toFixed(1) : null;
              const ava = group.avas.size === 1
                ? Array.from(group.avas)[0]
                : (group.avas.size > 1 ? `Multiple AVAs (${group.avas.size})` : null);
              const isHovered = hoveredIdx === i;
              const isExpanded = expandedGroupKey === group.key;

              // Aggregate topo stats across all parcels in this group
              const groupTopoStats = (() => {
                const rows = group.features
                  .map(f => parcelTopoStats?.[f.properties?.id])
                  .filter(Boolean);
                if (!rows.length) return null;
                const avg = (key) => {
                  const vals = rows.map(r => r[key]).filter(v => v != null);
                  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
                };
                const min = (key) => {
                  const vals = rows.map(r => r[key]).filter(v => v != null);
                  return vals.length ? Math.min(...vals) : null;
                };
                const max = (key) => {
                  const vals = rows.map(r => r[key]).filter(v => v != null);
                  return vals.length ? Math.max(...vals) : null;
                };
                // Soil, AVA rank and vintage climate come from the largest parcel (most LiDAR pixels)
                const largestId = group.features.map(f => f.properties?.id).filter(id => parcelTopoStats?.[id])
                  .reduce((a, b) => ((parcelTopoStats[b].pixel_count ?? 0) > (parcelTopoStats[a].pixel_count ?? 0) ? b : a));
                const largest = parcelTopoStats[largestId];
                return {
                  largestId,
                  terroir: largest.terroir ?? null,
                  rank: largest.rank ?? null,
                  parcelCount: rows.length,
                  elev_min: min('elevation_min_ft'),
                  elev_max: max('elevation_max_ft'),
                  slope_mean: avg('slope_mean_deg'),
                  slope_p10: min('slope_p10_deg'),
                  slope_p90: max('slope_p90_deg'),
                  aspect_label: rows[0]?.aspect_label ?? null,
                };
              })();
              return (
                <div
                  key={group.key}
                  className={`tx-box${isExpanded ? ' is-active' : ''}`}
                  style={{
                    ...CARD,
                    cursor: isExpanded ? 'default' : 'pointer',
                    border: `1px solid ${UI.cardBorder}`,
                    background: isHovered
                      ? UI.hoverAccentSoft
                      : UI.cardBg,
                    transition: 'border-color 0.15s, background 0.15s',
                    position: 'relative',
                  }}
                  onMouseEnter={() => {
                    setHoveredIdx(i);
                    onVineyardHover?.(group.features);
                  }}
                  onMouseLeave={() => {
                    setHoveredIdx(null);
                    onVineyardHover?.(null);
                  }}
                  onClick={() => {
                    // Once expanded, only the header re-zooms — clicks in the body
                    // (vintage stripes, links) are for that content
                    if (isExpanded) return;
                    setExpandedGroupKey(group.key);
                    onViewAllVineyards?.(group.features);
                  }}
                  title={isExpanded ? undefined : 'Click to view vineyard details and zoom'}
                >
                  <div
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: isExpanded ? 8 : 0, cursor: 'pointer' }}
                    onClick={isExpanded ? () => onViewAllVineyards?.(group.features) : undefined}
                  >
                    <div className="tx-title" style={{ fontSize: 'var(--type-body-size)', fontWeight: 700, color: UI.vineyardAccent, flex: 1, paddingRight: 8 }}>{group.name}</div>
                    <span style={{
                      fontSize: 'var(--type-ui-label-size)',
                      color: isHovered ? UI.hoverAccentMuted : UI.vineyardAccentMuted,
                      transition: 'color 0.15s, transform 0.15s',
                      transform: isHovered ? 'scale(1.15)' : 'scale(1)',
                      flexShrink: 0,
                      lineHeight: 1.6,
                    }} title={isExpanded ? 'Expanded' : 'Expand and zoom'}>{isExpanded ? <Icon name="chevron-down" /> : <Icon name="chevron-right" />}</span>
                  </div>
                  {isExpanded && (
                    <div style={{ marginTop: 8, paddingTop: 8, borderTop: `1px solid ${UI.cardBorder}` }}>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                        <div><div style={LBL}>Blocks</div><div style={VAL}>{blockCount}</div></div>
                        {acres && <div><div style={LBL}>Acres</div><div style={VAL}>{acres} ac</div></div>}
                        {ava && <div><div style={LBL}>AVA</div><div style={VAL}>{ava}</div></div>}
                      </div>

                      {groupTopoStats && (
                        <TermHelp label="Terroir" ids={TERROIR_TERM_IDS} variant="glass" style={{ marginTop: 8, paddingTop: 7, borderTop: `1px solid ${UI.subtleDivider}` }} />
                      )}
                      {groupTopoStats && (
                        <div style={{ marginTop: 6, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                          {groupTopoStats.elev_min != null && groupTopoStats.elev_max != null && (
                            <span style={{ fontSize: 'var(--type-ui-label-size)', color: UI.faintText, display: 'flex', alignItems: 'center', gap: 3 }}>
                              <span style={{ opacity: 0.6 }}><Icon name="mountain" /></span>
                              {Math.round(groupTopoStats.elev_min)}–{Math.round(groupTopoStats.elev_max)} ft
                            </span>
                          )}
                          {(groupTopoStats.slope_p10 != null && groupTopoStats.slope_p90 != null
                            ? true
                            : groupTopoStats.slope_mean != null) && (
                            <span style={{ fontSize: 'var(--type-ui-label-size)', color: UI.faintText, display: 'flex', alignItems: 'center', gap: 3 }}>
                              <span style={{ opacity: 0.6 }}><Icon name="slope" /></span>
                              {groupTopoStats.slope_p10 != null && groupTopoStats.slope_p90 != null
                                ? `${groupTopoStats.slope_p10.toFixed(1)}–${groupTopoStats.slope_p90.toFixed(1)}° slope`
                                : `${groupTopoStats.slope_mean.toFixed(1)}° slope`}
                            </span>
                          )}
                          {groupTopoStats.aspect_label && groupTopoStats.aspect_label !== 'Flat' && (
                            <span style={{ fontSize: 'var(--type-ui-label-size)', color: UI.faintText, display: 'flex', alignItems: 'center', gap: 3 }}>
                              <span style={{ opacity: 0.6 }}><Icon name="compass" /></span>
                              {groupTopoStats.aspect_label}
                            </span>
                          )}
                        </div>
                      )}

                      {groupTopoStats && (
                        <div style={{ marginTop: 8 }}>
                          <TerroirFactRows rows={terroirFactRows(groupTopoStats)} variant="glass" />
                          {groupTopoStats.parcelCount > 1 && (
                            <div style={{ fontSize: 'var(--type-ui-label-size)', color: UI.faintText, marginTop: 6 }}>
                              Soil, ranking and climate for the largest of {groupTopoStats.parcelCount} parcels
                            </div>
                          )}
                        </div>
                      )}

                      {groupTopoStats?.largestId != null && (
                        <div style={{ marginTop: 8, paddingTop: 8, borderTop: `1px solid ${UI.subtleDivider}` }}>
                          <TermHelp label="Vintage climate" ids={VINTAGE_TERM_IDS} variant="glass" style={{ marginBottom: 8 }} />
                          <ClimateVintages type="vineyard" entityKey={groupTopoStats.largestId} variant="glass" compact />
                        </div>
                      )}

                      <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {blockRows.length > 0 ? (
                          blockRows.map((b, bi) => (
                            <div
                              key={`${b.name || 'block'}-${bi}`}
                              style={{
                                border: `1px solid ${UI.blockBorder}`,
                                borderRadius: 6,
                                padding: '7px 8px',
                                background: UI.blockBg,
                              }}
                            >
                              <div style={{ fontSize: 'var(--type-ui-label-size)', fontWeight: 700, color: UI.cardTextStrong }}>{b.name || `Block ${bi + 1}`}</div>
                              <div style={{ fontSize: 'var(--type-ui-label-size)', color: UI.bodyText, marginTop: 2 }}>
                                {[
                                  b.varieties.size > 0 ? Array.from(b.varieties).slice(0, 2).join(', ') : null,
                                  b.clones.size > 0 ? `Clones: ${Array.from(b.clones).slice(0, 2).join(', ')}` : null,
                                  b.acres.length > 0 ? `${Math.max(...b.acres).toFixed(2)} ac` : null,
                                ].filter(Boolean).join(' • ') || 'Block details available'}
                              </div>
                            </div>
                          ))
                        ) : (
                          group.features.map((feature, fi) => {
                            const p = feature.properties || {};
                            const fAcresRaw = p.Acres ?? p.VA0_TotalVineAcres;
                            const fAcres = Number.isFinite(Number(fAcresRaw)) ? `${Number(fAcresRaw).toFixed(1)} ac` : null;
                            return (
                              <button
                                key={`feature-${fi}`}
                                onMouseEnter={(e) => {
                                  e.stopPropagation();
                                  onVineyardHover?.(feature);
                                }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onViewAllVineyards?.([feature]);
                                }}
                                className="tx-box"
                                style={{
                                  textAlign: 'left',
                                  border: `1px solid ${UI.blockBorder}`,
                                  borderRadius: 6,
                                  padding: '7px 8px',
                                  background: UI.blockBg,
                                  color: UI.valueText,
                                  fontSize: 'var(--type-ui-label-size)',
                                  cursor: 'pointer',
                                }}
                                title="Zoom to this block footprint"
                              >
                                <div className="tx-title" style={{ fontWeight: 700 }}>Block {fi + 1}</div>
                                <div style={{ marginTop: 2, fontSize: 'var(--type-ui-label-size)', color: UI.bodyText }}>{fAcres || 'No acreage'} • Click to zoom</div>
                              </button>
                            );
                          })
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/* ── Layer tab (imports from LayerDetailPanel's data) ─────────────────── */
const LAYER_INFO_FULL = {
  elevation: { why: 'Height above sea level. Higher-elevation vineyards experience cooler temperatures, more wind exposure, and often better drainage — all factors that influence grape quality.', source: 'USGS Digital Elevation Model', period: 'Static terrain data' },
  slope:     { why: 'Steepness of terrain in degrees. Slopes between 5–15° are generally ideal for viticulture, providing good drainage and sun exposure.', source: 'Derived from USGS DEM', period: 'Static terrain data' },
  aspect:    { why: 'The compass direction a slope faces. South- and southwest-facing slopes receive more sunlight in the Northern Hemisphere, producing warmer and more sun-exposed microclimates.', source: 'Derived from USGS DEM', period: 'Static terrain data' },
  ...Object.fromEntries(Object.values(EARTH_LAYER_TYPES).map(t => [t.id, { why: t.why, source: t.source, period: t.period }])),
  ...Object.fromEntries(Object.values(CLIMATE_MAP_LAYERS).map(t => [t.id, { why: t.why, source: t.source, period: t.period }])),
};

// audit-ignore-start centralized-colormap-gradients
const COLORMAP_GRADIENTS = {
  terrain:  'linear-gradient(to right, #0B6623, #90EE90, #F5F5DC, #D2B48C, #8B4513, #FFFFFF)',
  rdylgn_r: 'linear-gradient(to right, #1A9850, #91CF60, #D9EF8B, #FEE08B, #FC8D59, #D73027)',
  hsv:      'linear-gradient(to right, #FF0000, #FFFF00, #00FF00, #00FFFF, #0000FF, #FF00FF, #FF0000)',
  plasma:   'linear-gradient(to right, #0D0887, #7E03A8, #CC4778, #F89441, #F0F921)',
};
// audit-ignore-end centralized-colormap-gradients

function LayerTabContent({ activeLayer, topoStats }) {
  const info = LAYER_INFO_FULL[activeLayer];
  if (!info) return null;

  const topoConfig = TOPO_LAYER_TYPES[activeLayer];
  const earthConfig = EARTH_LAYER_TYPES[activeLayer];

  const CARD = { background: UI.cardBg, border: `1px solid ${UI.cardBorder}`, borderRadius: 10, padding: '12px 14px', marginBottom: 8 };
  const LBL  = { ...TYPE.uiLabel, color: UI.labelText, marginBottom: 4 };
  const VAL  = { ...TYPE.mono, color: UI.cardTextStrong, lineHeight: 1.55 };
  const fmt  = (v) => typeof v === 'number' ? v.toFixed(1) : '—';

  return (
    <div style={{ padding: '12px 12px 16px' }}>
      <div style={CARD}>
        <p style={{ ...TYPE.body, color: alpha(TOKENS.parchment, 0.55), lineHeight: 1.7, margin: 0 }}>{info.why}</p>
      </div>

      <div style={CARD}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div><div style={LBL}>Period</div><div style={VAL}>{info.period}</div></div>
          <div><div style={LBL}>Source</div><div style={{ ...VAL, color: UI.faintText }}>{info.source}</div></div>
        </div>
      </div>

      {topoStats && topoConfig && (() => {
        const { min, max, mean, std } = topoStats;
        const unit = topoConfig.unit ?? '';
        const gradient = COLORMAP_GRADIENTS[topoConfig.colormap] ?? COLORMAP_GRADIENTS.terrain;
        return (
          <div style={CARD}>
            <div style={{ ...LBL, marginBottom: 8 }}>Data Range — Willamette Valley</div>
            <div style={{ height: 10, borderRadius: 6, background: gradient, marginBottom: 4, border: `1px solid ${alpha(TOKENS.parchment, 0.1)}` }} />
            <div style={{ ...TYPE.uiLabel, display: 'flex', justifyContent: 'space-between', color: UI.labelText, marginBottom: 12 }}>
              <span>{fmt(min)}{unit}</span><span>{fmt(max)}{unit}</span>
            </div>
            <TerroirDataChips variant="glass" chips={[
              { label: 'Min',     value: `${fmt(min)}${unit}`,   tone: 'blue',      glow: true  },
              { label: 'Max',     value: `${fmt(max)}${unit}`,   tone: 'amber',     glow: true  },
              { label: 'Mean',    value: `${fmt(mean)}${unit}`,  tone: 'green',     glow: true  },
              { label: 'Std Dev', value: `±${fmt(std)}${unit}`,   tone: 'parchment', glow: false },
            ]} />
          </div>
        );
      })()}

      {earthConfig && (
        <div style={CARD}>
          <div style={{ ...LBL, marginBottom: 8 }}>Legend — {earthConfig.description}</div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px 10px' }}>
            {earthConfig.classes.map(cls => (
              <div key={cls} style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                <span style={{ width: 12, height: 12, borderRadius: 3, flexShrink: 0, background: TERROIR_CLASS_COLORS[cls], border: `1px solid ${alpha(TOKENS.parchment, 0.15)}` }} />
                <span style={{ ...TYPE.uiLabel, color: UI.cardTextStrong, textTransform: 'none', letterSpacing: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{cls}</span>
              </div>
            ))}
          </div>
          <div style={{ ...TYPE.uiLabel, color: UI.labelText, textTransform: 'none', letterSpacing: 0, marginTop: 10 }}>Click anywhere on the map for unit details.</div>
        </div>
      )}

      {isClimateMapLayer(activeLayer) && (
        <div style={CARD}>
          <div style={{ ...LBL, marginBottom: 8 }}>Legend — {CLIMATE_MAP_LAYERS[activeLayer].sub}</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {climateLegend(activeLayer).map(({ color, label }) => (
              <div key={label} style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                <span style={{ width: 12, height: 12, borderRadius: 3, flexShrink: 0, background: color, border: `1px solid ${alpha(TOKENS.parchment, 0.15)}` }} />
                <span style={{ ...TYPE.uiLabel, color: UI.cardTextStrong, textTransform: 'none', letterSpacing: 0 }}>{label}</span>
              </div>
            ))}
          </div>
          <div style={{ ...TYPE.uiLabel, color: UI.labelText, textTransform: 'none', letterSpacing: 0, marginTop: 10 }}>Tap anywhere on the map for the value there.</div>
        </div>
      )}

      {!topoStats && topoConfig && (
        <div style={{ ...CARD, display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ width: 14, height: 14, borderRadius: '50%', border: `2px solid ${UI.spinnerBorder}`, borderTopColor: UI.spinnerTop, animation: 'spin 0.8s linear infinite', flexShrink: 0 }} />
          <span style={{ ...TYPE.uiLabel, color: UI.labelText }}>Loading data range…</span>
          <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
        </div>
      )}
    </div>
  );
}

function DevLayerPanel({
  devPanelOpen,
  onTogglePanelOpen,
  devLayerToggles,
  onToggleLayer,
  onReset,
  listingSymbologyPreset,
  onListingSymbologyPresetChange,
}) {
  const panelRef = useRef(null);
  const dragRef = useRef({
    dragging: false,
    offsetX: 0,
    offsetY: 0,
  });
  const [position, setPosition] = useState({ top: 16, left: 16 });
  const [isDragging, setIsDragging] = useState(false);

  const beginDrag = useCallback((event) => {
    if (event.button !== 0) return;
    dragRef.current.dragging = true;
    dragRef.current.offsetX = event.clientX - position.left;
    dragRef.current.offsetY = event.clientY - position.top;
    setIsDragging(true);
    event.preventDefault();
  }, [position.left, position.top]);

  useEffect(() => {
    const onMove = (event) => {
      if (!dragRef.current.dragging) return;

      const panelWidth = panelRef.current?.offsetWidth ?? (devPanelOpen ? 250 : 136);
      const panelHeight = panelRef.current?.offsetHeight ?? 44;
      const nextLeft = event.clientX - dragRef.current.offsetX;
      const nextTop = event.clientY - dragRef.current.offsetY;

      const minLeft = 8;
      const minTop = 8;
      const maxLeft = Math.max(minLeft, window.innerWidth - panelWidth - 8);
      const maxTop = Math.max(minTop, window.innerHeight - panelHeight - 8);

      setPosition({
        left: Math.min(Math.max(nextLeft, minLeft), maxLeft),
        top: Math.min(Math.max(nextTop, minTop), maxTop),
      });
    };

    const endDrag = () => {
      if (!dragRef.current.dragging) return;
      dragRef.current.dragging = false;
      setIsDragging(false);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', endDrag);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', endDrag);
    };
  }, [devPanelOpen]);

  const groupStyle = {
    background: UI.devGroupBg,
    border: `1px solid ${UI.devGroupBorder}`,
    borderRadius: 10,
    padding: '8px 10px',
    marginBottom: 8,
  };

  const rowStyle = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
    fontSize: 'var(--type-ui-label-size)',
    color: alpha(TOKENS.parchment, 0.88),
    gap: 10,
  };

  const ToggleRow = ({ label, keyName }) => (
    <label style={rowStyle}>
      <span>{label}</span>
      <input
        type="checkbox"
        checked={!!devLayerToggles[keyName]}
        onChange={() => onToggleLayer(keyName)}
        style={{ cursor: 'pointer' }}
      />
    </label>
  );

  return (
    <div ref={panelRef} style={{
      position: 'absolute',
      top: position.top,
      left: position.left,
      zIndex: 55,
      width: devPanelOpen ? 250 : 136,
      background: UI.devPanelBg,
      backdropFilter: 'blur(14px)',
      WebkitBackdropFilter: 'blur(14px)',
      border: `1px solid ${UI.devPanelBorder}`,
      borderRadius: 12,
      boxShadow: `0 10px 30px ${UI.devPanelShadow}`,
      color: UI.devPanelText,
      fontFamily: 'var(--font-sans)',
      overflow: 'hidden',
    }}>
      <div
        onMouseDown={beginDrag}
        style={{
        padding: '8px 10px',
        borderBottom: devPanelOpen ? `1px solid ${UI.devHeaderBorder}` : 'none',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        cursor: isDragging ? 'grabbing' : 'grab',
        userSelect: 'none',
      }}>
        <span style={{ ...TYPE.uiLabel, fontWeight: 800 }}>DEV LAYERS {devPanelOpen ? ':: DRAG' : ''}</span>
        <button
          onClick={onTogglePanelOpen}
          onMouseDown={(event) => event.stopPropagation()}
          style={{
            background: 'transparent',
            border: `1px solid ${UI.devButtonBorder}`,
            color: UI.devButtonText,
            borderRadius: 6,
            cursor: 'pointer',
            ...TYPE.uiLabel,
            fontWeight: 700,
            padding: '3px 6px',
          }}
        >
          {devPanelOpen ? 'Minimize' : 'Expand'}
        </button>
      </div>

      {devPanelOpen && (
        <div style={{ padding: 10, maxHeight: 'calc(100vh - 120px)', overflowY: 'auto' }}>
          <div style={groupStyle}>
            <div style={{ ...TYPE.uiLabel, opacity: 0.75, marginBottom: 6 }}>BASE</div>
            <ToggleRow label="WV Mask" keyName="wvMask" />
            <ToggleRow label="WV Boundary" keyName="wvBoundary" />
            <ToggleRow label="AVA Boundaries + Labels" keyName="avaBoundaries" />
          </div>

          <div style={groupStyle}>
            <div style={{ ...TYPE.uiLabel, opacity: 0.75, marginBottom: 6 }}>VINEYARDS</div>
            <ToggleRow label="Dundee/Chehalem Ref" keyName="vineyardsDundeeChehalem" />
            <ToggleRow label="Yamhill-Carlton Ref" keyName="vineyardsYC" />
            <ToggleRow label="Adelsheim Ref (white)" keyName="vineyardsAdelsheimReference" />
            <ToggleRow label="Linked Wineries (green)" keyName="vineyardsLinked" />
            <ToggleRow label="Selection/Hover Highlights" keyName="vineyardHighlights" />
          </div>

          <div style={groupStyle}>
            <div style={{ ...TYPE.uiLabel, opacity: 0.75, marginBottom: 6 }}>OTHER</div>
            <ToggleRow label="Winery Markers" keyName="wineries" />
            <ToggleRow label="Climate Raster" keyName="climate" />
            <ToggleRow label="Topography Raster" keyName="topography" />
          </div>

          <button
            onClick={onReset}
            style={{
              width: '100%',
              background: UI.devResetBg,
              border: `1px solid ${UI.devPanelBorder}`,
              borderRadius: 8,
              color: UI.devResetText,
              ...TYPE.uiLabel,
              fontWeight: 700,
              cursor: 'pointer',
              padding: '7px 8px',
            }}
          >
            Reset All On
          </button>
        </div>
      )}
    </div>
  );
}

const WVWAMap = forwardRef(function WVWAMap({
  selectedAva, onSelectAva, onMarkerClick, panelHoveredAva, onPanelHoverAva,
  // Lifted / controlled state
  selectedListing:   selectedListingProp,
  onListingSelect,
  activeLayer:       activeLayerProp,
  onLayerChange:     onActiveLayerChangeProp,
  currentMonth:      currentMonthProp,
  onMonthChange,
  climateYear = VINTAGE_LAST_YEAR,
  legendSelection = {},
  topoRanges = {},
  listingFilterMode: listingFilterModeProp,
  onListingFilterModeChange,
  vineyardTheme = 'ownership',
  vineyardOutline = false,
  showTastingRooms = false,
  onVineyardThemeValuesChange,
  listingSymbologyPreset: listingSymbologyPresetProp,
  onListingSymbologyPresetChange,
  // Push-only callbacks (WVWAMap notifies parent of derived state)
  onListingsLoaded,
  onTopoStatsChange,
  onTerrainStretchChange,
  onParcelTopoStatsChange,
  onSelectedVineyardsChange,
  onInsideIdsChange,
  onVineyardRecidSetChange,
  onMapReady,
  // Mobile: the map runs under the header and bottom sheet. viewPadding keeps
  // every camera move centred in the part of the map that stays visible.
  isMobile = false,
  viewPadding = null,        // { top, bottom, left, right } px, or null
  // Vineyard filter overlay
  matchedParcelIds = null,   // array of parcel ids that match active filters, or null
  filtersActive    = false,
  // Which vineyards to emphasize, derived from the sidebar's page level:
  //   'all'    → every vineyard visible (default for all non-winery pages)
  //   'winery' → dim everything except the selected winery's parcels
  vineyardScope    = 'all',
  // Fired with the vineyard name a map click landed on, so the sidebar can open
  // that vineyard rather than the winery's first one.
  onVineyardFocus,
}, externalRef) {
  const mapContainerRef = useRef(null);
  const mapRef          = useRef(null);
  const popupRef        = useRef(null);
  const vineyardPopupRef = useRef(null);
  const avaDataRef      = useRef({});
  // Tracks the previously-matched parcel ids so we can clear stale feature-state
  const prevMatchedIdsRef = useRef(new Set());

  // Internal state — kept for backwards-compat when no props provided
  const [listings, setListings]         = useState([]);
  const [mapLoaded, setMapLoaded]       = useState(false);
  const [introComplete, setIntroComplete] = useState(false);
  const [markersVisible, setMarkersVisible] = useState(false);
  const [topoStats, setTopoStats]       = useState(null);
  const [hoveredAva, setHoveredAva]     = useState(null);
  const [hoveredVineyardOrganization, setHoveredVineyardOrganization] = useState(null);
  const [selectedListing, setSelectedListing] = useState(null);
  const [hoveredListing, setHoveredListing] = useState(null);
  const [selectedVineyards, setSelectedVineyards] = useState([]);
  const [parcelTopoStats, setParcelTopoStats] = useState({});
  const [vineyardFocusMode, setVineyardFocusMode] = useState(false);
  const [listingFilterMode, setListingFilterMode] = useState(LISTING_FILTER_MODES.allWineries);
  const [listingSymbologyPreset, setListingSymbologyPreset] = useState(DEFAULT_LISTING_SYMBOLOGY);
  const [vineyardRecidSet, setVineyardRecidSet] = useState(() => new Map());
  const [insideIds, setInsideIds] = useState(null);
  const [activeLayer, setActiveLayer]   = useState(null);
  const [currentMonth, setCurrentMonth] = useState(new Date().getMonth() + 1);
  const [devPanelOpen, setDevPanelOpen] = useState(true);
  // Touch devices have no hover, so a single tap on a vineyard would open the
  // panel for something the user never saw the name of. There, a tap previews
  // (outline + pill) and the pill's Details button opens it.
  const [isTouch] = useState(() => (
    typeof window !== 'undefined'
      && !!window.matchMedia?.('(hover: none) and (pointer: coarse)').matches
  ));
  const isTouchRef = useRef(isTouch);
  const [previewVineyard, setPreviewVineyard] = useState(null); // { name, winery, listing }
  // The vineyard open in the winery panel (its card is expanded), or []
  const [focusedVineyardFeatures, setFocusedVineyardFeatures] = useState([]);
  const [devLayerToggles, setDevLayerToggles] = useState(DEV_LAYER_DEFAULTS);

  // When controlled props are provided, sync internal state to them
  // so all existing useEffects continue to work unchanged.
  useEffect(() => {
    if (selectedListingProp === undefined) return;
    setSelectedListing(selectedListingProp);
    // Vineyard/listing emphasis is no longer derived here — the single
    // vineyardScope authority effect restores "all vineyards" when the
    // sidebar leaves the winery page.
  }, [selectedListingProp]);
  useEffect(() => { if (activeLayerProp !== undefined) setActiveLayer(activeLayerProp); }, [activeLayerProp]);
  useEffect(() => { if (currentMonthProp !== undefined) setCurrentMonth(currentMonthProp); }, [currentMonthProp]);
  useEffect(() => { if (listingFilterModeProp !== undefined) setListingFilterMode(listingFilterModeProp); }, [listingFilterModeProp]);
  useEffect(() => { if (listingSymbologyPresetProp !== undefined) setListingSymbologyPreset(listingSymbologyPresetProp); }, [listingSymbologyPresetProp]);

  // Push derived state up to the parent whenever it changes
  useEffect(() => { onListingsLoaded?.(listings); }, [listings]);          // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { onTopoStatsChange?.(topoStats); }, [topoStats]);       // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { onParcelTopoStatsChange?.(parcelTopoStats); }, [parcelTopoStats]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { onSelectedVineyardsChange?.(selectedVineyards); }, [selectedVineyards]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { onInsideIdsChange?.(insideIds); }, [insideIds]);       // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { onVineyardRecidSetChange?.(vineyardRecidSet); }, [vineyardRecidSet]); // eslint-disable-line react-hooks/exhaustive-deps

  const rotationAnimRef        = useRef(null);
  const listingsRef           = useRef([]);
  // Read by the map's load handler, which closes over its first render
  const showTastingRoomsRef = useRef(showTastingRooms);
  showTastingRoomsRef.current = showTastingRooms;
  const missingParcelTopoStatsIdsRef = useRef(new Set());
  const selectedListingRef    = useRef(null);
  const setSelectedListingRef = useRef(null); // stable ref to the setter
  const onVineyardFocusRef    = useRef(null); // stable ref for the map click closure
  const focusAllVineyardsRef  = useRef(null); // stable ref to the fit-all-parcels helper
  const setHoveredListingRef  = useRef(null); // stable ref for map closure hover
  const selectedAvaRef        = useRef(selectedAva);  // always-current read in imperative callbacks
  const panelHoveredAvaRef    = useRef(null);
  const basemapLabelLayerIdsRef = useRef([]);

  // True once the opening camera flight is over, so nothing else moves the
  // camera during it.
  const [entranceDone, setEntranceDone] = useState(false);
  const introFlyingRef = useRef(false);
  const autoLocateRef = useRef(null);   // starts location on entry; set below

  // Expose imperative methods for the SearchBar (and any external consumer)
  useImperativeHandle(externalRef, () => ({
    startEntranceAnimation() {
      introFlyingRef.current = true;
      autoLocateRef.current?.();   // inside the tap, where browsers expect a location request
      // Stop globe rotation
      if (rotationAnimRef.current) {
        cancelAnimationFrame(rotationAnimRef.current);
        rotationAnimRef.current = null;
      }
      const map = mapRef.current;
      if (!map) return;

      // Fade out wine region callouts via paint opacity transition
      if (map.getLayer('wine-region-dots')) {
        map.setPaintProperty('wine-region-dots', 'circle-opacity-transition', { duration: 450 });
        map.setPaintProperty('wine-region-dots', 'circle-opacity', 0);
      }
      if (map.getLayer('wine-region-labels')) {
        map.setPaintProperty('wine-region-labels', 'text-opacity-transition', { duration: 450 });
        map.setPaintProperty('wine-region-labels', 'text-opacity', 0);
      }
      if (map.getLayer('wine-region-leader-lines')) {
        map.setPaintProperty('wine-region-leader-lines', 'line-opacity-transition', { duration: 450 });
        map.setPaintProperty('wine-region-leader-lines', 'line-opacity', 0);
      }

      // ── Two-leg cinematic entrance: globe → Oregon → Willamette Valley ──
      flyToIntro(map, {
        onComplete: () => { introFlyingRef.current = false; setEntranceDone(true); setIntroComplete(true); setMarkersVisible(true); },
      });
    },
    /**
     * Dev-only fast path: jump straight to the Willamette Valley camera
     * without playing the rotating-globe → Oregon → WV cinematic sequence.
     * Used when ?skipIntro=1 is in the URL or when sessionStorage indicates
     * the user has already seen the intro this tab session.
     */
    skipEntranceAnimation() {
      autoLocateRef.current?.();
      if (!introFlyingRef.current) setEntranceDone(true);
      if (rotationAnimRef.current) {
        cancelAnimationFrame(rotationAnimRef.current);
        rotationAnimRef.current = null;
      }
      const map = mapRef.current;
      if (!map) return;
      // Hide entrance callouts immediately (no fade)
      for (const layerId of ['wine-region-dots', 'wine-region-labels', 'wine-region-leader-lines']) {
        if (map.getLayer(layerId)) {
          const prop = layerId === 'wine-region-labels' ? 'text-opacity' : (layerId === 'wine-region-leader-lines' ? 'line-opacity' : 'circle-opacity');
          map.setPaintProperty(layerId, prop, 0);
        }
      }
      map.jumpTo(regionCamera(map));
      setIntroComplete(true);
      setMarkersVisible(true);
    },
    clearSelectedListing() {
      setSelectedListingRef.current?.(null);
      setHoveredListingRef.current?.(null);
      // Emphasis is restored by the vineyardScope authority effect once the
      // sidebar's page level leaves winery-detail.
    },
    flyToAva(slug) {
      flyToAva(mapRef.current, slug);
    },
    selectListingById(id) {
      const listing = listingsRef.current.find((l) => l.id === id);
      if (!listing) return;
      setSelectedListingRef.current?.(listing);
      const map = mapRef.current;
      if (!map) return;

      // Eagerly populate the vineyard source so it is ready before moveend fires,
      // regardless of when React's useEffect runs.
      const vineyardFeatures = VINEYARD_BY_ORG[listing.id] ?? [];
      const vineyardsSrc = map.getSource('vineyards-selected');
      if (vineyardsSrc) {
        vineyardsSrc.setData({ type: 'FeatureCollection', features: vineyardFeatures });
        normalizeOverlayAndLabelOrder(map, basemapLabelLayerIdsRef.current);
      }

      if (!flyToVineyardBounds(map, vineyardFeatures) && listing.lng != null) {
        flyToCoords(map, { lng: listing.lng, lat: listing.lat });
      }
      map.once('moveend', () => {
        const BLINK = [
          { delay:   0, value: 1.0 },
          { delay: 180, value: 0.08 },
          { delay: 340, value: 1.0 },
          { delay: 520, value: 0.08 },
          { delay: 680, value: 1.0 },
          { delay: 860, value: 0.5 },  // settle at normal
        ];
        // Marker dot blink
        blinkMapLayer(map, 'listings-selected-glow', 'circle-stroke-opacity', BLINK);
        blinkMapLayer(map, 'listings-selected-dot',  'circle-opacity', BLINK);
        // Vineyard polygon blink — always attempt; no-op if source is empty
        if (map.getLayer('vineyards-selected-fill'))
          map.setLayoutProperty('vineyards-selected-fill', 'visibility', 'visible');
        if (map.getLayer('vineyards-selected-line'))
          map.setLayoutProperty('vineyards-selected-line', 'visibility', 'visible');
        const VINE_LINE = [
          { delay:   0, value: 1.0 },
          { delay: 200, value: 0.06 },
          { delay: 380, value: 1.0 },
          { delay: 560, value: 0.06 },
          { delay: 740, value: 1.0 },
          { delay: 920, value: 0.9 },  // settle at layer default
        ];
        blinkMapLayer(map, 'vineyards-selected-line', 'line-opacity', VINE_LINE);
      });
    },
    selectVineyardByName(name, { lng, lat }) {
      const map = mapRef.current;
      if (!map) return;
      const key = (name || '').trim().toLowerCase();
      const features = VINEYARD_ALL_BY_NAME[key] ?? [];
      // Linked = parcels with a winery association → green selected style
      // Unlinked = reference-only parcels → white passive-hover outline
      const isLinked = features.some(f => f?.properties?.winery_id != null);

      if (isLinked) {
        const src = map.getSource('vineyards-selected');
        if (src) {
          src.setData({ type: 'FeatureCollection', features });
          normalizeOverlayAndLabelOrder(map, basemapLabelLayerIdsRef.current);
        }
        if (!flyToVineyardBounds(map, features)) {
          flyToCoords(map, { lng, lat });
        }
        map.once('moveend', () => {
          if (map.getLayer('vineyards-selected-fill'))
            map.setLayoutProperty('vineyards-selected-fill', 'visibility', 'visible');
          if (map.getLayer('vineyards-selected-line'))
            map.setLayoutProperty('vineyards-selected-line', 'visibility', 'visible');
          const VINE_LINE = [
            { delay:   0, value: 1.0 },
            { delay: 200, value: 0.06 },
            { delay: 380, value: 1.0 },
            { delay: 560, value: 0.06 },
            { delay: 740, value: 1.0 },
            { delay: 920, value: 0.9 },
          ];
          blinkMapLayer(map, 'vineyards-selected-line', 'line-opacity', VINE_LINE);
        });
      } else {
        // Non-selectable vineyard: white outline blink matching the passive hover style
        const src = map.getSource('vineyards-passive-hover');
        if (src) {
          src.setData({ type: 'FeatureCollection', features });
          normalizeOverlayAndLabelOrder(map, basemapLabelLayerIdsRef.current);
        }
        if (!flyToVineyardBounds(map, features)) {
          flyToCoords(map, { lng, lat });
        }
        map.once('moveend', () => {
          const OUTLINE_BLINK = [
            { delay:   0, value: 1.0 },
            { delay: 200, value: 0.06 },
            { delay: 380, value: 1.0 },
            { delay: 560, value: 0.06 },
            { delay: 740, value: 1.0 },
            { delay: 920, value: 0.0 },  // fade out — no persistent selected state
          ];
          blinkMapLayer(map, 'vineyards-passive-hover-line', 'line-opacity', OUTLINE_BLINK);
          // Clear the source after the blink finishes and restore default opacity
          setTimeout(() => {
            const passiveSrc = map.getSource('vineyards-passive-hover');
            if (passiveSrc) passiveSrc.setData({ type: 'FeatureCollection', features: [] });
            if (map.getLayer('vineyards-passive-hover-line'))
              map.setPaintProperty('vineyards-passive-hover-line', 'line-opacity', 0.7);
          }, 1050);
        });
      }
    },
    flyToCoords({ lng, lat, zoom = 14 }) {
      flyToCoords(mapRef.current, { lng, lat, zoom });
    },
    // Called by ExplorerSidebar's onVineyardHover to highlight parcels on map
    hoverVineyards(features) {
      const map = mapRef.current;
      if (!map) return;
      if (setHoveredVineyards(map, features)) {
        normalizeOverlayAndLabelOrder(map, basemapLabelLayerIdsRef.current);
      }
    },
    // Called by ExplorerSidebar when a vineyard card opens (features) or closes (null)
    focusVineyards(features) {
      const map = mapRef.current;
      setFocusedVineyardFeatures(features || []);
      const src = map?.getSource('vineyards-focused');
      if (!src) return;
      src.setData({ type: 'FeatureCollection', features: features || [] });
      normalizeOverlayAndLabelOrder(map, basemapLabelLayerIdsRef.current);
    },
    // Called by ExplorerSidebar's onViewAllVineyards to zoom to parcel bounds
    viewAllVineyards(features) {
      focusAllVineyardsRef.current?.(features);
    },
    hoverAva(slug) {
      const map = mapRef.current;
      if (!map) return;
      const src = map.getSource('ava-hover');
      if (!src) return;
      if (!slug) { src.setData({ type: 'FeatureCollection', features: [] }); return; }
      const data = avaDataRef.current[slug];
      if (data) src.setData(data);
    },
    hoverListing(listing) {
      setHoveredListingRef.current?.(listing);
    },
  }), []);  // eslint-disable-line react-hooks/exhaustive-deps

  // Keep selectedListingRef in sync so map click handlers can update state.
  // Also notifies parent (sidebar) via onListingSelect when provided.
  const setSelectedListingBoth = useCallback((listing) => {
    selectedListingRef.current = listing;
    setSelectedListing(listing);
    onListingSelect?.(listing);
  }, [onListingSelect]); // eslint-disable-line react-hooks/exhaustive-deps

  // Commit the tapped vineyard: this is the second, explicit step of the touch
  // flow, doing exactly what a desktop click does — open the winery with this
  // vineyard expanded and frame the vineyard.
  const openPreviewedVineyard = useCallback(() => {
    const p = previewVineyard;
    if (!p) return;
    if (p.listing) setSelectedListingRef.current?.(p.listing);
    onVineyardFocusRef.current?.(p.name || null);
    const group = VINEYARD_ALL_BY_NAME[normalizeVineyardName(p.name)];
    if (group?.length) focusAllVineyardsRef.current?.(group);
    setHoveredVineyards(mapRef.current, []);
    setPreviewVineyard(null);
  }, [previewVineyard]);

  // ── My location ──────────────────────────────────────────────────────────
  // The map follows the user (useful from a moving car) until they move it
  // themselves or open something; the location button picks it up again.
  const location = useUserLocation();
  const [nearbyOpen, setNearbyOpen] = useState(false);
  const followRef = useRef(false);
  const isMobileRef = useRef(isMobile);
  isMobileRef.current = isMobile;
  const userPosition = location.position;

  const centerOnUser = useCallback((pos, zoomIn) => {
    const map = mapRef.current;
    if (!map || !pos) return;
    const center = [pos.lng, pos.lat];
    // On a phone the "Near you" card covers the lower part of the map, so aim
    // for the middle of what's left above it
    const offset = [0, isMobileRef.current ? -110 : 0];
    // A rough fix (no GPS) gets a wider view than a street-level one
    const zoom = pos.accuracy > 800 ? 11 : Math.max(map.getZoom(), 14);
    moveAndSettle(map, center, (again) => {
      const opts = { center, offset, essential: true, freezeElevation: true };
      if (zoomIn && !again) map.flyTo({ ...opts, zoom, duration: 2500 });
      else map.easeTo({ ...opts, ...(zoomIn ? { zoom } : null), duration: again ? 500 : 800 });
    }, offset);
  }, []);

  // Location starts when someone enters the atlas, unless they turned it off
  // last time or have blocked it. 'waiting' until the first position decides
  // whether to take them there.
  const autoRef = useRef('idle');   // 'idle' | 'waiting' | 'done'
  autoLocateRef.current = () => {
    if (autoRef.current !== 'idle') return;
    autoRef.current = 'done';
    if (readLocationOff()) return;
    autoRef.current = 'waiting';
    location.start();
  };
  useEffect(() => {
    if (autoRef.current !== 'waiting' || !userPosition || !entranceDone || !mapLoaded) return;
    autoRef.current = 'done';
    // Anyone not near a vineyard keeps the statewide view; their pin is still on
    const [closest] = nearestVineyards(ALL_VINEYARDS, userPosition, 1);
    if (!closest || closest.distance > NEARBY_M) return;
    followRef.current = true;
    setNearbyOpen(true);
    centerOnUser(userPosition, true);
  }, [userPosition, entranceDone, mapLoaded, centerOnUser]);

  const handleLocate = useCallback(() => {
    autoRef.current = 'done';
    writeLocationOff(false);
    setNearbyOpen(true);
    setPreviewVineyard(null);   // shares the same spot on screen
    followRef.current = true;
    if (location.status === 'on') centerOnUser(location.position, true);
    else if (location.status !== 'locating') location.start();
  }, [location.status, location.position, location.start, centerOnUser]);

  const hadPositionRef = useRef(false);
  useEffect(() => {
    const first = !hadPositionRef.current;
    hadPositionRef.current = !!userPosition;
    if (!userPosition || !followRef.current) return;
    // Let the first zoom-in land before following small moves
    if (!first && mapRef.current?.isMoving()) return;
    centerOnUser(userPosition, first);
  }, [userPosition, centerOnUser]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return undefined;
    const release = (e) => {
      if (!e.originalEvent) return;
      followRef.current = false;
      if (autoRef.current === 'waiting') autoRef.current = 'done';   // already exploring: don't pull them away
    };
    const events = ['dragstart', 'zoomstart', 'pitchstart'];
    events.forEach((ev) => map.on(ev, release));
    return () => events.forEach((ev) => map.off(ev, release));
  }, [mapLoaded]);
  useEffect(() => {
    if (!selectedListing && !selectedAva) return;
    followRef.current = false;
    if (autoRef.current === 'waiting') autoRef.current = 'done';
  }, [selectedListing, selectedAva]);

  const openNearbyVineyard = useCallback(({ name, feature }) => {
    followRef.current = false;
    const group = name ? VINEYARD_ALL_BY_NAME[normalizeVineyardName(name)] : null;
    if (name) {
      const props = feature.properties || {};
      const listing = props.winery_id != null
        ? listingsRef.current.find((l) => l.id === Number(props.winery_id))
        : null;
      setSelectedListingRef.current?.(listing || vineyardOnlyListing(name, props));
      onVineyardFocusRef.current?.(name);
    }
    // Unnamed vineyards have no page; just frame them on the map
    focusAllVineyardsRef.current?.(group?.length ? group : [feature]);
  }, []);

  // ── 360° orbit ───────────────────────────────────────────────────────
  // Frames the vineyards at a steep pitch, then turns the camera once around
  // them over ORBIT_MS. Any pointer, wheel or touch on the map stops it, as does
  // leaving the winery.
  const ORBIT_MS = 30000;
  const orbitRef = useRef(null); // { raf, cleanup } while orbiting
  const [orbiting, setOrbiting] = useState(false);

  const stopOrbit = useCallback(() => {
    const o = orbitRef.current;
    if (o) {
      if (o.raf) cancelAnimationFrame(o.raf);
      o.cleanup();
      orbitRef.current = null;
    }
    setOrbiting(false);
  }, []);

  const startOrbit = useCallback((features) => {
    const map = mapRef.current;
    if (!map || !features?.length) return;
    stopOrbit();
    const bounds = getVineyardFeatureBounds(features);
    if (!bounds) return;
    const [[w, s], [e, n]] = bounds;
    const fit = map.cameraForBounds(bounds, { padding: { top: 90, bottom: 90, left: 70, right: 70 } });
    const zoom = Math.min(fit?.zoom ?? 15, features.length === 1 ? 16.2 : 15.6);

    const token = {};
    const canvas = map.getCanvasContainer();
    const interrupt = () => { if (orbitRef.current === token) stopOrbit(); };
    const events = ['mousedown', 'wheel', 'touchstart', 'keydown'];
    events.forEach((ev) => canvas.addEventListener(ev, interrupt, { passive: true }));
    token.cleanup = () => events.forEach((ev) => canvas.removeEventListener(ev, interrupt));
    orbitRef.current = token;
    setOrbiting(true);

    map.easeTo({ center: [(w + e) / 2, (s + n) / 2], zoom, pitch: 62, duration: 1600, essential: true });
    map.once('moveend', () => {
      if (orbitRef.current !== token) return;
      const t0 = performance.now();
      const b0 = map.getBearing();
      const frame = (now) => {
        if (orbitRef.current !== token) return;
        const t = Math.min(1, (now - t0) / ORBIT_MS);
        map.setBearing(b0 + 360 * t);
        if (t >= 1) { stopOrbit(); return; }
        token.raf = requestAnimationFrame(frame);
      };
      token.raf = requestAnimationFrame(frame);
    });
  }, [stopOrbit]);

  // Leaving the winery (or the page) ends an orbit
  useEffect(() => { if (!selectedListing) stopOrbit(); }, [selectedListing, stopOrbit]);
  useEffect(() => stopOrbit, [stopOrbit]);

  // Frame every parcel passed in. Shared by the sidebar's "View all vineyards"
  // button, the on-map winery badge and the imperative viewAllVineyards handle.
  const focusAllVineyards = useCallback((features) => {
    const map = mapRef.current;
    if (!map || !features?.length) return;
    setVineyardFocusMode(true);

    const bounds = getVineyardFeatureBounds(features);
    if (!bounds) return;

    const [[w, so], [e, n]] = bounds;
    moveAndSettle(map, [(w + e) / 2, (so + n) / 2], (again) => map.fitBounds(bounds, {
      padding: { top: 80, bottom: 80, left: 60, right: 60 },
      maxZoom: features.length === 1 ? 16.2 : 14.8,
      pitch: 40,
      curve: 1.4,
      speed: 0.55,
      essential: true,
      freezeElevation: true,
      ...(again ? { duration: 600 } : null),
    }));
  }, []);
  useEffect(() => { focusAllVineyardsRef.current = focusAllVineyards; }, [focusAllVineyards]);

  // Store the setter in a ref so the map's [] effect closure can call it
  useEffect(() => { setSelectedListingRef.current = setSelectedListingBoth; }, [setSelectedListingBoth]);
  useEffect(() => { onVineyardFocusRef.current = onVineyardFocus; }, [onVineyardFocus]);

  // Keep selectedAvaRef current so the imperative hover handler always reads the latest value
  useEffect(() => { selectedAvaRef.current = selectedAva; }, [selectedAva]);

  // ── Vineyard filter overlay: feature-state matched + dim base layers ────
  // Re-applies whenever the matched id list or filters-active flag changes.
  // Also re-applies after the vineyards-reference source loads more tiles
  // (PMTiles streams in tiles as the user pans/zooms, and feature-state
  // only sticks for features currently in memory).
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!mapLoaded) return;

    const apply = () => {
      const next = setVineyardMatchedFeatureStates(
        map,
        matchedParcelIds || [],
        prevMatchedIdsRef.current,
      );
      if (next) prevMatchedIdsRef.current = next;
    };

    apply();

    // Re-apply when new tiles arrive for the vineyards-reference source so
    // newly-loaded matched parcels light up.
    const onSourceData = (e) => {
      if (e.sourceId !== 'vineyards-reference') return;
      if (!e.isSourceLoaded) return;
      apply();
    };
    map.on('sourcedata', onSourceData);
    return () => { map.off('sourcedata', onSourceData); };
  }, [matchedParcelIds, filtersActive, mapLoaded]);

  // ── Panel hover: swap dedicated highlight source — no moveLayer, no setPaintProperty ──
  const handleMapHoverAva = useCallback((slug) => {
    const map = mapRef.current;
    if (!map) return;
    const src = map.getSource('ava-hover');
    if (!src) return;
    if (!slug) {
      src.setData({ type: 'FeatureCollection', features: [] });
      return;
    }
    const data = avaDataRef.current[slug];
    if (data) src.setData(data);
  }, []);

  // ── Vineyard card hover → highlight one or more parcels on the map ─────
  const onVineyardHover = useCallback((featureOrFeatures) => {
    const map = mapRef.current;
    if (!map) return;
    const features = Array.isArray(featureOrFeatures)
      ? featureOrFeatures
      : (featureOrFeatures ? [featureOrFeatures] : []);
    setHoveredVineyards(map, features);
  }, []);

  // ── "View All Vineyards" → fit map to combined bbox of every parcel ──
  const onViewAllVineyards = useCallback((features) => {
    const map = mapRef.current;
    if (!map || !features?.length) return;
    setVineyardFocusMode(true);

    const bounds = getVineyardFeatureBounds(features);
    if (!bounds) return;

    const isSingleFeature = features.length === 1;

    map.fitBounds(
      bounds,
      {
        padding: { top: 80, bottom: 80, left: 60, right: 60 },
        maxZoom: isSingleFeature ? 16.2 : 14.8,
        pitch: 40,
        curve: 1.4,
        speed: 0.55,
        essential: true,
      }
    );
  }, []);

  // Refs to share current filter state with map effects without stale closures
  const insideIdsRef = useRef(null);

  useEffect(() => {
    if (!selectedListing) setVineyardFocusMode(false);
  }, [selectedListing]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    if (!map.getStyle?.() || !map.isStyleLoaded?.()) return;
    // Keep markers explorable in both modes; use soft-focus instead of full hide.
    setListingVisibilityForVineyardFocus(map, false);
    setListingVisibilityForIntro(map, markersVisible);
    setListingVisualizationVisibility(
      map,
      markersVisible && listingFilterMode !== LISTING_FILTER_MODES.noWineriesVisualized,
    );
    const vineyardsVisible = listingFilterMode !== LISTING_FILTER_MODES.noVineyardsVisualized;
    setVineyardVisualizationVisibility(map, vineyardsVisible);
    if (vineyardTheme === 'hidden') hideReferenceVineyards(map);
    // Vineyard/listing soft-focus is owned by the vineyardScope authority effect below.
  }, [selectedListing, mapLoaded, introComplete, markersVisible, listingFilterMode, activeLayer, vineyardTheme]);

  // ── Single authority for vineyard + listing emphasis ─────────────────
  // `vineyardScope` comes straight from the sidebar's current page level, so
  // this is the one place that decides bright-vs-dimmed. Runs through
  // runWhenStyleReady so a write is never silently dropped mid-flyTo (the old
  // bug where leaving a winery left every vineyard stuck dimmed/invisible).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    runWhenStyleReady(map, () => {
      applyVineyardEmphasis(map, { scope: vineyardScope, filtersActive });
      setListingSoftFocus(map, vineyardScope === 'winery');
    });
  }, [vineyardScope, filtersActive, mapLoaded]);

  // Outline-only vineyards: flag the map, swap which outline shows, then re-run
  // emphasis so the reference fill's opacity is rewritten under the new mode.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    vineyardOutlineOnly.set(map, vineyardOutline);
    runWhenStyleReady(map, () => {
      const vineyardsVisible = listingFilterMode !== LISTING_FILTER_MODES.noVineyardsVisualized
        && vineyardTheme !== 'hidden';
      if (map.getLayer('vineyards-outline-line')) {
        map.setLayoutProperty('vineyards-outline-line', 'visibility', vineyardOutline && vineyardsVisible ? 'visible' : 'none');
      }
      if (map.getLayer('vineyards-theme-line')) {
        map.setLayoutProperty('vineyards-theme-line', 'visibility', vineyardOutline || !vineyardsVisible ? 'none' : 'visible');
      }
      applyVineyardEmphasis(map, { scope: vineyardScope, filtersActive });
    });
  }, [vineyardOutline, listingFilterMode, vineyardScope, filtersActive, mapLoaded, vineyardTheme]);
  const listingFilterModeRef = useRef(LISTING_FILTER_MODES.allWineries);
  const vineyardRecidSetRef = useRef(new Map());

  // Keep filter refs in sync with state
  useEffect(() => {
    listingFilterModeRef.current = listingFilterMode;
  }, [listingFilterMode]);

  useEffect(() => {
    vineyardRecidSetRef.current = vineyardRecidSet;
  }, [vineyardRecidSet]);

  // Keep listingsRef in sync so map event handler closures can access current listings
  useEffect(() => {
    listingsRef.current = listings;
    // If the map and listings source are ready, refresh the listings source
    const map = mapRef.current;
    if (map && mapLoaded && map.getSource('listings')) {
      map.getSource('listings').setData(
        buildListingsGeoJSON(listings, listingFilterModeRef.current, vineyardRecidSetRef.current, insideIdsRef.current)
      );
    }
  }, [listings, mapLoaded]);

  // Fetch wineries from API on mount
  useEffect(() => {
    // Every wine organization statewide, keyed by organization id, with its
    // tasting rooms (one map point each). Growers with no tasting room have no
    // point; their vineyards are how you reach them.
    fetch(`${API_BASE}/api/wineries/organizations?association=${ASSOCIATION}`, { headers: API_HEADERS })
      .then(async (r) => {
        if (!r.ok) throw new Error(`Organizations API request failed (${r.status})`);
        const parsed = await r.json();
        if (!Array.isArray(parsed?.organizations)) {
          throw new Error('Organizations API returned an unexpected response shape');
        }
        return parsed.organizations;
      })
      .then(orgs => {
        const loaded = orgs.map((o, i) => {
          const rooms = Array.isArray(o.tasting_rooms) ? o.tasting_rooms : [];
          const primary = rooms[0] || null;
          return {
            id:       o.id,
            num:      i + 1,
            title:    o.title,
            rooms,
            lng:      primary ? primary.lng : null,
            lat:      primary ? primary.lat : null,
            // Statewide every organization is a wine organization (winery or
            // grower), except lodging/restaurants that own vineyards: they
            // keep their category, so they open from their vineyards but stay
            // out of the winery points, list and counts.
            category: o.category === 'hotel' || o.category === 'restaurant' ? o.category : 'winery',
          };
        });
        setListings(loaded);
      })
      .catch(err => console.error('WVWAMap: failed to load wineries from API', err));
  }, []);

  const activeFilterLabel = useMemo(() => {
    if (listingFilterMode === LISTING_FILTER_MODES.withVineyardPolygons) {
      return 'Wineries with Vineyard Polygons';
    }
    if (listingFilterMode === LISTING_FILTER_MODES.withoutVineyardPolygons) {
      return 'Wineries without Vineyard Polygons';
    }
    if (listingFilterMode === LISTING_FILTER_MODES.noVineyardsVisualized) {
      return 'No Vineyards Visualized';
    }
    if (listingFilterMode === LISTING_FILTER_MODES.noWineriesVisualized) {
      return 'No Wineries Visualized';
    }
    return 'All Wineries & Vineyards';
  }, [listingFilterMode]);

  // ── Sync hovered-listing source with hoveredListing state ────────────
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    const src = map.getSource('hovered-listing');
    if (!src) return;
    if (!hoveredListing) {
      src.setData({ type: 'FeatureCollection', features: [] });
      return;
    }
    const presetColor = getListingSymbologyConfig(listingSymbologyPreset).markerFillColor;
    src.setData({
      type: 'FeatureCollection',
      features: listingRoomFeatures(hoveredListing, { color: presetColor, num: String(hoveredListing.num) }),
    });
  }, [hoveredListing, mapLoaded, listingSymbologyPreset]);

  // ── Sync selected-listing source with selectedListing state ──────────
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    const src = map.getSource('selected-listing');
    if (!src) return;
    // Vineyard-only selections have no tasting-room point to mark
    if (!selectedListing || selectedListing.vineyardOnly) {
      src.setData({ type: 'FeatureCollection', features: [] });
      return;
    }
    const cat = LISTING_CATEGORIES[selectedListing.category];
    src.setData({
      type: 'FeatureCollection',
      features: listingRoomFeatures(selectedListing, { color: cat.color, num: String(selectedListing.num) }),
    });
  }, [selectedListing, mapLoaded]);

  // ── Sync vineyard highlight source with selectedListing state ─────────
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    const src = map.getSource('vineyards-selected');
    if (!src) return;

    if (!selectedListing) {
      src.setData({ type: 'FeatureCollection', features: [] });
      map.getSource('vineyards-focused')?.setData({ type: 'FeatureCollection', features: [] });
      setSelectedVineyards([]);
      return;
    }

    const features = VINEYARD_BY_ORG[selectedListing.id] ?? [];
    setSelectedVineyards(features);
    src.setData({ type: 'FeatureCollection', features });

    // Keep selected parcel layers on top
    normalizeOverlayAndLabelOrder(map, basemapLabelLayerIdsRef.current);
  }, [selectedListing, mapLoaded]);

  // ── Fetch 1m LiDAR topo stats for each selected parcel ───────────────
  useEffect(() => {
    if (!selectedVineyards.length) {
      setParcelTopoStats({});
      return;
    }
    const ids = [...new Set(selectedVineyards.map(f => f.properties?.id).filter(Boolean))]
      .filter((id) => !missingParcelTopoStatsIdsRef.current.has(id));
    if (!ids.length) return;

    Promise.all(
      ids.map(id =>
        fetch(`${API_BASE}/api/vineyards/parcels/${id}/topo-stats`, { headers: API_HEADERS })
          .then((r) => {
            if (r.status === 404) {
              missingParcelTopoStatsIdsRef.current.add(id);
              return null;
            }
            return r.ok ? r.json() : null;
          })
          .catch(() => null)
      )
    ).then(results => {
      const stats = {};
      results.forEach(r => { if (r?.parcel_id && r?.topo) stats[r.parcel_id] = r.topo; });
      setParcelTopoStats(stats);
    });
  }, [selectedVineyards]);

  const isClimateActive = isClimateMapLayer(activeLayer);
  const isTopoActive    = ['elevation', 'slope', 'aspect'].includes(activeLayer);

  // ── Vineyard terrain view ─────────────────────────────────────────────
  // The open vineyard's own range for the active terrain layer, from its 1m
  // lidar stats: elevation lowest → highest point, slope 10th → 90th
  // percentile. The terrain ramp is stretched over it (TopographyLayer).
  const terrainStretch = useMemo(() => {
    if (!focusedVineyardFeatures.length || !['elevation', 'slope'].includes(activeLayer)) return null;
    const rows = focusedVineyardFeatures.map((f) => parcelTopoStats?.[f.properties?.id]).filter(Boolean);
    const [loKey, hiKey] = activeLayer === 'elevation'
      ? ['elevation_min_ft', 'elevation_max_ft'] : ['slope_p10_deg', 'slope_p90_deg'];
    const los = rows.map((r) => r[loKey]).filter((v) => v != null);
    const his = rows.map((r) => r[hiKey]).filter((v) => v != null);
    if (!los.length || !his.length) return null;
    return [Math.floor(Math.min(...los)), Math.ceil(Math.max(...his))];
  }, [focusedVineyardFeatures, activeLayer, parcelTopoStats]);
  // Tell the page when the terrain view is on (a vineyard open + a terrain
  // layer), with the stretched range for elevation/slope (null for aspect),
  // so the map key can show only the terrain legend.
  const terrainViewOn = isTopoActive && focusedVineyardFeatures.length > 0;
  useEffect(() => {
    onTerrainStretchChange?.(terrainViewOn ? { layer: activeLayer, range: terrainStretch } : null);
  }, [terrainViewOn, terrainStretch?.[0], terrainStretch?.[1], activeLayer]); // eslint-disable-line react-hooks/exhaustive-deps

  // With a vineyard open and a terrain layer (elevation, slope, aspect) on,
  // grey out everything outside that vineyard so its own terrain is all that
  // reads. Sits above the overlays and the other vineyards, below the open
  // winery's outlines.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    const SRC = 'vineyard-terrain-mask';
    const LAYER = 'vineyard-terrain-mask-fill';
    const mask = isTopoActive && focusedVineyardFeatures.length
      ? buildOutsideMask(focusedVineyardFeatures)
      : null;
    runWhenStyleReady(map, () => {
      try {
        if (!mask) {
          if (map.getLayer(LAYER)) map.setLayoutProperty(LAYER, 'visibility', 'none');
          return;
        }
        const data = { type: 'FeatureCollection', features: [mask] };
        if (map.getSource(SRC)) map.getSource(SRC).setData(data);
        else map.addSource(SRC, { type: 'geojson', data });
        if (!map.getLayer(LAYER)) {
          map.addLayer({
            id: LAYER, type: 'fill', source: SRC,
            paint: { 'fill-color': '#0E1116', 'fill-opacity': 0.62 },
          }, map.getLayer('vineyards-selected-fill') ? 'vineyards-selected-fill' : undefined);
        }
        map.setLayoutProperty(LAYER, 'visibility', 'visible');
      } catch { /* style reloading */ }
    });
  }, [isTopoActive, focusedVineyardFeatures, mapLoaded]);
  const isEarthActive   = isEarthLayer(activeLayer);

  // "Colour vineyards by": swaps the fill-colour expression on the existing
  // vineyard fills. 'ownership' restores the member-graph identity colours;
  // hover, selection, filters and click behaviour are untouched either way.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    const cfg = VINEYARD_THEMES[vineyardTheme] ?? VINEYARD_THEMES.ownership;
    const expression = cfg.paint ?? buildVineyardFillColorExpression();
    for (const id of ['vineyards-reference-fill', 'vineyards-selected-fill']) {
      if (map.getLayer(id)) {
        try { map.setPaintProperty(id, 'fill-color', expression); } catch { /* style reloading */ }
      }
    }
    for (const id of ['vineyards-outline-line', 'vineyards-overview-line']) {
      if (map.getLayer(id)) {
        try { map.setPaintProperty(id, 'line-color', expression); } catch { /* style reloading */ }
      }
    }

    // In a data theme the fills can match the raster underneath (elevation uses
    // the same ramp as the Elevation layer), so outline the blocks to keep their
    // shapes readable. Ownership needs no outline — its hues already separate.
    const OUTLINE_ID = 'vineyards-theme-line';
    try {
      if (map.getLayer(OUTLINE_ID)) map.removeLayer(OUTLINE_ID);
      if (cfg.paint && map.getLayer('vineyards-reference-fill')) {
        map.addLayer({
          id: OUTLINE_ID,
          type: 'line',
          source: 'vineyards-reference',
          'source-layer': 'vineyard_blocks',
          paint: {
            'line-color': 'rgba(255, 255, 255, 0.75)',
            'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.4, 15, 1.2],
          },
        }, 'vineyards-reference-passive-fill');
        // Outline-only mode already outlines every block, in the theme colour
        if (vineyardOutlineOnly.get(map)) map.setLayoutProperty(OUTLINE_ID, 'visibility', 'none');
      }
    } catch { /* style reloading */ }

    // Report which classes are actually on screen so the legend can drop the
    // ones this region never has (e.g. Ultramafic soils in the Willamette).
    if (!cfg.legendKey || !onVineyardThemeValuesChange) return undefined;
    const report = () => {
      try {
        const feats = map.querySourceFeatures('vineyards-reference', { sourceLayer: 'vineyard_blocks' });
        const values = new Set();
        let missing = false;
        for (const f of feats) {
          const v = f.properties?.[cfg.legendKey];
          if (v === undefined || v === null || v === '') missing = true;
          else values.add(String(v));
        }
        onVineyardThemeValuesChange({ values, missing });
      } catch { /* source not ready */ }
    };
    report();
    map.on('idle', report);
    return () => { map.off('idle', report); };
  }, [vineyardTheme, mapLoaded]); // eslint-disable-line react-hooks/exhaustive-deps

  // Outlined vineyards over a background layer take that layer's contrast
  // colour (overlayContrastColor); otherwise the theme's own colours / white.
  // Declared after the theme effect so it has the last word on these colours.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    const contrast = vineyardOutline ? overlayContrastColor(activeLayer, vineyardTheme) : null;
    const cfg = VINEYARD_THEMES[vineyardTheme] ?? VINEYARD_THEMES.ownership;
    const themeColor = cfg.paint ?? buildVineyardFillColorExpression();
    runWhenStyleReady(map, () => {
      try {
        for (const id of ['vineyards-outline-line', 'vineyards-overview-line']) {
          if (map.getLayer(id)) map.setPaintProperty(id, 'line-color', contrast ?? themeColor);
        }
        if (map.getLayer('vineyards-selected-line')) {
          map.setPaintProperty('vineyards-selected-line', 'line-color', contrast ?? VINEYARD_OUTLINE_WHITE);
        }
      } catch { /* style reloading */ }
    });
  }, [vineyardTheme, vineyardOutline, activeLayer, mapLoaded]);

  const viewPaddingRef = useRef(viewPadding);
  useEffect(() => {
    if (viewPaddingRef.current === viewPadding) return;
    viewPaddingRef.current = viewPadding;
    mapRef.current?.setPadding(viewPadding ?? { top: 0, bottom: 0, left: 0, right: 0 });
  }, [viewPadding]);

  // ── Map initialization ────────────────────────────────────────────────
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: mapContainerRef.current,
      style: MAP_STYLE,
      center: [-90, 20],
      zoom: 1.8,
      pitch: 0,
      bearing: 0,
      minPitch: 0,
      maxPitch: 85,
      projection: { type: 'globe' },
      // No on-map credit button: credits are in the sidebar's About section
      // (shared MapCredits.jsx)
      attributionControl: false,
      // Attach the internal API key to our own vector-tile requests (the tile
      // endpoint sits behind requireApiKey; MapLibre can't set headers per
      // source, so we do it here). External tiles (basemap, terrain) untouched.
      transformRequest: (url) => (
        API_HEADERS['x-api-key'] && url.includes('/api/vineyards/tiles/')
          ? { url, headers: { ...API_HEADERS } }
          : { url }
      ),
    });

    if (viewPaddingRef.current) map.setPadding(viewPaddingRef.current);

    // Compass is rendered by the custom MapControls component

    map.on('load', async () => {
      basemapLabelLayerIdsRef.current = (map.getStyle()?.layers || [])
        .filter((layer) => layer.type === 'symbol')
        .map((layer) => layer.id);

      // 3D terrain
      map.addSource('terrainSource', {
        type: 'raster-dem',
        tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
        encoding: 'terrarium',
        tileSize: 256,
        maxzoom: 15,
      });
      map.setTerrain({ source: 'terrainSource', exaggeration: 2.0 });
      map.setMaxPitch(71);

      // Space background + atmospheric halo for globe projection
      // setFog was removed in MapLibre GL JS v5 — guard to avoid TypeError
      if (typeof map.setFog === 'function') {
        try {
          // audit-ignore-start globe-fog-colors
          map.setFog({
            'space-color': '#000000',
            'star-intensity': 0.0,
            'color': 'rgba(30, 60, 120, 0.6)',
            'high-color': 'rgba(10, 30, 80, 0.8)',
            'horizon-blend': 0.08,
          });
          // audit-ignore-end
        } catch (e) {
          // ignore — unsupported in this MapLibre version
        }
      }

      // ── Globe rotation during entrance screen ──────────────────────────
      // Rotate around Earth's polar axis: keep bearing=0 (north-up) and
      // advance the center longitude westward — prograde (west-to-east) rotation.
      let rotateLng = -90;
      const rotateGlobe = () => {
        rotateLng = ((rotateLng + 0.3 + 180) % 360) - 180;
        map.setCenter([rotateLng, 20]);
        rotationAnimRef.current = requestAnimationFrame(rotateGlobe);
      };
      rotationAnimRef.current = requestAnimationFrame(rotateGlobe);
      onMapReady?.();

      // ── World wine region callouts (Option A — minimal cartographic) ───
      const wineGeoJSON = {
        type: 'FeatureCollection',
        features: WORLD_WINE_REGIONS.map(r => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [r.lng, r.lat] },
          properties: { name: r.name, country: r.country, offset: r.offset, anchor: r.anchor },
        })),
      };
      map.addSource('wine-regions', { type: 'geojson', data: wineGeoJSON });

      // Small white dot at each region
      map.addLayer({
        id: 'wine-region-dots',
        type: 'circle',
        source: 'wine-regions',
        paint: {
          'circle-radius': 3,
          'circle-color': MAP_PARCHMENT,
          'circle-opacity': 0.85,
          'circle-stroke-width': 0,
        },
      });

      // Region name label — per-feature offset and anchor via case expressions
      // so each label floats in a unique diagonal direction to avoid collisions.
      const textOffsetExpr = ['case',
        ...WORLD_WINE_REGIONS.flatMap(r => [['==', ['get', 'id'], r.id], ['literal', r.offset]]),
        ['literal', [1.4, 0]],
      ];
      const textAnchorExpr = ['case',
        ...WORLD_WINE_REGIONS.flatMap(r => [['==', ['get', 'id'], r.id], r.anchor]),
        'left',
      ];
      map.addLayer({
        id: 'wine-region-labels',
        type: 'symbol',
        source: 'wine-regions',
        layout: {
          'text-field': ['get', 'name'],
          'text-font': ['Open Sans Regular', 'Arial Unicode MS Regular'],
          'text-size': 11,
          'text-anchor': textAnchorExpr,
          'text-offset': textOffsetExpr,
          'text-justify': 'auto',
          'text-allow-overlap': true,
          'text-ignore-placement': true,
          'symbol-placement': 'point',
        },
        paint: {
          'text-color': MAP_PARCHMENT,
          'text-opacity': 0.9,
          'text-halo-color': 'rgba(0,0,0,0.5)',
          'text-halo-width': 1,
        },
      });

      // Diagonal leader lines — endpoint computed from each region's 2D offset
      const degPerEmX = 2.2; // approximate degrees per em at globe zoom ~1.8
      const degPerEmY = 1.8;
      const lineFeatures = WORLD_WINE_REGIONS.map(r => ({
        type: 'Feature',
        geometry: {
          type: 'LineString',
          coordinates: [
            [r.lng, r.lat],
            [r.lng + r.offset[0] * degPerEmX * 0.6, r.lat + r.offset[1] * degPerEmY * 0.6],
          ],
        },
        properties: {},
      }));
      map.addSource('wine-region-lines', { type: 'geojson', data: { type: 'FeatureCollection', features: lineFeatures } });
      map.addLayer({
        id: 'wine-region-leader-lines',
        type: 'line',
        source: 'wine-region-lines',
        paint: {
          'line-color': MAP_PARCHMENT,
          'line-opacity': 0.35,
          'line-width': 1,
        },
      }, 'wine-region-dots'); // insert below dots so dots render on top

      // ── Load the region boundary (the state of Oregon) ───────────────
      const wvRes = await fetch(REGION_BOUNDARY_FILE);
      const wvData = await wvRes.json();

      // Build an inverted mask: world bbox with WV polygon cut out as a hole.
      // This darkens everything outside Oregon (WA, ID, CA, NV and the ocean).
      const collectRingsForMask = (geojson) => {
        const rings = [];
        const add = (geom) => {
          if (!geom) return;
          if (geom.type === 'Polygon') rings.push(...geom.coordinates);
          else if (geom.type === 'MultiPolygon') geom.coordinates.forEach(p => rings.push(...p));
        };
        if (geojson.type === 'Feature') add(geojson.geometry);
        else if (geojson.type === 'FeatureCollection') geojson.features.forEach(f => add(f.geometry));
        else add(geojson);
        return rings;
      };
      const wvRings = collectRingsForMask(wvData);
      const worldBbox = [[-180, -90], [180, -90], [180, 90], [-180, 90], [-180, -90]];
      const maskData = {
        type: 'FeatureCollection',
        features: [{
          type: 'Feature',
          geometry: {
            type: 'Polygon',
            // First ring = world bbox (outer), subsequent rings = WV holes
            coordinates: [worldBbox, ...wvRings],
          },
          properties: {},
        }],
      };
      map.addSource('wv-mask', { type: 'geojson', data: maskData });
      map.addLayer({
        id: 'wv-mask-fill',
        type: 'fill',
        source: 'wv-mask',
        layout: { visibility: 'none' }, // hidden until intro flyTo completes
        paint: {
          'fill-color': '#1a1a1a',
          // Stronger than WVWA's 0.38 so the state line reads at statewide zoom.
          'fill-opacity': 0.6,
        },
      });


      map.addSource('wv-boundary', { type: 'geojson', data: wvData });
      // Solid border around the state of Oregon
      map.addLayer({
        id: 'wv-boundary-line',
        type: 'line',
        source: 'wv-boundary',
        paint: {
          'line-color': '#FFFFFF',
          'line-width': 2.5,
          'line-opacity': 1.0,
        },
      });

      // ── Load vineyard parcels ─────────────────────────────────────────
      try {
        // Fetch all vineyard parcels once. Color is driven by WVWA membership:
        // member-owned parcels render green via the "linked" layer below; everyone
        // else renders gray via the reference layers (same is_member flag).
        const parcelLookupRes = await fetch(`${API_BASE}/api/vineyards/parcels?association=${ASSOCIATION}`, { headers: API_HEADERS });
        const parcelLookupGeoJSON = parcelLookupRes.ok
          ? await parcelLookupRes.json()
          : { type: 'FeatureCollection', features: [] };

        // Green "linked" layer = WVWA-member-owned parcels only.
        const vineyardFeatures = (parcelLookupGeoJSON.features || [])
          .filter((f) => f?.properties?.is_member === true);

        ALL_VINEYARDS = parcelLookupGeoJSON.features || [];
        VINEYARD_BY_ORG = {};
        VINEYARD_ALL_BY_NAME = {};
        for (const feature of parcelLookupGeoJSON.features || []) {
          const orgId = feature?.properties?.winery_id;
          if (orgId != null) {
            if (!VINEYARD_BY_ORG[orgId]) VINEYARD_BY_ORG[orgId] = [];
            VINEYARD_BY_ORG[orgId].push(feature);
          }
          const vname = (feature?.properties?.vineyard_name || '').trim().toLowerCase();
          if (vname) {
            if (!VINEYARD_ALL_BY_NAME[vname]) VINEYARD_ALL_BY_NAME[vname] = [];
            VINEYARD_ALL_BY_NAME[vname].push(feature);
          }
        }
        setVineyardRecidSet(new Map(
          Object.entries(VINEYARD_BY_ORG)
            .map(([id, features]) => {
              const numId = Number(id);
              if (!Number.isFinite(numId)) return null;
              // Count unique vineyard groups by name (mirrors WineryDetailView grouping)
              const keys = new Set(features.map((f, i) => {
                const p = f.properties || {};
                const name = (p.vineyard_name || p.Vineyard_Name || p.A1_VineyardName || '').trim();
                return name ? `name:${name.toLowerCase()}` : `block:${i}`;
              }));
              return [numId, keys.size];
            })
            .filter(Boolean)
        ));

        LINKED_VINEYARD_BY_ORG = {};
        for (const feature of vineyardFeatures) {
          const orgId = feature?.properties?.winery_id;
          if (orgId != null) {
            if (!LINKED_VINEYARD_BY_ORG[orgId]) LINKED_VINEYARD_BY_ORG[orgId] = [];
            LINKED_VINEYARD_BY_ORG[orgId].push(feature);
          }
        }

        VINEYARD_FEATURES_BY_NAME = {};
        for (const feature of vineyardFeatures) {
          const name = (feature?.properties?.vineyard_name || '').trim().toLowerCase();
          if (name) {
            if (!VINEYARD_FEATURES_BY_NAME[name]) VINEYARD_FEATURES_BY_NAME[name] = [];
            VINEYARD_FEATURES_BY_NAME[name].push(feature);
          }
        }

        // White reference polygons — all three datasets.
        // Served as live vector tiles from PostGIS (ST_AsMVT), so DB edits show
        // up on the map with no regeneration/upload. Same source in dev + prod.
        // Tiles carry one feature per BLOCK; the vineyard_id feature id makes
        // every block of a vineyard share one id, so feature-state
        // (matched/hover) applies to the whole vineyard.
        ensureVineyardHatchPattern(map);
        map.addSource('vineyards-reference', {
          type: 'vector',
          tiles: [VINEYARD_TILES_URL],
          // From the statewide opening view: vineyards show at every zoom
          minzoom: 5,
          maxzoom: 14,
          // No promoteId: ST_AsMVT already stamps each feature's id with
          // vineyard_id (its feature_id_name), so every block of a vineyard
          // shares one id and feature-state (matched/hover) covers the whole
          // vineyard. Adding promoteId here would look for a now-consumed
          // `vineyard_id` property and blank out the id instead.
        });

        map.addLayer({
          id: 'vineyards-reference-fill',
          type: 'fill',
          source: 'vineyards-reference',
          'source-layer': 'vineyard_blocks',
          paint: { 'fill-color': buildVineyardFillColorExpression(), 'fill-opacity': 0.82 },
        });
        // Overview stroke (see vineyardOverviewLineOpacity)
        map.addLayer({
          id: 'vineyards-overview-line',
          type: 'line',
          source: 'vineyards-reference',
          'source-layer': 'vineyard_blocks',
          maxzoom: 12,
          paint: {
            'line-color': buildVineyardFillColorExpression(),
            'line-width': ['interpolate', ['linear'], ['zoom'], 5, 2.6, 8, 2.2, 10, 1.4, 11, 0.8],
            'line-opacity': vineyardOverviewLineOpacity(),
          },
        });
        // Outline-only mode (see setReferenceFillOpacity): borders in the fill colour
        map.addLayer({
          id: 'vineyards-outline-line',
          type: 'line',
          source: 'vineyards-reference',
          'source-layer': 'vineyard_blocks',
          layout: { visibility: 'none' },
          paint: {
            'line-color': buildVineyardFillColorExpression(),
            'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.6, 13, 1.4, 16, 2.4],
          },
        });
        // No resting borders: vineyards read as solid color shapes. Adjacent
        // members always differ in hue (graph coloring), so hue alone separates
        // them; grey/white classes intentionally merge where they touch.
        // Near-transparent hit-target for non-member hover (kept from the old
        // "passive" style; the visible grey now comes from the fill expression).
        map.addLayer({
          id: 'vineyards-reference-passive-fill',
          type: 'fill',
          source: 'vineyards-reference',
          'source-layer': 'vineyard_blocks',
          paint: { 'fill-color': '#000000', 'fill-opacity': 0.01 },
        });

        // Linked Adelsheim polygons rendered in green above the white base.
        // Loaded from API (replaces the nested vineyard_polygons in the public GeoJSON).
        map.addSource('vineyards-linked', {
          type: 'geojson',
          data: {
            type: 'FeatureCollection',
            features: vineyardFeatures,
          },
          promoteId: 'id',
        });
        map.addLayer({
          id: 'vineyards-linked-fill',
          type: 'fill',
          source: 'vineyards-linked',
          paint: {
            // Near-transparent hit-target for pointer interactions on member
            // parcels only. Membership is now shown by the reference fill's
            // identity color, so this layer no longer tints (was green).
            'fill-color': '#22C55E',
            'fill-opacity': 0.01,
          },
        });
        map.addLayer({
          id: 'vineyards-linked-line',
          type: 'line',
          source: 'vineyards-linked',
          paint: {
            // Retired as the membership signal (color does that now); kept as a
            // no-op layer so the many guarded writers referencing it stay valid.
            'line-color': '#3FAF79',
            'line-width': 1.4,
            'line-opacity': 0,
          },
        });

        // ── Filter-match overlay ────────────────────────────────────────────
        // Highlights vineyard parcels whose feature-state `matched` is true
        // (set by setVineyardMatchedFeatureStates when the user applies filters).
        // Sourced from the same vineyards-reference vector-tile source.
        const matchedSourceLayer = { 'source-layer': 'vineyard_blocks' };
        map.addLayer({
          id: 'vineyards-matched-fill',
          type: 'fill',
          source: 'vineyards-reference',
          ...matchedSourceLayer,
          paint: {
            'fill-color': '#DC2626',
            'fill-opacity': [
              'case',
              ['boolean', ['feature-state', 'matched'], false],
              0.32,
              0,
            ],
          },
        });
        map.addLayer({
          id: 'vineyards-matched-line',
          type: 'line',
          source: 'vineyards-reference',
          ...matchedSourceLayer,
          paint: {
            'line-color': '#DC2626',
            'line-width': 1.6,
            'line-opacity': [
              'case',
              ['boolean', ['feature-state', 'matched'], false],
              0.92,
              0,
            ],
          },
        });

        map.addSource('vineyards-reference-hover', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
        addStripeLayer(map, { id: 'vineyards-reference-hover-stripes', source: 'vineyards-reference-hover' });
        addOutlineLayer(map, { id: 'vineyards-reference-hover-line', source: 'vineyards-reference-hover', color: VINEYARD_OUTLINE_WHITE, width: 2.8 });
        map.addSource('vineyards-passive-hover', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
        addOutlineLayer(map, { id: 'vineyards-passive-hover-line', source: 'vineyards-passive-hover', color: VINEYARD_OUTLINE_WHITE, width: 2.8, opacity: 0.9 });

        // Hover on linked vineyard parcels only.
        map.on('mouseenter', 'vineyards-linked-fill', () => {
          map.getCanvas().style.cursor = 'pointer';
        });
        map.on('mousemove', 'vineyards-linked-fill', (e) => {
          if (isTouchRef.current) return;   // no hover on touch; the pill does this job
          if (!e.features?.length) return;
          const passiveHoverSrc = map.getSource('vineyards-passive-hover');
          if (passiveHoverSrc) {
            passiveHoverSrc.setData({ type: 'FeatureCollection', features: [] });
          }
          const hoveredFeature = e.features[0];
          const hoveredProps = hoveredFeature?.properties || {};
          const wineryOrgId = hoveredProps.winery_id != null
            ? Number(hoveredProps.winery_id)
            : null;
          const normalizedName = normalizeVineyardName(getVineyardNameFromProperties(hoveredProps));
          const linkedListing = wineryOrgId != null
            ? (listingsRef.current.find((l) => l.id === wineryOrgId) || null)
            : null;
          // Always highlight all parcels in the same vineyard-name group
          const groupFeatures = normalizedName && VINEYARD_FEATURES_BY_NAME[normalizedName]
            ? VINEYARD_FEATURES_BY_NAME[normalizedName]
            : [{ type: 'Feature', geometry: hoveredFeature.geometry, properties: hoveredProps }];
          onVineyardHover(groupFeatures);
          const org = hoveredProps.vineyard_org || hoveredProps.winery_title || 'Unknown Organization';
          setHoveredVineyardOrganization(linkedListing ? null : org);

          const wineryName = hoveredProps.winery_title || hoveredProps.vineyard_org || 'Unknown Winery';
          const vineyardName = hoveredProps.vineyard_name || hoveredProps.Vineyard_Name || hoveredProps.A1_VineyardName || '';
          const popupHtml = `<div style="
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            padding: 8px 12px;
            line-height: 1.4;
            font-size: 13px;
          ">
            <div style="font-weight: 600; color: ${UI.popupLabelColor};">Winery: <span style="font-weight: 400;">${wineryName}</span></div>
            ${vineyardName ? `<div style="font-weight: 600; color: ${UI.popupLabelColor}; margin-top: 2px;">Vineyard: <span style="font-weight: 400;">${vineyardName}</span></div>` : ''}
          </div>`;
          if (!vineyardPopupRef.current) {
            vineyardPopupRef.current = new maplibregl.Popup({
              closeButton: false, closeOnClick: false, offset: 15,
              className: 'vineyard-hover-popup',
            });
          }
          vineyardPopupRef.current.setLngLat(e.lngLat).setHTML(popupHtml).addTo(map);
        });
        map.on('click', 'vineyards-linked-fill', (e) => {
          if (!e.features?.length) return;
          // Remove hover popup on click
          if (vineyardPopupRef.current) { vineyardPopupRef.current.remove(); vineyardPopupRef.current = null; }
          const clickedFeature = e.features[0];
          const clickedProps = clickedFeature?.properties || {};
          const wineryOrgId = clickedProps.winery_id != null
            ? Number(clickedProps.winery_id)
            : null;
          if (wineryOrgId == null) return;
          const linkedListing = listingsRef.current.find((l) => l.id === wineryOrgId) || null;
          const vineyardName = getVineyardNameFromProperties(clickedProps) || null;

          // Touch: first tap only previews. Outline the vineyard and name it in
          // a pill, so the user can see what they hit before committing screen
          // space to the panel; the pill's Details button does the opening.
          if (isTouchRef.current) {
            const key = normalizeVineyardName(vineyardName);
            const groupFeatures = (key && VINEYARD_ALL_BY_NAME[key]) || [];
            const src = map.getSource('vineyards-hovered');
            if (src) {
              src.setData({
                type: 'FeatureCollection',
                features: groupFeatures.length
                  ? groupFeatures
                  : [{ type: 'Feature', geometry: clickedFeature.geometry, properties: clickedProps }],
              });
            }
            setPreviewVineyard({
              name: vineyardName,
              winery: clickedProps.winery_title || clickedProps.vineyard_org || '',
              listing: linkedListing,
            });
            return;
          }

          if (linkedListing) {
            setSelectedListingRef.current?.(linkedListing);
          }
          // Open the winery with this vineyard expanded, and frame the vineyard
          // (every block sharing its name, or just the clicked one if unnamed).
          onVineyardFocusRef.current?.(vineyardName);
          const clickedGroup = VINEYARD_ALL_BY_NAME[normalizeVineyardName(vineyardName)];
          focusAllVineyardsRef.current?.(clickedGroup?.length
            ? clickedGroup
            : [{ type: 'Feature', geometry: clickedFeature.geometry, properties: clickedProps }]);
        });

        // Tapping the map away from any vineyard dismisses the preview.
        map.on('click', (e) => {
          if (!isTouchRef.current) return;
          const hitLayers = VINEYARD_CLICK_HIT_LAYERS.filter((id) => map.getLayer(id));
          if (hitLayers.length && map.queryRenderedFeatures(e.point, { layers: hitLayers }).length) return;
          setPreviewVineyard(null);
          const src = map.getSource('vineyards-hovered');
          if (src) src.setData({ type: 'FeatureCollection', features: [] });
        });
        map.on('mouseleave', 'vineyards-linked-fill', () => {
          map.getCanvas().style.cursor = '';
          const hoverSrc = map.getSource('vineyards-reference-hover');
          if (hoverSrc) {
            hoverSrc.setData({ type: 'FeatureCollection', features: [] });
          }
          const passiveHoverSrc = map.getSource('vineyards-passive-hover');
          if (passiveHoverSrc) {
            passiveHoverSrc.setData({ type: 'FeatureCollection', features: [] });
          }
          onVineyardHover(null);
          setHoveredVineyardOrganization(null);
          if (vineyardPopupRef.current) {
            vineyardPopupRef.current.remove();
            vineyardPopupRef.current = null;
          }
        });

        // Hover on non-selectable vineyard parcels.
        map.on('mouseenter', 'vineyards-reference-passive-fill', () => {
          map.getCanvas().style.cursor = 'pointer';
        });
        map.on('mousemove', 'vineyards-reference-passive-fill', (e) => {
          if (isTouchRef.current) return;   // no hover on touch
          if (!e.features?.length) return;
          const hoveredFeature = e.features[0];
          const hoveredProps = hoveredFeature?.properties || {};
          const rawVineyardName = getVineyardNameFromProperties(hoveredProps);
          const vineyardName = rawVineyardName || 'Not yet named';
          // Only group by name when there's a real name — unnamed parcels stay individual.
          const normalizedName = rawVineyardName ? normalizeVineyardName(rawVineyardName) : '';
          const sameNameFeatures = normalizedName
            ? map.queryRenderedFeatures({ layers: ['vineyards-reference-passive-fill'] })
              .filter((feature) => {
                const name = getVineyardNameFromProperties(feature?.properties || {});
                return normalizeVineyardName(name) === normalizedName;
              })
              .map((feature) => ({
                type: 'Feature',
                geometry: feature.geometry,
                properties: feature.properties || {},
              }))
            : [];
          const passiveHoverSrc = map.getSource('vineyards-passive-hover');
          if (passiveHoverSrc) {
            passiveHoverSrc.setData({
              type: 'FeatureCollection',
              features: sameNameFeatures.length
                ? sameNameFeatures
                : [{ type: 'Feature', geometry: hoveredFeature.geometry, properties: hoveredProps }],
            });
          }

          // Non-member parcels should not trigger vineyard highlight geometry.
          onVineyardHover(null);
          setHoveredVineyardOrganization(null);

          const popupHtml = `<div style="
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            padding: 8px 12px;
            line-height: 1.4;
            font-size: 13px;
          ">
            <div style="font-weight: 600; color: ${UI.popupLabelColor};">Owner: <span style="font-weight: 400;">${hoveredProps.winery_title || hoveredProps.vineyard_org || 'Unknown'}</span></div>
            <div style="font-weight: 600; color: ${UI.popupLabelColor}; margin-top: 2px;">Vineyard: <span style="font-weight: 400;">${vineyardName}</span></div>
          </div>`;

          if (!vineyardPopupRef.current) {
            vineyardPopupRef.current = new maplibregl.Popup({
              closeButton: false, closeOnClick: false, offset: 15,
              className: 'vineyard-hover-popup',
            });
          }
          vineyardPopupRef.current.setLngLat(e.lngLat).setHTML(popupHtml).addTo(map);
        });
        map.on('mouseleave', 'vineyards-reference-passive-fill', () => {
          map.getCanvas().style.cursor = '';
          const passiveHoverSrc = map.getSource('vineyards-passive-hover');
          if (passiveHoverSrc) {
            passiveHoverSrc.setData({ type: 'FeatureCollection', features: [] });
          }
          if (vineyardPopupRef.current) {
            vineyardPopupRef.current.remove();
            vineyardPopupRef.current = null;
          }
        });
        // Click on a named vineyard with no linked winery (independent growers):
        // open it on its own, as a vineyard-only "listing" (see vineyardOnlyListing).
        // Vineyards that do have a winery are handled by the linked layer above.
        map.on('click', 'vineyards-reference-passive-fill', (e) => {
          if (!e.features?.length) return;
          if (map.getLayer('vineyards-linked-fill')
            && map.queryRenderedFeatures(e.point, { layers: ['vineyards-linked-fill'] }).length) return;
          const clickedFeature = e.features[0];
          const clickedProps = clickedFeature?.properties || {};
          const vineyardName = getVineyardNameFromProperties(clickedProps).trim();
          if (!vineyardName) return;   // unnamed polygons have nothing to open
          if (vineyardPopupRef.current) { vineyardPopupRef.current.remove(); vineyardPopupRef.current = null; }
          const listing = vineyardOnlyListing(vineyardName, clickedProps);

          if (isTouchRef.current) {
            const groupFeatures = VINEYARD_ALL_BY_NAME[normalizeVineyardName(vineyardName)] || [];
            const src = map.getSource('vineyards-hovered');
            if (src) {
              src.setData({
                type: 'FeatureCollection',
                features: groupFeatures.length
                  ? groupFeatures
                  : [{ type: 'Feature', geometry: clickedFeature.geometry, properties: clickedProps }],
              });
            }
            setPreviewVineyard({ name: vineyardName, winery: listing.owner || '', listing });
            return;
          }
          setSelectedListingRef.current?.(listing);
          onVineyardFocusRef.current?.(vineyardName);
          const clickedGroup = VINEYARD_ALL_BY_NAME[normalizeVineyardName(vineyardName)];
          focusAllVineyardsRef.current?.(clickedGroup?.length
            ? clickedGroup
            : [{ type: 'Feature', geometry: clickedFeature.geometry, properties: clickedProps }]);
        });

        // Selected parcel highlight — updated dynamically when a listing is chosen
        map.addSource('vineyards-selected', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
        // The open winery's vineyards are drawn as white outlines only, so the
        // ground (elevation, slope, aspect, soils…) shows through the blocks.
        // The fill layer stays, transparent, because many writers reference it.
        map.addLayer({
          id: 'vineyards-selected-fill',
          type: 'fill',
          source: 'vineyards-selected',
          paint: {
            'fill-color': buildVineyardFillColorExpression(),
            'fill-opacity': 0,
          },
        });
        // Any overlay (soils, bedrock, topography, climate) switched on before
        // these layers existed would sit above them and hide the vineyards.
        placeBelowVineyards(map);

        addOutlineLayer(map, { id: 'vineyards-selected-line', source: 'vineyards-selected', color: VINEYARD_OUTLINE_WHITE, width: 2.4 });

        // Hovered-parcel highlight — single feature swapped in on card hover
        map.addSource('vineyards-hovered', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
        addStripeLayer(map, { id: 'vineyards-hovered-fill', source: 'vineyards-hovered' });
        // A single polygon hovered in the sidebar's polygon list (polygon_hover)
        // is drawn thicker and in yellow so it stands out from its vineyard.
        addOutlineLayer(map, {
          id: 'vineyards-hovered-line', source: 'vineyards-hovered',
          color: ['case', ['boolean', ['get', 'polygon_hover'], false], '#F5C518', VINEYARD_OUTLINE_WHITE],
          width: ['case', ['boolean', ['get', 'polygon_hover'], false], 5, 4],
        });

        // The one vineyard opened on the winery page (expanded card or a map
        // click) — stays striped after the pointer leaves its card.
        map.addSource('vineyards-focused', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
        // Outline only (no stripes) so the terrain inside the blocks stays readable;
        // blue sets it apart from the winery's other (white) vineyards.
        addOutlineLayer(map, { id: 'vineyards-focused-line', source: 'vineyards-focused', color: VINEYARD_OUTLINE_BLUE, width: 4 });

      } catch (e) {
        console.warn('WVWAMap: failed to load Adelsheim vineyard polygons', e);
      }

      // ── Load each sub-AVA — DASHED lines ──────────────────────────────
      for (const ava of REGION_AVAS) {
        try {
          const res = await fetch(ava.file);
          const data = await res.json();
          avaDataRef.current[ava.slug] = data;   // ← store for later filtering
          map.addSource(`ava-${ava.slug}`, { type: 'geojson', data });

          map.addLayer({
            id: `ava-${ava.slug}-fill`,
            type: 'fill',
            source: `ava-${ava.slug}`,
            paint: {
              'fill-color': toMapLibreColor(ava.color, MAP_AMBER),
              'fill-opacity': 0,
            },
          });
          map.addLayer({
            id: `ava-${ava.slug}-line`,
            type: 'line',
            source: `ava-${ava.slug}`,
            paint: {
              'line-color': '#FFFFFF',
              'line-width': ['case', ['boolean', ['feature-state', 'hover'], false], 3.5, 2.5],
              'line-opacity': AVA_LINE_OPACITY,
            },
          });

          // Hover
          map.on('mouseenter', `ava-${ava.slug}-fill`, () => {
            setHoveredAva(ava.slug);
          });
          map.on('mouseleave', `ava-${ava.slug}-fill`, () => {
            setHoveredAva(null);
          });

          // Click removed — AVA selection is panel-only now
        } catch (e) {
          console.warn(`WVWAMap: failed to load ${ava.slug}`, e);
        }
      }



      // ── Dedicated AVA hover highlight layer (always on top of AVA boundaries) ──
      map.addSource('ava-hover', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      // audit-ignore-start ava-hover-layer-paint
      map.addLayer({
        id: 'ava-hover-line',
        type: 'line',
        source: 'ava-hover',
        paint: {
          'line-color': '#2E9BFF', // = --color-interactive
          'line-width': 3,
          'line-opacity': 1,
        },
      });
      // audit-ignore-end

      // ── GeoJSON source for listing markers ───────────────────────────
      addListingsSourceAndBaseLayers(
        map,
        buildListingsGeoJSON(listingsRef.current, listingFilterModeRef.current, vineyardRecidSetRef.current),
        DEFAULT_LISTING_SYMBOLOGY,
        false,
        showTastingRoomsRef.current,
      );

      // ── Selected listing highlight layers ─────────────────────────
      // A separate source so we never re-filter the listings source.
      map.addSource('selected-listing', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      // audit-ignore-start listing-highlight-layer-paint
      // Outer glow / halo ring
      map.addLayer({
        id: 'listings-selected-glow',
        type: 'circle',
        source: 'selected-listing',
        paint: {
          'circle-color': 'transparent',
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 10, 14, 14],
          'circle-stroke-width': 1.5,
          'circle-stroke-color': LISTING_HOVER_COLOR,
          'circle-stroke-opacity': 0.25,
          'circle-opacity': 0,
          'circle-blur': 0.5,
        },
      });
      // Selected dot (accent-coloured circle)
      map.addLayer({
        id: 'listings-selected-dot',
        type: 'circle',
        source: 'selected-listing',
        paint: {
          'circle-color': LISTING_HOVER_COLOR,
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 4, 14, 6],
          'circle-stroke-width': 1,
          'circle-stroke-color': '#ffffff',
          'circle-opacity': 0.35,
        },
      });

      // ── Hovered listing highlight (from Wineries panel row hover) ─────
      map.addSource('hovered-listing', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      // Hovered glow ring
      map.addLayer({
        id: 'listings-hovered-glow',
        type: 'circle',
        source: 'hovered-listing',
        paint: {
          'circle-color': 'transparent',
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 10, 14, 14],
          'circle-stroke-width': 1.5,
          'circle-stroke-color': LISTING_HOVER_COLOR,
          'circle-stroke-opacity': 0.22,
          'circle-opacity': 0,
          'circle-blur': 0.4,
        },
      });
      // Hovered dot (accent-coloured circle)
      map.addLayer({
        id: 'listings-hovered-dot',
        type: 'circle',
        source: 'hovered-listing',
        paint: {
          'circle-color': '#38BDF8',
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 4, 14, 6],
          'circle-stroke-width': 1,
          'circle-stroke-color': '#ffffff',
          'circle-opacity': 0.3,
        },
      });
      // audit-ignore-end

      applyListingFocusAccent(map, DEFAULT_LISTING_SYMBOLOGY);

      // ── Ensure highlight layers always render above everything else ──
      // AVA layers load asynchronously and can end up above the highlight
      // layers. Move all highlight layers to the top of the stack now that
      // all sources/layers have been added.
      normalizeOverlayAndLabelOrder(map, basemapLabelLayerIdsRef.current);

      // ── Dot click → right-side detail panel ──────────
      map.on('click', 'listings-unclustered', (e) => {
        if (!e.features?.length) return;
        const props = e.features[0].properties;
        const listing = listingsRef.current.find(l => l.id === props.id);
        if (!listing) return;
        setSelectedListingRef.current?.(listing);
        const vineyardFeatures = VINEYARD_BY_ORG[listing.id] ?? [];
        if (!flyToVineyardBounds(map, vineyardFeatures)) {
          map.flyTo({ center: e.features[0].geometry.coordinates, zoom: 14, curve: 1.4, speed: 0.55, essential: true });
        }
      });

      // Cursor changes + map-dot hover highlight
      map.on('mouseenter', 'listings-unclustered', (e) => {
        map.getCanvas().style.cursor = 'pointer';
        if (!e.features?.length) return;
        const props = e.features[0].properties;
        const listing = listingsRef.current.find(l => l.id === props.id);
        if (listing) setHoveredListingRef.current?.(listing);
      });
      map.on('mouseleave', 'listings-unclustered', () => {
        map.getCanvas().style.cursor = '';
        setHoveredListingRef.current?.(null);
      });

      setMapLoaded(true);
    });

    mapRef.current = map;
    // Dev-only handle so the map can be inspected from the console.
    if (import.meta.env.DEV) window.__map = map;

    return () => {
      if (popupRef.current) popupRef.current.remove();
      if (vineyardPopupRef.current) vineyardPopupRef.current.remove();
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
        setMapLoaded(false);
      }
    };
  }, []);

  // ── Fly to selected AVA or back to valley ─────────────────────────────
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;

    // Close any open popup when switching AVAs
    if (popupRef.current) { popupRef.current.remove(); popupRef.current = null; }
    if (vineyardPopupRef.current) { vineyardPopupRef.current.remove(); vineyardPopupRef.current = null; }

    // Clear any selected listing when changing AVA context. Emphasis is
    // restored by the vineyardScope authority effect (scope → 'all').
    setSelectedListingBoth(null);

    if (selectedAva) {
      // ── Style layers: highlight selected, hide others ─────────────
      for (const ava of REGION_AVAS) {
        const isSelected = ava.slug === selectedAva;
        try {
          if (map.getLayer(`ava-${ava.slug}-fill`)) {
            map.setPaintProperty(`ava-${ava.slug}-fill`, 'fill-opacity', 0);
          }
          if (map.getLayer(`ava-${ava.slug}-line`)) {
            map.setPaintProperty(`ava-${ava.slug}-line`, 'line-color',   '#FFFFFF');
            map.setPaintProperty(`ava-${ava.slug}-line`, 'line-opacity', isSelected ? AVA_LINE_OPACITY : 0);
            map.setPaintProperty(`ava-${ava.slug}-line`, 'line-width',   isSelected ? 3.5 : 2.5);
          }

        } catch (e) { /* ignore */ }
      }

      // ── Filter listings to those inside the selected AVA polygon ──
      const avaGeoJSON = avaDataRef.current[selectedAva];
      if (avaGeoJSON) {
        // Collect all polygon rings from the GeoJSON
        const rings = [];
        const collectRings = (geom) => {
          if (!geom) return;
          if (geom.type === 'Polygon') rings.push(...geom.coordinates);
          else if (geom.type === 'MultiPolygon') geom.coordinates.forEach(p => rings.push(...p));
        };
        if (avaGeoJSON.type === 'Feature') collectRings(avaGeoJSON.geometry);
        else if (avaGeoJSON.type === 'FeatureCollection') avaGeoJSON.features.forEach(f => collectRings(f.geometry));
        else collectRings(avaGeoJSON);

        // Ray-casting point-in-polygon
        const pointInRing = (px, py, ring) => {
          let inside = false;
          for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const [xi, yi] = ring[i], [xj, yj] = ring[j];
            if (((yi > py) !== (yj > py)) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) inside = !inside;
          }
          return inside;
        };
        const pointInPolygon = (lng, lat) => rings.some(ring => pointInRing(lng, lat, ring));

        // Organizations with a TASTING ROOM inside the AVA (client-side).
        const pointIds = listingsRef.current
          .filter(l => (l.rooms || []).some(room => pointInPolygon(room.lng, room.lat)))
          .map(l => l.id);

        // Apply an insideIds set to both the map source and the panel state.
        const applyInsideIds = (ids) => {
          insideIdsRef.current = ids;
          setInsideIds(ids);
          const src = map.getSource('listings');
          if (src) src.setData(buildListingsGeoJSON(listingsRef.current, listingFilterModeRef.current, vineyardRecidSetRef.current, ids));
        };

        // Show the point-inside set immediately, then union in the server's
        // vineyard-owner set (members who farm a vineyard inside the AVA but
        // whose tasting room sits elsewhere) once it arrives.
        const memberSlug = selectedAva;
        applyInsideIds(pointIds);
        fetch(`${API_BASE}/api/avas/${memberSlug}/members?association=${ASSOCIATION}`, { headers: API_HEADERS })
          .then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
          .then(data => {
            // Ignore a stale response if the selection changed while fetching.
            if (selectedAvaRef.current !== memberSlug) return;
            const ownerIds = Array.isArray(data?.ids) ? data.ids : [];
            applyInsideIds(Array.from(new Set([...pointIds, ...ownerIds])));
          })
          .catch(err => {
            // Fall back to the point-inside set (current behavior) on error.
            console.warn(`AVA members fetch failed for ${memberSlug}:`, err);
          });
      }

      // ── Fly to selected AVA ──
      const _avaSlugForBlink = selectedAva;
      const _onAvaMoveEnd = () => {
        const BLINK = [
          { delay:   0, value: 0.45 },
          { delay: 200, value: 0.03 },
          { delay: 400, value: 0.45 },
          { delay: 600, value: 0.03 },
          { delay: 800, value: 0.45 },
          { delay: 1000, value: 0 },  // settle at transparent
        ];
        blinkMapLayer(map, `ava-${_avaSlugForBlink}-fill`, 'fill-opacity', BLINK);
      };
      // flyToAva uses a curated camera when there is one, otherwise fits the
      // AVA's bounds from the generated AVA list.
      flyToAva(map, selectedAva, { onMoveEnd: _onAvaMoveEnd });
    } else {
      // ── Reset everything ──────────────────────────────────────────
      insideIdsRef.current = null;
      setInsideIds(null);
      // Restore source to current listing filter (no AVA restriction)
      const src = map.getSource('listings');
      if (src) src.setData(buildListingsGeoJSON(listingsRef.current, listingFilterModeRef.current, vineyardRecidSetRef.current, null));
      for (const ava of REGION_AVAS) {
        try {
          if (map.getLayer(`ava-${ava.slug}-fill`)) {
            map.setPaintProperty(`ava-${ava.slug}-fill`, 'fill-opacity', 0);
          }
          if (map.getLayer(`ava-${ava.slug}-line`)) {
            map.setPaintProperty(`ava-${ava.slug}-line`, 'line-opacity', AVA_LINE_OPACITY);
            map.setPaintProperty(`ava-${ava.slug}-line`, 'line-width',
              ['case', ['boolean', ['feature-state', 'hover'], false], 3.5, 2.5]);
          }

        } catch (e) { /* ignore */ }
      }

      // ── Restore all listings layers — handled by listing filter effect ──

      flyToWillamette(map);
    }
  }, [selectedAva, mapLoaded]);

  // ── Re-feed the GeoJSON source whenever listing filter or AVA changes ────
  // Updating source data (not just layer filters) is the only way to make
  // the map redraw the correct subset of points.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    const source = map.getSource('listings');
    if (!source) return;
    source.setData(buildListingsGeoJSON(listings, listingFilterMode, vineyardRecidSet, insideIdsRef.current));
  }, [listings, listingFilterMode, vineyardRecidSet, mapLoaded, selectedAva]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;

    const shouldShowWineries =
      markersVisible &&
      devLayerToggles.wineries &&
      listingFilterMode !== LISTING_FILTER_MODES.noWineriesVisualized;
    const data = buildListingsGeoJSON(
      listings,
      listingFilterMode,
      vineyardRecidSet,
      insideIdsRef.current,
    );

    // Adding a source only needs the style document loaded (isStyleReady).
    // Waiting on map.loaded()/isStyleLoaded() as before could stall forever
    // while satellite/terrain tiles stream, leaving the markers never added.
    let cancelled = false;
    const rebuildListingsLayers = () => {
      if (cancelled || !map) return;
      if (!isStyleReady(map)) {
        map.once('styledata', rebuildListingsLayers);
        return;
      }

      try {
        removeListingsBaseLayersAndSource(map);
        const didAdd = addListingsSourceAndBaseLayers(map, data, listingSymbologyPreset, shouldShowWineries, showTastingRooms);
        if (!didAdd) return;
        applyListingFocusAccent(map, listingSymbologyPreset);
        setListingSoftFocus(map, !!selectedListing);
        normalizeOverlayAndLabelOrder(map, basemapLabelLayerIdsRef.current);
      } catch (error) {
        // Style transitions can briefly make addSource/addLayer unavailable.
        // Swallow and let the next style event retry.
        console.warn('WVWAMap: deferred listings symbology rebuild', error);
      }
    };

    rebuildListingsLayers();
    return () => {
      cancelled = true;
      map.off('styledata', rebuildListingsLayers);
    };
  }, [
    listingSymbologyPreset,
    showTastingRooms,
    mapLoaded,
    introComplete,
    markersVisible,
    devLayerToggles.wineries,
    listingFilterMode,
    listings,
    vineyardRecidSet,
    selectedListing,
    vineyardFocusMode,
  ]);

  const handleLayerChange = useCallback((layer) => {
    setActiveLayer(layer);
    setTopoStats(null); // clear stale stats when switching layers
    onActiveLayerChangeProp?.(layer);
  }, [onActiveLayerChangeProp]);

  const handleListingFilterModeChange = useCallback((mode) => {
    setListingFilterMode(mode);
    onListingFilterModeChange?.(mode);
  }, [onListingFilterModeChange]);

  const handleListingSymbologyPresetChange = useCallback((preset) => {
    setListingSymbologyPreset(preset);
    onListingSymbologyPresetChange?.(preset);
  }, [onListingSymbologyPresetChange]);

  const handleListingClick = useCallback((listing) => {
    setSelectedListingBoth(listing);
    const map = mapRef.current;
    if (map) {
      const vineyardFeatures = VINEYARD_BY_ORG[listing.id] ?? [];
      if (!flyToVineyardBounds(map, vineyardFeatures) && listing.lng != null) {
        flyToCoords(map, { lng: listing.lng, lat: listing.lat });
      }
    }
  }, [setSelectedListingBoth]);

  const handleHoverListing = useCallback((listing) => {
    setHoveredListing(listing); // null to clear
    setHoveredVineyardOrganization(null);
    onVineyardHover(listing ? (VINEYARD_BY_ORG[listing.id] || []) : null);
  }, [onVineyardHover]);

  // Keep setHoveredListingRef in sync so the map's [] closure can call it
  useEffect(() => { setHoveredListingRef.current = handleHoverListing; }, [handleHoverListing]);

  // Reveal the WV mask only once the entrance flyTo has landed
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded || !introComplete) return;
    if (devLayerToggles.wvMask) {
      setLayerVisibility(map, 'wv-mask-fill', true);
    }
  }, [introComplete, mapLoaded]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;

    // Only toggle the mask if intro is already done; otherwise leave it hidden
    if (introComplete) {
      setLayerVisibility(map, 'wv-mask-fill', devLayerToggles.wvMask);
    }
    setLayerVisibility(map, 'wv-boundary-line', devLayerToggles.wvBoundary);

    for (const ava of REGION_AVAS) {
      setLayerVisibility(map, `ava-${ava.slug}-fill`, devLayerToggles.avaBoundaries);
      setLayerVisibility(map, `ava-${ava.slug}-line`, devLayerToggles.avaBoundaries);

    }

    const passiveReferenceFilter = buildPassiveReferenceVineyardFilter(devLayerToggles);
    const showPassiveReferenceVineyards = !!passiveReferenceFilter;
    // The reference fill/line now show EVERY parcel, colored by the identity
    // expression (member palette / grey / white). No membership filter.
    if (map.getLayer('vineyards-reference-fill')) {
      map.setFilter('vineyards-reference-fill', null);
      setLayerVisibility(map, 'vineyards-reference-fill', true);
    }
    if (map.getLayer('vineyards-reference-line')) {
      map.setFilter('vineyards-reference-line', null);
      setLayerVisibility(map, 'vineyards-reference-line', true);
    }
    if (map.getLayer('vineyards-reference-passive-fill')) {
      map.setFilter('vineyards-reference-passive-fill', passiveReferenceFilter);
      setLayerVisibility(map, 'vineyards-reference-passive-fill', showPassiveReferenceVineyards);
    }
    if (map.getLayer('vineyards-reference-passive-hatch')) {
      map.setFilter('vineyards-reference-passive-hatch', passiveReferenceFilter);
      setLayerVisibility(map, 'vineyards-reference-passive-hatch', showPassiveReferenceVineyards);
    }
    if (map.getLayer('vineyards-reference-passive-line')) {
      map.setFilter('vineyards-reference-passive-line', passiveReferenceFilter);
      setLayerVisibility(map, 'vineyards-reference-passive-line', showPassiveReferenceVineyards);
    }

    setLayerVisibility(map, 'vineyards-linked-fill', devLayerToggles.vineyardsLinked);
    setLayerVisibility(map, 'vineyards-linked-line', devLayerToggles.vineyardsLinked);
    // Re-apply emphasis so layers don't flash at full opacity when toggled on
    // while a winery is focused or a filter is active.
    applyVineyardEmphasis(map, { scope: vineyardScope, filtersActive });

    const vineyardHighlightLayerIds = [
      'vineyards-reference-hover-stripes',
      'vineyards-reference-hover-line',
      'vineyards-passive-hover-line',
      'vineyards-selected-fill',
      'vineyards-selected-line',
      'vineyards-hovered-fill',
      'vineyards-focused-line',
      'vineyards-hovered-line',
    ];
    for (const layerId of vineyardHighlightLayerIds) {
      setLayerVisibility(map, layerId, devLayerToggles.vineyardHighlights);
    }

    for (const layerId of LISTING_MARKER_LAYERS) {
      setLayerVisibility(map, layerId, devLayerToggles.wineries);
    }
  }, [
    devLayerToggles,
    mapLoaded,
    selectedAva,
    selectedListing,
    vineyardFocusMode,
    introComplete,
    listingFilterMode,
    vineyardScope,
    filtersActive,
  ]);

  const toggleDevLayer = useCallback((keyName) => {
    setDevLayerToggles((prev) => ({
      ...prev,
      [keyName]: !prev[keyName],
    }));
  }, []);

  const handleResetView = useCallback(() => {
    followRef.current = false;
    const map = mapRef.current;
    if (!map) return;
    const vineyardFeatures = selectedListing ? (VINEYARD_BY_ORG[selectedListing.id] ?? []) : [];
    if (selectedListing && flyToVineyardBounds(map, vineyardFeatures)) {
      // framed on the organization's vineyards
    } else if (selectedListing?.lat != null && selectedListing?.lng != null) {
      flyToCoords(map, { lng: selectedListing.lng, lat: selectedListing.lat });
    } else if (selectedAva) {
      flyToAva(map, selectedAva);
    } else {
      flyToWillamette(map);
    }
  }, [selectedAva, selectedListing]);

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <div ref={mapContainerRef} style={{ width: '100%', height: '100%', background: UI.mapContainerBg }} />

      {/* Dev layer panel — hidden; re-enable by uncommenting
      {introComplete && (
        <DevLayerPanel
          devPanelOpen={devPanelOpen}
          onTogglePanelOpen={() => setDevPanelOpen((prev) => !prev)}
          devLayerToggles={devLayerToggles}
          onToggleLayer={toggleDevLayer}
          onReset={() => setDevLayerToggles(DEV_LAYER_DEFAULTS)}
          listingSymbologyPreset={listingSymbologyPreset}
          onListingSymbologyPresetChange={handleListingSymbologyPresetChange}
        />
      )}
      */}

      {/* Winery marker hover label — light glass pill, dot color matches the on-map hover dot */}
      {introComplete && hoveredListing && (
        <HoverPill dotColor={LISTING_HOVER_COLOR}>{hoveredListing.title}</HoverPill>
      )}

      {/* Vineyard organization hover label — light glass pill, green dot */}
      {!hoveredListing && hoveredVineyardOrganization && (
        <HoverPill dotColor={TOKENS.vividGreen}>{hoveredVineyardOrganization}</HoverPill>
      )}

      {/* Tap preview (touch only) — names the vineyard before anything opens,
          standing in for the hover popup a finger can never trigger. */}
      {introComplete && isTouch && previewVineyard && (
        <div className="map-glass" style={{
          // Sits beside the compass/reset stack (MapControls), top and bottom
          // edges level with it: same bottom offset, same 88px height.
          position: 'absolute', bottom: 'calc(var(--map-inset-bottom, 0px) + 16px)', left: 68, right: 16,
          minHeight: 88,
          background: MAP_GLASS.bgStrong,
          border: `1px solid ${MAP_GLASS.border}`,
          borderRadius: MAP_GLASS.radiusCard,
          boxShadow: MAP_GLASS.shadow,
          fontFamily: 'var(--font-sans)',
          zIndex: 12,
          display: 'flex', alignItems: 'center', gap: 12,
          padding: '10px 10px 10px 16px',
        }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{
              fontSize: 'var(--type-body-size)', fontWeight: 700, color: MAP_GLASS.text,
              whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
            }}>
              {previewVineyard.name || 'Vineyard'}
            </div>
            {previewVineyard.winery && (
              <div style={{
                fontSize: 'var(--type-ui-label-size)', color: alpha(MAP_GLASS.text, 0.7), marginTop: 2,
                whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
              }}>
                {previewVineyard.winery}
              </div>
            )}
          </div>
          <button
            onClick={openPreviewedVineyard}
            className="tx-box"
            style={{
              flexShrink: 0, minHeight: 44, padding: '0 16px',
              background: crimson, border: '1px solid transparent', borderRadius: 8,
              color: '#FFFFFF', fontFamily: 'var(--font-sans)',
              fontSize: 'var(--type-mono-size)', fontWeight: 700, cursor: 'pointer',
            }}
          >
            Details <Icon name="chevron-right" />
          </button>
        </div>
      )}

      {/* Selected winery badge — takes the top-center slot from the AVA badge,
          and carries the "zoom out to the whole estate" action that the map
          click deliberately no longer performs on its own. On touch the sheet's
          own header carries the name, and this would overflow a phone anyway. */}
      {introComplete && selectedListing && !isTouch && (
        <div className="map-glass" style={{
          position: 'absolute', top: 'calc(var(--map-inset-top, 0px) + 16px)', left: '50%', transform: 'translateX(-50%)',
          background: MAP_GLASS.bgStrong,
          borderRadius: MAP_GLASS.radiusCard,
          padding: '8px 10px 8px 20px',
          fontFamily: 'var(--font-sans)',
          boxShadow: MAP_GLASS.shadow,
          border: `1px solid ${MAP_GLASS.border}`,
          zIndex: 10,
          display: 'flex',
          alignItems: 'center',
          gap: 14,
          whiteSpace: 'nowrap',
        }}>
          <span style={{ fontSize: 'var(--type-body-size)', fontWeight: 700, color: MAP_GLASS.text, letterSpacing: '0.01em' }}>
            {selectedListing.title}
          </span>
          {selectedVineyards.length > 1 && (
            <button
              onClick={() => focusAllVineyards(selectedVineyards)}
              className="tx-box tx-link"
              style={{
                background: 'transparent',
                border: `1px solid ${MAP_GLASS.border}`,
                borderRadius: 7,
                color: MAP_GLASS.text,
                fontFamily: 'var(--font-sans)',
                fontSize: 'var(--type-ui-label-size)',
                fontWeight: 700,
                padding: '5px 10px',
                cursor: 'pointer',
              }}
            >
              <Icon name="focus" /> View all {countVineyardGroups(selectedVineyards)} vineyards
            </button>
          )}
          {selectedVineyards.length > 0 && (
            <button
              type="button"
              onClick={() => (orbiting
                ? stopOrbit()
                : startOrbit(focusedVineyardFeatures.length ? focusedVineyardFeatures : selectedVineyards))}
              aria-pressed={orbiting}
              title={orbiting ? 'Stop circling' : (focusedVineyardFeatures.length
                ? 'Circle the open vineyard in 3D' : 'Circle this winery’s vineyards in 3D')}
              className={`tx-box tx-link${orbiting ? ' is-active' : ''}`}
              style={{
                background: 'transparent',
                border: `1px solid ${MAP_GLASS.border}`,
                borderRadius: 7,
                color: MAP_GLASS.text,
                fontFamily: 'var(--font-sans)',
                fontSize: 'var(--type-ui-label-size)',
                fontWeight: 700,
                padding: '5px 10px',
                cursor: 'pointer',
              }}
            >
              {orbiting ? <><Icon name="square" /> Stop</> : <><Icon name="rotate" /> 360°</>}
            </button>
          )}
        </div>
      )}

      {/* Selected AVA badge — top center focal point when an AVA is selected.
          Phones skip it: the sheet's AVA page carries the name. */}
      {introComplete && selectedAva && !selectedListing && !isMobile && (() => {
        const ava = REGION_AVAS.find(a => a.slug === selectedAva);
        return ava ? (
          <div style={{
            position: 'absolute', top: 16, left: '50%', transform: 'translateX(-50%)',
            background: MAP_GLASS.bgStrong,
            borderRadius: MAP_GLASS.radiusCard,
            padding: '10px 20px',
            fontFamily: 'var(--font-sans)',
            boxShadow: MAP_GLASS.shadow,
            border: `1px solid ${MAP_GLASS.border}`,
            zIndex: 10,
            display: 'flex',
            alignItems: 'center',
            whiteSpace: 'nowrap',
          }}>
            <span style={{ fontSize: 'var(--type-body-size)', fontWeight: 700, color: MAP_GLASS.text, letterSpacing: '0.01em' }}>
              {ava.name}
            </span>
          </div>
        ) : null;
      })()}

      {/* Climate (heat accumulation) vector layers */}
      {introComplete && mapLoaded && mapRef.current && devLayerToggles.climate && (
        <ClimateMapLayer
          map={mapRef.current}
          activeLayer={isClimateActive ? activeLayer : null}
          year={climateYear}
          selected={legendSelection[activeLayer]}
        />
      )}

      {/* Topography raster layers (all sub-AVAs) */}
      {introComplete && mapLoaded && mapRef.current && devLayerToggles.topography && (
        <TopographyLayer
          map={mapRef.current}
          activeLayer={isTopoActive ? activeLayer : null}
          selected={legendSelection[activeLayer]}
          range={topoRanges[activeLayer]}
          stretch={terrainStretch}
          onStats={setTopoStats}
        />
      )}

      {/* Soils / bedrock geology vector layers */}
      {introComplete && mapLoaded && mapRef.current && (
        <EarthLayer
          map={mapRef.current}
          activeLayer={isEarthActive ? activeLayer : null}
          selected={legendSelection[activeLayer]}
        />
      )}

      {/* ...Show Wineries button removed... */}

      {/* Map controls — floating left-center */}
      {introComplete && mapLoaded && (
        <MapControls
          map={mapRef.current}
          mapLoaded={mapLoaded}
          selectedAva={selectedAva}
          onSelectAva={onSelectAva}
          onResetView={handleResetView}
          locationStatus={location.status}
          onLocate={handleLocate}
        />
      )}
      {introComplete && mapLoaded && <UserLocationPin map={mapRef.current} position={userPosition} />}
      {introComplete && nearbyOpen && !previewVineyard && (
        <NearbyVineyards
          status={location.status}
          position={userPosition}
          error={location.error}
          vineyards={ALL_VINEYARDS}
          onOpen={openNearbyVineyard}
          onClose={() => setNearbyOpen(false)}
          onStop={() => { location.stop(); writeLocationOff(true); setNearbyOpen(false); }}
          onRetry={location.start}
        />
      )}

      {/* Dev camera debug overlay — only rendered in development */}
      <CameraDebug map={mapRef.current} mapLoaded={mapLoaded} />
    </div>
  );
});

export default WVWAMap;
