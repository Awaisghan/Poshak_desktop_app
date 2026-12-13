const { z } = require('zod');
const { AppError } = require('../utils/errors.cjs');
const { parsePkrToPaisa, formatPaisaToPkr } = require('../utils/currency.cjs');
const { recordAudit } = require('./audit.service.cjs');
const {
  requireActor,
  runStockTxWithRetry,
  createBatchWithMovement,
} = require('./inventory.service.cjs');
const {
  appendSupplierLedgerEntryInTx,
  assertSupplierReconciledInTx,
} = require('./supplier-payables.service.cjs');

function isDuplicateSupplierInvoiceError(err) {
  if (!err || typeof err !== 'object' || err.code !== 'P2002') {
    return false;
  }
  const msg = String(err.meta?.driverAdapterError?.cause?.originalMessage ?? err.message ?? '');
  return msg.includes('PurchaseInvoice_supplier_bill_unique');
}

/**
 * Deterministic BigInt proportional allocation of invoice-level discount across items.
 * Guarantees SUM(allocatedDiscount) === invoiceDiscountPaisa with zero floating-point math.
 *
 * @param {Array<{ id: string, sortOrder: number, lineTotalPaisa: bigint }>} items
 * @param {bigint} invoiceDiscountPaisa
 * @returns {Map<string, bigint>}
 */
function allocateInvoiceDiscountDeterministically(items, invoiceDiscountPaisa) {
  const result = new Map();
  if (items.length === 0) {
    return result;
  }

  const subtotal = items.reduce((sum, item) => sum + item.lineTotalPaisa, 0n);
  if (invoiceDiscountPaisa < 0n || invoiceDiscountPaisa > subtotal) {
    throw new AppError('INVALID_DISCOUNT', 'Invoice discount cannot exceed subtotal.');
  }

  if (invoiceDiscountPaisa === 0n || subtotal === 0n) {
    for (const item of items) {
      result.set(item.id, 0n);
    }
    return result;
  }

  const shares = items.map((item) => {
    const numerator = item.lineTotalPaisa * invoiceDiscountPaisa;
    const base = numerator / subtotal;
    const remNum = numerator % subtotal;
    return {
      id: item.id,
      sortOrder: item.sortOrder,
      base,
      remNum,
    };
  });

  const baseSum = shares.reduce((sum, s) => sum + s.base, 0n);
  const leftover = Number(invoiceDiscountPaisa - baseSum);

  const ranked = [...shares].sort((a, b) => {
    if (a.remNum !== b.remNum) return a.remNum > b.remNum ? -1 : 1;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const extraIds = new Set(ranked.slice(0, leftover).map((s) => s.id));
  for (const s of shares) {
    result.set(s.id, s.base + (extraIds.has(s.id) ? 1n : 0n));
  }

  return result;
}

/**
 * Splits an item's exact net cost into 1 or 2 integer-paisa StockBatch lots
 * so SUM(allocatedCostPaisa) === netCostTotalPaisa to the exact paisa.
 *
 * @param {number} quantity
 * @param {bigint} netCostTotalPaisa
 * @returns {Array<{ quantity: number, costPerUnitPaisa: bigint, allocatedCostPaisa: bigint }>}
 */
function splitItemCostIntoBatches(quantity, netCostTotalPaisa) {
  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw new AppError('VALIDATION_ERROR', 'Purchase item quantity must be a positive integer.');
  }
  if (netCostTotalPaisa < 0n) {
    throw new AppError('INVALID_DISCOUNT', 'Net item cost cannot be negative.');
  }

  const q = BigInt(quantity);
  const unitFloor = netCostTotalPaisa / q;
  const rem = netCostTotalPaisa % q;

  if (rem === 0n) {
    return [
      {
        quantity,
        costPerUnitPaisa: unitFloor,
        allocatedCostPaisa: netCostTotalPaisa,
      },
    ];
  }

  const floorQty = Number(q - rem);
  const ceilQty = Number(rem);
  const ceilCost = unitFloor + 1n;

  return [
    {
      quantity: floorQty,
      costPerUnitPaisa: unitFloor,
      allocatedCostPaisa: BigInt(floorQty) * unitFloor,
    },
    {
      quantity: ceilQty,
      costPerUnitPaisa: ceilCost,
      allocatedCostPaisa: BigInt(ceilQty) * ceilCost,
    },
  ];
}

async function allocatePurchaseInvoiceNumber(tx) {
  await tx.$executeRawUnsafe(
    'INSERT OR IGNORE INTO "DocumentSequence" ("name", "nextValue") VALUES (\'PURCHASE_INVOICE\', 0);',
  );
  const rows = await tx.$queryRawUnsafe(
    'UPDATE "DocumentSequence" SET "nextValue" = "nextValue" + 1 WHERE "name" = \'PURCHASE_INVOICE\' RETURNING "nextValue";',
  );
  const seq = Number(rows?.[0]?.nextValue ?? 0);
  if (!Number.isInteger(seq) || seq < 1) {
    throw new AppError('INTERNAL_ERROR', 'Failed to allocate purchase invoice number.');
  }
  return `PUR-${String(seq).padStart(6, '0')}`;
}

function serializePurchaseItem(item) {
  return {
    id: item.id,
    variantId: item.variantId,
    sku: item.variant?.sku ?? null,
    designName: item.variant?.design?.name ?? null,
    designCode: item.variant?.design?.designCode ?? null,
    sizeName: item.variant?.size?.name ?? null,
    colorName: item.variant?.color?.name ?? null,
    sortOrder: item.sortOrder,
    quantity: item.quantity,
    unitCostPaisa: item.unitCostPaisa.toString(),
    unitCostDisplay: formatPaisaToPkr(item.unitCostPaisa),
    discountPaisa: item.discountPaisa.toString(),
    discountDisplay: formatPaisaToPkr(item.discountPaisa),
    lineTotalPaisa: item.lineTotalPaisa.toString(),
    lineTotalDisplay: formatPaisaToPkr(item.lineTotalPaisa),
    batchAllocations: (item.batchAllocations ?? []).map((ba) => ({
      id: ba.id,
      stockBatchId: ba.stockBatchId,
      allocatedQuantity: ba.allocatedQuantity,
      allocatedCostPaisa: ba.allocatedCostPaisa.toString(),
      allocatedCostDisplay: formatPaisaToPkr(ba.allocatedCostPaisa),
      remainingQty: ba.stockBatch?.remainingQty ?? null,
      receivedQty: ba.stockBatch?.receivedQty ?? null,
    })),
  };
}

function serializePurchaseInvoice(inv) {
  return {
    id: inv.id,
    invoiceNo: inv.invoiceNo ?? null,
    supplierId: inv.supplierId,
    supplierName: inv.supplier?.name ?? null,
    supplierInvoiceNo: inv.supplierInvoiceNo ?? null,
    invoiceDate: inv.invoiceDate.toISOString(),
    status: inv.status,
    subtotalPaisa: inv.subtotalPaisa.toString(),
    subtotalDisplay: formatPaisaToPkr(inv.subtotalPaisa),
    itemDiscountTotalPaisa: inv.itemDiscountTotalPaisa.toString(),
    itemDiscountTotalDisplay: formatPaisaToPkr(inv.itemDiscountTotalPaisa),
    invoiceDiscountPaisa: inv.invoiceDiscountPaisa.toString(),
    invoiceDiscountDisplay: formatPaisaToPkr(inv.invoiceDiscountPaisa),
    grandTotalPaisa: inv.grandTotalPaisa.toString(),
    grandTotalDisplay: formatPaisaToPkr(inv.grandTotalPaisa),
    paidPaisa: inv.paidPaisa.toString(),
    paymentStatus: inv.paymentStatus,
    notes: inv.notes ?? null,
    voidReason: inv.voidReason ?? null,
    confirmedAt: inv.confirmedAt ? inv.confirmedAt.toISOString() : null,
    voidedAt: inv.voidedAt ? inv.voidedAt.toISOString() : null,
    actorId: inv.actorId,
    actorName: inv.actorName,
    itemCount: inv._count?.items ?? inv.items?.length ?? 0,
    items: inv.items ? inv.items.map(serializePurchaseItem) : undefined,
    createdAt: inv.createdAt.toISOString(),
    updatedAt: inv.updatedAt.toISOString(),
  };
}

const purchaseItemInputSchema = z.object({
  variantId: z.string().trim().min(1, 'Variant is required'),
  quantity: z.number().int().positive('Quantity must be positive').max(100000),
  unitCostPkr: z.string().trim().min(1, 'Unit cost is required').max(40),
  discountPkr: z.string().trim().max(40).optional(),
});

const createDraftSchema = z.object({
  supplierId: z.string().trim().min(1, 'Supplier is required'),
  supplierInvoiceNo: z.string().trim().max(80).nullable().optional(),
  invoiceDate: z.string().datetime().optional(),
  invoiceDiscountPkr: z.string().trim().max(40).optional(),
  notes: z.string().trim().max(300).nullable().optional(),
  items: z.array(purchaseItemInputSchema).min(1, 'Add at least one item').max(200),
});

async function computeAndValidateDraftLines(tx, supplierId, rawItems, invoiceDiscountPkr) {
  const supplier = await tx.supplier.findUnique({ where: { id: supplierId } });
  if (!supplier) {
    throw new AppError('NOT_FOUND', 'Supplier was not found.');
  }
  if (!supplier.isActive) {
    throw new AppError('SUPPLIER_ARCHIVED', 'Cannot create or update an invoice for an archived supplier.');
  }

  const variantIds = [...new Set(rawItems.map((i) => i.variantId))];
  const variants = await tx.productVariant.findMany({
    where: { id: { in: variantIds } },
    include: { design: { select: { isActive: true } } },
  });
  const variantMap = new Map(variants.map((v) => [v.id, v]));

  let subtotalPaisa = 0n;
  let itemDiscountTotalPaisa = 0n;
  const computedItems = [];

  for (let idx = 0; idx < rawItems.length; idx += 1) {
    const raw = rawItems[idx];
    const variant = variantMap.get(raw.variantId);
    if (!variant) {
      throw new AppError('NOT_FOUND', `Variant on line ${idx + 1} was not found.`);
    }
    if (!variant.isActive || !variant.design.isActive) {
      throw new AppError('VARIANT_ARCHIVED', `Variant "${variant.sku}" on line ${idx + 1} is archived.`);
    }

    const unitCostPaisa = parsePkrToPaisa(raw.unitCostPkr, { allowNegative: false });
    const discountPaisa =
      raw.discountPkr && raw.discountPkr.trim() !== ''
        ? parsePkrToPaisa(raw.discountPkr, { allowNegative: false })
        : 0n;

    const lineGross = BigInt(raw.quantity) * unitCostPaisa;
    if (discountPaisa > lineGross) {
      throw new AppError(
        'INVALID_DISCOUNT',
        `Item discount on line ${idx + 1} (${variant.sku}) exceeds line total.`,
      );
    }

    const lineTotalPaisa = lineGross - discountPaisa;
    subtotalPaisa += lineTotalPaisa;
    itemDiscountTotalPaisa += discountPaisa;

    computedItems.push({
      variantId: variant.id,
      sortOrder: idx,
      quantity: raw.quantity,
      unitCostPaisa,
      discountPaisa,
      lineTotalPaisa,
    });
  }

  const invoiceDiscountPaisa =
    invoiceDiscountPkr && invoiceDiscountPkr.trim() !== ''
      ? parsePkrToPaisa(invoiceDiscountPkr, { allowNegative: false })
      : 0n;

  if (invoiceDiscountPaisa > subtotalPaisa) {
    throw new AppError('INVALID_DISCOUNT', 'Invoice-level discount cannot exceed subtotal.');
  }

  const grandTotalPaisa = subtotalPaisa - invoiceDiscountPaisa;
  return {
    supplier,
    computedItems,
    subtotalPaisa,
    itemDiscountTotalPaisa,
    invoiceDiscountPaisa,
    grandTotalPaisa,
  };
}

const INCLUDE_FULL_INVOICE = {
  supplier: { select: { name: true } },
  items: {
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    include: {
      variant: {
        select: {
          sku: true,
          design: { select: { name: true, designCode: true } },
          size: { select: { name: true } },
          color: { select: { name: true } },
        },
      },
      batchAllocations: {
        include: {
          stockBatch: { select: { remainingQty: true, receivedQty: true } },
        },
      },
    },
  },
};

async function createPurchaseDraft(prisma, input, actor) {
  const validActor = requireActor(actor);
  const parsed = createDraftSchema.parse(input);

  return runStockTxWithRetry(async () => {
    try {
      return await prisma.$transaction(async (tx) => {
        const calc = await computeAndValidateDraftLines(
          tx,
          parsed.supplierId,
          parsed.items,
          parsed.invoiceDiscountPkr,
        );

        const created = await tx.purchaseInvoice.create({
          data: {
            invoiceNo: null,
            supplierId: parsed.supplierId,
            supplierInvoiceNo: parsed.supplierInvoiceNo?.trim() || null,
            invoiceDate: parsed.invoiceDate ? new Date(parsed.invoiceDate) : new Date(),
            status: 'DRAFT',
            subtotalPaisa: calc.subtotalPaisa,
            itemDiscountTotalPaisa: calc.itemDiscountTotalPaisa,
            invoiceDiscountPaisa: calc.invoiceDiscountPaisa,
            grandTotalPaisa: calc.grandTotalPaisa,
            paidPaisa: 0n,
            paymentStatus: 'UNPAID',
            notes: parsed.notes?.trim() || null,
            actorId: validActor.actorId,
            actorName: validActor.actorName,
            items: {
              create: calc.computedItems,
            },
          },
          include: INCLUDE_FULL_INVOICE,
        });

        await recordAudit(tx, {
          actorId: validActor.actorId,
          actorName: validActor.actorName,
          action: 'PURCHASE_DRAFT_CREATE',
          entityType: 'PurchaseInvoice',
          entityId: created.id,
          after: {
            supplierId: created.supplierId,
            supplierInvoiceNo: created.supplierInvoiceNo,
            grandTotalPaisa: created.grandTotalPaisa.toString(),
            itemCount: created.items.length,
          },
        });

        return serializePurchaseInvoice(created);
      });
    } catch (err) {
      if (isDuplicateSupplierInvoiceError(err)) {
        throw new AppError(
          'DUPLICATE_SUPPLIER_INVOICE',
          'A non-voided purchase invoice with this supplier invoice number already exists.',
        );
      }
      throw err;
    }
  });
}

const updateDraftSchema = createDraftSchema.extend({
  id: z.string().trim().min(1),
});

async function updatePurchaseDraft(prisma, input, actor) {
  const validActor = requireActor(actor);
  const parsed = updateDraftSchema.parse(input);

  return runStockTxWithRetry(async () => {
    try {
      return await prisma.$transaction(async (tx) => {
        const existing = await tx.purchaseInvoice.findUnique({ where: { id: parsed.id } });
        if (!existing) {
          throw new AppError('NOT_FOUND', 'Purchase invoice was not found.');
        }
        if (existing.status !== 'DRAFT') {
          throw new AppError('INVOICE_NOT_DRAFT', 'Only DRAFT purchase invoices can be edited.');
        }

        const calc = await computeAndValidateDraftLines(
          tx,
          parsed.supplierId,
          parsed.items,
          parsed.invoiceDiscountPkr,
        );

        await tx.purchaseInvoiceItem.deleteMany({
          where: { purchaseInvoiceId: existing.id },
        });

        const updated = await tx.purchaseInvoice.update({
          where: { id: existing.id },
          data: {
            supplierId: parsed.supplierId,
            supplierInvoiceNo: parsed.supplierInvoiceNo?.trim() || null,
            ...(parsed.invoiceDate ? { invoiceDate: new Date(parsed.invoiceDate) } : {}),
            subtotalPaisa: calc.subtotalPaisa,
            itemDiscountTotalPaisa: calc.itemDiscountTotalPaisa,
            invoiceDiscountPaisa: calc.invoiceDiscountPaisa,
            grandTotalPaisa: calc.grandTotalPaisa,
            paidPaisa: 0n,
            paymentStatus: 'UNPAID',
            notes: parsed.notes?.trim() || null,
            items: {
              create: calc.computedItems,
            },
          },
          include: INCLUDE_FULL_INVOICE,
        });

        await recordAudit(tx, {
          actorId: validActor.actorId,
          actorName: validActor.actorName,
          action: 'PURCHASE_DRAFT_UPDATE',
          entityType: 'PurchaseInvoice',
          entityId: updated.id,
          before: { grandTotalPaisa: existing.grandTotalPaisa.toString() },
          after: { grandTotalPaisa: updated.grandTotalPaisa.toString(), itemCount: updated.items.length },
        });

        return serializePurchaseInvoice(updated);
      });
    } catch (err) {
      if (isDuplicateSupplierInvoiceError(err)) {
        throw new AppError(
          'DUPLICATE_SUPPLIER_INVOICE',
          'A non-voided purchase invoice with this supplier invoice number already exists.',
        );
      }
      throw err;
    }
  });
}

const idSchema = z.object({
  id: z.string().trim().min(1),
});

async function deletePurchaseDraft(prisma, input, actor) {
  const validActor = requireActor(actor);
  const parsed = idSchema.parse(input);

  return runStockTxWithRetry(() =>
    prisma.$transaction(async (tx) => {
      const existing = await tx.purchaseInvoice.findUnique({ where: { id: parsed.id } });
      if (!existing) {
        throw new AppError('NOT_FOUND', 'Purchase invoice was not found.');
      }
      if (existing.status !== 'DRAFT') {
        throw new AppError('INVOICE_NOT_DRAFT', 'Only DRAFT purchase invoices can be deleted.');
      }

      await tx.purchaseInvoice.delete({ where: { id: existing.id } });

      await recordAudit(tx, {
        actorId: validActor.actorId,
        actorName: validActor.actorName,
        action: 'PURCHASE_DRAFT_DELETE',
        entityType: 'PurchaseInvoice',
        entityId: existing.id,
        before: {
          supplierId: existing.supplierId,
          grandTotalPaisa: existing.grandTotalPaisa.toString(),
        },
      });

      return { deleted: true, id: existing.id };
    }),
  );
}

/**
 * Atomically confirms a DRAFT purchase invoice:
 * - Allocates PUR-000001
 * - Allocates invoice discount deterministically across items
 * - Splits item net costs into exact-paisa StockBatch + STOCK_RECEIVED StockMovement records
 * - Inserts PurchaseInvoiceItemBatch links while still DRAFT, then transitions to CONFIRMED
 */
async function confirmPurchaseInvoice(prisma, input, actor) {
  const validActor = requireActor(actor);
  const parsed = idSchema.parse(input);

  return runStockTxWithRetry(() =>
    prisma.$transaction(async (tx) => {
      const invoice = await tx.purchaseInvoice.findUnique({
        where: { id: parsed.id },
        include: {
          supplier: true,
          items: {
            orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
            include: {
              variant: {
                include: { design: { select: { isActive: true } } },
              },
            },
          },
        },
      });

      if (!invoice) {
        throw new AppError('NOT_FOUND', 'Purchase invoice was not found.');
      }
      if (invoice.status === 'CONFIRMED') {
        throw new AppError('INVOICE_ALREADY_CONFIRMED', 'This purchase invoice is already confirmed.');
      }
      if (invoice.status === 'VOIDED') {
        throw new AppError('INVOICE_VOIDED', 'Voided purchase invoices cannot be confirmed.');
      }
      if (!invoice.supplier.isActive) {
        throw new AppError('SUPPLIER_ARCHIVED', 'Cannot confirm an invoice for an archived supplier.');
      }
      if (invoice.items.length === 0) {
        throw new AppError('VALIDATION_ERROR', 'Purchase invoice must have at least one item.');
      }

      let subtotalPaisa = 0n;
      let itemDiscountTotalPaisa = 0n;
      for (const item of invoice.items) {
        if (!item.variant.isActive || !item.variant.design.isActive) {
          throw new AppError('VARIANT_ARCHIVED', `Variant "${item.variant.sku}" is archived.`);
        }
        const gross = BigInt(item.quantity) * item.unitCostPaisa;
        if (item.discountPaisa < 0n || item.discountPaisa > gross) {
          throw new AppError('INVALID_DISCOUNT', 'Invalid item discount on purchase invoice.');
        }
        const lineTotal = gross - item.discountPaisa;
        subtotalPaisa += lineTotal;
        itemDiscountTotalPaisa += item.discountPaisa;
      }

      if (invoice.invoiceDiscountPaisa < 0n || invoice.invoiceDiscountPaisa > subtotalPaisa) {
        throw new AppError('INVALID_DISCOUNT', 'Invoice discount exceeds subtotal.');
      }

      const grandTotalPaisa = subtotalPaisa - invoice.invoiceDiscountPaisa;
      const discountMap = allocateInvoiceDiscountDeterministically(
        invoice.items,
        invoice.invoiceDiscountPaisa,
      );

      const invoiceNo = await allocatePurchaseInvoiceNumber(tx);

      let totalAllocatedQty = 0;
      let totalAllocatedCostPaisa = 0n;
      let expectedTotalQty = 0;

      for (const item of invoice.items) {
        expectedTotalQty += item.quantity;
        const allocatedDiscount = discountMap.get(item.id) ?? 0n;
        const itemNetCost = item.lineTotalPaisa - allocatedDiscount;
        const batchLots = splitItemCostIntoBatches(item.quantity, itemNetCost);

        for (const lot of batchLots) {
          const { batch } = await createBatchWithMovement(tx, {
            variantId: item.variantId,
            sourceType: 'STOCK_RECEIVED',
            movementType: 'STOCK_RECEIVED',
            quantity: lot.quantity,
            costStatus: 'KNOWN',
            costPerUnitPaisa: lot.costPerUnitPaisa,
            reason: `Purchase invoice ${invoiceNo}`,
            sourceRef: invoiceNo,
            referenceType: 'PURCHASE_INVOICE',
            referenceId: invoice.id,
            notes: invoice.notes,
            actor: validActor,
          });

          // Insert link while PurchaseInvoice is still DRAFT (satisfies trigger)
          await tx.purchaseInvoiceItemBatch.create({
            data: {
              purchaseInvoiceItemId: item.id,
              stockBatchId: batch.id,
              allocatedQuantity: lot.quantity,
              allocatedCostPaisa: lot.allocatedCostPaisa,
            },
          });

          totalAllocatedQty += lot.quantity;
          totalAllocatedCostPaisa += lot.allocatedCostPaisa;
        }
      }

      if (totalAllocatedQty !== expectedTotalQty || totalAllocatedCostPaisa !== grandTotalPaisa) {
        throw new AppError(
          'RECONCILIATION_ERROR',
          'Purchase batch allocation did not reconcile with invoice totals.',
        );
      }

      const confirmed = await tx.purchaseInvoice.update({
        where: { id: invoice.id },
        data: {
          status: 'CONFIRMED',
          invoiceNo,
          confirmedAt: new Date(),
          subtotalPaisa,
          itemDiscountTotalPaisa,
          grandTotalPaisa,
          paidPaisa: 0n,
          paymentStatus: 'UNPAID',
        },
        include: INCLUDE_FULL_INVOICE,
      });

      if (confirmed.grandTotalPaisa > 0n) {
        await appendSupplierLedgerEntryInTx(tx, {
          supplierId: confirmed.supplierId,
          entryType: 'PURCHASE_INVOICE',
          referenceType: 'PurchaseInvoice',
          referenceId: confirmed.id,
          debitPaisa: 0n,
          creditPaisa: confirmed.grandTotalPaisa,
          description: `Purchase invoice ${confirmed.invoiceNo}`,
          occurredAt: confirmed.confirmedAt ?? new Date(),
          actor: validActor,
        });
      }

      await assertSupplierReconciledInTx(tx, confirmed.supplierId);

      await recordAudit(tx, {
        actorId: validActor.actorId,
        actorName: validActor.actorName,
        action: 'PURCHASE_INVOICE_CONFIRM',
        entityType: 'PurchaseInvoice',
        entityId: confirmed.id,
        after: {
          invoiceNo: confirmed.invoiceNo,
          supplierId: confirmed.supplierId,
          grandTotalPaisa: confirmed.grandTotalPaisa.toString(),
          totalUnits: totalAllocatedQty,
        },
      });

      return serializePurchaseInvoice(confirmed);
    }),
  );
}

const voidPurchaseSchema = z.object({
  id: z.string().trim().min(1),
  reason: z.string().trim().min(1, 'Void reason is required').max(250),
});

/**
 * Voids a CONFIRMED purchase invoice ONLY if every linked StockBatch is completely untouched.
 * Creates reversing STOCK_ADJUSTMENT_OUT movements and sets batch remainingQty to 0 atomically.
 */
async function voidPurchaseInvoice(prisma, input, actor) {
  const validActor = requireActor(actor);
  const parsed = voidPurchaseSchema.parse(input);

  return runStockTxWithRetry(() =>
    prisma.$transaction(async (tx) => {
      const invoice = await tx.purchaseInvoice.findUnique({
        where: { id: parsed.id },
        include: {
          items: {
            include: {
              batchAllocations: {
                include: { stockBatch: true },
              },
            },
          },
          supplierAllocations: { include: { reversals: true } },
          advanceApplications: { include: { reversals: true } },
          returnCreditAllocs: { include: { reversals: true } },
          purchaseReturns: { select: { id: true, returnNo: true } },
        },
      });

      if (!invoice) {
        throw new AppError('NOT_FOUND', 'Purchase invoice was not found.');
      }
      if (invoice.status !== 'CONFIRMED') {
        throw new AppError(
          'INVOICE_NOT_CONFIRMED',
          'Only CONFIRMED purchase invoices can be voided.',
        );
      }

      // Phase 4B policy: Block void if any active payment allocation, advance application,
      // return-credit allocation, or purchase return exists against this invoice.
      const activePayAlloc = invoice.supplierAllocations.reduce(
        (acc, a) => acc + (a.allocatedPaisa - a.reversals.reduce((s, r) => s + r.reversedPaisa, 0n)),
        0n,
      );
      const activeAdvApp = invoice.advanceApplications.reduce(
        (acc, a) => acc + (a.appliedPaisa - a.reversals.reduce((s, r) => s + r.reversedPaisa, 0n)),
        0n,
      );
      const activeRetAlloc = invoice.returnCreditAllocs.reduce(
        (acc, a) => acc + (a.allocatedPaisa - a.reversals.reduce((s, r) => s + r.reversedPaisa, 0n)),
        0n,
      );
      if (activePayAlloc > 0n || activeAdvApp > 0n || activeRetAlloc > 0n || invoice.purchaseReturns.length > 0) {
        throw new AppError(
          'CANNOT_VOID_SETTLED_PURCHASE',
          `Cannot void ${invoice.invoiceNo}: active supplier payments, advance/credit allocations, or purchase returns exist against this invoice. Reverse settlements first.`,
        );
      }

      const allocations = invoice.items.flatMap((i) => i.batchAllocations);
      if (allocations.length === 0) {
        throw new AppError('INTERNAL_ERROR', 'Confirmed invoice has no linked stock batches.');
      }

      for (const alloc of allocations) {
        const batch = alloc.stockBatch;
        if (batch.remainingQty !== batch.receivedQty) {
          throw new AppError(
            'CANNOT_VOID_CONSUMED_PURCHASE',
            `Cannot void ${invoice.invoiceNo}: stock from batch ${batch.id} has already been consumed or adjusted.`,
          );
        }
      }

      for (const alloc of allocations) {
        const batch = alloc.stockBatch;
        const updatedBatch = await tx.stockBatch.updateMany({
          where: {
            id: batch.id,
            variantId: batch.variantId,
            remainingQty: batch.receivedQty,
          },
          data: { remainingQty: 0 },
        });
        if (updatedBatch.count !== 1) {
          throw new AppError(
            'CANNOT_VOID_CONSUMED_PURCHASE',
            'Stock changed concurrently during void. Void aborted.',
          );
        }

        await tx.stockMovement.create({
          data: {
            variantId: batch.variantId,
            batchId: batch.id,
            movementType: 'STOCK_ADJUSTMENT_OUT',
            quantityDelta: -batch.receivedQty,
            costStatus: batch.costStatus,
            unitCostPaisa: batch.costPerUnitPaisa,
            reason: `Void purchase ${invoice.invoiceNo}: ${parsed.reason}`,
            referenceType: 'PURCHASE_VOID',
            referenceId: invoice.id,
            actorId: validActor.actorId,
            actorName: validActor.actorName,
          },
        });
      }

      const voided = await tx.purchaseInvoice.update({
        where: { id: invoice.id },
        data: {
          status: 'VOIDED',
          voidReason: parsed.reason,
          voidedAt: new Date(),
        },
        include: INCLUDE_FULL_INVOICE,
      });

      if (invoice.grandTotalPaisa > 0n) {
        await appendSupplierLedgerEntryInTx(tx, {
          supplierId: invoice.supplierId,
          entryType: 'PURCHASE_VOID',
          referenceType: 'PurchaseInvoice',
          referenceId: invoice.id,
          debitPaisa: invoice.grandTotalPaisa,
          creditPaisa: 0n,
          description: `Void purchase invoice ${invoice.invoiceNo}: ${parsed.reason}`,
          occurredAt: voided.voidedAt ?? new Date(),
          actor: validActor,
        });
      }

      await assertSupplierReconciledInTx(tx, invoice.supplierId);

      await recordAudit(tx, {
        actorId: validActor.actorId,
        actorName: validActor.actorName,
        action: 'PURCHASE_INVOICE_VOID',
        entityType: 'PurchaseInvoice',
        entityId: voided.id,
        before: { status: 'CONFIRMED', invoiceNo: invoice.invoiceNo },
        after: { status: 'VOIDED', voidReason: parsed.reason },
      });

      return serializePurchaseInvoice(voided);
    }),
  );
}

const listPurchasesSchema = z.object({
  limit: z.number().int().min(1).max(100).optional().default(25),
  cursor: z
    .object({
      createdAt: z.string().datetime(),
      id: z.string().min(1),
    })
    .nullable()
    .optional(),
  status: z.enum(['DRAFT', 'CONFIRMED', 'VOIDED']).optional(),
  supplierId: z.string().trim().min(1).optional(),
  search: z.string().trim().max(120).optional(),
});

async function listPurchaseInvoices(prisma, input = {}) {
  const parsed = listPurchasesSchema.parse(input);
  const limit = parsed.limit;

  const where = {
    ...(parsed.status ? { status: parsed.status } : {}),
    ...(parsed.supplierId ? { supplierId: parsed.supplierId } : {}),
    ...(parsed.search
      ? {
          OR: [
            { invoiceNo: { contains: parsed.search } },
            { supplierInvoiceNo: { contains: parsed.search } },
            { supplier: { name: { contains: parsed.search } } },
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

  const rows = await prisma.purchaseInvoice.findMany({
    where,
    include: {
      supplier: { select: { name: true } },
      _count: { select: { items: true } },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
  });

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const items = pageRows.map(serializePurchaseInvoice);
  const last = items[items.length - 1];

  return {
    items,
    nextCursor: hasMore && last ? { createdAt: last.createdAt, id: last.id } : null,
  };
}

async function getPurchaseInvoice(prisma, input) {
  const parsed = idSchema.parse(input);
  const row = await prisma.purchaseInvoice.findUnique({
    where: { id: parsed.id },
    include: INCLUDE_FULL_INVOICE,
  });
  if (!row) {
    throw new AppError('NOT_FOUND', 'Purchase invoice was not found.');
  }
  return serializePurchaseInvoice(row);
}

module.exports = {
  allocateInvoiceDiscountDeterministically,
  splitItemCostIntoBatches,
  createPurchaseDraft,
  updatePurchaseDraft,
  deletePurchaseDraft,
  confirmPurchaseInvoice,
  voidPurchaseInvoice,
  listPurchaseInvoices,
  getPurchaseInvoice,
};
