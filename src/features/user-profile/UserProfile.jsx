import { createPortal } from 'react-dom';
import { useEffect, useRef, useState } from 'react';
import { avatarPackLabel, profileAvatarImageSource, profileAvatarInitials, profileDisplayName } from './userProfilePolicy.js';
import { getUserProfileText } from './userProfileText.js';
import './user-profile.css';

export function UserAvatarFace({ profile, fallbackLabel, fallbackWhenUnavailable = true }) {
  const source = profileAvatarImageSource(profile);
  const [imageFailed, setImageFailed] = useState(false);

  useEffect(() => { setImageFailed(false); }, [source]);
  if (profile?.avatar?.mode === 'none') return null;
  if (!source || imageFailed) return fallbackWhenUnavailable ? profileAvatarInitials(profile, fallbackLabel) : null;
  return <img src={source} alt="" onError={() => setImageFailed(true)} />;
}

export function UserProfileToggle({
  controller,
  language = 'en',
  fallbackLabel = 'You',
  variant = 'settings',
  open = false,
  onToggle,
  panelId,
}) {
  const text = getUserProfileText(language);
  const { profile } = controller;
  const resolvedPanelId = panelId || `user-profile-panel-${variant}`;
  return (
    <button
      type="button"
      className={`user-profile-toggle user-profile-toggle-${variant}`}
      data-ui-variant="secondary"
      aria-expanded={open}
      aria-controls={resolvedPanelId}
      onClick={onToggle}
    >
      <span className="user-profile-toggle-copy">
        <span className={'user-profile-avatar user-profile-avatar-toggle' + (profile?.avatar?.mode === 'none' ? ' is-empty' : '')}>
          {profile?.avatar?.mode !== 'none' ? <UserAvatarFace profile={profile} fallbackLabel={fallbackLabel} /> : null}
        </span>
        <span className="user-profile-toggle-label">
          <strong>{text.title}</strong>
          <small dir="auto">{profileDisplayName(profile, fallbackLabel)}</small>
        </span>
      </span>
      <span className="user-profile-toggle-chevron" aria-hidden="true">{open ? '⌃' : '›'}</span>
    </button>
  );
}

export default function UserProfile({
  controller,
  language = 'en',
  fallbackLabel = 'You',
  presentation = 'card',
  collapsible = false,
  defaultOpen = false,
  panelId = '',
}) {
  const text = getUserProfileText(language);
  const {
    profile, status, error, readOnly, setDisplayName, setAvatar, upload, loadCatalogue,
  } = controller;
  const [draftName, setDraftName] = useState(profileDisplayName(profile, ''));
  const [editingName, setEditingName] = useState(false);
  const [nameStatus, setNameStatus] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [catalogue, setCatalogue] = useState(null);
  const [activePackId, setActivePackId] = useState('');
  const [pickerBusy, setPickerBusy] = useState(false);
  const [pickerError, setPickerError] = useState('');
  const [open, setOpen] = useState(defaultOpen);
  const inputRef = useRef(null);
  const resolvedPanelId = panelId || `user-profile-panel-${presentation}`;

  useEffect(() => {
    if (!editingName) setDraftName(profile?.display_name || '');
  }, [editingName, profile?.display_name]);

  useEffect(() => {
    if (!nameStatus) return undefined;
    const timer = window.setTimeout(() => setNameStatus(''), 2200);
    return () => window.clearTimeout(timer);
  }, [nameStatus]);

  const saveName = async () => {
    try {
      await setDisplayName(draftName);
      setEditingName(false);
      setNameStatus('saved');
    } catch {
      setNameStatus('error');
    }
  };

  const openPicker = async () => {
    setPickerBusy(true);
    setPickerError('');
    try {
      const next = await loadCatalogue();
      setCatalogue(next);
      setActivePackId((current) => next.packs.some((pack) => pack.id === current) ? current : (next.packs[0]?.id || ''));
      setPickerOpen(true);
    } catch {
      setPickerError(text.loadFailed);
      setPickerOpen(true);
    } finally {
      setPickerBusy(false);
    }
  };

  const chooseBundledAvatar = async (avatarId) => {
    setPickerBusy(true);
    setPickerError('');
    try {
      await setAvatar('system', avatarId);
      setPickerOpen(false);
    } catch {
      setPickerError(text.saveFailed);
    } finally {
      setPickerBusy(false);
    }
  };

  const runAvatarAction = async (action, failureText = text.saveFailed) => {
    setPickerBusy(true);
    setPickerError('');
    try {
      await action();
    } catch {
      setPickerError(failureText);
    } finally {
      setPickerBusy(false);
    }
  };

  // Packs the product ships and packs the user added on this machine are two
  // groups; the user group only appears when such a pack actually exists.
  const pickerPacks = Array.isArray(catalogue?.packs) ? catalogue.packs : [];
  const systemPacks = pickerPacks.filter((pack) => pack.source !== 'user');
  const userPacks = pickerPacks.filter((pack) => pack.source === 'user');
  const renderPackTabs = (list, ariaLabel) => (
    <div className="user-profile-pack-tabs" role="tablist" aria-label={ariaLabel}>
      {list.map((pack) => (
        <button key={pack.id} type="button" role="tab" data-ui-variant="quiet"
          aria-selected={activePackId === pack.id} onClick={() => setActivePackId(pack.id)}>
          {avatarPackLabel(pack, language)}
        </button>
      ))}
    </div>
  );

  const picker = pickerOpen && typeof document !== 'undefined' ? createPortal(
    <div className="user-profile-picker-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.currentTarget === event.target && !pickerBusy) setPickerOpen(false);
    }}>
      <section className="user-profile-picker" role="dialog" aria-modal="true" aria-labelledby="user-profile-picker-title">
        <div className="user-profile-picker-heading">
          <h3 id="user-profile-picker-title">{text.chooseFromPack}</h3>
          <button type="button" data-ui-variant="quiet" disabled={pickerBusy} onClick={() => setPickerOpen(false)}>{text.close}</button>
        </div>
        {catalogue?.packs?.length ? (
          <>
            {userPacks.length ? (
              <>
                <p className="user-profile-pack-group" data-avatar-pack-group="system">{text.packsSystem}</p>
                {renderPackTabs(systemPacks, text.packsSystem)}
                <p className="user-profile-pack-group" data-avatar-pack-group="user">{text.packsUser}</p>
                {renderPackTabs(userPacks, text.packsUser)}
              </>
            ) : renderPackTabs(pickerPacks, text.avatarPacks)}
            <div className="user-profile-avatar-grid" role="list">
              {(catalogue.packs.find((pack) => pack.id === activePackId)?.avatars || []).map((avatar) => (
                <button key={avatar.id} type="button" role="listitem" disabled={pickerBusy}
                  className={profile?.avatar?.mode === 'system' && profile.avatar.system_avatar_id === avatar.id ? 'is-selected' : ''}
                  aria-label={avatar.id} aria-pressed={profile?.avatar?.mode === 'system' && profile.avatar.system_avatar_id === avatar.id}
                  onClick={() => void chooseBundledAvatar(avatar.id)}>
                  <img src={avatar.url} alt="" />
                </button>
              ))}
            </div>
          </>
        ) : <p>{text.noAvatars}</p>}
        {pickerError ? <p className="user-profile-error" role="status">{pickerError}</p> : null}
      </section>
    </div>,
    document.body,
  ) : null;

  const disabled = readOnly || status === 'offline' || status === 'saving' || pickerBusy;
  const profileCard = (
    <section id={resolvedPanelId} className={'user-profile-card user-profile-card-' + presentation} aria-labelledby={'user-profile-title-' + presentation}>
        <div className="user-profile-heading">
          <div className="user-profile-heading-copy">
            <h2 id={'user-profile-title-' + presentation}>{text.title}</h2>
            <p>{text.displayNameHint}</p>
          </div>
        </div>
        <div className="user-profile-main">
          <div className="user-profile-identity">
            <span className={'user-profile-avatar user-profile-avatar-featured' + (profile?.avatar?.mode === 'none' ? ' is-empty' : '')}>
              {profile?.avatar?.mode !== 'none' ? <UserAvatarFace profile={profile} fallbackLabel={fallbackLabel} /> : null}
            </span>
            <div className="user-profile-identity-copy">
              <strong dir="auto">{profileDisplayName(profile, fallbackLabel)}</strong>
              <span>{text.displayName}</span>
            </div>
          </div>
          <form className="user-profile-fields" onSubmit={(event) => {
            event.preventDefault();
            if (editingName) void saveName();
          }}>
          <label className="user-profile-name-field">
            <span>{text.displayName}</span>
            <input type="text" value={draftName} maxLength={80} disabled={readOnly || status === 'saving'}
              onChange={(event) => { setDraftName(event.target.value); setEditingName(true); }} />
          </label>
          <button type="submit" data-ui-variant={editingName ? 'primary' : 'secondary'} disabled={disabled || !editingName}>
            {status === 'saving' && editingName ? text.saving : text.save}
          </button>
          </form>
        </div>
        <div className="user-profile-avatar-settings">
          <div className="user-profile-avatar-label">
            <strong>{text.avatar}</strong>
            <small>{text.avatarHint}</small>
          </div>
          <div className="user-profile-avatar-actions">
            <button type="button" data-ui-variant="secondary" disabled={disabled} onClick={() => void openPicker()}>{text.chooseAvatar}</button>
            <button type="button" data-ui-variant="quiet" disabled={disabled} onClick={() => inputRef.current?.click()}>{text.changePhoto}</button>
            <button type="button" data-ui-variant="quiet" disabled={disabled || profile?.avatar?.mode === 'initials'}
              onClick={() => void runAvatarAction(() => setAvatar('initials'))}>{text.useInitials}</button>
            <button type="button" data-ui-variant="quiet" disabled={disabled || profile?.avatar?.mode === 'none'}
              onClick={() => void runAvatarAction(() => setAvatar('none'))}>{text.noAvatar}</button>
          </div>
        </div>
        <input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp" hidden disabled={disabled}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void runAvatarAction(() => upload(file), text.photoFailed);
            event.target.value = '';
          }} />
        {readOnly || status === 'offline' ? <p className="user-profile-notice" role="status">{text.profileUnavailable}</p> : null}
        {error && status !== 'offline' ? <p className="user-profile-error" role="status">{error || text.profileError}</p> : null}
        {nameStatus === 'saved' ? <p className="user-profile-notice" role="status">{text.saved}</p> : null}
        {nameStatus === 'error' ? <p className="user-profile-error" role="status">{text.saveFailed}</p> : null}
    </section>
  );

  if (collapsible) {
    return (
      <>
        <div className={`user-profile-collapsible user-profile-collapsible-${presentation}`}>
          <UserProfileToggle
            controller={controller}
            language={language}
            fallbackLabel={fallbackLabel}
            variant={presentation}
            open={open}
            onToggle={() => setOpen((current) => !current)}
            panelId={resolvedPanelId}
          />
          {open ? profileCard : null}
        </div>
        {picker}
      </>
    );
  }

  return (
    <>
      {profileCard}
      {picker}
    </>
  );
}
