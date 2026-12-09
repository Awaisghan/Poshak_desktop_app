import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { DataTable, type ColumnDef } from '../../components/ui/DataTable';
import type { AuditCursor, StockMovementItem, StockMovementType } from '../../types/ipc';

export function MovementLedgerTab() {
  const [items, setItems] = useState<StockMovementItem[]>([]);
  const [nextCursor, setNextCursor] = useState<AuditCursor | null>(null);
  const [movementType, setMovementType] = useState<StockMovementType | ''>('');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadPage = useCallback(async (typeFilter: StockMovementType | '', cursor?: AuditCursor | null) => {
    if (!window.poshak) return;
    const res = await window.poshak.inventory.listMovements({
      limit: 30,
      cursor: cursor ?? undefined,
      movementType: typeFilter || undefined,
    });
    if (!res.ok) {
      setError(res.error.message);
      return;
    }
    if (cursor) {
      setItems((prev) => [...prev, ...res.data.items]);
    } else {
      setItems(res.data.items);
    }
    setNextCursor(res.data.nextCursor);
  }, []);

  useEffect(() => {
    let cancelled = false;
    window.poshak?.inventory
      .listMovements({ limit: 30, movementType: movementType || undefined })
      .then((res) => {
        if (cancelled) return;
        setLoading(false);
        if (!res.ok) {
          setError(res.error.message);
          return;
        }
        setError(null);
        setItems(res.data.items);
        setNextCursor(res.data.nextCursor);
      });
    return () => {
      cancelled = true;
    };
  }, [movementType]);

  const handleLoadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      await loadPage(movementType, nextCursor);
    } finally {
      setLoadingMore(false);
    }
  };

  const columns: ColumnDef<StockMovementItem>[] = [
    {
      key: 'createdAt',
      header: 'Date & Time',
      render: (r) => <span style={{ fontSize: 12 }}>{new Date(r.createdAt).toLocaleString()}</span>,
    },
    {
      key: 'variant',
      header: 'Variant / SKU',
      render: (r) => (
        <div>
          <div style={{ fontWeight: 600, fontSize: 12 }}>{r.designName ?? '—'}</div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'monospace' }}>
            {r.sku ?? r.variantId} · {r.sizeName}/{r.colorName}
          </div>
        </div>
      ),
    },
    {
      key: 'movementType',
      header: 'Movement',
      render: (r) => (
        <Badge variant={r.quantityDelta > 0 ? 'success' : 'warning'}>{r.movementType}</Badge>
      ),
    },
    {
      key: 'quantityDelta',
      header: 'Qty Change',
      render: (r) => (
        <strong style={{ color: r.quantityDelta > 0 ? '#15803d' : '#b45309' }}>
          {r.quantityDelta > 0 ? `+${r.quantityDelta}` : r.quantityDelta}
        </strong>
      ),
    },
    {
      key: 'unitCost',
      header: 'Unit Cost',
      render: (r) => (
        <Badge variant={r.costStatus === 'KNOWN' ? 'neutral' : 'warning'}>
          {r.unitCostDisplay}
        </Badge>
      ),
    },
    {
      key: 'reason',
      header: 'Reason / Actor',
      render: (r) => (
        <div>
          <div style={{ fontSize: 12 }}>{r.reason}</div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>By {r.actorName}</div>
        </div>
      ),
    },
  ];

  return (
    <Card
      title="Immutable Stock Movement Ledger"
      subtitle="Append-only record of every opening stock, receipt, adjustment, and outbound movement."
      actions={
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <select
            className="input"
            value={movementType}
            onChange={(e) => setMovementType(e.target.value as StockMovementType | '')}
          >
            <option value="">All Movement Types</option>
            <option value="OPENING_STOCK">OPENING_STOCK</option>
            <option value="STOCK_RECEIVED">STOCK_RECEIVED</option>
            <option value="STOCK_ADJUSTMENT_IN">STOCK_ADJUSTMENT_IN</option>
            <option value="STOCK_ADJUSTMENT_OUT">STOCK_ADJUSTMENT_OUT</option>
            <option value="STOCK_OUT">STOCK_OUT</option>
          </select>
          <button
            type="button"
            className="btn"
            onClick={() => void loadPage(movementType)}
            disabled={loading}
          >
            <RefreshCw size={14} />
            Refresh
          </button>
        </div>
      }
    >
      {error && <div className="alert alert-error">{error}</div>}

      <DataTable
        columns={columns}
        rows={items}
        rowKey={(r) => r.id}
        emptyMessage={loading ? 'Loading movements...' : 'No stock movements recorded yet.'}
      />

      {nextCursor && (
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: 12 }}>
          <button
            type="button"
            className="btn"
            disabled={loadingMore}
            onClick={() => void handleLoadMore()}
          >
            {loadingMore ? 'Loading...' : 'Load More Movements'}
          </button>
        </div>
      )}
    </Card>
  );
}
