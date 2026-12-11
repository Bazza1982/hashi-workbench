import {
  deterministicNexcelId as deterministicRuntimeId,
  migrateLegacyNexcelEnvelope as migrateRuntimeEnvelope,
} from '../../../../shared/nexcel_workbook_contract.js'
import type { NexcelEnvelopeV2 } from './types'

export function deterministicNexcelId(prefix: string, seed: string): string {
  return deterministicRuntimeId(prefix, seed)
}

export function migrateLegacyNexcelEnvelope(
  input: unknown,
  artefactId: string
): NexcelEnvelopeV2 | null {
  const migrated = migrateRuntimeEnvelope(input, { artefactId })
  return migrated?.envelope_version === 2 ? (migrated as NexcelEnvelopeV2) : null
}
