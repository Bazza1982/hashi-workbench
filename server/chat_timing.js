const ID_SEGMENT = /\/[0-9a-f-]{8,}(?=\/|$)/giu;

/**
 * One chat turn spends its time in several gateway hops, and the run receipt
 * itself hides three of them: the instance identity read, the status probe that
 * runs just before admission, and the forwarded request. Collecting them under
 * one total made a slow send unattributable, so every hop keeps its own row
 * under the same client correlation id.
 *
 * A call whose hops were measured records a `total` row with
 * `includes_stages: true`; that row is excluded from `gatewayMs()` so the hops
 * are never counted twice.
 */
export function createChatTiming({ now = Date.now } = {}) {
  const calls = [];
  const route = (apiPath, method) => ({
    path: String(apiPath || '').replace(ID_SEGMENT, '/:id'),
    method: String(method || 'GET').toUpperCase(),
  });
  const milliseconds = value => Math.max(0, Math.round(Number(value) || 0));
  return {
    calls,
    /** A hop inside a forwarded call, measured where the hop actually happens. */
    stage({ stage, apiPath, method, ms } = {}) {
      const name = String(stage || '').slice(0, 40);
      if (!name) return;
      calls.push({ ...route(apiPath, method), stage: name, ms: milliseconds(ms) });
    },
    /** Wrap one forwarded call so its whole duration is recorded beside its hops. */
    begin(apiPath, method) {
      const startedAt = now();
      const mark = calls.length;
      return () => {
        const measured = calls.slice(mark).some(call => call.stage);
        calls.push({
          ...route(apiPath, method),
          stage: 'total',
          ms: milliseconds(now() - startedAt),
          ...(measured ? { includes_stages: true } : {}),
        });
      };
    },
    gatewayMs() {
      return calls.reduce((sum, call) => sum + (call.includes_stages ? 0 : call.ms), 0);
    },
  };
}
