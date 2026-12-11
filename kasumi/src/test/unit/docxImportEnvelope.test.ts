import { describe, expect, it } from 'vitest'

import { wordoSchema } from '../../modules/wordo-shell/editor/schema'
import { createDocxImportEnvelope } from '../../modules/wordo-shell/services/DocxImportEnvelope'
import type { ImportResult } from '../../modules/wordo-shell/services/DocxImporter'
import { createDocumentWarning, createFingerprint } from '../../modules/wordo-shell/types/document'

describe('createDocxImportEnvelope', () => {
  it('preserves converted content, assets, provenance and diagnostics for host persistence', () => {
    const sectionWarning = createDocumentWarning('docx.section_warning', 'Section warning')
    const documentWarning = createDocumentWarning('docx.document_warning', 'Document warning')
    const result: ImportResult = {
      title: 'Source title',
      sections: [
        {
          pmDoc: wordoSchema.nodes.doc.create(null, [
            wordoSchema.nodes.paragraph.create(null, wordoSchema.text('Imported body')),
          ]),
          fingerprint: createFingerprint('Imported body'),
          legacyPath: 'sample.docx/sections/0',
          supportLevel: 'degraded_with_warning',
          diagnostics: [sectionWarning],
        },
      ],
      assets: [
        {
          id: 'asset_demo',
          mimeType: 'image/png',
          src: 'data:image/png;base64,AA==',
        },
      ],
      warnings: ['Document warning'],
      diagnostics: [documentWarning],
    }

    const envelope = createDocxImportEnvelope(result, {
      title: 'Reviewed title',
      originalFilename: 'sample.docx',
      now: () => '2026-08-18T12:00:00.000Z',
    })

    expect(envelope).toMatchObject({
      envelope_version: 1,
      kasumi_type: 'wordo',
      kasumi_version: '1.5.0-alpha.1',
      updated_at: '2026-08-18T12:00:00.000Z',
      document: {
        version: 1,
        title: 'Reviewed title',
        metadata: {
          importSource: 'docx',
          originalFilename: 'sample.docx',
        },
        assets: result.assets,
        warnings: [documentWarning],
        comments: [],
        trackChanges: [],
      },
    })
    expect(envelope.document.sections[0]).toMatchObject({
      legacyPath: 'sample.docx/sections/0',
      supportLevel: 'degraded_with_warning',
      warnings: [sectionWarning],
    })
    expect(envelope.document.sections[0].pmDocJson).toMatchObject({
      type: 'doc',
      content: [{ type: 'paragraph' }],
    })
  })
})
