import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { validateChatPinScopeToken, chatPinScopeFingerprint, chatPinScopeParts } from '../shared/chat_pin_contract.js';
import { MAX_NOTEPAD_IMAGE_BYTES, NOTEPAD_IMAGE_ID, NOTEPAD_IMAGE_ID_AT, NOTEPAD_IMAGE_TYPES, notepadEntries,
  notepadImagePath, validNotepadEntries, validNotepadText } from '../shared/agent_notepad_contract.js';
import { readJsonOr, writeAtomicJson } from './canvas/agent/sidecar_storage.js';

const STATE_DIR = fileURLToPath(new URL('../state/workbench', import.meta.url));
const NOTE_ID = /^[a-z0-9-]{1,64}$/u;

function noteScope(value) {
  try { return validateChatPinScopeToken(value); }
  catch { throw Object.assign(new Error('notepad_invalid_scope'), { status: 400 }); }
}

// Every image reference a note makes in its own scope, in document order. The id is matched
// against the shared image id contract rather than a fixed width, because extensions differ in
// length (webp is one character longer than png) and a fixed slice silently drops them.
function scopeImages(scope, text) {
  const prefix = notepadImagePath(scope, '');
  const images = [];
  let index = text.indexOf(prefix);
  while (index !== -1) {
    const match = NOTEPAD_IMAGE_ID_AT.exec(text.slice(index + prefix.length));
    if (match) images.push({ url: prefix + match[0], id: match[0] });
    index = text.indexOf(prefix, index + prefix.length);
  }
  return images;
}

// The copy that represents one hand-off keeps its identity across retries. It is derived from
// the source notepad and the note id, so a second attempt after a failed source removal finds
// the copy already stored instead of appending another one.
function transferNoteId(fromScope, noteId) {
  return 'm' + crypto.createHash('sha256').update(fromScope + '\n' + noteId).digest('hex').slice(0, 32);
}

function textDigest(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

// The receiving notepad may already own a note under the id derived for this hand-off: a copy
// of a different note that reused the same id (older clients reuse "legacy" for a new note),
// or one of its own notes. That note is never written over; the copy gets an id of its own.
function freeNoteId(stored, derived) {
  const taken = new Set(stored.map(note => note.id));
  if (!taken.has(derived)) return derived;
  for (;;) {
    const candidate = derived + '-' + crypto.randomBytes(4).toString('hex');
    if (!taken.has(candidate)) return candidate;
  }
}

function imageExtension(bytes, type) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) return null;
  if (type === 'image/png' && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'png';
  if (type === 'image/jpeg' && bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'jpg';
  if (type === 'image/gif' && /^GIF8[79]a$/u.test(bytes.toString('ascii', 0, 6))) return 'gif';
  if (type === 'image/webp' && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

export class AgentNotepadStore {
  constructor({ stateDir = process.env.HASHI_WORKBENCH_STATE_DIR || STATE_DIR, onChange } = {}) {
    this.directory = path.join(stateDir, 'agent-notepad');
    this.onChange = onChange;
  }

  file(scope) {
    const digest = crypto.createHash('sha256').update(scope).digest('hex');
    return path.join(this.directory, digest + '.json');
  }

  imageFile(scope, id) {
    if (!NOTEPAD_IMAGE_ID.test(id)) throw Object.assign(new Error('notepad_invalid_image'), { status: 400 });
    return path.join(this.file(noteScope(scope)) + '.images', id);
  }

  saveImage(scope, bytes, type) {
    const extension = imageExtension(bytes, type);
    if (!extension || bytes.length > MAX_NOTEPAD_IMAGE_BYTES) {
      throw Object.assign(new Error('notepad_invalid_image'), { status: 400 });
    }
    const id = crypto.createHash('sha256').update(bytes).digest('hex') + '.' + extension;
    const file = this.imageFile(scope, id);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!fs.existsSync(file)) {
      const temporary = file + '.' + crypto.randomUUID() + '.tmp';
      try {
        fs.writeFileSync(temporary, bytes, { flag: 'wx' });
        fs.renameSync(temporary, file);
      } finally { fs.rmSync(temporary, { force: true }); }
    }
    return { id, url: notepadImagePath(scope, id) };
  }

  // Hand-offs that have not finished, keyed by the note that is leaving. This is bookkeeping
  // for this notepad only; a corrupt or unreadable file is treated as "no unfinished hand-off",
  // which at worst repeats a copy and never overwrites one.
  handOffFile(scope) {
    return this.file(scope) + '.handoff';
  }

  // Bookkeeping that gives each note instance an identity of its own, so a hand-off started for
  // one note can never be inherited by a later note that happens to reuse the same id (older
  // clients write every single-text note as "legacy"). This stays outside the note file, which
  // keeps its documented shape.
  instanceFile(scope) {
    return this.file(scope) + '.instances';
  }

  readInstances(scope) {
    let stored;
    try { stored = JSON.parse(fs.readFileSync(this.instanceFile(scope), 'utf8')); } catch { return {}; }
    if (stored?.scope !== scope || typeof stored.notes !== 'object' || stored.notes === null) return {};
    const instances = {};
    for (const [noteId, token] of Object.entries(stored.notes)) {
      if (NOTE_ID.test(noteId) && typeof token === 'string' && token) instances[noteId] = token;
    }
    return instances;
  }

  writeInstances(scope, instances) {
    const file = this.instanceFile(scope);
    if (!Object.keys(instances).length) { fs.rmSync(file, { force: true }); return; }
    writeAtomicJson(file, { scope, notes: instances });
  }

  // Call after the note list was stored: ids that were already there keep their identity, ids
  // that are new get a fresh one, and ids that are gone are forgotten. Bookkeeping only, so a
  // failure here is ignored; the worst it can do is make a hand-off unrecognisable, which
  // repeats a copy instead of overwriting one.
  syncInstances(scope, before, after) {
    try {
      const previous = new Set(before.map(note => note.id));
      const known = this.readInstances(scope);
      const instances = {};
      for (const note of after) {
        instances[note.id] = previous.has(note.id) && known[note.id] ? known[note.id] : crypto.randomUUID();
      }
      this.writeInstances(scope, instances);
    } catch { /* Bookkeeping only. */ }
  }

  claimInstance(scope, noteId) {
    const instances = this.readInstances(scope);
    if (!instances[noteId]) {
      instances[noteId] = crypto.randomUUID();
      try { this.writeInstances(scope, instances); } catch { /* Bookkeeping only. */ }
    }
    return instances[noteId];
  }

  // A hand-off record is only meaningful while the note it belongs to is still here; once the
  // note is deleted (by an ordinary save, or by a finished transfer) the record is dropped, so
  // the next note written under the same id starts clean.
  pruneHandOffs(scope, notes) {
    try {
      const handOffs = this.readHandOffs(scope);
      const present = new Set(notes.map(note => note.id));
      const kept = Object.fromEntries(Object.entries(handOffs).filter(([noteId]) => present.has(noteId)));
      if (Object.keys(kept).length === Object.keys(handOffs).length) return;
      this.writeHandOffs(scope, kept);
    } catch { /* Bookkeeping only. */ }
  }

  readHandOffs(scope) {
    let stored;
    try { stored = JSON.parse(fs.readFileSync(this.handOffFile(scope), 'utf8')); } catch { return {}; }
    if (stored?.scope !== scope || typeof stored.notes !== 'object' || stored.notes === null) return {};
    const handOffs = {};
    for (const [noteId, entry] of Object.entries(stored.notes)) {
      // `text` is the content the receiving notepad has actually been confirmed to hold. It is
      // empty until a copy is read back, so a write that never landed cannot be mistaken for
      // one the other Agent has since edited. `instance` names the note this hand-off belongs
      // to; a record without one cannot be trusted and is treated as no unfinished hand-off.
      if (typeof entry?.to === 'string' && typeof entry?.note === 'string' && NOTE_ID.test(entry.note)
        && typeof entry?.text === 'string' && typeof entry?.instance === 'string' && entry.instance) {
        handOffs[noteId] = { to: entry.to, note: entry.note, text: entry.text, instance: entry.instance };
      }
    }
    return handOffs;
  }

  writeHandOffs(scope, handOffs) {
    const file = this.handOffFile(scope);
    if (!Object.keys(handOffs).length) { fs.rmSync(file, { force: true }); return; }
    writeAtomicJson(file, { scope, notes: handOffs });
  }

  clearHandOff(scope, noteId, to) {
    const handOffs = this.readHandOffs(scope);
    if (handOffs[noteId]?.to !== to) return;
    delete handOffs[noteId];
    this.writeHandOffs(scope, handOffs);
  }

  // Store one copy in the receiving notepad. Re-run after a concurrent write so the second
  // attempt works on the revision that actually landed.
  writeCopy(to, copy) {
    const current = this.read(to);
    const stored = notepadEntries(current);
    const at = stored.findIndex(item => item.id === copy.id);
    const notes = at === -1 ? [...stored, copy]
      : stored.map((item, position) => (position === at ? copy : item));
    if (!validNotepadEntries(notes)) {
      throw Object.assign(new Error('notepad_transfer_target_full'), { status: 409 });
    }
    return this.update(to, { notes, base_revision: current.revision });
  }

  read(rawScope) {
    const scope = noteScope(rawScope);
    const record = readJsonOr(this.file(scope), { scope, revision: 0, text: '' });
    if (record?.scope !== scope || !Number.isSafeInteger(record.revision)
        || record.revision < 0 || !validNotepadText(record.text)
        || (record.notes !== undefined && !validNotepadEntries(record.notes))) {
      throw new Error('notepad_state_corrupt');
    }
    return { scope, revision: record.revision, text: record.text,
      ...(record.notes !== undefined && { notes: record.notes }) };
  }

  update(rawScope, { text, notes, base_revision: baseRevision } = {}) {
    if (!(notes === undefined ? validNotepadText(text) : validNotepadEntries(notes))
      || !Number.isSafeInteger(baseRevision) || baseRevision < 0) {
      throw Object.assign(new Error('notepad_invalid_note'), { status: 400 });
    }
    const current = this.read(rawScope);
    // A lost acknowledgement can be resolved by reading or saving identical text.
    if (notes === undefined ? text === current.text
      : JSON.stringify(notes) === JSON.stringify(notepadEntries(current))) return { record: current };
    if (current.revision !== baseRevision) return { conflict: true, record: current };
    if (notes === undefined && current.notes !== undefined) {
      const [first, ...rest] = current.notes;
      notes = [{ id: first?.id || 'legacy', text }, ...rest];
    }
    if (notes !== undefined) {
      notes = notes.map(note => ({ id: note.id, text: note.text }));
      text = notes[0]?.text || '';
    }
    const record = { scope: current.scope, revision: current.revision + 1, text,
      ...(notes !== undefined && { notes }) };
    writeAtomicJson(this.file(record.scope), record);
    // A note left holding no text is no longer the note a hand-off was started for: older
    // clients clear a note by saving empty text through their single-text interface (which
    // keeps the note id, and no note list at all), then write their next note under that same
    // id. Bookkeeping therefore follows only the notes that still carry text, so clearing ends
    // a hand-off exactly like deleting does.
    const before = notepadEntries(current).filter(note => note.text.trim());
    const stillHere = notepadEntries(record).filter(note => note.text.trim());
    this.syncInstances(record.scope, before, stillHere);
    // A note that no longer exists cannot have a hand-off in flight; forgetting it here is
    // what stops the next note written under the same id from taking over its copy.
    this.pruneHandOffs(record.scope, stillHere);
    try {
      this.onChange?.({ surface_id: chatPinScopeFingerprint(record.scope), revision: record.revision });
    } catch { /* The persisted note remains authoritative. */ }
    return { record };
  }

  // Move one note to another Agent in the same instance. The copy is stored before the
  // source note is removed, so an interrupted transfer duplicates rather than loses it.
  transfer(rawFrom, rawTo, { note_id: noteId, base_revision: baseRevision } = {}) {
    const from = noteScope(rawFrom);
    const to = noteScope(rawTo);
    if (from === to || typeof noteId !== 'string' || !NOTE_ID.test(noteId)
      || !Number.isSafeInteger(baseRevision) || baseRevision < 0) {
      throw Object.assign(new Error('notepad_transfer_invalid'), { status: 400 });
    }
    // Only the Agent may differ: the receiving notepad has to belong to the same instance,
    // which means the same connection and the same endpoint. The browser already narrows the
    // picker, but a request that reaches the server directly is checked here too.
    const sourceParts = chatPinScopeParts(from);
    const targetParts = chatPinScopeParts(to);
    if (sourceParts.connectionId !== targetParts.connectionId
      || sourceParts.endpointFingerprint !== targetParts.endpointFingerprint) {
      throw Object.assign(new Error('notepad_transfer_invalid'), { status: 400 });
    }
    const source = this.read(from);
    if (source.revision !== baseRevision) return { conflict: true, record: source };
    const note = notepadEntries(source).find(item => item.id === noteId);
    if (!note) throw Object.assign(new Error('notepad_transfer_note_missing'), { status: 404 });

    // The receiving Agent must be able to show the same pictures, so every file is copied
    // across before anything else happens. A note that arrived pointing at files the other
    // notepad cannot read is worse than a transfer that refused to start, so a single failed
    // copy aborts the whole hand-off with both notepads untouched.
    const rewrites = [];
    for (const { url, id } of scopeImages(from, note.text)) {
      const target = this.imageFile(to, id);
      try {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        if (!fs.existsSync(target)) fs.copyFileSync(this.imageFile(from, id), target);
      } catch {
        throw Object.assign(new Error('notepad_transfer_image_failed'), { status: 500 });
      }
      rewrites.push([url, notepadImagePath(to, id)]);
    }
    let text = note.text;
    for (const [url, replacement] of rewrites) text = text.split(url).join(replacement);

    // A hand-off that has not finished yet is remembered here: the record names the copy that
    // already sits in the receiving notepad and the content that copy is confirmed to hold.
    // The record belongs to one note instance, so a later note that reuses the same id cannot
    // take over that copy.
    const instance = this.claimInstance(from, noteId);
    const acknowledged = this.readHandOffs(from)[noteId];
    const pending = acknowledged?.to === to && acknowledged.instance === instance ? acknowledged : undefined;
    const delivered = textDigest(text);
    const copyId = pending?.note ?? freeNoteId(notepadEntries(this.read(to)), transferNoteId(from, noteId));
    const copy = pending ? notepadEntries(this.read(to)).find(item => item.id === pending.note) : undefined;
    const copyDigest = copy ? textDigest(copy.text) : '';
    // What the receiving notepad was last confirmed to hold. Empty means "never confirmed",
    // which is not the same thing as "holds the source text".
    const confirmed = pending?.text ?? '';

    // The receiving copy already holds what has to be delivered: nothing to write.
    const settled = Boolean(copy) && copyDigest === delivered;
    // The receiving copy is neither what was last confirmed nor what would be delivered now,
    // so the other Agent has edited it since.
    const editedThere = Boolean(copy) && !settled && copyDigest !== confirmed;
    if (editedThere && delivered !== confirmed) {
      // Both sides hold something the other has not seen, or nothing is confirmed about this
      // copy. Both copies are kept and the caller is told to look at them.
      throw Object.assign(new Error('notepad_transfer_target_edited'), { status: 409 });
    }
    // Otherwise, when the other Agent only edited their copy and the source has not changed
    // since it was delivered, that edit stands and only the source removal is finished below.
    if (!settled && !editedThere) {
      // The record is written before the copy, so an interrupted attempt leaves an id its own
      // retry completes instead of a second copy. Its content stays unconfirmed until the copy
      // is read back, so a write that never landed cannot later pass for the other Agent's edit.
      this.writeHandOffs(from, { ...this.readHandOffs(from), [noteId]: { to, note: copyId, text: confirmed, instance } });
      let written;
      try {
        written = this.writeCopy(to, { id: copyId, text });
        if (written.conflict) written = this.writeCopy(to, { id: copyId, text });
      } catch (error) {
        if (error?.status) throw error;
        throw Object.assign(new Error('notepad_transfer_target_failed'), { status: 500 });
      }
      if (written.conflict) {
        throw Object.assign(new Error('notepad_transfer_target_busy'), { status: 409 });
      }
      // The source note is only removed once the receiving notepad really holds this version.
      const landed = notepadEntries(this.read(to)).find(item => item.id === copyId);
      if (!landed || textDigest(landed.text) !== delivered) {
        throw Object.assign(new Error('notepad_transfer_target_unconfirmed'), { status: 500 });
      }
    }
    if (confirmed !== delivered) {
      const current = this.readHandOffs(from);
      if (current[noteId]?.note === copyId && current[noteId]?.instance === instance) {
        this.writeHandOffs(from, { ...current, [noteId]: { to, note: copyId, text: delivered, instance } });
      }
    }

    let removed;
    try {
      removed = this.update(from, {
        notes: notepadEntries(source).filter(item => item.id !== noteId),
        base_revision: source.revision,
      });
    } catch (error) {
      if (error?.message === 'notepad_state_corrupt') throw error;
      // The copy is safely stored; only removing it here failed. The caller is told exactly
      // that, and a retry finishes the removal without adding a second copy.
      throw Object.assign(new Error('notepad_transfer_source_failed'), { status: 500 });
    }
    if (removed.conflict) {
      // Another device edited this notepad meanwhile. The copy is already stored, so the
      // source note is kept and the caller is told the transfer only half finished.
      return { conflict: true, transferred: true, record: this.read(from) };
    }
    // The note is gone from here, so this hand-off is finished and must not be reused by a
    // later note that happens to carry the same id.
    this.clearHandOff(from, noteId, to);
    return { transferred: true, record: removed.record };
  }
}

export function createAgentNotepadRouter({ store }) {
  const router = express.Router();
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });
  const respond = (res, operation) => {
    try {
      const outcome = operation();
      if (outcome.conflict) return res.status(409).json({ ok: false, error_code: 'notepad_conflict', ...outcome });
      return res.json({ ok: true, ...outcome });
    } catch (error) {
      const status = Number(error?.status) || 0;
      if (status) return res.status(status).json({ ok: false, error_code: error.message });
      return res.status(500).json({ ok: false, error_code: 'notepad_unavailable' });
    }
  };
  router.get('/:scope', (req, res) => respond(res, () => ({ record: store.read(req.params.scope) })));
  router.get('/:scope/count', (req, res) => {
    try {
      const notes = notepadEntries(store.read(req.params.scope));
      return res.json({ count: notes.filter(note => note.text.trim()).length });
    } catch (error) {
      return res.status(error.status === 400 ? 400 : 500).json({ ok: false });
    }
  });
  router.put('/:scope', (req, res) => respond(res, () => store.update(req.params.scope, req.body ?? {})));
  router.post('/:scope/transfer', (req, res) => {
    const body = req.body ?? {};
    return respond(res, () => store.transfer(req.params.scope, body.to_scope, {
      note_id: body.note_id,
      base_revision: body.base_revision,
    }));
  });
  router.post('/:scope/images', express.raw({ type: NOTEPAD_IMAGE_TYPES, limit: MAX_NOTEPAD_IMAGE_BYTES }), (req, res) => {
    try {
      return res.status(201).json({ ok: true, ...store.saveImage(req.params.scope, req.body, req.headers['content-type']) });
    } catch (error) {
      return res.status(error.status === 400 ? 400 : 500).json({ ok: false });
    }
  });
  router.get('/:scope/images/:id', (req, res) => {
    try {
      const file = store.imageFile(req.params.scope, req.params.id);
      res.set('X-Content-Type-Options', 'nosniff').sendFile(file, { cacheControl: false }, error => {
        if (!error) return;
        if (res.headersSent) res.destroy();
        else res.status(error.status === 404 ? 404 : 500).end();
      });
    } catch (error) {
      res.status(error.status === 400 ? 400 : 500).end();
    }
  });
  return router;
}
