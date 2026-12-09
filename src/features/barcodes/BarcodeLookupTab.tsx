import { useCallback, useState } from 'react';
import { AlertTriangle, CheckCircle2, Printer, ScanBarcode, Search } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { useBarcodeScanner } from '../../hooks/useBarcodeScanner';
import { LabelPrintModal, type LabelTarget } from './LabelPrintModal';
import type { BarcodeLookupResult } from '../../types/ipc';

export function BarcodeLookupTab() {
  const [manualCode, setManualCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BarcodeLookupResult | null>(null);
  const [printTarget, setPrintTarget] = useState<LabelTarget | null>(null);

  const performLookup = useCallback(async (rawCode: string) => {
    const trimmed = rawCode.trim();
    if (!trimmed || !window.poshak) return;
    setLoading(true);
    setError(null);
    try {
      const res = await window.poshak.barcodes.lookup({ code: trimmed });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setResult(res.data);
      setManualCode(trimmed);
    } finally {
      setLoading(false);
    }
  }, []);

  // Safe global USB HID scanner listener (disabled while print modal is open;
  // automatically ignores typing inside inputs, textareas, CurrencyInput, and modals)
  useBarcodeScanner({
    enabled: !printTarget,
    onScan: (code) => {
      void performLookup(code);
    },
  });

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void performLookup(manualCode);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card
        title="Barcode Scanner & Lookup"
        subtitle="Scan any internal PSK or supplier barcode with a USB scanner, or type a code below."
      >
        <form onSubmit={handleManualSubmit} style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <div style={{ position: 'relative', flex: 1 }}>
            <Search
              size={15}
              style={{
                position: 'absolute',
                left: 10,
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--text-muted)',
              }}
            />
            <input
              className="input"
              style={{ paddingLeft: 32 }}
              placeholder="Scan or enter barcode (e.g. PSK000000001 or EAN-13)..."
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value)}
            />
          </div>
          <button type="submit" className="btn btn-primary" disabled={loading || !manualCode.trim()}>
            <ScanBarcode size={15} />
            {loading ? 'Looking up...' : 'Lookup'}
          </button>
        </form>

        {error && (
          <div className="alert alert-error" style={{ marginTop: 12 }}>
            {error}
          </div>
        )}
      </Card>

      {result && (
        <Card title={`Lookup Result — ${result.code}`}>
          {result.status === 'UNKNOWN_BARCODE' && (
            <div className="alert alert-error" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <AlertTriangle size={18} />
              <div>
                <strong>Unknown Barcode:</strong> &ldquo;{result.code}&rdquo; is not registered to any variant. It cannot be sold until mapped to an active product variant.
              </div>
            </div>
          )}

          {result.status === 'BARCODE_DEACTIVATED' && result.barcode && result.variant && (
            <div className="alert alert-warning" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
                <AlertTriangle size={18} />
                Deactivated Barcode
              </div>
              <div>
                Barcode <code>{result.barcode.code}</code> for <strong>{result.variant.designName}</strong> ({result.variant.sku}) was deactivated.
                {result.barcode.replacedByCode ? ` Replaced by ${result.barcode.replacedByCode}.` : ''}
                {result.barcode.reason ? ` Reason: ${result.barcode.reason}` : ''}
              </div>
            </div>
          )}

          {result.status === 'VARIANT_ARCHIVED' && result.barcode && result.variant && (
            <div className="alert alert-warning" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <AlertTriangle size={18} />
              <div>
                <strong>Archived Variant:</strong> {result.variant.designName} ({result.variant.sku}) is archived and cannot be sold.
              </div>
            </div>
          )}

          {result.status === 'FOUND_ACTIVE' && result.barcode && result.variant && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="alert alert-success" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <CheckCircle2 size={18} />
                <span>Active product variant matched.</span>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                  gap: 12,
                  padding: 12,
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                }}
              >
                <div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Product Design</div>
                  <div style={{ fontWeight: 600 }}>{result.variant.designName}</div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{result.variant.designCode}</div>
                </div>
                <div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Size / Color</div>
                  <div style={{ fontWeight: 600 }}>
                    {result.variant.sizeName} / {result.variant.colorName}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Internal SKU</div>
                  <div style={{ fontFamily: 'monospace', fontWeight: 600 }}>{result.variant.sku}</div>
                </div>
                <div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Selling Price</div>
                  <div style={{ fontWeight: 700 }}>{result.variant.sellingPriceDisplay}</div>
                </div>
                <div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Barcode</div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    <code>{result.barcode.code}</code>
                    <Badge variant="neutral">{result.barcode.symbology}</Badge>
                    {result.barcode.isPrimary && <Badge variant="success">Primary</Badge>}
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() =>
                    setPrintTarget({
                      code: result.barcode!.code,
                      symbology: result.barcode!.symbology,
                      productName: result.variant!.designName,
                      designCode: result.variant!.designCode,
                      sizeName: result.variant!.sizeName,
                      colorName: result.variant!.colorName,
                      sku: result.variant!.sku,
                      priceDisplay: result.variant!.sellingPriceDisplay,
                    })
                  }
                >
                  <Printer size={15} />
                  Print Label
                </button>
              </div>
            </div>
          )}
        </Card>
      )}

      <LabelPrintModal
        open={Boolean(printTarget)}
        target={printTarget}
        onClose={() => setPrintTarget(null)}
      />
    </div>
  );
}
