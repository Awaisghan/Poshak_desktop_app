const { z } = require('zod');
const { AppError } = require('../utils/errors.cjs');
const { parsePkrToPaisa, formatPaisaToPkr } = require('../utils/currency.cjs');
const { recordAudit } = require('./audit.service.cjs');
const { isTransientBusyError } = require('./sku.service.cjs');

const BATCH_SOURCE_TYPES = /** @type {const} */ ([
  'OPENING_STOCK',
  'STOCK_RECEIVED',
  'ADJUSTMENT_IN',
  'RETURN_RESTOCK',
]);

const MOVEMENT_TYPES = /** @type {const} */ ([
  'OPENING_STOCK',
  'STOCK_RECEIVED',
  'STOCK_ADJUSTMENT_IN',
  'STOCK_ADJUSTMENT_OUT',
  'STOCK_OUT',
]);

const DEFAULT_LOW_STOCK_THRESHOLD = 2;
const MAX_TRANSIENT_RETRIES = 5;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Validates that an authenticated actor is present on every stock operation.
 * Never falls back to hardcoded defaults.
 *
 * @param {{ actorId?: string, actorName?: string } | null | undefined} actor
 * @returns {{ actorId: string, actorName: string }}
 */
function requireActor(actor) {
  const actorId = typeof actor?.actorId === 'string' ? actor.actorId.trim() : '';
  const actorName = typeof actor?.actorName === 'string' ? actor.actorName.trim() : '';
  if (!actorId || !actorName) {
    throw new AppError('UNAUTHORIZED', 'Authenticated session actor is required for inventory operations.');
  }
  return { actorId, actorName };
}

/**
 * Retries transient SQLite locking (P1008 / SQLITE_BUSY) within bounds.
 * Never retries validation, insufficient stock, or constraint errors.
 *
 * @template T
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function runStockTxWithRetry(fn, opts = {}) {
  const maxRetries = opts.maxRetries ?? MAX_TRANSIENT_RETRIES;
  const baseDelayMs = opts.baseDelayMs ?? 20;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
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
 * Reads global default low-stock threshold from AppSetting.
 *
 * @param {import('@prisma/client').PrismaClient | import('@prisma/client').Prisma.TransactionClient} db
 * @returns {Promise<number>}
 */
async function getGlobalLowStockThreshold(db) {
  const setting = await db.appSetting.findUnique({
    where: { key: 'inventory.defaultLowStockThreshold' },
    select: { value: true },
  });
  const parsed = Number(setting?.value ?? DEFAULT_LOW_STOCK_THRESHOLD);
  if (!Number.isInteger(parsed) || parsed < 0) {
    return DEFAULT_LOW_STOCK_THRESHOLD;
  }
  return parsed;
}

/**
 * Resolves explicit known vs unknown purchase cost.
 * Never silently converts a blank cost into zero.
 *
 * @param {{ costUnknown?: boolean, costPerUnitPkr?: string | null }} input
 * @returns {{ costStatus: 'KNOWN' | 'UNKNOWN', costPerUnitPaisa: bigint | null }}
 */
function resolveCostInput(input) {
  const costUnknown = Boolean(input.costUnknown);
  const rawCost = typeof input.costPerUnitPkr === 'string' ? input.costPerUnitPkr.trim() : '';

  if (costUnknown) {
    if (rawCost !== '') {
      throw new AppError(
        'CONFLICTING_COST_FIELDS',
        'Do not provide a purchase cost when purchase cost is marked unknown.',
      );
    }
    return { costStatus: 'UNKNOWN', costPerUnitPaisa: null };
  }

  if (!rawCost) {
    throw new AppError(
      'MISSING_PURCHASE_COST',
      'Purchase cost per piece is required unless marked as unknown.',
    );
  }

  const paisa = parsePkrToPaisa(rawCost, { allowNegative: false });
  return { costStatus: 'KNOWN', costPerUnitPaisa: paisa };
}

async function requireActiveVariant(tx, variantId) {
  const variant = await tx.productVariant.findUnique({
    where: { id: variantId },
    include: {
      design: { select: { id: true, designCode: true, name: true, isActive: true } },
      size: { select: { name: true, code: true } },
      color: { select: { name: true, code: true } },
    },
  });
  if (!variant) {
    throw new AppError('NOT_FOUND', 'Product variant was not found.');
  }
  if (!variant.isActive || !variant.design.isActive) {
    throw new AppError('VARIANT_ARCHIVED', 'Cannot modify stock for an archived variant or design.');
  }
  return variant;
}

/**
 * Creates a StockBatch and its matching positive StockMovement atomically in the same transaction.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 */
async function createBatchWithMovement(tx, params) {
  const actor = requireActor(params.actor);
  if (!Number.isInteger(params.quantity) || params.quantity <= 0) {
    throw new AppError('VALIDATION_ERROR', 'Stock quantity must be a positive whole number.');
  }

  const batch = await tx.stockBatch.create({
    data: {
      variantId: params.variantId,
      sourceType: params.sourceType,
      sourceRef: params.sourceRef ?? null,
      importBatchId: params.importBatchId ?? null,
      receivedQty: params.quantity,
      remainingQty: params.quantity,
      costStatus: params.costStatus,
      costPerUnitPaisa: params.costPerUnitPaisa,
      notes: params.notes ?? null,
    },
  });

  const movement = await tx.stockMovement.create({
    data: {
      variantId: params.variantId,
      batchId: batch.id,
      movementType: params.movementType,
      quantityDelta: params.quantity,
      costStatus: params.costStatus,
      unitCostPaisa: params.costPerUnitPaisa,
      reason: params.reason,
      referenceType: params.referenceType ?? null,
      referenceId: params.referenceId ?? null,
      actorId: actor.actorId,
      actorName: actor.actorName,
    },
  });

  return { batch, movement };
}

/**
 * FIFO stock consumption helper (oldest eligible batch first: receivedAt ASC, id ASC).
 * Updates StockBatch.remainingQty and inserts immutable StockMovement slices atomically.
 * Reusable by Phase 2D adjustments and future Phase 5 POS sales.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {{
 *   variantId: string,
 *   quantity: number,
 *   movementType: 'STOCK_ADJUSTMENT_OUT' | 'STOCK_OUT',
 *   reason: string,
 *   referenceType?: string | null,
 *   referenceId?: string | null,
 *   actor: { actorId: string, actorName: string },
 * }} params
 */
async function consumeStockFifo(tx, params) {
  const actor = requireActor(params.actor);
  if (!Number.isInteger(params.quantity) || params.quantity <= 0) {
    throw new AppError('VALIDATION_ERROR', 'Quantity to consume must be a positive whole number.');
  }
  if (params.movementType !== 'STOCK_ADJUSTMENT_OUT' && params.movementType !== 'STOCK_OUT') {
    throw new AppError('VALIDATION_ERROR', 'Invalid outbound stock movement type.');
  }

  const eligibleBatches = await tx.stockBatch.findMany({
    where: {
      variantId: params.variantId,
      remainingQty: { gt: 0 },
    },
    orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
  });

  const totalAvailable = eligibleBatches.reduce((sum, b) => sum + b.remainingQty, 0);
  if (totalAvailable < params.quantity) {
    throw new AppError(
      'INSUFFICIENT_STOCK',
      `Insufficient stock: requested ${params.quantity}, but only ${totalAvailable} available.`,
    );
  }

  let remainingToConsume = params.quantity;
  let knownCostTotalPaisa = 0n;
  let unknownCostUnits = 0;
  const consumedSlices = [];

  for (const batch of eligibleBatches) {
    if (remainingToConsume <= 0) break;
    if (batch.variantId !== params.variantId) {
      throw new AppError('STOCK_INTEGRITY_ERROR', 'Batch variant mismatch detected during FIFO consumption.');
    }

    const take = Math.min(batch.remainingQty, remainingToConsume);
    const updated = await tx.stockBatch.updateMany({
      where: {
        id: batch.id,
        variantId: params.variantId,
        remainingQty: { gte: take },
      },
      data: {
        remainingQty: { decrement: take },
      },
    });

    if (updated.count !== 1) {
      throw new AppError('CONCURRENT_STOCK_CONFLICT', 'Stock changed concurrently. Please retry.');
    }

    const movement = await tx.stockMovement.create({
      data: {
        variantId: params.variantId,
        batchId: batch.id,
        movementType: params.movementType,
        quantityDelta: -take,
        costStatus: batch.costStatus,
        unitCostPaisa: batch.costPerUnitPaisa,
        reason: params.reason,
        referenceType: params.referenceType ?? null,
        referenceId: params.referenceId ?? null,
        actorId: actor.actorId,
        actorName: actor.actorName,
      },
    });

    if (batch.costStatus === 'KNOWN' && batch.costPerUnitPaisa !== null) {
      knownCostTotalPaisa += BigInt(take) * batch.costPerUnitPaisa;
    } else {
      unknownCostUnits += take;
    }

    consumedSlices.push({
      batchId: batch.id,
      movementId: movement.id,
      quantity: take,
      costStatus: batch.costStatus,
      unitCostPaisa: batch.costPerUnitPaisa !== null ? batch.costPerUnitPaisa.toString() : null,
    });

    remainingToConsume -= take;
  }

  return {
    consumedSlices,
    knownCostTotalPaisa,
    unknownCostUnits,
  };
}

function serializeBatch(row) {
  return {
    id: row.id,
    variantId: row.variantId,
    sourceType: row.sourceType,
    sourceRef: row.sourceRef ?? null,
    importBatchId: row.importBatchId ?? null,
    receivedQty: row.receivedQty,
    remainingQty: row.remainingQty,
    costStatus: row.costStatus,
    costPerUnitPaisa: row.costPerUnitPaisa !== null ? row.costPerUnitPaisa.toString() : null,
    costPerUnitDisplay:
      row.costStatus === 'KNOWN' && row.costPerUnitPaisa !== null
        ? formatPaisaToPkr(row.costPerUnitPaisa)
        : 'Unknown',
    receivedAt: row.receivedAt.toISOString(),
    notes: row.notes ?? null,
  };
}

function serializeMovement(row) {
  return {
    id: row.id,
    variantId: row.variantId,
    batchId: row.batchId,
    sku: row.variant?.sku ?? null,
    designName: row.variant?.design?.name ?? null,
    designCode: row.variant?.design?.designCode ?? null,
    sizeName: row.variant?.size?.name ?? null,
    colorName: row.variant?.color?.name ?? null,
    movementType: row.movementType,
    quantityDelta: row.quantityDelta,
    costStatus: row.costStatus,
    unitCostPaisa: row.unitCostPaisa !== null ? row.unitCostPaisa.toString() : null,
    unitCostDisplay:
      row.costStatus === 'KNOWN' && row.unitCostPaisa !== null
        ? formatPaisaToPkr(row.unitCostPaisa)
        : 'Unknown',
    reason: row.reason,
    referenceType: row.referenceType ?? null,
    referenceId: row.referenceId ?? null,
    actorId: row.actorId,
    actorName: row.actorName,
    createdAt: row.createdAt.toISOString(),
  };
}

const receiveStockSchema = z.object({
  variantId: z.string().trim().min(1, 'Variant is required'),
  quantity: z.number().int().positive('Quantity must be a positive whole number').max(100000),
  costUnknown: z.boolean().optional().default(false),
  costPerUnitPkr: z.string().max(40).nullable().optional(),
  sourceRef: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(300).optional(),
});

async function receiveStock(prisma, input, actor) {
  const validActor = requireActor(actor);
  const parsed = receiveStockSchema.parse(input);
  const cost = resolveCostInput(parsed);

  return runStockTxWithRetry(() =>
    prisma.$transaction(async (tx) => {
      const variant = await requireActiveVariant(tx, parsed.variantId);
      const { batch, movement } = await createBatchWithMovement(tx, {
        variantId: variant.id,
        sourceType: 'STOCK_RECEIVED',
        movementType: 'STOCK_RECEIVED',
        quantity: parsed.quantity,
        costStatus: cost.costStatus,
        costPerUnitPaisa: cost.costPerUnitPaisa,
        reason: parsed.sourceRef ? `Stock received (${parsed.sourceRef})` : 'Manual stock receipt',
        sourceRef: parsed.sourceRef,
        referenceType: 'MANUAL_STOCK_IN',
        notes: parsed.notes,
        actor: validActor,
      });

      await recordAudit(tx, {
        actorId: validActor.actorId,
        actorName: validActor.actorName,
        action: 'INVENTORY_STOCK_RECEIVED',
        entityType: 'StockBatch',
        entityId: batch.id,
        after: {
          batchId: batch.id,
          movementId: movement.id,
          variantId: variant.id,
          sku: variant.sku,
          quantity: parsed.quantity,
          costStatus: cost.costStatus,
          costPerUnitPaisa: cost.costPerUnitPaisa !== null ? cost.costPerUnitPaisa.toString() : null,
        },
      });

      return {
        batch: serializeBatch(batch),
        movement: serializeMovement(movement),
      };
    }),
  );
}

const adjustStockSchema = z.object({
  variantId: z.string().trim().min(1, 'Variant is required'),
  direction: z.enum(['IN', 'OUT']),
  quantity: z.number().int().positive('Quantity must be a positive whole number').max(100000),
  costUnknown: z.boolean().optional().default(false),
  costPerUnitPkr: z.string().max(40).nullable().optional(),
  reason: z.string().trim().min(1, 'Audit reason is required for stock adjustments').max(250),
});

async function adjustStock(prisma, input, actor) {
  const validActor = requireActor(actor);
  const parsed = adjustStockSchema.parse(input);
  const cost = parsed.direction === 'IN' ? resolveCostInput(parsed) : null;

  return runStockTxWithRetry(() =>
    prisma.$transaction(async (tx) => {
      const variant = await requireActiveVariant(tx, parsed.variantId);

      if (parsed.direction === 'IN') {
        const { batch, movement } = await createBatchWithMovement(tx, {
          variantId: variant.id,
          sourceType: 'ADJUSTMENT_IN',
          movementType: 'STOCK_ADJUSTMENT_IN',
          quantity: parsed.quantity,
          costStatus: cost.costStatus,
          costPerUnitPaisa: cost.costPerUnitPaisa,
          reason: parsed.reason,
          referenceType: 'ADJUSTMENT',
          actor: validActor,
        });

        await recordAudit(tx, {
          actorId: validActor.actorId,
          actorName: validActor.actorName,
          action: 'INVENTORY_ADJUSTMENT_IN',
          entityType: 'StockMovement',
          entityId: movement.id,
          after: {
            variantId: variant.id,
            sku: variant.sku,
            batchId: batch.id,
            quantityDelta: parsed.quantity,
            costStatus: cost.costStatus,
            reason: parsed.reason,
          },
        });

        return {
          direction: 'IN',
          quantity: parsed.quantity,
          batch: serializeBatch(batch),
          movements: [serializeMovement(movement)],
        };
      }

      const fifoResult = await consumeStockFifo(tx, {
        variantId: variant.id,
        quantity: parsed.quantity,
        movementType: 'STOCK_ADJUSTMENT_OUT',
        reason: parsed.reason,
        referenceType: 'ADJUSTMENT',
        actor: validActor,
      });

      await recordAudit(tx, {
        actorId: validActor.actorId,
        actorName: validActor.actorName,
        action: 'INVENTORY_ADJUSTMENT_OUT',
        entityType: 'ProductVariant',
        entityId: variant.id,
        after: {
          variantId: variant.id,
          sku: variant.sku,
          quantityDelta: -parsed.quantity,
          reason: parsed.reason,
          consumedSlices: fifoResult.consumedSlices,
        },
      });

      return {
        direction: 'OUT',
        quantity: parsed.quantity,
        consumedSlices: fifoResult.consumedSlices,
        knownCostTotalPaisa: fifoResult.knownCostTotalPaisa.toString(),
        unknownCostUnits: fifoResult.unknownCostUnits,
      };
    }),
  );
}

const updateThresholdSchema = z.object({
  variantId: z.string().trim().min(1),
  lowStockThreshold: z.number().int().min(0).max(10000).nullable(),
});

async function updateVariantThreshold(prisma, input, actor) {
  const validActor = requireActor(actor);
  const parsed = updateThresholdSchema.parse(input);

  return runStockTxWithRetry(() =>
    prisma.$transaction(async (tx) => {
      const existing = await tx.productVariant.findUnique({
        where: { id: parsed.variantId },
        select: { id: true, sku: true, lowStockThreshold: true },
      });
      if (!existing) {
        throw new AppError('NOT_FOUND', 'Product variant was not found.');
      }

      const updated = await tx.productVariant.update({
        where: { id: existing.id },
        data: { lowStockThreshold: parsed.lowStockThreshold },
        select: { id: true, sku: true, lowStockThreshold: true },
      });

      await recordAudit(tx, {
        actorId: validActor.actorId,
        actorName: validActor.actorName,
        action: 'INVENTORY_THRESHOLD_UPDATE',
        entityType: 'ProductVariant',
        entityId: updated.id,
        before: { lowStockThreshold: existing.lowStockThreshold },
        after: { lowStockThreshold: updated.lowStockThreshold },
        metadata: { sku: updated.sku },
      });

      return updated;
    }),
  );
}

const listInventorySchema = z.object({
  limit: z.number().int().min(1).max(100).optional().default(25),
  cursor: z
    .object({
      createdAt: z.string().datetime(),
      id: z.string().min(1),
    })
    .nullable()
    .optional(),
  search: z.string().trim().max(120).optional(),
  designId: z.string().trim().min(1).optional(),
  sizeId: z.string().trim().min(1).optional(),
  colorId: z.string().trim().min(1).optional(),
  stockFilter: z.enum(['all', 'in_stock', 'low_stock', 'out_of_stock']).optional().default('all'),
  includeInactive: z.boolean().optional().default(false),
});

/**
 * Lists live inventory per variant with keyset cursor pagination (50,000+ scalable).
 * Available stock and valuation are derived directly from StockBatch.remainingQty.
 */
async function listInventory(prisma, input = {}) {
  const parsed = listInventorySchema.parse(input);
  const globalThreshold = await getGlobalLowStockThreshold(prisma);
  const limit = parsed.limit;

  const whereParts = [];
  const params = [globalThreshold];

  if (!parsed.includeInactive) {
    whereParts.push('pv."isActive" = 1 AND pd."isActive" = 1');
  }
  if (parsed.designId) {
    whereParts.push('pv."designId" = ?');
    params.push(parsed.designId);
  }
  if (parsed.sizeId) {
    whereParts.push('pv."sizeId" = ?');
    params.push(parsed.sizeId);
  }
  if (parsed.colorId) {
    whereParts.push('pv."colorId" = ?');
    params.push(parsed.colorId);
  }
  if (parsed.search) {
    const like = `%${parsed.search}%`;
    whereParts.push(
      `(pv."sku" LIKE ? OR pd."designCode" LIKE ? OR pd."name" LIKE ? OR EXISTS (SELECT 1 FROM "Barcode" bc WHERE bc."variantId" = pv."id" AND bc."code" LIKE ?))`,
    );
    params.push(like, like, like, like);
  }
  if (parsed.cursor) {
    const cursorMs = new Date(parsed.cursor.createdAt).getTime();
    whereParts.push(
      '(pv."createdAt" < ? OR (pv."createdAt" = ? AND pv."id" < ?))',
    );
    params.push(cursorMs, cursorMs, parsed.cursor.id);
  }

  if (parsed.stockFilter === 'in_stock') {
    whereParts.push('COALESCE(agg."availableQty", 0) > 0');
  } else if (parsed.stockFilter === 'out_of_stock') {
    whereParts.push('COALESCE(agg."availableQty", 0) = 0');
  } else if (parsed.stockFilter === 'low_stock') {
    whereParts.push('COALESCE(agg."availableQty", 0) <= COALESCE(pv."lowStockThreshold", ?)');
    params.push(globalThreshold);
  }

  const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
  params.push(limit + 1);

  const sql = `
    SELECT
      pv."id" AS "id",
      pv."sku" AS "sku",
      pv."sellingPricePaisa" AS "sellingPricePaisa",
      pv."lowStockThreshold" AS "customThreshold",
      COALESCE(pv."lowStockThreshold", ?) AS "effectiveThreshold",
      pv."isActive" AS "isActive",
      pv."createdAt" AS "createdAt",
      pd."id" AS "designId",
      pd."designCode" AS "designCode",
      pd."name" AS "designName",
      so."name" AS "sizeName",
      so."code" AS "sizeCode",
      co."name" AS "colorName",
      co."code" AS "colorCode",
      co."hexCode" AS "colorHex",
      COALESCE(agg."availableQty", 0) AS "availableQty",
      COALESCE(agg."knownCostValuePaisa", 0) AS "knownCostValuePaisa",
      COALESCE(agg."unknownCostUnits", 0) AS "unknownCostUnits",
      COALESCE(agg."activeBatchCount", 0) AS "activeBatchCount"
    FROM "ProductVariant" pv
    JOIN "ProductDesign" pd ON pd."id" = pv."designId"
    JOIN "SizeOption" so ON so."id" = pv."sizeId"
    JOIN "ColorOption" co ON co."id" = pv."colorId"
    LEFT JOIN (
      SELECT
        "variantId",
        SUM("remainingQty") AS "availableQty",
        SUM(CASE WHEN "costStatus" = 'KNOWN' THEN "remainingQty" * "costPerUnitPaisa" ELSE 0 END) AS "knownCostValuePaisa",
        SUM(CASE WHEN "costStatus" = 'UNKNOWN' THEN "remainingQty" ELSE 0 END) AS "unknownCostUnits",
        COUNT(*) AS "activeBatchCount"
      FROM "StockBatch"
      WHERE "remainingQty" > 0
      GROUP BY "variantId"
    ) agg ON agg."variantId" = pv."id"
    ${whereSql}
    ORDER BY pv."createdAt" DESC, pv."id" DESC
    LIMIT ?
  `;

  const rows = await prisma.$queryRawUnsafe(sql, ...params);
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;

  const items = pageRows.map((r) => {
    const availableQty = Number(r.availableQty ?? 0);
    const effectiveThreshold = Number(r.effectiveThreshold ?? globalThreshold);
    const knownCostValuePaisa = BigInt(r.knownCostValuePaisa ?? 0);
    const unknownCostUnits = Number(r.unknownCostUnits ?? 0);
    const createdAtIso = new Date(Number(r.createdAt)).toISOString();

    return {
      id: r.id,
      sku: r.sku,
      sellingPricePaisa: BigInt(r.sellingPricePaisa).toString(),
      sellingPricePkr: formatPaisaToPkr(BigInt(r.sellingPricePaisa)),
      customThreshold: r.customThreshold !== null && r.customThreshold !== undefined ? Number(r.customThreshold) : null,
      effectiveThreshold,
      isLowStock: availableQty <= effectiveThreshold,
      isActive: Boolean(r.isActive),
      designId: r.designId,
      designCode: r.designCode,
      designName: r.designName,
      sizeName: r.sizeName,
      sizeCode: r.sizeCode,
      colorName: r.colorName,
      colorCode: r.colorCode,
      colorHex: r.colorHex ?? null,
      availableQty,
      knownCostValuePaisa: knownCostValuePaisa.toString(),
      knownCostValuePkr: formatPaisaToPkr(knownCostValuePaisa),
      unknownCostUnits,
      activeBatchCount: Number(r.activeBatchCount ?? 0),
      createdAt: createdAtIso,
    };
  });

  const last = items[items.length - 1];
  return {
    globalDefaultThreshold: globalThreshold,
    items,
    nextCursor: hasMore && last ? { createdAt: last.createdAt, id: last.id } : null,
  };
}

const listVariantBatchesSchema = z.object({
  variantId: z.string().trim().min(1),
});

async function listVariantBatches(prisma, input) {
  const parsed = listVariantBatchesSchema.parse(input);
  const globalThreshold = await getGlobalLowStockThreshold(prisma);

  const variant = await prisma.productVariant.findUnique({
    where: { id: parsed.variantId },
    include: {
      design: { select: { designCode: true, name: true } },
      size: { select: { name: true, code: true } },
      color: { select: { name: true, code: true } },
    },
  });
  if (!variant) {
    throw new AppError('NOT_FOUND', 'Product variant was not found.');
  }

  const batches = await prisma.stockBatch.findMany({
    where: { variantId: variant.id },
    orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
  });

  return {
    variantId: variant.id,
    sku: variant.sku,
    designCode: variant.design.designCode,
    designName: variant.design.name,
    sizeName: variant.size.name,
    colorName: variant.color.name,
    customThreshold: variant.lowStockThreshold,
    effectiveThreshold: variant.lowStockThreshold ?? globalThreshold,
    globalDefaultThreshold: globalThreshold,
    batches: batches.map(serializeBatch),
  };
}

const listMovementsSchema = z.object({
  limit: z.number().int().min(1).max(100).optional().default(30),
  cursor: z
    .object({
      createdAt: z.string().datetime(),
      id: z.string().min(1),
    })
    .nullable()
    .optional(),
  variantId: z.string().trim().min(1).optional(),
  movementType: z.enum(MOVEMENT_TYPES).optional(),
});

async function listStockMovements(prisma, input = {}) {
  const parsed = listMovementsSchema.parse(input);
  const limit = parsed.limit;

  const where = {
    ...(parsed.variantId ? { variantId: parsed.variantId } : {}),
    ...(parsed.movementType ? { movementType: parsed.movementType } : {}),
    ...(parsed.cursor
      ? {
          OR: [
            { createdAt: { lt: new Date(parsed.cursor.createdAt) } },
            {
              createdAt: new Date(parsed.cursor.createdAt),
              id: { lt: parsed.cursor.id },
            },
          ],
        }
      : {}),
  };

  const rows = await prisma.stockMovement.findMany({
    where,
    include: {
      variant: {
        select: {
          sku: true,
          design: { select: { name: true, designCode: true } },
          size: { select: { name: true } },
          color: { select: { name: true } },
        },
      },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
  });

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const items = pageRows.map(serializeMovement);
  const last = items[items.length - 1];

  return {
    items,
    nextCursor: hasMore && last ? { createdAt: last.createdAt, id: last.id } : null,
  };
}

/**
 * Service-level stock integrity verification.
 * Verifies SUM(StockBatch.remainingQty) === SUM(StockMovement.quantityDelta)
 * per variant and globally.
 *
 * @param {import('@prisma/client').PrismaClient} prisma
 * @param {{ variantId?: string }} [input]
 */
async function verifyStockIntegrity(prisma, input = {}) {
  const variantFilter = input?.variantId ? 'WHERE pv."id" = ?' : '';
  const params = input?.variantId ? [input.variantId] : [];

  const rows = await prisma.$queryRawUnsafe(
    `
    SELECT
      pv."id" AS "variantId",
      pv."sku" AS "sku",
      COALESCE(b."batchRemaining", 0) AS "batchRemaining",
      COALESCE(m."movementNet", 0) AS "movementNet"
    FROM "ProductVariant" pv
    LEFT JOIN (
      SELECT "variantId", SUM("remainingQty") AS "batchRemaining"
      FROM "StockBatch"
      GROUP BY "variantId"
    ) b ON b."variantId" = pv."id"
    LEFT JOIN (
      SELECT "variantId", SUM("quantityDelta") AS "movementNet"
      FROM "StockMovement"
      GROUP BY "variantId"
    ) m ON m."variantId" = pv."id"
    ${variantFilter}
    `,
    ...params,
  );

  let globalBatchRemaining = 0;
  let globalMovementNet = 0;
  const discrepancies = [];

  for (const r of rows) {
    const batchRemaining = Number(r.batchRemaining ?? 0);
    const movementNet = Number(r.movementNet ?? 0);
    globalBatchRemaining += batchRemaining;
    globalMovementNet += movementNet;

    if (batchRemaining !== movementNet) {
      discrepancies.push({
        variantId: r.variantId,
        sku: r.sku,
        batchRemaining,
        movementNet,
        delta: batchRemaining - movementNet,
      });
    }
  }

  return {
    ok: discrepancies.length === 0 && globalBatchRemaining === globalMovementNet,
    checkedVariants: rows.length,
    globalBatchRemaining,
    globalMovementNet,
    discrepancies,
  };
}

module.exports = {
  BATCH_SOURCE_TYPES,
  MOVEMENT_TYPES,
  DEFAULT_LOW_STOCK_THRESHOLD,
  requireActor,
  runStockTxWithRetry,
  getGlobalLowStockThreshold,
  resolveCostInput,
  createBatchWithMovement,
  consumeStockFifo,
  receiveStock,
  adjustStock,
  updateVariantThreshold,
  listInventory,
  listVariantBatches,
  listStockMovements,
  verifyStockIntegrity,
};
