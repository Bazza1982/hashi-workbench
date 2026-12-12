import React, { useEffect, useMemo, useRef, useState } from 'react';

import { getSupervisionText } from './supervisionText.js';
import { SUPERVISION_REPORTS, reportFailure, summariseReport } from './supervisionPolicy.js';
import { readSupervisionSummary } from './supervisionClient.js';

function windowLabel(t, seconds) {
  if (seconds % 86400 === 0) return t.reportWindowDays.replace('{n}', String(seconds / 86400));
  return t.reportWindowHours.replace('{n}', String(Math.round(seconds / 3600)));
}

export function reportBody(t, state, entryId = '') {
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
      {entryId === 'violations' ? null : (
        <dl className="supervision-report-facts">
          <div><dt>{t.reportEvents}</dt><dd data-report-fact="events">{report.eventCount}</dd></div>
          <div><dt>{t.reportQueued}</dt><dd data-report-fact="queued">{report.queuedCount}</dd></div>
          <div><dt>{t.reportManaged}</dt><dd data-report-fact="managed">{report.managedInstances}</dd></div>
          <div><dt>{t.reportReceived}</dt><dd data-report-fact="received">{report.receivedTotal}</dd></div>
        </dl>
      )}
      {report.coverageReported ? (
        <p className="supervision-hint" data-report-coverage={report.receivedCoverage.counted}>
          <span data-coverage="label">{t.reportCoverage}</span>{' '}
          <span data-coverage="counted">{report.receivedCoverage.counted}</span>
          {' · '}
          <span data-coverage="window">{windowLabel(t, report.receivedCoverage.windowSeconds)}</span>
          {report.receivedCoverage.oldestEpoch ? (
            <>{' · '}<span data-coverage="oldest">{t.reportCoverageEarliest} {new Date(report.receivedCoverage.oldestEpoch * 1000).toLocaleString()}</span></>
          ) : null}
        </p>
      ) : (
        <p className="supervision-hint" data-report-coverage="unreported">{t.reportCoverageUnreported}</p>
      )}
      {entryId === 'violations' ? (
        report.policySourceAvailable ? (
          report.policyAlerts.length ? (
            <ul className="supervision-rows" data-report-violations="listed">
              {report.policyAlerts.map((alert) => (
                <li className="supervision-row" key={alert.kind + '-' + alert.occurredEpoch + '-' + alert.instance} data-report-alert={alert.kind}>
                  <div className="supervision-row-main">
                    <span className="supervision-row-title">{alert.kind === 'clock_skew' ? t.reportAlertClockSkew : t.reportAlertStateModified}</span>
                    <span className="supervision-hint" data-report-alert-at={alert.occurredEpoch}>
                      {new Date(alert.occurredEpoch * 1000).toLocaleString()}
                      {alert.instance ? ' · ' + alert.instance : ''}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="supervision-hint" data-report-violations="empty">{t.reportViolationsEmpty}</p>
          )
        ) : (
          <>
            <p className="supervision-hint" data-report-policy-source="unavailable">{t.reportPolicySourceUnavailable}</p>
            <p className="supervision-hint" data-report-violations="unavailable">{t.reportViolationsUnavailable}</p>
          </>
        )
      ) : null}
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
      const failure = reportFailure(error);
      if (failure.unauthorised && typeof onUnauthorised === 'function') onUnauthorised();
      setState({ status: 'failed', report: null, error: failure.code });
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