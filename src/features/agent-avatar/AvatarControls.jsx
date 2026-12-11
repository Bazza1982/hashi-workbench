import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAgentAvatar } from './useAgentAvatar.js';

const LABELS = Object.freeze({
  avatarChangePhoto: 'Change photo…',
  avatarChoose: 'Choose avatar…',
  avatarUseAutomatic: 'Use automatic avatar',
  avatarUseInitials: 'Use initials',
  avatarNoAvatar: 'No avatar',
  avatarManagement: 'Avatar management',
  avatarAppearance: 'Appearance',
  avatarPickerTitle: 'Avatar packs',
  avatarPickerClose: 'Close',
  avatarPacks: 'Automatic packs',
  avatarPacksHint: 'New automatic avatars use these packs evenly. Existing automatic avatars keep their current image until you reshuffle them.',
  avatarPacksSystem: 'Bundled avatars',
  avatarPacksUser: 'My avatar packs',
  avatarPackRequired: 'Choose at least one avatar pack.',
  avatarReshuffle: 'Shuffle automatic avatars',
  avatarReshuffleHint: 'Only agents using automatic avatars will change.',
  avatarReshuffleDone: 'Automatic avatars were shuffled.',
  avatarNoAutomaticAvatars: 'There are no automatic avatars to shuffle.',
  avatarChooseFromPack: 'Choose one for this agent',
  avatarLoadFailed: 'Could not load avatar packs. Try again.',
  avatarChangeFailed: 'Avatar change failed.',
  avatarPackNew: 'New pack',
  avatarPackNewPrompt: 'Name this avatar pack',
  avatarPackAddImage: 'Add image',
  avatarPackDelete: 'Delete pack',
  avatarPackFailed: 'Avatar pack change failed.',
  avatarPackPartial: 'Saved {count} image(s) before the last one was rejected.',
  avatarPackInterrupted: 'Saved {count} of {total} image(s) before the connection dropped.',
  avatarPackUnconfirmed: 'The connection dropped and the pack list could not be reloaded. Reopen this picker to confirm what was saved.',
  avatarDeleteImage: 'Remove image',
});

function text(labels, key) {
  return String(labels?.[key] || LABELS[key] || '');
}

function packLabel(pack, locale) {
  const requested = String(locale || '').trim();
  const aliases = {
    'en-AU': 'en',
    'zh-CN': 'zh',
    'zh-TW': 'zh-TW',
  };
  const key = aliases[requested] || requested;
  return pack?.labels?.[key] || pack?.labels?.en || pack?.id || '';
}

export default function AvatarControls({
  agent,
  connectionId,
  connectionScope,
  labels = LABELS,
  locale = 'en',
  presentation = 'inline',
  openRequest = 0,
  onPickerOpenChange,
}) {
  const {
    record,
    setMode,
    setSystemAvatar,
    upload,
    loadCatalogue,
    setEnabledPacks,
    reshuffleAutomatic,
  } = useAgentAvatar({ agent, connectionId, connectionScope });
  const inputRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerBusy, setPickerBusy] = useState(false);
  const [pickerError, setPickerError] = useState('');
  const [pickerNotice, setPickerNotice] = useState('');
  const [catalogue, setCatalogue] = useState(null);
  const [enabledPackIds, setEnabledPackIds] = useState([]);
  const [activePackId, setActivePackId] = useState('');
  const handledOpenRequestRef = useRef(0);
  const dialogOnly = presentation === 'dialog';

  const packs = Array.isArray(catalogue?.packs) ? catalogue.packs : [];
  // Bundled (system) packs ship with the product; user packs live in the local
  // state directory. They are never presented as one flat list, so a pack the
  // user added can never be mistaken for one the product ships.
  const systemPacks = packs.filter((pack) => pack.source !== 'user');
  const userPacks = packs.filter((pack) => pack.source === 'user');
  const activePack = packs.find((pack) => pack.id === activePackId) || packs[0] || null;

  const closePicker = () => {
    setPickerOpen(false);
    onPickerOpenChange?.(false);
  };

  useEffect(() => {
    if (!pickerOpen || typeof window === 'undefined') return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !busy && !pickerBusy) closePicker();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, pickerBusy, pickerOpen]);

  const run = async (action) => {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(String(err?.message || text(labels, 'avatarChangeFailed')));
    } finally {
      setBusy(false);
    }
  };

  const refreshCatalogue = async () => {
    const next = await loadCatalogue();
    const nextPacks = Array.isArray(next.catalogue?.packs) ? next.catalogue.packs : [];
    setCatalogue(next.catalogue || { packs: [] });
    setEnabledPackIds(next.enabledPackIds || []);
    setActivePackId((current) => (nextPacks.some((pack) => pack.id === current) ? current : (nextPacks[0]?.id || '')));
    return nextPacks;
  };

  // A dropped connection must still show what the server already saved: sync the catalogue first,
  // reconcile the batch against it, and say plainly when the catalogue cannot be read either.
  const settleInterruptedUpload = async ({ packId, before, attempted }) => {
    try {
      const packs = await refreshCatalogue();
      const pack = packId ? packs.find((entry) => entry.id === packId) || null : null;
      if (!pack) {
        setPickerError(text(labels, 'avatarPackFailed'));
        return;
      }
      const added = Math.max(0, (pack.avatars?.length || 0) - before);
      setPickerError(
        text(labels, 'avatarPackInterrupted')
          .replace('{count}', String(added))
          .replace('{total}', String(attempted)),
      );
    } catch (_err) {
      setPickerError(text(labels, 'avatarPackUnconfirmed'));
    }
  };

  const createPack = async (files, name) => {
    setPickerError('');
    let saved = 0;
    let createdId = '';
    try {
      const body = new FormData();
      body.append('name', name.trim());
      body.append('image', files[0]);
      const response = await fetch('/api/avatar-packs/packs', { method: 'POST', body, credentials: 'same-origin' });
      if (!response.ok) {
        setPickerError(text(labels, 'avatarPackFailed'));
        return;
      }
      const created = await response.json().catch(() => null);
      createdId = created?.pack?.id;
      if (createdId) saved = 1;
      for (const extra of (createdId ? files.slice(1) : [])) {
        const follow = new FormData();
        follow.append('image', extra);
        const appended = await fetch(`/api/avatar-packs/packs/${encodeURIComponent(createdId)}/avatars`, {
          method: 'POST', body: follow, credentials: 'same-origin',
        });
        if (!appended.ok) {
          await refreshCatalogue();
          setActivePackId(createdId);
          setPickerError(text(labels, 'avatarPackPartial').replace('{count}', String(saved)));
          return;
        }
        saved += 1;
      }
      await refreshCatalogue();
      if (createdId) setActivePackId(createdId);
    } catch (_err) {
      await settleInterruptedUpload({ packId: createdId, before: 0, attempted: files.length });
    }
  };

  const appendImages = async (packId, files) => {
    setPickerError('');
    let saved = 0;
    const before = packs.find((entry) => entry.id === packId)?.avatars?.length || 0;
    try {
      for (const file of files) {
        const body = new FormData();
        body.append('image', file);
        const response = await fetch(`/api/avatar-packs/packs/${encodeURIComponent(packId)}/avatars`, {
          method: 'POST', body, credentials: 'same-origin',
        });
        if (!response.ok) {
          await refreshCatalogue();
          setPickerError(text(labels, 'avatarPackPartial').replace('{count}', String(saved)));
          return;
        }
        saved += 1;
      }
      await refreshCatalogue();
    } catch (_err) {
      await settleInterruptedUpload({ packId, before, attempted: files.length });
    }
  };

  const openPicker = async () => {
    setPickerBusy(true);
    setPickerError('');
    setPickerNotice('');
    try {
      const next = await loadCatalogue();
      const nextPacks = Array.isArray(next.catalogue?.packs) ? next.catalogue.packs : [];
      setCatalogue(next.catalogue || { packs: [] });
      setEnabledPackIds(next.enabledPackIds || []);
      setActivePackId((current) => nextPacks.some((pack) => pack.id === current) ? current : (nextPacks[0]?.id || ''));
      setPickerOpen(true);
      onPickerOpenChange?.(true);
    } catch (_err) {
      setCatalogue({ packs: [] });
      setEnabledPackIds([]);
      setActivePackId('');
      setPickerError(text(labels, 'avatarLoadFailed'));
      setPickerOpen(true);
      onPickerOpenChange?.(true);
    } finally {
      setPickerBusy(false);
    }
  };

  useEffect(() => {
    const request = Number(openRequest) || 0;
    if (!dialogOnly || request <= 0 || request === handledOpenRequestRef.current) return;
    handledOpenRequestRef.current = request;
    void openPicker();
  }, [dialogOnly, openRequest]);

  const updatePack = async (packId, checked) => {
    const next = checked
      ? [...enabledPackIds, packId]
      : enabledPackIds.filter((id) => id !== packId);
    if (!next.length) {
      setPickerError(text(labels, 'avatarPackRequired'));
      return;
    }
    setPickerBusy(true);
    setPickerError('');
    setPickerNotice('');
    try {
      setEnabledPackIds(await setEnabledPacks(next));
    } catch (err) {
      setPickerError(String(err?.message || text(labels, 'avatarChangeFailed')));
    } finally {
      setPickerBusy(false);
    }
  };

  const shuffle = async () => {
    setPickerBusy(true);
    setPickerError('');
    setPickerNotice('');
    try {
      const updated = await reshuffleAutomatic();
      setPickerNotice(Object.keys(updated).length ? text(labels, 'avatarReshuffleDone') : text(labels, 'avatarNoAutomaticAvatars'));
    } catch (err) {
      setPickerError(String(err?.message || text(labels, 'avatarChangeFailed')));
    } finally {
      setPickerBusy(false);
    }
  };

  const renderPackCheckboxes = (list) => (
    <div className="avatar-pack-checklist">
      {list.map((pack) => (
        <label key={pack.id}>
          <input
            type="checkbox"
            checked={enabledPackIds.includes(pack.id)}
            onChange={(event) => void updatePack(pack.id, event.target.checked)}
          />
          <span>{packLabel(pack, locale)}</span>
        </label>
      ))}
    </div>
  );

  const renderPackTabs = (list, ariaLabel) => (
    <div className="avatar-pack-tabs" role="tablist" aria-label={ariaLabel}>
      {list.map((pack) => (
        <button
          key={pack.id}
          type="button"
          role="tab"
          aria-selected={activePack?.id === pack.id}
          data-ui-variant="quiet"
          onClick={() => setActivePackId(pack.id)}
        >
          {packLabel(pack, locale)}
        </button>
      ))}
    </div>
  );

  const picker = pickerOpen && typeof document !== 'undefined' ? createPortal(
    <div className="avatar-picker-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.currentTarget === event.target && !busy && !pickerBusy) closePicker();
    }}>
      <section className="avatar-picker-surface" role="dialog" aria-modal="true" aria-labelledby="avatar-picker-title">
        <div className="avatar-picker-heading">
          <h3 id="avatar-picker-title">{dialogOnly ? text(labels, 'avatarManagement') : text(labels, 'avatarPickerTitle')}</h3>
          <button type="button" data-ui-variant="quiet" disabled={busy || pickerBusy} onClick={closePicker}>
            {text(labels, 'avatarPickerClose')}
          </button>
        </div>

        <section className="avatar-mode-actions" aria-label={text(labels, 'avatarAppearance')}>
          <h4>{text(labels, 'avatarAppearance')}</h4>
          <div>
            <button type="button" data-ui-variant="secondary" disabled={busy || pickerBusy}
              onClick={() => inputRef.current?.click()}>{text(labels, 'avatarChangePhoto')}</button>
            <button type="button" data-ui-variant="quiet" disabled={busy || pickerBusy || !record || record.mode === 'auto'}
              onClick={() => void run(() => setMode('auto'))}>{text(labels, 'avatarUseAutomatic')}</button>
            <button type="button" data-ui-variant="quiet" disabled={busy || pickerBusy || record?.mode === 'initials'}
              onClick={() => void run(() => setMode('initials'))}>{text(labels, 'avatarUseInitials')}</button>
            <button type="button" data-ui-variant="quiet" disabled={busy || pickerBusy || record?.mode === 'none'}
              onClick={() => void run(() => setMode('none'))}>{text(labels, 'avatarNoAvatar')}</button>
          </div>
        </section>

        <fieldset className="avatar-pack-settings" disabled={busy || pickerBusy}>
          <legend>{text(labels, 'avatarPacks')}</legend>
          <p>{text(labels, 'avatarPacksHint')}</p>
          {userPacks.length ? (
            <>
              <p className="avatar-picker-hint" data-avatar-pack-group="system">{text(labels, 'avatarPacksSystem')}</p>
              {renderPackCheckboxes(systemPacks)}
              <p className="avatar-picker-hint" data-avatar-pack-group="user">{text(labels, 'avatarPacksUser')}</p>
              {renderPackCheckboxes(userPacks)}
            </>
          ) : renderPackCheckboxes(packs)}
          <button type="button" data-ui-variant="quiet" disabled={busy || pickerBusy} onClick={() => void shuffle()}>
            {text(labels, 'avatarReshuffle')}
          </button>
          <p className="avatar-picker-hint">{text(labels, 'avatarReshuffleHint')}</p>
        </fieldset>

        <section className="avatar-system-choice" aria-label={text(labels, 'avatarChooseFromPack')}>
          <h4>{text(labels, 'avatarChooseFromPack')}</h4>
          <div className="avatar-pack-tools">
            <label className="avatar-pack-tool">
              <input
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={async (event) => {
                  const files = Array.from(event.target.files || []);
                  event.target.value = '';
                  if (!files.length) return;
                  const name = window.prompt(text(labels, 'avatarPackNewPrompt'), '');
                  if (!name || !name.trim()) return;
                  await createPack(files, name);
                }}
              />
              <span>{text(labels, 'avatarPackNew')}</span>
            </label>
            {activePack && activePack.source === 'user' ? (
              <>
                <label className="avatar-pack-tool">
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    hidden
                    onChange={async (event) => {
                      const files = Array.from(event.target.files || []);
                      event.target.value = '';
                      if (!files.length) return;
                      await appendImages(activePack.id, files);
                    }}
                  />
                  <span>{text(labels, 'avatarPackAddImage')}</span>
                </label>
                <button
                  type="button"
                  className="avatar-pack-delete"
                  onClick={async () => {
                    const response = await fetch(`/api/avatar-packs/packs/${encodeURIComponent(activePack.id)}`, {
                      method: 'DELETE', credentials: 'same-origin',
                    });
                    if (!response.ok) {
                      setPickerError(text(labels, 'avatarPackFailed'));
                      return;
                    }
                    await refreshCatalogue();
                  }}
                >
                  {text(labels, 'avatarPackDelete')}
                </button>
              </>
            ) : null}
          </div>
          {userPacks.length ? (
            <>
              <p className="avatar-picker-hint" data-avatar-pack-group="system">{text(labels, 'avatarPacksSystem')}</p>
              {renderPackTabs(systemPacks, text(labels, 'avatarPacksSystem'))}
              <p className="avatar-picker-hint" data-avatar-pack-group="user">{text(labels, 'avatarPacksUser')}</p>
              {renderPackTabs(userPacks, text(labels, 'avatarPacksUser'))}
            </>
          ) : renderPackTabs(packs, text(labels, 'avatarChooseFromPack'))}
          <div className="avatar-option-grid" role="list">
            {activePack?.avatars?.map((avatar, index) => (
              <div key={avatar.id} className="avatar-option" role="listitem">
                <button
                  type="button"
                  className={record?.mode === 'system' && record.system_avatar_id === avatar.id ? 'is-selected' : ''}
                  disabled={busy || pickerBusy}
                  aria-label={`${packLabel(activePack, locale)} ${index + 1}`}
                  aria-pressed={record?.mode === 'system' && record.system_avatar_id === avatar.id}
                  onClick={() => void run(async () => {
                    await setSystemAvatar(avatar.id);
                    closePicker();
                  })}
                >
                  <img src={avatar.url} alt="" />
                </button>
                {activePack?.source === 'user' ? (
                  <button
                    type="button"
                    className="avatar-option-delete"
                    aria-label={`${text(labels, 'avatarDeleteImage')} ${index + 1}`}
                    disabled={busy || pickerBusy}
                    onClick={async () => {
                      const response = await fetch(`/api/avatar-packs/packs/${encodeURIComponent(activePack.id)}/avatars/${encodeURIComponent(avatar.id)}`, {
                        method: 'DELETE', credentials: 'same-origin',
                      });
                      if (!response.ok) {
                        setPickerError(text(labels, 'avatarPackFailed'));
                        return;
                      }
                      await refreshCatalogue();
                    }}
                  >
                    ×
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        </section>

{error ? <p className="avatar-picker-error" role="status">{error}</p> : null}
        {pickerError ? <p className="avatar-picker-error" role="status">{pickerError}</p> : null}
        {pickerNotice ? <p className="avatar-picker-notice" role="status">{pickerNotice}</p> : null}
      </section>
    </div>,
    document.body,
  ) : null;

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void run(() => upload(file));
          event.target.value = '';
        }}
      />
      {!dialogOnly ? <span className="avatar-controls">
        <button type="button" data-ui-variant="quiet" disabled={busy || pickerBusy}
          onClick={() => inputRef.current?.click()}>{text(labels, 'avatarChangePhoto')}</button>
        <button type="button" data-ui-variant="quiet" disabled={busy || pickerBusy}
          onClick={() => void openPicker()}>{text(labels, 'avatarChoose')}</button>
        <button type="button" data-ui-variant="quiet" disabled={busy || pickerBusy || !record || record.mode === 'auto'}
          onClick={() => void run(() => setMode('auto'))}>{text(labels, 'avatarUseAutomatic')}</button>
        <button type="button" data-ui-variant="quiet" disabled={busy || pickerBusy || record?.mode === 'initials'}
          onClick={() => void run(() => setMode('initials'))}>{text(labels, 'avatarUseInitials')}</button>
        <button type="button" data-ui-variant="quiet" disabled={busy || pickerBusy || record?.mode === 'none'}
          onClick={() => void run(() => setMode('none'))}>{text(labels, 'avatarNoAvatar')}</button>
        {error && !pickerOpen ? <span className="avatar-controls-error" role="status">{error}</span> : null}
      </span> : null}
      {picker}
    </>
  );
}
