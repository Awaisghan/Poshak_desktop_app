import { useState } from 'react';
import { CheckCircle2, RotateCcw, ShieldAlert } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Modal } from '../../components/ui/Modal';
import type { PurchaseInvoiceItemRecord } from '../../types/ipc';
import { PurchaseReturnModal } from '../suppliers/PurchaseReturnModal';

interface PurchaseDetailModalProps {
  open: boolean;
  invoice: PurchaseInvoiceItemRecord | null;
  onClose: () => void;
  onUpdated: (message: string) => void;
}

export function PurchaseDetailModal({
  open,
  invoice,
  onClose,
  onUpdated,
}: PurchaseDetailModalProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const [returnOpen, setReturnOpen] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!invoice) return null;

  const totalUnits = (invoice.items ?? []).reduce((sum, i) => sum + i.quantity, 0);
  const allAllocations = (invoice.items ?? []).flatMap((i) => i.batchAllocations);
  const isVoidEligible =
    invoice.status === 'CONFIRMED' &&
    allAllocations.length > 0 &&
    allAllocations.every((a) => a.remainingQty !== null && a.remainingQty === a.receivedQty);

  const handleConfirm = async () => {
    if (!window.poshak) return;
    setBusy(true);
    setError(null);
    try {
      const res = await window.poshak.purchases.confirm({ id: invoice.id });
      if (!res.ok) {
        setError(res.error.message);
        setConfirmOpen(false);
        return;
      }
      setConfirmOpen(false);
      onUpdated(`Confirmed purchase invoice ${res.data.invoiceNo} and added ${totalUnits} unit(s) to stock.`);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const handleVoid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak || !voidReason.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await window.poshak.purchases.void({
        id: invoice.id,
        reason: voidReason.trim(),
      });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setVoidOpen(false);
      setVoidReason('');
      onUpdated(`Voided purchase invoice ${res.data.invoiceNo} and reversed stock batches.`);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Modal
        open={open}
        title={`Purchase Invoice — ${invoice.invoiceNo ?? 'DRAFT'}`}
        onClose={onClose}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {error && <div className="alert alert-error">{error}</div>}

          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <Badge
              variant={
                invoice.status === 'CONFIRMED'
                  ? 'success'
                  : invoice.status === 'VOIDED'
                    ? 'danger'
                    : 'neutral'
              }
            >
              {invoice.status}
            </Badge>
            <Badge variant="neutral">Supplier Account Tracked</Badge>
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              Supplier: <strong>{invoice.supplierName}</strong>
              {invoice.supplierInvoiceNo ? ` · Bill #${invoice.supplierInvoiceNo}` : ''}
            </span>
          </div>

          {invoice.status === 'VOIDED' && invoice.voidReason && (
            <div className="alert alert-warning" style={{ fontSize: 12 }}>
              <strong>Voided:</strong> {invoice.voidReason} ({invoice.voidedAt ? new Date(invoice.voidedAt).toLocaleString() : ''})
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 240, overflowY: 'auto' }}>
            {(invoice.items ?? []).map((item) => (
              <div
                key={item.id}
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 6,
                  padding: '8px 10px',
                  fontSize: 12,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 600 }}>
                  <span>
                    {item.designName} ({item.sizeName}/{item.colorName}) · <code>{item.sku}</code>
                  </span>
                  <span>{item.lineTotalDisplay}</span>
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {item.quantity} pcs × {item.unitCostDisplay}
                  {BigInt(item.discountPaisa) > 0n ? ` · Item Discount: -${item.discountDisplay}` : ''}
                </div>
                {item.batchAllocations.length > 0 && (
                  <div style={{ marginTop: 4, fontSize: 11, color: 'var(--text-muted)' }}>
                    Batches:{' '}
                    {item.batchAllocations
                      .map(
                        (ba) =>
                          `${ba.allocatedQuantity} pcs (${ba.allocatedCostDisplay}, ${ba.remainingQty ?? '?'}/${ba.receivedQty ?? '?'} left)`,
                      )
                      .join(' | ')}
                  </div>
                )}
              </div>
            ))}
          </div>

          <div
            style={{
              border: '1px solid var(--border)',
              borderRadius: 6,
              padding: 10,
              display: 'flex',
              justifyContent: 'space-between',
              fontSize: 13,
              background: 'var(--bg-subtle)',
            }}
          >
            <span>Subtotal: <strong>{invoice.subtotalDisplay}</strong></span>
            <span>Invoice Disc: <strong>{invoice.invoiceDiscountDisplay}</strong></span>
            <span>Grand Total: <strong>{invoice.grandTotalDisplay}</strong></span>
          </div>

          {voidOpen && (
            <form
              onSubmit={(e) => void handleVoid(e)}
              style={{
                border: '1px solid var(--border)',
                borderRadius: 6,
                padding: 10,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 12 }}>
                <ShieldAlert size={14} />
                Void Confirmed Purchase Invoice
              </div>
              <input
                className="input"
                placeholder="Mandatory audit reason for voiding..."
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                required
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn" onClick={() => setVoidOpen(false)} disabled={busy}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={busy || !voidReason.trim()}>
                  {busy ? 'Voiding...' : 'Confirm Void'}
                </button>
              </div>
            </form>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            {invoice.status === 'DRAFT' && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setConfirmOpen(true)}
                disabled={busy}
              >
                <CheckCircle2 size={15} />
                Confirm & Receive Stock
              </button>
            )}
            {invoice.status === 'CONFIRMED' && !voidOpen && (
              <>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setReturnOpen(true)}
                  disabled={busy}
                >
                  <RotateCcw size={14} />
                  Return to Supplier
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setVoidOpen(true)}
                  disabled={busy || !isVoidEligible}
                  title={
                    isVoidEligible
                      ? 'Void untouched purchase invoice'
                      : 'Cannot void because stock from this invoice has already been sold or adjusted'
                  }
                >
                  Void Invoice
                </button>
              </>
            )}
            <button type="button" className="btn" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={confirmOpen}
        title="Confirm Purchase Invoice?"
        message={`Confirming this invoice (${invoice.grandTotalDisplay}) will allocate a permanent PUR invoice number and add ${totalUnits} suit(s) into FIFO stock batches. Confirmed invoices cannot be edited or deleted.`}
        confirmLabel="Confirm & Receive Stock"
        busy={busy}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => void handleConfirm()}
      />

      <PurchaseReturnModal
        open={returnOpen}
        initialPurchaseInvoiceId={invoice.id}
        onClose={() => setReturnOpen(false)}
        onCreated={(created) => {
          setReturnOpen(false);
          onUpdated(
            `Recorded purchase return ${created.returnNo} (${created.totalReturnValueDisplay}) against ${invoice.invoiceNo}.`,
          );
          onClose();
        }}
      />
    </>
  );
}
