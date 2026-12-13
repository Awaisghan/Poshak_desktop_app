import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Printer, RotateCcw, Wallet } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { DataTable, type ColumnDef } from '../../components/ui/DataTable';
import { Modal } from '../../components/ui/Modal';
import type {
  CustomerDetail,
  CustomerLedgerEntryRecord,
  CustomerLedgerStatement,
  CustomerPaymentRecord,
} from '../../types/ipc';

interface CustomerDetailViewProps {
  customerId: string;
  onBack: () => void;
}

export function CustomerDetailView({ customerId, onBack }: CustomerDetailViewProps) {
  const [detail, setDetail] = useState<CustomerDetail | null>(null);
  const [payments, setPayments] = useState<CustomerPaymentRecord[]>([]);
  const [statement, setStatement] = useState<CustomerLedgerStatement | null>(null);
  const [tab, setTab] = useState<'overview' | 'payments' | 'ledger'>('overview');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  // Ledger filters
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [entryTypeFilter, setEntryTypeFilter] = useState('');

  // Receive Payment Modal
  const [payOpen, setPayOpen] = useState(false);
  const [payType, setPayType] = useState<'PAYMENT' | 'ADVANCE_DEPOSIT'>('PAYMENT');
  const [payAmountPkr, setPayAmountPkr] = useState('');
  const [cashTenderedPkr, setCashTenderedPkr] = useState('');
  const [allocationMode, setAllocationMode] = useState<
    'AUTO_FIFO' | 'MANUAL' | 'UNALLOCATED_ADVANCE'
  >('AUTO_FIFO');
  const [manualAllocs, setManualAllocs] = useState<Record<string, string>>({});
  const [allowAdvance, setAllowAdvance] = useState(false);
  const [payRef, setPayRef] = useState('');
  const [payNotes, setPayNotes] = useState('');
  const [paySubmitting, setPaySubmitting] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);
  const [payReqId, setPayReqId] = useState(() => crypto.randomUUID());

  // Reverse Payment Modal
  const [revTarget, setRevTarget] = useState<CustomerPaymentRecord | null>(null);
  const [revReason, setRevReason] = useState('');
  const [revSubmitting, setRevSubmitting] = useState(false);
  const [revError, setRevError] = useState<string | null>(null);

  // Apply Advance Modal
  const [applyOpen, setApplyOpen] = useState(false);
  const [applyTargetSaleId, setApplyTargetSaleId] = useState('');
  const [applyAmountPkr, setApplyAmountPkr] = useState('');
  const [applySubmitting, setApplySubmitting] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);

  // Refund Advance Modal
  const [refundOpen, setRefundOpen] = useState(false);
  const [refundSourceType, setRefundSourceType] = useState<'PAYMENT' | 'RETURN_CREDIT'>('PAYMENT');
  const [refundSourceId, setRefundSourceId] = useState('');
  const [refundAmountPkr, setRefundAmountPkr] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const [refundSubmitting, setRefundSubmitting] = useState(false);
  const [refundError, setRefundError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    if (!window.poshak?.customers) return;
    setLoading(true);
    setError(null);
    try {
      const fromIso = fromDate ? new Date(`${fromDate}T00:00:00`).toISOString() : undefined;
      const toIso = toDate ? new Date(`${toDate}T23:59:59.999`).toISOString() : undefined;

      const [detRes, payRes, ledRes] = await Promise.all([
        window.poshak.customers.get({ id: customerId }),
        window.poshak.customers.listPayments({ customerId, limit: 50 }),
        window.poshak.customers.ledger({
          customerId,
          fromDate: fromIso,
          toDate: toIso,
          limit: 200,
        }),
      ]);

      if (!detRes.ok) {
        setError(detRes.error.message);
        return;
      }
      setDetail(detRes.data);
      if (payRes.ok) setPayments(payRes.data.items);
      if (ledRes.ok) setStatement(ledRes.data);
    } finally {
      setLoading(false);
    }
  }, [customerId, fromDate, toDate]);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadAll();
    }, 0);
    return () => clearTimeout(t);
  }, [loadAll]);

  const handleReceivePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak?.customers || paySubmitting) return;
    setPaySubmitting(true);
    setPayError(null);

    try {
      const allocations =
        allocationMode === 'MANUAL'
          ? Object.entries(manualAllocs)
              .filter(([, amt]) => amt.trim() !== '' && amt.trim() !== '0')
              .map(([saleId, amountPkr]) => ({ saleId, amountPkr: amountPkr.trim() }))
          : undefined;

      const res = await window.poshak.customers.receivePayment({
        clientRequestId: payReqId,
        customerId,
        type: payType,
        amountPkr: payAmountPkr.trim(),
        cashTenderedPkr: cashTenderedPkr.trim() || undefined,
        allocationMode: payType === 'ADVANCE_DEPOSIT' ? 'UNALLOCATED_ADVANCE' : allocationMode,
        allocations,
        allowAdvance: payType === 'ADVANCE_DEPOSIT' ? true : allowAdvance,
        referenceNo: payRef.trim() || null,
        notes: payNotes.trim() || null,
      });

      if (!res.ok) {
        setPayError(res.error.message);
        return;
      }

      setBanner(`Recorded payment ${res.data.payment.receiptNo} (${res.data.payment.amountDisplay}).`);
      setPayOpen(false);
      setPayAmountPkr('');
      setCashTenderedPkr('');
      setManualAllocs({});
      setPayRef('');
      setPayNotes('');
      setPayReqId(crypto.randomUUID());
      void loadAll();
    } finally {
      setPaySubmitting(false);
    }
  };

  const handleReversePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!revTarget || !window.poshak?.customers || revSubmitting) return;
    setRevSubmitting(true);
    setRevError(null);

    try {
      const res = await window.poshak.customers.reversePayment({
        clientRequestId: crypto.randomUUID(),
        originalPaymentId: revTarget.id,
        reason: revReason.trim(),
        reverseAll: true,
      });
      if (!res.ok) {
        setRevError(res.error.message);
        return;
      }
      setBanner(`Reversed ${revTarget.receiptNo} via ${res.data.reversal.reversalNo}.`);
      setRevTarget(null);
      setRevReason('');
      void loadAll();
    } finally {
      setRevSubmitting(false);
    }
  };

  const handleApplyAdvance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak?.customers || applySubmitting) return;
    setApplySubmitting(true);
    setApplyError(null);
    try {
      const res = await window.poshak.customers.applyAdvance({
        clientRequestId: crypto.randomUUID(),
        customerId,
        targetSaleId: applyTargetSaleId,
        amountPkr: applyAmountPkr.trim(),
      });
      if (!res.ok) {
        setApplyError(res.error.message);
        return;
      }
      setBanner('Applied payment advance to invoice.');
      setApplyOpen(false);
      setApplyAmountPkr('');
      void loadAll();
    } finally {
      setApplySubmitting(false);
    }
  };

  const handleRefundAdvance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak?.customers || refundSubmitting) return;
    setRefundSubmitting(true);
    setRefundError(null);
    try {
      const res = await window.poshak.customers.refundAdvance({
        clientRequestId: crypto.randomUUID(),
        customerId,
        sourceType: refundSourceType,
        ...(refundSourceType === 'PAYMENT'
          ? { sourcePaymentId: refundSourceId }
          : { sourceReturnId: refundSourceId }),
        amountPkr: refundAmountPkr.trim(),
        reason: refundReason.trim(),
      });
      if (!res.ok) {
        setRefundError(res.error.message);
        return;
      }
      setBanner(`Issued advance refund ${res.data.refund.refundNo}.`);
      setRefundOpen(false);
      setRefundAmountPkr('');
      setRefundReason('');
      void loadAll();
    } finally {
      setRefundSubmitting(false);
    }
  };

  const handlePrintPayment = async (paymentId: string) => {
    if (!window.poshak?.customers) return;
    const res = await window.poshak.customers.printPaymentReceipt({ paymentId, isReprint: true });
    if (!res.ok) {
      setError(res.error.message);
      return;
    }
    setBanner(
      res.data.status === 'CANCELLED'
        ? 'Payment receipt print was cancelled.'
        : `Printed receipt ${res.data.invoiceNo}.`,
    );
  };

  const handlePrintStatement = async () => {
    if (!window.poshak?.customers) return;
    const fromIso = fromDate ? new Date(`${fromDate}T00:00:00`).toISOString() : undefined;
    const toIso = toDate ? new Date(`${toDate}T23:59:59.999`).toISOString() : undefined;
    const res = await window.poshak.customers.printStatement({
      customerId,
      fromDate: fromIso,
      toDate: toIso,
    });
    if (!res.ok) {
      setError(res.error.message);
      return;
    }
    setBanner(
      res.data.status === 'CANCELLED'
        ? 'Statement print was cancelled.'
        : `Printed statement for ${res.data.invoiceNo}.`,
    );
  };

  if (loading && !detail) {
    return (
      <Card title="Customer Account">
        <p style={{ margin: 0, color: 'var(--text-muted)' }}>Loading customer ledger...</p>
      </Card>
    );
  }

  if (!detail) {
    return (
      <Card title="Customer Account">
        {error && <div className="alert alert-error">{error}</div>}
        <button type="button" className="btn" onClick={onBack}>
          <ArrowLeft size={14} /> Back to Customers
        </button>
      </Card>
    );
  }

  const netPaisa = BigInt(detail.netBalancePaisa);
  const filteredLedger = (statement?.items ?? []).filter(
    (item) => !entryTypeFilter || item.entryType === entryTypeFilter,
  );

  const ledgerColumns: Array<ColumnDef<CustomerLedgerEntryRecord>> = [
    {
      key: 'occurredAt',
      header: 'Date',
      render: (r) => <span style={{ fontSize: 12 }}>{new Date(r.occurredAt).toLocaleString()}</span>,
    },
    {
      key: 'entryType',
      header: 'Type',
      render: (r) => <Badge variant="neutral">{r.entryType}</Badge>,
    },
    {
      key: 'description',
      header: 'Description',
      render: (r) => <span style={{ fontSize: 12 }}>{r.description}</span>,
    },
    {
      key: 'debit',
      header: 'Debit',
      render: (r) => <span>{r.debitDisplay || '—'}</span>,
    },
    {
      key: 'credit',
      header: 'Credit',
      render: (r) => <span>{r.creditDisplay || '—'}</span>,
    },
    {
      key: 'balance',
      header: 'Running Balance',
      render: (r) => (
        <strong>
          {r.runningBalanceDisplay} {r.balanceDirection}
        </strong>
      ),
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card
        title={`${detail.name} (${detail.customerCode})`}
        subtitle={`${detail.phone ?? 'No phone'}${detail.address ? ` · ${detail.address}` : ''}`}
        actions={
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Badge variant={detail.isActive ? 'success' : 'warning'}>
              {detail.isActive ? 'Active' : 'Archived'}
            </Badge>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setPayError(null);
                setPayReqId(crypto.randomUUID());
                setPayOpen(true);
              }}
            >
              <Wallet size={14} /> Receive Payment
            </button>
            <button type="button" className="btn" onClick={onBack}>
              <ArrowLeft size={14} /> Back
            </button>
          </div>
        }
      >
        {error && <div className="alert alert-error">{error}</div>}
        {banner && <div className="alert alert-success">{banner}</div>}

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
            gap: 10,
          }}
        >
          <div style={{ border: '1px solid var(--border)', borderRadius: 6, padding: 10 }}>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Invoice Outstanding</div>
            <div style={{ fontSize: 16, fontWeight: 700 }}>{detail.totalInvoiceDueDisplay}</div>
          </div>
          <div style={{ border: '1px solid var(--border)', borderRadius: 6, padding: 10 }}>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Payment Advance</div>
            <div style={{ fontSize: 16, fontWeight: 700 }}>
              {detail.paymentAdvanceAvailableDisplay}
            </div>
          </div>
          <div style={{ border: '1px solid var(--border)', borderRadius: 6, padding: 10 }}>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Return Credit</div>
            <div style={{ fontSize: 16, fontWeight: 700 }}>
              {detail.returnCreditAvailableDisplay}
            </div>
          </div>
          <div style={{ border: '1px solid var(--border)', borderRadius: 6, padding: 10 }}>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Net Account Balance</div>
            <div style={{ fontSize: 16, fontWeight: 700 }}>
              {detail.netBalanceDisplay}{' '}
              <span style={{ fontSize: 11 }}>
                {netPaisa > 0n ? '(Udhaar Due)' : netPaisa < 0n ? '(Advance)' : '(Settled)'}
              </span>
            </div>
          </div>
        </div>
      </Card>

      <div style={{ display: 'flex', gap: 8 }}>
        <button
          type="button"
          className={`btn ${tab === 'overview' ? 'btn-primary' : ''}`}
          onClick={() => setTab('overview')}
        >
          Unpaid Invoices & Advances
        </button>
        <button
          type="button"
          className={`btn ${tab === 'payments' ? 'btn-primary' : ''}`}
          onClick={() => setTab('payments')}
        >
          Payment History ({payments.length})
        </button>
        <button
          type="button"
          className={`btn ${tab === 'ledger' ? 'btn-primary' : ''}`}
          onClick={() => setTab('ledger')}
        >
          Ledger & Statement
        </button>
      </div>

      {tab === 'overview' && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
          <Card title="Unpaid Credit Invoices">
            {detail.unpaidInvoices.length === 0 ? (
              <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 13 }}>
                No unpaid invoices.
              </p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {detail.unpaidInvoices.map((inv) => (
                  <div
                    key={inv.saleId}
                    style={{
                      border: '1px solid var(--border)',
                      borderRadius: 6,
                      padding: 10,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      fontSize: 12,
                    }}
                  >
                    <div>
                      <strong>{inv.invoiceNo}</strong>
                      <div style={{ color: 'var(--text-muted)' }}>
                        {new Date(inv.soldAt).toLocaleDateString()} · Total: {inv.grandTotalDisplay}
                      </div>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <div>
                        Due: <strong>{inv.remainingDueDisplay}</strong>
                      </div>
                      {BigInt(detail.paymentAdvanceAvailablePaisa) > 0n && (
                        <button
                          type="button"
                          className="btn"
                          style={{ padding: '2px 8px', fontSize: 11, marginTop: 4 }}
                          onClick={() => {
                            setApplyTargetSaleId(inv.saleId);
                            setApplyAmountPkr('');
                            setApplyError(null);
                            setApplyOpen(true);
                          }}
                        >
                          Apply Advance
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card title="Available Advances & Return Credits">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {detail.availablePaymentAdvances.map((adv) => (
                <div
                  key={adv.paymentId}
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                    padding: 10,
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    fontSize: 12,
                  }}
                >
                  <div>
                    <strong>{adv.receiptNo}</strong> (Payment Advance)
                    <div style={{ color: 'var(--text-muted)' }}>
                      {new Date(adv.receivedAt).toLocaleDateString()}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <strong>{adv.availableAdvanceDisplay}</strong>
                    <div>
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: '2px 8px', fontSize: 11, marginTop: 4 }}
                        onClick={() => {
                          setRefundSourceType('PAYMENT');
                          setRefundSourceId(adv.paymentId);
                          setRefundAmountPkr('');
                          setRefundReason('');
                          setRefundError(null);
                          setRefundOpen(true);
                        }}
                      >
                        Refund Cash
                      </button>
                    </div>
                  </div>
                </div>
              ))}
              {detail.availableReturnCredits.map((rc) => (
                <div
                  key={rc.salesReturnId}
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                    padding: 10,
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    fontSize: 12,
                  }}
                >
                  <div>
                    <strong>{rc.returnNo}</strong> (Return Credit)
                    <div style={{ color: 'var(--text-muted)' }}>
                      {new Date(rc.processedAt).toLocaleDateString()}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <strong>{rc.availableCreditDisplay}</strong>
                    <div>
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: '2px 8px', fontSize: 11, marginTop: 4 }}
                        onClick={() => {
                          setRefundSourceType('RETURN_CREDIT');
                          setRefundSourceId(rc.salesReturnId);
                          setRefundAmountPkr('');
                          setRefundReason('');
                          setRefundError(null);
                          setRefundOpen(true);
                        }}
                      >
                        Refund Cash
                      </button>
                    </div>
                  </div>
                </div>
              ))}
              {detail.availablePaymentAdvances.length === 0 &&
                detail.availableReturnCredits.length === 0 && (
                  <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 13 }}>
                    No unallocated advances or return credits.
                  </p>
                )}
            </div>
          </Card>
        </div>
      )}

      {tab === 'payments' && (
        <Card title="Customer Payment History">
          {payments.length === 0 ? (
            <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 13 }}>
              No customer payments recorded yet.
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {payments.map((p) => (
                <div
                  key={p.id}
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                    padding: 12,
                    fontSize: 12,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <div>
                      <strong>{p.receiptNo}</strong> · <Badge variant="accent">{p.type}</Badge> ·{' '}
                      {new Date(p.receivedAt).toLocaleString()}
                    </div>
                    <div>
                      <strong>{p.amountDisplay}</strong>
                      {BigInt(p.unallocatedPaisa) > 0n && (
                        <span style={{ color: 'var(--text-muted)' }}>
                          {' '}
                          (Unallocated: {p.unallocatedDisplay})
                        </span>
                      )}
                    </div>
                  </div>
                  {p.allocations.length > 0 && (
                    <div style={{ color: 'var(--text-muted)' }}>
                      Allocated:{' '}
                      {p.allocations
                        .map((a) => `${a.invoiceNo}: ${a.allocatedDisplay}`)
                        .join(', ')}
                    </div>
                  )}
                  {p.reversals.length > 0 && (
                    <div style={{ color: 'var(--danger)' }}>
                      Reversals:{' '}
                      {p.reversals
                        .map((r) => `${r.reversalNo} (-${r.reversalAmountDisplay}: ${r.reason})`)
                        .join('; ')}
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="btn"
                      style={{ padding: '4px 10px', fontSize: 12 }}
                      onClick={() => void handlePrintPayment(p.id)}
                    >
                      <Printer size={13} /> Reprint Receipt
                    </button>
                    <button
                      type="button"
                      className="btn"
                      style={{ padding: '4px 10px', fontSize: 12 }}
                      onClick={() => {
                        setRevTarget(p);
                        setRevReason('');
                        setRevError(null);
                      }}
                    >
                      <RotateCcw size={13} /> Reverse Payment
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {tab === 'ledger' && (
        <Card
          title="Customer Account Ledger & Statement"
          actions={
            <button type="button" className="btn btn-primary" onClick={() => void handlePrintStatement()}>
              <Printer size={14} /> Print Statement
            </button>
          }
        >
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
            <input
              type="date"
              className="input"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
            />
            <input
              type="date"
              className="input"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
            />
            <select
              className="input"
              value={entryTypeFilter}
              onChange={(e) => setEntryTypeFilter(e.target.value)}
            >
              <option value="">All Entry Types</option>
              <option value="CREDIT_SALE">CREDIT_SALE</option>
              <option value="POS_PAYMENT">POS_PAYMENT</option>
              <option value="CUSTOMER_PAYMENT">CUSTOMER_PAYMENT</option>
              <option value="PAYMENT_REVERSAL">PAYMENT_REVERSAL</option>
              <option value="RETURN_CREDIT">RETURN_CREDIT</option>
              <option value="ADVANCE_REFUND">ADVANCE_REFUND</option>
            </select>
          </div>

          {statement && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                gap: 8,
                padding: 10,
                background: 'var(--bg-subtle)',
                borderRadius: 6,
                marginBottom: 12,
                fontSize: 12,
              }}
            >
              <div>Opening: <strong>{statement.openingBalanceDisplay}</strong></div>
              <div>Debits: <strong>{statement.totalDebitsDisplay}</strong></div>
              <div>Credits: <strong>{statement.totalCreditsDisplay}</strong></div>
              <div>Closing: <strong>{statement.closingBalanceDisplay}</strong></div>
            </div>
          )}

          <DataTable
            columns={ledgerColumns}
            rows={filteredLedger}
            rowKey={(r) => r.id}
            emptyMessage="No ledger transactions found."
          />
        </Card>
      )}

      {/* Receive Payment Modal */}
      <Modal
        open={payOpen}
        title={`Receive Payment — ${detail.name}`}
        onClose={() => setPayOpen(false)}
      >
        <form onSubmit={(e) => void handleReceivePayment(e)} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <select
              className="input"
              value={payType}
              onChange={(e) => setPayType(e.target.value as 'PAYMENT' | 'ADVANCE_DEPOSIT')}
            >
              <option value="PAYMENT">Invoice Payment</option>
              <option value="ADVANCE_DEPOSIT">Advance Deposit</option>
            </select>
            {payType === 'PAYMENT' && (
              <select
                className="input"
                value={allocationMode}
                onChange={(e) =>
                  setAllocationMode(
                    e.target.value as 'AUTO_FIFO' | 'MANUAL' | 'UNALLOCATED_ADVANCE',
                  )
                }
              >
                <option value="AUTO_FIFO">Auto Allocate (Oldest First)</option>
                <option value="MANUAL">Manual Invoice Allocation</option>
              </select>
            )}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <input
              type="text"
              className="input"
              placeholder="Payment Amount (PKR)"
              value={payAmountPkr}
              onChange={(e) => setPayAmountPkr(e.target.value)}
              required
            />
            <input
              type="text"
              className="input"
              placeholder="Cash Tendered (optional)"
              value={cashTenderedPkr}
              onChange={(e) => setCashTenderedPkr(e.target.value)}
            />
          </div>

          {payType === 'PAYMENT' && allocationMode === 'MANUAL' && detail.unpaidInvoices.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 150, overflowY: 'auto' }}>
              {detail.unpaidInvoices.map((inv) => (
                <div key={inv.saleId} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
                  <span>{inv.invoiceNo} (Due: {inv.remainingDueDisplay})</span>
                  <input
                    type="text"
                    className="input"
                    style={{ width: 110 }}
                    placeholder="0"
                    value={manualAllocs[inv.saleId] ?? ''}
                    onChange={(e) =>
                      setManualAllocs((prev) => ({ ...prev, [inv.saleId]: e.target.value }))
                    }
                  />
                </div>
              ))}
            </div>
          )}

          {payType === 'PAYMENT' && (
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
              <input
                type="checkbox"
                checked={allowAdvance}
                onChange={(e) => setAllowAdvance(e.target.checked)}
              />
              Store any excess payment as customer advance
            </label>
          )}

          <input
            type="text"
            className="input"
            placeholder="Reference # (optional)"
            value={payRef}
            onChange={(e) => setPayRef(e.target.value)}
          />
          <input
            type="text"
            className="input"
            placeholder="Notes (optional)"
            value={payNotes}
            onChange={(e) => setPayNotes(e.target.value)}
          />
          {payError && <div className="alert alert-error">{payError}</div>}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn" onClick={() => setPayOpen(false)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={paySubmitting}>
              {paySubmitting ? 'Saving...' : 'Record Payment'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Reverse Payment Modal */}
      <Modal
        open={Boolean(revTarget)}
        title={`Reverse Payment — ${revTarget?.receiptNo ?? ''}`}
        onClose={() => setRevTarget(null)}
      >
        <form onSubmit={(e) => void handleReversePayment(e)} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 12 }}>
            Reversing <strong>{revTarget?.amountDisplay}</strong> restores affected invoice dues and
            posts an immutable reversal debit entry.
          </div>
          <input
            type="text"
            className="input"
            placeholder="Mandatory reversal reason..."
            value={revReason}
            onChange={(e) => setRevReason(e.target.value)}
            required
          />
          {revError && <div className="alert alert-error">{revError}</div>}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn" onClick={() => setRevTarget(null)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={revSubmitting || !revReason.trim()}>
              {revSubmitting ? 'Reversing...' : 'Confirm Reversal'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Apply Advance Modal */}
      <Modal open={applyOpen} title="Apply Payment Advance to Invoice" onClose={() => setApplyOpen(false)}>
        <form onSubmit={(e) => void handleApplyAdvance(e)} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 12 }}>
            Available Payment Advance: <strong>{detail.paymentAdvanceAvailableDisplay}</strong>
          </div>
          <input
            type="text"
            className="input"
            placeholder="Amount to apply (PKR)"
            value={applyAmountPkr}
            onChange={(e) => setApplyAmountPkr(e.target.value)}
            required
          />
          {applyError && <div className="alert alert-error">{applyError}</div>}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn" onClick={() => setApplyOpen(false)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={applySubmitting}>
              {applySubmitting ? 'Applying...' : 'Apply Advance'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Refund Advance Modal */}
      <Modal open={refundOpen} title="Refund Unused Advance / Credit in Cash" onClose={() => setRefundOpen(false)}>
        <form onSubmit={(e) => void handleRefundAdvance(e)} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <input
            type="text"
            className="input"
            placeholder="Refund Amount (PKR)"
            value={refundAmountPkr}
            onChange={(e) => setRefundAmountPkr(e.target.value)}
            required
          />
          <input
            type="text"
            className="input"
            placeholder="Mandatory refund reason..."
            value={refundReason}
            onChange={(e) => setRefundReason(e.target.value)}
            required
          />
          {refundError && <div className="alert alert-error">{refundError}</div>}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn" onClick={() => setRefundOpen(false)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={refundSubmitting || !refundReason.trim()}>
              {refundSubmitting ? 'Refunding...' : 'Confirm Cash Refund'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
