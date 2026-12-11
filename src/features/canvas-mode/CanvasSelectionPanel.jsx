import CanvasIcon, { canvasNodeIconName } from './CanvasIcon.jsx';
import { formatCanvasText } from './canvasText.js';
import CanvasSidePanel from './CanvasSidePanel.jsx';

const NODE_TYPE_TEXT = Object.freeze({
  agent: 'nodeTypeAgent',
  artefact: 'nodeTypeArtefact',
  group: 'nodeTypeGroup',
  message: 'nodeTypeMessage',
  note: 'nodeTypeNote',
  result: 'nodeTypeResult',
  task: 'nodeTypeTask',
});

function nodeTitle(node, text) {
  return node.data?.title
    || node.data?.display_name
    || node.data?.artefact_id
    || node.data?.agent_id
    || text[NODE_TYPE_TEXT[node.type]]
    || node.id;
}

export default function CanvasSelectionPanel({
  onClose,
  onSelectNode,
  resize,
  selectedEdges,
  selectedNodes,
  text,
}) {
  const count = selectedNodes.length + selectedEdges.length;
  return (
    <CanvasSidePanel
      badge={formatCanvasText(text.selectionCount, { count })}
      className="canvas-selection-panel"
      icon="select"
      onClose={onClose}
      resize={resize}
      text={text}
      title={text.selectionSummary}
    >
      <div className="canvas-selection-totals">
        <span>{formatCanvasText(text.selectionNodes, { count: selectedNodes.length })}</span>
        <span>{formatCanvasText(text.selectionEdges, { count: selectedEdges.length })}</span>
      </div>
      {selectedNodes.length ? (
        <ul className="canvas-inspector-list">
          {selectedNodes.map((node) => (
            <li key={node.id}>
              <button
                type="button"
                className="canvas-inspector-list-button nodrag nopan"
                onClick={() => onSelectNode(node.id)}
              >
                <CanvasIcon name={canvasNodeIconName(node.type, node.data)} />
                <span className="canvas-inspector-list-title" dir="auto">
                  {nodeTitle(node, text)}
                </span>
                <span className="canvas-inspector-list-meta">
                  {text[NODE_TYPE_TEXT[node.type]] || node.type}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {selectedEdges.length ? (
        <ul className="canvas-inspector-list">
          {selectedEdges.map((edge) => (
            <li key={edge.id}>
              <span className="canvas-inspector-list-title">{text.nodeTypeEdge}</span>
              <span className="canvas-inspector-list-meta" dir="auto">
                {edge.source} → {edge.target}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </CanvasSidePanel>
  );
}
