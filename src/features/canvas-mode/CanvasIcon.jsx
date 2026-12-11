import { memo } from 'react';

const ICONS = Object.freeze({
  hal: (<><path d="M13 2 5 13h7l-1 9 8-12h-7z" /></>),
  approval: (
    <>
      <path d="M12 3 20 6v5c0 5-3.2 8.2-8 10-4.8-1.8-8-5-8-10V6z" />
      <path d="m8.5 12 2.2 2.2 4.8-5" />
    </>
  ),
  agent: (
    <>
      <circle cx="12" cy="8" r="3" />
      <path d="M5.5 19c.8-3.4 3-5 6.5-5s5.7 1.6 6.5 5" />
      <path d="M8 4.5 6.5 3M16 4.5 17.5 3" />
    </>
  ),
  audio: (
    <>
      <path d="M5 10v4M9 7v10M13 4v16M17 7v10M21 10v4" />
    </>
  ),
  artefact: (
    <>
      <path d="M7 3h7l4 4v14H7z" />
      <path d="M14 3v5h4M10 12h5M10 16h5" />
    </>
  ),
  branch: (
    <>
      <circle cx="6" cy="5" r="2" />
      <circle cx="18" cy="7" r="2" />
      <circle cx="6" cy="19" r="2" />
      <path d="M6 7v10M8 11h4a6 6 0 0 0 6-2" />
    </>
  ),
  close: <path d="m6 6 12 12M18 6 6 18" />,
  checks: (
    <>
      <path d="m4 6 1.5 1.5L8 5M11 6h9" />
      <path d="m4 12 1.5 1.5L8 11M11 12h9" />
      <path d="m4 18 1.5 1.5L8 17M11 18h9" />
    </>
  ),
  copy: (
    <>
      <rect x="8" y="8" width="11" height="11" rx="2" />
      <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
    </>
  ),
  fit: (
    <>
      <path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5" />
      <rect x="8" y="8" width="8" height="8" rx="1" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="8.5" cy="9" r="1.5" />
      <path d="m4 17 5-5 3 3 2-2 6 6" />
    </>
  ),
  group: (
    <>
      <rect x="3" y="4" width="8" height="7" rx="1" />
      <rect x="13" y="4" width="8" height="7" rx="1" />
      <rect x="3" y="13" width="18" height="7" rx="1" />
    </>
  ),
  hand: (
    <>
      <path d="M7 12V7.5a1.5 1.5 0 0 1 3 0V11" />
      <path d="M10 10V5.5a1.5 1.5 0 0 1 3 0V10" />
      <path d="M13 10V6.5a1.5 1.5 0 0 1 3 0V11" />
      <path d="M16 10a1.5 1.5 0 0 1 3 0v4c0 4-2.5 7-6.5 7H11c-2.2 0-3.5-1.1-4.6-2.8L3.5 14a1.5 1.5 0 0 1 2.4-1.8L7 13.4" />
    </>
  ),
  list: (
    <>
      <path d="M9 6h11M9 12h11M9 18h11" />
      <circle cx="4.5" cy="6" r=".75" fill="currentColor" stroke="none" />
      <circle cx="4.5" cy="12" r=".75" fill="currentColor" stroke="none" />
      <circle cx="4.5" cy="18" r=".75" fill="currentColor" stroke="none" />
    </>
  ),
  menu: (
    <>
      <circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none" />
    </>
  ),
  export: (
    <>
      <path d="M12 3v12" />
      <path d="m8 11 4 4 4-4" />
      <path d="M5 19h14" />
    </>
  ),
  import: (
    <>
      <path d="M12 15V3" />
      <path d="m8 7 4-4 4 4" />
      <path d="M5 19h14" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </>
  ),
  enterprise: (
    <>
      <path d="M4 20V6l6-2v16" />
      <path d="M10 20V4l10 3v13" />
      <path d="M7 10h1M7 13h1M14 10h2M14 13h2M14 16h2" />
    </>
  ),
  empty: <rect x="5" y="5" width="14" height="14" rx="2" />,
  tidy: (
    <>
      <path d="M4 7h16M4 12h10M4 17h13" />
      <path d="m16 10 3 2-3 2" />
    </>
  ),
  newCanvas: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M12 8v8M8 12h8" />
    </>
  ),
  chevronDown: <path d="m6 9 6 6 6-6" />,
  clear: (
    <>
      <rect x="4" y="5" width="16" height="14" rx="2" />
      <path d="M8 5V4h8v1M9 10v5M12 10v5M15 10v5" />
    </>
  ),
  message: (
    <>
      <path d="M4 5h16v11H9l-5 4z" />
      <path d="M8 9h8M8 12h5" />
    </>
  ),
  nexcel: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 9h18M9 9v11M15 9v11M3 14h18" />
    </>
  ),
  note: (
    <>
      <path d="M5 3h14v14l-4 4H5z" />
      <path d="M15 21v-4h4M8 8h8M8 12h6" />
    </>
  ),
  open: (
    <>
      <path d="M14 4h6v6M20 4l-9 9" />
      <path d="M18 13v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h6" />
    </>
  ),
  redo: <path d="m15 5 5 5-5 5M20 10H9a5 5 0 0 0-5 5v2" />,
  reload: (
    <>
      <path d="M20 7v5h-5" />
      <path d="M18.5 16A8 8 0 1 1 20 12" />
    </>
  ),
  rename: (
    <>
      <path d="m4 16-.8 4.8L8 20l10.8-10.8-4-4z" />
      <path d="m13.5 6.5 4 4M3 21h18" />
    </>
  ),
  result: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12 2.5 2.5L16.5 9" />
    </>
  ),
  send: (
    <>
      <path d="m3 4 18 8-18 8 3-8z" />
      <path d="M6 12h8" />
    </>
  ),
  select: (
    <>
      <path d="m5 3 13 9-6 1.5L9 20z" />
      <path d="m13 14 4 6" />
    </>
  ),
  task: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="m8 12 2.5 2.5L16 9" />
    </>
  ),
  transcript: (
    <>
      <path d="M5 3h14v18H5zM9 8h6M9 12h6M9 16h4" />
      <path d="M2.5 8v8M21.5 8v8" />
    </>
  ),
  translation: (
    <>
      <path d="M4 5h9M8.5 3v2M6 5c.4 3 2.2 5.7 5.5 7.5M11 5c-.5 3-2.4 5.7-6 8" />
      <path d="m13 21 4-10 4 10M14.5 17h5" />
    </>
  ),
  trash: (
    <>
      <path d="M4 7h16M9 7V4h6v3M7 7l1 14h8l1-14M10 11v6M14 11v6" />
    </>
  ),
  undo: <path d="m9 5-5 5 5 5M4 10h11a5 5 0 0 1 5 5v2" />,
  video: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m10 9 5 3-5 3z" />
    </>
  ),
  view: (
    <>
      <path d="M4 6h10M18 6h2M4 12h2M10 12h10M4 18h7M15 18h5" />
      <circle cx="16" cy="6" r="2" />
      <circle cx="8" cy="12" r="2" />
      <circle cx="13" cy="18" r="2" />
    </>
  ),
  wordo: (
    <>
      <path d="M5 3h14v18H5zM9 8h6M9 12h6M9 16h4" />
      <path d="M8 3v18" />
    </>
  ),
});

export function canvasNodeIconName(type, data = {}) {
  if (type !== 'artefact') return ICONS[type] ? type : 'artefact';
  if (data.artefact_type === 'kasumi.wordo') return 'wordo';
  if (data.artefact_type === 'kasumi.nexcel') return 'nexcel';
  if (['image', 'video', 'audio', 'transcript', 'translation'].includes(data.preview?.kind)) {
    return data.preview.kind;
  }
  if (data.preview?.kind === 'notes') return 'note';
  if (data.preview?.kind === 'document') return 'wordo';
  if (data.preview?.kind === 'spreadsheet') return 'nexcel';
  return 'artefact';
}

function CanvasIconComponent({ className = '', name, title }) {
  const icon = ICONS[name] || ICONS.artefact;
  return (
    <svg
      className={`canvas-icon${className ? ` ${className}` : ''}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.75"
      aria-hidden={title ? undefined : 'true'}
      role={title ? 'img' : undefined}
      focusable="false"
    >
      {title ? <title>{title}</title> : null}
      {icon}
    </svg>
  );
}

const CanvasIcon = memo(CanvasIconComponent);
export default CanvasIcon;
