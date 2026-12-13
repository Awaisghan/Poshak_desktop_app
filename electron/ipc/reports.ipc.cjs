const { BrowserWindow } = require('electron');
const { z } = require('zod');
const { getDatabase } = require('../db/client.cjs');
const {
  getProfitAndLossReport,
  getBusinessDashboard,
} = require('../services/reports.service.cjs');
const { getStockReport } = require('../services/stock-reports.service.cjs');
const {
  printProfitLossReport,
  printStockReport,
} = require('../services/receipt.service.cjs');

const PERIOD_MODES = [
  'TODAY',
  'YESTERDAY',
  'SINGLE_DATE',
  'THIS_WEEK',
  'PREVIOUS_WEEK',
  'THIS_MONTH',
  'PREVIOUS_MONTH',
  'MONTH',
  'THIS_YEAR',
  'PREVIOUS_YEAR',
  'YEAR',
  'CUSTOM',
];

function makePrintDeps(event) {
  return {
    getPrintersAsync: () => event.sender.getPrintersAsync(),
    createWindow: () =>
      new BrowserWindow({
        show: false,
        width: 794,
        height: 1123,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webSecurity: true,
        },
      }),
  };
}

const profitLossSchema = z
  .object({
    mode: z.enum(PERIOD_MODES).optional(),
    date: z.string().trim().max(20).optional(),
    year: z.number().int().min(2000).max(2100).optional(),
    month: z.number().int().min(1).max(12).optional(),
    fromDate: z.string().trim().max(20).optional(),
    toDate: z.string().trim().max(20).optional(),
  })
  .strict()
  .optional();

const printProfitLossSchema = z
  .object({
    mode: z.enum(PERIOD_MODES).optional(),
    date: z.string().trim().max(20).optional(),
    year: z.number().int().min(2000).max(2100).optional(),
    month: z.number().int().min(1).max(12).optional(),
    fromDate: z.string().trim().max(20).optional(),
    toDate: z.string().trim().max(20).optional(),
    printerName: z.string().trim().max(150).optional(),
  })
  .strict()
  .optional();

const stockReportSchema = z
  .object({
    designId: z.string().trim().min(1).optional(),
    categoryId: z.string().trim().min(1).optional(),
    search: z.string().trim().max(120).optional(),
    deadStockDays: z.number().int().min(1).max(3650).optional(),
  })
  .strict()
  .optional();

const printStockReportSchema = z
  .object({
    designId: z.string().trim().min(1).optional(),
    categoryId: z.string().trim().min(1).optional(),
    search: z.string().trim().max(120).optional(),
    deadStockDays: z.number().int().min(1).max(3650).optional(),
    printerName: z.string().trim().max(150).optional(),
  })
  .strict()
  .optional();

function registerReportsIpc(ctx) {
  const { registerIpc } = ctx;

  registerIpc('poshak:reports:profit-loss', { schema: profitLossSchema }, async (input) => {
    const { prisma } = getDatabase();
    return getProfitAndLossReport(prisma, input ?? {});
  });

  registerIpc('poshak:reports:dashboard', {}, async () => {
    const { prisma } = getDatabase();
    return getBusinessDashboard(prisma);
  });

  registerIpc(
    'poshak:reports:print-profit-loss',
    { schema: printProfitLossSchema },
    async (input, event) => {
      const { prisma } = getDatabase();
      return printProfitLossReport(prisma, input ?? {}, makePrintDeps(event));
    },
  );

  registerIpc('poshak:reports:stock', { schema: stockReportSchema }, async (input) => {
    const { prisma } = getDatabase();
    return getStockReport(prisma, input ?? {});
  });

  registerIpc(
    'poshak:reports:print-stock',
    { schema: printStockReportSchema },
    async (input, event) => {
      const { prisma } = getDatabase();
      return printStockReport(prisma, input ?? {}, makePrintDeps(event));
    },
  );
}

module.exports = { registerReportsIpc };
