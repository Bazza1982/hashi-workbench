import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getAutoDraftReplyText } from './autoDraftReplyText.js';
import {
  AUTO_DRAFT_PRESETS,
  applyPresetToForm,
  autoDraftBadge,
  autoDraftBadgeKey,
  savedKeyApplies,
  settingsForm,
  settingsPatch,
} from './autoDraftReplyPolicy.js';
import { INERT_AUTO_DRAFT_SETTINGS } from './autoDraftReplySettings.js';
import './auto-draft-reply.css';

/**
 * One line in System Settings, and a small second-level panel behind it.
 *
 * The settings list never shows the fields themselves: a row with a state
 * badge and one button keeps the list readable, and the four controls that
 * actually matter live in the panel.
 */
function AutoDraftReplyPanel({ language, settings, onClose }) {
  const text = getAutoDraftReplyText(language);
  const [form, setForm] = useState(() => settingsForm(settings.settings));
  const [preset, setPreset] = useState('');
  const dialogRef = useRef(null);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    dialogRef.current?.querySelector('input, button')?.focus();
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const update = (patch) => {
    setForm((current) => ({ ...current, ...patch }));
    settings.clearTestResult?.();
    settings.clearNotice?.();
  };

  const save = async () => {
    const result = await settings.save(settingsPatch(form, settings.settings));
    if (result?.ok !== false) onClose();
  };

  const testResult = settings.testResult;
  // The saved key belongs to the saved address: once the form points somewhere
  // else the mask is gone, because that key will not be sent there.
  const keepsSavedKey = savedKeyApplies(form.base_url, settings.settings);
  return createPortal(
    <div
      className="autodraft-backdrop"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div
        ref={dialogRef}
        className="autodraft-panel"
        role="dialog"
        aria-modal="true"
        aria-label={text.panelTitle}
      >
        <div className="autodraft-head">
          <strong>{text.panelTitle}</strong>
          <button type="button" className="autodraft-close" data-ui-variant="quiet"
            aria-label={text.close} onClick={onClose}>×</button>
        </div>

        <label className="autodraft-switch">
          <span>{text.globalSwitch}</span>
          <input type="checkbox" role="switch" data-testid="auto-draft-enabled"
            checked={form.enabled} onChange={(event) => update({ enabled: event.target.checked })} />
        </label>
        <p className="autodraft-hint">{text.globalSwitchHint}</p>

        <p className="autodraft-label">{text.presets}</p>
        <div className="autodraft-presets" role="group" aria-label={text.presets}>
          {AUTO_DRAFT_PRESETS.map((item) => (
            <button key={item.id} type="button" data-ui-variant="secondary"
              className={`autodraft-preset${preset === item.id ? ' is-active' : ''}`}
              data-testid={`auto-draft-preset-${item.id}`}
              aria-pressed={preset === item.id}
              onClick={() => {
                setPreset(item.id);
                setForm((current) => applyPresetToForm(current, item.id, settings.settings));
                settings.clearTestResult?.();
              }}>
              {text[`preset${item.id === 'hashi_compute' ? 'HashiCompute' : item.id === 'deepseek' ? 'DeepSeek' : 'Custom'}`]}
            </button>
          ))}
        </div>

        <label className="autodraft-field">
          <span>{text.baseUrl}</span>
          <input type="text" inputMode="url" autoComplete="off" spellCheck={false}
            data-testid="auto-draft-base-url" placeholder={text.baseUrlPlaceholder}
            value={form.base_url} onChange={(event) => update({ base_url: event.target.value })} />
        </label>
        <label className="autodraft-field">
          <span>{text.apiKey}</span>
          <input type="password" autoComplete="off" spellCheck={false}
            data-testid="auto-draft-api-key"
            placeholder={keepsSavedKey
              ? `${settings.settings.api_key_masked} · ${text.apiKeyKeep}`
              : text.apiKeyEmpty}
            value={form.api_key} onChange={(event) => update({ api_key: event.target.value })} />
        </label>
        <label className="autodraft-field">
          <span>{text.model}</span>
          <input type="text" autoComplete="off" spellCheck={false}
            data-testid="auto-draft-model" placeholder={text.modelPlaceholder}
            value={form.model} onChange={(event) => update({ model: event.target.value })} />
        </label>

        <div className="autodraft-foot">
          <button type="button" data-ui-variant="secondary" data-testid="auto-draft-test"
            disabled={settings.testing}
            onClick={() => void settings.test({
              base_url: form.base_url,
              model: form.model,
              ...(form.api_key.trim() ? { api_key: form.api_key.trim() } : {}),
            })}>
            {settings.testing ? text.testing : text.test}
          </button>
          {testResult ? (
            <span className={`autodraft-result ${testResult.ok ? 'is-ok' : 'is-fail'}`}
              data-testid="auto-draft-test-result" role="status">
              {testResult.ok ? text.testOk : text.testFail}
            </span>
          ) : null}
          <span className="autodraft-foot-gap" />
          {settings.notice === 'saved' ? (
            <span className="autodraft-result is-ok" role="status">{text.saved}</span>
          ) : null}
          {settings.requestError ? (
            <span className="autodraft-result is-fail" role="status">{text.saveFailed}</span>
          ) : null}
          <button type="button" data-testid="auto-draft-save" disabled={settings.saving}
            onClick={() => void save()}>
            {settings.saving ? text.saving : text.save}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function AutoDraftReplySettings({
  language = 'en',
  settings = INERT_AUTO_DRAFT_SETTINGS,
}) {
  const text = getAutoDraftReplyText(language);
  const [open, setOpen] = useState(false);
  const badge = autoDraftBadge(settings.settings);
  return (
    <div className="system-settings-field autodraft-entry">
      <span className="system-settings-desktop-copy">
        <strong>{text.entryTitle}</strong>
        <small>{text.entryHint}</small>
      </span>
      <span className="autodraft-entry-actions">
        <span className={`autodraft-badge is-${badge}`} data-testid="auto-draft-badge">
          {text[autoDraftBadgeKey(badge)]}
        </span>
        <button type="button" data-ui-variant="secondary" data-testid="auto-draft-configure"
          onClick={() => setOpen(true)}>
          {text.configure}
        </button>
      </span>
      {open ? (
        <AutoDraftReplyPanel
          language={language}
          settings={settings}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </div>
  );
}

export default AutoDraftReplySettings;
