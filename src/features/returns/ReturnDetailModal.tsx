import { useState } from 'react';
import { Printer } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Modal } from '../../components/ui/Modal';
import type { SalesReturnRecord } from '../../types/ipc';

interface ReturnDetailModalProps {
  open: boolean;
  salesReturn: SalesReturnRecord | null;
  onClose: () => void;
}

export function ReturnDetailModal({ open, salesReturn, onClose }: ReturnDetailModalProps) {
  const [printing, setPrinting] = useState(false);
  const [printStatus, setPrintStatus] = useState<string | null>(null);
  const [printError, setPrintError] = useState<string | null>(null);

  if (!salesReturn) return null;

  const handleReprint = async () => {
    if (!window.poshak?.returns) return;
    setPrinting(true);
    setPrintStatus(null);
    setPrintError(null);
    try {
      const res = await window.poshak.returns.printReceipt({
        salesReturnId: salesReturn.id,
        isReprint: true,
      });
      if (!res.ok) {
        setPrintError(res.error.message);
        return;
      }
      if (res.data.status === 'CANCELLED') {
        setPrintStatus('Receipt reprint dialog was cancelled.');
        return;
      }
      setPrintStatus(`Reprinted receipt for ${res.data.invoiceNo} (${res.data.paperWidthMm}mm).`);
    } finally {
      setPrinting(false);
    }
  };

  return (
    <Modal
      open={open}
      title={`${salesReturn.type === 'EXCHANGE' ? 'Exchange' : 'Return'} — ${salesReturn.returnNo}`}
      onClose={onClose}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {printError && <div className="alert alert-error">{printError}</div>}
        {printStatus && <div className="alert alert-success">{printStatus}</div>}

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12 }}>
          <Badge variant={salesReturn.type === 'EXCHANGE' ? 'accent' : 'success'}>
            {salesReturn.type}
          </Badge>
          <span>Orig. Invoice: <strong>{salesReturn.originalInvoiceNo}</strong></span>
          <span>Date: <strong>{new Date(salesReturn.processedAt).toLocaleString()}</strong></span>
          <span>By: <strong>{salesReturn.actorName}</strong></span>
        </div>

        <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
          <strong>Reason:</strong> {salesReturn.reason}
          {salesReturn.notes ? ` · Notes: ${salesReturn.notes}` : ''}
        </div>

        <div style={{ fontSize: 12, fontWeight: 600 }}>Returned Items</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 180, overflowY: 'auto' }}>
          {salesReturn.items.map((item) => (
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
                  {item.productNameSnapshot} · {item.sizeSnapshot}/{item.colorSnapshot}
                </span>
                <span>{item.refundAmountDisplay}</span>
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', display: 'flex', gap: 8, marginTop: 2 }}>
                <span>{item.skuSnapshot}</span>
                <span>Qty: {item.quantity}</span>
                <Badge variant={item.condition === 'SALEABLE' ? 'success' : 'warning'}>
                  {item.condition}
                </Badge>
                {item.damagedStockRecord && (
                  <span>Quarantine Status: {item.damagedStockRecord.status}</span>
                )}
              </div>
            </div>
          ))}
        </div>

        {salesReturn.exchangeItems.length > 0 && (
          <>
            <div style={{ fontSize: 12, fontWeight: 600 }}>Replacement Items</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 160, overflowY: 'auto' }}>
              {salesReturn.exchangeItems.map((ex) => (
                <div
                  key={ex.id}
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                    padding: '8px 10px',
                    fontSize: 12,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 600 }}>
                    <span>
                      {ex.productNameSnapshot} · {ex.sizeSnapshot}/{ex.colorSnapshot}
                    </span>
                    <span>{ex.lineTotalDisplay}</span>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {ex.skuSnapshot} · {ex.quantity} × {ex.unitPriceDisplay}
                    {BigInt(ex.discountPaisa) > 0n ? ` · Discount: -${ex.discountDisplay}` : ''}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        <div
          style={{
            border: '1px solid var(--border)',
            borderRadius: 6,
            padding: 10,
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 6,
            fontSize: 12,
            background: 'var(--bg-subtle)',
          }}
        >
          <div>Return Value: <strong>{salesReturn.totalReturnValueDisplay}</strong></div>
          <div>Replacement Value: <strong>{salesReturn.totalReplacementValueDisplay}</strong></div>
          <div>Settlement: <strong>{salesReturn.settlementType}</strong></div>
          {salesReturn.customerName && (
            <div>Customer: <strong>{salesReturn.customerName} ({salesReturn.customerCode})</strong></div>
          )}
          {salesReturn.settlementType === 'CASH_REFUND' && (
            <div>Cash Refunded: <strong>{salesReturn.cashRefundDisplay}</strong></div>
          )}
          {salesReturn.settlementType === 'CUSTOMER_CREDIT' && (
            <div>Account Credit: <strong>{salesReturn.customerCreditDisplay}</strong></div>
          )}
          {salesReturn.settlementType === 'MIXED_CREDIT_AND_CASH_REFUND' && (
            <>
              <div>Account Credit: <strong>{salesReturn.customerCreditDisplay}</strong></div>
              <div>Cash Refunded: <strong>{salesReturn.cashRefundDisplay}</strong></div>
            </>
          )}
          {salesReturn.creditAllocations && salesReturn.creditAllocations.length > 0 && (
            <div style={{ gridColumn: '1 / -1', fontSize: 11, color: 'var(--text-muted)' }}>
              Credit Applied:{' '}
              {salesReturn.creditAllocations
                .map((ca) => `${ca.targetInvoiceNo || ca.targetSaleId}: ${ca.allocatedDisplay}`)
                .join(', ')}
            </div>
          )}
          {salesReturn.settlementType === 'CASH_ADDITIONAL_PAYMENT' && (
            <>
              <div>Additional Due: <strong>{salesReturn.netDifferenceDisplay}</strong></div>
              <div>Cash Received: <strong>{salesReturn.cashReceivedDisplay}</strong></div>
              <div>Change Returned: <strong>{salesReturn.changeReturnedDisplay}</strong></div>
            </>
          )}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handleReprint()}
            disabled={printing}
          >
            <Printer size={14} /> {printing ? 'Printing...' : 'Reprint Receipt'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
