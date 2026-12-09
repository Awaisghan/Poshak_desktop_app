const crypto = require('crypto');
const path = require('path');
const { Readable } = require('stream');
const ExcelJS = require('exceljs');
const { z } = require('zod');
const { AppError } = require('../utils/errors.cjs');
const { parsePkrToPaisa, formatPaisaToPkr } = require('../utils/currency.cjs');
const { recordAudit } = require('./audit.service.cjs');
const {
  requireActor,
  runStockTxWithRetry,
  createBatchWithMovement,
} = require('./inventory.service.cjs');

const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_IMPORT_ROWS = 5000;

function cellToTrimmedString(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') {
    if ('text' in val && val.text !== undefined) return String(val.text).trim();
    if ('result' in val && val.result !== undefined) return String(val.result).trim();
    if (Array.isArray(val.richText)) {
      return val.richText.map((part) => String(part.text ?? '')).join('').trim();
    }
  }
  return String(val).trim();
}

function parseCostUnknownFlag(raw) {
  if (typeof raw === 'boolean') return raw;
  const s = cellToTrimmedString(raw).toLowerCase();
  if (!s || s === 'false' || s === '0' || s === 'no') return false;
  if (s === 'true' || s === '1' || s === 'yes') return true;
  throw new AppError(
    'INVALID_COST_UNKNOWN_FLAG',
    `Invalid cost_unknown value "${s}". Use true/false or leave blank.`,
  );
}

function normalizeHeaderName(raw) {
  return cellToTrimmedString(raw)
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

/**
 * Parses an uploaded .xlsx or .csv buffer safely with ExcelJS under strict size/row bounds.
 *
 * @param {string} fileName
 * @param {Buffer} buffer
 */
async function parseSpreadsheetRows(fileName, buffer) {
  const ext = path.extname(String(fileName || '')).toLowerCase();
  if (ext !== '.xlsx' && ext !== '.csv') {
    throw new AppError('INVALID_FILE_TYPE', 'Only .xlsx and .csv files are supported for opening stock import.');
  }

  const workbook = new ExcelJS.Workbook();
  let worksheet;

  try {
    if (ext === '.xlsx') {
      await workbook.xlsx.load(buffer);
      worksheet = workbook.worksheets[0];
    } else {
      worksheet = await workbook.csv.read(Readable.from(buffer));
    }
  } catch {
    throw new AppError('MALFORMED_SPREADSHEET', 'Could not read the spreadsheet file. Ensure it is a valid .xlsx or .csv.');
  }

  if (!worksheet || worksheet.rowCount < 2) {
    throw new AppError('EMPTY_IMPORT_FILE', 'The spreadsheet contains no data rows.');
  }

  const headerRow = worksheet.getRow(1);
  const colIndex = {};
  headerRow.eachCell((cell, colNumber) => {
    const key = normalizeHeaderName(cell.value);
    if (key) colIndex[key] = colNumber;
  });

  if (!colIndex.barcode && !colIndex.sku) {
    throw new AppError(
      'INVALID_HEADERS',
      'Spreadsheet must include a "barcode" or "sku" column header.',
    );
  }
  if (!colIndex.quantity) {
    throw new AppError('INVALID_HEADERS', 'Spreadsheet must include a "quantity" column header.');
  }
  if (!colIndex.cost_per_unit_pkr) {
    throw new AppError(
      'INVALID_HEADERS',
      'Spreadsheet must include a "cost_per_unit_pkr" column header.',
    );
  }

  const rawRows = [];
  for (let r = 2; r <= worksheet.rowCount; r += 1) {
    const row = worksheet.getRow(r);
    const barcode = colIndex.barcode ? cellToTrimmedString(row.getCell(colIndex.barcode).value) : '';
    const sku = colIndex.sku ? cellToTrimmedString(row.getCell(colIndex.sku).value) : '';
    const quantityRaw = cellToTrimmedString(row.getCell(colIndex.quantity).value);
    const costRaw = cellToTrimmedString(row.getCell(colIndex.cost_per_unit_pkr).value);
    const costUnknownRaw = colIndex.cost_unknown ? row.getCell(colIndex.cost_unknown).value : '';
    const notes = colIndex.notes ? cellToTrimmedString(row.getCell(colIndex.notes).value) : '';

    if (!barcode && !sku && !quantityRaw && !costRaw && !cellToTrimmedString(costUnknownRaw) && !notes) {
      continue;
    }

    if (rawRows.length >= MAX_IMPORT_ROWS) {
      throw new AppError(
        'IMPORT_ROW_LIMIT_EXCEEDED',
        `Import file exceeds the maximum of ${MAX_IMPORT_ROWS} rows per batch.`,
      );
    }

    rawRows.push({
      rowNumber: r,
      barcode,
      sku,
      quantityRaw,
      costRaw,
      costUnknownRaw,
      notes,
    });
  }

  if (rawRows.length === 0) {
    throw new AppError('EMPTY_IMPORT_FILE', 'The spreadsheet contains no non-empty data rows.');
  }

  return rawRows;
}

function decodeBase64File(fileBase64) {
  const clean = String(fileBase64 ?? '').replace(/^data:[^;]+;base64,/, '').trim();
  if (!clean) {
    throw new AppError('VALIDATION_ERROR', 'Import file content is empty.');
  }
  const buffer = Buffer.from(clean, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_IMPORT_FILE_BYTES) {
    throw new AppError(
      'FILE_TOO_LARGE',
      `Import file must be non-empty and under ${MAX_IMPORT_FILE_BYTES / (1024 * 1024)} MB.`,
    );
  }
  const fileSha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  return { buffer, fileSha256 };
}

/**
 * Validates parsed spreadsheet rows against the database (read-only or inside transaction).
 */
async function validateOpeningStockRows(db, fileName, fileBase64) {
  const { buffer, fileSha256 } = decodeBase64File(fileBase64);

  const existingFile = await db.openingStockImport.findUnique({
    where: { fileSha256 },
    select: { id: true, fileName: true, createdAt: true },
  });

  const importCount = await db.openingStockImport.count();
  const isInitialized = importCount > 0;

  const rawRows = await parseSpreadsheetRows(fileName, buffer);

  const barcodeCodes = [...new Set(rawRows.map((r) => r.barcode).filter(Boolean))];
  const skuCodes = [...new Set(rawRows.map((r) => r.sku).filter(Boolean))];

  const [barcodes, variants] = await Promise.all([
    barcodeCodes.length > 0
      ? db.barcode.findMany({
          where: { code: { in: barcodeCodes } },
          include: {
            variant: {
              include: {
                design: { select: { designCode: true, name: true, isActive: true } },
                size: { select: { name: true } },
                color: { select: { name: true } },
              },
            },
          },
        })
      : [],
    skuCodes.length > 0
      ? db.productVariant.findMany({
          where: { sku: { in: skuCodes } },
          include: {
            design: { select: { designCode: true, name: true, isActive: true } },
            size: { select: { name: true } },
            color: { select: { name: true } },
          },
        })
      : [],
  ]);

  const barcodeMap = new Map(barcodes.map((b) => [b.code, b]));
  const skuMap = new Map(variants.map((v) => [v.sku, v]));

  // Find variants that already have an OPENING_STOCK batch
  const resolvedIds = [
    ...new Set([
      ...barcodes.map((b) => b.variantId),
      ...variants.map((v) => v.id),
    ]),
  ];
  const existingOpeningBatches =
    resolvedIds.length > 0
      ? await db.stockBatch.findMany({
          where: { variantId: { in: resolvedIds }, sourceType: 'OPENING_STOCK' },
          select: { variantId: true },
          distinct: ['variantId'],
        })
      : [];
  const hasOpeningSet = new Set(existingOpeningBatches.map((b) => b.variantId));

  const seenVariantIds = new Map();
  const validRows = [];
  const errorRows = [];
  let totalUnits = 0;
  let knownCostTotalPaisa = 0n;
  let unknownCostUnits = 0;
  let variantsWithExistingOpeningStock = 0;

  for (const row of rawRows) {
    try {
      // 1. Resolve variant from barcode and/or sku
      let resolvedVariant = null;
      if (row.barcode) {
        const bc = barcodeMap.get(row.barcode);
        if (!bc) {
          throw new AppError('UNKNOWN_BARCODE', `Unknown barcode "${row.barcode}".`);
        }
        if (!bc.isActive) {
          throw new AppError('BARCODE_DEACTIVATED', `Barcode "${row.barcode}" is deactivated.`);
        }
        resolvedVariant = bc.variant;
      }

      if (row.sku) {
        const vBySku = skuMap.get(row.sku);
        if (!vBySku) {
          throw new AppError('UNKNOWN_SKU', `Unknown SKU "${row.sku}".`);
        }
        if (resolvedVariant && resolvedVariant.id !== vBySku.id) {
          throw new AppError(
            'BARCODE_SKU_MISMATCH',
            `Barcode "${row.barcode}" and SKU "${row.sku}" belong to different variants.`,
          );
        }
        resolvedVariant = vBySku;
      }

      if (!resolvedVariant) {
        throw new AppError('MISSING_IDENTIFIER', 'Row must provide a barcode or SKU.');
      }

      if (!resolvedVariant.isActive || !resolvedVariant.design.isActive) {
        throw new AppError('VARIANT_ARCHIVED', `Variant "${resolvedVariant.sku}" is archived.`);
      }

      // 2. Reject duplicate variant within the same import file
      if (seenVariantIds.has(resolvedVariant.id)) {
        const firstRow = seenVariantIds.get(resolvedVariant.id);
        throw new AppError(
          'DUPLICATE_IMPORT_ROW',
          `Duplicate variant "${resolvedVariant.sku}" (already listed on row ${firstRow}).`,
        );
      }
      seenVariantIds.set(resolvedVariant.id, row.rowNumber);

      // 3. Validate positive integer quantity
      if (!/^\d+$/.test(row.quantityRaw)) {
        throw new AppError('INVALID_QUANTITY', `Quantity "${row.quantityRaw}" must be a positive whole number.`);
      }
      const quantity = Number(row.quantityRaw);
      if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 100000) {
        throw new AppError('INVALID_QUANTITY', 'Quantity must be between 1 and 100,000.');
      }

      // 4. Exact cost validation
      const costUnknown = parseCostUnknownFlag(row.costUnknownRaw);
      let costStatus = 'KNOWN';
      let costPerUnitPaisa = null;

      if (costUnknown) {
        if (row.costRaw !== '') {
          throw new AppError(
            'CONFLICTING_COST_FIELDS',
            'cost_per_unit_pkr must be blank when cost_unknown is true.',
          );
        }
        costStatus = 'UNKNOWN';
        unknownCostUnits += quantity;
      } else {
        if (row.costRaw === '') {
          throw new AppError(
            'MISSING_PURCHASE_COST',
            'cost_per_unit_pkr is required when cost_unknown is not true (never assumed zero).',
          );
        }
        costPerUnitPaisa = parsePkrToPaisa(row.costRaw, { allowNegative: false });
        knownCostTotalPaisa += BigInt(quantity) * costPerUnitPaisa;
      }

      if (row.notes.length > 300) {
        throw new AppError('VALIDATION_ERROR', 'Notes exceed 300 characters.');
      }

      const alreadyHasOpeningStock = hasOpeningSet.has(resolvedVariant.id);
      if (alreadyHasOpeningStock) {
        variantsWithExistingOpeningStock += 1;
      }

      totalUnits += quantity;
      validRows.push({
        rowNumber: row.rowNumber,
        variantId: resolvedVariant.id,
        sku: resolvedVariant.sku,
        designCode: resolvedVariant.design.designCode,
        designName: resolvedVariant.design.name,
        sizeName: resolvedVariant.size.name,
        colorName: resolvedVariant.color.name,
        barcode: row.barcode || null,
        quantity,
        costStatus,
        costPerUnitPaisa: costPerUnitPaisa !== null ? costPerUnitPaisa.toString() : null,
        costPerUnitDisplay:
          costStatus === 'KNOWN' && costPerUnitPaisa !== null
            ? formatPaisaToPkr(costPerUnitPaisa)
            : 'Unknown',
        notes: row.notes || null,
        alreadyHasOpeningStock,
      });
    } catch (err) {
      errorRows.push({
        rowNumber: row.rowNumber,
        barcode: row.barcode || null,
        sku: row.sku || null,
        code: err instanceof AppError ? err.code : 'VALIDATION_ERROR',
        message: err instanceof AppError ? err.message : 'Invalid row data.',
      });
    }
  }

  return {
    fileName,
    fileSha256,
    duplicateFile: existingFile
      ? {
          id: existingFile.id,
          fileName: existingFile.fileName,
          createdAt: existingFile.createdAt.toISOString(),
        }
      : null,
    isInitialized,
    variantsWithExistingOpeningStock,
    totalDataRows: rawRows.length,
    validRows,
    errorRows,
    summary: {
      totalValidRows: validRows.length,
      totalErrorRows: errorRows.length,
      totalUnits,
      knownCostTotalPaisa: knownCostTotalPaisa.toString(),
      knownCostTotalDisplay: formatPaisaToPkr(knownCostTotalPaisa),
      unknownCostUnits,
    },
  };
}

async function getOpeningStockStatus(prisma) {
  const count = await prisma.openingStockImport.count();
  const last =
    count > 0
      ? await prisma.openingStockImport.findFirst({
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        })
      : null;

  return {
    isInitialized: count > 0,
    importCount: count,
    lastImport: last
      ? {
          id: last.id,
          fileName: last.fileName,
          importKind: last.importKind,
          totalRows: last.totalRows,
          totalUnits: last.totalUnits,
          knownCostTotalPaisa: last.knownCostTotalPaisa.toString(),
          knownCostTotalDisplay: formatPaisaToPkr(last.knownCostTotalPaisa),
          unknownCostUnits: last.unknownCostUnits,
          actorName: last.actorName,
          createdAt: last.createdAt.toISOString(),
        }
      : null,
  };
}

const previewSchema = z.object({
  fileName: z.string().trim().min(1).max(200),
  fileBase64: z.string().min(1),
});

async function previewOpeningStockImport(prisma, input) {
  const parsed = previewSchema.parse(input);
  return validateOpeningStockRows(prisma, parsed.fileName, parsed.fileBase64);
}

const commitSchema = z.object({
  fileName: z.string().trim().min(1).max(200),
  fileBase64: z.string().min(1),
  confirmExceptionalSecondImport: z.boolean().optional().default(false),
  confirmDuplicateVariantSupplement: z.boolean().optional().default(false),
  reason: z.string().trim().max(250).optional(),
});

async function commitOpeningStockImport(prisma, input, actor) {
  const validActor = requireActor(actor);
  const parsed = commitSchema.parse(input);

  return runStockTxWithRetry(() =>
    prisma.$transaction(async (tx) => {
      const validation = await validateOpeningStockRows(tx, parsed.fileName, parsed.fileBase64);

      if (validation.duplicateFile) {
        throw new AppError(
          'DUPLICATE_IMPORT_FILE',
          `This exact file was already imported on ${new Date(validation.duplicateFile.createdAt).toLocaleString()}.`,
        );
      }

      if (validation.errorRows.length > 0 || validation.validRows.length === 0) {
        throw new AppError(
          'IMPORT_VALIDATION_FAILED',
          `Cannot commit opening stock import with ${validation.errorRows.length} invalid row(s).`,
        );
      }

      if (validation.isInitialized) {
        if (!parsed.confirmExceptionalSecondImport || !parsed.reason?.trim()) {
          throw new AppError(
            'OPENING_STOCK_ALREADY_INITIALIZED',
            'Opening stock has already been initialized. Use Stock In for new arrivals, or explicitly confirm an exceptional supplemental opening import with a reason.',
          );
        }
        if (
          validation.variantsWithExistingOpeningStock > 0 &&
          !parsed.confirmDuplicateVariantSupplement
        ) {
          throw new AppError(
            'DUPLICATE_OPENING_VARIANT_CONFIRMATION_REQUIRED',
            `${validation.variantsWithExistingOpeningStock} variant(s) already have opening stock batches. Confirm supplementing those variants explicitly to avoid double-counting.`,
          );
        }
      }

      const importKind = validation.isInitialized ? 'EXCEPTIONAL_SUPPLEMENT' : 'INITIAL';
      const importRecord = await tx.openingStockImport.create({
        data: {
          fileName: validation.fileName,
          fileSha256: validation.fileSha256,
          importKind,
          totalRows: validation.validRows.length,
          totalUnits: validation.summary.totalUnits,
          knownCostTotalPaisa: BigInt(validation.summary.knownCostTotalPaisa),
          unknownCostUnits: validation.summary.unknownCostUnits,
          reason: parsed.reason?.trim() || null,
          actorId: validActor.actorId,
          actorName: validActor.actorName,
        },
      });

      for (const row of validation.validRows) {
        await createBatchWithMovement(tx, {
          variantId: row.variantId,
          sourceType: 'OPENING_STOCK',
          movementType: 'OPENING_STOCK',
          quantity: row.quantity,
          costStatus: row.costStatus,
          costPerUnitPaisa: row.costPerUnitPaisa !== null ? BigInt(row.costPerUnitPaisa) : null,
          reason:
            importKind === 'INITIAL'
              ? `Opening stock import (${validation.fileName})`
              : `Exceptional opening stock import: ${parsed.reason}`,
          sourceRef: validation.fileName,
          importBatchId: importRecord.id,
          referenceType: 'OPENING_IMPORT',
          referenceId: importRecord.id,
          notes: row.notes,
          actor: validActor,
        });
      }

      await recordAudit(tx, {
        actorId: validActor.actorId,
        actorName: validActor.actorName,
        action: 'INVENTORY_OPENING_STOCK_IMPORT',
        entityType: 'OpeningStockImport',
        entityId: importRecord.id,
        after: {
          fileName: importRecord.fileName,
          fileSha256: importRecord.fileSha256,
          importKind,
          totalRows: importRecord.totalRows,
          totalUnits: importRecord.totalUnits,
          knownCostTotalPaisa: importRecord.knownCostTotalPaisa.toString(),
          unknownCostUnits: importRecord.unknownCostUnits,
          reason: importRecord.reason,
        },
      });

      return {
        importId: importRecord.id,
        importKind,
        totalRows: importRecord.totalRows,
        totalUnits: importRecord.totalUnits,
        knownCostTotalPaisa: importRecord.knownCostTotalPaisa.toString(),
        knownCostTotalDisplay: formatPaisaToPkr(importRecord.knownCostTotalPaisa),
        unknownCostUnits: importRecord.unknownCostUnits,
      };
    }),
  );
}

module.exports = {
  MAX_IMPORT_FILE_BYTES,
  MAX_IMPORT_ROWS,
  getOpeningStockStatus,
  previewOpeningStockImport,
  commitOpeningStockImport,
};
