const { z } = require('zod');
const { AppError } = require('../utils/errors.cjs');
const { parsePkrToPaisa, formatPaisaToPkr } = require('../utils/currency.cjs');
const { recordAudit } = require('./audit.service.cjs');
const { recordAutoCashMovementIfOpenInTx } = require('./cash.service.cjs');
const { requireActor, runStockTxWithRetry } = require('./inventory.service.cjs');
const {
  allocateSequenceNumber,
  sha256Canonical,
  computeSupplierSnapshotInTx,
  appendSupplierLedgerEntryInTx,
  assertSupplierReconciledInTx,
} = require('./supplier-payables.service.cjs');

const CASH_REFUND_METHODS = ['CASH', 'BANK_TRANSFER', 'CHEQUE'];

function isIdempotencyUniqueError(err) {
  if (!err || typeof err !== 'object' || err.code !== 'P2002') {
    return false;
  }
  const fields = err.meta?.driverAdapterError?.cause?.constraint?.fields;
  if (Array.isArray(fields)) {
    return fields.length === 1 && fields[0] === 'clientRequestId';
  }
  const msg = String(err.meta?.driverAdapterError?.cause?.originalMessage ?? err.message ?? '');
  return msg.includes('clientRequestId') || msg.includes('PurchaseReturn_clientRequestId_key');
}

const PURCHASE_RETURN_INCLUDE = {
  supplier: { select: { id: true, supplierCode: true, name: true } },
  originalPurchaseInvoice: { select: { id: true, invoiceNo: true, supplierInvoiceNo: true } },
  items: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: {
      variant: {
        include: {
          design: { select: { name: true, designCode: true } },
          size: { select: { name: true, code: true } },
          color: { select: { name: true, code: true } },
        },
      },
      batchMovements: {
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      },
    },
  },
  settlements: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  },
  creditAllocations: {
    orderBy: [{ allocatedAt: 'asc' }, { id: 'asc' }],
    include: {
      targetPurchaseInvoice: { select: { id: true, invoiceNo: true } },
      reversals: true,
    },
  },
  advanceRefunds: {
    orderBy: [{ refundedAt: 'asc' }, { id: 'asc' }],
  },
};

function serializePurchaseReturn(row) {
  let netAllocatedPaisa = 0n;
  const creditAllocations = (row.creditAllocations ?? []).map((a) => {
    const revSum = (a.reversals ?? []).reduce((acc, r) => acc + r.reversedPaisa, 0n);
    const remaining = a.allocatedPaisa - revSum;
    netAllocatedPaisa += remaining;
    return {
      id: a.id,
      targetPurchaseInvoiceId: a.targetPurchaseInvoiceId,
      targetInvoiceNo: a.targetPurchaseInvoice?.invoiceNo ?? a.targetPurchaseInvoiceId,
      allocatedPaisa: a.allocatedPaisa.toString(),
      allocatedDisplay: formatPaisaToPkr(a.allocatedPaisa),
      reversedPaisa: revSum.toString(),
      remainingAllocatedPaisa: remaining.toString(),
      allocatedAt: a.allocatedAt.toISOString(),
    };
  });

  const refundedCreditPaisa = (row.advanceRefunds ?? []).reduce((acc, r) => acc + r.amountPaisa, 0n);
  const availableCreditPaisa = row.supplierCreditPaisa - netAllocatedPaisa - refundedCreditPaisa;

  return {
    id: row.id,
    returnNo: row.returnNo,
    originalPurchaseInvoiceId: row.originalPurchaseInvoiceId,
    originalInvoiceNo: row.originalPurchaseInvoice?.invoiceNo ?? row.originalPurchaseInvoiceId,
    supplierId: row.supplierId,
    supplierCode: row.supplier?.supplierCode ?? null,
    supplierName: row.supplier?.name ?? null,
    status: row.status,
    totalReturnValuePaisa: row.totalReturnValuePaisa.toString(),
    totalReturnValueDisplay: formatPaisaToPkr(row.totalReturnValuePaisa),
    supplierCreditPaisa: row.supplierCreditPaisa.toString(),
    supplierCreditDisplay: formatPaisaToPkr(row.supplierCreditPaisa),
    cashRefundPaisa: row.cashRefundPaisa.toString(),
    cashRefundDisplay: formatPaisaToPkr(row.cashRefundPaisa),
    availableCreditPaisa: availableCreditPaisa.toString(),
    availableCreditDisplay: formatPaisaToPkr(availableCreditPaisa),
    reason: row.reason,
    notes: row.notes ?? null,
    returnedAt: row.returnedAt.toISOString(),
    actorId: row.actorId,
    actorName: row.actorName,
    items: (row.items ?? []).map((it) => ({
      id: it.id,
      originalPurchaseItemId: it.originalPurchaseItemId,
      variantId: it.variantId,
      sku: it.variant?.sku ?? null,
      designName: it.variant?.design?.name ?? null,
      sizeName: it.variant?.size?.name ?? null,
      colorName: it.variant?.color?.name ?? null,
      quantity: it.quantity,
      unitCostPaisa: it.unitCostPaisa.toString(),
      unitCostDisplay: formatPaisaToPkr(it.unitCostPaisa),
      lineReturnValuePaisa: it.lineReturnValuePaisa.toString(),
      lineReturnValueDisplay: formatPaisaToPkr(it.lineReturnValuePaisa),
      batchMovements: (it.batchMovements ?? []).map((bm) => ({
        id: bm.id,
        stockBatchId: bm.stockBatchId,
        stockMovementId: bm.stockMovementId,
        quantity: bm.quantity,
        unitCostPaisa: bm.unitCostPaisa.toString(),
        totalCostPaisa: bm.totalCostPaisa.toString(),
      })),
    })),
    settlements: (row.settlements ?? []).map((s) => ({
      id: s.id,
      direction: s.direction,
      method: s.method,
      amountPaisa: s.amountPaisa.toString(),
      amountDisplay: formatPaisaToPkr(s.amountPaisa),
      referenceNo: s.referenceNo ?? null,
      settledAt: s.settledAt.toISOString(),
    })),
    creditAllocations,
    createdAt: row.createdAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// 1. Get Purchase Return Context
// ---------------------------------------------------------------------------

const getContextSchema = z.object({
  purchaseInvoiceId: z.string().trim().min(1),
});

async function getPurchaseReturnContext(prisma, input) {
  const parsed = getContextSchema.parse(input);
  const invoice = await prisma.purchaseInvoice.findUnique({
    where: { id: parsed.purchaseInvoiceId },
    include: {
      supplier: { select: { id: true, supplierCode: true, name: true, isActive: true } },
      items: {
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        include: {
          variant: {
            include: {
              design: { select: { name: true, designCode: true } },
              size: { select: { name: true, code: true } },
              color: { select: { name: true, code: true } },
            },
          },
          batchAllocations: {
            orderBy: [{ id: 'asc' }],
            include: {
              stockBatch: true,
              returnBatchMovements: true,
            },
          },
          returnItems: true,
        },
      },
    },
  });

  if (!invoice) {
    throw new AppError('NOT_FOUND', 'Purchase invoice was not found.');
  }
  if (invoice.status !== 'CONFIRMED') {
    throw new AppError('INVOICE_NOT_CONFIRMED', 'Only CONFIRMED purchase invoices can be returned.');
  }

  const snap = await computeSupplierSnapshotInTx(prisma, invoice.supplierId);
  const invSummary = snap.invoiceSummaries.get(invoice.id);

  const items = invoice.items.map((item) => {
    const alreadyReturnedQty = item.returnItems.reduce((acc, r) => acc + r.quantity, 0);
    const batches = item.batchAllocations.map((ba) => {
      const batchReturnedQty = ba.returnBatchMovements.reduce((acc, bm) => acc + bm.quantity, 0);
      const maxByAlloc = Math.max(0, ba.allocatedQuantity - batchReturnedQty);
      const eligibleQty = Math.min(ba.stockBatch.remainingQty, maxByAlloc);
      return {
        stockBatchId: ba.stockBatchId,
        allocatedQuantity: ba.allocatedQuantity,
        batchRemainingQty: ba.stockBatch.remainingQty,
        batchReturnedQty,
        eligibleReturnableQty: eligibleQty,
        unitCostPaisa: (ba.stockBatch.costPerUnitPaisa ?? 0n).toString(),
        unitCostDisplay: formatPaisaToPkr(ba.stockBatch.costPerUnitPaisa ?? 0n),
      };
    });
    const batchEligibleSum = batches.reduce((acc, b) => acc + b.eligibleReturnableQty, 0);
    const eligibleReturnableQty = Math.min(Math.max(0, item.quantity - alreadyReturnedQty), batchEligibleSum);

    return {
      purchaseInvoiceItemId: item.id,
      variantId: item.variantId,
      sku: item.variant.sku,
      designName: item.variant.design.name,
      sizeName: item.variant.size.name,
      colorName: item.variant.color.name,
      purchasedQuantity: item.quantity,
      alreadyReturnedQty,
      eligibleReturnableQty,
      unitCostPaisa: item.unitCostPaisa.toString(),
      unitCostDisplay: formatPaisaToPkr(item.unitCostPaisa),
      batches,
    };
  });

  return {
    purchaseInvoiceId: invoice.id,
    invoiceNo: invoice.invoiceNo ?? invoice.id,
    supplierId: invoice.supplierId,
    supplierCode: invoice.supplier.supplierCode ?? null,
    supplierName: invoice.supplier.name,
    supplierIsActive: invoice.supplier.isActive,
    grandTotalPaisa: invoice.grandTotalPaisa.toString(),
    grandTotalDisplay: formatPaisaToPkr(invoice.grandTotalPaisa),
    remainingDuePaisa: (invSummary?.remainingDuePaisa ?? 0n).toString(),
    remainingDueDisplay: formatPaisaToPkr(invSummary?.remainingDuePaisa ?? 0n),
    items,
  };
}

// ---------------------------------------------------------------------------
// 2. Create Purchase Return (Supplier Credit, Cash Refund, or Mixed)
// ---------------------------------------------------------------------------

const createPurchaseReturnSchema = z.object({
  clientRequestId: z.string().trim().min(1).max(120).optional(),
  originalPurchaseInvoiceId: z.string().trim().min(1),
  reason: z.string().trim().min(1, 'Return reason is required').max(250),
  notes: z.string().trim().max(300).nullable().optional(),
  items: z
    .array(
      z.object({
        originalPurchaseItemId: z.string().trim().min(1),
        quantity: z.number().int().min(1),
        batchId: z.string().trim().min(1).optional(),
      }),
    )
    .min(1, 'At least one return item is required'),
  cashRefundPkr: z.string().trim().max(40).optional(),
  cashRefundMethod: z.enum(CASH_REFUND_METHODS).optional().default('CASH'),
  cashRefundReferenceNo: z.string().trim().max(120).nullable().optional(),
  autoAllocateToOriginalInvoice: z.boolean().optional().default(true),
  creditAllocations: z
    .array(
      z.object({
        targetPurchaseInvoiceId: z.string().trim().min(1),
        amountPkr: z.string().trim().min(1).max(40),
      }),
    )
    .optional(),
});

async function createPurchaseReturn(prisma, input, actor, options = {}) {
  const validActor = requireActor(actor);
  const parsed = createPurchaseReturnSchema.parse(input);
  const requestedCashRefundPaisa = parsed.cashRefundPkr ? parsePkrToPaisa(parsed.cashRefundPkr) : 0n;
  if (requestedCashRefundPaisa < 0n) {
    throw new AppError('VALIDATION_ERROR', 'Cash refund amount cannot be negative.');
  }

  const explicitCreditAllocs = (parsed.creditAllocations ?? []).map((a) => {
    const amt = parsePkrToPaisa(a.amountPkr);
    if (amt <= 0n) {
      throw new AppError('VALIDATION_ERROR', 'Credit allocation amount must be positive.');
    }
    return {
      targetPurchaseInvoiceId: a.targetPurchaseInvoiceId,
      allocatedPaisa: amt,
    };
  });

  const requestHash = parsed.clientRequestId
    ? sha256Canonical({
        originalPurchaseInvoiceId: parsed.originalPurchaseInvoiceId,
        reason: parsed.reason,
        notes: parsed.notes ?? null,
        items: parsed.items,
        cashRefundPaisa: requestedCashRefundPaisa.toString(),
        cashRefundMethod: parsed.cashRefundMethod,
        autoAllocateToOriginalInvoice: parsed.autoAllocateToOriginalInvoice,
        creditAllocations: explicitCreditAllocs.map((a) => ({
          targetPurchaseInvoiceId: a.targetPurchaseInvoiceId,
          allocatedPaisa: a.allocatedPaisa.toString(),
        })),
      })
    : null;

  return runStockTxWithRetry(async () => {
    try {
      return await prisma.$transaction(async (tx) => {
        if (parsed.clientRequestId) {
          const existing = await tx.purchaseReturn.findUnique({
            where: { clientRequestId: parsed.clientRequestId },
            include: PURCHASE_RETURN_INCLUDE,
          });
          if (existing) {
            if (existing.requestHash !== requestHash) {
              throw new AppError(
                'IDEMPOTENCY_KEY_REUSE',
                'This clientRequestId was already used with a different purchase return payload.',
              );
            }
            return { purchaseReturn: serializePurchaseReturn(existing), idempotentReplay: true };
          }
        }

        const invoice = await tx.purchaseInvoice.findUnique({
          where: { id: parsed.originalPurchaseInvoiceId },
          include: {
            supplier: true,
            items: {
              include: {
                batchAllocations: {
                  orderBy: [{ id: 'asc' }],
                  include: {
                    stockBatch: true,
                    returnBatchMovements: true,
                  },
                },
                returnItems: true,
              },
            },
          },
        });

        if (!invoice) {
          throw new AppError('NOT_FOUND', 'Original purchase invoice was not found.');
        }
        if (invoice.status !== 'CONFIRMED') {
          throw new AppError(
            'INVOICE_NOT_CONFIRMED',
            'Purchase returns can only be created against CONFIRMED purchase invoices.',
          );
        }
        if (!invoice.supplier.isActive) {
          throw new AppError(
            'SUPPLIER_ARCHIVED',
            'Cannot create a purchase return for an archived supplier.',
          );
        }

        const invoiceItemMap = new Map(invoice.items.map((it) => [it.id, it]));
        const seenItems = new Set();
        const plannedItems = [];
        let totalReturnValuePaisa = 0n;

        for (const reqItem of parsed.items) {
          if (seenItems.has(reqItem.originalPurchaseItemId)) {
            throw new AppError('VALIDATION_ERROR', 'Duplicate originalPurchaseItemId in return request.');
          }
          seenItems.add(reqItem.originalPurchaseItemId);

          const origItem = invoiceItemMap.get(reqItem.originalPurchaseItemId);
          if (!origItem) {
            throw new AppError(
              'INVALID_RETURN_ITEM',
              'Requested purchase item does not belong to the original purchase invoice.',
            );
          }

          const alreadyReturnedQty = origItem.returnItems.reduce((acc, r) => acc + r.quantity, 0);
          const maxReturnableByItem = origItem.quantity - alreadyReturnedQty;
          if (reqItem.quantity > maxReturnableByItem) {
            throw new AppError(
              'RETURN_QTY_EXCEEDED',
              'Requested return quantity exceeds remaining returnable quantity on purchase item.',
            );
          }

          // Filter eligible batches strictly from this exact originalPurchaseItem's batchAllocations
          let candidateBatches = origItem.batchAllocations;
          if (reqItem.batchId) {
            candidateBatches = origItem.batchAllocations.filter(
              (ba) => ba.stockBatchId === reqItem.batchId,
            );
            if (candidateBatches.length === 0) {
              throw new AppError(
                'INVALID_RETURN_BATCH',
                'Specified stock batch does not belong to this original purchase invoice item.',
              );
            }
          }

          let remainingToPick = reqItem.quantity;
          const batchPicks = [];
          let lineReturnValuePaisa = 0n;

          for (const ba of candidateBatches) {
            if (remainingToPick <= 0) break;
            const batchReturnedQty = ba.returnBatchMovements.reduce((acc, bm) => acc + bm.quantity, 0);
            const maxByAlloc = Math.max(0, ba.allocatedQuantity - batchReturnedQty);
            const eligibleInBatch = Math.min(ba.stockBatch.remainingQty, maxByAlloc);
            if (eligibleInBatch <= 0) continue;

            const take = Math.min(remainingToPick, eligibleInBatch);
            const unitCostPaisa = ba.stockBatch.costPerUnitPaisa ?? origItem.unitCostPaisa;
            const totalCostPaisa = BigInt(take) * unitCostPaisa;

            batchPicks.push({
              stockBatchId: ba.stockBatchId,
              costStatus: ba.stockBatch.costStatus,
              quantity: take,
              unitCostPaisa,
              totalCostPaisa,
            });
            lineReturnValuePaisa += totalCostPaisa;
            remainingToPick -= take;
          }

          if (remainingToPick > 0) {
            throw new AppError(
              'INSUFFICIENT_RETURNABLE_STOCK',
              'Insufficient eligible stock remaining in the original purchase invoice batch(es).',
            );
          }

          const avgUnitCostPaisa = lineReturnValuePaisa / BigInt(reqItem.quantity);
          plannedItems.push({
            originalPurchaseItemId: origItem.id,
            variantId: origItem.variantId,
            quantity: reqItem.quantity,
            unitCostPaisa: avgUnitCostPaisa,
            lineReturnValuePaisa,
            batchPicks,
          });
          totalReturnValuePaisa += lineReturnValuePaisa;
        }

        if (totalReturnValuePaisa <= 0n) {
          throw new AppError('VALIDATION_ERROR', 'Total purchase return value must be greater than zero.');
        }
        if (requestedCashRefundPaisa > totalReturnValuePaisa) {
          throw new AppError(
            'INVALID_SETTLEMENT',
            'Cash refund amount cannot exceed total purchase return value.',
          );
        }

        const cashRefundPaisa = requestedCashRefundPaisa;
        const supplierCreditPaisa = totalReturnValuePaisa - cashRefundPaisa;
        const returnNo = await allocateSequenceNumber(tx, 'PURCHASE_RETURN', 'PRET');
        const returnedAt = new Date();

        const createdReturn = await tx.purchaseReturn.create({
          data: {
            returnNo,
            clientRequestId: parsed.clientRequestId ?? null,
            requestHash,
            originalPurchaseInvoiceId: invoice.id,
            supplierId: invoice.supplierId,
            status: 'COMPLETED',
            totalReturnValuePaisa,
            supplierCreditPaisa,
            cashRefundPaisa,
            reason: parsed.reason,
            notes: parsed.notes?.trim() || null,
            returnedAt,
            actorId: validActor.actorId,
            actorName: validActor.actorName,
          },
        });

        for (const item of plannedItems) {
          const createdItem = await tx.purchaseReturnItem.create({
            data: {
              purchaseReturnId: createdReturn.id,
              originalPurchaseInvoiceId: invoice.id,
              originalPurchaseItemId: item.originalPurchaseItemId,
              variantId: item.variantId,
              quantity: item.quantity,
              unitCostPaisa: item.unitCostPaisa,
              lineReturnValuePaisa: item.lineReturnValuePaisa,
            },
          });

          for (const bp of item.batchPicks) {
            const updatedBatch = await tx.stockBatch.updateMany({
              where: {
                id: bp.stockBatchId,
                variantId: item.variantId,
                remainingQty: { gte: bp.quantity },
              },
              data: { remainingQty: { decrement: bp.quantity } },
            });
            if (updatedBatch.count !== 1) {
              throw new AppError(
                'INSUFFICIENT_RETURNABLE_STOCK',
                'Stock batch quantity changed concurrently during purchase return.',
              );
            }

            const movement = await tx.stockMovement.create({
              data: {
                variantId: item.variantId,
                batchId: bp.stockBatchId,
                movementType: 'STOCK_ADJUSTMENT_OUT',
                quantityDelta: -bp.quantity,
                costStatus: bp.costStatus,
                unitCostPaisa: bp.unitCostPaisa,
                reason: `Purchase return ${returnNo}: ${parsed.reason}`,
                referenceType: 'PURCHASE_RETURN',
                referenceId: createdReturn.id,
                actorId: validActor.actorId,
                actorName: validActor.actorName,
              },
            });

            await tx.purchaseReturnBatchMovement.create({
              data: {
                purchaseReturnItemId: createdItem.id,
                originalPurchaseItemId: item.originalPurchaseItemId,
                stockBatchId: bp.stockBatchId,
                variantId: item.variantId,
                stockMovementId: movement.id,
                quantity: bp.quantity,
                unitCostPaisa: bp.unitCostPaisa,
                totalCostPaisa: bp.totalCostPaisa,
              },
            });
          }
        }

        // Settlement records (reconciled against header by BEFORE INSERT trigger)
        if (supplierCreditPaisa > 0n) {
          await tx.purchaseReturnSettlement.create({
            data: {
              purchaseReturnId: createdReturn.id,
              direction: 'SUPPLIER_CREDIT',
              method: 'SUPPLIER_ACCOUNT',
              amountPaisa: supplierCreditPaisa,
              settledAt: returnedAt,
              actorId: validActor.actorId,
              actorName: validActor.actorName,
            },
          });

          // CRITICAL: Only supplierCreditPaisa posts to SupplierLedgerEntry (Debit).
          // Immediate cashRefundPaisa does NOT post to the supplier payable ledger.
          await appendSupplierLedgerEntryInTx(tx, {
            supplierId: invoice.supplierId,
            entryType: 'PURCHASE_RETURN_CREDIT',
            referenceType: 'PurchaseReturn',
            referenceId: createdReturn.id,
            debitPaisa: supplierCreditPaisa,
            creditPaisa: 0n,
            description: `Purchase return credit ${returnNo} against ${invoice.invoiceNo ?? invoice.id}: ${parsed.reason}`,
            occurredAt: returnedAt,
            actor: validActor,
          });
        }

        if (cashRefundPaisa > 0n) {
          await tx.purchaseReturnSettlement.create({
            data: {
              purchaseReturnId: createdReturn.id,
              direction: 'CASH_REFUND_RECEIVED',
              method: parsed.cashRefundMethod,
              amountPaisa: cashRefundPaisa,
              referenceNo: parsed.cashRefundReferenceNo?.trim() || null,
              settledAt: returnedAt,
              actorId: validActor.actorId,
              actorName: validActor.actorName,
            },
          });

          if (parsed.cashRefundMethod === 'CASH') {
            await recordAutoCashMovementIfOpenInTx(tx, {
              direction: 'IN',
              category: 'PURCHASE_RETURN_CASH_REFUND',
              amountPaisa: cashRefundPaisa,
              reason: `Purchase return cash refund ${returnNo}`,
              referenceType: 'PurchaseReturn',
              referenceId: createdReturn.id,
              occurredAt: returnedAt,
              actor: validActor,
            });
          }
        }

        // Optional credit allocations (zero additional ledger postings — reclassification only)
        if (supplierCreditPaisa > 0n) {
          const snapBeforeAlloc = await computeSupplierSnapshotInTx(tx, invoice.supplierId);
          if (explicitCreditAllocs.length > 0) {
            let allocSum = 0n;
            const seenTargets = new Set();
            for (const ca of explicitCreditAllocs) {
              if (seenTargets.has(ca.targetPurchaseInvoiceId)) {
                throw new AppError('VALIDATION_ERROR', 'Duplicate targetPurchaseInvoiceId in creditAllocations.');
              }
              seenTargets.add(ca.targetPurchaseInvoiceId);
              const invSummary = snapBeforeAlloc.invoiceSummaries.get(ca.targetPurchaseInvoiceId);
              if (!invSummary) {
                throw new AppError(
                  'INVALID_INVOICE_ALLOCATION',
                  'Target invoice for return credit does not belong to this supplier.',
                );
              }
              if (ca.allocatedPaisa > invSummary.remainingDuePaisa) {
                throw new AppError(
                  'OVER_ALLOCATION',
                  `Return credit allocation exceeds remaining due on invoice ${invSummary.invoiceNo}.`,
                );
              }
              allocSum += ca.allocatedPaisa;
            }
            if (allocSum > supplierCreditPaisa) {
              throw new AppError(
                'INSUFFICIENT_RETURN_CREDIT',
                'Total return-credit allocations exceed supplierCreditPaisa.',
              );
            }
            for (const ca of explicitCreditAllocs) {
              await tx.supplierReturnCreditAllocation.create({
                data: {
                  purchaseReturnId: createdReturn.id,
                  sourcePurchaseInvoiceId: invoice.id,
                  targetPurchaseInvoiceId: ca.targetPurchaseInvoiceId,
                  supplierId: invoice.supplierId,
                  allocatedPaisa: ca.allocatedPaisa,
                  allocatedAt: returnedAt,
                  actorId: validActor.actorId,
                  actorName: validActor.actorName,
                },
              });
            }
          } else if (parsed.autoAllocateToOriginalInvoice) {
            const origInvSummary = snapBeforeAlloc.invoiceSummaries.get(invoice.id);
            const origDue = origInvSummary?.remainingDuePaisa ?? 0n;
            const autoAlloc = supplierCreditPaisa < origDue ? supplierCreditPaisa : origDue;
            if (autoAlloc > 0n) {
              await tx.supplierReturnCreditAllocation.create({
                data: {
                  purchaseReturnId: createdReturn.id,
                  sourcePurchaseInvoiceId: invoice.id,
                  targetPurchaseInvoiceId: invoice.id,
                  supplierId: invoice.supplierId,
                  allocatedPaisa: autoAlloc,
                  allocatedAt: returnedAt,
                  actorId: validActor.actorId,
                  actorName: validActor.actorName,
                },
              });
            }
          }
        }

        if (typeof options._testHookAfterWrite === 'function') {
          await options._testHookAfterWrite(tx);
        }

        await assertSupplierReconciledInTx(tx, invoice.supplierId);

        const full = await tx.purchaseReturn.findUniqueOrThrow({
          where: { id: createdReturn.id },
          include: PURCHASE_RETURN_INCLUDE,
        });

        await recordAudit(tx, {
          actorId: validActor.actorId,
          actorName: validActor.actorName,
          action: 'PURCHASE_RETURN_CREATE',
          entityType: 'PurchaseReturn',
          entityId: createdReturn.id,
          after: {
            returnNo,
            originalPurchaseInvoiceId: invoice.id,
            supplierId: invoice.supplierId,
            totalReturnValuePaisa: totalReturnValuePaisa.toString(),
            supplierCreditPaisa: supplierCreditPaisa.toString(),
            cashRefundPaisa: cashRefundPaisa.toString(),
            reason: parsed.reason,
          },
        });

        return { purchaseReturn: serializePurchaseReturn(full), idempotentReplay: false };
      });
    } catch (err) {
      if (parsed.clientRequestId && isIdempotencyUniqueError(err)) {
        const existing = await prisma.purchaseReturn.findUnique({
          where: { clientRequestId: parsed.clientRequestId },
          include: PURCHASE_RETURN_INCLUDE,
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw new AppError(
              'IDEMPOTENCY_KEY_REUSE',
              'This clientRequestId was already used with a different purchase return payload.',
            );
          }
          return { purchaseReturn: serializePurchaseReturn(existing), idempotentReplay: true };
        }
      }
      throw err;
    }
  });
}

// ---------------------------------------------------------------------------
// 3. List & Get Purchase Returns
// ---------------------------------------------------------------------------

const listPurchaseReturnsSchema = z.object({
  supplierId: z.string().trim().min(1).optional(),
  purchaseInvoiceId: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(100).optional().default(25),
  cursor: z
    .object({
      returnedAt: z.string().datetime(),
      id: z.string().min(1),
    })
    .nullable()
    .optional(),
});

async function listPurchaseReturns(prisma, input = {}) {
  const parsed = listPurchaseReturnsSchema.parse(input);
  const limit = parsed.limit;
  const cursorDate = parsed.cursor ? new Date(parsed.cursor.returnedAt) : null;

  const where = {
    ...(parsed.supplierId ? { supplierId: parsed.supplierId } : {}),
    ...(parsed.purchaseInvoiceId ? { originalPurchaseInvoiceId: parsed.purchaseInvoiceId } : {}),
    ...(parsed.cursor && cursorDate
      ? {
          OR: [
            { returnedAt: { lt: cursorDate } },
            { returnedAt: cursorDate, id: { lt: parsed.cursor.id } },
          ],
        }
      : {}),
  };

  const rows = await prisma.purchaseReturn.findMany({
    where,
    include: PURCHASE_RETURN_INCLUDE,
    orderBy: [{ returnedAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
  });

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const items = pageRows.map(serializePurchaseReturn);
  const last = items[items.length - 1];

  return {
    items,
    nextCursor: hasMore && last ? { returnedAt: last.returnedAt, id: last.id } : null,
  };
}

const getPurchaseReturnSchema = z.object({
  id: z.string().trim().min(1),
});

async function getPurchaseReturn(prisma, input) {
  const parsed = getPurchaseReturnSchema.parse(input);
  const row = await prisma.purchaseReturn.findUnique({
    where: { id: parsed.id },
    include: PURCHASE_RETURN_INCLUDE,
  });
  if (!row) {
    throw new AppError('NOT_FOUND', 'Purchase return was not found.');
  }
  return serializePurchaseReturn(row);
}

module.exports = {
  getPurchaseReturnContext,
  createPurchaseReturn,
  listPurchaseReturns,
  getPurchaseReturn,
};
