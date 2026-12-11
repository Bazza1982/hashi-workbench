import { useEffect, useId, useRef } from 'react';

export default function CanvasBlueboxDialog({
  dialog,
  dialogRef,
  onClose,
  onSubmit,
  setDialog,
  text,
}) {
  const titleId = useId();
  const formId = useId();
  const nameRef = useRef(null);
  const isOpen = Boolean(dialog);
  const busy = Boolean(dialog?.busy);

  useEffect(() => {
    if (!isOpen) return;
    nameRef.current?.focus?.();
  }, [dialog?.mode, isOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const element = dialogRef?.current;
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault();
        onClose?.();
      }
    };
    element?.addEventListener('keydown', onKeyDown);
    return () => element?.removeEventListener('keydown', onKeyDown);
  }, [busy, dialogRef, isOpen, onClose]);

  if (!dialog) return null;
  const isVersion = dialog.mode === 'version';
  const isExport = dialog.mode === 'export';
  const update = (patch) => setDialog((current) => ({
    ...current,
    ...patch,
    error: '',
  }));

  return (
    <div className="canvas-dialog-backdrop" role="presentation">
      <section
        ref={dialogRef}
        className="canvas-dialog canvas-bluebox-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <header>
          <strong id={titleId}>
            {isVersion
              ? text.blueboxSaveTitle
              : isExport
                ? text.blueboxExportTitle
                : text.blueboxPackageTitle}
          </strong>
          <button
            type="button"
            data-ui-variant="quiet"
            disabled={dialog.busy}
            onClick={onClose}
            aria-label={text.close}
          >
            {text.close}
          </button>
        </header>

        <p className="canvas-bluebox-intro">
          {isVersion
            ? text.blueboxSaveIntro
            : isExport
              ? text.blueboxExportIntro
              : text.blueboxPackageIntro}
        </p>
        {dialog.bluebox?.reference ? (
          <div className="canvas-bluebox-reference" dir="ltr">
            <span>{text.blueboxIdentity}</span>
            <code>{dialog.bluebox.reference}</code>
          </div>
        ) : null}

        <form
          id={formId}
          className="canvas-bluebox-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (dialog.name.trim() && !dialog.busy) void onSubmit?.();
          }}
        >
          <label>
            <span>{text.blueboxNameLabel}</span>
            <input
              ref={nameRef}
              value={dialog.name}
              disabled={dialog.busy}
              maxLength={240}
              required
              placeholder={text.blueboxNamePlaceholder}
              onChange={(event) => update({ name: event.target.value })}
            />
          </label>
          <label>
            <span>{text.blueboxPurposeLabel}</span>
            <textarea
              value={dialog.purpose}
              disabled={dialog.busy}
              maxLength={4000}
              placeholder={text.blueboxPurposePlaceholder}
              onChange={(event) => update({ purpose: event.target.value })}
            />
          </label>
          <div className="canvas-bluebox-hints">
            <label>
              <span>{text.blueboxInputLabel}</span>
              <textarea
                value={dialog.inputHint}
                disabled={dialog.busy}
                maxLength={2000}
                placeholder={text.blueboxInputPlaceholder}
                onChange={(event) => update({ inputHint: event.target.value })}
              />
            </label>
            <label>
              <span>{text.blueboxOutputLabel}</span>
              <textarea
                value={dialog.outputHint}
                disabled={dialog.busy}
                maxLength={2000}
                placeholder={text.blueboxOutputPlaceholder}
                onChange={(event) => update({ outputHint: event.target.value })}
              />
            </label>
          </div>
          <label>
            <span>{text.blueboxVersionNoteLabel}</span>
            <input
              value={dialog.note}
              disabled={dialog.busy}
              maxLength={2000}
              placeholder={text.blueboxVersionNotePlaceholder}
              onChange={(event) => update({ note: event.target.value })}
            />
          </label>
        </form>

        <small className="canvas-bluebox-boundary">{text.blueboxSemanticBoundary}</small>
        {dialog.error ? (
          <div className="canvas-delivery-state failed" role="alert">
            {text.blueboxActionFailed}
            {dialog.errorDetail ? ` ${dialog.errorDetail}` : ''}
          </div>
        ) : null}
        <footer>
          <button type="button" data-ui-variant="quiet" disabled={dialog.busy} onClick={onClose}>
            {text.cancel}
          </button>
          <button
            type="submit"
            form={formId}
            data-ui-variant="primary"
            disabled={dialog.busy || !dialog.name.trim()}
          >
            {dialog.busy
              ? text.blueboxSaving
              : isVersion
                ? text.blueboxSaveAction
                : isExport
                  ? text.blueboxExportAction
                  : text.blueboxCreateAction}
          </button>
        </footer>
      </section>
    </div>
  );
}
