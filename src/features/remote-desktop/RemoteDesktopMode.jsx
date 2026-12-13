import { useEffect, useMemo, useRef, useState } from 'react';
import { createRemoteDesktopApi } from './remoteDesktopApi.js';
import { LOCAL_DESKTOP } from './remoteDesktopTargets.js';
import { RemoteDesktopClient } from './remoteDesktopClient.js';
import { resolveSupportedVideoDecoders } from './remoteDesktopVideoDecoder.js';
import { resolveTouchControls } from './remoteDesktopInputMode.js';
import { desktopDisplayPreferenceKey, stableDisplayOrder, normalizeDisplaySelection, readDisplaySelection, writeDisplaySelection } from './remoteDesktopDisplayPolicy.js';
import { desktopControlPlacementKey } from './remoteDesktopControlPlacement.js';
import RemoteDesktopSurface from './RemoteDesktopSurface.jsx';
import { ENGINE_TURBO_TILES, engineTiers, hudText } from './remoteDesktopEngine.js';
import RemoteDesktopDisplayPicker from './RemoteDesktopDisplayPicker.jsx';
import { REMOTE_DESKTOP_SHORTCUT_GROUPS, REMOTE_DESKTOP_QUICK_SHORTCUTS, remoteDesktopShortcut, sendRemoteDesktopShortcut } from './remoteDesktopShortcuts.js';
import { remoteDesktopErrorMessage, remoteDesktopText } from './remoteDesktopText.js';
import { RemoteDesktopFullscreenControls, RemoteDesktopFullscreenPortal, useRemoteDesktopFullscreen } from './remoteDesktopFullscreen.jsx';
import { emitDebugUiEvent } from '../../uiObservability.js';

// One place decides what a text-send receipt means, so the clipboard fallback
// cannot claim success where the typing path reports a refusal.
const textReceiptNotice = (result, text) => (result.status === 'partial'
  ? (result.unsent ? text.textPartiallySent : text.textUncertain)
  : result.refusal === 'desktop_text_multiline_unsupported' ? text.textTargetUnsupported
    : result.status === 'unknown' ? text.textUncertain : text.textNotSent);
import { MAX_TEXT_INPUT } from './remoteDesktopPolicy.js';
import { IME_LOCAL, IME_PASSTHROUGH, resolveImeMode } from './remoteDesktopIme.js';
import './remoteDesktop.css';

const localStorageOrNull = () => { try { return globalThis.localStorage; } catch { return null; } };

/** Keyboard path preference, remembered per connection. */
export function desktopImePreferenceKey(connectionId, connectionScope) {
  return `hashi.desktop.ime.${connectionScope || 'instance'}.${connectionId || 'none'}`;
}

/** A pulled picture becomes a data URL for the preview bar and the save link. */
function remoteClipboardDataUrl(item) {
  return `data:${item.mime || 'image/png'};base64,${item.imageBase64}`;
}

async function writeClipboardText(value) {
  const clipboard = globalThis.navigator?.clipboard;
  if (typeof clipboard?.writeText !== 'function') throw new Error('desktop_clipboard_unavailable');
  await clipboard.writeText(value);
}

async function writeClipboardImage(imageBase64, mime) {
  const clipboard = globalThis.navigator?.clipboard;
  if (typeof clipboard?.write !== 'function' || typeof globalThis.ClipboardItem !== 'function') throw new Error('desktop_clipboard_unavailable');
  const bytes = Uint8Array.from(globalThis.atob(imageBase64), character => character.charCodeAt(0));
  await clipboard.write([new globalThis.ClipboardItem({ [mime]: new Blob([bytes], { type: mime }) })]);
}

function clipboardImageItem(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('desktop_clipboard_unavailable'));
    reader.onload = () => {
      const url = String(reader.result || '');
      resolve({ kind: 'image', mime: blob.type || 'image/png', imageBase64: url.replace(/^data:[^,]*,/, '') });
    };
    reader.readAsDataURL(blob);
  });
}



export function RemoteDesktopEntry(props) {
  // This layout always drives the computer this Workbench runs on: opening the
  // remote desktop here means looking at this machine's own screens. Offering
  // another HASHI instance added a second hop and defaulted to an unreachable
  // peer, which hid the displays, engine tiers and HUD behind a connect error.
  return <RemoteDesktopMode {...props} connectionId={LOCAL_DESKTOP} connectionScope="installation" />;
}

export default function RemoteDesktopMode({ connectionId, connectionScope, language, mobile, readOnly, active = true, onBack, onOpenSettings }) {
  const text = remoteDesktopText(language);
  // The GPU tier is offered only when this browser really decodes one of the
  // codecs: a VideoDecoder constructor alone proves nothing.
  const [gpuVideoReady, setGpuVideoReady] = useState(false);
  useEffect(() => {
    let alive = true;
    resolveSupportedVideoDecoders().then(list => { if (alive) setGpuVideoReady(list.length > 0); }, () => {});
    return () => { alive = false; };
  }, []);
  // A device that still has a fine pointer is used with a mouse/trackpad even if
  // its screen also accepts touch, so it gets the desktop quick-action row.
  const finePointer = typeof window === 'undefined' || typeof window.matchMedia !== 'function'
    ? null
    : Boolean(window.matchMedia('(any-pointer: fine)').matches);
  const touchControls = resolveTouchControls({ mobile, finePointer });
  const pasteLabel = remoteDesktopShortcut('ctrl_v')?.label || 'Ctrl + V';
  const [state, setState] = useState({ targets: [], busy: true });
  const [diagnostics, setDiagnostics] = useState(null);
  const [refreshProfile, setRefreshProfile] = useState('auto'), [profileNotice, setProfileNotice] = useState(false);
const [resolution, setResolution] = useState('auto');
  const displayPreferenceKey = binding => desktopDisplayPreferenceKey(connectionId, connectionScope, binding);
  const controlPlacementKey = desktopControlPlacementKey(connectionId, connectionScope, state.session?.binding);
  const client = useMemo(() => new RemoteDesktopClient(createRemoteDesktopApi({ connectionId }), setState, {
    small: mobile,
    local: connectionId === LOCAL_DESKTOP,
    autoControl: true,
    selectDisplays: (displays, binding) => readDisplaySelection(localStorageOrNull(), displayPreferenceKey(binding), displays),
    onDisplaySelection: (displayIds, binding) => writeDisplaySelection(localStorageOrNull(), displayPreferenceKey(binding), displayIds),
    onProfileUnsupported: () => { setRefreshProfile('standard'); setProfileNotice(true); },
    onLifecycle: (event, details) => emitDebugUiEvent(`desktop.${event}`, details),
  }), [connectionId, connectionScope]);
  const [url, setUrl] = useState(''), [zoom, setZoom] = useState(1), [aim, setAim] = useState({ x:.5, y:.5 });
  const [typing, setTyping] = useState(false), [draft, setDraftState] = useState(''), [dragging, setDragging] = useState(false);
  const imePreferenceKey = desktopImePreferenceKey(connectionId, connectionScope);
  const [imeStored, setImeStored] = useState(() => {
    const storage = localStorageOrNull();
    try { return storage?.getItem(imePreferenceKey) || IME_PASSTHROUGH; } catch { return IME_PASSTHROUGH; }
  });
  const imeLocked = Boolean(state.meta?.windows_locked || state.meta?.secure_desktop || state.error === 'desktop_locked');
  const imeMode = resolveImeMode(imeStored, { blocked: imeLocked });
  const chooseImeMode = value => {
    const next = value === IME_LOCAL ? IME_LOCAL : IME_PASSTHROUGH;
    setImeStored(next);
    try { localStorageOrNull()?.setItem(imePreferenceKey, next); } catch { /* preference is optional */ }
    // Switching paths must not leave remote keys logically held.
    if (state.controlling) client.input({ kind: 'reset' });
  };
  const draftRef = useRef(draft);
  const setDraft = value => {
    const next = typeof value === 'function' ? value(draftRef.current) : value;
    draftRef.current = next;
    setDraftState(next);
  };
  const [shortcutId, setShortcutId] = useState('enter');
  const [clipboardBusy, setClipboardBusy] = useState(false), [notice, setNotice] = useState(null);
  const setInputNotice = message => setNotice(message ? { message } : null);
  const [textSending, setTextSending] = useState(false), [shortcutSending, setShortcutSending] = useState(false);
  const [displayPickerOpen, setDisplayPickerOpen] = useState(false);
  const [clipboardItem, setClipboardItem] = useState(null);
  const [fileDrag, setFileDrag] = useState(false);
  const fileInput = useRef(null);
  const clipboardReadPending = useRef(false), textSendPending = useRef(false), shortcutPending = useRef(false), dragPending = useRef(false);
  const { root:fullscreenRoot, fullscreen, page:pageFullscreen, error:fullscreenError,
    viewport:fullscreenViewport, toggle:toggleFullscreen } = useRemoteDesktopFullscreen(client, () => { setDragging(false); setDisplayPickerOpen(false); });
  useEffect(() => { client.setRefreshProfile(refreshProfile); }, [client, refreshProfile]);

  const sessionId = state.session?.session_id || '';
  useEffect(() => {
    if (sessionId) void client.refreshEngineSupport();
  }, [client, sessionId]);
  useEffect(() => {
    client.start(!readOnly && Boolean(connectionId));
    client.setForeground(!document.hidden);
    const focus = () => { if (!document.hidden) client.resume('window_focus'); };
    const visibility = () => {
      client.setForeground(!document.hidden);
    };
    const blur = () => {
      client.resetInput('window_blur'); setDragging(false);
    };
    const pagehide = () => { void client.disconnect({ intentional:false, reason:'pagehide' }); };
    document.addEventListener('visibilitychange', visibility); window.addEventListener('blur', blur); window.addEventListener('focus', focus); window.addEventListener('pagehide', pagehide);
    return () => { client.dispose(); document.removeEventListener('visibilitychange', visibility); window.removeEventListener('blur', blur); window.removeEventListener('focus', focus); window.removeEventListener('pagehide', pagehide); };
  }, [client, readOnly, connectionId]);
  useEffect(() => {
    client.setActive(active);
    if (!active) setDragging(false);
  }, [client, active]);
  useEffect(() => {
    if (!state.blob) { setUrl(''); return; }
    const next = URL.createObjectURL(state.blob); setUrl(next); return () => URL.revokeObjectURL(next);
  }, [state.blob]);
  useEffect(() => { if (!state.controlling) setDragging(false); }, [state.controlling]);
  const inputReady = Boolean(state.controlling && !state.inputPaused);
  const errorMessage = remoteDesktopErrorMessage(text, state.error, state.errorDetail);
  const diagnosticsMessage = diagnostics
    ? remoteDesktopErrorMessage(text, diagnostics.error_code, { layer:diagnostics.layer })
    : '';
  const computerName = (state.targets?.length === 1 && state.targets[0].instance_id) || connectionId || text.unknownComputer;
  const connectionStatus = readOnly || !connectionId ? text.disconnected
    : state.error === 'desktop_locked' ? text.screenLocked
    : state.error && state.session && state.inputPaused ? text.reconnecting
      : state.error && !state.inputPaused ? text.connectionFailed
        : state.busy || (state.session && !state.blob && !state.frame) ? text.busy
          : state.session ? text.connected
            : state.targets?.length ? text.disconnected : text.noTargets;
  const click = button => { client.input({kind:'down', ...aim, button}); client.input({kind:'up', button}); };
  const displays = stableDisplayOrder(state.meta?.displays || state.session?.displays || []);
  const selectedDisplayIds = state.selectedDisplayIds?.length ? normalizeDisplaySelection(displays, state.selectedDisplayIds) : [];
  const selectionIntent = state.requestedDisplayIds?.length ? normalizeDisplaySelection(displays, state.requestedDisplayIds) : selectedDisplayIds;
  const changeView = displayIds => {
    const next = normalizeDisplaySelection(displays, displayIds);
    if (!next.length || (next.length === selectionIntent.length && next.every((id,index) => id === selectionIntent[index]))) return;
    setZoom(1); setDragging(false); void client.view(next);
  };
  const toggleDesktopFullscreen = () => { if (!fullscreen) setZoom(1); void toggleFullscreen(); };
  // Text and pictures go to the remote clipboard and are pasted there; a file is
  // written as CF_HDROP and never auto-pasted, so the user chooses where it lands.
  const sendClipboardPayload = async item => {
    if (clipboardReadPending.current) return;
    clipboardReadPending.current = true; setClipboardBusy(true); setInputNotice('');
    try {
      const result = item.kind === 'image'
        ? await client.sendClipboard({ kind: 'image', imageBase64: item.imageBase64, mime: item.mime, autoPaste: true })
        : await client.sendClipboard({ kind: 'text', text: item.text, autoPaste: true });
      if (result.status === 'sent') setInputNotice(text.clipboardSent);
      else if (result.reason === 'desktop_clipboard_unsupported' && item.kind === 'text') {
        // The local desktop has no clipboard bridge; keep the pre-existing
        // "type it on the remote" ability instead of dead-ending the button.
        const sent = await client.sendText(item.text);
        if (sent.status === 'confirmed') setInputNotice(text.clipboardSent);
        else {
          // The bridge refused the clipboard write, so report how the typing
          // fallback really ended and keep whatever the remote did not confirm.
          if (sent.unsent) setDraft(sent.unsent);
          setInputNotice(textReceiptNotice(sent, text));
        }
      }
      else setInputNotice(result.reason === 'desktop_clipboard_needs_control' ? text.clipboardNeedsControl : text.clipboardUnsupported);
    } finally {
      clipboardReadPending.current = false; setClipboardBusy(false);
    }
  };
  const sendLocalClipboard = async () => {
    if (clipboardReadPending.current) return;
    clipboardReadPending.current = true; setClipboardBusy(true); setInputNotice('');
    try {
      const clipboard = globalThis.navigator?.clipboard;
      let item = null;
      if (typeof clipboard?.read === 'function') {
        try {
          const entries = await clipboard.read();
          for (const entry of entries || []) {
            const type = (entry.types || []).find(value => value === 'image/png' || value === 'image/jpeg');
            if (!type) continue;
            item = await clipboardImageItem(await entry.getType(type));
            break;
          }
          for (const entry of entries || []) {
            if (item) break;
            if (!(entry.types || []).includes('text/plain')) continue;
            // Never trim: copied indentation and a trailing newline are the text.
            const value = await (await entry.getType('text/plain')).text();
            if (value) item = { kind: 'text', text: value };
          }
        } catch { item = null; }
      }
      if (!item && typeof clipboard?.readText === 'function') {
        try {
          const value = await clipboard.readText() || '';
          if (value) item = { kind: 'text', text: value };
        } catch { item = null; }
      }
      clipboardReadPending.current = false; setClipboardBusy(false);
      if (!item) { setTyping(true); setInputNotice(text.clipboardPasteHint); return; }
      await sendClipboardPayload(item);
    } catch {
      clipboardReadPending.current = false; setClipboardBusy(false);
      setTyping(true); setInputNotice(text.clipboardPasteHint);
    }
  };
  const sendDroppedFile = async file => {
    if (!file || clipboardReadPending.current) return;
    clipboardReadPending.current = true; setClipboardBusy(true); setInputNotice('');
    try {
      const result = await client.sendClipboardFile(file, { autoPaste: false });
      if (result.status === 'sent') setNotice({ fileSession: state.session });
      else setInputNotice(result.reason === 'desktop_clipboard_needs_control' ? text.clipboardNeedsControl : text.clipboardUnsupported);
    } finally {
      clipboardReadPending.current = false; setClipboardBusy(false);
    }
  };
  const pullRemoteClipboard = async () => {
    if (clipboardReadPending.current) return;
    clipboardReadPending.current = true; setClipboardBusy(true); setInputNotice(''); setClipboardItem(null);
    try {
      const result = await client.pullClipboard();
      if (result.status !== 'ok') {
        setInputNotice(result.reason === 'desktop_clipboard_needs_control' ? text.clipboardNeedsControl : text.clipboardUnsupported);
        return;
      }
      if (result.kind === 'text') {
        await writeClipboardText(result.text).catch(() => {});
        setClipboardItem({ kind: 'text', text: result.text });
        setInputNotice(text.clipboardPulled);
      } else if (result.kind === 'image') {
        const mime = result.mime || 'image/png';
        await writeClipboardImage(result.image_base64, mime).catch(() => {});
        setClipboardItem({ kind: 'image', imageBase64: result.image_base64, mime });
        setInputNotice(text.clipboardPulled);
      } else if (result.kind === 'files') {
        setClipboardItem({ kind: 'files', files: result.files || [] });
        setInputNotice(text.clipboardPulled);
      } else {
        setInputNotice(text.clipboardEmpty);
      }
    } finally {
      clipboardReadPending.current = false; setClipboardBusy(false);
    }
  };
  // Plain-HTTP LAN access cannot read the device clipboard, so a local Ctrl+V
  // captured on the surface is forwarded the same way a read would be.
  const capturePaste = event => {
    if (!inputReady) return;
    const data = event.clipboardData;
    if (!data) return;
    const picture = Array.from(data.items || []).find(entry => entry.kind === 'file' && String(entry.type).startsWith('image/'));
    const value = data.getData?.('text/plain') || '';
    if (!picture && !value) return;
    event.preventDefault();
    if (clipboardReadPending.current) return;
    if (picture) {
      const blob = picture.getAsFile?.();
      if (!blob) return;
      void clipboardImageItem(blob).then(sendClipboardPayload).catch(() => setInputNotice(text.clipboardUnavailable));
      return;
    }
    void sendClipboardPayload({ kind: 'text', text: value });
  };
  const stepDisplay = direction => {
    const anchor = selectionIntent.length === 1 ? selectionIntent[0]
      : (displays.find(row => row.primary) || displays[0])?.id;
    const index = displays.findIndex(row => row.id === anchor);
    const next = displays[(index + direction + displays.length) % displays.length];
    if (next) { setDisplayPickerOpen(false); changeView([next.id]); }
  };
  const displayPicker = <RemoteDesktopDisplayPicker client={client} session={state.session}
    displays={displays} selectedIds={selectionIntent} currentIds={selectedDisplayIds}
    preferenceKey={displayPreferenceKey(state.session?.binding)} displayRevision={state.meta?.display_revision || state.session?.display_revision}
    locked={Boolean(state.meta?.windows_locked || state.meta?.secure_desktop || state.error === 'desktop_locked')}
    active={active && !readOnly} open={displayPickerOpen} onOpenChange={setDisplayPickerOpen}
    onChange={changeView} text={text} mobile={touchControls} />;
  const primaryControls = <>
    <div className="vd-dock-nav">
      {displays.length > 1 ? <button type="button" aria-label={text.previousDisplay}
        onClick={() => stepDisplay(-1)}>‹</button> : null}
      {displayPicker}
      {displays.length > 1 ? <button type="button" aria-label={text.nextDisplay}
        onClick={() => stepDisplay(1)}>›</button> : null}
    </div>
    <div className="vd-dock-actions">
      <button type="button" disabled={!state.controlling} onClick={() => { client.input({kind:'reset'}); setTyping(v => !v); }}>{text.keyboard}</button>
      {!readOnly && state.session && !state.controlling
        ? <button type="button" disabled={state.busy} onClick={() => void client.acquire({ automatic:false })}>{text.control}</button>
        : null}
      <button type="button" disabled={!inputReady || clipboardBusy} onClick={() => void sendLocalClipboard()}>{clipboardBusy ? text.clipboardReading : text.pasteClipboard}</button>
    </div>
  </>;
  const secondaryControls = <>
    <span className="vd-clipboard-more">
      <button type="button" disabled={!inputReady || clipboardBusy} onClick={() => void pullRemoteClipboard()}>{text.pullClipboard}</button>
      <button type="button" disabled={!inputReady || clipboardBusy} onClick={() => fileInput.current?.click()}>{text.sendFile}</button>
    </span>
    <input ref={fileInput} className="vd-file-input" type="file" tabIndex={-1} aria-hidden="true"
      onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void sendDroppedFile(file); }} />
    <label className="vd-ime-picker">{text.imeMode}<select aria-label={text.imeMode} value={imeMode} disabled={imeLocked}
      onChange={e => chooseImeMode(e.target.value)} title={imeLocked ? text.imeUnavailable : text.imeHelp}>
      <option value={IME_PASSTHROUGH}>{text.imePassThrough}</option>
      <option value={IME_LOCAL} disabled={imeLocked}>{text.imeLocal}</option>
    </select></label>
    <label>{text.resolution}<select aria-label={text.resolution} value={resolution} title={text.resolutionHelp}
      onChange={e => { setResolution(e.target.value); client?.setMaxSize(e.target.value); }}>
      <option value="auto">{text.resolutionAuto}</option><option value="full">{text.resolutionFull}</option>
      <option value="hd">{text.resolutionHd}</option><option value="compact">{text.resolutionCompact}</option>
    </select></label>
    <label>{text.speed}<select value={refreshProfile} onChange={e => { setProfileNotice(false); setRefreshProfile(e.target.value); client.setRefreshProfile(e.target.value); }}>
      <option value="auto">{text.auto}</option><option value="economy">{text.economy}</option><option value="standard">{text.standard}</option><option value="smooth">{text.smooth}</option><option value="ultra_smooth">{text.ultraSmooth}</option>
    </select></label>
    {/* Offer the capture tiers negotiated for this session. */}
    <label>{text.engine}<select value={state.engine || 'classic'} onChange={e => client.setEngine(e.target.value)}>
      {engineTiers({
        turboTiles: state.engineSupport?.turboTiles === true,
        gpuVideo: gpuVideoReady === true && state.engineSupport?.gpuVideo === true
          && (state.transport === 'websocket' || state.session?.engine_modes?.includes('gpu_video')),
      }).map(tier => (
        <option key={tier.id} value={tier.id} disabled={!tier.available}>
          {tier.reserved ? text.engineReserved.replace('{tier}', String(tier.reserved)) : text[tier.label]}
        </option>
      ))}
    </select></label>
    {!state.engineSupport?.turboTiles ? <span className="vd-hint" role="status" data-engine-reason="turbo-unavailable">{text.engineCaptureNoTurbo}</span> : null}
    <span className="vd-hud" role="status" aria-live="off" title={text.engineHud}>
      {hudText(state.hud)}
    </span>
    <button type="button" onClick={() => setZoom(1)}>{text.fit}</button>
    <button type="button" disabled={!fullscreen} onClick={() => setZoom(z => Math.max(1,z-.5))} aria-label={text.zoom}>−</button>
    {fullscreen ? <span className="vd-zoom-value">{Math.round(zoom*100)}%</span> : null}
    <button type="button" disabled={!fullscreen} onClick={() => setZoom(z => Math.min(3,z+.5))} aria-label={text.zoom}>+</button>
    <button type="button" onClick={() => void client.reconnect()}>{text.reconnect}</button>
    <button type="button" onClick={() => void client.disconnect({ intentional:true, reason:'user_disconnect' })}>{text.disconnect}</button>
  </>;
  let engineFallback = text.engineFallback;
  if (typeof state.gpuFallbackReason === 'string') {
    const message = state.gpuFallbackReason === 'encoder_side_not_ready'
      ? text.engineEncoderUnavailable : text.engineGpuFallback;
    engineFallback = message.replace('{engine}', state.engine === ENGINE_TURBO_TILES ? text.engineTurbo : text.engineClassic);
  }
  const fileReceipt = Boolean(notice?.fileSession && notice.fileSession === state.session);
  const inputNotice = fileReceipt
    ? (touchControls ? text.clipboardFileSentTouch : text.clipboardFileSent)
    : notice?.message;
  const noticeItems = [
    state.requestedDisplayIds?.length ? <p className="vd-hint vd-view-pending" role="status" key="view-pending">
      {text.viewPending.replace('{screen}', state.requestedDisplayIds.map(id => text.screen + ' ' + (displays.findIndex(row => row.id === id) + 1)).join(', '))}
    </p> : null,
    state.viewError ? <p className="vd-hint vd-view-error" role="status" key="view-error">{state.viewError === 'desktop_outcome_unknown'
      ? text.viewUnknown : text.viewFailed + ' ' + remoteDesktopErrorMessage(text, state.viewError, state.errorDetail)}</p> : null,
    fullscreenError ? <div className="vd-error" role="alert" key="fullscreen-error">{text.fullscreenUnavailable}</div> : null,
    profileNotice ? <p className="vd-hint" role="status" key="profile-fallback">{text.profileFallback}</p> : null,
    state.engineNotice ? <p className="vd-hint" role="status" key="engine-fallback">{engineFallback}</p> : null,
    // Say plainly which path is in force: a local candidate window needs a
    // target that can host one, and a locked desktop cannot.
    imeLocked ? <p className="vd-hint vd-ime-locked" role="status" key="ime-locked">{text.imeUnavailable}</p>
      : imeMode === IME_LOCAL ? <p className="vd-hint vd-ime-local" role="status" key="ime-local">{text.imeLocalHint}</p> : null,
    inputNotice ? <p className="vd-hint" role="status" key="input-notice">{inputNotice}
      {fileReceipt && touchControls ? <button type="button" className="vd-inline-action"
        disabled={!inputReady || shortcutSending} onClick={() => runShortcut('ctrl_v')}>{pasteLabel}</button> : null}
    </p> : null,
    state.meta?.windows_locked ? <p className="vd-hint" role="status" key="locked-hint">{text.lockedHint}</p> : null,
  ].filter(Boolean);
  const notices = noticeItems.length ? <>{noticeItems}</> : null;
  const helpItems = [
    touchControls ? <p className="vd-hint" key="touch-hint">{text.touchHint}</p> : null,
  ].filter(Boolean);
  const help = helpItems.length ? <>{helpItems}</> : null;
  const touchButtons = touchControls ? <div className="vd-touch-controls">
    <button type="button" disabled={!inputReady} onClick={() => click('left')}>{text.left}</button>
    <button type="button" disabled={!inputReady} onClick={() => click('right')}>{text.right}</button>
    <button type="button" disabled={!inputReady} aria-pressed={dragging} onClick={() => {
      if (dragPending.current) return;
      dragPending.current = true;
      const starting = !dragging;
      const accepted = client.input(starting ? { kind: 'down', ...aim, button: 'left' } : { kind: 'up', button: 'left' }, outcome => {
        dragPending.current = false;
        if (starting) {
          if (outcome === 'confirmed') setDragging(true);
          else {
            setDragging(false);
            if (outcome === 'unknown') client.input({ kind: 'reset' });
            setInputNotice(outcome === 'unknown' ? text.textUncertain : text.textNotSent);
          }
        } else {
          setDragging(false);
          if (outcome !== 'confirmed') {
            client.input({ kind: 'reset' });
            setInputNotice(outcome === 'unknown' ? text.textUncertain : text.textNotSent);
          }
        }
      });
      if (!accepted) { dragPending.current = false; setDragging(false); }
    }}>{dragging ? text.dragEnd:text.drag}</button>
  </div> : null;
  const runShortcut = id => {
    if (shortcutPending.current) return;
    shortcutPending.current = true; setShortcutSending(true); setInputNotice('');
    void (async () => {
      try {
        const result = await sendRemoteDesktopShortcut(client, id);
        // The shortcut contract has no `unsent` field: `partial` already means a
        // key was pressed and the release could not be confirmed, so retrying
        // blindly could press it twice. Only a rejected shortcut proves that
        // nothing reached the target, which is the one case worth retrying.
        setInputNotice(result.status === 'confirmed' ? text.shortcutSent
          : result.status === 'rejected' ? text.textNotSent : text.textUncertain);
      } finally {
        shortcutPending.current = false; setShortcutSending(false);
      }
    })();
  };

  const textInput = typing ? <div className="vd-text-input"><label className="vd-text-compose">{state.meta?.windows_locked ? text.passwordHint : text.textHint}
    {state.meta?.windows_locked
      ? <input type="password" value={draft} maxLength={4096} onChange={e => setDraft(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} autoFocus />
      : <textarea value={draft} maxLength={MAX_TEXT_INPUT} onChange={e => setDraft(e.target.value)} autoFocus />}</label>
    <button type="button" disabled={!inputReady || !draft || textSending} onClick={() => {
      if (textSendPending.current || !draft) return;
      const submitted = draft;
      textSendPending.current = true; setTextSending(true); setInputNotice('');
      void (async () => {
        try {
          const result = await client.sendText(submitted);
          if (result.status === 'confirmed') {
            if (draftRef.current === submitted) setDraft('');
            setInputNotice('');
          } else {
            if (draftRef.current === submitted) setDraft(result.unsent);
            // Same order as the clipboard path: what was confirmed wins over
            // why the rest was refused.
            setInputNotice(textReceiptNotice(result, text));
          }
        } finally {
          textSendPending.current = false; setTextSending(false);
        }
      })();
    }}>{text.send}</button>
    <label className="vd-shortcut-picker"><span>{text.shortcuts}</span><select aria-label={text.shortcuts} value={shortcutId} onChange={event => setShortcutId(event.target.value)}>
      {REMOTE_DESKTOP_SHORTCUT_GROUPS.map(group => <optgroup key={group.labelKey} label={text[group.labelKey]}>
        {group.shortcuts.map(([id,label]) => <option key={id} value={id}>{label}</option>)}
      </optgroup>)}
    </select></label>
    <button type="button" disabled={!inputReady || shortcutSending} onClick={() => runShortcut(shortcutId)}>{text.sendShortcut}</button>
  </div> : null;
  // Desktop panel: one-click row for the actions a pointer user reaches for
  // constantly. Phones keep the on-screen mouse buttons instead.
  const quickButtons = touchControls ? null : <div className="vd-quick-actions" role="group">
    {REMOTE_DESKTOP_QUICK_SHORTCUTS.map(id => {
      const shortcut = remoteDesktopShortcut(id);
      if (!shortcut) return null;
      return <button type="button" key={id} className="vd-quick-action" disabled={!inputReady || shortcutSending}
        aria-label={shortcut.label} title={shortcut.label} onClick={() => runShortcut(id)}>{shortcut.label}</button>;
    })}
  </div>;
  const stageNotices = [
    state.error ? <div key="error" className={state.inputPaused ? 'vd-hint' : 'vd-error'} role={state.inputPaused ? 'status' : 'alert'}>{errorMessage}</div> : null,
    fullscreenError ? <div key="fullscreen" className="vd-error" role="alert">{text.fullscreenUnavailable}</div> : null,
  ].filter(Boolean);
  if (!active) return null;
  return <main className={`vd-mode${touchControls ? ' is-touch' : ''}`}>
    <div className="vd-heading"><h1>{text.title}</h1><span className="vd-connection" role="status"><strong>{computerName}</strong><span>{connectionStatus}</span></span>{state.session ? <button type="button" className="vd-fullscreen-toggle" data-ui-variant="quiet" aria-label={text.enterFullscreen} title={text.enterFullscreen} onClick={toggleDesktopFullscreen}><svg className="vd-heading-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 2H2v4M10 2h4v4M14 10v4h-4M2 10v4h4" /></svg><span className="vd-heading-label">{text.enterFullscreen}</span></button> : null}{onBack ? <button type="button" data-ui-variant="quiet" aria-label={text.back} title={text.back} onClick={onBack}><svg className="vd-heading-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M9 3L4 8l5 5M4 8h9" /></svg><span className="vd-heading-label">{text.back}</span></button> : null}</div>
    {!state.session ? <div className="vd-connection-panel">
      {state.error ? <p className="vd-error" role="alert">{errorMessage}</p> : null}
      <p>{readOnly || !connectionId ? text.disconnected : state.busy ? text.busy : state.error ? text.retryHint : state.targets?.length ? text.disconnected : text.noTargets}</p>
      <button type="button" disabled={state.busy || readOnly || !connectionId} onClick={() => void client.reconnect()}>{state.error ? text.retry : text.reconnect}</button>
      {state.error === 'desktop_sign_in_required' ? <button type="button" onClick={() => window.location.reload()}>{text.signIn}</button> : null}
      {(state.error === 'desktop_disabled' || state.error === 'desktop_settings_recovery_required') && onOpenSettings
        ? <button type="button" onClick={onOpenSettings}>{text.openSettings}</button> : null}
      {state.error ? <button type="button" onClick={() => {
        void fetch('/api/remotedesktop/status',{ cache:'no-store' }).then(response => response.json()).then(setDiagnostics)
          .catch(() => setDiagnostics({ error_code:'desktop_outcome_unknown' }));
      }}>{text.diagnostics}</button> : null}
      {diagnostics ? <p role="status">{diagnostics.preparing ? text.busy : diagnostics.ready ? text.connected
        : diagnosticsMessage}</p> : null}
    </div> : <RemoteDesktopFullscreenPortal active={pageFullscreen} mobile={touchControls} viewport={fullscreenViewport}>
    <div ref={fullscreenRoot} className={`vd-session${fullscreen ? ' is-immersive' : ''}`}>
      <div className="vd-stage" data-controlling={state.controlling ? 'true' : 'false'}
        onPaste={capturePaste}
        onDragOver={event => { if (!inputReady || !Array.from(event.dataTransfer?.types || []).includes('Files')) return; event.preventDefault(); setFileDrag(true); }}
        onDragLeave={() => setFileDrag(false)}
        onDrop={event => {
          if (!inputReady) return;
          const file = event.dataTransfer?.files?.[0];
          setFileDrag(false);
          if (!file) return;
          event.preventDefault();
          void sendDroppedFile(file);
        }}>
        <RemoteDesktopSurface url={url} frame={state.frame} meta={state.meta} client={client} controlling={state.controlling} paused={state.inputPaused} text={text} zoom={zoom} imeMode={imeMode} fullscreen={fullscreen} aim={aim} onAim={setAim} onReset={() => setDragging(false)} dragActive={dragging} />
        {stageNotices.length ? <div className="vd-stage-notices">{stageNotices}</div> : null}
        {fileDrag ? <div className="vd-drop-hint" role="status">{text.dropHint}</div> : null}
        {clipboardItem ? <div className="vd-clipboard-card" role="status">
          {clipboardItem.kind === 'image' ? <>
            <img alt="" src={remoteClipboardDataUrl(clipboardItem)} />
            <a className="vd-clipboard-save" download={`remote-clipboard${clipboardItem.mime === 'image/jpeg' ? '.jpg' : '.png'}`}
              href={remoteClipboardDataUrl(clipboardItem)}>{text.save}</a>
          </> : clipboardItem.kind === 'text' ? <>
            <span className="vd-clipboard-text">{clipboardItem.text.slice(0, 160)}</span>
            <button type="button" onClick={() => void writeClipboardText(clipboardItem.text)
              .then(() => setInputNotice(text.clipboardPulled)).catch(() => setInputNotice(text.clipboardUnavailable))}>{text.copy}</button>
          </> : <span className="vd-clipboard-text">{text.clipboardFiles}</span>}
          <button type="button" onClick={() => setClipboardItem(null)}>{text.dismiss}</button>
        </div> : null}
        <RemoteDesktopFullscreenControls text={text} primary={primaryControls} secondary={secondaryControls}
          notices={notices} help={help} quick={quickButtons} touch={touchButtons} input={textInput}
          keepOpen={typing || displayPickerOpen || Boolean(state.requestedDisplayIds?.length)}
          attention={state.viewError || profileNotice || state.meta?.windows_locked || fullscreenError || (fullscreen && state.error)}
          menuOpen={displayPickerOpen}
          initialOpen={!touchControls}
          placementKey={controlPlacementKey}
          storage={localStorageOrNull()}
          fullscreen={fullscreen}
          dragActive={dragging}
          tone={state.error && state.error !== 'desktop_locked' || state.viewError ? 'error' : state.inputPaused ? 'idle' : state.controlling ? 'live' : 'ok'}
          onExit={toggleDesktopFullscreen} onCollapse={() => { setTyping(false); setDisplayPickerOpen(false); }}
          onInteract={() => { client.input({kind:'reset'}); setDragging(false); }} />
      </div>
    </div></RemoteDesktopFullscreenPortal>}
  </main>;
}
