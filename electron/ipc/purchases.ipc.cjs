const { z } = require('zod');
const { getDatabase } = require('../db/client.cjs');
const { AppError } = require('../utils/errors.cjs');
const {
  createPurchaseDraft,
  updatePurchaseDraft,
  deletePurchaseDraft,
  confirmPurchaseInvoice,
  voidPurchaseInvoice,
  listPurchaseInvoices,
  getPurchaseInvoice,
} = require('../services/purchases.service.cjs');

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

const listSchema = z
  .object({
    limit: z.number().int().min(1).max(100).optional(),
    cursor: z
      .object({
        createdAt: z.string().datetime(),
        id: z.string().min(1),
      })
      .nullable()
      .optional(),
    status: z.enum(['DRAFT', 'CONFIRMED', 'VOIDED']).optional(),
    supplierId: z.string().trim().min(1).optional(),
    search: z.string().max(120).optional(),
  })
  .strict()
  .optional();

const idSchema = z
  .object({
    id: z.string().trim().min(1),
  })
  .strict();

const itemSchema = z
  .object({
    variantId: z.string().trim().min(1),
    quantity: z.number().int().positive().max(100000),
    unitCostPkr: z.string().trim().min(1).max(40),
    discountPkr: z.string().trim().max(40).optional(),
  })
  .strict();

const createDraftSchema = z
  .object({
    supplierId: z.string().trim().min(1),
    supplierInvoiceNo: z.string().trim().max(80).nullable().optional(),
    invoiceDate: z.string().datetime().optional(),
    invoiceDiscountPkr: z.string().trim().max(40).optional(),
    notes: z.string().trim().max(300).nullable().optional(),
    items: z.array(itemSchema).min(1).max(200),
  })
  .strict();

const updateDraftSchema = createDraftSchema.extend({
  id: z.string().trim().min(1),
});

const voidSchema = z
  .object({
    id: z.string().trim().min(1),
    reason: z.string().trim().min(1).max(250),
  })
  .strict();

/**
 * Registers Phase 3A purchase invoice IPC handlers (authenticated by default).
 *
 * @param {{
 *   registerIpc: ReturnType<import('../utils/ipc.cjs').createIpcRegistrar>['register'],
 *   sessionStore: ReturnType<import('../services/session.service.cjs').createSessionStore>,
 * }} ctx
 */
function registerPurchasesIpc(ctx) {
  const { registerIpc, sessionStore } = ctx;

  registerIpc('poshak:purchases:list', { schema: listSchema }, async (input) => {
    const { prisma } = getDatabase();
    return listPurchaseInvoices(prisma, input ?? {});
  });

  registerIpc('poshak:purchases:get', { schema: idSchema }, async (input) => {
    const { prisma } = getDatabase();
    return getPurchaseInvoice(prisma, input);
  });

  registerIpc('poshak:purchases:create-draft', { schema: createDraftSchema }, async (input) => {
    const { prisma } = getDatabase();
    return createPurchaseDraft(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc('poshak:purchases:update-draft', { schema: updateDraftSchema }, async (input) => {
    const { prisma } = getDatabase();
    return updatePurchaseDraft(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc('poshak:purchases:delete-draft', { schema: idSchema }, async (input) => {
    const { prisma } = getDatabase();
    return deletePurchaseDraft(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc('poshak:purchases:confirm', { schema: idSchema }, async (input) => {
    const { prisma } = getDatabase();
    return confirmPurchaseInvoice(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc('poshak:purchases:void', { schema: voidSchema }, async (input) => {
    const { prisma } = getDatabase();
    return voidPurchaseInvoice(prisma, input, getSessionActor(sessionStore));
  });
}

module.exports = { registerPurchasesIpc };
