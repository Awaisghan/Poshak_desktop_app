import { useEffect, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { CurrencyInput } from '../../components/ui/CurrencyInput';
import { Modal } from '../../components/ui/Modal';
import { validatePkrInput } from '../../utils/currencyInput';
import type { InventoryItem } from '../../types/ipc';

interface StockAdjustmentModalProps {
  open: boolean;
  variant: InventoryItem | null;
  onClose: () => void;
  onSuccess: (message: string) => void;
}

export function StockAdjustmentModal({ open, variant, onClose, onSuccess }: StockAdjustmentModalProps) {
  const [direction, setDirection] = useState<'IN' | 'OUT'>('OUT');
  const [quantity, setQuantity] = useState('1');
  const [costUnknown, setCostUnknown] = useState(false);
  const [costPkr, setCostPkr] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    Promise.resolve().then(() => {
      if (cancelled) return;
      setDirection('OUT');
      setQuantity('1');
      setCostUnknown(false);
      setCostPkr('');
      setReason('');
      setError(null);
    });
    return () => {
      cancelled = true;
    };
  }, [open, variant]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak || !variant) return;
    setError(null);

    const qtyNum = Number(quantity);
    if (!/^\d+$/.test(quantity.trim()) || !Number.isInteger(qtyNum) || qtyNum <= 0) {
      setError('Quantity must be a positive whole number.');
      return;
    }

    if (direction === 'IN' && !costUnknown) {
      const costCheck = validatePkrInput(costPkr, { required: true });
      if (!costCheck.valid) {
        setError(costCheck.error ?? 'Invalid unit cost.');
        return;
      }
    }

    if (!reason.trim()) {
      setError('Audit reason is required for stock adjustments.');
      return;
    }

    setSaving(true);
    try {
      const res = await window.poshak.inventory.adjust({
        variantId: variant.id,
        direction,
        quantity: qtyNum,
        ...(direction === 'IN'
          ? { costUnknown, costPerUnitPkr: costUnknown ? null : costPkr.trim() }
          : {}),
        reason: reason.trim(),
      });

      if (!res.ok) {
        setError(res.error.message);
        return;
      }

      onSuccess(
        `Recorded ${direction === 'IN' ? '+' : '-'}${qtyNum} adjustment for ${variant.sku}.`,
      );
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open && Boolean(variant)} title={`Stock Adjustment — ${variant?.sku ?? ''}`} onClose={onClose}>
      {variant && (
        <form onSubmit={(e) => void handleSubmit(e)} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
            <strong>{variant.designName}</strong> · {variant.sizeName} / {variant.colorName} · Current Available:{' '}
            <strong>{variant.availableQty}</strong>
          </div>

          {error && <div className="alert alert-error">{error}</div>}

          <div style={{ display: 'flex', gap: 14, fontSize: 13 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input
                type="radio"
                checked={direction === 'OUT'}
                onChange={() => setDirection('OUT')}
              />
              Adjust Out (FIFO deduct — damaged, lost, recount)
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input
                type="radio"
                checked={direction === 'IN'}
                onChange={() => setDirection('IN')}
              />
              Adjust In (add new batch)
            </label>
          </div>

          <div>
            <label className="field-label">Quantity (positive whole number)</label>
            <input
              type="number"
              className="input"
              min={1}
              max={100000}
              step={1}
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              required
            />
          </div>

          {direction === 'IN' && (
            <div>
              <CurrencyInput
                label="Unit Cost (PKR)"
                value={costPkr}
                onChange={setCostPkr}
                required={!costUnknown}
                disabled={costUnknown}
                placeholder={costUnknown ? 'Marked Unknown' : 'e.g. 2,800.00'}
              />
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, fontSize: 12, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={costUnknown}
                  onChange={(e) => {
                    setCostUnknown(e.target.checked);
                    if (e.target.checked) setCostPkr('');
                  }}
                />
                Purchase cost unknown
              </label>
            </div>
          )}

          <div>
            <label className="field-label">Audit Reason (required)</label>
            <input
              className="input"
              placeholder="e.g., Physical recount variance, damaged embroidery..."
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              required
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
            <button type="button" className="btn" onClick={onClose} disabled={saving}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              <SlidersHorizontal size={15} />
              {saving ? 'Applying...' : 'Record Adjustment'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
