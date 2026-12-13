const crypto = require('crypto');
const { z } = require('zod');
const { AppError } = require('../utils/errors.cjs');
const { parsePkrToPaisa, formatPaisaToPkr } = require('../utils/currency.cjs');
const { recordAudit } = require('./audit.service.cjs');
const { recordAutoCashMovementIfOpenInTx } = require('./cash.service.cjs');
const { requireActor, runStockTxWithRetry } = require('./inventory.service.cjs');

const PAYMENT_METHODS = ['CASH', 'BANK_TRANSFER', 'CHEQUE'];
const LEDGER_ENTRY_TYPES = [
  'PURCHASE_INVOICE',
  'PURCHASE_VOID',
  'SUPPLIER_PAYMENT',
  'PAYMENT_REVERSAL',
  'PURCHASE_RETURN_CREDIT',
  'ADVANCE_REFUND',
];

function isIdempotencyUniqueError(err, tableHint) {
  if (!err || typeof err !== 'object' || err.code !== 'P2002') {
    return false;
  }
  const fields = err.meta?.driverAdapterError?.cause?.constraint?.fields;
  if (Array.isArray(fields)) {
    return fields.length === 1 && fields[0] === 'clientRequestId';
  }
  const msg = String(err.meta?.driverAdapterError?.cause?.originalMessage ?? err.message ?? '');
  return (
    msg.includes('clientRequestId') ||
    (tableHint ? msg.includes(`${tableHint}_clientRequestId_key`) : false)
  );
}

async function allocateSequenceNumber(tx, sequenceName, prefix) {
  await tx.$executeRawUnsafe(
    `INSERT OR IGNORE INTO "DocumentSequence" ("name", "nextValue") VALUES ('${sequenceName}', 0);`,
  );
  const rows = await tx.$queryRawUnsafe(
    `UPDATE "DocumentSequence" SET "nextValue" = "nextValue" + 1 WHERE "name" = '${sequenceName}' RETURNING "nextValue";`,
  );
  const seq = Number(rows?.[0]?.nextValue ?? 0);
  if (!Number.isInteger(seq) || seq < 1) {
    throw new AppError('INTERNAL_ERROR', `Failed to allocate ${sequenceName} number.`);
  }
  return `${prefix}-${String(seq).padStart(6, '0')}`;
}

function sha256Canonical(obj) {
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

function parsePositivePaisa(raw, fieldLabel) {
  const paisa = parsePkrToPaisa(raw);
  if (paisa <= 0n) {
    throw new AppError('VALIDATION_ERROR', `${fieldLabel} must be greater than zero.`);
  }
  return paisa;
}

/**
 * Computes all 6 authoritative financial quantities for a supplier inside a transaction
 * directly from immutable source records:
 *   1. InvoiceRemainingDue(inv) for every CONFIRMED invoice
 *   2. AvailablePaymentAdvance(p) (= UnallocatedReversible(p))
 *   3. AvailableReturnCredit(r)
 *   4. NetSupplierPayable = SUM(InvoiceRemainingDue) - SUM(AvailablePaymentAdvance) - SUM(AvailableReturnCredit)
 *   5. LedgerPayableBalance = SUM(creditPaisa) - SUM(debitPaisa)
 *   6. RunningPayableBalance (last ledger entry)
 */
async function computeSupplierSnapshotInTx(tx, supplierId) {
  const [invoices, payments, returns, ledgerEntries] = await Promise.all([
    tx.purchaseInvoice.findMany({
      where: { supplierId, status: 'CONFIRMED' },
      orderBy: [{ confirmedAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      include: {
        supplierAllocations: { include: { reversals: true } },
        advanceApplications: { include: { reversals: true } },
        returnCreditAllocs: { include: { reversals: true } },
      },
    }),
    tx.supplierPayment.findMany({
      where: { supplierId },
      orderBy: [{ paidAt: 'asc' }, { id: 'asc' }],
      include: {
        allocations: { include: { reversals: true } },
        reversals: true,
        advanceApplications: { include: { reversals: true } },
        advanceRefunds: true,
      },
    }),
    tx.purchaseReturn.findMany({
      where: { supplierId },
      orderBy: [{ returnedAt: 'asc' }, { id: 'asc' }],
      include: {
        creditAllocations: { include: { reversals: true } },
        advanceRefunds: true,
      },
    }),
    tx.supplierLedgerEntry.findMany({
      where: { supplierId },
      orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    }),
  ]);

  const invoiceSummaries = new Map();
  let totalInvoiceDuePaisa = 0n;

  for (const inv of invoices) {
    let netPaymentAllocPaisa = 0n;
    for (const a of inv.supplierAllocations) {
      const revSum = a.reversals.reduce((acc, r) => acc + r.reversedPaisa, 0n);
      if (revSum > a.allocatedPaisa) {
        throw new AppError(
          'RECONCILIATION_ERROR',
          `Payment allocation reversal exceeds original allocation on invoice ${inv.invoiceNo ?? inv.id}.`,
        );
      }
      netPaymentAllocPaisa += a.allocatedPaisa - revSum;
    }

    let netAdvanceAppPaisa = 0n;
    for (const app of inv.advanceApplications) {
      const revSum = app.reversals.reduce((acc, r) => acc + r.reversedPaisa, 0n);
      if (revSum > app.appliedPaisa) {
        throw new AppError(
          'RECONCILIATION_ERROR',
          `Advance application reversal exceeds original application on invoice ${inv.invoiceNo ?? inv.id}.`,
        );
      }
      netAdvanceAppPaisa += app.appliedPaisa - revSum;
    }

    let netReturnCreditAllocPaisa = 0n;
    for (const ra of inv.returnCreditAllocs) {
      const revSum = ra.reversals.reduce((acc, r) => acc + r.reversedPaisa, 0n);
      if (revSum > ra.allocatedPaisa) {
        throw new AppError(
          'RECONCILIATION_ERROR',
          `Return credit allocation reversal exceeds original allocation on invoice ${inv.invoiceNo ?? inv.id}.`,
        );
      }
      netReturnCreditAllocPaisa += ra.allocatedPaisa - revSum;
    }

    const totalSettledPaisa = netPaymentAllocPaisa + netAdvanceAppPaisa + netReturnCreditAllocPaisa;
    const remainingDuePaisa = inv.grandTotalPaisa - totalSettledPaisa;
    if (remainingDuePaisa < 0n) {
      throw new AppError(
        'RECONCILIATION_ERROR',
        `Invoice ${inv.invoiceNo ?? inv.id} is over-settled (${remainingDuePaisa.toString()} paisa).`,
      );
    }

    totalInvoiceDuePaisa += remainingDuePaisa;
    invoiceSummaries.set(inv.id, {
      id: inv.id,
      invoiceNo: inv.invoiceNo ?? inv.id,
      supplierInvoiceNo: inv.supplierInvoiceNo ?? null,
      invoiceDate: inv.invoiceDate.toISOString(),
      confirmedAt: inv.confirmedAt ? inv.confirmedAt.toISOString() : null,
      grandTotalPaisa: inv.grandTotalPaisa,
      netPaymentAllocPaisa,
      netAdvanceAppPaisa,
      netReturnCreditAllocPaisa,
      totalSettledPaisa,
      remainingDuePaisa,
    });
  }

  const paymentSummaries = new Map();
  let totalAvailableAdvancePaisa = 0n;

  for (const p of payments) {
    const initialAllocSum = p.allocations.reduce((acc, a) => acc + a.allocatedPaisa, 0n);
    if (p.unallocatedPaisa !== p.amountPaisa - initialAllocSum) {
      throw new AppError(
        'RECONCILIATION_ERROR',
        `Payment ${p.paymentNo} unallocatedPaisa does not match amountPaisa - initial allocations.`,
      );
    }

    let totalReversalsPaisa = 0n;
    let priorUnallocatedReversalsPaisa = 0n;
    for (const rev of p.reversals) {
      totalReversalsPaisa += rev.reversalAmountPaisa;
      priorUnallocatedReversalsPaisa += rev.unallocatedReversedPaisa;
    }
    if (totalReversalsPaisa > p.amountPaisa) {
      throw new AppError(
        'RECONCILIATION_ERROR',
        `Cumulative reversals exceed original payment ${p.paymentNo}.`,
      );
    }

    let netAdvanceAppsPaisa = 0n;
    for (const app of p.advanceApplications) {
      const revSum = app.reversals.reduce((acc, r) => acc + r.reversedPaisa, 0n);
      if (revSum > app.appliedPaisa) {
        throw new AppError(
          'RECONCILIATION_ERROR',
          `Advance application reversal exceeds original application for payment ${p.paymentNo}.`,
        );
      }
      netAdvanceAppsPaisa += app.appliedPaisa - revSum;
    }

    const totalAdvanceRefundsPaisa = p.advanceRefunds.reduce((acc, r) => acc + r.amountPaisa, 0n);
    const availableAdvancePaisa =
      p.unallocatedPaisa -
      netAdvanceAppsPaisa -
      totalAdvanceRefundsPaisa -
      priorUnallocatedReversalsPaisa;

    if (availableAdvancePaisa < 0n) {
      throw new AppError(
        'RECONCILIATION_ERROR',
        `Available advance for payment ${p.paymentNo} is negative (${availableAdvancePaisa.toString()}).`,
      );
    }

    let netActiveAllocationsPaisa = 0n;
    const allocationMap = new Map();
    for (const a of p.allocations) {
      const revSum = a.reversals.reduce((acc, r) => acc + r.reversedPaisa, 0n);
      const remainingAllocatedPaisa = a.allocatedPaisa - revSum;
      netActiveAllocationsPaisa += remainingAllocatedPaisa;
      allocationMap.set(a.id, {
        id: a.id,
        purchaseInvoiceId: a.purchaseInvoiceId,
        allocatedPaisa: a.allocatedPaisa,
        reversedPaisa: revSum,
        remainingAllocatedPaisa,
      });
    }

    totalAvailableAdvancePaisa += availableAdvancePaisa;
    paymentSummaries.set(p.id, {
      id: p.id,
      paymentNo: p.paymentNo,
      type: p.type,
      method: p.method,
      amountPaisa: p.amountPaisa,
      unallocatedPaisa: p.unallocatedPaisa,
      netAdvanceAppsPaisa,
      totalAdvanceRefundsPaisa,
      priorUnallocatedReversalsPaisa,
      availableAdvancePaisa,
      unallocatedReversiblePaisa: availableAdvancePaisa,
      totalReversalsPaisa,
      netActiveAllocationsPaisa,
      maxReversiblePaisa: netActiveAllocationsPaisa + availableAdvancePaisa,
      allocations: allocationMap,
      paidAt: p.paidAt.toISOString(),
    });
  }

  const returnSummaries = new Map();
  let totalAvailableReturnCreditPaisa = 0n;

  for (const r of returns) {
    let netReturnCreditAllocsPaisa = 0n;
    for (const a of r.creditAllocations) {
      const revSum = a.reversals.reduce((acc, rev) => acc + rev.reversedPaisa, 0n);
      if (revSum > a.allocatedPaisa) {
        throw new AppError(
          'RECONCILIATION_ERROR',
          `Return credit allocation reversal exceeds original allocation for return ${r.returnNo}.`,
        );
      }
      netReturnCreditAllocsPaisa += a.allocatedPaisa - revSum;
    }

    const totalReturnCreditRefundsPaisa = r.advanceRefunds.reduce((acc, ref) => acc + ref.amountPaisa, 0n);
    const availableCreditPaisa =
      r.supplierCreditPaisa - netReturnCreditAllocsPaisa - totalReturnCreditRefundsPaisa;

    if (availableCreditPaisa < 0n) {
      throw new AppError(
        'RECONCILIATION_ERROR',
        `Available return credit for ${r.returnNo} is negative (${availableCreditPaisa.toString()}).`,
      );
    }

    totalAvailableReturnCreditPaisa += availableCreditPaisa;
    returnSummaries.set(r.id, {
      id: r.id,
      returnNo: r.returnNo,
      originalPurchaseInvoiceId: r.originalPurchaseInvoiceId,
      totalReturnValuePaisa: r.totalReturnValuePaisa,
      supplierCreditPaisa: r.supplierCreditPaisa,
      cashRefundPaisa: r.cashRefundPaisa,
      netReturnCreditAllocsPaisa,
      totalReturnCreditRefundsPaisa,
      availableCreditPaisa,
      returnedAt: r.returnedAt.toISOString(),
    });
  }

  let totalCreditsPaisa = 0n;
  let totalDebitsPaisa = 0n;
  let runningCheckPaisa = 0n;
  for (const e of ledgerEntries) {
    totalCreditsPaisa += e.creditPaisa;
    totalDebitsPaisa += e.debitPaisa;
    runningCheckPaisa = runningCheckPaisa + e.creditPaisa - e.debitPaisa;
    if (e.runningPayablePaisa !== runningCheckPaisa) {
      throw new AppError(
        'RECONCILIATION_ERROR',
        `Supplier ledger runningPayablePaisa mismatch at entry ${e.id}.`,
      );
    }
  }

  const ledgerPayableBalancePaisa = totalCreditsPaisa - totalDebitsPaisa;
  const computedNetPayablePaisa =
    totalInvoiceDuePaisa - totalAvailableAdvancePaisa - totalAvailableReturnCreditPaisa;
  const lastRunningPayablePaisa =
    ledgerEntries.length > 0 ? ledgerEntries[ledgerEntries.length - 1].runningPayablePaisa : 0n;

  return {
    supplierId,
    invoiceSummaries,
    paymentSummaries,
    returnSummaries,
    totalInvoiceDuePaisa,
    totalAvailableAdvancePaisa,
    totalAvailableReturnCreditPaisa,
    computedNetPayablePaisa,
    totalCreditsPaisa,
    totalDebitsPaisa,
    ledgerPayableBalancePaisa,
    lastRunningPayablePaisa,
    ledgerEntryCount: ledgerEntries.length,
    isReconciled:
      ledgerPayableBalancePaisa === computedNetPayablePaisa &&
      ledgerPayableBalancePaisa === lastRunningPayablePaisa,
  };
}

/**
 * Appends an immutable SupplierLedgerEntry with duplicate-event protection and exact running balance.
 */
async function appendSupplierLedgerEntryInTx(
  tx,
  { supplierId, entryType, referenceType, referenceId, debitPaisa = 0n, creditPaisa = 0n, description, occurredAt, actor },
) {
  if ((debitPaisa > 0n && creditPaisa > 0n) || (debitPaisa === 0n && creditPaisa === 0n)) {
    throw new AppError('RECONCILIATION_ERROR', 'Ledger entry must have exactly one positive debit or credit.');
  }

  // Prevent duplicate ledger postings for the same financial event
  const existing = await tx.supplierLedgerEntry.findFirst({
    where: { supplierId, entryType, referenceType, referenceId },
    select: { id: true },
  });
  if (existing) {
    throw new AppError(
      'DUPLICATE_LEDGER_ENTRY',
      `Duplicate supplier ledger entry prevented for ${entryType} (${referenceType}:${referenceId}).`,
    );
  }

  const lastEntry = await tx.supplierLedgerEntry.findFirst({
    where: { supplierId },
    orderBy: [{ occurredAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
    select: { runningPayablePaisa: true },
  });

  const prevBalance = lastEntry ? lastEntry.runningPayablePaisa : 0n;
  const runningPayablePaisa = prevBalance + creditPaisa - debitPaisa;

  return tx.supplierLedgerEntry.create({
    data: {
      supplierId,
      entryType,
      referenceType,
      referenceId,
      debitPaisa,
      creditPaisa,
      runningPayablePaisa,
      description,
      occurredAt: occurredAt ?? new Date(),
      actorId: actor.actorId,
      actorName: actor.actorName,
    },
  });
}

async function assertSupplierReconciledInTx(tx, supplierId) {
  const snap = await computeSupplierSnapshotInTx(tx, supplierId);
  if (!snap.isReconciled) {
    throw new AppError(
      'RECONCILIATION_ERROR',
      `Supplier ${supplierId} failed ledger reconciliation: ledger=${snap.ledgerPayableBalancePaisa.toString()} vs computed=${snap.computedNetPayablePaisa.toString()}.`,
    );
  }
  return snap;
}

function serializeSupplierPayment(row) {
  const allocations = (row.allocations ?? []).map((a) => {
    const revSum = (a.reversals ?? []).reduce((acc, r) => acc + r.reversedPaisa, 0n);
    const remaining = a.allocatedPaisa - revSum;
    return {
      id: a.id,
      purchaseInvoiceId: a.purchaseInvoiceId,
      invoiceNo: a.purchaseInvoice?.invoiceNo ?? a.purchaseInvoiceId,
      allocatedPaisa: a.allocatedPaisa.toString(),
      allocatedDisplay: formatPaisaToPkr(a.allocatedPaisa),
      reversedPaisa: revSum.toString(),
      reversedDisplay: formatPaisaToPkr(revSum),
      remainingAllocatedPaisa: remaining.toString(),
      remainingAllocatedDisplay: formatPaisaToPkr(remaining),
      createdAt: a.createdAt.toISOString(),
    };
  });

  const reversals = (row.reversals ?? []).map((rev) => ({
    id: rev.id,
    reversalNo: rev.reversalNo,
    reversalAmountPaisa: rev.reversalAmountPaisa.toString(),
    reversalAmountDisplay: formatPaisaToPkr(rev.reversalAmountPaisa),
    unallocatedReversedPaisa: rev.unallocatedReversedPaisa.toString(),
    unallocatedReversedDisplay: formatPaisaToPkr(rev.unallocatedReversedPaisa),
    reason: rev.reason,
    reversedAt: rev.reversedAt.toISOString(),
    actorId: rev.actorId,
    actorName: rev.actorName,
  }));

  return {
    id: row.id,
    paymentNo: row.paymentNo,
    supplierId: row.supplierId,
    supplierCode: row.supplier?.supplierCode ?? null,
    supplierName: row.supplier?.name ?? null,
    type: row.type,
    method: row.method,
    amountPaisa: row.amountPaisa.toString(),
    amountDisplay: formatPaisaToPkr(row.amountPaisa),
    unallocatedPaisa: row.unallocatedPaisa.toString(),
    unallocatedDisplay: formatPaisaToPkr(row.unallocatedPaisa),
    referenceNo: row.referenceNo ?? null,
    notes: row.notes ?? null,
    paidAt: row.paidAt.toISOString(),
    actorId: row.actorId,
    actorName: row.actorName,
    allocations,
    reversals,
    createdAt: row.createdAt.toISOString(),
  };
}

const PAYMENT_INCLUDE = {
  supplier: { select: { id: true, supplierCode: true, name: true } },
  allocations: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: {
      purchaseInvoice: { select: { id: true, invoiceNo: true } },
      reversals: true,
    },
  },
  reversals: {
    orderBy: [{ reversedAt: 'asc' }, { id: 'asc' }],
  },
};

// ---------------------------------------------------------------------------
// 1. Record Supplier Payment (INVOICE_PAYMENT or ADVANCE)
// ---------------------------------------------------------------------------

const recordPaymentSchema = z.object({
  clientRequestId: z.string().trim().min(1).max(120).optional(),
  supplierId: z.string().trim().min(1),
  type: z.enum(['INVOICE_PAYMENT', 'ADVANCE']).optional().default('INVOICE_PAYMENT'),
  method: z.enum(PAYMENT_METHODS).optional().default('CASH'),
  amountPkr: z.string().trim().min(1).max(40),
  allocationMode: z.enum(['AUTO_FIFO', 'MANUAL', 'UNALLOCATED_ADVANCE']).optional().default('AUTO_FIFO'),
  allocations: z
    .array(
      z.object({
        purchaseInvoiceId: z.string().trim().min(1),
        amountPkr: z.string().trim().min(1).max(40),
      }),
    )
    .optional(),
  referenceNo: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(300).nullable().optional(),
  paidAt: z.string().datetime().optional(),
});

async function recordSupplierPayment(prisma, input, actor, options = {}) {
  const validActor = requireActor(actor);
  const parsed = recordPaymentSchema.parse(input);
  const amountPaisa = parsePositivePaisa(parsed.amountPkr, 'Payment amount');

  const effectiveMode = parsed.type === 'ADVANCE' ? 'UNALLOCATED_ADVANCE' : parsed.allocationMode;
  const normalizedManualAllocs = (parsed.allocations ?? []).map((a) => ({
    purchaseInvoiceId: a.purchaseInvoiceId,
    amountPaisa: parsePositivePaisa(a.amountPkr, 'Allocation amount'),
  }));

  if (effectiveMode === 'UNALLOCATED_ADVANCE' && normalizedManualAllocs.length > 0) {
    throw new AppError('VALIDATION_ERROR', 'Advance payments cannot include manual invoice allocations.');
  }

  const requestHash = parsed.clientRequestId
    ? sha256Canonical({
        supplierId: parsed.supplierId,
        type: parsed.type,
        method: parsed.method,
        amountPaisa: amountPaisa.toString(),
        allocationMode: effectiveMode,
        allocations: normalizedManualAllocs.map((a) => ({
          purchaseInvoiceId: a.purchaseInvoiceId,
          amountPaisa: a.amountPaisa.toString(),
        })),
        referenceNo: parsed.referenceNo ?? null,
        notes: parsed.notes ?? null,
      })
    : null;

  return runStockTxWithRetry(async () => {
    try {
      return await prisma.$transaction(async (tx) => {
        if (parsed.clientRequestId) {
          const existing = await tx.supplierPayment.findUnique({
            where: { clientRequestId: parsed.clientRequestId },
            include: PAYMENT_INCLUDE,
          });
          if (existing) {
            if (existing.requestHash !== requestHash) {
              throw new AppError(
                'IDEMPOTENCY_KEY_REUSE',
                'This clientRequestId was already used with a different payment payload.',
              );
            }
            return { payment: serializeSupplierPayment(existing), idempotentReplay: true };
          }
        }

        const supplier = await tx.supplier.findUnique({ where: { id: parsed.supplierId } });
        if (!supplier) {
          throw new AppError('NOT_FOUND', 'Supplier was not found.');
        }
        if (!supplier.isActive) {
          throw new AppError('SUPPLIER_ARCHIVED', 'Cannot record a payment for an archived supplier.');
        }

        const snap = await computeSupplierSnapshotInTx(tx, supplier.id);
        const plannedAllocations = [];
        let allocatedTotalPaisa = 0n;

        if (effectiveMode === 'MANUAL') {
          const seenInvoices = new Set();
          for (const item of normalizedManualAllocs) {
            if (seenInvoices.has(item.purchaseInvoiceId)) {
              throw new AppError('VALIDATION_ERROR', 'Duplicate purchaseInvoiceId in manual allocations.');
            }
            seenInvoices.add(item.purchaseInvoiceId);

            const inv = snap.invoiceSummaries.get(item.purchaseInvoiceId);
            if (!inv) {
              throw new AppError(
                'INVALID_INVOICE_ALLOCATION',
                'Target purchase invoice is not a confirmed invoice belonging to this supplier.',
              );
            }
            if (item.amountPaisa > inv.remainingDuePaisa) {
              throw new AppError(
                'OVER_ALLOCATION',
                `Allocation exceeds remaining due on invoice ${inv.invoiceNo}.`,
              );
            }
            plannedAllocations.push({
              purchaseInvoiceId: item.purchaseInvoiceId,
              allocatedPaisa: item.amountPaisa,
            });
            allocatedTotalPaisa += item.amountPaisa;
          }
          if (allocatedTotalPaisa > amountPaisa) {
            throw new AppError('OVER_ALLOCATION', 'Total invoice allocations exceed payment amount.');
          }
        } else if (effectiveMode === 'AUTO_FIFO') {
          let remainingToAllocate = amountPaisa;
          for (const inv of snap.invoiceSummaries.values()) {
            if (remainingToAllocate <= 0n) break;
            if (inv.remainingDuePaisa <= 0n) continue;
            const take =
              inv.remainingDuePaisa < remainingToAllocate ? inv.remainingDuePaisa : remainingToAllocate;
            plannedAllocations.push({
              purchaseInvoiceId: inv.id,
              allocatedPaisa: take,
            });
            allocatedTotalPaisa += take;
            remainingToAllocate -= take;
          }
        }

        const unallocatedPaisa = amountPaisa - allocatedTotalPaisa;
        if (parsed.type === 'ADVANCE' && unallocatedPaisa !== amountPaisa) {
          throw new AppError('VALIDATION_ERROR', 'ADVANCE payment must be 100% unallocated.');
        }

        const paymentNo = await allocateSequenceNumber(tx, 'SUPPLIER_PAYMENT', 'SPAY');
        const paidAt = parsed.paidAt ? new Date(parsed.paidAt) : new Date();

        const created = await tx.supplierPayment.create({
          data: {
            paymentNo,
            clientRequestId: parsed.clientRequestId ?? null,
            requestHash,
            supplierId: supplier.id,
            type: parsed.type,
            method: parsed.method,
            amountPaisa,
            unallocatedPaisa,
            referenceNo: parsed.referenceNo?.trim() || null,
            notes: parsed.notes?.trim() || null,
            paidAt,
            actorId: validActor.actorId,
            actorName: validActor.actorName,
          },
        });

        for (const alloc of plannedAllocations) {
          await tx.supplierPaymentAllocation.create({
            data: {
              supplierPaymentId: created.id,
              purchaseInvoiceId: alloc.purchaseInvoiceId,
              supplierId: supplier.id,
              allocatedPaisa: alloc.allocatedPaisa,
            },
          });
        }

        await appendSupplierLedgerEntryInTx(tx, {
          supplierId: supplier.id,
          entryType: 'SUPPLIER_PAYMENT',
          referenceType: 'SupplierPayment',
          referenceId: created.id,
          debitPaisa: amountPaisa,
          creditPaisa: 0n,
          description:
            parsed.type === 'ADVANCE'
              ? `Supplier advance deposit ${paymentNo} (${parsed.method})`
              : `Supplier payment ${paymentNo} (${parsed.method})`,
          occurredAt: paidAt,
          actor: validActor,
        });

        if (parsed.method === 'CASH') {
          await recordAutoCashMovementIfOpenInTx(tx, {
            direction: 'OUT',
            category: 'SUPPLIER_PAYMENT_CASH',
            amountPaisa,
            reason: `Supplier cash payment ${paymentNo} (${supplier.name})`,
            referenceType: 'SupplierPayment',
            referenceId: created.id,
            occurredAt: paidAt,
            actor: validActor,
          });
        }

        if (typeof options._testHookAfterWrite === 'function') {
          await options._testHookAfterWrite(tx);
        }

        await assertSupplierReconciledInTx(tx, supplier.id);

        const full = await tx.supplierPayment.findUniqueOrThrow({
          where: { id: created.id },
          include: PAYMENT_INCLUDE,
        });

        await recordAudit(tx, {
          actorId: validActor.actorId,
          actorName: validActor.actorName,
          action: 'SUPPLIER_PAYMENT_CREATE',
          entityType: 'SupplierPayment',
          entityId: created.id,
          after: {
            paymentNo,
            supplierId: supplier.id,
            type: parsed.type,
            method: parsed.method,
            amountPaisa: amountPaisa.toString(),
            unallocatedPaisa: unallocatedPaisa.toString(),
            allocationCount: plannedAllocations.length,
          },
        });

        return { payment: serializeSupplierPayment(full), idempotentReplay: false };
      });
    } catch (err) {
      if (parsed.clientRequestId && isIdempotencyUniqueError(err, 'SupplierPayment')) {
        const existing = await prisma.supplierPayment.findUnique({
          where: { clientRequestId: parsed.clientRequestId },
          include: PAYMENT_INCLUDE,
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw new AppError(
              'IDEMPOTENCY_KEY_REUSE',
              'This clientRequestId was already used with a different payment payload.',
            );
          }
          return { payment: serializeSupplierPayment(existing), idempotentReplay: true };
        }
      }
      throw err;
    }
  });
}

// ---------------------------------------------------------------------------
// 2. Reverse Supplier Payment (Full or Partial)
// ---------------------------------------------------------------------------

const reversePaymentSchema = z.object({
  clientRequestId: z.string().trim().min(1).max(120).optional(),
  paymentId: z.string().trim().min(1),
  reason: z.string().trim().min(1, 'Reversal reason is required').max(250),
  allocationReversals: z
    .array(
      z.object({
        allocationId: z.string().trim().min(1),
        amountPkr: z.string().trim().min(1).max(40),
      }),
    )
    .optional(),
  unallocatedReversePkr: z.string().trim().max(40).optional(),
  fullReversal: z.boolean().optional().default(false),
});

async function reverseSupplierPayment(prisma, input, actor, options = {}) {
  const validActor = requireActor(actor);
  const parsed = reversePaymentSchema.parse(input);

  const normalizedAllocRevs = (parsed.allocationReversals ?? []).map((a) => ({
    allocationId: a.allocationId,
    reversedPaisa: parsePositivePaisa(a.amountPkr, 'Allocation reversal amount'),
  }));
  const explicitUnallocPaisa = parsed.unallocatedReversePkr
    ? parsePkrToPaisa(parsed.unallocatedReversePkr)
    : 0n;
  if (explicitUnallocPaisa < 0n) {
    throw new AppError('VALIDATION_ERROR', 'Unallocated reversal amount cannot be negative.');
  }

  const requestHash = parsed.clientRequestId
    ? sha256Canonical({
        paymentId: parsed.paymentId,
        reason: parsed.reason,
        fullReversal: parsed.fullReversal,
        allocationReversals: normalizedAllocRevs.map((a) => ({
          allocationId: a.allocationId,
          reversedPaisa: a.reversedPaisa.toString(),
        })),
        unallocatedReversedPaisa: explicitUnallocPaisa.toString(),
      })
    : null;

  return runStockTxWithRetry(async () => {
    try {
      return await prisma.$transaction(async (tx) => {
        if (parsed.clientRequestId) {
          const existing = await tx.supplierPaymentReversal.findUnique({
            where: { clientRequestId: parsed.clientRequestId },
            include: { allocationReversals: true },
          });
          if (existing) {
            if (existing.requestHash !== requestHash) {
              throw new AppError(
                'IDEMPOTENCY_KEY_REUSE',
                'This clientRequestId was already used with a different reversal payload.',
              );
            }
            return {
              reversal: {
                id: existing.id,
                reversalNo: existing.reversalNo,
                originalPaymentId: existing.originalPaymentId,
                supplierId: existing.supplierId,
                reversalAmountPaisa: existing.reversalAmountPaisa.toString(),
                reversalAmountDisplay: formatPaisaToPkr(existing.reversalAmountPaisa),
                unallocatedReversedPaisa: existing.unallocatedReversedPaisa.toString(),
                reason: existing.reason,
                reversedAt: existing.reversedAt.toISOString(),
              },
              idempotentReplay: true,
            };
          }
        }

        const origPayment = await tx.supplierPayment.findUnique({
          where: { id: parsed.paymentId },
          include: { supplier: true },
        });
        if (!origPayment) {
          throw new AppError('NOT_FOUND', 'Supplier payment was not found.');
        }

        const snap = await computeSupplierSnapshotInTx(tx, origPayment.supplierId);
        const paySummary = snap.paymentSummaries.get(origPayment.id);
        if (!paySummary) {
          throw new AppError('NOT_FOUND', 'Supplier payment summary was not found.');
        }

        const plannedAllocRevs = [];
        let unallocatedReversedPaisa = explicitUnallocPaisa;

        if (parsed.fullReversal) {
          for (const a of paySummary.allocations.values()) {
            if (a.remainingAllocatedPaisa > 0n) {
              plannedAllocRevs.push({
                originalAllocationId: a.id,
                purchaseInvoiceId: a.purchaseInvoiceId,
                reversedPaisa: a.remainingAllocatedPaisa,
              });
            }
          }
          unallocatedReversedPaisa = paySummary.unallocatedReversiblePaisa;
        } else {
          const seen = new Set();
          for (const item of normalizedAllocRevs) {
            if (seen.has(item.allocationId)) {
              throw new AppError('VALIDATION_ERROR', 'Duplicate allocationId in reversal request.');
            }
            seen.add(item.allocationId);
            const allocSummary = paySummary.allocations.get(item.allocationId);
            if (!allocSummary) {
              throw new AppError(
                'INVALID_ALLOCATION_REVERSAL',
                'Allocation does not belong to the specified supplier payment.',
              );
            }
            if (item.reversedPaisa > allocSummary.remainingAllocatedPaisa) {
              throw new AppError(
                'OVER_REVERSAL',
                'Reversal amount exceeds remaining allocated amount on this invoice allocation.',
              );
            }
            plannedAllocRevs.push({
              originalAllocationId: allocSummary.id,
              purchaseInvoiceId: allocSummary.purchaseInvoiceId,
              reversedPaisa: item.reversedPaisa,
            });
          }

          if (unallocatedReversedPaisa > paySummary.unallocatedReversiblePaisa) {
            throw new AppError(
              'OVER_REVERSAL',
              'Unallocated reversal exceeds available unallocated advance (some amount may already be applied or refunded).',
            );
          }
        }

        const allocRevTotal = plannedAllocRevs.reduce((acc, r) => acc + r.reversedPaisa, 0n);
        const reversalAmountPaisa = allocRevTotal + unallocatedReversedPaisa;
        if (reversalAmountPaisa <= 0n) {
          throw new AppError('VALIDATION_ERROR', 'Total reversal amount must be greater than zero.');
        }
        if (reversalAmountPaisa > paySummary.maxReversiblePaisa) {
          throw new AppError('OVER_REVERSAL', 'Reversal amount exceeds reversible payment balance.');
        }

        const reversalNo = await allocateSequenceNumber(tx, 'SUPPLIER_PAYMENT_REVERSAL', 'SREV');
        const reversedAt = new Date();

        const created = await tx.supplierPaymentReversal.create({
          data: {
            reversalNo,
            clientRequestId: parsed.clientRequestId ?? null,
            requestHash,
            originalPaymentId: origPayment.id,
            supplierId: origPayment.supplierId,
            reversalAmountPaisa,
            unallocatedReversedPaisa,
            reason: parsed.reason,
            reversedAt,
            actorId: validActor.actorId,
            actorName: validActor.actorName,
          },
        });

        for (const ar of plannedAllocRevs) {
          await tx.supplierPaymentAllocationReversal.create({
            data: {
              paymentReversalId: created.id,
              originalAllocationId: ar.originalAllocationId,
              originalPaymentId: origPayment.id,
              purchaseInvoiceId: ar.purchaseInvoiceId,
              supplierId: origPayment.supplierId,
              reversedPaisa: ar.reversedPaisa,
            },
          });
        }

        await appendSupplierLedgerEntryInTx(tx, {
          supplierId: origPayment.supplierId,
          entryType: 'PAYMENT_REVERSAL',
          referenceType: 'SupplierPaymentReversal',
          referenceId: created.id,
          debitPaisa: 0n,
          creditPaisa: reversalAmountPaisa,
          description: `Payment reversal ${reversalNo} for ${origPayment.paymentNo}: ${parsed.reason}`,
          occurredAt: reversedAt,
          actor: validActor,
        });

        if (typeof options._testHookAfterWrite === 'function') {
          await options._testHookAfterWrite(tx);
        }

        await assertSupplierReconciledInTx(tx, origPayment.supplierId);

        await recordAudit(tx, {
          actorId: validActor.actorId,
          actorName: validActor.actorName,
          action: 'SUPPLIER_PAYMENT_REVERSAL',
          entityType: 'SupplierPaymentReversal',
          entityId: created.id,
          after: {
            reversalNo,
            originalPaymentId: origPayment.id,
            supplierId: origPayment.supplierId,
            reversalAmountPaisa: reversalAmountPaisa.toString(),
            unallocatedReversedPaisa: unallocatedReversedPaisa.toString(),
            allocationReversalCount: plannedAllocRevs.length,
            reason: parsed.reason,
          },
        });

        return {
          reversal: {
            id: created.id,
            reversalNo,
            originalPaymentId: origPayment.id,
            supplierId: origPayment.supplierId,
            reversalAmountPaisa: reversalAmountPaisa.toString(),
            reversalAmountDisplay: formatPaisaToPkr(reversalAmountPaisa),
            unallocatedReversedPaisa: unallocatedReversedPaisa.toString(),
            reason: parsed.reason,
            reversedAt: reversedAt.toISOString(),
          },
          idempotentReplay: false,
        };
      });
    } catch (err) {
      if (parsed.clientRequestId && isIdempotencyUniqueError(err, 'SupplierPaymentReversal')) {
        const existing = await prisma.supplierPaymentReversal.findUnique({
          where: { clientRequestId: parsed.clientRequestId },
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw new AppError(
              'IDEMPOTENCY_KEY_REUSE',
              'This clientRequestId was already used with a different reversal payload.',
            );
          }
          return {
            reversal: {
              id: existing.id,
              reversalNo: existing.reversalNo,
              originalPaymentId: existing.originalPaymentId,
              supplierId: existing.supplierId,
              reversalAmountPaisa: existing.reversalAmountPaisa.toString(),
              reversalAmountDisplay: formatPaisaToPkr(existing.reversalAmountPaisa),
              unallocatedReversedPaisa: existing.unallocatedReversedPaisa.toString(),
              reason: existing.reason,
              reversedAt: existing.reversedAt.toISOString(),
            },
            idempotentReplay: true,
          };
        }
      }
      throw err;
    }
  });
}

// ---------------------------------------------------------------------------
// 3. Apply Supplier Advance (ZERO ledger postings — reclassification only)
// ---------------------------------------------------------------------------

const applyAdvanceSchema = z.object({
  clientRequestId: z.string().trim().min(1).max(120).optional(),
  supplierId: z.string().trim().min(1),
  sourcePaymentId: z.string().trim().min(1),
  targetPurchaseInvoiceId: z.string().trim().min(1),
  amountPkr: z.string().trim().min(1).max(40),
});

async function applySupplierAdvance(prisma, input, actor, options = {}) {
  const validActor = requireActor(actor);
  const parsed = applyAdvanceSchema.parse(input);
  const appliedPaisa = parsePositivePaisa(parsed.amountPkr, 'Advance application amount');

  const requestHash = parsed.clientRequestId
    ? sha256Canonical({
        supplierId: parsed.supplierId,
        sourcePaymentId: parsed.sourcePaymentId,
        targetPurchaseInvoiceId: parsed.targetPurchaseInvoiceId,
        appliedPaisa: appliedPaisa.toString(),
      })
    : null;

  return runStockTxWithRetry(async () => {
    try {
      return await prisma.$transaction(async (tx) => {
        if (parsed.clientRequestId) {
          const existing = await tx.supplierAdvanceApplication.findUnique({
            where: { clientRequestId: parsed.clientRequestId },
          });
          if (existing) {
            if (existing.requestHash !== requestHash) {
              throw new AppError(
                'IDEMPOTENCY_KEY_REUSE',
                'This clientRequestId was already used with a different advance application payload.',
              );
            }
            return {
              application: {
                id: existing.id,
                supplierId: existing.supplierId,
                sourcePaymentId: existing.sourcePaymentId,
                targetPurchaseInvoiceId: existing.targetPurchaseInvoiceId,
                appliedPaisa: existing.appliedPaisa.toString(),
                appliedDisplay: formatPaisaToPkr(existing.appliedPaisa),
                appliedAt: existing.appliedAt.toISOString(),
              },
              idempotentReplay: true,
            };
          }
        }

        const supplier = await tx.supplier.findUnique({ where: { id: parsed.supplierId } });
        if (!supplier) {
          throw new AppError('NOT_FOUND', 'Supplier was not found.');
        }
        if (!supplier.isActive) {
          throw new AppError('SUPPLIER_ARCHIVED', 'Cannot apply advance for an archived supplier.');
        }

        const snap = await computeSupplierSnapshotInTx(tx, supplier.id);
        const paySummary = snap.paymentSummaries.get(parsed.sourcePaymentId);
        if (!paySummary) {
          throw new AppError(
            'INVALID_ADVANCE_SOURCE',
            'Source payment does not belong to this supplier.',
          );
        }
        if (appliedPaisa > paySummary.availableAdvancePaisa) {
          throw new AppError(
            'INSUFFICIENT_ADVANCE',
            'Requested amount exceeds available advance on this payment.',
          );
        }

        const invSummary = snap.invoiceSummaries.get(parsed.targetPurchaseInvoiceId);
        if (!invSummary) {
          throw new AppError(
            'INVALID_INVOICE_ALLOCATION',
            'Target purchase invoice is not a confirmed invoice belonging to this supplier.',
          );
        }
        if (appliedPaisa > invSummary.remainingDuePaisa) {
          throw new AppError(
            'OVER_ALLOCATION',
            `Applied advance exceeds remaining due on invoice ${invSummary.invoiceNo}.`,
          );
        }

        const created = await tx.supplierAdvanceApplication.create({
          data: {
            clientRequestId: parsed.clientRequestId ?? null,
            requestHash,
            supplierId: supplier.id,
            sourcePaymentId: parsed.sourcePaymentId,
            targetPurchaseInvoiceId: parsed.targetPurchaseInvoiceId,
            appliedPaisa,
            actorId: validActor.actorId,
            actorName: validActor.actorName,
          },
        });

        // CRITICAL: Zero ledger postings (pure reclassification from available advance -> invoice settlement)

        if (typeof options._testHookAfterWrite === 'function') {
          await options._testHookAfterWrite(tx);
        }

        await assertSupplierReconciledInTx(tx, supplier.id);

        await recordAudit(tx, {
          actorId: validActor.actorId,
          actorName: validActor.actorName,
          action: 'SUPPLIER_ADVANCE_APPLY',
          entityType: 'SupplierAdvanceApplication',
          entityId: created.id,
          after: {
            supplierId: supplier.id,
            sourcePaymentId: parsed.sourcePaymentId,
            targetPurchaseInvoiceId: parsed.targetPurchaseInvoiceId,
            appliedPaisa: appliedPaisa.toString(),
          },
        });

        return {
          application: {
            id: created.id,
            supplierId: created.supplierId,
            sourcePaymentId: created.sourcePaymentId,
            targetPurchaseInvoiceId: created.targetPurchaseInvoiceId,
            appliedPaisa: created.appliedPaisa.toString(),
            appliedDisplay: formatPaisaToPkr(created.appliedPaisa),
            appliedAt: created.appliedAt.toISOString(),
          },
          idempotentReplay: false,
        };
      });
    } catch (err) {
      if (parsed.clientRequestId && isIdempotencyUniqueError(err, 'SupplierAdvanceApplication')) {
        const existing = await prisma.supplierAdvanceApplication.findUnique({
          where: { clientRequestId: parsed.clientRequestId },
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw new AppError(
              'IDEMPOTENCY_KEY_REUSE',
              'This clientRequestId was already used with a different advance application payload.',
            );
          }
          return {
            application: {
              id: existing.id,
              supplierId: existing.supplierId,
              sourcePaymentId: existing.sourcePaymentId,
              targetPurchaseInvoiceId: existing.targetPurchaseInvoiceId,
              appliedPaisa: existing.appliedPaisa.toString(),
              appliedDisplay: formatPaisaToPkr(existing.appliedPaisa),
              appliedAt: existing.appliedAt.toISOString(),
            },
            idempotentReplay: true,
          };
        }
      }
      throw err;
    }
  });
}

// ---------------------------------------------------------------------------
// 4. Reverse Supplier Advance Application (ZERO ledger postings)
// ---------------------------------------------------------------------------

const reverseAdvanceAppSchema = z.object({
  clientRequestId: z.string().trim().min(1).max(120).optional(),
  applicationId: z.string().trim().min(1),
  amountPkr: z.string().trim().min(1).max(40).optional(),
  reason: z.string().trim().min(1, 'Reversal reason is required').max(250),
});

async function reverseSupplierAdvanceApplication(prisma, input, actor, options = {}) {
  const validActor = requireActor(actor);
  const parsed = reverseAdvanceAppSchema.parse(input);
  const explicitAmountPaisa = parsed.amountPkr
    ? parsePositivePaisa(parsed.amountPkr, 'Reversal amount')
    : null;

  const requestHash = parsed.clientRequestId
    ? sha256Canonical({
        applicationId: parsed.applicationId,
        amountPaisa: explicitAmountPaisa ? explicitAmountPaisa.toString() : null,
        reason: parsed.reason,
      })
    : null;

  return runStockTxWithRetry(async () => {
    try {
      return await prisma.$transaction(async (tx) => {
        if (parsed.clientRequestId) {
          const existing = await tx.supplierAdvanceApplicationReversal.findUnique({
            where: { clientRequestId: parsed.clientRequestId },
          });
          if (existing) {
            if (existing.requestHash !== requestHash) {
              throw new AppError(
                'IDEMPOTENCY_KEY_REUSE',
                'This clientRequestId was already used with a different reversal payload.',
              );
            }
            return {
              reversal: {
                id: existing.id,
                originalApplicationId: existing.originalApplicationId,
                supplierId: existing.supplierId,
                reversedPaisa: existing.reversedPaisa.toString(),
                reversedDisplay: formatPaisaToPkr(existing.reversedPaisa),
                reason: existing.reason,
                reversedAt: existing.reversedAt.toISOString(),
              },
              idempotentReplay: true,
            };
          }
        }

        const app = await tx.supplierAdvanceApplication.findUnique({
          where: { id: parsed.applicationId },
          include: { reversals: true },
        });
        if (!app) {
          throw new AppError('NOT_FOUND', 'Supplier advance application was not found.');
        }

        const priorRev = app.reversals.reduce((acc, r) => acc + r.reversedPaisa, 0n);
        const remainingApplied = app.appliedPaisa - priorRev;
        const reversedPaisa = explicitAmountPaisa ?? remainingApplied;

        if (reversedPaisa <= 0n) {
          throw new AppError('OVER_REVERSAL', 'This advance application has already been fully reversed.');
        }
        if (reversedPaisa > remainingApplied) {
          throw new AppError('OVER_REVERSAL', 'Reversal exceeds remaining applied advance amount.');
        }

        const created = await tx.supplierAdvanceApplicationReversal.create({
          data: {
            clientRequestId: parsed.clientRequestId ?? null,
            requestHash,
            originalApplicationId: app.id,
            sourcePaymentId: app.sourcePaymentId,
            targetPurchaseInvoiceId: app.targetPurchaseInvoiceId,
            supplierId: app.supplierId,
            reversedPaisa,
            reason: parsed.reason,
            actorId: validActor.actorId,
            actorName: validActor.actorName,
          },
        });

        // CRITICAL: Zero ledger postings (pure reclassification)

        if (typeof options._testHookAfterWrite === 'function') {
          await options._testHookAfterWrite(tx);
        }

        await assertSupplierReconciledInTx(tx, app.supplierId);

        await recordAudit(tx, {
          actorId: validActor.actorId,
          actorName: validActor.actorName,
          action: 'SUPPLIER_ADVANCE_APPLICATION_REVERSAL',
          entityType: 'SupplierAdvanceApplicationReversal',
          entityId: created.id,
          after: {
            originalApplicationId: app.id,
            supplierId: app.supplierId,
            reversedPaisa: reversedPaisa.toString(),
            reason: parsed.reason,
          },
        });

        return {
          reversal: {
            id: created.id,
            originalApplicationId: created.originalApplicationId,
            supplierId: created.supplierId,
            reversedPaisa: created.reversedPaisa.toString(),
            reversedDisplay: formatPaisaToPkr(created.reversedPaisa),
            reason: created.reason,
            reversedAt: created.reversedAt.toISOString(),
          },
          idempotentReplay: false,
        };
      });
    } catch (err) {
      if (parsed.clientRequestId && isIdempotencyUniqueError(err, 'SupplierAdvanceApplicationReversal')) {
        const existing = await prisma.supplierAdvanceApplicationReversal.findUnique({
          where: { clientRequestId: parsed.clientRequestId },
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw new AppError(
              'IDEMPOTENCY_KEY_REUSE',
              'This clientRequestId was already used with a different reversal payload.',
            );
          }
          return {
            reversal: {
              id: existing.id,
              originalApplicationId: existing.originalApplicationId,
              supplierId: existing.supplierId,
              reversedPaisa: existing.reversedPaisa.toString(),
              reversedDisplay: formatPaisaToPkr(existing.reversedPaisa),
              reason: existing.reason,
              reversedAt: existing.reversedAt.toISOString(),
            },
            idempotentReplay: true,
          };
        }
      }
      throw err;
    }
  });
}

// ---------------------------------------------------------------------------
// 5. Allocate Supplier Return Credit (ZERO ledger postings)
// ---------------------------------------------------------------------------

const allocateReturnCreditSchema = z.object({
  clientRequestId: z.string().trim().min(1).max(120).optional(),
  supplierId: z.string().trim().min(1),
  purchaseReturnId: z.string().trim().min(1),
  targetPurchaseInvoiceId: z.string().trim().min(1),
  amountPkr: z.string().trim().min(1).max(40),
});

async function allocateSupplierReturnCredit(prisma, input, actor, options = {}) {
  const validActor = requireActor(actor);
  const parsed = allocateReturnCreditSchema.parse(input);
  const allocatedPaisa = parsePositivePaisa(parsed.amountPkr, 'Return credit allocation amount');

  const requestHash = parsed.clientRequestId
    ? sha256Canonical({
        supplierId: parsed.supplierId,
        purchaseReturnId: parsed.purchaseReturnId,
        targetPurchaseInvoiceId: parsed.targetPurchaseInvoiceId,
        allocatedPaisa: allocatedPaisa.toString(),
      })
    : null;

  return runStockTxWithRetry(async () => {
    try {
      return await prisma.$transaction(async (tx) => {
        if (parsed.clientRequestId) {
          const existing = await tx.supplierReturnCreditAllocation.findUnique({
            where: { clientRequestId: parsed.clientRequestId },
          });
          if (existing) {
            if (existing.requestHash !== requestHash) {
              throw new AppError(
                'IDEMPOTENCY_KEY_REUSE',
                'This clientRequestId was already used with a different return-credit allocation payload.',
              );
            }
            return {
              allocation: {
                id: existing.id,
                purchaseReturnId: existing.purchaseReturnId,
                sourcePurchaseInvoiceId: existing.sourcePurchaseInvoiceId,
                targetPurchaseInvoiceId: existing.targetPurchaseInvoiceId,
                supplierId: existing.supplierId,
                allocatedPaisa: existing.allocatedPaisa.toString(),
                allocatedDisplay: formatPaisaToPkr(existing.allocatedPaisa),
                allocatedAt: existing.allocatedAt.toISOString(),
              },
              idempotentReplay: true,
            };
          }
        }

        const supplier = await tx.supplier.findUnique({ where: { id: parsed.supplierId } });
        if (!supplier) {
          throw new AppError('NOT_FOUND', 'Supplier was not found.');
        }
        if (!supplier.isActive) {
          throw new AppError('SUPPLIER_ARCHIVED', 'Cannot allocate return credit for an archived supplier.');
        }

        const snap = await computeSupplierSnapshotInTx(tx, supplier.id);
        const retSummary = snap.returnSummaries.get(parsed.purchaseReturnId);
        if (!retSummary) {
          throw new AppError(
            'INVALID_RETURN_CREDIT_SOURCE',
            'Purchase return does not belong to this supplier.',
          );
        }
        if (allocatedPaisa > retSummary.availableCreditPaisa) {
          throw new AppError(
            'INSUFFICIENT_RETURN_CREDIT',
            'Requested amount exceeds available credit on this purchase return.',
          );
        }

        const invSummary = snap.invoiceSummaries.get(parsed.targetPurchaseInvoiceId);
        if (!invSummary) {
          throw new AppError(
            'INVALID_INVOICE_ALLOCATION',
            'Target purchase invoice is not a confirmed invoice belonging to this supplier.',
          );
        }
        if (allocatedPaisa > invSummary.remainingDuePaisa) {
          throw new AppError(
            'OVER_ALLOCATION',
            `Return credit allocation exceeds remaining due on invoice ${invSummary.invoiceNo}.`,
          );
        }

        const created = await tx.supplierReturnCreditAllocation.create({
          data: {
            clientRequestId: parsed.clientRequestId ?? null,
            requestHash,
            purchaseReturnId: retSummary.id,
            sourcePurchaseInvoiceId: retSummary.originalPurchaseInvoiceId,
            targetPurchaseInvoiceId: invSummary.id,
            supplierId: supplier.id,
            allocatedPaisa,
            actorId: validActor.actorId,
            actorName: validActor.actorName,
          },
        });

        // CRITICAL: Zero ledger postings (pure reclassification)

        if (typeof options._testHookAfterWrite === 'function') {
          await options._testHookAfterWrite(tx);
        }

        await assertSupplierReconciledInTx(tx, supplier.id);

        await recordAudit(tx, {
          actorId: validActor.actorId,
          actorName: validActor.actorName,
          action: 'SUPPLIER_RETURN_CREDIT_ALLOCATE',
          entityType: 'SupplierReturnCreditAllocation',
          entityId: created.id,
          after: {
            supplierId: supplier.id,
            purchaseReturnId: retSummary.id,
            targetPurchaseInvoiceId: invSummary.id,
            allocatedPaisa: allocatedPaisa.toString(),
          },
        });

        return {
          allocation: {
            id: created.id,
            purchaseReturnId: created.purchaseReturnId,
            sourcePurchaseInvoiceId: created.sourcePurchaseInvoiceId,
            targetPurchaseInvoiceId: created.targetPurchaseInvoiceId,
            supplierId: created.supplierId,
            allocatedPaisa: created.allocatedPaisa.toString(),
            allocatedDisplay: formatPaisaToPkr(created.allocatedPaisa),
            allocatedAt: created.allocatedAt.toISOString(),
          },
          idempotentReplay: false,
        };
      });
    } catch (err) {
      if (parsed.clientRequestId && isIdempotencyUniqueError(err, 'SupplierReturnCreditAllocation')) {
        const existing = await prisma.supplierReturnCreditAllocation.findUnique({
          where: { clientRequestId: parsed.clientRequestId },
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw new AppError(
              'IDEMPOTENCY_KEY_REUSE',
              'This clientRequestId was already used with a different return-credit allocation payload.',
            );
          }
          return {
            allocation: {
              id: existing.id,
              purchaseReturnId: existing.purchaseReturnId,
              sourcePurchaseInvoiceId: existing.sourcePurchaseInvoiceId,
              targetPurchaseInvoiceId: existing.targetPurchaseInvoiceId,
              supplierId: existing.supplierId,
              allocatedPaisa: existing.allocatedPaisa.toString(),
              allocatedDisplay: formatPaisaToPkr(existing.allocatedPaisa),
              allocatedAt: existing.allocatedAt.toISOString(),
            },
            idempotentReplay: true,
          };
        }
      }
      throw err;
    }
  });
}

// ---------------------------------------------------------------------------
// 6. Reverse Supplier Return Credit Allocation (ZERO ledger postings)
// ---------------------------------------------------------------------------

const reverseReturnCreditAllocSchema = z.object({
  clientRequestId: z.string().trim().min(1).max(120).optional(),
  allocationId: z.string().trim().min(1),
  amountPkr: z.string().trim().min(1).max(40).optional(),
  reason: z.string().trim().min(1, 'Reversal reason is required').max(250),
});

async function reverseSupplierReturnCreditAllocation(prisma, input, actor, options = {}) {
  const validActor = requireActor(actor);
  const parsed = reverseReturnCreditAllocSchema.parse(input);
  const explicitAmountPaisa = parsed.amountPkr
    ? parsePositivePaisa(parsed.amountPkr, 'Reversal amount')
    : null;

  const requestHash = parsed.clientRequestId
    ? sha256Canonical({
        allocationId: parsed.allocationId,
        amountPaisa: explicitAmountPaisa ? explicitAmountPaisa.toString() : null,
        reason: parsed.reason,
      })
    : null;

  return runStockTxWithRetry(async () => {
    try {
      return await prisma.$transaction(async (tx) => {
        if (parsed.clientRequestId) {
          const existing = await tx.supplierReturnCreditAllocationReversal.findUnique({
            where: { clientRequestId: parsed.clientRequestId },
          });
          if (existing) {
            if (existing.requestHash !== requestHash) {
              throw new AppError(
                'IDEMPOTENCY_KEY_REUSE',
                'This clientRequestId was already used with a different reversal payload.',
              );
            }
            return {
              reversal: {
                id: existing.id,
                originalAllocationId: existing.originalAllocationId,
                purchaseReturnId: existing.purchaseReturnId,
                supplierId: existing.supplierId,
                reversedPaisa: existing.reversedPaisa.toString(),
                reversedDisplay: formatPaisaToPkr(existing.reversedPaisa),
                reason: existing.reason,
                reversedAt: existing.reversedAt.toISOString(),
              },
              idempotentReplay: true,
            };
          }
        }

        const alloc = await tx.supplierReturnCreditAllocation.findUnique({
          where: { id: parsed.allocationId },
          include: { reversals: true },
        });
        if (!alloc) {
          throw new AppError('NOT_FOUND', 'Supplier return-credit allocation was not found.');
        }

        const priorRev = alloc.reversals.reduce((acc, r) => acc + r.reversedPaisa, 0n);
        const remainingAllocated = alloc.allocatedPaisa - priorRev;
        const reversedPaisa = explicitAmountPaisa ?? remainingAllocated;

        if (reversedPaisa <= 0n) {
          throw new AppError('OVER_REVERSAL', 'This return-credit allocation is already fully reversed.');
        }
        if (reversedPaisa > remainingAllocated) {
          throw new AppError('OVER_REVERSAL', 'Reversal exceeds remaining allocated return credit.');
        }

        const created = await tx.supplierReturnCreditAllocationReversal.create({
          data: {
            clientRequestId: parsed.clientRequestId ?? null,
            requestHash,
            originalAllocationId: alloc.id,
            purchaseReturnId: alloc.purchaseReturnId,
            targetPurchaseInvoiceId: alloc.targetPurchaseInvoiceId,
            supplierId: alloc.supplierId,
            reversedPaisa,
            reason: parsed.reason,
            actorId: validActor.actorId,
            actorName: validActor.actorName,
          },
        });

        // CRITICAL: Zero ledger postings (pure reclassification)

        if (typeof options._testHookAfterWrite === 'function') {
          await options._testHookAfterWrite(tx);
        }

        await assertSupplierReconciledInTx(tx, alloc.supplierId);

        await recordAudit(tx, {
          actorId: validActor.actorId,
          actorName: validActor.actorName,
          action: 'SUPPLIER_RETURN_CREDIT_ALLOCATION_REVERSAL',
          entityType: 'SupplierReturnCreditAllocationReversal',
          entityId: created.id,
          after: {
            originalAllocationId: alloc.id,
            purchaseReturnId: alloc.purchaseReturnId,
            supplierId: alloc.supplierId,
            reversedPaisa: reversedPaisa.toString(),
            reason: parsed.reason,
          },
        });

        return {
          reversal: {
            id: created.id,
            originalAllocationId: created.originalAllocationId,
            purchaseReturnId: created.purchaseReturnId,
            supplierId: created.supplierId,
            reversedPaisa: created.reversedPaisa.toString(),
            reversedDisplay: formatPaisaToPkr(created.reversedPaisa),
            reason: created.reason,
            reversedAt: created.reversedAt.toISOString(),
          },
          idempotentReplay: false,
        };
      });
    } catch (err) {
      if (parsed.clientRequestId && isIdempotencyUniqueError(err, 'SupplierReturnCreditAllocationReversal')) {
        const existing = await prisma.supplierReturnCreditAllocationReversal.findUnique({
          where: { clientRequestId: parsed.clientRequestId },
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw new AppError(
              'IDEMPOTENCY_KEY_REUSE',
              'This clientRequestId was already used with a different reversal payload.',
            );
          }
          return {
            reversal: {
              id: existing.id,
              originalAllocationId: existing.originalAllocationId,
              purchaseReturnId: existing.purchaseReturnId,
              supplierId: existing.supplierId,
              reversedPaisa: existing.reversedPaisa.toString(),
              reversedDisplay: formatPaisaToPkr(existing.reversedPaisa),
              reason: existing.reason,
              reversedAt: existing.reversedAt.toISOString(),
            },
            idempotentReplay: true,
          };
        }
      }
      throw err;
    }
  });
}

// ---------------------------------------------------------------------------
// 7. Refund Supplier Advance or Unused Return Credit (Posts CREDIT to ledger)
// ---------------------------------------------------------------------------

const refundAdvanceSchema = z.object({
  clientRequestId: z.string().trim().min(1).max(120).optional(),
  supplierId: z.string().trim().min(1),
  sourceType: z.enum(['PAYMENT', 'RETURN_CREDIT']),
  sourcePaymentId: z.string().trim().min(1).nullable().optional(),
  sourceReturnId: z.string().trim().min(1).nullable().optional(),
  amountPkr: z.string().trim().min(1).max(40),
  method: z.enum(PAYMENT_METHODS).optional().default('CASH'),
  referenceNo: z.string().trim().max(120).nullable().optional(),
  reason: z.string().trim().min(1, 'Refund reason is required').max(250),
});

async function refundSupplierAdvance(prisma, input, actor, options = {}) {
  const validActor = requireActor(actor);
  const parsed = refundAdvanceSchema.parse(input);
  const amountPaisa = parsePositivePaisa(parsed.amountPkr, 'Refund amount');

  if (parsed.sourceType === 'PAYMENT' && (!parsed.sourcePaymentId || parsed.sourceReturnId)) {
    throw new AppError(
      'VALIDATION_ERROR',
      'PAYMENT advance refund requires sourcePaymentId and must not specify sourceReturnId.',
    );
  }
  if (parsed.sourceType === 'RETURN_CREDIT' && (!parsed.sourceReturnId || parsed.sourcePaymentId)) {
    throw new AppError(
      'VALIDATION_ERROR',
      'RETURN_CREDIT refund requires sourceReturnId and must not specify sourcePaymentId.',
    );
  }

  const requestHash = parsed.clientRequestId
    ? sha256Canonical({
        supplierId: parsed.supplierId,
        sourceType: parsed.sourceType,
        sourcePaymentId: parsed.sourcePaymentId ?? null,
        sourceReturnId: parsed.sourceReturnId ?? null,
        amountPaisa: amountPaisa.toString(),
        method: parsed.method,
        referenceNo: parsed.referenceNo ?? null,
        reason: parsed.reason,
      })
    : null;

  return runStockTxWithRetry(async () => {
    try {
      return await prisma.$transaction(async (tx) => {
        if (parsed.clientRequestId) {
          const existing = await tx.supplierAdvanceRefund.findUnique({
            where: { clientRequestId: parsed.clientRequestId },
          });
          if (existing) {
            if (existing.requestHash !== requestHash) {
              throw new AppError(
                'IDEMPOTENCY_KEY_REUSE',
                'This clientRequestId was already used with a different refund payload.',
              );
            }
            return {
              refund: {
                id: existing.id,
                refundNo: existing.refundNo,
                supplierId: existing.supplierId,
                sourceType: existing.sourceType,
                sourcePaymentId: existing.sourcePaymentId,
                sourceReturnId: existing.sourceReturnId,
                amountPaisa: existing.amountPaisa.toString(),
                amountDisplay: formatPaisaToPkr(existing.amountPaisa),
                method: existing.method,
                referenceNo: existing.referenceNo,
                reason: existing.reason,
                refundedAt: existing.refundedAt.toISOString(),
              },
              idempotentReplay: true,
            };
          }
        }

        const supplier = await tx.supplier.findUnique({ where: { id: parsed.supplierId } });
        if (!supplier) {
          throw new AppError('NOT_FOUND', 'Supplier was not found.');
        }

        const snap = await computeSupplierSnapshotInTx(tx, supplier.id);
        let sourceLabel = '';

        if (parsed.sourceType === 'PAYMENT') {
          const paySummary = snap.paymentSummaries.get(parsed.sourcePaymentId);
          if (!paySummary) {
            throw new AppError('INVALID_ADVANCE_SOURCE', 'Source payment does not belong to this supplier.');
          }
          if (amountPaisa > paySummary.availableAdvancePaisa) {
            throw new AppError(
              'INSUFFICIENT_ADVANCE',
              'Refund amount exceeds available unallocated advance on this payment.',
            );
          }
          sourceLabel = paySummary.paymentNo;
        } else {
          const retSummary = snap.returnSummaries.get(parsed.sourceReturnId);
          if (!retSummary) {
            throw new AppError(
              'INVALID_RETURN_CREDIT_SOURCE',
              'Source purchase return does not belong to this supplier.',
            );
          }
          if (amountPaisa > retSummary.availableCreditPaisa) {
            throw new AppError(
              'INSUFFICIENT_RETURN_CREDIT',
              'Refund amount exceeds available unallocated return credit.',
            );
          }
          sourceLabel = retSummary.returnNo;
        }

        const refundNo = await allocateSequenceNumber(tx, 'SUPPLIER_ADVANCE_REFUND', 'SREF');
        const refundedAt = new Date();

        const created = await tx.supplierAdvanceRefund.create({
          data: {
            refundNo,
            clientRequestId: parsed.clientRequestId ?? null,
            requestHash,
            supplierId: supplier.id,
            sourceType: parsed.sourceType,
            sourcePaymentId: parsed.sourceType === 'PAYMENT' ? parsed.sourcePaymentId : null,
            sourceReturnId: parsed.sourceType === 'RETURN_CREDIT' ? parsed.sourceReturnId : null,
            amountPaisa,
            method: parsed.method,
            referenceNo: parsed.referenceNo?.trim() || null,
            reason: parsed.reason,
            refundedAt,
            actorId: validActor.actorId,
            actorName: validActor.actorName,
          },
        });

        await appendSupplierLedgerEntryInTx(tx, {
          supplierId: supplier.id,
          entryType: 'ADVANCE_REFUND',
          referenceType: 'SupplierAdvanceRefund',
          referenceId: created.id,
          debitPaisa: 0n,
          creditPaisa: amountPaisa,
          description:
            parsed.sourceType === 'PAYMENT'
              ? `Supplier advance refund ${refundNo} from ${sourceLabel} (${parsed.method}): ${parsed.reason}`
              : `Return-credit cash refund ${refundNo} from ${sourceLabel} (${parsed.method}): ${parsed.reason}`,
          occurredAt: refundedAt,
          actor: validActor,
        });

        if (parsed.method === 'CASH') {
          await recordAutoCashMovementIfOpenInTx(tx, {
            direction: 'IN',
            category: 'SUPPLIER_ADVANCE_REFUND_CASH',
            amountPaisa,
            reason: `Supplier cash refund ${refundNo} (${supplier.name})`,
            referenceType: 'SupplierAdvanceRefund',
            referenceId: created.id,
            occurredAt: refundedAt,
            actor: validActor,
          });
        }

        if (typeof options._testHookAfterWrite === 'function') {
          await options._testHookAfterWrite(tx);
        }

        await assertSupplierReconciledInTx(tx, supplier.id);

        await recordAudit(tx, {
          actorId: validActor.actorId,
          actorName: validActor.actorName,
          action: 'SUPPLIER_ADVANCE_REFUND',
          entityType: 'SupplierAdvanceRefund',
          entityId: created.id,
          after: {
            refundNo,
            supplierId: supplier.id,
            sourceType: parsed.sourceType,
            sourcePaymentId: created.sourcePaymentId,
            sourceReturnId: created.sourceReturnId,
            amountPaisa: amountPaisa.toString(),
            method: parsed.method,
            reason: parsed.reason,
          },
        });

        return {
          refund: {
            id: created.id,
            refundNo,
            supplierId: created.supplierId,
            sourceType: created.sourceType,
            sourcePaymentId: created.sourcePaymentId,
            sourceReturnId: created.sourceReturnId,
            amountPaisa: created.amountPaisa.toString(),
            amountDisplay: formatPaisaToPkr(created.amountPaisa),
            method: created.method,
            referenceNo: created.referenceNo,
            reason: created.reason,
            refundedAt: created.refundedAt.toISOString(),
          },
          idempotentReplay: false,
        };
      });
    } catch (err) {
      if (parsed.clientRequestId && isIdempotencyUniqueError(err, 'SupplierAdvanceRefund')) {
        const existing = await prisma.supplierAdvanceRefund.findUnique({
          where: { clientRequestId: parsed.clientRequestId },
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw new AppError(
              'IDEMPOTENCY_KEY_REUSE',
              'This clientRequestId was already used with a different refund payload.',
            );
          }
          return {
            refund: {
              id: existing.id,
              refundNo: existing.refundNo,
              supplierId: existing.supplierId,
              sourceType: existing.sourceType,
              sourcePaymentId: existing.sourcePaymentId,
              sourceReturnId: existing.sourceReturnId,
              amountPaisa: existing.amountPaisa.toString(),
              amountDisplay: formatPaisaToPkr(existing.amountPaisa),
              method: existing.method,
              referenceNo: existing.referenceNo,
              reason: existing.reason,
              refundedAt: existing.refundedAt.toISOString(),
            },
            idempotentReplay: true,
          };
        }
      }
      throw err;
    }
  });
}

// ---------------------------------------------------------------------------
// 8. Query Services: Payments, Ledger, Payables Summary, Reconciliation
// ---------------------------------------------------------------------------

const listPaymentsSchema = z.object({
  supplierId: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(100).optional().default(25),
  cursor: z
    .object({
      paidAt: z.string().datetime(),
      id: z.string().min(1),
    })
    .nullable()
    .optional(),
});

async function listSupplierPayments(prisma, input = {}) {
  const parsed = listPaymentsSchema.parse(input);
  const limit = parsed.limit;
  const cursorDate = parsed.cursor ? new Date(parsed.cursor.paidAt) : null;

  const where = {
    ...(parsed.supplierId ? { supplierId: parsed.supplierId } : {}),
    ...(parsed.cursor && cursorDate
      ? {
          OR: [
            { paidAt: { lt: cursorDate } },
            { paidAt: cursorDate, id: { lt: parsed.cursor.id } },
          ],
        }
      : {}),
  };

  const rows = await prisma.supplierPayment.findMany({
    where,
    include: PAYMENT_INCLUDE,
    orderBy: [{ paidAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
  });

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const items = pageRows.map(serializeSupplierPayment);
  const last = items[items.length - 1];

  return {
    items,
    nextCursor: hasMore && last ? { paidAt: last.paidAt, id: last.id } : null,
  };
}

const getPaymentSchema = z.object({
  id: z.string().trim().min(1),
});

async function getSupplierPayment(prisma, input) {
  const parsed = getPaymentSchema.parse(input);
  const row = await prisma.supplierPayment.findUnique({
    where: { id: parsed.id },
    include: PAYMENT_INCLUDE,
  });
  if (!row) {
    throw new AppError('NOT_FOUND', 'Supplier payment was not found.');
  }
  const snap = await computeSupplierSnapshotInTx(prisma, row.supplierId);
  const summary = snap.paymentSummaries.get(row.id);

  return {
    ...serializeSupplierPayment(row),
    availableAdvancePaisa: (summary?.availableAdvancePaisa ?? 0n).toString(),
    availableAdvanceDisplay: formatPaisaToPkr(summary?.availableAdvancePaisa ?? 0n),
    maxReversiblePaisa: (summary?.maxReversiblePaisa ?? 0n).toString(),
    maxReversibleDisplay: formatPaisaToPkr(summary?.maxReversiblePaisa ?? 0n),
  };
}

const listLedgerSchema = z.object({
  supplierId: z.string().trim().min(1),
  fromDate: z.string().trim().min(1).optional(),
  toDate: z.string().trim().min(1).optional(),
  entryType: z.enum(LEDGER_ENTRY_TYPES).optional(),
  limit: z.number().int().min(1).max(200).optional().default(50),
  cursor: z
    .object({
      occurredAt: z.string().datetime(),
      id: z.string().min(1),
    })
    .nullable()
    .optional(),
});

async function listSupplierLedger(prisma, input) {
  const parsed = listLedgerSchema.parse(input);
  const supplier = await prisma.supplier.findUnique({ where: { id: parsed.supplierId } });
  if (!supplier) {
    throw new AppError('NOT_FOUND', 'Supplier was not found.');
  }

  const fromDate = parsed.fromDate ? new Date(parsed.fromDate) : null;
  const toDate = parsed.toDate ? new Date(parsed.toDate) : null;
  if (fromDate && Number.isNaN(fromDate.getTime())) {
    throw new AppError('VALIDATION_ERROR', 'Invalid fromDate.');
  }
  if (toDate && Number.isNaN(toDate.getTime())) {
    throw new AppError('VALIDATION_ERROR', 'Invalid toDate.');
  }

  let openingBalancePaisa = 0n;
  if (fromDate) {
    const priorEntries = await prisma.supplierLedgerEntry.findMany({
      where: {
        supplierId: supplier.id,
        occurredAt: { lt: fromDate },
      },
      select: { debitPaisa: true, creditPaisa: true },
    });
    for (const e of priorEntries) {
      openingBalancePaisa += e.creditPaisa - e.debitPaisa;
    }
  }

  const occurredFilter = {
    ...(fromDate ? { gte: fromDate } : {}),
    ...(toDate ? { lte: toDate } : {}),
  };

  const cursorDate = parsed.cursor ? new Date(parsed.cursor.occurredAt) : null;
  const where = {
    supplierId: supplier.id,
    ...(parsed.entryType ? { entryType: parsed.entryType } : {}),
    ...(Object.keys(occurredFilter).length > 0 ? { occurredAt: occurredFilter } : {}),
    ...(parsed.cursor && cursorDate
      ? {
          OR: [
            { occurredAt: { gt: cursorDate } },
            { occurredAt: cursorDate, id: { gt: parsed.cursor.id } },
          ],
        }
      : {}),
  };

  const rows = await prisma.supplierLedgerEntry.findMany({
    where,
    orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    take: parsed.limit + 1,
  });

  const hasMore = rows.length > parsed.limit;
  const pageRows = hasMore ? rows.slice(0, parsed.limit) : rows;
  const items = pageRows.map((e) => ({
    id: e.id,
    supplierId: e.supplierId,
    entryType: e.entryType,
    referenceType: e.referenceType,
    referenceId: e.referenceId,
    debitPaisa: e.debitPaisa.toString(),
    debitDisplay: formatPaisaToPkr(e.debitPaisa),
    creditPaisa: e.creditPaisa.toString(),
    creditDisplay: formatPaisaToPkr(e.creditPaisa),
    runningPayablePaisa: e.runningPayablePaisa.toString(),
    runningPayableDisplay: formatPaisaToPkr(e.runningPayablePaisa),
    description: e.description,
    occurredAt: e.occurredAt.toISOString(),
    actorId: e.actorId,
    actorName: e.actorName,
  }));

  const snap = await computeSupplierSnapshotInTx(prisma, supplier.id);
  const closingBalancePaisa =
    items.length > 0
      ? BigInt(items[items.length - 1].runningPayablePaisa)
      : openingBalancePaisa;
  const last = items[items.length - 1];

  return {
    supplier: {
      id: supplier.id,
      supplierCode: supplier.supplierCode ?? null,
      name: supplier.name,
      phone: supplier.phone ?? null,
    },
    openingBalancePaisa: openingBalancePaisa.toString(),
    openingBalanceDisplay: formatPaisaToPkr(openingBalancePaisa),
    closingBalancePaisa: closingBalancePaisa.toString(),
    closingBalanceDisplay: formatPaisaToPkr(closingBalancePaisa),
    currentSummary: {
      totalInvoiceDuePaisa: snap.totalInvoiceDuePaisa.toString(),
      totalInvoiceDueDisplay: formatPaisaToPkr(snap.totalInvoiceDuePaisa),
      availableAdvancePaisa: snap.totalAvailableAdvancePaisa.toString(),
      availableAdvanceDisplay: formatPaisaToPkr(snap.totalAvailableAdvancePaisa),
      availableReturnCreditPaisa: snap.totalAvailableReturnCreditPaisa.toString(),
      availableReturnCreditDisplay: formatPaisaToPkr(snap.totalAvailableReturnCreditPaisa),
      netPayablePaisa: snap.computedNetPayablePaisa.toString(),
      netPayableDisplay: formatPaisaToPkr(snap.computedNetPayablePaisa),
    },
    items,
    nextCursor: hasMore && last ? { occurredAt: last.occurredAt, id: last.id } : null,
  };
}

async function getPayablesSummary(prisma) {
  const suppliers = await prisma.supplier.findMany({
    select: { id: true, isActive: true },
  });

  let totalInvoiceDuePaisa = 0n;
  let totalAvailableAdvancePaisa = 0n;
  let totalAvailableReturnCreditPaisa = 0n;
  let totalNetPayablePaisa = 0n;
  let suppliersWithPayableCount = 0;
  let activeSupplierCount = 0;

  for (const s of suppliers) {
    if (s.isActive) activeSupplierCount += 1;
    const snap = await computeSupplierSnapshotInTx(prisma, s.id);
    totalInvoiceDuePaisa += snap.totalInvoiceDuePaisa;
    totalAvailableAdvancePaisa += snap.totalAvailableAdvancePaisa;
    totalAvailableReturnCreditPaisa += snap.totalAvailableReturnCreditPaisa;
    totalNetPayablePaisa += snap.computedNetPayablePaisa;
    if (snap.computedNetPayablePaisa > 0n) {
      suppliersWithPayableCount += 1;
    }
  }

  return {
    totalSuppliers: suppliers.length,
    activeSupplierCount,
    suppliersWithPayableCount,
    totalInvoiceDuePaisa: totalInvoiceDuePaisa.toString(),
    totalInvoiceDueDisplay: formatPaisaToPkr(totalInvoiceDuePaisa),
    totalAvailableAdvancePaisa: totalAvailableAdvancePaisa.toString(),
    totalAvailableAdvanceDisplay: formatPaisaToPkr(totalAvailableAdvancePaisa),
    totalAvailableReturnCreditPaisa: totalAvailableReturnCreditPaisa.toString(),
    totalAvailableReturnCreditDisplay: formatPaisaToPkr(totalAvailableReturnCreditPaisa),
    totalNetPayablePaisa: totalNetPayablePaisa.toString(),
    totalNetPayableDisplay: formatPaisaToPkr(totalNetPayablePaisa),
  };
}

const verifyReconciliationSchema = z.object({
  supplierId: z.string().trim().min(1),
});

async function verifySupplierReconciliation(prisma, input) {
  const parsed = verifyReconciliationSchema.parse(input);
  const supplier = await prisma.supplier.findUnique({ where: { id: parsed.supplierId } });
  if (!supplier) {
    throw new AppError('NOT_FOUND', 'Supplier was not found.');
  }
  const snap = await computeSupplierSnapshotInTx(prisma, supplier.id);
  return {
    supplierId: supplier.id,
    isReconciled: snap.isReconciled,
    totalInvoiceDuePaisa: snap.totalInvoiceDuePaisa.toString(),
    totalAvailableAdvancePaisa: snap.totalAvailableAdvancePaisa.toString(),
    totalAvailableReturnCreditPaisa: snap.totalAvailableReturnCreditPaisa.toString(),
    computedNetPayablePaisa: snap.computedNetPayablePaisa.toString(),
    ledgerPayableBalancePaisa: snap.ledgerPayableBalancePaisa.toString(),
    lastRunningPayablePaisa: snap.lastRunningPayablePaisa.toString(),
    ledgerEntryCount: snap.ledgerEntryCount,
  };
}

module.exports = {
  allocateSequenceNumber,
  sha256Canonical,
  computeSupplierSnapshotInTx,
  appendSupplierLedgerEntryInTx,
  assertSupplierReconciledInTx,
  recordSupplierPayment,
  reverseSupplierPayment,
  applySupplierAdvance,
  reverseSupplierAdvanceApplication,
  allocateSupplierReturnCredit,
  reverseSupplierReturnCreditAllocation,
  refundSupplierAdvance,
  listSupplierPayments,
  getSupplierPayment,
  listSupplierLedger,
  getPayablesSummary,
  verifySupplierReconciliation,
};
