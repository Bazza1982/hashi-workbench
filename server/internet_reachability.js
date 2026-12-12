import net from 'node:net';

export const DEFAULT_INTERNET_PROBE_INTERVAL_MS = 30_000;
export const DEFAULT_INTERNET_PROBE_TIMEOUT_MS = 2_500;
export const DEFAULT_TCP_PROBE_TARGETS = Object.freeze([
  Object.freeze({ host: '1.1.1.1', port: 443 }),
  Object.freeze({ host: '8.8.8.8', port: 443 }),
]);

function tcpConnectOnce(host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const socket = net.createConnection({ host, port });
    const finish = (ok, err) => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      if (ok) resolve(true);
      else reject(err || new Error('tcp_probe_failed'));
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false, new Error('tcp_probe_timeout')));
    socket.once('error', (err) => finish(false, err));
  });
}

export async function probeTcpTargets(
  targets = DEFAULT_TCP_PROBE_TARGETS,
  timeoutMs = DEFAULT_INTERNET_PROBE_TIMEOUT_MS,
) {
  if (!Array.isArray(targets) || targets.length === 0) return false;
  try {
    await Promise.any(targets.map((target) => tcpConnectOnce(target.host, target.port, timeoutMs)));
    return true;
  } catch {
    return false;
  }
}

export async function probeHttpUrl(url, timeoutMs = DEFAULT_INTERNET_PROBE_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    await fetch(url, {
      method: 'HEAD',
      redirect: 'manual',
      signal: controller.signal,
    });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function createInternetReachabilityProbe(options = {}) {
  const envEnabled = process.env.HASHI_WORKBENCH_INTERNET_PROBE !== '0';
  const enabled = options.enabled !== undefined ? Boolean(options.enabled) : envEnabled;
  const probeUrl = String(
    options.probeUrl !== undefined
      ? options.probeUrl
      : (process.env.HASHI_WORKBENCH_INTERNET_PROBE_URL || ''),
  ).trim();
  const intervalMs = Number.isFinite(options.intervalMs) && options.intervalMs > 0
    ? options.intervalMs
    : DEFAULT_INTERNET_PROBE_INTERVAL_MS;
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : DEFAULT_INTERNET_PROBE_TIMEOUT_MS;
  const retryOnFailure = options.retryOnFailure !== false;
  const probeFn = typeof options.probe === 'function'
    ? options.probe
    : (probeUrl
      ? () => probeHttpUrl(probeUrl, timeoutMs)
      : () => probeTcpTargets(options.targets || DEFAULT_TCP_PROBE_TARGETS, timeoutMs));

  // Optimistic default so startup and local tests are not falsely marked offline
  // before the first probe settles.
  let reachable = true;
  let timer = null;
  let inFlight = null;

  async function runSingleAttempt() {
    try {
      return Boolean(await probeFn(timeoutMs));
    } catch {
      return false;
    }
  }

  async function checkNow() {
    if (!enabled) {
      reachable = true;
      return reachable;
    }
    if (inFlight) return inFlight;
    inFlight = (async () => {
      let ok = await runSingleAttempt();
      // Retry once before flipping true -> false to prevent single-packet blips.
      if (!ok && reachable && retryOnFailure) {
        ok = await runSingleAttempt();
      }
      reachable = ok;
      return reachable;
    })();
    try {
      return await inFlight;
    } finally {
      inFlight = null;
    }
  }

  function start() {
    if (!enabled || timer) return;
    void checkNow();
    timer = setInterval(() => {
      void checkNow();
    }, intervalMs);
    timer.unref?.();
  }

  function stop() {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  }

  function isReachable() {
    return reachable;
  }

  return {
    enabled,
    isReachable,
    checkNow,
    start,
    stop,
  };
}
