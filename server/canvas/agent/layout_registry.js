import { CanvasAgentError } from './errors.js';

export class CanvasLayoutAdapterRegistry {
  constructor({ adapters = [] } = {}) {
    this.adapters = new Map();
    for (const adapter of adapters) this.register(adapter);
  }

  register(adapter) {
    const id = String(adapter?.id || '');
    if (!/^[a-z][a-z0-9_-]{0,39}\/v[1-9][0-9]*$/.test(id)) {
      throw new TypeError('Canvas layout adapter id is invalid');
    }
    if (typeof adapter.layout !== 'function') {
      throw new TypeError('Canvas layout adapter requires layout()');
    }
    if (this.adapters.has(id)) throw new TypeError(`Duplicate Canvas layout adapter '${id}'`);
    this.adapters.set(id, adapter);
    return () => this.adapters.delete(id);
  }

  layout(id, input) {
    const adapter = this.adapters.get(id);
    if (!adapter) {
      throw new CanvasAgentError(
        'CANVAS_SPEC_UNSUPPORTED',
        `Canvas layout adapter '${id}' is unavailable.`,
      );
    }
    return {
      adapterId: id,
      adapterVersion: String(adapter.version || '1.0.0'),
      warnings: [],
      ...adapter.layout(input),
    };
  }

  capabilities() {
    return [...this.adapters.keys()].sort();
  }
}
