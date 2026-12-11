import {
  validateNexcelEnvelope as validateRuntimeEnvelope,
  type NexcelContractDiagnostic,
} from '../../../../shared/nexcel_workbook_contract.js'
import type { NexcelEnvelopeV2 } from './types'

export interface NexcelWorkbookValidationReport {
  valid: boolean
  writable: boolean
  legacy: boolean
  unsupported: boolean
  diagnostics: NexcelContractDiagnostic[]
  truncated: boolean
  envelope: Record<string, unknown> | null
}

export function validateNexcelEnvelope(input: unknown): NexcelWorkbookValidationReport {
  return validateRuntimeEnvelope(input)
}

export function assertWritableNexcelEnvelope(input: unknown): NexcelEnvelopeV2 {
  const report = validateNexcelEnvelope(input)
  if (!report.valid || !report.writable || report.legacy || !report.envelope) {
    const code = report.diagnostics[0]?.code ?? 'nexcel.contract.read_only'
    throw new Error(`Nexcel workbook is not writable: ${code}`)
  }
  return report.envelope as NexcelEnvelopeV2
}
