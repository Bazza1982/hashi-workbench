import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { countsLine, getSupervisionText, switchLabel } from './supervisionText.js';
import { normalizeSupervision, supervisionTabs, supervisionCounts, mergeSwitchReceipt } from './supervisionPolicy.js';
import { isCurrentRead, nextReadSequence } from './supervisionOps.js';
import { readSupervision, setSupervisionSwitch } from './supervisionClient.js';
import SupervisionReports from './SupervisionReports.jsx';
import SupervisionOps from './SupervisionOps.jsx';
import { supervisionOpsText } from './supervisionOps.js';
import './supervision.css';

function timestamp(value, locale) {
  if (!value) return '';
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  try {
    return new Date(parsed).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' });
  } catch (error) {
    return value;
  }
}

const TAB_COPY = {
  overview: 'tabOverview',
  instances: 'tabInstances',
  configuration: 'tabConfiguration',
  control: 'tabControl',
  activity: 'tabActivity',
};

export default function SupervisionMode({ instance, language = 'en', locale = 'en', onExit } = {}) {
  const t = useMemo(() => getSupervisionText(language), [language]);
  const ot = useMemo(() => supervisionOpsText(language), [language]);
  const [state, setState] = useState({ status: 'loading', raw: null, error: '' });
  const [tab, setTab] = useState('overview');
  const [saving, setSaving] = useState('');
  const [saveError, setSaveError] = useState('');
  const alive = useRef(true);
  // A receipt carries no instance id, so the console has to remember which
  // instance the write was started for and drop anything that lands after the
  // operator moved to another one.
  const activeInstance = useRef(instance);
  const activeSave = useRef(null);
  // One sequence per instance: an abandoned read for A must not invalidate the
  // read B started after the operator moved there.
  const loadSeq = useRef(new Map());

  const load = useCallback(async () => {
    if (!instance) {
      setState({ status: 'unavailable', raw: null, error: '' });
      return;
    }
    if (activeInstance.current !== instance) return;
    const sequence = nextReadSequence(loadSeq.current, instance);
    setState((previous) => ({ ...previous, status: previous.raw ? previous.status : 'loading' }));
    try {
      const raw = await readSupervision(instance);
      if (!alive.current || !isCurrentRead(loadSeq.current, instance, sequence)) return;
      // A surface started for A may answer after the operator moved to B; its
      // refresh must not repaint B with A's snapshot.
      if (activeInstance.current !== instance) return;
      setState({ status: 'ready', raw, error: '' });
    } catch (error) {
      if (!alive.current || !isCurrentRead(loadSeq.current, instance, sequence)) return;
      // A surface started for A may answer after the operator moved to B; its
      // refresh must not repaint B with A's snapshot.
      if (activeInstance.current !== instance) return;
      const code = (error && error.code) || 'supervision_request_failed';
      setState({ status: code === 'supervision_backend_unavailable' ? 'unavailable' : 'error', raw: null, error: code });
    }
  }, [instance]);

  useEffect(() => {
    if (activeInstance.current !== instance) {
      activeInstance.current = instance;
      setState({ status: instance ? 'loading' : 'unavailable', raw: null, error: '' });
      setSaveError('');
      // Returning to an instance starts a new view of its state. An older
      // save from that same instance must leave the new view and lock alone.
      activeSave.current = null;
      setSaving('');
    }
  }, [instance]);

  useEffect(() => {
    alive.current = true;
    load();
    return () => { alive.current = false; };
  }, [load]);

  const model = useMemo(() => (state.raw ? normalizeSupervision(state.raw, t) : null), [state.raw, t]);
  const tabs = supervisionTabs(model);
  const counts = supervisionCounts(model);

  useEffect(() => {
    if (model && !tabs.includes(tab)) setTab('overview');
  }, [model, tabs, tab]);

  const toggle = useCallback(async (name, next) => {
    if (!model || activeInstance.current !== instance || activeSave.current) return;
    const request = Symbol();
    activeSave.current = request;
    const ownsSave = () => alive.current && activeSave.current === request;
    setSaving(name);
    setSaveError('');
    try {
      const receipt = await setSupervisionSwitch(instance, name, next);
      if (!ownsSave()) return;
      setState((previous) => ({ status: 'ready', raw: mergeSwitchReceipt(previous.raw, receipt), error: '' }));
    } catch (error) {
      if (ownsSave()) setSaveError((error && error.code) || 'supervision_request_failed');
    } finally {
      if (ownsSave()) {
        activeSave.current = null;
        setSaving('');
      }
    }
  }, [instance, model]);

  const back = onExit ? (
    <button type="button" className="supervision-exit" onClick={onExit}>{t.back}</button>
  ) : null;

  if (state.status === 'unavailable') {
    return (
      <main className="supervision-mode" data-supervision-state="unavailable">
        <div className="supervision-head"><h1 className="supervision-title">{t.title}</h1>{back}</div>
        <p className="supervision-notice">{t.unavailableBody}</p>
      </main>
    );
  }

  if (state.status === 'loading') {
    return (
      <main className="supervision-mode" data-supervision-state="loading">
        <div className="supervision-head"><h1 className="supervision-title">{t.title}</h1>{back}</div>
        <p className="supervision-notice">{t.loading}</p>
      </main>
    );
  }

  if (state.status === 'error') {
    return (
      <main className="supervision-mode" data-supervision-state="error">
        <div className="supervision-head"><h1 className="supervision-title">{t.title}</h1>{back}</div>
        <div className="supervision-error">
          <strong>{t.errorTitle}</strong>
          <p>{t.errorBody}</p>
          <div><code>{state.error}</code></div>
          <div><button type="button" className="supervision-exit" onClick={load}>{t.reload}</button></div>
        </div>
      </main>
    );
  }

  const roleCopy = model.role === 'managed' ? t.roleManaged : model.role === 'administrator' ? t.roleAdministrator : t.roleStandalone;
  const rowFor = (entry) => (
    <li className="supervision-row" key={`${entry.kind}:${entry.id || entry.label}`}>
      <span className="supervision-row-name">{entry.label || entry.id || t.instancePeer}</span>
      <span className="supervision-badge">{entry.kindLabel}</span>
      <span className="supervision-state" data-supervision-receipt={entry.lastReceipt ? 'set' : 'empty'}>
        {entry.lastReceipt
          ? `${ot.receipt}: ${entry.lastReceipt.result || ''}${entry.lastReceipt.at ? ` · ${timestamp(entry.lastReceipt.at, locale)}` : ''}`
          : `${ot.receipt}: ${ot.receiptNone}`}
      </span>
      <span className="supervision-state">
        {entry.statusLabel}
        {entry.lastSeen ? ` · ${t.lastSeen} ${timestamp(entry.lastSeen, locale)}` : ''}
      </span>
    </li>
  );

  // What a managed instance actually received, not a repeated label: the overlay
  // is the administrator's applied sections, which is the only real evidence the
  // payload carries about what is being controlled here.
  const overlaySections = model && model.overlay ? Object.keys(model.overlay).sort() : [];

  const body = () => {
    // Reports are their own panel: they read a different HASHI route and must not
    // wait for the snapshot this tab already has.
    if (tab === 'activity') {
      return <SupervisionReports instance={instance} language={language} />;
    }
    if (tab === 'instances') {
      const rows = [...model.managed, ...model.peers];
      return (
        <section className="supervision-panel" aria-label={t.tabInstances}>
          <h2 className="supervision-section-title">{t.instancesTitle}</h2>
          {rows.length === 0 ? <p className="supervision-empty">{t.instancesEmpty}</p> : <ul className="supervision-rows">{rows.map(rowFor)}</ul>}
          <SupervisionOps instance={instance} model={model} language={language} onChanged={load} />
        </section>
      );
    }
    if (tab === 'configuration') {
      return (
        <section className="supervision-panel" aria-label={t.tabConfiguration}>
          <h2 className="supervision-section-title">{t.configurationTitle}</h2>
          <SupervisionOps instance={instance} model={model} language={language} onChanged={load} />
          {model.lastApply ? (
            <ul className="supervision-rows">
              <li className="supervision-row">
                <span className="supervision-row-name">{t.lastApply}</span>
                <span className="supervision-state">
                  {model.lastApply.result || t.applyNone}
                  {model.lastApply.at ? ` · ${timestamp(model.lastApply.at, locale)}` : ''}
                </span>
              </li>
            </ul>
          ) : <p className="supervision-empty">{t.configurationEmpty}</p>}
        </section>
      );
    }
    if (tab === 'control') {
      return (
        <section className="supervision-panel" aria-label={t.tabControl}>
          <h2 className="supervision-section-title">{t.controlTitle}</h2>
          {model.events.length === 0 ? <p className="supervision-empty">{t.controlEmpty}</p> : (
            <ul className="supervision-rows">
              {model.events.map((entry, index) => (
                <li className="supervision-row" key={`event:${index}`}>
                  <span className="supervision-row-name">{entry.kind || '—'}</span>
                  <span className="supervision-state">
                    {entry.result || '—'}
                    {entry.at ? ` · ${timestamp(entry.at, locale)}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      );
    }
    return (
      <div className="supervision-panel">
        {model.readOnly ? (
          <section className="supervision-notice" data-supervision-managed="readonly">
            <strong>{t.managedTitle}</strong>
            <p>{model.administrator ? `${model.administrator.instance}` : t.managedEmpty}</p>
            <p>{t.managedBody}</p>
            <p data-supervision-managed-sections>
              {t.managedOverlay}: {overlaySections.length ? overlaySections.join(', ') : t.managedOverlayNone}
            </p>
          </section>
        ) : null}
        {model.readOnly ? <SupervisionOps instance={instance} model={model} language={language} onChanged={load} /> : null}
        <section className="supervision-panel" aria-label={t.switchesTitle}>
          <h2 className="supervision-section-title">{t.switchesTitle}</h2>
          {model.switches.length === 0 ? <p className="supervision-empty">{t.switchesEmpty}</p> : (
            <ul className="supervision-rows">
              {model.switches.map((entry) => (
                <li className="supervision-row" key={entry.name} data-supervision-switch={entry.name}>
                  <span className="supervision-row-name">{switchLabel(t, entry.name)}</span>
                  <span className="supervision-state">{entry.on ? t.switchOn : t.switchOff}</span>
                  {model.readOnly ? null : (
                    <button
                      type="button"
                      className="supervision-switch"
                      aria-pressed={entry.on}
                      disabled={Boolean(saving)}
                      onClick={() => toggle(entry.name, !entry.on)}
                    >
                      {saving === entry.name ? t.switchSaving : entry.on ? t.switchOff : t.switchOn}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {saveError ? <p className="supervision-empty">{t.switchFailed} <code>{saveError}</code></p> : null}
        </section>
      </div>
    );
  };

  return (
    <main className="supervision-mode" data-supervision-state="ready" data-supervision-role={model.role}>
      <div className="supervision-head">
        <h1 className="supervision-title">{t.title}</h1>
        <span className="supervision-subtitle">{t.subtitle}</span>
        {back}
      </div>
      <div className="supervision-meta" data-supervision-meta>
        <span>{t.roleLabel}: {roleCopy}</span>
        {model.instance ? <span>{t.instanceSelf}: {model.instance}</span> : null}
        {model.policyVersion ? <span>{t.policyVersion}: {model.policyVersion}</span> : null}
        {model.updatedAt ? <span>{t.updatedAt}: {timestamp(model.updatedAt, locale)}</span> : null}
        <span data-supervision-counts>{countsLine(t, counts, model.switches.length)}</span>
      </div>
      <div className="supervision-tabs" role="tablist" aria-label={t.title}>
        {tabs.map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            className="supervision-tab"
            aria-selected={tab === name}
            onClick={() => setTab(name)}
          >
            {t[TAB_COPY[name]]}
          </button>
        ))}
      </div>
      {body()}
    </main>
  );
}