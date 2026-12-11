import { useState } from 'react';

const ACTIVE_STATES = new Set(['awaiting_confirmation', 'confirming']);

function formatDelay(seconds, locale, ui) {
  if (!Number.isFinite(seconds)) return null;
  const safeSeconds = Math.max(0, seconds);
  const amount = new Intl.NumberFormat(locale || 'en').format(
    safeSeconds >= 60 ? Math.round(safeSeconds / 60) : Math.round(safeSeconds),
  );
  return (safeSeconds >= 60 ? ui.messageConfirmationMinutes : ui.messageConfirmationSeconds)
    .replace('{count}', amount);
}

function localTime(value, locale) {
  const parsed = Date.parse(value || '');
  return Number.isFinite(parsed) ? new Intl.DateTimeFormat(locale || 'en', {
    dateStyle:'medium', timeStyle:'medium',
  }).format(parsed) : '—';
}

export function isActiveIngressConfirmation(item) {
  return Boolean(item && ACTIVE_STATES.has(item.state));
}

export function IngressConfirmationPendingCount({ count, onReveal, ui }) {
  if (!count) return null;
  const label = (ui.messageConfirmationPendingCount || '{count} delayed messages need attention')
    .replace('{count}', String(count));
  return <button type="button" className="ingress-confirmation-pending-count"
    data-ui-variant="quiet" onClick={onReveal} aria-label={label}>⏱ {label}</button>;
}

export function IngressConfirmationNotice({ item, onDecision, onHide, ui, locale }) {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');
  if (!item || item.state === 'confirmed') return null;

  const awaiting = item.state === 'awaiting_confirmation';
  const active = isActiveIngressConfirmation(item);
  const action = item.isReply ? ui.messageConfirmationShow : ui.messageConfirmationExecute;
  const delay = formatDelay(item.delaySeconds, locale, ui);
  const reason = ui[`messageConfirmationReason_${item.reason}`] || ui.messageConfirmationReasonUnknown;
  const status = ui[`messageConfirmationState_${item.state}`] || item.state;
  const result = ui[`messageConfirmationResult_${item.state}`] || status;
  const summary = active
    ? ui.messageConfirmationPrompt.replace('{delay}', delay || ui.messageConfirmationUnknownDelay)
    : result;

  const decide = async (decision) => {
    if (!onDecision || busy || !awaiting) return;
    setBusy(decision);
    setError('');
    try { await onDecision(item, decision); }
    catch { setError(ui.messageConfirmationRetry); }
    finally { setBusy(null); }
  };

  return <aside className={`ingress-confirmation-card state-${item.state}`}
    data-ingress-confirmation={item.id} role="status" aria-live="polite">
    <div className="ingress-confirmation-heading">{status}</div>
    <p className="ingress-confirmation-summary">{summary}</p>
    <details className="ingress-confirmation-details">
      <summary>{ui.messageConfirmationDetails}</summary>
      {item.preview ? <blockquote>{item.preview}</blockquote> : null}
      {item.attachmentNames?.length ? <p>{ui.messageConfirmationAttachments.replace(
        '{files}', item.attachmentNames.join(', '))}</p> : null}
      <dl>
        <div><dt>{ui.messageConfirmationReason}</dt><dd>{reason}</dd></div>
        <div><dt>{ui.messageConfirmationSentAt}</dt><dd>{localTime(item.originatedAt, locale)}</dd></div>
        <div><dt>{ui.messageConfirmationReceivedAt}</dt><dd>{localTime(item.receivedAt, locale)}</dd></div>
        <div><dt>{ui.messageConfirmationExpiresAt}</dt><dd>{localTime(item.expiresAt, locale)}</dd></div>
      </dl>
    </details>
    <div className="ingress-confirmation-actions">
      {awaiting ? <>
        <button type="button" data-ui-variant="primary" disabled={Boolean(busy) || !onDecision}
          aria-label={action} onClick={() => void decide('confirm')}>{busy === 'confirm'
            ? ui.messageConfirmationConfirming : action}</button>
        <button type="button" data-ui-variant="secondary" disabled={Boolean(busy) || !onDecision}
          aria-label={ui.messageConfirmationDiscard} onClick={() => void decide('discard')}>{busy === 'discard'
            ? ui.messageConfirmationDiscarding : ui.messageConfirmationDiscard}</button>
      </> : null}
      {active ? <button type="button" data-ui-variant="quiet" data-confirmation-action="later"
        aria-label={ui.messageConfirmationLater}
        onClick={() => onHide?.(item.id)}>{ui.messageConfirmationLater}</button>
        : <button type="button" data-ui-variant="quiet" data-confirmation-action="hide"
          aria-label={ui.messageConfirmationHide}
          onClick={() => onHide?.(item.id)}>{ui.messageConfirmationHide}</button>}
    </div>
    {error ? <p className="ingress-confirmation-error" role="alert">{error}</p> : null}
  </aside>;
}

export default function IngressConfirmationCards({ confirmations = [], onDecision, onHide, ui, locale }) {
  return confirmations.map(item => <IngressConfirmationNotice key={item.id} item={item}
    onDecision={onDecision} onHide={onHide} ui={ui} locale={locale} />);
}
