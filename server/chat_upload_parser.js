import multer from 'multer';

/** Keep chat and draft uploads on the same multipart filename contract. */
export function createChatUpload(options) {
  // Browsers serialize bare filename parameters as UTF-8. Explicit RFC 5987
  // parameters retain their declared charset through Multer/Busboy.
  return multer({ ...options, defParamCharset: 'utf8' });
}

/** A parser size rejection is definitive; it must never become a retryable 500. */
export function chatUploadSizeErrorHandler(maximum) {
  return (error, _req, res, next) => {
    if (!(error instanceof multer.MulterError) || error.code !== 'LIMIT_FILE_SIZE') return next(error);
    return res.status(413).json({ ok: false, accepted: false, error_code: 'attachment_upload_too_large', maximum });
  };
}
