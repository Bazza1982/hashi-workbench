// On-demand capture requests (Blackboard M2).
//
// An Agent that wants to *see* the board asks for one picture of a board that is
// open right now. Only the page showing that board can read its pixels, so the
// request parks here until that page claims it and settles it with a result.
// Everything is per-process and short-lived: a request nobody claims expires and
// its caller is told the board is not open, instead of being handed a picture of
// something else (or an old one).

export const CAPTURE_TTL_MS = 20000;
export const CAPTURE_WAIT_MS = 5000;

const sameBoard = (record, blackboardId, instance) => record.blackboardId === blackboardId
  && String(record.instance || '').toLowerCase() === String(instance || '').toLowerCase();

// Returned by settle() when the request exists but belongs to another board or
// instance: the caller must refuse it rather than treat it as unknown.
export const CAPTURE_FOREIGN = Object.freeze({ foreign: true });

export function createCaptureRequests({ ttlMs = CAPTURE_TTL_MS, now = () => Date.now() } = {}) {
  const requests = new Map();
  const waiting = new Map();

  const expired = (record) => now() - record.createdAt > ttlMs;

  const view = (record) => {
    if (!record) return { status: 'unknown', screenshot: null, reason: '' };
    if (record.status === 'ready') {
      return { status: 'ready', screenshot: record.screenshot || null, reason: record.reason || '' };
    }
    if (expired(record)) {
      return { status: record.claimedAt ? 'expired' : 'board_not_open', screenshot: null, reason: '' };
    }
    return { status: 'pending', screenshot: null, reason: '' };
  };

  const release = (id, value) => {
    const list = waiting.get(id);
    if (!list) return;
    waiting.delete(id);
    for (const resolve of list) resolve(value);
  };

  return {
    open({ blackboardId, instance }) {
      const id = `cap_${now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      requests.set(id, {
        id,
        blackboardId: String(blackboardId || ''),
        instance: String(instance || ''),
        createdAt: now(),
        claimedAt: 0,
        status: 'pending',
        screenshot: null,
        reason: '',
      });
      return { requestId: id, expiresInMs: ttlMs };
    },

    // The mounted page asks what it should capture next. Claiming is what later
    // lets a reader tell "a board took it and is slow" from "no board is open".
    pending({ blackboardId, instance }) {
      for (const record of requests.values()) {
        if (record.status !== 'pending' || expired(record)) continue;
        if (!sameBoard(record, String(blackboardId || ''), instance)) continue;
        record.claimedAt = record.claimedAt || now();
        return { requestId: record.id };
      }
      return { requestId: '' };
    },

    settle({ requestId, blackboardId, instance, screenshot = null, reason = '' }) {
      const record = requests.get(String(requestId || ''));
      // Only the board that asked may answer: a page showing another board must
      // not be able to file its own picture as this request's result.
      if (!record) return null;
      if (!sameBoard(record, String(blackboardId || ''), instance)) return CAPTURE_FOREIGN;
      if (record.status !== 'pending' || expired(record)) return null;
      record.status = 'ready';
      record.screenshot = typeof screenshot === 'string' && screenshot ? screenshot : null;
      record.reason = String(reason || '').slice(0, 64);
      const answer = view(record);
      release(record.id, answer);
      return answer;
    },

    // A request id only means something together with the board and instance that
    // opened it: read from another board it is unknown, not a picture of a
    // different board.
    read(requestId, { blackboardId, instance } = {}) {
      const record = requests.get(String(requestId || ''));
      if (record && !sameBoard(record, String(blackboardId || ''), instance)) return view(null);
      return view(record);
    },

    // A one-call capture is finished as soon as its caller has an answer. The
    // request must not outlive that answer: a board opened a moment later would
    // otherwise be told to photograph itself for a caller nobody is waiting for,
    // and would serve that dead request before the next live one.
    close(requestId) {
      const id = String(requestId || '');
      if (!requests.delete(id)) return false;
      release(id, { status: 'closed', screenshot: null, reason: '' });
      return true;
    },

    waitFor(requestId, ms = CAPTURE_WAIT_MS, scope = {}) {
      const id = String(requestId || '');
      const immediate = this.read(id, scope);
      if (immediate.status !== 'pending') return Promise.resolve(immediate);
      return new Promise((resolve) => {
        const list = waiting.get(id) || [];
        list.push(resolve);
        waiting.set(id, list);
        const timer = setTimeout(() => {
          const rest = (waiting.get(id) || []).filter((fn) => fn !== resolve);
          if (rest.length) waiting.set(id, rest); else waiting.delete(id);
          const record = requests.get(id);
          // Nobody claimed it while we waited: no page is showing that board, and
          // saying so is the point of asking instead of returning an old picture.
          if (record && record.status === 'pending' && !record.claimedAt) {
            resolve({ status: 'board_not_open', screenshot: null, reason: '' });
            return;
          }
          resolve(view(record));
        }, Math.max(0, ms));
        if (timer && typeof timer.unref === 'function') timer.unref();
      });
    },
  };
}