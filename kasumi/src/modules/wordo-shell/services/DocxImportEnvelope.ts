import type { WordoHostSnapshot } from '../stores/useWordoStore'
import {
  createDefaultPageStyle,
  createFingerprint,
  createProvenance,
  createSemanticId,
} from '../types/document'
import type { ImportResult } from './DocxImporter'

export interface DocxImportEnvelopeOptions {
  title?: string
  originalFilename?: string
  now?: () => string
}

export interface DocxImportEnvelope {
  envelope_version: 1
  kasumi_type: 'wordo'
  kasumi_version: '1.5.0-alpha.1'
  updated_at: string
  document: WordoHostSnapshot
}

export function createDocxImportEnvelope(
  result: ImportResult,
  {
    title: requestedTitle,
    originalFilename,
    now = () => new Date().toISOString(),
  }: DocxImportEnvelopeOptions = {}
): DocxImportEnvelope {
  const timestamp = now()
  const title =
    String(requestedTitle || result.title || 'Imported document').trim() || 'Imported document'
  const defaultPageStyle = createDefaultPageStyle()
  const sections = result.sections.map((section, index) => {
    const sectionId = createSemanticId('sec_import')
    return {
      sectionId,
      pmDocJson: section.pmDoc.toJSON(),
      pageStyle: {
        ...defaultPageStyle,
        id: createSemanticId('page_style'),
      },
      fingerprint: section.fingerprint,
      legacyPath: section.legacyPath,
      supportLevel: section.supportLevel,
      provenance: createProvenance('import', {
        createdAt: timestamp,
        lastModifiedAt: timestamp,
        importFingerprint: section.fingerprint,
        importLegacyPath: section.legacyPath,
      }),
      warnings: section.diagnostics ?? [],
    }
  })
  const documentId = createSemanticId('doc_import')
  const fingerprint = createFingerprint(
    [title, originalFilename || '', ...result.sections.map(section => section.fingerprint)].join(
      '|'
    )
  )

  return {
    envelope_version: 1,
    kasumi_type: 'wordo',
    kasumi_version: '1.5.0-alpha.1',
    updated_at: timestamp,
    document: {
      version: 1,
      documentId,
      title,
      metadata: {
        title,
        importSource: 'docx',
        originalFilename,
        importedAt: timestamp,
      },
      styleRegistry: [],
      defaultPageStyle,
      sections,
      styles: [],
      numbering: [],
      assets: result.assets ?? [],
      warnings: result.diagnostics ?? [],
      fingerprint,
      provenance: createProvenance('import', {
        createdAt: timestamp,
        lastModifiedAt: timestamp,
        importFingerprint: fingerprint,
      }),
      createdAt: timestamp,
      updatedAt: timestamp,
      comments: [],
      trackChanges: [],
      savedAt: timestamp,
    },
  }
}
