const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { AppError } = require('../utils/errors.cjs');
const { resolveSafeChildPath } = require('../utils/paths.cjs');

const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB

/**
 * Inspects magic bytes to verify actual image format (never trusts file extensions).
 * Supports JPEG, PNG, and WebP.
 *
 * @param {Buffer} buffer
 * @returns {{ ext: 'jpg' | 'png' | 'webp', mime: string } | null}
 */
function detectImageFormat(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    return null;
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { ext: 'png', mime: 'image/png' };
  }

  // WebP: "RIFF" .... "WEBP"
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ext: 'webp', mime: 'image/webp' };
  }

  return null;
}

/**
 * Validates that filename is a plain basename inside imagesDir and, if it exists,
 * is a regular file and NOT a symbolic link. Returns null if missing (ENOENT).
 *
 * @param {string} imagesDir
 * @param {string} filename
 * @returns {string | null}
 */
function resolveExistingRegularImage(imagesDir, filename) {
  if (
    typeof filename !== 'string' ||
    filename.length === 0 ||
    filename.includes('/') ||
    filename.includes('\\')
  ) {
    throw new AppError('INVALID_IMAGE_PATH', 'Invalid product image filename.');
  }

  let targetPath;
  try {
    targetPath = resolveSafeChildPath(imagesDir, filename);
  } catch {
    throw new AppError('INVALID_IMAGE_PATH', 'Invalid product image path.');
  }

  if (path.basename(targetPath) !== filename) {
    throw new AppError('INVALID_IMAGE_PATH', 'Invalid product image filename.');
  }

  let stat;
  try {
    stat = fs.lstatSync(targetPath);
  } catch (err) {
    if (err && typeof err === 'object' && err.code === 'ENOENT') {
      return null;
    }
    throw err;
  }

  if (stat.isSymbolicLink()) {
    throw new AppError('INVALID_IMAGE_PATH', 'Symbolic links are not allowed for product images.');
  }

  if (!stat.isFile()) {
    throw new AppError('INVALID_IMAGE_PATH', 'Product image path is not a regular file.');
  }

  return targetPath;
}

/**
 * Validates and saves a base64-encoded product image into imagesDir.
 *
 * @param {string} imagesDir
 * @param {string} base64Payload
 * @returns {{ filename: string, mime: string, sizeBytes: number }}
 */
function saveProductImage(imagesDir, base64Payload) {
  if (typeof base64Payload !== 'string' || base64Payload.trim().length === 0) {
    throw new AppError('INVALID_IMAGE', 'Image data is required.');
  }

  const stripped = base64Payload.replace(/^data:[^;]+;base64,/i, '').trim();
  const buffer = Buffer.from(stripped, 'base64');

  if (buffer.length === 0) {
    throw new AppError('INVALID_IMAGE', 'Image file is empty.');
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new AppError('IMAGE_TOO_LARGE', 'Product image must not exceed 2 MB.');
  }

  const format = detectImageFormat(buffer);
  if (!format) {
    throw new AppError(
      'UNSUPPORTED_IMAGE_FORMAT',
      'Only valid JPEG, PNG, and WebP images are supported.',
    );
  }

  fs.mkdirSync(imagesDir, { recursive: true });
  const filename = `${crypto.randomUUID()}.${format.ext}`;
  const targetPath = resolveSafeChildPath(imagesDir, filename);
  const tempPath = `${targetPath}.tmp-${Date.now()}`;

  fs.writeFileSync(tempPath, buffer);
  fs.renameSync(tempPath, targetPath);

  return {
    filename,
    mime: format.mime,
    sizeBytes: buffer.length,
  };
}

/**
 * Reads a stored product image safely (rejecting symlinks and path traversal)
 * and returns a CSP-compatible data URL.
 *
 * @param {string} imagesDir
 * @param {string} filename
 * @returns {string | null}
 */
function readProductImageDataUrl(imagesDir, filename) {
  if (!filename) return null;

  const targetPath = resolveExistingRegularImage(imagesDir, filename);
  if (!targetPath) {
    return null;
  }

  const buffer = fs.readFileSync(targetPath);
  const format = detectImageFormat(buffer);
  if (!format) {
    return null;
  }

  return `data:${format.mime};base64,${buffer.toString('base64')}`;
}

/**
 * Deletes a stored product image safely if it is a regular file inside imagesDir.
 * Rejects symbolic links and path traversal.
 *
 * @param {string} imagesDir
 * @param {string | null | undefined} filename
 */
function deleteProductImage(imagesDir, filename) {
  if (!filename) return;

  const targetPath = resolveExistingRegularImage(imagesDir, filename);
  if (!targetPath) {
    return;
  }

  fs.unlinkSync(targetPath);
}

module.exports = {
  MAX_IMAGE_BYTES,
  detectImageFormat,
  saveProductImage,
  readProductImageDataUrl,
  deleteProductImage,
};
