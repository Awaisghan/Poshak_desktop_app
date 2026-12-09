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
const { createVariant, updateVariant } = require('../../electron/services/variants.service.cjs');
const {
  validateSupplierBarcode,
  listVariantBarcodes,
  generateInternalBarcode,
  mapSupplierBarcode,
  setPrimaryBarcode,
  replaceBarcode,
  deactivateBarcode,
  lookupBarcode,
} = require('../../electron/services/barcodes.service.cjs');
const {
  validateSvgMarkup,
  buildLabelPrintHtml,
  printLabels,
} = require('../../electron/services/labels.service.cjs');

const PROJECT_MIGRATIONS_DIR = path.resolve('prisma/migrations');
const SAMPLE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><rect x="0" y="0" width="120" height="40" fill="#fff"/></svg>';

describe('electron/services/barcodes & labels (Phase 2C)', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await closeDatabase();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  async function setupVariantEnv() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-p2c-'));
    tempDirs.push(root);
    const imagesDir = path.join(root, 'images');
    fs.mkdirSync(imagesDir, { recursive: true });

    const conn = await initDatabase({
      dbFile: path.join(root, 'data', 'poshak.db'),
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir: path.join(root, 'backups'),
      appVersion: '0.2.2',
    });
    await seedDefaultSettings(conn.prisma);

    const cats = await listCategories(conn.prisma);
    const design = await createDesign(conn.prisma, imagesDir, {
      designCode: 'RS-101',
      name: 'Royal Embroidered Suit',
      categoryId: cats[0].id,
    });
    const sizeS = await createSize(conn.prisma, { name: 'Small', code: 'S', sortOrder: 1 });
    const sizeM = await createSize(conn.prisma, { name: 'Medium', code: 'M', sortOrder: 2 });
    const colorMaroon = await createColor(conn.prisma, { name: 'Maroon', code: 'MRN', hexCode: '#800000' });

    const variant = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: sizeS.id,
      colorId: colorMaroon.id,
      sellingPricePkr: '4500',
    });
    const variant2 = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: sizeM.id,
      colorId: colorMaroon.id,
      sellingPricePkr: '4800',
    });

    return { ...conn, variant, variant2 };
  }

  it('allocates PSK000000001 first, PSK000000002 second, and handles concurrent allocations without duplicates', async () => {
    const { prisma, variant, variant2 } = await setupVariantEnv();

    const first = await generateInternalBarcode(prisma, { variantId: variant.id });
    expect(first.code).toBe('PSK000000001');
    expect(first.type).toBe('INTERNAL_CODE128');
    expect(first.symbology).toBe('CODE128');
    expect(first.isPrimary).toBe(true);

    const second = await generateInternalBarcode(prisma, { variantId: variant2.id });
    expect(second.code).toBe('PSK000000002');

    // Concurrent allocations across the variants
    const concurrent = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        generateInternalBarcode(prisma, {
          variantId: idx % 2 === 0 ? variant.id : variant2.id,
          makePrimary: false,
        }),
      ),
    );

    const codes = concurrent.map((b) => b.code);
    expect(new Set(codes).size).toBe(8);
    expect(codes.sort()).toEqual([
      'PSK000000003',
      'PSK000000004',
      'PSK000000005',
      'PSK000000006',
      'PSK000000007',
      'PSK000000008',
      'PSK000000009',
      'PSK000000010',
    ]);
  });

  it('validates supplier barcodes per symbology (EAN13, UPCA, EAN8 check digits, CODE39, CODE128)', () => {
    // Valid GS1 check digits
    expect(validateSupplierBarcode('8901030895357', 'EAN13')).toBe('8901030895357');
    expect(validateSupplierBarcode('036000291452', 'UPCA')).toBe('036000291452');
    expect(validateSupplierBarcode('96385074', 'EAN8')).toBe('96385074');

    // Invalid check digits
    expect(() => validateSupplierBarcode('8901030895350', 'EAN13')).toThrow(/check digit/i);
    expect(() => validateSupplierBarcode('036000291450', 'UPCA')).toThrow(/check digit/i);
    expect(() => validateSupplierBarcode('96385070', 'EAN8')).toThrow(/check digit/i);

    // Code 39 rules (uppercase only, no * delimiters)
    expect(validateSupplierBarcode('SUP-39/01', 'CODE39')).toBe('SUP-39/01');
    expect(() => validateSupplierBarcode('sup-39', 'CODE39')).toThrow(/Code 39/i);
    expect(() => validateSupplierBarcode('*ABC*', 'CODE39')).toThrow(/Code 39/i);

    // Code 128 rules (4-48 non-whitespace printable ASCII)
    expect(validateSupplierBarcode('SUP-128-A1', 'CODE128')).toBe('SUP-128-A1');
    expect(() => validateSupplierBarcode('AB C', 'CODE128')).toThrow(/Code 128/i);

    // Reserved PSK prefix rejected for supplier mappings
    expect(() => validateSupplierBarcode('PSK000000001', 'CODE128')).toThrow(/reserved/i);
  });

  it('supports multiple supplier barcodes, retains symbology, enforces single primary, and auto-promotes on primary deactivation', async () => {
    const { prisma, variant } = await setupVariantEnv();

    const internal = await generateInternalBarcode(prisma, { variantId: variant.id });
    const ean = await mapSupplierBarcode(prisma, {
      variantId: variant.id,
      code: '8901030895357',
      symbology: 'EAN13',
      makePrimary: false,
    });
    const code39 = await mapSupplierBarcode(prisma, {
      variantId: variant.id,
      code: 'SUP-39-01',
      symbology: 'CODE39',
      makePrimary: true,
    });

    expect(ean.type).toBe('SUPPLIER_MAPPED');
    expect(ean.symbology).toBe('EAN13');
    expect(code39.isPrimary).toBe(true);

    // Deactivating current primary (code39) auto-promotes the most recently assigned eligible active barcode (ean)
    const deactResult = await deactivateBarcode(prisma, {
      barcodeId: code39.id,
      reason: 'Supplier changed tag',
    });
    expect(deactResult.deactivated.isActive).toBe(false);
    expect(deactResult.deactivated.isPrimary).toBe(false);
    expect(deactResult.promotedPrimary?.id).toBe(ean.id);
    expect(deactResult.promotedPrimary?.isPrimary).toBe(true);

    // Deactivate internal (non-primary)
    await deactivateBarcode(prisma, { barcodeId: internal.id, reason: 'No longer needed' });

    // Now ean is the ONLY active primary barcode -> deactivating it must be blocked
    await expect(
      deactivateBarcode(prisma, { barcodeId: ean.id, reason: 'Try removing last' }),
    ).rejects.toMatchObject({ code: 'BARCODE_CANNOT_DEACTIVATE_LAST_PRIMARY' });

    // Retired barcode code cannot be reused
    await expect(
      mapSupplierBarcode(prisma, {
        variantId: variant.id,
        code: 'SUP-39-01',
        symbology: 'CODE39',
      }),
    ).rejects.toMatchObject({ code: 'BARCODE_DUPLICATE' });

    // Set primary & replace workflow
    const replaced = await replaceBarcode(prisma, {
      barcodeId: ean.id,
      mode: 'INTERNAL',
      reason: 'Damaged supplier tag',
    });
    expect(replaced.deactivated.replacedByCode).toBe('PSK000000002');
    expect(replaced.replacement.code).toBe('PSK000000002');
    expect(replaced.replacement.isPrimary).toBe(true);

    const all = await listVariantBarcodes(prisma, { variantId: variant.id, includeInactive: true });
    expect(all.filter((b: { isActive: boolean; isPrimary: boolean }) => b.isActive && b.isPrimary)).toHaveLength(1);
  });

  it('returns accurate lookup states for active, deactivated, archived variant, and unknown barcodes', async () => {
    const { prisma, variant } = await setupVariantEnv();

    const unknown = await lookupBarcode(prisma, { code: '999999999999' });
    expect(unknown.status).toBe('UNKNOWN_BARCODE');

    const b1 = await generateInternalBarcode(prisma, { variantId: variant.id });
    const found = await lookupBarcode(prisma, { code: b1.code });
    expect(found.status).toBe('FOUND_ACTIVE');
    expect(found.variant?.sku).toBe(variant.sku);
    expect(found.barcode?.symbology).toBe('CODE128');

    const b2 = await mapSupplierBarcode(prisma, {
      variantId: variant.id,
      code: '036000291452',
      symbology: 'UPCA',
      makePrimary: false,
    });
    await setPrimaryBarcode(prisma, { barcodeId: b2.id });
    await deactivateBarcode(prisma, { barcodeId: b1.id, reason: 'Replaced' });

    const deactivatedLookup = await lookupBarcode(prisma, { code: b1.code });
    expect(deactivatedLookup.status).toBe('BARCODE_DEACTIVATED');

    await updateVariant(prisma, { id: variant.id, isActive: false });
    const archivedLookup = await lookupBarcode(prisma, { code: b2.code });
    expect(archivedLookup.status).toBe('VARIANT_ARCHIVED');
  });

  it('validates SVG payloads, embeds exact @page millimeter dimensions, and handles printer lifecycle outcomes', async () => {
    expect(() => validateSvgMarkup('<svg><script>alert(1)</script></svg>')).toThrow(/disallowed/i);
    expect(() => validateSvgMarkup('<svg onload="alert(1)"></svg>')).toThrow(/disallowed/i);

    const { html } = buildLabelPrintHtml({
      widthMm: 50,
      heightMm: 25,
      showPrice: true,
      items: [
        {
          code: 'PSK000000001',
          symbology: 'CODE128',
          productName: 'Royal Suit',
          designCode: 'RS-101',
          sizeName: 'Small',
          colorName: 'Maroon',
          sku: 'RS-101-S-MRN',
          priceDisplay: 'PKR 4,500',
          copies: 2,
          svgMarkup: SAMPLE_SVG,
        },
      ],
    });
    expect(html).toContain('size: 50mm 25mm;');
    expect(html).toContain('width: 50mm;');
    expect(html).toContain('height: 25mm;');

    const basePayload = {
      widthMm: 50,
      heightMm: 25,
      showPrice: true,
      items: [
        {
          code: 'PSK000000001',
          symbology: 'CODE128' as const,
          productName: 'Royal Suit',
          designCode: 'RS-101',
          sizeName: 'Small',
          colorName: 'Maroon',
          sku: 'RS-101-S-MRN',
          priceDisplay: 'PKR 4,500',
          copies: 1,
          svgMarkup: SAMPLE_SVG,
        },
      ],
    };

    // 1. Printer unavailable
    await expect(
      printLabels(basePayload, {
        getPrintersAsync: async () => [],
        createWindow: () => {
          throw new Error('should not create window');
        },
      }),
    ).rejects.toMatchObject({ code: 'PRINTER_UNAVAILABLE' });

    // 2. Cancelled print dialog ("Print job canceled")
    let closedCount = 0;
    const cancelRes = await printLabels(basePayload, {
      getPrintersAsync: async () => [{ name: 'TSC-TDP247', isDefault: true }],
      createWindow: () => ({
        isDestroyed: () => false,
        close: () => {
          closedCount += 1;
        },
        loadURL: async () => {},
        webContents: {
          print: (_opts: unknown, cb: (success: boolean, reason: string) => void) => {
            cb(false, 'Print job canceled');
          },
        },
      }),
    });
    expect(cancelRes.status).toBe('CANCELLED');
    expect(closedCount).toBe(1);

    // 3. Print failure
    await expect(
      printLabels(basePayload, {
        getPrintersAsync: async () => [{ name: 'TSC-TDP247', isDefault: true }],
        createWindow: () => ({
          isDestroyed: () => false,
          close: () => {
            closedCount += 1;
          },
          loadURL: async () => {},
          webContents: {
            print: (_opts: unknown, cb: (success: boolean, reason: string) => void) => {
              cb(false, 'Print job failed');
            },
          },
        }),
      }),
    ).rejects.toMatchObject({ code: 'PRINT_FAILED' });
    expect(closedCount).toBe(2);

    // 4. Successful print invocation + overlapping job guard
    let releasePendingPrint: (() => void) | null = null;
    const firstJob = printLabels(basePayload, {
      getPrintersAsync: async () => [{ name: 'TSC-TDP247', isDefault: true }],
      createWindow: () => ({
        isDestroyed: () => false,
        close: () => {
          closedCount += 1;
        },
        loadURL: async () => {},
        webContents: {
          print: (_opts: unknown, cb: (success: boolean, reason: string) => void) => {
            releasePendingPrint = () => cb(true, '');
          },
        },
      }),
    });

    // Wait a tick so firstJob enters print callback
    await new Promise((r) => setTimeout(r, 15));

    await expect(
      printLabels(basePayload, {
        getPrintersAsync: async () => [{ name: 'TSC-TDP247', isDefault: true }],
        createWindow: () => {
          throw new Error('should not open overlapping window');
        },
      }),
    ).rejects.toMatchObject({ code: 'PRINT_IN_PROGRESS' });

    releasePendingPrint?.();
    const okRes = await firstJob;
    expect(okRes.status).toBe('PRINTED');
    expect(okRes.printedCount).toBe(1);
    expect(closedCount).toBe(3);
  });
});
