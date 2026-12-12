import React, { useEffect, useMemo, useRef, useState } from 'react';

import { getSupervisionText } from './supervisionText.js';
import { POLICY_EVENT_KINDS, SUPERVISION_REPORTS, summariseReport } from './supervisionPolicy.js';
import { readSupervisionSummary } from './supervisionClient.js';

function windowLabel(t, seconds) {
  if (seconds % 86400 === 0) return t.reportWindowDays.replace('{n}', String(seconds / 86400));
  return t.reportWindowHours.replace('{n}', String(Math.round(seconds / 3600)));
}

function reportBody(t, state, entryId = '') {
  if (state.status === 'loading') {
    return <p className="supervision-hint" data-report-state="loading">{t.reportLoading}</p>;
  }
  if (state.status === 'failed') {
    const unauthorised = state.error === 'supervision_forbidden' || state.error === 'supervision_unauthorised';
    return (
      <p className="supervision-error" data-report-state={unauthorised ? 'unauthorised' : 'failed'}>
        {unauthorised ? t.reportUnauthorised : t.reportFailed}
      </p>
    );
  }
  if (state.status !== 'ready' || !state.report) return null;
  const report = state.report;
  return (
    <div className="supervision-report" data-report-state="ready">
      <dl className="supervision-report-facts">
        <div><dt>{t.reportEvents}</dt><dd data-report-fact="events">{report.eventCount}</dd></div>
        <div><dt>{t.reportQueued}</dt><dd data-report-fact="queued">{report.queuedCount}</dd></div>
        <div><dt>{t.reportManaged}</dt><dd data-report-fact="managed">{report.managedInstances}</dd></div>
        <div><dt>{t.reportReceived}</dt><dd data-report-fact="received">{report.receivedTotal}</dd></div>
      </dl>
      {report.receivedCoverage.counted ? (
        <p className="supervision-hint" data-report-coverage={report.receivedCoverage.counted}>
          <span data-coverage="label">{t.reportCoverage}</span>{' '}
          <span data-coverage="counted">{report.receivedCoverage.counted}</span>
          {' · '}
          <span data-coverage="window">{windowLabel(t, report.receivedCoverage.windowSeconds)}</span>
          {report.receivedCoverage.oldestEpoch ? (
            <>{' · '}<span data-coverage="oldest">{t.reportCoverageEarliest} {new Date(report.receivedCoverage.oldestEpoch * 1000).toLocaleString()}</span></>
          ) : null}
        </p>
      ) : null}
      {entryId === 'violations' ? (
        <p className="supervision-hint" data-report-policy-source>
          {t.reportPolicySource.replace('{kinds}', POLICY_EVENT_KINDS.join(' · '))}
        </p>
      ) : null}
      {report.violations.length ? (
        <ul className="supervision-report-violations" data-report-violations="some">
          {report.violations.map((row) => (
            <li key={row.kind} data-violation-kind={row.kind}>{row.kind} · {row.count}</li>
          ))}
        </ul>
      ) : (
        <p className="supervision-hint" data-report-violations="none">{t.reportViolationsEmpty}</p>
      )}
      {report.generatedAt ? (
        <p className="supervision-hint" data-report-generated>{t.reportGenerated} {report.generatedAt}</p>
      ) : null}
    </div>
  );
}

// Three reports over the summary HASHI already keeps: a day, a week and the
// policy events worth a second look. Every number here is a count; the payload
// never carries message text, prompts, paths or credentials, and this view adds
// nothing of its own.
export default function SupervisionReports({ instance, language = 'en', onUnauthorised } = {}) {
  const t = useMemo(() => getSupervisionText(language), [language]);
  const [open, setOpen] = useState('');
  const [state, setState] = useState({ status: 'idle', report: null, error: '' });
  const sequence = useRef(0);

  // Another instance means the numbers on screen belong to someone else.
  useEffect(() => {
    sequence.current += 1;
    setOpen('');
    setState({ status: 'idle', report: null, error: '' });
  }, [instance]);

  const load = async (id, windowSeconds) => {
    sequence.current += 1;
    const mine = sequence.current;
    setOpen(id);
    setState({ status: 'loading', report: null, error: '' });
    try {
      const raw = await readSupervisionSummary(instance, windowSeconds);
      if (mine !== sequence.current) return;
      setState({ status: 'ready', report: summariseReport(raw, windowSeconds), error: '' });
    } catch (error) {
      if (mine !== sequence.current) return;
      const code = String(error && error.code ? error.code : '');
      if (!code && error && error.status === 403 && typeof onUnauthorised === 'function') onUnauthorised();
      setState({ status: 'failed', report: null, error: code || (error && error.status === 403 ? 'supervision_forbidden' : 'supervision_unavailable') });
    }
  };

  return (
    <div className="supervision-reports" data-supervision-panel="activity">
      <p className="supervision-hint">{t.activityIntro}</p>
      <ul className="supervision-rows">
        {SUPERVISION_REPORTS.map((entry) => (
          <li className="supervision-row" key={entry.id} data-report={entry.id}>
            <div className="supervision-row-main">
              <span className="supervision-row-title">{t[entry.titleKey]}</span>
              <span className="supervision-row-meta">{windowLabel(t, entry.windowSeconds)}</span>
            </div>
            <button
              type="button"
              className="supervision-action"
              data-report-open={entry.id}
              aria-expanded={open === entry.id}
              onClick={() => load(entry.id, entry.windowSeconds)}
            >
              {t.reportOpen}
            </button>
          </li>
        ))}
      </ul>
      {open ? reportBody(t, state, open) : null}
    </div>
  );
}