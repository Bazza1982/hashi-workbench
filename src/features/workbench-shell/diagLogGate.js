import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Client for the diagnostics log switch.
 *
 * The switch belongs to this page: any entry that serves it (this machine, the
 * LAN address, the tunnel) can flip it, and while it is on this page reads the
 * logs. Nothing else is needed - no sign-in, no second handle, no hidden port.
 * That is the server's rule too (`server/diag_logs.js`), so what the panel
 * shows is exactly what the server will do.
 */

export const DIAG_GATE_PATH = '/api/diag/gate';
export const DIAG_REFRESH_MS = 30_000;

const emptyGate = {
  enabled: false,
  remaining_seconds: null,
  can_toggle: false,
  can_read: false,
  logs_url: '',
  loading: false,
  saving: false,
  error_code: '',
};

function positiveIntegerOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : null;
}

function gateFromBody(body) {
  return {
    enabled: body?.enabled === true,
    remaining_seconds: body?.enabled === true ? positiveIntegerOrNull(body.remaining_seconds) : null,
    can_toggle: body?.can_toggle === true,
    can_read: body?.can_read === true,
    logs_url: typeof body?.access?.current_origin === 'string' && body.access.current_origin
      ? `${body.access.current_origin}${body.access.logs_path || '/api/diag/logs'}`
      : '',
    loading: false,
    saving: false,
    error_code: '',
  };
}

/** One sentence for the panel: what the switch is doing right now. */
export function diagGateStatusText(text, gate) {
  if (!text) return '';
  if (gate.loading) return text.diagGateLoading;
  if (gate.saving) return text.diagGateSaving;
  if (gate.error_code) return text.diagGateFailed;
  if (gate.enabled) {
    const minutes = gate.remaining_seconds ? Math.max(1, Math.ceil(gate.remaining_seconds / 60)) : null;
    return minutes ? text.diagGateRemaining.replace('{minutes}', String(minutes)) : text.diagGateOn;
  }
  return text.diagGateOff;
}

export async function readDiagLogGate({ fetchImpl = globalThis.fetch } = {}) {
  const response = await fetchImpl(DIAG_GATE_PATH, {
    method: 'GET',
    credentials: 'same-origin',
    headers: { accept: 'application/json' },
  });
  if (response.status === 404) return { ...emptyGate, can_toggle: false };
  if (!response.ok) throw Object.assign(new Error('diag_gate_unavailable'), { status: response.status });
  return gateFromBody(await response.json());
}

export async function writeDiagLogGate(enabled, { fetchImpl = globalThis.fetch } = {}) {
  const response = await fetchImpl(DIAG_GATE_PATH, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: enabled === true }),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const code = payload?.error || 'diag_gate_request_failed';
    throw Object.assign(new Error(code), { code, status: response.status });
  }
  return gateFromBody(payload);
}

export function useDiagLogGate({ read = readDiagLogGate, write = writeDiagLogGate, refreshMs = DIAG_REFRESH_MS } = {}) {
  const [gate, setGate] = useState({ ...emptyGate, loading: true });
  // Answers arrive out of order: a periodic read that left before the switch was
  // flipped can land after the flip's own answer and paint the panel back to the
  // old state. One counter settles it - a read that began before a save, or that
  // lands while a save is still running, is simply dropped and the save's answer
  // stands. Nothing is queued or retried; the next poll reads the truth anyway.
  const clock = useRef({ writes: 0, saving: false });
  const alive = useRef(true);

  useEffect(() => {
    // A React StrictMode mount runs setup, cleanup, setup: re-arming here (rather
    // than only disarming in the cleanup) keeps a remounted page from staying
    // "reading" for ever with every answer thrown away.
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const load = useCallback(async () => {
    const writesAtStart = clock.current.writes;
    const stale = () => !alive.current || clock.current.saving || clock.current.writes !== writesAtStart;
    try {
      const next = await read();
      if (!stale()) setGate(next);
    } catch {
      if (!stale()) setGate(previous => ({ ...previous, loading: false, error_code: 'diag_gate_unavailable' }));
    }
  }, [read]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!refreshMs) return undefined;
    const timer = setInterval(() => { void load(); }, refreshMs);
    return () => clearInterval(timer);
  }, [load, refreshMs]);

  const setEnabled = useCallback(async (enabled) => {
    clock.current.writes += 1;
    clock.current.saving = true;
    setGate(previous => ({ ...previous, saving: true, error_code: '' }));
    try {
      const next = await write(enabled === true);
      if (alive.current) setGate(next);
      return { ok: true, error: '' };
    } catch (error) {
      if (alive.current) {
        setGate(previous => ({ ...previous, saving: false, error_code: error?.code || 'diag_gate_request_failed' }));
      }
      return { ok: false, error: error?.code || 'diag_gate_request_failed' };
    } finally {
      clock.current.saving = false;
    }
  }, [write]);

  return { ...gate, setEnabled, reload: load };
}
