import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { createBrowserUuid } from '../../browserId.js';
import { AGENT_NOTEPAD_EVENT, MAX_NOTEPAD_IMAGE_BYTES, MAX_NOTEPAD_LENGTH, NOTEPAD_IMAGE_ID, NOTEPAD_IMAGE_TYPES,
  notepadEntries, notepadImagePath, validNotepadEntries, validNotepadText } from '../../../shared/agent_notepad_contract.js';
import { chatPinScopeFingerprint } from '../../../shared/chat_pin_contract.js';
import { subscribeWorkbenchEvent } from '../workbench-runtime/workbenchEvents.js';
import './agent-notepad.css';

function recoveredDraft(key) {
  try {
    const draft = JSON.parse(sessionStorage.getItem(key));
    if (!Number.isSafeInteger(draft?.revision) || draft.revision < 0) return null;
    if (draft.notes !== undefined ? validNotepadEntries(draft.notes) : validNotepadText(draft.text)) {
      return { revision: draft.revision, notes: notepadEntries(draft) };
    }
  } catch { /* Session storage may be unavailable. */ }
  return null;
}

async function requestNote(scope, mutation) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch('/api/chat/notepad/' + encodeURIComponent(scope), {
      cache: 'no-store',
      credentials: 'same-origin',
      signal: controller.signal,
      ...(mutation && { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(mutation) }),
    });
    const payload = await response.json();
    const { record } = payload;
    const conflict = response.status === 409 && payload.error_code === 'notepad_conflict';
    if ((!conflict && (!response.ok || payload.ok !== true)) || record?.scope !== scope
        || !Number.isSafeInteger(record.revision) || record.revision < 0 || !validNotepadText(record.text)
        || (record.notes !== undefined && !validNotepadEntries(record.notes))) {
      throw new Error('notepad_unavailable');
    }
    return { record, conflict };
  } finally {
    clearTimeout(timer);
  }
}

const sameNotes = (left, right) => JSON.stringify(left) === JSON.stringify(right);

const MARKDOWN_BLOCK = /(?:^|\n)[ \t]{0,3}(?:#{1,6}[ \t]|[-*+][ \t]|\d+[.)][ \t]|>|\x60{3,}|~{3,}|(?:\|[ \t]*)?:?-+:?[ \t]*\||(?:-{3,}|=+)[ \t]*(?:\r?\n|$))/u;
const MARKDOWN_INLINE = /\*{1,2}[^*\n]+\*{1,2}|\b_{1,2}[^_\n]+_{1,2}|~~[^~\n]+~~|\x60[^\x60\n]+\x60|\[[^\]\n]*\]\([^)\n]+\)|https?:\/\/\S/u;

const markdownComponents = {
  table: ({ node, ...props }) => <div className="agent-notepad-table" tabIndex={0}><table {...props} /></div>,
  a: ({ node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" />,
};

function noteTitle(note, text) {
  const title = note.text.trim().split(/\r?\n/u, 1)[0].replace(/^#{1,6}\s+/u, '');
  return title.startsWith('![](') ? text.image : title || text.untitled;
}

export default function AgentNotepad({ scope, agentName, text, onClose, onAppend, transferTargets = [] }) {
  const titleId = useId();
  const dialog = useRef(null);
  const heading = useRef(null);
  const storageKey = 'workbench-agent-notepad-draft:' + scope;
  const [draft, setDraft] = useState(() => recoveredDraft(storageKey));
  const draftRef = useRef(draft);
  const [record, setRecord] = useState(null);
  const recordRef = useRef(null);
  const editor = useRef(null);
  const imagePicker = useRef(null);
  const formattedBody = useRef(null);
  const [selectedId, setSelectedId] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [copyStatus, setCopyStatus] = useState('');
  const [composing, setComposing] = useState(false);
  const [image, setImage] = useState(null);
  const [zoom, setZoom] = useState(1);
  const [imageStatus, setImageStatus] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [appendStatus, setAppendStatus] = useState('');
  const [transferStatus, setTransferStatus] = useState('');
  const [transferPicker, setTransferPicker] = useState(false);
  const transferring = useRef(false);
  const adding = useRef(false);
  const appended = useRef('');
  const uploading = useRef(false);
  const [loadError, setLoadError] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [localError, setLocalError] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const mounted = useRef(false);
  const readSequence = useRef(0);

  useLayoutEffect(() => {
    const element = dialog.current;
    element.showModal();
    heading.current?.focus({ preventScroll: true });
    return () => { if (element.open) element.close(); };
  }, []);

  const updateDraft = useCallback(next => {
    draftRef.current = next;
    setDraft(next);
    try {
      if (next) sessionStorage.setItem(storageKey, JSON.stringify(next));
      else sessionStorage.removeItem(storageKey);
      setLocalError(false);
    } catch { setLocalError(Boolean(next)); }
  }, [storageKey]);

  const acceptRecord = useCallback(next => {
    if (recordRef.current && next.revision < recordRef.current.revision) return;
    recordRef.current = next;
    setRecord(next);
    if (!savingRef.current && draftRef.current && sameNotes(draftRef.current.notes, notepadEntries(next))) {
      updateDraft(null);
      setSaveError(false);
    }
  }, [updateDraft]);

  const refresh = useCallback(async () => {
    const sequence = ++readSequence.current;
    try {
      const { record: next } = await requestNote(scope);
      if (!mounted.current || sequence !== readSequence.current) return;
      acceptRecord(next);
      setLoadError(false);
    } catch {
      if (mounted.current && sequence === readSequence.current) setLoadError(true);
    }
  }, [scope, acceptRecord]);

  useEffect(() => {
    mounted.current = true;
    const load = () => void refresh();
    const fingerprint = chatPinScopeFingerprint(scope);
    load();
    const unsubscribe = subscribeWorkbenchEvent([AGENT_NOTEPAD_EVENT, 'canvas.events.reset'], event => {
      if (event.type === 'canvas.events.reset') { load(); return; }
      try {
        if (JSON.parse(event.data).surface_id === fingerprint) load();
      } catch { /* Malformed invalidations are advisory. */ }
    }, { onOpen: load });
    window.addEventListener('focus', load);
    window.addEventListener('online', load);
    return () => {
      mounted.current = false;
      readSequence.current += 1;
      unsubscribe();
      window.removeEventListener('focus', load);
      window.removeEventListener('online', load);
    };
  }, [scope, refresh]);

  const conflict = Boolean(record && draft && draft.revision !== record.revision);
  const notes = draft?.notes ?? notepadEntries(record);
  const selected = notes.find(note => note.id === selectedId) || notes[0];
  const content = selected?.text ?? '';
  const markdown = MARKDOWN_BLOCK.test(content) || MARKDOWN_INLINE.test(content);
  const showMarkdown = markdown && editingId !== selected?.id;
  const status = saving ? text.saving : draft ? text.unsaved
    : record ? (record.revision ? text.saved : '') : loadError ? '' : text.loading;

  function changeNotes(next) {
    if (!savingRef.current && sameNotes(next, notepadEntries(recordRef.current))) updateDraft(null);
    else updateDraft({ notes: next, revision: draftRef.current?.revision ?? recordRef.current?.revision ?? 0 });
    setSaveError(false);
    setCopyStatus('');
  }

  function addNote(value = '') {
    const id = createBrowserUuid();
    changeNotes([...notes, { id, text: value }]);
    setSelectedId(id);
    setEditingId(id);
    window.requestAnimationFrame(() => editor.current?.focus());
  }

  function change(value) {
    if (!selected) {
      addNote(value);
    } else {
      setEditingId(selected.id);
      changeNotes(notes.map(note => note.id === selected.id ? { ...note, text: value } : note));
    }
  }

  function editMarkdown(selectAll = false) {
    setEditingId(selected?.id);
    window.requestAnimationFrame(() => {
      editor.current?.focus();
      if (selectAll) editor.current?.select();
    });
  }

  async function attachImage(file) {
    if (uploading.current || !file || (!recordRef.current && !draftRef.current)) return;
    if (!NOTEPAD_IMAGE_TYPES.includes(file.type) || file.size > MAX_NOTEPAD_IMAGE_BYTES) {
      setImageStatus(text.imageInvalid);
      return;
    }
    const id = selected?.id || createBrowserUuid();
    const start = editor.current?.selectionStart ?? content.length;
    const end = editor.current?.selectionEnd ?? content.length;
    uploading.current = true;
    setImageStatus(text.imageUploading);
    try {
      const response = await fetch(notepadImagePath(scope, ''), {
        method: 'POST', headers: { 'Content-Type': file.type }, body: file, signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new Error('Upload failed');
      const { id: imageId } = await response.json();
      if (!NOTEPAD_IMAGE_ID.test(imageId)) throw new Error('Invalid image receipt');
      if (!mounted.current) return;
      const latest = draftRef.current?.notes ?? notepadEntries(recordRef.current);
      const current = latest.find(note => note.id === id);
      if (selected && !current) return;
      const value = current?.text ?? '';
      const insertion = '\n\n![](' + notepadImagePath(scope, imageId) + ')\n\n';
      const next = value === content ? value.slice(0, start) + insertion + value.slice(end) : value + insertion;
      if (!validNotepadText(next)) throw new Error('Note is too long');
      changeNotes(current ? latest.map(note => note.id === id ? { ...note, text: next } : note)
        : [...latest, { id, text: next }]);
      if (!selected) setSelectedId(id);
      setEditingId(editing => editing === id ? null : editing);
    } catch {
      if (mounted.current) setImageStatus(text.imageFailed);
      return;
    } finally { uploading.current = false; }
    setImageStatus('');
  }

  const renderImage = useCallback(({ src, alt }) => {
    const id = src?.split('/').at(-1);
    if (!NOTEPAD_IMAGE_ID.test(id) || src !== notepadImagePath(scope, id)) return alt || null;
    return <button type="button" className="agent-notepad-image" aria-label={text.openImage}
      onClick={() => { setZoom(1); setImage({ src, alt }); }}>
      <img src={src} alt={alt || text.image} loading="lazy" />
    </button>;
  }, [scope, text.image, text.openImage]);

  function removeImage() {
    const marker = '![](' + image.src + ')';
    if (content.includes(marker)) change(content.replace(marker, ''));
    setEditingId(null);
    setImage(null);
  }

  function selectedMarkdownText() {
    const documentSelection = window.getSelection();
    const selectedInMarkdown = formattedBody.current?.contains(documentSelection?.anchorNode)
      && formattedBody.current.contains(documentSelection?.focusNode);
    return selectedInMarkdown ? documentSelection.toString() : '';
  }

  async function copy() {
    const input = editor.current;
    const selection = input ? content.slice(input.selectionStart, input.selectionEnd) : selectedMarkdownText();
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(selection || content);
      else {
        const buffer = !input && !selection ? document.createElement('textarea') : null;
        if (buffer) {
          buffer.value = content;
          buffer.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
          dialog.current.append(buffer);
        }
        try {
          const field = input || buffer;
          field?.focus();
          if (!selection) field?.select();
          if (!document.execCommand('copy')) throw new Error('Clipboard unavailable');
        } finally {
          buffer?.remove();
        }
      }
      setCopyStatus(text.copied);
    } catch {
      if (input) {
        input.focus();
        if (!selection) input.select();
      } else if (!selection) editMarkdown(true);
      setCopyStatus(text.copyFailed);
    }
  }

  const save = useCallback(async (useMine = false) => {
    const attempted = draftRef.current;
    const current = recordRef.current;
    if (savingRef.current || !attempted) return !attempted;
    if (!current || (!useMine && attempted.revision !== current.revision)) return false;
    savingRef.current = true;
    setSaving(true);
    setSaveError(false);
    try {
      const result = await requestNote(scope, { notes: attempted.notes, base_revision: current.revision });
      if (!mounted.current) return !result.conflict;
      if (!result.conflict) {
        const latest = draftRef.current;
        if (latest === attempted || (latest && sameNotes(latest.notes, notepadEntries(result.record)))) updateDraft(null);
        else if (latest) updateDraft({ ...latest, revision: result.record.revision });
      }
      acceptRecord(result.record);
      setLoadError(false);
      return !result.conflict;
    } catch {
      if (mounted.current) {
        setSaveError(true);
        void refresh();
      }
      return false;
    } finally {
      savingRef.current = false;
      if (mounted.current) setSaving(false);
    }
  }, [scope, acceptRecord, refresh, updateDraft]);

  useEffect(() => {
    if (!draft || !record || conflict || saving || saveError || composing) return;
    const timer = window.setTimeout(() => void save(), 650);
    return () => window.clearTimeout(timer);
  }, [draft, record, conflict, saving, saveError, composing, save]);

  function close() {
    if (uploading.current) return;
    if (localError && draftRef.current && !window.confirm(text.confirmClose)) return;
    if (!conflict) void save();
    onClose();
  }

  // A plain append reaches the chat draft once per open dialog. A delete hand-off may not use
  // that in-memory stamp as proof of delivery: the draft layer re-checks the draft server, so
  // retrying the delete must hand the note over again instead of trusting this dialog.
  async function appendSelected(note, options) {
    const body = note?.text ?? '';
    if (!onAppend || !body.trim()) return false;
    const stamp = (note?.id ?? '') + '\u0000' + body;
    const deleteAfter = options?.deleteAfter === true;
    if (!deleteAfter && appended.current === stamp) return true;
    let added = false;
    try { added = await onAppend(body, { noteId: note?.id, deleteAfter }); }
    catch { added = false; }
    if (added) appended.current = stamp;
    return added;
  }

  async function addToDraft() {
    if (adding.current || uploading.current || composing) return;
    adding.current = true;
    setAppendStatus(text.appending);
    let added = false;
    try { added = await appendSelected(selected); }
    finally { adding.current = false; }
    if (!mounted.current) return;
    setAppendStatus(added ? '' : text.appendFailed);
    if (added) close();
  }

  // Delete exactly the note version the hand-off captured, against the freshest server list.
  // Rebinding an older notes array to a newer revision would silently drop whatever another
  // device stored while the draft hand-off was in flight.
  async function deleteHandedOffNote(note) {
    if (savingRef.current) return 'failed';
    if (draftRef.current && !(await save())) return 'failed';
    let latest;
    try { ({ record: latest } = await requestNote(scope)); }
    catch { return 'failed'; }
    if (!mounted.current) return 'failed';
    acceptRecord(latest);
    const stored = notepadEntries(latest).find(item => item.id === note.id);
    if (!stored) return 'gone';
    if (stored.text !== note.text) return 'changed';
    try {
      const result = await requestNote(scope, {
        notes: notepadEntries(latest).filter(item => item.id !== note.id),
        base_revision: latest.revision,
      });
      acceptRecord(result.record);
      return result.conflict ? 'conflict' : 'deleted';
    } catch {
      if (mounted.current) void refresh();
      return 'failed';
    }
  }

  async function addToDraftAndDelete() {
    if (adding.current || uploading.current || composing || !selected) return;
    const target = { id: selected.id, text: selected.text };
    adding.current = true;
    setAppendStatus(text.appendingDelete);
    let added = false;
    try { added = await appendSelected(target, { deleteAfter: true }); }
    finally { adding.current = false; }
    if (!mounted.current) return;
    if (!added) { setAppendStatus(text.appendFailed); return; }
    const outcome = await deleteHandedOffNote(target);
    if (!mounted.current) return;
    if (outcome === 'deleted' || outcome === 'gone') {
      setAppendStatus('');
      close();
      return;
    }
    // The draft already has the text, so keep the note visible instead of pretending it is gone.
    setAppendStatus(outcome === 'changed' ? text.appendDeleteChanged : text.appendDeleteFailed);
  }

  // Hand the note to another Agent in the same instance. The server stores the copy in the
  // receiving notepad first and only then removes this one, so a failure duplicates the text
  // at worst and never loses it. The exact version on screen is what gets moved: a note that
  // changed elsewhere is kept here instead of being copied and silently deleted.
  async function transferSelected(target) {
    if (!selected || transferring.current || !target?.scope) return;
    const note = { id: selected.id, text: selected.text };
    transferring.current = true;
    setTransferPicker(false);
    setTransferStatus(text.transferring);
    try {
      if (draftRef.current && !(await save())) throw new Error('unsaved note');
      let latest;
      try { ({ record: latest } = await requestNote(scope)); }
      catch { throw new Error('unavailable'); }
      if (!mounted.current) return;
      acceptRecord(latest);
      const stored = notepadEntries(latest).find(item => item.id === note.id);
      if (!stored) { setTransferStatus(text.transferMissing); return; }
      if (stored.text !== note.text) { setTransferStatus(text.transferChanged); return; }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      let response;
      let payload;
      try {
        response = await fetch('/api/chat/notepad/' + encodeURIComponent(scope) + '/transfer', {
          method: 'POST', cache: 'no-store', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ to_scope: target.scope, note_id: note.id, base_revision: latest.revision }),
          signal: controller.signal,
        });
        payload = await response.json();
      } finally { clearTimeout(timer); }
      if (!mounted.current) return;
      const moved = payload?.record;
      if (moved?.scope === scope && validNotepadText(moved.text)
        && (moved.notes === undefined || validNotepadEntries(moved.notes))) acceptRecord(moved);
      if (response.ok && payload?.ok === true) {
        setTransferStatus('');
        setSelectedId(null);
        return;
      }
      if (response.status === 409 && payload?.transferred === true) {
        setTransferStatus(text.transferPartial);
        void refresh();
        return;
      }
      // The copy is stored in the other notepad and only this removal failed. Saying so lets
      // the user retry, which now finishes the removal instead of moving a second copy.
      if (payload?.error_code === 'notepad_transfer_source_failed') {
        setTransferStatus(text.transferPartial);
        void refresh();
        return;
      }
      // Both notepads hold something the other has not seen. Nothing was written or removed,
      // so the user is asked to look at the two copies instead of choosing one silently.
      if (payload?.error_code === 'notepad_transfer_target_edited') {
        setTransferStatus(text.transferTargetEdited);
        void refresh();
        return;
      }
      if (response.status === 404) {
        setTransferStatus(text.transferMissing);
        void refresh();
        return;
      }
      if (response.status === 409) {
        setTransferStatus(text.transferChanged);
        void refresh();
        return;
      }
      setTransferStatus(text.transferFailed);
    } catch {
      if (mounted.current) setTransferStatus(text.transferFailed);
    } finally {
      transferring.current = false;
    }
  }

  return <dialog
    ref={dialog} className={`ui-dialog agent-notepad${expanded ? ' is-expanded' : ''}`} aria-labelledby={image ? undefined : titleId}
    aria-label={image ? text.title : undefined}
    onCancel={event => { event.preventDefault(); if (image) setImage(null); else close(); }}
    onKeyDown={event => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return;
      event.preventDefault();
      void save();
    }}
  >
    {image ? <section className="agent-notepad-image-view">
      <header>
        <b>{text.image}</b>
        <div className="agent-notepad-actions">
          <button type="button" aria-label={text.zoomOut} disabled={zoom <= 0.5} onClick={() => setZoom(zoom - 0.25)}>−</button>
          <button type="button" aria-label={text.zoomIn} disabled={zoom >= 4} onClick={() => setZoom(zoom + 0.25)}>+</button>
          <button type="button" data-ui-variant="quiet" autoFocus onClick={() => setImage(null)}>{text.close}</button>
        </div>
      </header>
      <div className="agent-notepad-image-scroll" tabIndex={0}>
        <img src={image.src} alt={image.alt || text.image} style={{ width: (zoom * 100) + '%' }} />
      </div>
      <footer>
        <span>{Math.round(zoom * 100)}%</span>
        {content.includes('![](' + image.src + ')') ? <button type="button" data-ui-variant="quiet"
          onClick={removeImage}>{text.removeImage}</button> : null}
      </footer>
    </section> : <form onSubmit={event => { event.preventDefault(); void save(); }}
      onPaste={event => {
        const file = [...event.clipboardData.files].find(item => item.type.startsWith('image/'));
        if (!file) return;
        event.preventDefault();
        void attachImage(file);
      }}>
      <header>
        <div>
          <h2 id={titleId} ref={heading} tabIndex={-1}>{text.title}</h2>
          <p dir="auto">{agentName}</p>
        </div>
        <div className="agent-notepad-actions">
          {markdown ? <button type="button" data-ui-variant="quiet" onClick={() => {
            if (showMarkdown) editMarkdown();
            else { setEditingId(null); void save(); }
          }}>{showMarkdown ? text.edit : text.done}</button> : null}
          <button type="button" data-ui-variant="secondary" aria-label={text.copy} disabled={!content}
            onMouseDown={event => { if (selectedMarkdownText()) event.preventDefault(); }}
            onClick={() => void copy()}>{copyStatus === text.copied ? text.copied : text.copy}</button>
          <button type="button" data-ui-variant="quiet" aria-pressed={expanded}
            onClick={() => setExpanded(value => !value)}>{expanded ? text.restoreSize : text.fullscreen}</button>
          <button type="button" data-ui-variant="quiet" onClick={close}>{text.close}</button>
        </div>
      </header>
      <div className="agent-notepad-strip">
        <div className="agent-notepad-tabs" role="group" aria-label={text.title}>
          {notes.map(note => <button type="button" key={note.id} aria-pressed={note.id === selected?.id}
            data-ui-variant="quiet" onClick={() => { setSelectedId(note.id); setEditingId(null); setCopyStatus(''); }}>
            {noteTitle(note, text)}
          </button>)}
        </div>
        <button type="button" className="agent-notepad-new" data-ui-variant="quiet" disabled={!record && !draft}
          onClick={() => addNote()}><span aria-hidden="true">+</span> {text.add}</button>
        <button type="button" data-ui-variant="quiet" disabled={!record && !draft}
          onClick={() => imagePicker.current?.click()}>{text.addImage}</button>
        <input ref={imagePicker} type="file" accept={NOTEPAD_IMAGE_TYPES.join(',')} hidden
          onChange={event => { void attachImage(event.target.files?.[0]); event.target.value = ''; }} />
      </div>
      {showMarkdown ? <div ref={formattedBody} className="agent-notepad-markdown" dir="auto">
        <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ ...markdownComponents, img: renderImage }} skipHtml>
          {content}
        </ReactMarkdown>
      </div> : <textarea ref={editor} aria-label={text.title} dir="auto" placeholder={text.placeholder} value={content}
        maxLength={MAX_NOTEPAD_LENGTH} disabled={!record && !draft} onChange={event => change(event.target.value)}
        spellCheck={!markdown}
        onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
      />}
      {loadError ? <div className="agent-notepad-feedback">
        <span role="alert">{text.loadFailed}</span>
        <button type="button" data-ui-variant="quiet" onClick={() => void refresh()}>{text.retry}</button>
      </div> : null}
      {saveError ? <p role="alert" className="agent-notepad-feedback">{text.saveFailed}</p> : null}
      {imageStatus ? <p role="status" className="agent-notepad-feedback">{imageStatus}</p> : null}
      {appendStatus ? <p role={appendStatus === text.appendFailed || appendStatus === text.appendDeleteFailed
        || appendStatus === text.appendDeleteChanged ? 'alert' : 'status'}
        className="agent-notepad-feedback">{appendStatus}</p> : null}
      {transferStatus ? <p role={transferStatus === text.transferring ? 'status' : 'alert'}
        className="agent-notepad-feedback">{transferStatus}</p> : null}
      {copyStatus === text.copyFailed ? <p role="status">{copyStatus}</p> : null}
      {localError ? <p role="alert" className="agent-notepad-feedback">{text.localFailed}</p> : null}
      {conflict ? <div className="agent-notepad-conflict">
        <p role="alert">{text.conflict}</p>
        <details><summary>{text.latest}</summary>
          {notepadEntries(record).map(note => <pre key={note.id}>{note.text}</pre>)}
        </details>
      </div> : null}
      {transferPicker && transferTargets.length ? <div className="agent-notepad-transfer" role="group"
        aria-label={text.transferTo}>
        <p>{text.transferTo}</p>
        <div className="agent-notepad-transfer-list">
          {transferTargets.map(target => <button type="button" key={target.id} data-ui-variant="secondary"
            onClick={() => void transferSelected(target)}>{target.name}</button>)}
        </div>
        <button type="button" data-ui-variant="quiet"
          onClick={() => setTransferPicker(false)}>{text.transferCancel}</button>
      </div> : null}
      <footer>
        <span role="status">{status}</span>
        {onAppend ? <button type="button" data-ui-variant="secondary"
          disabled={!content.trim() || composing || adding.current || uploading.current}
          onClick={() => void addToDraft()}>{text.append}</button> : null}
        {onAppend && selected ? <button type="button" data-ui-variant="secondary"
          disabled={!content.trim() || composing || adding.current || uploading.current}
          onClick={() => void addToDraftAndDelete()}>{text.appendDelete}</button> : null}
        {conflict ? <>
          <button type="button" data-ui-variant="secondary" disabled={saving} onClick={() => { updateDraft(null); setSaveError(false); }}>
            {text.useLatest}
          </button>
          <button type="button" data-ui-variant="primary" disabled={saving} onClick={() => void save(true)}>{text.saveMine}</button>
        </> : <>
          {selected && transferTargets.length ? <button type="button" data-ui-variant="secondary"
            aria-expanded={transferPicker} disabled={!content.trim() || composing || uploading.current}
            onClick={() => setTransferPicker(value => !value)}>{text.transfer}</button> : null}
          {selected ? <button type="button" data-ui-variant="quiet" onClick={() => {
            changeNotes(notes.filter(note => note.id !== selected.id));
            setSelectedId(null);
          }}>{text.remove}</button> : null}
          {saveError && draft ? <button type="submit" data-ui-variant="secondary">{text.retry}</button> : null}
        </>}
      </footer>
    </form>}
  </dialog>;
}
