import { useCallback, useEffect, useState } from 'react';
import { Barcode as BarcodeIcon, Printer, RefreshCw, ScanBarcode, Search } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { DataTable, type ColumnDef } from '../../components/ui/DataTable';
import { BarcodeLookupTab } from './BarcodeLookupTab';
import { LabelPrintModal, type LabelTarget } from './LabelPrintModal';
import { VariantBarcodesModal } from './VariantBarcodesModal';
import type {
  AuditCursor,
  BarcodeItem,
  ProductDesignItem,
  ProductVariantItem,
} from '../../types/ipc';

type BarcodesTab = 'manage' | 'lookup';

export function BarcodesWorkspace() {
  const [tab, setTab] = useState<BarcodesTab>('manage');
  const [variants, setVariants] = useState<ProductVariantItem[]>([]);
  const [nextCursor, setNextCursor] = useState<AuditCursor | null>(null);
  const [designs, setDesigns] = useState<ProductDesignItem[]>([]);
  const [designId, setDesignId] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [manageVariant, setManageVariant] = useState<ProductVariantItem | null>(null);
  const [printTarget, setPrintTarget] = useState<LabelTarget | null>(null);
  const [printingVariantId, setPrintingVariantId] = useState<string | null>(null);

  const loadVariants = useCallback(async () => {
    if (!window.poshak?.variants || !window.poshak?.designs) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [varRes, desRes] = await Promise.all([
        window.poshak.variants.list({
          limit: 25,
          search: search.trim() || undefined,
          designId: designId || undefined,
          includeInactive: false,
        }),
        window.poshak.designs.list({ limit: 100, includeInactive: false }),
      ]);
      if (!varRes.ok) {
        setError(varRes.error.message);
        return;
      }
      setVariants(varRes.data.items);
      setNextCursor(varRes.data.nextCursor);
      if (desRes.ok) {
        setDesigns(desRes.data.items);
      }
    } finally {
      setLoading(false);
    }
  }, [designId, search]);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadVariants();
    }, 0);
    return () => clearTimeout(t);
  }, [loadVariants]);

  const handleLoadMore = async () => {
    if (!window.poshak?.variants || !nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await window.poshak.variants.list({
        limit: 25,
        cursor: nextCursor,
        search: search.trim() || undefined,
        designId: designId || undefined,
        includeInactive: false,
      });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setVariants((prev) => [...prev, ...res.data.items]);
      setNextCursor(res.data.nextCursor);
    } finally {
      setLoadingMore(false);
    }
  };

  const handleQuickPrint = async (v: ProductVariantItem) => {
    if (!window.poshak?.barcodes || printingVariantId) return;
    setPrintingVariantId(v.id);
    setError(null);
    try {
      const res = await window.poshak.barcodes.list({ variantId: v.id, includeInactive: false });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      const primary: BarcodeItem | undefined =
        res.data.find((b) => b.isPrimary && b.isActive) ?? res.data[0];

      if (!primary) {
        // No barcode yet — open barcode manager so owner can generate or map one immediately
        setManageVariant(v);
        return;
      }

      setPrintTarget({
        code: primary.code,
        symbology: primary.symbology,
        productName: v.designName,
        designCode: v.designCode,
        sizeName: v.sizeName,
        colorName: v.colorName,
        sku: v.sku,
        priceDisplay: `Rs. ${v.sellingPricePkr}`,
      });
    } finally {
      setPrintingVariantId(null);
    }
  };

  const columns: ColumnDef<ProductVariantItem>[] = [
    {
      key: 'sku',
      header: 'SKU & Design',
      render: (v) => (
        <div>
          <strong style={{ fontFamily: 'monospace' }}>{v.sku}</strong>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {v.designName} ({v.designCode})
          </div>
        </div>
      ),
    },
    {
      key: 'variant',
      header: 'Size / Color',
      render: (v) => (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
          <Badge variant="neutral">{v.sizeName}</Badge>
          <span>{v.colorName}</span>
        </div>
      ),
    },
    {
      key: 'price',
      header: 'Selling Price',
      render: (v) => <strong>Rs. {v.sellingPricePkr}</strong>,
    },
    {
      key: 'actions',
      header: 'Barcodes & Labels',
      render: (v) => (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn"
            style={{ padding: '4px 9px', fontSize: 12 }}
            onClick={() => setManageVariant(v)}
          >
            <BarcodeIcon size={13} /> Manage Barcodes
          </button>
          <button
            type="button"
            className="btn btn-primary"
            style={{ padding: '4px 9px', fontSize: 12 }}
            disabled={printingVariantId === v.id}
            onClick={() => void handleQuickPrint(v)}
          >
            <Printer size={13} /> {printingVariantId === v.id ? 'Loading...' : 'Print Label'}
          </button>
        </div>
      ),
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Card
        title="Barcodes & Label Printing"
        subtitle="Generate internal Code-128 barcodes, map supplier barcodes, scan/lookup any item, and print thermal hang-tag stickers."
        actions={
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className={tab === 'manage' ? 'btn btn-primary' : 'btn'}
              onClick={() => setTab('manage')}
            >
              <BarcodeIcon size={14} /> Manage &amp; Print Labels
            </button>
            <button
              type="button"
              className={tab === 'lookup' ? 'btn btn-primary' : 'btn'}
              onClick={() => setTab('lookup')}
            >
              <ScanBarcode size={14} /> Scanner &amp; Lookup
            </button>
          </div>
        }
      >
        {tab === 'manage' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {error && <div className="alert alert-error">{error}</div>}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <div style={{ position: 'relative', flex: 1, minWidth: 220 }}>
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
                  style={{ paddingLeft: 30, width: '100%' }}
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
                {designs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.designCode})
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn"
                disabled={loading}
                onClick={() => void loadVariants()}
              >
                <RefreshCw size={14} /> Refresh
              </button>
            </div>

            <DataTable
              columns={columns}
              rows={variants}
              rowKey={(v) => v.id}
              emptyMessage={
                loading
                  ? 'Loading active product variants...'
                  : 'No active variants found. Add designs and variants in Catalog & Designs first.'
              }
            />

            {nextCursor && (
              <div style={{ display: 'flex', justifyContent: 'center' }}>
                <button
                  type="button"
                  className="btn"
                  disabled={loadingMore}
                  onClick={() => void handleLoadMore()}
                >
                  {loadingMore ? 'Loading more...' : 'Load More Variants'}
                </button>
              </div>
            )}
          </div>
        ) : (
          <BarcodeLookupTab />
        )}
      </Card>

      <VariantBarcodesModal
        open={Boolean(manageVariant)}
        variant={manageVariant}
        onClose={() => setManageVariant(null)}
      />

      <LabelPrintModal
        open={Boolean(printTarget)}
        target={printTarget}
        onClose={() => setPrintTarget(null)}
      />
    </div>
  );
}
