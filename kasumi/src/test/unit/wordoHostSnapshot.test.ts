import { afterEach, describe, expect, it } from 'vitest'

import { wordoSchema } from '../../modules/wordo-shell/editor/schema'
import { useWordoStore } from '../../modules/wordo-shell/stores/useWordoStore'
import {
  createDefaultPageStyle,
  createDocumentWarning,
  createFingerprint,
  createProvenance,
} from '../../modules/wordo-shell/types/document'

describe('Wordo host snapshot fidelity', () => {
  afterEach(() => {
    useWordoStore.getState().resetDocument()
  })

  it('round-trips imported document and section metadata through save/reopen snapshots', () => {
    const defaultPageStyle = createDefaultPageStyle({ id: 'page_default_import' })
    const warning = createDocumentWarning('docx.import_warning', 'Imported with warning', {
      id: 'warning_import',
    })
    const provenance = createProvenance('import', {
      createdAt: '2026-08-18T12:00:00.000Z',
      lastModifiedAt: '2026-08-18T12:00:00.000Z',
    })
    const loaded = useWordoStore.getState().loadHostSnapshot({
      version: 1,
      documentId: 'doc_imported',
      title: 'Imported document',
      metadata: {
        title: 'Imported document',
        importSource: 'docx',
        originalFilename: 'source.docx',
        importedAt: '2026-08-18T12:00:00.000Z',
      },
      styleRegistry: [],
      defaultPageStyle,
      sections: [
        {
          sectionId: 'section_imported',
          pmDocJson: wordoSchema.nodes.doc
            .create(null, [
              wordoSchema.nodes.paragraph.create(null, wordoSchema.text('Persistent text')),
            ])
            .toJSON(),
          fingerprint: createFingerprint('Persistent text'),
          legacyPath: 'source.docx/sections/0',
          supportLevel: 'degraded_with_warning',
          provenance,
          warnings: [warning],
        },
      ],
      assets: [
        {
          id: 'asset_imported',
          mimeType: 'image/png',
          src: 'data:image/png;base64,AA==',
        },
      ],
      warnings: [warning],
      fingerprint: createFingerprint('Imported document'),
      provenance,
      createdAt: '2026-08-18T12:00:00.000Z',
      updatedAt: '2026-08-18T12:00:00.000Z',
      comments: [],
      trackChanges: [],
      savedAt: '2026-08-18T12:00:00.000Z',
    })

    expect(loaded).toBe(true)
    const saved = useWordoStore.getState().createHostSnapshot()
    expect(saved.metadata).toMatchObject({
      importSource: 'docx',
      originalFilename: 'source.docx',
    })
    expect(saved.defaultPageStyle?.id).toBe('page_default_import')
    expect(saved.assets).toHaveLength(1)
    expect(saved.warnings).toEqual([warning])
    expect(saved.sections[0]).toMatchObject({
      legacyPath: 'source.docx/sections/0',
      supportLevel: 'degraded_with_warning',
      provenance,
      warnings: [warning],
    })
    expect(saved.sections[0].pmDocJson).toMatchObject({
      type: 'doc',
      content: [{ type: 'paragraph' }],
    })
  })
})
