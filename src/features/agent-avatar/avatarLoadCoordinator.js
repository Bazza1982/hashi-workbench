export function createAvatarLoadCoordinator({ concurrency = 2 } = {}) {
  const width = Math.max(1, Math.floor(Number(concurrency)) || 1);
  const cache = new Map();
  const pending = new Map();
  const queue = [];
  let active = 0;

  const pump = () => {
    while (active < width && queue.length) {
      const item = queue.shift();
      active += 1;
      Promise.resolve()
        .then(item.loader)
        .then((value) => {
          cache.set(item.key, value);
          item.resolve(value);
        }, item.reject)
        .finally(() => {
          active -= 1;
          pending.delete(item.key);
          pump();
        });
    }
  };

  return {
    load(key, loader) {
      if (cache.has(key)) return Promise.resolve(cache.get(key));
      if (pending.has(key)) return pending.get(key);
      const promise = new Promise((resolve, reject) => queue.push({ key, loader, resolve, reject }));
      pending.set(key, promise);
      pump();
      return promise;
    },
    peek(key) {
      return cache.has(key) ? cache.get(key) : undefined;
    },
    store(key, value) {
      cache.set(key, value);
      return value;
    },
    invalidate(key) {
      cache.delete(key);
    },
  };
}

export const avatarLoadCoordinator = createAvatarLoadCoordinator({ concurrency: 2 });
