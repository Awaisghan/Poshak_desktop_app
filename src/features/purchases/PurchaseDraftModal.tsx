import { useEffect, useMemo, useState } from 'react';
import { Plus, ScanBarcode, Trash2 } from 'lucide-react';
import { CurrencyInput } from '../../components/ui/CurrencyInput';
import { Modal } from '../../components/ui/Modal';
import { formatPaisaToDisplay, tryParsePkrToPaisa, validatePkrInput } from '../../utils/currencyInput';
import type { ProductVariantItem, PurchaseInvoiceItemRecord, SupplierItem } from '../../types/ipc';

interface DraftLineState {
  key: string;
  variantId: string;
  quantity: string;
  unitCostPkr: string;
  discountPkr: string;
}

interface PurchaseDraftModalProps {
  open: boolean;
  editingInvoice: PurchaseInvoiceItemRecord | null;
  onClose: () => void;
  onSaved: (saved: PurchaseInvoiceItemRecord, message: string) => void;
}

export function PurchaseDraftModal({
  open,
  editingInvoice,
  onClose,
  onSaved,
}: PurchaseDraftModalProps) {
  const [suppliers, setSuppliers] = useState<SupplierItem[]>([]);
  const [variants, setVariants] = useState<ProductVariantItem[]>([]);
  const [supplierId, setSupplierId] = useState('');
  const [supplierInvoiceNo, setSupplierInvoiceNo] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [invoiceDiscountPkr, setInvoiceDiscountPkr] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<DraftLineState[]>([]);
  const [scanCode, setScanCode] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const apiUnavailable = typeof window !== 'undefined' && (!window.poshak?.suppliers || !window.poshak?.purchases);

  useEffect(() => {
    if (!open || !window.poshak?.suppliers || !window.poshak?.variants) return;
    let cancelled = false;

    Promise.all([
      window.poshak.suppliers.list({ limit: 100, includeInactive: false }),
      window.poshak.variants.list({ limit: 100, includeInactive: false }),
    ]).then(([supRes, varRes]) => {
      if (cancelled) return;
      setError(null);
      setScanCode('');

      if (!supRes.ok) {
        setError(supRes.error.message);
      } else {
        setSuppliers(supRes.data.items);
      }
      if (!varRes.ok) {
        setError(varRes.error.message);
      } else {
        setVariants(varRes.data.items);
      }

      if (editingInvoice) {
        setSupplierId(editingInvoice.supplierId);
        setSupplierInvoiceNo(editingInvoice.supplierInvoiceNo ?? '');
        setInvoiceDate(editingInvoice.invoiceDate.slice(0, 10));
        setInvoiceDiscountPkr(
          BigInt(editingInvoice.invoiceDiscountPaisa) > 0n
            ? (Number(editingInvoice.invoiceDiscountPaisa) / 100).toFixed(2)
            : '',
        );
        setNotes(editingInvoice.notes ?? '');
        setLines(
          (editingInvoice.items ?? []).map((item, idx) => ({
            key: `${item.id}-${idx}`,
            variantId: item.variantId,
            quantity: String(item.quantity),
            unitCostPkr: (Number(item.unitCostPaisa) / 100).toFixed(2),
            discountPkr:
              BigInt(item.discountPaisa) > 0n
                ? (Number(item.discountPaisa) / 100).toFixed(2)
                : '',
          })),
        );
      } else {
        setSupplierId(supRes.ok ? supRes.data.items[0]?.id ?? '' : '');
        setSupplierInvoiceNo('');
        setInvoiceDate(new Date().toISOString().slice(0, 10));
        setInvoiceDiscountPkr('');
        setNotes('');
        const defaultVariantId = varRes.ok ? varRes.data.items[0]?.id ?? '' : '';
        setLines(
          defaultVariantId
            ? [{ key: `line-${Date.now()}`, variantId: defaultVariantId, quantity: '1', unitCostPkr: '', discountPkr: '' }]
            : [],
        );
      }
    });

    return () => {
      cancelled = true;
    };
  }, [open, editingInvoice]);

  const totals = useMemo(() => {
    let subtotal = 0n;
    let itemDiscounts = 0n;

    for (const line of lines) {
      const qty = /^\d+$/.test(line.quantity.trim()) ? Number(line.quantity.trim()) : 0;
      const unitCost = tryParsePkrToPaisa(line.unitCostPkr) ?? 0n;
      const disc = tryParsePkrToPaisa(line.discountPkr) ?? 0n;
      if (qty > 0) {
        const gross = BigInt(qty) * unitCost;
        subtotal += gross > disc ? gross - disc : 0n;
        itemDiscounts += disc;
      }
    }

    const invDisc = tryParsePkrToPaisa(invoiceDiscountPkr) ?? 0n;
    const grandTotal = subtotal > invDisc ? subtotal - invDisc : 0n;
    return { subtotal, itemDiscounts, invDisc, grandTotal };
  }, [lines, invoiceDiscountPkr]);

  const handleBarcodeAdd = async () => {
    const code = scanCode.trim();
    if (!code || !window.poshak) return;
    setError(null);
    const res = await window.poshak.barcodes.lookup({ code });
    if (!res.ok) {
      setError(res.error.message);
      return;
    }
    if (res.data.status !== 'FOUND_ACTIVE' || !res.data.variant) {
      setError(`Barcode "${code}" cannot be added (${res.data.status}).`);
      return;
    }

    const matchedId = res.data.variant.id;
    setScanCode('');
    setLines((prev) => [
      ...prev,
      {
        key: `scan-${Date.now()}-${Math.random()}`,
        variantId: matchedId,
        quantity: '1',
        unitCostPkr: '',
        discountPkr: '',
      },
    ]);
  };

  const addEmptyLine = () => {
    setLines((prev) => [
      ...prev,
      {
        key: `line-${Date.now()}-${Math.random()}`,
        variantId: variants[0]?.id ?? '',
        quantity: '1',
        unitCostPkr: '',
        discountPkr: '',
      },
    ]);
  };

  const updateLine = (key: string, patch: Partial<DraftLineState>) => {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };

  const removeLine = (key: string) => {
    setLines((prev) => prev.filter((l) => l.key !== key));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak) return;
    setError(null);

    if (!supplierId) {
      setError('Select an active supplier.');
      return;
    }
    if (lines.length === 0) {
      setError('Add at least one product variant line.');
      return;
    }

    const parsedItems = [];
    for (let i = 0; i < lines.length; i += 1) {
      const l = lines[i];
      if (!l.variantId) {
        setError(`Select a variant on line ${i + 1}.`);
        return;
      }
      const qty = Number(l.quantity);
      if (!/^\d+$/.test(l.quantity.trim()) || !Number.isInteger(qty) || qty <= 0) {
        setError(`Enter a valid positive quantity on line ${i + 1}.`);
        return;
      }
      const costCheck = validatePkrInput(l.unitCostPkr, { required: true });
      if (!costCheck.valid) {
        setError(`Line ${i + 1} cost: ${costCheck.error}`);
        return;
      }
      const discCheck = validatePkrInput(l.discountPkr, { required: false });
      if (!discCheck.valid) {
        setError(`Line ${i + 1} discount: ${discCheck.error}`);
        return;
      }

      parsedItems.push({
        variantId: l.variantId,
        quantity: qty,
        unitCostPkr: costCheck.normalizedForIpc!,
        discountPkr: discCheck.normalizedForIpc ?? undefined,
      });
    }

    const invDiscCheck = validatePkrInput(invoiceDiscountPkr, { required: false });
    if (!invDiscCheck.valid) {
      setError(`Invoice discount: ${invDiscCheck.error}`);
      return;
    }

    setSaving(true);
    try {
      const payload = {
        supplierId,
        supplierInvoiceNo: supplierInvoiceNo.trim() || null,
        invoiceDate: new Date(`${invoiceDate}T00:00:00.000Z`).toISOString(),
        invoiceDiscountPkr: invDiscCheck.normalizedForIpc ?? undefined,
        notes: notes.trim() || null,
        items: parsedItems,
      };

      const res = editingInvoice
        ? await window.poshak.purchases.updateDraft({ id: editingInvoice.id, ...payload })
        : await window.poshak.purchases.createDraft(payload);

      if (!res.ok) {
        setError(res.error.message);
        return;
      }

      onSaved(
        res.data,
        editingInvoice ? 'Purchase draft updated.' : 'Purchase draft saved.',
      );
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title={editingInvoice ? 'Edit Purchase Draft' : 'New Purchase Invoice Draft'}
      maxWidth={780}
      onClose={onClose}
    >
      <form onSubmit={(e) => void handleSubmit(e)} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {apiUnavailable && (
          <div className="alert alert-error">
            Purchase API is unavailable. Please restart the Electron app (<code>npm run dev</code>).
          </div>
        )}
        {error && <div className="alert alert-error">{error}</div>}
        {suppliers.length === 0 && (
          <div className="alert alert-warning" style={{ fontSize: 12 }}>
            No active suppliers found. Add an active supplier in the <strong>Suppliers</strong> screen first.
          </div>
        )}
        {variants.length === 0 && (
          <div className="alert alert-warning" style={{ fontSize: 12 }}>
            No active product variants found. Create a variant in <strong>Catalog &amp; Designs</strong> first.
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 140px', gap: 10 }}>
          <div>
            <label className="field-label">Supplier *</label>
            <select
              className="input"
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
              required
            >
              <option value="">Select supplier...</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="field-label">Supplier Bill / Invoice #</label>
            <input
              className="input"
              placeholder="e.g. AK-2026-88"
              value={supplierInvoiceNo}
              onChange={(e) => setSupplierInvoiceNo(e.target.value)}
            />
          </div>
          <div>
            <label className="field-label">Invoice Date</label>
            <input
              type="date"
              className="input"
              value={invoiceDate}
              onChange={(e) => setInvoiceDate(e.target.value)}
              required
            />
          </div>
        </div>

        {/* Barcode Quick-Add */}
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            className="input"
            placeholder="Scan or enter barcode to add line item..."
            value={scanCode}
            onChange={(e) => setScanCode(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handleBarcodeAdd();
              }
            }}
          />
          <button type="button" className="btn" onClick={() => void handleBarcodeAdd()}>
            <ScanBarcode size={15} />
            Add by Barcode
          </button>
          <button type="button" className="btn" onClick={addEmptyLine}>
            <Plus size={15} />
            Add Line
          </button>
        </div>

        {/* Line Items */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 240, overflowY: 'auto' }}>
          {lines.map((line) => (
            <div
              key={line.key}
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 80px 120px 110px auto',
                gap: 8,
                alignItems: 'end',
                border: '1px solid var(--border)',
                borderRadius: 6,
                padding: 8,
              }}
            >
              <div>
                <label className="field-label">Variant</label>
                <select
                  className="input"
                  value={line.variantId}
                  onChange={(e) => updateLine(line.key, { variantId: e.target.value })}
                >
                  <option value="">Select variant...</option>
                  {variants.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.designCode} · {v.designName} ({v.sizeName}/{v.colorName}) — {v.sku}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="field-label">Qty</label>
                <input
                  type="number"
                  className="input"
                  min={1}
                  max={100000}
                  value={line.quantity}
                  onChange={(e) => updateLine(line.key, { quantity: e.target.value })}
                />
              </div>
              <CurrencyInput
                label="Unit Cost"
                value={line.unitCostPkr}
                onChange={(val) => updateLine(line.key, { unitCostPkr: val })}
              />
              <CurrencyInput
                label="Discount"
                value={line.discountPkr}
                required={false}
                onChange={(val) => updateLine(line.key, { discountPkr: val })}
              />
              <button
                type="button"
                className="btn"
                style={{ padding: '6px 8px' }}
                onClick={() => removeLine(line.key)}
                disabled={lines.length === 1}
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 180px', gap: 10 }}>
          <div>
            <label className="field-label">Notes (optional)</label>
            <input
              className="input"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional purchase notes..."
            />
          </div>
          <CurrencyInput
            label="Invoice Discount (PKR)"
            value={invoiceDiscountPkr}
            required={false}
            onChange={setInvoiceDiscountPkr}
          />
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
          <span>Subtotal: <strong>{formatPaisaToDisplay(totals.subtotal)}</strong></span>
          <span>Item Discounts: <strong>{formatPaisaToDisplay(totals.itemDiscounts)}</strong></span>
          <span>Invoice Discount: <strong>{formatPaisaToDisplay(totals.invDisc)}</strong></span>
          <span>Grand Total: <strong>{formatPaisaToDisplay(totals.grandTotal)}</strong></span>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Saving...' : editingInvoice ? 'Save Draft Changes' : 'Save as Draft'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
