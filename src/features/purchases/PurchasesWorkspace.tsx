import { useCallback, useEffect, useState } from 'react';
import { Eye, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { DataTable, type ColumnDef } from '../../components/ui/DataTable';
import { PurchaseDetailModal } from './PurchaseDetailModal';
import { PurchaseDraftModal } from './PurchaseDraftModal';
import type {
  AuditCursor,
  PurchaseInvoiceItemRecord,
  PurchaseInvoiceStatus,
} from '../../types/ipc';

export function PurchasesWorkspace() {
  const [items, setItems] = useState<PurchaseInvoiceItemRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<AuditCursor | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<PurchaseInvoiceStatus | ''>('');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const [draftOpen, setDraftOpen] = useState(false);
  const [editingDraft, setEditingDraft] = useState<PurchaseInvoiceItemRecord | null>(null);
  const [detailInvoice, setDetailInvoice] = useState<PurchaseInvoiceItemRecord | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<PurchaseInvoiceItemRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  const reload = useCallback(
    async (opts?: { searchTerm?: string; status?: PurchaseInvoiceStatus | '' }) => {
      if (!window.poshak) return;
      setLoading(true);
      setError(null);
      try {
        const res = await window.poshak.purchases.list({
          limit: 25,
          search: (opts?.searchTerm ?? search).trim() || undefined,
          status: (opts?.status ?? statusFilter) || undefined,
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
    [search, statusFilter],
  );

  useEffect(() => {
    let cancelled = false;
    window.poshak?.purchases.list({ limit: 25 }).then((res) => {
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
      const res = await window.poshak.purchases.list({
        limit: 25,
        cursor: nextCursor,
        search: search.trim() || undefined,
        status: statusFilter || undefined,
      });
      if (res.ok) {
        setItems((prev) => [...prev, ...res.data.items]);
        setNextCursor(res.data.nextCursor);
      }
    } finally {
      setLoadingMore(false);
    }
  };

  const openFullDetail = async (id: string, forEdit = false) => {
    if (!window.poshak) return;
    const res = await window.poshak.purchases.get({ id });
    if (!res.ok) {
      setError(res.error.message);
      return;
    }
    if (forEdit) {
      setEditingDraft(res.data);
      setDraftOpen(true);
    } else {
      setDetailInvoice(res.data);
    }
  };

  const handleConfirmDeleteDraft = async () => {
    if (!window.poshak || !deleteTarget) return;
    setDeleting(true);
    try {
      const res = await window.poshak.purchases.deleteDraft({ id: deleteTarget.id });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setDeleteTarget(null);
      setBanner('Deleted purchase draft.');
      await reload();
    } finally {
      setDeleting(false);
    }
  };

  const columns: ColumnDef<PurchaseInvoiceItemRecord>[] = [
    {
      key: 'invoiceNo',
      header: 'Invoice #',
      render: (r) => (
        <div>
          <strong>{r.invoiceNo ?? 'DRAFT'}</strong>
          {r.supplierInvoiceNo && (
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Bill: {r.supplierInvoiceNo}</div>
          )}
        </div>
      ),
    },
    {
      key: 'supplier',
      header: 'Supplier',
      render: (r) => r.supplierName ?? '—',
    },
    {
      key: 'date',
      header: 'Date',
      render: (r) => new Date(r.invoiceDate).toLocaleDateString(),
    },
    {
      key: 'total',
      header: 'Grand Total',
      render: (r) => <strong>{r.grandTotalDisplay}</strong>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => (
        <Badge
          variant={
            r.status === 'CONFIRMED' ? 'success' : r.status === 'VOIDED' ? 'danger' : 'neutral'
          }
        >
          {r.status}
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
            onClick={() => void openFullDetail(r.id, false)}
          >
            <Eye size={13} />
            {r.status === 'DRAFT' ? 'Review / Confirm' : 'View'}
          </button>
          {r.status === 'DRAFT' && (
            <>
              <button
                type="button"
                className="btn"
                style={{ padding: '3px 8px', fontSize: 12 }}
                onClick={() => void openFullDetail(r.id, true)}
              >
                <Pencil size={13} />
                Edit
              </button>
              <button
                type="button"
                className="btn"
                style={{ padding: '3px 8px', fontSize: 12 }}
                onClick={() => setDeleteTarget(r)}
              >
                <Trash2 size={13} />
                Delete
              </button>
            </>
          )}
        </div>
      ),
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card
        title="Purchase Invoices"
        subtitle="Create purchase drafts, confirm invoices to receive FIFO stock batches, or void untouched confirmed invoices."
        actions={
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setEditingDraft(null);
              setDraftOpen(true);
            }}
          >
            <Plus size={15} />
            New Purchase Draft
          </button>
        }
      >
        {error && <div className="alert alert-error">{error}</div>}
        {banner && <div className="alert alert-success">{banner}</div>}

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
                placeholder="Search by PUR #, supplier bill #, or supplier name..."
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
            value={statusFilter}
            onChange={(e) => {
              const next = e.target.value as PurchaseInvoiceStatus | '';
              setStatusFilter(next);
              void reload({ status: next });
            }}
          >
            <option value="">All Statuses</option>
            <option value="DRAFT">DRAFT</option>
            <option value="CONFIRMED">CONFIRMED</option>
            <option value="VOIDED">VOIDED</option>
          </select>
        </div>

        <DataTable
          columns={columns}
          rows={items}
          rowKey={(r) => r.id}
          emptyMessage={loading ? 'Loading purchase invoices...' : 'No purchase invoices found.'}
        />

        {nextCursor && (
          <div style={{ display: 'flex', justifyContent: 'center', marginTop: 12 }}>
            <button
              type="button"
              className="btn"
              disabled={loadingMore}
              onClick={() => void handleLoadMore()}
            >
              {loadingMore ? 'Loading...' : 'Load More Invoices'}
            </button>
          </div>
        )}
      </Card>

      <PurchaseDraftModal
        open={draftOpen}
        editingInvoice={editingDraft}
        onClose={() => {
          setDraftOpen(false);
          setEditingDraft(null);
        }}
        onSaved={(_saved, msg) => {
          setBanner(msg);
          void reload();
        }}
      />

      <PurchaseDetailModal
        open={Boolean(detailInvoice)}
        invoice={detailInvoice}
        onClose={() => setDetailInvoice(null)}
        onUpdated={(msg) => {
          setBanner(msg);
          void reload();
        }}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Delete Purchase Draft?"
        message="Delete this draft purchase invoice? Drafts have no stock impact."
        confirmLabel="Delete Draft"
        busy={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void handleConfirmDeleteDraft()}
      />
    </div>
  );
}
