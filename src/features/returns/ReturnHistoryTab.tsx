import { useCallback, useEffect, useState } from 'react';
import { Eye, Search } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { DataTable, type ColumnDef } from '../../components/ui/DataTable';
import type { ReturnType, SalesReturnRecord } from '../../types/ipc';
import { ReturnDetailModal } from './ReturnDetailModal';

export function ReturnHistoryTab() {
  const [items, setItems] = useState<SalesReturnRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<{ processedAt: string; id: string } | null>(null);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'' | ReturnType>('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<SalesReturnRecord | null>(null);

  const loadReturns = useCallback(
    async (cursor?: { processedAt: string; id: string } | null) => {
      if (!window.poshak?.returns) return;
      setLoading(true);
      setError(null);
      try {
        const res = await window.poshak.returns.list({
          limit: 25,
          cursor: cursor ?? null,
          search: search.trim() || undefined,
          type: typeFilter || undefined,
        });
        if (!res.ok) {
          setError(res.error.message);
          return;
        }
        setItems((prev) => (cursor ? [...prev, ...res.data.items] : res.data.items));
        setNextCursor(res.data.nextCursor);
      } finally {
        setLoading(false);
      }
    },
    [search, typeFilter],
  );

  useEffect(() => {
    const t = setTimeout(() => {
      void loadReturns(null);
    }, 0);
    return () => clearTimeout(t);
  }, [loadReturns]);

  const columns: Array<ColumnDef<SalesReturnRecord>> = [
    {
      key: 'returnNo',
      header: 'Return No',
      render: (r) => <strong>{r.returnNo}</strong>,
    },
    {
      key: 'type',
      header: 'Type',
      render: (r) => (
        <Badge variant={r.type === 'EXCHANGE' ? 'accent' : 'success'}>{r.type}</Badge>
      ),
    },
    {
      key: 'originalInvoiceNo',
      header: 'Orig. Invoice',
      render: (r) => r.originalInvoiceNo,
    },
    {
      key: 'settlementType',
      header: 'Settlement',
      render: (r) => {
        if (r.settlementType === 'CASH_REFUND') {
          return `Refund ${r.cashRefundDisplay}`;
        }
        if (r.settlementType === 'CASH_ADDITIONAL_PAYMENT') {
          return `Paid +${r.netDifferenceDisplay}`;
        }
        return r.settlementType === 'EVEN_EXCHANGE' ? 'Even Exchange' : 'No Cash Movement';
      },
    },
    {
      key: 'reason',
      header: 'Reason',
      render: (r) => <span style={{ fontSize: 12 }}>{r.reason}</span>,
    },
    {
      key: 'processedAt',
      header: 'Processed',
      render: (r) => new Date(r.processedAt).toLocaleString(),
    },
    {
      key: 'actions',
      header: '',
      render: (r) => (
        <button
          type="button"
          className="btn"
          style={{ padding: '4px 8px', fontSize: 12 }}
          onClick={() => setSelected(r)}
        >
          <Eye size={13} /> Details
        </button>
      ),
    },
  ];

  return (
    <Card
      title="Return & Exchange History"
      subtitle="Read-only record of completed returns, exchanges, settlements, and receipt reprints"
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ position: 'relative', flex: 1, minWidth: 220 }}>
            <Search
              size={14}
              style={{ position: 'absolute', left: 10, top: 11, color: 'var(--text-muted)' }}
            />
            <input
              type="text"
              className="input"
              style={{ paddingLeft: 30, width: '100%' }}
              placeholder="Search by return no, original invoice, or reason..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <select
            className="input"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as '' | ReturnType)}
          >
            <option value="">All Types</option>
            <option value="RETURN">Returns Only</option>
            <option value="EXCHANGE">Exchanges Only</option>
          </select>
        </div>

        {error && <div className="alert alert-error">{error}</div>}

        <DataTable
          columns={columns}
          rows={items}
          rowKey={(r) => r.id}
          emptyMessage={loading ? 'Loading returns...' : 'No returns or exchanges recorded yet.'}
          hasMore={Boolean(nextCursor)}
          loadingMore={loading}
          onLoadMore={() => {
            if (nextCursor) void loadReturns(nextCursor);
          }}
        />
      </div>

      <ReturnDetailModal
        key={selected?.id ?? 'closed'}
        open={Boolean(selected)}
        salesReturn={selected}
        onClose={() => setSelected(null)}
      />
    </Card>
  );
}
