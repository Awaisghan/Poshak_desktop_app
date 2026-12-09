const { z } = require('zod');
const { AppError } = require('../utils/errors.cjs');
const { formatPaisaToPkr } = require('../utils/currency.cjs');
const { recordAudit } = require('./audit.service.cjs');
const { isTransientBusyError } = require('./sku.service.cjs');

const BARCODE_TYPES = /** @type {const} */ (['INTERNAL_CODE128', 'SUPPLIER_MAPPED']);
const BARCODE_SYMBOLOGIES = /** @type {const} */ (['CODE128', 'EAN13', 'UPCA', 'EAN8', 'CODE39']);
const SUPPLIER_SYMBOLOGIES = /** @type {const} */ (['EAN13', 'UPCA', 'EAN8', 'CODE39', 'CODE128']);

const INTERNAL_BARCODE_PREFIX = 'PSK';
const INTERNAL_BARCODE_DIGITS = 9;
const INTERNAL_BARCODE_REGEX = /^PSK\d{9}$/;

const MAX_TRANSIENT_RETRIES = 5;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Computes GS1 mod-10 check digit for EAN-13, UPC-A, and EAN-8 payloads.
 *
 * @param {string} bodyDigits Digits excluding the trailing check digit.
 * @returns {number}
 */
function computeGs1CheckDigit(bodyDigits) {
  let sum = 0;
  for (let i = bodyDigits.length - 1, pos = 0; i >= 0; i -= 1, pos += 1) {
    const digit = bodyDigits.charCodeAt(i) - 48;
    const weight = pos % 2 === 0 ? 3 : 1;
    sum += digit * weight;
  }
  return (10 - (sum % 10)) % 10;
}

/**
 * @param {string} code
 * @returns {boolean}
 */
function hasValidGs1CheckDigit(code) {
  if (!/^\d+$/.test(code) || code.length < 2) {
    return false;
  }
  const body = code.slice(0, -1);
  const expected = computeGs1CheckDigit(body);
  const actual = code.charCodeAt(code.length - 1) - 48;
  return expected === actual;
}

/**
 * Validates and normalizes a supplier barcode strictly according to its symbology.
 *
 * @param {string} rawCode
 * @param {'EAN13' | 'UPCA' | 'EAN8' | 'CODE39' | 'CODE128'} symbology
 * @returns {string}
 */
function validateSupplierBarcode(rawCode, symbology) {
  const code = String(rawCode ?? '').trim();
  if (!code) {
    throw new AppError('VALIDATION_ERROR', 'Barcode value is required.');
  }

  if (INTERNAL_BARCODE_REGEX.test(code)) {
    throw new AppError(
      'RESERVED_BARCODE_PREFIX',
      'Barcodes matching PSK000000000 are reserved for internal POSHAK barcodes.',
    );
  }

  switch (symbology) {
    case 'EAN13': {
      if (!/^\d{13}$/.test(code)) {
        throw new AppError('INVALID_BARCODE_FORMAT', 'EAN-13 barcode must be exactly 13 digits.');
      }
      if (!hasValidGs1CheckDigit(code)) {
        throw new AppError('INVALID_BARCODE_CHECK_DIGIT', 'EAN-13 check digit is invalid.');
      }
      return code;
    }
    case 'UPCA': {
      if (!/^\d{12}$/.test(code)) {
        throw new AppError('INVALID_BARCODE_FORMAT', 'UPC-A barcode must be exactly 12 digits.');
      }
      if (!hasValidGs1CheckDigit(code)) {
        throw new AppError('INVALID_BARCODE_CHECK_DIGIT', 'UPC-A check digit is invalid.');
      }
      return code;
    }
    case 'EAN8': {
      if (!/^\d{8}$/.test(code)) {
        throw new AppError('INVALID_BARCODE_FORMAT', 'EAN-8 barcode must be exactly 8 digits.');
      }
      if (!hasValidGs1CheckDigit(code)) {
        throw new AppError('INVALID_BARCODE_CHECK_DIGIT', 'EAN-8 check digit is invalid.');
      }
      return code;
    }
    case 'CODE39': {
      if (!/^[A-Z0-9 .$/+%-]{1,43}$/.test(code)) {
        throw new AppError(
          'INVALID_BARCODE_FORMAT',
          'Code 39 supports 1–43 uppercase characters from A–Z, 0–9, space, and . $ / + % - (no * delimiters).',
        );
      }
      return code;
    }
    case 'CODE128': {
      if (!/^[!-~]{4,48}$/.test(code)) {
        throw new AppError(
          'INVALID_BARCODE_FORMAT',
          'Code 128 supplier barcode must be 4–48 printable non-whitespace ASCII characters.',
        );
      }
      return code;
    }
    default:
      throw new AppError('VALIDATION_ERROR', 'Unsupported barcode symbology.');
  }
}

/**
 * @param {unknown} err
 * @returns {boolean}
 */
function isBarcodeUniqueError(err) {
  if (!err || typeof err !== 'object' || err.code !== 'P2002') {
    return false;
  }
  const cause = err.meta?.driverAdapterError?.cause;
  const fields = cause?.constraint?.fields;
  if (Array.isArray(fields)) {
    return fields.length === 1 && fields[0] === 'code';
  }
  const msg = String(cause?.originalMessage ?? err.message ?? '');
  return msg.includes('Barcode.code') || msg.includes('Barcode_code_key');
}

/**
 * Runs a barcode transaction with bounded retries only for transient SQLite locking.
 * Never retries validation errors or duplicate barcode conflicts.
 *
 * @template T
 * @param {() => Promise<T>} fn
 * @param {{ maxRetries?: number, baseDelayMs?: number }} [opts]
 * @returns {Promise<T>}
 */
async function runWithBusyRetry(fn, opts = {}) {
  const maxRetries = opts.maxRetries ?? MAX_TRANSIENT_RETRIES;
  const baseDelayMs = opts.baseDelayMs ?? 20;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      if (isBarcodeUniqueError(err)) {
        throw new AppError(
          'BARCODE_DUPLICATE',
          'This barcode is already assigned (active or retired) and cannot be reused.',
        );
      }
      if (!isTransientBusyError(err)) {
        throw err;
      }
      if (attempt === maxRetries) {
        throw new AppError(
          'DATABASE_BUSY',
          'Database is temporarily busy. Please try again in a moment.',
        );
      }
      await sleep(baseDelayMs * (attempt + 1));
    }
  }

  throw new AppError('INTERNAL_ERROR', 'Unexpected retry termination.');
}

/**
 * Allocates the next monotonic internal POSHAK barcode (PSK000000001, PSK000000002, ...).
 * Initializes BarcodeSequence row (1, 0) idempotently if absent.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @returns {Promise<string>}
 */
async function allocateNextInternalBarcode(tx) {
  await tx.$executeRawUnsafe(
    'INSERT OR IGNORE INTO "BarcodeSequence" ("id", "nextValue") VALUES (1, 0);',
  );
  const rows = await tx.$queryRawUnsafe(
    'UPDATE "BarcodeSequence" SET "nextValue" = "nextValue" + 1 WHERE "id" = 1 RETURNING "nextValue";',
  );
  const nextValue = Number(rows?.[0]?.nextValue ?? 0);
  if (!Number.isInteger(nextValue) || nextValue < 1) {
    throw new AppError('INTERNAL_ERROR', 'Failed to allocate barcode sequence number.');
  }
  return `${INTERNAL_BARCODE_PREFIX}${String(nextValue).padStart(INTERNAL_BARCODE_DIGITS, '0')}`;
}

function serializeBarcode(row) {
  return {
    id: row.id,
    code: row.code,
    variantId: row.variantId,
    type: row.type,
    symbology: row.symbology,
    isPrimary: row.isPrimary,
    isActive: row.isActive,
    assignedAt: row.assignedAt.toISOString(),
    deactivatedAt: row.deactivatedAt ? row.deactivatedAt.toISOString() : null,
    replacedByCode: row.replacedByCode ?? null,
    reason: row.reason ?? null,
  };
}

function serializeVariantSummary(variant) {
  return {
    id: variant.id,
    sku: variant.sku,
    sellingPricePaisa: variant.sellingPricePaisa.toString(),
    sellingPriceDisplay: formatPaisaToPkr(variant.sellingPricePaisa),
    isActive: variant.isActive,
    designId: variant.designId,
    designCode: variant.design.designCode,
    designName: variant.design.name,
    designActive: variant.design.isActive,
    sizeName: variant.size.name,
    sizeCode: variant.size.code,
    colorName: variant.color.name,
    colorCode: variant.color.code,
    colorHex: variant.color.hexCode ?? null,
  };
}

async function requireActiveVariant(tx, variantId) {
  const variant = await tx.productVariant.findUnique({
    where: { id: variantId },
    include: {
      design: { select: { id: true, designCode: true, name: true, isActive: true } },
      size: { select: { name: true, code: true } },
      color: { select: { name: true, code: true, hexCode: true } },
    },
  });
  if (!variant) {
    throw new AppError('NOT_FOUND', 'Product variant was not found.');
  }
  if (!variant.isActive || !variant.design.isActive) {
    throw new AppError('VARIANT_ARCHIVED', 'Cannot assign or modify barcodes on an archived variant.');
  }
  return variant;
}

const listVariantBarcodesSchema = z.object({
  variantId: z.string().trim().min(1, 'Variant is required'),
  includeInactive: z.boolean().optional().default(true),
});

async function listVariantBarcodes(prisma, input) {
  const parsed = listVariantBarcodesSchema.parse(input);
  const variant = await prisma.productVariant.findUnique({
    where: { id: parsed.variantId },
    select: { id: true },
  });
  if (!variant) {
    throw new AppError('NOT_FOUND', 'Product variant was not found.');
  }

  const rows = await prisma.barcode.findMany({
    where: {
      variantId: parsed.variantId,
      ...(parsed.includeInactive ? {} : { isActive: true }),
    },
    orderBy: [{ isActive: 'desc' }, { isPrimary: 'desc' }, { assignedAt: 'desc' }, { id: 'desc' }],
  });

  return rows.map(serializeBarcode);
}

const generateInternalBarcodeSchema = z.object({
  variantId: z.string().trim().min(1, 'Variant is required'),
  makePrimary: z.boolean().optional().default(true),
  reason: z.string().trim().max(200).optional(),
});

async function generateInternalBarcode(prisma, input) {
  const parsed = generateInternalBarcodeSchema.parse(input);

  return runWithBusyRetry(() =>
    prisma.$transaction(async (tx) => {
      const variant = await requireActiveVariant(tx, parsed.variantId);
      const existingPrimary = await tx.barcode.findFirst({
        where: { variantId: variant.id, isActive: true, isPrimary: true },
      });

      const shouldBePrimary = parsed.makePrimary || !existingPrimary;
      if (shouldBePrimary && existingPrimary) {
        await tx.barcode.update({
          where: { id: existingPrimary.id },
          data: { isPrimary: false },
        });
      }

      const code = await allocateNextInternalBarcode(tx);
      const created = await tx.barcode.create({
        data: {
          code,
          variantId: variant.id,
          type: 'INTERNAL_CODE128',
          symbology: 'CODE128',
          isPrimary: shouldBePrimary,
          isActive: true,
          reason: parsed.reason || 'Generated internal POSHAK barcode',
        },
      });

      await recordAudit(tx, {
        action: 'BARCODE_GENERATE_INTERNAL',
        entityType: 'Barcode',
        entityId: created.id,
        before: existingPrimary && shouldBePrimary ? { demotedPrimaryId: existingPrimary.id, demotedPrimaryCode: existingPrimary.code } : null,
        after: serializeBarcode(created),
        metadata: { variantId: variant.id, sku: variant.sku },
      });

      return serializeBarcode(created);
    }),
  );
}

const mapSupplierBarcodeSchema = z.object({
  variantId: z.string().trim().min(1, 'Variant is required'),
  code: z.string().trim().min(1, 'Barcode is required').max(64),
  symbology: z.enum(SUPPLIER_SYMBOLOGIES),
  makePrimary: z.boolean().optional().default(false),
  reason: z.string().trim().max(200).optional(),
});

async function mapSupplierBarcode(prisma, input) {
  const parsed = mapSupplierBarcodeSchema.parse(input);
  const validatedCode = validateSupplierBarcode(parsed.code, parsed.symbology);

  return runWithBusyRetry(() =>
    prisma.$transaction(async (tx) => {
      const variant = await requireActiveVariant(tx, parsed.variantId);

      const duplicate = await tx.barcode.findUnique({ where: { code: validatedCode } });
      if (duplicate) {
        throw new AppError(
          'BARCODE_DUPLICATE',
          'This barcode is already assigned (active or retired) and cannot be reused.',
        );
      }

      const existingPrimary = await tx.barcode.findFirst({
        where: { variantId: variant.id, isActive: true, isPrimary: true },
      });

      const shouldBePrimary = parsed.makePrimary || !existingPrimary;
      if (shouldBePrimary && existingPrimary) {
        await tx.barcode.update({
          where: { id: existingPrimary.id },
          data: { isPrimary: false },
        });
      }

      const created = await tx.barcode.create({
        data: {
          code: validatedCode,
          variantId: variant.id,
          type: 'SUPPLIER_MAPPED',
          symbology: parsed.symbology,
          isPrimary: shouldBePrimary,
          isActive: true,
          reason: parsed.reason || 'Mapped supplier barcode',
        },
      });

      await recordAudit(tx, {
        action: 'BARCODE_MAP_SUPPLIER',
        entityType: 'Barcode',
        entityId: created.id,
        before: existingPrimary && shouldBePrimary ? { demotedPrimaryId: existingPrimary.id, demotedPrimaryCode: existingPrimary.code } : null,
        after: serializeBarcode(created),
        metadata: { variantId: variant.id, sku: variant.sku },
      });

      return serializeBarcode(created);
    }),
  );
}

const setPrimaryBarcodeSchema = z.object({
  barcodeId: z.string().trim().min(1, 'Barcode ID is required'),
  reason: z.string().trim().max(200).optional(),
});

async function setPrimaryBarcode(prisma, input) {
  const parsed = setPrimaryBarcodeSchema.parse(input);

  return runWithBusyRetry(() =>
    prisma.$transaction(async (tx) => {
      const target = await tx.barcode.findUnique({ where: { id: parsed.barcodeId } });
      if (!target) {
        throw new AppError('NOT_FOUND', 'Barcode was not found.');
      }
      if (!target.isActive) {
        throw new AppError('BARCODE_INACTIVE', 'Cannot set an inactive barcode as primary.');
      }

      const variant = await requireActiveVariant(tx, target.variantId);
      if (target.isPrimary) {
        return serializeBarcode(target);
      }

      const previousPrimary = await tx.barcode.findFirst({
        where: { variantId: target.variantId, isActive: true, isPrimary: true },
      });

      if (previousPrimary) {
        await tx.barcode.update({
          where: { id: previousPrimary.id },
          data: { isPrimary: false },
        });
      }

      const updated = await tx.barcode.update({
        where: { id: target.id },
        data: { isPrimary: true },
      });

      await recordAudit(tx, {
        action: 'BARCODE_SET_PRIMARY',
        entityType: 'Barcode',
        entityId: updated.id,
        before: previousPrimary ? serializeBarcode(previousPrimary) : null,
        after: serializeBarcode(updated),
        metadata: { variantId: variant.id, sku: variant.sku, reason: parsed.reason || null },
      });

      return serializeBarcode(updated);
    }),
  );
}

const replaceBarcodeSchema = z.object({
  barcodeId: z.string().trim().min(1, 'Barcode ID is required'),
  mode: z.enum(['INTERNAL', 'SUPPLIER']).default('INTERNAL'),
  code: z.string().trim().max(64).optional(),
  symbology: z.enum(SUPPLIER_SYMBOLOGIES).optional(),
  reason: z.string().trim().min(1, 'Reason is required when replacing a barcode').max(200),
});

async function replaceBarcode(prisma, input) {
  const parsed = replaceBarcodeSchema.parse(input);

  let validatedSupplierCode = null;
  if (parsed.mode === 'SUPPLIER') {
    if (!parsed.symbology) {
      throw new AppError('VALIDATION_ERROR', 'Symbology is required for supplier barcode replacement.');
    }
    validatedSupplierCode = validateSupplierBarcode(parsed.code ?? '', parsed.symbology);
  }

  return runWithBusyRetry(() =>
    prisma.$transaction(async (tx) => {
      const existing = await tx.barcode.findUnique({ where: { id: parsed.barcodeId } });
      if (!existing) {
        throw new AppError('NOT_FOUND', 'Barcode was not found.');
      }
      if (!existing.isActive) {
        throw new AppError('BARCODE_ALREADY_INACTIVE', 'This barcode is already deactivated.');
      }

      const variant = await requireActiveVariant(tx, existing.variantId);
      const newCode =
        parsed.mode === 'INTERNAL'
          ? await allocateNextInternalBarcode(tx)
          : validatedSupplierCode;

      if (parsed.mode === 'SUPPLIER') {
        const dup = await tx.barcode.findUnique({ where: { code: newCode } });
        if (dup) {
          throw new AppError(
            'BARCODE_DUPLICATE',
            'Replacement barcode is already assigned (active or retired) and cannot be reused.',
          );
        }
      }

      const now = new Date();
      const deactivated = await tx.barcode.update({
        where: { id: existing.id },
        data: {
          isActive: false,
          isPrimary: false,
          deactivatedAt: now,
          replacedByCode: newCode,
          reason: parsed.reason,
        },
      });

      const replacement = await tx.barcode.create({
        data: {
          code: newCode,
          variantId: existing.variantId,
          type: parsed.mode === 'INTERNAL' ? 'INTERNAL_CODE128' : 'SUPPLIER_MAPPED',
          symbology: parsed.mode === 'INTERNAL' ? 'CODE128' : parsed.symbology,
          isPrimary: existing.isPrimary,
          isActive: true,
          reason: parsed.reason,
        },
      });

      await recordAudit(tx, {
        action: 'BARCODE_REPLACE',
        entityType: 'Barcode',
        entityId: replacement.id,
        before: serializeBarcode(deactivated),
        after: serializeBarcode(replacement),
        metadata: { variantId: variant.id, sku: variant.sku, replacedBarcodeId: existing.id },
      });

      return {
        deactivated: serializeBarcode(deactivated),
        replacement: serializeBarcode(replacement),
      };
    }),
  );
}

const deactivateBarcodeSchema = z.object({
  barcodeId: z.string().trim().min(1, 'Barcode ID is required'),
  reason: z.string().trim().min(1, 'Reason is required when deactivating a barcode').max(200),
});

async function deactivateBarcode(prisma, input) {
  const parsed = deactivateBarcodeSchema.parse(input);

  return runWithBusyRetry(() =>
    prisma.$transaction(async (tx) => {
      const existing = await tx.barcode.findUnique({ where: { id: parsed.barcodeId } });
      if (!existing) {
        throw new AppError('NOT_FOUND', 'Barcode was not found.');
      }
      if (!existing.isActive) {
        throw new AppError('BARCODE_ALREADY_INACTIVE', 'This barcode is already deactivated.');
      }

      const variant = await tx.productVariant.findUnique({
        where: { id: existing.variantId },
        select: { id: true, sku: true },
      });

      let promoted = null;
      if (existing.isPrimary) {
        const candidate = await tx.barcode.findFirst({
          where: {
            variantId: existing.variantId,
            isActive: true,
            id: { not: existing.id },
          },
          orderBy: [{ assignedAt: 'desc' }, { id: 'desc' }],
        });

        if (!candidate) {
          throw new AppError(
            'BARCODE_CANNOT_DEACTIVATE_LAST_PRIMARY',
            'Cannot deactivate the only active primary barcode for this variant. Assign another barcode first.',
          );
        }

        const now = new Date();
        const deactivated = await tx.barcode.update({
          where: { id: existing.id },
          data: {
            isActive: false,
            isPrimary: false,
            deactivatedAt: now,
            reason: parsed.reason,
          },
        });

        promoted = await tx.barcode.update({
          where: { id: candidate.id },
          data: { isPrimary: true },
        });

        await recordAudit(tx, {
          action: 'BARCODE_DEACTIVATE',
          entityType: 'Barcode',
          entityId: deactivated.id,
          before: serializeBarcode(existing),
          after: serializeBarcode(deactivated),
          metadata: {
            variantId: variant?.id ?? existing.variantId,
            sku: variant?.sku ?? null,
            autoPromotedBarcodeId: promoted.id,
            autoPromotedCode: promoted.code,
          },
        });

        return {
          deactivated: serializeBarcode(deactivated),
          promotedPrimary: serializeBarcode(promoted),
        };
      }

      const deactivated = await tx.barcode.update({
        where: { id: existing.id },
        data: {
          isActive: false,
          deactivatedAt: new Date(),
          reason: parsed.reason,
        },
      });

      await recordAudit(tx, {
        action: 'BARCODE_DEACTIVATE',
        entityType: 'Barcode',
        entityId: deactivated.id,
        before: serializeBarcode(existing),
        after: serializeBarcode(deactivated),
        metadata: {
          variantId: variant?.id ?? existing.variantId,
          sku: variant?.sku ?? null,
        },
      });

      return {
        deactivated: serializeBarcode(deactivated),
        promotedPrimary: null,
      };
    }),
  );
}

const lookupBarcodeSchema = z.object({
  code: z.string().trim().min(1, 'Scan or enter a barcode').max(64),
});

async function lookupBarcode(prisma, input) {
  const parsed = lookupBarcodeSchema.parse(input);
  const code = parsed.code;

  const row = await prisma.barcode.findUnique({
    where: { code },
    include: {
      variant: {
        include: {
          design: { select: { id: true, designCode: true, name: true, isActive: true } },
          size: { select: { name: true, code: true } },
          color: { select: { name: true, code: true, hexCode: true } },
        },
      },
    },
  });

  if (!row) {
    return {
      status: 'UNKNOWN_BARCODE',
      code,
      barcode: null,
      variant: null,
    };
  }

  const barcode = serializeBarcode(row);
  const variant = serializeVariantSummary(row.variant);

  if (!row.isActive) {
    return {
      status: 'BARCODE_DEACTIVATED',
      code,
      barcode,
      variant,
    };
  }

  if (!row.variant.isActive || !row.variant.design.isActive) {
    return {
      status: 'VARIANT_ARCHIVED',
      code,
      barcode,
      variant,
    };
  }

  return {
    status: 'FOUND_ACTIVE',
    code,
    barcode,
    variant,
  };
}

module.exports = {
  BARCODE_TYPES,
  BARCODE_SYMBOLOGIES,
  SUPPLIER_SYMBOLOGIES,
  INTERNAL_BARCODE_PREFIX,
  INTERNAL_BARCODE_REGEX,
  computeGs1CheckDigit,
  hasValidGs1CheckDigit,
  validateSupplierBarcode,
  allocateNextInternalBarcode,
  listVariantBarcodes,
  generateInternalBarcode,
  mapSupplierBarcode,
  setPrimaryBarcode,
  replaceBarcode,
  deactivateBarcode,
  lookupBarcode,
};
