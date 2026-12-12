import { useCallback, useEffect, useRef, useState } from 'react';
import { DEFAULT_ANNOUNCEMENTS, normalizeAnnouncementMessages } from '../../../shared/announcement_contract.js';
import { startVisibleTaskPolling } from '../workbench-runtime/visiblePolling.js';

export const ANNOUNCEMENT_POLL_INTERVAL_MS = 60_000;

export function announcementBoardUrl(language) {
  const cleaned = typeof language === 'string' ? language.trim() : '';
  return cleaned ? `/api/announcements?lang=${encodeURIComponent(cleaned)}` : '/api/announcements';
}

function parseBoard(payload) {
  const board = payload?.board;
  if (!payload?.ok || board?.schema_version !== 1
      || !Number.isSafeInteger(board.revision) || board.revision < 0) throw new Error('invalid');
  const messages = normalizeAnnouncementMessages(board.messages);
  if (JSON.stringify(messages) !== JSON.stringify(board.messages)) throw new Error('invalid');
  return { revision: board.revision, messages };
}

export function useAnnouncementBoard({ pollInterval = ANNOUNCEMENT_POLL_INTERVAL_MS, enabled = true, language = '' } = {}) {
  const [state, setState] = useState(() => ({
    messages: [...DEFAULT_ANNOUNCEMENTS], revision: null, loading: true, error: '',
  }));
  const sequence = useRef(0);
  const stateRef = useRef(state);
  stateRef.current = state;
  const mounted = useRef(false);

  const reload = useCallback(async () => {
    const request = ++sequence.current;
    try {
      const response = await fetch(announcementBoardUrl(language), { cache: 'no-store' });
      if (!response.ok) throw new Error('unavailable');
      const board = parseBoard(await response.json());
      if (!mounted.current || request !== sequence.current
          || (stateRef.current.revision !== null && board.revision < stateRef.current.revision)) {
        return { ok: false, code: 'unavailable' };
      }
      setState({ ...board, loading: false, error: '' });
      return { ok: true, board };
    } catch {
      if (mounted.current && request === sequence.current) {
        setState(previous => ({ ...previous, loading: false, error: 'unavailable' }));
      }
      return { ok: false, code: 'unavailable' };
    }
  }, [language]);

  const save = useCallback(async (messages, expectedRevision) => {
    try {
      const response = await fetch('/api/announcements', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expected_revision: expectedRevision, messages }),
      });
      if (response.status === 409) {
        void reload();
        return { ok: false, code: 'conflict' };
      }
      if (response.status === 400 || response.status === 413) return { ok: false, code: 'invalid' };
      if (!response.ok) return { ok: false, code: 'uncertain' };
      const board = parseBoard(await response.json());
      sequence.current += 1;
      if (mounted.current) setState({ ...board, loading: false, error: '' });
      return { ok: true, board };
    } catch {
      return { ok: false, code: 'uncertain' };
    }
  }, [reload]);

  useEffect(() => {
    mounted.current = true;
    const stop = enabled ? startVisibleTaskPolling(reload, pollInterval, { label: 'announcements' }) : () => {};
    return () => {
      mounted.current = false;
      sequence.current += 1;
      stop();
    };
  }, [enabled, pollInterval, reload]);

  return { ...state, reload, save };
}
