import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { filterCommandMenu, mergeLocalCommandCatalogue } from './commandMenuPolicy.js';
import { telegramMirrorLocalCommand } from './telegramMirrorPolicy.js';
import { useCommandMenuContext } from './CommandMenuContext.jsx';

export default forwardRef(function CommandPicker({ agentId, open, query, blocked, blockedReason, onPick, onOptionMouseDown, onClose, ui, mirrorState, localCommands = [] }, ref) {
  const context = useCommandMenuContext();
  const [commands, setCommands] = useState([]);
  const [status, setStatus] = useState('loading');
  const [selection, setSelection] = useState(0);
  const [search, setSearch] = useState('');
  const listRef = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    setStatus('loading'); setSearch(''); setCommands([]);
    if (!context?.onAction || !context.connectionId) { setStatus('unavailable'); return undefined; }
    context.onAction(agentId, { op: 'catalogue' }).then((result) => {
      if (cancelled) return;
      if (![1, 2].includes(result.command_ui_version) || !Array.isArray(result.commands)) {
        setStatus('unavailable'); return;
      }
      setCommands(result.commands); setStatus('ready');
    }).catch(() => { if (!cancelled) setStatus('unavailable'); });
    return () => { cancelled = true; };
  }, [open, agentId, context?.connectionId, context?.language, context?.onAction]);
  const mergedCommands = useMemo(() => mergeLocalCommandCatalogue(
    commands, telegramMirrorLocalCommand(ui, mirrorState), ...localCommands,
  ), [commands, ui, mirrorState, localCommands]);
  const filtered = useMemo(() => filterCommandMenu(mergedCommands, search || query), [mergedCommands, search, query]);
  const enabled = useMemo(() => filtered.filter((item) => item.enabled === true), [filtered]);
  useEffect(() => setSelection(0), [query, search, commands]);
  useEffect(() => {
    if (open) listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [selection, open]);
  const handleKeyDown = (event) => {
      if (!open || event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229) return false;
      if (event.key === 'Escape') { event.preventDefault(); onClose(); return true; }
      if (event.key === 'Enter' && !event.shiftKey) {
        if (blocked || !enabled.length) return false;
        event.preventDefault();
        onPick(enabled[Math.min(selection, enabled.length - 1)].name);
        return true;
      }
      if (blocked || !enabled.length) return false;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setSelection((value) => (value + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length);
        return true;
      }
      return false;
  };
  useImperativeHandle(ref, () => ({ handleKeyDown }), [open, blocked, enabled, onPick, onClose, selection]);
  if (!open) return null;
  return <div className="command-picker" aria-label={ui.commandMenu}>
    <div className="command-picker-heading">
      <strong>{ui.commandMenu}</strong>
      <button type="button" data-ui-variant="quiet" onClick={onClose} aria-label={ui.commandMenuClose}>×</button>
    </div>
    <input type="search" onKeyDown={handleKeyDown} value={search} onChange={(event) => setSearch(event.target.value)}
      aria-label={ui.commandMenuSearch} placeholder={ui.commandMenuSearch} />
    {blocked ? <p role="status">{blockedReason === 'busy' ? ui.commandMenuBusy : ui.commandMenuDraft}</p> : null}
    {status !== 'ready' ? <p role="status">{status === 'loading' ? ui.commandMenuLoading : ui.commandMenuUnavailable}</p> : null}
    <div ref={listRef} className="command-picker-options" role="listbox" aria-label={ui.commandMenu}>
      {filtered.map((command) => <button key={command.name} type="button" role="option"
        aria-selected={command.name === enabled[selection]?.name} data-ui-variant="quiet"
        disabled={blocked || command.enabled !== true}
        onMouseDown={onOptionMouseDown} onClick={() => onPick(command.name)} title={command.usage || `/${command.name}`}>
        <code>/{command.name}</code><span>{command.description}</span>
      </button>)}
      {status === 'ready' && !filtered.length ? <p>{ui.commandMenuEmpty}</p> : null}
    </div>
  </div>;
});
