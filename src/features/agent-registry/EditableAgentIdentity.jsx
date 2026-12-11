import { useEffect, useState } from 'react';
import AgentAvatar from '../agent-avatar/AgentAvatar.jsx';

export default function EditableAgentIdentity({ agent, onSave, ui, compact = false, connectionId = '', connectionScope = '', initialEditing = false }) {
  const [editingName, setEditingName] = useState(Boolean(initialEditing));
  const [draftName, setDraftName] = useState(agent.displayName || agent.name);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraftName(agent.displayName || agent.name);
  }, [agent.displayName, agent.name]);

  const save = async (fields) => {
    if (typeof onSave !== 'function') return;
    setSaving(true);
    try {
      await onSave(agent.id, fields);
    } finally {
      setSaving(false);
    }
  };

  const saveName = async () => {
    const nextName = draftName.trim() || agent.name;
    setEditingName(false);
    if (nextName !== (agent.displayName || agent.name)) {
      await save({ display_name: nextName });
    }
  };

  return (
    <span className={`identity-editor ${compact ? 'compact' : ''}`}>
      <span className="identity-avatar">
        <AgentAvatar agent={agent} connectionId={connectionId} connectionScope={connectionScope} />
      </span>
      {editingName && typeof onSave === 'function' ? (
        <input
          className="name-edit"
          value={draftName}
          onChange={(event) => setDraftName(event.target.value)}
          onBlur={saveName}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') saveName();
            if (event.key === 'Escape') {
              setDraftName(agent.displayName || agent.name);
              setEditingName(false);
            }
          }}
          autoFocus
        />
      ) : typeof onSave === 'function' ? (
        <button
          type="button"
          className="agent-name-button"
          title={ui.editDisplayName}
          disabled={saving}
          onClick={(event) => {
            event.stopPropagation();
            setEditingName(true);
          }}
        >
          {agent.displayName || agent.name}
        </button>
      ) : <span className="agent-name-button is-read-only" title={ui.editDisplayName}>
        {agent.displayName || agent.name}
      </span>}
    </span>
  );
}
