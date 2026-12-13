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
const {
  createSupplier,
  listSuppliers,
  getSupplier,
  archiveSupplier,
  restoreSupplier,
} = require('../../electron/services/suppliers.service.cjs');
const {
  createPurchaseDraft,
  confirmPurchaseInvoice,
  voidPurchaseInvoice,
} = require('../../electron/services/purchases.service.cjs');
const {
  appendSupplierLedgerEntryInTx,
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
} = require('../../electron/services/supplier-payables.service.cjs');
const {
  getPurchaseReturnContext,
  createPurchaseReturn,
  listPurchaseReturns,
  getPurchaseReturn,
} = require('../../electron/services/purchase-returns.service.cjs');
const {
  buildSupplierPaymentReceiptHtml,
  buildSupplierStatementHtml,
} = require('../../electron/services/receipt.service.cjs');
const { createIpcRegistrar } = require('../../electron/utils/ipc.cjs');
const { registerSuppliersIpc } = require('../../electron/ipc/suppliers.ipc.cjs');
const { createSessionStore } = require('../../electron/services/session.service.cjs');

const PROJECT_MIGRATIONS_DIR = path.resolve('prisma/migrations');
const ACTOR = { actorId: 'owner_1', actorName: 'owner@poshak.pk' };

async function setupEnv(tempDirs: string[]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-4b-stage2-'));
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
    appVersion: '0.6.0-4b-stage2',
  });
  await seedDefaultSettings(conn.prisma);

  const cats = await listCategories(conn.prisma);
  const design = await createDesign(conn.prisma, imagesDir, {
    designCode: 'SUP-4B-01',
    name: 'Embroidered Suit',
    categoryId: cats[0].id,
  });
  const size = await createSize(conn.prisma, { name: 'Medium', code: 'M', sortOrder: 1 });
  const color1 = await createColor(conn.prisma, { name: 'Black', code: 'BLK' });
  const color2 = await createColor(conn.prisma, { name: 'Ivory', code: 'IVR' });
  const variant1 = await createVariant(conn.prisma, {
    designId: design.id,
    sizeId: size.id,
    colorId: color1.id,
    sellingPricePkr: '5500',
  });
  const variant2 = await createVariant(conn.prisma, {
    designId: design.id,
    sizeId: size.id,
    colorId: color2.id,
    sellingPricePkr: '6000',
  });

  return { conn, variant1, variant2 };
}

async function assertReconciled(prisma: unknown, supplierId: string) {
  const rec = await verifySupplierReconciliation(prisma, { supplierId });
  expect(rec.isReconciled).toBe(true);
  expect(rec.ledgerPayableBalancePaisa).toBe(rec.computedNetPayablePaisa);
  expect(rec.ledgerPayableBalancePaisa).toBe(rec.lastRunningPayablePaisa);
  return rec;
}

describe('Phase 4B Stage 2 — Supplier Accounts, Payables, Advances, Purchase Returns & Ledger', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await closeDatabase();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('creates sequential unique SUP codes even under concurrent creation, supports archive/restore, and blocks operations on archived suppliers', async () => {
    const { conn, variant1 } = await setupEnv(tempDirs);

    const createdConcurrent = await Promise.all([
      createSupplier(conn.prisma, { name: 'Concurrent Mill 1', phone: '03001000001' }, ACTOR),
      createSupplier(conn.prisma, { name: 'Concurrent Mill 2', phone: '03001000002' }, ACTOR),
      createSupplier(conn.prisma, { name: 'Concurrent Mill 3', phone: '03001000003' }, ACTOR),
      createSupplier(conn.prisma, { name: 'Concurrent Mill 4', phone: '03001000004' }, ACTOR),
    ]);

    const codes = createdConcurrent.map((s) => s.supplierCode).sort();
    expect(codes).toEqual(['SUP-000001', 'SUP-000002', 'SUP-000003', 'SUP-000004']);

    // Search by supplierCode
    const searchRes = await listSuppliers(conn.prisma, { search: 'SUP-000002' });
    expect(searchRes.items).toHaveLength(1);
    expect(searchRes.items[0].supplierCode).toBe('SUP-000002');

    // Create invoice, then archive supplier
    const sup = createdConcurrent[0];
    const draft = await createPurchaseDraft(
      conn.prisma,
      {
        supplierId: sup.id,
        items: [{ variantId: variant1.id, quantity: 5, unitCostPkr: '2000', discountPkr: '0' }],
      },
      ACTOR,
    );
    const inv = await confirmPurchaseInvoice(conn.prisma, { id: draft.id }, ACTOR);
    await assertReconciled(conn.prisma, sup.id);

    const archived = await archiveSupplier(conn.prisma, { id: sup.id }, ACTOR);
    expect(archived.isActive).toBe(false);

    // Archived supplier restrictions
    await expect(
      recordSupplierPayment(
        conn.prisma,
        { supplierId: sup.id, amountPkr: '5000', method: 'CASH' },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'SUPPLIER_ARCHIVED' });

    await expect(
      createPurchaseReturn(
        conn.prisma,
        {
          originalPurchaseInvoiceId: inv.id,
          reason: 'Defective',
          items: [{ originalPurchaseItemId: inv.items[0].id, quantity: 1 }],
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'SUPPLIER_ARCHIVED' });

    // History & ledger still accessible while archived
    const archivedLedger = await listSupplierLedger(conn.prisma, { supplierId: sup.id });
    expect(archivedLedger.items).toHaveLength(1);

    // Restore supplier
    const restored = await restoreSupplier(conn.prisma, { id: sup.id }, ACTOR);
    expect(restored.isActive).toBe(true);
  });

  it('handles multi-invoice payment allocation, partial & full payment reversals, advance deposits/applications/reversals (0 ledger entries), and advance refunds with strict reconciliation at every step', async () => {
    const { conn, variant1 } = await setupEnv(tempDirs);

    const supA = await createSupplier(conn.prisma, { name: 'Gul Ahmed Wholesale', phone: '03005551111' }, ACTOR);
    const supB = await createSupplier(conn.prisma, { name: 'Khaadi Wholesale', phone: '03005552222' }, ACTOR);

    // Confirm two invoices for supA: 20,000 PKR and 15,000 PKR (total 35,000 PKR)
    const inv1Draft = await createPurchaseDraft(
      conn.prisma,
      {
        supplierId: supA.id,
        items: [{ variantId: variant1.id, quantity: 10, unitCostPkr: '2000', discountPkr: '0' }],
      },
      ACTOR,
    );
    const inv1 = await confirmPurchaseInvoice(conn.prisma, { id: inv1Draft.id }, ACTOR);
    let rec = await assertReconciled(conn.prisma, supA.id);
    expect(rec.ledgerPayableBalancePaisa).toBe('2000000');

    const inv2Draft = await createPurchaseDraft(
      conn.prisma,
      {
        supplierId: supA.id,
        items: [{ variantId: variant1.id, quantity: 5, unitCostPkr: '3000', discountPkr: '0' }],
      },
      ACTOR,
    );
    const inv2 = await confirmPurchaseInvoice(conn.prisma, { id: inv2Draft.id }, ACTOR);
    rec = await assertReconciled(conn.prisma, supA.id);
    expect(rec.ledgerPayableBalancePaisa).toBe('3500000');

    // Invoice for supB to test cross-supplier rejection
    const invBDraft = await createPurchaseDraft(
      conn.prisma,
      {
        supplierId: supB.id,
        items: [{ variantId: variant1.id, quantity: 2, unitCostPkr: '2000', discountPkr: '0' }],
      },
      ACTOR,
    );
    const invB = await confirmPurchaseInvoice(conn.prisma, { id: invBDraft.id }, ACTOR);

    // Cross-supplier manual allocation rejected
    await expect(
      recordSupplierPayment(
        conn.prisma,
        {
          supplierId: supA.id,
          amountPkr: '2000',
          allocationMode: 'MANUAL',
          allocations: [{ purchaseInvoiceId: invB.id, amountPkr: '2000' }],
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INVOICE_ALLOCATION' });

    // Record 25,000 PKR payment (AUTO_FIFO: 20,000 to inv1, 5,000 to inv2) + idempotent replay
    const pay1Res = await recordSupplierPayment(
      conn.prisma,
      {
        clientRequestId: 'spay-req-1',
        supplierId: supA.id,
        amountPkr: '25000',
        method: 'BANK_TRANSFER',
        referenceNo: 'TXN-9001',
        allocationMode: 'AUTO_FIFO',
      },
      ACTOR,
    );
    expect(pay1Res.idempotentReplay).toBe(false);
    expect(pay1Res.payment.allocations).toHaveLength(2);
    expect(pay1Res.payment.unallocatedPaisa).toBe('0');

    const pay1Replay = await recordSupplierPayment(
      conn.prisma,
      {
        clientRequestId: 'spay-req-1',
        supplierId: supA.id,
        amountPkr: '25000',
        method: 'BANK_TRANSFER',
        referenceNo: 'TXN-9001',
        allocationMode: 'AUTO_FIFO',
      },
      ACTOR,
    );
    expect(pay1Replay.idempotentReplay).toBe(true);
    expect(pay1Replay.payment.id).toBe(pay1Res.payment.id);

    // Same idempotency key with different amount must fail
    await expect(
      recordSupplierPayment(
        conn.prisma,
        {
          clientRequestId: 'spay-req-1',
          supplierId: supA.id,
          amountPkr: '26000',
          method: 'BANK_TRANSFER',
          allocationMode: 'AUTO_FIFO',
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSE' });

    rec = await assertReconciled(conn.prisma, supA.id);
    expect(rec.ledgerPayableBalancePaisa).toBe('1000000'); // 35,000 - 25,000 = 10,000 PKR

    // Partial payment reversal: reverse 3,000 PKR from inv2 allocation
    const inv2Alloc = pay1Res.payment.allocations.find((a: { purchaseInvoiceId: string }) => a.purchaseInvoiceId === inv2.id);
    const rev1 = await reverseSupplierPayment(
      conn.prisma,
      {
        clientRequestId: 'srev-req-1',
        paymentId: pay1Res.payment.id,
        reason: 'Bank transfer partial bounce',
        allocationReversals: [{ allocationId: inv2Alloc.id, amountPkr: '3000' }],
      },
      ACTOR,
    );
    expect(rev1.reversal.reversalAmountPaisa).toBe('300000');
    rec = await assertReconciled(conn.prisma, supA.id);
    expect(rec.ledgerPayableBalancePaisa).toBe('1300000'); // 10,000 + 3,000 = 13,000 PKR

    // Advance deposit: 20,000 PKR
    const advPay = await recordSupplierPayment(
      conn.prisma,
      {
        supplierId: supA.id,
        type: 'ADVANCE',
        method: 'CASH',
        amountPkr: '20000',
      },
      ACTOR,
    );
    expect(advPay.payment.unallocatedPaisa).toBe('2000000');
    rec = await assertReconciled(conn.prisma, supA.id);
    expect(rec.ledgerPayableBalancePaisa).toBe('-700000'); // 13,000 due - 20,000 adv = -7,000 PKR
    const ledgerCountBeforeAdvApp = rec.ledgerEntryCount;

    // Apply 8,000 PKR of advance to inv2 (remaining due was 13,000 -> becomes 5,000)
    // CRITICAL: Advance application must create ZERO ledger entries!
    const advApp = await applySupplierAdvance(
      conn.prisma,
      {
        clientRequestId: 'adv-app-1',
        supplierId: supA.id,
        sourcePaymentId: advPay.payment.id,
        targetPurchaseInvoiceId: inv2.id,
        amountPkr: '8000',
      },
      ACTOR,
    );
    expect(advApp.application.appliedPaisa).toBe('800000');
    rec = await assertReconciled(conn.prisma, supA.id);
    expect(rec.ledgerEntryCount).toBe(ledgerCountBeforeAdvApp); // ZERO new ledger entries!
    expect(rec.totalInvoiceDuePaisa).toBe('500000');
    expect(rec.totalAvailableAdvancePaisa).toBe('1200000');
    expect(rec.ledgerPayableBalancePaisa).toBe('-700000'); // Unchanged!

    // Attempt to reverse full 20,000 PKR of advance payment must fail (8,000 is already applied!)
    await expect(
      reverseSupplierPayment(
        conn.prisma,
        {
          paymentId: advPay.payment.id,
          reason: 'Try over-reversing after advance application',
          unallocatedReversePkr: '15000',
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'OVER_REVERSAL' });

    // Reverse 3,000 PKR of advance application -> ZERO new ledger entries!
    await reverseSupplierAdvanceApplication(
      conn.prisma,
      {
        applicationId: advApp.application.id,
        amountPkr: '3000',
        reason: 'Partial advance unapply',
      },
      ACTOR,
    );
    rec = await assertReconciled(conn.prisma, supA.id);
    expect(rec.ledgerEntryCount).toBe(ledgerCountBeforeAdvApp); // Still ZERO new ledger entries!
    expect(rec.totalInvoiceDuePaisa).toBe('800000');
    expect(rec.totalAvailableAdvancePaisa).toBe('1500000');

    // Refund 5,000 PKR of unused advance -> posts CREDIT to ledger!
    await refundSupplierAdvance(
      conn.prisma,
      {
        clientRequestId: 'adv-ref-1',
        supplierId: supA.id,
        sourceType: 'PAYMENT',
        sourcePaymentId: advPay.payment.id,
        amountPkr: '5000',
        method: 'CASH',
        reason: 'Supplier returned unused cash advance',
      },
      ACTOR,
    );
    rec = await assertReconciled(conn.prisma, supA.id);
    expect(rec.ledgerEntryCount).toBe(ledgerCountBeforeAdvApp + 1);
    expect(rec.totalAvailableAdvancePaisa).toBe('1000000'); // 15,000 - 5,000 = 10,000 PKR
    expect(rec.ledgerPayableBalancePaisa).toBe('-200000'); // 8,000 due - 10,000 adv = -2,000 PKR

    // Attempt to reverse 11,000 PKR of unallocated advance after 5,000 refund must fail!
    await expect(
      reverseSupplierPayment(
        conn.prisma,
        {
          paymentId: advPay.payment.id,
          reason: 'Exceed available after refund',
          unallocatedReversePkr: '11000',
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'OVER_REVERSAL' });

    // Reversing exact remaining 10,000 PKR unallocated advance succeeds
    await reverseSupplierPayment(
      conn.prisma,
      {
        paymentId: advPay.payment.id,
        reason: 'Reverse remaining unallocated advance',
        unallocatedReversePkr: '10000',
      },
      ACTOR,
    );
    rec = await assertReconciled(conn.prisma, supA.id);
    expect(rec.totalAvailableAdvancePaisa).toBe('0');
    expect(rec.ledgerPayableBalancePaisa).toBe('800000');

    // Verify receipt & statement HTML builders (read-only)
    const payDetail = await getSupplierPayment(conn.prisma, { id: pay1Res.payment.id });
    const receiptHtml = buildSupplierPaymentReceiptHtml({
      payment: payDetail,
      settings: { 'shop.name': 'POSHAK' },
      paperWidthMm: 80,
      isReprint: false,
    });
    expect(receiptHtml).toContain(payDetail.paymentNo);
    const statement = await listSupplierLedger(conn.prisma, { supplierId: supA.id });
    const stmtHtml = buildSupplierStatementHtml({ statement, settings: { 'shop.name': 'POSHAK' } });
    expect(stmtHtml).toContain('Gul Ahmed Wholesale');

    const summary = await getPayablesSummary(conn.prisma);
    expect(summary.totalNetPayablePaisa).toBe('1200000'); // supA 8,000 + supB 4,000 = 12,000 PKR
    expect(summary.suppliersWithPayableCount).toBe(2);

    const paymentsPage = await listSupplierPayments(conn.prisma, { supplierId: supA.id });
    expect(paymentsPage.items).toHaveLength(2);
    const detail = await getSupplier(conn.prisma, { id: supA.id });
    expect(detail.unpaidInvoices).toHaveLength(1);
    expect(detail.unpaidInvoices[0].id).toBe(inv2.id);
    expect(inv1.id).toBeTruthy();
  });

  it('enforces purchase return batch ownership, mixed credit/cash refund accounting, return-credit allocation/reversal (0 ledger entries), return-credit refund, and concurrent overspend protection', async () => {
    const { conn, variant1 } = await setupEnv(tempDirs);
    const sup = await createSupplier(conn.prisma, { name: 'Nishat Mills', phone: '03007778888' }, ACTOR);

    // Two invoices with the SAME variant1 so we can test cross-invoice batch rejection!
    const inv1Draft = await createPurchaseDraft(
      conn.prisma,
      {
        supplierId: sup.id,
        items: [{ variantId: variant1.id, quantity: 10, unitCostPkr: '2000', discountPkr: '0' }],
      },
      ACTOR,
    );
    const inv1 = await confirmPurchaseInvoice(conn.prisma, { id: inv1Draft.id }, ACTOR);

    const inv2Draft = await createPurchaseDraft(
      conn.prisma,
      {
        supplierId: sup.id,
        items: [{ variantId: variant1.id, quantity: 6, unitCostPkr: '2500', discountPkr: '0' }],
      },
      ACTOR,
    );
    const inv2 = await confirmPurchaseInvoice(conn.prisma, { id: inv2Draft.id }, ACTOR);

    const ctx1 = await getPurchaseReturnContext(conn.prisma, { purchaseInvoiceId: inv1.id });
    const ctx2 = await getPurchaseReturnContext(conn.prisma, { purchaseInvoiceId: inv2.id });
    const inv1BatchId = ctx1.items[0].batches[0].stockBatchId;
    const inv2BatchId = ctx2.items[0].batches[0].stockBatchId;

    // Cross-invoice batch rejection (using inv2's batch on inv1's return — same variant!)
    await expect(
      createPurchaseReturn(
        conn.prisma,
        {
          originalPurchaseInvoiceId: inv1.id,
          reason: 'Wrong batch test',
          items: [
            {
              originalPurchaseItemId: inv1.items[0].id,
              quantity: 2,
              batchId: inv2BatchId,
            },
          ],
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_RETURN_BATCH' });

    // Quantity exceeding eligible stock rejected
    await expect(
      createPurchaseReturn(
        conn.prisma,
        {
          originalPurchaseInvoiceId: inv1.id,
          reason: 'Too many units',
          items: [{ originalPurchaseItemId: inv1.items[0].id, quantity: 11 }],
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'RETURN_QTY_EXCEEDED' });

    // Valid mixed return of 5 units from inv1 @ 2,000 PKR = 10,000 PKR total:
    // 7,000 PKR supplier credit (not auto-allocated yet) + 3,000 PKR immediate cash refund!
    const retRes = await createPurchaseReturn(
      conn.prisma,
      {
        clientRequestId: 'pret-mixed-1',
        originalPurchaseInvoiceId: inv1.id,
        reason: 'Damaged fabric lot',
        items: [{ originalPurchaseItemId: inv1.items[0].id, quantity: 5, batchId: inv1BatchId }],
        cashRefundPkr: '3000',
        cashRefundMethod: 'CASH',
        autoAllocateToOriginalInvoice: false,
      },
      ACTOR,
    );
    expect(retRes.idempotentReplay).toBe(false);
    expect(retRes.purchaseReturn.totalReturnValuePaisa).toBe('1000000');
    expect(retRes.purchaseReturn.supplierCreditPaisa).toBe('700000');
    expect(retRes.purchaseReturn.cashRefundPaisa).toBe('300000');
    expect(retRes.purchaseReturn.settlements).toHaveLength(2);

    // Stock batch reduced from 10 -> 5
    const batchAfter = await conn.prisma.stockBatch.findUniqueOrThrow({ where: { id: inv1BatchId } });
    expect(batchAfter.remainingQty).toBe(5);

    // Ledger only posted 7,000 PKR debit (supplier credit), NOT 10,000 PKR!
    // Total invoice due = 20,000 + 15,000 = 35,000; available return credit = 7,000; net payable = 28,000!
    let rec = await assertReconciled(conn.prisma, sup.id);
    expect(rec.totalInvoiceDuePaisa).toBe('3500000');
    expect(rec.totalAvailableReturnCreditPaisa).toBe('700000');
    expect(rec.ledgerPayableBalancePaisa).toBe('2800000');
    const ledgerCountBeforeAlloc = rec.ledgerEntryCount;

    // Allocate 4,000 PKR of return credit to inv2 -> ZERO new ledger entries!
    const rcAlloc = await allocateSupplierReturnCredit(
      conn.prisma,
      {
        clientRequestId: 'rc-alloc-1',
        supplierId: sup.id,
        purchaseReturnId: retRes.purchaseReturn.id,
        targetPurchaseInvoiceId: inv2.id,
        amountPkr: '4000',
      },
      ACTOR,
    );
    rec = await assertReconciled(conn.prisma, sup.id);
    expect(rec.ledgerEntryCount).toBe(ledgerCountBeforeAlloc);
    expect(rec.totalInvoiceDuePaisa).toBe('3100000');
    expect(rec.totalAvailableReturnCreditPaisa).toBe('300000');

    // Reverse 1,000 PKR of return-credit allocation -> ZERO new ledger entries!
    await reverseSupplierReturnCreditAllocation(
      conn.prisma,
      {
        allocationId: rcAlloc.allocation.id,
        amountPkr: '1000',
        reason: 'Adjust credit allocation',
      },
      ACTOR,
    );
    rec = await assertReconciled(conn.prisma, sup.id);
    expect(rec.ledgerEntryCount).toBe(ledgerCountBeforeAlloc);
    expect(rec.totalAvailableReturnCreditPaisa).toBe('400000');

    // Concurrent race on remaining 4,000 PKR return credit: two simultaneous 3,000 PKR refunds!
    // Exactly one must succeed and the other must fail with INSUFFICIENT_RETURN_CREDIT.
    const raceResults = await Promise.allSettled([
      refundSupplierAdvance(
        conn.prisma,
        {
          supplierId: sup.id,
          sourceType: 'RETURN_CREDIT',
          sourceReturnId: retRes.purchaseReturn.id,
          amountPkr: '3000',
          method: 'CASH',
          reason: 'Concurrent refund A',
        },
        ACTOR,
      ),
      refundSupplierAdvance(
        conn.prisma,
        {
          supplierId: sup.id,
          sourceType: 'RETURN_CREDIT',
          sourceReturnId: retRes.purchaseReturn.id,
          amountPkr: '3000',
          method: 'CASH',
          reason: 'Concurrent refund B',
        },
        ACTOR,
      ),
    ]);

    const fulfilled = raceResults.filter((r) => r.status === 'fulfilled');
    const rejected = raceResults.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      code: 'INSUFFICIENT_RETURN_CREDIT',
    });

    // Remaining return credit = 1,000 PKR; ledger posted 3,000 PKR credit (28,000 + 3,000 = 31,000 PKR)
    rec = await assertReconciled(conn.prisma, sup.id);
    expect(rec.totalAvailableReturnCreditPaisa).toBe('100000');
    expect(rec.ledgerPayableBalancePaisa).toBe('3100000');

    // List & get purchase returns
    const listRet = await listPurchaseReturns(conn.prisma, { supplierId: sup.id });
    expect(listRet.items).toHaveLength(1);
    const getRet = await getPurchaseReturn(conn.prisma, { id: retRes.purchaseReturn.id });
    expect(getRet.availableCreditPaisa).toBe('100000');
  });

  it('blocks purchase invoice void when active payment or return exists, allows void after reversal, prevents duplicate ledger entries, and rolls back completely on injected failure', async () => {
    const { conn, variant1 } = await setupEnv(tempDirs);
    const sup = await createSupplier(conn.prisma, { name: 'Void & Rollback Mill' }, ACTOR);

    const draft = await createPurchaseDraft(
      conn.prisma,
      {
        supplierId: sup.id,
        items: [{ variantId: variant1.id, quantity: 4, unitCostPkr: '1500', discountPkr: '0' }],
      },
      ACTOR,
    );
    const inv = await confirmPurchaseInvoice(conn.prisma, { id: draft.id }, ACTOR);

    // Duplicate ledger posting prevention for the same event
    await expect(
      conn.prisma.$transaction((tx: unknown) =>
        appendSupplierLedgerEntryInTx(tx, {
          supplierId: sup.id,
          entryType: 'PURCHASE_INVOICE',
          referenceType: 'PurchaseInvoice',
          referenceId: inv.id,
          debitPaisa: 0n,
          creditPaisa: 600000n,
          description: 'Duplicate test',
          actor: ACTOR,
        }),
      ),
    ).rejects.toMatchObject({ code: 'DUPLICATE_LEDGER_ENTRY' });

    // Record payment against inv -> voiding inv MUST be blocked
    const pay = await recordSupplierPayment(
      conn.prisma,
      {
        supplierId: sup.id,
        amountPkr: '2000',
        allocationMode: 'MANUAL',
        allocations: [{ purchaseInvoiceId: inv.id, amountPkr: '2000' }],
      },
      ACTOR,
    );

    await expect(
      voidPurchaseInvoice(conn.prisma, { id: inv.id, reason: 'Try void while paid' }, ACTOR),
    ).rejects.toMatchObject({ code: 'CANNOT_VOID_SETTLED_PURCHASE' });

    // Reverse payment completely -> now voiding inv MUST succeed and post PURCHASE_VOID debit!
    await reverseSupplierPayment(
      conn.prisma,
      { paymentId: pay.payment.id, reason: 'Clear before void', fullReversal: true },
      ACTOR,
    );
    const voided = await voidPurchaseInvoice(
      conn.prisma,
      { id: inv.id, reason: 'Invoice cancelled by supplier' },
      ACTOR,
    );
    expect(voided.status).toBe('VOIDED');

    const rec = await assertReconciled(conn.prisma, sup.id);
    expect(rec.ledgerPayableBalancePaisa).toBe('0');
    expect(rec.totalInvoiceDuePaisa).toBe('0');

    // Rollback verification on injected failure during payment creation
    const inv2Draft = await createPurchaseDraft(
      conn.prisma,
      {
        supplierId: sup.id,
        items: [{ variantId: variant1.id, quantity: 3, unitCostPkr: '1000', discountPkr: '0' }],
      },
      ACTOR,
    );
    const inv2 = await confirmPurchaseInvoice(conn.prisma, { id: inv2Draft.id }, ACTOR);
    const paymentsBefore = await conn.prisma.supplierPayment.count();
    const ledgerBefore = await conn.prisma.supplierLedgerEntry.count();
    const auditBefore = await conn.prisma.auditLog.count();

    await expect(
      recordSupplierPayment(
        conn.prisma,
        { supplierId: sup.id, amountPkr: '1000', method: 'CASH' },
        ACTOR,
        {
          _testHookAfterWrite: async () => {
            throw new Error('INJECTED_PAYMENT_FAILURE');
          },
        },
      ),
    ).rejects.toThrow('INJECTED_PAYMENT_FAILURE');

    expect(await conn.prisma.supplierPayment.count()).toBe(paymentsBefore);
    expect(await conn.prisma.supplierLedgerEntry.count()).toBe(ledgerBefore);
    expect(await conn.prisma.auditLog.count()).toBe(auditBefore);

    // Rollback verification on injected failure during purchase return (stock batch untouched!)
    const batchBefore = await conn.prisma.stockBatch.findFirstOrThrow({
      where: { sourceRef: inv2.invoiceNo },
    });
    await expect(
      createPurchaseReturn(
        conn.prisma,
        {
          originalPurchaseInvoiceId: inv2.id,
          reason: 'Rollback return test',
          items: [{ originalPurchaseItemId: inv2.items[0].id, quantity: 2 }],
        },
        ACTOR,
        {
          _testHookAfterWrite: async () => {
            throw new Error('INJECTED_RETURN_FAILURE');
          },
        },
      ),
    ).rejects.toThrow('INJECTED_RETURN_FAILURE');

    const batchAfterRollback = await conn.prisma.stockBatch.findUniqueOrThrow({
      where: { id: batchBefore.id },
    });
    expect(batchAfterRollback.remainingQty).toBe(batchBefore.remainingQty);
    expect(await conn.prisma.purchaseReturn.count()).toBe(0);
    await assertReconciled(conn.prisma, sup.id);
  });

  it('enforces authentication and Zod validation on Phase 4B IPC channels', async () => {
    const { conn } = await setupEnv(tempDirs);
    const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>();
    const mockIpcMain = {
      handle: (channel: string, fn: (event: unknown, payload: unknown) => Promise<unknown>) => {
        handlers.set(channel, fn);
      },
    };
    const sessionStore = createSessionStore();
    const registrar = createIpcRegistrar({
      ipcMain: mockIpcMain,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      isPackaged: false,
      devServerUrl: 'http://127.0.0.1:5173',
      prodEntryUrl: 'file:///app/dist/index.html',
      sessionStore,
    });

    registerSuppliersIpc({ registerIpc: registrar.register, sessionStore });

    const validEvent = {
      sender: { id: 10 },
      senderFrame: { url: 'http://127.0.0.1:5173/', routingId: 1, parent: null },
    };

    // Unauthenticated call must fail with UNAUTHORIZED
    const unauthRes = (await handlers.get('poshak:suppliers:summary')!(validEvent, undefined)) as {
      ok: boolean;
      error?: { code: string };
    };
    expect(unauthRes.ok).toBe(false);
    expect(unauthRes.error?.code).toBe('UNAUTHORIZED');

    // Authenticate session
    sessionStore.startSession({
      accountId: ACTOR.actorId,
      email: ACTOR.actorName,
      event: validEvent,
    });

    // Authenticated summary call succeeds
    const authRes = (await handlers.get('poshak:suppliers:summary')!(validEvent, undefined)) as {
      ok: boolean;
      data?: { totalSuppliers: number };
    };
    expect(authRes.ok).toBe(true);
    expect(authRes.data?.totalSuppliers).toBe(0);

    // Invalid Zod input (unknown extra field) rejected
    const badRes = (await handlers.get('poshak:suppliers:record-payment')!(validEvent, {
      supplierId: 'sup_1',
      amountPkr: '1000',
      actorId: 'spoofed_actor', // must be rejected by .strict()
    })) as { ok: boolean; error?: { code: string } };
    expect(badRes.ok).toBe(false);
    expect(badRes.error?.code).toBe('VALIDATION_ERROR');
    expect(conn.prisma).toBeTruthy();
  });
});
