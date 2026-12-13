const { z } = require('zod');
const { formatPaisaToPkr } = require('../utils/currency.cjs');
const { getGlobalLowStockThreshold } = require('./inventory.service.cjs');
const { getBusinessTimezone } = require('./reports.service.cjs');

const stockReportQuerySchema = z.object({
  designId: z.string().trim().min(1).optional(),
  categoryId: z.string().trim().min(1).optional(),
  search: z.string().trim().max(120).optional(),
  deadStockDays: z.number().int().min(1).max(3650).optional().default(60),
});

/**
 * Generates the comprehensive read-only Stock & Valuation Report:
 *  - Summary KPIs (Total Units, Known FIFO Cost Valuation, Unknown-Cost Units, Retail Value, Low/Out-of-Stock, Dead Stock Value, Quarantined Damaged Units)
 *  - Valuation by Category
 *  - Full Stock Valuation rows (variant-level)
 *  - Unknown-Cost Batches list (never converting UNKNOWN into 0)
 *  - Low-Stock & Out-of-Stock variants list
 *  - Dead Stock variants list (no sale within `deadStockDays` and oldest remaining batch >= `deadStockDays` old)
 */
async function getStockReport(prisma, input = {}, opts = {}) {
  const parsed = stockReportQuerySchema.parse(input ?? {});
  const now = opts.now instanceof Date ? opts.now : new Date();
  const timeZone = await getBusinessTimezone(prisma);
  const deadCutoffMs = now.getTime() - parsed.deadStockDays * 24 * 60 * 60 * 1000;

  const [globalThreshold, availableDesigns, variants, batches, saleItems, quarantinedAgg] = await Promise.all([
    getGlobalLowStockThreshold(prisma),
    prisma.productDesign.findMany({
      where: { isActive: true },
      select: { id: true, name: true, designCode: true },
      orderBy: [{ name: 'asc' }, { designCode: 'asc' }],
    }),
    prisma.productVariant.findMany({
      where: {
        isActive: true,
        design: {
          isActive: true,
          ...(parsed.designId ? { id: parsed.designId } : {}),
          ...(parsed.categoryId ? { categoryId: parsed.categoryId } : {}),
        },
        ...(parsed.search
          ? {
              OR: [
                { sku: { contains: parsed.search } },
                { design: { name: { contains: parsed.search } } },
                { design: { designCode: { contains: parsed.search } } },
              ],
            }
          : {}),
      },
      include: {
        design: {
          select: {
            id: true,
            name: true,
            designCode: true,
            categoryId: true,
            category: { select: { id: true, name: true } },
          },
        },
        size: { select: { name: true, code: true } },
        color: { select: { name: true, code: true } },
      },
      orderBy: [{ sku: 'asc' }, { id: 'asc' }],
    }),
    prisma.stockBatch.findMany({
      where: { remainingQty: { gt: 0 } },
      orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        variantId: true,
        sourceType: true,
        sourceRef: true,
        receivedQty: true,
        remainingQty: true,
        costStatus: true,
        costPerUnitPaisa: true,
        receivedAt: true,
      },
    }),
    prisma.saleItem.findMany({
      where: { sale: { status: 'COMPLETED' } },
      select: {
        variantId: true,
        sale: { select: { soldAt: true } },
      },
    }),
    prisma.damagedStockRecord.aggregate({
      where: { status: 'QUARANTINED' },
      _sum: { quantity: true, knownCostPaisa: true },
    }),
  ]);

  // Index latest completed sale date per variant
  const lastSoldAtByVariant = new Map();
  for (const si of saleItems) {
    const prev = lastSoldAtByVariant.get(si.variantId);
    const soldAt = si.sale.soldAt;
    if (!prev || soldAt > prev) {
      lastSoldAtByVariant.set(si.variantId, soldAt);
    }
  }

  // Group positive remaining batches by variantId
  const batchesByVariant = new Map();
  for (const b of batches) {
    const arr = batchesByVariant.get(b.variantId);
    if (arr) {
      arr.push(b);
    } else {
      batchesByVariant.set(b.variantId, [b]);
    }
  }

  let totalStockUnits = 0;
  let totalKnownCostUnits = 0;
  let totalUnknownCostUnits = 0;
  let totalFifoCostValuationPaisa = 0n;
  let totalRetailValuationPaisa = 0n;
  let lowStockCount = 0;
  let outOfStockCount = 0;
  let deadStockUnits = 0;
  let deadStockFifoValuePaisa = 0n;

  const categoryMap = new Map();
  const designMap = new Map();
  const valuationRows = [];
  const unknownCostBatches = [];
  const lowStockItems = [];
  const deadStockItems = [];

  for (const v of variants) {
    const vBatches = batchesByVariant.get(v.id) ?? [];
    let qty = 0;
    let knownUnits = 0;
    let unknownUnits = 0;
    let fifoCostPaisa = 0n;
    let oldestBatchReceivedAt = null;

    for (const b of vBatches) {
      qty += b.remainingQty;
      if (!oldestBatchReceivedAt || b.receivedAt < oldestBatchReceivedAt) {
        oldestBatchReceivedAt = b.receivedAt;
      }
      if (b.costStatus === 'KNOWN' && b.costPerUnitPaisa !== null) {
        knownUnits += b.remainingQty;
        fifoCostPaisa += BigInt(b.remainingQty) * b.costPerUnitPaisa;
      } else {
        unknownUnits += b.remainingQty;
        unknownCostBatches.push({
          batchId: b.id,
          variantId: v.id,
          sku: v.sku,
          designName: v.design.name,
          categoryName: v.design.category.name,
          sizeName: v.size.name,
          colorName: v.color.name,
          sourceType: b.sourceType,
          sourceRef: b.sourceRef ?? null,
          receivedQty: b.receivedQty,
          remainingQty: b.remainingQty,
          receivedAt: b.receivedAt.toISOString(),
        });
      }
    }

    const retailValuePaisa = BigInt(qty) * v.sellingPricePaisa;
    const threshold = v.lowStockThreshold ?? globalThreshold;
    const isOutOfStock = qty === 0;
    const isLowStock = qty <= threshold;

    totalStockUnits += qty;
    totalKnownCostUnits += knownUnits;
    totalUnknownCostUnits += unknownUnits;
    totalFifoCostValuationPaisa += fifoCostPaisa;
    totalRetailValuationPaisa += retailValuePaisa;

    // Category rollup
    const catId = v.design.category.id;
    const catPrev = categoryMap.get(catId) ?? {
      categoryId: catId,
      categoryName: v.design.category.name,
      variantCount: 0,
      totalUnits: 0,
      unknownCostUnits: 0,
      fifoCostValuationPaisa: 0n,
      retailValuationPaisa: 0n,
    };
    catPrev.variantCount += 1;
    catPrev.totalUnits += qty;
    catPrev.unknownCostUnits += unknownUnits;
    catPrev.fifoCostValuationPaisa += fifoCostPaisa;
    catPrev.retailValuationPaisa += retailValuePaisa;
    categoryMap.set(catId, catPrev);

    // Design rollup
    const desId = v.design.id;
    const desPrev = designMap.get(desId) ?? {
      designId: desId,
      designName: v.design.name,
      designCode: v.design.designCode,
      categoryName: v.design.category.name,
      variantCount: 0,
      totalUnits: 0,
      unknownCostUnits: 0,
      fifoCostValuationPaisa: 0n,
      retailValuationPaisa: 0n,
    };
    desPrev.variantCount += 1;
    desPrev.totalUnits += qty;
    desPrev.unknownCostUnits += unknownUnits;
    desPrev.fifoCostValuationPaisa += fifoCostPaisa;
    desPrev.retailValuationPaisa += retailValuePaisa;
    designMap.set(desId, desPrev);

    const lastSoldAt = lastSoldAtByVariant.get(v.id) ?? null;

    valuationRows.push({
      variantId: v.id,
      sku: v.sku,
      designName: v.design.name,
      designCode: v.design.designCode,
      categoryName: v.design.category.name,
      sizeName: v.size.name,
      colorName: v.color.name,
      sellingPricePaisa: v.sellingPricePaisa.toString(),
      sellingPriceDisplay: formatPaisaToPkr(v.sellingPricePaisa),
      totalUnits: qty,
      knownCostUnits: knownUnits,
      unknownCostUnits: unknownUnits,
      fifoCostValuationPaisa: fifoCostPaisa.toString(),
      fifoCostValuationDisplay: formatPaisaToPkr(fifoCostPaisa),
      retailValuationPaisa: retailValuePaisa.toString(),
      retailValuationDisplay: formatPaisaToPkr(retailValuePaisa),
      lowStockThreshold: threshold,
      status: isOutOfStock ? 'OUT_OF_STOCK' : isLowStock ? 'LOW_STOCK' : 'HEALTHY',
      lastSoldAt: lastSoldAt ? lastSoldAt.toISOString() : null,
    });

    if (isOutOfStock) outOfStockCount += 1;
    if (isLowStock) {
      lowStockCount += 1;
      lowStockItems.push({
        variantId: v.id,
        sku: v.sku,
        designName: v.design.name,
        categoryName: v.design.category.name,
        sizeName: v.size.name,
        colorName: v.color.name,
        remainingQty: qty,
        threshold,
        severity: isOutOfStock ? 'OUT_OF_STOCK' : 'LOW_STOCK',
        sellingPriceDisplay: formatPaisaToPkr(v.sellingPricePaisa),
      });
    }

    // Dead Stock check: has positive stock AND reference activity date (lastSoldAt or oldestBatchReceivedAt) is older than deadCutoffMs
    if (qty > 0 && oldestBatchReceivedAt) {
      const lastActivityDate = lastSoldAt ?? oldestBatchReceivedAt;
      if (lastActivityDate.getTime() <= deadCutoffMs) {
        const daysIdle = Math.floor((now.getTime() - lastActivityDate.getTime()) / (24 * 60 * 60 * 1000));
        deadStockUnits += qty;
        deadStockFifoValuePaisa += fifoCostPaisa;
        deadStockItems.push({
          variantId: v.id,
          sku: v.sku,
          designName: v.design.name,
          categoryName: v.design.category.name,
          sizeName: v.size.name,
          colorName: v.color.name,
          remainingQty: qty,
          unknownCostUnits: unknownUnits,
          fifoCostValuationPaisa: fifoCostPaisa.toString(),
          fifoCostValuationDisplay: formatPaisaToPkr(fifoCostPaisa),
          retailValuationDisplay: formatPaisaToPkr(retailValuePaisa),
          lastSoldAt: lastSoldAt ? lastSoldAt.toISOString() : null,
          oldestBatchReceivedAt: oldestBatchReceivedAt.toISOString(),
          daysIdle,
        });
      }
    }
  }

  const byCategory = Array.from(categoryMap.values())
    .sort((a, b) =>
      b.fifoCostValuationPaisa > a.fifoCostValuationPaisa
        ? 1
        : b.fifoCostValuationPaisa < a.fifoCostValuationPaisa
          ? -1
          : 0,
    )
    .map((c) => ({
      categoryId: c.categoryId,
      categoryName: c.categoryName,
      variantCount: c.variantCount,
      totalUnits: c.totalUnits,
      unknownCostUnits: c.unknownCostUnits,
      fifoCostValuationPaisa: c.fifoCostValuationPaisa.toString(),
      fifoCostValuationDisplay: formatPaisaToPkr(c.fifoCostValuationPaisa),
      retailValuationPaisa: c.retailValuationPaisa.toString(),
      retailValuationDisplay: formatPaisaToPkr(c.retailValuationPaisa),
    }));

  const byDesign = Array.from(designMap.values())
    .sort((a, b) =>
      b.fifoCostValuationPaisa > a.fifoCostValuationPaisa
        ? 1
        : b.fifoCostValuationPaisa < a.fifoCostValuationPaisa
          ? -1
          : a.designName.localeCompare(b.designName),
    )
    .map((d) => ({
      designId: d.designId,
      designName: d.designName,
      designCode: d.designCode,
      categoryName: d.categoryName,
      variantCount: d.variantCount,
      totalUnits: d.totalUnits,
      unknownCostUnits: d.unknownCostUnits,
      fifoCostValuationPaisa: d.fifoCostValuationPaisa.toString(),
      fifoCostValuationDisplay: formatPaisaToPkr(d.fifoCostValuationPaisa),
      retailValuationPaisa: d.retailValuationPaisa.toString(),
      retailValuationDisplay: formatPaisaToPkr(d.retailValuationPaisa),
    }));

  // Sort low stock: out-of-stock first, then lowest remaining qty
  lowStockItems.sort((a, b) => a.remainingQty - b.remainingQty || a.sku.localeCompare(b.sku));
  // Sort dead stock: longest idle first
  deadStockItems.sort((a, b) => b.daysIdle - a.daysIdle || a.sku.localeCompare(b.sku));

  const quarantinedUnits = quarantinedAgg._sum.quantity ?? 0;
  const quarantinedCostPaisa = quarantinedAgg._sum.knownCostPaisa ?? 0n;

  return {
    timeZone,
    deadStockDays: parsed.deadStockDays,
    globalLowStockThreshold: globalThreshold,
    generatedAt: now.toISOString(),
    summary: {
      activeVariantCount: variants.length,
      totalStockUnits,
      totalKnownCostUnits,
      totalUnknownCostUnits,
      fifoCostValuationPaisa: totalFifoCostValuationPaisa.toString(),
      fifoCostValuationDisplay: formatPaisaToPkr(totalFifoCostValuationPaisa),
      retailValuationPaisa: totalRetailValuationPaisa.toString(),
      retailValuationDisplay: formatPaisaToPkr(totalRetailValuationPaisa),
      lowStockCount,
      outOfStockCount,
      deadStockVariantCount: deadStockItems.length,
      deadStockUnits,
      deadStockFifoValuePaisa: deadStockFifoValuePaisa.toString(),
      deadStockFifoValueDisplay: formatPaisaToPkr(deadStockFifoValuePaisa),
      quarantinedDamagedUnits: quarantinedUnits,
      quarantinedDamagedCostPaisa: quarantinedCostPaisa.toString(),
      quarantinedDamagedCostDisplay: formatPaisaToPkr(quarantinedCostPaisa),
    },
    availableDesigns,
    byDesign,
    byCategory,
    valuationRows,
    unknownCostBatches,
    lowStockItems,
    deadStockItems,
  };
}

module.exports = {
  getStockReport,
};
