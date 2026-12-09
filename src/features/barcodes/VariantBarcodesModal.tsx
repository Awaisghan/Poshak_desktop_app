import { useCallback, useEffect, useState } from 'react';
import { Barcode as BarcodeIcon, Plus, Printer, RefreshCw, ShieldAlert, Star, Trash2 } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Modal } from '../../components/ui/Modal';
import { LabelPrintModal, type LabelTarget } from './LabelPrintModal';
import type {
  BarcodeItem,
  ProductVariantItem,
  SupplierBarcodeSymbology,
} from '../../types/ipc';

interface VariantBarcodesModalProps {
  open: boolean;
  variant: ProductVariantItem | null;
  onClose: () => void;
}

export function VariantBarcodesModal({ open, variant, onClose }: VariantBarcodesModalProps) {
  const [barcodes, setBarcodes] = useState<BarcodeItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  // Map supplier barcode form
  const [supplierCode, setSupplierCode] = useState('');
  const [supplierSymbology, setSupplierSymbology] = useState<SupplierBarcodeSymbology>('EAN13');
  const [supplierMakePrimary, setSupplierMakePrimary] = useState(false);

  // Replace / Deactivate action state
  const [actionTarget, setActionTarget] = useState<BarcodeItem | null>(null);
  const [actionType, setActionType] = useState<'replace' | 'deactivate' | null>(null);
  const [actionReason, setActionReason] = useState('');
  const [replaceMode, setReplaceMode] = useState<'INTERNAL' | 'SUPPLIER'>('INTERNAL');
  const [replaceCode, setReplaceCode] = useState('');
  const [replaceSymbology, setReplaceSymbology] = useState<SupplierBarcodeSymbology>('EAN13');

  // Print modal
  const [printTarget, setPrintTarget] = useState<LabelTarget | null>(null);

  const loadBarcodes = useCallback(async (variantId: string) => {
    if (!window.poshak) return;
    setLoading(true);
    setError(null);
    try {
      const res = await window.poshak.barcodes.list({ variantId, includeInactive: true });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setBarcodes(res.data);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open || !variant || !window.poshak) return;
    let cancelled = false;
    window.poshak.barcodes.list({ variantId: variant.id, includeInactive: true }).then((res) => {
      if (cancelled) return;
      setError(null);
      setBanner(null);
      setActionTarget(null);
      setActionType(null);
      if (res.ok) {
        setBarcodes(res.data);
      } else {
        setError(res.error.message);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, variant]);

  const handleGenerateInternal = async () => {
    if (!window.poshak || !variant) return;
    setBusy(true);
    setError(null);
    setBanner(null);
    try {
      const res = await window.poshak.barcodes.generateInternal({
        variantId: variant.id,
        makePrimary: true,
      });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setBanner(`Generated internal barcode ${res.data.code}.`);
      await loadBarcodes(variant.id);
    } finally {
      setBusy(false);
    }
  };

  const handleMapSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak || !variant) return;
    setBusy(true);
    setError(null);
    setBanner(null);
    try {
      const res = await window.poshak.barcodes.mapSupplier({
        variantId: variant.id,
        code: supplierCode,
        symbology: supplierSymbology,
        makePrimary: supplierMakePrimary,
      });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setSupplierCode('');
      setSupplierMakePrimary(false);
      setBanner(`Mapped supplier barcode ${res.data.code} (${res.data.symbology}).`);
      await loadBarcodes(variant.id);
    } finally {
      setBusy(false);
    }
  };

  const handleSetPrimary = async (item: BarcodeItem) => {
    if (!window.poshak || !variant) return;
    setBusy(true);
    setError(null);
    setBanner(null);
    try {
      const res = await window.poshak.barcodes.setPrimary({ barcodeId: item.id });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setBanner(`${res.data.code} is now the primary barcode.`);
      await loadBarcodes(variant.id);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.poshak || !variant || !actionTarget || !actionType) return;
    setBusy(true);
    setError(null);
    setBanner(null);
    try {
      if (actionType === 'deactivate') {
        const res = await window.poshak.barcodes.deactivate({
          barcodeId: actionTarget.id,
          reason: actionReason,
        });
        if (!res.ok) {
          setError(res.error.message);
          return;
        }
        const promotedMsg = res.data.promotedPrimary
          ? ` Auto-promoted ${res.data.promotedPrimary.code} as primary.`
          : '';
        setBanner(`Deactivated ${res.data.deactivated.code}.${promotedMsg}`);
      } else {
        const res = await window.poshak.barcodes.replace({
          barcodeId: actionTarget.id,
          mode: replaceMode,
          code: replaceMode === 'SUPPLIER' ? replaceCode : undefined,
          symbology: replaceMode === 'SUPPLIER' ? replaceSymbology : undefined,
          reason: actionReason,
        });
        if (!res.ok) {
          setError(res.error.message);
          return;
        }
        setBanner(`Replaced ${res.data.deactivated.code} with ${res.data.replacement.code}.`);
      }

      setActionTarget(null);
      setActionType(null);
      setActionReason('');
      setReplaceCode('');
      await loadBarcodes(variant.id);
    } finally {
      setBusy(false);
    }
  };

  const openPrintForBarcode = (item: BarcodeItem) => {
    if (!variant) return;
    setPrintTarget({
      code: item.code,
      symbology: item.symbology,
      productName: variant.designName,
      designCode: variant.designCode,
      sizeName: variant.sizeName,
      colorName: variant.colorName,
      sku: variant.sku,
      priceDisplay: variant.sellingPricePkr,
    });
  };

  return (
    <>
      <Modal
        open={open && Boolean(variant)}
        title={`Barcodes — ${variant?.sku ?? ''}`}
        onClose={onClose}
      >
        {variant && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
              <strong>{variant.designName}</strong> ({variant.designCode}) · {variant.sizeName} / {variant.colorName} ·{' '}
              <strong>{variant.sellingPricePkr}</strong>
            </div>

            {error && <div className="alert alert-error">{error}</div>}
            {banner && <div className="alert alert-success">{banner}</div>}

            {!variant.isActive && (
              <div className="alert alert-warning">
                This variant is archived. Assigning or modifying barcodes is disabled, though existing barcode history remains viewable.
              </div>
            )}

            {/* Quick Generate Internal + Map Supplier */}
            {variant.isActive && (
              <div
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  padding: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>Internal POSHAK Barcode (Code 128)</div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      Generates a unique monotonic PSK000000001+ barcode and sets it primary.
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={() => void handleGenerateInternal()}
                  >
                    <BarcodeIcon size={15} />
                    Generate Internal
                  </button>
                </div>

                <hr style={{ border: 0, borderTop: '1px solid var(--border)', margin: 0 }} />

                <form onSubmit={(e) => void handleMapSupplier(e)} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>Map Supplier Barcode</div>
                  <div style={{ display: 'grid', gridTemplateColumns: '140px 1fr auto', gap: 8 }}>
                    <select
                      className="input"
                      value={supplierSymbology}
                      onChange={(e) => setSupplierSymbology(e.target.value as SupplierBarcodeSymbology)}
                    >
                      <option value="EAN13">EAN-13</option>
                      <option value="UPCA">UPC-A</option>
                      <option value="EAN8">EAN-8</option>
                      <option value="CODE39">Code 39</option>
                      <option value="CODE128">Code 128</option>
                    </select>
                    <input
                      className="input"
                      placeholder="Enter or scan supplier barcode..."
                      value={supplierCode}
                      onChange={(e) => setSupplierCode(e.target.value)}
                      required
                    />
                    <button type="submit" className="btn" disabled={busy || !supplierCode.trim()}>
                      <Plus size={14} />
                      Map
                    </button>
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={supplierMakePrimary}
                      onChange={(e) => setSupplierMakePrimary(e.target.checked)}
                    />
                    Set as primary barcode
                  </label>
                </form>
              </div>
            )}

            {/* Inline Replace / Deactivate Prompt */}
            {actionTarget && actionType && (
              <form
                onSubmit={(e) => void handleConfirmAction(e)}
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  padding: 12,
                  background: 'var(--bg-subtle)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 13 }}>
                  <ShieldAlert size={15} />
                  {actionType === 'replace'
                    ? `Replace Barcode ${actionTarget.code}`
                    : `Deactivate Barcode ${actionTarget.code}`}
                </div>

                {actionType === 'replace' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ display: 'flex', gap: 12, fontSize: 13 }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <input
                          type="radio"
                          checked={replaceMode === 'INTERNAL'}
                          onChange={() => setReplaceMode('INTERNAL')}
                        />
                        New Internal PSK Barcode (Code 128)
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <input
                          type="radio"
                          checked={replaceMode === 'SUPPLIER'}
                          onChange={() => setReplaceMode('SUPPLIER')}
                        />
                        Supplier Barcode
                      </label>
                    </div>
                    {replaceMode === 'SUPPLIER' && (
                      <div style={{ display: 'grid', gridTemplateColumns: '140px 1fr', gap: 8 }}>
                        <select
                          className="input"
                          value={replaceSymbology}
                          onChange={(e) => setReplaceSymbology(e.target.value as SupplierBarcodeSymbology)}
                        >
                          <option value="EAN13">EAN-13</option>
                          <option value="UPCA">UPC-A</option>
                          <option value="EAN8">EAN-8</option>
                          <option value="CODE39">Code 39</option>
                          <option value="CODE128">Code 128</option>
                        </select>
                        <input
                          className="input"
                          placeholder="Replacement supplier barcode"
                          value={replaceCode}
                          onChange={(e) => setReplaceCode(e.target.value)}
                          required
                        />
                      </div>
                    )}
                  </div>
                )}

                <div>
                  <label className="field-label">Audit Reason (required)</label>
                  <input
                    className="input"
                    placeholder="e.g., Damaged label, supplier relabeled, misprint..."
                    value={actionReason}
                    onChange={(e) => setActionReason(e.target.value)}
                    required
                  />
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setActionTarget(null);
                      setActionType(null);
                      setActionReason('');
                    }}
                  >
                    Cancel
                  </button>
                  <button type="submit" className="btn btn-primary" disabled={busy || !actionReason.trim()}>
                    Confirm {actionType === 'replace' ? 'Replace' : 'Deactivate'}
                  </button>
                </div>
              </form>
            )}

            {/* Barcode List */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontWeight: 600, fontSize: 13 }}>Assigned & Historical Barcodes</div>
              {loading ? (
                <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>Loading barcodes...</div>
              ) : barcodes.length === 0 ? (
                <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                  No barcodes assigned yet. Generate an internal barcode or map a supplier barcode above.
                </div>
              ) : (
                barcodes.map((b) => (
                  <div
                    key={b.id}
                    style={{
                      border: '1px solid var(--border)',
                      borderRadius: 8,
                      padding: '10px 12px',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                      opacity: b.isActive ? 1 : 0.65,
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <code style={{ fontWeight: 700, fontSize: 13 }}>{b.code}</code>
                        <Badge variant="neutral">{b.symbology}</Badge>
                        <Badge variant={b.type === 'INTERNAL_CODE128' ? 'success' : 'neutral'}>
                          {b.type === 'INTERNAL_CODE128' ? 'Internal' : 'Supplier'}
                        </Badge>
                        {b.isPrimary && <Badge variant="success">Primary</Badge>}
                        {!b.isActive && <Badge variant="warning">Deactivated</Badge>}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        Assigned {new Date(b.assignedAt).toLocaleString()}
                        {b.replacedByCode ? ` · Replaced by ${b.replacedByCode}` : ''}
                        {b.reason ? ` · ${b.reason}` : ''}
                      </div>
                    </div>

                    {b.isActive && (
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn"
                          style={{ padding: '4px 8px', fontSize: 12 }}
                          onClick={() => openPrintForBarcode(b)}
                        >
                          <Printer size={13} />
                          Print
                        </button>
                        {!b.isPrimary && variant.isActive && (
                          <button
                            type="button"
                            className="btn"
                            style={{ padding: '4px 8px', fontSize: 12 }}
                            disabled={busy}
                            onClick={() => void handleSetPrimary(b)}
                          >
                            <Star size={13} />
                            Primary
                          </button>
                        )}
                        {variant.isActive && (
                          <>
                            <button
                              type="button"
                              className="btn"
                              style={{ padding: '4px 8px', fontSize: 12 }}
                              disabled={busy}
                              onClick={() => {
                                setActionTarget(b);
                                setActionType('replace');
                                setActionReason('');
                              }}
                            >
                              <RefreshCw size={13} />
                              Replace
                            </button>
                            <button
                              type="button"
                              className="btn"
                              style={{ padding: '4px 8px', fontSize: 12 }}
                              disabled={busy}
                              onClick={() => {
                                setActionTarget(b);
                                setActionType('deactivate');
                                setActionReason('');
                              }}
                            >
                              <Trash2 size={13} />
                              Deactivate
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 4 }}>
              <button type="button" className="btn" onClick={onClose}>
                Close
              </button>
            </div>
          </div>
        )}
      </Modal>

      <LabelPrintModal
        open={Boolean(printTarget)}
        target={printTarget}
        onClose={() => setPrintTarget(null)}
      />
    </>
  );
}
