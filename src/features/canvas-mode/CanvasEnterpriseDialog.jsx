import { useEffect, useId, useRef } from 'react';

import { formatCanvasText } from './canvasText.js';

export default function CanvasEnterpriseDialog({
  dialogRef,
  enterprise,
  form,
  onCancel,
  onChange,
  onEnroll,
  onUnenroll,
  text,
  busy = false,
}) {
  const titleId = useId();
  const firstFieldRef = useRef(null);

  useEffect(() => {
    firstFieldRef.current?.focus?.();
    const dialog = dialogRef?.current;
    if (!dialog) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel?.();
      }
    };
    dialog.addEventListener('keydown', onKeyDown);
    return () => dialog.removeEventListener('keydown', onKeyDown);
  }, [dialogRef, onCancel]);

  const enrolled = Boolean(enterprise?.enrolled);

  return (
    <div className="canvas-dialog-backdrop" role="presentation">
      <section
        ref={dialogRef}
        className="canvas-dialog canvas-enterprise-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <header>
          <strong id={titleId}>{text.enterpriseEnrollTitle}</strong>
          <button type="button" data-ui-variant="quiet" onClick={onCancel} disabled={busy}>
            {text.close}
          </button>
        </header>

        <p className={enrolled ? 'canvas-import-ok' : 'canvas-import-warning'} role="status">
          {enrolled
            ? formatCanvasText(text.enterpriseEnrolled, { org: enterprise.org_id })
            : text.enterpriseNotEnrolled}
        </p>

        {!enrolled ? (
          <>
            <label>
              <span>{text.enterpriseOrgLabel}</span>
              <input
                ref={firstFieldRef}
                className="nodrag nopan nowheel"
                type="text"
                value={form?.orgId || ''}
                disabled={busy}
                onChange={(event) => onChange?.({ orgId: event.target.value })}
              />
            </label>
            <label>
              <span>{text.enterpriseSecretLabel}</span>
              <input
                className="nodrag nopan nowheel"
                type="password"
                autoComplete="off"
                value={form?.enterpriseSecret || ''}
                disabled={busy}
                onChange={(event) => onChange?.({ enterpriseSecret: event.target.value })}
              />
            </label>
            <label>
              <span>{text.enterpriseAdminLabel}</span>
              <input
                className="nodrag nopan nowheel"
                type="text"
                value={form?.adminLabel || ''}
                disabled={busy}
                onChange={(event) => onChange?.({ adminLabel: event.target.value })}
              />
            </label>
          </>
        ) : null}

        <footer>
          <button type="button" data-ui-variant="quiet" onClick={onCancel} disabled={busy}>
            {text.close}
          </button>
          {enrolled ? (
            <button type="button" data-ui-variant="primary" disabled={busy} onClick={onUnenroll}>
              {text.enterpriseUnenroll}
            </button>
          ) : (
            <button
              type="button"
              data-ui-variant="primary"
              disabled={busy || !String(form?.orgId || '').trim() || String(form?.enterpriseSecret || '').length < 16}
              onClick={onEnroll}
            >
              {text.enterpriseEnrollConfirm}
            </button>
          )}
        </footer>
      </section>
    </div>
  );
}
