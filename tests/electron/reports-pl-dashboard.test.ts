import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { ProfitLossView } from '../../src/features/reports/ProfitLossView';
import { DashboardWorkspace } from '../../src/features/dashboard/DashboardWorkspace';
import {
  addDaysYmd,
  buildMonthDrilldownQuery,
  shiftMonth,
  validateCustomDateRange,
} from '../../src/features/reports/periodHelpers';

const require = createRequire(import.meta.url);
const { initDatabase, closeDatabase } = require('../../electron/db/client.cjs');
const { seedDefaultSettings } = require('../../electron/db/seed.cjs');
const { createLogger } = require('../../electron/utils/logger.cjs');
const { createSessionStore } = require('../../electron/services/session.service.cjs');
const { registerAllIpc } = require('../../electron/ipc/index.cjs');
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
  receiveCustomerPayment,
} = require('../../electron/services/customers.service.cjs');
const { createSupplier } = require('../../electron/services/suppliers.service.cjs');
const {
  createPurchaseDraft,
  confirmPurchaseInvoice,
} = require('../../electron/services/purchases.service.cjs');
const {
  recordSupplierPayment,
  refundSupplierAdvance,
} = require('../../electron/services/supplier-payables.service.cjs');
const {
  openCashSession,
  recordManualCashMovement,
} = require('../../electron/services/cash.service.cjs');
const {
  listExpenseCategories,
  createExpense,
  voidExpense,
} = require('../../electron/services/expenses.service.cjs');
const {
  getBusinessTimezone,
  resolvePeriodBounds,
  getProfitAndLossReport,
  getBusinessDashboard,
} = require('../../electron/services/reports.service.cjs');
const { buildProfitLossReportHtml } = require('../../electron/services/receipt.service.cjs');

const PROJECT_MIGRATIONS_DIR = path.resolve('prisma/migrations');
const DEV_URL = 'http://127.0.0.1:5173';
const ACTOR = { actorId: 'owner_1', actorName: 'owner@poshak.pk' };

async function setupEnv(tempDirs: string[]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-5c-stage1-'));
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
    appVersion: '0.9.0-5c-stage1',
  });
  await seedDefaultSettings(conn.prisma);

  const cats = await listCategories(conn.prisma);
  const design = await createDesign(conn.prisma, imagesDir, {
    designCode: 'PNL-01',
    name: 'Karandi 3pc',
    categoryId: cats[0].id,
  });
  const size = await createSize(conn.prisma, { name: 'Medium', code: 'M', sortOrder: 1 });
  const color1 = await createColor(conn.prisma, { name: 'Teal', code: 'TEL' });
  const color2 = await createColor(conn.prisma, { name: 'Plum', code: 'PLM' });
  const variantKnown = await createVariant(conn.prisma, {
    designId: design.id,
    sizeId: size.id,
    colorId: color1.id,
    sellingPricePkr: '5000',
  });
  const variantUnknown = await createVariant(conn.prisma, {
    designId: design.id,
    sizeId: size.id,
    colorId: color2.id,
    sellingPricePkr: '7000',
  });

  await receiveStock(
    conn.prisma,
    { variantId: variantKnown.id, quantity: 20, costPerUnitPkr: '3000' },
    ACTOR,
  );
  await receiveStock(
    conn.prisma,
    { variantId: variantUnknown.id, quantity: 10, costUnknown: true },
    ACTOR,
  );

  return { root, dbFile, backupsDir, imagesDir, conn, variantKnown, variantUnknown };
}

describe('Phase 5C Stage 1 — Profit & Loss Engine, Business Timezone, Dashboard KPIs, Print HTML & IPC', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await closeDatabase();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('resolves Asia/Karachi half-open UTC intervals for Daily, Weekly, Monthly, Yearly, and Custom ranges and validates custom dates', async () => {
    const { conn } = await setupEnv(tempDirs);
    expect(await getBusinessTimezone(conn.prisma)).toBe('Asia/Karachi');

    const now = new Date('2026-12-10T10:00:00.000Z'); // 2026-12-10 15:00 PKT (Thursday)

    // Today & Yesterday
    const todayB = resolvePeriodBounds({ mode: 'TODAY' }, 'Asia/Karachi', now);
    expect(todayB.startDate).toBe('2026-12-10');
    expect(todayB.startUtc.toISOString()).toBe('2026-12-09T19:00:00.000Z');
    expect(todayB.nextStartUtc.toISOString()).toBe('2026-12-10T19:00:00.000Z');

    const yestB = resolvePeriodBounds({ mode: 'YESTERDAY' }, 'Asia/Karachi', now);
    expect(yestB.startDate).toBe('2026-12-09');
    expect(yestB.endDate).toBe('2026-12-09');

    const singleB = resolvePeriodBounds({ mode: 'SINGLE_DATE', date: '2026-03-15' }, 'Asia/Karachi', now);
    expect(singleB.startDate).toBe('2026-03-15');
    expect(singleB.endDate).toBe('2026-03-15');

    // Weekly (Mon-Sun): Thu 2026-12-10 -> Mon 2026-12-07 to Sun 2026-12-13
    const thisWeekB = resolvePeriodBounds({ mode: 'THIS_WEEK' }, 'Asia/Karachi', now);
    expect(thisWeekB.startDate).toBe('2026-12-07');
    expect(thisWeekB.endDate).toBe('2026-12-13');

    const prevWeekB = resolvePeriodBounds({ mode: 'PREVIOUS_WEEK' }, 'Asia/Karachi', now);
    expect(prevWeekB.startDate).toBe('2026-11-30');
    expect(prevWeekB.endDate).toBe('2026-12-06');

    // Monthly & Yearly
    const thisMonthB = resolvePeriodBounds({ mode: 'THIS_MONTH' }, 'Asia/Karachi', now);
    expect(thisMonthB.startDate).toBe('2026-12-01');
    expect(thisMonthB.endDate).toBe('2026-12-31');

    const prevMonthB = resolvePeriodBounds({ mode: 'PREVIOUS_MONTH' }, 'Asia/Karachi', now);
    expect(prevMonthB.startDate).toBe('2026-11-01');
    expect(prevMonthB.endDate).toBe('2026-11-30');

    const marchB = resolvePeriodBounds({ mode: 'MONTH', year: 2026, month: 3 }, 'Asia/Karachi', now);
    expect(marchB.startDate).toBe('2026-03-01');
    expect(marchB.endDate).toBe('2026-03-31');

    const prevYearB = resolvePeriodBounds({ mode: 'PREVIOUS_YEAR' }, 'Asia/Karachi', now);
    expect(prevYearB.startDate).toBe('2025-01-01');
    expect(prevYearB.endDate).toBe('2025-12-31');
    expect(prevYearB.year).toBe(2025);

    // Custom date range validation (end < start rejected)
    expect(() =>
      resolvePeriodBounds({ mode: 'CUSTOM', fromDate: '2026-12-10', toDate: '2026-12-05' }, 'Asia/Karachi', now),
    ).toThrow(/End date cannot be earlier than start date/i);

    // Zero-revenue period returns grossMarginPct: null (N/A, never divide by zero)
    const emptyReport = await getProfitAndLossReport(conn.prisma, { mode: 'SINGLE_DATE', date: '2026-01-05' });
    expect(emptyReport.netRevenuePaisa).toBe('0');
    expect(emptyReport.grossMarginPct).toBeNull();
  });

  it('reconciles cross-period SALEABLE returns (legitimate negative period COGS), separate unknown-cost units (never negative), and same-period vs cross-period DAMAGED returns', async () => {
    const { conn, variantKnown, variantUnknown } = await setupEnv(tempDirs);

    // Disable immutability triggers ONLY inside this test helper to place historical timestamps across Dec 2026 & Jan 2027
    const setTimestamp = (table: string, col: string, id: string, iso: string) => {
      const triggers = conn.sqliteDb
        .prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?`)
        .all(table) as Array<{ name: string; sql: string }>;
      for (const t of triggers) {
        conn.sqliteDb.prepare(`DROP TRIGGER "${t.name}"`).run();
      }
      conn.sqliteDb.prepare(`UPDATE "${table}" SET "${col}" = ? WHERE "id" = ?`).run(iso, id);
      for (const t of triggers) {
        conn.sqliteDb.prepare(t.sql).run();
      }
    };

    // 1. Cross-period SALEABLE return (known cost):
    // Dec 2026: sell 1 known suit @ Rs. 5,000 (FIFO cost Rs. 3,000) -> Dec GP = +2,000
    const saleDec1 = await createSale(
      conn.prisma,
      { items: [{ variantId: variantKnown.id, quantity: 1 }], amountReceivedPkr: '5000' },
      ACTOR,
    );
    setTimestamp('Sale', 'soldAt', saleDec1.sale.id, '2026-12-15T10:00:00.000Z');

    // Jan 2027: return that suit as SALEABLE -> Jan Net Revenue = -5,000, Jan Net COGS = -3,000 (NOT clamped to 0!), Jan GP = -2,000
    const retJanSaleable = await createSalesReturn(
      conn.prisma,
      {
        originalSaleId: saleDec1.sale.id,
        type: 'RETURN',
        reason: 'Size did not fit',
        refundSettlementMode: 'CASH_REFUND',
        returnItems: [{ originalSaleItemId: saleDec1.sale.items[0].id, quantity: 1, condition: 'SALEABLE' }],
      },
      ACTOR,
    );
    setTimestamp('SalesReturn', 'processedAt', retJanSaleable.salesReturn.id, '2027-01-10T10:00:00.000Z');

    const decPnl1 = await getProfitAndLossReport(conn.prisma, { mode: 'MONTH', year: 2026, month: 12 });
    const janPnl1 = await getProfitAndLossReport(conn.prisma, { mode: 'MONTH', year: 2027, month: 1 });
    expect(decPnl1.netRevenuePaisa).toBe('500000');
    expect(decPnl1.netKnownCogsPaisa).toBe('300000');
    expect(decPnl1.grossProfitPaisa).toBe('200000');

    expect(janPnl1.netRevenuePaisa).toBe('-500000');
    expect(janPnl1.netKnownCogsPaisa).toBe('-300000'); // Legitimate negative period COGS!
    expect(janPnl1.grossProfitPaisa).toBe('-200000');
    expect(BigInt(decPnl1.grossProfitPaisa) + BigInt(janPnl1.grossProfitPaisa)).toBe(0n);

    // 2. Cross-period UNKNOWN-COST units (never negative!):
    // Feb 2026: sell 5 unknown-cost units; Mar 2026: return 2 as SALEABLE
    const saleFebUnk = await createSale(
      conn.prisma,
      { items: [{ variantId: variantUnknown.id, quantity: 5 }], amountReceivedPkr: '35000' },
      ACTOR,
    );
    setTimestamp('Sale', 'soldAt', saleFebUnk.sale.id, '2026-02-10T10:00:00.000Z');

    const retMarUnk = await createSalesReturn(
      conn.prisma,
      {
        originalSaleId: saleFebUnk.sale.id,
        type: 'RETURN',
        reason: 'Returned 2 unknown-cost suits',
        refundSettlementMode: 'CASH_REFUND',
        returnItems: [{ originalSaleItemId: saleFebUnk.sale.items[0].id, quantity: 2, condition: 'SALEABLE' }],
      },
      ACTOR,
    );
    setTimestamp('SalesReturn', 'processedAt', retMarUnk.salesReturn.id, '2026-03-05T10:00:00.000Z');

    const febPnl = await getProfitAndLossReport(conn.prisma, { mode: 'MONTH', year: 2026, month: 2 });
    const marPnl = await getProfitAndLossReport(conn.prisma, { mode: 'MONTH', year: 2026, month: 3 });
    expect(febPnl.unknownCostUnitsSold).toBe(5);
    expect(febPnl.unknownCostUnitsSaleableReturned).toBe(0);
    expect(febPnl.hasUnknownCostExclusion).toBe(true);

    expect(marPnl.unknownCostUnitsSold).toBe(0); // NEVER -2!
    expect(marPnl.unknownCostUnitsExchangeIssued).toBe(0);
    expect(marPnl.unknownCostUnitsSaleableReturned).toBe(2);
    expect(marPnl.hasUnknownCostExclusion).toBe(true);

    // 3. Same-Period DAMAGED Return Reconciliation (April 2026):
    // Sell Rs. 5,000 (cost Rs. 3,000) + Damaged Return Rs. 5,000 -> Net Rev = 0, Net COGS = 3,000, Combined GP = -3,000!
    const saleApr = await createSale(
      conn.prisma,
      { items: [{ variantId: variantKnown.id, quantity: 1 }], amountReceivedPkr: '5000' },
      ACTOR,
    );
    setTimestamp('Sale', 'soldAt', saleApr.sale.id, '2026-04-05T10:00:00.000Z');
    const retAprDmg = await createSalesReturn(
      conn.prisma,
      {
        originalSaleId: saleApr.sale.id,
        type: 'RETURN',
        reason: 'Torn fabric',
        refundSettlementMode: 'CASH_REFUND',
        returnItems: [{ originalSaleItemId: saleApr.sale.items[0].id, quantity: 1, condition: 'DAMAGED' }],
      },
      ACTOR,
    );
    setTimestamp('SalesReturn', 'processedAt', retAprDmg.salesReturn.id, '2026-04-08T10:00:00.000Z');

    const aprPnl = await getProfitAndLossReport(conn.prisma, { mode: 'MONTH', year: 2026, month: 4 });
    expect(aprPnl.netRevenuePaisa).toBe('0');
    expect(aprPnl.netKnownCogsPaisa).toBe('300000');
    expect(aprPnl.grossProfitPaisa).toBe('-300000');
    expect(aprPnl.damagedReturnedCostPaisa).toBe('300000'); // Memo only, not double-deducted!

    // 4. Cross-Period DAMAGED Return Reconciliation (May 2026 sale -> June 2026 damaged return):
    // May GP = +2,000; June Incremental GP = -5,000; Cumulative May + June = -3,000!
    const saleMay = await createSale(
      conn.prisma,
      { items: [{ variantId: variantKnown.id, quantity: 1 }], amountReceivedPkr: '5000' },
      ACTOR,
    );
    setTimestamp('Sale', 'soldAt', saleMay.sale.id, '2026-05-10T10:00:00.000Z');
    const retJunDmg = await createSalesReturn(
      conn.prisma,
      {
        originalSaleId: saleMay.sale.id,
        type: 'RETURN',
        reason: 'Defective dye',
        refundSettlementMode: 'CASH_REFUND',
        returnItems: [{ originalSaleItemId: saleMay.sale.items[0].id, quantity: 1, condition: 'DEFECTIVE' }],
      },
      ACTOR,
    );
    setTimestamp('SalesReturn', 'processedAt', retJunDmg.salesReturn.id, '2026-06-02T10:00:00.000Z');

    const mayPnl = await getProfitAndLossReport(conn.prisma, { mode: 'MONTH', year: 2026, month: 5 });
    const junPnl = await getProfitAndLossReport(conn.prisma, { mode: 'MONTH', year: 2026, month: 6 });
    expect(mayPnl.grossProfitPaisa).toBe('200000');
    expect(junPnl.netRevenuePaisa).toBe('-500000');
    expect(junPnl.netKnownCogsPaisa).toBe('0');
    expect(junPnl.grossProfitPaisa).toBe('-500000');
    expect(BigInt(mayPnl.grossProfitPaisa) + BigInt(junPnl.grossProfitPaisa)).toBe(-300000n);

    // 5. Yearly Report (2026) Jan-Dec breakdown sums identically to Annual Totals!
    const year2026 = await getProfitAndLossReport(conn.prisma, { mode: 'YEAR', year: 2026 });
    expect(year2026.monthlyBreakdown).toHaveLength(12);
    // January 2026 had zero transactions -> cleanly zero-filled
    expect(year2026.monthlyBreakdown![0].monthName).toBe('January');
    expect(year2026.monthlyBreakdown![0].netRevenuePaisa).toBe('0');

    const sumNetRev = year2026.monthlyBreakdown!.reduce(
      (acc: bigint, m: { netRevenuePaisa: string }) => acc + BigInt(m.netRevenuePaisa),
      0n,
    );
    const sumNetCogs = year2026.monthlyBreakdown!.reduce(
      (acc: bigint, m: { netKnownCogsPaisa: string }) => acc + BigInt(m.netKnownCogsPaisa),
      0n,
    );
    const sumNetProfit = year2026.monthlyBreakdown!.reduce(
      (acc: bigint, m: { netProfitPaisa: string }) => acc + BigInt(m.netProfitPaisa),
      0n,
    );
    expect(sumNetRev.toString()).toBe(year2026.netRevenuePaisa);
    expect(sumNetCogs.toString()).toBe(year2026.netKnownCogsPaisa);
    expect(sumNetProfit.toString()).toBe(year2026.netProfitPaisa);

    // Clicking March 2026 matches the March row in Yearly breakdown
    const marRow = year2026.monthlyBreakdown![2];
    expect(marRow.month).toBe(3);
    expect(marRow.netRevenuePaisa).toBe(marPnl.netRevenuePaisa);
    expect(marRow.netProfitPaisa).toBe(marPnl.netProfitPaisa);

    // Printable A4 HTML includes period, net revenue, unknown-cost disclosure, and Jan-Dec table
    const html = buildProfitLossReportHtml({
      report: year2026,
      settings: { 'shop.name': 'POSHAK' },
    });
    expect(html).toContain('Profit &amp; Loss Statement');
    expect(html).toContain('Year 2026');
    expect(html).toContain('Unknown-Cost Inventory Disclosure');
    expect(html).toContain('Monthly Breakdown (2026)');
    expect(html).toContain('Annual Total');
  });

  it('strictly separates Dashboard Cash KPIs from Accrual Revenue, excludes non-expenses from P&L, and enforces authenticated read-only IPC', async () => {
    const { root, dbFile, backupsDir, conn, variantKnown } = await setupEnv(tempDirs);

    // Open Cash Drawer with Rs. 10,000 float
    await openCashSession(conn.prisma, { openingFloatPkr: '10000' }, ACTOR);

    // Customer credit sale: 2 suits @ Rs. 5,000 = Rs. 10,000 total; Rs. 4,000 POS cash (tendered 5,000, change 1,000), Rs. 6,000 Udhaar
    const cust = await createCustomer(conn.prisma, { name: 'Ahmed Ali', phone: '03001112222' }, ACTOR);
    const creditSale = await createSale(
      conn.prisma,
      {
        customerId: cust.id,
        isCreditSale: true,
        items: [{ variantId: variantKnown.id, quantity: 2 }],
        amountReceivedPkr: '4000',
      },
      ACTOR,
    );
    expect(creditSale.sale.grandTotalPaisa).toBe('1000000');

    // Customer pays Rs. 2,000 cash against udhaar -> counts in Customer Cash Received, NOT new Revenue!
    await receiveCustomerPayment(
      conn.prisma,
      { customerId: cust.id, amountPkr: '2000', cashTenderedPkr: '2000', allocationMode: 'AUTO_FIFO' },
      ACTOR,
    );

    // Manual Cash In Rs. 1,500 -> counts in Drawer Cash In, NOT Customer Cash Received, NOT Revenue!
    await recordManualCashMovement(
      conn.prisma,
      { direction: 'IN', amountPkr: '1500', reason: 'Owner extra float' },
      ACTOR,
    );

    // Supplier purchase Rs. 12,000 + Supplier Advance Rs. 3,000 CASH + Supplier Advance Refund Rs. 1,000 CASH:
    // None of these count as P&L Operating Expenses or Customer Cash Received!
    const sup = await createSupplier(conn.prisma, { name: 'Al-Karam' }, ACTOR);
    const draft = await createPurchaseDraft(
      conn.prisma,
      {
        supplierId: sup.id,
        items: [{ variantId: variantKnown.id, quantity: 4, unitCostPkr: '3000', discountPkr: '0' }],
      },
      ACTOR,
    );
    await confirmPurchaseInvoice(conn.prisma, { id: draft.id }, ACTOR);
    const supAdv = await recordSupplierPayment(
      conn.prisma,
      { supplierId: sup.id, type: 'ADVANCE', method: 'CASH', amountPkr: '3000' },
      ACTOR,
    );
    await refundSupplierAdvance(
      conn.prisma,
      {
        supplierId: sup.id,
        sourceType: 'PAYMENT',
        sourcePaymentId: supAdv.payment.id,
        amountPkr: '1000',
        method: 'CASH',
        reason: 'Partial advance returned',
      },
      ACTOR,
    );

    // Active CASH expense Rs. 500 + Active BANK expense Rs. 1,000 + VOIDED expense Rs. 800
    const expCats = await listExpenseCategories(conn.prisma);
    await createExpense(
      conn.prisma,
      { categoryId: expCats[0].id, amountPkr: '500', paymentMethod: 'CASH', description: 'Tea' },
      ACTOR,
    );
    await createExpense(
      conn.prisma,
      { categoryId: expCats[0].id, amountPkr: '1000', paymentMethod: 'BANK_TRANSFER', description: 'Internet' },
      ACTOR,
    );
    const voidedExp = await createExpense(
      conn.prisma,
      { categoryId: expCats[0].id, amountPkr: '800', paymentMethod: 'BANK_TRANSFER', description: 'Mistake' },
      ACTOR,
    );
    await voidExpense(conn.prisma, { id: voidedExp.expense.id, reason: 'Duplicate' }, ACTOR);

    const dash = await getBusinessDashboard(conn.prisma);

    // Accrual Today P&L:
    // Net Revenue = 10,000 PKR (credit sale counts in full; customer udhaar payment does NOT double-count!)
    // Net COGS = 2 * 3,000 = 6,000 PKR; Gross Profit = 4,000 PKR
    // Operating Expenses = 500 + 1,000 = 1,500 PKR (voided 800, purchase 12,000, supplier payment 3,000 excluded!)
    // Net Profit = 4,000 - 1,500 = 2,500 PKR
    expect(dash.today.netRevenuePaisa).toBe('1000000');
    expect(dash.today.netKnownCogsPaisa).toBe('600000');
    expect(dash.today.grossProfitPaisa).toBe('400000');
    expect(dash.today.operatingExpensesPaisa).toBe('150000');
    expect(dash.today.netProfitPaisa).toBe('250000');

    // Customer Cash Received = 4,000 (POS) + 2,000 (udhaar) = 6,000 PKR
    // (Excludes 1,500 manual Cash In & 1,000 supplier refund!)
    expect(dash.today.customerCashReceivedPaisa).toBe('600000');

    // Cash Drawer:
    // Opening 10,000 + In (4,000 POS + 2,000 cust + 1,500 manual + 1,000 sup refund = 8,500)
    // - Out (3,000 sup adv + 500 cash exp = 3,500) = 15,000 PKR
    expect(dash.cashDrawer.status).toBe('OPEN');
    expect(dash.cashDrawer.totalCashInPaisa).toBe('850000');
    expect(dash.cashDrawer.totalCashOutPaisa).toBe('350000');
    expect(dash.cashDrawer.expectedBalancePaisa).toBe('1500000');

    // Accounts: Customer Udhaar = 4,000 PKR; Supplier Payable = 12,000 - 2,000 adv = 10,000 PKR
    expect(dash.accounts.customerOutstandingUdhaarPaisa).toBe('400000');
    expect(dash.accounts.supplierPayableBalancePaisa).toBe('1000000');

    // IPC auth, Zod strictness & preload exposure
    const preloadSource = fs.readFileSync(path.resolve('electron/preload.cjs'), 'utf8');
    expect(preloadSource).toContain('poshak:reports:profit-loss');
    expect(preloadSource).toContain('poshak:reports:dashboard');
    expect(preloadSource).toContain('poshak:reports:print-profit-loss');

    const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>();
    const sessionStore = createSessionStore();
    registerAllIpc({
      ipcMain: {
        handle: (channel: string, fn: (event: unknown, payload: unknown) => Promise<unknown>) => {
          handlers.set(channel, fn);
        },
      },
      app: { getVersion: () => '0.9.0', isPackaged: false },
      appPaths: {
        dataDir: path.join(root, 'data'),
        dbFile,
        imagesDir: path.join(root, 'images'),
        backupsDir,
        logsDir: path.join(root, 'logs'),
      },
      logger: createLogger(path.join(root, 'logs')),
      sessionStore,
      devServerUrl: DEV_URL,
      prodEntryUrl: 'file:///index.html',
    });

    const trustedEvent = {
      sender: { id: 1 },
      senderFrame: { url: DEV_URL, routingId: 10, parent: null },
    };
    const unauth = (await handlers.get('poshak:reports:dashboard')!(trustedEvent, undefined)) as {
      ok: boolean;
      error?: { code: string };
    };
    expect(unauth.ok).toBe(false);
    expect(unauth.error?.code).toBe('UNAUTHORIZED');

    sessionStore.startSession({
      accountId: ACTOR.actorId,
      email: ACTOR.actorName,
      event: trustedEvent,
    });

    const authDash = (await handlers.get('poshak:reports:dashboard')!(trustedEvent, undefined)) as {
      ok: boolean;
      data?: { today: { netProfitPaisa: string } };
    };
    expect(authDash.ok).toBe(true);
    expect(authDash.data?.today.netProfitPaisa).toBe('250000');

    const badPayload = (await handlers.get('poshak:reports:profit-loss')!(trustedEvent, {
      mode: 'TODAY',
      extraField: 'reject-me',
    })) as { ok: boolean; error?: { code: string } };
    expect(badPayload.ok).toBe(false);
    expect(badPayload.error?.code).toBe('VALIDATION_ERROR');

    // Untrusted origin rejected
    const untrusted = (await handlers.get('poshak:reports:profit-loss')!(
      { sender: { id: 1 }, senderFrame: { url: 'https://evil.example', routingId: 10, parent: null } },
      { mode: 'TODAY' },
    )) as { ok: boolean; error?: { code: string } };
    expect(untrusted.ok).toBe(false);
    expect(untrusted.error?.code).toBe('FORBIDDEN_SENDER');

    // Logout / session invalidation immediately revokes access
    sessionStore.invalidateSession();
    const afterLogout = (await handlers.get('poshak:reports:profit-loss')!(trustedEvent, {
      mode: 'TODAY',
    })) as { ok: boolean; error?: { code: string } };
    expect(afterLogout.ok).toBe(false);
    expect(afterLogout.error?.code).toBe('UNAUTHORIZED');
  });

  it('renders ProfitLossView and DashboardWorkspace cleanly and validates period navigation & month drilldown helpers', () => {
    // Pure period helper assertions
    expect(addDaysYmd('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDaysYmd('2026-03-01', -1)).toBe('2026-02-28');
    expect(shiftMonth(2026, 12, 1)).toEqual({ year: 2027, month: 1 });
    expect(shiftMonth(2026, 1, -1)).toEqual({ year: 2025, month: 12 });
    expect(buildMonthDrilldownQuery(2026, 3)).toEqual({ mode: 'MONTH', year: 2026, month: 3 });
    expect(validateCustomDateRange('2026-12-10', '2026-12-01')).toContain('End date cannot be earlier');
    expect(validateCustomDateRange('2026-12-01', '2026-12-10')).toBeNull();

    // ProfitLossView SSR render
    const pnlHtml = renderToStaticMarkup(React.createElement(ProfitLossView));
    expect(pnlHtml).toContain('Profit &amp; Loss Reports');
    expect(pnlHtml).toContain('Daily');
    expect(pnlHtml).toContain('Weekly');
    expect(pnlHtml).toContain('Monthly');
    expect(pnlHtml).toContain('Yearly');
    expect(pnlHtml).toContain('Custom Range');
    expect(pnlHtml).toContain('Print P&amp;L (A4)');

    // DashboardWorkspace SSR render
    const dashHtml = renderToStaticMarkup(
      React.createElement(DashboardWorkspace, {
        info: null,
        health: { status: 'ready', databaseInitialized: true, dbPath: '/tmp/db', schemaReady: true },
        systemError: null,
        systemLoading: false,
        onRefreshSystem: () => undefined,
      }),
    );
    expect(dashHtml).toContain('Business Dashboard');
    expect(dashHtml).toContain('System &amp; Offline Storage Status');
  });
});
