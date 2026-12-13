import { useCallback, useEffect, useState } from 'react';
import { Image as ImageIcon, Plus, Search, Trash2, X } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { DataTable, type ColumnDef } from '../../components/ui/DataTable';
import { Modal } from '../../components/ui/Modal';
import type { AuditCursor, ProductCategoryItem, ProductDesignItem } from '../../types/ipc';

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('Failed to read selected image file.'));
    reader.readAsDataURL(file);
  });
}

export function ProductDesignsTab() {
  const [items, setItems] = useState<ProductDesignItem[]>([]);
  const [nextCursor, setNextCursor] = useState<AuditCursor | null>(null);
  const [categories, setCategories] = useState<ProductCategoryItem[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ProductDesignItem | null>(null);
  const [designCode, setDesignCode] = useState('');
  const [name, setName] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [brand, setBrand] = useState('');
  const [fabric, setFabric] = useState('');
  const [season, setSeason] = useState('');
  const [description, setDescription] = useState('');
  const [imageBase64, setImageBase64] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [removeImage, setRemoveImage] = useState(false);
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const [archiveTarget, setArchiveTarget] = useState<ProductDesignItem | null>(null);
  const [archiving, setArchiving] = useState(false);

  // Thumbnail cache & full-size click-to-zoom lightbox (UI-only)
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [lightbox, setLightbox] = useState<{ name: string; code: string; src: string } | null>(null);

  const fetchInitial = useCallback(async (searchTerm: string) => {
    if (!window.poshak?.designs || !window.poshak?.catalog) {
      return {
        items: [] as ProductDesignItem[],
        nextCursor: null as AuditCursor | null,
        categories: [] as ProductCategoryItem[],
        error: 'Designs IPC bridge unavailable.',
      };
    }

    const [designsRes, catsRes] = await Promise.all([
      window.poshak.designs.list({
        limit: 25,
        search: searchTerm.trim() || undefined,
        includeInactive: true,
      }),
      window.poshak.catalog.listCategories({ includeInactive: false }),
    ]);

    return {
      items: designsRes.ok ? designsRes.data.items : [],
      nextCursor: designsRes.ok ? designsRes.data.nextCursor : null,
      categories: catsRes.ok ? catsRes.data : [],
      error: !designsRes.ok
        ? designsRes.error.message
        : !catsRes.ok
          ? catsRes.error.message
          : null,
    };
  }, []);

  const reload = useCallback(
    async (searchTerm = search) => {
      setLoading(true);
      const res = await fetchInitial(searchTerm);
      setItems(res.items);
      setNextCursor(res.nextCursor);
      setCategories(res.categories);
      setError(res.error);
      setLoading(false);
    },
    [fetchInitial, search],
  );

  useEffect(() => {
    let cancelled = false;
    fetchInitial('').then((res) => {
      if (cancelled) return;
      setItems(res.items);
      setNextCursor(res.nextCursor);
      setCategories(res.categories);
      setError(res.error);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [fetchInitial]);

  useEffect(() => {
    if (!window.poshak?.designs) return;
    const missing = items.filter((item) => item.imagePath && !thumbs[item.imagePath]);
    if (missing.length === 0) return;

    let cancelled = false;
    Promise.all(
      missing.map(async (item) => {
        const imgPath = item.imagePath!;
        const res = await window.poshak!.designs.getImage(imgPath);
        return res.ok && res.data ? ([imgPath, res.data] as const) : null;
      }),
    ).then((entries) => {
      if (cancelled) return;
      const updates: Record<string, string> = {};
      for (const entry of entries) {
        if (entry) updates[entry[0]] = entry[1];
      }
      if (Object.keys(updates).length > 0) {
        setThumbs((prev) => ({ ...prev, ...updates }));
      }
    });

    return () => {
      cancelled = true;
    };
  }, [items, thumbs]);

  useEffect(() => {
    if (!lightbox) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightbox(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightbox]);

  const handleLoadMore = async () => {
    if (!window.poshak?.designs || !nextCursor) return;
    setLoadingMore(true);
    const res = await window.poshak.designs.list({
      limit: 25,
      cursor: nextCursor,
      search: search.trim() || undefined,
      includeInactive: true,
    });
    if (res.ok) {
      setItems((prev) => [...prev, ...res.data.items]);
      setNextCursor(res.data.nextCursor);
    } else {
      setError(res.error.message);
    }
    setLoadingMore(false);
  };

  const openCreate = () => {
    setEditing(null);
    setDesignCode('');
    setName('');
    setCategoryId(categories[0]?.id ?? '');
    setBrand('');
    setFabric('');
    setSeason('');
    setDescription('');
    setImageBase64(null);
    setPreviewUrl(null);
    setRemoveImage(false);
    setModalError(null);
    setModalOpen(true);
  };

  const openEdit = async (item: ProductDesignItem) => {
    setEditing(item);
    setDesignCode(item.designCode);
    setName(item.name);
    setCategoryId(item.categoryId);
    setBrand(item.brand ?? '');
    setFabric(item.fabric ?? '');
    setSeason(item.season ?? '');
    setDescription(item.description ?? '');
    setImageBase64(null);
    setRemoveImage(false);
    setModalError(null);
    setModalOpen(true);

    if (item.imagePath && window.poshak?.designs) {
      const imgRes = await window.poshak.designs.getImage(item.imagePath);
      setPreviewUrl(imgRes.ok ? imgRes.data : null);
    } else {
      setPreviewUrl(null);
    }
  };

  const handleImagePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setModalError(null);
    if (file.size > 2 * 1024 * 1024) {
      setModalError('Image must not exceed 2 MB.');
      return;
    }
    try {
      const dataUrl = await readFileAsBase64(file);
      setImageBase64(dataUrl);
      setPreviewUrl(dataUrl);
      setRemoveImage(false);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to read image.');
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak?.designs) return;

    setSaving(true);
    setModalError(null);

    try {
      const res = editing
        ? await window.poshak.designs.update({
            id: editing.id,
            designCode,
            name,
            categoryId,
            brand: brand || null,
            fabric: fabric || null,
            season: season || null,
            description: description || null,
            imageBase64,
            removeImage,
          })
        : await window.poshak.designs.create({
            designCode,
            name,
            categoryId,
            brand: brand || null,
            fabric: fabric || null,
            season: season || null,
            description: description || null,
            imageBase64,
          });

      if (!res.ok) {
        setModalError(res.error.message);
        return;
      }

      setModalOpen(false);
      await reload();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to save design.');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmArchive = async () => {
    if (!archiveTarget || !window.poshak?.designs) return;
    setArchiving(true);
    const res = await window.poshak.designs.update({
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

  const columns: Array<ColumnDef<ProductDesignItem>> = [
    {
      key: 'code',
      header: 'Design Code',
      render: (r) => <span className="mono">{r.designCode}</span>,
    },
    { key: 'name', header: 'Design Name', render: (r) => r.name },
    { key: 'category', header: 'Category', render: (r) => r.categoryName },
    { key: 'fabric', header: 'Fabric / Brand', render: (r) => [r.brand, r.fabric].filter(Boolean).join(' · ') || '—' },
    {
      key: 'image',
      header: 'Photo',
      render: (r) => {
        if (!r.imagePath) {
          return (
            <Badge variant="neutral">
              <ImageIcon size={12} /> None
            </Badge>
          );
        }
        const src = thumbs[r.imagePath];
        if (!src) {
          return (
            <Badge variant="accent">
              <ImageIcon size={12} /> Loading...
            </Badge>
          );
        }
        return (
          <button
            type="button"
            title="Click to view full photo"
            onClick={() => setLightbox({ name: r.name, code: r.designCode, src })}
            style={{
              padding: 0,
              border: '1.5px solid var(--border-strong)',
              borderRadius: 7,
              overflow: 'hidden',
              width: 42,
              height: 42,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: '#f8fafc',
              cursor: 'zoom-in',
              boxShadow: '0 1px 3px rgba(15, 23, 42, 0.1)',
            }}
          >
            <img
              src={src}
              alt={r.name}
              style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
            />
          </button>
        );
      },
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => (
        <Badge variant={r.isActive ? 'success' : 'neutral'}>{r.isActive ? 'Active' : 'Archived'}</Badge>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (r) => (
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" className="btn" onClick={() => void openEdit(r)} style={{ padding: '3px 8px' }}>
            Edit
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

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card
        title="Product Designs"
        subtitle="Manage suit designs separately from sizes, colors, and batch stock."
        actions={
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            <Plus size={14} /> New Design
          </button>
        }
      >
        <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void reload(search);
            }}
            placeholder="Search by design code, name, brand, or fabric..."
            style={{
              flex: 1,
              maxWidth: 380,
              padding: '6px 10px',
              borderRadius: 6,
              border: '1px solid var(--border-strong)',
            }}
          />
          <button type="button" className="btn" onClick={() => void reload(search)}>
            <Search size={14} /> Search
          </button>
        </div>

        {error && (
          <div style={{ marginBottom: 12 }}>
            <Badge variant="danger">{error}</Badge>
          </div>
        )}

        {loading ? (
          <p style={{ margin: 0, color: 'var(--text-muted)' }}>Loading product designs...</p>
        ) : (
          <DataTable
            columns={columns}
            rows={items}
            rowKey={(r) => r.id}
            emptyMessage="No product designs added yet. Click 'New Design' to add your first suit design."
            hasMore={nextCursor !== null}
            loadingMore={loadingMore}
            onLoadMore={() => void handleLoadMore()}
          />
        )}
      </Card>

      <Modal
        open={modalOpen}
        title={editing ? `Edit Design — ${editing.designCode}` : 'New Product Design'}
        onClose={() => setModalOpen(false)}
      >
        <form onSubmit={(e) => void handleSave(e)} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {modalError && <Badge variant="danger">{modalError}</Badge>}

          <div className="grid-2">
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
              <span style={{ fontWeight: 500 }}>Design Code</span>
              <input
                required
                value={designCode}
                onChange={(e) => setDesignCode(e.target.value.toUpperCase())}
                placeholder="e.g. GL-104"
                style={{ padding: '7px 10px', borderRadius: 6, border: '1px solid var(--border-strong)' }}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
              <span style={{ fontWeight: 500 }}>Category</span>
              <select
                required
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                style={{ padding: '7px 10px', borderRadius: 6, border: '1px solid var(--border-strong)', background: '#fff' }}
              >
                {categories.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span style={{ fontWeight: 500 }}>Design Name</span>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Embroidered Lawn 3-Piece Suit"
              style={{ padding: '7px 10px', borderRadius: 6, border: '1px solid var(--border-strong)' }}
            />
          </label>

          <div className="grid-2">
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
              <span style={{ fontWeight: 500 }}>Brand (Optional)</span>
              <input
                value={brand}
                onChange={(e) => setBrand(e.target.value)}
                style={{ padding: '7px 10px', borderRadius: 6, border: '1px solid var(--border-strong)' }}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
              <span style={{ fontWeight: 500 }}>Fabric (Optional)</span>
              <input
                value={fabric}
                onChange={(e) => setFabric(e.target.value)}
                style={{ padding: '7px 10px', borderRadius: 6, border: '1px solid var(--border-strong)' }}
              />
            </label>
          </div>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span style={{ fontWeight: 500 }}>Season (Optional)</span>
            <input
              value={season}
              onChange={(e) => setSeason(e.target.value)}
              placeholder="e.g. Summer 2026"
              style={{ padding: '7px 10px', borderRadius: 6, border: '1px solid var(--border-strong)' }}
            />
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span style={{ fontWeight: 500 }}>Description (Optional)</span>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              style={{ padding: '7px 10px', borderRadius: 6, border: '1px solid var(--border-strong)', fontFamily: 'inherit' }}
            />
          </label>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
            <span style={{ fontWeight: 500 }}>Product Photo (JPEG / PNG / WebP, max 2 MB)</span>
            <input type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => void handleImagePick(e)} />
            {previewUrl && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <img
                  src={previewUrl}
                  alt="Product preview"
                  style={{
                    width: 84,
                    height: 84,
                    objectFit: 'cover',
                    borderRadius: 8,
                    border: '1px solid var(--border-color)',
                  }}
                />
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setImageBase64(null);
                    setPreviewUrl(null);
                    setRemoveImage(true);
                  }}
                >
                  <Trash2 size={14} /> Remove Image
                </button>
              </div>
            )}
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
            <button type="button" className="btn" onClick={() => setModalOpen(false)} disabled={saving}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving...' : 'Save Design'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={archiveTarget !== null}
        title={archiveTarget?.isActive ? 'Archive Design?' : 'Restore Design?'}
        message={`Are you sure you want to ${archiveTarget?.isActive ? 'archive' : 'restore'} "${archiveTarget?.name}" (${archiveTarget?.designCode})?`}
        confirmLabel={archiveTarget?.isActive ? 'Archive' : 'Restore'}
        busy={archiving}
        onCancel={() => setArchiveTarget(null)}
        onConfirm={() => void handleConfirmArchive()}
      />

      {lightbox && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${lightbox.name} photo preview`}
          onClick={() => setLightbox(null)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.78)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 100,
            padding: 24,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: '#ffffff',
              borderRadius: 14,
              padding: 16,
              maxWidth: '88vw',
              maxHeight: '88vh',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              boxShadow: '0 24px 64px rgba(0, 0, 0, 0.45)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
              <div>
                <strong style={{ fontSize: 15, color: '#0a2b63' }}>{lightbox.name}</strong>{' '}
                <span className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  ({lightbox.code})
                </span>
              </div>
              <button
                type="button"
                className="btn"
                style={{ padding: '4px 8px' }}
                onClick={() => setLightbox(null)}
                aria-label="Close photo preview"
              >
                <X size={15} /> Close
              </button>
            </div>
            <div style={{ overflow: 'auto', display: 'flex', justifyContent: 'center' }}>
              <img
                src={lightbox.src}
                alt={lightbox.name}
                style={{
                  maxWidth: '82vw',
                  maxHeight: '76vh',
                  objectFit: 'contain',
                  borderRadius: 8,
                  display: 'block',
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
