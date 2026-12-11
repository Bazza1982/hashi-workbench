import CanvasIcon from './CanvasIcon.jsx';

export default function CanvasSidePanel({
  badge,
  children,
  className = '',
  icon,
  onClose,
  resize,
  text,
  title,
}) {
  const classes = ['canvas-inspector', 'canvas-side-panel', className].filter(Boolean).join(' ');
  return (
    <aside className={classes} aria-label={title}>
      <div
        className="canvas-side-panel-resizer"
        role="separator"
        tabIndex={0}
        aria-label={text.panelResize}
        aria-orientation="vertical"
        aria-valuemax={resize.max}
        aria-valuemin={resize.min}
        aria-valuenow={resize.width}
        onKeyDown={resize.onResizeKeyDown}
        onPointerCancel={resize.onResizePointerCancel}
        onPointerDown={resize.onResizePointerDown}
        onPointerMove={resize.onResizePointerMove}
        onPointerUp={resize.onResizePointerUp}
      />
      <header>
        <div className="canvas-inspector-header">
          <CanvasIcon name={icon} />
          <div className="canvas-inspector-header-text">
            <strong>{title}</strong>
            {badge ? <span className="canvas-inspector-type-badge">{badge}</span> : null}
          </div>
        </div>
        <button
          type="button"
          className="canvas-side-panel-close"
          data-ui-variant="quiet"
          aria-label={text.panelClose}
          title={text.panelClose}
          onClick={onClose}
        >
          <CanvasIcon name="close" />
        </button>
      </header>
      <div className="canvas-side-panel-content">
        {children}
      </div>
    </aside>
  );
}
