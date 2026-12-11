/** Visual controls shared by server menus and explicitly local frontend menus. */
export function CommandMenuRows({ rows, blocked = false, disabledLabel, onAction }) {
  return <div className="command-menu-rows">{rows.map((row, rowIndex) =>
    <div className="command-menu-row" key={rowIndex}>{row.map((button, index) =>
      button.url && !button.disabled && !blocked
        ? <a key={index} className="command-menu-link" href={button.url} target="_blank" rel="noopener noreferrer">{button.text}</a>
        : <button key={index} type="button" data-ui-variant="secondary"
            disabled={blocked || button.disabled} title={button.disabled ? disabledLabel : undefined}
            onClick={() => void onAction(button)}>{button.text}</button>)}</div>)}</div>;
}

export function CommandMenuFooter({ ui, pending = false, onBack, onRefresh, refreshDisabled = false, onClose }) {
  return <div className="command-menu-footer">
    {onBack ? <button type="button" data-ui-variant="quiet" disabled={pending} onClick={onBack}>{ui.commandMenuBack}</button> : null}
    {onRefresh ? <button type="button" data-ui-variant="quiet" disabled={pending || refreshDisabled} onClick={() => void onRefresh()}>{ui.commandMenuRefresh}</button> : null}
    <button type="button" data-ui-variant="quiet" disabled={pending} onClick={onClose}>{ui.commandMenuClose}</button>
    {pending ? <span role="status">{ui.commandMenuPending}</span> : null}
  </div>;
}
