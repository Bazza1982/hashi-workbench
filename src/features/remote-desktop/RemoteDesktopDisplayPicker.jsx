import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useMonitorPreviews } from './useMonitorPreviews.js';
import { readDisplayAliases, writeDisplayAlias } from './remoteDesktopDisplayPolicy.js';
import { remoteDesktopErrorMessage } from './remoteDesktopText.js';
const storageOrNull = () => { try { return globalThis.localStorage; } catch { return null; } };
const MENU_GAP = 6, MENU_MARGIN = 8, MENU_MAX_WIDTH = 570, MENU_MIN_WIDTH = 240;

/** Viewport intersected with every clipping ancestor, so the stage cannot cut the menu. */
function visibleBounds(node) {
  let left = 0, top = 0, right = window.innerWidth, bottom = window.innerHeight;
  for (let element = node?.parentElement; element; element = element.parentElement) {
    const style = window.getComputedStyle(element);
    if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
    const box = element.getBoundingClientRect();
    left = Math.max(left, box.left); top = Math.max(top, box.top);
    right = Math.min(right, box.right); bottom = Math.min(bottom, box.bottom);
  }
  return { left, top, right, bottom, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

function menuPlacement(anchor, bounds) {
  const rect = anchor.getBoundingClientRect();
  const width = Math.round(Math.max(MENU_MIN_WIDTH, Math.min(MENU_MAX_WIDTH, bounds.width - MENU_MARGIN * 2)));
  const below = bounds.bottom - rect.bottom - MENU_GAP - MENU_MARGIN;
  const above = rect.top - bounds.top - MENU_GAP - MENU_MARGIN;
  const up = below < 280 && above > below;
  const maxHeight = Math.max(160, Math.min(Math.round(bounds.height * .75), Math.round(up ? above : below)));
  const rtl = window.getComputedStyle(anchor).direction === 'rtl';
  const minLeft = bounds.left + MENU_MARGIN, maxLeft = Math.max(minLeft, bounds.right - MENU_MARGIN - width);
  const offset = rtl
    ? rect.right - Math.max(minLeft + width, Math.min(rect.right, bounds.right - MENU_MARGIN))
    : Math.max(minLeft, Math.min(rect.left, maxLeft)) - rect.left;
  return { up, maxHeight, width, rtl, offset: Math.round(offset) };
}

function DisplaySheet({ text, children, onClose }) {
  const dialog = useRef(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => { if (element.open) element.close(); };
  }, []);
  return <dialog ref={dialog} className="vd-display-menu vd-display-sheet"
    aria-label={text.chooseDisplay} onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => {
      if (event.target !== event.currentTarget) return;
      const box = event.currentTarget.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) onClose();
    }}>
    {children}
  </dialog>;
}

export default function RemoteDesktopDisplayPicker({
  client, session, displays, selectedIds, currentIds = selectedIds, preferenceKey, displayRevision, active, locked = false, open, onOpenChange, onChange, text, mobile,
}) {
  const { pictures, error } = useMonitorPreviews(client, {
    open, enabled: active && session?.preview_supported === true,
    sessionId: session?.session_id, displayRevision, displayIds: displays.map(row => row.id),
  });
  const root = useRef(null);
  const [menuLayout, setMenuLayout] = useState({ up:false, maxHeight:0, width:0, rtl:false, offset:0 });
  const idsKey = JSON.stringify(displays.map(row => row.id));
  const readAliases = () => readDisplayAliases(storageOrNull(), preferenceKey, displays);
  const [aliasState, setAliasState] = useState(() => ({ key:preferenceKey, idsKey, labels:readAliases() }));
  const [edit, setEdit] = useState(null);
  const aliases = aliasState.key === preferenceKey && aliasState.idsKey === idsKey ? aliasState.labels : readAliases();
  const editing = edit?.key === preferenceKey ? edit : null;
  useEffect(() => { setAliasState({key:preferenceKey,idsKey,labels:readAliases()}); setEdit(null); }, [preferenceKey, idsKey]);
  useEffect(() => { if (!open) setEdit(null); }, [open]);
  useLayoutEffect(() => {
    if (!open || mobile) return undefined;
    const anchor = root.current;
    if (!anchor) return undefined;
    const place = () => {
      const next = menuPlacement(anchor, visibleBounds(anchor));
      setMenuLayout(previous => previous.up === next.up && previous.maxHeight === next.maxHeight
        && previous.width === next.width && previous.rtl === next.rtl && previous.offset === next.offset
        ? previous : next);
    };
    place();
    // The dock can be dragged or nudged while the menu is open, so keep following the anchor.
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    const clipped = anchor.closest('.vd-stage') || anchor.parentElement;
    if (observer && clipped) observer.observe(clipped);
    // React positions the dock and its panel, so re-measure only after those writes land.
    // Listening to pointermove/keydown measured the previous frame and missed the final
    // snapped drop of a fast flick, leaving the menu placed for where the dock used to be.
    const moves = typeof MutationObserver === 'function' ? new MutationObserver(place) : null;
    for (const moved of [anchor.closest('.vd-dock'), anchor.closest('.vd-dock-panel')]) {
      if (moved) moves?.observe(moved, { attributes: true, attributeFilter: ['style'] });
    }
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      observer?.disconnect();
      moves?.disconnect();
    };
  }, [open, mobile, displays.length]);
  const selected = new Set(selectedIds), current = new Set(currentIds);
  const navigate = event => {
    if (!open || event.target.closest?.('input,textarea,select')) return;
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); onOpenChange(false);
      root.current?.querySelector('summary')?.focus({preventScroll:true}); return;
    }
    const steps = {ArrowLeft:-1,ArrowRight:1,ArrowUp:-2,ArrowDown:2};
    if (!Object.hasOwn(steps,event.key)) return;
    const cards = [...(root.current?.querySelectorAll('.vd-display-open') || [])];
    if (!cards.length) return;
    const index = cards.indexOf(event.target.closest?.('.vd-display-open'));
    event.preventDefault(); event.stopPropagation();
    cards[index < 0 ? 0 : (index + steps[event.key] + cards.length) % cards.length].focus({preventScroll:true});
  };
  const primary = displays.find(row => row.primary) || displays[0];
  const title = currentIds.length === 1
    ? text.screen + ' ' + (displays.findIndex(row => row.id === currentIds[0]) + 1)
      + (aliases[currentIds[0]] ? ' · ' + aliases[currentIds[0]] : '')
    : currentIds.length ? text.selectedDisplays.replace('{count}', currentIds.length) : text.busy;
  const choose = id => { onOpenChange(false); onChange([id]); };
  const rows = displays.filter(row => [row.x, row.y, row.width, row.height].every(Number.isFinite) && row.width > 0 && row.height > 0);
  const left = Math.min(...rows.map(row => row.x)), top = Math.min(...rows.map(row => row.y));
  const width = Math.max(...rows.map(row => row.x + row.width)) - left;
  const height = Math.max(...rows.map(row => row.y + row.height)) - top;
  const menu = <>
    <header className="vd-display-menu-header"><strong>{text.chooseDisplay} · {title}</strong>
      <button type="button" onClick={() => onOpenChange(false)} aria-label={text.closeDisplays}>×</button></header>
    <div className="vd-display-menu-body" onKeyDown={navigate}>
      {rows.length ? <svg className="vd-display-map" viewBox={[left - 20, top - 20, width + 40, height + 40].join(' ')}
        aria-label={text.physicalLayout}>
        {rows.map(row => {
          const index = displays.indexOf(row);
          return <g key={row.id} role="button" tabIndex={0} aria-label={text.displayPosition.replace('{number}', index + 1)}
            aria-pressed={current.has(row.id)} data-display-position={row.id}
            onClick={() => choose(row.id)} onKeyDown={event => {
              if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(row.id); }
            }}>
            <rect x={row.x + 8} y={row.y + 8} width={Math.max(1, row.width - 16)} height={Math.max(1, row.height - 16)}
              rx="35" vectorEffect="non-scaling-stroke" />
            <text x={row.x + row.width / 2} y={row.y + row.height / 2}
              textAnchor="middle" dominantBaseline="central" fontSize={Math.min(row.width, row.height) / 3}>{index + 1}</text>
          </g>;
        })}
      </svg> : null}
      <div className="vd-display-actions">
        <button type="button" onClick={() => onChange(displays.map(row => row.id))}>{text.allDisplays}</button>
        <button type="button" disabled={!primary} onClick={() => onChange([primary.id])}>{text.primaryOnly}</button>
      </div>
      <div className="vd-display-grid">
        {displays.map((row, index) => {
          const checked = selected.has(row.id), picture = pictures[row.id];
          return <article className="vd-display-card" key={row.id} data-current={current.has(row.id) || undefined}>
            <label><input type="checkbox" checked={checked} disabled={checked && selectedIds.length === 1}
              onChange={() => onChange(checked ? selectedIds.filter(id => id !== row.id) : [...selectedIds, row.id])} />
              <span>{index + 1} · {row.width}×{row.height}{row.primary ? ' · ' + text.primary : ''}</span>
            </label>
            <div className="vd-display-name"><span>{aliases[row.id] || (current.has(row.id) ? text.currentDisplay : '')}</span>
              <button type="button" aria-label={text.renameDisplay.replace('{number}',index + 1)}
                onClick={() => setEdit({key:preferenceKey,id:row.id,value:aliases[row.id] || '',error:false})}>✎</button></div>
            {editing?.id === row.id ? <form className="vd-display-rename" onSubmit={event => {
              event.preventDefault(); event.stopPropagation();
              try {
                writeDisplayAlias(storageOrNull(),preferenceKey,row.id,editing.value,displays);
                setAliasState({key:preferenceKey,idsKey,labels:readAliases()}); setEdit(null);
              } catch (error) {
                const reason = error.message === 'desktop_invalid_display_name' ? 'invalid'
                  : error.name === 'QuotaExceededError' ? 'full'
                    : error.name === 'SecurityError' ? 'blocked' : 'unavailable';
                setEdit({...editing,error:reason});
              }
            }}>
              <input aria-label={text.displayName.replace('{number}',index + 1)} maxLength={40} value={editing.value} autoFocus
                onChange={event => setEdit({...editing,value:event.target.value,error:false})}
                onKeyDown={event => { if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setEdit(null);} }} />
              <button type="submit">{text.saveDisplayName}</button>
              {editing.error ? <small role="alert">{editing.error === 'invalid' ? text.displayNameFailed : text.displayNameStorageErrors[editing.error]}</small> : null}
            </form> : null}
            <button type="button" className="vd-display-open" aria-label={text.viewDisplay.replace('{number}', index + 1)}
              onClick={() => choose(row.id)}>
              {picture ? <><img className="vd-display-thumbnail" src={'data:image/jpeg;base64,' + picture.jpeg}
                width={picture.width} height={picture.height} alt="" draggable={false} />
                <small className="vd-display-preview-age">{text.previewAge.replace('{seconds}',Math.max(0,Math.floor((performance.now()-picture.receivedAt)/1000)))}</small></>
                : <span className="vd-display-placeholder">{text.screen} {index + 1}</span>}
            </button>
          </article>;
        })}
      </div>
      <p className="vd-display-preview-hint" role="status">{locked ? text.previewLocked : session?.preview_supported !== true
        ? text.previewUnsupported : error ? <><span>{text.previewUnavailable}</span>{' '}
          <span>{error.code === 'desktop_outcome_unknown' ? text.previewReadUnknown : remoteDesktopErrorMessage(text,error.code,error.detail)}</span></> : text.previewHint}</p>
    </div>
  </>;
  return <details ref={root} className="vd-display-picker" onKeyDown={navigate}
    onKeyUp={event => { if(event.key === 'Escape') navigate(event); }} open={open} onToggle={event => onOpenChange(event.currentTarget.open)}>
    <summary><span>{title}</span><small>{text.displayTotal.replace('{count}', displays.length)}</small></summary>
    {open ? mobile ? <DisplaySheet text={text} onClose={() => onOpenChange(false)}>{menu}</DisplaySheet>
      : <div className={`vd-display-menu${menuLayout.up ? ' is-up' : ''}`}
        style={menuLayout.width ? {
          width: `${menuLayout.width}px`, maxHeight: `${menuLayout.maxHeight}px`,
          [menuLayout.rtl ? 'insetInlineEnd' : 'insetInlineStart']: `${menuLayout.offset}px`,
        } : undefined}>{menu}</div> : null}
  </details>;
}
