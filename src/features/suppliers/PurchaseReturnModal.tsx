import { useCallback, useEffect, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Modal } from '../../components/ui/Modal';
import type {
  PurchaseReturnContext,
  PurchaseReturnRecord,
  SupplierPaymentMethod,
} from '../../types/ipc';
import { formatPaisaToDisplay, parsePkrInputToPaisa } from './pkrFormat';

export interface EligibleInvoiceOption {
  id: string;
  invoiceNo: string | null;
  grandTotalPaisa: string;
  remainingDuePaisa?: string;
}

interface PurchaseReturnModalProps {
  open: boolean;
  initialPurchaseInvoiceId?: string | null;
  invoiceOptions?: EligibleInvoiceOption[];
  onClose: () => void;
  onCreated: (created: PurchaseReturnRecord) => void;
}

type SettlementMode = 'SUPPLIER_CREDIT' | 'CASH_REFUND' | 'MIXED';

export function PurchaseReturnModal({
  open,
  initialPurchaseInvoiceId = null,
  invoiceOptions = [],
  onClose,
  onCreated,
}: PurchaseReturnModalProps) {
  const [selectedInvoiceId, setSelectedInvoiceId] = useState<string>(
    initialPurchaseInvoiceId ?? '',
  );
  const [context, setContext] = useState<PurchaseReturnContext | null>(null);
  const [loadingCtx, setLoadingCtx] = useState(false);
  const [ctxError, setCtxError] = useState<string | null>(null);

  // Per-item return qty and selected batchId
  const [qtyByItem, setQtyByItem] = useState<Record<string, string>>({});
  const [batchByItem, setBatchByItem] = useState<Record<string, string>>({});

  // Settlement
  const [settlementMode, setSettlementMode] = useState<SettlementMode>('SUPPLIER_CREDIT');
  const [cashRefundPkr, setCashRefundPkr] = useState('');
  const [cashRefundMethod, setCashRefundMethod] = useState<SupplierPaymentMethod>('CASH');
  const [cashRefundRef, setCashRefundRef] = useState('');
  const [autoAllocateOriginal, setAutoAllocateOriginal] = useState(true);
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');

  // Two-step preview & submission safety
  const [confirmStep, setConfirmStep] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [clientRequestId, setClientRequestId] = useState(() => crypto.randomUUID());

  const loadContext = useCallback(async (invoiceId: string) => {
    if (!window.poshak?.purchaseReturns || !invoiceId) {
      setContext(null);
      return;
    }
    setLoadingCtx(true);
    setCtxError(null);
    try {
      const res = await window.poshak.purchaseReturns.getContext({ purchaseInvoiceId: invoiceId });
      if (!res.ok) {
        setContext(null);
        setCtxError(res.error.message);
        return;
      }
      setContext(res.data);
      const nextBatch: Record<string, string> = {};
      for (const item of res.data.items) {
        const firstEligible = item.batches.find((b) => b.eligibleReturnableQty > 0);
        if (firstEligible) {
          nextBatch[item.purchaseInvoiceItemId] = firstEligible.stockBatchId;
        }
      }
      setBatchByItem(nextBatch);
      setQtyByItem({});
    } finally {
      setLoadingCtx(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      const targetId = initialPurchaseInvoiceId || invoiceOptions[0]?.id || '';
      setSelectedInvoiceId(targetId);
      setSettlementMode('SUPPLIER_CREDIT');
      setCashRefundPkr('');
      setCashRefundMethod('CASH');
      setCashRefundRef('');
      setAutoAllocateOriginal(true);
      setReason('');
      setNotes('');
      setConfirmStep(false);
      setSubmitError(null);
      setClientRequestId(crypto.randomUUID());
      if (targetId) {
        void loadContext(targetId);
      } else {
        setContext(null);
      }
    }, 0);
    return () => clearTimeout(t);
  }, [open, initialPurchaseInvoiceId, invoiceOptions, loadContext]);

  const selectedLines: Array<{
    itemId: string;
    sku: string;
    designName: string;
    quantity: number;
    batchId: string;
    eligibleQty: number;
    unitCostPaisa: bigint;
    lineValuePaisa: bigint;
  }> = [];

  let totalReturnValuePaisa = 0n;
  let validationError: string | null = null;

  if (context) {
    for (const item of context.items) {
      const rawQty = (qtyByItem[item.purchaseInvoiceItemId] ?? '').trim();
      if (!rawQty || rawQty === '0') continue;
      if (!/^\d+$/.test(rawQty)) {
        validationError = `Invalid quantity for ${item.sku}.`;
        continue;
      }
      const qty = Number(rawQty);
      const chosenBatchId = batchByItem[item.purchaseInvoiceItemId] ?? '';
      const chosenBatch = item.batches.find((b) => b.stockBatchId === chosenBatchId);
      if (!chosenBatch) {
        validationError = `Select an original purchase batch for ${item.sku}.`;
        continue;
      }
      const maxQty = Math.min(item.eligibleReturnableQty, chosenBatch.eligibleReturnableQty);
      if (qty > maxQty) {
        validationError = `Quantity for ${item.sku} (${qty}) exceeds eligible batch stock (${maxQty}).`;
      }
      const unitCostPaisa = BigInt(chosenBatch.unitCostPaisa);
      const lineValuePaisa = BigInt(qty) * unitCostPaisa;
      totalReturnValuePaisa += lineValuePaisa;
      selectedLines.push({
        itemId: item.purchaseInvoiceItemId,
        sku: item.sku,
        designName: item.designName,
        quantity: qty,
        batchId: chosenBatch.stockBatchId,
        eligibleQty: maxQty,
        unitCostPaisa,
        lineValuePaisa,
      });
    }
  }

  let effectiveCashRefundPaisa = 0n;
  if (settlementMode === 'CASH_REFUND') {
    effectiveCashRefundPaisa = totalReturnValuePaisa;
  } else if (settlementMode === 'MIXED') {
    const parsedCash = parsePkrInputToPaisa(cashRefundPkr);
    if (parsedCash === null || parsedCash <= 0n || parsedCash >= totalReturnValuePaisa) {
      if (totalReturnValuePaisa > 0n) {
        validationError =
          validationError ??
          'For mixed settlement, cash refund must be greater than Rs. 0 and less than the total return value.';
      }
    } else {
      effectiveCashRefundPaisa = parsedCash;
    }
  }
  const effectiveSupplierCreditPaisa = totalReturnValuePaisa - effectiveCashRefundPaisa;

  const canProceed =
    Boolean(context) &&
    context?.supplierIsActive !== false &&
    selectedLines.length > 0 &&
    totalReturnValuePaisa > 0n &&
    reason.trim().length > 0 &&
    !validationError &&
    !submitting;

  const handleSubmit = async () => {
    if (!window.poshak?.purchaseReturns || !context || !canProceed) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const cashStr =
        effectiveCashRefundPaisa > 0n
          ? `${(effectiveCashRefundPaisa / 100n).toString()}.${(effectiveCashRefundPaisa % 100n)
              .toString()
              .padStart(2, '0')}`
          : undefined;

      const res = await window.poshak.purchaseReturns.create({
        clientRequestId,
        originalPurchaseInvoiceId: context.purchaseInvoiceId,
        reason: reason.trim(),
        notes: notes.trim() || null,
        items: selectedLines.map((l) => ({
          originalPurchaseItemId: l.itemId,
          quantity: l.quantity,
          batchId: l.batchId,
        })),
        cashRefundPkr: cashStr,
        cashRefundMethod: effectiveCashRefundPaisa > 0n ? cashRefundMethod : undefined,
        cashRefundReferenceNo: effectiveCashRefundPaisa > 0n ? cashRefundRef.trim() || null : null,
        autoAllocateToOriginalInvoice:
          effectiveSupplierCreditPaisa > 0n ? autoAllocateOriginal : false,
      });

      if (!res.ok) {
        setSubmitError(res.error.message);
        setConfirmStep(false);
        return;
      }

      onCreated(res.data.purchaseReturn);
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title="Return Stock to Supplier (Purchase Return)"
      onClose={onClose}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {ctxError && <div className="alert alert-error">{ctxError}</div>}
        {submitError && <div className="alert alert-error">{submitError}</div>}

        {!initialPurchaseInvoiceId && (
          <div>
            <label className="label">Original Confirmed Purchase Invoice *</label>
            <select
              className="input"
              value={selectedInvoiceId}
              disabled={submitting || confirmStep}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedInvoiceId(nextId);
                void loadContext(nextId);
              }}
            >
              <option value="">Select confirmed purchase invoice...</option>
              {invoiceOptions.map((inv) => (
                <option key={inv.id} value={inv.id}>
                  {inv.invoiceNo ?? inv.id} — Total {formatPaisaToDisplay(BigInt(inv.grandTotalPaisa))}
                  {inv.remainingDuePaisa
                    ? ` (Due: ${formatPaisaToDisplay(BigInt(inv.remainingDuePaisa))})`
                    : ''}
                </option>
              ))}
            </select>
          </div>
        )}

        {loadingCtx && (
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            Loading original invoice batches...
          </div>
        )}

        {context && !context.supplierIsActive && (
          <div className="alert alert-warning" style={{ fontSize: 12 }}>
            Supplier "{context.supplierName}" is archived. Restore the supplier before creating a purchase return.
          </div>
        )}

        {context && !confirmStep && (
          <>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
              <Badge variant="neutral">Invoice: {context.invoiceNo}</Badge>
              <Badge variant="neutral">Supplier: {context.supplierName}</Badge>
              <Badge variant="warning">Invoice Remaining Due: {context.remainingDueDisplay}</Badge>
            </div>

            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                maxHeight: 220,
                overflowY: 'auto',
                border: '1px solid var(--border)',
                borderRadius: 6,
                padding: 8,
              }}
            >
              <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-muted)' }}>
                ORIGINAL PURCHASE ITEMS &amp; BATCHES (Only this invoice&apos;s own batches are eligible)
              </div>
              {context.items.map((item) => {
                const selectedBatchId = batchByItem[item.purchaseInvoiceItemId] ?? '';
                const selectedBatch = item.batches.find((b) => b.stockBatchId === selectedBatchId);
                const maxForBatch = selectedBatch
                  ? Math.min(item.eligibleReturnableQty, selectedBatch.eligibleReturnableQty)
                  : item.eligibleReturnableQty;

                return (
                  <div
                    key={item.purchaseInvoiceItemId}
                    style={{
                      border: '1px solid var(--border)',
                      borderRadius: 6,
                      padding: 8,
                      fontSize: 12,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 600 }}>
                      <span>
                        {item.designName} ({item.sizeName}/{item.colorName}) · <code>{item.sku}</code>
                      </span>
                      <span>Eligible: {item.eligibleReturnableQty} / {item.purchasedQuantity}</span>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 110px', gap: 8 }}>
                      <select
                        className="input"
                        style={{ fontSize: 12 }}
                        value={selectedBatchId}
                        disabled={item.eligibleReturnableQty === 0}
                        onChange={(e) =>
                          setBatchByItem((prev) => ({
                            ...prev,
                            [item.purchaseInvoiceItemId]: e.target.value,
                          }))
                        }
                      >
                        {item.batches.map((b) => (
                          <option
                            key={b.stockBatchId}
                            value={b.stockBatchId}
                            disabled={b.eligibleReturnableQty <= 0}
                          >
                            Batch {b.stockBatchId.slice(-6)} · {b.unitCostDisplay}/pc · {b.eligibleReturnableQty} left
                          </option>
                        ))}
                      </select>
                      <input
                        className="input"
                        type="number"
                        min={0}
                        max={maxForBatch}
                        placeholder="Qty"
                        disabled={maxForBatch <= 0}
                        value={qtyByItem[item.purchaseInvoiceItemId] ?? ''}
                        onChange={(e) =>
                          setQtyByItem((prev) => ({
                            ...prev,
                            [item.purchaseInvoiceItemId]: e.target.value,
                          }))
                        }
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div>
                <label className="label">Settlement Type</label>
                <select
                  className="input"
                  value={settlementMode}
                  onChange={(e) => setSettlementMode(e.target.value as SettlementMode)}
                >
                  <option value="SUPPLIER_CREDIT">Supplier Credit (Account Debit)</option>
                  <option value="CASH_REFUND">Immediate Cash / Bank Refund</option>
                  <option value="MIXED">Mixed (Supplier Credit + Cash Refund)</option>
                </select>
              </div>
              {settlementMode === 'MIXED' && (
                <div>
                  <label className="label">Immediate Cash Refund (PKR) *</label>
                  <input
                    className="input"
                    placeholder="e.g. 3000"
                    value={cashRefundPkr}
                    onChange={(e) => setCashRefundPkr(e.target.value)}
                  />
                </div>
              )}
              {settlementMode !== 'SUPPLIER_CREDIT' && (
                <div>
                  <label className="label">Refund Method</label>
                  <select
                    className="input"
                    value={cashRefundMethod}
                    onChange={(e) => setCashRefundMethod(e.target.value as SupplierPaymentMethod)}
                  >
                    <option value="CASH">Cash</option>
                    <option value="BANK_TRANSFER">Bank Transfer</option>
                    <option value="CHEQUE">Cheque</option>
                  </select>
                </div>
              )}
              {settlementMode !== 'SUPPLIER_CREDIT' && (
                <div>
                  <label className="label">Refund Reference #</label>
                  <input
                    className="input"
                    placeholder="Optional receipt / txn ref"
                    value={cashRefundRef}
                    onChange={(e) => setCashRefundRef(e.target.value)}
                  />
                </div>
              )}
            </div>

            {effectiveSupplierCreditPaisa > 0n && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={autoAllocateOriginal}
                  onChange={(e) => setAutoAllocateOriginal(e.target.checked)}
                />
                Auto-allocate supplier credit to original invoice ({context.invoiceNo}) up to its remaining due
              </label>
            )}

            <div>
              <label className="label">Return Reason *</label>
              <input
                className="input"
                placeholder="e.g. Damaged fabric lot / wrong size delivered"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>

            <div>
              <label className="label">Notes (optional)</label>
              <input
                className="input"
                placeholder="Optional supplier return remarks"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>

            {validationError && <div className="alert alert-error">{validationError}</div>}

            <div
              style={{
                background: 'var(--bg-subtle)',
                border: '1px solid var(--border)',
                borderRadius: 6,
                padding: 10,
                fontSize: 12,
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>Total Return Value:</span>
                <strong>{formatPaisaToDisplay(totalReturnValuePaisa)}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>Supplier Credit (Posts Ledger Debit):</span>
                <strong>{formatPaisaToDisplay(effectiveSupplierCreditPaisa)}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>Immediate Cash Refund (No Payable Ledger Posting):</span>
                <strong>{formatPaisaToDisplay(effectiveCashRefundPaisa)}</strong>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={onClose}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!canProceed}
                onClick={() => setConfirmStep(true)}
              >
                <RotateCcw size={14} />
                Preview &amp; Confirm Return
              </button>
            </div>
          </>
        )}

        {context && confirmStep && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="alert alert-warning" style={{ fontSize: 12 }}>
              <strong>Confirm Purchase Return:</strong> This action deducts stock from the original purchase batches and creates immutable financial records.
            </div>
            <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div><strong>Invoice:</strong> {context.invoiceNo} ({context.supplierName})</div>
              <div><strong>Reason:</strong> {reason}</div>
              <div>
                <strong>Items:</strong>{' '}
                {selectedLines.map((l) => `${l.sku} × ${l.quantity} (${formatPaisaToDisplay(l.lineValuePaisa)})`).join(', ')}
              </div>
              <div><strong>Total Return Value:</strong> {formatPaisaToDisplay(totalReturnValuePaisa)}</div>
              <div><strong>Supplier Credit:</strong> {formatPaisaToDisplay(effectiveSupplierCreditPaisa)}</div>
              <div><strong>Immediate Cash Refund:</strong> {formatPaisaToDisplay(effectiveCashRefundPaisa)}</div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                className="btn"
                disabled={submitting}
                onClick={() => setConfirmStep(false)}
              >
                Back
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={submitting}
                onClick={() => void handleSubmit()}
              >
                {submitting ? 'Processing Return...' : 'Confirm Purchase Return'}
              </button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
