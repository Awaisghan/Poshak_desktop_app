const { AppError } = require('../utils/errors.cjs');

const MAX_SKU_LENGTH = 48;
const MAX_BASE_SKU_LENGTH = 42; // Reserves room for numeric suffix (up to -99999) within 48 chars
const CANDIDATE_BATCH_SIZE = 10;
const MAX_CANDIDATE_BATCHES = 100;

/**
 * Normalizes a code segment to uppercase [A-Z0-9-] with bounded length.
 *
 * @param {string} raw
 * @param {number} maxLen
 * @returns {string}
 */
function sanitizeSkuSegment(raw, maxLen) {
  const cleaned = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  const truncated = cleaned.slice(0, maxLen).replace(/-+$/g, '');
  return truncated.length > 0 ? truncated : 'X';
}

/**
 * Builds the deterministic base SKU (<DESIGN>-<SIZE>-<COLOR>) bounded to MAX_BASE_SKU_LENGTH.
 *
 * @param {string} designCode
 * @param {string} sizeCode
 * @param {string} colorCode
 * @returns {string}
 */
function buildBaseSku(designCode, sizeCode, colorCode) {
  const sizeSeg = sanitizeSkuSegment(sizeCode, 10);
  const colorSeg = sanitizeSkuSegment(colorCode, 10);
  const fixedLen = sizeSeg.length + colorSeg.length + 2; // two hyphens
  const maxDesignLen = Math.max(4, MAX_BASE_SKU_LENGTH - fixedLen);
  const designSeg = sanitizeSkuSegment(designCode, maxDesignLen);

  return `${designSeg}-${sizeSeg}-${colorSeg}`;
}

/**
 * Formats candidate SKU for suffixNumber (1 = base, 2 = -02, 10 = -10, ...),
 * strictly enforcing MAX_SKU_LENGTH = 48.
 *
 * @param {string} baseSku
 * @param {number} suffixNumber
 * @returns {string}
 */
function formatCandidateSku(baseSku, suffixNumber) {
  if (suffixNumber <= 1) {
    return baseSku.slice(0, MAX_SKU_LENGTH);
  }
  const suffix = `-${String(suffixNumber).padStart(2, '0')}`;
  const maxPrefixLen = MAX_SKU_LENGTH - suffix.length;
  const trimmedBase = baseSku.slice(0, maxPrefixLen).replace(/-+$/g, '');
  return `${trimmedBase}${suffix}`;
}

/**
 * Allocates the next unused SKU using indexed candidate batch queries (base, -02..-10, -11..-20, ...).
 * Checks both active and archived ProductVariant rows so archived SKUs are never reused.
 *
 * @param {import('@prisma/client').PrismaClient | import('@prisma/client').Prisma.TransactionClient} db
 * @param {{ designCode: string, sizeCode: string, colorCode: string, extraReserved?: Set<string> }} params
 * @returns {Promise<string>}
 */
async function allocateUniqueSku(db, params) {
  const baseSku = buildBaseSku(params.designCode, params.sizeCode, params.colorCode);
  const extraReserved = params.extraReserved ?? new Set();

  for (let batch = 0; batch < MAX_CANDIDATE_BATCHES; batch += 1) {
    const start = batch * CANDIDATE_BATCH_SIZE + 1;
    const candidates = [];
    for (let i = 0; i < CANDIDATE_BATCH_SIZE; i += 1) {
      candidates.push(formatCandidateSku(baseSku, start + i));
    }

    const existingRows = await db.productVariant.findMany({
      where: { sku: { in: candidates } },
      select: { sku: true },
    });
    const taken = new Set(existingRows.map((r) => r.sku));

    for (const candidate of candidates) {
      if (!taken.has(candidate) && !extraReserved.has(candidate)) {
        return candidate;
      }
    }
  }

  throw new AppError(
    'SKU_GENERATION_CONFLICT',
    'Exhausted SKU candidate space for this design, size, and color.',
  );
}

/**
 * Detects Prisma 7 + better-sqlite3 unique constraint violations specifically on ProductVariant.sku.
 *
 * @param {unknown} err
 * @returns {boolean}
 */
function isSkuUniqueError(err) {
  if (!err || typeof err !== 'object' || err.code !== 'P2002') {
    return false;
  }

  const cause = err.meta?.driverAdapterError?.cause;
  const fields = cause?.constraint?.fields;
  if (Array.isArray(fields)) {
    return fields.length === 1 && fields[0] === 'sku';
  }

  const msg = String(cause?.originalMessage ?? err.message ?? '');
  return msg.includes('ProductVariant.sku') && !msg.includes('designId');
}

/**
 * Detects Prisma 7 + better-sqlite3 unique constraint violations on (designId, sizeId, colorId).
 *
 * @param {unknown} err
 * @returns {boolean}
 */
function isCompositeVariantUniqueError(err) {
  if (!err || typeof err !== 'object' || err.code !== 'P2002') {
    return false;
  }

  const cause = err.meta?.driverAdapterError?.cause;
  const fields = cause?.constraint?.fields;
  if (Array.isArray(fields)) {
    return fields.includes('designId') && fields.includes('sizeId') && fields.includes('colorId');
  }

  const msg = String(cause?.originalMessage ?? err.message ?? '');
  return msg.includes('designId') && msg.includes('sizeId') && msg.includes('colorId');
}

/**
 * Detects transient SQLite locking/busy errors wrapped by Prisma 7 + better-sqlite3.
 *
 * @param {unknown} err
 * @returns {boolean}
 */
function isTransientBusyError(err) {
  if (!err || typeof err !== 'object') {
    return false;
  }

  if (err.code === 'P1008') {
    return true;
  }

  const cause = err.meta?.driverAdapterError?.cause;
  const originalCode = cause?.originalCode;
  if (
    originalCode === 'SQLITE_BUSY' ||
    originalCode === 'SQLITE_BUSY_SNAPSHOT' ||
    originalCode === 'SQLITE_BUSY_RECOVERY'
  ) {
    return true;
  }

  const msg = String(cause?.originalMessage ?? err.message ?? '').toLowerCase();
  return msg.includes('database is locked') || msg.includes('sqlite_busy');
}

module.exports = {
  MAX_SKU_LENGTH,
  MAX_BASE_SKU_LENGTH,
  CANDIDATE_BATCH_SIZE,
  MAX_CANDIDATE_BATCHES,
  sanitizeSkuSegment,
  buildBaseSku,
  formatCandidateSku,
  allocateUniqueSku,
  isSkuUniqueError,
  isCompositeVariantUniqueError,
  isTransientBusyError,
};
