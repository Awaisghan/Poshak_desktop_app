import { useCallback, useEffect, useState } from 'react';
import { FileSpreadsheet, Layers, PackagePlus, Search, ShieldCheck, SlidersHorizontal } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { DataTable, type ColumnDef } from '../../components/ui/DataTable';
import { OpeningStockImportModal } from './OpeningStockImportModal';
import { StockAdjustmentModal } from './StockAdjustmentModal';
import { StockInModal } from './StockInModal';
import { VariantBatchesModal } from './VariantBatchesModal';
import type { AuditCursor, InventoryItem, StockIntegrityReport } from '../../types/ipc';

export function LiveInventoryTab() {
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [nextCursor, setNextCursor] = useState<AuditCursor | null>(null);
  const [globalThreshold, setGlobalThreshold] = useState(2);
  const [search, setSearch] = useState('');
  const [stockFilter, setStockFilter] = useState<'all' | 'in_stock' | 'low_stock' | 'out_of_stock'>('all');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [integrityReport, setIntegrityReport] = useState<StockIntegrityReport | null>(null);

  // Modals
  const [stockInOpen, setStockInOpen] = useState(false);
  const [stockInTarget, setStockInTarget] = useState<InventoryItem | null>(null);
  const [adjustTarget, setAdjustTarget] = useState<InventoryItem | null>(null);
  const [batchesVariantId, setBatchesVariantId] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);

  const reload = useCallback(
    async (opts?: { searchTerm?: string; filter?: 'all' | 'in_stock' | 'low_stock' | 'out_of_stock' }) => {
      if (!window.poshak) return;
      setLoading(true);
      setError(null);
      try {
        const res = await window.poshak.inventory.list({
          limit: 25,
          search: (opts?.searchTerm ?? search).trim() || undefined,
          stockFilter: opts?.filter ?? stockFilter,
        });
        if (!res.ok) {
          setError(res.error.message);
          return;
        }
        setItems(res.data.items);
        setNextCursor(res.data.nextCursor);
        setGlobalThreshold(res.data.globalDefaultThreshold);
      } finally {
        setLoading(false);
      }
    },
    [search, stockFilter],
  );

  useEffect(() => {
    let cancelled = false;
    window.poshak?.inventory.list({ limit: 25, stockFilter: 'all' }).then((res) => {
      if (cancelled) return;
      setLoading(false);
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setItems(res.data.items);
      setNextCursor(res.data.nextCursor);
      setGlobalThreshold(res.data.globalDefaultThreshold);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleLoadMore = async () => {
    if (!window.poshak || !nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await window.poshak.inventory.list({
        limit: 25,
        cursor: nextCursor,
        search: search.trim() || undefined,
        stockFilter,
      });
      if (res.ok) {
        setItems((prev) => [...prev, ...res.data.items]);
        setNextCursor(res.data.nextCursor);
      }
    } finally {
      setLoadingMore(false);
    }
  };

  const handleVerifyIntegrity = async () => {
    if (!window.poshak) return;
    setError(null);
    const res = await window.poshak.inventory.verifyIntegrity();
    if (!res.ok) {
      setError(res.error.message);
      return;
    }
    setIntegrityReport(res.data);
  };

  const columns: ColumnDef<InventoryItem>[] = [
    {
      key: 'design',
      header: 'Design & SKU',
      render: (r) => (
        <div>
          <div style={{ fontWeight: 600 }}>{r.designName}</div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'monospace' }}>
            {r.designCode} · {r.sku}
          </div>
        </div>
      ),
    },
    {
      key: 'variant',
      header: 'Size / Color',
      render: (r) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {r.colorHex && (
            <span
              style={{
                width: 10,
                height: 10,
                borderRadius: '50%',
                background: r.colorHex,
                border: '1px solid var(--border)',
                display: 'inline-block',
              }}
            />
          )}
          <span>
            {r.sizeName} / {r.colorName}
          </span>
        </div>
      ),
    },
    {
      key: 'availableQty',
      header: 'Available Stock',
      render: (r) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <strong style={{ fontSize: 14 }}>{r.availableQty}</strong>
          {r.availableQty === 0 ? (
            <Badge variant="danger">Out of Stock</Badge>
          ) : r.isLowStock ? (
            <Badge variant="warning">Low (≤ {r.effectiveThreshold})</Badge>
          ) : (
            <Badge variant="success">In Stock</Badge>
          )}
        </div>
      ),
    },
    {
      key: 'valuation',
      header: 'Batch Valuation (Cost)',
      render: (r) => (
        <div style={{ fontSize: 12 }}>
          <div>{r.knownCostValuePkr}</div>
          {r.unknownCostUnits > 0 && (
            <div style={{ fontSize: 11, color: '#b45309' }}>
              + {r.unknownCostUnits} unit(s) cost unknown
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (r) => (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn"
            style={{ padding: '3px 8px', fontSize: 12 }}
            onClick={() => {
              setStockInTarget(r);
              setStockInOpen(true);
            }}
          >
            Stock In
          </button>
          <button
            type="button"
            className="btn"
            style={{ padding: '3px 8px', fontSize: 12 }}
            onClick={() => setAdjustTarget(r)}
          >
            <SlidersHorizontal size={12} />
            Adjust
          </button>
          <button
            type="button"
            className="btn"
            style={{ padding: '3px 8px', fontSize: 12 }}
            onClick={() => setBatchesVariantId(r.id)}
          >
            <Layers size={12} />
            Batches ({r.activeBatchCount})
          </button>
        </div>
      ),
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card
        title="Live Inventory & Batch Valuation"
        subtitle={`Stock quantities are derived from active FIFO batches (global default low-stock threshold: ${globalThreshold} pcs).`}
        actions={
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn" onClick={() => void handleVerifyIntegrity()}>
              <ShieldCheck size={15} />
              Verify Integrity
            </button>
            <button type="button" className="btn" onClick={() => setImportOpen(true)}>
              <FileSpreadsheet size={15} />
              Opening Stock Import
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setStockInTarget(null);
                setStockInOpen(true);
              }}
            >
              <PackagePlus size={15} />
              Stock In
            </button>
          </div>
        }
      >
        {error && <div className="alert alert-error">{error}</div>}
        {banner && <div className="alert alert-success">{banner}</div>}
        {integrityReport && (
          <div className={`alert ${integrityReport.ok ? 'alert-success' : 'alert-error'}`}>
            {integrityReport.ok
              ? `Stock integrity verified across ${integrityReport.checkedVariants} variant(s): Batch Remaining (${integrityReport.globalBatchRemaining}) = Movement Net (${integrityReport.globalMovementNet}).`
              : `Stock integrity mismatch detected on ${integrityReport.discrepancies.length} variant(s)!`}
          </div>
        )}

        <div style={{ display: 'flex', gap: 10, marginBottom: 14, flexWrap: 'wrap' }}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void reload();
            }}
            style={{ display: 'flex', gap: 8, flex: 1, minWidth: 240 }}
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
                placeholder="Search by design, SKU, or barcode..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <button type="submit" className="btn">
              Search
            </button>
          </form>

          <select
            className="input"
            value={stockFilter}
            onChange={(e) => {
              const next = e.target.value as 'all' | 'in_stock' | 'low_stock' | 'out_of_stock';
              setStockFilter(next);
              void reload({ filter: next });
            }}
          >
            <option value="all">All Stock Levels</option>
            <option value="in_stock">In Stock (&gt; 0)</option>
            <option value="low_stock">Low Stock</option>
            <option value="out_of_stock">Out of Stock (0)</option>
          </select>
        </div>

        <DataTable
          columns={columns}
          rows={items}
          rowKey={(r) => r.id}
          emptyMessage={loading ? 'Loading inventory...' : 'No active variants found.'}
        />

        {nextCursor && (
          <div style={{ display: 'flex', justifyContent: 'center', marginTop: 12 }}>
            <button
              type="button"
              className="btn"
              disabled={loadingMore}
              onClick={() => void handleLoadMore()}
            >
              {loadingMore ? 'Loading...' : 'Load More Inventory'}
            </button>
          </div>
        )}
      </Card>

      <StockInModal
        open={stockInOpen}
        initialVariant={stockInTarget}
        onClose={() => {
          setStockInOpen(false);
          setStockInTarget(null);
        }}
        onSuccess={(msg) => {
          setBanner(msg);
          void reload();
        }}
      />

      <StockAdjustmentModal
        open={Boolean(adjustTarget)}
        variant={adjustTarget}
        onClose={() => setAdjustTarget(null)}
        onSuccess={(msg) => {
          setBanner(msg);
          void reload();
        }}
      />

      <VariantBatchesModal
        open={Boolean(batchesVariantId)}
        variantId={batchesVariantId}
        onClose={() => setBatchesVariantId(null)}
        onThresholdUpdated={() => void reload()}
      />

      <OpeningStockImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onSuccess={(msg) => {
          setBanner(msg);
          void reload();
        }}
      />
    </div>
  );
}
