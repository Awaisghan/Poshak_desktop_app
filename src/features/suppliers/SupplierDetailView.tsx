import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Printer, RotateCcw, Wallet } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { DataTable, type ColumnDef } from '../../components/ui/DataTable';
import { Modal } from '../../components/ui/Modal';
import type {
  PurchaseReturnRecord,
  SupplierDetail,
  SupplierLedgerEntryType,
  SupplierLedgerStatement,
  SupplierPaymentMethod,
  SupplierPaymentRecord,
} from '../../types/ipc';
import { formatPaisaToDisplay, parsePkrInputToPaisa } from './pkrFormat';
import { PurchaseReturnModal } from './PurchaseReturnModal';

interface SupplierDetailViewProps {
  supplierId: string;
  onBack: () => void;
}

type DetailTab =
  | 'overview'
  | 'invoices'
  | 'payments'
  | 'advances'
  | 'returns'
  | 'ledger'
  | 'statements';

export function SupplierDetailView({ supplierId, onBack }: SupplierDetailViewProps) {
  const [detail, setDetail] = useState<SupplierDetail | null>(null);
  const [payments, setPayments] = useState<SupplierPaymentRecord[]>([]);
  const [purchaseReturns, setPurchaseReturns] = useState<PurchaseReturnRecord[]>([]);
  const [statement, setStatement] = useState<SupplierLedgerStatement | null>(null);
  const [tab, setTab] = useState<DetailTab>('overview');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  // Ledger filters
  const [ledgerSearch, setLedgerSearch] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [entryTypeFilter, setEntryTypeFilter] = useState<SupplierLedgerEntryType | ''>('');

  // Record Payment Modal
  const [payOpen, setPayOpen] = useState(false);
  const [payType, setPayType] = useState<'INVOICE_PAYMENT' | 'ADVANCE'>('INVOICE_PAYMENT');
  const [payMethod, setPayMethod] = useState<SupplierPaymentMethod>('CASH');
  const [payAmountPkr, setPayAmountPkr] = useState('');
  const [allocationMode, setAllocationMode] = useState<
    'AUTO_FIFO' | 'MANUAL' | 'UNALLOCATED_ADVANCE'
  >('AUTO_FIFO');
  const [manualAllocs, setManualAllocs] = useState<Record<string, string>>({});
  const [payRef, setPayRef] = useState('');
  const [payNotes, setPayNotes] = useState('');
  const [payConfirmStep, setPayConfirmStep] = useState(false);
  const [paySubmitting, setPaySubmitting] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);
  const [payReqId, setPayReqId] = useState(() => crypto.randomUUID());

  // Reverse Payment Modal
  const [revTarget, setRevTarget] = useState<SupplierPaymentRecord | null>(null);
  const [revFull, setRevFull] = useState(true);
  const [revAllocAmounts, setRevAllocAmounts] = useState<Record<string, string>>({});
  const [revUnallocPkr, setRevUnallocPkr] = useState('');
  const [revReason, setRevReason] = useState('');
  const [revSubmitting, setRevSubmitting] = useState(false);
  const [revError, setRevError] = useState<string | null>(null);
  const [revReqId, setRevReqId] = useState(() => crypto.randomUUID());

  // Apply Advance Modal
  const [applyAdvOpen, setApplyAdvOpen] = useState(false);
  const [applySourcePaymentId, setApplySourcePaymentId] = useState('');
  const [applyTargetInvoiceId, setApplyTargetInvoiceId] = useState('');
  const [applyAmountPkr, setApplyAmountPkr] = useState('');
  const [applySubmitting, setApplySubmitting] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [applyReqId, setApplyReqId] = useState(() => crypto.randomUUID());

  // Allocate Return Credit Modal
  const [allocRetOpen, setAllocRetOpen] = useState(false);
  const [allocRetSourceId, setAllocRetSourceId] = useState('');
  const [allocRetTargetInvId, setAllocRetTargetInvId] = useState('');
  const [allocRetAmountPkr, setAllocRetAmountPkr] = useState('');
  const [allocRetSubmitting, setAllocRetSubmitting] = useState(false);
  const [allocRetError, setAllocRetError] = useState<string | null>(null);
  const [allocRetReqId, setAllocRetReqId] = useState(() => crypto.randomUUID());

  // Refund Advance / Return Credit Modal
  const [refundOpen, setRefundOpen] = useState(false);
  const [refundSourceType, setRefundSourceType] = useState<'PAYMENT' | 'RETURN_CREDIT'>('PAYMENT');
  const [refundSourceId, setRefundSourceId] = useState('');
  const [refundAmountPkr, setRefundAmountPkr] = useState('');
  const [refundMethod, setRefundMethod] = useState<SupplierPaymentMethod>('CASH');
  const [refundRef, setRefundRef] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const [refundSubmitting, setRefundSubmitting] = useState(false);
  const [refundError, setRefundError] = useState<string | null>(null);
  const [refundReqId, setRefundReqId] = useState(() => crypto.randomUUID());

  // Purchase Return Modal
  const [returnModalOpen, setReturnModalOpen] = useState(false);
  const [returnInitialInvoiceId, setReturnInitialInvoiceId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    if (!window.poshak?.suppliers) return;
    setLoading(true);
    setError(null);
    try {
      const fromIso = fromDate ? new Date(`${fromDate}T00:00:00`).toISOString() : undefined;
      const toIso = toDate ? new Date(`${toDate}T23:59:59.999`).toISOString() : undefined;

      const [detRes, payRes, retRes, ledRes] = await Promise.all([
        window.poshak.suppliers.get({ id: supplierId }),
        window.poshak.suppliers.listPayments({ supplierId, limit: 50 }),
        window.poshak.purchaseReturns
          ? window.poshak.purchaseReturns.list({ supplierId, limit: 50 })
          : Promise.resolve({ ok: true as const, data: { items: [], nextCursor: null } }),
        window.poshak.suppliers.ledger({
          supplierId,
          fromDate: fromIso,
          toDate: toIso,
          entryType: entryTypeFilter || undefined,
          limit: 200,
        }),
      ]);

      if (!detRes.ok) {
        setError(detRes.error.message);
        return;
      }
      setDetail(detRes.data);
      if (payRes.ok) setPayments(payRes.data.items);
      if (retRes.ok) setPurchaseReturns(retRes.data.items);
      if (ledRes.ok) setStatement(ledRes.data);
    } finally {
      setLoading(false);
    }
  }, [supplierId, fromDate, toDate, entryTypeFilter]);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadAll();
    }, 0);
    return () => clearTimeout(t);
  }, [loadAll]);

  // Payment preview math (BigInt-safe)
  const parsedPayAmountPaisa = parsePkrInputToPaisa(payAmountPkr);
  let previewAllocatedPaisa = 0n;
  let payValidationError: string | null = null;
  if (parsedPayAmountPaisa === null || (payAmountPkr.trim() !== '' && parsedPayAmountPaisa <= 0n)) {
    payValidationError = 'Enter a valid positive PKR amount.';
  } else if (parsedPayAmountPaisa > 0n && detail) {
    const effMode = payType === 'ADVANCE' ? 'UNALLOCATED_ADVANCE' : allocationMode;
    if (effMode === 'AUTO_FIFO') {
      let rem = parsedPayAmountPaisa;
      for (const inv of detail.unpaidInvoices) {
        if (rem <= 0n) break;
        const due = BigInt(inv.remainingDuePaisa);
        const take = due < rem ? due : rem;
        previewAllocatedPaisa += take;
        rem -= take;
      }
    } else if (effMode === 'MANUAL') {
      for (const inv of detail.unpaidInvoices) {
        const raw = (manualAllocs[inv.id] ?? '').trim();
        if (!raw || raw === '0') continue;
        const p = parsePkrInputToPaisa(raw);
        if (p === null || p <= 0n) {
          payValidationError = `Invalid allocation amount for ${inv.invoiceNo}.`;
          continue;
        }
        if (p > BigInt(inv.remainingDuePaisa)) {
          payValidationError = `Allocation for ${inv.invoiceNo} exceeds its remaining due.`;
        }
        previewAllocatedPaisa += p;
      }
      if (previewAllocatedPaisa > parsedPayAmountPaisa) {
        payValidationError = 'Total manual invoice allocations exceed payment amount.';
      }
    }
  }
  const previewUnallocatedPaisa =
    parsedPayAmountPaisa !== null && parsedPayAmountPaisa >= previewAllocatedPaisa
      ? parsedPayAmountPaisa - previewAllocatedPaisa
      : 0n;

  const openPayModal = () => {
    setPayType('INVOICE_PAYMENT');
    setPayMethod('CASH');
    setPayAmountPkr('');
    setAllocationMode('AUTO_FIFO');
    setManualAllocs({});
    setPayRef('');
    setPayNotes('');
    setPayConfirmStep(false);
    setPayError(null);
    setPayReqId(crypto.randomUUID());
    setPayOpen(true);
  };

  const handleRecordPayment = async () => {
    if (!window.poshak?.suppliers || paySubmitting || !parsedPayAmountPaisa || payValidationError) {
      return;
    }
    setPaySubmitting(true);
    setPayError(null);
    try {
      const effMode = payType === 'ADVANCE' ? 'UNALLOCATED_ADVANCE' : allocationMode;
      const allocations =
        effMode === 'MANUAL'
          ? Object.entries(manualAllocs)
              .filter(([, amt]) => amt.trim() !== '' && amt.trim() !== '0')
              .map(([purchaseInvoiceId, amountPkr]) => ({
                purchaseInvoiceId,
                amountPkr: amountPkr.trim(),
              }))
          : undefined;

      const res = await window.poshak.suppliers.recordPayment({
        clientRequestId: payReqId,
        supplierId,
        type: payType,
        method: payMethod,
        amountPkr: payAmountPkr.trim(),
        allocationMode: effMode,
        allocations,
        referenceNo: payRef.trim() || null,
        notes: payNotes.trim() || null,
      });

      if (!res.ok) {
        setPayError(res.error.message);
        setPayConfirmStep(false);
        return;
      }

      setBanner(
        `Recorded supplier payment ${res.data.payment.paymentNo} (${res.data.payment.amountDisplay}).`,
      );
      setPayOpen(false);
      setPayConfirmStep(false);
      setPayReqId(crypto.randomUUID());
      void loadAll();
    } finally {
      setPaySubmitting(false);
    }
  };

  const openReverseModal = (p: SupplierPaymentRecord) => {
    setRevTarget(p);
    setRevFull(true);
    setRevAllocAmounts({});
    setRevUnallocPkr('');
    setRevReason('');
    setRevError(null);
    setRevReqId(crypto.randomUUID());
  };

  const handleReversePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!revTarget || !window.poshak?.suppliers || revSubmitting) return;
    if (!revReason.trim()) {
      setRevError('Reversal reason is required.');
      return;
    }
    setRevSubmitting(true);
    setRevError(null);
    try {
      const allocationReversals = !revFull
        ? Object.entries(revAllocAmounts)
            .filter(([, amt]) => amt.trim() !== '' && amt.trim() !== '0')
            .map(([allocationId, amountPkr]) => ({
              allocationId,
              amountPkr: amountPkr.trim(),
            }))
        : undefined;

      const res = await window.poshak.suppliers.reversePayment({
        clientRequestId: revReqId,
        paymentId: revTarget.id,
        reason: revReason.trim(),
        fullReversal: revFull,
        allocationReversals,
        unallocatedReversePkr: !revFull && revUnallocPkr.trim() ? revUnallocPkr.trim() : undefined,
      });

      if (!res.ok) {
        setRevError(res.error.message);
        return;
      }

      setBanner(
        `Reversed ${res.data.reversal.reversalAmountDisplay} (${res.data.reversal.reversalNo}).`,
      );
      setRevTarget(null);
      void loadAll();
    } finally {
      setRevSubmitting(false);
    }
  };

  const handleApplyAdvance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak?.suppliers || applySubmitting) return;
    setApplySubmitting(true);
    setApplyError(null);
    try {
      const res = await window.poshak.suppliers.applyAdvance({
        clientRequestId: applyReqId,
        supplierId,
        sourcePaymentId: applySourcePaymentId,
        targetPurchaseInvoiceId: applyTargetInvoiceId,
        amountPkr: applyAmountPkr.trim(),
      });
      if (!res.ok) {
        setApplyError(res.error.message);
        return;
      }
      setBanner(
        `Applied ${res.data.application.appliedDisplay} advance to invoice (reclassification — no duplicate ledger posting).`,
      );
      setApplyAdvOpen(false);
      setApplyAmountPkr('');
      setApplyReqId(crypto.randomUUID());
      void loadAll();
    } finally {
      setApplySubmitting(false);
    }
  };

  const handleAllocateReturnCredit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak?.suppliers || allocRetSubmitting) return;
    setAllocRetSubmitting(true);
    setAllocRetError(null);
    try {
      const res = await window.poshak.suppliers.allocateReturnCredit({
        clientRequestId: allocRetReqId,
        supplierId,
        purchaseReturnId: allocRetSourceId,
        targetPurchaseInvoiceId: allocRetTargetInvId,
        amountPkr: allocRetAmountPkr.trim(),
      });
      if (!res.ok) {
        setAllocRetError(res.error.message);
        return;
      }
      setBanner(
        `Allocated ${res.data.allocation.allocatedDisplay} return credit to invoice (reclassification — no duplicate ledger posting).`,
      );
      setAllocRetOpen(false);
      setAllocRetAmountPkr('');
      setAllocRetReqId(crypto.randomUUID());
      void loadAll();
    } finally {
      setAllocRetSubmitting(false);
    }
  };

  const handleRefundAdvance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak?.suppliers || refundSubmitting) return;
    if (!refundReason.trim()) {
      setRefundError('Refund reason is required.');
      return;
    }
    setRefundSubmitting(true);
    setRefundError(null);
    try {
      const res = await window.poshak.suppliers.refundAdvance({
        clientRequestId: refundReqId,
        supplierId,
        sourceType: refundSourceType,
        sourcePaymentId: refundSourceType === 'PAYMENT' ? refundSourceId : null,
        sourceReturnId: refundSourceType === 'RETURN_CREDIT' ? refundSourceId : null,
        amountPkr: refundAmountPkr.trim(),
        method: refundMethod,
        referenceNo: refundRef.trim() || null,
        reason: refundReason.trim(),
      });
      if (!res.ok) {
        setRefundError(res.error.message);
        return;
      }
      setBanner(`Recorded refund ${res.data.refund.refundNo} (${res.data.refund.amountDisplay}).`);
      setRefundOpen(false);
      setRefundAmountPkr('');
      setRefundReason('');
      setRefundRef('');
      setRefundReqId(crypto.randomUUID());
      void loadAll();
    } finally {
      setRefundSubmitting(false);
    }
  };

  const handlePrintReceipt = async (paymentId: string) => {
    if (!window.poshak?.suppliers) return;
    const res = await window.poshak.suppliers.printPaymentReceipt({ paymentId, isReprint: false });
    if (!res.ok) {
      setError(res.error.message);
    } else {
      setBanner(`Sent payment voucher ${res.data.invoiceNo} to printer.`);
    }
  };

  const handlePrintStatement = async () => {
    if (!window.poshak?.suppliers) return;
    const fromIso = fromDate ? new Date(`${fromDate}T00:00:00`).toISOString() : undefined;
    const toIso = toDate ? new Date(`${toDate}T23:59:59.999`).toISOString() : undefined;
    const res = await window.poshak.suppliers.printStatement({
      supplierId,
      fromDate: fromIso,
      toDate: toIso,
    });
    if (!res.ok) {
      setError(res.error.message);
    } else {
      setBanner('Supplier statement sent to printer.');
    }
  };

  if (loading && !detail) {
    return (
      <Card title="Supplier Account">
        <div style={{ padding: 20, color: 'var(--text-muted)' }}>Loading supplier ledger...</div>
      </Card>
    );
  }

  if (!detail) {
    return (
      <Card title="Supplier Account">
        {error && <div className="alert alert-error">{error}</div>}
        <button type="button" className="btn" onClick={onBack}>
          <ArrowLeft size={14} /> Back to Suppliers
        </button>
      </Card>
    );
  }

  const confirmedInvoicesForReturn = detail.recentInvoices
    .filter((i) => i.status === 'CONFIRMED')
    .map((i) => ({
      id: i.id,
      invoiceNo: i.invoiceNo,
      grandTotalPaisa: i.grandTotalPaisa,
      remainingDuePaisa: i.remainingDuePaisa,
    }));

  const filteredLedgerRows = (statement?.items ?? []).filter((row) => {
    if (!ledgerSearch.trim()) return true;
    const q = ledgerSearch.trim().toLowerCase();
    return (
      row.description.toLowerCase().includes(q) ||
      row.referenceId.toLowerCase().includes(q) ||
      row.entryType.toLowerCase().includes(q)
    );
  });

  const paymentColumns: ColumnDef<SupplierPaymentRecord>[] = [
    {
      key: 'paymentNo',
      header: 'Payment #',
      render: (r) => (
        <div>
          <strong style={{ fontFamily: 'monospace' }}>{r.paymentNo}</strong>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {new Date(r.paidAt).toLocaleString()}
          </div>
        </div>
      ),
    },
    {
      key: 'type',
      header: 'Type / Method',
      render: (r) => (
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          <Badge variant={r.type === 'ADVANCE' ? 'accent' : 'neutral'}>{r.type}</Badge>
          <Badge variant="neutral">{r.method}</Badge>
        </div>
      ),
    },
    {
      key: 'amount',
      header: 'Amount',
      render: (r) => (
        <div>
          <strong>{r.amountDisplay}</strong>
          {BigInt(r.unallocatedPaisa) > 0n && (
            <div style={{ fontSize: 11, color: 'var(--accent)' }}>
              Advance: {r.unallocatedDisplay}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'allocations',
      header: 'Allocations & Reversals',
      render: (r) => (
        <div style={{ fontSize: 12 }}>
          {r.allocations.length > 0
            ? r.allocations.map((a) => `${a.invoiceNo}: ${a.allocatedDisplay}`).join(', ')
            : 'Unallocated Advance'}
          {r.reversals.length > 0 && (
            <div style={{ fontSize: 11, color: 'var(--danger)' }}>
              Reversed: {r.reversals.map((rev) => `${rev.reversalNo} (${rev.reversalAmountDisplay})`).join(', ')}
            </div>
          )}
        </div>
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
            onClick={() => void handlePrintReceipt(r.id)}
          >
            <Printer size={12} /> Print
          </button>
          <button
            type="button"
            className="btn"
            style={{ padding: '3px 8px', fontSize: 12 }}
            onClick={() => openReverseModal(r)}
          >
            <RotateCcw size={12} /> Reverse
          </button>
        </div>
      ),
    },
  ];

  const ledgerColumns: ColumnDef<SupplierLedgerStatement['items'][number]>[] = [
    {
      key: 'date',
      header: 'Date',
      render: (r) => <span style={{ fontSize: 12 }}>{new Date(r.occurredAt).toLocaleString()}</span>,
    },
    {
      key: 'type',
      header: 'Type',
      render: (r) => <Badge variant="neutral">{r.entryType}</Badge>,
    },
    {
      key: 'desc',
      header: 'Description / Reference',
      render: (r) => (
        <div>
          <div>{r.description}</div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'monospace' }}>
            {r.referenceType}: {r.referenceId}
          </div>
        </div>
      ),
    },
    {
      key: 'debit',
      header: 'Debit (-Payable)',
      render: (r) =>
        BigInt(r.debitPaisa) > 0n ? (
          <span style={{ color: 'var(--success)', fontWeight: 600 }}>{r.debitDisplay}</span>
        ) : (
          '—'
        ),
    },
    {
      key: 'credit',
      header: 'Credit (+Payable)',
      render: (r) =>
        BigInt(r.creditPaisa) > 0n ? (
          <span style={{ color: 'var(--danger)', fontWeight: 600 }}>{r.creditDisplay}</span>
        ) : (
          '—'
        ),
    },
    {
      key: 'running',
      header: 'Running Payable',
      render: (r) => <strong>{r.runningPayableDisplay}</strong>,
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button type="button" className="btn" onClick={onBack}>
            <ArrowLeft size={14} /> Back
          </button>
          <div>
            <div style={{ fontWeight: 700, fontSize: 18 }}>
              {detail.name}{' '}
              {detail.supplierCode && (
                <code style={{ fontSize: 13, fontWeight: 500 }}>{detail.supplierCode}</code>
              )}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {detail.phone || 'No phone'} {detail.address ? `· ${detail.address}` : ''}
            </div>
          </div>
          <Badge variant={detail.isActive ? 'success' : 'warning'}>
            {detail.isActive ? 'Active' : 'Archived'}
          </Badge>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!detail.isActive}
            onClick={openPayModal}
          >
            <Wallet size={14} /> Record Payment
          </button>
          <button
            type="button"
            className="btn"
            disabled={!detail.isActive || confirmedInvoicesForReturn.length === 0}
            onClick={() => {
              setReturnInitialInvoiceId(null);
              setReturnModalOpen(true);
            }}
          >
            <RotateCcw size={14} /> Return to Supplier
          </button>
          <button type="button" className="btn" onClick={() => void handlePrintStatement()}>
            <Printer size={14} /> Print Statement
          </button>
        </div>
      </div>

      {!detail.isActive && (
        <div className="alert alert-warning" style={{ fontSize: 12 }}>
          This supplier is archived. Historical invoices, payments, returns, and ledger records remain readable, but new payments, advance applications, and returns are disabled until restored.
        </div>
      )}
      {error && <div className="alert alert-error">{error}</div>}
      {banner && <div className="alert alert-success">{banner}</div>}

      {/* Financial Summary KPI Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 10 }}>
        <Card title="Outstanding Invoices">
          <div style={{ fontSize: 20, fontWeight: 700 }}>{detail.totalInvoiceDueDisplay}</div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {detail.unpaidInvoices.length} unpaid confirmed invoice(s)
          </div>
        </Card>
        <Card title="Available Advance">
          <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--accent)' }}>
            {detail.availableAdvanceDisplay}
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {detail.availableAdvances.length} active advance source(s)
          </div>
        </Card>
        <Card title="Available Return Credit">
          <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--success)' }}>
            {detail.availableReturnCreditDisplay}
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {detail.availableReturnCredits.length} return credit(s)
          </div>
        </Card>
        <Card title="Net Payable Balance">
          <div
            style={{
              fontSize: 20,
              fontWeight: 700,
              color: BigInt(detail.netPayablePaisa) > 0n ? 'var(--danger)' : 'var(--success)',
            }}
          >
            {detail.netPayableDisplay}
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            Due − Advance − Return Credit
          </div>
        </Card>
      </div>

      {/* 7 Organized Tabs */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', borderBottom: '1px solid var(--border)', paddingBottom: 8 }}>
        {(
          [
            ['overview', 'Overview'],
            ['invoices', `Purchase Invoices (${detail.recentInvoices.length})`],
            ['payments', `Payments (${payments.length})`],
            ['advances', `Advances (${detail.availableAdvances.length})`],
            ['returns', `Purchase Returns (${purchaseReturns.length})`],
            ['ledger', 'Supplier Ledger'],
            ['statements', 'Statements'],
          ] as Array<[DetailTab, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={tab === key ? 'btn btn-primary' : 'btn'}
            style={{ padding: '5px 10px', fontSize: 12 }}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Tab 1: Overview */}
      {tab === 'overview' && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <Card title="Supplier Profile">
            <div style={{ fontSize: 13, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div><strong>Code:</strong> <code>{detail.supplierCode || '—'}</code></div>
              <div><strong>Phone:</strong> {detail.phone || '—'}</div>
              <div><strong>Email:</strong> {detail.email || '—'}</div>
              <div><strong>Address:</strong> {detail.address || '—'}</div>
              <div><strong>Notes:</strong> {detail.notes || '—'}</div>
            </div>
          </Card>
          <Card title="Quick Financial Actions">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <button
                type="button"
                className="btn"
                disabled={!detail.isActive || detail.availableAdvances.length === 0 || detail.unpaidInvoices.length === 0}
                onClick={() => {
                  setApplySourcePaymentId(detail.availableAdvances[0]?.paymentId ?? '');
                  setApplyTargetInvoiceId(detail.unpaidInvoices[0]?.id ?? '');
                  setApplyAmountPkr('');
                  setApplyError(null);
                  setApplyReqId(crypto.randomUUID());
                  setApplyAdvOpen(true);
                }}
              >
                Apply Available Advance to Unpaid Invoice
              </button>
              <button
                type="button"
                className="btn"
                disabled={!detail.isActive || detail.availableReturnCredits.length === 0 || detail.unpaidInvoices.length === 0}
                onClick={() => {
                  setAllocRetSourceId(detail.availableReturnCredits[0]?.purchaseReturnId ?? '');
                  setAllocRetTargetInvId(detail.unpaidInvoices[0]?.id ?? '');
                  setAllocRetAmountPkr('');
                  setAllocRetError(null);
                  setAllocRetReqId(crypto.randomUUID());
                  setAllocRetOpen(true);
                }}
              >
                Allocate Return Credit to Unpaid Invoice
              </button>
              <button
                type="button"
                className="btn"
                disabled={detail.availableAdvances.length === 0 && detail.availableReturnCredits.length === 0}
                onClick={() => {
                  const hasAdv = detail.availableAdvances.length > 0;
                  setRefundSourceType(hasAdv ? 'PAYMENT' : 'RETURN_CREDIT');
                  setRefundSourceId(
                    hasAdv
                      ? detail.availableAdvances[0].paymentId
                      : (detail.availableReturnCredits[0]?.purchaseReturnId ?? ''),
                  );
                  setRefundAmountPkr('');
                  setRefundReason('');
                  setRefundError(null);
                  setRefundReqId(crypto.randomUUID());
                  setRefundOpen(true);
                }}
              >
                Record Cash/Bank Refund of Unused Advance or Return Credit
              </button>
            </div>
          </Card>
        </div>
      )}

      {/* Tab 2: Purchase Invoices */}
      {tab === 'invoices' && (
        <Card title="Supplier Purchase Invoices">
          {detail.recentInvoices.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>No purchase invoices recorded yet.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {detail.recentInvoices.map((inv) => {
                const unpaid = detail.unpaidInvoices.find((u) => u.id === inv.id);
                return (
                  <div
                    key={inv.id}
                    style={{
                      border: '1px solid var(--border)',
                      borderRadius: 6,
                      padding: '8px 12px',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      fontSize: 12,
                    }}
                  >
                    <div>
                      <strong>{inv.invoiceNo ?? 'DRAFT'}</strong>
                      {inv.supplierInvoiceNo ? ` · Bill #${inv.supplierInvoiceNo}` : ''} ·{' '}
                      {new Date(inv.invoiceDate).toLocaleDateString()}
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        Total: {formatPaisaToDisplay(BigInt(inv.grandTotalPaisa))} · Remaining Due:{' '}
                        <strong>
                          {unpaid ? unpaid.remainingDueDisplay : 'Rs. 0'}
                        </strong>
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <Badge
                        variant={
                          inv.status === 'CONFIRMED'
                            ? 'success'
                            : inv.status === 'VOIDED'
                              ? 'danger'
                              : 'neutral'
                        }
                      >
                        {inv.status}
                      </Badge>
                      {inv.status === 'CONFIRMED' && detail.isActive && (
                        <button
                          type="button"
                          className="btn"
                          style={{ padding: '3px 8px', fontSize: 12 }}
                          onClick={() => {
                            setReturnInitialInvoiceId(inv.id);
                            setReturnModalOpen(true);
                          }}
                        >
                          <RotateCcw size={12} /> Return Stock
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}

      {/* Tab 3: Payments */}
      {tab === 'payments' && (
        <Card
          title="Supplier Payment History"
          actions={
            <button
              type="button"
              className="btn btn-primary"
              disabled={!detail.isActive}
              onClick={openPayModal}
            >
              <Wallet size={14} /> Record Payment
            </button>
          }
        >
          <DataTable
            columns={paymentColumns}
            rows={payments}
            rowKey={(r) => r.id}
            emptyMessage="No supplier payments recorded yet."
          />
        </Card>
      )}

      {/* Tab 4: Advances */}
      {tab === 'advances' && (
        <Card
          title="Available Supplier Advances"
          subtitle="Applying or reversing an advance is a pure reclassification and posts zero additional ledger entries."
        >
          {detail.availableAdvances.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              No unallocated supplier advances available.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {detail.availableAdvances.map((adv) => (
                <div
                  key={adv.paymentId}
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                    padding: '8px 12px',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    fontSize: 12,
                  }}
                >
                  <div>
                    <strong style={{ fontFamily: 'monospace' }}>{adv.paymentNo}</strong> ·{' '}
                    <Badge variant="neutral">{adv.method}</Badge> ·{' '}
                    {new Date(adv.paidAt).toLocaleDateString()}
                    <div style={{ fontSize: 12, color: 'var(--accent)', fontWeight: 600 }}>
                      Available: {adv.availableAdvanceDisplay}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="btn"
                      style={{ padding: '3px 8px', fontSize: 12 }}
                      disabled={!detail.isActive || detail.unpaidInvoices.length === 0}
                      onClick={() => {
                        setApplySourcePaymentId(adv.paymentId);
                        setApplyTargetInvoiceId(detail.unpaidInvoices[0]?.id ?? '');
                        setApplyAmountPkr('');
                        setApplyError(null);
                        setApplyReqId(crypto.randomUUID());
                        setApplyAdvOpen(true);
                      }}
                    >
                      Apply to Invoice
                    </button>
                    <button
                      type="button"
                      className="btn"
                      style={{ padding: '3px 8px', fontSize: 12 }}
                      onClick={() => {
                        setRefundSourceType('PAYMENT');
                        setRefundSourceId(adv.paymentId);
                        setRefundAmountPkr('');
                        setRefundReason('');
                        setRefundError(null);
                        setRefundReqId(crypto.randomUUID());
                        setRefundOpen(true);
                      }}
                    >
                      Refund Unused
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* Tab 5: Purchase Returns & Supplier Credits */}
      {tab === 'returns' && (
        <Card
          title="Purchase Returns & Supplier Return Credits"
          actions={
            <button
              type="button"
              className="btn btn-primary"
              disabled={!detail.isActive || confirmedInvoicesForReturn.length === 0}
              onClick={() => {
                setReturnInitialInvoiceId(null);
                setReturnModalOpen(true);
              }}
            >
              <RotateCcw size={14} /> New Purchase Return
            </button>
          }
        >
          {purchaseReturns.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              No purchase returns recorded for this supplier yet.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {purchaseReturns.map((pr) => (
                <div
                  key={pr.id}
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                    padding: '10px 12px',
                    fontSize: 12,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div>
                      <strong style={{ fontFamily: 'monospace' }}>{pr.returnNo}</strong> · Orig:{' '}
                      <code>{pr.originalInvoiceNo}</code> · {new Date(pr.returnedAt).toLocaleString()}
                    </div>
                    <Badge variant="success">{pr.status}</Badge>
                  </div>
                  <div style={{ color: 'var(--text-muted)' }}>
                    Reason: {pr.reason} · Items:{' '}
                    {pr.items.map((it) => `${it.sku ?? it.variantId} × ${it.quantity}`).join(', ')}
                  </div>
                  <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                    <span>Total: <strong>{pr.totalReturnValueDisplay}</strong></span>
                    <span>Supplier Credit: <strong>{pr.supplierCreditDisplay}</strong></span>
                    <span>Cash Refund: <strong>{pr.cashRefundDisplay}</strong></span>
                    <span style={{ color: 'var(--success)' }}>
                      Available Credit: <strong>{pr.availableCreditDisplay}</strong>
                    </span>
                  </div>
                  {BigInt(pr.availableCreditPaisa) > 0n && (
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: '3px 8px', fontSize: 12 }}
                        disabled={!detail.isActive || detail.unpaidInvoices.length === 0}
                        onClick={() => {
                          setAllocRetSourceId(pr.id);
                          setAllocRetTargetInvId(detail.unpaidInvoices[0]?.id ?? '');
                          setAllocRetAmountPkr('');
                          setAllocRetError(null);
                          setAllocRetReqId(crypto.randomUUID());
                          setAllocRetOpen(true);
                        }}
                      >
                        Allocate Credit to Invoice
                      </button>
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: '3px 8px', fontSize: 12 }}
                        onClick={() => {
                          setRefundSourceType('RETURN_CREDIT');
                          setRefundSourceId(pr.id);
                          setRefundAmountPkr('');
                          setRefundReason('');
                          setRefundError(null);
                          setRefundReqId(crypto.randomUUID());
                          setRefundOpen(true);
                        }}
                      >
                        Refund Unused Credit
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* Tab 6: Supplier Ledger */}
      {tab === 'ledger' && (
        <Card
          title="Supplier Ledger"
          subtitle="Accounting direction: Credit (+) increases payable (invoices, reversals, refunds); Debit (−) decreases payable (payments, return credits)."
        >
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
            <input
              className="input"
              style={{ flex: 1, minWidth: 180 }}
              placeholder="Filter description or reference..."
              value={ledgerSearch}
              onChange={(e) => setLedgerSearch(e.target.value)}
            />
            <input
              className="input"
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
            />
            <input
              className="input"
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
            />
            <select
              className="input"
              value={entryTypeFilter}
              onChange={(e) => setEntryTypeFilter(e.target.value as SupplierLedgerEntryType | '')}
            >
              <option value="">All Entry Types</option>
              <option value="PURCHASE_INVOICE">PURCHASE_INVOICE</option>
              <option value="PURCHASE_VOID">PURCHASE_VOID</option>
              <option value="SUPPLIER_PAYMENT">SUPPLIER_PAYMENT</option>
              <option value="PAYMENT_REVERSAL">PAYMENT_REVERSAL</option>
              <option value="PURCHASE_RETURN_CREDIT">PURCHASE_RETURN_CREDIT</option>
              <option value="ADVANCE_REFUND">ADVANCE_REFUND</option>
            </select>
          </div>

          {statement && (
            <div style={{ display: 'flex', gap: 16, fontSize: 12, marginBottom: 10 }}>
              <span>Opening Balance: <strong>{statement.openingBalanceDisplay}</strong></span>
              <span>Closing Balance: <strong>{statement.closingBalanceDisplay}</strong></span>
            </div>
          )}

          <DataTable
            columns={ledgerColumns}
            rows={filteredLedgerRows}
            rowKey={(r) => r.id}
            emptyMessage="No supplier ledger entries in selected range."
          />
        </Card>
      )}

      {/* Tab 7: Statements */}
      {tab === 'statements' && (
        <Card
          title="Supplier Account Statement"
          actions={
            <button type="button" className="btn btn-primary" onClick={() => void handlePrintStatement()}>
              <Printer size={14} /> Print Statement
            </button>
          }
        >
          <div style={{ display: 'flex', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
            <div>
              <label className="label">From Date</label>
              <input
                className="input"
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
              />
            </div>
            <div>
              <label className="label">To Date</label>
              <input
                className="input"
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
              />
            </div>
          </div>
          {statement && (
            <div style={{ fontSize: 13, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div><strong>Supplier:</strong> {statement.supplier.name} ({statement.supplier.supplierCode})</div>
              <div><strong>Opening Balance:</strong> {statement.openingBalanceDisplay}</div>
              <div><strong>Closing Payable Balance:</strong> {statement.closingBalanceDisplay}</div>
              <div><strong>Available Advance:</strong> {statement.currentSummary.availableAdvanceDisplay}</div>
              <div><strong>Available Return Credit:</strong> {statement.currentSummary.availableReturnCreditDisplay}</div>
              <div><strong>Transactions in Period:</strong> {statement.items.length}</div>
            </div>
          )}
        </Card>
      )}

      {/* Modal: Record Supplier Payment */}
      <Modal open={payOpen} title="Record Supplier Payment" onClose={() => setPayOpen(false)}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {payError && <div className="alert alert-error">{payError}</div>}

          {!payConfirmStep ? (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div>
                  <label className="label">Payment Type</label>
                  <select
                    className="input"
                    value={payType}
                    onChange={(e) => setPayType(e.target.value as 'INVOICE_PAYMENT' | 'ADVANCE')}
                  >
                    <option value="INVOICE_PAYMENT">Invoice Payment</option>
                    <option value="ADVANCE">Unallocated Advance Deposit</option>
                  </select>
                </div>
                <div>
                  <label className="label">Payment Method</label>
                  <select
                    className="input"
                    value={payMethod}
                    onChange={(e) => setPayMethod(e.target.value as SupplierPaymentMethod)}
                  >
                    <option value="CASH">Cash</option>
                    <option value="BANK_TRANSFER">Bank Transfer</option>
                    <option value="CHEQUE">Cheque</option>
                  </select>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div>
                  <label className="label">Payment Amount (PKR) *</label>
                  <input
                    className="input"
                    placeholder="e.g. 25000"
                    value={payAmountPkr}
                    onChange={(e) => setPayAmountPkr(e.target.value)}
                  />
                </div>
                {payType === 'INVOICE_PAYMENT' && (
                  <div>
                    <label className="label">Allocation Mode</label>
                    <select
                      className="input"
                      value={allocationMode}
                      onChange={(e) =>
                        setAllocationMode(
                          e.target.value as 'AUTO_FIFO' | 'MANUAL' | 'UNALLOCATED_ADVANCE',
                        )
                      }
                    >
                      <option value="AUTO_FIFO">Auto FIFO (Oldest Unpaid First)</option>
                      <option value="MANUAL">Manual Invoice Selection</option>
                      <option value="UNALLOCATED_ADVANCE">Keep as Unallocated Advance</option>
                    </select>
                  </div>
                )}
              </div>

              {payType === 'INVOICE_PAYMENT' && allocationMode === 'MANUAL' && (
                <div style={{ border: '1px solid var(--border)', borderRadius: 6, padding: 8, maxHeight: 160, overflowY: 'auto' }}>
                  <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>
                    SELECT INVOICE ALLOCATIONS
                  </div>
                  {detail.unpaidInvoices.length === 0 ? (
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>No unpaid invoices.</div>
                  ) : (
                    detail.unpaidInvoices.map((inv) => (
                      <div
                        key={inv.id}
                        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6, fontSize: 12 }}
                      >
                        <span>
                          <strong>{inv.invoiceNo}</strong> (Due: {inv.remainingDueDisplay})
                        </span>
                        <input
                          className="input"
                          style={{ width: 120 }}
                          placeholder="PKR"
                          value={manualAllocs[inv.id] ?? ''}
                          onChange={(e) =>
                            setManualAllocs((prev) => ({ ...prev, [inv.id]: e.target.value }))
                          }
                        />
                      </div>
                    ))
                  )}
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div>
                  <label className="label">Reference # (optional)</label>
                  <input
                    className="input"
                    placeholder="Bank ref / cheque #"
                    value={payRef}
                    onChange={(e) => setPayRef(e.target.value)}
                  />
                </div>
                <div>
                  <label className="label">Notes (optional)</label>
                  <input
                    className="input"
                    placeholder="Payment notes"
                    value={payNotes}
                    onChange={(e) => setPayNotes(e.target.value)}
                  />
                </div>
              </div>

              {payValidationError && <div className="alert alert-error">{payValidationError}</div>}

              <div style={{ background: 'var(--bg-subtle)', border: '1px solid var(--border)', borderRadius: 6, padding: 10, fontSize: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>Allocated to Invoices:</span>
                  <strong>{formatPaisaToDisplay(previewAllocatedPaisa)}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>Stored as Supplier Advance:</span>
                  <strong>{formatPaisaToDisplay(previewUnallocatedPaisa)}</strong>
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn" onClick={() => setPayOpen(false)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!parsedPayAmountPaisa || parsedPayAmountPaisa <= 0n || Boolean(payValidationError)}
                  onClick={() => setPayConfirmStep(true)}
                >
                  Preview &amp; Confirm
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="alert alert-warning" style={{ fontSize: 12 }}>
                Confirm recording immutable supplier payment for <strong>{detail.name}</strong>.
              </div>
              <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div><strong>Amount:</strong> {formatPaisaToDisplay(parsedPayAmountPaisa ?? 0n)}</div>
                <div><strong>Method:</strong> {payMethod}</div>
                <div><strong>Allocated to Invoices:</strong> {formatPaisaToDisplay(previewAllocatedPaisa)}</div>
                <div><strong>Unallocated Advance:</strong> {formatPaisaToDisplay(previewUnallocatedPaisa)}</div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn" disabled={paySubmitting} onClick={() => setPayConfirmStep(false)}>
                  Back
                </button>
                <button type="button" className="btn btn-primary" disabled={paySubmitting} onClick={() => void handleRecordPayment()}>
                  {paySubmitting ? 'Saving...' : 'Confirm Payment'}
                </button>
              </div>
            </>
          )}
        </div>
      </Modal>

      {/* Modal: Reverse Supplier Payment */}
      <Modal
        open={Boolean(revTarget)}
        title={`Reverse Payment — ${revTarget?.paymentNo ?? ''}`}
        onClose={() => setRevTarget(null)}
      >
        {revTarget && (
          <form onSubmit={(e) => void handleReversePayment(e)} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {revError && <div className="alert alert-error">{revError}</div>}
            <div style={{ fontSize: 12 }}>
              Original Payment: <strong>{revTarget.amountDisplay}</strong> ({revTarget.method}) · Unallocated: {revTarget.unallocatedDisplay}
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
              <input type="checkbox" checked={revFull} onChange={(e) => setRevFull(e.target.checked)} />
              Full reversal of remaining reversible allocations &amp; unallocated advance
            </label>
            {!revFull && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, border: '1px solid var(--border)', borderRadius: 6, padding: 8 }}>
                {revTarget.allocations.map((a) => (
                  <div key={a.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
                    <span>{a.invoiceNo} (Rem: {a.remainingAllocatedDisplay})</span>
                    <input
                      className="input"
                      style={{ width: 110 }}
                      placeholder="PKR"
                      value={revAllocAmounts[a.id] ?? ''}
                      onChange={(e) =>
                        setRevAllocAmounts((prev) => ({ ...prev, [a.id]: e.target.value }))
                      }
                    />
                  </div>
                ))}
                {BigInt(revTarget.unallocatedPaisa) > 0n && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
                    <span>Unallocated Advance Reversal</span>
                    <input
                      className="input"
                      style={{ width: 110 }}
                      placeholder="PKR"
                      value={revUnallocPkr}
                      onChange={(e) => setRevUnallocPkr(e.target.value)}
                    />
                  </div>
                )}
              </div>
            )}
            <div>
              <label className="label">Reversal Reason *</label>
              <input
                className="input"
                placeholder="e.g. Cheque bounced / duplicate entry"
                value={revReason}
                onChange={(e) => setRevReason(e.target.value)}
                required
              />
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={() => setRevTarget(null)}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={revSubmitting}>
                {revSubmitting ? 'Reversing...' : 'Confirm Reversal'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Modal: Apply Advance */}
      <Modal open={applyAdvOpen} title="Apply Supplier Advance to Invoice" onClose={() => setApplyAdvOpen(false)}>
        <form onSubmit={(e) => void handleApplyAdvance(e)} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {applyError && <div className="alert alert-error">{applyError}</div>}
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            Reclassifies existing advance into invoice settlement (posts zero duplicate ledger entries).
          </div>
          <div>
            <label className="label">Source Advance Payment *</label>
            <select
              className="input"
              value={applySourcePaymentId}
              onChange={(e) => setApplySourcePaymentId(e.target.value)}
            >
              {detail.availableAdvances.map((a) => (
                <option key={a.paymentId} value={a.paymentId}>
                  {a.paymentNo} — Available {a.availableAdvanceDisplay}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Target Confirmed Invoice *</label>
            <select
              className="input"
              value={applyTargetInvoiceId}
              onChange={(e) => setApplyTargetInvoiceId(e.target.value)}
            >
              {detail.unpaidInvoices.map((inv) => (
                <option key={inv.id} value={inv.id}>
                  {inv.invoiceNo} — Due {inv.remainingDueDisplay}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Amount to Apply (PKR) *</label>
            <input
              className="input"
              placeholder="e.g. 5000"
              value={applyAmountPkr}
              onChange={(e) => setApplyAmountPkr(e.target.value)}
              required
            />
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn" onClick={() => setApplyAdvOpen(false)}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={applySubmitting}>
              {applySubmitting ? 'Applying...' : 'Confirm Advance Application'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Allocate Return Credit */}
      <Modal open={allocRetOpen} title="Allocate Return Credit to Invoice" onClose={() => setAllocRetOpen(false)}>
        <form onSubmit={(e) => void handleAllocateReturnCredit(e)} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {allocRetError && <div className="alert alert-error">{allocRetError}</div>}
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            Allocates existing return credit to a confirmed invoice (posts zero duplicate ledger entries).
          </div>
          <div>
            <label className="label">Source Purchase Return *</label>
            <select
              className="input"
              value={allocRetSourceId}
              onChange={(e) => setAllocRetSourceId(e.target.value)}
            >
              {detail.availableReturnCredits.map((rc) => (
                <option key={rc.purchaseReturnId} value={rc.purchaseReturnId}>
                  {rc.returnNo} — Available {rc.availableCreditDisplay}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Target Confirmed Invoice *</label>
            <select
              className="input"
              value={allocRetTargetInvId}
              onChange={(e) => setAllocRetTargetInvId(e.target.value)}
            >
              {detail.unpaidInvoices.map((inv) => (
                <option key={inv.id} value={inv.id}>
                  {inv.invoiceNo} — Due {inv.remainingDueDisplay}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Amount to Allocate (PKR) *</label>
            <input
              className="input"
              placeholder="e.g. 4000"
              value={allocRetAmountPkr}
              onChange={(e) => setAllocRetAmountPkr(e.target.value)}
              required
            />
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn" onClick={() => setAllocRetOpen(false)}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={allocRetSubmitting}>
              {allocRetSubmitting ? 'Allocating...' : 'Confirm Allocation'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Refund Advance or Return Credit */}
      <Modal open={refundOpen} title="Refund Unused Advance / Return Credit" onClose={() => setRefundOpen(false)}>
        <form onSubmit={(e) => void handleRefundAdvance(e)} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {refundError && <div className="alert alert-error">{refundError}</div>}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <div>
              <label className="label">Source Type</label>
              <select
                className="input"
                value={refundSourceType}
                onChange={(e) => {
                  const next = e.target.value as 'PAYMENT' | 'RETURN_CREDIT';
                  setRefundSourceType(next);
                  setRefundSourceId(
                    next === 'PAYMENT'
                      ? (detail.availableAdvances[0]?.paymentId ?? '')
                      : (detail.availableReturnCredits[0]?.purchaseReturnId ?? ''),
                  );
                }}
              >
                <option value="PAYMENT">Payment Advance</option>
                <option value="RETURN_CREDIT">Purchase Return Credit</option>
              </select>
            </div>
            <div>
              <label className="label">Refund Method</label>
              <select
                className="input"
                value={refundMethod}
                onChange={(e) => setRefundMethod(e.target.value as SupplierPaymentMethod)}
              >
                <option value="CASH">Cash</option>
                <option value="BANK_TRANSFER">Bank Transfer</option>
                <option value="CHEQUE">Cheque</option>
              </select>
            </div>
          </div>
          <div>
            <label className="label">Source *</label>
            <select
              className="input"
              value={refundSourceId}
              onChange={(e) => setRefundSourceId(e.target.value)}
            >
              {refundSourceType === 'PAYMENT'
                ? detail.availableAdvances.map((a) => (
                    <option key={a.paymentId} value={a.paymentId}>
                      {a.paymentNo} — Available {a.availableAdvanceDisplay}
                    </option>
                  ))
                : detail.availableReturnCredits.map((rc) => (
                    <option key={rc.purchaseReturnId} value={rc.purchaseReturnId}>
                      {rc.returnNo} — Available {rc.availableCreditDisplay}
                    </option>
                  ))}
            </select>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <div>
              <label className="label">Refund Amount (PKR) *</label>
              <input
                className="input"
                placeholder="e.g. 5000"
                value={refundAmountPkr}
                onChange={(e) => setRefundAmountPkr(e.target.value)}
                required
              />
            </div>
            <div>
              <label className="label">Reference #</label>
              <input
                className="input"
                placeholder="Optional ref"
                value={refundRef}
                onChange={(e) => setRefundRef(e.target.value)}
              />
            </div>
          </div>
          <div>
            <label className="label">Refund Reason *</label>
            <input
              className="input"
              placeholder="e.g. Supplier returned unused advance in cash"
              value={refundReason}
              onChange={(e) => setRefundReason(e.target.value)}
              required
            />
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn" onClick={() => setRefundOpen(false)}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={refundSubmitting}>
              {refundSubmitting ? 'Recording...' : 'Confirm Refund'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Purchase Return */}
      <PurchaseReturnModal
        open={returnModalOpen}
        initialPurchaseInvoiceId={returnInitialInvoiceId}
        invoiceOptions={confirmedInvoicesForReturn}
        onClose={() => setReturnModalOpen(false)}
        onCreated={(created) => {
          setBanner(
            `Created purchase return ${created.returnNo} (${created.totalReturnValueDisplay}).`,
          );
          void loadAll();
        }}
      />
    </div>
  );
}
