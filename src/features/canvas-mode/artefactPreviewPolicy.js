import {
  ARTEFACT_PREVIEW_SCHEMA_VERSION,
  artefactPreviewForHandle,
  normalizeArtefactPreview,
} from '../../../shared/artefact_preview_contract.js';

const WORKBENCH_PREVIEW_ASSET = /^asset:[a-f0-9]{64}$/u;

function canonicalPreview(value, { title, revision } = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return normalizeArtefactPreview({
    ...value,
    schema_version: value.schema_version ?? ARTEFACT_PREVIEW_SCHEMA_VERSION,
    status: value.status || 'ready',
    title: value.title || title,
  }, { fallbackTitle: title, revision });
}

export function artefactEntry(source = {}) {
  const handle = source.handle || source;
  const record = source.artefact || source;
  const title = record.title || handle.preview?.title || handle.artefact_id || 'Artefact';
  const revision = handle.revision ?? record.revision ?? 0;
  const preview = canonicalPreview(handle.preview || record.preview, { title, revision });
  return {
    ...handle,
    title,
    revision,
    source_files: Array.isArray(record.source_files)
      ? record.source_files
      : Array.isArray(handle.source_files)
        ? handle.source_files
        : [],
    preview: preview ? artefactPreviewForHandle(preview) : null,
    updated_at: record.updated_at || handle.updated_at || '',
  };
}

export function artefactNodeData(source) {
  const entry = artefactEntry(source);
  return {
    access: entry.access || 'read',
    artefact_id: entry.artefact_id,
    artefact_revision: entry.revision ?? 0,
    artefact_type: entry.type || 'resource',
    capabilities: Array.isArray(entry.capabilities) ? entry.capabilities : ['read'],
    display_mode: 'card',
    preview: entry.preview || undefined,
    // Keep the original flat field until all persisted Canvas v1/v2 nodes age out.
    preview_text: entry.preview?.text || '',
    provider_id: entry.provider_id || 'hashi',
    resource_missing: false,
    selection: entry.selection || undefined,
    source_artefact_ids: Array.isArray(entry.source_artefact_ids) ? entry.source_artefact_ids : [],
    title: entry.title,
  };
}

export function artefactPreviewAssetReference(preview) {
  if (!preview || typeof preview !== 'object' || Array.isArray(preview)) return '';
  const reference = preview.kind === 'video'
    ? preview.poster_ref
    : preview.thumbnail_ref;
  return WORKBENCH_PREVIEW_ASSET.test(String(reference || ''))
    ? String(reference)
    : '';
}

export function artefactPreviewAssetUrl(preview) {
  const reference = artefactPreviewAssetReference(preview);
  return reference
    ? `/api/preview-assets/${encodeURIComponent(reference)}`
    : '';
}
