const { BrowserWindow } = require('electron');
const { z } = require('zod');
const { getDatabase } = require('../db/client.cjs');
const { AppError } = require('../utils/errors.cjs');
const {
  getSaleReturnContext,
  createSalesReturn,
  listSalesReturns,
  getSalesReturn,
  listDamagedStock,
  transitionDamagedStock,
} = require('../services/returns.service.cjs');
const { printReturnReceipt } = require('../services/receipt.service.cjs');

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

const getSaleContextSchema = z
  .object({
    saleId: z.string().trim().min(1).optional(),
    invoiceNo: z.string().trim().min(1).optional(),
  })
  .strict()
  .refine((v) => Boolean(v.saleId || v.invoiceNo), {
    message: 'Either saleId or invoiceNo is required.',
  });

const createReturnSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(120).optional(),
    originalSaleId: z.string().trim().min(1),
    type: z.enum(['RETURN', 'EXCHANGE']),
    reason: z.string().trim().min(1).max(300),
    notes: z.string().trim().max(300).nullable().optional(),
    cashReceivedPkr: z.string().trim().max(40).optional(),
    refundSettlementMode: z
      .enum(['CASH_REFUND', 'CUSTOMER_CREDIT', 'MIXED', 'AUTO_CREDIT_THEN_CASH'])
      .optional(),
    customerCreditPkr: z.string().trim().max(40).optional(),
    creditAllocationMode: z
      .enum(['SOURCE_THEN_FIFO', 'SOURCE_ONLY', 'MANUAL', 'UNALLOCATED'])
      .optional(),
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

const listReturnsSchema = z
  .object({
    limit: z.number().int().min(1).max(100).optional(),
    cursor: z
      .object({
        processedAt: z.string().datetime(),
        id: z.string().min(1),
      })
      .nullable()
      .optional(),
    search: z.string().max(120).optional(),
    type: z.enum(['RETURN', 'EXCHANGE']).optional(),
    originalSaleId: z.string().trim().min(1).optional(),
  })
  .strict()
  .optional();

const getReturnSchema = z
  .object({
    id: z.string().trim().min(1),
  })
  .strict();

const printReturnReceiptSchema = z
  .object({
    salesReturnId: z.string().trim().min(1),
    isReprint: z.boolean().optional(),
    paperWidthMm: z.union([z.literal(58), z.literal(80)]).optional(),
    printerName: z.string().trim().max(150).optional(),
  })
  .strict();

const listDamagedStockSchema = z
  .object({
    limit: z.number().int().min(1).max(100).optional(),
    cursor: z
      .object({
        createdAt: z.string().datetime(),
        id: z.string().min(1),
      })
      .nullable()
      .optional(),
    status: z.enum(['QUARANTINED', 'WRITTEN_OFF', 'RETURNED_TO_SUPPLIER']).optional(),
    condition: z.enum(['DAMAGED', 'DEFECTIVE']).optional(),
    search: z.string().max(120).optional(),
  })
  .strict()
  .optional();

const transitionDamagedStockSchema = z
  .object({
    damagedStockRecordId: z.string().trim().min(1),
    toStatus: z.enum(['WRITTEN_OFF', 'RETURNED_TO_SUPPLIER']),
    reason: z.string().trim().min(1).max(300),
  })
  .strict();

/**
 * Registers Phase 3C Sales Returns, Exchanges & Damaged Stock IPC handlers.
 *
 * @param {{
 *   registerIpc: ReturnType<import('../utils/ipc.cjs').createIpcRegistrar>['register'],
 *   sessionStore: ReturnType<import('../services/session.service.cjs').createSessionStore>,
 * }} ctx
 */
function registerReturnsIpc(ctx) {
  const { registerIpc, sessionStore } = ctx;

  registerIpc('poshak:returns:get-sale-context', { schema: getSaleContextSchema }, async (input) => {
    const { prisma } = getDatabase();
    return getSaleReturnContext(prisma, input);
  });

  registerIpc('poshak:returns:create', { schema: createReturnSchema }, async (input) => {
    const { prisma } = getDatabase();
    return createSalesReturn(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc('poshak:returns:list', { schema: listReturnsSchema }, async (input) => {
    const { prisma } = getDatabase();
    return listSalesReturns(prisma, input ?? {});
  });

  registerIpc('poshak:returns:get', { schema: getReturnSchema }, async (input) => {
    const { prisma } = getDatabase();
    return getSalesReturn(prisma, input);
  });

  registerIpc(
    'poshak:returns:print-receipt',
    { schema: printReturnReceiptSchema },
    async (input, event) => {
      const { prisma } = getDatabase();
      return printReturnReceipt(prisma, input, {
        getPrintersAsync: () => event.sender.getPrintersAsync(),
        createWindow: () =>
          new BrowserWindow({
            show: false,
            width: 420,
            height: 600,
            webPreferences: {
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
              webSecurity: true,
            },
          }),
      });
    },
  );

  registerIpc('poshak:damaged-stock:list', { schema: listDamagedStockSchema }, async (input) => {
    const { prisma } = getDatabase();
    return listDamagedStock(prisma, input ?? {});
  });

  registerIpc(
    'poshak:damaged-stock:transition',
    { schema: transitionDamagedStockSchema },
    async (input) => {
      const { prisma } = getDatabase();
      return transitionDamagedStock(prisma, input, getSessionActor(sessionStore));
    },
  );
}

module.exports = { registerReturnsIpc };
