import {
  formatHygieneHint,
  partitionHygiene,
} from './canvasHygiene.js';
import { formatCanvasText } from './canvasText.js';
import CanvasSidePanel from './CanvasSidePanel.jsx';

export default function CanvasChecksPanel({
  hints,
  hygieneStrict,
  onClose,
  onToggleHygieneStrict,
  resize,
  text,
}) {
  const list = Array.isArray(hints) ? hints : [];
  const { blocking, soft } = partitionHygiene(list);
  const badge = list.length
    ? formatCanvasText(text.checksIssueCount, { count: list.length })
    : text.checksAllClearBadge;

  return (
    <CanvasSidePanel
      badge={badge}
      className="canvas-checks-panel"
      icon="checks"
      onClose={onClose}
      resize={resize}
      text={text}
      title={text.canvasChecks}
    >
      <section className="canvas-checks-summary">
        {list.length ? (
          <ul className="canvas-inspector-hygiene-list">
            {blocking.map((hint) => (
              <li key={`b-${hint.code}-${hint.nodeId || 'canvas'}`} className="is-blocking">
                {formatHygieneHint(text, hint)}
              </li>
            ))}
            {soft.map((hint) => (
              <li key={`s-${hint.code}-${hint.nodeId || 'canvas'}`} className="is-soft">
                {formatHygieneHint(text, hint)}
              </li>
            ))}
          </ul>
        ) : (
          <p className="canvas-checks-all-clear">
            {text.checksAllClear}
          </p>
        )}
      </section>
      <section className="canvas-checks-mode">
        <label className="canvas-hygiene-strict-toggle">
          <input
            type="checkbox"
            checked={Boolean(hygieneStrict)}
            onChange={(event) => onToggleHygieneStrict(event.target.checked)}
          />
          <span>
            <strong>{text.checksStrictLabel}</strong>
            <small>
              {hygieneStrict ? text.checksStrictHelp : text.checksSoftHelp}
            </small>
          </span>
        </label>
      </section>
    </CanvasSidePanel>
  );
}
