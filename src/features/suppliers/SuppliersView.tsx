import { useCallback, useEffect, useState } from 'react';
import { Eye, Plus, Search } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { DataTable, type ColumnDef } from '../../components/ui/DataTable';
import { Modal } from '../../components/ui/Modal';
import type { SupplierItem, SupplierPayablesSummary } from '../../types/ipc';
import { SupplierDetailView } from './SupplierDetailView';

export function SuppliersView() {
  const [selectedSupplierId, setSelectedSupplierId] = useState<string | null>(null);
  const [items, setItems] = useState<SupplierItem[]>([]);
  const [nextCursor, setNextCursor] = useState<{ name: string; id: string } | null>(null);
  const [summary, setSummary] = useState<SupplierPayablesSummary | null>(null);

  const [search, setSearch] = useState('');
  const [includeInactive, setIncludeInactive] = useState(true);
  const [onlyPending, setOnlyPending] = useState(false);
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

  // Archive / Restore dialog
  const [archiveTarget, setArchiveTarget] = useState<SupplierItem | null>(null);
  const [archiving, setArchiving] = useState(false);

  const reload = useCallback(
    async (opts?: { searchTerm?: string; showInactive?: boolean; pendingOnly?: boolean }) => {
      if (!window.poshak?.suppliers) return;
      setLoading(true);
      setError(null);
      try {
        const [listRes, sumRes] = await Promise.all([
          window.poshak.suppliers.list({
            limit: 25,
            search: (opts?.searchTerm ?? search).trim() || undefined,
            includeInactive: opts?.showInactive ?? includeInactive,
            onlyWithPendingBalance: opts?.pendingOnly ?? onlyPending,
          }),
          window.poshak.suppliers.summary(),
        ]);

        if (!listRes.ok) {
          setError(listRes.error.message);
          return;
        }
        setItems(listRes.data.items);
        setNextCursor(listRes.data.nextCursor);
        if (sumRes.ok) setSummary(sumRes.data);
      } finally {
        setLoading(false);
      }
    },
    [search, includeInactive, onlyPending],
  );

  useEffect(() => {
    const t = setTimeout(() => {
      void reload();
    }, 0);
    return () => clearTimeout(t);
  }, [reload]);

  if (selectedSupplierId) {
    return (
      <SupplierDetailView
        supplierId={selectedSupplierId}
        onBack={() => {
          setSelectedSupplierId(null);
          void reload();
        }}
      />
    );
  }

  const handleLoadMore = async () => {
    if (!window.poshak?.suppliers || !nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await window.poshak.suppliers.list({
        limit: 25,
        cursor: nextCursor,
        search: search.trim() || undefined,
        includeInactive,
        onlyWithPendingBalance: onlyPending,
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak?.suppliers || saving) return;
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
      setBanner(
        editing
          ? `Updated supplier "${res.data.name}".`
          : `Created supplier "${res.data.name}" (${res.data.supplierCode ?? ''}).`,
      );
      await reload();
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmArchive = async () => {
    if (!window.poshak?.suppliers || !archiveTarget || archiving) return;
    setArchiving(true);
    setError(null);
    try {
      const res = archiveTarget.isActive
        ? await window.poshak.suppliers.archive({ id: archiveTarget.id })
        : await window.poshak.suppliers.restore({ id: archiveTarget.id });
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
      key: 'code',
      header: 'Code',
      render: (r) => <code style={{ fontSize: 12 }}>{r.supplierCode || '—'}</code>,
    },
    {
      key: 'name',
      header: 'Supplier',
      render: (r) => (
        <div>
          <button
            type="button"
            style={{
              background: 'none',
              border: 'none',
              padding: 0,
              fontWeight: 600,
              cursor: 'pointer',
              color: 'var(--text-primary)',
              textAlign: 'left',
            }}
            onClick={() => setSelectedSupplierId(r.id)}
          >
            {r.name}
          </button>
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
      header: 'Invoices',
      render: (r) => <Badge variant="neutral">{r.invoiceCount}</Badge>,
    },
    {
      key: 'due',
      header: 'Invoice Due',
      render: (r) => <span>{r.totalInvoiceDueDisplay}</span>,
    },
    {
      key: 'credits',
      header: 'Advance / Credit',
      render: (r) => (
        <div style={{ fontSize: 11 }}>
          <div>Adv: {r.availableAdvanceDisplay}</div>
          <div>Ret Cr: {r.availableReturnCreditDisplay}</div>
        </div>
      ),
    },
    {
      key: 'net',
      header: 'Net Payable',
      render: (r) => (
        <strong
          style={{
            color: BigInt(r.netPayablePaisa || '0') > 0n ? 'var(--danger)' : 'var(--success)',
          }}
        >
          {r.netPayableDisplay}
        </strong>
      ),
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
            className="btn btn-primary"
            style={{ padding: '3px 8px', fontSize: 12 }}
            onClick={() => setSelectedSupplierId(r.id)}
          >
            <Eye size={13} />
            Account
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
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Payables Summary Banner */}
      {summary && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 10 }}>
          <Card title="Total Net Payable">
            <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--danger)' }}>
              {summary.totalNetPayableDisplay}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              {summary.suppliersWithPayableCount} supplier(s) with pending payable
            </div>
          </Card>
          <Card title="Confirmed Invoice Dues">
            <div style={{ fontSize: 20, fontWeight: 700 }}>{summary.totalInvoiceDueDisplay}</div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              {summary.activeSupplierCount} active / {summary.totalSuppliers} total suppliers
            </div>
          </Card>
          <Card title="Supplier Advances">
            <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--accent)' }}>
              {summary.totalAvailableAdvanceDisplay}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              Unallocated supplier advance balances
            </div>
          </Card>
          <Card title="Supplier Return Credits">
            <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--success)' }}>
              {summary.totalAvailableReturnCreditDisplay}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              Unallocated purchase return credits
            </div>
          </Card>
        </div>
      )}

      <Card
        title="Suppliers & Payables Accounts"
        subtitle="Manage wholesale suppliers, payable balances, payments, advances, purchase returns, and supplier ledgers."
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
                placeholder="Search by supplier name, SUP code, or phone..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <button type="submit" className="btn">
              Search
            </button>
          </form>

          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
            <input
              type="checkbox"
              checked={onlyPending}
              onChange={(e) => {
                const next = e.target.checked;
                setOnlyPending(next);
                void reload({ pendingOnly: next });
              }}
            />
            Pending Payable Only
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
            <input
              type="checkbox"
              checked={includeInactive}
              onChange={(e) => {
                const next = e.target.checked;
                setIncludeInactive(next);
                void reload({ showInactive: next });
              }}
            />
            Include Archived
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

      {/* Create / Edit Modal */}
      <Modal
        open={formOpen}
        title={editing ? `Edit Supplier — ${editing.name}` : 'Add Supplier'}
        onClose={() => setFormOpen(false)}
      >
        <form onSubmit={(e) => void handleSubmit(e)} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {formError && <div className="alert alert-error">{formError}</div>}
          <div>
            <label className="label">Supplier Name *</label>
            <input
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Al-Karam Wholesale"
              required
            />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div>
              <label className="label">Phone</label>
              <input
                className="input"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="0300-1234567"
              />
            </div>
            <div>
              <label className="label">Email</label>
              <input
                className="input"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="billing@supplier.pk"
              />
            </div>
          </div>
          <div>
            <label className="label">Address</label>
            <input
              className="input"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Market / City"
            />
          </div>
          <div>
            <label className="label">Notes</label>
            <textarea
              className="input"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional credit terms or supplier notes"
            />
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn" onClick={() => setFormOpen(false)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving...' : editing ? 'Save Changes' : 'Create Supplier'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Archive / Restore Confirm */}
      <ConfirmDialog
        open={archiveTarget !== null}
        title={archiveTarget?.isActive ? 'Archive Supplier?' : 'Restore Supplier?'}
        message={
          archiveTarget?.isActive
            ? `Archive "${archiveTarget.name}"? Historical invoices, payments, and ledger remain intact, but new purchases, payments, and returns will be blocked.`
            : `Restore "${archiveTarget?.name ?? ''}" to active suppliers?`
        }
        confirmLabel={archiveTarget?.isActive ? 'Archive' : 'Restore'}
        busy={archiving}
        onCancel={() => setArchiveTarget(null)}
        onConfirm={() => void handleConfirmArchive()}
      />
    </div>
  );
}
