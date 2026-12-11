import CanvasIcon, { canvasNodeIconName } from './CanvasIcon.jsx';

export default function CanvasNodeList({ nodes, onClose, onSelect, text }) {
  return (
    <aside className="canvas-node-list" aria-label={text.listHeading}>
      <header>
        <strong>{text.listHeading}</strong>
        <button type="button" data-ui-variant="quiet" onClick={onClose}><CanvasIcon name="close" />{text.close}</button>
      </header>
      <ol>
        {nodes.map((node) => (
          <li key={node.id}>
            <button type="button" onClick={() => onSelect(node.id)}>
              <span className="canvas-node-list-type"><CanvasIcon name={canvasNodeIconName(node.type, node.data)} />{node.type}</span>
              <span dir="auto">{node.data.title || node.data.display_name || node.id}</span>
            </button>
          </li>
        ))}
      </ol>
    </aside>
  );
}
