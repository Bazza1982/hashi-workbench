function clean(value) {
  return String(value || '').trim();
}

function nonnegativeInteger(value, label) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) {
    throw new TypeError(`${label} must be a non-negative integer.`);
  }
  return number;
}

function clone(value) {
  return structuredClone(value);
}

export function scopedEpochTarget({
  mode,
  connectionId,
  endpoint,
  authorizationNamespace,
  instanceId,
  schemaGeneration = 1,
  epoch,
}) {
  const target = {
    mode: clean(mode),
    connectionId: clean(connectionId).toLowerCase(),
    endpoint: clean(endpoint),
    authorizationNamespace: clean(authorizationNamespace),
    instanceId: clean(instanceId).toLowerCase(),
    schemaGeneration: nonnegativeInteger(schemaGeneration, 'schemaGeneration'),
    epoch: nonnegativeInteger(epoch, 'epoch'),
  };
  if (!target.mode || !target.connectionId || !target.endpoint
      || !target.authorizationNamespace || !target.instanceId) {
    throw new TypeError('Scoped cache target is incomplete.');
  }
  return Object.freeze(target);
}

export function scopedEpochKey(target) {
  const value = scopedEpochTarget(target);
  return JSON.stringify([
    value.mode,
    value.connectionId,
    value.endpoint,
    value.authorizationNamespace,
    value.instanceId,
    value.schemaGeneration,
    value.epoch,
  ]);
}

export class ScopedEpochCache {
  constructor({ ttlMs = 60_000, maximum = 64, now = () => Date.now() } = {}) {
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 0) throw new TypeError('ttlMs is invalid.');
    if (!Number.isSafeInteger(maximum) || maximum < 1) throw new TypeError('maximum is invalid.');
    if (typeof now !== 'function') throw new TypeError('now must be a function.');
    this.ttlMs = ttlMs;
    this.maximum = maximum;
    this.now = now;
    this.records = new Map();
    this.inflight = new Map();
  }

  async get(target, loader) {
    if (typeof loader !== 'function') throw new TypeError('loader must be a function.');
    const frozen = scopedEpochTarget(target);
    const key = scopedEpochKey(frozen);
    const record = this.records.get(key);
    if (record && this.now() - record.receivedAt < this.ttlMs) {
      this.records.delete(key);
      this.records.set(key, record);
      return clone(record.value);
    }
    if (record) this.records.delete(key);

    const pending = this.inflight.get(key);
    if (pending) return clone(await pending);

    const request = (async () => {
      const value = await loader(frozen);
      const stored = clone(value);
      this.records.delete(key);
      this.records.set(key, { value: stored, receivedAt: this.now() });
      while (this.records.size > this.maximum) {
        this.records.delete(this.records.keys().next().value);
      }
      return stored;
    })();
    const tracked = request.finally(() => {
      if (this.inflight.get(key) === tracked) this.inflight.delete(key);
    });
    this.inflight.set(key, tracked);
    return clone(await tracked);
  }

  clear() {
    const removed = this.records.size;
    this.records.clear();
    return removed;
  }
}
