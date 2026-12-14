// Local, font-independent glyphs. Button labels remain on the parent controls.
export default function ComposerIcon({ name }) {
  return (
    <svg
      className="mobile-composer-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {name === 'check' ? <path d="m4 12 5 5L20 6" /> : null}
      {name === 'clip' ? <path d="m21 11-9 9a6 6 0 0 1-8-9l8-8a4 4 0 0 1 6 6l-8 8a2 2 0 0 1-3-3l7-7" /> : null}
      {name === 'image' ? <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="9" r="1.5" /><path d="m3 17 5-5 4 4 4-5 5 5" /></> : null}
      {name === 'trash' ? <path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7" /> : null}
      {name === 'attach' ? <path d="M12 5v14M5 12h14" /> : null}
      {name === 'send' ? <path d="M12 19V5m-6 6 6-6 6 6" /> : null}
      {name === 'stop' ? <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" /> : null}
      {name === 'expand' ? <path d="M8 3H3v5M16 3h5v5M21 16v5h-5M3 16v5h5" /> : null}
      {name === 'collapse' ? <path d="M9 3v6H3M15 3v6h6M21 15h-6v6M3 15h6v6" /> : null}
      {name === 'clear' ? <path d="M6 6l12 12M18 6 6 18" /> : null}
      {name === 'microphone' ? <><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 10v2a7 7 0 0014 0v-2M12 19v3M8 22h8" /></> : null}
      {name === 'undo' ? <path d="M9 9H4V4M4 9a8 8 0 1 1 2 8" /> : null}
    </svg>
  );
}
