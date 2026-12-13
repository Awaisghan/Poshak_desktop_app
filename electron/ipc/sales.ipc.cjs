const { BrowserWindow } = require('electron');
const { z } = require('zod');
const { getDatabase } = require('../db/client.cjs');
const { AppError } = require('../utils/errors.cjs');
const {
  createSale,
  posLookupBarcode,
  listSales,
  getSale,
} = require('../services/sales.service.cjs');
const { printSaleReceipt } = require('../services/receipt.service.cjs');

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

const lookupBarcodeSchema = z
  .object({
    code: z.string().trim().min(1).max(64),
  })
  .strict();

const createSaleSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(120).optional(),
    customerId: z.string().trim().min(1).nullable().optional(),
    isCreditSale: z.boolean().optional(),
    advanceAppliedPkr: z.string().trim().max(40).optional(),
    overrideCreditLimit: z.boolean().optional(),
    creditLimitOverrideReason: z.string().trim().max(300).optional(),
    invoiceDiscountPkr: z.string().trim().max(40).optional(),
    amountReceivedPkr: z.string().trim().min(1).max(40),
    notes: z.string().trim().max(300).nullable().optional(),
    items: z
      .array(
        z
          .object({
            variantId: z.string().trim().min(1),
            quantity: z.number().int().positive().max(100000),
            discountPkr: z.string().trim().max(40).optional(),
            unitPriceOverridePkr: z.string().trim().max(40).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(200),
  })
  .strict();

const listSalesSchema = z
  .object({
    limit: z.number().int().min(1).max(100).optional(),
    cursor: z
      .object({
        createdAt: z.string().datetime(),
        id: z.string().min(1),
      })
      .nullable()
      .optional(),
    search: z.string().max(120).optional(),
  })
  .strict()
  .optional();

const getSaleSchema = z
  .object({
    id: z.string().trim().min(1),
  })
  .strict();

const printReceiptSchema = z
  .object({
    saleId: z.string().trim().min(1),
    isReprint: z.boolean().optional(),
    paperWidthMm: z.union([z.literal(58), z.literal(80)]).optional(),
    printerName: z.string().trim().max(150).optional(),
  })
  .strict();

/**
 * Registers Phase 3B POS sales & receipt printing IPC handlers (authenticated by default).
 *
 * @param {{
 *   registerIpc: ReturnType<import('../utils/ipc.cjs').createIpcRegistrar>['register'],
 *   sessionStore: ReturnType<import('../services/session.service.cjs').createSessionStore>,
 * }} ctx
 */
function registerSalesIpc(ctx) {
  const { registerIpc, sessionStore } = ctx;

  registerIpc('poshak:sales:lookup-barcode', { schema: lookupBarcodeSchema }, async (input) => {
    const { prisma } = getDatabase();
    return posLookupBarcode(prisma, input);
  });

  registerIpc('poshak:sales:create', { schema: createSaleSchema }, async (input) => {
    const { prisma } = getDatabase();
    return createSale(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc('poshak:sales:list', { schema: listSalesSchema }, async (input) => {
    const { prisma } = getDatabase();
    return listSales(prisma, input ?? {});
  });

  registerIpc('poshak:sales:get', { schema: getSaleSchema }, async (input) => {
    const { prisma } = getDatabase();
    return getSale(prisma, input);
  });

  registerIpc('poshak:sales:print-receipt', { schema: printReceiptSchema }, async (input, event) => {
    const { prisma } = getDatabase();
    return printSaleReceipt(prisma, input, {
      getPrintersAsync: () => event.sender.getPrintersAsync(),
      createWindow: () =>
        new BrowserWindow({
          show: false,
          width: 420,
          height: 600,
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            webSecurity: true,
          },
        }),
    });
  });
}

module.exports = { registerSalesIpc };
