export const NEXCEL_WORKBOOK_CONTRACT_VERSION: '1.0.0'
export const NEXCEL_WORKBOOK_LIMITS: Readonly<Record<string, number>>
export interface NexcelContractDiagnostic {
  code: string
  severity: 'warning' | 'error'
  message: string
  json_pointer?: string
}
export interface NexcelContractReport {
  valid: boolean
  writable: boolean
  legacy: boolean
  unsupported: boolean
  diagnostics: NexcelContractDiagnostic[]
  truncated: boolean
  envelope: Record<string, unknown> | null
}
export function parseNexcelEnvelope(input: unknown): Record<string, unknown> | null
export function validateNexcelEnvelope(input: unknown): NexcelContractReport
export function deterministicNexcelId(prefix: string, seed: string): string
export function migrateLegacyNexcelEnvelope(
  input: unknown,
  options?: { artefactId?: string }
): Record<string, unknown> | null
export function workbookTables(envelope: unknown): Record<string, unknown>[]
