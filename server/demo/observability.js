/** No content, credentials, paths, IPs, exception strings or arbitrary properties. */
export function makeDemoObserver(sink = line => process.stdout.write(line + '\n')) {
  return ({ event, status, durationMs, bytes = 0 }) => {
    if (!['request', 'ready', 'shutdown'].includes(event)) return;
    sink(JSON.stringify({ component: 'workbench-demo', event,
      status: Number.isInteger(status) ? status : 0,
      duration_ms: Number.isFinite(durationMs) ? Math.round(durationMs) : 0,
      bytes: Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : 0 }));
  };
}
