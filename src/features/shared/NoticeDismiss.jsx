/**
 * The one dismiss control every Workbench notice uses.
 *
 * A notice that cannot be closed is a notice that eventually covers the page it
 * is warning about, so Canvas, Chat and the Operations Console share this single
 * glyph button instead of each inventing its own. It stays a real `<button>` so
 * it is keyboard reachable and has an accessible name.
 */
export function NoticeDismiss({
  label,
  onDismiss = null,
  className = 'notice-dismiss',
}) {
  if (!onDismiss) return null;
  return (
    <button
      type="button"
      className={className}
      aria-label={label}
      title={label}
      onClick={onDismiss}
    >
      ×
    </button>
  );
}

export default NoticeDismiss;
