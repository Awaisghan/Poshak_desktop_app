const crypto = require('crypto');
const { z } = require('zod');
const { AppError } = require('../utils/errors.cjs');
const { parsePkrToPaisa, formatPaisaToPkr } = require('../utils/currency.cjs');
const { recordAudit } = require('./audit.service.cjs');
const { recordAutoCashMovementIfOpenInTx } = require('./cash.service.cjs');
const { requireActor, runStockTxWithRetry } = require('./inventory.service.cjs');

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

/**
 * Computes all 5 authoritative financial quantities for a customer inside a transaction
 * directly from immutable source records:
 *   a. InvoiceRemainingDue(s)
 *   b. PaymentAdvanceAvailable(p) (= UnallocatedReversible(p))
 *   c. ReturnCreditAvailable(r)
 *   d. CustomerTotalOutstanding(c)
 *   e. LedgerRunningBalance(c)
 */
async function computeCustomerSnapshotInTx(tx, customerId) {
  const [
    sales,
    payments,
    returns,
    ledgerEntries,
  ] = await Promise.all([
    tx.sale.findMany({
      where: { customerId },
      orderBy: [{ soldAt: 'asc' }, { id: 'asc' }],
      include: {
        customerAllocations: {
          include: { reversals: true },
        },
        returnCreditAllocs: {
          include: { reversals: true },
        },
        advanceApplications: {
          include: { reversals: true },
        },
      },
    }),
    tx.customerPayment.findMany({
      where: { customerId },
      orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
      include: {
        allocations: {
          include: { reversals: true },
        },
        reversals: true,
        advanceApplications: {
          include: { reversals: true },
        },
        advanceRefunds: true,
      },
    }),
    tx.salesReturn.findMany({
      where: { customerId },
      orderBy: [{ processedAt: 'asc' }, { id: 'asc' }],
      include: {
        creditAllocations: {
          include: { reversals: true },
        },
        advanceRefunds: true,
      },
    }),
    tx.customerLedgerEntry.findMany({
      where: { customerId },
      orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    }),
  ]);

  const invoiceSummaries = new Map();
  let totalInvoiceDuePaisa = 0n;

  for (const s of sales) {
    let netPaymentAllocPaisa = 0n;
    for (const a of s.customerAllocations) {
      const revSum = a.reversals.reduce((acc, r) => acc + r.reversedPaisa, 0n);
      if (revSum > a.allocatedPaisa) {
        throw new AppError(
          'RECONCILIATION_ERROR',
          `Allocation reversal exceeds original payment allocation on invoice ${s.invoiceNo}.`,
        );
      }
      netPaymentAllocPaisa += a.allocatedPaisa - revSum;
    }

    let netReturnAllocPaisa = 0n;
    for (const a of s.returnCreditAllocs) {
      const revSum = a.reversals.reduce((acc, r) => acc + r.reversedPaisa, 0n);
      if (revSum > a.allocatedPaisa) {
        throw new AppError(
          'RECONCILIATION_ERROR',
          `Return-credit reversal exceeds original allocation on invoice ${s.invoiceNo}.`,
        );
      }
      netReturnAllocPaisa += a.allocatedPaisa - revSum;
    }

    let netAdvanceAppPaisa = 0n;
    for (const a of s.advanceApplications) {
      const revSum = a.reversals.reduce((acc, r) => acc + r.reversedPaisa, 0n);
      if (revSum > a.appliedPaisa) {
        throw new AppError(
          'RECONCILIATION_ERROR',
          `Advance application reversal exceeds applied amount on invoice ${s.invoiceNo}.`,
        );
      }
      netAdvanceAppPaisa += a.appliedPaisa - revSum;
    }

    const remainingDuePaisa =
      s.creditAmountPaisa - netPaymentAllocPaisa - netReturnAllocPaisa - netAdvanceAppPaisa;
    if (remainingDuePaisa < 0n || remainingDuePaisa > s.creditAmountPaisa) {
      throw new AppError(
        'RECONCILIATION_ERROR',
        `Invoice ${s.invoiceNo} remaining due (${remainingDuePaisa}) violated bounds [0, ${s.creditAmountPaisa}].`,
      );
    }

    totalInvoiceDuePaisa += remainingDuePaisa;
    invoiceSummaries.set(s.id, {
      saleId: s.id,
      invoiceNo: s.invoiceNo,
      soldAt: s.soldAt,
      grandTotalPaisa: s.grandTotalPaisa,
      creditAmountPaisa: s.creditAmountPaisa,
      netPaymentAllocPaisa,
      netReturnAllocPaisa,
      netAdvanceAppPaisa,
      remainingDuePaisa,
    });
  }

  const paymentSummaries = new Map();
  let totalPaymentAdvancePaisa = 0n;

  for (const p of payments) {
    const initialAllocSum = p.allocations.reduce((acc, a) => acc + a.allocatedPaisa, 0n);
    if (initialAllocSum > p.amountPaisa || p.unallocatedPaisa !== p.amountPaisa - initialAllocSum) {
      throw new AppError(
        'RECONCILIATION_ERROR',
        `Payment ${p.receiptNo} unallocatedPaisa does not reconcile with initial allocations.`,
      );
    }

    const totalReversedFromPayment = p.reversals.reduce(
      (acc, r) => acc + r.reversalAmountPaisa,
      0n,
    );
    if (totalReversedFromPayment > p.amountPaisa) {
      throw new AppError(
        'RECONCILIATION_ERROR',
        `Cumulative reversals exceed payment ${p.receiptNo} amount.`,
      );
    }

    const priorUnallocatedReversals = p.reversals.reduce(
      (acc, r) => acc + r.unallocatedReversedPaisa,
      0n,
    );

    let netAdvanceApplications = 0n;
    for (const app of p.advanceApplications) {
      const revSum = app.reversals.reduce((acc, r) => acc + r.reversedPaisa, 0n);
      if (revSum > app.appliedPaisa) {
        throw new AppError(
          'RECONCILIATION_ERROR',
          `Advance application reversal exceeds original application on ${p.receiptNo}.`,
        );
      }
      netAdvanceApplications += app.appliedPaisa - revSum;
    }

    const totalAdvanceRefunds = p.advanceRefunds.reduce((acc, r) => acc + r.amountPaisa, 0n);

    const availableAdvancePaisa =
      p.unallocatedPaisa -
      netAdvanceApplications -
      totalAdvanceRefunds -
      priorUnallocatedReversals;

    if (availableAdvancePaisa < 0n) {
      throw new AppError(
        'RECONCILIATION_ERROR',
        `Payment ${p.receiptNo} unallocated advance was over-consumed (${availableAdvancePaisa}).`,
      );
    }

    totalPaymentAdvancePaisa += availableAdvancePaisa;
    paymentSummaries.set(p.id, {
      paymentId: p.id,
      receiptNo: p.receiptNo,
      receivedAt: p.receivedAt,
      amountPaisa: p.amountPaisa,
      unallocatedPaisa: p.unallocatedPaisa,
      netAdvanceApplications,
      totalAdvanceRefunds,
      priorUnallocatedReversals,
      availableAdvancePaisa,
    });
  }

  const returnSummaries = new Map();
  let totalReturnCreditPaisa = 0n;

  for (const r of returns) {
    let netAllocatedCreditPaisa = 0n;
    for (const a of r.creditAllocations) {
      const revSum = a.reversals.reduce((acc, rv) => acc + rv.reversedPaisa, 0n);
      if (revSum > a.allocatedPaisa) {
        throw new AppError(
          'RECONCILIATION_ERROR',
          `Return credit reversal exceeds original allocation on ${r.returnNo}.`,
        );
      }
      netAllocatedCreditPaisa += a.allocatedPaisa - revSum;
    }

    const refundedCreditPaisa = r.advanceRefunds.reduce((acc, rf) => acc + rf.amountPaisa, 0n);
    const availableCreditPaisa =
      r.customerCreditPaisa - netAllocatedCreditPaisa - refundedCreditPaisa;

    if (availableCreditPaisa < 0n) {
      throw new AppError(
        'RECONCILIATION_ERROR',
        `Return ${r.returnNo} customer credit was over-consumed (${availableCreditPaisa}).`,
      );
    }

    totalReturnCreditPaisa += availableCreditPaisa;
    returnSummaries.set(r.id, {
      salesReturnId: r.id,
      returnNo: r.returnNo,
      originalSaleId: r.originalSaleId,
      processedAt: r.processedAt,
      customerCreditPaisa: r.customerCreditPaisa,
      netAllocatedCreditPaisa,
      refundedCreditPaisa,
      availableCreditPaisa,
    });
  }

  let ledgerAggregateBalancePaisa = 0n;
  for (const e of ledgerEntries) {
    ledgerAggregateBalancePaisa += e.debitPaisa - e.creditPaisa;
    if (e.runningBalancePaisa !== ledgerAggregateBalancePaisa) {
      throw new AppError(
        'RECONCILIATION_ERROR',
        `Ledger entry ${e.id} runningBalancePaisa (${e.runningBalancePaisa}) diverged from aggregate (${ledgerAggregateBalancePaisa}).`,
      );
    }
  }

  const latestRunningBalancePaisa =
    ledgerEntries.length > 0
      ? ledgerEntries[ledgerEntries.length - 1].runningBalancePaisa
      : 0n;

  const customerTotalOutstandingPaisa =
    totalInvoiceDuePaisa - totalPaymentAdvancePaisa - totalReturnCreditPaisa;

  return {
    customerId,
    invoiceSummaries,
    paymentSummaries,
    returnSummaries,
    totalInvoiceDuePaisa,
    totalPaymentAdvancePaisa,
    totalReturnCreditPaisa,
    totalAdvanceAvailablePaisa: totalPaymentAdvancePaisa + totalReturnCreditPaisa,
    customerTotalOutstandingPaisa,
    ledgerAggregateBalancePaisa,
    latestRunningBalancePaisa,
    lastOccurredAt:
      ledgerEntries.length > 0 ? ledgerEntries[ledgerEntries.length - 1].occurredAt : null,
  };
}

/**
 * Enforces the master reconciliation identity at transaction commit time:
 * LedgerBalance(c) === LatestRunningBalance(c) === TotalInvoiceDue(c) - PaymentAdvanceAvailable(c) - ReturnCreditAvailable(c).
 */
async function assertCustomerReconciliationInTx(tx, customerId) {
  const snap = await computeCustomerSnapshotInTx(tx, customerId);
  if (
    snap.ledgerAggregateBalancePaisa !== snap.latestRunningBalancePaisa ||
    snap.ledgerAggregateBalancePaisa !== snap.customerTotalOutstandingPaisa
  ) {
    throw new AppError(
      'RECONCILIATION_ERROR',
      `Customer ${customerId} reconciliation failed: ledger=${snap.ledgerAggregateBalancePaisa}, running=${snap.latestRunningBalancePaisa}, netOutstanding=${snap.customerTotalOutstandingPaisa}.`,
    );
  }
  return snap;
}

/**
 * Appends an immutable CustomerLedgerEntry with monotonic occurredAt and exact runningBalancePaisa.
 */
async function appendCustomerLedgerEntryInTx(tx, params) {
  const latest = await tx.customerLedgerEntry.findFirst({
    where: { customerId: params.customerId },
    orderBy: [{ occurredAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
  });

  const priorBalance = latest ? latest.runningBalancePaisa : 0n;
  const debitPaisa = params.debitPaisa ?? 0n;
  const creditPaisa = params.creditPaisa ?? 0n;
  if ((debitPaisa > 0n && creditPaisa > 0n) || (debitPaisa === 0n && creditPaisa === 0n)) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Ledger entry must have strictly positive debitPaisa XOR creditPaisa.',
    );
  }

  let occurredAt = params.occurredAt ? new Date(params.occurredAt) : new Date();
  if (latest && occurredAt.getTime() <= latest.occurredAt.getTime()) {
    occurredAt = new Date(latest.occurredAt.getTime() + 1);
  }

  const runningBalancePaisa = priorBalance + debitPaisa - creditPaisa;

  return tx.customerLedgerEntry.create({
    data: {
      customerId: params.customerId,
      entryType: params.entryType,
      referenceType: params.referenceType,
      referenceId: params.referenceId,
      debitPaisa,
      creditPaisa,
      runningBalancePaisa,
      description: params.description,
      occurredAt,
      actorId: params.actor.actorId,
      actorName: params.actor.actorName,
    },
  });
}

function serializeCustomer(row, financial) {
  const invoiceDue = financial?.totalInvoiceDuePaisa ?? 0n;
  const advanceAvail = financial?.totalAdvanceAvailablePaisa ?? 0n;
  const netBalance = financial?.customerTotalOutstandingPaisa ?? 0n;

  return {
    id: row.id,
    customerCode: row.customerCode,
    name: row.name,
    phone: row.phone ?? null,
    email: row.email ?? null,
    address: row.address ?? null,
    notes: row.notes ?? null,
    creditLimitPaisa: row.creditLimitPaisa !== null ? row.creditLimitPaisa.toString() : null,
    creditLimitDisplay:
      row.creditLimitPaisa !== null ? formatPaisaToPkr(row.creditLimitPaisa) : null,
    isActive: row.isActive,
    totalInvoiceDuePaisa: invoiceDue.toString(),
    totalInvoiceDueDisplay: formatPaisaToPkr(invoiceDue),
    availableAdvancePaisa: advanceAvail.toString(),
    availableAdvanceDisplay: formatPaisaToPkr(advanceAvail),
    netBalancePaisa: netBalance.toString(),
    netBalanceDisplay: formatPaisaToPkr(netBalance < 0n ? -netBalance : netBalance),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const optionalEmailSchema = z
  .string()
  .trim()
  .max(120)
  .refine((v) => v === '' || z.string().email().safeParse(v).success, 'Invalid email address')
  .nullable()
  .optional();

const createCustomerSchema = z.object({
  name: z.string().trim().min(1, 'Customer name is required').max(120),
  phone: z.string().trim().max(40).nullable().optional(),
  email: optionalEmailSchema,
  address: z.string().trim().max(250).nullable().optional(),
  notes: z.string().trim().max(300).nullable().optional(),
  creditLimitPkr: z.string().trim().max(40).nullable().optional(),
});

async function createCustomer(prisma, input, actorInput) {
  const actor = requireActor(actorInput);
  const parsed = createCustomerSchema.parse(input);
  const creditLimitPaisa =
    parsed.creditLimitPkr && parsed.creditLimitPkr.trim() !== ''
      ? parsePkrToPaisa(parsed.creditLimitPkr, { allowNegative: false })
      : null;

  return runStockTxWithRetry(() =>
    prisma.$transaction(async (tx) => {
      const customerCode = await allocateSequenceNumber(tx, 'CUSTOMER_CODE', 'CUST');
      const created = await tx.customer.create({
        data: {
          customerCode,
          name: parsed.name,
          phone: parsed.phone?.trim() || null,
          email: parsed.email?.trim() || null,
          address: parsed.address?.trim() || null,
          notes: parsed.notes?.trim() || null,
          creditLimitPaisa,
          isActive: true,
        },
      });

      await recordAudit(tx, {
        actorId: actor.actorId,
        actorName: actor.actorName,
        action: 'CUSTOMER_CREATED',
        entityType: 'Customer',
        entityId: created.id,
        after: {
          customerCode: created.customerCode,
          name: created.name,
          phone: created.phone,
          creditLimitPaisa: creditLimitPaisa !== null ? creditLimitPaisa.toString() : null,
        },
      });

      return serializeCustomer(created, null);
    }),
  );
}

const updateCustomerSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1).max(120).optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  email: optionalEmailSchema,
  address: z.string().trim().max(250).nullable().optional(),
  notes: z.string().trim().max(300).nullable().optional(),
  creditLimitPkr: z.string().trim().max(40).nullable().optional(),
  isActive: z.boolean().optional(),
});

async function updateCustomer(prisma, input, actorInput) {
  const actor = requireActor(actorInput);
  const parsed = updateCustomerSchema.parse(input);

  let creditLimitUpdate;
  if (parsed.creditLimitPkr !== undefined) {
    creditLimitUpdate =
      parsed.creditLimitPkr && parsed.creditLimitPkr.trim() !== ''
        ? parsePkrToPaisa(parsed.creditLimitPkr, { allowNegative: false })
        : null;
  }

  return runStockTxWithRetry(() =>
    prisma.$transaction(async (tx) => {
      const existing = await tx.customer.findUnique({ where: { id: parsed.id } });
      if (!existing) {
        throw new AppError('NOT_FOUND', 'Customer was not found.');
      }

      const updated = await tx.customer.update({
        where: { id: existing.id },
        data: {
          ...(parsed.name !== undefined ? { name: parsed.name } : {}),
          ...(parsed.phone !== undefined ? { phone: parsed.phone?.trim() || null } : {}),
          ...(parsed.email !== undefined ? { email: parsed.email?.trim() || null } : {}),
          ...(parsed.address !== undefined ? { address: parsed.address?.trim() || null } : {}),
          ...(parsed.notes !== undefined ? { notes: parsed.notes?.trim() || null } : {}),
          ...(creditLimitUpdate !== undefined ? { creditLimitPaisa: creditLimitUpdate } : {}),
          ...(parsed.isActive !== undefined ? { isActive: parsed.isActive } : {}),
        },
      });

      const action =
        parsed.isActive !== undefined && parsed.isActive !== existing.isActive
          ? parsed.isActive
            ? 'CUSTOMER_RESTORED'
            : 'CUSTOMER_ARCHIVED'
          : 'CUSTOMER_UPDATED';

      await recordAudit(tx, {
        actorId: actor.actorId,
        actorName: actor.actorName,
        action,
        entityType: 'Customer',
        entityId: updated.id,
        before: {
          name: existing.name,
          phone: existing.phone,
          isActive: existing.isActive,
          creditLimitPaisa:
            existing.creditLimitPaisa !== null ? existing.creditLimitPaisa.toString() : null,
        },
        after: {
          name: updated.name,
          phone: updated.phone,
          isActive: updated.isActive,
          creditLimitPaisa:
            updated.creditLimitPaisa !== null ? updated.creditLimitPaisa.toString() : null,
        },
      });

      const snap = await computeCustomerSnapshotInTx(tx, updated.id);
      return serializeCustomer(updated, snap);
    }),
  );
}

async function archiveCustomer(prisma, input, actorInput) {
  const parsed = getCustomerSchema.parse(input);
  return updateCustomer(prisma, { id: parsed.id, isActive: false }, actorInput);
}

async function restoreCustomer(prisma, input, actorInput) {
  const parsed = getCustomerSchema.parse(input);
  return updateCustomer(prisma, { id: parsed.id, isActive: true }, actorInput);
}

const listCustomersSchema = z.object({
  limit: z.number().int().min(1).max(100).optional().default(25),
  cursor: z
    .object({
      name: z.string().min(1),
      id: z.string().min(1),
    })
    .nullable()
    .optional(),
  search: z.string().trim().max(120).optional(),
  includeInactive: z.boolean().optional().default(false),
  onlyWithPendingBalance: z.boolean().optional().default(false),
});

async function listCustomers(prisma, input = {}) {
  const parsed = listCustomersSchema.parse(input);
  const limit = parsed.limit;

  const where = {
    ...(parsed.includeInactive ? {} : { isActive: true }),
    ...(parsed.search
      ? {
          OR: [
            { name: { contains: parsed.search } },
            { phone: { contains: parsed.search } },
            { customerCode: { contains: parsed.search } },
          ],
        }
      : {}),
    ...(parsed.cursor
      ? {
          OR: [
            { name: { gt: parsed.cursor.name } },
            { name: parsed.cursor.name, id: { gt: parsed.cursor.id } },
          ],
        }
      : {}),
  };

  if (!parsed.onlyWithPendingBalance) {
    const rows = await prisma.customer.findMany({
      where,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: limit + 1,
    });
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;

    const items = [];
    for (const r of pageRows) {
      const snap = await computeCustomerSnapshotInTx(prisma, r.id);
      items.push(serializeCustomer(r, snap));
    }
    const last = items[items.length - 1];
    return {
      items,
      nextCursor: hasMore && last ? { name: last.name, id: last.id } : null,
    };
  }

  // Filter strictly to customers with positive net receivable
  const allMatching = await prisma.customer.findMany({
    where,
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
  const filtered = [];
  for (const r of allMatching) {
    const snap = await computeCustomerSnapshotInTx(prisma, r.id);
    if (snap.customerTotalOutstandingPaisa > 0n) {
      filtered.push(serializeCustomer(r, snap));
      if (filtered.length > limit) break;
    }
  }
  const hasMore = filtered.length > limit;
  const items = hasMore ? filtered.slice(0, limit) : filtered;
  const last = items[items.length - 1];
  return {
    items,
    nextCursor: hasMore && last ? { name: last.name, id: last.id } : null,
  };
}

const getCustomerSchema = z.object({
  id: z.string().trim().min(1),
});

async function getCustomer(prisma, input) {
  const parsed = getCustomerSchema.parse(input);
  const customer = await prisma.customer.findUnique({ where: { id: parsed.id } });
  if (!customer) {
    throw new AppError('NOT_FOUND', 'Customer was not found.');
  }

  const snap = await computeCustomerSnapshotInTx(prisma, customer.id);
  const unpaidInvoices = Array.from(snap.invoiceSummaries.values())
    .filter((inv) => inv.remainingDuePaisa > 0n)
    .map((inv) => ({
      saleId: inv.saleId,
      invoiceNo: inv.invoiceNo,
      soldAt: inv.soldAt.toISOString(),
      grandTotalPaisa: inv.grandTotalPaisa.toString(),
      grandTotalDisplay: formatPaisaToPkr(inv.grandTotalPaisa),
      creditAmountPaisa: inv.creditAmountPaisa.toString(),
      creditAmountDisplay: formatPaisaToPkr(inv.creditAmountPaisa),
      remainingDuePaisa: inv.remainingDuePaisa.toString(),
      remainingDueDisplay: formatPaisaToPkr(inv.remainingDuePaisa),
    }));

  const availablePaymentAdvances = Array.from(snap.paymentSummaries.values())
    .filter((p) => p.availableAdvancePaisa > 0n)
    .map((p) => ({
      paymentId: p.paymentId,
      receiptNo: p.receiptNo,
      receivedAt: p.receivedAt.toISOString(),
      availableAdvancePaisa: p.availableAdvancePaisa.toString(),
      availableAdvanceDisplay: formatPaisaToPkr(p.availableAdvancePaisa),
    }));

  const availableReturnCredits = Array.from(snap.returnSummaries.values())
    .filter((r) => r.availableCreditPaisa > 0n)
    .map((r) => ({
      salesReturnId: r.salesReturnId,
      returnNo: r.returnNo,
      originalSaleId: r.originalSaleId,
      processedAt: r.processedAt.toISOString(),
      availableCreditPaisa: r.availableCreditPaisa.toString(),
      availableCreditDisplay: formatPaisaToPkr(r.availableCreditPaisa),
    }));

  return {
    ...serializeCustomer(customer, snap),
    paymentAdvanceAvailablePaisa: snap.totalPaymentAdvancePaisa.toString(),
    paymentAdvanceAvailableDisplay: formatPaisaToPkr(snap.totalPaymentAdvancePaisa),
    returnCreditAvailablePaisa: snap.totalReturnCreditPaisa.toString(),
    returnCreditAvailableDisplay: formatPaisaToPkr(snap.totalReturnCreditPaisa),
    unpaidInvoices,
    availablePaymentAdvances,
    availableReturnCredits,
  };
}

async function getReceivablesSummary(prisma) {
  const customers = await prisma.customer.findMany({ select: { id: true } });
  let totalReceivablePaisa = 0n;
  let totalAdvanceLiabilityPaisa = 0n;
  let customersWithPendingDebt = 0;

  for (const c of customers) {
    const snap = await computeCustomerSnapshotInTx(prisma, c.id);
    if (snap.customerTotalOutstandingPaisa > 0n) {
      totalReceivablePaisa += snap.customerTotalOutstandingPaisa;
      customersWithPendingDebt += 1;
    } else if (snap.customerTotalOutstandingPaisa < 0n) {
      totalAdvanceLiabilityPaisa += -snap.customerTotalOutstandingPaisa;
    }
  }

  return {
    totalCustomers: customers.length,
    customersWithPendingDebt,
    totalReceivablePaisa: totalReceivablePaisa.toString(),
    totalReceivableDisplay: formatPaisaToPkr(totalReceivablePaisa),
    totalAdvanceLiabilityPaisa: totalAdvanceLiabilityPaisa.toString(),
    totalAdvanceLiabilityDisplay: formatPaisaToPkr(totalAdvanceLiabilityPaisa),
  };
}

async function verifyCustomerReconciliation(prisma, input) {
  const parsed = getCustomerSchema.parse(input);
  const customer = await prisma.customer.findUnique({ where: { id: parsed.id } });
  if (!customer) {
    throw new AppError('NOT_FOUND', 'Customer was not found.');
  }
  const snap = await assertCustomerReconciliationInTx(prisma, customer.id);
  return {
    customerId: customer.id,
    isReconciled: true,
    totalInvoiceDuePaisa: snap.totalInvoiceDuePaisa.toString(),
    paymentAdvanceAvailablePaisa: snap.totalPaymentAdvancePaisa.toString(),
    returnCreditAvailablePaisa: snap.totalReturnCreditPaisa.toString(),
    customerTotalOutstandingPaisa: snap.customerTotalOutstandingPaisa.toString(),
    ledgerRunningBalancePaisa: snap.latestRunningBalancePaisa.toString(),
  };
}

function serializePayment(p) {
  return {
    id: p.id,
    receiptNo: p.receiptNo,
    clientRequestId: p.clientRequestId ?? null,
    customerId: p.customerId,
    customerName: p.customer?.name ?? '',
    customerCode: p.customer?.customerCode ?? '',
    type: p.type,
    method: p.method,
    amountPaisa: p.amountPaisa.toString(),
    amountDisplay: formatPaisaToPkr(p.amountPaisa),
    cashTenderedPaisa: p.cashTenderedPaisa.toString(),
    cashTenderedDisplay: formatPaisaToPkr(p.cashTenderedPaisa),
    changeReturnedPaisa: p.changeReturnedPaisa.toString(),
    changeReturnedDisplay: formatPaisaToPkr(p.changeReturnedPaisa),
    unallocatedPaisa: p.unallocatedPaisa.toString(),
    unallocatedDisplay: formatPaisaToPkr(p.unallocatedPaisa),
    referenceNo: p.referenceNo ?? null,
    notes: p.notes ?? null,
    receivedAt: p.receivedAt.toISOString(),
    actorId: p.actorId,
    actorName: p.actorName,
    allocations: (p.allocations ?? []).map((a) => ({
      id: a.id,
      saleId: a.saleId,
      invoiceNo: a.sale?.invoiceNo ?? '',
      allocatedPaisa: a.allocatedPaisa.toString(),
      allocatedDisplay: formatPaisaToPkr(a.allocatedPaisa),
    })),
    reversals: (p.reversals ?? []).map((r) => ({
      id: r.id,
      reversalNo: r.reversalNo,
      reversalAmountPaisa: r.reversalAmountPaisa.toString(),
      reversalAmountDisplay: formatPaisaToPkr(r.reversalAmountPaisa),
      unallocatedReversedPaisa: r.unallocatedReversedPaisa.toString(),
      reason: r.reason,
      reversedAt: r.reversedAt.toISOString(),
      actorName: r.actorName,
    })),
  };
}

const INCLUDE_FULL_PAYMENT = {
  customer: { select: { id: true, name: true, customerCode: true, phone: true } },
  allocations: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: { sale: { select: { id: true, invoiceNo: true } } },
  },
  reversals: {
    orderBy: [{ reversedAt: 'asc' }, { id: 'asc' }],
  },
};

const receiveCustomerPaymentSchema = z.object({
  clientRequestId: z.string().trim().min(1).max(120).optional(),
  customerId: z.string().trim().min(1),
  type: z.enum(['PAYMENT', 'ADVANCE_DEPOSIT']).optional().default('PAYMENT'),
  amountPkr: z.string().trim().min(1).max(40),
  cashTenderedPkr: z.string().trim().max(40).optional(),
  allocationMode: z
    .enum(['AUTO_FIFO', 'MANUAL', 'UNALLOCATED_ADVANCE'])
    .optional()
    .default('AUTO_FIFO'),
  allocations: z
    .array(
      z.object({
        saleId: z.string().trim().min(1),
        amountPkr: z.string().trim().min(1).max(40),
      }),
    )
    .max(200)
    .optional(),
  allowAdvance: z.boolean().optional().default(false),
  referenceNo: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(300).nullable().optional(),
});

async function receiveCustomerPayment(prisma, input, actorInput) {
  const actor = requireActor(actorInput);
  const parsed = receiveCustomerPaymentSchema.parse(input);

  const amountPaisa = parsePkrToPaisa(parsed.amountPkr, { allowNegative: false });
  if (amountPaisa <= 0n) {
    throw new AppError('VALIDATION_ERROR', 'Payment amount must be greater than zero.');
  }
  const cashTenderedPaisa =
    parsed.cashTenderedPkr && parsed.cashTenderedPkr.trim() !== ''
      ? parsePkrToPaisa(parsed.cashTenderedPkr, { allowNegative: false })
      : amountPaisa;
  if (cashTenderedPaisa < amountPaisa) {
    throw new AppError(
      'INSUFFICIENT_PAYMENT',
      'Cash tendered cannot be less than recorded payment amount.',
    );
  }
  const changeReturnedPaisa = cashTenderedPaisa - amountPaisa;

  const manualAllocs = (parsed.allocations ?? []).map((a) => ({
    saleId: a.saleId,
    amountPaisa: parsePkrToPaisa(a.amountPkr, { allowNegative: false }),
  }));

  const clientRequestId = parsed.clientRequestId?.trim() || null;
  const requestHash = clientRequestId
    ? sha256Canonical({
        customerId: parsed.customerId,
        type: parsed.type,
        amountPaisa: amountPaisa.toString(),
        cashTenderedPaisa: cashTenderedPaisa.toString(),
        allocationMode: parsed.allocationMode,
        allocations: manualAllocs.map((a) => ({
          saleId: a.saleId,
          amountPaisa: a.amountPaisa.toString(),
        })),
        allowAdvance: parsed.allowAdvance,
        referenceNo: parsed.referenceNo?.trim() || null,
        notes: parsed.notes?.trim() || null,
      })
    : null;

  try {
    return await runStockTxWithRetry(() =>
      prisma.$transaction(async (tx) => {
        if (clientRequestId) {
          const existing = await tx.customerPayment.findUnique({
            where: { clientRequestId },
            include: INCLUDE_FULL_PAYMENT,
          });
          if (existing) {
            if (existing.requestHash !== requestHash) {
              throw new AppError(
                'IDEMPOTENCY_KEY_REUSE',
                'This payment clientRequestId was already used with different details.',
              );
            }
            return { payment: serializePayment(existing), idempotentReplay: true };
          }
        }

        const customer = await tx.customer.findUnique({ where: { id: parsed.customerId } });
        if (!customer) {
          throw new AppError('NOT_FOUND', 'Customer was not found.');
        }

        const snap = await computeCustomerSnapshotInTx(tx, customer.id);
        const plannedAllocations = [];
        let allocatedTotalPaisa = 0n;

        if (parsed.type === 'ADVANCE_DEPOSIT' || parsed.allocationMode === 'UNALLOCATED_ADVANCE') {
          if (!customer.isActive) {
            throw new AppError(
              'CUSTOMER_INACTIVE',
              'Archived customers cannot make new advance deposits.',
            );
          }
          if (manualAllocs.length > 0) {
            throw new AppError(
              'VALIDATION_ERROR',
              'Advance deposit cannot include manual invoice allocations.',
            );
          }
        } else if (parsed.allocationMode === 'MANUAL') {
          const seenSales = new Set();
          for (const item of manualAllocs) {
            if (item.amountPaisa <= 0n) {
              throw new AppError('VALIDATION_ERROR', 'Allocated amount must be positive.');
            }
            if (seenSales.has(item.saleId)) {
              throw new AppError(
                'VALIDATION_ERROR',
                'Duplicate invoice in manual payment allocations.',
              );
            }
            seenSales.add(item.saleId);

            const inv = snap.invoiceSummaries.get(item.saleId);
            if (!inv) {
              throw new AppError(
                'FORBIDDEN_OWNERSHIP',
                `Invoice ${item.saleId} does not belong to customer ${customer.customerCode}.`,
              );
            }
            if (item.amountPaisa > inv.remainingDuePaisa) {
              throw new AppError(
                'ALLOCATION_EXCEEDS_DUE',
                `Allocation (${formatPaisaToPkr(item.amountPaisa)}) exceeds remaining due (${formatPaisaToPkr(inv.remainingDuePaisa)}) on ${inv.invoiceNo}.`,
              );
            }
            plannedAllocations.push({ saleId: inv.saleId, allocatedPaisa: item.amountPaisa });
            allocatedTotalPaisa += item.amountPaisa;
          }
          if (allocatedTotalPaisa > amountPaisa) {
            throw new AppError(
              'VALIDATION_ERROR',
              'Sum of manual invoice allocations exceeds payment amount.',
            );
          }
        } else {
          // AUTO_FIFO across oldest unpaid invoices
          let remainingToAllocate = amountPaisa;
          for (const inv of snap.invoiceSummaries.values()) {
            if (remainingToAllocate <= 0n) break;
            if (inv.remainingDuePaisa <= 0n) continue;
            const take =
              inv.remainingDuePaisa < remainingToAllocate
                ? inv.remainingDuePaisa
                : remainingToAllocate;
            plannedAllocations.push({ saleId: inv.saleId, allocatedPaisa: take });
            allocatedTotalPaisa += take;
            remainingToAllocate -= take;
          }
        }

        const unallocatedPaisa = amountPaisa - allocatedTotalPaisa;
        const allowAdvance = parsed.type === 'ADVANCE_DEPOSIT' || parsed.allowAdvance;
        if (unallocatedPaisa > 0n && !allowAdvance) {
          throw new AppError(
            'OVERPAYMENT_NOT_ALLOWED',
            `Payment (${formatPaisaToPkr(amountPaisa)}) exceeds allocated invoice due (${formatPaisaToPkr(allocatedTotalPaisa)}). Enable advance deposit to store excess as customer advance.`,
          );
        }
        if (unallocatedPaisa > 0n && !customer.isActive) {
          throw new AppError(
            'CUSTOMER_INACTIVE',
            'Archived customers cannot record excess overpayment advances.',
          );
        }

        const receiptNo = await allocateSequenceNumber(tx, 'CUSTOMER_PAYMENT', 'RCPT');
        const createdPayment = await tx.customerPayment.create({
          data: {
            receiptNo,
            clientRequestId,
            requestHash,
            customerId: customer.id,
            type: parsed.type,
            method: 'CASH',
            amountPaisa,
            cashTenderedPaisa,
            changeReturnedPaisa,
            unallocatedPaisa,
            referenceNo: parsed.referenceNo?.trim() || null,
            notes: parsed.notes?.trim() || null,
            actorId: actor.actorId,
            actorName: actor.actorName,
          },
        });

        for (const alloc of plannedAllocations) {
          await tx.customerPaymentAllocation.create({
            data: {
              customerPaymentId: createdPayment.id,
              saleId: alloc.saleId,
              customerId: customer.id,
              allocatedPaisa: alloc.allocatedPaisa,
            },
          });
        }

        await recordAutoCashMovementIfOpenInTx(tx, {
          direction: 'IN',
          category: 'CUSTOMER_PAYMENT_CASH',
          amountPaisa,
          reason: `Customer payment ${receiptNo} (${customer.name})`,
          referenceType: 'CustomerPayment',
          referenceId: createdPayment.id,
          actor,
        });

        await appendCustomerLedgerEntryInTx(tx, {
          customerId: customer.id,
          entryType: 'CUSTOMER_PAYMENT',
          referenceType: 'CUSTOMER_PAYMENT',
          referenceId: createdPayment.id,
          creditPaisa: amountPaisa,
          description:
            parsed.type === 'ADVANCE_DEPOSIT'
              ? `Advance deposit ${receiptNo}`
              : `Customer payment ${receiptNo}`,
          actor,
        });

        await assertCustomerReconciliationInTx(tx, customer.id);

        await recordAudit(tx, {
          actorId: actor.actorId,
          actorName: actor.actorName,
          action: 'CUSTOMER_PAYMENT_RECEIVED',
          entityType: 'CustomerPayment',
          entityId: createdPayment.id,
          after: {
            receiptNo,
            customerId: customer.id,
            amountPaisa: amountPaisa.toString(),
            unallocatedPaisa: unallocatedPaisa.toString(),
            allocationCount: plannedAllocations.length,
          },
        });

        const full = await tx.customerPayment.findUniqueOrThrow({
          where: { id: createdPayment.id },
          include: INCLUDE_FULL_PAYMENT,
        });

        return { payment: serializePayment(full), idempotentReplay: false };
      }),
    );
  } catch (err) {
    if (clientRequestId && isIdempotencyUniqueError(err, 'CustomerPayment')) {
      const existing = await prisma.customerPayment.findUnique({
        where: { clientRequestId },
        include: INCLUDE_FULL_PAYMENT,
      });
      if (existing) {
        if (existing.requestHash !== requestHash) {
          throw new AppError(
            'IDEMPOTENCY_KEY_REUSE',
            'This payment clientRequestId was already used with different details.',
          );
        }
        return { payment: serializePayment(existing), idempotentReplay: true };
      }
    }
    throw err;
  }
}

const reverseCustomerPaymentSchema = z.object({
  clientRequestId: z.string().trim().min(1).max(120).optional(),
  originalPaymentId: z.string().trim().min(1),
  reason: z.string().trim().min(1, 'Reversal reason is required').max(300),
  reverseAll: z.boolean().optional().default(false),
  unallocatedReversePkr: z.string().trim().max(40).optional(),
  allocationReversals: z
    .array(
      z.object({
        originalAllocationId: z.string().trim().min(1),
        amountPkr: z.string().trim().min(1).max(40),
      }),
    )
    .max(200)
    .optional(),
});

async function reverseCustomerPayment(prisma, input, actorInput) {
  const actor = requireActor(actorInput);
  const parsed = reverseCustomerPaymentSchema.parse(input);

  const requestedUnallocPaisa =
    parsed.unallocatedReversePkr && parsed.unallocatedReversePkr.trim() !== ''
      ? parsePkrToPaisa(parsed.unallocatedReversePkr, { allowNegative: false })
      : 0n;
  const requestedAllocRevs = (parsed.allocationReversals ?? []).map((r) => ({
    originalAllocationId: r.originalAllocationId,
    reversedPaisa: parsePkrToPaisa(r.amountPkr, { allowNegative: false }),
  }));

  const clientRequestId = parsed.clientRequestId?.trim() || null;
  const requestHash = clientRequestId
    ? sha256Canonical({
        originalPaymentId: parsed.originalPaymentId,
        reason: parsed.reason,
        reverseAll: parsed.reverseAll,
        unallocatedReversePaisa: requestedUnallocPaisa.toString(),
        allocationReversals: requestedAllocRevs.map((r) => ({
          originalAllocationId: r.originalAllocationId,
          reversedPaisa: r.reversedPaisa.toString(),
        })),
      })
    : null;

  return runStockTxWithRetry(() =>
    prisma.$transaction(async (tx) => {
      if (clientRequestId) {
        const existing = await tx.customerPaymentReversal.findUnique({
          where: { clientRequestId },
          include: { allocationReversals: true },
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw new AppError(
              'IDEMPOTENCY_KEY_REUSE',
              'This payment reversal clientRequestId was already used with different details.',
            );
          }
          return {
            reversal: {
              id: existing.id,
              reversalNo: existing.reversalNo,
              reversalAmountPaisa: existing.reversalAmountPaisa.toString(),
              unallocatedReversedPaisa: existing.unallocatedReversedPaisa.toString(),
            },
            idempotentReplay: true,
          };
        }
      }

      const payment = await tx.customerPayment.findUnique({
        where: { id: parsed.originalPaymentId },
        include: {
          allocations: { include: { reversals: true } },
          reversals: true,
        },
      });
      if (!payment) {
        throw new AppError('NOT_FOUND', 'Original customer payment was not found.');
      }

      const snap = await computeCustomerSnapshotInTx(tx, payment.customerId);
      const paySnap = snap.paymentSummaries.get(payment.id);
      const unallocatedReversible = paySnap?.availableAdvancePaisa ?? 0n;

      const allocMap = new Map();
      for (const a of payment.allocations) {
        const priorRev = a.reversals.reduce((acc, r) => acc + r.reversedPaisa, 0n);
        allocMap.set(a.id, {
          alloc: a,
          reversiblePaisa: a.allocatedPaisa - priorRev,
        });
      }

      let unallocatedReversedPaisa = 0n;
      const plannedAllocRevs = [];

      if (parsed.reverseAll) {
        const priorTotalReversed = payment.reversals.reduce(
          (acc, r) => acc + r.reversalAmountPaisa,
          0n,
        );
        const fullRemainingPayment = payment.amountPaisa - priorTotalReversed;
        if (fullRemainingPayment <= 0n) {
          throw new AppError(
            'REVERSAL_AMOUNT_EXCEEDED',
            'This payment has already been completely reversed.',
          );
        }

        let sumReversibleAllocs = 0n;
        for (const { alloc, reversiblePaisa } of allocMap.values()) {
          if (reversiblePaisa > 0n) {
            plannedAllocRevs.push({ alloc, reversedPaisa: reversiblePaisa });
            sumReversibleAllocs += reversiblePaisa;
          }
        }

        const neededUnallocated = fullRemainingPayment - sumReversibleAllocs;
        if (neededUnallocated > unallocatedReversible) {
          throw new AppError(
            'REVERSAL_AMOUNT_EXCEEDED',
            `Cannot reverse full remaining payment (${formatPaisaToPkr(fullRemainingPayment)}): part of the unallocated advance was already applied or refunded in cash (only ${formatPaisaToPkr(unallocatedReversible)} unallocated is reversible).`,
          );
        }
        unallocatedReversedPaisa = neededUnallocated;
      } else {
        if (requestedUnallocPaisa > unallocatedReversible) {
          throw new AppError(
            'REVERSAL_AMOUNT_EXCEEDED',
            `Requested unallocated reversal (${formatPaisaToPkr(requestedUnallocPaisa)}) exceeds available reversible unallocated amount (${formatPaisaToPkr(unallocatedReversible)}).`,
          );
        }
        unallocatedReversedPaisa = requestedUnallocPaisa;

        const seen = new Set();
        for (const req of requestedAllocRevs) {
          if (req.reversedPaisa <= 0n) {
            throw new AppError('VALIDATION_ERROR', 'Allocation reversal amount must be positive.');
          }
          if (seen.has(req.originalAllocationId)) {
            throw new AppError('VALIDATION_ERROR', 'Duplicate allocation in reversal request.');
          }
          seen.add(req.originalAllocationId);

          const entry = allocMap.get(req.originalAllocationId);
          if (!entry) {
            throw new AppError(
              'FORBIDDEN_OWNERSHIP',
              `Allocation ${req.originalAllocationId} does not belong to payment ${payment.receiptNo}.`,
            );
          }
          if (req.reversedPaisa > entry.reversiblePaisa) {
            throw new AppError(
              'REVERSAL_AMOUNT_EXCEEDED',
              `Reversal (${formatPaisaToPkr(req.reversedPaisa)}) exceeds reversible allocation balance (${formatPaisaToPkr(entry.reversiblePaisa)}).`,
            );
          }
          plannedAllocRevs.push({ alloc: entry.alloc, reversedPaisa: req.reversedPaisa });
        }
      }

      const reversalAmountPaisa =
        unallocatedReversedPaisa +
        plannedAllocRevs.reduce((acc, r) => acc + r.reversedPaisa, 0n);

      if (reversalAmountPaisa <= 0n) {
        throw new AppError('VALIDATION_ERROR', 'Total payment reversal amount must be positive.');
      }

      const reversalNo = await allocateSequenceNumber(tx, 'PAYMENT_REVERSAL', 'REV');
      const createdReversal = await tx.customerPaymentReversal.create({
        data: {
          reversalNo,
          clientRequestId,
          requestHash,
          originalPaymentId: payment.id,
          customerId: payment.customerId,
          reversalAmountPaisa,
          unallocatedReversedPaisa,
          reason: parsed.reason,
          actorId: actor.actorId,
          actorName: actor.actorName,
        },
      });

      for (const item of plannedAllocRevs) {
        await tx.customerPaymentAllocationReversal.create({
          data: {
            paymentReversalId: createdReversal.id,
            originalAllocationId: item.alloc.id,
            originalPaymentId: payment.id,
            saleId: item.alloc.saleId,
            customerId: payment.customerId,
            reversedPaisa: item.reversedPaisa,
          },
        });
      }

      await appendCustomerLedgerEntryInTx(tx, {
        customerId: payment.customerId,
        entryType: 'PAYMENT_REVERSAL',
        referenceType: 'CUSTOMER_PAYMENT_REVERSAL',
        referenceId: createdReversal.id,
        debitPaisa: reversalAmountPaisa,
        description: `Reversal ${reversalNo} of ${payment.receiptNo}: ${parsed.reason}`,
        actor,
      });

      await assertCustomerReconciliationInTx(tx, payment.customerId);

      await recordAudit(tx, {
        actorId: actor.actorId,
        actorName: actor.actorName,
        action: 'CUSTOMER_PAYMENT_REVERSED',
        entityType: 'CustomerPaymentReversal',
        entityId: createdReversal.id,
        after: {
          reversalNo,
          originalPaymentId: payment.id,
          reversalAmountPaisa: reversalAmountPaisa.toString(),
          unallocatedReversedPaisa: unallocatedReversedPaisa.toString(),
          reason: parsed.reason,
        },
      });

      return {
        reversal: {
          id: createdReversal.id,
          reversalNo: createdReversal.reversalNo,
          reversalAmountPaisa: createdReversal.reversalAmountPaisa.toString(),
          reversalAmountDisplay: formatPaisaToPkr(createdReversal.reversalAmountPaisa),
          unallocatedReversedPaisa: createdReversal.unallocatedReversedPaisa.toString(),
        },
        idempotentReplay: false,
      };
    }),
  );
}

/**
 * Applies available payment advance to a target Sale inside an existing transaction.
 * Does NOT create a CustomerLedgerEntry because the advance credit was already posted on receipt.
 */
async function applyPaymentAdvanceToSaleInTx(tx, params) {
  const { customerId, targetSaleId, amountPaisa, sourcePaymentId, clientRequestId, requestHash, actor } =
    params;

  if (amountPaisa <= 0n) {
    throw new AppError('VALIDATION_ERROR', 'Advance amount to apply must be positive.');
  }

  const snap = await computeCustomerSnapshotInTx(tx, customerId);
  const targetInv = snap.invoiceSummaries.get(targetSaleId);
  if (!targetInv) {
    throw new AppError(
      'FORBIDDEN_OWNERSHIP',
      `Target sale ${targetSaleId} does not belong to customer ${customerId}.`,
    );
  }
  if (amountPaisa > targetInv.remainingDuePaisa) {
    throw new AppError(
      'ALLOCATION_EXCEEDS_DUE',
      `Advance application (${formatPaisaToPkr(amountPaisa)}) exceeds invoice remaining due (${formatPaisaToPkr(targetInv.remainingDuePaisa)}).`,
    );
  }

  const createdApps = [];
  if (sourcePaymentId) {
    const paySnap = snap.paymentSummaries.get(sourcePaymentId);
    if (!paySnap) {
      throw new AppError(
        'FORBIDDEN_OWNERSHIP',
        `Source payment ${sourcePaymentId} does not belong to customer ${customerId}.`,
      );
    }
    if (amountPaisa > paySnap.availableAdvancePaisa) {
      throw new AppError(
        'INSUFFICIENT_ADVANCE',
        `Requested advance (${formatPaisaToPkr(amountPaisa)}) exceeds available payment advance (${formatPaisaToPkr(paySnap.availableAdvancePaisa)}).`,
      );
    }
    const app = await tx.customerAdvanceApplication.create({
      data: {
        clientRequestId: clientRequestId ?? null,
        requestHash: clientRequestId ? requestHash : null,
        customerId,
        sourcePaymentId,
        targetSaleId,
        appliedPaisa: amountPaisa,
        actorId: actor.actorId,
        actorName: actor.actorName,
      },
    });
    createdApps.push(app);
  } else {
    if (amountPaisa > snap.totalPaymentAdvancePaisa) {
      throw new AppError(
        'INSUFFICIENT_ADVANCE',
        `Requested advance (${formatPaisaToPkr(amountPaisa)}) exceeds total available payment advance (${formatPaisaToPkr(snap.totalPaymentAdvancePaisa)}).`,
      );
    }
    let remaining = amountPaisa;
    let first = true;
    for (const paySnap of snap.paymentSummaries.values()) {
      if (remaining <= 0n) break;
      if (paySnap.availableAdvancePaisa <= 0n) continue;
      const take =
        paySnap.availableAdvancePaisa < remaining ? paySnap.availableAdvancePaisa : remaining;
      const app = await tx.customerAdvanceApplication.create({
        data: {
          clientRequestId: first && clientRequestId ? clientRequestId : null,
          requestHash: first && clientRequestId ? requestHash : null,
          customerId,
          sourcePaymentId: paySnap.paymentId,
          targetSaleId,
          appliedPaisa: take,
          actorId: actor.actorId,
          actorName: actor.actorName,
        },
      });
      createdApps.push(app);
      remaining -= take;
      first = false;
    }
  }

  return createdApps;
}

const applyCustomerAdvanceSchema = z.object({
  clientRequestId: z.string().trim().min(1).max(120).optional(),
  customerId: z.string().trim().min(1),
  sourcePaymentId: z.string().trim().min(1).optional(),
  targetSaleId: z.string().trim().min(1),
  amountPkr: z.string().trim().min(1).max(40),
});

async function applyCustomerAdvance(prisma, input, actorInput) {
  const actor = requireActor(actorInput);
  const parsed = applyCustomerAdvanceSchema.parse(input);
  const amountPaisa = parsePkrToPaisa(parsed.amountPkr, { allowNegative: false });

  const clientRequestId = parsed.clientRequestId?.trim() || null;
  const requestHash = clientRequestId
    ? sha256Canonical({
        customerId: parsed.customerId,
        sourcePaymentId: parsed.sourcePaymentId ?? null,
        targetSaleId: parsed.targetSaleId,
        amountPaisa: amountPaisa.toString(),
      })
    : null;

  return runStockTxWithRetry(() =>
    prisma.$transaction(async (tx) => {
      if (clientRequestId) {
        const existing = await tx.customerAdvanceApplication.findUnique({
          where: { clientRequestId },
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw new AppError(
              'IDEMPOTENCY_KEY_REUSE',
              'This advance application clientRequestId was already used with different details.',
            );
          }
          return {
            applications: [
              {
                id: existing.id,
                sourcePaymentId: existing.sourcePaymentId,
                targetSaleId: existing.targetSaleId,
                appliedPaisa: existing.appliedPaisa.toString(),
              },
            ],
            idempotentReplay: true,
          };
        }
      }

      const apps = await applyPaymentAdvanceToSaleInTx(tx, {
        customerId: parsed.customerId,
        targetSaleId: parsed.targetSaleId,
        amountPaisa,
        sourcePaymentId: parsed.sourcePaymentId,
        clientRequestId,
        requestHash,
        actor,
      });

      await assertCustomerReconciliationInTx(tx, parsed.customerId);

      await recordAudit(tx, {
        actorId: actor.actorId,
        actorName: actor.actorName,
        action: 'CUSTOMER_ADVANCE_APPLIED',
        entityType: 'CustomerAdvanceApplication',
        entityId: apps[0].id,
        after: {
          customerId: parsed.customerId,
          targetSaleId: parsed.targetSaleId,
          amountPaisa: amountPaisa.toString(),
        },
      });

      return {
        applications: apps.map((a) => ({
          id: a.id,
          sourcePaymentId: a.sourcePaymentId,
          targetSaleId: a.targetSaleId,
          appliedPaisa: a.appliedPaisa.toString(),
          appliedDisplay: formatPaisaToPkr(a.appliedPaisa),
        })),
        idempotentReplay: false,
      };
    }),
  );
}

const reverseAdvanceApplicationSchema = z.object({
  clientRequestId: z.string().trim().min(1).max(120).optional(),
  originalApplicationId: z.string().trim().min(1),
  amountPkr: z.string().trim().min(1).max(40),
  reason: z.string().trim().min(1).max(300),
});

async function reverseCustomerAdvanceApplication(prisma, input, actorInput) {
  const actor = requireActor(actorInput);
  const parsed = reverseAdvanceApplicationSchema.parse(input);
  const reversedPaisa = parsePkrToPaisa(parsed.amountPkr, { allowNegative: false });

  const clientRequestId = parsed.clientRequestId?.trim() || null;
  const requestHash = clientRequestId
    ? sha256Canonical({
        originalApplicationId: parsed.originalApplicationId,
        reversedPaisa: reversedPaisa.toString(),
        reason: parsed.reason,
      })
    : null;

  return runStockTxWithRetry(() =>
    prisma.$transaction(async (tx) => {
      if (clientRequestId) {
        const existing = await tx.customerAdvanceApplicationReversal.findUnique({
          where: { clientRequestId },
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw new AppError(
              'IDEMPOTENCY_KEY_REUSE',
              'This advance reversal clientRequestId was already used with different details.',
            );
          }
          return {
            reversal: {
              id: existing.id,
              reversedPaisa: existing.reversedPaisa.toString(),
            },
            idempotentReplay: true,
          };
        }
      }

      const app = await tx.customerAdvanceApplication.findUnique({
        where: { id: parsed.originalApplicationId },
        include: { reversals: true },
      });
      if (!app) {
        throw new AppError('NOT_FOUND', 'Original advance application was not found.');
      }

      const priorRev = app.reversals.reduce((acc, r) => acc + r.reversedPaisa, 0n);
      const reversible = app.appliedPaisa - priorRev;
      if (reversedPaisa <= 0n || reversedPaisa > reversible) {
        throw new AppError(
          'REVERSAL_AMOUNT_EXCEEDED',
          `Reversal (${formatPaisaToPkr(reversedPaisa)}) exceeds reversible advance application (${formatPaisaToPkr(reversible)}).`,
        );
      }

      const created = await tx.customerAdvanceApplicationReversal.create({
        data: {
          clientRequestId,
          requestHash,
          originalApplicationId: app.id,
          sourcePaymentId: app.sourcePaymentId,
          targetSaleId: app.targetSaleId,
          customerId: app.customerId,
          reversedPaisa,
          reason: parsed.reason,
          actorId: actor.actorId,
          actorName: actor.actorName,
        },
      });

      await assertCustomerReconciliationInTx(tx, app.customerId);

      await recordAudit(tx, {
        actorId: actor.actorId,
        actorName: actor.actorName,
        action: 'CUSTOMER_ADVANCE_APPLICATION_REVERSED',
        entityType: 'CustomerAdvanceApplicationReversal',
        entityId: created.id,
        after: {
          originalApplicationId: app.id,
          reversedPaisa: reversedPaisa.toString(),
          reason: parsed.reason,
        },
      });

      return {
        reversal: {
          id: created.id,
          reversedPaisa: created.reversedPaisa.toString(),
          reversedDisplay: formatPaisaToPkr(created.reversedPaisa),
        },
        idempotentReplay: false,
      };
    }),
  );
}

const allocateReturnCreditSchema = z.object({
  salesReturnId: z.string().trim().min(1),
  targetSaleId: z.string().trim().min(1),
  amountPkr: z.string().trim().min(1).max(40),
});

async function allocateCustomerReturnCredit(prisma, input, actorInput) {
  const actor = requireActor(actorInput);
  const parsed = allocateReturnCreditSchema.parse(input);
  const allocatedPaisa = parsePkrToPaisa(parsed.amountPkr, { allowNegative: false });

  return runStockTxWithRetry(() =>
    prisma.$transaction(async (tx) => {
      const salesReturn = await tx.salesReturn.findUnique({
        where: { id: parsed.salesReturnId },
      });
      if (!salesReturn || !salesReturn.customerId) {
        throw new AppError('NOT_FOUND', 'Customer-linked sales return was not found.');
      }

      const snap = await computeCustomerSnapshotInTx(tx, salesReturn.customerId);
      const retSnap = snap.returnSummaries.get(salesReturn.id);
      const targetInv = snap.invoiceSummaries.get(parsed.targetSaleId);
      if (!targetInv) {
        throw new AppError(
          'FORBIDDEN_OWNERSHIP',
          'Target invoice does not belong to the return customer.',
        );
      }
      if (allocatedPaisa <= 0n || allocatedPaisa > (retSnap?.availableCreditPaisa ?? 0n)) {
        throw new AppError(
          'INSUFFICIENT_RETURN_CREDIT',
          'Allocation exceeds available return credit.',
        );
      }
      if (allocatedPaisa > targetInv.remainingDuePaisa) {
        throw new AppError(
          'ALLOCATION_EXCEEDS_DUE',
          'Allocation exceeds target invoice remaining due.',
        );
      }

      const created = await tx.customerReturnCreditAllocation.create({
        data: {
          salesReturnId: salesReturn.id,
          sourceSaleId: salesReturn.originalSaleId,
          targetSaleId: targetInv.saleId,
          customerId: salesReturn.customerId,
          allocatedPaisa,
        },
      });

      await assertCustomerReconciliationInTx(tx, salesReturn.customerId);

      await recordAudit(tx, {
        actorId: actor.actorId,
        actorName: actor.actorName,
        action: 'CUSTOMER_RETURN_CREDIT_ALLOCATED',
        entityType: 'CustomerReturnCreditAllocation',
        entityId: created.id,
        after: {
          salesReturnId: salesReturn.id,
          targetSaleId: targetInv.saleId,
          allocatedPaisa: allocatedPaisa.toString(),
        },
      });

      return {
        id: created.id,
        salesReturnId: created.salesReturnId,
        targetSaleId: created.targetSaleId,
        allocatedPaisa: created.allocatedPaisa.toString(),
        allocatedDisplay: formatPaisaToPkr(created.allocatedPaisa),
      };
    }),
  );
}

const reverseReturnCreditAllocationSchema = z.object({
  clientRequestId: z.string().trim().min(1).max(120).optional(),
  originalAllocationId: z.string().trim().min(1),
  amountPkr: z.string().trim().min(1).max(40),
  reason: z.string().trim().min(1).max(300),
});

async function reverseCustomerReturnCreditAllocation(prisma, input, actorInput) {
  const actor = requireActor(actorInput);
  const parsed = reverseReturnCreditAllocationSchema.parse(input);
  const reversedPaisa = parsePkrToPaisa(parsed.amountPkr, { allowNegative: false });

  const clientRequestId = parsed.clientRequestId?.trim() || null;
  const requestHash = clientRequestId
    ? sha256Canonical({
        originalAllocationId: parsed.originalAllocationId,
        reversedPaisa: reversedPaisa.toString(),
        reason: parsed.reason,
      })
    : null;

  return runStockTxWithRetry(() =>
    prisma.$transaction(async (tx) => {
      if (clientRequestId) {
        const existing = await tx.customerReturnCreditAllocationReversal.findUnique({
          where: { clientRequestId },
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw new AppError(
              'IDEMPOTENCY_KEY_REUSE',
              'This return-credit reversal clientRequestId was already used with different details.',
            );
          }
          return {
            reversal: {
              id: existing.id,
              reversedPaisa: existing.reversedPaisa.toString(),
            },
            idempotentReplay: true,
          };
        }
      }

      const alloc = await tx.customerReturnCreditAllocation.findUnique({
        where: { id: parsed.originalAllocationId },
        include: { reversals: true },
      });
      if (!alloc) {
        throw new AppError('NOT_FOUND', 'Original return-credit allocation was not found.');
      }

      const priorRev = alloc.reversals.reduce((acc, r) => acc + r.reversedPaisa, 0n);
      const reversible = alloc.allocatedPaisa - priorRev;
      if (reversedPaisa <= 0n || reversedPaisa > reversible) {
        throw new AppError(
          'REVERSAL_AMOUNT_EXCEEDED',
          `Reversal (${formatPaisaToPkr(reversedPaisa)}) exceeds reversible return credit allocation (${formatPaisaToPkr(reversible)}).`,
        );
      }

      const created = await tx.customerReturnCreditAllocationReversal.create({
        data: {
          clientRequestId,
          requestHash,
          originalAllocationId: alloc.id,
          salesReturnId: alloc.salesReturnId,
          targetSaleId: alloc.targetSaleId,
          customerId: alloc.customerId,
          reversedPaisa,
          reason: parsed.reason,
          actorId: actor.actorId,
          actorName: actor.actorName,
        },
      });

      await assertCustomerReconciliationInTx(tx, alloc.customerId);

      await recordAudit(tx, {
        actorId: actor.actorId,
        actorName: actor.actorName,
        action: 'CUSTOMER_RETURN_CREDIT_ALLOCATION_REVERSED',
        entityType: 'CustomerReturnCreditAllocationReversal',
        entityId: created.id,
        after: {
          originalAllocationId: alloc.id,
          reversedPaisa: reversedPaisa.toString(),
          reason: parsed.reason,
        },
      });

      return {
        reversal: {
          id: created.id,
          reversedPaisa: created.reversedPaisa.toString(),
          reversedDisplay: formatPaisaToPkr(created.reversedPaisa),
        },
        idempotentReplay: false,
      };
    }),
  );
}

const refundCustomerAdvanceSchema = z.object({
  clientRequestId: z.string().trim().min(1).max(120).optional(),
  customerId: z.string().trim().min(1),
  sourceType: z.enum(['PAYMENT', 'RETURN_CREDIT']),
  sourcePaymentId: z.string().trim().min(1).optional(),
  sourceReturnId: z.string().trim().min(1).optional(),
  amountPkr: z.string().trim().min(1).max(40),
  reason: z.string().trim().min(1).max(300),
});

async function refundCustomerAdvance(prisma, input, actorInput) {
  const actor = requireActor(actorInput);
  const parsed = refundCustomerAdvanceSchema.parse(input);
  const amountPaisa = parsePkrToPaisa(parsed.amountPkr, { allowNegative: false });

  if (amountPaisa <= 0n) {
    throw new AppError('VALIDATION_ERROR', 'Advance refund amount must be positive.');
  }
  if (parsed.sourceType === 'PAYMENT' && (!parsed.sourcePaymentId || parsed.sourceReturnId)) {
    throw new AppError('VALIDATION_ERROR', 'PAYMENT advance refund requires sourcePaymentId only.');
  }
  if (parsed.sourceType === 'RETURN_CREDIT' && (!parsed.sourceReturnId || parsed.sourcePaymentId)) {
    throw new AppError(
      'VALIDATION_ERROR',
      'RETURN_CREDIT advance refund requires sourceReturnId only.',
    );
  }

  const clientRequestId = parsed.clientRequestId?.trim() || null;
  const requestHash = clientRequestId
    ? sha256Canonical({
        customerId: parsed.customerId,
        sourceType: parsed.sourceType,
        sourcePaymentId: parsed.sourcePaymentId ?? null,
        sourceReturnId: parsed.sourceReturnId ?? null,
        amountPaisa: amountPaisa.toString(),
        reason: parsed.reason,
      })
    : null;

  return runStockTxWithRetry(() =>
    prisma.$transaction(async (tx) => {
      if (clientRequestId) {
        const existing = await tx.customerAdvanceRefund.findUnique({
          where: { clientRequestId },
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw new AppError(
              'IDEMPOTENCY_KEY_REUSE',
              'This advance refund clientRequestId was already used with different details.',
            );
          }
          return {
            refund: {
              id: existing.id,
              refundNo: existing.refundNo,
              amountPaisa: existing.amountPaisa.toString(),
            },
            idempotentReplay: true,
          };
        }
      }

      const snap = await computeCustomerSnapshotInTx(tx, parsed.customerId);
      if (parsed.sourceType === 'PAYMENT') {
        const paySnap = snap.paymentSummaries.get(parsed.sourcePaymentId);
        if (!paySnap) {
          throw new AppError(
            'FORBIDDEN_OWNERSHIP',
            'Source payment does not belong to this customer.',
          );
        }
        if (amountPaisa > paySnap.availableAdvancePaisa) {
          throw new AppError(
            'INSUFFICIENT_ADVANCE',
            `Refund (${formatPaisaToPkr(amountPaisa)}) exceeds available payment advance (${formatPaisaToPkr(paySnap.availableAdvancePaisa)}).`,
          );
        }
      } else {
        const retSnap = snap.returnSummaries.get(parsed.sourceReturnId);
        if (!retSnap) {
          throw new AppError(
            'FORBIDDEN_OWNERSHIP',
            'Source return credit does not belong to this customer.',
          );
        }
        if (amountPaisa > retSnap.availableCreditPaisa) {
          throw new AppError(
            'INSUFFICIENT_RETURN_CREDIT',
            `Refund (${formatPaisaToPkr(amountPaisa)}) exceeds available return credit (${formatPaisaToPkr(retSnap.availableCreditPaisa)}).`,
          );
        }
      }

      const refundNo = await allocateSequenceNumber(tx, 'ADVANCE_REFUND', 'ADVR');
      const created = await tx.customerAdvanceRefund.create({
        data: {
          refundNo,
          clientRequestId,
          requestHash,
          customerId: parsed.customerId,
          sourceType: parsed.sourceType,
          sourcePaymentId: parsed.sourcePaymentId ?? null,
          sourceReturnId: parsed.sourceReturnId ?? null,
          amountPaisa,
          method: 'CASH',
          reason: parsed.reason,
          actorId: actor.actorId,
          actorName: actor.actorName,
        },
      });

      await appendCustomerLedgerEntryInTx(tx, {
        customerId: parsed.customerId,
        entryType: 'ADVANCE_REFUND',
        referenceType: 'CUSTOMER_ADVANCE_REFUND',
        referenceId: created.id,
        debitPaisa: amountPaisa,
        description: `Advance cash refund ${refundNo}: ${parsed.reason}`,
        actor,
      });

      await recordAutoCashMovementIfOpenInTx(tx, {
        direction: 'OUT',
        category: 'CUSTOMER_ADVANCE_REFUND_CASH',
        amountPaisa,
        reason: `Customer advance cash refund ${refundNo}`,
        referenceType: 'CustomerAdvanceRefund',
        referenceId: created.id,
        actor,
      });

      await assertCustomerReconciliationInTx(tx, parsed.customerId);

      await recordAudit(tx, {
        actorId: actor.actorId,
        actorName: actor.actorName,
        action: 'CUSTOMER_ADVANCE_REFUNDED',
        entityType: 'CustomerAdvanceRefund',
        entityId: created.id,
        after: {
          refundNo,
          customerId: parsed.customerId,
          sourceType: parsed.sourceType,
          amountPaisa: amountPaisa.toString(),
          reason: parsed.reason,
        },
      });

      return {
        refund: {
          id: created.id,
          refundNo: created.refundNo,
          amountPaisa: created.amountPaisa.toString(),
          amountDisplay: formatPaisaToPkr(created.amountPaisa),
        },
        idempotentReplay: false,
      };
    }),
  );
}

const listCustomerPaymentsSchema = z.object({
  customerId: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(100).optional().default(25),
  cursor: z
    .object({
      receivedAt: z.string().datetime(),
      id: z.string().min(1),
    })
    .nullable()
    .optional(),
});

async function listCustomerPayments(prisma, input = {}) {
  const parsed = listCustomerPaymentsSchema.parse(input);
  const limit = parsed.limit;

  const where = {
    ...(parsed.customerId ? { customerId: parsed.customerId } : {}),
    ...(parsed.cursor
      ? {
          OR: [
            { receivedAt: { lt: new Date(parsed.cursor.receivedAt) } },
            {
              receivedAt: new Date(parsed.cursor.receivedAt),
              id: { lt: parsed.cursor.id },
            },
          ],
        }
      : {}),
  };

  const rows = await prisma.customerPayment.findMany({
    where,
    include: INCLUDE_FULL_PAYMENT,
    orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
  });

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const items = pageRows.map(serializePayment);
  const last = items[items.length - 1];

  return {
    items,
    nextCursor: hasMore && last ? { receivedAt: last.receivedAt, id: last.id } : null,
  };
}

const getCustomerPaymentSchema = z.object({
  id: z.string().trim().min(1),
});

async function getCustomerPayment(prisma, input) {
  const parsed = getCustomerPaymentSchema.parse(input);
  const row = await prisma.customerPayment.findUnique({
    where: { id: parsed.id },
    include: INCLUDE_FULL_PAYMENT,
  });
  if (!row) {
    throw new AppError('NOT_FOUND', 'Customer payment was not found.');
  }
  return serializePayment(row);
}

const listCustomerLedgerSchema = z.object({
  customerId: z.string().trim().min(1),
  fromDate: z.string().datetime().optional(),
  toDate: z.string().datetime().optional(),
  limit: z.number().int().min(1).max(200).optional().default(50),
  cursor: z
    .object({
      occurredAt: z.string().datetime(),
      id: z.string().min(1),
    })
    .nullable()
    .optional(),
});

async function listCustomerLedger(prisma, input) {
  const parsed = listCustomerLedgerSchema.parse(input);
  const customer = await prisma.customer.findUnique({ where: { id: parsed.customerId } });
  if (!customer) {
    throw new AppError('NOT_FOUND', 'Customer was not found.');
  }

  const fromDate = parsed.fromDate ? new Date(parsed.fromDate) : null;
  const toDate = parsed.toDate ? new Date(parsed.toDate) : null;

  let openingBalancePaisa = 0n;
  if (fromDate) {
    const prior = await prisma.customerLedgerEntry.findFirst({
      where: {
        customerId: customer.id,
        occurredAt: { lt: fromDate },
      },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
    });
    openingBalancePaisa = prior ? prior.runningBalancePaisa : 0n;
  }

  const rangeFilter = {
    customerId: customer.id,
    ...(fromDate || toDate
      ? {
          occurredAt: {
            ...(fromDate ? { gte: fromDate } : {}),
            ...(toDate ? { lte: toDate } : {}),
          },
        }
      : {}),
  };

  const allRangeEntries = await prisma.customerLedgerEntry.findMany({
    where: rangeFilter,
    orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
  });

  let totalDebitsPaisa = 0n;
  let totalCreditsPaisa = 0n;
  for (const e of allRangeEntries) {
    totalDebitsPaisa += e.debitPaisa;
    totalCreditsPaisa += e.creditPaisa;
  }
  const closingBalancePaisa =
    allRangeEntries.length > 0
      ? allRangeEntries[allRangeEntries.length - 1].runningBalancePaisa
      : openingBalancePaisa;

  const pageWhere = {
    ...rangeFilter,
    ...(parsed.cursor
      ? {
          OR: [
            { occurredAt: { gt: new Date(parsed.cursor.occurredAt) } },
            {
              occurredAt: new Date(parsed.cursor.occurredAt),
              id: { gt: parsed.cursor.id },
            },
          ],
        }
      : {}),
  };

  const rows = await prisma.customerLedgerEntry.findMany({
    where: pageWhere,
    orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    take: parsed.limit + 1,
  });

  const hasMore = rows.length > parsed.limit;
  const pageRows = hasMore ? rows.slice(0, parsed.limit) : rows;
  const items = pageRows.map((e) => ({
    id: e.id,
    entryType: e.entryType,
    referenceType: e.referenceType,
    referenceId: e.referenceId,
    debitPaisa: e.debitPaisa.toString(),
    debitDisplay: e.debitPaisa > 0n ? formatPaisaToPkr(e.debitPaisa) : '',
    creditPaisa: e.creditPaisa.toString(),
    creditDisplay: e.creditPaisa > 0n ? formatPaisaToPkr(e.creditPaisa) : '',
    runningBalancePaisa: e.runningBalancePaisa.toString(),
    runningBalanceDisplay: formatPaisaToPkr(
      e.runningBalancePaisa < 0n ? -e.runningBalancePaisa : e.runningBalancePaisa,
    ),
    balanceDirection:
      e.runningBalancePaisa > 0n ? 'DR' : e.runningBalancePaisa < 0n ? 'CR' : 'NIL',
    description: e.description,
    occurredAt: e.occurredAt.toISOString(),
    actorName: e.actorName,
  }));
  const last = items[items.length - 1];

  return {
    customer: {
      id: customer.id,
      customerCode: customer.customerCode,
      name: customer.name,
      phone: customer.phone ?? null,
    },
    openingBalancePaisa: openingBalancePaisa.toString(),
    openingBalanceDisplay: formatPaisaToPkr(
      openingBalancePaisa < 0n ? -openingBalancePaisa : openingBalancePaisa,
    ),
    totalDebitsPaisa: totalDebitsPaisa.toString(),
    totalDebitsDisplay: formatPaisaToPkr(totalDebitsPaisa),
    totalCreditsPaisa: totalCreditsPaisa.toString(),
    totalCreditsDisplay: formatPaisaToPkr(totalCreditsPaisa),
    closingBalancePaisa: closingBalancePaisa.toString(),
    closingBalanceDisplay: formatPaisaToPkr(
      closingBalancePaisa < 0n ? -closingBalancePaisa : closingBalancePaisa,
    ),
    items,
    nextCursor: hasMore && last ? { occurredAt: last.occurredAt, id: last.id } : null,
  };
}

module.exports = {
  computeCustomerSnapshotInTx,
  assertCustomerReconciliationInTx,
  appendCustomerLedgerEntryInTx,
  applyPaymentAdvanceToSaleInTx,
  createCustomer,
  updateCustomer,
  archiveCustomer,
  restoreCustomer,
  listCustomers,
  getCustomer,
  getReceivablesSummary,
  verifyCustomerReconciliation,
  receiveCustomerPayment,
  reverseCustomerPayment,
  applyCustomerAdvance,
  reverseCustomerAdvanceApplication,
  allocateCustomerReturnCredit,
  reverseCustomerReturnCreditAllocation,
  refundCustomerAdvance,
  listCustomerPayments,
  getCustomerPayment,
  listCustomerLedger,
};
