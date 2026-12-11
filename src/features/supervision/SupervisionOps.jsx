// Supervision management surface: pairing, dispatch, removal. HASHI owns the
// contracts; this component only sends what those handlers accept and reports
// exactly what came back. Nothing is claimed before the instance answers.
import React, { useCallback, useMemo, useState } from 'react';
import { buildDispatch, dispatchProblem, opsCapabilities, OPS_SECTIONS, supervisionOpsText } from './supervisionOps.js';
import { writeSupervision } from './supervisionClient.js';

const EMPTY_DRAFT = { model: {}, compute_voice: {}, agent: {} };

const SECTION_LABEL = { model: 'sectionModel', compute_voice: 'sectionVoice', agent: 'sectionAgent' };
const FIELD_LABEL = {
  agent: 'fieldAgent',
  default_model: 'fieldModel',
  effort: 'fieldEffort',
  voice_provider: 'fieldVoiceProvider',
  voice_name: 'fieldVoiceName',
  prompt: 'fieldPrompt',
  skills: 'fieldSkills',
};

function fieldValue(draft, section, field) {
  return (draft[section] && draft[section][field]) || '';
}

export default function SupervisionOps({ instance, model, language = 'en', onChanged }) {
  const ot = useMemo(() => supervisionOpsText(language), [language]);
  const capabilities = opsCapabilities(model && model.role);
  const administrator = capabilities.canDispatch;
  const canPair = capabilities.canPair;
  const canInvite = capabilities.canInvite;
  const canLeave = capabilities.canLeave;
  const managedRows = model && Array.isArray(model.managed) ? model.managed : [];
  const [pair, setPair] = useState({ endpoint: '', code: '' });
  const [invitation, setInvitation] = useState('');
  const [targets, setTargets] = useState([]);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');

  const run = useCallback(async (key, work) => {
    if (busy) return '';
    setBusy(key);
    setError('');
    setNote('');
    try {
      const result = await work();
      if (onChanged) await onChanged();
      return result || {};
    } catch (failure) {
      setError((failure && failure.code) || 'supervision_request_failed');
      return null;
    } finally {
      setBusy('');
    }
  }, [busy, onChanged]);

  const createInvitation = () => run('invite', async () => {
    const result = await writeSupervision(instance, '/invite', {});
    const code = String(result.code || result.invitation || '');
    setInvitation(code);
    if (!code) setNote(ot.inviteTitle);
    return result;
  });

  const submitPair = () => run('pair', async () => {
    const endpoint = pair.endpoint.trim();
    const code = pair.code.trim();
    if (!endpoint || !code) {
      setError('pair_incomplete');
      return null;
    }
    const result = await writeSupervision(instance, '/pair', { endpoint, code });
    setPair({ endpoint: '', code: '' });
    return result;
  });

  const toggleTarget = (id) => setTargets((previous) => (
    previous.includes(id) ? previous.filter((entry) => entry !== id) : previous.concat(id)
  ));

  const setField = (section, field, value) => setDraft((previous) => ({
    ...previous,
    [section]: { ...previous[section], [field]: value },
  }));

  const sendDispatch = () => run('dispatch', async () => {
    const payload = buildDispatch(targets, draft);
    const problem = dispatchProblem(payload);
    if (problem) {
      setError(problem);
      return null;
    }
    const result = await writeSupervision(instance, '/dispatch', payload);
    setDraft(EMPTY_DRAFT);
    return result;
  });

  const removeInstance = (id) => run(`kick:${id}`, () => writeSupervision(
    instance,
    `/managed/${encodeURIComponent(id)}/removal`,
    {},
  ));

  const leaveSupervision = () => run('unmanage', () => writeSupervision(instance, '/management', {}, { method: 'DELETE' }));

  if (!model || model.readOnly) {
    return (
      <section className="supervision-panel" data-supervision-ops="managed" aria-label={ot.reportScope}>
        <h2 className="supervision-section-title">{ot.controlledRestrictions}</h2>
        <ul className="supervision-rows">
          <li className="supervision-row">
            <span className="supervision-row-name">{ot.lockedCapabilities}</span>
            <span className="supervision-state" data-supervision-locked>
              {model?.managedControl
                ? (model.managedControl.enforced
                  ? model.managedControl.locked.join(', ') || ot.noLockedCapabilities
                  : ot.enforcementInactive)
                : ot.notReported}
            </span>
          </li>
          {model?.managedControl?.enforced && model.managedControl.window ? (
            <li className="supervision-row">
              <span className="supervision-row-name">{ot.allowedWindow}</span>
              <span className="supervision-state">{model.managedControl.window}</span>
            </li>
          ) : null}
          <li className="supervision-row">
            <span className="supervision-row-name">{ot.administratorConnection}</span>
            <span className="supervision-state">{ot.notReported}</span>
          </li>
          <li className="supervision-row">
            <span className="supervision-row-name">{ot.reportScope}</span>
            <span className="supervision-state">{ot.notReported}</span>
          </li>
        </ul>
        <p className="supervision-empty">{ot.unmanageNote}</p>
        <button type="button" className="supervision-switch" disabled={Boolean(busy)} onClick={leaveSupervision}>
          {ot.unmanage}
        </button>
        {error ? <p className="supervision-empty">{ot.actionFailed} <code>{error}</code></p> : null}
      </section>
    );
  }

  return (
    <section className="supervision-panel" data-supervision-ops="administrator" aria-label={ot.dispatchTitle}>
      {(canPair || canInvite) ? (
        <>
          {canPair ? <h2 className="supervision-section-title">{ot.pairTitle}</h2> : null}
          <div className="supervision-form">
            {canPair ? (
              <>
              <input
                type="url"
                aria-label={ot.pairEndpoint}
                placeholder={ot.pairEndpoint}
                value={pair.endpoint}
                onChange={(event) => setPair({ ...pair, endpoint: event.target.value })}
              />
              <input
                type="text"
                aria-label={ot.pairCode}
                placeholder={ot.pairCode}
                value={pair.code}
                onChange={(event) => setPair({ ...pair, code: event.target.value })}
              />
              </>
            ) : null}
            {canPair ? (
              <button type="button" className="supervision-switch" disabled={Boolean(busy)} onClick={submitPair}>
                {ot.pairSubmit}
              </button>
            ) : null}
            {canInvite ? (
              <button type="button" className="supervision-switch" disabled={Boolean(busy)} onClick={createInvitation}>
                {ot.inviteSubmit}
              </button>
            ) : null}
          </div>
          {invitation ? (
            <p className="supervision-state" data-supervision-invitation>{ot.inviteCode}: <code>{invitation}</code></p>
          ) : null}

          {administrator ? (<>
          <h2 className="supervision-section-title">{ot.dispatchTitle}</h2>
          {managedRows.length === 0 ? <p className="supervision-empty">{ot.dispatchNoTargets}</p> : (
            <ul className="supervision-rows" data-supervision-targets>
              {managedRows.map((row) => {
                const id = String(row.id || row.label || '');
                return (
                  <li className="supervision-row" key={`target:${id}`}>
                    <label className="supervision-target">
                      <input
                        type="checkbox"
                        checked={targets.includes(id)}
                        onChange={() => toggleTarget(id)}
                      />
                      <span>{row.label || id}</span>
                    </label>
                    <button
                      type="button"
                      className="supervision-switch"
                      disabled={Boolean(busy)}
                      onClick={() => removeInstance(id)}
                    >
                      {ot.kick}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {Object.keys(OPS_SECTIONS).map((section) => (
            <fieldset className="supervision-fieldset" key={`section:${section}`}>
              <legend>{ot[SECTION_LABEL[section]]}</legend>
              {OPS_SECTIONS[section].map((field) => {
                const long = field === 'prompt' || field === 'skills';
                const common = {
                  'aria-label': `${ot[SECTION_LABEL[section]]} ${ot[FIELD_LABEL[field]]}`,
                  value: fieldValue(draft, section, field),
                  onChange: (event) => setField(section, field, event.target.value),
                };
                return long ? (
                  <textarea key={`${section}:${field}`} rows={2} placeholder={ot[FIELD_LABEL[field]]} {...common} />
                ) : (
                  <input key={`${section}:${field}`} type="text" placeholder={ot[FIELD_LABEL[field]]} {...common} />
                );
              })}
            </fieldset>
          ))}
          <button type="button" className="supervision-switch" data-supervision-dispatch disabled={Boolean(busy)} onClick={sendDispatch}>
            {ot.dispatchSubmit}
          </button>
          </>) : <p className="supervision-empty">{ot.needsAdministrator}</p>}
        </>
      ) : null}
      {canLeave ? (<>
        <p className="supervision-empty">{ot.unmanageNote}</p>
        <button type="button" className="supervision-switch" data-supervision-unmanage disabled={Boolean(busy)} onClick={leaveSupervision}>
          {ot.unmanage}
        </button>
      </>) : null}
      {busy ? <p className="supervision-state">{ot.busy}</p> : null}
      {error ? <p className="supervision-empty">{ot.actionFailed} <code>{error}</code></p> : null}
      {note ? <p className="supervision-state">{note}</p> : null}
    </section>
  );
}
