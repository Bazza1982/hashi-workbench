import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { requestCommandCatalog } from './commandCatalogClient.js';
import {
  commandActionLine, filterCommandPanel, normalizeCommandCatalog,
} from './commandCatalogPolicy.js';
import { commandPanelFailureText, commandReceiptLines } from './commandPanelDispatchPolicy.js';
import { getCommandPanelText } from './commandPanelText.js';

function interpolate(template, values = {}) {
  return Object.entries(values)
    .reduce((result, [key, value]) => result.replaceAll(`{${key}}`, String(value ?? '')), String(template || ''));
}

/**
 * One command panel, driven entirely by HASHI's catalog.
 *
 * `panel="agent"` renders the per-Agent drawer inside a chat view;
 * `panel="global"` renders the instance-wide panel in the control panel. Both
 * send their command through the caller's existing dispatch path, so identity,
 * admission and secondary confirmation stay where they already were.
 */
export default function CommandPanel({
  open, panel = 'agent', agentId = '', language = 'en', scopeLabel = '',
  connectionId = '', connectionBusy = false,
  onRun, onClose, fetchCatalog = requestCommandCatalog, embedded = false,
}) {
  const text = getCommandPanelText(language);
  const titleId = useId();
  const dialogId = useId();
  const cancelRef = useRef(null);
  const openerRef = useRef(null);
  // What this panel currently speaks for: the connection it read the catalog
  // from. Everything on screen was answered by that instance, so a switch has
  // to discard it rather than let the next instance inherit it.
  const boundRef = useRef({ open: false, connectionId: '' });
  const connectionIdRef = useRef(connectionId);
  connectionIdRef.current = connectionId;
  const [status, setStatus] = useState('idle');
  const [model, setModel] = useState(null);
  const [reason, setReason] = useState('');
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [previewKey, setPreviewKey] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const [input, setInput] = useState(null);
  const [inputText, setInputText] = useState('');
  const [notice, setNotice] = useState({ tone: '', text: '' });
  // The instance panel has no chat of its own, so it shows the answer here.
  const [receipt, setReceipt] = useState([]);

  const scopeText = panel === 'global' ? text.commandPanelScopeGlobal : text.commandPanelScopeAgent;

  useEffect(() => {
    if (!open) {
      boundRef.current = { open: false, connectionId: '' };
      setStatus('idle'); setModel(null); setSearch(''); setNotice({ tone: '', text: '' });
      setCategoryId(''); setPreviewKey('');
      setConfirm(null); setInput(null); setInputText(''); setReceipt([]);
      return undefined;
    }
    // A different connection (or a first open) means everything held here came
    // from an instance this panel no longer speaks for, so drop it before
    // asking the current one: no stale button, confirmation or receipt may
    // survive a switch. A retry on the same connection keeps the search term.
    if (!boundRef.current.open || boundRef.current.connectionId !== connectionId) {
      setModel(null); setSearch(''); setNotice({ tone: '', text: '' });
      setCategoryId(''); setPreviewKey('');
      setConfirm(null); setInput(null); setInputText(''); setReceipt([]);
    }
    boundRef.current = { open: true, connectionId };
    if (connectionBusy) {
      // Mid-switch there is no connection this panel can act for yet. Showing
      // the previous instance's buttons here would be a claim nobody backs.
      setStatus('switching'); setReason('');
      return undefined;
    }
    let cancelled = false;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    setStatus('loading'); setReason('');
    fetchCatalog({ panel, agentId, locale: language }, controller ? { signal: controller.signal } : {})
      .then((result) => {
        if (cancelled) return;
        if (!result?.ok) {
          setStatus(result?.reason === 'unsupported' ? 'unsupported'
            : result?.reason === 'unenforced' ? 'unenforced' : 'unavailable');
          setReason(String(result?.reason || ''));
          return;
        }
        const normalized = normalizeCommandCatalog(result.payload, { panel, agentId, locale: language });
        if (!normalized.ok) {
          setStatus(normalized.reason === 'unsupported' ? 'unsupported'
            : normalized.reason === 'unenforced' ? 'unenforced'
              : normalized.reason === 'unavailable' ? 'unavailable' : 'invalid');
          setReason(String(normalized.detail || normalized.reason || ''));
          return;
        }
        setModel(normalized);
        setStatus('ready');
      })
      .catch((error) => {
        if (cancelled || error?.name === 'AbortError') return;
        setStatus('unavailable'); setReason(String(error?.code || ''));
      });
    return () => { cancelled = true; controller?.abort(); };
  }, [open, panel, agentId, language, attempt, connectionId, connectionBusy, fetchCatalog]);

  useEffect(() => {
    if (open) return undefined;
    const restore = openerRef.current;
    return () => { restore?.focus?.({ preventScroll: true }); };
  }, [open]);

  // Everything rendered below was answered by the connection bound when this
  // panel loaded it. On the very commit where the connection changes, that
  // answer is already stale, so the panel shows it is reloading instead of the
  // previous instance's buttons for one frame.
  const boundHere = boundRef.current.open && boundRef.current.connectionId === connectionId;
  const displayStatus = boundHere ? status : 'loading';

  const categories = useMemo(() => filterCommandPanel(model, search), [model, search]);
  const quick = useMemo(() => {
    if (!model?.quick?.length || search) return [];
    return model.quick;
  }, [model, search]);
  const shown = embedded && categoryId ? categories.filter(item => item.id === categoryId) : categories;
  const preview = embedded && previewKey ? shown.flatMap(category => category.actions)
    .find(action => action.key === previewKey) : null;

  const run = useCallback(async (command) => {
    if (typeof onRun !== 'function') return;
    // A command in flight belongs to the connection it was sent on. If the user
    // switches while it runs, its answer is not this panel's to show any more.
    const runConnection = connectionIdRef.current;
    const stillMine = () => connectionIdRef.current === runConnection;
    setPending(true);
    setNotice({ tone: '', text: '' });
    setReceipt([]);
    try {
      const result = await onRun(command);
      if (!stillMine()) return;
      setReceipt(panel === 'global' ? commandReceiptLines(result) : []);
      setNotice({ tone: 'success', text: text.commandPanelSent });
      setConfirm(null); setInput(null); setInputText('');
    } catch (error) {
      if (!stillMine()) return;
      const code = String(error?.code || '');
      // The dispatch path may have widened a typed refusal into a generic
      // `command_failed` while keeping the original code beside it. A panel
      // that can explain the refusal should do so, in both entry points —
      // the instance-wide panel dispatches through exactly that conversion.
      const reason = commandPanelFailureText(code)
        || commandPanelFailureText(String(error?.reasonCode || error?.details?.reasonCode || ''));
      setNotice({
        tone: 'error',
        text: reason ? text[reason]
          : code === 'command_no_dispatch_agent' ? text.commandPanelNoAgent
            : code === 'command_panel_busy' ? text.commandPanelBusy
              : code === 'command_panel_connection_switching' ? text.commandPanelSwitching
                : text.commandPanelFailed,
      });
    } finally {
      setPending(false);
    }
  }, [onRun, panel, text]);

  const choose = (action, opener) => {
    if (pending) return;
    openerRef.current = opener || null;
    if (action.requiresInput) {
      setInput(action); setInputText('');
      return;
    }
    if (action.danger) { setConfirm({ action, command: action.command }); return; }
    void run(action.command);
  };

  const selectAction = (action, opener) => {
    if (embedded) setPreviewKey(action.key);
    else choose(action, opener);
  };

  if (!open) return null;

  const dialog = confirm ? (
    <div className="command-panel-dialog-backdrop" onMouseDown={(event) => {
      if (event.currentTarget === event.target && !pending) setConfirm(null);
    }}>
      <section className="command-panel-dialog" role="alertdialog" aria-modal="true"
        aria-labelledby={`${dialogId}-danger`} onKeyDown={(event) => {
          if (event.key === 'Escape' && !pending) { event.preventDefault(); setConfirm(null); }
        }}>
        <h3 id={`${dialogId}-danger`}>{text.commandPanelDangerTitle}</h3>
        <p>{interpolate(text.commandPanelDangerBody, { command: confirm.command, scope: scopeText })}</p>
        <p className="command-panel-dialog-command"><code>{confirm.command}</code></p>
        <div className="command-panel-dialog-actions">
          <button type="button" data-ui-variant="secondary" disabled={pending}
            onClick={() => setConfirm(null)}>{text.commandPanelCancel}</button>
          <button type="button" data-ui-variant="danger" disabled={pending}
            onClick={() => void run(confirm.command)}>
            {pending ? text.commandPanelPending : text.commandPanelDangerConfirm}
          </button>
        </div>
      </section>
    </div>
  ) : input ? (
    <div className="command-panel-dialog-backdrop" onMouseDown={(event) => {
      if (event.currentTarget === event.target && !pending) { setInput(null); setInputText(''); }
    }}>
      <section className="command-panel-dialog" role="dialog" aria-modal="true"
        aria-labelledby={`${dialogId}-input`} onKeyDown={(event) => {
          if (event.key === 'Escape' && !pending) { event.preventDefault(); setInput(null); setInputText(''); }
        }}>
        <h3 id={`${dialogId}-input`}>{interpolate(text.commandPanelInputTitle, { command: input.command })}</h3>
        <p><code>{input.command}</code></p>
        <label className="command-panel-dialog-field">
          <span>{text.commandPanelInputLabel}</span>
          <input value={inputText} onChange={(event) => setInputText(event.target.value)}
            aria-describedby={`${dialogId}-hint`} disabled={pending} autoFocus />
        </label>
        <p id={`${dialogId}-hint`} className="command-panel-dialog-hint">{text.commandPanelInputHint}</p>
        <div className="command-panel-dialog-actions">
          <button type="button" data-ui-variant="secondary" disabled={pending}
            onClick={() => { setInput(null); setInputText(''); }} ref={cancelRef}>{text.commandPanelCancel}</button>
          <button type="button" data-ui-variant="primary" disabled={pending}
            onClick={() => {
              const line = commandActionLine(input, inputText);
              if (line === null) { setNotice({ tone: 'error', text: text.commandPanelInputLabel }); return; }
              if (input.danger) { setConfirm({ action: input, command: line }); setInput(null); return; }
              void run(line);
            }}>{pending ? text.commandPanelPending : text.commandPanelRun}</button>
        </div>
      </section>
    </div>
  ) : null;

  const body = displayStatus === 'switching' ? <div className="command-panel-notice" role="status">
    <strong>{text.commandPanelSwitchingTitle}</strong>
    <p>{text.commandPanelSwitching}</p>
  </div>
  : displayStatus === 'loading' ? <p role="status">{text.commandPanelLoading}</p>
    : displayStatus === 'unsupported' ? <div className="command-panel-notice" role="status">
      <strong>{text.commandPanelUnsupportedTitle}</strong>
      <p>{text.commandPanelUnsupportedBody}</p>
    </div>
    : displayStatus === 'unenforced' ? <div className="command-panel-notice" role="status">
      <strong>{text.commandPanelUnenforcedTitle}</strong>
      <p>{text.commandPanelUnenforcedBody}</p>
    </div>
    : displayStatus === 'unavailable' || displayStatus === 'invalid' ? <div className="command-panel-notice" role="alert">
      <p>{text.commandPanelUnavailable}</p>
      <button type="button" data-ui-variant="secondary"
        onClick={() => setAttempt((value) => value + 1)}>{text.commandPanelRetry}</button>
    </div>
    : <>
      <input type="search" className="command-panel-search" value={search}
        placeholder={text.commandPanelSearch} aria-label={text.commandPanelSearch}
        onChange={(event) => { setSearch(event.target.value); setCategoryId(''); setPreviewKey(''); }} />
      {embedded && categories.length > 1 ? <div className="command-categories">
        {[{ id: '', label: text.commandPanelAll }, ...categories].map(item => (
          <button type="button" key={item.id} data-ui-variant="quiet" aria-pressed={item.id === categoryId}
            onClick={() => { setCategoryId(item.id); setPreviewKey(''); }}>{item.label}</button>
        ))}
      </div> : null}
      <div className={embedded ? 'command-workspace' : 'command-contents'}>
      <div className="command-panel-scroll" key={categoryId}>
        {quick.length && !categoryId ? <section className="command-panel-section">
          <h3>{text.commandPanelQuick}</h3>
          <div className="command-panel-quick">
            {quick.map((action) => <button key={`quick-${action.key}`} type="button"
              data-ui-variant="secondary" disabled={pending}
              aria-pressed={embedded ? action.key === previewKey : undefined}
              onClick={(event) => selectAction(action, event.currentTarget)}>
              <span>{action.label}</span>
              {action.danger ? <span className="command-panel-badge">{text.commandPanelDanger}</span> : null}
            </button>)}
          </div>
        </section> : null}
        {shown.map((category) => <section className="command-panel-section" key={category.id}>
          {category.label ? <h3>{category.label}</h3> : null}
          <div className="command-panel-grid">
            {category.actions.map((action) => <button key={action.key} type="button"
              className={action.danger ? 'is-danger' : undefined} disabled={pending}
              data-ui-variant="quiet" title={action.command}
              aria-pressed={embedded ? action.key === previewKey : undefined}
              onClick={(event) => selectAction(action, event.currentTarget)}>
              <span className="command-panel-action-label">{action.label}</span>
              {embedded && action.danger ? <span className="command-panel-badge">{text.commandPanelDanger}</span> : null}
              <code>{action.command}</code>
            </button>)}
          </div>
        </section>)}
        {!categories.length ? <p role="status">{search ? text.commandPanelEmpty : text.commandPanelEmptyScope}</p> : null}
      </div>
      {embedded ? <aside className="command-preview">
        {preview ? <>
          <div>
            <strong>{preview.label}</strong>
            {preview.danger ? <span className="command-panel-badge">{text.commandPanelDanger}</span> : null}
            <code>{preview.command}</code>
            <small>{scopeLabel || scopeText}</small>
            {preview.description && preview.description !== preview.label ? <p>{preview.description}</p> : null}
          </div>
          <button type="button" disabled={pending} data-ui-variant={preview.danger ? 'danger' : 'primary'}
            onClick={(event) => choose(preview, event.currentTarget)}>{text.commandPanelExecute}</button>
        </> : <small>{text.commandPanelPreview}</small>}
      </aside> : null}
      </div>
    </>;

  function shell() {
    const surface = <section className={`command-panel${panel === 'global' ? ' is-global' : ''}${embedded ? ' is-embedded' : ''}`} role={embedded ? 'region' : 'dialog'}
        aria-modal={embedded ? undefined : 'true'} aria-labelledby={titleId} aria-busy={pending || displayStatus === 'loading'}
        onKeyDown={(event) => { if (event.key === 'Escape' && !pending && !confirm && !input) onClose?.(); }}>
        <header className="command-panel-heading">
          <div>
            <h2 id={titleId}>{panel === 'global' ? text.commandPanelGlobalTitle : text.commandPanelTitle}</h2>
            <p className="command-panel-scope">{scopeLabel || scopeText}</p>
          </div>
          <button type="button" data-ui-variant="quiet" aria-label={text.commandPanelClose}
            disabled={pending} onClick={() => onClose?.()}>×</button>
        </header>
        {body}
        {dialog}
        {receipt.length ? <section className="command-panel-receipt" aria-live="polite">
          <h3>{text.commandPanelResultTitle}</h3>
          {receipt.map((line, index) => <p key={`receipt-${index}`}>{line}</p>)}
        </section> : null}
        {notice.text ? <p className={`command-panel-notice is-${notice.tone}`}
          role={notice.tone === 'error' ? 'alert' : 'status'}>{notice.text}</p> : null}
      </section>;
    if (embedded) return surface;
    return <div className="command-panel-backdrop" onMouseDown={(event) => {
      if (event.currentTarget === event.target && !pending) onClose?.();
    }}>{surface}</div>;
  }

  return shell();
}
