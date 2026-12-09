const { BrowserWindow } = require('electron');
const { z } = require('zod');
const { getDatabase } = require('../db/client.cjs');
const {
  listVariantBarcodes,
  generateInternalBarcode,
  mapSupplierBarcode,
  setPrimaryBarcode,
  replaceBarcode,
  deactivateBarcode,
  lookupBarcode,
} = require('../services/barcodes.service.cjs');
const {
  listAvailablePrinters,
  printLabels,
} = require('../services/labels.service.cjs');

const listSchema = z
  .object({
    variantId: z.string().trim().min(1),
    includeInactive: z.boolean().optional(),
  })
  .strict();

const generateInternalSchema = z
  .object({
    variantId: z.string().trim().min(1),
    makePrimary: z.boolean().optional(),
    reason: z.string().trim().max(200).optional(),
  })
  .strict();

const mapSupplierSchema = z
  .object({
    variantId: z.string().trim().min(1),
    code: z.string().trim().min(1).max(64),
    symbology: z.enum(['EAN13', 'UPCA', 'EAN8', 'CODE39', 'CODE128']),
    makePrimary: z.boolean().optional(),
    reason: z.string().trim().max(200).optional(),
  })
  .strict();

const setPrimarySchema = z
  .object({
    barcodeId: z.string().trim().min(1),
    reason: z.string().trim().max(200).optional(),
  })
  .strict();

const replaceSchema = z
  .object({
    barcodeId: z.string().trim().min(1),
    mode: z.enum(['INTERNAL', 'SUPPLIER']).default('INTERNAL'),
    code: z.string().trim().max(64).optional(),
    symbology: z.enum(['EAN13', 'UPCA', 'EAN8', 'CODE39', 'CODE128']).optional(),
    reason: z.string().trim().min(1).max(200),
  })
  .strict();

const deactivateSchema = z
  .object({
    barcodeId: z.string().trim().min(1),
    reason: z.string().trim().min(1).max(200),
  })
  .strict();

const lookupSchema = z
  .object({
    code: z.string().trim().min(1).max(64),
  })
  .strict();

const printLabelsSchema = z
  .object({
    widthMm: z.number().int().min(20).max(120),
    heightMm: z.number().int().min(15).max(120),
    showPrice: z.boolean().default(true),
    printerName: z.string().trim().max(150).optional(),
    items: z
      .array(
        z
          .object({
            code: z.string().trim().min(1).max(64),
            symbology: z.enum(['CODE128', 'EAN13', 'UPCA', 'EAN8', 'CODE39']),
            productName: z.string().trim().min(1).max(120),
            designCode: z.string().trim().min(1).max(40),
            sizeName: z.string().trim().min(1).max(40),
            colorName: z.string().trim().min(1).max(40),
            sku: z.string().trim().min(1).max(48),
            priceDisplay: z.string().trim().max(40).optional(),
            copies: z.number().int().min(1).max(200).default(1),
            svgMarkup: z.string().min(1).max(65536),
          })
          .strict(),
      )
      .min(1)
      .max(50),
  })
  .strict();

/**
 * Registers Phase 2C barcode management and label printing IPC handlers.
 *
 * @param {{ registerIpc: ReturnType<import('../utils/ipc.cjs').createIpcRegistrar>['register'] }} ctx
 */
function registerBarcodesIpc(ctx) {
  const { registerIpc } = ctx;

  registerIpc('poshak:barcodes:list', { schema: listSchema }, async (input) => {
    const { prisma } = getDatabase();
    return listVariantBarcodes(prisma, input);
  });

  registerIpc('poshak:barcodes:generate-internal', { schema: generateInternalSchema }, async (input) => {
    const { prisma } = getDatabase();
    return generateInternalBarcode(prisma, input);
  });

  registerIpc('poshak:barcodes:map-supplier', { schema: mapSupplierSchema }, async (input) => {
    const { prisma } = getDatabase();
    return mapSupplierBarcode(prisma, input);
  });

  registerIpc('poshak:barcodes:set-primary', { schema: setPrimarySchema }, async (input) => {
    const { prisma } = getDatabase();
    return setPrimaryBarcode(prisma, input);
  });

  registerIpc('poshak:barcodes:replace', { schema: replaceSchema }, async (input) => {
    const { prisma } = getDatabase();
    return replaceBarcode(prisma, input);
  });

  registerIpc('poshak:barcodes:deactivate', { schema: deactivateSchema }, async (input) => {
    const { prisma } = getDatabase();
    return deactivateBarcode(prisma, input);
  });

  registerIpc('poshak:barcodes:lookup', { schema: lookupSchema }, async (input) => {
    const { prisma } = getDatabase();
    return lookupBarcode(prisma, input);
  });

  registerIpc('poshak:labels:printers', {}, async (_input, event) => {
    return listAvailablePrinters(event.sender);
  });

  registerIpc('poshak:labels:print', { schema: printLabelsSchema }, async (input, event) => {
    return printLabels(input, {
      getPrintersAsync: () => event.sender.getPrintersAsync(),
      createWindow: () =>
        new BrowserWindow({
          show: false,
          width: 420,
          height: 320,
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

module.exports = { registerBarcodesIpc };
