const crypto = require('crypto');
const { z } = require('zod');
const { AppError } = require('../utils/errors.cjs');
const { parsePkrToPaisa, formatPaisaToPkr } = require('../utils/currency.cjs');
const { recordAudit } = require('./audit.service.cjs');
const { recordAutoCashMovementIfOpenInTx } = require('./cash.service.cjs');
const {
  requireActor,
  runStockTxWithRetry,
  consumeStockFifo,
} = require('./inventory.service.cjs');
const {
  computeCustomerSnapshotInTx,
  assertCustomerReconciliationInTx,
  appendCustomerLedgerEntryInTx,
} = require('./customers.service.cjs');

const INCLUDE_FULL_RETURN = {
  originalSale: {
    select: {
      id: true,
      invoiceNo: true,
      soldAt: true,
      grandTotalPaisa: true,
      customerId: true,
    },
  },
  customer: {
    select: {
      id: true,
      customerCode: true,
      name: true,
    },
  },
  creditAllocations: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: {
      targetSale: { select: { id: true, invoiceNo: true } },
    },
  },
  items: {
    orderBy: [{ id: 'asc' }],
    include: {
      originalSaleItem: true,
      costAllocations: {
        orderBy: [{ id: 'asc' }],
      },
      damagedRecord: {
        include: {
          transitions: {
            orderBy: [{ transitionedAt: 'asc' }, { id: 'asc' }],
          },
        },
      },
    },
  },
  exchangeItems: {
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    include: {
      costSlices: {
        orderBy: [{ id: 'asc' }],
      },
    },
  },
  settlements: {
    orderBy: [{ settledAt: 'asc' }, { id: 'asc' }],
  },
};

function isIdempotencyUniqueError(err) {
  if (!err || typeof err !== 'object' || err.code !== 'P2002') {
    return false;
  }
  const fields = err.meta?.driverAdapterError?.cause?.constraint?.fields;
  if (Array.isArray(fields)) {
    return fields.length === 1 && fields[0] === 'clientRequestId';
  }
  const msg = String(err.meta?.driverAdapterError?.cause?.originalMessage ?? err.message ?? '');
  return msg.includes('SalesReturn.clientRequestId') || msg.includes('SalesReturn_clientRequestId_key');
}

async function allocateSalesReturnNumber(tx) {
  await tx.$executeRawUnsafe(
    'INSERT OR IGNORE INTO "DocumentSequence" ("name", "nextValue") VALUES (\'SALES_RETURN\', 0);',
  );
  const rows = await tx.$queryRawUnsafe(
    'UPDATE "DocumentSequence" SET "nextValue" = "nextValue" + 1 WHERE "name" = \'SALES_RETURN\' RETURNING "nextValue";',
  );
  const seq = Number(rows?.[0]?.nextValue ?? 0);
  if (!Number.isInteger(seq) || seq < 1) {
    throw new AppError('INTERNAL_ERROR', 'Failed to allocate sales return number.');
  }
  return `RET-${String(seq).padStart(6, '0')}`;
}

function consolidateExchangeItems(rawItems) {
  const byVariant = new Map();
  let order = 0;

  for (const raw of rawItems ?? []) {
    const discountPaisa =
      raw.discountPkr && raw.discountPkr.trim() !== ''
        ? parsePkrToPaisa(raw.discountPkr, { allowNegative: false })
        : 0n;

    const existing = byVariant.get(raw.variantId);
    if (existing) {
      existing.quantity += raw.quantity;
      existing.discountPaisa += discountPaisa;
    } else {
      byVariant.set(raw.variantId, {
        variantId: raw.variantId,
        sortOrder: order,
        quantity: raw.quantity,
        discountPaisa,
      });
      order += 1;
    }
  }

  return Array.from(byVariant.values());
}

function computeReturnRequestHash(payload) {
  const canonical = {
    originalSaleId: payload.originalSaleId,
    type: payload.type,
    reason: payload.reason,
    notes: payload.notes ?? null,
    returnItems: [...payload.returnItems]
      .map((i) => ({
        originalSaleItemId: i.originalSaleItemId,
        quantity: i.quantity,
        condition: i.condition,
      }))
      .sort((a, b) =>
        `${a.originalSaleItemId}:${a.condition}`.localeCompare(
          `${b.originalSaleItemId}:${b.condition}`,
        ),
      ),
    exchangeItems: [...payload.exchangeItems]
      .sort((a, b) => a.variantId.localeCompare(b.variantId))
      .map((i) => ({
        variantId: i.variantId,
        quantity: i.quantity,
        discountPaisa: i.discountPaisa.toString(),
      })),
    cashReceivedPaisa: payload.cashReceivedPaisa.toString(),
    ...(payload.refundSettlementMode && payload.refundSettlementMode !== 'CASH_REFUND'
      ? {
          refundSettlementMode: payload.refundSettlementMode,
          customerCreditPaisa: (payload.requestedCustomerCreditPaisa ?? 0n).toString(),
          creditAllocationMode: payload.creditAllocationMode ?? 'SOURCE_THEN_FIFO',
          creditAllocations: payload.creditAllocations ?? [],
        }
      : {}),
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function serializeDamagedRecord(rec) {
  return {
    id: rec.id,
    salesReturnItemId: rec.salesReturnItemId,
    variantId: rec.variantId,
    condition: rec.condition,
    quantity: rec.quantity,
    knownCostPaisa: rec.knownCostPaisa.toString(),
    knownCostDisplay: formatPaisaToPkr(rec.knownCostPaisa),
    unknownCostUnits: rec.unknownCostUnits,
    status: rec.status,
    notes: rec.notes ?? null,
    actorId: rec.actorId,
    actorName: rec.actorName,
    createdAt: rec.createdAt.toISOString(),
    updatedAt: rec.updatedAt.toISOString(),
    ...(rec.variant
      ? {
          variant: {
            id: rec.variant.id,
            sku: rec.variant.sku,
            sizeName: rec.variant.size?.name ?? '',
            colorName: rec.variant.color?.name ?? '',
            designName: rec.variant.design?.name ?? '',
          },
        }
      : {}),
    ...(rec.salesReturnItem?.salesReturn
      ? {
          returnNo: rec.salesReturnItem.salesReturn.returnNo,
          salesReturnId: rec.salesReturnItem.salesReturn.id,
        }
      : {}),
    transitions: (rec.transitions ?? []).map((t) => ({
      id: t.id,
      fromStatus: t.fromStatus ?? null,
      toStatus: t.toStatus,
      reason: t.reason,
      actorId: t.actorId,
      actorName: t.actorName,
      transitionedAt: t.transitionedAt.toISOString(),
    })),
  };
}

function serializeSalesReturn(ret) {
  return {
    id: ret.id,
    returnNo: ret.returnNo,
    clientRequestId: ret.clientRequestId ?? null,
    originalSaleId: ret.originalSaleId,
    customerId: ret.customerId ?? null,
    customerCode: ret.customer?.customerCode ?? null,
    customerName: ret.customer?.name ?? null,
    originalInvoiceNo: ret.originalSale?.invoiceNo ?? '',
    originalSoldAt: ret.originalSale?.soldAt ? ret.originalSale.soldAt.toISOString() : null,
    type: ret.type,
    status: ret.status,
    totalReturnValuePaisa: ret.totalReturnValuePaisa.toString(),
    totalReturnValueDisplay: formatPaisaToPkr(ret.totalReturnValuePaisa),
    totalReplacementValuePaisa: ret.totalReplacementValuePaisa.toString(),
    totalReplacementValueDisplay: formatPaisaToPkr(ret.totalReplacementValuePaisa),
    netDifferencePaisa: ret.netDifferencePaisa.toString(),
    netDifferenceDisplay: formatPaisaToPkr(
      ret.netDifferencePaisa < 0n ? -ret.netDifferencePaisa : ret.netDifferencePaisa,
    ),
    settlementType: ret.settlementType,
    cashRefundPaisa: ret.cashRefundPaisa.toString(),
    cashRefundDisplay: formatPaisaToPkr(ret.cashRefundPaisa),
    customerCreditPaisa: (ret.customerCreditPaisa ?? 0n).toString(),
    customerCreditDisplay: formatPaisaToPkr(ret.customerCreditPaisa ?? 0n),
    cashReceivedPaisa: ret.cashReceivedPaisa.toString(),
    cashReceivedDisplay: formatPaisaToPkr(ret.cashReceivedPaisa),
    changeReturnedPaisa: ret.changeReturnedPaisa.toString(),
    changeReturnedDisplay: formatPaisaToPkr(ret.changeReturnedPaisa),
    knownReturnedCogsPaisa: ret.knownReturnedCogsPaisa.toString(),
    knownReturnedCogsDisplay: formatPaisaToPkr(ret.knownReturnedCogsPaisa),
    unknownReturnedCostUnits: ret.unknownReturnedCostUnits,
    knownReplacementCogsPaisa: ret.knownReplacementCogsPaisa.toString(),
    knownReplacementCogsDisplay: formatPaisaToPkr(ret.knownReplacementCogsPaisa),
    unknownReplacementCostUnits: ret.unknownReplacementCostUnits,
    reason: ret.reason,
    notes: ret.notes ?? null,
    processedAt: ret.processedAt.toISOString(),
    actorId: ret.actorId,
    actorName: ret.actorName,
    createdAt: ret.createdAt.toISOString(),
    items: (ret.items ?? []).map((item) => ({
      id: item.id,
      originalSaleItemId: item.originalSaleItemId,
      variantId: item.variantId,
      skuSnapshot: item.originalSaleItem?.skuSnapshot ?? '',
      productNameSnapshot: item.originalSaleItem?.productNameSnapshot ?? '',
      sizeSnapshot: item.originalSaleItem?.sizeSnapshot ?? '',
      colorSnapshot: item.originalSaleItem?.colorSnapshot ?? '',
      quantity: item.quantity,
      condition: item.condition,
      refundAmountPaisa: item.refundAmountPaisa.toString(),
      refundAmountDisplay: formatPaisaToPkr(item.refundAmountPaisa),
      knownCostRestoredPaisa: item.knownCostRestoredPaisa.toString(),
      knownCostRestoredDisplay: formatPaisaToPkr(item.knownCostRestoredPaisa),
      unknownCostRestoredUnits: item.unknownCostRestoredUnits,
      costAllocations: (item.costAllocations ?? []).map((alloc) => ({
        id: alloc.id,
        originalCostSliceId: alloc.originalCostSliceId,
        originalBatchId: alloc.originalBatchId,
        originalMovementId: alloc.originalMovementId,
        quantity: alloc.quantity,
        costStatus: alloc.costStatus,
        unitCostPaisa: alloc.unitCostPaisa !== null ? alloc.unitCostPaisa.toString() : null,
        restockBatchId: alloc.restockBatchId ?? null,
        restockMovementId: alloc.restockMovementId ?? null,
        damagedStockRecordId: alloc.damagedStockRecordId ?? null,
      })),
      damagedStockRecord: item.damagedRecord
        ? serializeDamagedRecord(item.damagedRecord)
        : null,
    })),
    exchangeItems: (ret.exchangeItems ?? []).map((ex) => ({
      id: ex.id,
      variantId: ex.variantId,
      sortOrder: ex.sortOrder,
      skuSnapshot: ex.skuSnapshot,
      productNameSnapshot: ex.productNameSnapshot,
      sizeSnapshot: ex.sizeSnapshot,
      colorSnapshot: ex.colorSnapshot,
      quantity: ex.quantity,
      unitPricePaisa: ex.unitPricePaisa.toString(),
      unitPriceDisplay: formatPaisaToPkr(ex.unitPricePaisa),
      discountPaisa: ex.discountPaisa.toString(),
      discountDisplay: formatPaisaToPkr(ex.discountPaisa),
      lineTotalPaisa: ex.lineTotalPaisa.toString(),
      lineTotalDisplay: formatPaisaToPkr(ex.lineTotalPaisa),
      knownCogsPaisa: ex.knownCogsPaisa.toString(),
      knownCogsDisplay: formatPaisaToPkr(ex.knownCogsPaisa),
      unknownCostUnits: ex.unknownCostUnits,
    })),
    settlements: (ret.settlements ?? []).map((s) => ({
      id: s.id,
      direction: s.direction,
      method: s.method,
      settlementAmountPaisa: s.settlementAmountPaisa.toString(),
      settlementAmountDisplay: formatPaisaToPkr(s.settlementAmountPaisa),
      cashTenderedPaisa: s.cashTenderedPaisa.toString(),
      cashTenderedDisplay: formatPaisaToPkr(s.cashTenderedPaisa),
      changeReturnedPaisa: s.changeReturnedPaisa.toString(),
      changeReturnedDisplay: formatPaisaToPkr(s.changeReturnedPaisa),
      settledAt: s.settledAt.toISOString(),
      actorId: s.actorId,
      actorName: s.actorName,
    })),
    creditAllocations: (ret.creditAllocations ?? []).map((ca) => ({
      id: ca.id,
      sourceSaleId: ca.sourceSaleId,
      targetSaleId: ca.targetSaleId,
      targetInvoiceNo: ca.targetSale?.invoiceNo ?? '',
      allocatedPaisa: ca.allocatedPaisa.toString(),
      allocatedDisplay: formatPaisaToPkr(ca.allocatedPaisa),
    })),
    settlement: (() => {
      const s = ret.settlements?.[0] ?? null;
      return s
        ? {
            id: s.id,
            direction: s.direction,
            method: s.method,
            settlementAmountPaisa: s.settlementAmountPaisa.toString(),
            settlementAmountDisplay: formatPaisaToPkr(s.settlementAmountPaisa),
            cashTenderedPaisa: s.cashTenderedPaisa.toString(),
            cashTenderedDisplay: formatPaisaToPkr(s.cashTenderedPaisa),
            changeReturnedPaisa: s.changeReturnedPaisa.toString(),
            changeReturnedDisplay: formatPaisaToPkr(s.changeReturnedPaisa),
            settledAt: s.settledAt.toISOString(),
            actorId: s.actorId,
            actorName: s.actorName,
          }
        : null;
    })(),
  };
}

const getSaleReturnContextSchema = z
  .object({
    saleId: z.string().trim().min(1).optional(),
    invoiceNo: z.string().trim().min(1).optional(),
  })
  .strict()
  .refine((v) => Boolean(v.saleId || v.invoiceNo), {
    message: 'Either saleId or invoiceNo is required.',
  });

/**
 * Loads a confirmed Sale with per-line remaining returnable quantities and refundable paisa.
 */
async function getSaleReturnContext(prisma, input) {
  const parsed = getSaleReturnContextSchema.parse(input);
  const normalizedInvoiceNo = parsed.invoiceNo ? parsed.invoiceNo.trim().toUpperCase() : undefined;
  const sale = await prisma.sale.findUnique({
    where: parsed.saleId ? { id: parsed.saleId } : { invoiceNo: normalizedInvoiceNo },
    include: {
      customer: {
        select: { id: true, customerCode: true, name: true },
      },
      items: {
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        include: {
          returnItems: true,
        },
      },
      returns: {
        orderBy: [{ processedAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          returnNo: true,
          type: true,
          settlementType: true,
          totalReturnValuePaisa: true,
          totalReplacementValuePaisa: true,
          netDifferencePaisa: true,
          processedAt: true,
        },
      },
    },
  });

  if (!sale) {
    throw new AppError('NOT_FOUND', 'Sale invoice was not found.');
  }

  let customerContext = null;
  if (sale.customerId && sale.customer) {
    const snap = await computeCustomerSnapshotInTx(prisma, sale.customerId);
    customerContext = {
      customerId: sale.customer.id,
      customerCode: sale.customer.customerCode,
      customerName: sale.customer.name,
      totalInvoiceDuePaisa: snap.totalInvoiceDuePaisa.toString(),
      totalInvoiceDueDisplay: formatPaisaToPkr(snap.totalInvoiceDuePaisa),
    };
  }

  return {
    saleId: sale.id,
    invoiceNo: sale.invoiceNo,
    customer: customerContext,
    soldAt: sale.soldAt.toISOString(),
    grandTotalPaisa: sale.grandTotalPaisa.toString(),
    grandTotalDisplay: formatPaisaToPkr(sale.grandTotalPaisa),
    items: sale.items.map((item) => {
      const alreadyReturnedQuantity = item.returnItems.reduce((sum, ri) => sum + ri.quantity, 0);
      const remainingReturnableQuantity = Math.max(0, item.quantity - alreadyReturnedQuantity);
      const finalLineNetPaisa = item.lineTotalPaisa - item.allocatedInvoiceDiscountPaisa;
      const alreadyRefundedPaisa = item.returnItems.reduce(
        (sum, ri) => sum + ri.refundAmountPaisa,
        0n,
      );
      const remainingRefundablePaisa =
        finalLineNetPaisa > alreadyRefundedPaisa ? finalLineNetPaisa - alreadyRefundedPaisa : 0n;

      return {
        saleItemId: item.id,
        variantId: item.variantId,
        skuSnapshot: item.skuSnapshot,
        productNameSnapshot: item.productNameSnapshot,
        sizeSnapshot: item.sizeSnapshot,
        colorSnapshot: item.colorSnapshot,
        soldQuantity: item.quantity,
        alreadyReturnedQuantity,
        remainingReturnableQuantity,
        unitPricePaisa: item.unitPricePaisa.toString(),
        unitPriceDisplay: formatPaisaToPkr(item.unitPricePaisa),
        finalLineNetPaisa: finalLineNetPaisa.toString(),
        finalLineNetDisplay: formatPaisaToPkr(finalLineNetPaisa),
        alreadyRefundedPaisa: alreadyRefundedPaisa.toString(),
        remainingRefundablePaisa: remainingRefundablePaisa.toString(),
        remainingRefundableDisplay: formatPaisaToPkr(remainingRefundablePaisa),
      };
    }),
    priorReturns: sale.returns.map((r) => ({
      id: r.id,
      returnNo: r.returnNo,
      type: r.type,
      settlementType: r.settlementType,
      totalReturnValueDisplay: formatPaisaToPkr(r.totalReturnValuePaisa),
      totalReplacementValueDisplay: formatPaisaToPkr(r.totalReplacementValuePaisa),
      processedAt: r.processedAt.toISOString(),
    })),
  };
}

const createSalesReturnSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(120).optional(),
    originalSaleId: z.string().trim().min(1),
    type: z.enum(['RETURN', 'EXCHANGE']),
    reason: z.string().trim().min(1).max(300),
    notes: z.string().trim().max(300).nullable().optional(),
    cashReceivedPkr: z.string().trim().max(40).optional(),
    refundSettlementMode: z
      .enum(['CASH_REFUND', 'CUSTOMER_CREDIT', 'MIXED', 'AUTO_CREDIT_THEN_CASH'])
      .optional()
      .default('CASH_REFUND'),
    customerCreditPkr: z.string().trim().max(40).optional(),
    creditAllocationMode: z
      .enum(['SOURCE_THEN_FIFO', 'SOURCE_ONLY', 'MANUAL', 'UNALLOCATED'])
      .optional()
      .default('SOURCE_THEN_FIFO'),
    creditAllocations: z
      .array(
        z
          .object({
            targetSaleId: z.string().trim().min(1),
            amountPkr: z.string().trim().min(1).max(40),
          })
          .strict(),
      )
      .max(200)
      .optional(),
    returnItems: z
      .array(
        z
          .object({
            originalSaleItemId: z.string().trim().min(1),
            quantity: z.number().int().positive().max(100000),
            condition: z.enum(['SALEABLE', 'DAMAGED', 'DEFECTIVE']),
          })
          .strict(),
      )
      .min(1)
      .max(200),
    exchangeItems: z
      .array(
        z
          .object({
            variantId: z.string().trim().min(1),
            quantity: z.number().int().positive().max(100000),
            discountPkr: z.string().trim().max(40).optional(),
          })
          .strict(),
      )
      .max(200)
      .optional(),
  })
  .strict();

/**
 * Atomically processes a sales return or exchange:
 * - Enforces remaining returnable quantities and per-slice SalesReturnCostAllocation limits.
 * - Restocks SALEABLE items via RETURN_RESTOCK StockBatch + STOCK_ADJUSTMENT_IN StockMovement.
 * - Quarantines DAMAGED/DEFECTIVE items into DamagedStockRecord + initial QUARANTINED transition.
 * - Consumes replacement items via FIFO for EXCHANGE, preserving item discounts & COGS slices.
 * - Always creates SalesReturn + reconciling SalesReturnSettlement in the same transaction.
 */
async function createSalesReturn(prisma, input, actorInput) {
  const actor = requireActor(actorInput);
  const parsed = createSalesReturnSchema.parse(input);
  const rawExchange = parsed.exchangeItems ?? [];

  if (parsed.type === 'RETURN' && rawExchange.length > 0) {
    throw new AppError('VALIDATION_ERROR', 'A pure RETURN cannot include exchange replacement items.');
  }
  if (parsed.type === 'EXCHANGE' && rawExchange.length === 0) {
    throw new AppError(
      'VALIDATION_ERROR',
      'An EXCHANGE must include at least one replacement item.',
    );
  }

  const consolidatedExchange = consolidateExchangeItems(rawExchange);
  const cashReceivedPaisa =
    parsed.cashReceivedPkr && parsed.cashReceivedPkr.trim() !== ''
      ? parsePkrToPaisa(parsed.cashReceivedPkr, { allowNegative: false })
      : 0n;
  const requestedCustomerCreditPaisa =
    parsed.customerCreditPkr && parsed.customerCreditPkr.trim() !== ''
      ? parsePkrToPaisa(parsed.customerCreditPkr, { allowNegative: false })
      : 0n;
  const manualCreditAllocations = (parsed.creditAllocations ?? []).map((ca) => ({
    targetSaleId: ca.targetSaleId,
    allocatedPaisa: parsePkrToPaisa(ca.amountPkr, { allowNegative: false }),
  }));

  const requestHash = computeReturnRequestHash({
    originalSaleId: parsed.originalSaleId,
    type: parsed.type,
    reason: parsed.reason,
    notes: parsed.notes ?? null,
    returnItems: parsed.returnItems,
    exchangeItems: consolidatedExchange,
    cashReceivedPaisa,
    refundSettlementMode: parsed.refundSettlementMode,
    requestedCustomerCreditPaisa,
    creditAllocationMode: parsed.creditAllocationMode,
    creditAllocations: manualCreditAllocations.map((ca) => ({
      targetSaleId: ca.targetSaleId,
      allocatedPaisa: ca.allocatedPaisa.toString(),
    })),
  });

  if (parsed.clientRequestId) {
    const existing = await prisma.salesReturn.findUnique({
      where: { clientRequestId: parsed.clientRequestId },
      include: INCLUDE_FULL_RETURN,
    });
    if (existing) {
      if (existing.requestHash !== requestHash) {
        throw new AppError(
          'IDEMPOTENCY_KEY_REUSE',
          'This clientRequestId was already used with different return details.',
        );
      }
      return {
        salesReturn: serializeSalesReturn(existing),
        idempotentReplay: true,
      };
    }
  }

  try {
    const created = await runStockTxWithRetry(() =>
      prisma.$transaction(async (tx) => {
      if (parsed.clientRequestId) {
        const existing = await tx.salesReturn.findUnique({
          where: { clientRequestId: parsed.clientRequestId },
          include: INCLUDE_FULL_RETURN,
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw new AppError(
              'IDEMPOTENCY_KEY_REUSE',
              'This clientRequestId was already used with different return details.',
            );
          }
          return { record: existing, idempotentReplay: true };
        }
      }

      const sale = await tx.sale.findUnique({
        where: { id: parsed.originalSaleId },
        include: {
          items: {
            include: {
              returnItems: true,
              costSlices: {
                orderBy: [{ batch: { receivedAt: 'desc' } }, { batchId: 'desc' }, { id: 'desc' }],
                include: {
                  returnAllocs: {
                    select: { quantity: true },
                  },
                },
              },
            },
          },
        },
      });

      if (!sale) {
        throw new AppError('NOT_FOUND', 'Original sale invoice was not found.');
      }

      const saleItemMap = new Map(sale.items.map((item) => [item.id, item]));
      const trackingBySaleItem = new Map();
      const sliceRemainingById = new Map();

      for (const item of sale.items) {
        const alreadyReturnedQty = item.returnItems.reduce((sum, ri) => sum + ri.quantity, 0);
        const alreadyRefundedPaisa = item.returnItems.reduce(
          (sum, ri) => sum + ri.refundAmountPaisa,
          0n,
        );
        const finalLineNetPaisa = item.lineTotalPaisa - item.allocatedInvoiceDiscountPaisa;
        trackingBySaleItem.set(item.id, {
          soldQty: item.quantity,
          returnedQty: alreadyReturnedQty,
          finalLineNetPaisa,
          refundedPaisa: alreadyRefundedPaisa,
        });

        for (const slice of item.costSlices) {
          const allocated = slice.returnAllocs.reduce((sum, a) => sum + a.quantity, 0);
          sliceRemainingById.set(slice.id, Math.max(0, slice.quantity - allocated));
        }
      }

      const salesReturnId = crypto.randomUUID();
      const returnNo = await allocateSalesReturnNumber(tx);

      let totalReturnValuePaisa = 0n;
      let knownReturnedCogsPaisa = 0n;
      let unknownReturnedCostUnits = 0;
      const plannedReturnLines = [];

      for (const line of parsed.returnItems) {
        const saleItem = saleItemMap.get(line.originalSaleItemId);
        if (!saleItem) {
          throw new AppError(
            'VALIDATION_ERROR',
            `Sale item "${line.originalSaleItemId}" does not belong to invoice ${sale.invoiceNo}.`,
          );
        }

        const tracker = trackingBySaleItem.get(saleItem.id);
        const remainingQty = tracker.soldQty - tracker.returnedQty;
        if (line.quantity > remainingQty) {
          throw new AppError(
            'RETURN_QUANTITY_EXCEEDED',
            `Cannot return ${line.quantity} unit(s) of ${saleItem.skuSnapshot}: only ${remainingQty} returnable unit(s) remain.`,
          );
        }

        const remainingRefund = tracker.finalLineNetPaisa - tracker.refundedPaisa;
        const refundAmountPaisa =
          line.quantity === remainingQty
            ? remainingRefund
            : (remainingRefund * BigInt(line.quantity)) / BigInt(remainingQty);

        tracker.returnedQty += line.quantity;
        tracker.refundedPaisa += refundAmountPaisa;
        totalReturnValuePaisa += refundAmountPaisa;

        // Allocate across original SaleItemCostSlice rows deterministically
        let needFromSlices = line.quantity;
        let lineKnownCostPaisa = 0n;
        let lineUnknownCostUnits = 0;
        const sliceTakes = [];

        for (const slice of saleItem.costSlices) {
          if (needFromSlices <= 0) break;
          const avail = sliceRemainingById.get(slice.id) ?? 0;
          if (avail <= 0) continue;

          const take = Math.min(avail, needFromSlices);
          sliceRemainingById.set(slice.id, avail - take);
          needFromSlices -= take;

          if (slice.costStatus === 'KNOWN' && slice.unitCostPaisa !== null) {
            lineKnownCostPaisa += BigInt(take) * slice.unitCostPaisa;
          } else {
            lineUnknownCostUnits += take;
          }

          sliceTakes.push({ slice, take });
        }

        if (needFromSlices > 0) {
          throw new AppError(
            'COST_SLICE_EXHAUSTED',
            `Cost slice provenance exhausted for ${saleItem.skuSnapshot}: ${needFromSlices} unit(s) could not be allocated.`,
          );
        }

        knownReturnedCogsPaisa += lineKnownCostPaisa;
        unknownReturnedCostUnits += lineUnknownCostUnits;

        plannedReturnLines.push({
          saleItem,
          quantity: line.quantity,
          condition: line.condition,
          refundAmountPaisa,
          knownCostRestoredPaisa: lineKnownCostPaisa,
          unknownCostRestoredUnits: lineUnknownCostUnits,
          sliceTakes,
        });
      }

      // Process exchange replacement items (FIFO stock consumption & pricing)
      let totalReplacementValuePaisa = 0n;
      let knownReplacementCogsPaisa = 0n;
      let unknownReplacementCostUnits = 0;
      const plannedExchangeLines = [];

      if (parsed.type === 'EXCHANGE') {
        const variantIds = consolidatedExchange.map((i) => i.variantId);
        const variants = await tx.productVariant.findMany({
          where: { id: { in: variantIds } },
          include: {
            design: true,
            size: true,
            color: true,
          },
        });
        const variantMap = new Map(variants.map((v) => [v.id, v]));

        for (const item of consolidatedExchange) {
          const variant = variantMap.get(item.variantId);
          if (!variant) {
            throw new AppError('NOT_FOUND', 'One or more replacement variants were not found.');
          }
          if (!variant.isActive || !variant.design.isActive) {
            throw new AppError(
              'INACTIVE_VARIANT',
              `Replacement item ${variant.sku} is inactive/archived and cannot be issued.`,
            );
          }

          const grossLinePaisa = BigInt(item.quantity) * variant.sellingPricePaisa;
          if (item.discountPaisa > grossLinePaisa) {
            throw new AppError(
              'VALIDATION_ERROR',
              `Replacement discount for ${variant.sku} cannot exceed line total.`,
            );
          }
          const lineTotalPaisa = grossLinePaisa - item.discountPaisa;
          totalReplacementValuePaisa += lineTotalPaisa;

          const fifo = await consumeStockFifo(tx, {
            variantId: variant.id,
            quantity: item.quantity,
            movementType: 'STOCK_OUT',
            reason: `Sales exchange ${returnNo}`,
            referenceType: 'SALES_EXCHANGE',
            referenceId: salesReturnId,
            actor,
          });

          knownReplacementCogsPaisa += fifo.knownCostTotalPaisa;
          unknownReplacementCostUnits += fifo.unknownCostUnits;

          plannedExchangeLines.push({
            variant,
            sortOrder: item.sortOrder,
            quantity: item.quantity,
            unitPricePaisa: variant.sellingPricePaisa,
            discountPaisa: item.discountPaisa,
            lineTotalPaisa,
            fifo,
          });
        }
      }

      // Settlement calculation & strict reconciliation
      const netDifferencePaisa = totalReplacementValuePaisa - totalReturnValuePaisa;
      let settlementType;
      let cashRefundPaisa = 0n;
      let customerCreditPaisa = 0n;
      let appliedCashReceivedPaisa = 0n;
      let changeReturnedPaisa = 0n;
      const plannedSettlementRows = [];
      const plannedCreditAllocations = [];
      let customerSnap = null;

      if (sale.customerId) {
        customerSnap = await computeCustomerSnapshotInTx(tx, sale.customerId);
      }

      if (netDifferencePaisa < 0n) {
        const totalRefundPaisa = -netDifferencePaisa;
        if (cashReceivedPaisa > 0n) {
          throw new AppError(
            'VALIDATION_ERROR',
            'Cash received cannot be provided when a refund/credit is owed to the customer.',
          );
        }

        const mode = parsed.refundSettlementMode;
        if (!sale.customerId && mode !== 'CASH_REFUND') {
          throw new AppError(
            'VALIDATION_ERROR',
            'Walk-in sales without a registered customer can only settle refunds in cash.',
          );
        }

        if (mode === 'CASH_REFUND') {
          settlementType = 'CASH_REFUND';
          cashRefundPaisa = totalRefundPaisa;
          customerCreditPaisa = 0n;
        } else if (mode === 'CUSTOMER_CREDIT') {
          settlementType = 'CUSTOMER_CREDIT';
          customerCreditPaisa = totalRefundPaisa;
          cashRefundPaisa = 0n;
        } else if (mode === 'MIXED') {
          if (requestedCustomerCreditPaisa <= 0n || requestedCustomerCreditPaisa >= totalRefundPaisa) {
            throw new AppError(
              'VALIDATION_ERROR',
              'MIXED return settlement requires customerCreditPkr strictly between 0 and total refund.',
            );
          }
          settlementType = 'MIXED_CREDIT_AND_CASH_REFUND';
          customerCreditPaisa = requestedCustomerCreditPaisa;
          cashRefundPaisa = totalRefundPaisa - customerCreditPaisa;
        } else {
          // AUTO_CREDIT_THEN_CASH: apply up to customer's total invoice due, refund any remainder in cash
          const totalDue = customerSnap.totalInvoiceDuePaisa;
          customerCreditPaisa = totalRefundPaisa <= totalDue ? totalRefundPaisa : totalDue;
          cashRefundPaisa = totalRefundPaisa - customerCreditPaisa;
          if (customerCreditPaisa === 0n) {
            settlementType = 'CASH_REFUND';
          } else if (cashRefundPaisa === 0n) {
            settlementType = 'CUSTOMER_CREDIT';
          } else {
            settlementType = 'MIXED_CREDIT_AND_CASH_REFUND';
          }
        }

        if (customerCreditPaisa > 0n) {
          plannedSettlementRows.push({
            direction: 'ACCOUNT_CREDIT',
            method: 'CUSTOMER_CREDIT',
            settlementAmountPaisa: customerCreditPaisa,
            cashTenderedPaisa: 0n,
            changeReturnedPaisa: 0n,
          });
        }
        if (cashRefundPaisa > 0n) {
          plannedSettlementRows.push({
            direction: 'OUTBOUND_REFUND',
            method: 'CASH',
            settlementAmountPaisa: cashRefundPaisa,
            cashTenderedPaisa: 0n,
            changeReturnedPaisa: 0n,
          });
        }

        if (customerCreditPaisa > 0n) {
          const allocMode = parsed.creditAllocationMode;
          if (allocMode === 'MANUAL') {
            let manualSum = 0n;
            const seenTargets = new Set();
            for (const ca of manualCreditAllocations) {
              if (ca.allocatedPaisa <= 0n) {
                throw new AppError('VALIDATION_ERROR', 'Return credit allocation must be positive.');
              }
              if (seenTargets.has(ca.targetSaleId)) {
                throw new AppError('VALIDATION_ERROR', 'Duplicate target invoice in return credit allocation.');
              }
              seenTargets.add(ca.targetSaleId);
              const targetInv = customerSnap.invoiceSummaries.get(ca.targetSaleId);
              if (!targetInv) {
                throw new AppError(
                  'FORBIDDEN_OWNERSHIP',
                  `Target invoice ${ca.targetSaleId} does not belong to the return customer.`,
                );
              }
              if (ca.allocatedPaisa > targetInv.remainingDuePaisa) {
                throw new AppError(
                  'ALLOCATION_EXCEEDS_DUE',
                  `Return credit (${formatPaisaToPkr(ca.allocatedPaisa)}) exceeds remaining due (${formatPaisaToPkr(targetInv.remainingDuePaisa)}) on ${targetInv.invoiceNo}.`,
                );
              }
              plannedCreditAllocations.push({
                targetSaleId: targetInv.saleId,
                allocatedPaisa: ca.allocatedPaisa,
              });
              manualSum += ca.allocatedPaisa;
            }
            if (manualSum > customerCreditPaisa) {
              throw new AppError(
                'VALIDATION_ERROR',
                'Sum of return credit allocations exceeds customerCreditPaisa.',
              );
            }
          } else if (allocMode === 'SOURCE_ONLY') {
            const sourceInv = customerSnap.invoiceSummaries.get(sale.id);
            const take =
              sourceInv && sourceInv.remainingDuePaisa > 0n
                ? sourceInv.remainingDuePaisa < customerCreditPaisa
                  ? sourceInv.remainingDuePaisa
                  : customerCreditPaisa
                : 0n;
            if (take > 0n) {
              plannedCreditAllocations.push({ targetSaleId: sale.id, allocatedPaisa: take });
            }
          } else if (allocMode === 'SOURCE_THEN_FIFO') {
            let rem = customerCreditPaisa;
            const sourceInv = customerSnap.invoiceSummaries.get(sale.id);
            if (sourceInv && sourceInv.remainingDuePaisa > 0n) {
              const take =
                sourceInv.remainingDuePaisa < rem ? sourceInv.remainingDuePaisa : rem;
              plannedCreditAllocations.push({ targetSaleId: sale.id, allocatedPaisa: take });
              rem -= take;
            }
            for (const inv of customerSnap.invoiceSummaries.values()) {
              if (rem <= 0n) break;
              if (inv.saleId === sale.id || inv.remainingDuePaisa <= 0n) continue;
              const take = inv.remainingDuePaisa < rem ? inv.remainingDuePaisa : rem;
              plannedCreditAllocations.push({ targetSaleId: inv.saleId, allocatedPaisa: take });
              rem -= take;
            }
          }
          // allocMode === 'UNALLOCATED' leaves plannedCreditAllocations empty (available return credit)
        }
      } else if (netDifferencePaisa > 0n) {
        if (cashReceivedPaisa < netDifferencePaisa) {
          throw new AppError(
            'INSUFFICIENT_PAYMENT',
            `Additional payment of ${formatPaisaToPkr(netDifferencePaisa)} is required, but received ${formatPaisaToPkr(cashReceivedPaisa)}.`,
          );
        }
        settlementType = 'CASH_ADDITIONAL_PAYMENT';
        appliedCashReceivedPaisa = cashReceivedPaisa;
        changeReturnedPaisa = cashReceivedPaisa - netDifferencePaisa;
        plannedSettlementRows.push({
          direction: 'INBOUND_PAYMENT',
          method: 'CASH',
          settlementAmountPaisa: netDifferencePaisa,
          cashTenderedPaisa: appliedCashReceivedPaisa,
          changeReturnedPaisa,
        });
      } else if (parsed.type === 'EXCHANGE') {
        if (cashReceivedPaisa > 0n) {
          throw new AppError(
            'VALIDATION_ERROR',
            'Even exchange requires zero cash received.',
          );
        }
        settlementType = 'EVEN_EXCHANGE';
        plannedSettlementRows.push({
          direction: 'NONE',
          method: 'NONE',
          settlementAmountPaisa: 0n,
          cashTenderedPaisa: 0n,
          changeReturnedPaisa: 0n,
        });
      } else {
        if (cashReceivedPaisa > 0n) {
          throw new AppError(
            'VALIDATION_ERROR',
            'Zero-value return requires zero cash received.',
          );
        }
        settlementType = 'NO_CASH_MOVEMENT';
        plannedSettlementRows.push({
          direction: 'NONE',
          method: 'NONE',
          settlementAmountPaisa: 0n,
          cashTenderedPaisa: 0n,
          changeReturnedPaisa: 0n,
        });
      }

      // Persist SalesReturn header
      await tx.salesReturn.create({
        data: {
          id: salesReturnId,
          returnNo,
          clientRequestId: parsed.clientRequestId ?? null,
          requestHash: parsed.clientRequestId ? requestHash : null,
          originalSaleId: sale.id,
          customerId: sale.customerId ?? null,
          type: parsed.type,
          status: 'COMPLETED',
          totalReturnValuePaisa,
          totalReplacementValuePaisa,
          netDifferencePaisa,
          settlementType,
          cashRefundPaisa,
          customerCreditPaisa,
          cashReceivedPaisa: appliedCashReceivedPaisa,
          changeReturnedPaisa,
          knownReturnedCogsPaisa,
          unknownReturnedCostUnits,
          knownReplacementCogsPaisa,
          unknownReplacementCostUnits,
          reason: parsed.reason,
          notes: parsed.notes ?? null,
          actorId: actor.actorId,
          actorName: actor.actorName,
        },
      });

      // Persist return items, cost allocations, restocks (SALEABLE), and quarantine records (DAMAGED/DEFECTIVE)
      for (const line of plannedReturnLines) {
        const retItem = await tx.salesReturnItem.create({
          data: {
            salesReturnId,
            originalSaleItemId: line.saleItem.id,
            variantId: line.saleItem.variantId,
            quantity: line.quantity,
            condition: line.condition,
            refundAmountPaisa: line.refundAmountPaisa,
            knownCostRestoredPaisa: line.knownCostRestoredPaisa,
            unknownCostRestoredUnits: line.unknownCostRestoredUnits,
          },
        });

        let damagedRecord = null;
        if (line.condition !== 'SALEABLE') {
          damagedRecord = await tx.damagedStockRecord.create({
            data: {
              salesReturnItemId: retItem.id,
              variantId: line.saleItem.variantId,
              condition: line.condition,
              quantity: line.quantity,
              knownCostPaisa: line.knownCostRestoredPaisa,
              unknownCostUnits: line.unknownCostRestoredUnits,
              status: 'QUARANTINED',
              notes: parsed.notes ?? null,
              actorId: actor.actorId,
              actorName: actor.actorName,
            },
          });

          await tx.damagedStockTransition.create({
            data: {
              damagedStockRecordId: damagedRecord.id,
              fromStatus: null,
              toStatus: 'QUARANTINED',
              reason: parsed.reason,
              actorId: actor.actorId,
              actorName: actor.actorName,
            },
          });
        }

        for (const { slice, take } of line.sliceTakes) {
          if (line.condition === 'SALEABLE') {
            const restockBatch = await tx.stockBatch.create({
              data: {
                variantId: line.saleItem.variantId,
                sourceType: 'RETURN_RESTOCK',
                sourceRef: returnNo,
                receivedQty: take,
                remainingQty: take,
                costStatus: slice.costStatus,
                costPerUnitPaisa: slice.unitCostPaisa,
                notes: `Restock from ${returnNo} (${sale.invoiceNo})`,
              },
            });

            const restockMovement = await tx.stockMovement.create({
              data: {
                variantId: line.saleItem.variantId,
                batchId: restockBatch.id,
                movementType: 'STOCK_ADJUSTMENT_IN',
                quantityDelta: take,
                costStatus: slice.costStatus,
                unitCostPaisa: slice.unitCostPaisa,
                reason: `Sales return restock (${returnNo}): ${parsed.reason}`,
                referenceType: 'SALES_RETURN',
                referenceId: salesReturnId,
                actorId: actor.actorId,
                actorName: actor.actorName,
              },
            });

            await tx.salesReturnCostAllocation.create({
              data: {
                salesReturnItemId: retItem.id,
                originalCostSliceId: slice.id,
                variantId: line.saleItem.variantId,
                originalBatchId: slice.batchId,
                originalMovementId: slice.movementId,
                quantity: take,
                costStatus: slice.costStatus,
                unitCostPaisa: slice.unitCostPaisa,
                restockBatchId: restockBatch.id,
                restockMovementId: restockMovement.id,
                damagedStockRecordId: null,
              },
            });
          } else {
            await tx.salesReturnCostAllocation.create({
              data: {
                salesReturnItemId: retItem.id,
                originalCostSliceId: slice.id,
                variantId: line.saleItem.variantId,
                originalBatchId: slice.batchId,
                originalMovementId: slice.movementId,
                quantity: take,
                costStatus: slice.costStatus,
                unitCostPaisa: slice.unitCostPaisa,
                restockBatchId: null,
                restockMovementId: null,
                damagedStockRecordId: damagedRecord.id,
              },
            });
          }
        }
      }

      // Persist exchange items & cost slices
      for (const exLine of plannedExchangeLines) {
        const exItem = await tx.salesExchangeItem.create({
          data: {
            salesReturnId,
            variantId: exLine.variant.id,
            sortOrder: exLine.sortOrder,
            skuSnapshot: exLine.variant.sku,
            productNameSnapshot: exLine.variant.design.name,
            sizeSnapshot: exLine.variant.size.name,
            colorSnapshot: exLine.variant.color.name,
            quantity: exLine.quantity,
            unitPricePaisa: exLine.unitPricePaisa,
            discountPaisa: exLine.discountPaisa,
            lineTotalPaisa: exLine.lineTotalPaisa,
            knownCogsPaisa: exLine.fifo.knownCostTotalPaisa,
            unknownCostUnits: exLine.fifo.unknownCostUnits,
          },
        });

        for (const slice of exLine.fifo.consumedSlices) {
          await tx.salesExchangeItemCostSlice.create({
            data: {
              exchangeItemId: exItem.id,
              variantId: exLine.variant.id,
              batchId: slice.batchId,
              movementId: slice.movementId,
              quantity: slice.quantity,
              costStatus: slice.costStatus,
              unitCostPaisa: slice.unitCostPaisa !== null ? BigInt(slice.unitCostPaisa) : null,
            },
          });
        }
      }

      // Persist reconciling SalesReturnSettlement row(s) atomically in the same transaction
      for (const sRow of plannedSettlementRows) {
        await tx.salesReturnSettlement.create({
          data: {
            salesReturnId,
            direction: sRow.direction,
            method: sRow.method,
            settlementAmountPaisa: sRow.settlementAmountPaisa,
            cashTenderedPaisa: sRow.cashTenderedPaisa,
            changeReturnedPaisa: sRow.changeReturnedPaisa,
            actorId: actor.actorId,
            actorName: actor.actorName,
          },
        });

        if (sRow.method === 'CASH' && sRow.settlementAmountPaisa > 0n) {
          if (sRow.direction === 'REFUND_TO_CUSTOMER') {
            await recordAutoCashMovementIfOpenInTx(tx, {
              direction: 'OUT',
              category: 'SALES_RETURN_CASH_REFUND',
              amountPaisa: sRow.settlementAmountPaisa,
              reason: `Sales return cash refund ${returnNo}`,
              referenceType: 'SalesReturn',
              referenceId: salesReturnId,
              actor,
            });
          } else if (sRow.direction === 'COLLECT_FROM_CUSTOMER') {
            await recordAutoCashMovementIfOpenInTx(tx, {
              direction: 'IN',
              category: 'SALES_EXCHANGE_CASH_IN',
              amountPaisa: sRow.settlementAmountPaisa,
              reason: `Sales exchange cash received ${returnNo}`,
              referenceType: 'SalesReturn',
              referenceId: salesReturnId,
              actor,
            });
          }
        }
      }

      if (sale.customerId && customerCreditPaisa > 0n) {
        for (const ca of plannedCreditAllocations) {
          await tx.customerReturnCreditAllocation.create({
            data: {
              salesReturnId,
              sourceSaleId: sale.id,
              targetSaleId: ca.targetSaleId,
              customerId: sale.customerId,
              allocatedPaisa: ca.allocatedPaisa,
            },
          });
        }

        await appendCustomerLedgerEntryInTx(tx, {
          customerId: sale.customerId,
          entryType: 'RETURN_CREDIT',
          referenceType: 'SALES_RETURN',
          referenceId: salesReturnId,
          creditPaisa: customerCreditPaisa,
          description: `Return credit ${returnNo} (${sale.invoiceNo})`,
          actor,
        });

        await assertCustomerReconciliationInTx(tx, sale.customerId);
      }

      await recordAudit(tx, {
        actorId: actor.actorId,
        actorName: actor.actorName,
        action: parsed.type === 'EXCHANGE' ? 'SALES_EXCHANGE_CREATED' : 'SALES_RETURN_CREATED',
        entityType: 'SalesReturn',
        entityId: salesReturnId,
        summary: `${parsed.type} ${returnNo} for ${sale.invoiceNo}: return=${formatPaisaToPkr(totalReturnValuePaisa)}, replacement=${formatPaisaToPkr(totalReplacementValuePaisa)}, settlement=${settlementType}`,
        after: {
          returnNo,
          originalSaleId: sale.id,
          customerId: sale.customerId ?? null,
          originalInvoiceNo: sale.invoiceNo,
          type: parsed.type,
          settlementType,
          cashRefundPaisa: cashRefundPaisa.toString(),
          customerCreditPaisa: customerCreditPaisa.toString(),
          totalReturnValuePaisa: totalReturnValuePaisa.toString(),
          totalReplacementValuePaisa: totalReplacementValuePaisa.toString(),
          netDifferencePaisa: netDifferencePaisa.toString(),
          reason: parsed.reason,
        },
      });

      const full = await tx.salesReturn.findUniqueOrThrow({
        where: { id: salesReturnId },
        include: INCLUDE_FULL_RETURN,
      });
      return { record: full, idempotentReplay: false };
    }));

    return {
      salesReturn: serializeSalesReturn(created.record),
      idempotentReplay: created.idempotentReplay,
    };
  } catch (err) {
    if (parsed.clientRequestId && isIdempotencyUniqueError(err)) {
      const existing = await prisma.salesReturn.findUnique({
        where: { clientRequestId: parsed.clientRequestId },
        include: INCLUDE_FULL_RETURN,
      });
      if (existing) {
        if (existing.requestHash !== requestHash) {
          throw new AppError(
            'IDEMPOTENCY_KEY_REUSE',
            'This clientRequestId was already used with different return details.',
          );
        }
        return {
          salesReturn: serializeSalesReturn(existing),
          idempotentReplay: true,
        };
      }
    }
    throw err;
  }
}

const listSalesReturnsSchema = z.object({
  limit: z.number().int().min(1).max(100).optional().default(25),
  cursor: z
    .object({
      processedAt: z.string().datetime(),
      id: z.string().min(1),
    })
    .nullable()
    .optional(),
  search: z.string().trim().max(120).optional(),
  type: z.enum(['RETURN', 'EXCHANGE']).optional(),
  originalSaleId: z.string().trim().min(1).optional(),
});

async function listSalesReturns(prisma, input = {}) {
  const parsed = listSalesReturnsSchema.parse(input);
  const limit = parsed.limit;

  const where = {
    ...(parsed.type ? { type: parsed.type } : {}),
    ...(parsed.originalSaleId ? { originalSaleId: parsed.originalSaleId } : {}),
    ...(parsed.search
      ? {
          OR: [
            { returnNo: { contains: parsed.search } },
            { reason: { contains: parsed.search } },
            { originalSale: { invoiceNo: { contains: parsed.search } } },
          ],
        }
      : {}),
    ...(parsed.cursor
      ? {
          OR: [
            { processedAt: { lt: new Date(parsed.cursor.processedAt) } },
            {
              processedAt: new Date(parsed.cursor.processedAt),
              id: { lt: parsed.cursor.id },
            },
          ],
        }
      : {}),
  };

  const rows = await prisma.salesReturn.findMany({
    where,
    include: INCLUDE_FULL_RETURN,
    orderBy: [{ processedAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
  });

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const items = pageRows.map(serializeSalesReturn);
  const last = items[items.length - 1];

  return {
    items,
    nextCursor: hasMore && last ? { processedAt: last.processedAt, id: last.id } : null,
  };
}

const getSalesReturnSchema = z.object({
  id: z.string().trim().min(1),
});

async function getSalesReturn(prisma, input) {
  const parsed = getSalesReturnSchema.parse(input);
  const row = await prisma.salesReturn.findUnique({
    where: { id: parsed.id },
    include: INCLUDE_FULL_RETURN,
  });
  if (!row) {
    throw new AppError('NOT_FOUND', 'Sales return record was not found.');
  }
  return serializeSalesReturn(row);
}

const listDamagedStockSchema = z.object({
  limit: z.number().int().min(1).max(100).optional().default(25),
  cursor: z
    .object({
      createdAt: z.string().datetime(),
      id: z.string().min(1),
    })
    .nullable()
    .optional(),
  status: z.enum(['QUARANTINED', 'WRITTEN_OFF', 'RETURNED_TO_SUPPLIER']).optional(),
  condition: z.enum(['DAMAGED', 'DEFECTIVE']).optional(),
  search: z.string().trim().max(120).optional(),
});

async function listDamagedStock(prisma, input = {}) {
  const parsed = listDamagedStockSchema.parse(input);
  const limit = parsed.limit;

  const where = {
    ...(parsed.status ? { status: parsed.status } : {}),
    ...(parsed.condition ? { condition: parsed.condition } : {}),
    ...(parsed.search
      ? {
          OR: [
            { variant: { sku: { contains: parsed.search } } },
            { variant: { design: { name: { contains: parsed.search } } } },
            { salesReturnItem: { salesReturn: { returnNo: { contains: parsed.search } } } },
          ],
        }
      : {}),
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

  const rows = await prisma.damagedStockRecord.findMany({
    where,
    include: {
      variant: {
        include: {
          design: true,
          size: true,
          color: true,
        },
      },
      salesReturnItem: {
        include: {
          salesReturn: {
            select: { id: true, returnNo: true },
          },
        },
      },
      transitions: {
        orderBy: [{ transitionedAt: 'asc' }, { id: 'asc' }],
      },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
  });

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const items = pageRows.map(serializeDamagedRecord);
  const last = items[items.length - 1];

  return {
    items,
    nextCursor: hasMore && last ? { createdAt: last.createdAt, id: last.id } : null,
  };
}

const transitionDamagedStockSchema = z.object({
  damagedStockRecordId: z.string().trim().min(1),
  toStatus: z.enum(['WRITTEN_OFF', 'RETURNED_TO_SUPPLIER']),
  reason: z.string().trim().min(1).max(300),
});

/**
 * Transitions a QUARANTINED damaged/defective stock record to WRITTEN_OFF or RETURNED_TO_SUPPLIER.
 * Creates an immutable DamagedStockTransition and AuditLog in the same transaction.
 */
async function transitionDamagedStock(prisma, input, actorInput) {
  const actor = requireActor(actorInput);
  const parsed = transitionDamagedStockSchema.parse(input);

  const updated = await runStockTxWithRetry(() =>
    prisma.$transaction(async (tx) => {
    const existing = await tx.damagedStockRecord.findUnique({
      where: { id: parsed.damagedStockRecordId },
    });
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Damaged stock record was not found.');
    }
    if (existing.status !== 'QUARANTINED') {
      throw new AppError(
        'INVALID_STATE_TRANSITION',
        `Damaged stock record is already ${existing.status} and cannot transition to ${parsed.toStatus}.`,
      );
    }

    await tx.damagedStockRecord.update({
      where: { id: existing.id },
      data: { status: parsed.toStatus },
    });

    await tx.damagedStockTransition.create({
      data: {
        damagedStockRecordId: existing.id,
        fromStatus: existing.status,
        toStatus: parsed.toStatus,
        reason: parsed.reason,
        actorId: actor.actorId,
        actorName: actor.actorName,
      },
    });

    await recordAudit(tx, {
      actorId: actor.actorId,
      actorName: actor.actorName,
      action: 'DAMAGED_STOCK_TRANSITIONED',
      entityType: 'DamagedStockRecord',
      entityId: existing.id,
      summary: `Damaged stock ${existing.id} transitioned from ${existing.status} to ${parsed.toStatus}: ${parsed.reason}`,
      before: { status: existing.status },
      after: { status: parsed.toStatus, reason: parsed.reason },
    });

    return tx.damagedStockRecord.findUniqueOrThrow({
      where: { id: existing.id },
      include: {
        variant: {
          include: {
            design: true,
            size: true,
            color: true,
          },
        },
        salesReturnItem: {
          include: {
            salesReturn: {
              select: { id: true, returnNo: true },
            },
          },
        },
        transitions: {
          orderBy: [{ transitionedAt: 'asc' }, { id: 'asc' }],
        },
      },
    });
  }));

  return serializeDamagedRecord(updated);
}

module.exports = {
  getSaleReturnContext,
  createSalesReturn,
  listSalesReturns,
  getSalesReturn,
  listDamagedStock,
  transitionDamagedStock,
};
