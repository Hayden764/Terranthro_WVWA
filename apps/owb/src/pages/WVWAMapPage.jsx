import { useState, useRef, useEffect, useCallback } from 'react';
import WVWAMap, { LISTING_FILTER_MODES } from '../components/WVWAMap';
import ExplorerSidebar, { SHEET_PEEK_PX } from '../components/ExplorerSidebar';
import FilterModal from '../components/FilterModal';
import { useVineyardFilters } from '../lib/useVineyardFilters';
import { VINTAGE_LAST_YEAR } from '../config/climateMapConfig';
import MapKey from '../components/MapKey';
import { alpha, border, crimson, ink, parchment, TOKENS, TYPE } from '@terranthro/shared/styles/tokens.js';

const MOBILE_HEADER_PX = 48;
// The map fills the phone screen behind the header and the resting sheet
const MOBILE_VIEW_PADDING = { top: MOBILE_HEADER_PX, bottom: SHEET_PEEK_PX, left: 0, right: 0 };

const UI = {
  taglineText:      alpha(TOKENS.parchment, 0.5),
  btnBorderIdle:    alpha(TOKENS.parchment, 0.25),
  btnTextIdle:      alpha(TOKENS.parchment, 0.35),
  subtleLabel:      alpha(TOKENS.parchment, 0.45),
};
import { useIsMobile } from '../lib/useIsMobile';
import { PORTAL_URL } from '@terranthro/shared/lib/urls.js';
import { REGION_AVAS } from '../config/topographyConfig';
import { SITE_TITLE } from '../config/regionConfig';

// ── Portal Header Button ─────────────────────────────────────────────────
function PortalHeaderButton() {
  return (
    <a
      href={PORTAL_URL}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        padding: '5px 12px',
        border: `1px solid ${alpha(TOKENS.parchment, 0.25)}`,
        borderRadius: 7,
        color: alpha(TOKENS.parchment, 0.75),
        fontSize: 10,
        fontFamily: 'var(--font-sans)',
        fontWeight: 500,
        letterSpacing: '0.1em',
        textTransform: 'uppercase',
        textDecoration: 'none',
        whiteSpace: 'nowrap',
      }}
      className="tx-box tx-link"
    >
      Winery Portal
      <span style={{ fontSize: 9, opacity: 0.7 }}>→</span>
    </a>
  );
}

// ── Entrance Panel (Option B — Dark Cinematic) ───────────────────────────
function EntrancePanel({ onEnter, mapReady, isMobile }) {
  return (
    <div style={{
      width: isMobile ? '100%' : 300,
      height: '100%',
      flexShrink: 0,
      background: ink,
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '40px 32px',
      boxSizing: 'border-box',
      gap: 0,
    }}>
      {/* Logo */}
      <img
        src="/terranthro-logo.svg"
        alt="Terranthro"
        style={{ height: 48, width: 'auto', marginBottom: 36, opacity: 0.92 }}
      />

      {/* Headline */}
      <div style={{ textAlign: 'center', marginBottom: 20 }}>
        <div style={{
          fontSize: 'var(--type-display-medium-size)',
          fontWeight: 700,
          color: parchment,
          letterSpacing: '-0.01em',
          lineHeight: 1.15,
          fontFamily: 'var(--font-display)',
        }}>
          Oregon
        </div>
        <div style={{
          fontSize: 'var(--type-display-italic-size)',
          fontWeight: 400,
          color: parchment,
          letterSpacing: '0.04em',
          lineHeight: 1.3,
          fontFamily: 'var(--font-display)',
          opacity: 0.8,
          marginTop: 4,
        }}>
          Vineyard Atlas
        </div>
      </div>

      {/* Burgundy rule */}
      <div style={{ width: 40, height: 2, background: crimson, borderRadius: 1, marginBottom: 20 }} />

      {/* Tagline */}
      <div style={{
        fontSize: 'var(--type-body-size)',
          color: UI.taglineText,
        fontStyle: 'italic',
        letterSpacing: '0.06em',
        textAlign: 'center',
        marginBottom: 48,
        lineHeight: 1.7,
      }}>
        {REGION_AVAS.length} AVAs&nbsp;&nbsp;·&nbsp;&nbsp;Statewide<br />
        For the Oregon Wine Board
      </div>

      {/* Enter button */}
      <button
        onClick={onEnter}
        disabled={!mapReady}
        style={{
          width: '100%',
          padding: '13px 0',
          background: 'transparent',
          border: `1.5px solid ${mapReady ? parchment : UI.btnBorderIdle}`,
          borderRadius: 4,
          color: mapReady ? parchment : UI.btnTextIdle,
          ...TYPE.uiLabel,
          fontSize: 'var(--type-mono-size)',
          fontWeight: 600,
          cursor: mapReady ? 'pointer' : 'default',
          fontFamily: 'var(--font-sans)',
        }}
        className={mapReady ? 'tx-box tx-link' : undefined}
      >
        {mapReady ? 'Begin Exploring' : 'Loading map\u2026'}
      </button>

      {/* Portal sign-in link */}
      <div style={{ marginTop: 20, textAlign: 'center' }}>
        <a
          href={PORTAL_URL}
          style={{
            fontSize: 11,
            letterSpacing: '0.06em',
            color: alpha(TOKENS.parchment, 0.35),
            fontFamily: 'var(--font-sans)',
            fontStyle: 'italic',
            textDecoration: 'none',
          }}
          className="tx-link"
        >
          Winery owner? Sign in to your portal
        </a>
      </div>
    </div>
  );
}

export default function WVWAMapPage() {
  const mapRef = useRef(null);

  const isMobile = useIsMobile();
  // Mobile panel is a bottom sheet with three resting heights; it is never
  // fully dismissed, so there is no open/closed state to get stuck in.
  const [sheetDetent, setSheetDetent] = useState('peek');
  // Mobile Layers panel: sits over the map just above the resting sheet, so
  // only one of the two is ever up.
  const [layersOpen, setLayersOpen] = useState(false);
  const handleSheetDetent = useCallback((next) => {
    setSheetDetent(next);
    setLayersOpen(false);
  }, []);
  const handleLayersOpen = useCallback((next) => {
    setLayersOpen(next);
    if (next) setSheetDetent('peek');
  }, []);

  // ── Entrance state ───────────────────────────────────────────────────
  // Skip intro on reload if the user has already seen it this tab session,
  // or if `?skipIntro=1` is in the URL. This keeps dev iteration fast and
  // lets us share deep-link URLs that bypass the cinematic.
  const shouldSkipIntro = () => {
    if (typeof window === 'undefined') return false;
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('skipIntro') === '1') return true;
      return window.sessionStorage.getItem('wvwa:introSeen') === '1';
    } catch {
      return false;
    }
  };
  const [isIntro, setIsIntro]     = useState(() => !shouldSkipIntro());
  const [mapReady, setMapReady]   = useState(false);

  function handleEnter() {
    mapRef.current?.startEntranceAnimation?.();
    try { window.sessionStorage.setItem('wvwa:introSeen', '1'); } catch { /* ignore */ }
    setIsIntro(false);
  }

  // When the map is ready and we've decided to skip the intro, jump
  // straight to the WV camera instead of playing the entrance.
  useEffect(() => {
    if (mapReady && !isIntro) {
      mapRef.current?.skipEntranceAnimation?.();
    }
  }, [mapReady, isIntro]);

  // ── AVA selection ────────────────────────────────────────────────────
  const [selectedAva, setSelectedAva]         = useState(null);
  const [panelHoveredAva, setPanelHoveredAva] = useState(null);

  // ── Sidebar collapse ─────────────────────────────────────────────────

  // ── Lifted map state (shared between WVWAMap and ExplorerSidebar) ────
  const [listings, setListings]                     = useState([]);
  const [selectedListing, setSelectedListing]       = useState(null);
  const [activeLayer, setActiveLayer]               = useState(null);
  const [currentMonth, setCurrentMonth]             = useState(new Date().getMonth() + 1);
  // Vintage shown by the climate map layer; shared with the sidebar's vintage stripes
  const [climateYear, setClimateYear]               = useState(VINTAGE_LAST_YEAR);
  // Legend filter per data layer: { [layerId]: [class keys] } — empty = show all.
  // Kept per layer, so switching Soils → Bedrock → Soils keeps the soil selection.
  const [legendSelection, setLegendSelection]       = useState({});
  // Topography custom ranges: { [layerId]: [lo, hi] } (aspect: [from, to] clockwise).
  // A range and a legend selection are alternatives — setting one clears the other.
  const [topoRanges, setTopoRanges]                 = useState({});
  const setLayerSelection = useCallback((layerId, keys) => {
    setLegendSelection((prev) => ({ ...prev, [layerId]: keys }));
    if (keys?.length) setTopoRanges((prev) => ({ ...prev, [layerId]: null }));
  }, []);
  const setTopoRange = useCallback((layerId, range) => {
    setTopoRanges((prev) => ({ ...prev, [layerId]: range }));
    if (range) setLegendSelection((prev) => ({ ...prev, [layerId]: [] }));
  }, []);
  const handleLayerChange = useCallback((layer) => { setActiveLayer(layer); setTopoStats(null); }, []);
  const [listingFilterMode, setListingFilterMode]   = useState(LISTING_FILTER_MODES.allWineries);
  const [listingSymbologyPreset, setListingSymbologyPreset] = useState('topoModern');
  const [topoStats, setTopoStats]                   = useState(null);
  const [parcelTopoStats, setParcelTopoStats]       = useState({});
  const [selectedVineyards, setSelectedVineyards]   = useState([]);
  const [insideIds, setInsideIds]                   = useState(null);
  const [vineyardRecidSet, setVineyardRecidSet]     = useState(() => new Map());
  const [vineyardTheme, setVineyardTheme]           = useState('ownership');
  const [vineyardOutline, setVineyardOutline]       = useState(false); // outline-only vineyards
  // Turning a background layer on switches vineyards to outlines (in a colour
  // that contrasts with the layer) so the layer shows through; turning it off
  // puts back whatever the user had. Switching between layers changes nothing,
  // and the user can still pick Filled while a layer is on.
  const outlineBeforeLayerRef = useRef(null);
  const [terrainStretch, setTerrainStretch]         = useState(null); // { layer, range } from WVWAMap
  useEffect(() => {
    if (activeLayer && outlineBeforeLayerRef.current === null) {
      outlineBeforeLayerRef.current = vineyardOutline;
      setVineyardOutline(true);
    } else if (!activeLayer && outlineBeforeLayerRef.current !== null) {
      setVineyardOutline(outlineBeforeLayerRef.current);
      outlineBeforeLayerRef.current = null;
    }
  }, [activeLayer]); // eslint-disable-line react-hooks/exhaustive-deps
  const [showTastingRooms, setShowTastingRooms]     = useState(false); // off until switched on in the map key
  // Vineyard a map click landed on, so the sidebar opens that one rather than
  // the winery's first. Bumped with a nonce so re-clicking the same vineyard
  // after the user collapsed it still re-opens it.
  const [focusedVineyard, setFocusedVineyard]       = useState(null);
  const [vineyardThemeValues, setVineyardThemeValues] = useState(null);
  // Which vineyards the map emphasizes, driven by the sidebar's page level
  // ('all' everywhere except a winery page, where it's 'winery').
  const [vineyardScope, setVineyardScope]           = useState('all');

  // ── Vineyard filter modal (elevation/slope/aspect/variety/AVA/acres) ────
  const vineyardFilters = useVineyardFilters();
  const [filterModalOpen, setFilterModalOpen] = useState(false);

  // Raise the sheet to half height when a map interaction selects something —
  // enough to read the winery and its vineyards while the map stays on screen.
  // Deliberately not 'full': burying the map was the old drawer's whole problem.
  useEffect(() => { if (isMobile && selectedListing) { setSheetDetent(d => (d === 'peek' ? 'half' : d)); setLayersOpen(false); } }, [isMobile, selectedListing]);
  useEffect(() => { if (isMobile && selectedAva) { setSheetDetent(d => (d === 'peek' ? 'half' : d)); setLayersOpen(false); } }, [isMobile, selectedAva]);

  const glass = isMobile && !isIntro;   // mobile look: see glass.css

  return (
    <div
      className={glass ? 'owb-glass' : undefined}
      style={{
        display: 'flex', flexDirection: 'column', width: '100%', height: '100dvh', overflow: 'hidden', position: 'relative',
        background: glass ? '#080A0F' : parchment, fontFamily: 'var(--font-sans)',
        ...(glass ? { '--map-inset-top': `${MOBILE_HEADER_PX}px`, '--map-inset-bottom': `${SHEET_PEEK_PX}px` } : null),
      }}
    >

      {/* ── Slim header ─────────────────────────────────────────────── */}
      <header className="on-dark map-glass" style={{
        height: MOBILE_HEADER_PX,
        background: glass ? 'var(--map-surface)' : ink,
        ...(glass ? { borderBottom: `1px solid ${border}` } : null),
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: isMobile ? '0 12px 0 16px' : '0 20px',
        flexShrink: 0,
        zIndex: 20,
        // On phones the map runs underneath, so the glass has something to blur
        ...(glass ? { position: 'absolute', top: 0, left: 0, right: 0 } : { position: 'relative' }),
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <a
            href="https://terranthro.com"
            target="_blank"
            rel="noopener noreferrer"
            style={{ display: 'flex', alignItems: 'center', lineHeight: 0 }}
          >
            <img
              src="/terrantrho-logo-text.svg"
              className="brand-logo"
              alt="Terranthro"
              style={{ height: 18, width: 'auto', display: 'block', opacity: 0.85 }}
            />
          </a>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, minWidth: 0 }}>
          {/* Phone widths can't fit the tagline: it wrapped to three lines and
              spilled out of the 48px bar, over both logos. */}
          {!isMobile && (
            <div style={{ fontSize: 'var(--type-body-size)', color: UI.subtleLabel, fontFamily: 'var(--font-sans)', letterSpacing: '0.02em', whiteSpace: 'nowrap' }}>
              {SITE_TITLE}
            </div>
          )}
          <PortalHeaderButton />
        </div>
      </header>

      {/* ── Body: sidebar + map ─────────────────────────────────────── */}
      <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>

        {/* Entrance panel (shown during intro) */}
        {isIntro && (
          <EntrancePanel onEnter={handleEnter} mapReady={mapReady} isMobile={isMobile} />
        )}

        {/* Explorer Sidebar (hidden during intro) */}
        {!isIntro && (
          <ExplorerSidebar
            isMobile={isMobile}
            sheetDetent={sheetDetent}
            onSheetDetentChange={handleSheetDetent}
            layersOpen={layersOpen}
            onLayersOpenChange={handleLayersOpen}
            mapRef={mapRef}
            selectedAva={selectedAva}
            onSelectAva={setSelectedAva}
            listings={listings}
            selectedListing={selectedListing}
            onListingSelect={setSelectedListing}
            insideIds={insideIds}
            vineyardRecidSet={vineyardRecidSet}
            activeLayer={activeLayer}
            onLayerChange={handleLayerChange}
            currentMonth={currentMonth}
            onMonthChange={setCurrentMonth}
            climateYear={climateYear}
            onClimateYearChange={setClimateYear}
            legendSelection={legendSelection}
            onLegendSelectionChange={setLayerSelection}
            topoRanges={topoRanges}
            onTopoRangeChange={setTopoRange}
            topoStats={topoStats}
            listingFilterMode={listingFilterMode}
            onListingFilterModeChange={setListingFilterMode}
            vineyardTheme={vineyardTheme}
            onVineyardThemeChange={setVineyardTheme}
            vineyardThemeValues={vineyardThemeValues}
            vineyardOutline={vineyardOutline}
            onVineyardOutlineChange={setVineyardOutline}
            selectedVineyards={selectedVineyards}
            parcelTopoStats={parcelTopoStats}
            focusedVineyard={focusedVineyard}
            onVineyardHover={(features) => mapRef.current?.hoverVineyards?.(features)}
            onVineyardSelect={(features) => mapRef.current?.focusVineyards?.(features)}
            onViewAllVineyards={(features) => mapRef.current?.viewAllVineyards?.(features)}
            onVineyardScopeChange={setVineyardScope}
            onOpenFilters={() => setFilterModalOpen(true)}
            filterActiveCount={vineyardFilters.activeCount}
            vineyardFilterResult={vineyardFilters.queryResult}
          />
        )}

        {/* Map — on mobile it fills the screen under the glass header and sheet;
            viewPadding and the --map-inset-* variables keep the camera, controls
            and attribution inside the uncovered part. */}
        <div style={{ flex: 1, position: 'relative', overflow: 'hidden' }}>
          <WVWAMap
            ref={mapRef}
            isMobile={isMobile}
            viewPadding={isMobile ? MOBILE_VIEW_PADDING : null}
            selectedAva={selectedAva}
            onSelectAva={setSelectedAva}
            panelHoveredAva={panelHoveredAva}
            onPanelHoverAva={setPanelHoveredAva}
            // Lifted state
            selectedListing={selectedListing}
            onListingSelect={setSelectedListing}
            activeLayer={activeLayer}
            onLayerChange={handleLayerChange}
            currentMonth={currentMonth}
            onMonthChange={setCurrentMonth}
            climateYear={climateYear}
            onClimateYearChange={setClimateYear}
            legendSelection={legendSelection}
            onLegendSelectionChange={setLayerSelection}
            topoRanges={topoRanges}
            onTopoRangeChange={setTopoRange}
            listingFilterMode={listingFilterMode}
            onListingFilterModeChange={setListingFilterMode}
            vineyardTheme={vineyardTheme}
            vineyardOutline={vineyardOutline}
            showTastingRooms={showTastingRooms}
            onVineyardThemeValuesChange={setVineyardThemeValues}
            onVineyardFocus={(name) => setFocusedVineyard({ name, at: Date.now() })}
            listingSymbologyPreset={listingSymbologyPreset}
            onListingSymbologyPresetChange={setListingSymbologyPreset}
            // Push-only callbacks
            onListingsLoaded={setListings}
            onTopoStatsChange={setTopoStats}
            onTerrainStretchChange={setTerrainStretch}
            onParcelTopoStatsChange={setParcelTopoStats}
            onSelectedVineyardsChange={setSelectedVineyards}
            onInsideIdsChange={setInsideIds}
            onVineyardRecidSetChange={setVineyardRecidSet}
            onMapReady={() => setMapReady(true)}
            // Vineyard filter overlay (dimming + matched parcels)
            matchedParcelIds={vineyardFilters.queryResult?.matching_vineyard_ids ?? null}
            filtersActive={vineyardFilters.isActive}
            vineyardScope={vineyardScope}
          />
          {/* On-map key: what's showing, plus the quick switches. Shares every
              piece of state with the sidebar's Data Layers section. */}
          {!isIntro && mapReady && (
            <MapKey
              isMobile={isMobile}
              mobileOpen={layersOpen}
              onMobileOpenChange={handleLayersOpen}
              vineyardTheme={vineyardTheme}
              onVineyardThemeChange={setVineyardTheme}
              vineyardOutline={vineyardOutline}
              onVineyardOutlineChange={setVineyardOutline}
              showTastingRooms={showTastingRooms}
              onShowTastingRoomsChange={setShowTastingRooms}
              vineyardThemeValues={vineyardThemeValues}
              vineyardScope={vineyardScope}
              activeLayer={activeLayer}
              onLayerChange={handleLayerChange}
              climateYear={climateYear}
              onClimateYearChange={setClimateYear}
              legendSelection={legendSelection}
              onLegendSelectionChange={setLayerSelection}
              topoRanges={topoRanges}
              onTopoRangeChange={setTopoRange}
              terrainStretch={terrainStretch}
            />
          )}
        </div>
      </div>

      {/* Vineyard filter modal */}
      <FilterModal
        open={filterModalOpen}
        onClose={() => setFilterModalOpen(false)}
        filters={vineyardFilters.filters}
        onApply={vineyardFilters.setFilters}
        onReset={vineyardFilters.resetFilters}
        liveResultSummary={vineyardFilters.queryResult ? {
          wineries: vineyardFilters.queryResult.winery_total_count,
          parcels:  vineyardFilters.queryResult.matching_vineyard_total_count,
        } : null}
      />
    </div>
  );
}
