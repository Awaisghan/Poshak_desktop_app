import { useCallback, useEffect, useState } from 'react';
import { FolderPlus, Plus, Search, ShieldAlert } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { DataTable, type ColumnDef } from '../../components/ui/DataTable';
import { Modal } from '../../components/ui/Modal';
import type {
  ExpenseCategoryRecord,
  ExpenseListResult,
  ExpenseRecord,
  SupplierPaymentMethod,
} from '../../types/ipc';

export function ExpensesWorkspace() {
  const [categories, setCategories] = useState<ExpenseCategoryRecord[]>([]);
  const [result, setResult] = useState<ExpenseListResult | null>(null);
  const [items, setItems] = useState<ExpenseRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<{ expenseDate: string; id: string } | null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [methodFilter, setMethodFilter] = useState<SupplierPaymentMethod | ''>('');
  const [statusFilter, setStatusFilter] = useState<'ACTIVE' | 'VOIDED' | ''>('ACTIVE');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  // Record Expense Modal
  const [addOpen, setAddOpen] = useState(false);
  const [expCategoryId, setExpCategoryId] = useState('');
  const [expAmountPkr, setExpAmountPkr] = useState('');
  const [expMethod, setExpMethod] = useState<SupplierPaymentMethod>('CASH');
  const [expDate, setExpDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [expPaidTo, setExpPaidTo] = useState('');
  const [expRef, setExpRef] = useState('');
  const [expDesc, setExpDesc] = useState('');
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [addReqId, setAddReqId] = useState(() => crypto.randomUUID());

  // Void Expense Modal
  const [voidTarget, setVoidTarget] = useState<ExpenseRecord | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidBusy, setVoidBusy] = useState(false);
  const [voidError, setVoidError] = useState<string | null>(null);

  // Manage Categories Modal
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [catBusy, setCatBusy] = useState(false);
  const [catError, setCatError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    if (!window.poshak?.expenses) return;
    setLoading(true);
    setError(null);
    try {
      const fromIso = fromDate ? new Date(`${fromDate}T00:00:00`).toISOString() : undefined;
      const toIso = toDate ? new Date(`${toDate}T23:59:59.999`).toISOString() : undefined;

      const [catRes, listRes] = await Promise.all([
        window.poshak.expenses.listCategories({ includeInactive: true }),
        window.poshak.expenses.list({
          fromDate: fromIso,
          toDate: toIso,
          categoryId: categoryFilter || undefined,
          paymentMethod: methodFilter || undefined,
          status: statusFilter || undefined,
          search: search.trim() || undefined,
          limit: 25,
        }),
      ]);

      if (catRes.ok) {
        setCategories(catRes.data);
      }
      if (!listRes.ok) {
        setError(listRes.error.message);
        return;
      }
      setResult(listRes.data);
      setItems(listRes.data.items);
      setNextCursor(listRes.data.nextCursor);
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate, categoryFilter, methodFilter, statusFilter, search]);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadAll();
    }, 0);
    return () => clearTimeout(t);
  }, [loadAll]);

  const activeCategories = categories.filter((c) => c.isActive);

  const openAddModal = () => {
    setExpCategoryId(activeCategories[0]?.id ?? '');
    setExpAmountPkr('');
    setExpMethod('CASH');
    setExpDate(new Date().toISOString().slice(0, 10));
    setExpPaidTo('');
    setExpRef('');
    setExpDesc('');
    setAddError(null);
    setAddReqId(crypto.randomUUID());
    setAddOpen(true);
  };

  const handleCreateExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak?.expenses || addBusy) return;
    setAddBusy(true);
    setAddError(null);
    try {
      const res = await window.poshak.expenses.create({
        clientRequestId: addReqId,
        categoryId: expCategoryId,
        amountPkr: expAmountPkr.trim(),
        paymentMethod: expMethod,
        expenseDate: expDate ? new Date(`${expDate}T12:00:00`).toISOString() : undefined,
        paidTo: expPaidTo.trim() || null,
        referenceNo: expRef.trim() || null,
        description: expDesc.trim(),
      });
      if (!res.ok) {
        setAddError(res.error.message);
        return;
      }
      setBanner(
        `Recorded expense ${res.data.expense.expenseNo} (${res.data.expense.amountDisplay})${expMethod === 'CASH' ? ' — synced with cash drawer if open.' : '.'}`,
      );
      setAddOpen(false);
      setAddReqId(crypto.randomUUID());
      void loadAll();
    } finally {
      setAddBusy(false);
    }
  };

  const handleVoidExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidTarget || !window.poshak?.expenses || voidBusy) return;
    setVoidBusy(true);
    setVoidError(null);
    try {
      const res = await window.poshak.expenses.void({
        id: voidTarget.id,
        reason: voidReason.trim(),
      });
      if (!res.ok) {
        setVoidError(res.error.message);
        return;
      }
      setBanner(`Voided expense ${res.data.expenseNo}.`);
      setVoidTarget(null);
      setVoidReason('');
      void loadAll();
    } finally {
      setVoidBusy(false);
    }
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak?.expenses || catBusy || !newCatName.trim()) return;
    setCatBusy(true);
    setCatError(null);
    try {
      const res = await window.poshak.expenses.createCategory({ name: newCatName.trim() });
      if (!res.ok) {
        setCatError(res.error.message);
        return;
      }
      setNewCatName('');
      void loadAll();
    } finally {
      setCatBusy(false);
    }
  };

  const handleToggleCategory = async (cat: ExpenseCategoryRecord) => {
    if (!window.poshak?.expenses || catBusy) return;
    setCatBusy(true);
    setCatError(null);
    try {
      const res = await window.poshak.expenses.updateCategory({
        id: cat.id,
        isActive: !cat.isActive,
      });
      if (!res.ok) {
        setCatError(res.error.message);
        return;
      }
      void loadAll();
    } finally {
      setCatBusy(false);
    }
  };

  const handleLoadMore = async () => {
    if (!window.poshak?.expenses || !nextCursor) return;
    const fromIso = fromDate ? new Date(`${fromDate}T00:00:00`).toISOString() : undefined;
    const toIso = toDate ? new Date(`${toDate}T23:59:59.999`).toISOString() : undefined;
    const res = await window.poshak.expenses.list({
      fromDate: fromIso,
      toDate: toIso,
      categoryId: categoryFilter || undefined,
      paymentMethod: methodFilter || undefined,
      status: statusFilter || undefined,
      search: search.trim() || undefined,
      limit: 25,
      cursor: nextCursor,
    });
    if (res.ok) {
      setItems((prev) => [...prev, ...res.data.items]);
      setNextCursor(res.data.nextCursor);
    }
  };

  const summary = result?.summary;
  const topCat = summary?.byCategory[0] ?? null;

  const columns: ColumnDef<ExpenseRecord>[] = [
    {
      key: 'no',
      header: 'Expense #',
      render: (r) => (
        <div>
          <strong style={{ fontFamily: 'monospace' }}>{r.expenseNo}</strong>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {new Date(r.expenseDate).toLocaleDateString()}
          </div>
        </div>
      ),
    },
    {
      key: 'category',
      header: 'Category',
      render: (r) => <Badge variant="neutral">{r.categoryName ?? r.categoryId}</Badge>,
    },
    {
      key: 'desc',
      header: 'Description / Paid To',
      render: (r) => (
        <div style={{ fontSize: 12 }}>
          <div>{r.description}</div>
          {(r.paidTo || r.referenceNo) && (
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              {r.paidTo ? `Paid to: ${r.paidTo}` : ''}
              {r.paidTo && r.referenceNo ? ' · ' : ''}
              {r.referenceNo ? `Ref: ${r.referenceNo}` : ''}
            </div>
          )}
          {r.status === 'VOIDED' && r.voidReason && (
            <div style={{ fontSize: 11, color: 'var(--danger)' }}>Voided: {r.voidReason}</div>
          )}
        </div>
      ),
    },
    {
      key: 'method',
      header: 'Method',
      render: (r) => <Badge variant="neutral">{r.paymentMethod}</Badge>,
    },
    {
      key: 'amount',
      header: 'Amount',
      render: (r) => (
        <strong
          style={{
            color: r.status === 'VOIDED' ? 'var(--text-muted)' : 'var(--danger)',
            textDecoration: r.status === 'VOIDED' ? 'line-through' : 'none',
          }}
        >
          {r.amountDisplay}
        </strong>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => (
        <Badge variant={r.status === 'ACTIVE' ? 'success' : 'warning'}>{r.status}</Badge>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (r) =>
        r.status === 'ACTIVE' ? (
          <button
            type="button"
            className="btn"
            style={{ padding: '3px 8px', fontSize: 12 }}
            onClick={() => {
              setVoidTarget(r);
              setVoidReason('');
              setVoidError(null);
            }}
          >
            <ShieldAlert size={12} /> Void
          </button>
        ) : (
          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Voided</span>
        ),
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {summary && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 10 }}>
          <Card title="Total Active Expenses">
            <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--danger)' }}>
              {summary.totalActiveDisplay}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              {summary.activeCount} active · {summary.voidedCount} voided
            </div>
          </Card>
          <Card title="Paid via Cash">
            <div style={{ fontSize: 20, fontWeight: 700 }}>{summary.cashActiveDisplay}</div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              Auto-deducted from open drawer
            </div>
          </Card>
          <Card title="Bank / Cheque">
            <div style={{ fontSize: 20, fontWeight: 700 }}>{summary.nonCashActiveDisplay}</div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              Non-drawer expenses
            </div>
          </Card>
          <Card title="Top Expense Category">
            <div style={{ fontSize: 16, fontWeight: 700 }}>
              {topCat ? topCat.categoryName : '—'}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {topCat ? `${topCat.totalDisplay} (${topCat.count})` : 'No expenses yet'}
            </div>
          </Card>
        </div>
      )}

      <Card
        title="Shop Expenses"
        subtitle="Track shop rent, electricity bills, staff salaries, packaging, and daily operating costs."
        actions={
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn" onClick={() => setCatModalOpen(true)}>
              <FolderPlus size={14} /> Categories
            </button>
            <button type="button" className="btn btn-primary" onClick={openAddModal}>
              <Plus size={14} /> Record Expense
            </button>
          </div>
        }
      >
        {error && <div className="alert alert-error">{error}</div>}
        {banner && <div className="alert alert-success">{banner}</div>}

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          <div style={{ position: 'relative', flex: 1, minWidth: 200 }}>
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
              placeholder="Search EXP #, description, paid to..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <select
            className="input"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
          >
            <option value="">All Categories</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <select
            className="input"
            value={methodFilter}
            onChange={(e) => setMethodFilter(e.target.value as SupplierPaymentMethod | '')}
          >
            <option value="">All Methods</option>
            <option value="CASH">CASH</option>
            <option value="BANK_TRANSFER">BANK_TRANSFER</option>
            <option value="CHEQUE">CHEQUE</option>
          </select>
          <select
            className="input"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'ACTIVE' | 'VOIDED' | '')}
          >
            <option value="ACTIVE">Active Only</option>
            <option value="VOIDED">Voided Only</option>
            <option value="">All Statuses</option>
          </select>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 600 }}>From</span>
            <input
              className="input"
              type="date"
              aria-label="From date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
            />
            <span style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 600 }}>To</span>
            <input
              className="input"
              type="date"
              aria-label="To date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
            />
          </div>
        </div>

        <DataTable
          columns={columns}
          rows={items}
          rowKey={(r) => r.id}
          emptyMessage={loading ? 'Loading expenses...' : 'No expenses recorded for selected filters.'}
        />

        {nextCursor && (
          <div style={{ display: 'flex', justifyContent: 'center', marginTop: 12 }}>
            <button type="button" className="btn" onClick={() => void handleLoadMore()}>
              Load More Expenses
            </button>
          </div>
        )}
      </Card>

      {/* Record Expense Modal */}
      <Modal open={addOpen} title="Record Shop Expense" onClose={() => setAddOpen(false)}>
        <form onSubmit={(e) => void handleCreateExpense(e)} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {addError && <div className="alert alert-error">{addError}</div>}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <div>
              <label className="label">Category *</label>
              <select
                className="input"
                value={expCategoryId}
                onChange={(e) => setExpCategoryId(e.target.value)}
                required
              >
                {activeCategories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Amount (PKR) *</label>
              <input
                className="input"
                placeholder="e.g. 15000"
                value={expAmountPkr}
                onChange={(e) => setExpAmountPkr(e.target.value)}
                required
              />
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <div>
              <label className="label">Payment Method</label>
              <select
                className="input"
                value={expMethod}
                onChange={(e) => setExpMethod(e.target.value as SupplierPaymentMethod)}
              >
                <option value="CASH">Cash (Auto-syncs with Open Drawer)</option>
                <option value="BANK_TRANSFER">Bank Transfer</option>
                <option value="CHEQUE">Cheque</option>
              </select>
            </div>
            <div>
              <label className="label">Expense Date</label>
              <input
                className="input"
                type="date"
                value={expDate}
                onChange={(e) => setExpDate(e.target.value)}
              />
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <div>
              <label className="label">Paid To (optional)</label>
              <input
                className="input"
                placeholder="e.g. LESCO / Landlord / Staff name"
                value={expPaidTo}
                onChange={(e) => setExpPaidTo(e.target.value)}
              />
            </div>
            <div>
              <label className="label">Reference # (optional)</label>
              <input
                className="input"
                placeholder="Bill # / receipt #"
                value={expRef}
                onChange={(e) => setExpRef(e.target.value)}
              />
            </div>
          </div>
          <div>
            <label className="label">Description *</label>
            <input
              className="input"
              placeholder="e.g. December shop electricity bill"
              value={expDesc}
              onChange={(e) => setExpDesc(e.target.value)}
              required
            />
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn" onClick={() => setAddOpen(false)}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={addBusy}>
              {addBusy ? 'Saving...' : 'Save Expense'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Void Expense Modal */}
      <Modal
        open={Boolean(voidTarget)}
        title={`Void Expense — ${voidTarget?.expenseNo ?? ''}`}
        onClose={() => setVoidTarget(null)}
      >
        {voidTarget && (
          <form onSubmit={(e) => void handleVoidExpense(e)} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {voidError && <div className="alert alert-error">{voidError}</div>}
            <div style={{ fontSize: 12 }}>
              Voiding <strong>{voidTarget.expenseNo}</strong> ({voidTarget.amountDisplay} — {voidTarget.description}) cannot be undone.
              {voidTarget.paymentMethod === 'CASH' &&
                ' If this expense was paid from the currently open drawer, a reversing entry will be added to that same session. If its original drawer is already closed, today\u2019s drawer will not be changed automatically — record a separate Cash In if physical cash is refunded today.'}
            </div>
            <div>
              <label className="label">Void Reason *</label>
              <input
                className="input"
                placeholder="e.g. Duplicate entry / wrong amount"
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                required
              />
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={() => setVoidTarget(null)}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={voidBusy || !voidReason.trim()}>
                {voidBusy ? 'Voiding...' : 'Confirm Void'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Manage Categories Modal */}
      <Modal open={catModalOpen} title="Expense Categories" onClose={() => setCatModalOpen(false)}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {catError && <div className="alert alert-error">{catError}</div>}
          <form onSubmit={(e) => void handleCreateCategory(e)} style={{ display: 'flex', gap: 8 }}>
            <input
              className="input"
              placeholder="New category name (e.g. Internet & Wi-Fi)"
              value={newCatName}
              onChange={(e) => setNewCatName(e.target.value)}
            />
            <button type="submit" className="btn btn-primary" disabled={catBusy || !newCatName.trim()}>
              Add
            </button>
          </form>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 260, overflowY: 'auto' }}>
            {categories.map((c) => (
              <div
                key={c.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  border: '1px solid var(--border)',
                  borderRadius: 6,
                  padding: '6px 10px',
                  fontSize: 12,
                }}
              >
                <div>
                  <strong>{c.name}</strong>{' '}
                  <Badge variant={c.isActive ? 'success' : 'warning'}>
                    {c.isActive ? 'Active' : 'Archived'}
                  </Badge>
                </div>
                <button
                  type="button"
                  className="btn"
                  style={{ padding: '2px 8px', fontSize: 11 }}
                  disabled={catBusy}
                  onClick={() => void handleToggleCategory(c)}
                >
                  {c.isActive ? 'Archive' : 'Restore'}
                </button>
              </div>
            ))}
          </div>
        </div>
      </Modal>
    </div>
  );
}
