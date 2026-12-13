import { useCallback, useEffect, useState } from 'react';
import { ArrowDownCircle, ArrowUpCircle, Eye, Lock, Unlock } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { DataTable, type ColumnDef } from '../../components/ui/DataTable';
import { Modal } from '../../components/ui/Modal';
import type {
  CashMovementRecord,
  CashSessionRecord,
  CurrentCashSessionState,
} from '../../types/ipc';
import { formatPaisaToDisplay, parsePkrInputToPaisa } from '../suppliers/pkrFormat';

const CATEGORY_LABELS: Record<string, string> = {
  MANUAL_CASH_IN: 'Manual Cash In',
  MANUAL_CASH_OUT: 'Manual Cash Out',
  POS_SALE_CASH: 'POS Cash Sales',
  SALES_RETURN_CASH_REFUND: 'Sales Return Cash Refunds',
  SALES_EXCHANGE_CASH_IN: 'Sales Exchange Cash In',
  CUSTOMER_PAYMENT_CASH: 'Customer Udhaar Collections',
  CUSTOMER_ADVANCE_REFUND_CASH: 'Customer Advance Refunds',
  SUPPLIER_PAYMENT_CASH: 'Supplier Cash Payments',
  PURCHASE_RETURN_CASH_REFUND: 'Purchase Return Cash Refunds',
  SUPPLIER_ADVANCE_REFUND_CASH: 'Supplier Advance Refunds',
};

export function CashWorkspace() {
  const [currentState, setCurrentState] = useState<CurrentCashSessionState | null>(null);
  const [history, setHistory] = useState<CashSessionRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<{ openedAt: string; id: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  // Open drawer modal
  const [openModal, setOpenModal] = useState(false);
  const [openingFloatPkr, setOpeningFloatPkr] = useState('0');
  const [openingNotes, setOpeningNotes] = useState('');
  const [openingBusy, setOpeningBusy] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);

  // Manual Cash In / Out modal
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveDirection, setMoveDirection] = useState<'IN' | 'OUT'>('IN');
  const [moveAmountPkr, setMoveAmountPkr] = useState('');
  const [moveReason, setMoveReason] = useState('');
  const [moveBusy, setMoveBusy] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [moveReqId, setMoveReqId] = useState(() => crypto.randomUUID());

  // Close drawer modal
  const [closeModal, setCloseModal] = useState(false);
  const [actualCountedPkr, setActualCountedPkr] = useState('');
  const [closingNotes, setClosingNotes] = useState('');
  const [closingBusy, setClosingBusy] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);

  // Inspect historical session modal
  const [inspectSession, setInspectSession] = useState<CashSessionRecord | null>(null);

  const loadAll = useCallback(async () => {
    if (!window.poshak?.cash) return;
    setLoading(true);
    setError(null);
    try {
      const [curRes, listRes] = await Promise.all([
        window.poshak.cash.current(),
        window.poshak.cash.list({ limit: 20 }),
      ]);
      if (!curRes.ok) {
        setError(curRes.error.message);
        return;
      }
      setCurrentState(curRes.data);
      if (listRes.ok) {
        setHistory(listRes.data.items);
        setNextCursor(listRes.data.nextCursor);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadAll();
    }, 0);
    return () => clearTimeout(t);
  }, [loadAll]);

  const openSession = currentState?.openSession ?? null;
  const lastClosed = currentState?.lastClosedSession ?? null;

  const handleOpenDrawer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak?.cash || openingBusy) return;
    setOpeningBusy(true);
    setOpenError(null);
    try {
      const res = await window.poshak.cash.open({
        openingFloatPkr: openingFloatPkr.trim() || '0',
        openingNotes: openingNotes.trim() || null,
      });
      if (!res.ok) {
        setOpenError(res.error.message);
        return;
      }
      setBanner(
        `Opened daily cash drawer ${res.data.sessionNo} with ${res.data.openingFloatDisplay}.`,
      );
      setOpenModal(false);
      setOpeningNotes('');
      void loadAll();
    } finally {
      setOpeningBusy(false);
    }
  };

  const handleManualMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak?.cash || moveBusy) return;
    setMoveBusy(true);
    setMoveError(null);
    try {
      const res = await window.poshak.cash.recordMovement({
        clientRequestId: moveReqId,
        direction: moveDirection,
        amountPkr: moveAmountPkr.trim(),
        reason: moveReason.trim(),
      });
      if (!res.ok) {
        setMoveError(res.error.message);
        return;
      }
      setBanner(
        `Recorded manual cash ${moveDirection === 'IN' ? 'in' : 'out'}: ${res.data.movement.amountDisplay}.`,
      );
      setMoveOpen(false);
      setMoveAmountPkr('');
      setMoveReason('');
      setMoveReqId(crypto.randomUUID());
      void loadAll();
    } finally {
      setMoveBusy(false);
    }
  };

  const handleCloseDrawer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak?.cash || closingBusy) return;
    setClosingBusy(true);
    setCloseError(null);
    try {
      const res = await window.poshak.cash.close({
        actualCountedPkr: actualCountedPkr.trim(),
        closingNotes: closingNotes.trim() || null,
      });
      if (!res.ok) {
        setCloseError(res.error.message);
        return;
      }
      setBanner(
        `Closed drawer ${res.data.sessionNo}. Counted: ${res.data.actualCountedDisplay}, Variance: ${res.data.varianceDisplay}.`,
      );
      setCloseModal(false);
      setActualCountedPkr('');
      setClosingNotes('');
      void loadAll();
    } finally {
      setClosingBusy(false);
    }
  };

  const handleLoadMoreHistory = async () => {
    if (!window.poshak?.cash || !nextCursor) return;
    const res = await window.poshak.cash.list({ limit: 20, cursor: nextCursor });
    if (res.ok) {
      setHistory((prev) => [...prev, ...res.data.items]);
      setNextCursor(res.data.nextCursor);
    }
  };

  // Live variance preview inside Close Modal (BigInt-safe)
  const expectedPaisa = openSession ? BigInt(openSession.expectedClosingPaisa) : 0n;
  const parsedCounted = parsePkrInputToPaisa(actualCountedPkr);
  const previewVariance =
    parsedCounted !== null && actualCountedPkr.trim() !== ''
      ? parsedCounted - expectedPaisa
      : null;

  const movementColumns: ColumnDef<CashMovementRecord>[] = [
    {
      key: 'time',
      header: 'Time',
      render: (r) => <span style={{ fontSize: 12 }}>{new Date(r.occurredAt).toLocaleTimeString()}</span>,
    },
    {
      key: 'dir',
      header: 'Flow',
      render: (r) => (
        <Badge variant={r.direction === 'IN' ? 'success' : 'danger'}>
          {r.direction === 'IN' ? 'CASH IN' : 'CASH OUT'}
        </Badge>
      ),
    },
    {
      key: 'cat',
      header: 'Category',
      render: (r) => (
        <span style={{ fontSize: 12 }}>
          {r.referenceType === 'Expense'
            ? 'Shop Expense (Cash)'
            : r.referenceType === 'ExpenseVoid'
              ? 'Shop Expense Void'
              : (CATEGORY_LABELS[r.category] ?? r.category)}
        </span>
      ),
    },
    {
      key: 'reason',
      header: 'Details',
      render: (r) => (
        <div style={{ fontSize: 12 }}>
          <div>{r.reason}</div>
          {r.referenceType && r.referenceId && (
            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'monospace' }}>
              {r.referenceType}: {r.referenceId}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'amount',
      header: 'Amount',
      render: (r) => (
        <strong style={{ color: r.direction === 'IN' ? 'var(--success)' : 'var(--danger)' }}>
          {r.direction === 'IN' ? '+' : '−'}
          {r.amountDisplay}
        </strong>
      ),
    },
  ];

  const historyColumns: ColumnDef<CashSessionRecord>[] = [
    {
      key: 'sessionNo',
      header: 'Session',
      render: (r) => (
        <div>
          <strong style={{ fontFamily: 'monospace' }}>{r.sessionNo}</strong>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{r.businessDate}</div>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => (
        <Badge variant={r.status === 'OPEN' ? 'success' : 'neutral'}>{r.status}</Badge>
      ),
    },
    {
      key: 'opening',
      header: 'Opening',
      render: (r) => <span>{r.openingFloatDisplay}</span>,
    },
    {
      key: 'expected',
      header: 'Expected',
      render: (r) => <strong>{r.expectedClosingDisplay}</strong>,
    },
    {
      key: 'counted',
      header: 'Counted',
      render: (r) => <span>{r.actualCountedDisplay ?? '—'}</span>,
    },
    {
      key: 'variance',
      header: 'Variance',
      render: (r) => {
        if (r.variancePaisa === null) return '—';
        const v = BigInt(r.variancePaisa);
        return (
          <Badge variant={v === 0n ? 'success' : v > 0n ? 'accent' : 'danger'}>
            {v === 0n ? 'Exact Match' : v > 0n ? `+${r.varianceDisplay}` : r.varianceDisplay}
          </Badge>
        );
      },
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (r) => (
        <button
          type="button"
          className="btn"
          style={{ padding: '3px 8px', fontSize: 12 }}
          onClick={() => setInspectSession(r)}
        >
          <Eye size={12} /> Inspect
        </button>
      ),
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {error && <div className="alert alert-error">{error}</div>}
      {banner && <div className="alert alert-success">{banner}</div>}

      <Card
        title="Cash Management & Daily Cash Drawer"
        subtitle="Track opening float, automatic POS/customer/supplier cash flows, manual cash-in/out, and end-of-day drawer reconciliation."
        actions={
          openSession ? (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setMoveDirection('IN');
                  setMoveAmountPkr('');
                  setMoveReason('');
                  setMoveError(null);
                  setMoveReqId(crypto.randomUUID());
                  setMoveOpen(true);
                }}
              >
                <ArrowDownCircle size={14} /> Cash In
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setMoveDirection('OUT');
                  setMoveAmountPkr('');
                  setMoveReason('');
                  setMoveError(null);
                  setMoveReqId(crypto.randomUUID());
                  setMoveOpen(true);
                }}
              >
                <ArrowUpCircle size={14} /> Cash Out
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setActualCountedPkr('');
                  setClosingNotes('');
                  setCloseError(null);
                  setCloseModal(true);
                }}
              >
                <Lock size={14} /> Close &amp; Reconcile Drawer
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setOpeningFloatPkr(
                  lastClosed ? (BigInt(lastClosed.actualCountedPaisa) / 100n).toString() : '0',
                );
                setOpeningNotes('');
                setOpenError(null);
                setOpenModal(true);
              }}
            >
              <Unlock size={14} /> Open Daily Cash Drawer
            </button>
          )
        }
      >
        {loading && !currentState ? (
          <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>Loading cash drawer status...</div>
        ) : !openSession ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
            <div className="alert alert-warning" style={{ margin: 0 }}>
              <strong>Cash Drawer is Closed.</strong> Open a daily cash drawer session before starting counter sales so POS cash, customer udhaar payments, and cash refunds are automatically tracked.
            </div>
            {lastClosed && (
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                Last closed session: <strong>{lastClosed.sessionNo}</strong> ({lastClosed.businessDate}) — Counted:{' '}
                <strong>{lastClosed.actualCountedDisplay}</strong> (Variance: {lastClosed.varianceDisplay})
              </div>
            )}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12 }}>
              <Badge variant="success">DRAWER OPEN</Badge>
              <strong>{openSession.sessionNo}</strong>
              <span>Date: {openSession.businessDate}</span>
              <span style={{ color: 'var(--text-muted)' }}>
                Opened {new Date(openSession.openedAt).toLocaleString()} by {openSession.openedByActorName}
              </span>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 10 }}>
              <Card title="Opening Float">
                <div style={{ fontSize: 19, fontWeight: 700 }}>{openSession.openingFloatDisplay}</div>
              </Card>
              <Card title="Total Cash In">
                <div style={{ fontSize: 19, fontWeight: 700, color: 'var(--success)' }}>
                  +{openSession.totalInDisplay}
                </div>
              </Card>
              <Card title="Total Cash Out">
                <div style={{ fontSize: 19, fontWeight: 700, color: 'var(--danger)' }}>
                  −{openSession.totalOutDisplay}
                </div>
              </Card>
              <Card title="Expected Cash in Drawer">
                <div style={{ fontSize: 19, fontWeight: 700, color: 'var(--accent)' }}>
                  {openSession.expectedClosingDisplay}
                </div>
              </Card>
            </div>

            {openSession.breakdown.length > 0 && (
              <div
                style={{
                  display: 'flex',
                  gap: 8,
                  flexWrap: 'wrap',
                  padding: '8px 10px',
                  background: 'var(--bg-subtle)',
                  border: '1px solid var(--border)',
                  borderRadius: 6,
                  fontSize: 12,
                }}
              >
                {openSession.breakdown.map((b) => (
                  <span key={b.category}>
                    {CATEGORY_LABELS[b.category] ?? b.category}: <strong>{b.amountDisplay}</strong>
                  </span>
                ))}
              </div>
            )}

            <DataTable
              columns={movementColumns}
              rows={openSession.movements}
              rowKey={(r) => r.id}
              emptyMessage="No cash movements recorded in this session yet."
            />
          </div>
        )}
      </Card>

      <Card title="Cash Drawer Session History">
        <DataTable
          columns={historyColumns}
          rows={history}
          rowKey={(r) => r.id}
          emptyMessage="No cash drawer sessions recorded yet."
        />
        {nextCursor && (
          <div style={{ display: 'flex', justifyContent: 'center', marginTop: 12 }}>
            <button type="button" className="btn" onClick={() => void handleLoadMoreHistory()}>
              Load More Sessions
            </button>
          </div>
        )}
      </Card>

      {/* Open Drawer Modal */}
      <Modal open={openModal} title="Open Daily Cash Drawer" onClose={() => setOpenModal(false)}>
        <form onSubmit={(e) => void handleOpenDrawer(e)} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {openError && <div className="alert alert-error">{openError}</div>}
          <div>
            <label className="label">Opening Cash Float (PKR) *</label>
            <input
              className="input"
              placeholder="e.g. 5000"
              value={openingFloatPkr}
              onChange={(e) => setOpeningFloatPkr(e.target.value)}
              required
            />
          </div>
          <div>
            <label className="label">Opening Notes (optional)</label>
            <input
              className="input"
              placeholder="e.g. Morning shift change float"
              value={openingNotes}
              onChange={(e) => setOpeningNotes(e.target.value)}
            />
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn" onClick={() => setOpenModal(false)}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={openingBusy}>
              {openingBusy ? 'Opening...' : 'Open Cash Drawer'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Manual Cash In / Out Modal */}
      <Modal
        open={moveOpen}
        title={moveDirection === 'IN' ? 'Manual Cash In (Drawer Deposit)' : 'Manual Cash Out (Drawer Withdrawal)'}
        onClose={() => setMoveOpen(false)}
      >
        <form onSubmit={(e) => void handleManualMovement(e)} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {moveError && <div className="alert alert-error">{moveError}</div>}
          <div>
            <label className="label">Amount (PKR) *</label>
            <input
              className="input"
              placeholder="e.g. 2000"
              value={moveAmountPkr}
              onChange={(e) => setMoveAmountPkr(e.target.value)}
              required
            />
          </div>
          <div>
            <label className="label">Reason *</label>
            <input
              className="input"
              placeholder={moveDirection === 'IN' ? 'e.g. Owner added extra change' : 'e.g. Bank cash deposit / owner draw'}
              value={moveReason}
              onChange={(e) => setMoveReason(e.target.value)}
              required
            />
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn" onClick={() => setMoveOpen(false)}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={moveBusy}>
              {moveBusy ? 'Saving...' : moveDirection === 'IN' ? 'Record Cash In' : 'Record Cash Out'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Close & Reconcile Drawer Modal */}
      <Modal open={closeModal} title="Close & Reconcile Cash Drawer" onClose={() => setCloseModal(false)}>
        {openSession && (
          <form onSubmit={(e) => void handleCloseDrawer(e)} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {closeError && <div className="alert alert-error">{closeError}</div>}
            <div style={{ background: 'var(--bg-subtle)', border: '1px solid var(--border)', borderRadius: 6, padding: 10, fontSize: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>Opening Float:</span>
                <strong>{openSession.openingFloatDisplay}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>Total Cash In:</span>
                <strong>+{openSession.totalInDisplay}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>Total Cash Out:</span>
                <strong>−{openSession.totalOutDisplay}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4, paddingTop: 4, borderTop: '1px dashed var(--border)' }}>
                <span>Expected Cash in Drawer:</span>
                <strong>{openSession.expectedClosingDisplay}</strong>
              </div>
            </div>

            <div>
              <label className="label">Actual Physical Counted Cash (PKR) *</label>
              <input
                className="input"
                placeholder="Count cash in drawer and enter exact PKR"
                value={actualCountedPkr}
                onChange={(e) => setActualCountedPkr(e.target.value)}
                required
              />
            </div>

            {previewVariance !== null && (
              <div
                className={
                  previewVariance === 0n
                    ? 'alert alert-success'
                    : previewVariance > 0n
                      ? 'alert alert-warning'
                      : 'alert alert-error'
                }
                style={{ fontSize: 12, margin: 0 }}
              >
                {previewVariance === 0n
                  ? 'Exact Match (Rs. 0 variance)'
                  : previewVariance > 0n
                    ? `Cash Overage: +${formatPaisaToDisplay(previewVariance)}`
                    : `Cash Shortage: ${formatPaisaToDisplay(previewVariance)}`}
              </div>
            )}

            <div>
              <label className="label">Closing Notes (optional)</label>
              <input
                className="input"
                placeholder="Explain any shortage/overage or handover notes"
                value={closingNotes}
                onChange={(e) => setClosingNotes(e.target.value)}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={() => setCloseModal(false)}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={closingBusy || parsedCounted === null}>
                {closingBusy ? 'Closing...' : 'Confirm Close Drawer'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Inspect Historical Session Modal */}
      <Modal
        open={Boolean(inspectSession)}
        title={`Cash Session — ${inspectSession?.sessionNo ?? ''}`}
        onClose={() => setInspectSession(null)}
      >
        {inspectSession && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12 }}>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <Badge variant={inspectSession.status === 'OPEN' ? 'success' : 'neutral'}>
                {inspectSession.status}
              </Badge>
              <span>Date: <strong>{inspectSession.businessDate}</strong></span>
              <span>Opening: <strong>{inspectSession.openingFloatDisplay}</strong></span>
              <span>Expected: <strong>{inspectSession.expectedClosingDisplay}</strong></span>
              {inspectSession.actualCountedDisplay && (
                <span>Counted: <strong>{inspectSession.actualCountedDisplay}</strong></span>
              )}
              {inspectSession.varianceDisplay && (
                <span>Variance: <strong>{inspectSession.varianceDisplay}</strong></span>
              )}
            </div>
            {inspectSession.closingNotes && (
              <div><strong>Closing Notes:</strong> {inspectSession.closingNotes}</div>
            )}
            <DataTable
              columns={movementColumns}
              rows={inspectSession.movements}
              rowKey={(r) => r.id}
              emptyMessage="No movements in this session."
            />
          </div>
        )}
      </Modal>
    </div>
  );
}
