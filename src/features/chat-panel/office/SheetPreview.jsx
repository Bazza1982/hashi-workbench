import { useEffect, useState } from 'react';

import { sheetToSheets } from './parseSheet.js';

export default function SheetPreview({ buffer, csv = false, labels, onFailure }) {
  const [sheets, setSheets] = useState(null);
  const [active, setActive] = useState(0);
  useEffect(() => {
    let live = true;
    try {
      const parsed = sheetToSheets(buffer, { csv });
      if (live) setSheets(parsed);
    } catch {
      onFailure('office_parse_failed');
    }
    return () => { live = false; };
  }, [buffer, csv, onFailure]);
  if (!sheets) {
    return (
      <p className="attachment-office-status" role="status">
        {labels.attachmentViewerParsing || 'Preparing preview…'}
      </p>
    );
  }
  if (!sheets.length) {
    return (
      <p className="attachment-office-status" role="status">
        {labels.attachmentViewerOfficeEmpty || 'This document has no readable text.'}
      </p>
    );
  }
  const sheet = sheets[Math.min(active, sheets.length - 1)];
  return (
    <div className="attachment-office-sheet">
      {sheets.length > 1 ? (
        <div className="attachment-office-tabs" role="tablist">
          {sheets.map((entry, index) => (
            <button key={entry.name} type="button" role="tab" aria-selected={index === active}
              className={index === active ? 'is-active' : ''} onClick={() => setActive(index)}>
              {entry.name}
            </button>
          ))}
        </div>
      ) : null}
      <div className="attachment-office-scroll">
        <table className="attachment-office-table">
          <tbody>
            {sheet.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.map((cell, cellIndex) => (
                  <td key={cellIndex}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}