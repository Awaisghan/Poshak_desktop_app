const { z } = require('zod');
const { AppError } = require('../utils/errors.cjs');
const { parsePkrToPaisa, formatPaisaToPkr } = require('../utils/currency.cjs');
const { recordAudit } = require('./audit.service.cjs');
const {
  allocateUniqueSku,
  isSkuUniqueError,
  isCompositeVariantUniqueError,
  isTransientBusyError,
} = require('./sku.service.cjs');

const MAX_BULK_COMBINATIONS = 100;
const MAX_TRANSIENT_RETRIES = 5;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Executes a transactional operation with bounded retries ONLY for SKU unique
 * collisions and transient SQLite locking (SQLITE_BUSY / P1008).
 * Never retries validation errors or duplicate (designId, sizeId, colorId) conflicts.
 *
 * @template T
 * @param {() => Promise<T>} fn
 * @param {{ maxRetries?: number, baseDelayMs?: number }} [opts]
 * @returns {Promise<T>}
 */
async function runWithBoundedRetry(fn, opts = {}) {
  const maxRetries = opts.maxRetries ?? MAX_TRANSIENT_RETRIES;
  const baseDelayMs = opts.baseDelayMs ?? 20;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      if (isCompositeVariantUniqueError(err)) {
        throw new AppError(
          'DUPLICATE_VARIANT',
          'A variant with this design, size, and color already exists.',
        );
      }

      const canRetrySku = isSkuUniqueError(err);
      const canRetryBusy = isTransientBusyError(err);

      if (!canRetrySku && !canRetryBusy) {
        throw err;
      }

      if (attempt === maxRetries) {
        if (canRetrySku) {
          throw new AppError(
            'SKU_GENERATION_CONFLICT',
            'Could not allocate a unique SKU due to concurrent updates. Please retry.',
          );
        }
        throw new AppError(
          'DATABASE_BUSY',
          'Database is temporarily busy. Please try again in a moment.',
        );
      }

      if (canRetryBusy) {
        await sleep(baseDelayMs * (attempt + 1));
      }
    }
  }

  throw new AppError('INTERNAL_ERROR', 'Unexpected retry termination.');
}

function serializeVariant(row) {
  return {
    id: row.id,
    designId: row.designId,
    designCode: row.design.designCode,
    designName: row.design.name,
    designActive: row.design.isActive,
    sizeId: row.sizeId,
    sizeName: row.size.name,
    sizeCode: row.size.code,
    sizeActive: row.size.isActive,
    colorId: row.colorId,
    colorName: row.color.name,
    colorCode: row.color.code,
    colorHex: row.color.hexCode,
    colorActive: row.color.isActive,
    sku: row.sku,
    sellingPricePaisa: row.sellingPricePaisa.toString(),
    sellingPricePkr: formatPaisaToPkr(row.sellingPricePaisa),
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const variantInclude = {
  design: { select: { id: true, designCode: true, name: true, isActive: true } },
  size: { select: { id: true, name: true, code: true, isActive: true } },
  color: { select: { id: true, name: true, code: true, hexCode: true, isActive: true } },
};

/**
 * Cursor-paginated variant listing with indexed filters.
 *
 * @param {import('@prisma/client').PrismaClient} prisma
 */
async function listVariants(prisma, query = {}) {
  const limit = Math.min(Math.max(query.limit ?? 25, 1), 100);
  const where = {};

  if (!query.includeInactive) {
    where.isActive = true;
  }
  if (query.designId) {
    where.designId = query.designId;
  }
  if (query.sizeId) {
    where.sizeId = query.sizeId;
  }
  if (query.colorId) {
    where.colorId = query.colorId;
  }

  if (query.search && query.search.trim().length > 0) {
    const term = query.search.trim();
    const upper = term.toUpperCase();
    where.AND = [
      {
        OR: [
          { sku: { startsWith: upper } },
          { sku: { contains: upper } },
          { design: { designCode: { startsWith: upper } } },
          { design: { name: { contains: term } } },
        ],
      },
    ];
  }

  if (query.cursor) {
    const cursorDate = new Date(query.cursor.createdAt);
    const cursorFilter = {
      OR: [
        { createdAt: { lt: cursorDate } },
        { createdAt: cursorDate, id: { lt: query.cursor.id } },
      ],
    };
    where.AND = where.AND ? [...where.AND, cursorFilter] : [cursorFilter];
  }

  const rows = await prisma.productVariant.findMany({
    where,
    include: variantInclude,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
  });

  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items[items.length - 1];

  return {
    items: items.map(serializeVariant),
    nextCursor:
      hasMore && last
        ? { createdAt: last.createdAt.toISOString(), id: last.id }
        : null,
  };
}

/**
 * Creates a single ProductVariant with immutable SKU generation and atomic AuditLog.
 *
 * @param {import('@prisma/client').PrismaClient} prisma
 * @param {{ designId: string, sizeId: string, colorId: string, sellingPricePkr: string }} input
 * @param {{ maxRetries?: number }} [retryOpts]
 */
async function createVariant(prisma, input, retryOpts) {
  const designId = z.string().min(1).parse(input.designId);
  const sizeId = z.string().min(1).parse(input.sizeId);
  const colorId = z.string().min(1).parse(input.colorId);
  const sellingPricePaisa = parsePkrToPaisa(input.sellingPricePkr);

  return runWithBoundedRetry(
    () =>
      prisma.$transaction(async (tx) => {
        const [design, size, color] = await Promise.all([
          tx.productDesign.findUnique({ where: { id: designId } }),
          tx.sizeOption.findUnique({ where: { id: sizeId } }),
          tx.colorOption.findUnique({ where: { id: colorId } }),
        ]);

        if (!design || !design.isActive) {
          throw new AppError('INACTIVE_ATTRIBUTE', 'Selected product design is missing or archived.');
        }
        if (!size || !size.isActive) {
          throw new AppError('INACTIVE_ATTRIBUTE', 'Selected size is missing or archived.');
        }
        if (!color || !color.isActive) {
          throw new AppError('INACTIVE_ATTRIBUTE', 'Selected color is missing or archived.');
        }

        const existing = await tx.productVariant.findUnique({
          where: { designId_sizeId_colorId: { designId, sizeId, colorId } },
          select: { id: true },
        });
        if (existing) {
          throw new AppError(
            'DUPLICATE_VARIANT',
            'A variant with this design, size, and color already exists.',
          );
        }

        const sku = await allocateUniqueSku(tx, {
          designCode: design.designCode,
          sizeCode: size.code,
          colorCode: color.code,
        });

        const created = await tx.productVariant.create({
          data: {
            designId,
            sizeId,
            colorId,
            sku,
            sellingPricePaisa,
          },
          include: variantInclude,
        });

        await recordAudit(tx, {
          action: 'VARIANT_CREATED',
          entityType: 'ProductVariant',
          entityId: created.id,
          after: {
            sku: created.sku,
            designId: created.designId,
            sizeId: created.sizeId,
            colorId: created.colorId,
            sellingPricePaisa: created.sellingPricePaisa.toString(),
          },
        });

        return serializeVariant(created);
      }),
    retryOpts,
  );
}

function assertNoDuplicateIds(ids, label) {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new AppError('VALIDATION_ERROR', `At least one ${label} must be selected.`);
  }
  const unique = new Set(ids);
  if (unique.size !== ids.length) {
    throw new AppError('VALIDATION_ERROR', `Duplicate ${label} IDs are not allowed.`);
  }
}

/**
 * Atomically creates all missing Size x Color combinations for a ProductDesign.
 *
 * @param {import('@prisma/client').PrismaClient} prisma
 * @param {{ designId: string, sizeIds: string[], colorIds: string[], sellingPricePkr: string }} input
 * @param {{ maxRetries?: number }} [retryOpts]
 */
async function bulkCreateVariants(prisma, input, retryOpts) {
  const designId = z.string().min(1).parse(input.designId);
  assertNoDuplicateIds(input.sizeIds, 'size');
  assertNoDuplicateIds(input.colorIds, 'color');

  const totalCombinations = input.sizeIds.length * input.colorIds.length;
  if (totalCombinations > MAX_BULK_COMBINATIONS) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Bulk creation is limited to ${MAX_BULK_COMBINATIONS} combinations per request.`,
    );
  }

  const sellingPricePaisa = parsePkrToPaisa(input.sellingPricePkr);

  return runWithBoundedRetry(
    () =>
      prisma.$transaction(async (tx) => {
        const [design, sizes, colors] = await Promise.all([
          tx.productDesign.findUnique({ where: { id: designId } }),
          tx.sizeOption.findMany({ where: { id: { in: input.sizeIds } } }),
          tx.colorOption.findMany({ where: { id: { in: input.colorIds } } }),
        ]);

        if (!design || !design.isActive) {
          throw new AppError('INACTIVE_ATTRIBUTE', 'Selected product design is missing or archived.');
        }

        const sizeById = new Map(sizes.map((s) => [s.id, s]));
        for (const sid of input.sizeIds) {
          const s = sizeById.get(sid);
          if (!s || !s.isActive) {
            throw new AppError('INACTIVE_ATTRIBUTE', 'One or more selected sizes are missing or archived.');
          }
        }

        const colorById = new Map(colors.map((c) => [c.id, c]));
        for (const cid of input.colorIds) {
          const c = colorById.get(cid);
          if (!c || !c.isActive) {
            throw new AppError('INACTIVE_ATTRIBUTE', 'One or more selected colors are missing or archived.');
          }
        }

        const existingRows = await tx.productVariant.findMany({
          where: {
            designId,
            sizeId: { in: input.sizeIds },
            colorId: { in: input.colorIds },
          },
          select: { sizeId: true, colorId: true },
        });
        const existingPairs = new Set(existingRows.map((r) => `${r.sizeId}:${r.colorId}`));

        const reservedSkus = new Set();
        const createdVariants = [];
        let skippedCount = 0;

        for (const sid of input.sizeIds) {
          for (const cid of input.colorIds) {
            if (existingPairs.has(`${sid}:${cid}`)) {
              skippedCount += 1;
              continue;
            }

            const size = sizeById.get(sid);
            const color = colorById.get(cid);
            const sku = await allocateUniqueSku(tx, {
              designCode: design.designCode,
              sizeCode: size.code,
              colorCode: color.code,
              extraReserved: reservedSkus,
            });
            reservedSkus.add(sku);

            const created = await tx.productVariant.create({
              data: {
                designId,
                sizeId: sid,
                colorId: cid,
                sku,
                sellingPricePaisa,
              },
              include: variantInclude,
            });
            createdVariants.push(serializeVariant(created));
          }
        }

        if (createdVariants.length > 0) {
          await recordAudit(tx, {
            action: 'VARIANT_BULK_CREATED',
            entityType: 'ProductDesign',
            entityId: design.id,
            after: {
              designId: design.id,
              designCode: design.designCode,
              sellingPricePaisa: sellingPricePaisa.toString(),
              createdCount: createdVariants.length,
              skippedCount,
              createdSkus: createdVariants.map((v) => v.sku),
            },
          });
        }

        return {
          createdCount: createdVariants.length,
          skippedCount,
          failedCount: 0,
          createdVariants,
        };
      }),
    retryOpts,
  );
}

/**
 * Updates sellingPricePaisa and/or isActive on an existing ProductVariant.
 * SKU is permanently immutable; unchanged updates skip DB writes and AuditLog.
 *
 * @param {import('@prisma/client').PrismaClient} prisma
 * @param {{ id: string, sellingPricePkr?: string, isActive?: boolean }} input
 */
async function updateVariant(prisma, input, retryOpts) {
  const id = z.string().min(1).parse(input.id);

  const nextPricePaisa =
    input.sellingPricePkr !== undefined ? parsePkrToPaisa(input.sellingPricePkr) : undefined;
  const nextActive = input.isActive !== undefined ? Boolean(input.isActive) : undefined;

  return runWithBoundedRetry(
    () =>
      prisma.$transaction(async (tx) => {
        const existing = await tx.productVariant.findUnique({
          where: { id },
          include: variantInclude,
        });
        if (!existing) {
          throw new AppError('NOT_FOUND', 'Product variant not found.');
        }

        const priceChanged =
          nextPricePaisa !== undefined && nextPricePaisa !== existing.sellingPricePaisa;
        const activeChanged = nextActive !== undefined && nextActive !== existing.isActive;

        if (!priceChanged && !activeChanged) {
          return serializeVariant(existing);
        }

        const data = {};
        if (priceChanged) data.sellingPricePaisa = nextPricePaisa;
        if (activeChanged) data.isActive = nextActive;

        const updated = await tx.productVariant.update({
          where: { id: existing.id },
          data,
          include: variantInclude,
        });

        await recordAudit(tx, {
          action: 'VARIANT_UPDATED',
          entityType: 'ProductVariant',
          entityId: updated.id,
          before: {
            sku: existing.sku,
            sellingPricePaisa: existing.sellingPricePaisa.toString(),
            isActive: existing.isActive,
          },
          after: {
            sku: updated.sku,
            sellingPricePaisa: updated.sellingPricePaisa.toString(),
            isActive: updated.isActive,
          },
        });

        return serializeVariant(updated);
      }),
    retryOpts,
  );
}

module.exports = {
  MAX_BULK_COMBINATIONS,
  MAX_TRANSIENT_RETRIES,
  runWithBoundedRetry,
  listVariants,
  createVariant,
  bulkCreateVariants,
  updateVariant,
};
