export const AGENT_NOTEPAD_EVENT = 'workbench.agent_notepad.changed';
export const MAX_NOTEPAD_LENGTH = 32_000;
export const MAX_NOTEPAD_IMAGE_BYTES = 5 * 1024 * 1024;
export const NOTEPAD_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
// One source of truth for the image id shape: everything that has to recognise an image
// reference in note text (including the transfer copy) derives from this pattern, so an
// extension of a different length (webp) cannot fall out of a hand-written slice.
export const NOTEPAD_IMAGE_ID_PATTERN = '[a-f0-9]{64}\\.(?:png|jpg|webp|gif)';
export const NOTEPAD_IMAGE_ID = new RegExp('^' + NOTEPAD_IMAGE_ID_PATTERN + '$', 'u');
export const NOTEPAD_IMAGE_ID_AT = new RegExp('^' + NOTEPAD_IMAGE_ID_PATTERN, 'u');

export function notepadImagePath(scope, id) {
  return '/api/chat/notepad/' + encodeURIComponent(scope) + '/images/' + id;
}

export function validNotepadText(value) {
  return typeof value === 'string' && value.length <= MAX_NOTEPAD_LENGTH;
}

export function notepadEntries(record) {
  if (Array.isArray(record?.notes)) return record.notes;
  return record?.text ? [{ id: 'legacy', text: record.text }] : [];
}

export function validNotepadEntries(notes) {
  return Array.isArray(notes) && notes.every(note => note &&
    typeof note.id === 'string' && /^[a-z0-9-]{1,64}$/u.test(note.id) && validNotepadText(note.text))
    && new Set(notes.map(note => note.id)).size === notes.length;
}
