/**
 * Map portable/protected Canvas file-menu error codes to user-facing copy.
 * Server error_code values are content-free; never surface secrets or paths.
 */

const EXPORT_CODE_TO_KEY = Object.freeze({
  canvas_origin_denied: 'exportErrorOrigin',
  canvas_not_found: 'exportErrorNotFound',
  canvas_id_invalid: 'exportErrorNotFound',
  canvas_limit_exceeded: 'exportErrorTooLarge',
  canvas_schema_unsupported: 'exportErrorSchema',
  canvas_corrupt: 'exportErrorCorrupt',
  canvas_device_key_corrupt: 'exportErrorDeviceKey',
  canvas_enterprise_key_corrupt: 'exportErrorEnterpriseKey',
  canvas_enterprise_not_enrolled: 'exportErrorEnterpriseKey',
  canvas_recovery_key_required: 'exportErrorRecovery',
  canvas_recovery_key_weak: 'exportErrorRecovery',
  canvas_protected_invalid: 'exportErrorProtected',
  canvas_export_unavailable: 'exportErrorUnavailable',
  canvas_network_failed: 'exportErrorNetwork',
  canvas_download_failed: 'exportErrorDownload',
  canvas_request_failed: 'exportErrorServer',
  canvas_internal_error: 'exportErrorServer',
  canvas_export_failed: 'exportFailed',
  canvas_convert_invalid_target: 'convertFailed',
  canvas_convert_failed: 'convertFailed',
  canvas_context_too_large: 'exportErrorTooLarge',
  canvas_invalid_selection: 'convertFailed',
});

const IMPORT_CODE_TO_KEY = Object.freeze({
  canvas_recovery_key_invalid: 'importRecoveryFailed',
  canvas_recovery_key_required: 'importRecoveryFailed',
  canvas_protected_decrypt_failed: 'importRecoveryFailed',
  canvas_protected_unlock_failed: 'importRecoveryFailed',
  canvas_portable_invalid_json: 'importInvalidFile',
  canvas_portable_unrecognized: 'importInvalidFile',
  canvas_portable_format_required: 'importInvalidFile',
  canvas_portable_empty: 'importInvalidFile',
  canvas_portable_invalid: 'importInvalidFile',
  canvas_protected_invalid: 'importInvalidFile',
  canvas_protected_version_unsupported: 'importInvalidFile',
  canvas_portable_version_unsupported: 'importInvalidFile',
  canvas_portable_absolute_path: 'importUnsafeFile',
  canvas_portable_forbidden_field: 'importUnsafeFile',
  canvas_revision_conflict: 'importConflict',
  canvas_origin_denied: 'exportErrorOrigin',
  canvas_network_failed: 'exportErrorNetwork',
  canvas_limit_exceeded: 'exportErrorTooLarge',
  canvas_import_failed: 'importFailed',
});

export function classifyFetchFailure(error) {
  if (!error) return { code: 'canvas_export_failed', status: 0 };
  if (error.code && error.code !== 'canvas_request_failed') {
    return { code: error.code, status: error.status || 0, message: error.message };
  }
  const message = String(error.message || '');
  if (error.name === 'TypeError' || /failed to fetch|networkerror|load failed/i.test(message)) {
    return { code: 'canvas_network_failed', status: 0, message };
  }
  if (error.status === 404) {
    return { code: 'canvas_export_unavailable', status: 404, message };
  }
  if (error.status === 403) {
    return { code: error.code || 'canvas_origin_denied', status: 403, message };
  }
  if (error.status === 413) {
    return { code: 'canvas_limit_exceeded', status: 413, message };
  }
  return {
    code: error.code || 'canvas_export_failed',
    status: error.status || 0,
    message,
  };
}

export function fileMenuErrorText(text, errorCode, { fallbackKey = 'exportFailed' } = {}) {
  const map = fallbackKey.startsWith('import') ? IMPORT_CODE_TO_KEY : EXPORT_CODE_TO_KEY;
  const key = map[errorCode] || fallbackKey;
  return text[key] || text[fallbackKey] || errorCode || 'Operation failed.';
}

export function fileMenuErrorDetail(errorCode, status) {
  const parts = [];
  if (errorCode) parts.push(String(errorCode));
  if (status) parts.push(`HTTP ${status}`);
  return parts.length ? parts.join(' · ') : '';
}
