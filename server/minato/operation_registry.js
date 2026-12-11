import { minatoCallerHasScope } from '../minato_caller.js';

export const MINATO_OPERATION_RISKS = Object.freeze(['read', 'proposal', 'consequential']);
const OPERATION_ID = /^[a-z][a-z0-9_.:-]{0,159}$/;

function normalizeDefinition(value) {
  const id = String(value?.id || '').trim();
  const risk = String(value?.risk || 'read');
  const permission = String(value?.permission || '').trim();
  if (!OPERATION_ID.test(id)) throw new Error('Minato operation id is invalid');
  if (!MINATO_OPERATION_RISKS.includes(risk)) throw new Error(`Minato operation '${id}' risk is invalid`);
  if (!permission || typeof value?.execute !== 'function') {
    throw new Error(`Minato operation '${id}' is incomplete`);
  }
  return Object.freeze({
    version: '1.0.0',
    title: id,
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    invalidatesSurface: risk !== 'read',
    ...value,
    id,
    risk,
    permission,
  });
}

function publicDescriptor(operation) {
  return Object.freeze({
    id: operation.id,
    version: String(operation.version || '1.0.0'),
    title: String(operation.title || operation.id).slice(0, 120),
    risk: operation.risk,
    permission: operation.permission,
    input_schema: structuredClone(operation.inputSchema),
    requires_approval: operation.risk === 'consequential',
  });
}

export class MinatoOperationRegistry {
  constructor({ operations = [] } = {}) {
    this.operations = new Map();
    for (const operation of operations) this.register(operation);
  }
  register(rawOperation) {
    const operation = normalizeDefinition(rawOperation);
    if (this.operations.has(operation.id)) {
      throw new Error(`Duplicate Minato operation '${operation.id}'`);
    }
    this.operations.set(operation.id, operation);
    return () => this.operations.delete(operation.id);
  }
  get(id) { return this.operations.get(String(id || '')) || null; }
  canUse(id, caller) {
    const operation = this.get(id);
    return Boolean(operation && minatoCallerHasScope(caller, operation.permission));
  }
  list(caller) {
    return [...this.operations.values()]
      .filter((operation) => minatoCallerHasScope(caller, operation.permission))
      .map(publicDescriptor)
      .sort((left, right) => left.id.localeCompare(right.id));
  }
  descriptor(id, caller) {
    const operation = this.get(id);
    if (!operation || !minatoCallerHasScope(caller, operation.permission)) return null;
    return publicDescriptor(operation);
  }
}
