import { WORKBENCH_UI_TEXT } from '../workbench-shell/workbenchText.js';
import { getSimpleModeText } from './simpleModeText.js';

/**
 * Drawer toggle plus the always-visible way out of Simple Mode.
 *
 * The header's layout picker is desktop-only, so on a phone Simple Mode was a
 * dead end: the full workbench, Canvas and Minato were unreachable. These
 * entries render on every width. The conversation drawer stays too, framed or
 * not: the host page has no control that opens this workspace's session list,
 * so dropping it only hid the list. `hosted` is reported as an attribute.
 */
export function SimpleWorkspaceChrome({
  language,
  hosted = false,
  drawerOpen = false,
  onToggleDrawer = null,
  onOpenLayout = null,
}) {
  const text = getSimpleModeText(language);
  const ui = WORKBENCH_UI_TEXT[language] || WORKBENCH_UI_TEXT.en;
  const entries = onOpenLayout ? [
    { layout: 'telegram', label: text.openFullWorkbench, primary: true },
    { layout: 'canvas', label: ui.layoutCanvas },
    { layout: 'minato', label: ui.layoutMinato },
  ] : [];
  return (
    <div className="simple-workspace-chrome" data-simple-workspace-chrome="" data-simple-hosted={hosted ? 'true' : 'false'}>
      {/* A host page that frames us already offers navigation: never draw
          both its hamburger and the Simple Mode menu button. */}
      {onToggleDrawer && !hosted && (
        <button
          className="simple-sessions-toggle"
          type="button"
          aria-expanded={drawerOpen}
          aria-label={text.conversations}
          onClick={() => { onToggleDrawer?.(); }}
        >
          ☰
        </button>
      )}
      {entries.length ? (
        <nav className="simple-layout-entries" aria-label={text.openFullWorkbench} data-simple-layout-entries="">
          {entries.map((entry) => (
            <button
              key={entry.layout}
              type="button"
              className={`simple-layout-entry${entry.primary ? ' is-primary' : ''}`}
              data-simple-layout-entry={entry.layout}
              onClick={() => { onOpenLayout(entry.layout); }}
            >
              <span>{entry.label}</span>{entry.primary ? <span aria-hidden="true">›</span> : null}
            </button>
          ))}
        </nav>
      ) : null}
    </div>
  );
}
