const { BrowserWindow } = require('electron');
const { z } = require('zod');
const { getDatabase } = require('../db/client.cjs');
const { AppError } = require('../utils/errors.cjs');
const {
  listSuppliers,
  getSupplier,
  createSupplier,
  updateSupplier,
  archiveSupplier,
  restoreSupplier,
} = require('../services/suppliers.service.cjs');
const {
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
} = require('../services/supplier-payables.service.cjs');
const {
  getPurchaseReturnContext,
  createPurchaseReturn,
  listPurchaseReturns,
  getPurchaseReturn,
} = require('../services/purchase-returns.service.cjs');
const {
  printSupplierPaymentReceipt,
  printSupplierStatement,
} = require('../services/receipt.service.cjs');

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

function makePrintDeps(event) {
  return {
    getPrintersAsync: () => event.sender.getPrintersAsync(),
    createWindow: () =>
      new BrowserWindow({
        show: false,
        width: 480,
        height: 640,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webSecurity: true,
        },
      }),
  };
}

const listSchema = z
  .object({
    limit: z.number().int().min(1).max(100).optional(),
    cursor: z
      .object({
        name: z.string().min(1),
        id: z.string().min(1),
      })
      .nullable()
      .optional(),
    search: z.string().max(120).optional(),
    includeInactive: z.boolean().optional(),
    onlyWithPendingBalance: z.boolean().optional(),
  })
  .strict()
  .optional();

const getSchema = z
  .object({
    id: z.string().trim().min(1),
  })
  .strict();

const createSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    phone: z.string().trim().max(40).nullable().optional(),
    email: z.string().trim().max(120).nullable().optional(),
    address: z.string().trim().max(250).nullable().optional(),
    notes: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

const updateSchema = z
  .object({
    id: z.string().trim().min(1),
    name: z.string().trim().min(1).max(120).optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    email: z.string().trim().max(120).nullable().optional(),
    address: z.string().trim().max(250).nullable().optional(),
    notes: z.string().trim().max(300).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

const recordPaymentSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(120).optional(),
    supplierId: z.string().trim().min(1),
    type: z.enum(['INVOICE_PAYMENT', 'ADVANCE']).optional(),
    method: z.enum(['CASH', 'BANK_TRANSFER', 'CHEQUE']).optional(),
    amountPkr: z.string().trim().min(1).max(40),
    allocationMode: z.enum(['AUTO_FIFO', 'MANUAL', 'UNALLOCATED_ADVANCE']).optional(),
    allocations: z
      .array(
        z
          .object({
            purchaseInvoiceId: z.string().trim().min(1),
            amountPkr: z.string().trim().min(1).max(40),
          })
          .strict(),
      )
      .optional(),
    referenceNo: z.string().trim().max(120).nullable().optional(),
    notes: z.string().trim().max(300).nullable().optional(),
    paidAt: z.string().datetime().optional(),
  })
  .strict();

const reversePaymentSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(120).optional(),
    paymentId: z.string().trim().min(1),
    reason: z.string().trim().min(1).max(250),
    allocationReversals: z
      .array(
        z
          .object({
            allocationId: z.string().trim().min(1),
            amountPkr: z.string().trim().min(1).max(40),
          })
          .strict(),
      )
      .optional(),
    unallocatedReversePkr: z.string().trim().max(40).optional(),
    fullReversal: z.boolean().optional(),
  })
  .strict();

const applyAdvanceSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(120).optional(),
    supplierId: z.string().trim().min(1),
    sourcePaymentId: z.string().trim().min(1),
    targetPurchaseInvoiceId: z.string().trim().min(1),
    amountPkr: z.string().trim().min(1).max(40),
  })
  .strict();

const reverseAdvanceAppSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(120).optional(),
    applicationId: z.string().trim().min(1),
    amountPkr: z.string().trim().min(1).max(40).optional(),
    reason: z.string().trim().min(1).max(250),
  })
  .strict();

const allocateReturnCreditSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(120).optional(),
    supplierId: z.string().trim().min(1),
    purchaseReturnId: z.string().trim().min(1),
    targetPurchaseInvoiceId: z.string().trim().min(1),
    amountPkr: z.string().trim().min(1).max(40),
  })
  .strict();

const reverseReturnCreditAllocSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(120).optional(),
    allocationId: z.string().trim().min(1),
    amountPkr: z.string().trim().min(1).max(40).optional(),
    reason: z.string().trim().min(1).max(250),
  })
  .strict();

const refundAdvanceSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(120).optional(),
    supplierId: z.string().trim().min(1),
    sourceType: z.enum(['PAYMENT', 'RETURN_CREDIT']),
    sourcePaymentId: z.string().trim().min(1).nullable().optional(),
    sourceReturnId: z.string().trim().min(1).nullable().optional(),
    amountPkr: z.string().trim().min(1).max(40),
    method: z.enum(['CASH', 'BANK_TRANSFER', 'CHEQUE']).optional(),
    referenceNo: z.string().trim().max(120).nullable().optional(),
    reason: z.string().trim().min(1).max(250),
  })
  .strict();

const listPaymentsSchema = z
  .object({
    supplierId: z.string().trim().min(1).optional(),
    limit: z.number().int().min(1).max(100).optional(),
    cursor: z
      .object({
        paidAt: z.string().datetime(),
        id: z.string().min(1),
      })
      .nullable()
      .optional(),
  })
  .strict()
  .optional();

const listLedgerSchema = z
  .object({
    supplierId: z.string().trim().min(1),
    fromDate: z.string().trim().min(1).optional(),
    toDate: z.string().trim().min(1).optional(),
    entryType: z
      .enum([
        'PURCHASE_INVOICE',
        'PURCHASE_VOID',
        'SUPPLIER_PAYMENT',
        'PAYMENT_REVERSAL',
        'PURCHASE_RETURN_CREDIT',
        'ADVANCE_REFUND',
      ])
      .optional(),
    limit: z.number().int().min(1).max(200).optional(),
    cursor: z
      .object({
        occurredAt: z.string().datetime(),
        id: z.string().min(1),
      })
      .nullable()
      .optional(),
  })
  .strict();

const verifyReconciliationSchema = z
  .object({
    supplierId: z.string().trim().min(1),
  })
  .strict();

const printPaymentReceiptSchema = z
  .object({
    paymentId: z.string().trim().min(1),
    isReprint: z.boolean().optional(),
    paperWidthMm: z.union([z.literal(58), z.literal(80)]).optional(),
    printerName: z.string().trim().max(150).optional(),
  })
  .strict();

const printStatementSchema = z
  .object({
    supplierId: z.string().trim().min(1),
    fromDate: z.string().datetime().optional(),
    toDate: z.string().datetime().optional(),
    printerName: z.string().trim().max(150).optional(),
  })
  .strict();

const purchaseReturnContextSchema = z
  .object({
    purchaseInvoiceId: z.string().trim().min(1),
  })
  .strict();

const createPurchaseReturnSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(120).optional(),
    originalPurchaseInvoiceId: z.string().trim().min(1),
    reason: z.string().trim().min(1).max(250),
    notes: z.string().trim().max(300).nullable().optional(),
    items: z
      .array(
        z
          .object({
            originalPurchaseItemId: z.string().trim().min(1),
            quantity: z.number().int().min(1),
            batchId: z.string().trim().min(1).optional(),
          })
          .strict(),
      )
      .min(1),
    cashRefundPkr: z.string().trim().max(40).optional(),
    cashRefundMethod: z.enum(['CASH', 'BANK_TRANSFER', 'CHEQUE']).optional(),
    cashRefundReferenceNo: z.string().trim().max(120).nullable().optional(),
    autoAllocateToOriginalInvoice: z.boolean().optional(),
    creditAllocations: z
      .array(
        z
          .object({
            targetPurchaseInvoiceId: z.string().trim().min(1),
            amountPkr: z.string().trim().min(1).max(40),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();

const listPurchaseReturnsSchema = z
  .object({
    supplierId: z.string().trim().min(1).optional(),
    purchaseInvoiceId: z.string().trim().min(1).optional(),
    limit: z.number().int().min(1).max(100).optional(),
    cursor: z
      .object({
        returnedAt: z.string().datetime(),
        id: z.string().min(1),
      })
      .nullable()
      .optional(),
  })
  .strict()
  .optional();

/**
 * Registers Phase 3A & Phase 4B supplier accounts, payables, and purchase return IPC handlers
 * (all authenticated by default).
 */
function registerSuppliersIpc(ctx) {
  const { registerIpc, sessionStore } = ctx;

  // Supplier directory & profile
  registerIpc('poshak:suppliers:list', { schema: listSchema }, async (input) => {
    const { prisma } = getDatabase();
    return listSuppliers(prisma, input ?? {});
  });

  registerIpc('poshak:suppliers:get', { schema: getSchema }, async (input) => {
    const { prisma } = getDatabase();
    return getSupplier(prisma, input);
  });

  registerIpc('poshak:suppliers:summary', {}, async () => {
    const { prisma } = getDatabase();
    return getPayablesSummary(prisma);
  });

  registerIpc(
    'poshak:suppliers:verify-reconciliation',
    { schema: verifyReconciliationSchema },
    async (input) => {
      const { prisma } = getDatabase();
      return verifySupplierReconciliation(prisma, input);
    },
  );

  registerIpc('poshak:suppliers:create', { schema: createSchema }, async (input) => {
    const { prisma } = getDatabase();
    return createSupplier(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc('poshak:suppliers:update', { schema: updateSchema }, async (input) => {
    const { prisma } = getDatabase();
    return updateSupplier(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc('poshak:suppliers:archive', { schema: getSchema }, async (input) => {
    const { prisma } = getDatabase();
    return archiveSupplier(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc('poshak:suppliers:restore', { schema: getSchema }, async (input) => {
    const { prisma } = getDatabase();
    return restoreSupplier(prisma, input, getSessionActor(sessionStore));
  });

  // Supplier payments, advances, return credits & refunds
  registerIpc('poshak:suppliers:record-payment', { schema: recordPaymentSchema }, async (input) => {
    const { prisma } = getDatabase();
    return recordSupplierPayment(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc('poshak:suppliers:reverse-payment', { schema: reversePaymentSchema }, async (input) => {
    const { prisma } = getDatabase();
    return reverseSupplierPayment(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc('poshak:suppliers:apply-advance', { schema: applyAdvanceSchema }, async (input) => {
    const { prisma } = getDatabase();
    return applySupplierAdvance(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc(
    'poshak:suppliers:reverse-advance-application',
    { schema: reverseAdvanceAppSchema },
    async (input) => {
      const { prisma } = getDatabase();
      return reverseSupplierAdvanceApplication(prisma, input, getSessionActor(sessionStore));
    },
  );

  registerIpc(
    'poshak:suppliers:allocate-return-credit',
    { schema: allocateReturnCreditSchema },
    async (input) => {
      const { prisma } = getDatabase();
      return allocateSupplierReturnCredit(prisma, input, getSessionActor(sessionStore));
    },
  );

  registerIpc(
    'poshak:suppliers:reverse-return-credit-allocation',
    { schema: reverseReturnCreditAllocSchema },
    async (input) => {
      const { prisma } = getDatabase();
      return reverseSupplierReturnCreditAllocation(prisma, input, getSessionActor(sessionStore));
    },
  );

  registerIpc('poshak:suppliers:refund-advance', { schema: refundAdvanceSchema }, async (input) => {
    const { prisma } = getDatabase();
    return refundSupplierAdvance(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc('poshak:suppliers:list-payments', { schema: listPaymentsSchema }, async (input) => {
    const { prisma } = getDatabase();
    return listSupplierPayments(prisma, input ?? {});
  });

  registerIpc('poshak:suppliers:get-payment', { schema: getSchema }, async (input) => {
    const { prisma } = getDatabase();
    return getSupplierPayment(prisma, input);
  });

  registerIpc('poshak:suppliers:ledger', { schema: listLedgerSchema }, async (input) => {
    const { prisma } = getDatabase();
    return listSupplierLedger(prisma, input);
  });

  registerIpc(
    'poshak:suppliers:print-payment-receipt',
    { schema: printPaymentReceiptSchema },
    async (input, event) => {
      const { prisma } = getDatabase();
      return printSupplierPaymentReceipt(prisma, input, makePrintDeps(event));
    },
  );

  registerIpc(
    'poshak:suppliers:print-statement',
    { schema: printStatementSchema },
    async (input, event) => {
      const { prisma } = getDatabase();
      return printSupplierStatement(prisma, input, makePrintDeps(event));
    },
  );

  // Purchase returns to suppliers
  registerIpc(
    'poshak:purchase-returns:get-context',
    { schema: purchaseReturnContextSchema },
    async (input) => {
      const { prisma } = getDatabase();
      return getPurchaseReturnContext(prisma, input);
    },
  );

  registerIpc(
    'poshak:purchase-returns:create',
    { schema: createPurchaseReturnSchema },
    async (input) => {
      const { prisma } = getDatabase();
      return createPurchaseReturn(prisma, input, getSessionActor(sessionStore));
    },
  );

  registerIpc(
    'poshak:purchase-returns:list',
    { schema: listPurchaseReturnsSchema },
    async (input) => {
      const { prisma } = getDatabase();
      return listPurchaseReturns(prisma, input ?? {});
    },
  );

  registerIpc('poshak:purchase-returns:get', { schema: getSchema }, async (input) => {
    const { prisma } = getDatabase();
    return getPurchaseReturn(prisma, input);
  });
}

module.exports = { registerSuppliersIpc };
