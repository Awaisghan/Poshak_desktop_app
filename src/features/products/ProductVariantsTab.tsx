import { useCallback, useEffect, useState } from 'react';
import { Grid3X3, Plus, Search } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { CurrencyInput } from '../../components/ui/CurrencyInput';
import { DataTable, type ColumnDef } from '../../components/ui/DataTable';
import { Modal } from '../../components/ui/Modal';
import { VariantBarcodesModal } from '../barcodes/VariantBarcodesModal';
import { validatePkrInput } from '../../utils/currencyInput';
import type {
  AuditCursor,
  ColorOptionItem,
  ProductDesignItem,
  ProductVariantItem,
  SizeOptionItem,
} from '../../types/ipc';

export function ProductVariantsTab() {
  const [items, setItems] = useState<ProductVariantItem[]>([]);
  const [nextCursor, setNextCursor] = useState<AuditCursor | null>(null);
  const [designs, setDesigns] = useState<ProductDesignItem[]>([]);
  const [sizes, setSizes] = useState<SizeOptionItem[]>([]);
  const [colors, setColors] = useState<ColorOptionItem[]>([]);

  const [search, setSearch] = useState('');
  const [filterDesignId, setFilterDesignId] = useState('');
  const [filterSizeId, setFilterSizeId] = useState('');
  const [filterColorId, setFilterColorId] = useState('');
  const [includeInactive, setIncludeInactive] = useState(true);

  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  // Single create modal
  const [singleOpen, setSingleOpen] = useState(false);
  const [singleDesignId, setSingleDesignId] = useState('');
  const [singleSizeId, setSingleSizeId] = useState('');
  const [singleColorId, setSingleColorId] = useState('');
  const [singlePrice, setSinglePrice] = useState('');
  const [singleSaving, setSingleSaving] = useState(false);
  const [singleError, setSingleError] = useState<string | null>(null);

  // Bulk matrix modal
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkDesignId, setBulkDesignId] = useState('');
  const [bulkSizeIds, setBulkSizeIds] = useState<string[]>([]);
  const [bulkColorIds, setBulkColorIds] = useState<string[]>([]);
  const [bulkPrice, setBulkPrice] = useState('');
  const [bulkExistingKeys, setBulkExistingKeys] = useState<Set<string>>(new Set());
  const [bulkSaving, setBulkSaving] = useState(false);
  const [bulkError, setBulkError] = useState<string | null>(null);

  // Edit price modal
  const [editing, setEditing] = useState<ProductVariantItem | null>(null);
  const [editPrice, setEditPrice] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // Archive/Restore dialog
  const [archiveTarget, setArchiveTarget] = useState<ProductVariantItem | null>(null);
  const [archiving, setArchiving] = useState(false);

  // Barcodes modal
  const [barcodeTarget, setBarcodeTarget] = useState<ProductVariantItem | null>(null);

  const fetchInitial = useCallback(
    async (opts?: {
      searchTerm?: string;
      dId?: string;
      sId?: string;
      cId?: string;
      showArchived?: boolean;
    }) => {
      if (!window.poshak?.variants || !window.poshak?.designs || !window.poshak?.catalog) {
        return {
          items: [] as ProductVariantItem[],
          nextCursor: null as AuditCursor | null,
          designs: [] as ProductDesignItem[],
          sizes: [] as SizeOptionItem[],
          colors: [] as ColorOptionItem[],
          error: 'Variants IPC bridge unavailable.',
        };
      }

      const [varRes, desRes, sizeRes, colRes] = await Promise.all([
        window.poshak.variants.list({
          limit: 25,
          search: opts?.searchTerm?.trim() || undefined,
          designId: opts?.dId || undefined,
          sizeId: opts?.sId || undefined,
          colorId: opts?.cId || undefined,
          includeInactive: opts?.showArchived ?? true,
        }),
        window.poshak.designs.list({ limit: 100, includeInactive: false }),
        window.poshak.catalog.listSizes({ includeInactive: false }),
        window.poshak.catalog.listColors({ includeInactive: false }),
      ]);

      const err = !varRes.ok
        ? varRes.error.message
        : !desRes.ok
          ? desRes.error.message
          : !sizeRes.ok
            ? sizeRes.error.message
            : !colRes.ok
              ? colRes.error.message
              : null;

      return {
        items: varRes.ok ? varRes.data.items : [],
        nextCursor: varRes.ok ? varRes.data.nextCursor : null,
        designs: desRes.ok ? desRes.data.items : [],
        sizes: sizeRes.ok ? sizeRes.data : [],
        colors: colRes.ok ? colRes.data : [],
        error: err,
      };
    },
    [],
  );

  const reload = useCallback(
    async (overrides?: {
      searchTerm?: string;
      dId?: string;
      sId?: string;
      cId?: string;
      showArchived?: boolean;
    }) => {
      setLoading(true);
      const res = await fetchInitial({
        searchTerm: overrides?.searchTerm ?? search,
        dId: overrides?.dId ?? filterDesignId,
        sId: overrides?.sId ?? filterSizeId,
        cId: overrides?.cId ?? filterColorId,
        showArchived: overrides?.showArchived ?? includeInactive,
      });
      setItems(res.items);
      setNextCursor(res.nextCursor);
      setDesigns(res.designs);
      setSizes(res.sizes);
      setColors(res.colors);
      setError(res.error);
      setLoading(false);
    },
    [fetchInitial, search, filterDesignId, filterSizeId, filterColorId, includeInactive],
  );

  useEffect(() => {
    let cancelled = false;
    fetchInitial({ showArchived: true }).then((res) => {
      if (cancelled) return;
      setItems(res.items);
      setNextCursor(res.nextCursor);
      setDesigns(res.designs);
      setSizes(res.sizes);
      setColors(res.colors);
      setError(res.error);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [fetchInitial]);

  const handleLoadMore = async () => {
    if (!window.poshak?.variants || !nextCursor) return;
    setLoadingMore(true);
    const res = await window.poshak.variants.list({
      limit: 25,
      cursor: nextCursor,
      search: search.trim() || undefined,
      designId: filterDesignId || undefined,
      sizeId: filterSizeId || undefined,
      colorId: filterColorId || undefined,
      includeInactive,
    });
    if (res.ok) {
      setItems((prev) => [...prev, ...res.data.items]);
      setNextCursor(res.data.nextCursor);
    } else {
      setError(res.error.message);
    }
    setLoadingMore(false);
  };

  const loadExistingPairsForDesign = async (designId: string) => {
    if (!window.poshak?.variants || !designId) {
      setBulkExistingKeys(new Set());
      return;
    }
    const res = await window.poshak.variants.list({
      limit: 100,
      designId,
      includeInactive: true,
    });
    if (res.ok) {
      setBulkExistingKeys(new Set(res.data.items.map((v) => `${v.sizeId}:${v.colorId}`)));
    }
  };

  const openSingleCreate = () => {
    setSingleDesignId(designs[0]?.id ?? '');
    setSingleSizeId(sizes[0]?.id ?? '');
    setSingleColorId(colors[0]?.id ?? '');
    setSinglePrice('');
    setSingleError(null);
    setSingleOpen(true);
  };

  const openBulkCreate = async () => {
    const initialDesignId = designs[0]?.id ?? '';
    setBulkDesignId(initialDesignId);
    setBulkSizeIds(sizes.slice(0, 3).map((s) => s.id));
    setBulkColorIds(colors.slice(0, 2).map((c) => c.id));
    setBulkPrice('');
    setBulkError(null);
    setBulkOpen(true);
    await loadExistingPairsForDesign(initialDesignId);
  };

  const handleSingleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak?.variants) return;

    const priceCheck = validatePkrInput(singlePrice, { required: true });
    if (!priceCheck.valid || !priceCheck.normalizedForIpc) {
      setSingleError(priceCheck.error ?? 'Invalid price.');
      return;
    }

    setSingleSaving(true);
    setSingleError(null);

    const res = await window.poshak.variants.create({
      designId: singleDesignId,
      sizeId: singleSizeId,
      colorId: singleColorId,
      sellingPricePkr: priceCheck.normalizedForIpc,
    });
    setSingleSaving(false);

    if (!res.ok) {
      setSingleError(res.error.message);
      return;
    }

    setSingleOpen(false);
    setBanner(`Created variant ${res.data.sku}.`);
    await reload();
  };

  const handleBulkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak?.variants) return;

    const priceCheck = validatePkrInput(bulkPrice, { required: true });
    if (!priceCheck.valid || !priceCheck.normalizedForIpc) {
      setBulkError(priceCheck.error ?? 'Invalid price.');
      return;
    }

    if (bulkSizeIds.length === 0 || bulkColorIds.length === 0) {
      setBulkError('Select at least one size and one color.');
      return;
    }

    setBulkSaving(true);
    setBulkError(null);

    const res = await window.poshak.variants.bulkCreate({
      designId: bulkDesignId,
      sizeIds: bulkSizeIds,
      colorIds: bulkColorIds,
      sellingPricePkr: priceCheck.normalizedForIpc,
    });
    setBulkSaving(false);

    if (!res.ok) {
      setBulkError(res.error.message);
      return;
    }

    setBulkOpen(false);
    setBanner(
      `Bulk matrix complete: ${res.data.createdCount} created, ${res.data.skippedCount} skipped.`,
    );
    await reload();
  };

  const openEditPrice = (variant: ProductVariantItem) => {
    setEditing(variant);
    const whole = BigInt(variant.sellingPricePaisa) / 100n;
    const frac = (BigInt(variant.sellingPricePaisa) % 100n).toString().padStart(2, '0');
    setEditPrice(frac === '00' ? whole.toString() : `${whole.toString()}.${frac}`);
    setEditError(null);
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing || !window.poshak?.variants) return;

    const priceCheck = validatePkrInput(editPrice, { required: true });
    if (!priceCheck.valid || !priceCheck.normalizedForIpc) {
      setEditError(priceCheck.error ?? 'Invalid price.');
      return;
    }

    setEditSaving(true);
    setEditError(null);

    const res = await window.poshak.variants.update({
      id: editing.id,
      sellingPricePkr: priceCheck.normalizedForIpc,
    });
    setEditSaving(false);

    if (!res.ok) {
      setEditError(res.error.message);
      return;
    }

    setEditing(null);
    setBanner(`Updated price for ${res.data.sku} to PKR ${res.data.sellingPricePkr}.`);
    await reload();
  };

  const handleConfirmArchive = async () => {
    if (!archiveTarget || !window.poshak?.variants) return;
    setArchiving(true);
    const res = await window.poshak.variants.update({
      id: archiveTarget.id,
      isActive: !archiveTarget.isActive,
    });
    setArchiving(false);
    if (!res.ok) {
      setError(res.error.message);
    } else {
      setArchiveTarget(null);
      await reload();
    }
  };

  const toggleSelection = (list: string[], id: string, setter: (next: string[]) => void) => {
    if (list.includes(id)) {
      setter(list.filter((item) => item !== id));
    } else {
      setter([...list, id]);
    }
  };

  const totalBulkCombinations = bulkSizeIds.length * bulkColorIds.length;
  let bulkSkippedPreview = 0;
  for (const sid of bulkSizeIds) {
    for (const cid of bulkColorIds) {
      if (bulkExistingKeys.has(`${sid}:${cid}`)) {
        bulkSkippedPreview += 1;
      }
    }
  }
  const bulkNewPreview = totalBulkCombinations - bulkSkippedPreview;

  const columns: Array<ColumnDef<ProductVariantItem>> = [
    {
      key: 'sku',
      header: 'Immutable SKU',
      render: (r) => <span className="mono">{r.sku}</span>,
    },
    {
      key: 'design',
      header: 'Product Design',
      render: (r) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span>
            {r.designName} <span className="mono">({r.designCode})</span>
          </span>
          {!r.designActive && <Badge variant="warning">Archived Design</Badge>}
        </div>
      ),
    },
    {
      key: 'size',
      header: 'Size',
      render: (r) => (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          {r.sizeName}
          {!r.sizeActive && <Badge variant="warning">Archived</Badge>}
        </span>
      ),
    },
    {
      key: 'color',
      header: 'Color',
      render: (r) => (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          {r.colorHex && (
            <span
              style={{
                width: 12,
                height: 12,
                borderRadius: 3,
                backgroundColor: r.colorHex,
                border: '1px solid var(--border-strong)',
              }}
            />
          )}
          {r.colorName}
          {!r.colorActive && <Badge variant="warning">Archived</Badge>}
        </span>
      ),
    },
    {
      key: 'price',
      header: 'Selling Price',
      render: (r) => <span className="tabular-nums">PKR {r.sellingPricePkr}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => (
        <Badge variant={r.isActive ? 'success' : 'neutral'}>
          {r.isActive ? 'Active' : 'Archived'}
        </Badge>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (r) => (
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className="btn"
            onClick={() => setBarcodeTarget(r)}
            style={{ padding: '3px 8px' }}
          >
            Barcodes
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => openEditPrice(r)}
            style={{ padding: '3px 8px' }}
          >
            Edit Price
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => setArchiveTarget(r)}
            style={{ padding: '3px 8px' }}
          >
            {r.isActive ? 'Archive' : 'Restore'}
          </button>
        </div>
      ),
    },
  ];

  const canCreateVariants = designs.length > 0 && sizes.length > 0 && colors.length > 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card
        title="Product Variants & Immutable SKUs"
        subtitle="Manage sellable Size × Color combinations and PKR selling prices."
        actions={
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="btn"
              disabled={!canCreateVariants}
              onClick={() => void openBulkCreate()}
            >
              <Grid3X3 size={14} /> Bulk Matrix
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!canCreateVariants}
              onClick={openSingleCreate}
            >
              <Plus size={14} /> Add Variant
            </button>
          </div>
        }
      >
        {!canCreateVariants && !loading && (
          <div style={{ marginBottom: 12 }}>
            <Badge variant="warning">
              Add at least one active Design, Size, and Color before creating variants.
            </Badge>
          </div>
        )}

        {banner && (
          <div style={{ marginBottom: 12 }}>
            <Badge variant="success">{banner}</Badge>
          </div>
        )}

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void reload({ searchTerm: search });
            }}
            placeholder="Search by SKU, design code, or name..."
            style={{
              flex: 1,
              minWidth: 220,
              padding: '6px 10px',
              borderRadius: 6,
              border: '1px solid var(--border-strong)',
            }}
          />
          <select
            value={filterDesignId}
            onChange={(e) => {
              setFilterDesignId(e.target.value);
              void reload({ dId: e.target.value });
            }}
            style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border-strong)', background: '#fff' }}
          >
            <option value="">All Designs</option>
            {designs.map((d) => (
              <option key={d.id} value={d.id}>
                {d.designCode} — {d.name}
              </option>
            ))}
          </select>
          <select
            value={filterSizeId}
            onChange={(e) => {
              setFilterSizeId(e.target.value);
              void reload({ sId: e.target.value });
            }}
            style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border-strong)', background: '#fff' }}
          >
            <option value="">All Sizes</option>
            {sizes.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <select
            value={filterColorId}
            onChange={(e) => {
              setFilterColorId(e.target.value);
              void reload({ cId: e.target.value });
            }}
            style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border-strong)', background: '#fff' }}
          >
            <option value="">All Colors</option>
            {colors.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <select
            value={includeInactive ? 'all' : 'active'}
            onChange={(e) => {
              const show = e.target.value === 'all';
              setIncludeInactive(show);
              void reload({ showArchived: show });
            }}
            style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border-strong)', background: '#fff' }}
          >
            <option value="all">Active & Archived</option>
            <option value="active">Active Only</option>
          </select>
          <button type="button" className="btn" onClick={() => void reload()}>
            <Search size={14} /> Search
          </button>
        </div>

        {error && (
          <div style={{ marginBottom: 12 }}>
            <Badge variant="danger">{error}</Badge>
          </div>
        )}

        {loading ? (
          <p style={{ margin: 0, color: 'var(--text-muted)' }}>Loading variants...</p>
        ) : (
          <DataTable
            columns={columns}
            rows={items}
            rowKey={(r) => r.id}
            emptyMessage="No variants created yet. Use 'Add Variant' or 'Bulk Matrix' to generate variants."
            hasMore={nextCursor !== null}
            loadingMore={loadingMore}
            onLoadMore={() => void handleLoadMore()}
          />
        )}
      </Card>

      {/* Single Variant Modal */}
      <Modal open={singleOpen} title="Add Product Variant" onClose={() => setSingleOpen(false)} maxWidth={440}>
        <form onSubmit={(e) => void handleSingleSubmit(e)} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {singleError && <Badge variant="danger">{singleError}</Badge>}

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span style={{ fontWeight: 500 }}>Product Design</span>
            <select
              required
              value={singleDesignId}
              onChange={(e) => setSingleDesignId(e.target.value)}
              style={{ padding: '7px 10px', borderRadius: 6, border: '1px solid var(--border-strong)', background: '#fff' }}
            >
              {designs.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.designCode} — {d.name}
                </option>
              ))}
            </select>
          </label>

          <div className="grid-2">
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
              <span style={{ fontWeight: 500 }}>Size</span>
              <select
                required
                value={singleSizeId}
                onChange={(e) => setSingleSizeId(e.target.value)}
                style={{ padding: '7px 10px', borderRadius: 6, border: '1px solid var(--border-strong)', background: '#fff' }}
              >
                {sizes.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.code})
                  </option>
                ))}
              </select>
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
              <span style={{ fontWeight: 500 }}>Color</span>
              <select
                required
                value={singleColorId}
                onChange={(e) => setSingleColorId(e.target.value)}
                style={{ padding: '7px 10px', borderRadius: 6, border: '1px solid var(--border-strong)', background: '#fff' }}
              >
                {colors.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.code})
                  </option>
                ))}
              </select>
            </label>
          </div>

          <CurrencyInput
            label="Selling Price"
            value={singlePrice}
            onChange={setSinglePrice}
            placeholder="4500.00"
          />

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
            <button type="button" className="btn" onClick={() => setSingleOpen(false)} disabled={singleSaving}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={singleSaving}>
              {singleSaving ? 'Creating...' : 'Create Variant'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Bulk Matrix Modal */}
      <Modal open={bulkOpen} title="Bulk Variant Matrix" onClose={() => setBulkOpen(false)} maxWidth={560}>
        <form onSubmit={(e) => void handleBulkSubmit(e)} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {bulkError && <Badge variant="danger">{bulkError}</Badge>}

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span style={{ fontWeight: 500 }}>Product Design</span>
            <select
              required
              value={bulkDesignId}
              onChange={(e) => {
                setBulkDesignId(e.target.value);
                void loadExistingPairsForDesign(e.target.value);
              }}
              style={{ padding: '7px 10px', borderRadius: 6, border: '1px solid var(--border-strong)', background: '#fff' }}
            >
              {designs.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.designCode} — {d.name}
                </option>
              ))}
            </select>
          </label>

          <div className="grid-2">
            <div>
              <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 6 }}>Select Sizes</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 160, overflowY: 'auto' }}>
                {sizes.map((s) => (
                  <label key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                    <input
                      type="checkbox"
                      checked={bulkSizeIds.includes(s.id)}
                      onChange={() => toggleSelection(bulkSizeIds, s.id, setBulkSizeIds)}
                    />
                    {s.name} ({s.code})
                  </label>
                ))}
              </div>
            </div>

            <div>
              <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 6 }}>Select Colors</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 160, overflowY: 'auto' }}>
                {colors.map((c) => (
                  <label key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                    <input
                      type="checkbox"
                      checked={bulkColorIds.includes(c.id)}
                      onChange={() => toggleSelection(bulkColorIds, c.id, setBulkColorIds)}
                    />
                    {c.name} ({c.code})
                  </label>
                ))}
              </div>
            </div>
          </div>

          <CurrencyInput
            label="Default Selling Price for New Variants"
            value={bulkPrice}
            onChange={setBulkPrice}
            placeholder="4500.00"
          />

          <div
            style={{
              padding: '10px 12px',
              borderRadius: 6,
              background: 'var(--bg-subtle)',
              fontSize: 13,
              display: 'flex',
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <span>Total Selected: <strong>{totalBulkCombinations}</strong></span>
            <span>New to Create: <strong>{bulkNewPreview}</strong></span>
            <span>Existing (Will Skip): <strong>{bulkSkippedPreview}</strong></span>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
            <button type="button" className="btn" onClick={() => setBulkOpen(false)} disabled={bulkSaving}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={bulkSaving || totalBulkCombinations === 0 || totalBulkCombinations > 100}
            >
              {bulkSaving ? 'Creating...' : `Create ${bulkNewPreview} Variant(s)`}
            </button>
          </div>
        </form>
      </Modal>

      {/* Edit Price Modal */}
      <Modal
        open={editing !== null}
        title={`Edit Price — ${editing?.sku ?? ''}`}
        onClose={() => setEditing(null)}
        maxWidth={400}
      >
        <form onSubmit={(e) => void handleEditSubmit(e)} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {editError && <Badge variant="danger">{editError}</Badge>}
          <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            SKU <span className="mono">{editing?.sku}</span> is permanently immutable.
          </div>
          <CurrencyInput label="Selling Price" value={editPrice} onChange={setEditPrice} />
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
            <button type="button" className="btn" onClick={() => setEditing(null)} disabled={editSaving}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={editSaving}>
              {editSaving ? 'Saving...' : 'Save Price'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={archiveTarget !== null}
        title={archiveTarget?.isActive ? 'Archive Variant?' : 'Restore Variant?'}
        message={`Are you sure you want to ${archiveTarget?.isActive ? 'archive' : 'restore'} SKU "${archiveTarget?.sku}"? Archived SKUs are preserved and never reused.`}
        confirmLabel={archiveTarget?.isActive ? 'Archive' : 'Restore'}
        busy={archiving}
        onCancel={() => setArchiveTarget(null)}
        onConfirm={() => void handleConfirmArchive()}
      />

      <VariantBarcodesModal
        open={barcodeTarget !== null}
        variant={barcodeTarget}
        onClose={() => setBarcodeTarget(null)}
      />
    </div>
  );
}
