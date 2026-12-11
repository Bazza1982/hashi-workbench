import {
  CanvasStore,
} from '../canvas_store.js';
import { CanvasEventPublisher } from './agent/event_publisher.js';

/**
 * Shared in-process Canvas boundary.
 *
 * REST, Minato providers, and future authenticated Host IPC all receive this
 * same service instance. Transport adapters never create their own CanvasStore
 * and never call the local HTTP server.
 */
export class CanvasService {
  constructor({
    store = new CanvasStore(),
    events = new CanvasEventPublisher(),
    debugLog = null,
  } = {}) {
    this.store = store;
    this.events = events;
    this.debugLog = debugLog;
  }

  list() {
    return this.store.list();
  }

  get(id, options) {
    return this.store.get(id, options);
  }

  recentSelection() {
    return this.store.recentSelection();
  }

  rememberSelection(id) {
    return this.store.rememberSelection(id);
  }

  titlesMatching(title, options) {
    return this.store.titlesMatching(title, options);
  }

  create(options) {
    const document = this.store.create(options);
    this.events.publish({
      type: 'canvas.created',
      canvas_id: document.id,
      revision: document.revision,
    });
    return document;
  }

  createCopy(document, options) {
    const copy = this.store.createCopy(document, options);
    this.events.publish({
      type: 'canvas.created',
      canvas_id: copy.id,
      revision: copy.revision,
    });
    return copy;
  }

  createFromDocument(document, options = {}) {
    const created = this.store.createFromDocument(document, options);
    this.events.publish({
      type: 'canvas.agent.created',
      canvas_id: created.id,
      revision: created.revision,
      ...(options.operation_id ? { operation_id: options.operation_id } : {}),
      ...(options.principal_id ? { principal_id: options.principal_id } : {}),
      ...(options.principal_type ? { principal_type: options.principal_type } : {}),
      idempotent: false,
    });
    return created;
  }

  preflightReplacement(id, document, options) {
    return this.store.preflightReplacement(id, document, options);
  }

  replaceDocument(id, document, options) {
    const replaced = this.store.replaceDocument(id, document, options);
    this.events.publish({
      type: 'canvas.updated',
      canvas_id: replaced.id,
      revision: replaced.revision,
    });
    return replaced;
  }

  commitDocument(id, document, options = {}) {
    const result = this.store.commitDocument(id, document, options);
    this.events.publish({
      type: 'canvas.agent.proposal.applied',
      canvas_id: result.document.id,
      revision: result.document.revision,
      ...(options.operation_id ? { operation_id: options.operation_id } : {}),
      ...(options.proposal_id ? { proposal_id: options.proposal_id } : {}),
      ...(options.principal_id ? { principal_id: options.principal_id } : {}),
      ...(options.principal_type ? { principal_type: options.principal_type } : {}),
      idempotent: result.idempotent,
    });
    return result;
  }

  beginCanvasWrite(id) {
    return this.store.beginCanvasWrite(id);
  }

  preflightCommand(id, request) {
    return this.store.preflightCommand(id, request);
  }

  previewHistory(id, direction, request) {
    return this.store.previewHistory(id, direction, request);
  }

  apply(id, request) {
    const result = this.store.apply(id, request);
    if (!result.idempotent) {
      this.events.publish({
        type: 'canvas.updated',
        canvas_id: result.document.id,
        revision: result.document.revision,
      });
    }
    return result;
  }

  applyCommandBatch(id, request) {
    const result = this.store.applyCommandBatch(id, request);
    if (!result.idempotent) {
      this.events.publish({
        type: 'canvas.updated',
        canvas_id: result.document.id,
        revision: result.document.revision,
      });
    }
    return result;
  }

  undo(id, request) {
    const result = this.store.undo(id, request);
    if (!result.idempotent) {
      this.events.publish({
        type: 'canvas.updated',
        canvas_id: result.document.id,
        revision: result.document.revision,
      });
    }
    return result;
  }

  redo(id, request) {
    const result = this.store.redo(id, request);
    if (!result.idempotent) {
      this.events.publish({
        type: 'canvas.updated',
        canvas_id: result.document.id,
        revision: result.document.revision,
      });
    }
    return result;
  }

  beginDelivery(id, request) {
    return this.store.beginDelivery(id, request);
  }

  finishDelivery(id, requestId, result) {
    return this.store.finishDelivery(id, requestId, result);
  }
}
