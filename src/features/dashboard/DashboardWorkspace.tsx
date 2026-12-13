import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Boxes,
  ClipboardList,
  Receipt,
  RefreshCw,
  ShoppingCart,
  TrendingUp,
  Truck,
  Users,
  Wallet,
} from 'lucide-react';
import type { ModuleId } from '../../app/navConfig';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import type {
  BusinessDashboardData,
  SystemHealth,
  SystemInfo,
} from '../../types/ipc';

interface DashboardWorkspaceProps {
  info: SystemInfo | null;
  health: SystemHealth | null;
  systemError: string | null;
  systemLoading: boolean;
  onRefreshSystem: () => void;
  onNavigate?: (module: ModuleId) => void;
}

export function DashboardWorkspace({
  info,
  health,
  systemError,
  systemLoading,
  onRefreshSystem,
  onNavigate,
}: DashboardWorkspaceProps) {
  const [data, setData] = useState<BusinessDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const seqRef = useRef(0);

  const loadDashboard = useCallback(async () => {
    if (!window.poshak?.reports) {
      setLoading(false);
      return;
    }
    const seq = seqRef.current + 1;
    seqRef.current = seq;
    setLoading(true);
    setError(null);
    try {
      const res = await window.poshak.reports.dashboard();
      if (seq !== seqRef.current) return;
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setData(res.data);
    } finally {
      if (seq === seqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadDashboard();
    }, 0);
    return () => clearTimeout(t);
  }, [loadDashboard]);

  const handleRefreshAll = () => {
    void loadDashboard();
    onRefreshSystem();
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Quick-Action Counter Shortcuts */}
      {onNavigate && (
        <div className="dash-quick-grid">
          <button
            type="button"
            className="dash-quick-btn dash-quick-btn-primary"
            onClick={() => onNavigate('pos')}
          >
            <span
              className="dash-quick-icon"
              style={{ background: 'rgba(245, 184, 0, 0.2)', color: '#ffd86b' }}
            >
              <ShoppingCart size={18} />
            </span>
            <span>
              <span className="dash-quick-label">New Sale (POS)</span>
              <span className="dash-quick-sub">Scan barcode &amp; bill customer</span>
            </span>
          </button>

          <button
            type="button"
            className="dash-quick-btn"
            onClick={() => onNavigate('purchases')}
          >
            <span
              className="dash-quick-icon"
              style={{ background: '#eef4ff', color: '#0a2b63' }}
            >
              <ClipboardList size={18} />
            </span>
            <span>
              <span className="dash-quick-label">New Purchase</span>
              <span className="dash-quick-sub">Add supplier stock invoice</span>
            </span>
          </button>

          <button
            type="button"
            className="dash-quick-btn"
            onClick={() => onNavigate('customers')}
          >
            <span
              className="dash-quick-icon"
              style={{ background: '#ecfdf5', color: '#059669' }}
            >
              <Users size={18} />
            </span>
            <span>
              <span className="dash-quick-label">Receive Udhaar</span>
              <span className="dash-quick-sub">Customer payments &amp; ledgers</span>
            </span>
          </button>

          <button
            type="button"
            className="dash-quick-btn"
            onClick={() => onNavigate('expenses')}
          >
            <span
              className="dash-quick-icon"
              style={{ background: '#fffbeb', color: '#d97706' }}
            >
              <Receipt size={18} />
            </span>
            <span>
              <span className="dash-quick-label">Add Expense</span>
              <span className="dash-quick-sub">Rent, bills &amp; shop costs</span>
            </span>
          </button>
        </div>
      )}

      <Card
        title="Business Dashboard"
        subtitle={
          data
            ? `Business Date: ${data.businessDate} (${data.timeZone}) · ${data.monthLabel}`
            : 'Real-time overview of daily/monthly profit, cash drawer, receivables, payables, and inventory.'
        }
        actions={
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {onNavigate && (
              <button type="button" className="btn" onClick={() => onNavigate('reports-pl')}>
                <BarChart3 size={14} /> Full P&amp;L Report
              </button>
            )}
            <button
              type="button"
              className="btn"
              disabled={loading || systemLoading}
              onClick={handleRefreshAll}
            >
              <RefreshCw size={14} /> Refresh
            </button>
          </div>
        }
      >
        {error && <div className="alert alert-error">{error}</div>}
        {loading && !data ? (
          <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
            Loading business dashboard KPIs...
          </div>
        ) : !data ? (
          <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
            Dashboard metrics are unavailable.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* Unknown-cost warning if today or month has unknown-cost units */}
            {(data.today.hasUnknownCostExclusion || data.month.hasUnknownCostExclusion) && (
              <div className="alert alert-warning" style={{ fontSize: 12, margin: 0 }}>
                <strong>Unknown-Cost Notice:</strong> Profit figures exclude units with UNKNOWN FIFO
                purchase cost (Month: {data.month.unknownCostUnitsSold} sold,{' '}
                {data.month.unknownCostUnitsExchangeIssued} exchange-issued,{' '}
                {data.month.unknownCostUnitsSaleableReturned} saleable returned).
              </div>
            )}

            {/* Today's Accrual P&L */}
            <div>
              <div
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  letterSpacing: '0.07em',
                  marginBottom: 8,
                  color: 'var(--text-muted)',
                }}
              >
                TODAY&apos;S PERFORMANCE (ACCRUAL — INCLUDES CREDIT SALES)
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                  gap: 12,
                }}
              >
                <div className="dash-kpi dash-kpi-navy">
                  <div className="dash-kpi-header">
                    <span className="dash-kpi-label">Today Net Sales</span>
                    <span
                      className="dash-kpi-icon"
                      style={{ background: '#eef4ff', color: '#0a2b63' }}
                    >
                      <ShoppingCart size={14} />
                    </span>
                  </div>
                  <div className="dash-kpi-value" style={{ color: '#0a2b63' }}>
                    {data.today.netRevenueDisplay}
                  </div>
                  <div className="dash-kpi-sub">
                    {data.today.saleCount} sale(s) · {data.today.returnCount} return(s)
                  </div>
                </div>

                <div className="dash-kpi dash-kpi-indigo">
                  <div className="dash-kpi-header">
                    <span className="dash-kpi-label">Today Gross Profit</span>
                    <span
                      className="dash-kpi-icon"
                      style={{ background: '#eef2ff', color: '#4338ca' }}
                    >
                      <TrendingUp size={14} />
                    </span>
                  </div>
                  <div className="dash-kpi-value" style={{ color: '#1e1b4b' }}>
                    {data.today.grossProfitDisplay}
                  </div>
                  <div className="dash-kpi-sub">
                    Margin:{' '}
                    {data.today.grossMarginPct !== null ? `${data.today.grossMarginPct}%` : 'N/A'}
                  </div>
                </div>

                <div className="dash-kpi dash-kpi-amber">
                  <div className="dash-kpi-header">
                    <span className="dash-kpi-label">Today Expenses</span>
                    <span
                      className="dash-kpi-icon"
                      style={{ background: '#fffbeb', color: '#d97706' }}
                    >
                      <Receipt size={14} />
                    </span>
                  </div>
                  <div className="dash-kpi-value" style={{ color: 'var(--danger)' }}>
                    {data.today.operatingExpensesDisplay}
                  </div>
                  <div className="dash-kpi-sub">
                    {data.today.expenseCount} active expense(s)
                  </div>
                </div>

                <div
                  className={`dash-kpi ${
                    BigInt(data.today.netProfitPaisa) >= 0n ? 'dash-kpi-emerald' : 'dash-kpi-crimson'
                  }`}
                >
                  <div className="dash-kpi-header">
                    <span className="dash-kpi-label">Today Net Profit</span>
                    <span
                      className="dash-kpi-icon"
                      style={{
                        background:
                          BigInt(data.today.netProfitPaisa) >= 0n ? '#ecfdf5' : '#fef2f2',
                        color:
                          BigInt(data.today.netProfitPaisa) >= 0n ? '#059669' : '#b91c1c',
                      }}
                    >
                      <BarChart3 size={14} />
                    </span>
                  </div>
                  <div
                    className="dash-kpi-value"
                    style={{
                      color:
                        BigInt(data.today.netProfitPaisa) >= 0n
                          ? 'var(--success)'
                          : 'var(--danger)',
                    }}
                  >
                    {data.today.netProfitDisplay}
                  </div>
                  <div className="dash-kpi-sub">Gross Profit − Operating Expenses</div>
                </div>
              </div>
            </div>

            {/* Cash vs Drawer vs Monthly Summary */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
              <Card
                title={`This Month (${data.monthLabel})`}
                actions={
                  onNavigate && (
                    <button
                      type="button"
                      className="btn"
                      style={{ padding: '4px 10px', fontSize: 12 }}
                      onClick={() => onNavigate('reports-pl')}
                    >
                      Open P&amp;L
                    </button>
                  )
                }
              >
                <table className="kv-table" style={{ width: '100%' }}>
                  <tbody>
                    <tr>
                      <th>Monthly Net Sales</th>
                      <td style={{ textAlign: 'right' }}>
                        <strong className="tabular-nums">{data.month.netRevenueDisplay}</strong>
                      </td>
                    </tr>
                    <tr>
                      <th>Monthly Gross Profit</th>
                      <td style={{ textAlign: 'right' }} className="tabular-nums">
                        {data.month.grossProfitDisplay}
                      </td>
                    </tr>
                    <tr>
                      <th>Monthly Operating Expenses</th>
                      <td
                        style={{ textAlign: 'right', color: 'var(--danger)' }}
                        className="tabular-nums"
                      >
                        −{data.month.operatingExpensesDisplay}
                      </td>
                    </tr>
                    <tr>
                      <th>
                        <strong>Monthly Net Profit</strong>
                      </th>
                      <td style={{ textAlign: 'right' }}>
                        <strong
                          className="tabular-nums"
                          style={{
                            color:
                              BigInt(data.month.netProfitPaisa) >= 0n
                                ? 'var(--success)'
                                : 'var(--danger)',
                          }}
                        >
                          {data.month.netProfitDisplay}
                        </strong>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </Card>

              <Card
                title="Cash Collected Today vs. Cash Drawer"
                actions={
                  onNavigate && (
                    <button
                      type="button"
                      className="btn"
                      style={{ padding: '4px 10px', fontSize: 12 }}
                      onClick={() => onNavigate('cash')}
                    >
                      <Wallet size={12} /> Cash Drawer
                    </button>
                  )
                }
              >
                <table className="kv-table" style={{ width: '100%' }}>
                  <tbody>
                    <tr>
                      <th>Customer Cash Received Today</th>
                      <td style={{ textAlign: 'right' }}>
                        <strong className="tabular-nums">
                          {data.today.customerCashReceivedDisplay}
                        </strong>
                        <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                          POS {data.today.posCashCollectedDisplay} · Udhaar{' '}
                          {data.today.udhaarCashCollectedDisplay}
                        </div>
                      </td>
                    </tr>
                    <tr>
                      <th>Drawer Status</th>
                      <td style={{ textAlign: 'right' }}>
                        <Badge variant={data.cashDrawer.status === 'OPEN' ? 'success' : 'warning'}>
                          {data.cashDrawer.status}{' '}
                          {data.cashDrawer.sessionNo ? `(${data.cashDrawer.sessionNo})` : ''}
                        </Badge>
                      </td>
                    </tr>
                    <tr>
                      <th>Drawer Cash In / Out</th>
                      <td style={{ textAlign: 'right', fontSize: 12 }} className="tabular-nums">
                        <span style={{ color: 'var(--success)', fontWeight: 600 }}>
                          +{data.cashDrawer.totalCashInDisplay}
                        </span>
                        {' / '}
                        <span style={{ color: 'var(--danger)', fontWeight: 600 }}>
                          −{data.cashDrawer.totalCashOutDisplay}
                        </span>
                      </td>
                    </tr>
                    <tr>
                      <th>
                        <strong>Expected Drawer Balance</strong>
                      </th>
                      <td style={{ textAlign: 'right' }}>
                        <strong className="tabular-nums" style={{ color: '#0a2b63' }}>
                          {data.cashDrawer.expectedBalanceDisplay ?? 'Drawer Closed'}
                        </strong>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </Card>
            </div>

            {/* Accounts & Inventory Alerts */}
            <div>
              <div
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  letterSpacing: '0.07em',
                  marginBottom: 8,
                  color: 'var(--text-muted)',
                }}
              >
                ACCOUNTS &amp; INVENTORY HEALTH
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                  gap: 12,
                }}
              >
                <div className="dash-kpi dash-kpi-navy">
                  <div className="dash-kpi-header">
                    <span className="dash-kpi-label">Customer Udhaar</span>
                    {onNavigate && (
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: '3px 7px', fontSize: 11 }}
                        onClick={() => onNavigate('customers')}
                        title="Open Customers & Udhaar"
                      >
                        <Users size={12} />
                      </button>
                    )}
                  </div>
                  <div className="dash-kpi-value" style={{ color: '#0a2b63' }}>
                    {data.accounts.customerOutstandingUdhaarDisplay}
                  </div>
                  <div className="dash-kpi-sub">
                    {data.accounts.customersWithPendingCount} customer(s) with pending udhaar
                  </div>
                </div>

                <div className="dash-kpi dash-kpi-amber">
                  <div className="dash-kpi-header">
                    <span className="dash-kpi-label">Supplier Payables</span>
                    {onNavigate && (
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: '3px 7px', fontSize: 11 }}
                        onClick={() => onNavigate('suppliers')}
                        title="Open Suppliers"
                      >
                        <Truck size={12} />
                      </button>
                    )}
                  </div>
                  <div className="dash-kpi-value" style={{ color: '#b45309' }}>
                    {data.accounts.supplierPayableBalanceDisplay}
                  </div>
                  <div className="dash-kpi-sub">
                    {data.accounts.suppliersWithPayableCount} supplier(s) with payable
                  </div>
                </div>

                <div className="dash-kpi dash-kpi-emerald">
                  <div className="dash-kpi-header">
                    <span className="dash-kpi-label">Total Stock Quantity</span>
                    {onNavigate && (
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: '3px 7px', fontSize: 11 }}
                        onClick={() => onNavigate('inventory')}
                        title="Open Inventory"
                      >
                        <Boxes size={12} />
                      </button>
                    )}
                  </div>
                  <div className="dash-kpi-value" style={{ color: '#0f172a' }}>
                    {data.inventory.totalStockUnits.toLocaleString()} pcs
                  </div>
                  <div className="dash-kpi-sub">
                    Across {data.inventory.activeVariantCount} active variant(s)
                  </div>
                </div>

                <div
                  className={`dash-kpi ${
                    data.inventory.lowStockVariantCount > 0
                      ? 'dash-kpi-crimson'
                      : 'dash-kpi-emerald'
                  }`}
                >
                  <div className="dash-kpi-header">
                    <span className="dash-kpi-label">Low-Stock Alerts</span>
                    {onNavigate && (
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: '3px 7px', fontSize: 11 }}
                        onClick={() => onNavigate('reports-stock')}
                        title="Open Stock Reports"
                      >
                        <AlertTriangle size={12} />
                      </button>
                    )}
                  </div>
                  <div
                    className="dash-kpi-value"
                    style={{
                      color:
                        data.inventory.lowStockVariantCount > 0
                          ? 'var(--danger)'
                          : 'var(--success)',
                    }}
                  >
                    {data.inventory.lowStockVariantCount}
                  </div>
                  <div className="dash-kpi-sub">
                    {data.inventory.outOfStockVariantCount} out of stock ·{' '}
                    {data.inventory.quarantinedDamagedUnits} quarantined
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </Card>

      {/* Compact System Health Status Strip */}
      <Card title="System & Offline Storage Status">
        {systemError ? (
          <Badge variant="danger">{systemError}</Badge>
        ) : (
          <div
            style={{
              display: 'flex',
              gap: 8,
              flexWrap: 'wrap',
              alignItems: 'center',
              fontSize: 12,
            }}
          >
            <Badge variant={health?.status === 'ready' ? 'success' : 'warning'}>
              Storage: {health?.status ?? 'checking'}
            </Badge>
            <Badge variant={health?.databaseInitialized ? 'success' : 'neutral'}>
              SQLite: {health?.databaseInitialized ? 'Ready' : 'Initializing'}
            </Badge>
            <Badge variant="success">contextIsolation</Badge>
            <Badge variant="success">sandbox</Badge>
            {info && (
              <span style={{ color: 'var(--text-muted)', marginLeft: 'auto' }}>
                v{info.version} · {info.platform} ({info.arch})
              </span>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
