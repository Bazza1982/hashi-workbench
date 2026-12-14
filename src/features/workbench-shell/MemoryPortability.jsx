import { useEffect, useId, useRef, useState } from 'react';
import { saveBlob } from '../fileshare/fileLibraryDownload.js';
import { writePlainClipboard } from '../chat-panel/messageClipboardPolicy.js';
import {
  DEFAULT_PCM_SCOPE, PCM_EXPORT_FILENAME, PCM_PREVIEW_ACTIONS, pcmConfirmation, readPcmFile, requestPcmExchange,
} from './memoryExchangeClient.js';
import { memoryExchangeText } from './memoryExchangeText.js';
import './memory-portability.css';

function failureText(error, text, action) {
  if (error.status === 413 || error.code === 'pcm_too_large') return text.large;
  if (['hashi_connection_changed', 'connection_changed'].includes(error.code)) return text.connection;
  if (error.code === 'pcm_conflict' || error.code === 'exchange_plan_stale') return text.stale;
  if ([401, 403].includes(error.status)) return text.auth;
  if (error.status === 404) return text.unsupported;
  if (error.status === 400 || error.code === 'file_read_failed') return text.invalid;
  return action === 'import' ? text.unknown : text.error;
}

function Totals({ entries }) {
  return <dl className="pcm-exchange-totals">{entries.map(([key, label, value]) => (
    <div key={key}><dt>{label}</dt><dd>{value}</dd></div>
  ))}</dl>;
}

function ImportDetails({ plan, text, showTotals = true }) {
  const additions = new Map(plan.additions.map(item => [item.index, item.text]));
  const labels = { add: text.toAdd, duplicate: text.duplicate, conflict: text.conflict, blocked: text.blocked };
  const reasons = { already_in_memory: text.already, external_instructions_not_applied: text.instruction };
  const notes = [...(plan.origin_notes || [])];
  return <>
    {showTotals ? <Totals entries={PCM_PREVIEW_ACTIONS.map(key => [key, labels[key], plan.counts[key]])} /> : null}
    <details>
      <summary>{text.details}</summary>
      <ol className="pcm-exchange-list">
        {plan.items.map((item, index) => <li key={index}>
          <strong>{labels[item.action] || text.other}</strong>
          <span>{item.title || (text.entry + ' ' + (item.index + 1))}</span>
          {reasons[item.reason] ? <small>{reasons[item.reason]}</small> : null}
          {additions.has(item.index) ? <pre>{additions.get(item.index)}</pre> : null}
        </li>)}
      </ol>
    </details>
    {notes.length ? <details className="pcm-exchange-notes">
      <summary>{text.notes}</summary><ul>{notes.map((note, index) => <li key={index}>{note}</li>)}</ul>
    </details> : null}
  </>;
}

function ImportResult({ receipt, text }) {
  const { result, plan } = receipt;
  const entries = [['applied', text.applied, result.applied],
    ['duplicate', text.duplicate, result.duplicates], ['blocked', text.blocked, result.blocked]];
  for (const [key, label] of [['skipped', text.skipped], ['conflicts', text.conflict], ['failed', text.failed]]) {
    const value = result[key];
    if (Array.isArray(value) || Number.isSafeInteger(value)) entries.push([key, label, Array.isArray(value) ? value.length : value]);
  }
  // HASHI applies this verified plan atomically. Only associate the reviewed
  // entries with the receipt when its confirmed totals match that plan.
  const confirmedPlan = result.applied === plan.counts.add
    && result.duplicates === plan.counts.duplicate
    && result.blocked === plan.counts.blocked
    && plan.counts.conflict === 0
    && entries.slice(3).every(([, , value]) => value === 0);
  return <div className="pcm-exchange-result">
    <div role="status"><h4>{text.result}</h4><Totals entries={entries} /></div>
    {confirmedPlan ? <ImportDetails plan={plan} text={text} showTotals={false} /> : null}
  </div>;
}

function ExchangeForm({ target, mode, text, setOperationBusy }) {
  const id = useId();
  const [file, setFile] = useState(null);
  const [paste, setPaste] = useState('');
  const [include, setInclude] = useState(DEFAULT_PCM_SCOPE);
  const [preview, setPreview] = useState(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const importPreviewTitle = useRef(null);
  const inFlight = useRef(null);
  const fileInput = useRef(null);
  useEffect(() => () => {
    if (inFlight.current) {
      inFlight.current.abort();
      setOperationBusy(false);
    }
  }, [setOperationBusy]);
  useEffect(() => {
    if (mode === 'import' && preview) importPreviewTitle.current?.scrollIntoView?.({ block: 'nearest' });
  }, [mode, preview]);

  const clearReview = () => {
    setPreview(null); setResult(null); setError(''); setNotice('');
  };

  function chooseFile(next) {
    if (!next || inFlight.current) return;
    clearReview();
    setFile(next);
  }

  async function run(operation, handle) {
    if (inFlight.current) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setBusy(true);
    setOperationBusy(true);
    setError('');
    setNotice('');
    try {
      await handle(controller.signal);
    } catch (err) {
      if (!controller.signal.aborted) setError(failureText(err, text, operation));
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
      if (!controller.signal.aborted) {
        setBusy(false);
        setOperationBusy(false);
      }
    }
  }

  const previewImport = () => run('preview', async signal => {
    setPreview(null);
    setResult(null);
    const input = file ? await readPcmFile(file) : { content: paste };
    if (signal.aborted) return;
    const plan = await requestPcmExchange(target, 'preview', { body: input, signal });
    if (!signal.aborted) setPreview({ input, plan });
  });

  const confirmImport = () => run('import', async signal => {
    const { plan, input } = preview;
    const body = pcmConfirmation(plan, input);
    setPreview(null);
    const result = await requestPcmExchange(target, 'import', { body, signal });
    if (!signal.aborted) setResult({ result, plan });
  });

  const previewExport = () => run('export', async signal => {
    setPreview(null);
    const snapshot = await requestPcmExchange(target, 'export', { include, signal });
    if (!signal.aborted) setPreview(snapshot);
  });

  function toggleInclude(key, checked) {
    clearReview();
    setInclude(current => checked ? [...current, key] : current.filter(entry => entry !== key));
  }

  const isImport = mode === 'import';
  return <div className="pcm-exchange-form" aria-busy={busy}>
    {isImport ? <>
      <div className="pcm-exchange-drop"
        onDragOver={event => event.preventDefault()}
        onDrop={event => { event.preventDefault(); chooseFile(event.dataTransfer.files[0]); }}>
        <div className="pcm-exchange-actions">
          <button type="button" data-ui-variant="secondary" disabled={busy}
            aria-describedby={id + '-file-hint'} onClick={() => fileInput.current?.click()}>{text.file}</button>
        </div>
        <small id={id + '-file-hint'}>{text.drop}</small>
        <input ref={fileInput} type="file" accept=".json,.zip,.md,.txt" hidden disabled={busy}
          onChange={event => chooseFile(event.currentTarget.files[0])} />
        {file ? <div className="pcm-exchange-actions">
          <span>{file.name}</span>
          <button type="button" data-ui-variant="quiet" disabled={busy} onClick={() => {
            setFile(null); fileInput.current.value = ''; clearReview();
          }}>{text.remove}</button>
        </div> : null}
      </div>
      <label className="pcm-exchange-field" htmlFor={id + '-paste'}>
        <span>{text.paste}</span>
        <textarea id={id + '-paste'} rows={3} value={paste} disabled={busy || Boolean(file)}
          onChange={event => { setPaste(event.currentTarget.value); clearReview(); }} />
      </label>
      <details className="pcm-exchange-guide">
        <summary>{text.guide}</summary>
        <ul><li>{text.chatgpt}</li><li>{text.claude}</li><li>{text.gemini}</li></ul>
      </details>
      <div className="pcm-exchange-actions">
        <button type="button" data-ui-variant="secondary" disabled={busy || (!file && !paste.trim())}
          onClick={previewImport}>{text.previewImport}</button>
      </div>
      {preview ? <div className="pcm-exchange-result">
        <h4 ref={importPreviewTitle}>{text.plan}</h4>
        <p>{target.agentLabel} · {target.instanceLabel}</p>
        <ImportDetails plan={preview.plan} text={text} />
        {preview.plan.counts.add > 0 ? <button type="button" data-ui-variant="primary" disabled={busy}
          onClick={confirmImport}>{text.confirm}</button> : <p>{text.noAdd}</p>}
      </div> : null}
      {result ? <ImportResult receipt={result} text={text} /> : null}
    </> : <>
      <p>{text.defaultScope}</p>
      <details className="pcm-exchange-scope">
        <summary>{text.advanced}</summary>
        <label><input type="checkbox" checked={include.includes('persona')} disabled={busy}
          onChange={event => toggleInclude('persona', event.currentTarget.checked)} />{text.persona}</label>
        <label><input type="checkbox" checked={include.includes('system')} disabled={busy}
          onChange={event => toggleInclude('system', event.currentTarget.checked)} />{text.system}</label>
        <p className="pcm-exchange-hcc-note">{text.hccUnavailable}</p>
      </details>
      <div className="pcm-exchange-actions">
        <button type="button" data-ui-variant="secondary" disabled={busy}
          onClick={previewExport}>{text.previewExport}</button>
      </div>
      {preview ? <div className="pcm-exchange-result">
        <h4>{text.exportReady}</h4>
        <p>{target.agentLabel} · {target.instanceLabel}</p>
        <Totals entries={[['redactions', text.redactions, preview.document.source?.redactions ?? 0],
          ['omissions', text.omissions, preview.document.source?.omissions?.length ?? 0]]} />
        {preview.document.source?.omissions?.length ? (
          <ul className="pcm-exchange-notes">{preview.document.source.omissions.map((note, index) => <li key={index}>{note}</li>)}</ul>
        ) : null}
        {preview.text ? <details>
          <summary>{text.contents}</summary>
          <textarea aria-label={text.contents} readOnly rows={3} value={preview.text} />
        </details> : <p>{text.empty}</p>}
        <div className="pcm-exchange-actions">
          <button type="button" data-ui-variant="primary" onClick={() => saveBlob(preview.blob, PCM_EXPORT_FILENAME)}>{text.download}</button>
          <button type="button" data-ui-variant="secondary" disabled={!preview.text}
            onClick={() => run('copy', async signal => {
              const copied = await writePlainClipboard(preview.text);
              if (!signal.aborted) setNotice(copied ? text.copied : text.copyFailed);
            })}>{text.copy}</button>
        </div>
      </div> : null}
    </>}
    {busy ? <p role="status">{text.busy}</p> : null}
    {error ? <p className="pcm-exchange-error" role="alert">{error}</p> : null}
    {notice ? <p role="status">{notice}</p> : null}
  </div>;
}

export default function MemoryPortability({
  language, agents = [], activeAgentId, connectionId = '', connectionScope = '', instanceLabel, disabled,
}) {
  const text = memoryExchangeText(language);
  const titleId = useId();
  const [selected, setSelected] = useState('');
  const [mode, setMode] = useState('import');
  const [operationBusy, setOperationBusy] = useState(false);
  const selectedAgent = agents.find(agent => agent.id === selected)
    || agents.find(agent => agent.id === activeAgentId) || agents[0];
  const target = selectedAgent?.id && connectionId && connectionScope
    ? {
      agentId: selectedAgent.id,
      agentLabel: selectedAgent.displayName || selectedAgent.display_name || selectedAgent.name || selectedAgent.id,
      connectionId, connectionScope, instanceLabel: instanceLabel || connectionId,
    } : null;

  return <section className="pcm-exchange" aria-labelledby={titleId}>
    <header className="pcm-exchange-heading">
      <h3 id={titleId}>{text.title}</h3>
      <p>{text.subtitle}</p>
      {instanceLabel || connectionId ? <p>{text.instance} · <strong>{instanceLabel || connectionId}</strong></p> : null}
    </header>
    {target && !disabled ? <>
      <label className="pcm-exchange-field">
        <span>{text.agent}</span>
        <select value={selectedAgent.id} disabled={operationBusy} onChange={event => setSelected(event.currentTarget.value)}>
          {agents.map(agent => <option key={agent.id} value={agent.id}>{agent.displayName || agent.display_name || agent.name || agent.id}</option>)}
        </select>
      </label>
      <div className="pcm-exchange-tabs" role="group" aria-label={text.title}>
        <button type="button" data-ui-variant="secondary" aria-pressed={mode === 'import'} disabled={operationBusy}
          onClick={() => setMode('import')}>{text.importTab}</button>
        <button type="button" data-ui-variant="secondary" aria-pressed={mode === 'export'} disabled={operationBusy}
          onClick={() => setMode('export')}>{text.exportTab}</button>
      </div>
      <ExchangeForm key={JSON.stringify([connectionId, connectionScope, target.agentId, mode])}
        target={target} mode={mode} text={text} setOperationBusy={setOperationBusy} />
    </> : <p role="status">{text.unavailable}</p>}
  </section>;
}
