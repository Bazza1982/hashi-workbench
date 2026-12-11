import { formatHygieneHint, isHygieneBlockingHandoff, partitionHygiene } from './canvasHygiene.js';
import { formatCanvasText } from './canvasText.js';

export default function SendContextReview({
  agentTargets,
  deliveryState,
  dialogRef,
  hygieneStrict: liveHygieneStrict = false,
  onClose,
  onConfirm,
  onScopeChange,
  review,
  setReview,
  targetAgentOnline,
  text,
}) {
  if (!review) return null;
  const characterEstimate = review.instruction.length + review.items.reduce((total, item) => {
    if (item.mode === 'reference') return total + item.id.length + item.title.length + 80;
    if (item.mode === 'summary') return total + Math.min(item.text.length, 600) + item.title.length + 80;
    return total + item.text.length + item.title.length + 80;
  }, 160);
  const scope = review.scope === 'whole' ? 'whole' : 'selection';
  const hygiene = Array.isArray(review.hygiene) ? review.hygiene : [];
  // Prefer live toolbar/inspector strict flag so toggle while dialog is open stays consistent.
  const hygieneStrict = Boolean(liveHygieneStrict);
  const { blocking, soft } = partitionHygiene(hygiene);
  const hygieneBlocked = isHygieneBlockingHandoff(hygiene, { strict: hygieneStrict });

  return (
    <div className="canvas-dialog-backdrop" role="presentation">
      <section
        ref={dialogRef}
        className="canvas-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="canvas-context-title"
        tabIndex={-1}
      >
        <header>
          <strong id="canvas-context-title">{text.intentBriefReview || text.contextReview}</strong>
          <button type="button" data-ui-variant="quiet" onClick={onClose}>{text.close}</button>
        </header>
        <p className="canvas-context-boundary">{text.intentBriefIntro}</p>
        <label>
          <span>{text.intentScope}</span>
          <select
            value={scope}
            disabled={Boolean(deliveryState)}
            onChange={(event) => onScopeChange?.(event.target.value)}
          >
            <option value="whole">{text.intentScopeWhole}</option>
            <option value="selection">{text.intentScopeSelection}</option>
          </select>
        </label>
        <small className="canvas-payload-estimate">
          {formatCanvasText(text.intentScopeSummary, {
            scope: scope === 'whole' ? text.intentScopeWhole : text.intentScopeSelection,
            count: review.items.length,
          })}
        </small>
        <label>
          <span>{text.targetAgent}</span>
          <select
            value={review.targetAgentId}
            disabled={Boolean(deliveryState)}
            onChange={(event) => setReview((current) => ({
              ...current,
              targetAgentId: event.target.value,
            }))}
          >
            {agentTargets.map((agent) => (
              <option key={agent.id} value={agent.id} disabled={!agent.online}>
                {agent.label} — {agent.online ? text.online : text.offline}
              </option>
            ))}
          </select>
        </label>
        <div className="canvas-review-list">
          <strong>{text.selectedNodes}</strong>
          <ul>
            {review.items.map((item) => (
              <li key={item.id}>
                <span dir="auto">{item.title}</span>
                <small dir="auto">{item.text.slice(0, 180)}</small>
                <label>
                  <span>{text.sendMode}</span>
                  <select
                    value={item.mode}
                    disabled={Boolean(deliveryState) || item.type === 'artefact'}
                    onChange={(event) => setReview((current) => ({
                      ...current,
                      items: current.items.map((candidate) => (
                        candidate.id === item.id ? { ...candidate, mode: event.target.value } : candidate
                      )),
                    }))}
                  >
                    <option value="full">{text.modeFull}</option>
                    <option value="summary">{text.modeSummary}</option>
                    <option value="reference">{text.modeReference}</option>
                  </select>
                </label>
              </li>
            ))}
          </ul>
        </div>
        <p className="canvas-context-boundary">
          {scope === 'whole' ? text.wholeCanvasIncluded : text.unselectedExcluded}
        </p>
        {hygiene.length ? (
          <div
            className={`canvas-review-hygiene${hygieneBlocked ? ' is-blocking' : ''}`}
            role="status"
          >
            <strong>{text.hygieneHeading}</strong>
            <ul>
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
            <small>
              {hygieneBlocked ? text.hygieneStrictBlockedNote : text.hygieneSoftNote}
            </small>
          </div>
        ) : null}
        <label>
          <span>{text.instructionOptional}</span>
          <textarea
            value={review.instruction}
            disabled={Boolean(deliveryState)}
            maxLength={20000}
            placeholder={text.intentInstructionPlaceholder}
            onChange={(event) => setReview((current) => ({ ...current, instruction: event.target.value }))}
          />
          <small>{formatCanvasText(text.charCount, { count: review.instruction.length })}</small>
        </label>
        <small className="canvas-payload-estimate">
          {formatCanvasText(text.estimatedPayload, { count: characterEstimate })}
        </small>
        {deliveryState ? (
          <div className={`canvas-delivery-state ${deliveryState}`} role="status">
            {deliveryState === 'pending' ? text.deliveryPending
              : deliveryState === 'accepted' ? text.deliveryAccepted
                : deliveryState === 'unknown' ? text.deliveryUnknown
                  : deliveryState === 'agent-unavailable' ? text.agentUnavailable
                    : deliveryState === 'approval-blocked' ? text.approvalHandoffBlocked
                    : deliveryState === 'too-large' ? text.deliveryTooLarge
                      : deliveryState === 'hygiene-blocked' ? text.hygieneStrictBlockedNote
                        : text.deliveryFailed}
          </div>
        ) : null}
        <footer>
          <button type="button" onClick={onClose}>{text.cancel}</button>
          <button
            type="button"
            data-ui-variant="primary"
            disabled={
              Boolean(deliveryState)
              || !targetAgentOnline
              || !review.items.length
              || hygieneBlocked
            }
            onClick={onConfirm}
          >
            {text.confirmGiveToAgent}
          </button>
        </footer>
      </section>
    </div>
  );
}
