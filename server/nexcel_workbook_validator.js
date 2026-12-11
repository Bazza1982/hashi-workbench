import { validateNexcelEnvelope } from '../shared/nexcel_workbook_contract.js';

export class NexcelWorkbookValidationError extends Error {
  constructor(code, message, status, report) {
    super(message);
    this.name = 'NexcelWorkbookValidationError';
    this.code = code;
    this.status = status;
    this.report = report;
  }
}
export function inspectNexcelPayload(payload, artefactType) {
  if (artefactType !== 'kasumi.nexcel') return {
    valid: true,
    writable: true,
    legacy: false,
    unsupported: false,
    diagnostics: [],
    truncated: false,
    envelope: null,
  };
  return validateNexcelEnvelope(payload?.content);
}

function throwInvalid(report, operation) {
  const limited = report.diagnostics.some((item) => item.code === 'nexcel.limit_exceeded');
  throw new NexcelWorkbookValidationError(
    limited ? 'nexcel_workbook_limit_exceeded' : 'nexcel_workbook_invalid',
    `Nexcel workbook contract is invalid for ${operation}.`,
    limited ? 413 : 422,
    report,
  );
}

export function assertNexcelWorkbookCreate(payload, artefactType) {
  const report = inspectNexcelPayload(payload, artefactType);
  if (!report.valid) throwInvalid(report, 'creation');
  return report;
}

export function assertNexcelWorkbookUpdate(currentPayload, nextPayload, artefactType) {
  const report = inspectNexcelPayload(nextPayload, artefactType);
  if (!report.valid) throwInvalid(report, 'update');
  if (!report.writable && currentPayload?.content !== nextPayload?.content) {
    throw new NexcelWorkbookValidationError(
      'nexcel_workbook_read_only',
      'Unsupported Nexcel workbook versions must remain byte-identical.',
      409,
      report,
    );
  }
  return report;
}
