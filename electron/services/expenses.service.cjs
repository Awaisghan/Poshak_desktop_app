const crypto = require('crypto');
const { z } = require('zod');
const { AppError } = require('../utils/errors.cjs');
const { parsePkrToPaisa, formatPaisaToPkr } = require('../utils/currency.cjs');
const { recordAudit } = require('./audit.service.cjs');
const { requireActor, runStockTxWithRetry } = require('./inventory.service.cjs');
const {
  computeSessionTotals,
  recordAutoCashMovementIfOpenInTx,
} = require('./cash.service.cjs');

const PAYMENT_METHODS = ['CASH', 'BANK_TRANSFER', 'CHEQUE'];

function sha256Canonical(obj) {
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

function isUniqueError(err, hint) {
  if (!err || typeof err !== 'object' || err.code !== 'P2002') {
    return false;
  }
  const msg = String(err.meta?.driverAdapterError?.cause?.originalMessage ?? err.message ?? '');
  return msg.includes(hint);
}

async function allocateExpenseNumber(tx) {
  await tx.$executeRawUnsafe(
    `INSERT OR IGNORE INTO "DocumentSequence" ("name", "nextValue") VALUES ('EXPENSE', 0);`,
  );
  const rows = await tx.$queryRawUnsafe(
    `UPDATE "DocumentSequence" SET "nextValue" = "nextValue" + 1 WHERE "name" = 'EXPENSE' RETURNING "nextValue";`,
  );
  const seq = Number(rows?.[0]?.nextValue ?? 0);
  if (!Number.isInteger(seq) || seq < 1) {
    throw new AppError('INTERNAL_ERROR', 'Failed to allocate EXPENSE number.');
  }
  return `EXP-${String(seq).padStart(6, '0')}`;
}

function serializeCategory(row) {
  return {
    id: row.id,
    name: row.name,
    isActive: row.isActive,
    expenseCount: row._count?.expenses ?? 0,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function serializeExpense(row) {
  return {
    id: row.id,
    expenseNo: row.expenseNo,
    categoryId: row.categoryId,
    categoryName: row.category?.name ?? null,
    amountPaisa: row.amountPaisa.toString(),
    amountDisplay: formatPaisaToPkr(row.amountPaisa),
    paymentMethod: row.paymentMethod,
    status: row.status,
    expenseDate: row.expenseDate.toISOString(),
    paidTo: row.paidTo ?? null,
    referenceNo: row.referenceNo ?? null,
    description: row.description,
    voidReason: row.voidReason ?? null,
    voidedAt: row.voidedAt ? row.voidedAt.toISOString() : null,
    voidedByActorId: row.voidedByActorId ?? null,
    voidedByActorName: row.voidedByActorName ?? null,
    actorId: row.actorId,
    actorName: row.actorName,
    createdAt: row.createdAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// 1. Expense Categories
// ---------------------------------------------------------------------------

const listCategoriesSchema = z.object({
  includeInactive: z.boolean().optional().default(false),
});

async function listExpenseCategories(prisma, input = {}) {
  const parsed = listCategoriesSchema.parse(input);
  const rows = await prisma.expenseCategory.findMany({
    where: parsed.includeInactive ? {} : { isActive: true },
    include: { _count: { select: { expenses: true } } },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
  return rows.map(serializeCategory);
}

const createCategorySchema = z.object({
  name: z.string().trim().min(1, 'Category name is required').max(80),
});

async function createExpenseCategory(prisma, input, actor) {
  const validActor = requireActor(actor);
  const parsed = createCategorySchema.parse(input);

  return runStockTxWithRetry(async () => {
    try {
      return await prisma.$transaction(async (tx) => {
        const created = await tx.expenseCategory.create({
          data: { name: parsed.name, isActive: true },
          include: { _count: { select: { expenses: true } } },
        });
        await recordAudit(tx, {
          actorId: validActor.actorId,
          actorName: validActor.actorName,
          action: 'EXPENSE_CATEGORY_CREATE',
          entityType: 'ExpenseCategory',
          entityId: created.id,
          after: serializeCategory(created),
        });
        return serializeCategory(created);
      });
    } catch (err) {
      if (isUniqueError(err, 'ExpenseCategory_name_lower_unique') || err?.code === 'P2002') {
        throw new AppError('DUPLICATE_CATEGORY', 'An expense category with this name already exists.');
      }
      throw err;
    }
  });
}

const updateCategorySchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1).max(80).optional(),
  isActive: z.boolean().optional(),
});

async function updateExpenseCategory(prisma, input, actor) {
  const validActor = requireActor(actor);
  const parsed = updateCategorySchema.parse(input);

  return runStockTxWithRetry(async () => {
    try {
      return await prisma.$transaction(async (tx) => {
        const existing = await tx.expenseCategory.findUnique({
          where: { id: parsed.id },
          include: { _count: { select: { expenses: true } } },
        });
        if (!existing) {
          throw new AppError('NOT_FOUND', 'Expense category was not found.');
        }

        const updated = await tx.expenseCategory.update({
          where: { id: existing.id },
          data: {
            ...(parsed.name !== undefined ? { name: parsed.name } : {}),
            ...(parsed.isActive !== undefined ? { isActive: parsed.isActive } : {}),
          },
          include: { _count: { select: { expenses: true } } },
        });

        await recordAudit(tx, {
          actorId: validActor.actorId,
          actorName: validActor.actorName,
          action: 'EXPENSE_CATEGORY_UPDATE',
          entityType: 'ExpenseCategory',
          entityId: updated.id,
          before: serializeCategory(existing),
          after: serializeCategory(updated),
        });

        return serializeCategory(updated);
      });
    } catch (err) {
      if (isUniqueError(err, 'ExpenseCategory_name_lower_unique') || err?.code === 'P2002') {
        throw new AppError('DUPLICATE_CATEGORY', 'An expense category with this name already exists.');
      }
      throw err;
    }
  });
}

// ---------------------------------------------------------------------------
// 2. Create Expense (Auto-links to OPEN CashSession when paymentMethod === 'CASH')
// ---------------------------------------------------------------------------

const createExpenseSchema = z.object({
  clientRequestId: z.string().trim().min(1).max(120).optional(),
  categoryId: z.string().trim().min(1),
  amountPkr: z.string().trim().min(1).max(40),
  paymentMethod: z.enum(PAYMENT_METHODS).optional().default('CASH'),
  expenseDate: z.string().trim().min(1).optional(),
  paidTo: z.string().trim().max(120).nullable().optional(),
  referenceNo: z.string().trim().max(120).nullable().optional(),
  description: z.string().trim().min(1, 'Expense description is required').max(300),
});

async function createExpense(prisma, input, actor) {
  const validActor = requireActor(actor);
  const parsed = createExpenseSchema.parse(input);
  const amountPaisa = parsePkrToPaisa(parsed.amountPkr);
  if (amountPaisa <= 0n) {
    throw new AppError('VALIDATION_ERROR', 'Expense amount must be greater than zero.');
  }

  const expenseDate = parsed.expenseDate ? new Date(parsed.expenseDate) : new Date();
  if (Number.isNaN(expenseDate.getTime())) {
    throw new AppError('VALIDATION_ERROR', 'Invalid expense date.');
  }

  const requestHash = parsed.clientRequestId
    ? sha256Canonical({
        categoryId: parsed.categoryId,
        amountPaisa: amountPaisa.toString(),
        paymentMethod: parsed.paymentMethod,
        paidTo: parsed.paidTo ?? null,
        referenceNo: parsed.referenceNo ?? null,
        description: parsed.description,
      })
    : null;

  return runStockTxWithRetry(async () => {
    try {
      return await prisma.$transaction(async (tx) => {
        if (parsed.clientRequestId) {
          const existing = await tx.expense.findUnique({
            where: { clientRequestId: parsed.clientRequestId },
            include: { category: { select: { name: true } } },
          });
          if (existing) {
            if (existing.requestHash !== requestHash) {
              throw new AppError(
                'IDEMPOTENCY_KEY_REUSE',
                'This clientRequestId was already used with a different expense payload.',
              );
            }
            return { expense: serializeExpense(existing), idempotentReplay: true };
          }
        }

        const category = await tx.expenseCategory.findUnique({ where: { id: parsed.categoryId } });
        if (!category) {
          throw new AppError('NOT_FOUND', 'Expense category was not found.');
        }
        if (!category.isActive) {
          throw new AppError('CATEGORY_ARCHIVED', 'Cannot record an expense under an archived category.');
        }

        const expenseNo = await allocateExpenseNumber(tx);
        const created = await tx.expense.create({
          data: {
            expenseNo,
            clientRequestId: parsed.clientRequestId ?? null,
            requestHash,
            categoryId: category.id,
            amountPaisa,
            paymentMethod: parsed.paymentMethod,
            status: 'ACTIVE',
            expenseDate,
            paidTo: parsed.paidTo?.trim() || null,
            referenceNo: parsed.referenceNo?.trim() || null,
            description: parsed.description,
            actorId: validActor.actorId,
            actorName: validActor.actorName,
          },
          include: { category: { select: { name: true } } },
        });

        // Auto-link cash expense to OPEN cash drawer if open (with overdraw protection)
        if (parsed.paymentMethod === 'CASH') {
          const openSession = await tx.cashSession.findFirst({
            where: { status: 'OPEN' },
            include: { movements: true },
          });
          if (openSession) {
            const totals = computeSessionTotals(openSession, openSession.movements);
            if (amountPaisa > totals.expectedClosingPaisa) {
              throw new AppError(
                'INSUFFICIENT_DRAWER_CASH',
                `Cash expense (${formatPaisaToPkr(amountPaisa)}) exceeds current expected cash in drawer (${formatPaisaToPkr(totals.expectedClosingPaisa)}).`,
              );
            }
            await recordAutoCashMovementIfOpenInTx(tx, {
              direction: 'OUT',
              category: 'MANUAL_CASH_OUT',
              amountPaisa,
              reason: `Shop expense ${expenseNo} (${category.name}): ${parsed.description}`,
              referenceType: 'Expense',
              referenceId: created.id,
              occurredAt: expenseDate,
              actor: validActor,
            });
          }
        }

        await recordAudit(tx, {
          actorId: validActor.actorId,
          actorName: validActor.actorName,
          action: 'EXPENSE_CREATE',
          entityType: 'Expense',
          entityId: created.id,
          after: {
            expenseNo,
            categoryId: category.id,
            categoryName: category.name,
            amountPaisa: amountPaisa.toString(),
            paymentMethod: parsed.paymentMethod,
            description: parsed.description,
          },
        });

        return { expense: serializeExpense(created), idempotentReplay: false };
      });
    } catch (err) {
      if (parsed.clientRequestId && isUniqueError(err, 'clientRequestId')) {
        const existing = await prisma.expense.findUnique({
          where: { clientRequestId: parsed.clientRequestId },
          include: { category: { select: { name: true } } },
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw new AppError(
              'IDEMPOTENCY_KEY_REUSE',
              'This clientRequestId was already used with a different expense payload.',
            );
          }
          return { expense: serializeExpense(existing), idempotentReplay: true };
        }
      }
      throw err;
    }
  });
}

// ---------------------------------------------------------------------------
// 3. Void Expense (Audited ACTIVE -> VOIDED + Cash Drawer Reversal if Open)
// ---------------------------------------------------------------------------

const voidExpenseSchema = z.object({
  id: z.string().trim().min(1),
  reason: z.string().trim().min(1, 'Void reason is required').max(250),
});

async function voidExpense(prisma, input, actor) {
  const validActor = requireActor(actor);
  const parsed = voidExpenseSchema.parse(input);

  return runStockTxWithRetry(() =>
    prisma.$transaction(async (tx) => {
      const existing = await tx.expense.findUnique({
        where: { id: parsed.id },
        include: { category: { select: { name: true } } },
      });
      if (!existing) {
        throw new AppError('NOT_FOUND', 'Expense was not found.');
      }
      if (existing.status !== 'ACTIVE') {
        throw new AppError('EXPENSE_ALREADY_VOIDED', 'This expense is already voided.');
      }

      const voidedAt = new Date();
      const updated = await tx.expense.update({
        where: { id: existing.id },
        data: {
          status: 'VOIDED',
          voidReason: parsed.reason,
          voidedAt,
          voidedByActorId: validActor.actorId,
          voidedByActorName: validActor.actorName,
        },
        include: { category: { select: { name: true } } },
      });

      // Cash drawer reversal rule:
      // - Original CashMovement is NEVER edited or deleted.
      // - Only append a reversing CashMovement if the original Expense had a CashMovement
      //   in the SAME currently OPEN CashSession.
      // - If the original session is already CLOSED (or off-drawer), preserve historical records
      //   and DO NOT inject automatic Cash In into today's new open drawer.
      let cashDrawerReversed = false;
      let originalCashSessionId = null;
      let originalCashSessionStatus = null;

      if (existing.paymentMethod === 'CASH') {
        const origCashMove = await tx.cashMovement.findFirst({
          where: { referenceType: 'Expense', referenceId: existing.id },
          include: { cashSession: { select: { id: true, status: true } } },
        });
        if (origCashMove) {
          originalCashSessionId = origCashMove.cashSession.id;
          originalCashSessionStatus = origCashMove.cashSession.status;
          if (origCashMove.cashSession.status === 'OPEN') {
            await tx.cashMovement.create({
              data: {
                cashSessionId: origCashMove.cashSession.id,
                direction: 'IN',
                category: 'MANUAL_CASH_IN',
                amountPaisa: existing.amountPaisa,
                reason: `Void shop expense ${existing.expenseNo}: ${parsed.reason}`,
                referenceType: 'ExpenseVoid',
                referenceId: existing.id,
                occurredAt: voidedAt,
                actorId: validActor.actorId,
                actorName: validActor.actorName,
              },
            });
            cashDrawerReversed = true;
          }
        }
      }

      await recordAudit(tx, {
        actorId: validActor.actorId,
        actorName: validActor.actorName,
        action: 'EXPENSE_VOID',
        entityType: 'Expense',
        entityId: existing.id,
        before: { status: 'ACTIVE', amountPaisa: existing.amountPaisa.toString() },
        after: {
          status: 'VOIDED',
          voidReason: parsed.reason,
          cashDrawerReversed,
          originalCashSessionId,
          originalCashSessionStatus,
        },
      });

      return serializeExpense(updated);
    }),
  );
}

// ---------------------------------------------------------------------------
// 4. List Expenses + Period Summary
// ---------------------------------------------------------------------------

const listExpensesSchema = z.object({
  fromDate: z.string().trim().min(1).optional(),
  toDate: z.string().trim().min(1).optional(),
  categoryId: z.string().trim().min(1).optional(),
  paymentMethod: z.enum(PAYMENT_METHODS).optional(),
  status: z.enum(['ACTIVE', 'VOIDED']).optional(),
  search: z.string().trim().max(120).optional(),
  limit: z.number().int().min(1).max(100).optional().default(25),
  cursor: z
    .object({
      expenseDate: z.string().datetime(),
      id: z.string().min(1),
    })
    .nullable()
    .optional(),
});

async function listExpenses(prisma, input = {}) {
  const parsed = listExpensesSchema.parse(input);
  const fromDate = parsed.fromDate ? new Date(parsed.fromDate) : null;
  const toDate = parsed.toDate ? new Date(parsed.toDate) : null;
  if (fromDate && Number.isNaN(fromDate.getTime())) {
    throw new AppError('VALIDATION_ERROR', 'Invalid fromDate.');
  }
  if (toDate && Number.isNaN(toDate.getTime())) {
    throw new AppError('VALIDATION_ERROR', 'Invalid toDate.');
  }

  const dateFilter = {
    ...(fromDate ? { gte: fromDate } : {}),
    ...(toDate ? { lte: toDate } : {}),
  };

  const baseWhere = {
    ...(parsed.categoryId ? { categoryId: parsed.categoryId } : {}),
    ...(parsed.paymentMethod ? { paymentMethod: parsed.paymentMethod } : {}),
    ...(parsed.status ? { status: parsed.status } : {}),
    ...(Object.keys(dateFilter).length > 0 ? { expenseDate: dateFilter } : {}),
    ...(parsed.search
      ? {
          OR: [
            { expenseNo: { contains: parsed.search } },
            { description: { contains: parsed.search } },
            { paidTo: { contains: parsed.search } },
            { referenceNo: { contains: parsed.search } },
          ],
        }
      : {}),
  };

  const cursorDate = parsed.cursor ? new Date(parsed.cursor.expenseDate) : null;
  const pageWhere = {
    ...baseWhere,
    ...(parsed.cursor && cursorDate
      ? {
          OR: [
            { expenseDate: { lt: cursorDate } },
            { expenseDate: cursorDate, id: { lt: parsed.cursor.id } },
          ],
        }
      : {}),
  };

  const [rows, allForSummary] = await Promise.all([
    prisma.expense.findMany({
      where: pageWhere,
      include: { category: { select: { name: true } } },
      orderBy: [{ expenseDate: 'desc' }, { id: 'desc' }],
      take: parsed.limit + 1,
    }),
    prisma.expense.findMany({
      where: baseWhere,
      include: { category: { select: { id: true, name: true } } },
    }),
  ]);

  let totalActivePaisa = 0n;
  let cashActivePaisa = 0n;
  let nonCashActivePaisa = 0n;
  let activeCount = 0;
  let voidedCount = 0;
  const byCategoryMap = new Map();

  for (const row of allForSummary) {
    if (row.status === 'VOIDED') {
      voidedCount += 1;
      continue;
    }
    activeCount += 1;
    totalActivePaisa += row.amountPaisa;
    if (row.paymentMethod === 'CASH') {
      cashActivePaisa += row.amountPaisa;
    } else {
      nonCashActivePaisa += row.amountPaisa;
    }
    const prev = byCategoryMap.get(row.categoryId) ?? {
      categoryId: row.categoryId,
      categoryName: row.category.name,
      totalPaisa: 0n,
      count: 0,
    };
    prev.totalPaisa += row.amountPaisa;
    prev.count += 1;
    byCategoryMap.set(row.categoryId, prev);
  }

  const byCategory = Array.from(byCategoryMap.values())
    .sort((a, b) => (b.totalPaisa > a.totalPaisa ? 1 : b.totalPaisa < a.totalPaisa ? -1 : 0))
    .map((c) => ({
      categoryId: c.categoryId,
      categoryName: c.categoryName,
      totalPaisa: c.totalPaisa.toString(),
      totalDisplay: formatPaisaToPkr(c.totalPaisa),
      count: c.count,
    }));

  const hasMore = rows.length > parsed.limit;
  const pageRows = hasMore ? rows.slice(0, parsed.limit) : rows;
  const items = pageRows.map(serializeExpense);
  const last = items[items.length - 1];

  return {
    summary: {
      totalActivePaisa: totalActivePaisa.toString(),
      totalActiveDisplay: formatPaisaToPkr(totalActivePaisa),
      cashActivePaisa: cashActivePaisa.toString(),
      cashActiveDisplay: formatPaisaToPkr(cashActivePaisa),
      nonCashActivePaisa: nonCashActivePaisa.toString(),
      nonCashActiveDisplay: formatPaisaToPkr(nonCashActivePaisa),
      activeCount,
      voidedCount,
      byCategory,
    },
    items,
    nextCursor: hasMore && last ? { expenseDate: last.expenseDate, id: last.id } : null,
  };
}

module.exports = {
  listExpenseCategories,
  createExpenseCategory,
  updateExpenseCategory,
  createExpense,
  voidExpense,
  listExpenses,
};
