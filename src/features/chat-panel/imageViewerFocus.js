import { useLayoutEffect, useRef } from 'react';

function visible(element) {
  if (!element?.isConnected || element.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  const style = element.ownerDocument.defaultView.getComputedStyle(element);
  return style.visibility !== 'hidden' && style.visibility !== 'collapse'
    && style.display !== 'none' && element.getClientRects().length > 0;
}

function topModal(panel) {
  const dialogs = [...panel.ownerDocument.querySelectorAll('[role="dialog"][aria-modal="true"]')].filter(visible);
  return dialogs.at(-1) === panel;
}

function controls(panel) {
  return [...panel.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')]
    .filter(element => element.tabIndex >= 0 && !element.matches(':disabled') && visible(element));
}

export function useImageViewerFocus(panelRef, { pinned, active }) {
  const openerRef = useRef(undefined);
  const epochRef = useRef(0);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!active || !panel) return undefined;
    const document = panel.ownerDocument;
    const epoch = ++epochRef.current;
    if (openerRef.current === undefined) openerRef.current = document.activeElement;
    panel.focus({ preventScroll: true });
    return () => {
      // StrictMode replays this effect before the microtask. A newly mounted
      // dialog or an intentional background focus must keep its own focus.
      queueMicrotask(() => {
        if (epochRef.current !== epoch) return;
        const focused = document.activeElement;
        const opener = openerRef.current;
        openerRef.current = undefined;
        if (focused && focused !== document.body && !panel.contains(focused)) return;
        if (visible(opener) && typeof opener.focus === 'function') opener.focus({ preventScroll: true });
      });
    };
  }, [active, panelRef]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!active || pinned || !panel) return undefined;
    const document = panel.ownerDocument;
    const contain = event => {
      if (topModal(panel) && !panel.contains(event.target)) panel.focus({ preventScroll: true });
    };
    const tab = event => {
      if (event.key !== 'Tab' || !topModal(panel)) return;
      const available = controls(panel);
      const focused = document.activeElement;
      const first = available[0], last = available.at(-1);
      if (!first || focused === panel || !panel.contains(focused)
          || (event.shiftKey ? focused === first : focused === last)) {
        event.preventDefault();
        event.stopPropagation();
        (event.shiftKey ? last : first)?.focus({ preventScroll: true });
        if (!first) panel.focus({ preventScroll: true });
      }
    };
    document.addEventListener('focusin', contain, true);
    document.addEventListener('keydown', tab, true);
    if (!panel.contains(document.activeElement) && topModal(panel)) panel.focus({ preventScroll: true });
    return () => {
      document.removeEventListener('focusin', contain, true);
      document.removeEventListener('keydown', tab, true);
    };
  }, [active, pinned, panelRef]);
}
