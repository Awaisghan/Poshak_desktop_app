import fs from 'fs';
import os from 'os';
import path from 'path';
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
const { receiveStock } = require('../../electron/services/inventory.service.cjs');

const PROJECT_MIGRATIONS_DIR = path.resolve('prisma/migrations');

describe('Phase 4A Stage 1 — Customer Accounts & Udhaar schema, migration, backup, constraints & triggers', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await closeDatabase();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('migrates from Phase 3C with pre-migration backup, preserves existing data, and enforces all Phase 4A constraints & triggers', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-4a-stage1-'));
    tempDirs.push(root);
    const dbFile = path.join(root, 'data', 'poshak.db');
    const backupsDir = path.join(root, 'backups');
    const imagesDir = path.join(root, 'images');
    const pre4aMigrationsDir = path.join(root, 'pre4a-migrations');
    fs.mkdirSync(imagesDir, { recursive: true });
    fs.mkdirSync(backupsDir, { recursive: true });
    fs.cpSync(PROJECT_MIGRATIONS_DIR, pre4aMigrationsDir, { recursive: true });
    fs.rmSync(path.join(pre4aMigrationsDir, '20261209163000_add_customer_accounts_and_udhaar'), {
      recursive: true,
      force: true,
    });
    fs.rmSync(path.join(pre4aMigrationsDir, '20261209235500_add_supplier_accounts_and_payables'), {
      recursive: true,
      force: true,
    });
    fs.rmSync(path.join(pre4aMigrationsDir, '20261210004000_add_cash_management'), {
      recursive: true,
      force: true,
    });
    fs.rmSync(path.join(pre4aMigrationsDir, '20261210010000_add_shop_expenses'), {
      recursive: true,
      force: true,
    });

    // 1. Initialize at Phase 3C and create an existing Sale
    let conn = await initDatabase({
      dbFile,
      migrationsDir: pre4aMigrationsDir,
      backupsDir,
      appVersion: '0.4.0-pre4a',
    });
    await seedDefaultSettings(conn.prisma);

    const cats = await listCategories(conn.prisma);
    const design = await createDesign(conn.prisma, imagesDir, {
      designCode: 'CUST-01',
      name: 'Pre-4A Suit',
      categoryId: cats[0].id,
    });
    const size = await createSize(conn.prisma, { name: 'Medium', code: 'M', sortOrder: 1 });
    const color = await createColor(conn.prisma, { name: 'Black', code: 'BLK' });
    const variant = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: size.id,
      colorId: color.id,
      sellingPricePkr: '5000',
    });
    await receiveStock(
      conn.prisma,
      { variantId: variant.id, quantity: 5, costPerUnitPkr: '3000' },
      { actorId: 'owner_1', actorName: 'owner@poshak.pk' },
    );

    const walkInSaleId = 'pre4a_sale_1';
    conn.sqliteDb
      .prepare(
        `INSERT INTO "Sale" ("id","invoiceNo","status","subtotalPaisa","itemDiscountTotalPaisa","invoiceDiscountPaisa","grandTotalPaisa","knownCogsPaisa","unknownCostUnits","actorId","actorName")
         VALUES (?, 'POS-000001', 'COMPLETED', 500000, 0, 0, 500000, 300000, 0, 'owner_1', 'owner@poshak.pk')`,
      )
      .run(walkInSaleId);

    // Take explicit verified pre-migration backup
    const preBackupPath = path.join(backupsDir, 'pre-4a-verified.db');
    await createVerifiedBackup(conn.sqliteDb, preBackupPath);
    expect(verifyDatabaseFile(preBackupPath)).toBe(true);
    await closeDatabase();

    // 2. Apply Phase 4A migration onto existing DB
    await runMigrations({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir,
      appVersion: '0.5.0-4a-stage1',
    });

    conn = await initDatabase({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir,
      appVersion: '0.5.0-4a-stage1',
    });

    // Existing walk-in sale preserved with customerId = null and creditAmountPaisa = 0n
    const preservedSale = await conn.prisma.sale.findUniqueOrThrow({ where: { id: walkInSaleId } });
    expect(preservedSale.customerId).toBeNull();
    expect(preservedSale.creditAmountPaisa).toBe(0n);

    // DocumentSequence rows seeded
    const seqs = await conn.prisma.documentSequence.findMany({ orderBy: { name: 'asc' } });
    expect(seqs).toEqual(
      expect.arrayContaining([
        { name: 'ADVANCE_REFUND', nextValue: 0 },
        { name: 'CUSTOMER_CODE', nextValue: 0 },
        { name: 'CUSTOMER_PAYMENT', nextValue: 0 },
        { name: 'PAYMENT_REVERSAL', nextValue: 0 },
      ]),
    );
    expect(conn.sqliteDb.pragma('foreign_key_check')).toEqual([]);

    // 3. Create two customers (Ahmed and Zain) with identical phone supported
    const ahmed = await conn.prisma.customer.create({
      data: {
        customerCode: 'CUST-000001',
        name: 'Ahmed Khan',
        phone: '03001234567',
        creditLimitPaisa: 2000000n,
      },
    });
    const zain = await conn.prisma.customer.create({
      data: {
        customerCode: 'CUST-000002',
        name: 'Zain Ali',
        phone: '03001234567', // duplicate phone allowed
      },
    });

    // Credit sale without customerId rejected by Sale_amounts_check
    await expect(
      conn.prisma.sale.create({
        data: {
          invoiceNo: 'POS-999999',
          status: 'COMPLETED',
          subtotalPaisa: 500000n,
          itemDiscountTotalPaisa: 0n,
          invoiceDiscountPaisa: 0n,
          grandTotalPaisa: 500000n,
          creditAmountPaisa: 500000n,
          knownCogsPaisa: 300000n,
          actorId: 'owner_1',
          actorName: 'owner@poshak.pk',
        },
      }),
    ).rejects.toThrow(/CHECK constraint failed/i);

    // Valid credit sale for Ahmed
    const ahmedSale = await conn.prisma.sale.create({
      data: {
        invoiceNo: 'POS-000002',
        customerId: ahmed.id,
        status: 'COMPLETED',
        subtotalPaisa: 2500000n,
        itemDiscountTotalPaisa: 0n,
        invoiceDiscountPaisa: 0n,
        grandTotalPaisa: 2500000n,
        creditAmountPaisa: 1500000n,
        knownCogsPaisa: 1500000n,
        actorId: 'owner_1',
        actorName: 'owner@poshak.pk',
      },
    });

    // 4. SalesReturn_enforce_customer_match rejects mismatched customerId
    expect(() =>
      conn.sqliteDb
        .prepare(
          `INSERT INTO "SalesReturn" ("id","returnNo","originalSaleId","customerId","type","status","totalReturnValuePaisa","totalReplacementValuePaisa","netDifferencePaisa","settlementType","cashRefundPaisa","customerCreditPaisa","reason","actorId","actorName")
           VALUES ('ret_bad', 'RET-999', ?, ?, 'RETURN', 'COMPLETED', 500000, 0, -500000, 'CUSTOMER_CREDIT', 0, 500000, 'Mismatch test', 'owner_1', 'owner@poshak.pk')`,
        )
        .run(ahmedSale.id, zain.id),
    ).toThrow(/SalesReturn\.customerId must match original Sale\.customerId/i);

    // Mixed return settlement reconciles with two SalesReturnSettlement rows
    const mixedReturn = await conn.prisma.salesReturn.create({
      data: {
        returnNo: 'RET-000001',
        originalSaleId: ahmedSale.id,
        customerId: ahmed.id,
        type: 'RETURN',
        status: 'COMPLETED',
        totalReturnValuePaisa: 500000n,
        totalReplacementValuePaisa: 0n,
        netDifferencePaisa: -500000n,
        settlementType: 'MIXED_CREDIT_AND_CASH_REFUND',
        customerCreditPaisa: 200000n,
        cashRefundPaisa: 300000n,
        reason: 'Mixed settlement test',
        actorId: 'owner_1',
        actorName: 'owner@poshak.pk',
      },
    });

    await conn.prisma.salesReturnSettlement.create({
      data: {
        salesReturnId: mixedReturn.id,
        direction: 'ACCOUNT_CREDIT',
        method: 'CUSTOMER_CREDIT',
        settlementAmountPaisa: 200000n,
        actorId: 'owner_1',
        actorName: 'owner@poshak.pk',
      },
    });
    await conn.prisma.salesReturnSettlement.create({
      data: {
        salesReturnId: mixedReturn.id,
        direction: 'OUTBOUND_REFUND',
        method: 'CASH',
        settlementAmountPaisa: 300000n,
        actorId: 'owner_1',
        actorName: 'owner@poshak.pk',
      },
    });

    // 5. Cross-payment CustomerPaymentAllocationReversal blocked by composite FK
    const payA = await conn.prisma.customerPayment.create({
      data: {
        receiptNo: 'RCPT-000001',
        customerId: ahmed.id,
        type: 'PAYMENT',
        method: 'CASH',
        amountPaisa: 500000n,
        cashTenderedPaisa: 500000n,
        changeReturnedPaisa: 0n,
        unallocatedPaisa: 0n,
        actorId: 'owner_1',
        actorName: 'owner@poshak.pk',
      },
    });
    const payB = await conn.prisma.customerPayment.create({
      data: {
        receiptNo: 'RCPT-000002',
        customerId: ahmed.id,
        type: 'PAYMENT',
        method: 'CASH',
        amountPaisa: 300000n,
        cashTenderedPaisa: 300000n,
        changeReturnedPaisa: 0n,
        unallocatedPaisa: 0n,
        actorId: 'owner_1',
        actorName: 'owner@poshak.pk',
      },
    });
    const allocB = await conn.prisma.customerPaymentAllocation.create({
      data: {
        customerPaymentId: payB.id,
        saleId: ahmedSale.id,
        customerId: ahmed.id,
        allocatedPaisa: 300000n,
      },
    });
    const revA = await conn.prisma.customerPaymentReversal.create({
      data: {
        reversalNo: 'REV-000001',
        originalPaymentId: payA.id,
        customerId: ahmed.id,
        reversalAmountPaisa: 300000n,
        reason: 'Reversing payment A',
        actorId: 'owner_1',
        actorName: 'owner@poshak.pk',
      },
    });

    await expect(
      conn.prisma.customerPaymentAllocationReversal.create({
        data: {
          paymentReversalId: revA.id,
          originalAllocationId: allocB.id, // belongs to payB, not payA!
          originalPaymentId: payA.id,
          saleId: ahmedSale.id,
          customerId: ahmed.id,
          reversedPaisa: 300000n,
        },
      }),
    ).rejects.toThrow(/FOREIGN KEY constraint/i);

    // 6. Immutability triggers block updates & deletes
    expect(() =>
      conn.sqliteDb
        .prepare('UPDATE "CustomerPayment" SET "amountPaisa" = 1 WHERE "id" = ?')
        .run(payA.id),
    ).toThrow(/CustomerPayment records are immutable/i);

    expect(() =>
      conn.sqliteDb
        .prepare('UPDATE "Sale" SET "creditAmountPaisa" = 0 WHERE "id" = ?')
        .run(ahmedSale.id),
    ).toThrow(/Completed Sale records are immutable/i);

    expect(conn.sqliteDb.pragma('foreign_key_check')).toEqual([]);
  });
});
