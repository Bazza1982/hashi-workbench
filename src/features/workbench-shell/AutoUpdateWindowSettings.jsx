import { useEffect, useState } from 'react';
import { getSystemSettingsText } from './systemSettingsText.js';
import {
  autoUpdateResultView,
  describeAutoWindowWindow,
  hhmmFromTimeInput,
  timeInputFromHhmm,
} from './autoUpdateSettings.js';

/**
 * "Automatic upgrade" block inside System Settings.
 *
 * The panel only edits the window and reports what the server did; it never
 * starts an update itself. Everything the user needs in order to trust the
 * automatic path is shown here: whether a token exists, whether the window is
 * being applied, and the result of the last attempt with its real reason.
 */
export function AutoUpdateWindowSettings({ language = 'en', settings }) {
  const text = getSystemSettingsText(language);
  const [enabled, setEnabled] = useState(settings.enabled === true);
  const [start, setStart] = useState(timeInputFromHhmm(settings.start));
  const [end, setEnd] = useState(timeInputFromHhmm(settings.end));

  // Server state is authoritative: after a save, a refresh or a restart the
  // form shows what is actually stored.
  useEffect(() => { setEnabled(settings.enabled === true); }, [settings.enabled]);
  useEffect(() => { setStart(timeInputFromHhmm(settings.start)); }, [settings.start]);
  useEffect(() => { setEnd(timeInputFromHhmm(settings.end)); }, [settings.end]);

  // The window is a Workbench-wide setting stored by this process, so a cached
  // HASHI view (offline, signed out) does not stop an operator editing it.
  const disabled = settings.loading === true || settings.saving === true;
  const result = autoUpdateResultView(settings);
  const savedWindow = describeAutoWindowWindow(settings.start, settings.end);
  const dirty = enabled !== (settings.enabled === true)
    || (enabled && hhmmFromTimeInput(start) !== String(settings.start || ''))
    || (enabled && hhmmFromTimeInput(end) !== String(settings.end || ''));

  const save = () => {
    void settings.save({
      enabled,
      start: hhmmFromTimeInput(start),
      end: hhmmFromTimeInput(end),
    });
  };

  // A numeric keypad has no colon, so four digits ("2330") are a complete time.
  // Once the field is left, show it back in the panel's 24-hour HH:MM form.
  const showAsClock = (setter) => (event) => {
    const hhmm = hhmmFromTimeInput(event.target.value);
    if (hhmm) setter(timeInputFromHhmm(hhmm));
  };

  const requestErrorKey = settings.request_error === 'auto_window_invalid'
    ? 'autoUpdateInvalid'
    : settings.request_error === 'auto_window_empty'
      ? 'autoUpdateEmptyWindow'
      : settings.request_error
        ? 'autoUpdateSaveFailed'
        : '';

  return (
    <div className="system-settings-auto-update" data-auto-update-block="true">
      <div className="system-settings-field system-settings-desktop-field">
        <span className="system-settings-desktop-copy">
          <strong>{text.autoUpdateTitle}</strong>
          <small>{text.autoUpdateHint}</small>
        </span>
        <label className="system-settings-switch">
          <input
            type="checkbox"
            role="switch"
            aria-label={text.autoUpdateTitle}
            checked={enabled}
            disabled={disabled}
            onChange={(event) => setEnabled(event.target.checked)}
          />
          <span aria-hidden="true" />
        </label>
      </div>
      <div className="system-settings-auto-update-window">
        <label htmlFor="system-settings-auto-start">
          <span>{text.autoUpdateStart}</span>
          {/* A 24-hour field, not `type="time"`: the native time control draws its
              own 12/24-hour form from the *browser's* locale, so a Chinese panel
              on an English machine showed "05:00 AM". The value it edits is the
              same HH:MM string, so nothing about the setting changes. `inputMode`
              stays numeric for the numeric keypad, and such a keypad has no
              colon: four digits ("2330") are accepted and shown back as HH:MM
              once the field is left, so the declared keyboard completes the
              entry instead of leaving the form with an unparsable value. */}
          <input
            id="system-settings-auto-start"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            spellCheck="false"
            placeholder="HH:MM"
            maxLength={5}
            value={start}
            disabled={disabled || !enabled}
            onChange={(event) => setStart(event.target.value)}
            onBlur={showAsClock(setStart)}
          />
        </label>
        <label htmlFor="system-settings-auto-end">
          <span>{text.autoUpdateEnd}</span>
          <input
            id="system-settings-auto-end"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            spellCheck="false"
            placeholder="HH:MM"
            maxLength={5}
            value={end}
            disabled={disabled || !enabled}
            onChange={(event) => setEnd(event.target.value)}
            onBlur={showAsClock(setEnd)}
          />
        </label>
        <button type="button" data-ui-variant="secondary" onClick={save} disabled={disabled || !dirty}>
          {settings.saving ? text.autoUpdateSaving : text.autoUpdateSave}
        </button>
      </div>
      <p className="system-settings-mode-hint">{enabled ? text.autoUpdateCrossMidnight : text.autoUpdateOffHint}</p>
      {savedWindow ? (
        <p className="system-settings-mode-hint">
          {text.autoUpdateSavedWindow.replace('{window}', savedWindow)}
          {' · '}
          {settings.in_window ? text.autoUpdateInWindow : text.autoUpdateOutsideWindow}
        </p>
      ) : null}
      {requestErrorKey ? (
        <p className="system-settings-mode-hint is-error" role="alert">{text[requestErrorKey]}</p>
      ) : null}
      <p className={`system-settings-mode-hint${result.tone === 'error' ? ' is-error' : ''}`} role="status">
        {text.autoUpdateResultLabel.replace('{result}', text[result.key])}
        {result.at ? ` · ${result.at}` : ''}
        {result.detail ? ` · ${result.detail}` : ''}
      </p>
    </div>
  );
}

export default AutoUpdateWindowSettings;
