export const ARTEFACT_PREVIEW_SCHEMA_VERSION = 1;

export const ARTEFACT_PREVIEW_LIMITS = Object.freeze({
  titleCharacters: 240,
  summaryCharacters: 1_200,
  excerptCharacters: 2_000,
  mediaTypeCharacters: 160,
  languageCharacters: 35,
  referenceCharacters: 160,
  errorCodeCharacters: 80,
  dimensionPixels: 32_768,
  durationSeconds: 31_536_000,
  structuralCount: 10_000_000,
});

export const ARTEFACT_PREVIEW_KINDS = Object.freeze([
  'resource',
  'document',
  'spreadsheet',
  'transcript',
  'translation',
  'notes',
  'image',
  'video',
  'audio',
]);

export const ARTEFACT_PREVIEW_STATUSES = Object.freeze([
  'ready',
  'pending',
  'failed',
  'unavailable',
]);

export const ARTEFACT_PREVIEW_QUALITIES = Object.freeze([
  'draft',
  'formal',
  'reviewed',
]);

const KIND = new Set(ARTEFACT_PREVIEW_KINDS);
const STATUS = new Set(ARTEFACT_PREVIEW_STATUSES);
const QUALITY = new Set(ARTEFACT_PREVIEW_QUALITIES);
const OPAQUE_REFERENCE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/u;
const MEDIA_TYPE = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,79}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,79}$/u;
const LANGUAGE_TAG = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u;
const ERROR_CODE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u;

export class ArtefactPreviewContractError extends Error {
  constructor(code, message, field = '') {
    super(message);
    this.name = 'ArtefactPreviewContractError';
    this.code = code;
    this.field = field;
  }
}

function plainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function boundedText(value, maximum, field, {
  allowEmpty = true,
  normalizeWhitespace = false,
} = {}) {
  let output = String(value ?? '').replace(/\r\n?/gu, '\n').trim();
  if (normalizeWhitespace) output = output.replace(/\s+/gu, ' ');
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(output)) {
    throw new ArtefactPreviewContractError(
      'artefact_preview_invalid',
      `${field} contains unsupported characters`,
      field,
    );
  }
  if (!allowEmpty && !output) {
    throw new ArtefactPreviewContractError(
      'artefact_preview_invalid',
      `${field} is required`,
      field,
    );
  }
  if (output.length > maximum) {
    throw new ArtefactPreviewContractError(
      'artefact_preview_limit_exceeded',
      `${field} is too long`,
      field,
    );
  }
  return output;
}

function optionalText(value, maximum, field, options) {
  if (value === undefined || value === null || value === '') return undefined;
  return boundedText(value, maximum, field, options);
}

function enumValue(value, allowed, field, fallback) {
  if ((value === undefined || value === null || value === '') && fallback === undefined) {
    throw new ArtefactPreviewContractError(
      'artefact_preview_invalid',
      `${field} is required`,
      field,
    );
  }
  const output = String(value ?? fallback);
  if (!allowed.has(output)) {
    throw new ArtefactPreviewContractError(
      'artefact_preview_invalid',
      `${field} is invalid`,
      field,
    );
  }
  return output;
}

function optionalNumber(value, field, { maximum, minimum = 0, integer = false } = {}) {
  if (value === undefined || value === null || value === '') return undefined;
  const output = Number(value);
  const valid = typeof value !== 'boolean'
    && Number.isFinite(output)
    && output >= minimum
    && output <= maximum
    && (!integer || Number.isSafeInteger(output));
  if (!valid) {
    throw new ArtefactPreviewContractError(
      'artefact_preview_invalid',
      `${field} is invalid`,
      field,
    );
  }
  return output;
}

function optionalPattern(value, maximum, field, pattern) {
  const output = optionalText(value, maximum, field, { normalizeWhitespace: true });
  if (output === undefined) return undefined;
  if (!pattern.test(output)) {
    throw new ArtefactPreviewContractError(
      'artefact_preview_invalid',
      `${field} is invalid`,
      field,
    );
  }
  return output;
}

function assignIfDefined(target, key, value) {
  if (value !== undefined) target[key] = value;
}

/**
 * Validate and canonicalise an HASHI_ARTEFACT_PREVIEW_V1 descriptor.
 *
 * Unknown fields are deliberately discarded so an older Workbench can safely
 * consume a producer that has added advisory metadata. Asset references are
 * opaque identifiers; filesystem paths, URLs, and data URLs are not accepted.
 */
export function normalizeArtefactPreview(value, {
  fallbackTitle = '',
  revision,
} = {}) {
  if (value === undefined || value === null) return null;
  if (!plainObject(value)) {
    throw new ArtefactPreviewContractError(
      'artefact_preview_invalid',
      'preview must be an object',
      'preview',
    );
  }
  if (value.schema_version !== ARTEFACT_PREVIEW_SCHEMA_VERSION) {
    throw new ArtefactPreviewContractError(
      'artefact_preview_schema_unsupported',
      'preview schema is unsupported',
      'schema_version',
    );
  }

  const preview = {
    schema_version: ARTEFACT_PREVIEW_SCHEMA_VERSION,
    kind: enumValue(value.kind, KIND, 'kind'),
    status: enumValue(value.status, STATUS, 'status'),
    title: boundedText(
      value.title || fallbackTitle,
      ARTEFACT_PREVIEW_LIMITS.titleCharacters,
      'title',
      { allowEmpty: false, normalizeWhitespace: true },
    ),
  };

  assignIfDefined(preview, 'summary', optionalText(
    value.summary,
    ARTEFACT_PREVIEW_LIMITS.summaryCharacters,
    'summary',
  ));
  assignIfDefined(preview, 'excerpt', optionalText(
    value.excerpt ?? (value.summary ? undefined : value.text),
    ARTEFACT_PREVIEW_LIMITS.excerptCharacters,
    'excerpt',
  ));
  assignIfDefined(preview, 'media_type', optionalPattern(
    value.media_type,
    ARTEFACT_PREVIEW_LIMITS.mediaTypeCharacters,
    'media_type',
    MEDIA_TYPE,
  ));
  assignIfDefined(preview, 'language', optionalPattern(
    value.language,
    ARTEFACT_PREVIEW_LIMITS.languageCharacters,
    'language',
    LANGUAGE_TAG,
  ));
  if (value.quality !== undefined && value.quality !== null && value.quality !== '') {
    preview.quality = enumValue(value.quality, QUALITY, 'quality');
  }
  assignIfDefined(preview, 'thumbnail_ref', optionalPattern(
    value.thumbnail_ref,
    ARTEFACT_PREVIEW_LIMITS.referenceCharacters,
    'thumbnail_ref',
    OPAQUE_REFERENCE,
  ));
  assignIfDefined(preview, 'poster_ref', optionalPattern(
    value.poster_ref,
    ARTEFACT_PREVIEW_LIMITS.referenceCharacters,
    'poster_ref',
    OPAQUE_REFERENCE,
  ));
  assignIfDefined(preview, 'error_code', optionalPattern(
    value.error_code,
    ARTEFACT_PREVIEW_LIMITS.errorCodeCharacters,
    'error_code',
    ERROR_CODE,
  ));
  assignIfDefined(preview, 'width', optionalNumber(
    value.width,
    'width',
    { maximum: ARTEFACT_PREVIEW_LIMITS.dimensionPixels, minimum: 1, integer: true },
  ));
  assignIfDefined(preview, 'height', optionalNumber(
    value.height,
    'height',
    { maximum: ARTEFACT_PREVIEW_LIMITS.dimensionPixels, minimum: 1, integer: true },
  ));
  assignIfDefined(preview, 'duration_seconds', optionalNumber(
    value.duration_seconds,
    'duration_seconds',
    { maximum: ARTEFACT_PREVIEW_LIMITS.durationSeconds },
  ));
  for (const field of ['page_count', 'section_count', 'sheet_count', 'row_count', 'column_count']) {
    assignIfDefined(preview, field, optionalNumber(
      value[field],
      field,
      { maximum: ARTEFACT_PREVIEW_LIMITS.structuralCount, integer: true },
    ));
  }
  assignIfDefined(preview, 'revision', optionalNumber(
    revision ?? value.revision,
    'revision',
    { maximum: Number.MAX_SAFE_INTEGER, integer: true },
  ));

  return preview;
}

export function artefactPreviewText(preview) {
  if (!plainObject(preview)) return '';
  return String(preview.summary || preview.excerpt || preview.text || '').trim();
}

export function artefactPreviewForHandle(preview) {
  if (!plainObject(preview)) return preview;
  return {
    ...preview,
    // COMPAT_SHIM: artefact-preview-text-field-alias
    // `text` remains an additive compatibility alias for existing Canvas clients.
    text: artefactPreviewText(preview),
  };
}
