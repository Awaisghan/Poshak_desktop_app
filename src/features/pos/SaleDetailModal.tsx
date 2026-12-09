import { useState } from 'react';
import { Printer } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Modal } from '../../components/ui/Modal';
import type { SaleRecord } from '../../types/ipc';

interface SaleDetailModalProps {
  open: boolean;
  sale: SaleRecord | null;
  onClose: () => void;
}

export function SaleDetailModal({ open, sale, onClose }: SaleDetailModalProps) {
  const [printing, setPrinting] = useState(false);
  const [printStatus, setPrintStatus] = useState<string | null>(null);
  const [printError, setPrintError] = useState<string | null>(null);

  if (!sale) return null;

  const payment = sale.payments[0];

  const handleReprint = async () => {
    if (!window.poshak) return;
    setPrinting(true);
    setPrintStatus(null);
    setPrintError(null);
    try {
      const res = await window.poshak.sales.printReceipt({
        saleId: sale.id,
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
    <Modal open={open} title={`Sale Invoice — ${sale.invoiceNo}`} onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {printError && <div className="alert alert-error">{printError}</div>}
        {printStatus && <div className="alert alert-success">{printStatus}</div>}

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12 }}>
          <Badge variant="success">{sale.status}</Badge>
          <span>Date: <strong>{new Date(sale.soldAt).toLocaleString()}</strong></span>
          <span>Cashier: <strong>{sale.actorName}</strong></span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 220, overflowY: 'auto' }}>
          {sale.items.map((item) => (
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
                <span>{item.finalLineNetDisplay}</span>
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                {item.skuSnapshot} · {item.quantity} × {item.unitPriceDisplay}
                {BigInt(item.discountPaisa) > 0n ? ` · Item Disc: -${item.discountDisplay}` : ''}
              </div>
            </div>
          ))}
        </div>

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
          <div>Subtotal: <strong>{sale.subtotalDisplay}</strong></div>
          <div>Item Discounts: <strong>{sale.itemDiscountTotalDisplay}</strong></div>
          <div>Invoice Discount: <strong>{sale.invoiceDiscountDisplay}</strong></div>
          <div>Grand Total: <strong>{sale.grandTotalDisplay}</strong></div>
          {payment && (
            <>
              <div>Cash Received: <strong>{payment.amountReceivedDisplay}</strong></div>
              <div>Change Returned: <strong>{payment.changeReturnedDisplay}</strong></div>
            </>
          )}
          <div style={{ gridColumn: '1 / -1', color: 'var(--text-muted)' }}>
            FIFO COGS (Known): <strong>{sale.knownCogsDisplay}</strong>
            {sale.unknownCostUnits > 0 ? ` (+ ${sale.unknownCostUnits} unit(s) with unknown purchase cost)` : ''}
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button
            type="button"
            className="btn btn-primary"
            disabled={printing}
            onClick={() => void handleReprint()}
          >
            <Printer size={15} />
            {printing ? 'Printing...' : 'Reprint Receipt'}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </Modal>
  );
}
