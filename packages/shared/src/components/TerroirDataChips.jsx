import { TOKENS } from '../styles/tokens';
import Icon from './Icon.jsx';

const TONE = {
  blue: {
    color: TOKENS.electricBlue,
    glow: TOKENS.glowBlue,
  },
  green: {
    color: TOKENS.vividGreen,
    glow: TOKENS.glowGreen,
  },
  amber: {
    color: TOKENS.amber,
    glow: TOKENS.glowAmber,
  },
  parchment: {
    color: TOKENS.ink,
    glow: 'none',
  },
};

// Each chip: { label, value, subValue?, tone, glow, visual?, aside?, onClick?, title?, active? }
//   visual  — a small drawing under the value (e.g. a slope range bar)
//   aside   — a small drawing to the right of the text (e.g. an aspect compass)
//   onClick — makes the whole chip a button (pointer, keyboard, › after the label)
//   active  — a toggle chip that is on: blue border, "On map" after the label
export default function TerroirDataChips({ chips = [], variant = 'light', columns = null }) {
  if (!chips.length) return null;

  const glass = variant === 'glass';

  return (
    <div style={{
      display: 'grid',
      // minmax(0, …): a long value (e.g. "All directions" beside the compass)
      // must not widen its column and push the other column out of the panel.
      gridTemplateColumns: columns ? `repeat(${columns}, minmax(0, 1fr))` : 'repeat(auto-fit, minmax(128px, 1fr))',
      gap: 8,
    }}>
      {chips.map((chip) => {
        const tone = TONE[chip.tone] || TONE.parchment;
        return (
          <div
            key={chip.label}
            {...(chip.onClick ? {
              role: 'button',
              tabIndex: 0,
              ...(chip.active != null ? { 'aria-pressed': !!chip.active } : null),
              title: chip.title,
              className: 'tx-box tx-link',
              onClick: chip.onClick,
              // A mouse click shouldn't focus the chip: focusing one that sits
              // partly outside a sliding panel scrolls the whole panel sideways.
              // Keyboard focus (Tab) is unaffected.
              onMouseDown: (e) => e.preventDefault(),
              onKeyDown: (e) => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); chip.onClick(e); }
              },
            } : null)}
            style={{
              ...(chip.onClick ? { cursor: 'pointer' } : null),
              // Per terranthro-design-system.html `.chip`.
              // Glass variant sits on a dark dock surface; light variant sits
              // on a parchment panel and matches the vineyard popup look
              // (parchment fill + dark ghost border).
              background: glass ? 'var(--color-surface-raised)' : 'var(--color-parchment)',
              border: chip.active
                ? '1px solid var(--color-interactive)'
                : glass
                  ? '0.5px solid rgba(255, 255, 255, 0.07)'
                  : '1px solid var(--color-ghost)',
              ...(chip.active ? { boxShadow: '0 0 0 1px var(--color-interactive)' } : null),
              borderRadius: 6,
              padding: '8px 12px',
              minWidth: 0,
              // The side visual drops below the text when both don't fit on one
              // row (a long value like "All directions", or a narrow panel).
              ...(chip.aside ? { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 } : null),
            }}
          >
            <div style={chip.aside ? { flex: '1 1 auto', minWidth: 0 } : undefined}>
            <div style={{
              // `.chip-label`: 9px / 0.14em / uppercase / ghost
              fontFamily: 'var(--font-sans)',
              fontSize: 9,
              fontWeight: 500,
              letterSpacing: '0.14em',
              textTransform: 'uppercase',
              color: glass ? 'rgba(255, 255, 255, 0.72)' : TOKENS.ink,
              marginBottom: 3,
            }}>
              {chip.label}
              {chip.active
                ? <span style={{ color: 'var(--color-interactive)' }}> · On map</span>
                : chip.onClick ? <> <Icon name="chevron-right" /></> : ''}
            </div>
            <div style={{
              // `.chip-value`: Cormorant Garamond 18px / 500 (non-italic)
              fontFamily: 'var(--font-display)',
              fontSize: 18,
              fontWeight: 500,
              fontStyle: 'normal',
              lineHeight: 1.15,
              // On parchment the accent glow text-shadow muddies the value;
              // glow is only meaningful against the dark glass surface.
              color: glass ? tone.color : TOKENS.ink,
              textShadow: glass && chip.glow ? tone.glow : 'none',
              // Beside a side visual (the aspect compass) there's little room:
              // wrap onto a second line rather than cut the value off.
              // Breaks only between words, so "All directions" takes two lines
              // and "SE–W" stays whole.
              ...(chip.aside
                ? { whiteSpace: 'normal', overflow: 'hidden' }
                : { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }),
            }}>
              {chip.value || '—'}
            </div>
            {chip.visual}
            {chip.subValue && (
              <div style={{
                fontFamily: 'var(--font-sans)',
                fontSize: 9,
                fontWeight: 400,
                letterSpacing: '0.04em',
                color: glass ? 'rgba(255, 255, 255, 0.5)' : TOKENS.muted,
                marginTop: 4,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}>
                {chip.subValue}
              </div>
            )}
            </div>
            {chip.aside}
          </div>
        );
      })}
    </div>
  );
}