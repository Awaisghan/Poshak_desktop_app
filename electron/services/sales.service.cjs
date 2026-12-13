const crypto = require('crypto');
const { z } = require('zod');
const { AppError } = require('../utils/errors.cjs');
const { parsePkrToPaisa, formatPaisaToPkr } = require('../utils/currency.cjs');
const { recordAudit } = require('./audit.service.cjs');
const { recordAutoCashMovementIfOpenInTx } = require('./cash.service.cjs');
const { lookupBarcode } = require('./barcodes.service.cjs');
const {
  requireActor,
  runStockTxWithRetry,
  consumeStockFifo,
} = require('./inventory.service.cjs');
const { allocateInvoiceDiscountDeterministically } = require('./purchases.service.cjs');
const {
  computeCustomerSnapshotInTx,
  assertCustomerReconciliationInTx,
  appendCustomerLedgerEntryInTx,
  applyPaymentAdvanceToSaleInTx,
} = require('./customers.service.cjs');

function isIdempotencyUniqueError(err) {
  if (!err || typeof err !== 'object' || err.code !== 'P2002') {
    return false;
  }
  const fields = err.meta?.driverAdapterError?.cause?.constraint?.fields;
  if (Array.isArray(fields)) {
    return fields.length === 1 && fields[0] === 'clientRequestId';
  }
  const msg = String(err.meta?.driverAdapterError?.cause?.originalMessage ?? err.message ?? '');
  return msg.includes('Sale.clientRequestId') || msg.includes('Sale_clientRequestId_key');
}

async function allocateSaleInvoiceNumber(tx) {
  await tx.$executeRawUnsafe(
    'INSERT OR IGNORE INTO "DocumentSequence" ("name", "nextValue") VALUES (\'SALE_INVOICE\', 0);',
  );
  const rows = await tx.$queryRawUnsafe(
    'UPDATE "DocumentSequence" SET "nextValue" = "nextValue" + 1 WHERE "name" = \'SALE_INVOICE\' RETURNING "nextValue";',
  );
  const seq = Number(rows?.[0]?.nextValue ?? 0);
  if (!Number.isInteger(seq) || seq < 1) {
    throw new AppError('INTERNAL_ERROR', 'Failed to allocate sale invoice number.');
  }
  return `POS-${String(seq).padStart(6, '0')}`;
}

/**
 * Consolidates repeated cart entries for the same variantId, summing quantities and item discounts.
 *
 * @param {Array<{ variantId: string, quantity: number, discountPkr?: string }>} rawItems
 */
function consolidateCartItems(rawItems) {
  const byVariant = new Map();
  let order = 0;

  for (const raw of rawItems) {
    const discountPaisa =
      raw.discountPkr && raw.discountPkr.trim() !== ''
        ? parsePkrToPaisa(raw.discountPkr, { allowNegative: false })
        : 0n;

    const unitPriceOverridePaisa =
      raw.unitPriceOverridePkr !== undefined && raw.unitPriceOverridePkr.trim() !== ''
        ? parsePkrToPaisa(raw.unitPriceOverridePkr, { allowNegative: false })
        : null;

    if (unitPriceOverridePaisa !== null && unitPriceOverridePaisa <= 0n) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Override selling price must be greater than Rs. 0.',
      );
    }

    const existing = byVariant.get(raw.variantId);
    if (existing) {
      if (existing.unitPriceOverridePaisa !== unitPriceOverridePaisa) {
        throw new AppError(
          'VALIDATION_ERROR',
          'Duplicate cart entries for the same variant cannot have conflicting price overrides.',
        );
      }
      existing.quantity += raw.quantity;
      existing.discountPaisa += discountPaisa;
    } else {
      byVariant.set(raw.variantId, {
        variantId: raw.variantId,
        sortOrder: order,
        quantity: raw.quantity,
        discountPaisa,
        unitPriceOverridePaisa,
      });
      order += 1;
    }
  }

  return Array.from(byVariant.values());
}

function computeCheckoutRequestHash(
  consolidatedItems,
  invoiceDiscountPaisa,
  amountReceivedPaisa,
  notes,
  creditOpts = null,
) {
  const canonical = {
    items: [...consolidatedItems]
      .sort((a, b) => (a.variantId < b.variantId ? -1 : a.variantId > b.variantId ? 1 : 0))
      .map((i) => ({
        variantId: i.variantId,
        quantity: i.quantity,
        discountPaisa: i.discountPaisa.toString(),
        ...(i.unitPriceOverridePaisa !== null && i.unitPriceOverridePaisa !== undefined
          ? { unitPriceOverridePaisa: i.unitPriceOverridePaisa.toString() }
          : {}),
      })),
    invoiceDiscountPaisa: invoiceDiscountPaisa.toString(),
    amountReceivedPaisa: amountReceivedPaisa.toString(),
    notes: notes ?? null,
    ...(creditOpts
      ? {
          customerId: creditOpts.customerId ?? null,
          isCreditSale: Boolean(creditOpts.isCreditSale),
          advanceAppliedPaisa: creditOpts.advanceAppliedPaisa.toString(),
          overrideCreditLimit: Boolean(creditOpts.overrideCreditLimit),
        }
      : {}),
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function serializeSale(sale) {
  const creditPaisa = sale.creditAmountPaisa ?? 0n;
  const advAppliedPaisa = (sale.advanceApplications ?? []).reduce(
    (acc, a) => acc + a.appliedPaisa,
    0n,
  );
  const initialRemainingDue = creditPaisa > advAppliedPaisa ? creditPaisa - advAppliedPaisa : 0n;

  return {
    id: sale.id,
    invoiceNo: sale.invoiceNo,
    clientRequestId: sale.clientRequestId ?? null,
    customerId: sale.customerId ?? null,
    customerCode: sale.customer?.customerCode ?? null,
    customerName: sale.customer?.name ?? null,
    status: sale.status,
    subtotalPaisa: sale.subtotalPaisa.toString(),
    subtotalDisplay: formatPaisaToPkr(sale.subtotalPaisa),
    itemDiscountTotalPaisa: sale.itemDiscountTotalPaisa.toString(),
    itemDiscountTotalDisplay: formatPaisaToPkr(sale.itemDiscountTotalPaisa),
    invoiceDiscountPaisa: sale.invoiceDiscountPaisa.toString(),
    invoiceDiscountDisplay: formatPaisaToPkr(sale.invoiceDiscountPaisa),
    grandTotalPaisa: sale.grandTotalPaisa.toString(),
    grandTotalDisplay: formatPaisaToPkr(sale.grandTotalPaisa),
    creditAmountPaisa: creditPaisa.toString(),
    creditAmountDisplay: formatPaisaToPkr(creditPaisa),
    advanceAppliedPaisa: advAppliedPaisa.toString(),
    advanceAppliedDisplay: formatPaisaToPkr(advAppliedPaisa),
    initialRemainingDuePaisa: initialRemainingDue.toString(),
    initialRemainingDueDisplay: formatPaisaToPkr(initialRemainingDue),
    knownCogsPaisa: sale.knownCogsPaisa.toString(),
    knownCogsDisplay: formatPaisaToPkr(sale.knownCogsPaisa),
    unknownCostUnits: sale.unknownCostUnits,
    notes: sale.notes ?? null,
    soldAt: sale.soldAt.toISOString(),
    actorId: sale.actorId,
    actorName: sale.actorName,
    items: (sale.items ?? []).map((item) => ({
      id: item.id,
      variantId: item.variantId,
      sortOrder: item.sortOrder,
      skuSnapshot: item.skuSnapshot,
      productNameSnapshot: item.productNameSnapshot,
      sizeSnapshot: item.sizeSnapshot,
      colorSnapshot: item.colorSnapshot,
      quantity: item.quantity,
      unitPricePaisa: item.unitPricePaisa.toString(),
      unitPriceDisplay: formatPaisaToPkr(item.unitPricePaisa),
      discountPaisa: item.discountPaisa.toString(),
      discountDisplay: formatPaisaToPkr(item.discountPaisa),
      lineTotalPaisa: item.lineTotalPaisa.toString(),
      lineTotalDisplay: formatPaisaToPkr(item.lineTotalPaisa),
      allocatedInvoiceDiscountPaisa: item.allocatedInvoiceDiscountPaisa.toString(),
      finalLineNetPaisa: item.finalLineNetPaisa.toString(),
      finalLineNetDisplay: formatPaisaToPkr(item.finalLineNetPaisa),
      knownCogsPaisa: item.knownCogsPaisa.toString(),
      unknownCostUnits: item.unknownCostUnits,
      costSlices: (item.costSlices ?? []).map((s) => ({
        id: s.id,
        batchId: s.batchId,
        movementId: s.movementId,
        quantity: s.quantity,
        costStatus: s.costStatus,
        unitCostPaisa: s.unitCostPaisa !== null ? s.unitCostPaisa.toString() : null,
      })),
    })),
    payments: (sale.payments ?? []).map((p) => ({
      id: p.id,
      method: p.method,
      status: p.status,
      amountDuePaisa: p.amountDuePaisa.toString(),
      amountDueDisplay: formatPaisaToPkr(p.amountDuePaisa),
      amountReceivedPaisa: p.amountReceivedPaisa.toString(),
      amountReceivedDisplay: formatPaisaToPkr(p.amountReceivedPaisa),
      changeReturnedPaisa: p.changeReturnedPaisa.toString(),
      changeReturnedDisplay: formatPaisaToPkr(p.changeReturnedPaisa),
      paidAt: p.paidAt.toISOString(),
    })),
    createdAt: sale.createdAt.toISOString(),
  };
}

const INCLUDE_FULL_SALE = {
  customer: {
    select: { id: true, customerCode: true, name: true, phone: true },
  },
  items: {
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    include: {
      costSlices: true,
    },
  },
  payments: true,
  advanceApplications: true,
};

const saleItemInputSchema = z.object({
  variantId: z.string().trim().min(1, 'Variant is required'),
  quantity: z.number().int().positive('Quantity must be positive').max(100000),
  discountPkr: z.string().trim().max(40).optional(),
  unitPriceOverridePkr: z.string().trim().max(40).optional(),
});

const createSaleSchema = z.object({
  clientRequestId: z.string().trim().min(1).max(120).optional(),
  customerId: z.string().trim().min(1).nullable().optional(),
  isCreditSale: z.boolean().optional().default(false),
  advanceAppliedPkr: z.string().trim().max(40).optional(),
  overrideCreditLimit: z.boolean().optional().default(false),
  creditLimitOverrideReason: z.string().trim().max(300).optional(),
  invoiceDiscountPkr: z.string().trim().max(40).optional(),
  amountReceivedPkr: z.string().trim().min(1, 'Cash received amount is required').max(40),
  notes: z.string().trim().max(300).nullable().optional(),
  items: z.array(saleItemInputSchema).min(1, 'Cart cannot be empty').max(200),
});

/**
 * Atomic POS checkout:
 * - Consolidates duplicate variant entries
 * - Revalidates active variants, authoritative selling prices, and available stock
 * - Enforces idempotency via clientRequestId + requestHash
 * - Generates Sale ID + POS invoice number before consuming FIFO stock
 * - Records Sale, SaleItem, SaleItemCostSlice, SalePayment, StockMovement, and AuditLog atomically
 */
async function createSale(prisma, input, actor) {
  const validActor = requireActor(actor);
  const parsed = createSaleSchema.parse(input);

  const consolidated = consolidateCartItems(parsed.items);
  const invoiceDiscountPaisa =
    parsed.invoiceDiscountPkr && parsed.invoiceDiscountPkr.trim() !== ''
      ? parsePkrToPaisa(parsed.invoiceDiscountPkr, { allowNegative: false })
      : 0n;
  const amountReceivedPaisa = parsePkrToPaisa(parsed.amountReceivedPkr, { allowNegative: false });
  const advanceAppliedPaisa =
    parsed.advanceAppliedPkr && parsed.advanceAppliedPkr.trim() !== ''
      ? parsePkrToPaisa(parsed.advanceAppliedPkr, { allowNegative: false })
      : 0n;
  const customerId = parsed.customerId?.trim() || null;
  const isCreditSale = Boolean(parsed.isCreditSale);
  const overrideCreditLimit = Boolean(parsed.overrideCreditLimit);
  const creditLimitOverrideReason = parsed.creditLimitOverrideReason?.trim() || '';
  const notes = parsed.notes?.trim() || null;
  const clientRequestId = parsed.clientRequestId?.trim() || null;
  const creditHashOpts =
    customerId || isCreditSale || advanceAppliedPaisa > 0n || overrideCreditLimit
      ? { customerId, isCreditSale, advanceAppliedPaisa, overrideCreditLimit }
      : null;
  const requestHash = clientRequestId
    ? computeCheckoutRequestHash(
        consolidated,
        invoiceDiscountPaisa,
        amountReceivedPaisa,
        notes,
        creditHashOpts,
      )
    : null;

  try {
    return await runStockTxWithRetry(() =>
      prisma.$transaction(async (tx) => {
        if (clientRequestId) {
          const existing = await tx.sale.findUnique({
            where: { clientRequestId },
            include: INCLUDE_FULL_SALE,
          });
          if (existing) {
            if (existing.requestHash !== requestHash) {
              throw new AppError(
                'IDEMPOTENCY_KEY_REUSE',
                'This checkout idempotency key was already used with different cart or payment details.',
              );
            }
            return { sale: serializeSale(existing), idempotentReplay: true };
          }
        }

        const variantIds = consolidated.map((i) => i.variantId);
        const variants = await tx.productVariant.findMany({
          where: { id: { in: variantIds } },
          include: {
            design: { select: { name: true, designCode: true, isActive: true } },
            size: { select: { name: true } },
            color: { select: { name: true } },
          },
        });
        const variantMap = new Map(variants.map((v) => [v.id, v]));

        const hasAnyPriceOverride = consolidated.some((l) => l.unitPriceOverridePaisa !== null);
        if (hasAnyPriceOverride) {
          const overrideSetting = await tx.appSetting.findUnique({
            where: { key: 'pos.allowPriceOverride' },
          });
          if (overrideSetting && overrideSetting.value === 'false') {
            throw new AppError(
              'PRICE_OVERRIDE_DISABLED',
              'POS selling price override is disabled in Settings.',
            );
          }
        }

        let subtotalPaisa = 0n;
        let itemDiscountTotalPaisa = 0n;
        const preparedLines = [];
        const priceOverrides = [];

        for (const line of consolidated) {
          const variant = variantMap.get(line.variantId);
          if (!variant) {
            throw new AppError('NOT_FOUND', 'One or more cart variants no longer exist.');
          }
          if (!variant.isActive || !variant.design.isActive) {
            throw new AppError(
              'VARIANT_ARCHIVED',
              `Variant "${variant.sku}" is archived and cannot be sold.`,
            );
          }

          const unitPricePaisa =
            line.unitPriceOverridePaisa !== null
              ? line.unitPriceOverridePaisa
              : variant.sellingPricePaisa;

          if (unitPricePaisa !== variant.sellingPricePaisa) {
            priceOverrides.push({
              variantId: variant.id,
              sku: variant.sku,
              catalogPricePaisa: variant.sellingPricePaisa.toString(),
              soldPricePaisa: unitPricePaisa.toString(),
            });
          }

          const lineGross = BigInt(line.quantity) * unitPricePaisa;
          if (line.discountPaisa < 0n || line.discountPaisa > lineGross) {
            throw new AppError(
              'INVALID_DISCOUNT',
              `Item discount for "${variant.sku}" exceeds line total.`,
            );
          }

          const lineTotalPaisa = lineGross - line.discountPaisa;
          subtotalPaisa += lineTotalPaisa;
          itemDiscountTotalPaisa += line.discountPaisa;

          preparedLines.push({
            id: variant.id, // used as deterministic key for discount allocation
            variantId: variant.id,
            sortOrder: line.sortOrder,
            skuSnapshot: variant.sku,
            productNameSnapshot: `${variant.design.name} (${variant.design.designCode})`,
            sizeSnapshot: variant.size.name,
            colorSnapshot: variant.color.name,
            quantity: line.quantity,
            unitPricePaisa,
            discountPaisa: line.discountPaisa,
            lineTotalPaisa,
          });
        }

        if (invoiceDiscountPaisa > subtotalPaisa) {
          throw new AppError('INVALID_DISCOUNT', 'Invoice-level discount cannot exceed subtotal.');
        }

        const grandTotalPaisa = subtotalPaisa - invoiceDiscountPaisa;
        let customer = null;
        let customerSnap = null;
        let posPaidDuePaisa = grandTotalPaisa;
        let creditAmountPaisa = 0n;
        let changeReturnedPaisa = 0n;
        let creditLimitOverridden = false;

        if (!customerId) {
          if (isCreditSale || advanceAppliedPaisa > 0n) {
            throw new AppError(
              'VALIDATION_ERROR',
              'A registered customer is required for credit sales or advance applications.',
            );
          }
          if (amountReceivedPaisa < grandTotalPaisa) {
            throw new AppError(
              'INSUFFICIENT_PAYMENT',
              `Cash received (${formatPaisaToPkr(amountReceivedPaisa)}) is less than payable total (${formatPaisaToPkr(grandTotalPaisa)}).`,
            );
          }
          posPaidDuePaisa = grandTotalPaisa;
          creditAmountPaisa = 0n;
          changeReturnedPaisa = amountReceivedPaisa - grandTotalPaisa;
        } else {
          customer = await tx.customer.findUnique({ where: { id: customerId } });
          if (!customer) {
            throw new AppError('NOT_FOUND', 'Selected customer was not found.');
          }
          if (!customer.isActive) {
            throw new AppError(
              'CUSTOMER_INACTIVE',
              `Customer "${customer.name}" is archived and cannot be selected for new sales.`,
            );
          }
          customerSnap = await computeCustomerSnapshotInTx(tx, customer.id);

          if (advanceAppliedPaisa > grandTotalPaisa) {
            throw new AppError(
              'VALIDATION_ERROR',
              'Advance applied cannot exceed sale grand total.',
            );
          }
          if (advanceAppliedPaisa > customerSnap.totalPaymentAdvancePaisa) {
            throw new AppError(
              'INSUFFICIENT_ADVANCE',
              `Advance applied (${formatPaisaToPkr(advanceAppliedPaisa)}) exceeds customer available payment advance (${formatPaisaToPkr(customerSnap.totalPaymentAdvancePaisa)}).`,
            );
          }

          const maxCashNeededPaisa = grandTotalPaisa - advanceAppliedPaisa;
          if (!isCreditSale && amountReceivedPaisa < maxCashNeededPaisa) {
            throw new AppError(
              'INSUFFICIENT_PAYMENT',
              `Cash received (${formatPaisaToPkr(amountReceivedPaisa)}) is less than remaining payable total (${formatPaisaToPkr(maxCashNeededPaisa)}).`,
            );
          }

          posPaidDuePaisa =
            amountReceivedPaisa >= maxCashNeededPaisa ? maxCashNeededPaisa : amountReceivedPaisa;
          changeReturnedPaisa = amountReceivedPaisa - posPaidDuePaisa;
          creditAmountPaisa = grandTotalPaisa - posPaidDuePaisa;

          const newInvoiceExposurePaisa = creditAmountPaisa - advanceAppliedPaisa;
          const projectedInvoiceExposurePaisa =
            customerSnap.totalInvoiceDuePaisa + newInvoiceExposurePaisa;

          if (
            newInvoiceExposurePaisa > 0n &&
            customer.creditLimitPaisa !== null &&
            projectedInvoiceExposurePaisa > customer.creditLimitPaisa
          ) {
            if (!overrideCreditLimit || !creditLimitOverrideReason) {
              throw new AppError(
                'CREDIT_LIMIT_EXCEEDED',
                `Sale exceeds credit limit (${formatPaisaToPkr(customer.creditLimitPaisa)}): projected invoice due would be ${formatPaisaToPkr(projectedInvoiceExposurePaisa)}.`,
              );
            }
            creditLimitOverridden = true;
          }
        }

        const discountAllocMap = allocateInvoiceDiscountDeterministically(
          preparedLines,
          invoiceDiscountPaisa,
        );

        // Generate Sale ID and POS invoice number BEFORE creating StockMovements referencing Sale ID
        const saleId = crypto.randomUUID();
        const invoiceNo = await allocateSaleInvoiceNumber(tx);

        let saleKnownCogsPaisa = 0n;
        let saleUnknownCostUnits = 0;
        const itemsWithSlices = [];

        for (const line of preparedLines) {
          const allocatedInvDiscount = discountAllocMap.get(line.id) ?? 0n;
          const finalLineNetPaisa = line.lineTotalPaisa - allocatedInvDiscount;

          const fifo = await consumeStockFifo(tx, {
            variantId: line.variantId,
            quantity: line.quantity,
            movementType: 'STOCK_OUT',
            reason: `POS Sale ${invoiceNo}`,
            referenceType: 'SALE',
            referenceId: saleId,
            actor: validActor,
          });

          const sliceQtySum = fifo.consumedSlices.reduce((s, sl) => s + sl.quantity, 0);
          if (sliceQtySum !== line.quantity) {
            throw new AppError('RECONCILIATION_ERROR', 'FIFO consumed slice quantity mismatch.');
          }

          saleKnownCogsPaisa += fifo.knownCostTotalPaisa;
          saleUnknownCostUnits += fifo.unknownCostUnits;

          itemsWithSlices.push({
            line,
            allocatedInvDiscount,
            finalLineNetPaisa,
            knownCogsPaisa: fifo.knownCostTotalPaisa,
            unknownCostUnits: fifo.unknownCostUnits,
            slices: fifo.consumedSlices,
          });
        }

        await tx.sale.create({
          data: {
            id: saleId,
            invoiceNo,
            clientRequestId,
            requestHash,
            customerId,
            status: 'COMPLETED',
            subtotalPaisa,
            itemDiscountTotalPaisa,
            invoiceDiscountPaisa,
            grandTotalPaisa,
            creditAmountPaisa,
            knownCogsPaisa: saleKnownCogsPaisa,
            unknownCostUnits: saleUnknownCostUnits,
            notes,
            actorId: validActor.actorId,
            actorName: validActor.actorName,
          },
        });

        for (const entry of itemsWithSlices) {
          const saleItem = await tx.saleItem.create({
            data: {
              saleId,
              variantId: entry.line.variantId,
              sortOrder: entry.line.sortOrder,
              skuSnapshot: entry.line.skuSnapshot,
              productNameSnapshot: entry.line.productNameSnapshot,
              sizeSnapshot: entry.line.sizeSnapshot,
              colorSnapshot: entry.line.colorSnapshot,
              quantity: entry.line.quantity,
              unitPricePaisa: entry.line.unitPricePaisa,
              discountPaisa: entry.line.discountPaisa,
              lineTotalPaisa: entry.line.lineTotalPaisa,
              allocatedInvoiceDiscountPaisa: entry.allocatedInvDiscount,
              finalLineNetPaisa: entry.finalLineNetPaisa,
              knownCogsPaisa: entry.knownCogsPaisa,
              unknownCostUnits: entry.unknownCostUnits,
            },
          });

          for (const sl of entry.slices) {
            await tx.saleItemCostSlice.create({
              data: {
                saleItemId: saleItem.id,
                variantId: entry.line.variantId,
                batchId: sl.batchId,
                movementId: sl.movementId,
                quantity: sl.quantity,
                costStatus: sl.costStatus,
                unitCostPaisa: sl.unitCostPaisa !== null ? BigInt(sl.unitCostPaisa) : null,
              },
            });
          }
        }

        if (!customerId || posPaidDuePaisa > 0n) {
          await tx.salePayment.create({
            data: {
              saleId,
              method: 'CASH',
              status: 'PAID',
              amountDuePaisa: posPaidDuePaisa,
              amountReceivedPaisa,
              changeReturnedPaisa,
              actorId: validActor.actorId,
              actorName: validActor.actorName,
            },
          });
        }

        if (posPaidDuePaisa > 0n) {
          await recordAutoCashMovementIfOpenInTx(tx, {
            direction: 'IN',
            category: 'POS_SALE_CASH',
            amountPaisa: posPaidDuePaisa,
            reason: `POS cash sale ${invoiceNo}`,
            referenceType: 'Sale',
            referenceId: saleId,
            actor: validActor,
          });
        }

        if (customerId) {
          if (grandTotalPaisa > 0n) {
            await appendCustomerLedgerEntryInTx(tx, {
              customerId,
              entryType: 'CREDIT_SALE',
              referenceType: 'SALE',
              referenceId: saleId,
              debitPaisa: grandTotalPaisa,
              description: `POS Sale ${invoiceNo}`,
              actor: validActor,
            });
          }
          if (posPaidDuePaisa > 0n) {
            await appendCustomerLedgerEntryInTx(tx, {
              customerId,
              entryType: 'POS_PAYMENT',
              referenceType: 'SALE',
              referenceId: saleId,
              creditPaisa: posPaidDuePaisa,
              description: `POS cash paid on ${invoiceNo}`,
              actor: validActor,
            });
          }
          if (advanceAppliedPaisa > 0n) {
            await applyPaymentAdvanceToSaleInTx(tx, {
              customerId,
              targetSaleId: saleId,
              amountPaisa: advanceAppliedPaisa,
              actor: validActor,
            });
          }
          if (creditLimitOverridden) {
            await recordAudit(tx, {
              actorId: validActor.actorId,
              actorName: validActor.actorName,
              action: 'CREDIT_LIMIT_OVERRIDE',
              entityType: 'Customer',
              entityId: customerId,
              after: {
                saleId,
                invoiceNo,
                creditLimitPaisa: customer.creditLimitPaisa.toString(),
                creditAmountPaisa: creditAmountPaisa.toString(),
                advanceAppliedPaisa: advanceAppliedPaisa.toString(),
                reason: creditLimitOverrideReason,
              },
            });
          }
          await assertCustomerReconciliationInTx(tx, customerId);
        }

        await recordAudit(tx, {
          actorId: validActor.actorId,
          actorName: validActor.actorName,
          action: 'POS_SALE_COMPLETE',
          entityType: 'Sale',
          entityId: saleId,
          after: {
            invoiceNo,
            customerId,
            grandTotalPaisa: grandTotalPaisa.toString(),
            creditAmountPaisa: creditAmountPaisa.toString(),
            advanceAppliedPaisa: advanceAppliedPaisa.toString(),
            amountReceivedPaisa: amountReceivedPaisa.toString(),
            changeReturnedPaisa: changeReturnedPaisa.toString(),
            knownCogsPaisa: saleKnownCogsPaisa.toString(),
            unknownCostUnits: saleUnknownCostUnits,
            itemCount: itemsWithSlices.length,
            ...(priceOverrides.length > 0 ? { priceOverrides } : {}),
          },
        });

        const fullSale = await tx.sale.findUnique({
          where: { id: saleId },
          include: INCLUDE_FULL_SALE,
        });

        return {
          sale: serializeSale(fullSale),
          idempotentReplay: false,
        };
      }),
    );
  } catch (err) {
    if (clientRequestId && isIdempotencyUniqueError(err)) {
      const committed = await prisma.sale.findUnique({
        where: { clientRequestId },
        include: INCLUDE_FULL_SALE,
      });
      if (committed) {
        if (committed.requestHash !== requestHash) {
          throw new AppError(
            'IDEMPOTENCY_KEY_REUSE',
            'This checkout idempotency key was already used with different cart or payment details.',
          );
        }
        return { sale: serializeSale(committed), idempotentReplay: true };
      }
    }
    throw err;
  }
}

async function posLookupBarcode(prisma, input) {
  const res = await lookupBarcode(prisma, input);
  if (res.status !== 'FOUND_ACTIVE' || !res.variant) {
    return { ...res, availableQty: 0 };
  }

  const agg = await prisma.stockBatch.aggregate({
    where: { variantId: res.variant.id, remainingQty: { gt: 0 } },
    _sum: { remainingQty: true },
  });

  return {
    ...res,
    availableQty: agg._sum.remainingQty ?? 0,
  };
}

const listSalesSchema = z.object({
  limit: z.number().int().min(1).max(100).optional().default(25),
  cursor: z
    .object({
      createdAt: z.string().datetime(),
      id: z.string().min(1),
    })
    .nullable()
    .optional(),
  search: z.string().trim().max(120).optional(),
});

async function listSales(prisma, input = {}) {
  const parsed = listSalesSchema.parse(input);
  const limit = parsed.limit;

  const where = {
    ...(parsed.search
      ? {
          OR: [
            { invoiceNo: { contains: parsed.search } },
            { items: { some: { skuSnapshot: { contains: parsed.search } } } },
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

  const rows = await prisma.sale.findMany({
    where,
    include: INCLUDE_FULL_SALE,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
  });

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const items = pageRows.map(serializeSale);
  const last = items[items.length - 1];

  return {
    items,
    nextCursor: hasMore && last ? { createdAt: last.createdAt, id: last.id } : null,
  };
}

const getSaleSchema = z.object({
  id: z.string().trim().min(1),
});

async function getSale(prisma, input) {
  const parsed = getSaleSchema.parse(input);
  const row = await prisma.sale.findUnique({
    where: { id: parsed.id },
    include: INCLUDE_FULL_SALE,
  });
  if (!row) {
    throw new AppError('NOT_FOUND', 'Sale invoice was not found.');
  }
  return serializeSale(row);
}

module.exports = {
  consolidateCartItems,
  computeCheckoutRequestHash,
  createSale,
  posLookupBarcode,
  listSales,
  getSale,
};
