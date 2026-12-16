import { useLayoutEffect, useRef } from 'react';

const obstacles = '.composer-field, .ticker-footer, .mobile-bottom-nav, .regular-navigation';
const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

export function useReadingDockPosition(slot, visible, id, placeHost) {
  const position = useRef(null);
  const drag = useRef(null);
  const move = useRef(null);
  useLayoutEffect(() => { position.current = null; }, [id]);
  useLayoutEffect(() => {
    const dock = slot.current?.parentElement;
    if (!visible || !dock) return;
    const area = dock.parentElement;
    const view = window.visualViewport;
    let blocks = [];
    function place(point = position.current) {
      const safe = area.getBoundingClientRect();
      const left = view?.offsetLeft ?? 0, top = view?.offsetTop ?? 0;
      let x = Math.max(safe.left, left), y = Math.max(safe.top, top);
      let right = Math.min(safe.right, left + (view?.width ?? window.innerWidth));
      let bottom = Math.min(safe.bottom, top + (view?.height ?? window.innerHeight));
      for (const block of blocks) {
        const r = block.getBoundingClientRect();
        if (!r.height || !r.width || getComputedStyle(block).visibility === 'hidden') continue;
        if (block.matches('.regular-navigation')) {
          if (r.left < right / 2) x = Math.max(x, r.right);
          else right = Math.min(right, r.left);
        } else if (r.top > y + dock.offsetHeight + 16) bottom = Math.min(bottom, r.top);
      }
      const width = Math.min(410, Math.max(0, right - x - 16));
      dock.style.width = width + 'px';
      const maxY = bottom - dock.offsetHeight - 8;
      dock.style.left = clamp(point?.x ?? (right + x - width) / 2, x + 8, right - width - 8) + 'px';
      dock.style.top = clamp(point?.y ?? maxY, y + 8, maxY) + 'px';
    }
    move.current = point => {
      place(point);
      const rect = dock.getBoundingClientRect();
      position.current = { x: rect.left, y: rect.top };
    };
    const resize = window.ResizeObserver && new window.ResizeObserver(() => place());
    resize?.observe(dock);
    resize?.observe(area);
    function refresh() {
      const next = [...document.querySelectorAll(obstacles)];
      for (const el of blocks) if (!next.includes(el)) resize?.unobserve(el);
      for (const el of next) if (!blocks.includes(el)) resize?.observe(el);
      blocks = next;
      place();
    }
    // Native fullscreen excludes outside controls from hit testing.
    const home = area.parentElement;
    function syncFullscreen() {
      const full = document.fullscreenElement;
      placeHost(area, full && !full.contains(home) && !area.contains(full) ? full : home);
      refresh();
    }
    syncFullscreen();
    document.addEventListener('fullscreenchange', syncFullscreen);
    const changes = new window.MutationObserver(records => {
      if (records.some(r => !area.contains(r.target) && (
        r.type === 'attributes' ? r.target.matches(obstacles) :
          [...r.addedNodes, ...r.removedNodes].some(el => el.matches?.(obstacles) || el.querySelector?.(obstacles))
      ))) refresh();
    });
    changes.observe(area.closest('.app') || document.body, {
      subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'class'],
    });
    // Page fullscreen is a body portal. Keep drag positions local to that visit.
    let pageFull = false, previous;
    function syncPage() {
      const active = Boolean(document.querySelector('body > .vd-page-fullscreen-shell'));
      if (active === pageFull) return;
      pageFull = active;
      if (active) {
        previous = position.current;
        if (dock.showPopover) {
          dock.setAttribute('popover', 'manual');
          dock.showPopover();
        }
      } else {
        dock.removeAttribute('popover');
        position.current = previous;
      }
      place();
    }
    const portals = new window.MutationObserver(syncPage);
    portals.observe(document.body, { childList: true });
    syncPage();
    const update = () => place();
    window.addEventListener('resize', update);
    view?.addEventListener('resize', update);
    view?.addEventListener('scroll', update);
    return () => {
      drag.current = move.current = null;
      document.removeEventListener('fullscreenchange', syncFullscreen);
      placeHost(area, home);
      resize?.disconnect();
      changes.disconnect();
      portals.disconnect();
      dock.removeAttribute('popover');
      if (pageFull) position.current = previous;
      window.removeEventListener('resize', update);
      view?.removeEventListener('resize', update);
      view?.removeEventListener('scroll', update);
    };
  }, [slot, visible, id, placeHost]);

  return {
    onPointerDown(e) {
      if (e.button !== 0 || !e.isPrimary) return;
      const rect = e.currentTarget.parentElement.getBoundingClientRect();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { id:e.pointerId, x:e.clientX - rect.left, y:e.clientY - rect.top };
    },
    onPointerMove(e) {
      const start = drag.current;
      if (start?.id === e.pointerId) move.current?.({ x:e.clientX - start.x, y:e.clientY - start.y });
    },
    onLostPointerCapture() { drag.current = null; },
    onKeyDown(e) {
      const delta = { ArrowLeft:[-24,0], ArrowRight:[24,0], ArrowUp:[0,-24], ArrowDown:[0,24] }[e.key];
      if (!delta) return;
      e.preventDefault();
      const rect = e.currentTarget.parentElement.getBoundingClientRect();
      move.current?.({ x:rect.left + delta[0], y:rect.top + delta[1] });
    },
  };
}
