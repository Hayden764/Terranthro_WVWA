/**
 * The one icon set for every app: plain line icons that take the surrounding
 * text's colour and size. Use these instead of emoji or symbol characters
 * (▶, ✕, ⚠ …), which phones redraw as coloured emoji.
 *
 *   <Icon name="play" />                 decorative, hidden from screen readers
 *   <Icon name="check" label="Saved" />  carries meaning on its own
 */
const FILLED = { fill: 'currentColor', stroke: 'none' };

const SHAPES = {
  // Controls
  play: <path d="M7 4.5v15a.8.8 0 0 0 1.2.7l12-7.5a.8.8 0 0 0 0-1.4l-12-7.5A.8.8 0 0 0 7 4.5z" {...FILLED} />,
  pause: <><rect x="6" y="4.5" width="4" height="15" rx="1" {...FILLED} /><rect x="14" y="4.5" width="4" height="15" rx="1" {...FILLED} /></>,
  square: <rect x="5" y="5" width="14" height="14" rx="2" {...FILLED} />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  check: <path d="M4.5 12.5l5 5 10-11" />,
  'chevron-left': <path d="M15 5l-7 7 7 7" />,
  'chevron-right': <path d="M9 5l7 7-7 7" />,
  'chevron-up': <path d="M5 15l7-7 7 7" />,
  'chevron-down': <path d="M5 9l7 7 7-7" />,
  external: <path d="M7 17L17 7M9 7h8v8" />,
  search: <><circle cx="11" cy="11" r="7" /><path d="M20.5 20.5L16 16" /></>,
  focus: <><circle cx="12" cy="12" r="6" /><path d="M12 2.5V8M12 16v5.5M2.5 12H8M16 12h5.5" /></>,
  rotate: <><path d="M20 5v5h-5" /><path d="M19.5 10A8 8 0 1 0 20 13.5" /></>,
  reset: <><path d="M4 5v5h5" /><path d="M4.5 10A8 8 0 1 1 4 13.5" /></>,
  undo: <path d="M8 5L4 9l4 4M4 9h10a5.5 5.5 0 0 1 0 11h-3" />,
  trash: <path d="M4 7h16M9 7V4.5h6V7M6 7l1 13h10l1-13M10 11v5.5M14 11v5.5" />,
  pencil: <path d="M4 20l1-4.5L16.5 4l3.5 3.5L8.5 19 4 20zM14 6.5l3.5 3.5" />,
  scissors: <><circle cx="6" cy="6.5" r="2.7" /><circle cx="6" cy="17.5" r="2.7" /><path d="M8.3 8L20 18.5M8.3 16L20 5.5" /></>,
  split: <path d="M12 21v-7L5 7M12 14l7-7M5 12V7h5M14 7h5v5" />,
  copy: <><rect x="8.5" y="8.5" width="12" height="12" rx="2" /><path d="M15.5 8.5v-3a2 2 0 0 0-2-2h-8a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h3" /></>,
  upload: <path d="M12 16V4M7 9l5-5 5 5M4 16v4h16v-4" />,
  download: <path d="M12 4v12M7 11l5 5 5-5M4 16v4h16v-4" />,
  // Status
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5.5M12 7.6v.1" /></>,
  warning: <path d="M12 4L2.8 20h18.4L12 4zM12 10v4.5M12 17.2v.1" />,
  hourglass: <path d="M6 3h12M6 21h12M7.5 3v3.5L12 12l4.5-5.5V3M7.5 21v-3.5L12 12l4.5 5.5V21" />,
  bolt: <path d="M13 3L5 13.5h6L10 21l8-10.5h-6L13 3z" />,
  flag: <path d="M5.5 21V4M5.5 4.5h12l-2.5 4 2.5 4h-12" />,
  progress: <><circle cx="12" cy="12" r="8.5" /><path d="M12 3.5a8.5 8.5 0 0 0 0 17z" {...FILLED} /></>,
  circle: <circle cx="12" cy="12" r="7.5" />,
  'circle-dot': <><circle cx="12" cy="12" r="7.5" /><circle cx="12" cy="12" r="3" {...FILLED} /></>,
  document: <path d="M6 3h8l4 4v14H6V3zM9 11h6M9 15h6" />,
  chart: <path d="M4 20h16M7 16v-4M12 16V6M17 16V9" />,
  bulb: <path d="M9 17.5c0-2-3-3.5-3-7.5a6 6 0 0 1 12 0c0 4-3 5.5-3 7.5H9zM10 21h4" />,
  // Places
  phone: <path d="M5 3.5h3.5l1.7 4.5-2.2 1.6a12.5 12.5 0 0 0 6.4 6.4l1.6-2.2 4.5 1.7V19a1.8 1.8 0 0 1-2 1.8A17 17 0 0 1 3.2 5.5 1.8 1.8 0 0 1 5 3.5z" />,
  location: <path d="M20.5 3.5L3.5 10.5l7.5 2.5 2.5 7.5 7-17z" />,
  pin: <><path d="M12 21.5S5 15 5 9.8a7 7 0 0 1 14 0C19 15 12 21.5 12 21.5z" /><circle cx="12" cy="9.8" r="2.4" /></>,
  map: <path d="M3 6.5l6-3 6 3 6-3v14l-6 3-6-3-6 3v-14zM9 3.5v14M15 6.5v14" />,
  diamond: <path d="M12 3.5l8 8.5-8 8.5L4 12l8-8.5z" />,
  hexagon: <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z" />,
  'dashed-square': <rect x="4" y="4" width="16" height="16" rx="1.5" strokeDasharray="3.2 3.2" />,
  grapes: <><circle cx="8" cy="10.5" r="2.3" /><circle cx="13" cy="10.5" r="2.3" /><circle cx="10.5" cy="15" r="2.3" /><circle cx="15.5" cy="15" r="2.3" /><circle cx="13" cy="19.5" r="2.3" /><path d="M10.5 8c0-3 2-5 5.5-5 0 2.8-2 4.5-5.5 5z" /></>,
  wine: <path d="M8 21.5h8M12 14.5v7M6.5 2.5h11l-1 6.5a4.6 4.6 0 0 1-9 0l-1-6.5zM6.9 7h10.2" />,
  bed: <path d="M3 19v-13M3 16h18v3M21 16v-2.5a3 3 0 0 0-3-3h-7V16M7 12.5v.1" />,
  utensils: <path d="M7 21.5V11M4 3v5a3 3 0 0 0 6 0V3M7 3v5M17 21.5v-7M17 14.5h-3V8c0-3 1.5-5 3-5v11.5z" />,
  // Data layers
  mountain: <path d="M2.5 19.5L9 7l4 7.5 2.5-4 6 9h-19z" />,
  slope: <path d="M3.5 19.5h17V6l-17 13.5zM16 19.5V16" />,
  compass: <><circle cx="12" cy="12" r="9" /><path d="M15.8 8.2l-2.2 5.4-5.4 2.2 2.2-5.4 5.4-2.2z" /></>,
  thermometer: <path d="M9.5 14V5a2.5 2.5 0 0 1 5 0v9a4.5 4.5 0 1 1-5 0zM12 9v8" />,
  trend: <path d="M3 17l6-6 4 4 8-8M15 7h6v6" />,
  drop: <path d="M12 3s6.5 7 6.5 11.5a6.5 6.5 0 0 1-13 0C5.5 10 12 3 12 3z" />,
  umbrella: <path d="M12 3v2M3 13a9 8 0 0 1 18 0H3zM12 13v5.5a2 2 0 0 0 4 0" />,
  rain: <path d="M7 15.5a4.2 4.2 0 0 1 .3-8.4 5.3 5.3 0 0 1 10 1.6 3.5 3.5 0 0 1-.3 6.8M9 14.5l-1 3.5M13 14.5l-1.5 6M16.5 17l-1 3" />,
  layers: <path d="M12 3l9 5-9 5-9-5 9-5zM3 12.5l9 5 9-5M3 17l9 5 9-5" />,
  rock: <path d="M3 18.5l2-7L10.5 6l6 1.5 4.5 7-1.5 4H3zM10.5 6l1.5 6-7-.5M12 12l3.5 6.5M12 12l4.5-4.5" />,
};

export default function Icon({ name, size = '1em', label, style }) {
  const shape = SHAPES[name];
  if (!shape) return null;
  return (
    <svg
      width={size} height={size} viewBox="0 0 24 24"
      fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
      // block-level svg (Tailwind's reset) would push following text to a new line
      style={{ display: 'inline-block', verticalAlign: '-0.125em', flexShrink: 0, ...style }}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    >
      {shape}
    </svg>
  );
}
