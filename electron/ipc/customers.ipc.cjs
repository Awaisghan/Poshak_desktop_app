const { BrowserWindow } = require('electron');
const { z } = require('zod');
const { getDatabase } = require('../db/client.cjs');
const { AppError } = require('../utils/errors.cjs');
const {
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
} = require('../services/customers.service.cjs');
const {
  printCustomerPaymentReceipt,
  printCustomerStatement,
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

const createCustomerSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    phone: z.string().trim().max(40).nullable().optional(),
    email: z.string().trim().max(120).nullable().optional(),
    address: z.string().trim().max(250).nullable().optional(),
    notes: z.string().trim().max(300).nullable().optional(),
    creditLimitPkr: z.string().trim().max(40).nullable().optional(),
  })
  .strict();

const updateCustomerSchema = z
  .object({
    id: z.string().trim().min(1),
    name: z.string().trim().min(1).max(120).optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    email: z.string().trim().max(120).nullable().optional(),
    address: z.string().trim().max(250).nullable().optional(),
    notes: z.string().trim().max(300).nullable().optional(),
    creditLimitPkr: z.string().trim().max(40).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

const listCustomersSchema = z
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

const idSchema = z
  .object({
    id: z.string().trim().min(1),
  })
  .strict();

const receivePaymentSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(120).optional(),
    customerId: z.string().trim().min(1),
    type: z.enum(['PAYMENT', 'ADVANCE_DEPOSIT']).optional(),
    amountPkr: z.string().trim().min(1).max(40),
    cashTenderedPkr: z.string().trim().max(40).optional(),
    allocationMode: z.enum(['AUTO_FIFO', 'MANUAL', 'UNALLOCATED_ADVANCE']).optional(),
    allocations: z
      .array(
        z
          .object({
            saleId: z.string().trim().min(1),
            amountPkr: z.string().trim().min(1).max(40),
          })
          .strict(),
      )
      .max(200)
      .optional(),
    allowAdvance: z.boolean().optional(),
    referenceNo: z.string().trim().max(120).nullable().optional(),
    notes: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

const reversePaymentSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(120).optional(),
    originalPaymentId: z.string().trim().min(1),
    reason: z.string().trim().min(1).max(300),
    reverseAll: z.boolean().optional(),
    unallocatedReversePkr: z.string().trim().max(40).optional(),
    allocationReversals: z
      .array(
        z
          .object({
            originalAllocationId: z.string().trim().min(1),
            amountPkr: z.string().trim().min(1).max(40),
          })
          .strict(),
      )
      .max(200)
      .optional(),
  })
  .strict();

const applyAdvanceSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(120).optional(),
    customerId: z.string().trim().min(1),
    sourcePaymentId: z.string().trim().min(1).optional(),
    targetSaleId: z.string().trim().min(1),
    amountPkr: z.string().trim().min(1).max(40),
  })
  .strict();

const reverseAdvanceSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(120).optional(),
    originalApplicationId: z.string().trim().min(1),
    amountPkr: z.string().trim().min(1).max(40),
    reason: z.string().trim().min(1).max(300),
  })
  .strict();

const allocateReturnCreditSchema = z
  .object({
    salesReturnId: z.string().trim().min(1),
    targetSaleId: z.string().trim().min(1),
    amountPkr: z.string().trim().min(1).max(40),
  })
  .strict();

const reverseReturnCreditSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(120).optional(),
    originalAllocationId: z.string().trim().min(1),
    amountPkr: z.string().trim().min(1).max(40),
    reason: z.string().trim().min(1).max(300),
  })
  .strict();

const refundAdvanceSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(120).optional(),
    customerId: z.string().trim().min(1),
    sourceType: z.enum(['PAYMENT', 'RETURN_CREDIT']),
    sourcePaymentId: z.string().trim().min(1).optional(),
    sourceReturnId: z.string().trim().min(1).optional(),
    amountPkr: z.string().trim().min(1).max(40),
    reason: z.string().trim().min(1).max(300),
  })
  .strict();

const listPaymentsSchema = z
  .object({
    customerId: z.string().trim().min(1).optional(),
    limit: z.number().int().min(1).max(100).optional(),
    cursor: z
      .object({
        receivedAt: z.string().datetime(),
        id: z.string().min(1),
      })
      .nullable()
      .optional(),
  })
  .strict()
  .optional();

const listLedgerSchema = z
  .object({
    customerId: z.string().trim().min(1),
    fromDate: z.string().datetime().optional(),
    toDate: z.string().datetime().optional(),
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
    customerId: z.string().trim().min(1),
    fromDate: z.string().datetime().optional(),
    toDate: z.string().datetime().optional(),
    printerName: z.string().trim().max(150).optional(),
  })
  .strict();

/**
 * Registers Phase 4A Customer Accounts & Udhaar IPC handlers.
 */
function registerCustomersIpc(ctx) {
  const { registerIpc, sessionStore } = ctx;

  registerIpc('poshak:customers:list', { schema: listCustomersSchema }, async (input) => {
    const { prisma } = getDatabase();
    return listCustomers(prisma, input ?? {});
  });

  registerIpc('poshak:customers:get', { schema: idSchema }, async (input) => {
    const { prisma } = getDatabase();
    return getCustomer(prisma, input);
  });

  registerIpc('poshak:customers:summary', {}, async () => {
    const { prisma } = getDatabase();
    return getReceivablesSummary(prisma);
  });

  registerIpc('poshak:customers:verify-reconciliation', { schema: idSchema }, async (input) => {
    const { prisma } = getDatabase();
    return verifyCustomerReconciliation(prisma, input);
  });

  registerIpc('poshak:customers:create', { schema: createCustomerSchema }, async (input) => {
    const { prisma } = getDatabase();
    return createCustomer(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc('poshak:customers:update', { schema: updateCustomerSchema }, async (input) => {
    const { prisma } = getDatabase();
    return updateCustomer(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc('poshak:customers:archive', { schema: idSchema }, async (input) => {
    const { prisma } = getDatabase();
    return archiveCustomer(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc('poshak:customers:restore', { schema: idSchema }, async (input) => {
    const { prisma } = getDatabase();
    return restoreCustomer(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc(
    'poshak:customers:receive-payment',
    { schema: receivePaymentSchema },
    async (input) => {
      const { prisma } = getDatabase();
      return receiveCustomerPayment(prisma, input, getSessionActor(sessionStore));
    },
  );

  registerIpc(
    'poshak:customers:reverse-payment',
    { schema: reversePaymentSchema },
    async (input) => {
      const { prisma } = getDatabase();
      return reverseCustomerPayment(prisma, input, getSessionActor(sessionStore));
    },
  );

  registerIpc('poshak:customers:apply-advance', { schema: applyAdvanceSchema }, async (input) => {
    const { prisma } = getDatabase();
    return applyCustomerAdvance(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc(
    'poshak:customers:reverse-advance-application',
    { schema: reverseAdvanceSchema },
    async (input) => {
      const { prisma } = getDatabase();
      return reverseCustomerAdvanceApplication(prisma, input, getSessionActor(sessionStore));
    },
  );

  registerIpc(
    'poshak:customers:allocate-return-credit',
    { schema: allocateReturnCreditSchema },
    async (input) => {
      const { prisma } = getDatabase();
      return allocateCustomerReturnCredit(prisma, input, getSessionActor(sessionStore));
    },
  );

  registerIpc(
    'poshak:customers:reverse-return-credit-allocation',
    { schema: reverseReturnCreditSchema },
    async (input) => {
      const { prisma } = getDatabase();
      return reverseCustomerReturnCreditAllocation(prisma, input, getSessionActor(sessionStore));
    },
  );

  registerIpc('poshak:customers:refund-advance', { schema: refundAdvanceSchema }, async (input) => {
    const { prisma } = getDatabase();
    return refundCustomerAdvance(prisma, input, getSessionActor(sessionStore));
  });

  registerIpc('poshak:customers:list-payments', { schema: listPaymentsSchema }, async (input) => {
    const { prisma } = getDatabase();
    return listCustomerPayments(prisma, input ?? {});
  });

  registerIpc('poshak:customers:get-payment', { schema: idSchema }, async (input) => {
    const { prisma } = getDatabase();
    return getCustomerPayment(prisma, input);
  });

  registerIpc('poshak:customers:ledger', { schema: listLedgerSchema }, async (input) => {
    const { prisma } = getDatabase();
    return listCustomerLedger(prisma, input);
  });

  registerIpc(
    'poshak:customers:print-payment-receipt',
    { schema: printPaymentReceiptSchema },
    async (input, event) => {
      const { prisma } = getDatabase();
      return printCustomerPaymentReceipt(prisma, input, makePrintDeps(event));
    },
  );

  registerIpc(
    'poshak:customers:print-statement',
    { schema: printStatementSchema },
    async (input, event) => {
      const { prisma } = getDatabase();
      return printCustomerStatement(prisma, input, makePrintDeps(event));
    },
  );
}

module.exports = { registerCustomersIpc };
