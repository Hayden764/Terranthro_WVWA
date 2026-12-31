import { border, ink, interactive, muted } from '../styles/tokens.js';

const CREDITS = [
  {
    what: 'Base map and imagery',
    who: [
      { label: '© MapTiler', href: 'https://www.maptiler.com/copyright/' },
      { label: '© OpenStreetMap contributors', href: 'https://www.openstreetmap.org/copyright' },
    ],
  },
  { what: 'Map software', who: [{ label: 'MapLibre', href: 'https://maplibre.org/' }] },
  { what: 'Elevation, slope and aspect', who: [{ label: 'DOGAMI lidar' }] },
  { what: '3D terrain', who: [{ label: 'USGS, via Mapzen Terrain Tiles' }] },
  { what: 'Climate', who: [{ label: 'PRISM Climate Group, Oregon State University' }] },
  { what: 'Soils', who: [{ label: 'USDA NRCS SSURGO' }] },
  { what: 'Bedrock', who: [{ label: 'DOGAMI OGDC-8' }] },
  { what: 'AVA boundaries', who: [{ label: 'TTB (Tax & Trade Bureau)' }] },
];

/**
 * Map and data credits for the explorers' About section. The maps run without
 * MapLibre's own "i" credit button, so this is the only place these appear:
 * a new map source needs its credit added here.
 */
export default function MapCredits() {
  return (
    <div style={{ marginTop: 14, paddingTop: 12, borderTop: `1px solid ${border}` }}>
      <div style={{ fontSize: 'var(--type-mono-size)', fontWeight: 650, color: ink, marginBottom: 4 }}>Map and data credits</div>
      <dl style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 'var(--type-ui-label-size)', lineHeight: 1.5 }}>
        {CREDITS.map(({ what, who }) => (
          <div key={what}>
            <dt style={{ color: muted }}>{what}</dt>
            <dd style={{ margin: 0, color: ink }}>
              {who.map(({ label, href }, i) => (
                <span key={label}>
                  {i > 0 && ' · '}
                  {href ? <a href={href} target="_blank" rel="noopener noreferrer" style={{ color: interactive }}>{label}</a> : label}
                </span>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
