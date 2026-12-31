import { useEffect, useRef, useState } from 'react';
import { alpha, border, interactive, interactiveSoft, ink, muted, parchment, MAP_GLASS, TOKENS } from '@terranthro/shared/styles/tokens.js';
import { VINEYARD_THEMES, NO_DATA_COLOR, vineyardThemeLegend, overlayContrastColor } from '../config/vineyardThemes';
import { CLIMATE_MAP_LAYERS, CLIMATE_MAP_GROUPS, VINTAGE_FIRST_YEAR, VINTAGE_LAST_YEAR, isVintageLayer } from '../config/climateMapConfig';
import { TOPO_LAYER_TYPES } from '../config/topographyConfig';
import { EARTH_LAYER_TYPES, EARTH_LAYER_IDS } from '../config/earthLayersConfig';
import { TOPO_CLASSES, topoRangeLabel } from '../config/topoClasses';
import { legendGroupsFor } from '../lib/legendGroups';
import { describeLegendSelection } from '../lib/legendSelection';
import { useVintagePlayback } from './climate/VintageYearControls';
import { VINEYARD_PALETTE, VINEYARD_WHITE, VINEYARD_STRIPE, VINEYARD_STRIPE_EDGE, VINEYARD_OUTLINE_WHITE, VINEYARD_OUTLINE_BLUE } from './WVWAMap';
import LegendFilter from './LegendFilter';
import TopoRangeControl from './TopoRangeControl';
import Icon from '@terranthro/shared/components/Icon.jsx';

/**
 * On-map key: what the map is showing right now, and the switches people reach
 * for most — vineyard colouring, filled vs outline, the background layer and
 * its siblings, the vintage year, and legend filtering. It shares state with
 * the sidebar's Data Layers section (all lifted into WVWAMapPage), which stays
 * the place for layer descriptions, term help and custom topography ranges.
 *
 * Collapsed it is a stack of pills (one per thing on the map); tapping one
 * opens the full card. The open/closed choice is remembered per browser.
 *
 * On a phone there are no pills: the bottom sheet's Layers button opens the
 * card (mobileOpen), and while a layer is on a slim strip names it, reopens the
 * card when tapped, and holds the year stepper and off switch.
 */

const OPEN_KEY = 'wvwa:mapKeyOpen';

// Layer families, in the sidebar's order. Siblings in a family are one tap apart.
const LAYER_FAMILIES = [
  ...CLIMATE_MAP_GROUPS.map((g) => ({
    id: g.id,
    label: g.label,
    ids: Object.values(CLIMATE_MAP_LAYERS).filter((l) => l.group === g.id).map((l) => l.id),
  })),
  { id: 'terrain', label: 'Terrain', ids: Object.keys(TOPO_LAYER_TYPES) },
  { id: 'earth', label: 'Soil and rock', ids: EARTH_LAYER_IDS },
];

const layerLabel = (id) => CLIMATE_MAP_LAYERS[id]?.label ?? TOPO_LAYER_TYPES[id]?.label ?? EARTH_LAYER_TYPES[id]?.label ?? id;
const layerSub = (id) => CLIMATE_MAP_LAYERS[id]?.sub ?? TOPO_LAYER_TYPES[id]?.description ?? EARTH_LAYER_TYPES[id]?.description ?? '';
const familyOf = (id) => LAYER_FAMILIES.find((f) => f.ids.includes(id));

function readOpen() {
  try { return window.localStorage.getItem(OPEN_KEY) === '1'; } catch { return false; }
}
function writeOpen(open) {
  try { window.localStorage.setItem(OPEN_KEY, open ? '1' : '0'); } catch { /* storage blocked */ }
}

const T = {
  label: { fontSize: 'var(--type-ui-label-size)', color: muted, fontWeight: 650 },
  small: { fontSize: 'var(--type-ui-label-size)', color: muted },
  body:  { fontSize: 'var(--type-mono-size)', color: ink },
};

const CARD = {
  background: MAP_GLASS.bgStrong,
  border: `1px solid ${MAP_GLASS.border}`,
  borderRadius: MAP_GLASS.radiusCard,
  boxShadow: MAP_GLASS.shadow,
  fontFamily: 'var(--font-sans)',
};

export default function MapKey({
  isMobile = false,
  mobileOpen = false,
  onMobileOpenChange,
  vineyardTheme = 'ownership',
  onVineyardThemeChange,
  vineyardOutline = false,
  onVineyardOutlineChange,
  showTastingRooms = false,
  onShowTastingRoomsChange,
  vineyardThemeValues,
  vineyardScope = 'all',
  activeLayer,
  onLayerChange,
  climateYear,
  onClimateYearChange,
  legendSelection = {},
  onLegendSelectionChange,
  topoRanges = {},
  onTopoRangeChange,
  // { layer, range } while an open vineyard's terrain view is on (range null for
  // aspect). The key then shows only that terrain legend: the vineyard colours
  // and tasting rooms say nothing there, and come back when the view ends.
  terrainStretch = null,
}) {
  const [desktopOpen, setDesktopOpen] = useState(readOpen);
  const open = isMobile ? mobileOpen : desktopOpen;
  const setOpen = isMobile ? (v) => onMobileOpenChange?.(v) : setDesktopOpen;
  const [pickerChosen, setPickerOpen] = useState(false);
  // With no layer on, a phone's panel goes straight to the choices
  const pickerForced = isMobile && !activeLayer;
  const pickerOpen = pickerChosen || pickerForced;
  useEffect(() => { writeOpen(desktopOpen); }, [desktopOpen]);
  // A fresh layer choice closes the full list; the siblings row covers the next hop
  useEffect(() => { setPickerOpen(false); }, [activeLayer]);

  const theme = VINEYARD_THEMES[vineyardTheme] ?? VINEYARD_THEMES.ownership;
  const layerGroups = activeLayer ? legendGroupsFor(activeLayer) : [];
  const selected = activeLayer ? legendSelection[activeLayer] ?? [] : [];
  const range = activeLayer ? topoRanges[activeLayer] : null;
  const filterText = range ? topoRangeLabel(activeLayer, range) : describeLegendSelection(layerGroups, selected);
  // Outlines over a background layer take a colour that stands out on it
  const contrast = vineyardOutline ? overlayContrastColor(activeLayer, vineyardTheme) : null;
  const terrainView = !!activeLayer && terrainStretch?.layer === activeLayer;
  const stretchRange = terrainView ? terrainStretch.range : null;
  const stretchRamp = stretchRange
    ? TOPO_CLASSES[activeLayer].groups.flatMap((g) => g.bands).map((b) => b.color)
    : null;
  const clearFilter = () => { onLegendSelectionChange?.(activeLayer, []); onTopoRangeChange?.(activeLayer, null); };

  const position = { bottom: 16, right: 12, alignItems: 'flex-end' };

  const vineyardNote = vineyardTheme === 'hidden' ? 'hidden'
    : contrast ? 'outlined'
      : `${vineyardTheme === 'ownership' ? 'one colour each' : theme.short.toLowerCase()} · ${vineyardOutline ? 'outline' : 'filled'}`;

  // The strip's Vineyards row opens the panel at its vineyard section, which
  // sits below the layer's own legend.
  const vineyardSectionRef = useRef(null);
  const [vineyardJump, setVineyardJump] = useState(0);
  useEffect(() => {
    const el = vineyardSectionRef.current;
    // Not scrollIntoView: that also scrolls the page's clipped containers
    if (vineyardJump && el) el.parentElement.scrollTop = el.offsetTop - el.parentElement.offsetTop;
  }, [vineyardJump]); // eslint-disable-line react-hooks/exhaustive-deps
  const openAtVineyards = () => { setOpen(true); setVineyardJump((n) => n + 1); };

  const mobileStrip = isMobile && activeLayer && (
    <div
      role="group"
      aria-label={`Layer on the map: ${layerLabel(activeLayer)}`}
      className="map-glass"
      style={{
        ...CARD, position: 'absolute', zIndex: 24, left: 12, top: 'calc(var(--map-inset-top, 0px) + 10px)',
        maxWidth: 'calc(100% - 24px)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', minHeight: 40 }}>
      {/* The name opens the Layers panel; the year and ✕ act on their own */}
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-label={`${layerLabel(activeLayer)}: ${open ? 'close' : 'open'} layers and legend`}
        className="tx-link"
        style={{ ...pillButton, minHeight: 40, padding: '0 4px 0 12px' }}
      >
        {stretchRamp ? <GradientRamp colors={stretchRamp} /> : <Ramp groups={layerGroups} />}
        <span style={{ ...T.body, fontWeight: 650, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{layerLabel(activeLayer)}</span>
        {stretchRange
          ? <span style={{ ...T.small, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{stretchRange.map((v) => v.toLocaleString()).join('–')}{TOPO_CLASSES[activeLayer].unit === 'ft' ? ' ft' : TOPO_CLASSES[activeLayer].unit}</span>
          : filterText && <span style={{ ...T.small, color: interactive, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{filterText}</span>}
      </button>
      <span style={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
        {isVintageLayer(activeLayer) && <PillYearStepper year={climateYear} onChange={onClimateYearChange} />}
        <button
          type="button"
          onClick={() => onLayerChange?.(null)}
          aria-label={`Turn off ${layerLabel(activeLayer)}`}
          className="tx-link"
          style={{ ...iconButton, width: 38, height: 38 }}
        ><Icon name="close" /></button>
      </span>
      </div>
      {/* Vineyard colours mean nothing in an open vineyard's terrain view */}
      {!terrainView && (
        <button
          type="button"
          onClick={openAtVineyards}
          aria-label={`Vineyards: ${vineyardNote}. Open vineyard colours.`}
          className="tx-link"
          style={{ ...pillButton, width: '100%', minHeight: 38, padding: '0 12px', borderTop: `1px solid ${border}` }}
        >
          {/* same width as the layer ramp above, so the two names line up */}
          <span style={{ width: 34, flexShrink: 0, display: 'flex', justifyContent: 'center' }}>
            <ThemeSwatches themeId={vineyardTheme} values={vineyardThemeValues} outline={vineyardOutline} contrast={vineyardTheme === 'hidden' ? null : contrast} />
          </span>
          <span style={{ ...T.body, fontWeight: 650 }}>Vineyards</span>
          <span style={{ ...T.small, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{vineyardNote}</span>
        </button>
      )}
    </div>
  );

  if (isMobile && !open) return mobileStrip || null;

  if (!open) {
    return (
      <div style={{ position: 'absolute', zIndex: 25, display: 'flex', flexDirection: 'column', gap: 6, maxWidth: 'calc(100% - 24px)', ...position }}>
        {!terrainView && (
          <Pill onClick={() => setOpen(true)} label={`Map key: vineyards coloured by ${theme.short}, ${vineyardOutline ? 'outline' : 'filled'}. Open the map key.`}>
            <ThemeSwatches themeId={vineyardTheme} values={vineyardThemeValues} outline={vineyardOutline} contrast={contrast} />
            <span style={{ ...T.body, fontWeight: 650 }}>Vineyards</span>
            <span style={T.small}>{theme.short} · {vineyardOutline ? 'outline' : 'filled'}</span>
          </Pill>
        )}
        {activeLayer ? (
          <div style={{ ...CARD, borderRadius: MAP_GLASS.radiusPill, display: 'flex', alignItems: 'center', maxWidth: '100%' }}>
            <button
              type="button"
              onClick={() => setOpen(true)}
              aria-label={`Background layer: ${layerLabel(activeLayer)}. Open the map key.`}
              className="tx-link"
              style={pillButton}
            >
              {stretchRamp ? <GradientRamp colors={stretchRamp} /> : <Ramp groups={layerGroups} />}
              <span style={{ ...T.body, fontWeight: 650, whiteSpace: 'nowrap' }}>{layerLabel(activeLayer)}</span>
              {terrainView && <span style={T.small}>· this vineyard</span>}
              {!terrainView && filterText && <span style={{ ...T.small, color: interactive, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>· {filterText}</span>}
            </button>
            {/* Year stepping stays on the pill so the map remains visible while scrubbing */}
            {isVintageLayer(activeLayer) && <PillYearStepper year={climateYear} onChange={onClimateYearChange} />}
            <button
              type="button"
              onClick={() => onLayerChange?.(null)}
              aria-label={`Turn off ${layerLabel(activeLayer)}`}
              title="Turn off layer"
              className="tx-link"
              style={{ ...iconButton, marginRight: 4 }}
            ><Icon name="close" /></button>
          </div>
        ) : (
          <Pill onClick={() => { setOpen(true); setPickerOpen(true); }} label="Add a background layer" quiet>
            <span style={{ ...T.small, color: ink }}>+ Add a layer</span>
          </Pill>
        )}
      </div>
    );
  }

  const vineyardSections = !terrainView && (<>
      <Section label="Vineyards coloured by">
        <ChipRow>
          {Object.values(VINEYARD_THEMES).map((t) => (
            <Chip key={t.id} on={t.id === vineyardTheme} onClick={() => onVineyardThemeChange?.(t.id)} title={t.description}>{t.short}</Chip>
          ))}
        </ChipRow>
        <div role="group" aria-label="Vineyard style" style={{ display: 'flex', border: `1px solid ${border}`, borderRadius: 8, overflow: 'hidden', marginTop: 8 }}>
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
                  flex: 1, minHeight: isMobile ? 36 : 30, border: 'none', cursor: 'pointer', fontFamily: 'var(--font-sans)',
                  fontSize: 'var(--type-ui-label-size)', fontWeight: 600, background: parchment, color: ink,
                }}
              >{label}</button>
            );
          })}
        </div>
        <div style={{ marginTop: 10 }}>
          {contrast ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <LegendRow swatch={<LineSwatch color={contrast} edge />}>
                Vineyards <span style={{ color: muted }}>· outlined to stand out on {layerLabel(activeLayer).toLowerCase()}</span>
              </LegendRow>
              {vineyardScope === 'winery' && (
                <LegendRow swatch={<LineSwatch color={VINEYARD_OUTLINE_BLUE} thick />}>Open or hovered vineyard</LegendRow>
              )}
            </div>
          ) : (
            <VineyardLegend themeId={vineyardTheme} values={vineyardThemeValues} outline={vineyardOutline} scope={vineyardScope} />
          )}
        </div>
      </Section>

      {/* ── Tasting rooms ──────────────────────────────────────────── */}
      <Section label="Tasting rooms">
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', minHeight: isMobile ? 36 : 24 }}>
          <input
            type="checkbox"
            checked={showTastingRooms}
            onChange={(e) => onShowTastingRoomsChange?.(e.target.checked)}
            style={{ accentColor: interactive, width: 16, height: 16, margin: 0, cursor: 'pointer' }}
          />
          <span style={{ ...T.body, color: ink }}>Show tasting rooms</span>
          <span style={T.small}>· where wineries pour</span>
        </label>
      </Section>
      </>);

  const layerSection = (
      <Section
        label={terrainView ? 'This vineyard’s terrain' : 'Background layer'}
        action={!pickerForced && (
          <button type="button" onClick={() => setPickerOpen((p) => !p)} aria-expanded={pickerOpen} className="tx-link" style={linkButton}>
            {pickerOpen ? 'Done' : activeLayer ? 'Change' : 'Add a layer'}
          </button>
        )}
      >
        {activeLayer ? (
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ ...T.body, fontWeight: 650 }}>{layerLabel(activeLayer)}</div>
              <div style={T.small}>{layerSub(activeLayer)}</div>
            </div>
            <button type="button" onClick={() => onLayerChange?.(null)} className="tx-link" style={linkButton}>Turn off</button>
          </div>
        ) : (
          !pickerOpen && <div style={T.small}>None. Add climate, terrain, soil or bedrock under the vineyards.</div>
        )}

        {pickerOpen ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: activeLayer ? 10 : 0 }}>
            {LAYER_FAMILIES.map((f) => (
              <div key={f.id}>
                <div style={{ ...T.small, marginBottom: 4 }}>{f.label}</div>
                <ChipRow>
                  {f.ids.map((id) => (
                    <Chip key={id} on={id === activeLayer} onClick={() => onLayerChange?.(id)} title={layerSub(id)}>{layerLabel(id)}</Chip>
                  ))}
                </ChipRow>
              </div>
            ))}
          </div>
        ) : activeLayer && familyOf(activeLayer)?.ids.length > 1 && (
          <div style={{ marginTop: 8 }}>
            <ChipRow>
              {familyOf(activeLayer).ids.map((id) => (
                <Chip key={id} on={id === activeLayer} onClick={() => onLayerChange?.(id)} title={layerSub(id)}>{layerLabel(id)}</Chip>
              ))}
            </ChipRow>
          </div>
        )}

        {activeLayer && !pickerOpen && (
          <>
            {isVintageLayer(activeLayer) && <VintageStepper year={climateYear} onChange={onClimateYearChange} large={isMobile} />}
            {isMobile && !terrainView && TOPO_CLASSES[activeLayer] && (
              <div style={{ marginTop: 10 }}>
                <TopoRangeControl layerId={activeLayer} range={range} onChange={(r) => onTopoRangeChange?.(activeLayer, r)} />
              </div>
            )}
            {stretchRange ? (
              <StretchLegend layerId={activeLayer} range={stretchRange} />
            ) : range && !isMobile ? (
              <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ ...T.small, color: ink }}>Custom range: <strong style={{ fontWeight: 650 }}>{filterText}</strong></span>
                <button type="button" onClick={clearFilter} className="tx-link" style={linkButton}>Show all</button>
              </div>
            ) : layerGroups.length > 0 && !(isMobile && range) && (
              <div style={{ marginTop: 10 }}>
                <LegendFilter
                  groups={layerGroups}
                  selected={selected}
                  onChange={(keys) => onLegendSelectionChange?.(activeLayer, keys)}
                />
              </div>
            )}
          </>
        )}
      </Section>
  );

  return (
    <>
      {mobileStrip}
      <div
        role="region"
        aria-label="Map key"
        className="map-glass"
        style={{
          // above the compass and reset buttons (30), which it covers on a phone
          position: 'absolute', zIndex: isMobile ? 31 : 25, display: 'flex', flexDirection: 'column', overflow: 'hidden',
          ...CARD,
          ...(isMobile ? {
            // Low enough on the screen that the map stays in view while choosing
            left: 12, right: 12, bottom: 'calc(var(--map-inset-bottom, 0px) + 10px)', maxHeight: '54%',
            background: 'var(--panel-surface, var(--color-parchment))', borderRadius: 14,
          } : {
            bottom: 16, right: 12, width: 300, maxHeight: 'calc(100% - 32px)',
          }),
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 8px 4px 14px', flexShrink: 0 }}>
          <span style={{ ...T.body, fontWeight: 700 }}>{isMobile ? 'Layers' : 'On the map'}</span>
          <button type="button" onClick={() => setOpen(false)} aria-label={isMobile ? 'Close layers' : 'Collapse the map key'} title="Collapse" className="tx-link" style={isMobile ? { ...iconButton, width: 40, height: 36 } : iconButton}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>
        </div>
        <div style={{ overflowY: 'auto', overscrollBehavior: 'contain', minHeight: 0 }}>
          {isMobile ? <>{layerSection}<div ref={vineyardSectionRef}>{vineyardSections}</div></> : <>{vineyardSections}{layerSection}</>}
        </div>
      </div>
    </>
  );
}

/* ─── Terrain view: ramp stretched over the open vineyard ─────────────── */

function StretchLegend({ layerId, range }) {
  const cfg = TOPO_CLASSES[layerId];
  const colors = cfg.groups.flatMap((g) => g.bands).map((b) => b.color);
  const [lo, hi] = range;
  return (
    <div style={{ marginTop: 10 }}>
      <div style={{ ...T.small, color: ink, marginBottom: 4 }}>
        Colours stretched over the open vineyard, lowest to highest
        {layerId === 'slope' ? ' (middle 80% of its slopes)' : ''}
      </div>
      <div aria-hidden="true" style={{ height: 10, borderRadius: 3, background: `linear-gradient(to right, ${colors.join(', ')})`, border: `1px solid ${border}` }} />
      <div style={{ display: 'flex', justifyContent: 'space-between', ...T.small, marginTop: 3, fontVariantNumeric: 'tabular-nums' }}>
        <span>{lo.toLocaleString()}{cfg.unit === 'ft' ? ' ft' : cfg.unit}</span>
        <span>{hi.toLocaleString()}{cfg.unit === 'ft' ? ' ft' : cfg.unit}</span>
      </div>
    </div>
  );
}

/* ─── Vineyard legend ─────────────────────────────────────────────────── */

function VineyardLegend({ themeId, values, outline, scope }) {
  if (themeId === 'ownership') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        <LegendRow swatch={<span style={{ display: 'flex', gap: 1 }}>{VINEYARD_PALETTE.slice(0, 3).map((c) => <Swatch key={c} color={c} outline={outline} narrow />)}</span>}>Named vineyard <span style={{ color: muted }}>· one colour each</span></LegendRow>
        <LegendRow swatch={<Swatch color={VINEYARD_WHITE} outline={outline} />}>Unnamed <span style={{ color: muted }}>· help us name it</span></LegendRow>
        <HighlightRows scope={scope} />
      </div>
    );
  }
  if (themeId === 'hidden') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        <div style={{ ...T.small }}>{VINEYARD_THEMES.hidden.description}</div>
        {/* Nothing to hover on the wide view while hidden */}
        {scope === 'winery' && <HighlightRows scope={scope} />}
      </div>
    );
  }
  if (themeId === 'none') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        <LegendRow swatch={<Swatch color={VINEYARD_THEMES.none.paint} outline={outline} />}>Every vineyard, one colour</LegendRow>
        <HighlightRows scope={scope} />
      </div>
    );
  }
  const { items, showNoData } = vineyardThemeLegend(themeId, values);
  return (
    <div>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: '5px 10px' }}>
        {items.map((it) => (
          <LegendRow key={it.label} swatch={<Swatch color={it.color} outline={outline} />}>{it.label}</LegendRow>
        ))}
        {showNoData && <LegendRow swatch={<Swatch color={NO_DATA_COLOR} outline={outline} />}><span style={{ color: muted }}>No data</span></LegendRow>}
      </div>
      <div style={{ ...T.small, marginTop: 6 }}>{VINEYARD_THEMES[themeId]?.description}</div>
    </div>
  );
}

// The marks that mean "this one", whatever the fill theme
function HighlightRows({ scope }) {
  return (
    <>
      {scope === 'winery' ? (
        <>
          <LegendRow swatch={<LineSwatch color={VINEYARD_OUTLINE_WHITE} edge />}>This winery&rsquo;s vineyards</LegendRow>
          <LegendRow swatch={<LineSwatch color={VINEYARD_OUTLINE_BLUE} thick />}>Open or hovered vineyard</LegendRow>
        </>
      ) : (
        <LegendRow swatch={<StripeSwatch />}>Hovered vineyard</LegendRow>
      )}
    </>
  );
}

function ThemeSwatches({ themeId, values, outline, contrast }) {
  let colors;
  if (contrast) colors = [contrast];
  else if (themeId === 'ownership') colors = [VINEYARD_PALETTE[0], VINEYARD_PALETTE[1], VINEYARD_PALETTE[2]];
  else if (themeId === 'hidden') colors = [];
  else if (themeId === 'none') colors = [VINEYARD_THEMES.none.paint];
  else colors = vineyardThemeLegend(themeId, values).items.slice(0, 3).map((it) => it.color);
  return (
    <span aria-hidden="true" style={{ display: 'flex', gap: 1, flexShrink: 0 }}>
      {colors.map((c) => <Swatch key={c} color={c} outline={outline} narrow />)}
    </span>
  );
}

/* ─── Background-layer pieces ─────────────────────────────────────────── */

// Colour ramp for the collapsed pill, sampled from the layer's legend rows
function GradientRamp({ colors }) {
  return (
    <span aria-hidden="true" style={{ width: 34, height: 8, borderRadius: 2, flexShrink: 0, border: `1px solid ${border}`, background: `linear-gradient(to right, ${colors.join(', ')})` }} />
  );
}

function Ramp({ groups }) {
  const colors = groups.flatMap((g) => g.rows.map((r) => r.color));
  if (!colors.length) return null;
  return (
    <span aria-hidden="true" style={{ display: 'flex', width: 34, height: 8, borderRadius: 2, overflow: 'hidden', flexShrink: 0, border: `1px solid ${border}` }}>
      {colors.map((c, i) => <span key={i} style={{ flex: 1, background: c }} />)}
    </span>
  );
}

function VintageStepper({ year, onChange, large }) {
  const { playing, step, setYear, togglePlay } = useVintagePlayback(year, onChange);
  const size = large ? 36 : 30;
  const btn = {
    width: size, height: size, borderRadius: 8, border: `1px solid ${border}`, background: parchment, color: ink,
    cursor: 'pointer', fontSize: 14, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, padding: 0,
    touchAction: 'manipulation',
  };
  return (
    <div style={{ marginTop: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <button type="button" aria-label="Previous vintage" className="tx-box tx-link" style={btn} onClick={() => step(-1)} disabled={year <= VINTAGE_FIRST_YEAR}><Icon name="chevron-left" /></button>
        <div style={{ flex: 1, textAlign: 'center' }}>
          <span style={{ ...T.small, marginRight: 6 }}>Vintage</span>
          <span style={{ fontSize: 17, fontWeight: 700, color: ink, fontVariantNumeric: 'tabular-nums' }}>{year}</span>
        </div>
        <button type="button" aria-label="Next vintage" className="tx-box tx-link" style={btn} onClick={() => step(1)} disabled={year >= VINTAGE_LAST_YEAR}><Icon name="chevron-right" /></button>
        <button
          type="button"
          aria-label={playing ? 'Pause' : 'Play through every vintage'}
          aria-pressed={playing}
          className={`tx-fill${playing ? ' is-active' : ''}`}
          style={{ ...btn, fontSize: 12 }}
          onClick={togglePlay}
        >{playing ? <Icon name="pause" /> : <Icon name="play" />}</button>
      </div>
      <input
        type="range" min={VINTAGE_FIRST_YEAR} max={VINTAGE_LAST_YEAR} value={year}
        aria-label="Vintage year"
        onChange={(e) => setYear(Number(e.target.value))}
        style={{ width: '100%', accentColor: interactive, cursor: 'pointer', margin: '6px 0 0', height: large ? 28 : 20 }}
      />
    </div>
  );
}

function PillYearStepper({ year, onChange }) {
  const { playing, step, togglePlay } = useVintagePlayback(year, onChange);
  return (
    <span role="group" aria-label="Vintage shown on the map" style={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
      <button type="button" aria-label="Previous vintage" className="tx-link" style={iconButton} onClick={() => step(-1)} disabled={year <= VINTAGE_FIRST_YEAR}><Icon name="chevron-left" /></button>
      <span style={{ ...T.body, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{year}</span>
      <button type="button" aria-label="Next vintage" className="tx-link" style={iconButton} onClick={() => step(1)} disabled={year >= VINTAGE_LAST_YEAR}><Icon name="chevron-right" /></button>
      <button
        type="button"
        aria-label={playing ? 'Pause' : 'Play through every vintage'}
        aria-pressed={playing}
        className="tx-link"
        style={{ ...iconButton, fontSize: 11, color: playing ? interactive : muted }}
        onClick={togglePlay}
      >{playing ? <Icon name="pause" /> : <Icon name="play" />}</button>
    </span>
  );
}

/* ─── Small building blocks ───────────────────────────────────────────── */

const pillButton = {
  display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, minHeight: 36, padding: '6px 8px 6px 12px',
  border: 'none', background: 'transparent', cursor: 'pointer', fontFamily: 'var(--font-sans)', color: ink,
  touchAction: 'manipulation',
};
const iconButton = {
  width: 30, height: 30, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
  border: 'none', background: 'transparent', borderRadius: 6, cursor: 'pointer', color: muted, fontSize: 13, padding: 0,
};
const linkButton = {
  border: 'none', background: 'none', padding: '2px 0', cursor: 'pointer', fontFamily: 'var(--font-sans)',
  fontSize: 'var(--type-ui-label-size)', fontWeight: 650, color: interactive, flexShrink: 0,
};

function Pill({ onClick, label, quiet = false, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="tx-box"
      style={{
        ...pillButton, ...CARD, padding: '6px 12px', borderRadius: MAP_GLASS.radiusPill, maxWidth: '100%',
        ...(quiet ? { background: alpha(TOKENS.parchment, 0.9) } : null),
      }}
    >{children}</button>
  );
}

function Section({ label, action, children }) {
  return (
    <div style={{ padding: '10px 14px 12px', borderTop: `1px solid ${border}` }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
        <span style={T.label}>{label}</span>
        {action}
      </div>
      {children}
    </div>
  );
}

function ChipRow({ children }) {
  return <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--chip-gap, 4px)' }}>{children}</div>;
}

// Taller chips under a finger than under a mouse; the phone theme squares them
function Chip({ on, onClick, title, children }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      title={title}
      className={`tx-box${on ? ' is-active' : ''}`}
      style={{
        minHeight: 'var(--chip-height, 28px)', padding: '3px 10px', borderRadius: 'var(--map-radius-pill, 999px)', cursor: 'pointer',
        border: `1px solid ${on ? interactive : border}`, background: on ? interactiveSoft : parchment,
        fontFamily: 'var(--font-sans)', fontSize: 'var(--type-ui-label-size)', fontWeight: on ? 650 : 500, color: ink,
        touchAction: 'manipulation',
      }}
    ><span className="tx-title">{children}</span></button>
  );
}

function LegendRow({ swatch, children }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
      {swatch}
      <span style={{ fontSize: 'var(--type-ui-label-size)', color: ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{children}</span>
    </div>
  );
}

// Outline mode draws the swatch as a ring, the way the blocks look on the map
function Swatch({ color, outline, narrow = false }) {
  return (
    <span style={{
      width: narrow ? 7 : 12, height: 12, borderRadius: narrow ? 2 : 3, flexShrink: 0, boxSizing: 'border-box',
      background: outline ? 'transparent' : color,
      border: outline ? `2px solid ${color}` : `1px solid ${alpha(TOKENS.ink, 0.12)}`,
    }} />
  );
}

// Diagonal white stripes with a dark edge — the map's highlight pattern
function StripeSwatch() {
  return (
    <span style={{
      width: 12, height: 12, flexShrink: 0, borderRadius: 3, boxSizing: 'border-box',
      border: `2px solid ${VINEYARD_OUTLINE_WHITE}`, boxShadow: `0 0 0 1px ${alpha(TOKENS.ink, 0.25)}`,
      background: `repeating-linear-gradient(-45deg, ${VINEYARD_STRIPE_EDGE} 0 1px, ${VINEYARD_STRIPE} 1px 3px, ${VINEYARD_STRIPE_EDGE} 3px 4px, transparent 4px 6px)`,
    }} />
  );
}

function LineSwatch({ color, edge = false, thick = false }) {
  return (
    <span style={{
      width: 12, height: 12, flexShrink: 0, borderRadius: 3, boxSizing: 'border-box',
      border: `${thick ? 3.5 : 2}px solid ${color}`, boxShadow: edge ? `0 0 0 1px ${alpha(TOKENS.ink, 0.25)}` : 'none',
    }} />
  );
}
