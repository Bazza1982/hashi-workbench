import { useCallback, useEffect, useRef, useState } from 'react';

import { emitDebugUiEvent } from '../../uiObservability.js';
import { subscribeWorkbenchEvent } from '../workbench-runtime/workbenchEvents.js';
import { loadMinatoSurface } from './minatoApi.js';

function exceptionType(error) {
  const candidate = String(error?.constructor?.name || 'Error');
  return /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/.test(candidate) ? candidate : 'Error';
}

/**
 * The Operations Console is workspace-wide.
 *
 * It used to keep a per-project selection in storage; that selector is gone, so
 * the surface is always requested without a project rather than silently
 * honouring a project someone picked in an older build. It also asks for the
 * workspace by name: with exactly one project configured the server would
 * otherwise scope the read to that project and hide every unbound Canvas (and
 * its approvals) with no way back.
 */
export function useMinatoSurface() {
  const [manifest, setManifest] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const requestGeneration = useRef(0);
  const activeRequest = useRef(null);

  const refresh = useCallback(async ({ initial = false } = {}) => {
    const generation = requestGeneration.current + 1;
    requestGeneration.current = generation;
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    if (initial) setLoading(true);
    else setRefreshing(true);
    try {
      const next = await loadMinatoSurface('', { scope: 'workspace', signal: controller.signal });
      if (generation !== requestGeneration.current) return;
      setManifest(next);
      setError(null);
      emitDebugUiEvent('minato.surface.loaded', {
        view_count: next.views.length,
        module_count: Array.isArray(next.modules) ? next.modules.length : 0,
        module_definition_count: Array.isArray(next.module_definitions)
          ? next.module_definitions.length : 0,
        warning_count: next.warnings.length,
      });
    } catch (caught) {
      if (caught?.name === 'AbortError' || generation !== requestGeneration.current) return;
      setError(caught);
      emitDebugUiEvent('minato.surface.load_failed', {
        status: Number(caught?.status) || 0,
        exception_type: exceptionType(caught),
      });
    } finally {
      if (generation === requestGeneration.current) {
        setLoading(false);
        setRefreshing(false);
        activeRequest.current = null;
      }
    }
  }, []);

  // A load failure is a notice, not a state: dismissing it must not pretend the
  // surface loaded, so the next refresh (focus, invalidation) still reports.
  const dismissError = useCallback(() => setError(null), []);

  useEffect(() => {
    refresh({ initial: true });
    const onFocus = () => refresh();
    window.addEventListener('focus', onFocus);
    return () => {
      requestGeneration.current += 1;
      activeRequest.current?.abort();
      activeRequest.current = null;
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh]);

  useEffect(() => subscribeWorkbenchEvent([
    'minato.surface.invalidated',
    'canvas.events.reset',
  ], () => refresh(), {
    onOpen: ({ reconnected } = {}) => { if (reconnected) refresh(); },
  }), [refresh]);

  return {
    dismissError,
    error,
    loading,
    manifest,
    refresh,
    refreshing,
  };
}