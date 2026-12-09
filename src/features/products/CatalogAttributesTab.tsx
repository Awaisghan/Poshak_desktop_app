import { useCallback, useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { DataTable, type ColumnDef } from '../../components/ui/DataTable';
import { Modal } from '../../components/ui/Modal';
import type { ColorOptionItem, ProductCategoryItem, SizeOptionItem } from '../../types/ipc';

type AttrKind = 'category' | 'size' | 'color';

export function CatalogAttributesTab() {
  const [categories, setCategories] = useState<ProductCategoryItem[]>([]);
  const [sizes, setSizes] = useState<SizeOptionItem[]>([]);
  const [colors, setColors] = useState<ColorOptionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [modalKind, setModalKind] = useState<AttrKind | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [sortOrder, setSortOrder] = useState('0');
  const [hexCode, setHexCode] = useState('#1d4ed8');
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const fetchAll = useCallback(async () => {
    if (!window.poshak?.catalog) {
      return {
        categories: [] as ProductCategoryItem[],
        sizes: [] as SizeOptionItem[],
        colors: [] as ColorOptionItem[],
        error: 'Catalog IPC bridge unavailable.',
      };
    }

    const [catRes, sizeRes, colorRes] = await Promise.all([
      window.poshak.catalog.listCategories({ includeInactive: true }),
      window.poshak.catalog.listSizes({ includeInactive: true }),
      window.poshak.catalog.listColors({ includeInactive: true }),
    ]);

    const err = !catRes.ok
      ? catRes.error.message
      : !sizeRes.ok
        ? sizeRes.error.message
        : !colorRes.ok
          ? colorRes.error.message
          : null;

    return {
      categories: catRes.ok ? catRes.data : [],
      sizes: sizeRes.ok ? sizeRes.data : [],
      colors: colorRes.ok ? colorRes.data : [],
      error: err,
    };
  }, []);

  const reload = useCallback(async () => {
    const res = await fetchAll();
    setCategories(res.categories);
    setSizes(res.sizes);
    setColors(res.colors);
    setError(res.error);
    setLoading(false);
  }, [fetchAll]);

  useEffect(() => {
    let cancelled = false;
    fetchAll().then((res) => {
      if (cancelled) return;
      setCategories(res.categories);
      setSizes(res.sizes);
      setColors(res.colors);
      setError(res.error);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [fetchAll]);

  const openCreate = (kind: AttrKind) => {
    setModalKind(kind);
    setEditingId(null);
    setName('');
    setCode('');
    setSortOrder('0');
    setHexCode('#1d4ed8');
    setModalError(null);
  };

  const openEditCategory = (item: ProductCategoryItem) => {
    setModalKind('category');
    setEditingId(item.id);
    setName(item.name);
    setCode(item.code);
    setSortOrder(String(item.sortOrder));
    setModalError(null);
  };

  const openEditSize = (item: SizeOptionItem) => {
    setModalKind('size');
    setEditingId(item.id);
    setName(item.name);
    setCode(item.code);
    setSortOrder(String(item.sortOrder));
    setModalError(null);
  };

  const openEditColor = (item: ColorOptionItem) => {
    setModalKind('color');
    setEditingId(item.id);
    setName(item.name);
    setCode(item.code);
    setHexCode(item.hexCode ?? '#1d4ed8');
    setModalError(null);
  };

  const toggleActive = async (kind: AttrKind, id: string, currentActive: boolean) => {
    if (!window.poshak?.catalog) return;
    const res =
      kind === 'category'
        ? await window.poshak.catalog.updateCategory({ id, isActive: !currentActive })
        : kind === 'size'
          ? await window.poshak.catalog.updateSize({ id, isActive: !currentActive })
          : await window.poshak.catalog.updateColor({ id, isActive: !currentActive });
    if (!res.ok) {
      setError(res.error.message);
      return;
    }
    await reload();
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak?.catalog || !modalKind) return;

    setSaving(true);
    setModalError(null);

    try {
      let res;
      if (modalKind === 'category') {
        res = editingId
          ? await window.poshak.catalog.updateCategory({
              id: editingId,
              name,
              code,
              sortOrder: Number(sortOrder) || 0,
            })
          : await window.poshak.catalog.createCategory({
              name,
              code,
              sortOrder: Number(sortOrder) || 0,
            });
      } else if (modalKind === 'size') {
        res = editingId
          ? await window.poshak.catalog.updateSize({
              id: editingId,
              name,
              code,
              sortOrder: Number(sortOrder) || 0,
            })
          : await window.poshak.catalog.createSize({
              name,
              code,
              sortOrder: Number(sortOrder) || 0,
            });
      } else {
        res = editingId
          ? await window.poshak.catalog.updateColor({
              id: editingId,
              name,
              code,
              hexCode: hexCode || null,
            })
          : await window.poshak.catalog.createColor({
              name,
              code,
              hexCode: hexCode || null,
            });
      }

      if (!res.ok) {
        setModalError(res.error.message);
        return;
      }

      setModalKind(null);
      await reload();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to save attribute.');
    } finally {
      setSaving(false);
    }
  };

  const catCols: Array<ColumnDef<ProductCategoryItem>> = [
    { key: 'name', header: 'Name', render: (r) => r.name },
    { key: 'code', header: 'Code', render: (r) => <span className="mono">{r.code}</span> },
    {
      key: 'status',
      header: 'Status',
      render: (r) => <Badge variant={r.isActive ? 'success' : 'neutral'}>{r.isActive ? 'Active' : 'Archived'}</Badge>,
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (r) => (
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" className="btn" onClick={() => openEditCategory(r)} style={{ padding: '3px 8px' }}>
            Edit
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void toggleActive('category', r.id, r.isActive)}
            style={{ padding: '3px 8px' }}
          >
            {r.isActive ? 'Archive' : 'Restore'}
          </button>
        </div>
      ),
    },
  ];

  const sizeCols: Array<ColumnDef<SizeOptionItem>> = [
    { key: 'name', header: 'Size', render: (r) => r.name },
    { key: 'code', header: 'Code', render: (r) => <span className="mono">{r.code}</span> },
    {
      key: 'status',
      header: 'Status',
      render: (r) => <Badge variant={r.isActive ? 'success' : 'neutral'}>{r.isActive ? 'Active' : 'Archived'}</Badge>,
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (r) => (
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" className="btn" onClick={() => openEditSize(r)} style={{ padding: '3px 8px' }}>
            Edit
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void toggleActive('size', r.id, r.isActive)}
            style={{ padding: '3px 8px' }}
          >
            {r.isActive ? 'Archive' : 'Restore'}
          </button>
        </div>
      ),
    },
  ];

  const colorCols: Array<ColumnDef<ColorOptionItem>> = [
    {
      key: 'name',
      header: 'Color',
      render: (r) => (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          {r.hexCode && (
            <span
              style={{
                width: 14,
                height: 14,
                borderRadius: 4,
                backgroundColor: r.hexCode,
                border: '1px solid var(--border-strong)',
              }}
            />
          )}
          {r.name}
        </span>
      ),
    },
    { key: 'code', header: 'Code', render: (r) => <span className="mono">{r.code}</span> },
    {
      key: 'status',
      header: 'Status',
      render: (r) => <Badge variant={r.isActive ? 'success' : 'neutral'}>{r.isActive ? 'Active' : 'Archived'}</Badge>,
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (r) => (
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" className="btn" onClick={() => openEditColor(r)} style={{ padding: '3px 8px' }}>
            Edit
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void toggleActive('color', r.id, r.isActive)}
            style={{ padding: '3px 8px' }}
          >
            {r.isActive ? 'Archive' : 'Restore'}
          </button>
        </div>
      ),
    },
  ];

  if (loading) {
    return (
      <Card title="Catalog Attributes">
        <p style={{ margin: 0, color: 'var(--text-muted)' }}>Loading categories, sizes, and colors...</p>
      </Card>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {error && <Badge variant="danger">{error}</Badge>}

      <Card
        title="Product Categories"
        subtitle="Manage suit categories dynamically."
        actions={
          <button type="button" className="btn btn-primary" onClick={() => openCreate('category')}>
            <Plus size={14} /> Add Category
          </button>
        }
      >
        <DataTable columns={catCols} rows={categories} rowKey={(r) => r.id} />
      </Card>

      <div className="grid-2">
        <Card
          title="Custom Sizes"
          subtitle="Dynamic sizes used for suit variants."
          actions={
            <button type="button" className="btn btn-primary" onClick={() => openCreate('size')}>
              <Plus size={14} /> Add Size
            </button>
          }
        >
          <DataTable
            columns={sizeCols}
            rows={sizes}
            rowKey={(r) => r.id}
            emptyMessage="No sizes created yet. Add sizes like Small, Medium, Large, or Free Size."
          />
        </Card>

        <Card
          title="Custom Colors"
          subtitle="Dynamic colors used for suit variants."
          actions={
            <button type="button" className="btn btn-primary" onClick={() => openCreate('color')}>
              <Plus size={14} /> Add Color
            </button>
          }
        >
          <DataTable
            columns={colorCols}
            rows={colors}
            rowKey={(r) => r.id}
            emptyMessage="No colors created yet. Add colors like Maroon, Emerald, or Ivory."
          />
        </Card>
      </div>

      <Modal
        open={modalKind !== null}
        title={`${editingId ? 'Edit' : 'Add'} ${
          modalKind === 'category' ? 'Category' : modalKind === 'size' ? 'Size' : 'Color'
        }`}
        onClose={() => setModalKind(null)}
        maxWidth={420}
      >
        <form onSubmit={(e) => void handleSave(e)} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {modalError && <Badge variant="danger">{modalError}</Badge>}

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span style={{ fontWeight: 500 }}>Name</span>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              style={{ padding: '7px 10px', borderRadius: 6, border: '1px solid var(--border-strong)' }}
            />
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span style={{ fontWeight: 500 }}>Short Code (A-Z, 0-9, -, _)</span>
            <input
              required
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              style={{ padding: '7px 10px', borderRadius: 6, border: '1px solid var(--border-strong)' }}
            />
          </label>

          {modalKind === 'color' ? (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
              <span style={{ fontWeight: 500 }}>Color Swatch</span>
              <input
                type="color"
                value={hexCode}
                onChange={(e) => setHexCode(e.target.value)}
                style={{ width: 64, height: 34, padding: 2, borderRadius: 6, border: '1px solid var(--border-strong)' }}
              />
            </label>
          ) : (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
              <span style={{ fontWeight: 500 }}>Sort Order</span>
              <input
                type="number"
                min={0}
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value)}
                style={{ padding: '7px 10px', borderRadius: 6, border: '1px solid var(--border-strong)' }}
              />
            </label>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
            <button type="button" className="btn" onClick={() => setModalKind(null)} disabled={saving}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving...' : 'Save'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
