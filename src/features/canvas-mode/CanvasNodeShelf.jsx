import { agentStatusTone } from '../agent-registry/agentRegistryPolicy.js';
import CanvasIcon from './CanvasIcon.jsx';
import { defaultApprovalPolicy } from '../../../shared/canvas_approval_contract.js';

export default function CanvasNodeShelf({
  agents,
  onAddAgent,
  onCreateNode,
  text,
}) {
  return (
    <aside className="canvas-shelf" aria-label={text.shelfHeading}>
      <header><strong>{text.shelfHeading}</strong></header>
      <div className="canvas-shelf-create">
        <button type="button" onClick={() => onCreateNode('hal', { title: text.nodeTypeHal, text: '' })}>
          <CanvasIcon name="hal" />
          {text.addHal}
        </button>
        <button type="button" onClick={() => onCreateNode('task', { title: text.addTask, task_status: 'todo', text: '' })}>
          <CanvasIcon name="task" />
          {text.addTask}
        </button>
        <button type="button" onClick={() => onCreateNode('result', { title: text.addResult, text: '' })}>
          <CanvasIcon name="result" />
          {text.addResult}
        </button>
        <button type="button" onClick={() => onCreateNode('artefact', { title: text.addArtefact, artefact_id: '' })}>
          <CanvasIcon name="artefact" />
          {text.addArtefact}
        </button>
        <button
          type="button"
          onClick={() => onCreateNode('approval', {
            title: text.nodeTypeApproval,
            approval_question: '',
            requester_agent_id: '',
            approval_policy: defaultApprovalPolicy('human'),
          })}
        >
          <CanvasIcon name="approval" />
          {text.addApproval}
        </button>
      </div>
      <div className="canvas-shelf-list" aria-label={text.agents}>
        {agents.filter((agent) => agent.isActive !== false).map((agent) => (
          <button
            key={agent.id}
            type="button"
            className="canvas-agent-option"
            onClick={() => onAddAgent(agent)}
          >
            <CanvasIcon name="agent" />
            <span dir="auto">{agent.displayName || agent.name || agent.id}</span>
            <span className={`status-dot ${agentStatusTone(agent)}`} aria-hidden="true" />
          </button>
        ))}
      </div>
    </aside>
  );
}
