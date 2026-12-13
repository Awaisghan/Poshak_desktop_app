const { z } = require('zod');
const { getDatabase } = require('../db/client.cjs');
const { AppError } = require('../utils/errors.cjs');
const {
  listExpenseCategories,
  createExpenseCategory,
  updateExpenseCategory,
  createExpense,
  voidExpense,
  listExpenses,
} = require('../services/expenses.service.cjs');

function getSessionActor(sessionStore) {
  const session = sessionStore?.getSession?.();
  if (!session || !session.accountId || !session.email) {
    throw new AppError('UNAUTHORIZED', 'Authenticated session actor is required.');
  }
  return {
    actorId: session.accountId,
    actorName: session.email,
  };
}

const listCategoriesSchema = z
  .object({
    includeInactive: z.boolean().optional(),
  })
  .strict()
  .optional();

const createCategorySchema = z
  .object({
    name: z.string().trim().min(1).max(80),
  })
  .strict();

const updateCategorySchema = z
  .object({
    id: z.string().trim().min(1),
    name: z.string().trim().min(1).max(80).optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

const createExpenseSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(120).optional(),
    categoryId: z.string().trim().min(1),
    amountPkr: z.string().trim().min(1).max(40),
    paymentMethod: z.enum(['CASH', 'BANK_TRANSFER', 'CHEQUE']).optional(),
    expenseDate: z.string().trim().min(1).optional(),
    paidTo: z.string().trim().max(120).nullable().optional(),
    referenceNo: z.string().trim().max(120).nullable().optional(),
    description: z.string().trim().min(1).max(300),
  })
  .strict();

const voidExpenseSchema = z
  .object({
    id: z.string().trim().min(1),
    reason: z.string().trim().min(1).max(250),
  })
  .strict();

const listExpensesSchema = z
  .object({
    fromDate: z.string().trim().min(1).optional(),
    toDate: z.string().trim().min(1).optional(),
    categoryId: z.string().trim().min(1).optional(),
    paymentMethod: z.enum(['CASH', 'BANK_TRANSFER', 'CHEQUE']).optional(),
    status: z.enum(['ACTIVE', 'VOIDED']).optional(),
    search: z.string().max(120).optional(),
    limit: z.number().int().min(1).max(100).optional(),
    cursor: z
      .object({
        expenseDate: z.string().datetime(),
        id: z.string().min(1),
      })
      .nullable()
      .optional(),
  })
  .strict()
  .optional();

function registerExpensesIpc(ctx) {
  const { registerIpc, sessionStore } = ctx;

  registerIpc(
    'poshak:expenses:categories:list',
    { schema: listCategoriesSchema },
    async (input) => {
      const { prisma } = getDatabase();
      return listExpenseCategories(prisma, input ?? {});
    },
  );

  registerIpc(
    'poshak:expenses:categories:create',
    { schema: createCategorySchema },
    async (input) => {
      const { prisma } = getDatabase();
      return createExpenseCategory(prisma, input, getSessionActor(sessionStore));
    },
  );

  registerIpc(
    'poshak:expenses:categories:update',
    { schema: updateCategorySchema },
    async (input) => {
      const { prisma } = getDatabase();
      return updateExpenseCategory(prisma, input, getSessionActor(sessionStore));
    },
  );

  registerIpc('poshak:expenses:list', { schema: listExpensesSchema }, async (input) => {
    const { prisma } = getDatabase();
    return listExpenses(prisma, input ?? {});
  });

  registerIpc('poshak:expenses:create', { schema: createExpenseSchema }, async (input) => {
    const { prisma } = getDatabase();
    return createExpense(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc('poshak:expenses:void', { schema: voidExpenseSchema }, async (input) => {
    const { prisma } = getDatabase();
    return voidExpense(prisma, input, getSessionActor(sessionStore));
  });
}

module.exports = { registerExpensesIpc };
