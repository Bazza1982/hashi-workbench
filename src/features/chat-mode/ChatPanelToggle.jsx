/**
 * Collapse / expand control for one Chat Mode side panel.
 *
 * The control belongs to the panel it controls instead of the global header: an
 * expanded panel carries it in its own header corner, and a collapsed panel
 * leaves a slim rail in its grid lane, so the way back sits exactly where the
 * panel was. `collapsed` only changes the glyph, the accessible name and the
 * rail styling; the caller owns the state and the label.
 */
export default function ChatPanelToggle({ side, collapsed = false, label, controls, onToggle }) {
  const glyph = side === 'left' ? (collapsed ? '›' : '‹') : (collapsed ? '‹' : '›');
  return (
    <button
      type="button"
      className={`chat-panel-toggle is-${side} ${collapsed ? 'is-rail' : 'is-inline'}`}
      data-ui-variant="quiet"
      data-panel-toggle={side}
      data-panel-toggle-state={collapsed ? 'collapsed' : 'expanded'}
      aria-controls={controls}
      aria-expanded={!collapsed}
      aria-label={label}
      title={label}
      onClick={() => onToggle?.(side)}
    >
      <span className="chat-panel-toggle-glyph" aria-hidden="true">{glyph}</span>
    </button>
  );
}