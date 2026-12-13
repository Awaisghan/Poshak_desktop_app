import { useCallback, useEffect, useRef, useState } from 'react';
import { Printer, RefreshCw, Search } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { DataTable, type ColumnDef } from '../../components/ui/DataTable';
import type { StockReportData } from '../../types/ipc';

type StockTab = 'valuation' | 'low-stock' | 'unknown-cost' | 'dead-stock';

export function StockReportsView() {
  const [tab, setTab] = useState<StockTab>('valuation');
  const [designId, setDesignId] = useState('');
  const [search, setSearch] = useState('');
  const [deadStockDays, setDeadStockDays] = useState(60);

  const [report, setReport] = useState<StockReportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [printing, setPrinting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const seqRef = useRef(0);

  const loadReport = useCallback(async () => {
    if (!window.poshak?.reports) {
      setLoading(false);
      return;
    }
    const seq = seqRef.current + 1;
    seqRef.current = seq;
    setLoading(true);
    setError(null);
    try {
      const repRes = await window.poshak.reports.stock({
        designId: designId || undefined,
        search: search.trim() || undefined,
        deadStockDays,
      });
      if (seq !== seqRef.current) return;
      if (!repRes.ok) {
        setError(repRes.error.message);
        return;
      }
      setReport(repRes.data);
    } finally {
      if (seq === seqRef.current) {
        setLoading(false);
      }
    }
  }, [designId, search, deadStockDays]);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadReport();
    }, 0);
    return () => clearTimeout(t);
  }, [loadReport]);

  const handlePrint = async () => {
    if (!window.poshak?.reports || printing) return;
    setPrinting(true);
    setError(null);
    setBanner(null);
    try {
      const res = await window.poshak.reports.printStock({
        designId: designId || undefined,
        search: search.trim() || undefined,
        deadStockDays,
      });
      if (!res.ok) {
        setError(res.error.message);
      } else {
        setBanner('Sent Stock & Valuation Report (A4) to printer.');
      }
    } finally {
      setPrinting(false);
    }
  };

  const valuationColumns: ColumnDef<StockReportData['valuationRows'][number]>[] = [
    {
      key: 'sku',
      header: 'SKU / Item',
      render: (r) => (
        <div>
          <strong style={{ fontFamily: 'monospace' }}>{r.sku}</strong>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {r.designName} ({r.sizeName}/{r.colorName}) · {r.categoryName}
          </div>
        </div>
      ),
    },
    {
      key: 'qty',
      header: 'Stock',
      render: (r) => (
        <div>
          <strong>{r.totalUnits} pcs</strong>
          {r.unknownCostUnits > 0 && (
            <div style={{ fontSize: 11, color: 'var(--warning)' }}>
              {r.unknownCostUnits} unknown cost
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'fifo',
      header: 'FIFO Cost Value',
      render: (r) => <strong>{r.fifoCostValuationDisplay}</strong>,
    },
    {
      key: 'retail',
      header: 'Retail Value',
      render: (r) => <span>{r.retailValuationDisplay}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => (
        <Badge
          variant={
            r.status === 'OUT_OF_STOCK'
              ? 'danger'
              : r.status === 'LOW_STOCK'
                ? 'warning'
                : 'success'
          }
        >
          {r.status}
        </Badge>
      ),
    },
  ];

  const lowStockColumns: ColumnDef<StockReportData['lowStockItems'][number]>[] = [
    {
      key: 'sku',
      header: 'SKU / Item',
      render: (r) => (
        <div>
          <strong style={{ fontFamily: 'monospace' }}>{r.sku}</strong>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {r.designName} ({r.sizeName}/{r.colorName}) · {r.categoryName}
          </div>
        </div>
      ),
    },
    {
      key: 'qty',
      header: 'Remaining',
      render: (r) => <strong>{r.remainingQty} pcs</strong>,
    },
    {
      key: 'threshold',
      header: 'Min Threshold',
      render: (r) => <span>{r.threshold} pcs</span>,
    },
    {
      key: 'severity',
      header: 'Alert',
      render: (r) => (
        <Badge variant={r.severity === 'OUT_OF_STOCK' ? 'danger' : 'warning'}>
          {r.severity === 'OUT_OF_STOCK' ? 'OUT OF STOCK' : 'LOW STOCK'}
        </Badge>
      ),
    },
  ];

  const unknownColumns: ColumnDef<StockReportData['unknownCostBatches'][number]>[] = [
    {
      key: 'sku',
      header: 'SKU / Item',
      render: (r) => (
        <div>
          <strong style={{ fontFamily: 'monospace' }}>{r.sku}</strong>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {r.designName} ({r.sizeName}/{r.colorName})
          </div>
        </div>
      ),
    },
    {
      key: 'source',
      header: 'Source',
      render: (r) => (
        <div style={{ fontSize: 12 }}>
          <Badge variant="neutral">{r.sourceType}</Badge>
          {r.sourceRef && <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{r.sourceRef}</div>}
        </div>
      ),
    },
    {
      key: 'received',
      header: 'Received Date',
      render: (r) => <span style={{ fontSize: 12 }}>{new Date(r.receivedAt).toLocaleDateString()}</span>,
    },
    {
      key: 'qty',
      header: 'Remaining',
      render: (r) => <strong>{r.remainingQty} / {r.receivedQty} pcs</strong>,
    },
  ];

  const deadStockColumns: ColumnDef<StockReportData['deadStockItems'][number]>[] = [
    {
      key: 'sku',
      header: 'SKU / Item',
      render: (r) => (
        <div>
          <strong style={{ fontFamily: 'monospace' }}>{r.sku}</strong>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {r.designName} ({r.sizeName}/{r.colorName}) · {r.categoryName}
          </div>
        </div>
      ),
    },
    {
      key: 'qty',
      header: 'Stock Units',
      render: (r) => <strong>{r.remainingQty} pcs</strong>,
    },
    {
      key: 'lastSold',
      header: 'Last Sold / Received',
      render: (r) => (
        <div style={{ fontSize: 12 }}>
          {r.lastSoldAt
            ? `Sold: ${new Date(r.lastSoldAt).toLocaleDateString()}`
            : `Never sold (Rec: ${new Date(r.oldestBatchReceivedAt).toLocaleDateString()})`}
        </div>
      ),
    },
    {
      key: 'idle',
      header: 'Idle Duration',
      render: (r) => <Badge variant="danger">{r.daysIdle} days</Badge>,
    },
    {
      key: 'value',
      header: 'Tied-Up FIFO Cost',
      render: (r) => <strong>{r.fifoCostValuationDisplay}</strong>,
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Card
        title="Stock & FIFO Valuation Reports"
        subtitle="Real-time FIFO inventory valuation, unknown-cost batches, low/out-of-stock alerts, and dead stock analysis."
        actions={
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn" disabled={loading} onClick={() => void loadReport()}>
              <RefreshCw size={14} /> Refresh
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={printing || loading || !report}
              onClick={() => void handlePrint()}
            >
              <Printer size={14} /> {printing ? 'Printing...' : 'Print Stock Report (A4)'}
            </button>
          </div>
        }
      >
        {error && <div className="alert alert-error">{error}</div>}
        {banner && <div className="alert alert-success">{banner}</div>}

        {/* Filters */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          <div style={{ position: 'relative', flex: 1, minWidth: 200 }}>
            <Search
              size={14}
              style={{
                position: 'absolute',
                left: 10,
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--text-muted)',
              }}
            />
            <input
              className="input"
              style={{ paddingLeft: 30 }}
              placeholder="Search SKU, design name, or design code..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <select
            className="input"
            value={designId}
            onChange={(e) => setDesignId(e.target.value)}
          >
            <option value="">All Designs</option>
            {(report?.availableDesigns ?? []).map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} ({d.designCode})
              </option>
            ))}
          </select>
          <select
            className="input"
            value={deadStockDays}
            onChange={(e) => setDeadStockDays(Number(e.target.value))}
          >
            <option value={30}>Dead Stock: 30+ Days</option>
            <option value={60}>Dead Stock: 60+ Days</option>
            <option value={90}>Dead Stock: 90+ Days</option>
            <option value={180}>Dead Stock: 180+ Days</option>
          </select>
        </div>

        {loading && !report ? (
          <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>Loading stock &amp; valuation report...</div>
        ) : !report ? (
          <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>Stock report data is unavailable.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {report.summary.totalUnknownCostUnits > 0 && (
              <div className="alert alert-warning" style={{ fontSize: 12, margin: 0 }}>
                <strong>Unknown-Cost Stock Notice:</strong> {report.summary.totalUnknownCostUnits} unit(s) across{' '}
                {report.unknownCostBatches.length} batch(es) have UNKNOWN purchase cost and are excluded from Known FIFO Cost Valuation (never treated as Rs. 0).
              </div>
            )}

            {/* Top 4 KPI Cards */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 10 }}>
              <Card title="Total Sellable Stock">
                <div style={{ fontSize: 20, fontWeight: 700 }}>
                  {report.summary.totalStockUnits.toLocaleString()} pcs
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {report.summary.activeVariantCount} active variant(s) · {report.summary.quarantinedDamagedUnits} quarantined
                </div>
              </Card>
              <Card title="FIFO Cost Valuation">
                <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--accent)' }}>
                  {report.summary.fifoCostValuationDisplay}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  Retail Value: {report.summary.retailValuationDisplay}
                </div>
              </Card>
              <Card title="Low / Out of Stock">
                <div
                  style={{
                    fontSize: 20,
                    fontWeight: 700,
                    color: report.summary.lowStockCount > 0 ? 'var(--danger)' : 'var(--success)',
                  }}
                >
                  {report.summary.lowStockCount}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {report.summary.outOfStockCount} out of stock · Global min: {report.globalLowStockThreshold}
                </div>
              </Card>
              <Card title={`Dead Stock (${report.deadStockDays}+ Days)`}>
                <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--danger)' }}>
                  {report.summary.deadStockFifoValueDisplay}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {report.summary.deadStockUnits} pcs across {report.summary.deadStockVariantCount} variant(s)
                </div>
              </Card>
            </div>

            {/* 4 Report Tabs */}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', borderBottom: '1px solid var(--border)', paddingBottom: 8 }}>
              {(
                [
                  ['valuation', `FIFO Valuation (${report.valuationRows.length})`],
                  ['low-stock', `Low & Out of Stock (${report.lowStockItems.length})`],
                  ['unknown-cost', `Unknown-Cost Batches (${report.unknownCostBatches.length})`],
                  ['dead-stock', `Dead Stock (${report.deadStockItems.length})`],
                ] as Array<[StockTab, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={tab === key ? 'btn btn-primary' : 'btn'}
                  style={{ padding: '5px 10px', fontSize: 12 }}
                  onClick={() => setTab(key)}
                >
                  {label}
                </button>
              ))}
            </div>

            {tab === 'valuation' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {report.byDesign.length > 0 && (
                  <Card title="Valuation by Design">
                    <table className="kv-table" style={{ width: '100%', fontSize: 12 }}>
                      <thead>
                        <tr>
                          <th style={{ textAlign: 'left' }}>Design</th>
                          <th style={{ textAlign: 'right' }}>Variants</th>
                          <th style={{ textAlign: 'right' }}>Units</th>
                          <th style={{ textAlign: 'right' }}>Unknown Cost</th>
                          <th style={{ textAlign: 'right' }}>FIFO Cost Value</th>
                          <th style={{ textAlign: 'right' }}>Retail Value</th>
                        </tr>
                      </thead>
                      <tbody>
                        {report.byDesign.map((d) => (
                          <tr key={d.designId}>
                            <td>
                              <strong>{d.designName}</strong>{' '}
                              <span style={{ color: 'var(--text-muted)', fontFamily: 'monospace' }}>
                                ({d.designCode})
                              </span>
                            </td>
                            <td style={{ textAlign: 'right' }}>{d.variantCount}</td>
                            <td style={{ textAlign: 'right' }}>{d.totalUnits}</td>
                            <td style={{ textAlign: 'right' }}>{d.unknownCostUnits}</td>
                            <td style={{ textAlign: 'right' }}><strong>{d.fifoCostValuationDisplay}</strong></td>
                            <td style={{ textAlign: 'right' }}>{d.retailValuationDisplay}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </Card>
                )}

                <DataTable
                  columns={valuationColumns}
                  rows={report.valuationRows}
                  rowKey={(r) => r.variantId}
                  emptyMessage="No active inventory variants found."
                />
              </div>
            )}

            {tab === 'low-stock' && (
              <DataTable
                columns={lowStockColumns}
                rows={report.lowStockItems}
                rowKey={(r) => r.variantId}
                emptyMessage="All active variants are above their low-stock threshold."
              />
            )}

            {tab === 'unknown-cost' && (
              <DataTable
                columns={unknownColumns}
                rows={report.unknownCostBatches}
                rowKey={(r) => r.batchId}
                emptyMessage="All remaining stock batches have known FIFO purchase costs."
              />
            )}

            {tab === 'dead-stock' && (
              <DataTable
                columns={deadStockColumns}
                rows={report.deadStockItems}
                rowKey={(r) => r.variantId}
                emptyMessage={`No variants have been idle for ${report.deadStockDays}+ days.`}
              />
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
