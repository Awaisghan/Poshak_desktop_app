const { z } = require('zod');
const { AppError } = require('../utils/errors.cjs');
const { formatPaisaToPkr } = require('../utils/currency.cjs');
const { getGlobalLowStockThreshold } = require('./inventory.service.cjs');
const { getReceivablesSummary } = require('./customers.service.cjs');
const { getPayablesSummary } = require('./supplier-payables.service.cjs');
const { getCurrentCashSession } = require('./cash.service.cjs');

const DEFAULT_TIMEZONE = 'Asia/Karachi';

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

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

async function getBusinessTimezone(prisma) {
  const setting = await prisma.appSetting.findUnique({
    where: { key: 'shop.timezone' },
    select: { value: true },
  });
  const tz = setting?.value?.trim() || DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

function getDatePartsInZone(date, timeZone) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const hour = Number(parts.hour === '24' ? '0' : parts.hour);
  const minute = Number(parts.minute);
  const second = Number(parts.second);
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    dateStr: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  };
}

function parseYmd(dateStr) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) {
    throw new AppError('VALIDATION_ERROR', `Invalid date "${dateStr}". Expected YYYY-MM-DD.`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() + 1 !== month ||
    probe.getUTCDate() !== day
  ) {
    throw new AppError('VALIDATION_ERROR', `Calendar date "${dateStr}" does not exist.`);
  }
  return { year, month, day };
}

function formatYmd(year, month, day) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function addCalendarDays(dateStr, deltaDays) {
  const { year, month, day } = parseYmd(dateStr);
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return formatYmd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

function lastDayOfMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function dayOfWeekMon0(dateStr) {
  const { year, month, day } = parseYmd(dateStr);
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay(); // 0=Sun..6=Sat
  return (dow + 6) % 7; // 0=Mon..6=Sun
}

/**
 * Converts a local business date YYYY-MM-DD at 00:00:00.000 in `timeZone` to its exact UTC Date.
 */
function zonedMidnightToUtc(dateStr, timeZone) {
  const { year, month, day } = parseYmd(dateStr);
  const targetUtcWall = Date.UTC(year, month - 1, day, 0, 0, 0);

  let candidateMs = targetUtcWall;
  for (let i = 0; i < 2; i += 1) {
    const p = getDatePartsInZone(new Date(candidateMs), timeZone);
    const observedWall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const diff = observedWall - targetUtcWall;
    if (diff === 0) break;
    candidateMs -= diff;
  }
  return new Date(candidateMs);
}

function buildHalfOpenUtcInterval(startDate, endDate, timeZone) {
  const startUtc = zonedMidnightToUtc(startDate, timeZone);
  const nextDate = addCalendarDays(endDate, 1);
  const nextStartUtc = zonedMidnightToUtc(nextDate, timeZone);
  return { startUtc, nextStartUtc };
}

const profitLossQuerySchema = z.object({
  mode: z.enum(PERIOD_MODES).optional().default('THIS_MONTH'),
  date: z.string().trim().optional(),
  year: z.number().int().min(2000).max(2100).optional(),
  month: z.number().int().min(1).max(12).optional(),
  fromDate: z.string().trim().optional(),
  toDate: z.string().trim().optional(),
});

function resolvePeriodBounds(input, timeZone, now = new Date()) {
  const parsed = profitLossQuerySchema.parse(input ?? {});
  const today = getDatePartsInZone(now, timeZone);
  const mode = parsed.mode;

  let startDate;
  let endDate;
  let label;
  let resolvedYear = null;

  if (mode === 'TODAY') {
    startDate = today.dateStr;
    endDate = today.dateStr;
    label = `Today (${startDate})`;
  } else if (mode === 'YESTERDAY') {
    const yest = addCalendarDays(today.dateStr, -1);
    startDate = yest;
    endDate = yest;
    label = `Yesterday (${yest})`;
  } else if (mode === 'SINGLE_DATE') {
    if (!parsed.date) {
      throw new AppError('VALIDATION_ERROR', 'A date (YYYY-MM-DD) is required for SINGLE_DATE mode.');
    }
    parseYmd(parsed.date);
    startDate = parsed.date;
    endDate = parsed.date;
    label = `Daily Report (${parsed.date})`;
  } else if (mode === 'THIS_WEEK') {
    const offset = dayOfWeekMon0(today.dateStr);
    startDate = addCalendarDays(today.dateStr, -offset);
    endDate = addCalendarDays(startDate, 6);
    label = `This Week (${startDate} to ${endDate})`;
  } else if (mode === 'PREVIOUS_WEEK') {
    const offset = dayOfWeekMon0(today.dateStr);
    const thisMon = addCalendarDays(today.dateStr, -offset);
    startDate = addCalendarDays(thisMon, -7);
    endDate = addCalendarDays(thisMon, -1);
    label = `Previous Week (${startDate} to ${endDate})`;
  } else if (mode === 'THIS_MONTH') {
    startDate = formatYmd(today.year, today.month, 1);
    endDate = formatYmd(today.year, today.month, lastDayOfMonth(today.year, today.month));
    label = `${MONTH_NAMES[today.month - 1]} ${today.year}`;
  } else if (mode === 'PREVIOUS_MONTH') {
    const prevYear = today.month === 1 ? today.year - 1 : today.year;
    const prevMonth = today.month === 1 ? 12 : today.month - 1;
    startDate = formatYmd(prevYear, prevMonth, 1);
    endDate = formatYmd(prevYear, prevMonth, lastDayOfMonth(prevYear, prevMonth));
    label = `${MONTH_NAMES[prevMonth - 1]} ${prevYear}`;
  } else if (mode === 'MONTH') {
    if (!parsed.year || !parsed.month) {
      throw new AppError('VALIDATION_ERROR', 'Both year and month (1–12) are required for MONTH mode.');
    }
    startDate = formatYmd(parsed.year, parsed.month, 1);
    endDate = formatYmd(parsed.year, parsed.month, lastDayOfMonth(parsed.year, parsed.month));
    label = `${MONTH_NAMES[parsed.month - 1]} ${parsed.year}`;
  } else if (mode === 'THIS_YEAR') {
    resolvedYear = today.year;
    startDate = formatYmd(resolvedYear, 1, 1);
    endDate = formatYmd(resolvedYear, 12, 31);
    label = `Year ${resolvedYear}`;
  } else if (mode === 'PREVIOUS_YEAR') {
    resolvedYear = today.year - 1;
    startDate = formatYmd(resolvedYear, 1, 1);
    endDate = formatYmd(resolvedYear, 12, 31);
    label = `Year ${resolvedYear}`;
  } else if (mode === 'YEAR') {
    if (!parsed.year) {
      throw new AppError('VALIDATION_ERROR', 'A year is required for YEAR mode.');
    }
    resolvedYear = parsed.year;
    startDate = formatYmd(resolvedYear, 1, 1);
    endDate = formatYmd(resolvedYear, 12, 31);
    label = `Year ${resolvedYear}`;
  } else {
    // CUSTOM
    if (!parsed.fromDate || !parsed.toDate) {
      throw new AppError('VALIDATION_ERROR', 'Both fromDate and toDate are required for CUSTOM mode.');
    }
    parseYmd(parsed.fromDate);
    parseYmd(parsed.toDate);
    if (parsed.toDate < parsed.fromDate) {
      throw new AppError('VALIDATION_ERROR', 'End date cannot be earlier than start date.');
    }
    startDate = parsed.fromDate;
    endDate = parsed.toDate;
    label = `${startDate} to ${endDate}`;
  }

  const { startUtc, nextStartUtc } = buildHalfOpenUtcInterval(startDate, endDate, timeZone);

  return {
    mode,
    label,
    timeZone,
    startDate,
    endDate,
    startUtc,
    nextStartUtc,
    year: resolvedYear,
  };
}

function formatBasisPointsPct(numeratorPaisa, denominatorPaisa) {
  if (denominatorPaisa <= 0n) {
    return null;
  }
  const bps = (numeratorPaisa * 10000n) / denominatorPaisa;
  const neg = bps < 0n;
  const abs = neg ? -bps : bps;
  const whole = abs / 100n;
  const frac = abs % 100n;
  return `${neg ? '-' : ''}${whole.toString()}.${frac.toString().padStart(2, '0')}`;
}

/**
 * Single authoritative read-only P&L accounting engine over half-open UTC interval [startUtc, nextStartUtc).
 * Uses BigInt paisa throughout. Never mutates database state.
 */
async function computeProfitAndLossForInterval(prisma, startUtc, nextStartUtc) {
  const [
    salesAgg,
    returnsAgg,
    exchangeAgg,
    exchangeDiscAgg,
    saleableReturnItemsAgg,
    damagedReturnItemsAgg,
    writtenOffTransitions,
    activeExpenses,
  ] = await Promise.all([
    prisma.sale.aggregate({
      where: {
        status: 'COMPLETED',
        soldAt: { gte: startUtc, lt: nextStartUtc },
      },
      _sum: {
        grandTotalPaisa: true,
        itemDiscountTotalPaisa: true,
        invoiceDiscountPaisa: true,
        knownCogsPaisa: true,
        unknownCostUnits: true,
      },
      _count: { id: true },
    }),
    prisma.salesReturn.aggregate({
      where: {
        status: 'COMPLETED',
        processedAt: { gte: startUtc, lt: nextStartUtc },
      },
      _sum: {
        totalReturnValuePaisa: true,
      },
      _count: { id: true },
    }),
    prisma.salesReturn.aggregate({
      where: {
        status: 'COMPLETED',
        type: 'EXCHANGE',
        processedAt: { gte: startUtc, lt: nextStartUtc },
      },
      _sum: {
        totalReplacementValuePaisa: true,
        knownReplacementCogsPaisa: true,
        unknownReplacementCostUnits: true,
      },
      _count: { id: true },
    }),
    prisma.salesExchangeItem.aggregate({
      where: {
        salesReturn: {
          status: 'COMPLETED',
          type: 'EXCHANGE',
          processedAt: { gte: startUtc, lt: nextStartUtc },
        },
      },
      _sum: { discountPaisa: true },
    }),
    prisma.salesReturnItem.aggregate({
      where: {
        condition: 'SALEABLE',
        salesReturn: {
          status: 'COMPLETED',
          processedAt: { gte: startUtc, lt: nextStartUtc },
        },
      },
      _sum: {
        knownCostRestoredPaisa: true,
        unknownCostRestoredUnits: true,
      },
    }),
    prisma.salesReturnItem.aggregate({
      where: {
        condition: { in: ['DAMAGED', 'DEFECTIVE'] },
        salesReturn: {
          status: 'COMPLETED',
          processedAt: { gte: startUtc, lt: nextStartUtc },
        },
      },
      _sum: {
        knownCostRestoredPaisa: true,
        unknownCostRestoredUnits: true,
      },
    }),
    prisma.damagedStockTransition.findMany({
      where: {
        toStatus: 'WRITTEN_OFF',
        transitionedAt: { gte: startUtc, lt: nextStartUtc },
      },
      include: {
        damagedStockRecord: { select: { knownCostPaisa: true, unknownCostUnits: true } },
      },
    }),
    prisma.expense.findMany({
      where: {
        status: 'ACTIVE',
        expenseDate: { gte: startUtc, lt: nextStartUtc },
      },
      include: { category: { select: { id: true, name: true } } },
    }),
  ]);

  // 1. Revenue
  const posSalesRevenuePaisa = salesAgg._sum.grandTotalPaisa ?? 0n;
  const exchangeReplacementRevenuePaisa = exchangeAgg._sum.totalReplacementValuePaisa ?? 0n;
  const grossEligibleRevenuePaisa = posSalesRevenuePaisa + exchangeReplacementRevenuePaisa;
  const salesReturnsPaisa = returnsAgg._sum.totalReturnValuePaisa ?? 0n;
  const netRevenuePaisa = grossEligibleRevenuePaisa - salesReturnsPaisa;

  const totalDiscountsGivenPaisa =
    (salesAgg._sum.itemDiscountTotalPaisa ?? 0n) +
    (salesAgg._sum.invoiceDiscountPaisa ?? 0n) +
    (exchangeDiscAgg._sum.discountPaisa ?? 0n);

  // 2. FIFO COGS & Separate Non-Negative Unknown-Cost Units
  const posSalesKnownCogsPaisa = salesAgg._sum.knownCogsPaisa ?? 0n;
  const exchangeReplacementKnownCogsPaisa = exchangeAgg._sum.knownReplacementCogsPaisa ?? 0n;
  const saleableReturnedKnownCogsPaisa = saleableReturnItemsAgg._sum.knownCostRestoredPaisa ?? 0n;

  // Note: Net Known COGS can legitimately be negative in a period with cross-period SALEABLE returns.
  // Never silently clamp it to 0n.
  const netKnownCogsPaisa =
    posSalesKnownCogsPaisa + exchangeReplacementKnownCogsPaisa - saleableReturnedKnownCogsPaisa;

  const unknownCostUnitsSold = salesAgg._sum.unknownCostUnits ?? 0;
  const unknownCostUnitsExchangeIssued = exchangeAgg._sum.unknownReplacementCostUnits ?? 0;
  const unknownCostUnitsSaleableReturned = saleableReturnItemsAgg._sum.unknownCostRestoredUnits ?? 0;
  const hasUnknownCostExclusion =
    unknownCostUnitsSold > 0 ||
    unknownCostUnitsExchangeIssued > 0 ||
    unknownCostUnitsSaleableReturned > 0;

  // Damaged / defective informational memos (cost already stays inside netKnownCogsPaisa — never deducted twice)
  const damagedReturnedCostPaisa = damagedReturnItemsAgg._sum.knownCostRestoredPaisa ?? 0n;
  const damagedReturnedUnknownUnits = damagedReturnItemsAgg._sum.unknownCostRestoredUnits ?? 0;
  const damagedWriteOffMemoPaisa = writtenOffTransitions.reduce(
    (acc, t) => acc + (t.damagedStockRecord?.knownCostPaisa ?? 0n),
    0n,
  );

  // 3. Gross Profit & Margin
  const grossProfitPaisa = netRevenuePaisa - netKnownCogsPaisa;
  const grossMarginPct = formatBasisPointsPct(grossProfitPaisa, netRevenuePaisa);

  // 4. Operating Expenses (ACTIVE only, CASH + BANK_TRANSFER + CHEQUE each counted once)
  let operatingExpensesPaisa = 0n;
  const byCategoryMap = new Map();
  const byMethodMap = new Map();

  for (const exp of activeExpenses) {
    operatingExpensesPaisa += exp.amountPaisa;
    const catPrev = byCategoryMap.get(exp.categoryId) ?? {
      categoryId: exp.categoryId,
      categoryName: exp.category.name,
      totalPaisa: 0n,
      count: 0,
    };
    catPrev.totalPaisa += exp.amountPaisa;
    catPrev.count += 1;
    byCategoryMap.set(exp.categoryId, catPrev);

    const methodPrev = byMethodMap.get(exp.paymentMethod) ?? {
      method: exp.paymentMethod,
      totalPaisa: 0n,
      count: 0,
    };
    methodPrev.totalPaisa += exp.amountPaisa;
    methodPrev.count += 1;
    byMethodMap.set(exp.paymentMethod, methodPrev);
  }

  const expensesByCategory = Array.from(byCategoryMap.values())
    .sort((a, b) => (b.totalPaisa > a.totalPaisa ? 1 : b.totalPaisa < a.totalPaisa ? -1 : 0))
    .map((c) => ({
      categoryId: c.categoryId,
      categoryName: c.categoryName,
      totalPaisa: c.totalPaisa.toString(),
      totalDisplay: formatPaisaToPkr(c.totalPaisa),
      count: c.count,
    }));

  const expensesByMethod = Array.from(byMethodMap.values()).map((m) => ({
    method: m.method,
    totalPaisa: m.totalPaisa.toString(),
    totalDisplay: formatPaisaToPkr(m.totalPaisa),
    count: m.count,
  }));

  // 5. Net Profit
  const netProfitPaisa = grossProfitPaisa - operatingExpensesPaisa;

  return {
    saleCount: salesAgg._count.id ?? 0,
    returnCount: returnsAgg._count.id ?? 0,
    exchangeCount: exchangeAgg._count.id ?? 0,
    expenseCount: activeExpenses.length,
    posSalesRevenuePaisa,
    exchangeReplacementRevenuePaisa,
    grossEligibleRevenuePaisa,
    salesReturnsPaisa,
    netRevenuePaisa,
    totalDiscountsGivenPaisa,
    posSalesKnownCogsPaisa,
    exchangeReplacementKnownCogsPaisa,
    saleableReturnedKnownCogsPaisa,
    netKnownCogsPaisa,
    unknownCostUnitsSold,
    unknownCostUnitsExchangeIssued,
    unknownCostUnitsSaleableReturned,
    hasUnknownCostExclusion,
    damagedReturnedCostPaisa,
    damagedReturnedUnknownUnits,
    damagedWriteOffMemoPaisa,
    grossProfitPaisa,
    grossMarginPct,
    operatingExpensesPaisa,
    expensesByCategory,
    expensesByMethod,
    netProfitPaisa,
  };
}

function serializePnlMetrics(m) {
  return {
    saleCount: m.saleCount,
    returnCount: m.returnCount,
    exchangeCount: m.exchangeCount,
    expenseCount: m.expenseCount,
    posSalesRevenuePaisa: m.posSalesRevenuePaisa.toString(),
    posSalesRevenueDisplay: formatPaisaToPkr(m.posSalesRevenuePaisa),
    exchangeReplacementRevenuePaisa: m.exchangeReplacementRevenuePaisa.toString(),
    exchangeReplacementRevenueDisplay: formatPaisaToPkr(m.exchangeReplacementRevenuePaisa),
    grossEligibleRevenuePaisa: m.grossEligibleRevenuePaisa.toString(),
    grossEligibleRevenueDisplay: formatPaisaToPkr(m.grossEligibleRevenuePaisa),
    salesReturnsPaisa: m.salesReturnsPaisa.toString(),
    salesReturnsDisplay: formatPaisaToPkr(m.salesReturnsPaisa),
    netRevenuePaisa: m.netRevenuePaisa.toString(),
    netRevenueDisplay: formatPaisaToPkr(m.netRevenuePaisa),
    totalDiscountsGivenPaisa: m.totalDiscountsGivenPaisa.toString(),
    totalDiscountsGivenDisplay: formatPaisaToPkr(m.totalDiscountsGivenPaisa),
    posSalesKnownCogsPaisa: m.posSalesKnownCogsPaisa.toString(),
    posSalesKnownCogsDisplay: formatPaisaToPkr(m.posSalesKnownCogsPaisa),
    exchangeReplacementKnownCogsPaisa: m.exchangeReplacementKnownCogsPaisa.toString(),
    exchangeReplacementKnownCogsDisplay: formatPaisaToPkr(m.exchangeReplacementKnownCogsPaisa),
    saleableReturnedKnownCogsPaisa: m.saleableReturnedKnownCogsPaisa.toString(),
    saleableReturnedKnownCogsDisplay: formatPaisaToPkr(m.saleableReturnedKnownCogsPaisa),
    netKnownCogsPaisa: m.netKnownCogsPaisa.toString(),
    netKnownCogsDisplay: formatPaisaToPkr(m.netKnownCogsPaisa),
    unknownCostUnitsSold: m.unknownCostUnitsSold,
    unknownCostUnitsExchangeIssued: m.unknownCostUnitsExchangeIssued,
    unknownCostUnitsSaleableReturned: m.unknownCostUnitsSaleableReturned,
    hasUnknownCostExclusion: m.hasUnknownCostExclusion,
    damagedReturnedCostPaisa: m.damagedReturnedCostPaisa.toString(),
    damagedReturnedCostDisplay: formatPaisaToPkr(m.damagedReturnedCostPaisa),
    damagedReturnedUnknownUnits: m.damagedReturnedUnknownUnits,
    damagedWriteOffMemoPaisa: m.damagedWriteOffMemoPaisa.toString(),
    damagedWriteOffMemoDisplay: formatPaisaToPkr(m.damagedWriteOffMemoPaisa),
    grossProfitPaisa: m.grossProfitPaisa.toString(),
    grossProfitDisplay: formatPaisaToPkr(m.grossProfitPaisa),
    grossMarginPct: m.grossMarginPct,
    operatingExpensesPaisa: m.operatingExpensesPaisa.toString(),
    operatingExpensesDisplay: formatPaisaToPkr(m.operatingExpensesPaisa),
    expensesByCategory: m.expensesByCategory,
    expensesByMethod: m.expensesByMethod,
    netProfitPaisa: m.netProfitPaisa.toString(),
    netProfitDisplay: formatPaisaToPkr(m.netProfitPaisa),
  };
}

/**
 * Generates a read-only Profit & Loss report for Daily, Weekly, Monthly, Yearly (with Jan-Dec breakdown),
 * or Custom date ranges using `AppSetting['shop.timezone']` and half-open [startUtc, nextStartUtc) bounds.
 */
async function getProfitAndLossReport(prisma, input = {}, opts = {}) {
  const timeZone = await getBusinessTimezone(prisma);
  const now = opts.now instanceof Date ? opts.now : new Date();
  const bounds = resolvePeriodBounds(input, timeZone, now);

  const metrics = await computeProfitAndLossForInterval(prisma, bounds.startUtc, bounds.nextStartUtc);

  let monthlyBreakdown = null;
  if (bounds.year !== null) {
    const months = [];
    for (let m = 1; m <= 12; m += 1) {
      const mStartDate = formatYmd(bounds.year, m, 1);
      const mEndDate = formatYmd(bounds.year, m, lastDayOfMonth(bounds.year, m));
      const { startUtc: mStartUtc, nextStartUtc: mNextStartUtc } = buildHalfOpenUtcInterval(
        mStartDate,
        mEndDate,
        timeZone,
      );
      const mMetrics = await computeProfitAndLossForInterval(prisma, mStartUtc, mNextStartUtc);
      months.push({
        year: bounds.year,
        month: m,
        monthName: MONTH_NAMES[m - 1],
        startDate: mStartDate,
        endDate: mEndDate,
        grossSalesPaisa: mMetrics.grossEligibleRevenuePaisa.toString(),
        grossSalesDisplay: formatPaisaToPkr(mMetrics.grossEligibleRevenuePaisa),
        salesReturnsPaisa: mMetrics.salesReturnsPaisa.toString(),
        salesReturnsDisplay: formatPaisaToPkr(mMetrics.salesReturnsPaisa),
        netRevenuePaisa: mMetrics.netRevenuePaisa.toString(),
        netRevenueDisplay: formatPaisaToPkr(mMetrics.netRevenuePaisa),
        netKnownCogsPaisa: mMetrics.netKnownCogsPaisa.toString(),
        netKnownCogsDisplay: formatPaisaToPkr(mMetrics.netKnownCogsPaisa),
        grossProfitPaisa: mMetrics.grossProfitPaisa.toString(),
        grossProfitDisplay: formatPaisaToPkr(mMetrics.grossProfitPaisa),
        operatingExpensesPaisa: mMetrics.operatingExpensesPaisa.toString(),
        operatingExpensesDisplay: formatPaisaToPkr(mMetrics.operatingExpensesPaisa),
        netProfitPaisa: mMetrics.netProfitPaisa.toString(),
        netProfitDisplay: formatPaisaToPkr(mMetrics.netProfitPaisa),
        saleCount: mMetrics.saleCount,
        returnCount: mMetrics.returnCount,
        expenseCount: mMetrics.expenseCount,
        hasUnknownCostExclusion: mMetrics.hasUnknownCostExclusion,
      });
    }
    monthlyBreakdown = months;
  }

  return {
    period: {
      mode: bounds.mode,
      label: bounds.label,
      timeZone: bounds.timeZone,
      startDate: bounds.startDate,
      endDate: bounds.endDate,
      startUtc: bounds.startUtc.toISOString(),
      nextStartUtc: bounds.nextStartUtc.toISOString(),
      year: bounds.year,
    },
    ...serializePnlMetrics(metrics),
    monthlyBreakdown,
    generatedAt: now.toISOString(),
  };
}

/**
 * Computes strictly customer-origin cash received in [startUtc, nextStartUtc):
 *   - POS SalePayment (status='PAID', method='CASH'): net cash kept = amountReceivedPaisa - changeReturnedPaisa (= amountDuePaisa)
 *   - CustomerPayment (method='CASH'): udhaar collections & customer advance deposits
 *   - SalesReturnSettlement (direction='COLLECT_FROM_CUSTOMER', method='CASH'): exchange extra cash received
 * Strictly excludes supplier cash refunds and manual cash-in drawer deposits.
 */
async function computeCustomerCashReceivedInInterval(prisma, startUtc, nextStartUtc) {
  const [posPayments, custPayments, exchangeCashIn] = await Promise.all([
    prisma.salePayment.aggregate({
      where: {
        status: 'PAID',
        method: 'CASH',
        paidAt: { gte: startUtc, lt: nextStartUtc },
      },
      _sum: {
        amountReceivedPaisa: true,
        changeReturnedPaisa: true,
      },
    }),
    prisma.customerPayment.aggregate({
      where: {
        method: 'CASH',
        receivedAt: { gte: startUtc, lt: nextStartUtc },
      },
      _sum: { amountPaisa: true },
    }),
    prisma.salesReturnSettlement.aggregate({
      where: {
        direction: 'COLLECT_FROM_CUSTOMER',
        method: 'CASH',
        settledAt: { gte: startUtc, lt: nextStartUtc },
      },
      _sum: { settlementAmountPaisa: true },
    }),
  ]);

  const posNetCashPaisa =
    (posPayments._sum.amountReceivedPaisa ?? 0n) - (posPayments._sum.changeReturnedPaisa ?? 0n);
  const udhaarCollectionsPaisa = custPayments._sum.amountPaisa ?? 0n;
  const exchangeCollectPaisa = exchangeCashIn._sum.settlementAmountPaisa ?? 0n;

  return {
    posNetCashPaisa,
    udhaarCollectionsPaisa,
    exchangeCollectPaisa,
    totalCustomerCashReceivedPaisa: posNetCashPaisa + udhaarCollectionsPaisa + exchangeCollectPaisa,
  };
}

/**
 * Generates the read-only Owner Business Dashboard KPIs using `shop.timezone`.
 */
async function getBusinessDashboard(prisma, opts = {}) {
  const timeZone = await getBusinessTimezone(prisma);
  const now = opts.now instanceof Date ? opts.now : new Date();
  const todayBounds = resolvePeriodBounds({ mode: 'TODAY' }, timeZone, now);
  const monthBounds = resolvePeriodBounds({ mode: 'THIS_MONTH' }, timeZone, now);

  const [
    todayPnl,
    monthPnl,
    todayCustomerCash,
    cashDrawerState,
    receivables,
    payables,
    globalThreshold,
    activeVariants,
    stockSums,
    quarantinedAgg,
  ] = await Promise.all([
    computeProfitAndLossForInterval(prisma, todayBounds.startUtc, todayBounds.nextStartUtc),
    computeProfitAndLossForInterval(prisma, monthBounds.startUtc, monthBounds.nextStartUtc),
    computeCustomerCashReceivedInInterval(prisma, todayBounds.startUtc, todayBounds.nextStartUtc),
    getCurrentCashSession(prisma),
    getReceivablesSummary(prisma),
    getPayablesSummary(prisma),
    getGlobalLowStockThreshold(prisma),
    prisma.productVariant.findMany({
      where: { isActive: true, design: { isActive: true } },
      select: { id: true, lowStockThreshold: true },
    }),
    prisma.stockBatch.groupBy({
      by: ['variantId'],
      where: { remainingQty: { gt: 0 } },
      _sum: { remainingQty: true },
    }),
    prisma.damagedStockRecord.aggregate({
      where: { status: 'QUARANTINED' },
      _sum: { quantity: true },
    }),
  ]);

  const stockByVariant = new Map(stockSums.map((s) => [s.variantId, s._sum.remainingQty ?? 0]));
  let totalStockUnits = 0;
  let lowStockVariantCount = 0;
  let outOfStockVariantCount = 0;

  for (const s of stockSums) {
    totalStockUnits += s._sum.remainingQty ?? 0;
  }
  for (const v of activeVariants) {
    const qty = stockByVariant.get(v.id) ?? 0;
    const threshold = v.lowStockThreshold ?? globalThreshold;
    if (qty === 0) {
      outOfStockVariantCount += 1;
    }
    if (qty <= threshold) {
      lowStockVariantCount += 1;
    }
  }

  const openSession = cashDrawerState.openSession;

  return {
    timeZone,
    businessDate: todayBounds.startDate,
    monthLabel: monthBounds.label,
    today: {
      ...serializePnlMetrics(todayPnl),
      customerCashReceivedPaisa: todayCustomerCash.totalCustomerCashReceivedPaisa.toString(),
      customerCashReceivedDisplay: formatPaisaToPkr(todayCustomerCash.totalCustomerCashReceivedPaisa),
      posCashCollectedPaisa: todayCustomerCash.posNetCashPaisa.toString(),
      posCashCollectedDisplay: formatPaisaToPkr(todayCustomerCash.posNetCashPaisa),
      udhaarCashCollectedPaisa: todayCustomerCash.udhaarCollectionsPaisa.toString(),
      udhaarCashCollectedDisplay: formatPaisaToPkr(todayCustomerCash.udhaarCollectionsPaisa),
      exchangeCashCollectedPaisa: todayCustomerCash.exchangeCollectPaisa.toString(),
      exchangeCashCollectedDisplay: formatPaisaToPkr(todayCustomerCash.exchangeCollectPaisa),
    },
    month: serializePnlMetrics(monthPnl),
    cashDrawer: {
      status: openSession ? 'OPEN' : 'CLOSED',
      sessionNo: openSession?.sessionNo ?? null,
      openingFloatPaisa: openSession?.openingFloatPaisa ?? null,
      openingFloatDisplay: openSession?.openingFloatDisplay ?? null,
      totalCashInPaisa: openSession?.totalInPaisa ?? '0',
      totalCashInDisplay: openSession?.totalInDisplay ?? formatPaisaToPkr(0n),
      totalCashOutPaisa: openSession?.totalOutPaisa ?? '0',
      totalCashOutDisplay: openSession?.totalOutDisplay ?? formatPaisaToPkr(0n),
      expectedBalancePaisa: openSession?.expectedClosingPaisa ?? null,
      expectedBalanceDisplay: openSession?.expectedClosingDisplay ?? null,
      breakdown: openSession?.breakdown ?? [],
    },
    accounts: {
      customerOutstandingUdhaarPaisa: receivables.totalReceivablePaisa,
      customerOutstandingUdhaarDisplay: receivables.totalReceivableDisplay,
      customersWithPendingCount: receivables.customersWithPendingDebt,
      supplierPayableBalancePaisa: payables.totalNetPayablePaisa,
      supplierPayableBalanceDisplay: payables.totalNetPayableDisplay,
      suppliersWithPayableCount: payables.suppliersWithPayableCount,
    },
    inventory: {
      totalStockUnits,
      activeVariantCount: activeVariants.length,
      lowStockVariantCount,
      outOfStockVariantCount,
      quarantinedDamagedUnits: quarantinedAgg._sum.quantity ?? 0,
    },
    generatedAt: now.toISOString(),
  };
}

module.exports = {
  getBusinessTimezone,
  resolvePeriodBounds,
  zonedMidnightToUtc,
  getProfitAndLossReport,
  getBusinessDashboard,
};
