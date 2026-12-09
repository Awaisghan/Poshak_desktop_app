import { useCallback, useEffect, useState } from 'react';
import { Eye, Search } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { DataTable, type ColumnDef } from '../../components/ui/DataTable';
import { SaleDetailModal } from './SaleDetailModal';
import type { AuditCursor, SaleRecord } from '../../types/ipc';

export function SalesHistoryTab() {
  const [items, setItems] = useState<SaleRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<AuditCursor | null>(null);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedSale, setSelectedSale] = useState<SaleRecord | null>(null);

  const reload = useCallback(async () => {
    if (!window.poshak) return;
    setLoading(true);
    setError(null);
    try {
      const res = await window.poshak.sales.list({
        limit: 25,
        search: search.trim() || undefined,
      });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setItems(res.data.items);
      setNextCursor(res.data.nextCursor);
    } finally {
      setLoading(false);
    }
  }, [search]);

  useEffect(() => {
    let cancelled = false;
    window.poshak?.sales.list({ limit: 25 }).then((res) => {
      if (cancelled) return;
      setLoading(false);
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setItems(res.data.items);
      setNextCursor(res.data.nextCursor);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleLoadMore = async () => {
    if (!window.poshak || !nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await window.poshak.sales.list({
        limit: 25,
        cursor: nextCursor,
        search: search.trim() || undefined,
      });
      if (res.ok) {
        setItems((prev) => [...prev, ...res.data.items]);
        setNextCursor(res.data.nextCursor);
      }
    } finally {
      setLoadingMore(false);
    }
  };

  const columns: ColumnDef<SaleRecord>[] = [
    {
      key: 'invoiceNo',
      header: 'Invoice #',
      render: (r) => <strong>{r.invoiceNo}</strong>,
    },
    {
      key: 'soldAt',
      header: 'Date & Time',
      render: (r) => <span style={{ fontSize: 12 }}>{new Date(r.soldAt).toLocaleString()}</span>,
    },
    {
      key: 'items',
      header: 'Items',
      render: (r) => `${r.items.reduce((s, i) => s + i.quantity, 0)} pc(s)`,
    },
    {
      key: 'total',
      header: 'Grand Total',
      render: (r) => <strong>{r.grandTotalDisplay}</strong>,
    },
    {
      key: 'payment',
      header: 'Cash Payment',
      render: (r) => (
        <Badge variant="success">
          {r.payments[0]?.method ?? 'CASH'} · {r.payments[0]?.status ?? 'PAID'}
        </Badge>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (r) => (
        <button
          type="button"
          className="btn"
          style={{ padding: '3px 8px', fontSize: 12 }}
          onClick={() => setSelectedSale(r)}
        >
          <Eye size={13} />
          View / Reprint
        </button>
      ),
    },
  ];

  return (
    <Card
      title="Sales History"
      subtitle="Completed POS invoices are read-only. Select any invoice to view details or reprint the receipt."
    >
      {error && <div className="alert alert-error">{error}</div>}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void reload();
        }}
        style={{ display: 'flex', gap: 8, marginBottom: 14 }}
      >
        <div style={{ position: 'relative', flex: 1 }}>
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
            placeholder="Search by POS invoice # or SKU..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <button type="submit" className="btn">
          Search
        </button>
      </form>

      <DataTable
        columns={columns}
        rows={items}
        rowKey={(r) => r.id}
        emptyMessage={loading ? 'Loading sales history...' : 'No completed sales yet.'}
      />

      {nextCursor && (
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: 12 }}>
          <button
            type="button"
            className="btn"
            disabled={loadingMore}
            onClick={() => void handleLoadMore()}
          >
            {loadingMore ? 'Loading...' : 'Load More Sales'}
          </button>
        </div>
      )}

      <SaleDetailModal
        open={Boolean(selectedSale)}
        sale={selectedSale}
        onClose={() => setSelectedSale(null)}
      />
    </Card>
  );
}
