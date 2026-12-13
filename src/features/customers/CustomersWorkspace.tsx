import { useCallback, useEffect, useState } from 'react';
import { Eye, Plus, Search } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { DataTable, type ColumnDef } from '../../components/ui/DataTable';
import { Modal } from '../../components/ui/Modal';
import type { CustomerItem, CustomerReceivablesSummary } from '../../types/ipc';
import { CustomerDetailView } from './CustomerDetailView';

export function CustomersWorkspace() {
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);
  const [items, setItems] = useState<CustomerItem[]>([]);
  const [nextCursor, setNextCursor] = useState<{ name: string; id: string } | null>(null);
  const [summary, setSummary] = useState<CustomerReceivablesSummary | null>(null);

  const [search, setSearch] = useState('');
  const [onlyPending, setOnlyPending] = useState(false);
  const [includeInactive, setIncludeInactive] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  // Create/Edit Modal
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<CustomerItem | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [notes, setNotes] = useState('');
  const [creditLimitPkr, setCreditLimitPkr] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Archive / Restore Dialog
  const [archiveTarget, setArchiveTarget] = useState<CustomerItem | null>(null);
  const [archiving, setArchiving] = useState(false);

  const loadCustomers = useCallback(
    async (cursor?: { name: string; id: string } | null) => {
      if (!window.poshak?.customers) return;
      setLoading(true);
      setError(null);
      try {
        const [listRes, sumRes] = await Promise.all([
          window.poshak.customers.list({
            limit: 25,
            cursor: cursor ?? null,
            search: search.trim() || undefined,
            includeInactive,
            onlyWithPendingBalance: onlyPending,
          }),
          window.poshak.customers.summary(),
        ]);

        if (!listRes.ok) {
          setError(listRes.error.message);
          return;
        }
        setItems((prev) => (cursor ? [...prev, ...listRes.data.items] : listRes.data.items));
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
      void loadCustomers(null);
    }, 0);
    return () => clearTimeout(t);
  }, [loadCustomers]);

  if (selectedCustomerId) {
    return (
      <CustomerDetailView
        customerId={selectedCustomerId}
        onBack={() => {
          setSelectedCustomerId(null);
          void loadCustomers(null);
        }}
      />
    );
  }

  const openCreate = () => {
    setEditing(null);
    setName('');
    setPhone('');
    setEmail('');
    setAddress('');
    setNotes('');
    setCreditLimitPkr('');
    setFormError(null);
    setFormOpen(true);
  };

  const openEdit = (c: CustomerItem) => {
    setEditing(c);
    setName(c.name);
    setPhone(c.phone ?? '');
    setEmail(c.email ?? '');
    setAddress(c.address ?? '');
    setNotes(c.notes ?? '');
    setCreditLimitPkr(
      c.creditLimitPaisa !== null ? (BigInt(c.creditLimitPaisa) / 100n).toString() : '',
    );
    setFormError(null);
    setFormOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak?.customers || saving) return;
    setSaving(true);
    setFormError(null);
    try {
      const payload = {
        name: name.trim(),
        phone: phone.trim() || null,
        email: email.trim() || null,
        address: address.trim() || null,
        notes: notes.trim() || null,
        creditLimitPkr: creditLimitPkr.trim() || null,
      };
      const res = editing
        ? await window.poshak.customers.update({ id: editing.id, ...payload })
        : await window.poshak.customers.create(payload);
      if (!res.ok) {
        setFormError(res.error.message);
        return;
      }
      setBanner(
        editing
          ? `Updated customer ${res.data.name}.`
          : `Created customer ${res.data.name} (${res.data.customerCode}).`,
      );
      setFormOpen(false);
      void loadCustomers(null);
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmArchiveToggle = async () => {
    if (!archiveTarget || !window.poshak?.customers || archiving) return;
    setArchiving(true);
    try {
      const res = archiveTarget.isActive
        ? await window.poshak.customers.archive({ id: archiveTarget.id })
        : await window.poshak.customers.restore({ id: archiveTarget.id });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setBanner(
        res.data.isActive
          ? `Restored customer ${res.data.name}.`
          : `Archived customer ${res.data.name}.`,
      );
      setArchiveTarget(null);
      void loadCustomers(null);
    } finally {
      setArchiving(false);
    }
  };

  const columns: Array<ColumnDef<CustomerItem>> = [
    {
      key: 'customerCode',
      header: 'Code',
      render: (c) => <strong>{c.customerCode}</strong>,
    },
    {
      key: 'name',
      header: 'Customer',
      render: (c) => (
        <div>
          <div style={{ fontWeight: 600 }}>{c.name}</div>
          {c.phone && <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{c.phone}</div>}
        </div>
      ),
    },
    {
      key: 'invoiceDue',
      header: 'Invoice Due',
      render: (c) => <strong>{c.totalInvoiceDueDisplay}</strong>,
    },
    {
      key: 'advance',
      header: 'Advance',
      render: (c) => <span>{c.availableAdvanceDisplay}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (c) => (
        <Badge variant={c.isActive ? 'success' : 'warning'}>
          {c.isActive ? 'Active' : 'Archived'}
        </Badge>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (c) => (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-primary"
            style={{ padding: '3px 8px', fontSize: 12 }}
            onClick={() => setSelectedCustomerId(c.id)}
          >
            <Eye size={13} /> Ledger
          </button>
          <button
            type="button"
            className="btn"
            style={{ padding: '3px 8px', fontSize: 12 }}
            onClick={() => openEdit(c)}
          >
            Edit
          </button>
          <button
            type="button"
            className="btn"
            style={{ padding: '3px 8px', fontSize: 12 }}
            onClick={() => setArchiveTarget(c)}
          >
            {c.isActive ? 'Archive' : 'Restore'}
          </button>
        </div>
      ),
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {summary && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: 12,
          }}
        >
          <Card title="Total Receivables (Udhaar)">
            <div style={{ fontSize: 20, fontWeight: 700 }}>{summary.totalReceivableDisplay}</div>
          </Card>
          <Card title="Pending Udhaar Customers">
            <div style={{ fontSize: 20, fontWeight: 700 }}>{summary.customersWithPendingDebt}</div>
          </Card>
          <Card title="Customer Advances Held">
            <div style={{ fontSize: 20, fontWeight: 700 }}>{summary.totalAdvanceLiabilityDisplay}</div>
          </Card>
        </div>
      )}

      <Card
        title="Customer Directory & Udhaar Accounts"
        subtitle="Register customers, monitor credit limits, receive payments, and print account statements"
        actions={
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            <Plus size={14} /> Add Customer
          </button>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {error && <div className="alert alert-error">{error}</div>}
          {banner && <div className="alert alert-success">{banner}</div>}

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <div style={{ position: 'relative', flex: 1, minWidth: 220 }}>
              <Search
                size={14}
                style={{ position: 'absolute', left: 10, top: 11, color: 'var(--text-muted)' }}
              />
              <input
                type="text"
                className="input"
                style={{ paddingLeft: 30, width: '100%' }}
                placeholder="Search by name, phone, or CUST-000001..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
              <input
                type="checkbox"
                checked={onlyPending}
                onChange={(e) => setOnlyPending(e.target.checked)}
              />
              Pending Udhaar Only
            </label>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
              <input
                type="checkbox"
                checked={includeInactive}
                onChange={(e) => setIncludeInactive(e.target.checked)}
              />
              Show Archived
            </label>
          </div>

          <DataTable
            columns={columns}
            rows={items}
            rowKey={(c) => c.id}
            emptyMessage={loading ? 'Loading customers...' : 'No customers found.'}
            hasMore={Boolean(nextCursor)}
            loadingMore={loading}
            onLoadMore={() => {
              if (nextCursor) void loadCustomers(nextCursor);
            }}
          />
        </div>
      </Card>

      <Modal
        open={formOpen}
        title={editing ? `Edit Customer — ${editing.customerCode}` : 'Add New Customer'}
        onClose={() => setFormOpen(false)}
      >
        <form onSubmit={(e) => void handleSave(e)} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <input
            type="text"
            className="input"
            placeholder="Full Name (Required)"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <input
              type="text"
              className="input"
              placeholder="Phone"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
            <input
              type="text"
              className="input"
              placeholder="Credit Limit (PKR, optional)"
              value={creditLimitPkr}
              onChange={(e) => setCreditLimitPkr(e.target.value)}
            />
          </div>
          <input
            type="email"
            className="input"
            placeholder="Email (optional)"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <input
            type="text"
            className="input"
            placeholder="Address (optional)"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
          <input
            type="text"
            className="input"
            placeholder="Notes (optional)"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
          {formError && <div className="alert alert-error">{formError}</div>}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn" onClick={() => setFormOpen(false)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving...' : editing ? 'Save Changes' : 'Create Customer'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(archiveTarget)}
        title={archiveTarget?.isActive ? 'Archive Customer' : 'Restore Customer'}
        message={
          archiveTarget?.isActive
            ? `Archive "${archiveTarget.name}"? Archived customers cannot be selected for new credit sales, while historical ledgers remain accessible.`
            : `Restore "${archiveTarget?.name}" to active customer status?`
        }
        confirmLabel={archiveTarget?.isActive ? 'Archive' : 'Restore'}
        busy={archiving}
        onCancel={() => setArchiveTarget(null)}
        onConfirm={() => void handleConfirmArchiveToggle()}
      />
    </div>
  );
}
