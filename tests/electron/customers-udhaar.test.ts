import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { initDatabase, closeDatabase } = require('../../electron/db/client.cjs');
const { seedDefaultSettings } = require('../../electron/db/seed.cjs');
const {
  listCategories,
  createSize,
  createColor,
} = require('../../electron/services/catalog.service.cjs');
const { createDesign } = require('../../electron/services/designs.service.cjs');
const { createVariant } = require('../../electron/services/variants.service.cjs');
const { receiveStock } = require('../../electron/services/inventory.service.cjs');
const { createSale } = require('../../electron/services/sales.service.cjs');
const { createSalesReturn } = require('../../electron/services/returns.service.cjs');
const {
  createCustomer,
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
  listCustomerLedger,
} = require('../../electron/services/customers.service.cjs');
const {
  printCustomerPaymentReceipt,
  printCustomerStatement,
} = require('../../electron/services/receipt.service.cjs');
const { createIpcRegistrar } = require('../../electron/utils/ipc.cjs');
const { registerCustomersIpc } = require('../../electron/ipc/customers.ipc.cjs');

const PROJECT_MIGRATIONS_DIR = path.resolve('prisma/migrations');
const ACTOR = { actorId: 'owner_1', actorName: 'owner@poshak.pk' };

describe('Phase 4A Stage 2 — Customer Accounts, Udhaar, Reversals, Advances, Mixed Returns & IPC', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await closeDatabase();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  async function setupEnv() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-4a-stage2-'));
    tempDirs.push(root);
    const dbFile = path.join(root, 'data', 'poshak.db');
    const backupsDir = path.join(root, 'backups');
    const imagesDir = path.join(root, 'images');
    fs.mkdirSync(imagesDir, { recursive: true });
    fs.mkdirSync(backupsDir, { recursive: true });

    const conn = await initDatabase({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir,
      appVersion: '0.5.0-4a-stage2',
    });
    await seedDefaultSettings(conn.prisma);

    const cats = await listCategories(conn.prisma);
    const design = await createDesign(conn.prisma, imagesDir, {
      designCode: 'UDH-01',
      name: 'Festive Sherwani',
      categoryId: cats[0].id,
    });
    const sizeM = await createSize(conn.prisma, { name: 'Medium', code: 'M', sortOrder: 1 });
    const sizeL = await createSize(conn.prisma, { name: 'Large', code: 'L', sortOrder: 2 });
    const color = await createColor(conn.prisma, { name: 'Gold', code: 'GLD' });

    const v1 = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: sizeM.id,
      colorId: color.id,
      sellingPricePkr: '5000',
    });
    const v2 = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: sizeL.id,
      colorId: color.id,
      sellingPricePkr: '10000',
    });

    await receiveStock(conn.prisma, { variantId: v1.id, quantity: 30, costPerUnitPkr: '3000' }, ACTOR);
    await receiveStock(conn.prisma, { variantId: v2.id, quantity: 30, costPerUnitPkr: '6000' }, ACTOR);

    return { ...conn, v1, v2 };
  }

  it('supports customer CRUD, duplicate phones/names, archive/restore, search, and credit sales (cash, partial, zero-cash, advance & credit limit)', async () => {
    const { prisma, v1, v2 } = await setupEnv();

    const ahmed = await createCustomer(
      prisma,
      { name: 'Ahmed Khan', phone: '03001112233', creditLimitPkr: '10000' },
      ACTOR,
    );
    const ahmed2 = await createCustomer(
      prisma,
      { name: 'Ahmed Khan', phone: '03001112233' }, // duplicate name & phone allowed with unique code
      ACTOR,
    );
    expect(ahmed.customerCode).toBe('CUST-000001');
    expect(ahmed2.customerCode).toBe('CUST-000002');

    // Archive ahmed2 and confirm credit sale blocked for archived customer
    const archived = await archiveCustomer(prisma, { id: ahmed2.id }, ACTOR);
    expect(archived.isActive).toBe(false);
    await expect(
      createSale(
        prisma,
        {
          customerId: ahmed2.id,
          isCreditSale: true,
          amountReceivedPkr: '0',
          items: [{ variantId: v1.id, quantity: 1 }],
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'CUSTOMER_INACTIVE' });

    // Restore ahmed2
    const restored = await restoreCustomer(prisma, { id: ahmed2.id }, ACTOR);
    expect(restored.isActive).toBe(true);

    // 1. Customer-linked full cash sale (5000 PKR, received 6000 -> change 1000, credit 0)
    const cashSale = (
      await createSale(
        prisma,
        {
          customerId: ahmed.id,
          isCreditSale: false,
          amountReceivedPkr: '6000',
          items: [{ variantId: v1.id, quantity: 1 }],
        },
        ACTOR,
      )
    ).sale;
    expect(cashSale.creditAmountPaisa).toBe('0');
    expect(cashSale.payments[0].changeReturnedPaisa).toBe('100000');

    // 2. Zero-cash credit sale of 15,000 PKR exceeds Ahmed's 10,000 PKR credit limit -> blocked
    await expect(
      createSale(
        prisma,
        {
          customerId: ahmed.id,
          isCreditSale: true,
          amountReceivedPkr: '0',
          items: [{ variantId: v1.id, quantity: 1 }, { variantId: v2.id, quantity: 1 }],
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'CREDIT_LIMIT_EXCEEDED' });

    // Deposit 5,000 PKR advance for Ahmed -> now 15,000 PKR sale with 5,000 advance applied has net due 10,000 <= 10,000 limit!
    await receiveCustomerPayment(
      prisma,
      {
        customerId: ahmed.id,
        type: 'ADVANCE_DEPOSIT',
        amountPkr: '5000',
        allocationMode: 'UNALLOCATED_ADVANCE',
      },
      ACTOR,
    );

    const advCreditSale = (
      await createSale(
        prisma,
        {
          customerId: ahmed.id,
          isCreditSale: true,
          amountReceivedPkr: '0',
          advanceAppliedPkr: '5000',
          items: [{ variantId: v1.id, quantity: 1 }, { variantId: v2.id, quantity: 1 }],
        },
        ACTOR,
      )
    ).sale;
    expect(advCreditSale.payments).toHaveLength(0); // zero-cash sale creates 0 SalePayment rows
    expect(advCreditSale.creditAmountPaisa).toBe('1500000');
    expect(advCreditSale.advanceAppliedPaisa).toBe('500000');
    expect(advCreditSale.initialRemainingDuePaisa).toBe('1000000');

    // 3. Partial cash sale exceeding limit succeeds ONLY with owner override + reason (audited)
    const overrideSale = (
      await createSale(
        prisma,
        {
          customerId: ahmed.id,
          isCreditSale: true,
          amountReceivedPkr: '2000',
          overrideCreditLimit: true,
          creditLimitOverrideReason: 'Trusted wedding family order',
          items: [{ variantId: v1.id, quantity: 1 }],
        },
        ACTOR,
      )
    ).sale;
    expect(overrideSale.creditAmountPaisa).toBe('300000');

    const overrideAudit = await prisma.auditLog.findFirst({
      where: { action: 'CREDIT_LIMIT_OVERRIDE', entityId: ahmed.id },
    });
    expect(overrideAudit).toBeTruthy();

    const searchPending = await listCustomers(prisma, {
      search: 'CUST-000001',
      onlyWithPendingBalance: true,
    });
    expect(searchPending.items).toHaveLength(1);
    expect(searchPending.items[0].netBalancePaisa).toBe('1300000');

    const recon = await verifyCustomerReconciliation(prisma, { id: ahmed.id });
    expect(recon.isReconciled).toBe(true);
    expect(recon.ledgerRunningBalancePaisa).toBe('1300000');
  });

  it('allocates customer payments across multiple invoices, handles partial/full reversals, and blocks reversing refunded advances', async () => {
    const { prisma, v1, v2 } = await setupEnv();

    const cust = await createCustomer(prisma, { name: 'Bilal Sheikh', phone: '03219998877' }, ACTOR);

    // Two credit invoices: S1 = 5,000 due, S2 = 10,000 due
    const s1 = (
      await createSale(
        prisma,
        {
          customerId: cust.id,
          isCreditSale: true,
          amountReceivedPkr: '0',
          items: [{ variantId: v1.id, quantity: 1 }],
        },
        ACTOR,
      )
    ).sale;
    const s2 = (
      await createSale(
        prisma,
        {
          customerId: cust.id,
          isCreditSale: true,
          amountReceivedPkr: '0',
          items: [{ variantId: v2.id, quantity: 1 }],
        },
        ACTOR,
      )
    ).sale;

    // Overpayment without allowAdvance rejected
    await expect(
      receiveCustomerPayment(
        prisma,
        {
          customerId: cust.id,
          amountPkr: '25000',
          allocationMode: 'AUTO_FIFO',
          allowAdvance: false,
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'OVERPAYMENT_NOT_ALLOWED' });

    // Pay 25,000 PKR with allowAdvance: allocates 5,000 to S1, 10,000 to S2, and stores 10,000 unallocated advance!
    const payRes = await receiveCustomerPayment(
      prisma,
      {
        clientRequestId: 'pay-multi-1',
        customerId: cust.id,
        amountPkr: '25000',
        cashTenderedPkr: '25500',
        allocationMode: 'AUTO_FIFO',
        allowAdvance: true,
      },
      ACTOR,
    );
    const payment = payRes.payment;
    expect(payment.changeReturnedPaisa).toBe('50000');
    expect(payment.unallocatedPaisa).toBe('1000000');
    expect(payment.allocations).toHaveLength(2);
    expect(payment.allocations.some((a: { saleId: string }) => a.saleId === s2.id)).toBe(true);

    // Refund 3,000 PKR cash from the 10,000 PKR unallocated advance -> 7,000 PKR unallocated remains
    const advRef = await refundCustomerAdvance(
      prisma,
      {
        customerId: cust.id,
        sourceType: 'PAYMENT',
        sourcePaymentId: payment.id,
        amountPkr: '3000',
        reason: 'Customer requested partial advance cash back',
      },
      ACTOR,
    );
    expect(advRef.refund.amountPaisa).toBe('300000');

    // Attempt full payment reversal (25,000) -> MUST FAIL because 3,000 of unallocated was already refunded!
    await expect(
      reverseCustomerPayment(
        prisma,
        {
          originalPaymentId: payment.id,
          reason: 'Attempted full reversal after refund',
          reverseAll: true,
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'REVERSAL_AMOUNT_EXCEEDED' });

    // Attempt reversing 7,001 PKR unallocated -> MUST FAIL
    await expect(
      reverseCustomerPayment(
        prisma,
        {
          originalPaymentId: payment.id,
          reason: 'Over-reversing unallocated',
          unallocatedReversePkr: '7001',
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'REVERSAL_AMOUNT_EXCEEDED' });

    // Valid partial reversal: reverse 2,000 of S1 allocation + 7,000 remaining unallocated = 9,000 total
    const s1AllocId = payment.allocations.find((a: { saleId: string }) => a.saleId === s1.id)!.id;
    const revOk = await reverseCustomerPayment(
      prisma,
      {
        clientRequestId: 'rev-partial-1',
        originalPaymentId: payment.id,
        reason: 'Partial allocation + remaining advance reversal',
        unallocatedReversePkr: '7000',
        allocationReversals: [{ originalAllocationId: s1AllocId, amountPkr: '2000' }],
      },
      ACTOR,
    );
    expect(revOk.reversal.reversalAmountPaisa).toBe('900000');

    // Verify S1 due restored to 2,000, S2 due = 0, available advance = 0, ledger = +2,000
    const detail = await getCustomer(prisma, { id: cust.id });
    expect(detail.totalInvoiceDuePaisa).toBe('200000');
    expect(detail.availableAdvancePaisa).toBe('0');
    expect(detail.netBalancePaisa).toBe('200000');
    expect((await verifyCustomerReconciliation(prisma, { id: cust.id })).isReconciled).toBe(true);
  });

  it('handles future advance applications & reversals, mixed return settlements, return-credit allocations & reversals, and cross-customer blocks', async () => {
    const { prisma, v1, v2 } = await setupEnv();

    const c1 = await createCustomer(prisma, { name: 'Customer One' }, ACTOR);
    const c2 = await createCustomer(prisma, { name: 'Customer Two' }, ACTOR);

    // c1 has credit sale S1 = 5,000 PKR (only 2,000 unpaid after 3,000 POS cash!)
    const s1 = (
      await createSale(
        prisma,
        {
          customerId: c1.id,
          isCreditSale: true,
          amountReceivedPkr: '3000',
          items: [{ variantId: v1.id, quantity: 1 }],
        },
        ACTOR,
      )
    ).sale;
    expect(s1.creditAmountPaisa).toBe('200000');

    // c2 has credit sale S_C2 = 5,000 PKR
    const sC2 = (
      await createSale(
        prisma,
        {
          customerId: c2.id,
          isCreditSale: true,
          amountReceivedPkr: '0',
          items: [{ variantId: v1.id, quantity: 1 }],
        },
        ACTOR,
      )
    ).sale;

    // Cross-customer manual payment allocation blocked
    await expect(
      receiveCustomerPayment(
        prisma,
        {
          customerId: c1.id,
          amountPkr: '1000',
          allocationMode: 'MANUAL',
          allocations: [{ saleId: sC2.id, amountPkr: '1000' }],
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN_OWNERSHIP' });

    // Mixed Return Settlement on S1: return value = 5,000 PKR, outstanding on c1 = 2,000 PKR
    // AUTO_CREDIT_THEN_CASH applies 2,000 PKR customer credit to S1 + 3,000 PKR cash refund!
    const mixedRet = (
      await createSalesReturn(
        prisma,
        {
          originalSaleId: s1.id,
          type: 'RETURN',
          reason: 'Size mismatch mixed settlement',
          refundSettlementMode: 'AUTO_CREDIT_THEN_CASH',
          returnItems: [{ originalSaleItemId: s1.items[0].id, quantity: 1, condition: 'SALEABLE' }],
        },
        ACTOR,
      )
    ).salesReturn;

    expect(mixedRet.settlementType).toBe('MIXED_CREDIT_AND_CASH_REFUND');
    expect(mixedRet.customerCreditPaisa).toBe('200000');
    expect(mixedRet.cashRefundPaisa).toBe('300000');
    expect(mixedRet.settlements).toHaveLength(2);
    expect(mixedRet.creditAllocations).toHaveLength(1);
    expect(mixedRet.creditAllocations[0].allocatedPaisa).toBe('200000');

    // Reverse 1,500 PKR of the return-credit allocation -> S1 due becomes 1,500, return credit available becomes 1,500 (net balance still 0!)
    const retAllocId = mixedRet.creditAllocations[0].id;
    await reverseCustomerReturnCreditAllocation(
      prisma,
      {
        originalAllocationId: retAllocId,
        amountPkr: '1500',
        reason: 'Reassign credit to another invoice',
      },
      ACTOR,
    );

    const c1AfterRev = await getCustomer(prisma, { id: c1.id });
    expect(c1AfterRev.totalInvoiceDuePaisa).toBe('150000');
    expect(c1AfterRev.returnCreditAvailablePaisa).toBe('150000');
    expect(c1AfterRev.netBalancePaisa).toBe('0');

    // Create S2 = 10,000 PKR unpaid for c1, then allocate the 1,500 PKR return credit to S2!
    const s2 = (
      await createSale(
        prisma,
        {
          customerId: c1.id,
          isCreditSale: true,
          amountReceivedPkr: '0',
          items: [{ variantId: v2.id, quantity: 1 }],
        },
        ACTOR,
      )
    ).sale;

    // Cross-customer return-credit allocation blocked
    await expect(
      allocateCustomerReturnCredit(
        prisma,
        { salesReturnId: mixedRet.id, targetSaleId: sC2.id, amountPkr: '500' },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN_OWNERSHIP' });

    await allocateCustomerReturnCredit(
      prisma,
      { salesReturnId: mixedRet.id, targetSaleId: s2.id, amountPkr: '1500' },
      ACTOR,
    );

    // Deposit 4,000 PKR advance for c1, apply 3,000 to S2, then reverse 1,000 of that advance application
    const advPay = (
      await receiveCustomerPayment(
        prisma,
        {
          customerId: c1.id,
          type: 'ADVANCE_DEPOSIT',
          amountPkr: '4000',
          allocationMode: 'UNALLOCATED_ADVANCE',
        },
        ACTOR,
      )
    ).payment;

    const appRes = await applyCustomerAdvance(
      prisma,
      {
        clientRequestId: 'adv-app-1',
        customerId: c1.id,
        sourcePaymentId: advPay.id,
        targetSaleId: s2.id,
        amountPkr: '3000',
      },
      ACTOR,
    );
    expect(appRes.applications[0].appliedPaisa).toBe('300000');

    await reverseCustomerAdvanceApplication(
      prisma,
      {
        originalApplicationId: appRes.applications[0].id,
        amountPkr: '1000',
        reason: 'Partial advance app reversal',
      },
      ACTOR,
    );

    const recon = await verifyCustomerReconciliation(prisma, { id: c1.id });
    expect(recon.isReconciled).toBe(true);
    // S1 due = 1,500; S2 due = 10,000 - 1,500 - (3,000 - 1,000) = 6,500 -> TotalInvoiceDue = 8,000
    // PaymentAdvanceAvailable = 4,000 - 2,000 = 2,000 -> Net = 6,000
    expect(recon.totalInvoiceDuePaisa).toBe('800000');
    expect(recon.paymentAdvanceAvailablePaisa).toBe('200000');
    expect(recon.customerTotalOutstandingPaisa).toBe('600000');
    expect(recon.ledgerRunningBalancePaisa).toBe('600000');
  });

  it('enforces idempotency, concurrency safety, atomic rollback on failure, receipts/statements, and authenticated IPC', async () => {
    const { prisma, v1 } = await setupEnv();
    const cust = await createCustomer(prisma, { name: 'Zainab Tariq' }, ACTOR);

    const sale = (
      await createSale(
        prisma,
        {
          customerId: cust.id,
          isCreditSale: true,
          amountReceivedPkr: '0',
          items: [{ variantId: v1.id, quantity: 1 }],
        },
        ACTOR,
      )
    ).sale;

    // 1. Concurrent manual payment allocations competing for the same 5,000 PKR invoice (each tries 4,000 PKR)
    const [pA, pB] = await Promise.allSettled([
      receiveCustomerPayment(
        prisma,
        {
          clientRequestId: 'conc-pay-a',
          customerId: cust.id,
          amountPkr: '4000',
          allocationMode: 'MANUAL',
          allocations: [{ saleId: sale.id, amountPkr: '4000' }],
        },
        ACTOR,
      ),
      receiveCustomerPayment(
        prisma,
        {
          clientRequestId: 'conc-pay-b',
          customerId: cust.id,
          amountPkr: '4000',
          allocationMode: 'MANUAL',
          allocations: [{ saleId: sale.id, amountPkr: '4000' }],
        },
        ACTOR,
      ),
    ]);
    const fulfilled = [pA, pB].filter((r) => r.status === 'fulfilled');
    const rejected = [pA, pB].filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0].reason as { code?: string }).code).toBe('ALLOCATION_EXCEEDS_DUE');

    const winningPay = (
      fulfilled[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof receiveCustomerPayment>>>
    ).value.payment;

    // 2. Idempotent replay vs payload mismatch
    const replay = await receiveCustomerPayment(
      prisma,
      {
        clientRequestId: winningPay.clientRequestId!,
        customerId: cust.id,
        amountPkr: '4000',
        allocationMode: 'MANUAL',
        allocations: [{ saleId: sale.id, amountPkr: '4000' }],
      },
      ACTOR,
    );
    expect(replay.idempotentReplay).toBe(true);

    await expect(
      receiveCustomerPayment(
        prisma,
        {
          clientRequestId: winningPay.clientRequestId!,
          customerId: cust.id,
          amountPkr: '500',
          allocationMode: 'MANUAL',
          allocations: [{ saleId: sale.id, amountPkr: '500' }],
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSE' });

    // 3. Failure rollback test: inject failure in auditLog.create after CustomerPayment + LedgerEntry writes
    const payCountBefore = await prisma.customerPayment.count();
    const ledgerCountBefore = await prisma.customerLedgerEntry.count();
    const auditCountBefore = await prisma.auditLog.count();

    const failingPrisma = new Proxy(prisma, {
      get(target, prop, receiver) {
        if (prop === '$transaction') {
          return async (cb: (tx: unknown) => Promise<unknown>) =>
            target.$transaction(async (tx) => {
              const wrappedTx = new Proxy(tx, {
                get(txTarget, txProp, txReceiver) {
                  if (txProp === 'auditLog') {
                    return {
                      create: async () => {
                        throw new Error('Injected audit failure');
                      },
                    };
                  }
                  return Reflect.get(txTarget, txProp, txReceiver);
                },
              });
              return cb(wrappedTx);
            });
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    await expect(
      receiveCustomerPayment(
        failingPrisma,
        {
          customerId: cust.id,
          amountPkr: '500',
          allocationMode: 'AUTO_FIFO',
        },
        ACTOR,
      ),
    ).rejects.toThrow('Injected audit failure');

    expect(await prisma.customerPayment.count()).toBe(payCountBefore);
    expect(await prisma.customerLedgerEntry.count()).toBe(ledgerCountBefore);
    expect(await prisma.auditLog.count()).toBe(auditCountBefore);

    // 4. Ledger statement, receivables summary & printing
    const ledger = await listCustomerLedger(prisma, { customerId: cust.id });
    expect(ledger.closingBalancePaisa).toBe('100000');
    const summary = await getReceivablesSummary(prisma);
    expect(summary.totalReceivablePaisa).toBe('100000');

    const mockPrintDeps = {
      getPrintersAsync: async () => [{ name: 'Thermal-80' }],
      createWindow: () => ({
        loadURL: async () => undefined,
        isDestroyed: () => false,
        close: () => undefined,
        webContents: {
          print: (_opts: unknown, cb: (ok: boolean) => void) => cb(true),
        },
      }),
    };
    const pReceipt = await printCustomerPaymentReceipt(
      prisma,
      { paymentId: winningPay.id },
      mockPrintDeps,
    );
    expect(pReceipt.status).toBe('PRINTED');

    const stmtPrint = await printCustomerStatement(
      prisma,
      { customerId: cust.id },
      mockPrintDeps,
    );
    expect(stmtPrint.status).toBe('PRINTED');

    expect((await listCustomerPayments(prisma, { customerId: cust.id })).items).toHaveLength(1);

    // 5. Authenticated IPC verification
    const handlers = new Map<string, (ev: unknown, payload: unknown) => Promise<unknown>>();
    let authed = false;
    const { register } = createIpcRegistrar({
      ipcMain: {
        handle: (ch: string, fn: (ev: unknown, payload: unknown) => Promise<unknown>) => {
          handlers.set(ch, fn);
        },
      },
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
      isPackaged: false,
      devServerUrl: 'http://localhost:5173',
      prodEntryUrl: 'file:///index.html',
      sessionStore: {
        getSession: () => (authed ? { accountId: ACTOR.actorId, email: ACTOR.actorName } : null),
        isAuthorizedEvent: () => authed,
      },
    });
    registerCustomersIpc({
      registerIpc: register,
      sessionStore: {
        getSession: () => (authed ? { accountId: ACTOR.actorId, email: ACTOR.actorName } : null),
        isAuthorizedEvent: () => authed,
      },
    });

    const ev = { senderFrame: { url: 'http://localhost:5173/' } };
    const unauth = (await handlers.get('poshak:customers:summary')!(ev, undefined)) as {
      ok: boolean;
      error?: { code: string };
    };
    expect(unauth.ok).toBe(false);
    expect(unauth.error?.code).toBe('UNAUTHORIZED');

    authed = true;
    const authSummary = (await handlers.get('poshak:customers:summary')!(ev, undefined)) as {
      ok: boolean;
      data?: { totalReceivablePaisa: string };
    };
    expect(authSummary.ok).toBe(true);
    expect(authSummary.data?.totalReceivablePaisa).toBe('100000');
  });

  it('rolls back all financial writes on failure across credit sales, reversals, advances, refunds, and mixed/return-credit operations', async () => {
    const { prisma, v1, v2 } = await setupEnv();
    const cust = await createCustomer(prisma, { name: 'Rollback Verify' }, ACTOR);

    // Seed baseline: credit sale S1 (5,000), payment P1 (5,000: 3,000 alloc + 2,000 advance),
    // credit sale S2 (10,000), advance app A1 (1,000 on S2), mixed return R1 (on S2 -> credit 7,000 + cash 3,000)
    const s1 = (
      await createSale(
        prisma,
        {
          customerId: cust.id,
          isCreditSale: true,
          amountReceivedPkr: '0',
          items: [{ variantId: v1.id, quantity: 1 }],
        },
        ACTOR,
      )
    ).sale;

    const p1 = (
      await receiveCustomerPayment(
        prisma,
        {
          customerId: cust.id,
          amountPkr: '5000',
          allocationMode: 'MANUAL',
          allocations: [{ saleId: s1.id, amountPkr: '3000' }],
          allowAdvance: true,
        },
        ACTOR,
      )
    ).payment;

    const s2 = (
      await createSale(
        prisma,
        {
          customerId: cust.id,
          isCreditSale: true,
          amountReceivedPkr: '0',
          items: [{ variantId: v2.id, quantity: 1 }],
        },
        ACTOR,
      )
    ).sale;

    const app1 = (
      await applyCustomerAdvance(
        prisma,
        {
          customerId: cust.id,
          sourcePaymentId: p1.id,
          targetSaleId: s2.id,
          amountPkr: '1000',
        },
        ACTOR,
      )
    ).applications[0];

    const ret1 = (
      await createSalesReturn(
        prisma,
        {
          originalSaleId: s2.id,
          type: 'RETURN',
          reason: 'Baseline return for allocation',
          refundSettlementMode: 'CUSTOMER_CREDIT',
          creditAllocationMode: 'UNALLOCATED',
          returnItems: [{ originalSaleItemId: s2.items[0].id, quantity: 1, condition: 'SALEABLE' }],
        },
        ACTOR,
      )
    ).salesReturn;

    // Allocate 2,000 of return credit to s1 so we can also test return-credit allocation reversal rollback
    const retAlloc = await allocateCustomerReturnCredit(
      prisma,
      { salesReturnId: ret1.id, targetSaleId: s1.id, amountPkr: '2000' },
      ACTOR,
    );

    const snapshotCounts = async () => ({
      sales: await prisma.sale.count(),
      salePayments: await prisma.salePayment.count(),
      returns: await prisma.salesReturn.count(),
      settlements: await prisma.salesReturnSettlement.count(),
      retCreditAllocs: await prisma.customerReturnCreditAllocation.count(),
      retCreditRevs: await prisma.customerReturnCreditAllocationReversal.count(),
      payments: await prisma.customerPayment.count(),
      payRevs: await prisma.customerPaymentReversal.count(),
      allocRevs: await prisma.customerPaymentAllocationReversal.count(),
      advApps: await prisma.customerAdvanceApplication.count(),
      advAppRevs: await prisma.customerAdvanceApplicationReversal.count(),
      advRefunds: await prisma.customerAdvanceRefund.count(),
      ledger: await prisma.customerLedgerEntry.count(),
      audits: await prisma.auditLog.count(),
    });

    const before = await snapshotCounts();

    const makeFailingPrisma = () =>
      new Proxy(prisma, {
        get(target, prop, receiver) {
          if (prop === '$transaction') {
            return async (cb: (tx: unknown) => Promise<unknown>) =>
              target.$transaction(async (tx) => {
                const wrappedTx = new Proxy(tx, {
                  get(txTarget, txProp, txReceiver) {
                    if (txProp === 'auditLog') {
                      return {
                        create: async () => {
                          throw new Error('Injected rollback failure');
                        },
                      };
                    }
                    return Reflect.get(txTarget, txProp, txReceiver);
                  },
                });
                return cb(wrappedTx);
              });
          }
          return Reflect.get(target, prop, receiver);
        },
      });

    const failingPrisma = makeFailingPrisma();

    // 1. Credit sale rollback
    await expect(
      createSale(
        failingPrisma,
        {
          customerId: cust.id,
          isCreditSale: true,
          amountReceivedPkr: '1000',
          items: [{ variantId: v1.id, quantity: 1 }],
        },
        ACTOR,
      ),
    ).rejects.toThrow('Injected rollback failure');

    // 2. Payment reversal rollback
    await expect(
      reverseCustomerPayment(
        failingPrisma,
        {
          originalPaymentId: p1.id,
          reason: 'Rollback test',
          unallocatedReversePkr: '500',
        },
        ACTOR,
      ),
    ).rejects.toThrow('Injected rollback failure');

    // 3. Advance application rollback
    await expect(
      applyCustomerAdvance(
        failingPrisma,
        {
          customerId: cust.id,
          sourcePaymentId: p1.id,
          targetSaleId: s2.id,
          amountPkr: '500',
        },
        ACTOR,
      ),
    ).rejects.toThrow('Injected rollback failure');

    // 4. Advance application reversal rollback
    await expect(
      reverseCustomerAdvanceApplication(
        failingPrisma,
        {
          originalApplicationId: app1.id,
          amountPkr: '500',
          reason: 'Rollback test',
        },
        ACTOR,
      ),
    ).rejects.toThrow('Injected rollback failure');

    // 5. Advance refund rollback
    await expect(
      refundCustomerAdvance(
        failingPrisma,
        {
          customerId: cust.id,
          sourceType: 'PAYMENT',
          sourcePaymentId: p1.id,
          amountPkr: '500',
          reason: 'Rollback test',
        },
        ACTOR,
      ),
    ).rejects.toThrow('Injected rollback failure');

    // 6. Return-credit allocation rollback
    await expect(
      allocateCustomerReturnCredit(
        failingPrisma,
        { salesReturnId: ret1.id, targetSaleId: s2.id, amountPkr: '500' },
        ACTOR,
      ),
    ).rejects.toThrow('Injected rollback failure');

    // 7. Return-credit allocation reversal rollback
    await expect(
      reverseCustomerReturnCreditAllocation(
        failingPrisma,
        { originalAllocationId: retAlloc.id, amountPkr: '500', reason: 'Rollback test' },
        ACTOR,
      ),
    ).rejects.toThrow('Injected rollback failure');

    // 8. Mixed return settlement rollback (on s1 which has 1x v1 sold for 5,000)
    await expect(
      createSalesReturn(
        failingPrisma,
        {
          originalSaleId: s1.id,
          type: 'RETURN',
          reason: 'Mixed rollback test',
          refundSettlementMode: 'MIXED',
          customerCreditPkr: '1000',
          returnItems: [{ originalSaleItemId: s1.items[0].id, quantity: 1, condition: 'SALEABLE' }],
        },
        ACTOR,
      ),
    ).rejects.toThrow('Injected rollback failure');

    expect(await snapshotCounts()).toEqual(before);
    expect((await verifyCustomerReconciliation(prisma, { id: cust.id })).isReconciled).toBe(true);
  });
});
