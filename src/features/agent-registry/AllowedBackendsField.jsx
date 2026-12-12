/**
 * The create-agent "other allowed backends" multi-select.
 *
 * Picking a backend opens every model behind it, so the default backend is
 * always part of the selection: it renders checked and cannot be cleared.
 * Extras are plain toggle chips; there is no per-model second level.
 */
export function AllowedBackendsField({
  backends = [],
  defaultBackend = '',
  selected = [],
  disabled = false,
  text = {},
  onChange,
}) {
  if (!backends.length) return null;
  const isDefault = (backend) => backend === defaultBackend;
  const isChecked = (backend) => isDefault(backend) || selected.includes(backend);
  const toggle = (backend, checked) => {
    if (isDefault(backend)) return;
    const next = checked
      ? [...selected.filter((item) => item !== backend), backend]
      : selected.filter((item) => item !== backend);
    onChange?.(next);
  };
  return (
    <fieldset
      className="agent-create-field agent-create-allowed-backends"
      data-allowed-backends=""
      style={{ display: 'block', margin: '0 0 10px', padding: 0, border: 0 }}
    >
      <legend style={{ padding: 0 }}>{text.allowedBackends}</legend>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '6px' }}>
        {backends.map((backend) => {
          const locked = isDefault(backend);
          return (
            <label
              key={backend}
              data-backend-choice={backend}
              data-backend-default={locked ? 'true' : 'false'}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
            >
              <input
                type="checkbox"
                checked={isChecked(backend)}
                disabled={disabled || locked}
                onChange={(event) => toggle(backend, event.target.checked)}
              />
              <span>{backend}</span>
              {locked ? (
                <em style={{ fontStyle: 'normal', opacity: 0.7 }}>
                  {text.allowedBackendsDefault}
                </em>
              ) : null}
            </label>
          );
        })}
      </div>
      <p style={{ margin: '6px 0 0', fontSize: '12px', opacity: 0.75 }}>
        {text.allowedBackendsHint}
      </p>
    </fieldset>
  );
}

export default AllowedBackendsField;
