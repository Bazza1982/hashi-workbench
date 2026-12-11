export const PREVIEW_IMAGE_PROFILE = Object.freeze({
  profileVersion: 1,
  maximumHeight: 360,
  maximumInputPixels: 80_000_000,
  maximumWidth: 640,
  timeoutSeconds: 15,
  webpQuality: 82,
});

const SUPPORTED_INPUT_FORMATS = new Set([
  'avif',
  'gif',
  'heif',
  'jpeg',
  'png',
  'tiff',
  'webp',
]);
const FORMAT_MEDIA_TYPE = Object.freeze({
  avif: 'image/avif',
  gif: 'image/gif',
  heif: 'image/heif',
  jpeg: 'image/jpeg',
  png: 'image/png',
  tiff: 'image/tiff',
  webp: 'image/webp',
});
let sharpPromise;
let sharpUnavailable = false;

async function loadSharp() {
  if (!sharpPromise) {
    sharpPromise = import('sharp')
      .then((module) => module.default)
      .catch(() => {
        sharpUnavailable = true;
        throw new PreviewImageGeneratorError(
          'preview_image_processor_unavailable',
          'The packaged image processor is unavailable.',
          false,
        );
      });
  }
  return sharpPromise;
}

export class PreviewImageGeneratorError extends Error {
  constructor(code, message, retryable = false) {
    super(message);
    this.name = 'PreviewImageGeneratorError';
    this.code = code;
    this.retryable = retryable;
  }
}

/**
 * Generate one deterministic, metadata-free WebP derivative.
 *
 * Sharp is an exact Workbench package dependency. The decode is bounded by
 * source pixels, output dimensions, and elapsed time; animation is deliberately
 * reduced to the first frame so Canvas never starts unrequested playback.
 */
export async function generateImagePreview(sourcePath, {
  profile = PREVIEW_IMAGE_PROFILE,
} = {}) {
  let pipeline;
  try {
    const sharp = await loadSharp();
    pipeline = sharp(sourcePath, {
      animated: false,
      failOn: 'error',
      limitInputPixels: profile.maximumInputPixels,
      sequentialRead: true,
    });
    pipeline.timeout({ seconds: profile.timeoutSeconds });
    const metadata = await pipeline.metadata();
    if (!SUPPORTED_INPUT_FORMATS.has(String(metadata.format || ''))) {
      throw new PreviewImageGeneratorError(
        'preview_image_format_unsupported',
        'The image format is not supported.',
      );
    }
    const result = await pipeline
      .rotate()
      .resize({
        width: profile.maximumWidth,
        height: profile.maximumHeight,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({
        effort: 4,
        quality: profile.webpQuality,
      })
      .toBuffer({ resolveWithObject: true });
    if (
      !Buffer.isBuffer(result.data)
      || result.data.length < 1
      || !Number.isSafeInteger(result.info.width)
      || !Number.isSafeInteger(result.info.height)
    ) {
      throw new PreviewImageGeneratorError(
        'preview_generation_failed',
        'The image processor returned an invalid preview.',
      );
    }
    return {
      bytes: result.data,
      height: result.info.height,
      mediaType: 'image/webp',
      sourceMediaType: FORMAT_MEDIA_TYPE[metadata.format],
      width: result.info.width,
    };
  } catch (error) {
    if (error instanceof PreviewImageGeneratorError) throw error;
    const message = String(error?.message || error).toLowerCase();
    if (message.includes('timeout')) {
      throw new PreviewImageGeneratorError(
        'preview_generation_timeout',
        'Image preview generation timed out.',
        true,
      );
    }
    throw new PreviewImageGeneratorError(
      'preview_image_invalid',
      'The preview source is not a valid supported image.',
    );
  } finally {
    pipeline?.destroy?.();
  }
}

export function imageGeneratorCapabilities() {
  return {
    status: sharpUnavailable ? 'unavailable' : 'available',
    profile_version: PREVIEW_IMAGE_PROFILE.profileVersion,
    kinds: ['image'],
    output_media_type: 'image/webp',
    maximum_source_bytes: 64 * 1024 * 1024,
    maximum_input_pixels: PREVIEW_IMAGE_PROFILE.maximumInputPixels,
    maximum_width: PREVIEW_IMAGE_PROFILE.maximumWidth,
    maximum_height: PREVIEW_IMAGE_PROFILE.maximumHeight,
    timeout_seconds: PREVIEW_IMAGE_PROFILE.timeoutSeconds,
    source_media_types: [
      'image/avif',
      'image/gif',
      'image/heic',
      'image/heif',
      'image/jpeg',
      'image/png',
      'image/tiff',
      'image/webp',
    ],
  };
}
