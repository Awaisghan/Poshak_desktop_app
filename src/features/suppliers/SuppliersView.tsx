import { useCallback, useEffect, useState } from 'react';
import { Eye, Plus, Search } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { DataTable, type ColumnDef } from '../../components/ui/DataTable';
import { Modal } from '../../components/ui/Modal';
import type { SupplierDetail, SupplierItem } from '../../types/ipc';

export function SuppliersView() {
  const [items, setItems] = useState<SupplierItem[]>([]);
  const [nextCursor, setNextCursor] = useState<{ name: string; id: string } | null>(null);
  const [search, setSearch] = useState('');
  const [includeInactive, setIncludeInactive] = useState(true);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  // Create / Edit modal
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<SupplierItem | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Detail modal
  const [detail, setDetail] = useState<SupplierDetail | null>(null);

  // Archive / Restore dialog
  const [archiveTarget, setArchiveTarget] = useState<SupplierItem | null>(null);
  const [archiving, setArchiving] = useState(false);

  const reload = useCallback(
    async (opts?: { searchTerm?: string; showInactive?: boolean }) => {
      if (!window.poshak) return;
      setLoading(true);
      setError(null);
      try {
        const res = await window.poshak.suppliers.list({
          limit: 25,
          search: (opts?.searchTerm ?? search).trim() || undefined,
          includeInactive: opts?.showInactive ?? includeInactive,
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
    },
    [search, includeInactive],
  );

  useEffect(() => {
    let cancelled = false;
    window.poshak?.suppliers.list({ limit: 25, includeInactive: true }).then((res) => {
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
      const res = await window.poshak.suppliers.list({
        limit: 25,
        cursor: nextCursor,
        search: search.trim() || undefined,
        includeInactive,
      });
      if (res.ok) {
        setItems((prev) => [...prev, ...res.data.items]);
        setNextCursor(res.data.nextCursor);
      }
    } finally {
      setLoadingMore(false);
    }
  };

  const openCreate = () => {
    setEditing(null);
    setName('');
    setPhone('');
    setEmail('');
    setAddress('');
    setNotes('');
    setFormError(null);
    setFormOpen(true);
  };

  const openEdit = (s: SupplierItem) => {
    setEditing(s);
    setName(s.name);
    setPhone(s.phone ?? '');
    setEmail(s.email ?? '');
    setAddress(s.address ?? '');
    setNotes(s.notes ?? '');
    setFormError(null);
    setFormOpen(true);
  };

  const openDetail = async (id: string) => {
    if (!window.poshak) return;
    const res = await window.poshak.suppliers.get({ id });
    if (!res.ok) {
      setError(res.error.message);
      return;
    }
    setDetail(res.data);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak) return;
    setFormError(null);
    if (!name.trim()) {
      setFormError('Supplier name is required.');
      return;
    }

    setSaving(true);
    try {
      const res = editing
        ? await window.poshak.suppliers.update({
            id: editing.id,
            name: name.trim(),
            phone: phone.trim() || null,
            email: email.trim() || null,
            address: address.trim() || null,
            notes: notes.trim() || null,
          })
        : await window.poshak.suppliers.create({
            name: name.trim(),
            phone: phone.trim() || null,
            email: email.trim() || null,
            address: address.trim() || null,
            notes: notes.trim() || null,
          });

      if (!res.ok) {
        setFormError(res.error.message);
        return;
      }

      setFormOpen(false);
      setBanner(editing ? `Updated supplier "${res.data.name}".` : `Created supplier "${res.data.name}".`);
      await reload();
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmArchive = async () => {
    if (!window.poshak || !archiveTarget) return;
    setArchiving(true);
    setError(null);
    try {
      const res = await window.poshak.suppliers.update({
        id: archiveTarget.id,
        isActive: !archiveTarget.isActive,
      });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setBanner(
        res.data.isActive
          ? `Restored supplier "${res.data.name}".`
          : `Archived supplier "${res.data.name}".`,
      );
      setArchiveTarget(null);
      await reload();
    } finally {
      setArchiving(false);
    }
  };

  const columns: ColumnDef<SupplierItem>[] = [
    {
      key: 'name',
      header: 'Supplier',
      render: (r) => (
        <div>
          <div style={{ fontWeight: 600 }}>{r.name}</div>
          {r.address && <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{r.address}</div>}
        </div>
      ),
    },
    {
      key: 'contact',
      header: 'Contact',
      render: (r) => (
        <div style={{ fontSize: 12 }}>
          <div>{r.phone || '—'}</div>
          {r.email && <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{r.email}</div>}
        </div>
      ),
    },
    {
      key: 'invoices',
      header: 'Purchase Invoices',
      render: (r) => <Badge variant="neutral">{r.invoiceCount}</Badge>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => (
        <Badge variant={r.isActive ? 'success' : 'warning'}>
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
            style={{ padding: '3px 8px', fontSize: 12 }}
            onClick={() => void openDetail(r.id)}
          >
            <Eye size={13} />
            View
          </button>
          <button
            type="button"
            className="btn"
            style={{ padding: '3px 8px', fontSize: 12 }}
            onClick={() => openEdit(r)}
          >
            Edit
          </button>
          <button
            type="button"
            className="btn"
            style={{ padding: '3px 8px', fontSize: 12 }}
            onClick={() => setArchiveTarget(r)}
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
        title="Suppliers"
        subtitle="Manage suit wholesalers and suppliers. Historical purchase invoices are preserved."
        actions={
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            <Plus size={15} />
            Add Supplier
          </button>
        }
      >
        {error && <div className="alert alert-error">{error}</div>}
        {banner && <div className="alert alert-success">{banner}</div>}

        <div style={{ display: 'flex', gap: 10, marginBottom: 14, flexWrap: 'wrap', alignItems: 'center' }}>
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
                placeholder="Search suppliers by name or phone..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <button type="submit" className="btn">
              Search
            </button>
          </form>

          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={includeInactive}
              onChange={(e) => {
                const next = e.target.checked;
                setIncludeInactive(next);
                void reload({ showInactive: next });
              }}
            />
            Show Archived
          </label>
        </div>

        <DataTable
          columns={columns}
          rows={items}
          rowKey={(r) => r.id}
          emptyMessage={loading ? 'Loading suppliers...' : 'No suppliers found.'}
        />

        {nextCursor && (
          <div style={{ display: 'flex', justifyContent: 'center', marginTop: 12 }}>
            <button
              type="button"
              className="btn"
              disabled={loadingMore}
              onClick={() => void handleLoadMore()}
            >
              {loadingMore ? 'Loading...' : 'Load More Suppliers'}
            </button>
          </div>
        )}
      </Card>

      <Modal
        open={formOpen}
        title={editing ? `Edit Supplier — ${editing.name}` : 'Add Supplier'}
        onClose={() => setFormOpen(false)}
      >
        <form onSubmit={(e) => void handleSubmit(e)} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {formError && <div className="alert alert-error">{formError}</div>}

          <div>
            <label className="field-label">Supplier Name *</label>
            <input
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g., Al-Karam Wholesale"
              required
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div>
              <label className="field-label">Phone</label>
              <input
                className="input"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="0300-1234567"
              />
            </div>
            <div>
              <label className="field-label">Email</label>
              <input
                type="email"
                className="input"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="billing@supplier.pk"
              />
            </div>
          </div>

          <div>
            <label className="field-label">Address</label>
            <input
              className="input"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Market / Street / City"
            />
          </div>

          <div>
            <label className="field-label">Notes</label>
            <textarea
              className="input"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional supplier notes..."
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn" onClick={() => setFormOpen(false)} disabled={saving}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving...' : editing ? 'Save Changes' : 'Create Supplier'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(detail)}
        title={`Supplier Details — ${detail?.name ?? ''}`}
        onClose={() => setDetail(null)}
      >
        {detail && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: 13, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <div><strong>Phone:</strong> {detail.phone || '—'}</div>
              <div><strong>Email:</strong> {detail.email || '—'}</div>
              <div style={{ gridColumn: '1 / -1' }}><strong>Address:</strong> {detail.address || '—'}</div>
              {detail.notes && <div style={{ gridColumn: '1 / -1' }}><strong>Notes:</strong> {detail.notes}</div>}
            </div>

            <div style={{ fontWeight: 600, fontSize: 13 }}>Recent Purchase Invoices ({detail.invoiceCount})</div>
            {detail.recentInvoices.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>No purchase invoices recorded yet.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 220, overflowY: 'auto' }}>
                {detail.recentInvoices.map((inv) => (
                  <div
                    key={inv.id}
                    style={{
                      border: '1px solid var(--border)',
                      borderRadius: 6,
                      padding: '8px 10px',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      fontSize: 12,
                    }}
                  >
                    <div>
                      <strong>{inv.invoiceNo ?? 'DRAFT'}</strong>
                      {inv.supplierInvoiceNo ? ` (Bill: ${inv.supplierInvoiceNo})` : ''}
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {new Date(inv.invoiceDate).toLocaleDateString()}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <span>PKR {(Number(inv.grandTotalPaisa) / 100).toLocaleString()}</span>
                      <Badge variant={inv.status === 'CONFIRMED' ? 'success' : inv.status === 'VOIDED' ? 'danger' : 'neutral'}>
                        {inv.status}
                      </Badge>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="button" className="btn" onClick={() => setDetail(null)}>
                Close
              </button>
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={archiveTarget !== null}
        title={archiveTarget?.isActive ? 'Archive Supplier?' : 'Restore Supplier?'}
        message={
          archiveTarget?.isActive
            ? `Archive "${archiveTarget.name}"? Archived suppliers cannot be selected on new purchase invoices, while historical invoices remain preserved.`
            : `Restore "${archiveTarget?.name}" so it can be selected for new purchase invoices?`
        }
        confirmLabel={archiveTarget?.isActive ? 'Archive' : 'Restore'}
        busy={archiving}
        onCancel={() => setArchiveTarget(null)}
        onConfirm={() => void handleConfirmArchive()}
      />
    </div>
  );
}
