import { formatCanvasText } from './canvasText.js';

function DiffSummary({ diff, text }) {
  if (!diff) return null;
  return (
    <ul className="canvas-polish-diff">
      <li>{formatCanvasText(text.polishDiffNodes, {
        before: diff.nodes_before,
        after: diff.nodes_after,
        added: diff.nodes_added,
        removed: diff.nodes_removed,
        updated: diff.nodes_updated,
      })}</li>
      <li>{formatCanvasText(text.polishDiffEdges, {
        before: diff.edges_before,
        after: diff.edges_after,
        added: diff.edges_added,
        removed: diff.edges_removed,
        updated: diff.edges_updated,
      })}</li>
      {diff.title_changed ? (
        <li>{formatCanvasText(text.polishDiffTitle, { title: diff.title_after })}</li>
      ) : null}
    </ul>
  );
}

export default function CanvasPolishDialog({
  agentTargets,
  dialogRef,
  onClose,
  onScopeChange,
  polish,
  setPolish,
  targetAgentOnline,
  text,
}) {
  if (!polish) return null;
  const scope = polish.scope === 'selection' ? 'selection' : 'whole';
  const busy = Boolean(polish.busy);
  const step = polish.step || 'request';

  return (
    <div className="canvas-dialog-backdrop" role="presentation">
      <section
        ref={dialogRef}
        className="canvas-dialog canvas-polish-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="canvas-polish-title"
        tabIndex={-1}
      >
        <header>
          <strong id="canvas-polish-title">{text.polishTitle}</strong>
          <button type="button" data-ui-variant="quiet" onClick={onClose} disabled={busy}>
            {text.close}
          </button>
        </header>

        <p className="canvas-context-boundary">{text.polishIntro}</p>

        <div className="canvas-polish-steps" role="tablist" aria-label={text.polishTitle}>
          <button
            type="button"
            role="tab"
            aria-selected={step === 'request'}
            data-ui-variant={step === 'request' ? 'primary' : 'quiet'}
            disabled={busy}
            onClick={() => setPolish((current) => ({ ...current, step: 'request', error: null }))}
          >
            {text.polishStepRequest}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={step === 'proposal'}
            data-ui-variant={step === 'proposal' ? 'primary' : 'quiet'}
            disabled={busy}
            onClick={() => setPolish((current) => ({ ...current, step: 'proposal', error: null }))}
          >
            {text.polishStepProposal}
          </button>
        </div>

        {step === 'request' ? (
          <>
            <label>
              <span>{text.intentScope}</span>
              <select
                value={scope}
                disabled={busy}
                onChange={(event) => onScopeChange?.(event.target.value)}
              >
                <option value="whole">{text.intentScopeWhole}</option>
                <option value="selection">{text.intentScopeSelection}</option>
              </select>
            </label>
            <small className="canvas-payload-estimate">
              {formatCanvasText(text.intentScopeSummary, {
                scope: scope === 'whole' ? text.intentScopeWhole : text.intentScopeSelection,
                count: polish.items?.length || 0,
              })}
            </small>
            <label>
              <span>{text.targetAgent}</span>
              <select
                value={polish.targetAgentId || ''}
                disabled={busy}
                onChange={(event) => setPolish((current) => ({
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
            <label>
              <span>{text.polishOperatorNote}</span>
              <textarea
                value={polish.operatorNote || ''}
                disabled={busy}
                maxLength={4000}
                placeholder={text.polishOperatorNotePlaceholder}
                onChange={(event) => setPolish((current) => ({
                  ...current,
                  operatorNote: event.target.value,
                }))}
              />
            </label>
            {polish.requestStatus === 'sent' ? (
              <div className="canvas-delivery-state accepted" role="status">{text.polishRequestSent}</div>
            ) : null}
            {polish.requestStatus === 'failed' ? (
              <div className="canvas-delivery-state failed" role="alert">
                {polish.error || text.polishRequestFailed}
              </div>
            ) : null}
            <footer>
              <button type="button" onClick={onClose} disabled={busy}>{text.cancel}</button>
              <button
                type="button"
                data-ui-variant="primary"
                disabled={busy || !targetAgentOnline || !(polish.items?.length)}
                onClick={() => polish.onSendRequest?.()}
              >
                {busy && polish.busyAction === 'send' ? text.polishSending : text.polishSendRequest}
              </button>
            </footer>
          </>
        ) : (
          <>
            <label>
              <span>{text.polishPasteLabel}</span>
              <textarea
                value={polish.proposalText || ''}
                disabled={busy}
                maxLength={200_000}
                placeholder={text.polishPastePlaceholder}
                onChange={(event) => setPolish((current) => ({
                  ...current,
                  proposalText: event.target.value,
                  preview: null,
                  proposal: null,
                  error: null,
                }))}
              />
            </label>
            {polish.proposal?.summary ? (
              <p className="canvas-polish-summary" dir="auto">
                <strong>{text.polishSummary}</strong>
                {' '}
                {polish.proposal.summary}
              </p>
            ) : null}
            {polish.kind === 'commands' && polish.preview?.diff ? (
              <>
                <strong>{text.polishPreviewHeading}</strong>
                <DiffSummary diff={polish.preview.diff} text={text} />
                <div className="canvas-review-list">
                  <strong>{text.polishCommandsHeading}</strong>
                  <ul>
                    {(polish.proposal?.commands || []).map((command, index) => (
                      <li key={`${command.type}-${index}`}>
                        <span>{index + 1}. {command.type}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </>
            ) : null}
            {polish.kind === 'natural_language' && polish.proposal?.natural_language ? (
              <div className="canvas-review-hygiene" role="status">
                <strong>{text.polishNaturalHeading}</strong>
                <p dir="auto">{polish.proposal.natural_language.slice(0, 1200)}</p>
                <small>{text.polishNaturalHint}</small>
              </div>
            ) : null}
            {polish.error ? (
              <div className="canvas-delivery-state failed" role="alert">{polish.error}</div>
            ) : null}
            {polish.applyStatus === 'applied' ? (
              <div className="canvas-delivery-state accepted" role="status">{text.polishApplied}</div>
            ) : null}
            {polish.applyStatus === 'pinned' ? (
              <div className="canvas-delivery-state accepted" role="status">{text.polishAdvicePinned}</div>
            ) : null}
            <footer>
              <button type="button" onClick={onClose} disabled={busy}>{text.cancel}</button>
              <button
                type="button"
                data-ui-variant="quiet"
                disabled={busy || !String(polish.proposalText || '').trim()}
                onClick={() => polish.onParseProposal?.()}
              >
                {busy && polish.busyAction === 'parse' ? text.polishParsing : text.polishParse}
              </button>
              {polish.kind === 'commands' ? (
                <button
                  type="button"
                  data-ui-variant="primary"
                  disabled={busy || !polish.preview?.ok}
                  onClick={() => polish.onApplyProposal?.()}
                >
                  {busy && polish.busyAction === 'apply' ? text.polishApplying : text.polishApply}
                </button>
              ) : null}
              {polish.kind === 'natural_language' ? (
                <button
                  type="button"
                  data-ui-variant="primary"
                  disabled={busy}
                  onClick={() => polish.onPinAdvice?.()}
                >
                  {busy && polish.busyAction === 'pin' ? text.polishPinning : text.polishPinAdvice}
                </button>
              ) : null}
            </footer>
          </>
        )}
      </section>
    </div>
  );
}
