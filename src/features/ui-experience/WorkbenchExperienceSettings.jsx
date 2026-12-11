import { useEffect, useState } from 'react';
import { playAudioFeedback } from './audioFeedback.js';
import { getExperienceText, offlineReadFailureText } from './experienceText.js';
import { useInstallExperience } from './installExperience.js';
import { useNotificationExperience } from './useNotificationExperience.js';

function SettingsBody({ language, preferences, updatePreferences, onShare, offlineRead = null, install }) {
  const text = getExperienceText(language);
  const notifications = useNotificationExperience({ preferences, updatePreferences });
  const [shareStatus, setShareStatus] = useState('');
  const [offlineStatus, setOfflineStatus] = useState('');

  useEffect(() => {
    if (!shareStatus) return undefined;
    const timer = window.setTimeout(() => setShareStatus(''), 2500);
    return () => window.clearTimeout(timer);
  }, [shareStatus]);

  useEffect(() => {
    if (!offlineStatus) return undefined;
    const timer = window.setTimeout(() => setOfflineStatus(''), 2500);
    return () => window.clearTimeout(timer);
  }, [offlineStatus]);

  const previewSound = async () => {
    if (!preferences.sound) updatePreferences({ sound: true });
    await playAudioFeedback('complete', { force: true });
  };

  const share = async () => {
    const result = await onShare();
    setShareStatus(result.status);
  };

  return (
    <section className="experience-settings" aria-labelledby="experience-settings-title">
      <h2 id="experience-settings-title">{text.title}</h2>
      <label className="experience-setting-row">
        <span><strong>{text.sound}</strong><small>{text.soundHint}</small></span>
        <input type="checkbox" checked={preferences.sound}
          onChange={(event) => updatePreferences({ sound: event.target.checked })} />
      </label>
      <button type="button" data-ui-variant="secondary" onClick={previewSound}>{text.previewSound}</button>
      <label className="experience-setting-row">
        <span><strong>{text.banners}</strong><small>{text.bannersHint}</small></span>
        <input type="checkbox" checked={preferences.banners}
          onChange={(event) => updatePreferences({ banners: event.target.checked })} />
      </label>
      <div className="experience-setting-action">
        <strong>{text.systemNotifications}</strong>
        <small>{text.systemNotificationsHint}</small>
        {!notifications.supported ? <small role="status">{text.notificationsUnavailable}</small>
          : notifications.permission === 'denied' ? <small role="status">{text.notificationsDenied}</small>
            : <button type="button" data-ui-variant="secondary" aria-pressed={notifications.enabled}
              onClick={() => notifications.enabled ? notifications.disable() : void notifications.enable()}>
              {notifications.enabled ? text.notificationsDisable : text.notificationsEnable}
            </button>}
      </div>
      <label className="experience-setting-row">
        <span><strong>{text.appBadge}</strong><small>{text.appBadgeHint}</small></span>
        <input type="checkbox" checked={preferences.appBadge}
          onChange={(event) => updatePreferences({ appBadge: event.target.checked })} />
      </label>
      <div className="experience-setting-action">
        <button type="button" data-ui-variant="secondary" onClick={share}>{text.shareWorkbench}</button>
        {shareStatus === 'copied' ? <small role="status">{text.shareCopied}</small> : null}
        {shareStatus === 'unsupported' ? <small role="status">{text.shareUnavailable}</small> : null}
      </div>
      {offlineRead ? <div className="experience-setting-action offline-read-settings">
        <label className="experience-setting-row">
          <span><strong>{text.offlineRead}</strong><small>{text.offlineReadHint}</small></span>
          <input type="checkbox" checked={offlineRead.enabled}
            aria-label={text.offlineRead}
            onChange={(event) => void offlineRead.setEnabled(event.target.checked)} />
        </label>
        {offlineRead.enabled ? <button type="button" data-ui-variant="secondary" onClick={async () => {
          const result = await offlineRead.clear();
          setOfflineStatus(result?.ok === false ? text.offlineReadClearFailed : text.offlineReadCleared);
        }}>{text.offlineReadClear}</button> : null}
        {offlineRead.storageError ? <small role="status">{offlineReadFailureText(language, offlineRead.storageErrorOperation)}</small>
          : offlineStatus ? <small role="status">{offlineStatus}</small> : null}
      </div> : null}
      <div className="experience-install-row">
        {install.installed ? <strong>{text.installed}</strong> : install.promptable ? (
          <button type="button" data-ui-variant="primary" onClick={() => void install.requestInstall()}>{text.install}</button>
        ) : <><strong>{text.install}</strong><small>{text.installHint}</small></>}
      </div>
    </section>
  );
}

export default function WorkbenchExperienceSettings({ mode, ...props }) {
  const install = useInstallExperience();
  if (mode !== 'wide') return <SettingsBody {...props} install={install} />;
  const text = getExperienceText(props.language);
  return (
    <details className="experience-menu">
      <summary data-app-installed={install.installed}
        title={`${text.title} — ${install.installed ? text.installed : text.install}`}
        aria-label={text.title}>✦</summary>
      <div className="experience-menu-popover"><SettingsBody {...props} install={install} /></div>
    </details>
  );
}
