import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { DemoController } from './demoController.js';
import { DemoMessage } from './DemoMessage.jsx';
import { DEFAULT_DEMO_PROFILE, detectDemoLocale, getDemoText, LANGUAGES, retentionText } from './demoText.js';
import { loadDemoProfile } from './demoProfileClient.js';
import { TERMINAL } from '../../../shared/demo_protocol.js';
import { distanceFromLatest, LATEST_TOLERANCE } from '../chat-panel/conversationScrollPolicy.js';
import AttachmentMenu from '../chat-panel/AttachmentMenu.jsx';
import ComposerIcon from '../chat-panel/ComposerIcon.jsx';

function preference(key, fallback, allowed) {
  try { const value = localStorage.getItem('hashi-demo-' + key); return allowed.includes(value) ? value : fallback; } catch { return fallback; }
}
function savePreference(key, value) { try { localStorage.setItem('hashi-demo-' + key, value); } catch {} }
export default function DemoApp() {
  const [controller] = useState(() => new DemoController());
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [language, setLanguage] = useState(() => preference('language', detectDemoLocale(navigator.languages), Object.keys(LANGUAGES)));
  const [theme, setTheme] = useState(() => preference('theme', 'bright', ['bright', 'dark', 'cli']));
  const [profile, setProfile] = useState(DEFAULT_DEMO_PROFILE);
  const [menu, setMenu] = useState(false), [away, setAway] = useState(false);
  const menuRef = useRef(null), menuButton = useRef(null), chatRef = useRef(null), bottom = useRef(true), composed = useRef(false), fileInput = useRef(null);
  const t = getDemoText(language, profile), view = state.views[state.activeId];
  const messages = view?.messages || [], draft = state.activeId ? view?.draft || '' : state.initialDraft;
  const attachments = state.activeId ? view?.attachments || [] : state.initialAttachments;
  const attachmentError = state.activeId ? view?.attachmentError : state.attachmentError;
  const composerRef = useRef(null);
  const running = view?.activity && !TERMINAL.has(view.activity.state);
  const error = state.error || view?.error;
  const blocked = !['initial', 'ready'].includes(state.phase) || state.sending || state.retry;
  const attachmentUi = {
    attachmentMenuLabel: t.attachmentMenu, uploadFiles: t.uploadFiles, attachFiles: t.uploadFiles,
    attachFolder: t.uploadFiles, folderRequiresDesktop: t.attachmentSelectionFailed,
    commandMenu: '', attachPathTitle: t.attachmentMenu,
  };
  useEffect(() => {
    void controller.start();
    let channel;
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel('hashi-demo-lifecycle');
      channel.onmessage = ({ data }) => { if (data?.type === 'ended' && data.epoch === controller.state.lease?.lease_epoch) controller.expire(); };
      controller.onEnded = epoch => channel.postMessage({ type: 'ended', epoch });
    }
    return () => { controller.onEnded = null; channel?.close(); controller.dispose(); };
  }, [controller]);
  useEffect(() => {
    let current = true;
    void loadDemoProfile().then(next => { if (current) setProfile(next); });
    return () => { current = false; };
  }, []);
  useEffect(() => { document.documentElement.lang = language; document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr'; document.title = t.title; }, [language, t.title]);
  useEffect(() => {
    if (!menu) return;
    // iOS Safari treats focusing a native select as a request to open it.
    // Focus the dialog so the user chooses which control to expand.
    menuRef.current?.focus({ preventScroll: true });
    const close = event => { if (!menuRef.current?.contains(event.target) && !menuButton.current?.contains(event.target)) setMenu(false); };
    const key = event => { if (event.key === 'Escape') { setMenu(false); menuButton.current?.focus(); } };
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', key); };
  }, [menu]);
  useLayoutEffect(() => { bottom.current = true; setAway(false); if (chatRef.current) chatRef.current.scrollTop = chatRef.current.scrollHeight; }, [state.activeId]);
  useLayoutEffect(() => {
    const node = chatRef.current;
    if (node && bottom.current) node.scrollTop = node.scrollHeight;
  }, [messages, view?.activity]);
  useEffect(() => {
    // Use visualViewport only for the page height; it never changes transcript scroll position.
    const update = () => document.documentElement.style.setProperty('--demo-height', `${window.visualViewport?.height || window.innerHeight}px`);
    update(); window.visualViewport?.addEventListener('resize', update);
    return () => { window.visualViewport?.removeEventListener('resize', update); document.documentElement.style.removeProperty('--demo-height'); };
  }, []);
  const send = event => { event?.preventDefault(); if (!composed.current) void controller.send(language); };
  const addFiles = files => controller.addFiles(files);
  return <main className={`app view-simple theme-${theme} simple-mode simple-theme-${theme} lang-${language} demo-root`}>
    <div className="demo-brand">{profile.brand.primary}{profile.brand.accent && <> <span>{profile.brand.accent}</span></>}<small>{state.lease?.agent?.display_name || ''}</small></div>
    <div className="simple-menu-anchor">
      <button ref={menuButton} type="button" className="simple-menu-button" aria-label={menu ? t.close : t.menu} aria-expanded={menu} onClick={() => setMenu(v => !v)}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M5 7h14M5 12h14M5 17h14" /></svg>
      </button>
      {menu && <div className="simple-menu" ref={menuRef} role="dialog" aria-label={t.menu} tabIndex="-1">
        <label>{t.theme}<select aria-label={t.theme} value={theme} onChange={e => { setTheme(e.target.value); savePreference('theme', e.target.value); }}>{['bright', 'dark', 'cli'].map(x => <option key={x} value={x}>{t[x]}</option>)}</select></label>
        <label>{t.language}<select aria-label={t.language} value={language} onChange={e => { setLanguage(e.target.value); savePreference('language', e.target.value); }}>{Object.entries(LANGUAGES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
        {state.lease && state.phase === 'ready' && <>
          <label>{t.conversation}<select aria-label={t.conversation} value={state.activeId || ''} onChange={e => { void controller.select(e.target.value); setMenu(false); }}>{state.lease.sessions.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}</select></label>
          {state.config?.capabilities.new_session && <button type="button" disabled={state.creating || state.sending || state.lease.sessions.length >= state.config.limits.max_sessions} onClick={() => { void controller.newSession(t.newConversation); setMenu(false); }}>{t.newConversation}</button>}
        </>}
        {state.lease && <button type="button" disabled={state.ending} onClick={() => { void controller.end(); setMenu(false); }}>{t.endDemo}</button>}
      </div>}
    </div>
    <section className="simple-stage demo-stage">
      <section className="panel simple-panel demo-panel">
        {state.phase === 'expired' ? <div className="simple-empty-state"><h1>{t.expired}</h1>
          {state.lease ? <button disabled={state.ending} onClick={() => void controller.end()}>{t.endDemo}</button> : <button onClick={() => controller.again()}>{t.startAgain}</button>}
        </div> : messages.length ? <>
          <div ref={chatRef} className="demo-transcript" role="region" aria-label={t.conversation} tabIndex={0} onScroll={() => { bottom.current = distanceFromLatest(chatRef.current) <= LATEST_TOLERANCE; setAway(!bottom.current); }}>
            {view?.hasMore && <button onClick={() => { bottom.current = false; void controller.older(); }}>{t.older}</button>}
            {messages.map(message => <DemoMessage key={message.message_id} message={message} text={t} />)}
          </div>
          {(away || view?.historical) && <button className="demo-latest" onClick={() => { bottom.current = true; setAway(false); void controller.select(state.activeId); }}>{t.latest}</button>}
        </> : <div className="simple-empty-state"><h1>{t.welcome}</h1><p>{t.subtitle}</p></div>}
        <div className="demo-status" role="status" aria-live="polite">
          {['loading', 'bootstrapping'].includes(state.phase) ? t[state.phase] : running ? t[view.activity.state] : ''}
          {error && <span>{t[error] || t.demo_unavailable}</span>}
          {state.phase === 'unavailable' && <button onClick={() => void controller.start()}>{t.refresh}</button>}
          {state.retry && <button disabled={state.sending} onClick={() => void controller.send(language)}>{t.retry}</button>}
          {view?.error && state.phase === 'ready' && !state.retry && <button onClick={() => void controller.select(state.activeId)}>{t.refresh}</button>}
        </div>
        {state.phase !== 'expired' && <form className="demo-composer" onSubmit={send}
          onDrop={e => { e.preventDefault(); if (!blocked) addFiles(e.dataTransfer.files); }}
          onDragOver={e => { if (Array.from(e.dataTransfer?.types || []).includes('Files')) e.preventDefault(); }}>
          {!!attachments.length && <div className="attachments">
            {attachments.map(item => <div key={item.localId} className="attachment-chip">
              <span className="attachment-kind">{item.file.type.startsWith('image/') ? t.image : t.file}</span>
              <span className="attachment-name" title={item.file.name}>{item.file.name}</span>
              <button type="button" data-ui-variant="quiet" aria-label={t.removeAttachment.replace('{name}', item.file.name)}
                onClick={() => controller.removeAttachment(item.localId)}>×</button>
            </div>)}
          </div>}
          {attachments.some(item => item.previewUrl) && <div className="preview-grid">
            {attachments.filter(item => item.previewUrl).map(item => <img key={item.localId} src={item.previewUrl} alt={item.file.name} className="preview" />)}
          </div>}
          {attachmentError && <p className="attachment-error" role="alert">{t[attachmentError] || t.attachmentSelectionFailed}</p>}
          <div className="composer-field">
            <textarea ref={composerRef} value={draft} disabled={blocked} aria-label={t.placeholder} placeholder={t.placeholder} rows={1}
              onChange={e => controller.draft(e.target.value)}
              onCompositionStart={() => { composed.current = true; }} onCompositionEnd={() => { composed.current = false; }}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !composed.current && e.keyCode !== 229) send(e); }}
              onPaste={e => { const files = Array.from(e.clipboardData.files || []); if (files.length) { e.preventDefault(); addFiles(files); } }} />
          </div>
          <div className="controls-row">
            <input ref={fileInput} type="file" multiple hidden onChange={e => { addFiles(e.target.files); e.target.value = ''; }} />
            <div className="spacer" />
            <AttachmentMenu disabled={blocked || !state.config?.capabilities.uploads} nativePaths={false}
              onSelect={() => fileInput.current?.click()} ui={attachmentUi} simple />
            <button className="send simple-send" data-ui-variant="primary" type="submit"
              disabled={blocked || (!draft.trim() && !attachments.length)} aria-label={state.sending ? t.uploading : t.send}
              title={state.sending ? t.uploading : t.send}><ComposerIcon name="send" /></button>
            {running && state.config?.capabilities.cancel && <button type="button" className="stop-chat-request"
              data-ui-variant="danger" onClick={() => void controller.cancel()} aria-label={t.stop} title={t.stop}>
              <ComposerIcon name="stop" />
            </button>}
          </div>
        </form>}
        {state.config && <details className="demo-notice"><summary>{t.details}</summary><p>{retentionText(language, state.config.limits, profile)}</p></details>}
      </section>
    </section>
  </main>;
}
