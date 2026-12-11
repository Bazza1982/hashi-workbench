import { useEffect, useState } from 'react';
import { normalizeAnnouncementMessages } from '../../../shared/announcement_contract.js';
import { announcementText } from './announcementText.js';
import './announcement-editor.css';

export default function AnnouncementEditor({ board, language = 'en' }) {
  const text = announcementText(language);
  const [draft, setDraft] = useState(() => board.revision === null ? '' : board.messages.join('\n'));
  const [revision, setRevision] = useState(board.revision);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');
  const [locked, setLocked] = useState(false);

  useEffect(() => {
    if (revision === null && board.revision !== null && !board.error) {
      setDraft(board.messages.join('\n'));
      setRevision(board.revision);
    }
  }, [board.revision, board.messages, board.error, revision]);

  const save = async () => {
    if (revision === null || board.error || saving || locked) return;
    let messages;
    try {
      messages = normalizeAnnouncementMessages(draft.split(/\r?\n/u).map(line => line.trim()).filter(Boolean));
    } catch {
      setStatus('invalid');
      return;
    }
    setSaving(true);
    setStatus('');
    const result = await board.save(messages, revision);
    setSaving(false);
    if (result.ok) {
      setRevision(result.board.revision);
      setDraft(result.board.messages.join('\n'));
      setStatus('saved');
      return;
    }
    setStatus(result.code);
    if (result.code === 'conflict' || result.code === 'uncertain') setLocked(true);
  };

  const reload = async () => {
    if (saving) return;
    setSaving(true);
    const result = await board.reload();
    setSaving(false);
    if (!result.ok) {
      setStatus('unavailable');
      return;
    }
    setDraft(result.board.messages.join('\n'));
    setRevision(result.board.revision);
    setStatus('');
    setLocked(false);
  };

  const message = status ? text[status] : board.loading ? text.loading : board.error ? text.unavailable : '';
  return <section className="announcement-editor">
    <p>{text.hint}</p>
    <label htmlFor="announcement-editor-text">{text.label}</label>
    <textarea id="announcement-editor-text" rows="8" value={draft}
      disabled={saving || revision === null}
      onChange={(event) => { setDraft(event.target.value); if (!locked) setStatus(''); }} />
    <div className="announcement-editor-actions">
      <button type="button" data-ui-variant="secondary"
        disabled={saving || revision === null || Boolean(board.error) || locked}
        onClick={() => void save()}>{saving ? text.saving : text.save}</button>
      <button type="button" data-ui-variant="quiet" disabled={saving}
        onClick={() => void reload()}>{text.reload}</button>
    </div>
    {message ? <p role="status" className="announcement-editor-status">{message}</p> : null}
  </section>;
}
