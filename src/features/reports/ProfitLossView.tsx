import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Printer, RefreshCw } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import type {
  MonthlyBreakdownRow,
  ProfitLossQuery,
  ProfitLossReport,
} from '../../types/ipc';
import {
  addDaysYmd,
  buildMonthDrilldownQuery,
  MONTH_LABELS,
  shiftMonth,
  validateCustomDateRange,
} from './periodHelpers';

type UiPeriodGroup = 'daily' | 'weekly' | 'monthly' | 'yearly' | 'custom';

function getTodayYmd(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function ProfitLossView() {
  const todayYmd = getTodayYmd();
  const currentYear = Number(todayYmd.slice(0, 4));
  const currentMonth = Number(todayYmd.slice(5, 7));

  const [group, setGroup] = useState<UiPeriodGroup>('monthly');
  const [query, setQuery] = useState<ProfitLossQuery>({ mode: 'THIS_MONTH' });

  // Local picker controls
  const [singleDate, setSingleDate] = useState(todayYmd);
  const [selectedYear, setSelectedYear] = useState(currentYear);
  const [selectedMonth, setSelectedMonth] = useState(currentMonth);
  const [customFrom, setCustomFrom] = useState(todayYmd);
  const [customTo, setCustomTo] = useState(todayYmd);
  const [customError, setCustomError] = useState<string | null>(null);

  // Report state + stale-request guard
  const [report, setReport] = useState<ProfitLossReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [printing, setPrinting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const fetchReport = useCallback(async (q: ProfitLossQuery) => {
    if (!window.poshak?.reports) {
      setLoading(false);
      return;
    }
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    setLoading(true);
    setError(null);
    try {
      const res = await window.poshak.reports.profitLoss(q);
      if (seq !== requestSeqRef.current) return; // Discard stale response
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setReport(res.data);
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      void fetchReport(query);
    }, 0);
    return () => clearTimeout(t);
  }, [query, fetchReport]);

  const handleGroupChange = (nextGroup: UiPeriodGroup) => {
    setGroup(nextGroup);
    setCustomError(null);
    setBanner(null);
    if (nextGroup === 'daily') {
      setQuery({ mode: 'TODAY' });
    } else if (nextGroup === 'weekly') {
      setQuery({ mode: 'THIS_WEEK' });
    } else if (nextGroup === 'monthly') {
      setQuery({ mode: 'THIS_MONTH' });
    } else if (nextGroup === 'yearly') {
      setQuery({ mode: 'THIS_YEAR' });
    } else {
      const err = validateCustomDateRange(customFrom, customTo);
      if (!err) {
        setQuery({ mode: 'CUSTOM', fromDate: customFrom, toDate: customTo });
      }
    }
  };

  const handleStepPeriod = (direction: -1 | 1) => {
    if (!report) return;
    if (group === 'daily') {
      const nextDate = addDaysYmd(report.period.startDate, direction);
      setSingleDate(nextDate);
      setQuery({ mode: 'SINGLE_DATE', date: nextDate });
    } else if (group === 'weekly') {
      const nextFrom = addDaysYmd(report.period.startDate, direction * 7);
      const nextTo = addDaysYmd(report.period.endDate, direction * 7);
      setQuery({ mode: 'CUSTOM', fromDate: nextFrom, toDate: nextTo });
    } else if (group === 'monthly') {
      const y = Number(report.period.startDate.slice(0, 4));
      const m = Number(report.period.startDate.slice(5, 7));
      const shifted = shiftMonth(y, m, direction);
      setSelectedYear(shifted.year);
      setSelectedMonth(shifted.month);
      setQuery({ mode: 'MONTH', year: shifted.year, month: shifted.month });
    } else if (group === 'yearly') {
      const y = (report.period.year ?? currentYear) + direction;
      if (y >= 2000 && y <= 2100) {
        setSelectedYear(y);
        setQuery({ mode: 'YEAR', year: y });
      }
    }
  };

  const handleDrilldownMonth = (row: MonthlyBreakdownRow) => {
    setGroup('monthly');
    setSelectedYear(row.year);
    setSelectedMonth(row.month);
    setQuery(buildMonthDrilldownQuery(row.year, row.month));
  };

  const handleApplyCustom = (e: React.FormEvent) => {
    e.preventDefault();
    const err = validateCustomDateRange(customFrom, customTo);
    setCustomError(err);
    if (err) return;
    setQuery({ mode: 'CUSTOM', fromDate: customFrom, toDate: customTo });
  };

  const handlePrint = async () => {
    if (!window.poshak?.reports || printing) return;
    setPrinting(true);
    setError(null);
    setBanner(null);
    try {
      const res = await window.poshak.reports.printProfitLoss(query);
      if (!res.ok) {
        setError(res.error.message);
      } else {
        setBanner(`Sent Profit & Loss report (${report?.period.label ?? ''}) to printer.`);
      }
    } finally {
      setPrinting(false);
    }
  };

  // Compute max magnitude for Yearly Jan-Dec SVG comparison chart (BigInt-safe)
  const monthlyRows = report?.monthlyBreakdown ?? null;
  let maxChartPaisa = 1n;
  if (monthlyRows) {
    for (const r of monthlyRows) {
      const rev = BigInt(r.netRevenuePaisa);
      const prof = BigInt(r.netProfitPaisa);
      const absRev = rev < 0n ? -rev : rev;
      const absProf = prof < 0n ? -prof : prof;
      if (absRev > maxChartPaisa) maxChartPaisa = absRev;
      if (absProf > maxChartPaisa) maxChartPaisa = absProf;
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Card
        title="Profit & Loss Reports"
        subtitle="Accrual P&L using historical FIFO COGS snapshots, active shop expenses, and shop business timezone."
        actions={
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="btn"
              disabled={loading}
              onClick={() => void fetchReport(query)}
            >
              <RefreshCw size={14} /> Refresh
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={printing || loading || !report}
              onClick={() => void handlePrint()}
            >
              <Printer size={14} /> {printing ? 'Printing...' : 'Print P&L (A4)'}
            </button>
          </div>
        }
      >
        {error && <div className="alert alert-error">{error}</div>}
        {banner && <div className="alert alert-success">{banner}</div>}

        {/* Period Mode Switcher */}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
          {(
            [
              ['daily', 'Daily'],
              ['weekly', 'Weekly'],
              ['monthly', 'Monthly'],
              ['yearly', 'Yearly'],
              ['custom', 'Custom Range'],
            ] as Array<[UiPeriodGroup, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={group === key ? 'btn btn-primary' : 'btn'}
              style={{ padding: '5px 12px', fontSize: 12 }}
              onClick={() => handleGroupChange(key)}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Sub-controls & Presets per Mode */}
        <div
          style={{
            display: 'flex',
            gap: 8,
            flexWrap: 'wrap',
            alignItems: 'center',
            padding: '8px 10px',
            background: 'var(--bg-subtle)',
            border: '1px solid var(--border)',
            borderRadius: 6,
            marginBottom: 12,
          }}
        >
          {group !== 'custom' && (
            <>
              <button
                type="button"
                className="btn"
                style={{ padding: '4px 8px', fontSize: 12 }}
                disabled={loading || !report}
                onClick={() => handleStepPeriod(-1)}
              >
                <ChevronLeft size={14} /> Prev
              </button>
              <button
                type="button"
                className="btn"
                style={{ padding: '4px 8px', fontSize: 12 }}
                disabled={loading || !report}
                onClick={() => handleStepPeriod(1)}
              >
                Next <ChevronRight size={14} />
              </button>
            </>
          )}

          {group === 'daily' && (
            <>
              <button
                type="button"
                className="btn"
                style={{ padding: '4px 10px', fontSize: 12 }}
                onClick={() => setQuery({ mode: 'TODAY' })}
              >
                Today
              </button>
              <button
                type="button"
                className="btn"
                style={{ padding: '4px 10px', fontSize: 12 }}
                onClick={() => setQuery({ mode: 'YESTERDAY' })}
              >
                Yesterday
              </button>
              <input
                className="input"
                type="date"
                value={singleDate}
                onChange={(e) => {
                  setSingleDate(e.target.value);
                  if (e.target.value) {
                    setQuery({ mode: 'SINGLE_DATE', date: e.target.value });
                  }
                }}
              />
            </>
          )}

          {group === 'weekly' && (
            <>
              <button
                type="button"
                className="btn"
                style={{ padding: '4px 10px', fontSize: 12 }}
                onClick={() => setQuery({ mode: 'THIS_WEEK' })}
              >
                This Week (Mon–Sun)
              </button>
              <button
                type="button"
                className="btn"
                style={{ padding: '4px 10px', fontSize: 12 }}
                onClick={() => setQuery({ mode: 'PREVIOUS_WEEK' })}
              >
                Previous Week
              </button>
            </>
          )}

          {group === 'monthly' && (
            <>
              <button
                type="button"
                className="btn"
                style={{ padding: '4px 10px', fontSize: 12 }}
                onClick={() => setQuery({ mode: 'THIS_MONTH' })}
              >
                This Month
              </button>
              <button
                type="button"
                className="btn"
                style={{ padding: '4px 10px', fontSize: 12 }}
                onClick={() => setQuery({ mode: 'PREVIOUS_MONTH' })}
              >
                Previous Month
              </button>
              <select
                className="input"
                value={selectedMonth}
                onChange={(e) => {
                  const m = Number(e.target.value);
                  setSelectedMonth(m);
                  setQuery({ mode: 'MONTH', year: selectedYear, month: m });
                }}
              >
                {MONTH_LABELS.map((name, idx) => (
                  <option key={name} value={idx + 1}>
                    {name}
                  </option>
                ))}
              </select>
              <input
                className="input"
                type="number"
                min={2000}
                max={2100}
                style={{ width: 92 }}
                value={selectedYear}
                onChange={(e) => {
                  const y = Number(e.target.value);
                  setSelectedYear(y);
                  if (y >= 2000 && y <= 2100) {
                    setQuery({ mode: 'MONTH', year: y, month: selectedMonth });
                  }
                }}
              />
            </>
          )}

          {group === 'yearly' && (
            <>
              <button
                type="button"
                className="btn"
                style={{ padding: '4px 10px', fontSize: 12 }}
                onClick={() => setQuery({ mode: 'THIS_YEAR' })}
              >
                This Year
              </button>
              <button
                type="button"
                className="btn"
                style={{ padding: '4px 10px', fontSize: 12 }}
                onClick={() => setQuery({ mode: 'PREVIOUS_YEAR' })}
              >
                Previous Year
              </button>
              <input
                className="input"
                type="number"
                min={2000}
                max={2100}
                style={{ width: 92 }}
                value={selectedYear}
                onChange={(e) => {
                  const y = Number(e.target.value);
                  setSelectedYear(y);
                  if (y >= 2000 && y <= 2100) {
                    setQuery({ mode: 'YEAR', year: y });
                  }
                }}
              />
            </>
          )}

          {group === 'custom' && (
            <form onSubmit={handleApplyCustom} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <input
                className="input"
                type="date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
              />
              <span style={{ fontSize: 12 }}>to</span>
              <input
                className="input"
                type="date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
              />
              <button type="submit" className="btn btn-primary" style={{ padding: '5px 12px', fontSize: 12 }}>
                Apply Range
              </button>
              {customError && <span style={{ color: 'var(--danger)', fontSize: 12 }}>{customError}</span>}
            </form>
          )}

          {report && (
            <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text-muted)' }}>
              <strong>{report.period.label}</strong> ({report.period.startDate} → {report.period.endDate} · {report.period.timeZone})
            </span>
          )}
        </div>

        {loading && !report ? (
          <div style={{ padding: 16, color: 'var(--text-muted)', fontSize: 13 }}>
            Loading Profit &amp; Loss report...
          </div>
        ) : !report ? (
          <div style={{ padding: 16, color: 'var(--text-muted)', fontSize: 13 }}>
            Profit &amp; Loss data is unavailable.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* Unknown-Cost Disclosure Banner */}
            {report.hasUnknownCostExclusion && (
              <div className="alert alert-warning" style={{ fontSize: 12, margin: 0 }}>
                <strong>Unknown-Cost Inventory Disclosure:</strong> This period includes units with UNKNOWN purchase cost —{' '}
                <strong>Sold:</strong> {report.unknownCostUnitsSold} ·{' '}
                <strong>Exchange Issued:</strong> {report.unknownCostUnitsExchangeIssued} ·{' '}
                <strong>Saleable Returned:</strong> {report.unknownCostUnitsSaleableReturned}.
                Exact cost of those units is excluded from Net Known COGS.
              </div>
            )}

            {/* Top 4 KPI Cards */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 10 }}>
              <Card title="Net Revenue">
                <div style={{ fontSize: 20, fontWeight: 700 }}>{report.netRevenueDisplay}</div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {report.saleCount} sale(s) · {report.returnCount} return/exchange(s)
                </div>
              </Card>
              <Card title="Net Known COGS">
                <div style={{ fontSize: 20, fontWeight: 700 }}>{report.netKnownCogsDisplay}</div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  Historical FIFO cost snapshots
                </div>
              </Card>
              <Card title="Gross Profit">
                <div
                  style={{
                    fontSize: 20,
                    fontWeight: 700,
                    color: BigInt(report.grossProfitPaisa) >= 0n ? 'var(--success)' : 'var(--danger)',
                  }}
                >
                  {report.grossProfitDisplay}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  Margin: <strong>{report.grossMarginPct !== null ? `${report.grossMarginPct}%` : 'N/A'}</strong>
                </div>
              </Card>
              <Card title="Net Profit">
                <div
                  style={{
                    fontSize: 20,
                    fontWeight: 700,
                    color: BigInt(report.netProfitPaisa) >= 0n ? 'var(--success)' : 'var(--danger)',
                  }}
                >
                  {report.netProfitDisplay}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  After {report.operatingExpensesDisplay} operating expenses
                </div>
              </Card>
            </div>

            {/* Detailed P&L Statement + Expense Breakdown */}
            <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr', gap: 12 }}>
              <Card title="Profit & Loss Statement">
                <table className="kv-table" style={{ width: '100%' }}>
                  <tbody>
                    <tr>
                      <th>POS Sales Revenue</th>
                      <td style={{ textAlign: 'right' }}>{report.posSalesRevenueDisplay}</td>
                    </tr>
                    <tr>
                      <th>Exchange Replacement Revenue</th>
                      <td style={{ textAlign: 'right' }}>{report.exchangeReplacementRevenueDisplay}</td>
                    </tr>
                    <tr>
                      <th>Less: Sales Returns</th>
                      <td style={{ textAlign: 'right', color: 'var(--danger)' }}>
                        −{report.salesReturnsDisplay}
                      </td>
                    </tr>
                    <tr>
                      <th><strong>Net Revenue</strong></th>
                      <td style={{ textAlign: 'right' }}><strong>{report.netRevenueDisplay}</strong></td>
                    </tr>
                    <tr>
                      <th>Original Sales FIFO COGS</th>
                      <td style={{ textAlign: 'right' }}>{report.posSalesKnownCogsDisplay}</td>
                    </tr>
                    <tr>
                      <th>Exchange Replacement FIFO COGS</th>
                      <td style={{ textAlign: 'right' }}>{report.exchangeReplacementKnownCogsDisplay}</td>
                    </tr>
                    <tr>
                      <th>Less: Saleable Returned Cost Restored</th>
                      <td style={{ textAlign: 'right', color: 'var(--success)' }}>
                        −{report.saleableReturnedKnownCogsDisplay}
                      </td>
                    </tr>
                    <tr>
                      <th><strong>Net Known COGS</strong></th>
                      <td style={{ textAlign: 'right' }}><strong>{report.netKnownCogsDisplay}</strong></td>
                    </tr>
                    <tr>
                      <th>
                        <strong>Gross Profit</strong>{' '}
                        <Badge variant="neutral">
                          Margin: {report.grossMarginPct !== null ? `${report.grossMarginPct}%` : 'N/A'}
                        </Badge>
                      </th>
                      <td style={{ textAlign: 'right' }}><strong>{report.grossProfitDisplay}</strong></td>
                    </tr>
                    <tr>
                      <th>Less: Operating Expenses ({report.expenseCount})</th>
                      <td style={{ textAlign: 'right', color: 'var(--danger)' }}>
                        −{report.operatingExpensesDisplay}
                      </td>
                    </tr>
                    <tr>
                      <th><strong>Net Profit</strong></th>
                      <td style={{ textAlign: 'right' }}>
                        <strong
                          style={{
                            color: BigInt(report.netProfitPaisa) >= 0n ? 'var(--success)' : 'var(--danger)',
                          }}
                        >
                          {report.netProfitDisplay}
                        </strong>
                      </td>
                    </tr>
                  </tbody>
                </table>
                <div style={{ marginTop: 10, fontSize: 11, color: 'var(--text-muted)' }}>
                  Informational memos (never double-deducted): Discounts Given: {report.totalDiscountsGivenDisplay} ·
                  Damaged/Defective Returned Cost Retained in COGS: {report.damagedReturnedCostDisplay} ·
                  Damaged Written-Off Memo: {report.damagedWriteOffMemoDisplay}
                </div>
              </Card>

              <Card title="Operating Expenses by Category">
                {report.expensesByCategory.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    No active operating expenses in this period.
                  </div>
                ) : (
                  <table className="kv-table" style={{ width: '100%' }}>
                    <tbody>
                      {report.expensesByCategory.map((c) => (
                        <tr key={c.categoryId}>
                          <th>
                            {c.categoryName} <Badge variant="neutral">{c.count}</Badge>
                          </th>
                          <td style={{ textAlign: 'right' }}><strong>{c.totalDisplay}</strong></td>
                        </tr>
                      ))}
                      <tr>
                        <th><strong>Total Operating Expenses</strong></th>
                        <td style={{ textAlign: 'right' }}><strong>{report.operatingExpensesDisplay}</strong></td>
                      </tr>
                    </tbody>
                  </table>
                )}
              </Card>
            </div>

            {/* Yearly Jan–Dec Comparison Chart & 12-Month Table */}
            {monthlyRows && monthlyRows.length > 0 && (
              <Card
                title={`Yearly Breakdown — ${report.period.year}`}
                subtitle="Click any month row to open that month's detailed Profit & Loss report."
              >
                {/* Lightweight Inline Comparison Bar Chart */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(12, minmax(0, 1fr))',
                    gap: 6,
                    alignItems: 'end',
                    height: 110,
                    padding: '10px 6px 4px',
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                    marginBottom: 14,
                    background: 'var(--bg-subtle)',
                  }}
                >
                  {monthlyRows.map((m) => {
                    const revAbs = BigInt(m.netRevenuePaisa) < 0n ? -BigInt(m.netRevenuePaisa) : BigInt(m.netRevenuePaisa);
                    const profVal = BigInt(m.netProfitPaisa);
                    const profAbs = profVal < 0n ? -profVal : profVal;
                    const revPct = Number((revAbs * 100n) / maxChartPaisa);
                    const profPct = Number((profAbs * 100n) / maxChartPaisa);
                    return (
                      <div
                        key={m.month}
                        title={`${m.monthName}: Net Revenue ${m.netRevenueDisplay}, Net Profit ${m.netProfitDisplay}`}
                        style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, cursor: 'pointer' }}
                        onClick={() => handleDrilldownMonth(m)}
                      >
                        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: 76 }}>
                          <div
                            style={{
                              width: 10,
                              height: `${Math.max(revAbs > 0n ? 6 : 2, revPct)}%`,
                              background: 'var(--accent)',
                              borderRadius: 2,
                            }}
                          />
                          <div
                            style={{
                              width: 10,
                              height: `${Math.max(profAbs > 0n ? 6 : 2, profPct)}%`,
                              background: profVal >= 0n ? 'var(--success)' : 'var(--danger)',
                              borderRadius: 2,
                            }}
                          />
                        </div>
                        <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                          {m.monthName.slice(0, 3)}
                        </span>
                      </div>
                    );
                  })}
                </div>

                {/* Complete 12-Month Jan–Dec Table */}
                <div style={{ overflowX: 'auto' }}>
                  <table className="kv-table" style={{ width: '100%', fontSize: 12 }}>
                    <thead>
                      <tr>
                        <th style={{ textAlign: 'left' }}>Month</th>
                        <th style={{ textAlign: 'right' }}>Sales</th>
                        <th style={{ textAlign: 'right' }}>Returns</th>
                        <th style={{ textAlign: 'right' }}>Net Revenue</th>
                        <th style={{ textAlign: 'right' }}>COGS</th>
                        <th style={{ textAlign: 'right' }}>Gross Profit</th>
                        <th style={{ textAlign: 'right' }}>Expenses</th>
                        <th style={{ textAlign: 'right' }}>Net Profit</th>
                      </tr>
                    </thead>
                    <tbody>
                      {monthlyRows.map((m) => (
                        <tr
                          key={m.month}
                          style={{ cursor: 'pointer' }}
                          onClick={() => handleDrilldownMonth(m)}
                        >
                          <td>
                            <strong style={{ color: 'var(--accent)' }}>{m.monthName}</strong>
                          </td>
                          <td style={{ textAlign: 'right' }}>{m.grossSalesDisplay}</td>
                          <td style={{ textAlign: 'right' }}>{m.salesReturnsDisplay}</td>
                          <td style={{ textAlign: 'right' }}>{m.netRevenueDisplay}</td>
                          <td style={{ textAlign: 'right' }}>{m.netKnownCogsDisplay}</td>
                          <td style={{ textAlign: 'right' }}>{m.grossProfitDisplay}</td>
                          <td style={{ textAlign: 'right' }}>{m.operatingExpensesDisplay}</td>
                          <td style={{ textAlign: 'right' }}>
                            <strong
                              style={{
                                color: BigInt(m.netProfitPaisa) >= 0n ? 'var(--success)' : 'var(--danger)',
                              }}
                            >
                              {m.netProfitDisplay}
                            </strong>
                          </td>
                        </tr>
                      ))}
                      <tr>
                        <td><strong>Annual Total</strong></td>
                        <td style={{ textAlign: 'right' }}><strong>{report.grossEligibleRevenueDisplay}</strong></td>
                        <td style={{ textAlign: 'right' }}><strong>{report.salesReturnsDisplay}</strong></td>
                        <td style={{ textAlign: 'right' }}><strong>{report.netRevenueDisplay}</strong></td>
                        <td style={{ textAlign: 'right' }}><strong>{report.netKnownCogsDisplay}</strong></td>
                        <td style={{ textAlign: 'right' }}><strong>{report.grossProfitDisplay}</strong></td>
                        <td style={{ textAlign: 'right' }}><strong>{report.operatingExpensesDisplay}</strong></td>
                        <td style={{ textAlign: 'right' }}><strong>{report.netProfitDisplay}</strong></td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </Card>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
