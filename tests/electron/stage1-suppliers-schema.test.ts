import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { createRequire } from 'module';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { initDatabase, closeDatabase } = require('../../electron/db/client.cjs');
const { createVerifiedBackup, verifyDatabaseFile } = require('../../electron/db/backup.cjs');
const { runMigrations } = require('../../electron/db/migrator.cjs');
const { seedDefaultSettings } = require('../../electron/db/seed.cjs');
const {
  listCategories,
  createSize,
  createColor,
} = require('../../electron/services/catalog.service.cjs');
const { createDesign } = require('../../electron/services/designs.service.cjs');
const { createVariant } = require('../../electron/services/variants.service.cjs');

const PROJECT_MIGRATIONS_DIR = path.resolve('prisma/migrations');
const PHASE_4B_MIGRATION = '20261209235500_add_supplier_accounts_and_payables';
const ACTOR = { actorId: 'owner_1', actorName: 'owner@poshak.pk' };

describe('Phase 4B Stage 1 — Supplier Accounts & Payables schema, migration, backfill, constraints & triggers', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await closeDatabase();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('upgrades from Phase 4A DB, backfills supplier codes & confirmed invoice ledger deterministically, and enforces all Phase 4B FKs, CHECKs & immutability triggers', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-4b-stage1-'));
    tempDirs.push(root);
    const dbFile = path.join(root, 'data', 'poshak.db');
    const backupsDir = path.join(root, 'backups');
    const imagesDir = path.join(root, 'images');
    const pre4bMigrationsDir = path.join(root, 'pre4b-migrations');
    fs.mkdirSync(imagesDir, { recursive: true });
    fs.mkdirSync(backupsDir, { recursive: true });
    fs.cpSync(PROJECT_MIGRATIONS_DIR, pre4bMigrationsDir, { recursive: true });
    fs.rmSync(path.join(pre4bMigrationsDir, PHASE_4B_MIGRATION), {
      recursive: true,
      force: true,
    });
    fs.rmSync(path.join(pre4bMigrationsDir, '20261210004000_add_cash_management'), {
      recursive: true,
      force: true,
    });
    fs.rmSync(path.join(pre4bMigrationsDir, '20261210010000_add_shop_expenses'), {
      recursive: true,
      force: true,
    });

    // 1. Initialize at Phase 4A and seed realistic suppliers + CONFIRMED, DRAFT, and VOIDED invoices
    let conn = await initDatabase({
      dbFile,
      migrationsDir: pre4bMigrationsDir,
      backupsDir,
      appVersion: '0.5.0-pre4b',
    });
    await seedDefaultSettings(conn.prisma);

    const cats = await listCategories(conn.prisma);
    const design = await createDesign(conn.prisma, imagesDir, {
      designCode: 'SUP-TEST-01',
      name: 'Lawn 3-Piece Suit',
      categoryId: cats[0].id,
    });
    const size = await createSize(conn.prisma, { name: 'Medium', code: 'M', sortOrder: 1 });
    const color = await createColor(conn.prisma, { name: 'Navy', code: 'NVY' });
    const variant1 = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: size.id,
      colorId: color.id,
      sellingPricePkr: '4500',
    });
    const color2 = await createColor(conn.prisma, { name: 'Maroon', code: 'MRN' });
    const variant2 = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: size.id,
      colorId: color2.id,
      sellingPricePkr: '5000',
    });

    const supAId = 'pre4b_sup_a';
    const supBId = 'pre4b_sup_b';
    conn.sqliteDb
      .prepare(
        `INSERT INTO "Supplier" ("id","name","phone","isActive","createdAt","updatedAt")
         VALUES (?, ?, ?, 1, ?, ?)`,
      )
      .run(supAId, 'Al-Karam Wholesale', '03001112222', '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z');
    conn.sqliteDb
      .prepare(
        `INSERT INTO "Supplier" ("id","name","phone","isActive","createdAt","updatedAt")
         VALUES (?, ?, ?, 1, ?, ?)`,
      )
      .run(supBId, 'Sapphire Mills', '03003334444', '2026-12-02T10:00:00.000Z', '2026-12-02T10:00:00.000Z');

    const seedPre4bPurchase = (opts: {
      id: string;
      invoiceNo: string | null;
      supplierId: string;
      finalStatus: 'CONFIRMED' | 'DRAFT' | 'VOIDED';
      variantId: string;
      quantity: number;
      unitCostPaisa: number;
      confirmedAt: string | null;
      voidedAt?: string | null;
      voidReason?: string | null;
      createdAt: string;
    }) => {
      const total = opts.quantity * opts.unitCostPaisa;
      // Insert as DRAFT first so existing Phase 3A triggers are respected
      conn.sqliteDb
        .prepare(
          `INSERT INTO "PurchaseInvoice" (
             "id","invoiceNo","supplierId","invoiceDate","status",
             "subtotalPaisa","itemDiscountTotalPaisa","invoiceDiscountPaisa","grandTotalPaisa",
             "paidPaisa","paymentStatus","actorId","actorName","createdAt","updatedAt"
           ) VALUES (?, NULL, ?, ?, 'DRAFT', ?, 0, 0, ?, 0, 'UNPAID', ?, ?, ?, ?)`,
        )
        .run(
          opts.id,
          opts.supplierId,
          opts.createdAt,
          total,
          total,
          ACTOR.actorId,
          ACTOR.actorName,
          opts.createdAt,
          opts.createdAt,
        );

      const itemId = `${opts.id}_item_1`;
      conn.sqliteDb
        .prepare(
          `INSERT INTO "PurchaseInvoiceItem" (
             "id","purchaseInvoiceId","variantId","sortOrder","quantity","unitCostPaisa","discountPaisa","lineTotalPaisa"
           ) VALUES (?, ?, ?, 0, ?, ?, 0, ?)`,
        )
        .run(itemId, opts.id, opts.variantId, opts.quantity, opts.unitCostPaisa, total);

      if (opts.finalStatus === 'CONFIRMED' || opts.finalStatus === 'VOIDED') {
        const batchId = `${opts.id}_batch_1`;
        const remainingQty = opts.finalStatus === 'CONFIRMED' ? opts.quantity : 0;
        conn.sqliteDb
          .prepare(
            `INSERT INTO "StockBatch" (
               "id","variantId","sourceType","sourceRef","receivedQty","remainingQty",
               "costStatus","costPerUnitPaisa","receivedAt","createdAt","updatedAt"
             ) VALUES (?, ?, 'STOCK_RECEIVED', ?, ?, ?, 'KNOWN', ?, ?, ?, ?)`,
          )
          .run(
            batchId,
            opts.variantId,
            opts.invoiceNo,
            opts.quantity,
            remainingQty,
            opts.unitCostPaisa,
            opts.confirmedAt ?? opts.createdAt,
            opts.createdAt,
            opts.createdAt,
          );

        conn.sqliteDb
          .prepare(
            `INSERT INTO "PurchaseInvoiceItemBatch" (
               "id","purchaseInvoiceItemId","stockBatchId","allocatedQuantity","allocatedCostPaisa"
             ) VALUES (?, ?, ?, ?, ?)`,
          )
          .run(`${opts.id}_pib_1`, itemId, batchId, opts.quantity, total);

        conn.sqliteDb
          .prepare(
            `UPDATE "PurchaseInvoice"
             SET "status" = 'CONFIRMED', "invoiceNo" = ?, "confirmedAt" = ?, "updatedAt" = ?
             WHERE "id" = ?`,
          )
          .run(opts.invoiceNo, opts.confirmedAt ?? opts.createdAt, opts.confirmedAt ?? opts.createdAt, opts.id);

        if (opts.finalStatus === 'VOIDED') {
          conn.sqliteDb
            .prepare(
              `UPDATE "PurchaseInvoice"
               SET "status" = 'VOIDED', "voidedAt" = ?, "voidReason" = ?, "updatedAt" = ?
               WHERE "id" = ?`,
            )
            .run(
              opts.voidedAt ?? opts.createdAt,
              opts.voidReason ?? 'Duplicate entry',
              opts.voidedAt ?? opts.createdAt,
              opts.id,
            );
        }
      }

      return { id: opts.id, itemId };
    };

    // Supplier A: 2 CONFIRMED invoices, 1 DRAFT, 1 VOIDED
    const invA1 = seedPre4bPurchase({
      id: 'pre4b_inv_a1',
      invoiceNo: 'PUR-000001',
      supplierId: supAId,
      finalStatus: 'CONFIRMED',
      variantId: variant1.id,
      quantity: 10,
      unitCostPaisa: 200000,
      confirmedAt: '2026-12-03T10:00:00.000Z',
      createdAt: '2026-12-03T09:00:00.000Z',
    });
    const invA2 = seedPre4bPurchase({
      id: 'pre4b_inv_a2',
      invoiceNo: 'PUR-000002',
      supplierId: supAId,
      finalStatus: 'CONFIRMED',
      variantId: variant1.id,
      quantity: 5,
      unitCostPaisa: 220000,
      confirmedAt: '2026-12-04T10:00:00.000Z',
      createdAt: '2026-12-04T09:00:00.000Z',
    });
    const invADraftOnly = seedPre4bPurchase({
      id: 'pre4b_inv_a_draft',
      invoiceNo: null,
      supplierId: supAId,
      finalStatus: 'DRAFT',
      variantId: variant1.id,
      quantity: 2,
      unitCostPaisa: 200000,
      confirmedAt: null,
      createdAt: '2026-12-05T09:00:00.000Z',
    });
    const invAVoidConfirmed = seedPre4bPurchase({
      id: 'pre4b_inv_a_void',
      invoiceNo: 'PUR-000003',
      supplierId: supAId,
      finalStatus: 'VOIDED',
      variantId: variant2.id,
      quantity: 4,
      unitCostPaisa: 250000,
      confirmedAt: '2026-12-05T10:00:00.000Z',
      voidedAt: '2026-12-05T11:00:00.000Z',
      voidReason: 'Duplicate entry',
      createdAt: '2026-12-05T09:30:00.000Z',
    });

    // Supplier B: 1 CONFIRMED invoice
    const invB1 = seedPre4bPurchase({
      id: 'pre4b_inv_b1',
      invoiceNo: 'PUR-000004',
      supplierId: supBId,
      finalStatus: 'CONFIRMED',
      variantId: variant1.id,
      quantity: 6,
      unitCostPaisa: 210000,
      confirmedAt: '2026-12-06T10:00:00.000Z',
      createdAt: '2026-12-06T09:00:00.000Z',
    });

    const supA = { id: supAId };
    const supB = { id: supBId };

    // Also preserve an existing Phase 4A customer row
    await conn.prisma.customer.create({
      data: {
        customerCode: 'CUST-000001',
        name: 'Existing Phase 4A Customer',
        phone: '03219998888',
      },
    });

    // Take explicit verified pre-migration backup
    const preBackupPath = path.join(backupsDir, 'pre-4b-verified.db');
    await createVerifiedBackup(conn.sqliteDb, preBackupPath);
    expect(verifyDatabaseFile(preBackupPath)).toBe(true);
    await closeDatabase();

    // 2. Apply Phase 4B migration onto existing Phase 4A DB
    await runMigrations({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir,
      appVersion: '0.6.0-4b-stage1',
    });

    conn = await initDatabase({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir,
      appVersion: '0.6.0-4b-stage1',
    });

    // 3. Verify PRAGMA foreign_key_check & historical data preservation
    expect(conn.sqliteDb.pragma('foreign_key_check')).toEqual([]);
    const preservedCustomers = await conn.prisma.customer.findMany();
    expect(preservedCustomers).toHaveLength(1);
    expect(preservedCustomers[0].customerCode).toBe('CUST-000001');

    // 4. Verify deterministic Supplier.supplierCode backfill & uniqueness
    const supARow = await conn.prisma.supplier.findUniqueOrThrow({ where: { id: supA.id } });
    const supBRow = await conn.prisma.supplier.findUniqueOrThrow({ where: { id: supB.id } });
    expect(supARow.supplierCode).toBe('SUP-000001');
    expect(supBRow.supplierCode).toBe('SUP-000002');

    await expect(
      conn.prisma.supplier.create({
        data: { name: 'Duplicate Code Supplier', supplierCode: 'SUP-000001' },
      }),
    ).rejects.toThrow();

    // 5. Verify DocumentSequence seeds
    const seqs = await conn.prisma.documentSequence.findMany({ orderBy: { name: 'asc' } });
    expect(seqs).toEqual(
      expect.arrayContaining([
        { name: 'PURCHASE_RETURN', nextValue: 0 },
        { name: 'SUPPLIER_ADVANCE_REFUND', nextValue: 0 },
        { name: 'SUPPLIER_CODE', nextValue: 2 },
        { name: 'SUPPLIER_PAYMENT', nextValue: 0 },
        { name: 'SUPPLIER_PAYMENT_REVERSAL', nextValue: 0 },
      ]),
    );

    // 6. Verify Historical Confirmed Purchase Invoice Ledger Backfill (DRAFT & VOIDED excluded)
    const supALedger = await conn.prisma.supplierLedgerEntry.findMany({
      where: { supplierId: supA.id },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    });
    expect(supALedger).toHaveLength(2);
    expect(supALedger.map((e: { referenceId: string }) => e.referenceId)).toEqual([invA1.id, invA2.id]);
    expect(supALedger[0].entryType).toBe('PURCHASE_INVOICE');
    expect(supALedger[0].debitPaisa).toBe(0n);
    expect(supALedger[0].creditPaisa).toBe(2000000n); // 10 * 2000 PKR
    expect(supALedger[0].runningPayablePaisa).toBe(2000000n);
    expect(supALedger[1].creditPaisa).toBe(1100000n); // 5 * 2200 PKR
    expect(supALedger[1].runningPayablePaisa).toBe(3100000n);

    // Confirm DRAFT and VOIDED invoices have zero ledger entries
    const excludedEntries = await conn.prisma.supplierLedgerEntry.findMany({
      where: { referenceId: { in: [invADraftOnly.id, invAVoidConfirmed.id] } },
    });
    expect(excludedEntries).toHaveLength(0);

    // Supplier B ledger is independent and reconciled
    const supBLedger = await conn.prisma.supplierLedgerEntry.findMany({
      where: { supplierId: supB.id },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    });
    expect(supBLedger).toHaveLength(1);
    expect(supBLedger[0].referenceId).toBe(invB1.id);
    expect(supBLedger[0].creditPaisa).toBe(1260000n); // 6 * 2100 PKR
    expect(supBLedger[0].runningPayablePaisa).toBe(1260000n);

    // 7. Cross-supplier composite FK rejections
    const payA1 = await conn.prisma.supplierPayment.create({
      data: {
        paymentNo: 'SPAY-000001',
        supplierId: supA.id,
        type: 'INVOICE_PAYMENT',
        method: 'CASH',
        amountPaisa: 1000000n,
        unallocatedPaisa: 0n,
        actorId: ACTOR.actorId,
        actorName: ACTOR.actorName,
      },
    });
    const payA2 = await conn.prisma.supplierPayment.create({
      data: {
        paymentNo: 'SPAY-000002',
        supplierId: supA.id,
        type: 'ADVANCE',
        method: 'BANK_TRANSFER',
        amountPaisa: 500000n,
        unallocatedPaisa: 500000n,
        actorId: ACTOR.actorId,
        actorName: ACTOR.actorName,
      },
    });

    // Payment of supA cannot allocate to invoice of supB
    await expect(
      conn.prisma.supplierPaymentAllocation.create({
        data: {
          supplierPaymentId: payA1.id,
          purchaseInvoiceId: invB1.id,
          supplierId: supA.id,
          allocatedPaisa: 500000n,
        },
      }),
    ).rejects.toThrow(/FOREIGN KEY constraint/i);

    // Advance of supA cannot apply to invoice of supB
    await expect(
      conn.prisma.supplierAdvanceApplication.create({
        data: {
          supplierId: supA.id,
          sourcePaymentId: payA2.id,
          targetPurchaseInvoiceId: invB1.id,
          appliedPaisa: 200000n,
          actorId: ACTOR.actorId,
          actorName: ACTOR.actorName,
        },
      }),
    ).rejects.toThrow(/FOREIGN KEY constraint/i);

    // Reversal of payA1 cannot reverse allocation belonging to payA2 (same supplier!)
    const payA3 = await conn.prisma.supplierPayment.create({
      data: {
        paymentNo: 'SPAY-000003',
        supplierId: supA.id,
        type: 'INVOICE_PAYMENT',
        method: 'CASH',
        amountPaisa: 400000n,
        unallocatedPaisa: 0n,
        actorId: ACTOR.actorId,
        actorName: ACTOR.actorName,
      },
    });
    const allocA1 = await conn.prisma.supplierPaymentAllocation.create({
      data: {
        supplierPaymentId: payA1.id,
        purchaseInvoiceId: invA1.id,
        supplierId: supA.id,
        allocatedPaisa: 1000000n,
      },
    });
    const allocA3 = await conn.prisma.supplierPaymentAllocation.create({
      data: {
        supplierPaymentId: payA3.id,
        purchaseInvoiceId: invA1.id,
        supplierId: supA.id,
        allocatedPaisa: 400000n,
      },
    });
    const revA1 = await conn.prisma.supplierPaymentReversal.create({
      data: {
        reversalNo: 'SREV-000001',
        originalPaymentId: payA1.id,
        supplierId: supA.id,
        reversalAmountPaisa: 400000n,
        unallocatedReversedPaisa: 0n,
        reason: 'Wrong amount',
        actorId: ACTOR.actorId,
        actorName: ACTOR.actorName,
      },
    });

    await expect(
      conn.prisma.supplierPaymentAllocationReversal.create({
        data: {
          paymentReversalId: revA1.id,
          originalAllocationId: allocA3.id, // belongs to payA3, not payA1!
          originalPaymentId: payA1.id,
          purchaseInvoiceId: invA1.id,
          supplierId: supA.id,
          reversedPaisa: 400000n,
        },
      }),
    ).rejects.toThrow(/FOREIGN KEY constraint/i);

    // Valid allocation reversal succeeds
    const allocRevA1 = await conn.prisma.supplierPaymentAllocationReversal.create({
      data: {
        paymentReversalId: revA1.id,
        originalAllocationId: allocA1.id,
        originalPaymentId: payA1.id,
        purchaseInvoiceId: invA1.id,
        supplierId: supA.id,
        reversedPaisa: 400000n,
      },
    });

    // PurchaseReturn for supB invoice under supA rejected
    await expect(
      conn.prisma.purchaseReturn.create({
        data: {
          returnNo: 'PRET-CROSS',
          originalPurchaseInvoiceId: invB1.id,
          supplierId: supA.id,
          status: 'COMPLETED',
          totalReturnValuePaisa: 200000n,
          supplierCreditPaisa: 200000n,
          cashRefundPaisa: 0n,
          reason: 'Cross supplier test',
          actorId: ACTOR.actorId,
          actorName: ACTOR.actorName,
        },
      }),
    ).rejects.toThrow(/FOREIGN KEY constraint/i);

    // 8. Cross-invoice PurchaseReturnItem & PurchaseReturnBatchMovement composite FK rejections
    const invA1Item = await conn.prisma.purchaseInvoiceItem.findFirstOrThrow({
      where: { purchaseInvoiceId: invA1.id },
      include: { batchAllocations: true },
    });
    const invA2Item = await conn.prisma.purchaseInvoiceItem.findFirstOrThrow({
      where: { purchaseInvoiceId: invA2.id },
      include: { batchAllocations: true },
    });

    const pretA1 = await conn.prisma.purchaseReturn.create({
      data: {
        returnNo: 'PRET-000001',
        originalPurchaseInvoiceId: invA1.id,
        supplierId: supA.id,
        status: 'COMPLETED',
        totalReturnValuePaisa: 400000n,
        supplierCreditPaisa: 250000n,
        cashRefundPaisa: 150000n,
        reason: 'Defective stitching',
        actorId: ACTOR.actorId,
        actorName: ACTOR.actorName,
      },
    });

    // PurchaseReturnItem referencing item from invA2 (different invoice, same variant!) must fail
    await expect(
      conn.prisma.purchaseReturnItem.create({
        data: {
          purchaseReturnId: pretA1.id,
          originalPurchaseInvoiceId: invA1.id,
          originalPurchaseItemId: invA2Item.id,
          variantId: variant1.id,
          quantity: 1,
          unitCostPaisa: 200000n,
          lineReturnValuePaisa: 200000n,
        },
      }),
    ).rejects.toThrow(/FOREIGN KEY constraint/i);

    // PurchaseReturnItem with mismatched variantId must fail
    await expect(
      conn.prisma.purchaseReturnItem.create({
        data: {
          purchaseReturnId: pretA1.id,
          originalPurchaseInvoiceId: invA1.id,
          originalPurchaseItemId: invA1Item.id,
          variantId: variant2.id,
          quantity: 1,
          unitCostPaisa: 200000n,
          lineReturnValuePaisa: 200000n,
        },
      }),
    ).rejects.toThrow(/FOREIGN KEY constraint/i);

    // Valid PurchaseReturnItem
    const pretItemA1 = await conn.prisma.purchaseReturnItem.create({
      data: {
        purchaseReturnId: pretA1.id,
        originalPurchaseInvoiceId: invA1.id,
        originalPurchaseItemId: invA1Item.id,
        variantId: variant1.id,
        quantity: 2,
        unitCostPaisa: 200000n,
        lineReturnValuePaisa: 400000n,
      },
    });

    // Create a stock movement against invA2's batch and try linking it to pretItemA1 (belongs to invA1) -> must fail!
    const wrongBatchId = invA2Item.batchAllocations[0].stockBatchId;
    const wrongMove = await conn.prisma.stockMovement.create({
      data: {
        variantId: variant1.id,
        batchId: wrongBatchId,
        movementType: 'STOCK_ADJUSTMENT_OUT',
        quantityDelta: -2,
        costStatus: 'KNOWN',
        unitCostPaisa: 220000n,
        reason: 'Wrong batch test',
        referenceType: 'PURCHASE_RETURN',
        referenceId: pretA1.id,
        actorId: ACTOR.actorId,
        actorName: ACTOR.actorName,
      },
    });
    await expect(
      conn.prisma.purchaseReturnBatchMovement.create({
        data: {
          purchaseReturnItemId: pretItemA1.id,
          originalPurchaseItemId: invA1Item.id,
          stockBatchId: wrongBatchId, // belongs to invA2Item, not invA1Item!
          variantId: variant1.id,
          stockMovementId: wrongMove.id,
          quantity: 2,
          unitCostPaisa: 200000n,
          totalCostPaisa: 400000n,
        },
      }),
    ).rejects.toThrow(/FOREIGN KEY constraint/i);

    // Valid PurchaseReturnBatchMovement using invA1's actual batch
    const rightBatchId = invA1Item.batchAllocations[0].stockBatchId;
    const rightMove = await conn.prisma.stockMovement.create({
      data: {
        variantId: variant1.id,
        batchId: rightBatchId,
        movementType: 'STOCK_ADJUSTMENT_OUT',
        quantityDelta: -2,
        costStatus: 'KNOWN',
        unitCostPaisa: 200000n,
        reason: 'Purchase return stock deduction',
        referenceType: 'PURCHASE_RETURN',
        referenceId: pretA1.id,
        actorId: ACTOR.actorId,
        actorName: ACTOR.actorName,
      },
    });
    const pretBatchMove = await conn.prisma.purchaseReturnBatchMovement.create({
      data: {
        purchaseReturnItemId: pretItemA1.id,
        originalPurchaseItemId: invA1Item.id,
        stockBatchId: rightBatchId,
        variantId: variant1.id,
        stockMovementId: rightMove.id,
        quantity: 2,
        unitCostPaisa: 200000n,
        totalCostPaisa: 400000n,
      },
    });

    // Cross-supplier return-credit allocation rejected
    await expect(
      conn.prisma.supplierReturnCreditAllocation.create({
        data: {
          purchaseReturnId: pretA1.id,
          sourcePurchaseInvoiceId: invA1.id,
          targetPurchaseInvoiceId: invB1.id, // supB invoice!
          supplierId: supA.id,
          allocatedPaisa: 100000n,
          actorId: ACTOR.actorId,
          actorName: ACTOR.actorName,
        },
      }),
    ).rejects.toThrow(/FOREIGN KEY constraint/i);

    // Valid return-credit allocation, reversal, advance application, reversal, and advance refund
    const retAlloc = await conn.prisma.supplierReturnCreditAllocation.create({
      data: {
        purchaseReturnId: pretA1.id,
        sourcePurchaseInvoiceId: invA1.id,
        targetPurchaseInvoiceId: invA2.id,
        supplierId: supA.id,
        allocatedPaisa: 100000n,
        actorId: ACTOR.actorId,
        actorName: ACTOR.actorName,
      },
    });
    const retAllocRev = await conn.prisma.supplierReturnCreditAllocationReversal.create({
      data: {
        originalAllocationId: retAlloc.id,
        purchaseReturnId: pretA1.id,
        targetPurchaseInvoiceId: invA2.id,
        supplierId: supA.id,
        reversedPaisa: 50000n,
        reason: 'Reallocate credit',
        actorId: ACTOR.actorId,
        actorName: ACTOR.actorName,
      },
    });
    const advApp = await conn.prisma.supplierAdvanceApplication.create({
      data: {
        supplierId: supA.id,
        sourcePaymentId: payA2.id,
        targetPurchaseInvoiceId: invA2.id,
        appliedPaisa: 200000n,
        actorId: ACTOR.actorId,
        actorName: ACTOR.actorName,
      },
    });
    const advAppRev = await conn.prisma.supplierAdvanceApplicationReversal.create({
      data: {
        originalApplicationId: advApp.id,
        sourcePaymentId: payA2.id,
        targetPurchaseInvoiceId: invA2.id,
        supplierId: supA.id,
        reversedPaisa: 100000n,
        reason: 'Partial advance reversal',
        actorId: ACTOR.actorId,
        actorName: ACTOR.actorName,
      },
    });
    const advRefund = await conn.prisma.supplierAdvanceRefund.create({
      data: {
        refundNo: 'SREF-000001',
        supplierId: supA.id,
        sourceType: 'PAYMENT',
        sourcePaymentId: payA2.id,
        amountPaisa: 100000n,
        method: 'CASH',
        reason: 'Unused advance returned',
        actorId: ACTOR.actorId,
        actorName: ACTOR.actorName,
      },
    });

    // 9. CHECK constraints & PurchaseReturnSettlement_reconcile_header trigger
    // Advance payment with unallocatedPaisa != amountPaisa
    expect(() =>
      conn.sqliteDb
        .prepare(
          `INSERT INTO "SupplierPayment" ("id","paymentNo","supplierId","type","method","amountPaisa","unallocatedPaisa","actorId","actorName")
           VALUES ('bad_adv', 'SPAY-BAD', ?, 'ADVANCE', 'CASH', 500000, 100000, 'owner_1', 'owner@poshak.pk')`,
        )
        .run(supA.id),
    ).toThrow(/CHECK constraint/i);

    // PurchaseReturn where supplierCreditPaisa + cashRefundPaisa != totalReturnValuePaisa
    expect(() =>
      conn.sqliteDb
        .prepare(
          `INSERT INTO "PurchaseReturn" ("id","returnNo","originalPurchaseInvoiceId","supplierId","status","totalReturnValuePaisa","supplierCreditPaisa","cashRefundPaisa","reason","actorId","actorName")
           VALUES ('bad_pr', 'PRET-BAD', ?, ?, 'COMPLETED', 500000, 300000, 100000, 'Bad sum', 'owner_1', 'owner@poshak.pk')`,
        )
        .run(invA1.id, supA.id),
    ).toThrow(/CHECK constraint/i);

    // PurchaseReturnSettlement mismatched against header must fail via trigger
    expect(() =>
      conn.sqliteDb
        .prepare(
          `INSERT INTO "PurchaseReturnSettlement" ("id","purchaseReturnId","direction","method","amountPaisa","actorId","actorName")
           VALUES ('bad_prs', ?, 'CASH_REFUND_RECEIVED', 'CASH', 999999, 'owner_1', 'owner@poshak.pk')`,
        )
        .run(pretA1.id),
    ).toThrow(/PurchaseReturnSettlement cash refund must match PurchaseReturn\.cashRefundPaisa/i);

    // Valid mixed settlements (supplier credit + cash refund) match header and succeed
    const prsCredit = await conn.prisma.purchaseReturnSettlement.create({
      data: {
        purchaseReturnId: pretA1.id,
        direction: 'SUPPLIER_CREDIT',
        method: 'SUPPLIER_ACCOUNT',
        amountPaisa: 250000n,
        actorId: ACTOR.actorId,
        actorName: ACTOR.actorName,
      },
    });
    const prsCash = await conn.prisma.purchaseReturnSettlement.create({
      data: {
        purchaseReturnId: pretA1.id,
        direction: 'CASH_REFUND_RECEIVED',
        method: 'CASH',
        amountPaisa: 150000n,
        actorId: ACTOR.actorId,
        actorName: ACTOR.actorName,
      },
    });
    expect(prsCredit.amountPaisa + prsCash.amountPaisa).toBe(pretA1.totalReturnValuePaisa);

    // SupplierAdvanceRefund XOR check (both sourcePaymentId and sourceReturnId set)
    expect(() =>
      conn.sqliteDb
        .prepare(
          `INSERT INTO "SupplierAdvanceRefund" ("id","refundNo","supplierId","sourceType","sourcePaymentId","sourceReturnId","amountPaisa","method","reason","actorId","actorName")
           VALUES ('bad_ref', 'SREF-BAD', ?, 'PAYMENT', ?, ?, 50000, 'CASH', 'Invalid XOR', 'owner_1', 'owner@poshak.pk')`,
        )
        .run(supA.id, payA2.id, pretA1.id),
    ).toThrow(/CHECK constraint/i);

    // SupplierLedgerEntry both debit and credit > 0 rejected
    expect(() =>
      conn.sqliteDb
        .prepare(
          `INSERT INTO "SupplierLedgerEntry" ("id","supplierId","entryType","referenceType","referenceId","debitPaisa","creditPaisa","runningPayablePaisa","description","actorId","actorName")
           VALUES ('bad_led', ?, 'SUPPLIER_PAYMENT', 'SupplierPayment', ?, 100, 100, 0, 'Invalid both', 'owner_1', 'owner@poshak.pk')`,
        )
        .run(supA.id, payA1.id),
    ).toThrow(/CHECK constraint/i);

    // 10. Immutability triggers on ALL 14 new Phase 4B tables (both UPDATE and DELETE)
    const immutableSamples: Array<{ table: string; id: string; col: string; val: string | number }> = [
      { table: 'SupplierPayment', id: payA1.id, col: 'amountPaisa', val: 1 },
      { table: 'SupplierPaymentAllocation', id: allocA1.id, col: 'allocatedPaisa', val: 1 },
      { table: 'SupplierPaymentReversal', id: revA1.id, col: 'reversalAmountPaisa', val: 1 },
      { table: 'SupplierPaymentAllocationReversal', id: allocRevA1.id, col: 'reversedPaisa', val: 1 },
      { table: 'PurchaseReturn', id: pretA1.id, col: 'reason', val: 'Tampered' },
      { table: 'PurchaseReturnItem', id: pretItemA1.id, col: 'quantity', val: 99 },
      { table: 'PurchaseReturnBatchMovement', id: pretBatchMove.id, col: 'quantity', val: 99 },
      { table: 'PurchaseReturnSettlement', id: prsCredit.id, col: 'amountPaisa', val: 1 },
      { table: 'SupplierReturnCreditAllocation', id: retAlloc.id, col: 'allocatedPaisa', val: 1 },
      { table: 'SupplierReturnCreditAllocationReversal', id: retAllocRev.id, col: 'reversedPaisa', val: 1 },
      { table: 'SupplierAdvanceApplication', id: advApp.id, col: 'appliedPaisa', val: 1 },
      { table: 'SupplierAdvanceApplicationReversal', id: advAppRev.id, col: 'reversedPaisa', val: 1 },
      { table: 'SupplierAdvanceRefund', id: advRefund.id, col: 'amountPaisa', val: 1 },
      { table: 'SupplierLedgerEntry', id: supALedger[0].id, col: 'creditPaisa', val: 1 },
    ];

    for (const sample of immutableSamples) {
      expect(() =>
        conn.sqliteDb
          .prepare(`UPDATE "${sample.table}" SET "${sample.col}" = ? WHERE "id" = ?`)
          .run(sample.val, sample.id),
      ).toThrow(new RegExp(`${sample.table} records are immutable`, 'i'));

      expect(() =>
        conn.sqliteDb.prepare(`DELETE FROM "${sample.table}" WHERE "id" = ?`).run(sample.id),
      ).toThrow(new RegExp(`${sample.table} records are immutable`, 'i'));
    }

    // Existing PurchaseInvoice immutability preserved
    expect(() =>
      conn.sqliteDb
        .prepare('UPDATE "PurchaseInvoice" SET "grandTotalPaisa" = 1 WHERE "id" = ?')
        .run(invA1.id),
    ).toThrow(/Confirmed purchase invoices cannot be modified/i);

    expect(conn.sqliteDb.pragma('foreign_key_check')).toEqual([]);
  });

  it('creates pre-migration backup and preserves pre-4B database integrity on migration failure', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-4b-rollback-'));
    tempDirs.push(root);
    const dbFile = path.join(root, 'data', 'poshak.db');
    const backupsDir = path.join(root, 'backups');
    const pre4bMigrationsDir = path.join(root, 'pre4b-migrations');
    const brokenMigrationsDir = path.join(root, 'broken-migrations');
    fs.mkdirSync(backupsDir, { recursive: true });
    fs.cpSync(PROJECT_MIGRATIONS_DIR, pre4bMigrationsDir, { recursive: true });
    fs.rmSync(path.join(pre4bMigrationsDir, PHASE_4B_MIGRATION), { recursive: true, force: true });
    fs.rmSync(path.join(pre4bMigrationsDir, '20261210004000_add_cash_management'), {
      recursive: true,
      force: true,
    });
    fs.rmSync(path.join(pre4bMigrationsDir, '20261210010000_add_shop_expenses'), {
      recursive: true,
      force: true,
    });

    let conn = await initDatabase({
      dbFile,
      migrationsDir: pre4bMigrationsDir,
      backupsDir,
      appVersion: '0.5.0-pre4b',
    });
    const supId = 'pre4b_safe_sup';
    conn.sqliteDb
      .prepare(
        `INSERT INTO "Supplier" ("id","name","isActive","createdAt","updatedAt")
         VALUES (?, 'Safe Backup Supplier', 1, '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z')`,
      )
      .run(supId);
    await closeDatabase();

    // Inject a failing statement at the end of Phase 4B migration
    fs.cpSync(PROJECT_MIGRATIONS_DIR, brokenMigrationsDir, { recursive: true });
    const migrationFile = path.join(brokenMigrationsDir, PHASE_4B_MIGRATION, 'migration.sql');
    fs.appendFileSync(migrationFile, '\nINSERT INTO "NonExistentTable" ("id") VALUES (\'boom\');\n', 'utf8');

    await expect(
      runMigrations({
        dbFile,
        migrationsDir: brokenMigrationsDir,
        backupsDir,
        appVersion: '0.6.0-broken',
      }),
    ).rejects.toThrow();

    // Verify pre-migration backup was created and passes integrity check
    const backupFiles = fs.readdirSync(backupsDir).filter((f) => f.endsWith('.db'));
    expect(backupFiles.length).toBeGreaterThanOrEqual(1);
    const latestBackup = path.join(backupsDir, backupFiles[backupFiles.length - 1]);
    expect(verifyDatabaseFile(latestBackup)).toBe(true);

    // Original DB rolled back cleanly and still has the pre-4B supplier intact
    conn = await initDatabase({
      dbFile,
      migrationsDir: pre4bMigrationsDir,
      backupsDir,
      appVersion: '0.5.0-pre4b',
    });
    const preserved = conn.sqliteDb
      .prepare('SELECT "id", "name" FROM "Supplier" WHERE "id" = ?')
      .get(supId) as { id: string; name: string } | undefined;
    expect(preserved?.name).toBe('Safe Backup Supplier');
    expect(conn.sqliteDb.pragma('foreign_key_check')).toEqual([]);
  });

  it('maintains 100% Prisma schema/migration parity', () => {
    const diffOut = execFileSync(
      'npx',
      [
        'prisma',
        'migrate',
        'diff',
        '--from-migrations',
        'prisma/migrations',
        '--to-schema',
        'prisma/schema.prisma',
        '--script',
      ],
      { encoding: 'utf8' },
    );
    expect(diffOut).toContain('-- This is an empty migration.');
  });
});
