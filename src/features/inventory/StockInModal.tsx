import { useEffect, useState } from 'react';
import { PackagePlus, ScanBarcode } from 'lucide-react';
import { CurrencyInput } from '../../components/ui/CurrencyInput';
import { Modal } from '../../components/ui/Modal';
import { validatePkrInput } from '../../utils/currencyInput';
import type { InventoryItem, ProductVariantItem } from '../../types/ipc';

interface StockInModalProps {
  open: boolean;
  initialVariant: InventoryItem | null;
  onClose: () => void;
  onSuccess: (message: string) => void;
}

export function StockInModal({ open, initialVariant, onClose, onSuccess }: StockInModalProps) {
  const [variants, setVariants] = useState<ProductVariantItem[]>([]);
  const [selectedVariantId, setSelectedVariantId] = useState('');
  const [scanCode, setScanCode] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [costUnknown, setCostUnknown] = useState(false);
  const [costPkr, setCostPkr] = useState('');
  const [sourceRef, setSourceRef] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !window.poshak) return;
    let cancelled = false;

    window.poshak.variants.list({ limit: 100, includeInactive: false }).then((res) => {
      if (cancelled) return;
      setError(null);
      setScanCode('');
      setQuantity('1');
      setCostUnknown(false);
      setCostPkr('');
      setSourceRef('');
      setNotes('');

      if (res.ok) {
        setVariants(res.data.items);
        setSelectedVariantId(initialVariant?.id ?? res.data.items[0]?.id ?? '');
      }
    });

    return () => {
      cancelled = true;
    };
  }, [open, initialVariant]);

  const handleBarcodeLookup = async () => {
    const trimmed = scanCode.trim();
    if (!trimmed || !window.poshak) return;
    setError(null);
    const res = await window.poshak.barcodes.lookup({ code: trimmed });
    if (!res.ok) {
      setError(res.error.message);
      return;
    }
    if (res.data.status !== 'FOUND_ACTIVE' || !res.data.variant) {
      setError(
        res.data.status === 'UNKNOWN_BARCODE'
          ? `Unknown barcode "${trimmed}".`
          : `Barcode "${trimmed}" cannot be used (${res.data.status}).`,
      );
      return;
    }
    setSelectedVariantId(res.data.variant.id);
    if (!variants.some((v) => v.id === res.data.variant!.id)) {
      const listRes = await window.poshak.variants.list({ limit: 100, includeInactive: false });
      if (listRes.ok) setVariants(listRes.data.items);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak) return;
    setError(null);

    if (!selectedVariantId) {
      setError('Select a product variant.');
      return;
    }

    const qtyNum = Number(quantity);
    if (!/^\d+$/.test(quantity.trim()) || !Number.isInteger(qtyNum) || qtyNum <= 0) {
      setError('Quantity must be a positive whole number.');
      return;
    }

    if (!costUnknown) {
      const costCheck = validatePkrInput(costPkr, { required: true });
      if (!costCheck.valid) {
        setError(costCheck.error ?? 'Invalid purchase cost.');
        return;
      }
    }

    setSaving(true);
    try {
      const res = await window.poshak.inventory.receive({
        variantId: selectedVariantId,
        quantity: qtyNum,
        costUnknown,
        costPerUnitPkr: costUnknown ? null : costPkr.trim(),
        sourceRef: sourceRef.trim() || undefined,
        notes: notes.trim() || undefined,
      });

      if (!res.ok) {
        setError(res.error.message);
        return;
      }

      onSuccess(`Received ${qtyNum} unit(s) into new batch (${res.data.batch.costPerUnitDisplay}).`);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="Stock In — Receive Inventory Batch" onClose={onClose}>
      <form onSubmit={(e) => void handleSubmit(e)} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {error && <div className="alert alert-error">{error}</div>}

        {!initialVariant && (
          <div>
            <label className="field-label">Scan or Enter Barcode (optional)</label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                className="input"
                placeholder="Scan barcode to auto-select variant..."
                value={scanCode}
                onChange={(e) => setScanCode(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleBarcodeLookup();
                  }
                }}
              />
              <button type="button" className="btn" onClick={() => void handleBarcodeLookup()}>
                <ScanBarcode size={15} />
                Find
              </button>
            </div>
          </div>
        )}

        <div>
          <label className="field-label">Product Variant</label>
          {initialVariant ? (
            <div style={{ fontSize: 13, padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 6 }}>
              <strong>{initialVariant.designName}</strong> ({initialVariant.sku}) · {initialVariant.sizeName} / {initialVariant.colorName}
            </div>
          ) : (
            <select
              className="input"
              value={selectedVariantId}
              onChange={(e) => setSelectedVariantId(e.target.value)}
              required
            >
              <option value="">Select variant...</option>
              {variants.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.designCode} · {v.designName} — {v.sizeName} / {v.colorName} ({v.sku})
                </option>
              ))}
            </select>
          )}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div>
            <label className="field-label">Quantity Received (pieces)</label>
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

          <div>
            <CurrencyInput
              label="Purchase Cost per Piece (PKR)"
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
                  const checked = e.target.checked;
                  setCostUnknown(checked);
                  if (checked) setCostPkr('');
                }}
              />
              Purchase cost unknown (do not store as PKR 0)
            </label>
          </div>
        </div>

        <div>
          <label className="field-label">Source / Reference (optional)</label>
          <input
            className="input"
            placeholder="e.g., Lahore Lot #12, Restock Challan 45"
            value={sourceRef}
            onChange={(e) => setSourceRef(e.target.value)}
          />
        </div>

        <div>
          <label className="field-label">Notes (optional)</label>
          <input
            className="input"
            placeholder="Optional batch notes..."
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            <PackagePlus size={15} />
            {saving ? 'Saving...' : 'Receive Stock'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
