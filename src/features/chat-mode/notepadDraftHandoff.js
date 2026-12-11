import { NOTEPAD_IMAGE_ID, NOTEPAD_IMAGE_TYPES, MAX_NOTEPAD_IMAGE_BYTES, notepadImagePath } from '../../../shared/agent_notepad_contract.js';
import { MAX_CHAT_DRAFT_ATTACHMENTS } from '../../../shared/chat_draft_contract.js';
import { composerDraftKey, readComposerDraft, readComposerDraftAttachments } from '../chat-panel/composerDraftPolicy.js';
import { appendDraftAttachmentsAndSync, draftAttachmentIds, getComposerDraftScope, pullDraftFromServer,
  stageDraftAttachments } from '../chat-panel/composerDraftSync.js';

// A hand-off to the draft must be idempotent on retry. Keying it on the note id plus its
// exact content (not on the dialog instance) survives closing and reopening the notepad,
// so a retry after a failed deletion never appends the same note to the draft twice.
const HANDOFF_MARKER_PREFIX = 'workbench-notepad-handoff:';
const HANDOFF_MARKER_TTL_MS = 24 * 60 * 60 * 1000;

function handoffIdentity(noteId, content) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < content.length; index += 1) {
    hash ^= content.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return (noteId || 'note') + ':' + hash.toString(16) + ':' + content.length.toString(16);
}

function handoffMarker(key, noteId, content) {
  return HANDOFF_MARKER_PREFIX + key + '|' + handoffIdentity(noteId, content);
}

function readHandoff(marker) {
  try {
    const raw = sessionStorage.getItem(marker);
    if (!raw) return null;
    const stored = JSON.parse(raw);
    if (!Number.isFinite(stored?.at) || Date.now() - stored.at > HANDOFF_MARKER_TTL_MS) {
      sessionStorage.removeItem(marker);
      return null;
    }
    return stored;
  } catch {
    return null;
  }
}

// The note is delivered when the draft still holds its paragraph as one block. The text above it
// may have been rewritten since the note arrived, so the surrounding draft is not compared: only
// the note paragraph itself has to survive, as a paragraph rather than as a coincidental tail.
function draftHoldsNoteParagraph(draftText, paragraph) {
  const current = (typeof draftText === 'string' ? draftText : '').replace(/\r\n?/gu, '\n').trim();
  const target = (paragraph || '').replace(/\r\n?/gu, '\n').trim();
  if (!target) return true;
  const blankLineBefore = /\n[ \t]*\n[ \t]*$/u;
  const blankLineAfter = /^[ \t]*\n[ \t]*\n/u;
  for (let index = current.indexOf(target); index !== -1; index = current.indexOf(target, index + 1)) {
    const before = current.slice(0, index);
    const after = current.slice(index + target.length);
    if ((!before || blankLineBefore.test(before)) && (!after || blankLineAfter.test(after))) return true;
  }
  return false;
}

// A retry skips the append only for a hand-off that already wrote once and whose paragraph is
// still there. Without a recorded attempt this is the first write and the note is always
// appended: a draft that merely contains the same words proves nothing.
function handoffDelivered(draftText, recorded, text) {
  if (!text) return true;
  if (!recorded) return false;
  return draftHoldsNoteParagraph(draftText, text);
}

function draftReadFailed(pulled) {
  return Boolean(pulled?.conflict || pulled?.error || pulled?.offline || pulled?.stale || pulled?.ok === false);
}

function rememberHandoff(marker, delivered) {
  try {
    sessionStorage.setItem(marker, JSON.stringify({ at: Date.now(), ...delivered }));
  } catch { /* Session storage may be unavailable; the dialog keeps its own guard. */ }
}

export async function appendNotepadToDraft(content, { noteScope, noteId, connectionId, connectionScope, agentId,
  isCurrent, deleteAfter = false }) {
  const key = composerDraftKey(connectionId, agentId, connectionScope);
  const scope = getComposerDraftScope(connectionId, agentId, connectionScope);
  if (!scope || !key || !isCurrent()) return false;
  // Only the append-and-delete path records a marker: a plain append is the user's explicit
  // choice each time, while a delete hand-off is retried mechanically after a failed delete.
  const marker = deleteAfter ? handoffMarker(key, noteId, content) : '';
  const recorded = marker ? readHandoff(marker) : null;

  const images = new Map();
  const body = content.replace(/!\[[^\]\n]*\]\(([^)\s]+)\)/gu, (reference, url) => {
    const id = url.split('/').at(-1);
    if (!NOTEPAD_IMAGE_ID.test(id) || url !== notepadImagePath(noteScope, id)) return reference;
    images.set(id, url);
    return '';
  });
  const text = body.trim() ? body : '';
  if ((!text && !images.size) || images.size > MAX_CHAT_DRAFT_ATTACHMENTS) return false;

  // The draft server decides whether a retry still has its copy. A recorded hand-off and this
  // browser's cache only describe what was handed over, so they are never proof on their own:
  // another device may have cleared the draft while the note itself survived.
  const pulled = await pullDraftFromServer(scope, key, readComposerDraft(key), {
    attachmentIds: draftAttachmentIds(readComposerDraftAttachments(key)),
  });
  if (draftReadFailed(pulled) || !isCurrent()) return false;

  const draftText = readComposerDraft(key);
  const heldIds = new Set(draftAttachmentIds(readComposerDraftAttachments(key)));
  const recordedIds = Array.isArray(recorded?.attachmentIds) ? recorded.attachmentIds : [];
  const recordedImages = recorded?.imageAttachments && typeof recorded.imageAttachments === 'object'
    ? recorded.imageAttachments : null;
  // Images this hand-off already attached are not uploaded a second time on a retry: the same
  // bytes would come back as a new attachment and the draft would hold two copies. Each note
  // image is matched to the attachment this hand-off staged for it, so an image the user removed
  // is restored on its own while the images the draft still holds stay untouched.
  let imagesToStage;
  if (!recorded) {
    imagesToStage = [...images];
  } else if (recordedImages) {
    imagesToStage = [...images].filter(([imageId]) => !heldIds.has(recordedImages[imageId]));
  } else if (recordedIds.length === images.size && recordedIds.every(id => heldIds.has(id))) {
    // Recorded before per-image tracking, with every attachment it staged still in the draft.
    imagesToStage = [];
  } else {
    // Which image a recorded attachment belongs to cannot be proven here. Re-uploading could
    // duplicate the images the draft kept, so the note stays until that can be confirmed.
    return false;
  }
  if (heldIds.size + imagesToStage.length > MAX_CHAT_DRAFT_ATTACHMENTS) return false;
  const files = [];
  for (const [id, url] of imagesToStage) {
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
    if (!response.ok || !isCurrent()) return false;
    const blob = await response.blob();
    if (!NOTEPAD_IMAGE_TYPES.includes(blob.type) || !blob.size || blob.size > MAX_NOTEPAD_IMAGE_BYTES) return false;
    files.push(new File([blob], 'note-image-' + id.slice(0, 12) + '.' + id.split('.').at(-1), { type: blob.type }));
  }
  if (!isCurrent()) return false;
  const staged = await stageDraftAttachments(scope, files);
  if (staged.length !== files.length || !isCurrent()) return false;
  const stagedIds = draftAttachmentIds(staged);
  // Attachments this hand-off already has in the draft stay recorded across retries: a retry
  // that uploads nothing must not erase the record of what this hand-off already added. The
  // per-image map says which attachment stands for which note image, so a later retry tops up
  // only the images the draft is actually missing.
  const keptIds = recordedIds.filter(id => heldIds.has(id));
  const imageAttachments = { ...(recordedImages || {}) };
  imagesToStage.forEach(([imageId], index) => {
    if (stagedIds[index]) imageAttachments[imageId] = stagedIds[index];
  });
  const handoffIds = [...new Set([...keptIds, ...stagedIds])];
  // Recorded before the write: a refused draft (503, offline, conflict) leaves the hand-off
  // known, so its retry resumes this one instead of appending a second copy of it.
  if (marker) rememberHandoff(marker, { text, attachmentIds: handoffIds, imageAttachments });
  // A delete hand-off skips the append only for its own earlier delivery; a plain append is an
  // explicit repeat and always appends.
  const appendText = deleteAfter && handoffDelivered(draftText, recorded, text) ? '' : text;
  const result = await appendDraftAttachmentsAndSync(scope, key, staged, { isCurrent, text: appendText });
  // The draft may hold the text in the local cache while the server write failed (503,
  // conflict, offline). Deleting the note then would lose its only durable copy.
  if (result.applied !== true) return false;
  if (marker) rememberHandoff(marker, { text, attachmentIds: handoffIds, imageAttachments, appliedAt: Date.now() });
  return true;
}
