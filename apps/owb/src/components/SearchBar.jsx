import { useState, useRef, useEffect, useCallback } from 'react';
import { REGION_AVAS } from '../config/topographyConfig';
import { LISTING_CATEGORIES } from './WVWAMap';
import { alpha, border, crimson, interactive, ink, muted, parchment, TOKENS, TYPE } from '@terranthro/shared/styles/tokens.js';
import { ASSOCIATION } from '../config/regionConfig';

const API_BASE = import.meta.env.DEV
  ? ''
  : (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');
const API_HEADERS = import.meta.env.VITE_INTERNAL_API_KEY
  ? { 'x-api-key': import.meta.env.VITE_INTERNAL_API_KEY }
  : {};

const CATEGORY_ICON = {
  winery:     '🍷',
  tasting:    '🥂',
  hotel:      '🏨',
  restaurant: '🍽️',
  other:      '📍',
  vineyard:   '🍇',
  ava:        '◇',
};

// Dark-surface palette: text reads in parchment tones; focus and the
// highlighted result use the shared interactive blue.
const TEXT_PRIMARY = TOKENS.parchment;
const TEXT_MUTED   = alpha(TOKENS.parchment, 0.6);
const TEXT_FAINT   = alpha(TOKENS.parchment, 0.4);

const UI = {
  activeRowBg: alpha(TOKENS.interactive, 0.18),
  collapsedBtnBg: alpha(TOKENS.parchment, 0.06),
  collapsedBtnBorder: alpha(TOKENS.parchment, 0.18),
  inputBorderIdle: TOKENS.border,
  inputGlow: alpha(TOKENS.interactive, 0.22),
  inputFocusRing: alpha(TOKENS.interactive, 0.2),
  inputShadow: alpha(TOKENS.ink, 0.4),
  dropdownShadow: alpha(TOKENS.ink, 0.6),
  spinnerBorder: alpha(TOKENS.parchment, 0.2),
};

function categoryLabel(r) {
  if (r.type === 'ava') return 'AVA';
  if (r.type === 'vineyard') return r.sublabel || 'Vineyard';
  return LISTING_CATEGORIES[r.category]?.label || r.sublabel || 'Winery';
}

// Filter AVAs client-side so every keystroke is instant for AVA results
function matchAvas(q) {
  const lq = q.toLowerCase();
  return REGION_AVAS
    .filter((a) => a.name.toLowerCase().includes(lq))
    .map((a) => ({
      type:     'ava',
      id:       a.slug,
      label:    a.name,
      sublabel: 'AVA',
      category: 'ava',
      lng:      null,
      lat:      null,
    }));
}

// Group results into ordered sections
function groupResults(results) {
  const avas      = results.filter((r) => r.type === 'ava');
  const wineries  = results.filter((r) => r.type === 'winery');
  const vineyards = results.filter((r) => r.type === 'vineyard');
  return { avas, wineries, vineyards };
}

export default function SearchBar({ mapRef, onSelectAva, inline = false, isMobile = false, onFocus, onPicked, onOpenFilters, activeFilterCount = 0 }) {
  const [query, setQuery]           = useState('');
  const [results, setResults]       = useState([]);
  const [open, setOpen]             = useState(false);
  const [loading, setLoading]       = useState(false);
  const [activeIdx, setActiveIdx]   = useState(-1);
  // Mobile: collapsed to icon when window width < 640
  const [expanded, setExpanded]     = useState(inline || window.innerWidth >= 640);

  const inputRef    = useRef(null);
  const containerRef = useRef(null);
  const debounceRef = useRef(null);
  const abortRef    = useRef(null);

  // Sync expanded with window resize
  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth >= 640) setExpanded(true);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Close dropdown on outside click
  useEffect(() => {
    const handler = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false);
        setActiveIdx(-1);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const search = useCallback((q) => {
    // Always include AVA matches (client-side, instant)
    const avaMatches = q.length > 0 ? matchAvas(q) : [];

    if (!q) {
      setResults([]);
      setOpen(false);
      setLoading(false);
      return;
    }

    // Cancel any prior in-flight request
    if (abortRef.current) abortRef.current.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    fetch(`${API_BASE}/api/search?q=${encodeURIComponent(q)}&limit=8&association=${ASSOCIATION}`, {
      headers: API_HEADERS,
      signal: controller.signal,
    })
      .then((r) => r.json())
      .then((apiResults) => {
        const combined = [...avaMatches, ...apiResults];
        setResults(combined);
        setOpen(combined.length > 0);
        setActiveIdx(-1);
        setLoading(false);
      })
      .catch((err) => {
        if (err.name === 'AbortError') return;
        // On API failure still show local AVA results
        setResults(avaMatches);
        setOpen(avaMatches.length > 0);
        setLoading(false);
      });
  }, []);

  const handleChange = (e) => {
    const q = e.target.value;
    setQuery(q);
    clearTimeout(debounceRef.current);
    if (!q) {
      setResults([]);
      setOpen(false);
      setLoading(false);
      return;
    }
    setLoading(true);
    debounceRef.current = setTimeout(() => search(q), 200);
  };

  const handleSelect = useCallback((result) => {
    setOpen(false);
    setQuery('');
    setActiveIdx(-1);
    if (isMobile) inputRef.current?.blur();   // puts the keyboard away
    onPicked?.();

    if (result.type === 'ava') {
      onSelectAva(result.id);
      return;
    }

    if (result.type === 'winery') {
      // Statewide listings are keyed by organization id (growers have no
      // recid); result.id is a WVWA recid and would open the wrong listing.
      if (result.org_id != null) mapRef.current?.selectListingById(result.org_id);
      return;
    }

    if (result.type === 'vineyard' && result.lng != null && result.lat != null) {
      mapRef.current?.selectVineyardByName(result.label, { lng: result.lng, lat: result.lat });
    }
  }, [mapRef, onSelectAva, onPicked, isMobile]);

  const flatResults = results;

  const handleKeyDown = (e) => {
    if (!open) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => Math.min(i + 1, flatResults.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => Math.max(i - 1, -1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (activeIdx >= 0 && flatResults[activeIdx]) {
        handleSelect(flatResults[activeIdx]);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      setActiveIdx(-1);
      inputRef.current?.blur();
    }
  };

  const { avas, wineries, vineyards } = groupResults(results);

  // Section renderer
  const renderSection = (items, startIdx) => items.map((r, i) => {
    const idx = startIdx + i;
    const isActive = activeIdx === idx;
    const icon = CATEGORY_ICON[r.category] ?? '📍';
    const label = categoryLabel(r);

    return (
      <button
        key={`${r.type}-${r.id ?? r.label}-${i}`}
        onMouseDown={(e) => { e.preventDefault(); handleSelect(r); }}
        onMouseEnter={() => setActiveIdx(idx)}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          width: '100%',
          textAlign: 'left',
          background: isActive ? UI.activeRowBg : 'transparent',
          border: 'none',
          borderLeft: isActive ? `3px solid ${interactive}` : '3px solid transparent',
          padding: '8px 14px',
          cursor: 'pointer',
          fontFamily: 'var(--font-sans)',
          transition: 'background 0.1s',
        }}
      >
        <span style={{
          fontSize: r.type === 'ava' ? 'calc(var(--type-display-italic-size) * 1.15)' : 'var(--type-display-italic-size)',
          flexShrink: 0,
          width: 20,
          textAlign: 'center',
          // AVA glyph is text (not emoji), so it needs an explicit color to read on dark surface
          color: r.type === 'ava' ? crimson : TEXT_PRIMARY,
          fontWeight: r.type === 'ava' ? 700 : 400,
          lineHeight: 1,
        }}>{icon}</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{
            fontSize: 'var(--type-mono-size)',
            fontWeight: 600,
            color: isActive ? interactive : TEXT_PRIMARY,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            lineHeight: 1.3,
          }}>
            {r.label}
          </div>
          <div style={{ fontSize: 'var(--type-ui-label-size)', color: TEXT_MUTED, marginTop: 1, lineHeight: 1.2 }}>
            {label}
          </div>
        </div>
      </button>
    );
  });

  // Mobile: show only a magnifier button when collapsed
  if (!expanded) {
    return (
      <button
        onClick={() => { setExpanded(true); setTimeout(() => inputRef.current?.focus(), 80); }}
        aria-label="Open search"
        className="tx-box tx-link"
        style={{
          background: UI.collapsedBtnBg,
          border: `1px solid ${UI.collapsedBtnBorder}`,
          borderRadius: 8,
          width: 36,
          height: 36,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
          color: TEXT_PRIMARY,
          flexShrink: 0,
        }}
      >
        <SearchIcon />
      </button>
    );
  }

  return (
    <div
      ref={containerRef}
      style={inline ? {
        position: 'relative',
        width: '100%',
        zIndex: 30,
        fontFamily: 'var(--font-sans)',
      } : {
        position: 'absolute',
        left: '50%',
        transform: 'translateX(-50%)',
        top: '50%',
        marginTop: -18,
        width: 'min(480px, 33vw)',
        minWidth: 240,
        zIndex: 30,
        fontFamily: 'var(--font-sans)',
      }}
    >
      {/* Input */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        background: TOKENS.surface,
        border: `1.5px solid ${open ? interactive : UI.inputBorderIdle}`,
        borderRadius: open ? '10px 10px 0 0' : 10,
        padding: '0 12px',
        height: isMobile ? 44 : 36,
        gap: 8,
        boxShadow: open
          ? `0 4px 20px ${UI.inputGlow}, 0 0 0 3px ${UI.inputFocusRing}`
          : `0 2px 8px ${UI.inputShadow}`,
        transition: 'border-color 0.15s, border-radius 0.1s, box-shadow 0.15s',
      }}>
        <span style={{ color: open ? interactive : TEXT_MUTED, flexShrink: 0, display: 'flex', transition: 'color 0.15s' }}>
          {loading
            ? <SpinnerIcon />
            : <SearchIcon />}
        </span>

        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onFocus={() => { onFocus?.(); if (results.length > 0) setOpen(true); }}
          placeholder={isMobile ? 'Search the atlas…' : 'Search wineries, vineyards, AVAs…'}
          aria-label="Search wineries, vineyards, and AVAs"
          autoComplete="off"
          style={{
            flex: 1,
            minWidth: 0,
            border: 'none',
            outline: 'none',
            background: 'transparent',
            // iOS zooms the page when a focused field is under 16px
            fontSize: isMobile ? 16 : 'var(--type-mono-size)',
            color: TEXT_PRIMARY,
            fontFamily: 'var(--font-sans)',
            caretColor: interactive,
          }}
        />

        {query && (
          <button
            onMouseDown={(e) => {
              e.preventDefault();
              setQuery('');
              setResults([]);
              setOpen(false);
              setActiveIdx(-1);
              inputRef.current?.focus();
            }}
            aria-label="Clear search"
            className="tx-link"
            style={{
              background: 'none',
              border: 'none',
              color: TEXT_MUTED,
              cursor: 'pointer',
              fontSize: 'var(--type-body-size)',
              lineHeight: 1,
              padding: '2px 4px',
              flexShrink: 0,
            }}
          >
            ✕
          </button>
        )}

        {/* Filter button — opens FilterModal */}
        {onOpenFilters && (
          <button
            type="button"
            onMouseDown={(e) => { e.preventDefault(); onOpenFilters(); }}
            aria-label={activeFilterCount > 0 ? `Open filters (${activeFilterCount} active)` : 'Open filters'}
            title="Filter vineyards by elevation, slope, aspect, variety…"
            className={`tx-box tx-link${activeFilterCount > 0 ? ' is-active' : ''}`}
            style={{
              position: 'relative',
              background: activeFilterCount > 0 ? alpha(TOKENS.interactive, 0.16) : 'none',
              border: '1px solid transparent',
              borderRadius: 6,
              color: TEXT_MUTED,
              cursor: 'pointer',
              padding: '3px 6px',
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            <FilterIcon />
            {activeFilterCount > 0 && (
              <span style={{
                fontSize: 11,
                fontWeight: 700,
                background: interactive,
                color: TOKENS.ink,
                borderRadius: 8,
                padding: '0 5px',
                minWidth: 14,
                textAlign: 'center',
                lineHeight: '14px',
                fontVariantNumeric: 'tabular-nums',
              }}>
                {activeFilterCount}
              </span>
            )}
          </button>
        )}

        {/* Mobile close button */}
        {!inline && window.innerWidth < 640 && (
          <button
            onMouseDown={(e) => { e.preventDefault(); setExpanded(false); setQuery(''); setOpen(false); }}
            aria-label="Close search"
            className="tx-link"
            style={{
              background: 'none',
              border: 'none',
              color: TEXT_MUTED,
              cursor: 'pointer',
              fontSize: 'var(--type-ui-label-size)',
              lineHeight: 1,
              padding: '2px 4px',
              flexShrink: 0,
            }}
          >
            ✕
          </button>
        )}
      </div>

      {/* Dropdown */}
      {open && (
        <div style={{
          position: 'absolute',
          top: '100%',
          left: 0,
          right: 0,
          background: 'var(--solid-surface, var(--color-surface))',
          border: `1.5px solid ${interactive}`,
          borderTop: `1px solid ${border}`,
          borderRadius: '0 0 10px 10px',
          boxShadow: `0 8px 24px ${UI.dropdownShadow}`,
          overflowY: 'auto',
          maxHeight: 360,
          scrollbarWidth: 'thin',
          scrollbarColor: `${border} transparent`,
        }}>
          {results.length === 0 && !loading && (
            <div style={{
              padding: '14px 16px',
              fontSize: 'var(--type-mono-size)',
              color: TEXT_MUTED,
              textAlign: 'center',
            }}>
              No results for &ldquo;{query}&rdquo;
            </div>
          )}

          {/* AVAs section */}
          {avas.length > 0 && (
            <>
              <SectionHeader label="AVAs" />
              {renderSection(avas, 0)}
            </>
          )}

          {/* Wineries / Partners section */}
          {wineries.length > 0 && (
            <>
              <SectionHeader label="Wineries &amp; Partners" />
              {renderSection(wineries, avas.length)}
            </>
          )}

          {/* Vineyards section */}
          {vineyards.length > 0 && (
            <>
              <SectionHeader label="Vineyards" />
              {renderSection(vineyards, avas.length + wineries.length)}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function SectionHeader({ label }) {
  return (
    <div style={{
      ...TYPE.uiLabel,
      padding: '5px 14px 3px',
      fontSize: 'var(--type-ui-label-size)',
      color: TEXT_FAINT,
      borderTop: `1px solid ${border}`,
    }}
      dangerouslySetInnerHTML={{ __html: label }}
    />
  );
}

function SearchIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="11" cy="11" r="8" />
      <line x1="21" y1="21" x2="16.65" y2="16.65" />
    </svg>
  );
}

function FilterIcon() {
  // Funnel icon
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
    </svg>
  );
}

function SpinnerIcon() {
  return (
    <span style={{
      display: 'inline-block',
      width: 13,
      height: 13,
      border: `2px solid ${UI.spinnerBorder}`,
      borderTopColor: interactive,
      borderRadius: '50%',
      animation: 'sb-spin 0.7s linear infinite',
    }}>
      <style>{`@keyframes sb-spin { to { transform: rotate(360deg); } }`}</style>
    </span>
  );
}
