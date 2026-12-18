import { UNCLASSIFIED_COLOR } from './earthLayersConfig';

/**
 * "Colour vineyards by" themes for the reference vineyard layer.
 *
 * `ownership` is the default and paints nothing of its own — it is the existing
 * member-graph / grey / white styling. `none` and `naming` swap the fill colour
 * from attributes on the vineyard MVT tiles (GET /api/vineyards/tiles/:z/:x/:y).
 * `hidden` keeps the ownership colours but hides every vineyard except the
 * winery you have open (see WVWAMap's visibility effect). Hover, selection,
 * highlight and click behaviour are untouched by any theme.
 *
 * The terrain and soil classifications (soil, bedrock, elevation, slope,
 * aspect) were removed from the wide view on 2026-12-17: they belong in the
 * vineyard view, per block, not as a statewide colouring.
 */

export const VINEYARD_THEME_OPACITY = 0.8;
export const NO_DATA_COLOR = UNCLASSIFIED_COLOR;

// Naming status — same green / yellow / red and rules as the portal's admin
// naming map (GET /api/admin/naming-status): no name → red; a name but no
// linked organization and no org text → yellow; otherwise green.
const NAMING_COLORS = { named: '#2FA84F', no_org: '#E8B21A', unnamed: '#D7263D' };

export const VINEYARD_THEMES = {
  ownership: {
    id: 'ownership',
    short: 'Vineyards', // chip label in the on-map key
    label: 'Each vineyard (default)',
    description: 'Every named vineyard in its own colour, unnamed ones in white',
    paint: null,
    legend: null,
  },
  none: {
    id: 'none',
    short: 'Plain',
    label: 'None',
    description: 'Every vineyard in one neutral colour — no classification',
    // A constant, not an attribute: shapes only, nothing to read into the colour
    paint: '#E6DCC3',
    legend: null,
  },
  naming: {
    id: 'naming',
    short: 'Naming',
    label: 'Naming status',
    description: 'Green: named with an owner. Yellow: named, owner unknown. Red: unnamed',
    paint: [
      'case',
      ['==', ['coalesce', ['get', 'vineyard_name'], ''], ''], NAMING_COLORS.unnamed,
      ['all',
        ['!', ['has', 'winery_id']],
        ['in', ['downcase', ['coalesce', ['get', 'vineyard_org'], '']], ['literal', ['', 'unknown', '??', '?']]]],
      NAMING_COLORS.no_org,
      NAMING_COLORS.named,
    ],
    legend: [
      { label: 'Named, owner known', color: NAMING_COLORS.named },
      { label: 'Named, owner unknown', color: NAMING_COLORS.no_org },
      { label: 'Unnamed', color: NAMING_COLORS.unnamed },
    ],
    noData: false, // every vineyard falls in one of the three classes
  },
  hidden: {
    id: 'hidden',
    short: 'Hidden',
    label: 'Hidden',
    description: 'No vineyards on the map, except the winery you have open',
    paint: null,
    legend: null,
  },
};

export const VINEYARD_THEME_IDS = Object.keys(VINEYARD_THEMES);
export const isVineyardTheme = (id) => id && id !== 'ownership' && VINEYARD_THEME_IDS.includes(id);

/**
 * Legend rows for a theme, shared by the sidebar and the on-map key.
 * Categorical legends list only the classes present in view (`values` comes
 * from WVWAMap's onVineyardThemeValuesChange); range legends (elevation,
 * slope) always show every band. Returns { items, showNoData }.
 */
export function vineyardThemeLegend(themeId, values) {
  const theme = VINEYARD_THEMES[themeId];
  if (!theme?.legend) return { items: [], showNoData: false };
  const present = values?.values;
  const isCategorical = theme.legendKey && !theme.legendKey.startsWith('elev') && !theme.legendKey.startsWith('slope');
  const items = isCategorical && present?.size
    ? theme.legend.filter((it) => present.has(it.label))
    : theme.legend;
  const showNoData = theme.noData !== false && (!isCategorical || values?.missing !== false);
  return { items, showNoData };
}

// ── Contrasting vineyard outlines over a background layer ─────────────────
// Turning on a background layer switches the vineyards to outlines (see
// WVWAMapPage); while it is on, the outlines take a colour that layer's ramp
// never uses, so they stand out everywhere on it. Only the themes whose colour
// carries no data change colour: Naming keeps its green / yellow / red.
const MAGENTA = '#FF2BD6';
const CYAN = '#00E5FF';
const LIME = '#39FF14';
const OVERLAY_CONTRAST_COLORS = {
  elevation: MAGENTA,   // blues, greens, tan, grey, white
  slope: CYAN,          // green → yellow → red
  aspect: '#111111',    // a full hue wheel: only black is missing
  soils: MAGENTA,       // earthy reds, teals, ochres, greens
  geology: MAGENTA,
  gdd_normal: CYAN,     // beige → oranges → browns
  gdd_vintage: LIME,    // blue ↔ red anomalies
  gdd_warming: LIME,
  ppt_annual: MAGENTA,  // pale → deep teal
  ppt_harvest: MAGENTA,
  ppt_vintage: MAGENTA, // brown ↔ teal
};
const CONTRAST_THEMES = new Set(['ownership', 'none', 'hidden']);

/** The outline colour for vineyards over `layerId`, or null to keep the theme's own. */
export function overlayContrastColor(layerId, themeId) {
  if (!layerId || !CONTRAST_THEMES.has(themeId)) return null;
  return OVERLAY_CONTRAST_COLORS[layerId] ?? '#FFFFFF';
}
