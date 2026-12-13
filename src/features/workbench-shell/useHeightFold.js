import { useCallback, useEffect, useState } from 'react';

/**
 * Fold the chrome on short windows and keep following the window afterwards.
 * Crossing the breakpoint hands control back to the default (folded below the
 * line, open above it); a manual toggle inside the same regime survives a
 * resize, so a short window can still be expanded on demand.
 */
export const SHORT_WINDOW_HEIGHT = 640;

export function useHeightFold(breakpoint = SHORT_WINDOW_HEIGHT) {
  const [fold, setFold] = useState(() => ({
    short: typeof window === 'undefined' ? false : window.innerHeight < breakpoint,
    manual: null,
  }));

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onResize = () => setFold((prev) => {
      const short = window.innerHeight < breakpoint;
      if (short === prev.short) return prev;
      return { short, manual: null };
    });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [breakpoint]);

  const open = fold.manual === null ? !fold.short : fold.manual;
  const setOpen = useCallback((next) => {
    setFold((prev) => {
      const current = prev.manual === null ? !prev.short : prev.manual;
      const value = typeof next === 'function' ? next(current) : next;
      return { ...prev, manual: value };
    });
  }, []);

  return [open, setOpen, fold.short];
}
