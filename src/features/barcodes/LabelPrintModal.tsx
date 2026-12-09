import { useEffect, useMemo, useState } from 'react';
import { Printer } from 'lucide-react';
import { Modal } from '../../components/ui/Modal';
import { Badge } from '../../components/ui/Badge';
import { generateBarcodeSvgMarkup } from '../../utils/barcodeSvg';
import type { BarcodeSymbology, PrinterInfo } from '../../types/ipc';

export interface LabelTarget {
  code: string;
  symbology: BarcodeSymbology;
  productName: string;
  designCode: string;
  sizeName: string;
  colorName: string;
  sku: string;
  priceDisplay: string;
}

interface LabelPrintModalProps {
  open: boolean;
  target: LabelTarget | null;
  onClose: () => void;
}

const PRESETS = [
  { id: '50x25', label: '50 mm × 25 mm (Standard Hang Tag)', widthMm: 50, heightMm: 25 },
  { id: '50x30', label: '50 mm × 30 mm (Detailed Suit Label)', widthMm: 50, heightMm: 30 },
  { id: '40x30', label: '40 mm × 30 mm (Compact Label)', widthMm: 40, heightMm: 30 },
  { id: 'custom', label: 'Custom Dimensions', widthMm: 50, heightMm: 25 },
] as const;

export function LabelPrintModal({ open, target, onClose }: LabelPrintModalProps) {
  const [preset, setPreset] = useState<'50x25' | '50x30' | '40x30' | 'custom'>('50x25');
  const [widthMm, setWidthMm] = useState(50);
  const [heightMm, setHeightMm] = useState(25);
  const [showPrice, setShowPrice] = useState(true);
  const [copies, setCopies] = useState(1);
  const [printerName, setPrinterName] = useState('');
  const [printers, setPrinters] = useState<PrinterInfo[]>([]);
  const [printing, setPrinting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !window.poshak) {
      return;
    }

    let cancelled = false;

    Promise.all([
      window.poshak.settings.list(),
      window.poshak.labels.listPrinters(),
    ]).then(([settingsRes, printersRes]) => {
      if (cancelled) return;
      setError(null);
      setStatusMessage(null);

      if (settingsRes.ok) {
        const map = new Map(settingsRes.data.map((s) => [s.key, s.value]));
        const p = map.get('labels.preset');
        if (p === '50x25' || p === '50x30' || p === '40x30' || p === 'custom') {
          setPreset(p);
        }
        const w = Number(map.get('labels.widthMm') ?? 50);
        const h = Number(map.get('labels.heightMm') ?? 25);
        if (Number.isInteger(w) && w >= 20 && w <= 120) setWidthMm(w);
        if (Number.isInteger(h) && h >= 15 && h <= 120) setHeightMm(h);
        setShowPrice(map.get('labels.showPrice') !== 'false');
        setPrinterName(map.get('labels.printerName') ?? '');
      }

      if (printersRes.ok) {
        setPrinters(printersRes.data);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [open]);

  const svgResult = useMemo(() => {
    if (!target) return { svg: '', error: null as string | null };
    try {
      const svg = generateBarcodeSvgMarkup(target.code, target.symbology, {
        height: 36,
        width: 1.5,
        fontSize: 11,
      });
      return { svg, error: null as string | null };
    } catch (err) {
      return {
        svg: '',
        error: err instanceof Error ? err.message : 'Unable to render barcode SVG.',
      };
    }
  }, [target]);

  const handlePresetChange = (nextPreset: '50x25' | '50x30' | '40x30' | 'custom') => {
    setPreset(nextPreset);
    if (nextPreset !== 'custom') {
      const found = PRESETS.find((p) => p.id === nextPreset);
      if (found) {
        setWidthMm(found.widthMm);
        setHeightMm(found.heightMm);
      }
    }
  };

  const handlePrint = async () => {
    if (!window.poshak || !target || !svgResult.svg) return;
    setError(null);
    setStatusMessage(null);
    setPrinting(true);

    try {
      const res = await window.poshak.labels.print({
        widthMm,
        heightMm,
        showPrice,
        printerName: printerName || undefined,
        items: [
          {
            code: target.code,
            symbology: target.symbology,
            productName: target.productName,
            designCode: target.designCode,
            sizeName: target.sizeName,
            colorName: target.colorName,
            sku: target.sku,
            priceDisplay: showPrice ? target.priceDisplay : undefined,
            copies,
            svgMarkup: svgResult.svg,
          },
        ],
      });

      if (!res.ok) {
        setError(res.error.message);
        return;
      }

      if (res.data.status === 'CANCELLED') {
        setStatusMessage('Print dialog was cancelled. No labels were sent to the printer.');
        return;
      }

      setStatusMessage(
        `Sent ${res.data.printedCount} label(s) (${res.data.widthMm} mm × ${res.data.heightMm} mm) to the printer.`,
      );
    } finally {
      setPrinting(false);
    }
  };

  return (
    <Modal
      open={open && Boolean(target)}
      title={`Print Barcode Label — ${target?.code ?? ''}`}
      onClose={onClose}
    >
      {target && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {error && <div className="alert alert-error">{error}</div>}
          {svgResult.error && <div className="alert alert-error">{svgResult.error}</div>}
          {statusMessage && <div className="alert alert-success">{statusMessage}</div>}
          {printers.length === 0 && (
            <div className="alert alert-warning">
              No OS printers detected. Connect or install a thermal/system printer to enable printing.
            </div>
          )}

          {/* Live Label Preview with visible dimensions */}
          <div
            style={{
              border: '1px solid var(--border)',
              borderRadius: 8,
              padding: 14,
              background: 'var(--bg-subtle)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)' }}>
                Print Preview
              </span>
              <Badge variant="neutral">
                {widthMm} mm × {heightMm} mm · {target.symbology}
              </Badge>
            </div>

            <div
              style={{
                width: `${Math.min(340, Math.max(200, widthMm * 4.5))}px`,
                minHeight: `${Math.max(100, heightMm * 4)}px`,
                background: '#ffffff',
                color: '#000000',
                border: '1px dashed #9ca3af',
                borderRadius: 4,
                padding: '8px 10px',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                gap: 4,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 700, gap: 8 }}>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {target.productName}
                </span>
                {showPrice && <span style={{ whiteSpace: 'nowrap' }}>{target.priceDisplay}</span>}
              </div>
              <div style={{ fontSize: 11, color: '#374151' }}>
                {target.designCode} · {target.sizeName} / {target.colorName}
              </div>
              {svgResult.svg && (
                <div
                  style={{ display: 'flex', justifyContent: 'center', alignItems: 'center' }}
                  dangerouslySetInnerHTML={{ __html: svgResult.svg }}
                />
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: '#4b5563' }}>
                <span style={{ fontFamily: 'monospace' }}>{target.sku}</span>
                <span>{target.symbology}</span>
              </div>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div>
              <label className="field-label">Label Size Preset</label>
              <select
                className="input"
                value={preset}
                onChange={(e) => handlePresetChange(e.target.value as '50x25' | '50x30' | '40x30' | 'custom')}
              >
                {PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="field-label">Copies</label>
              <input
                type="number"
                className="input"
                min={1}
                max={200}
                value={copies}
                onChange={(e) => setCopies(Math.max(1, Math.min(200, Number(e.target.value) || 1)))}
              />
            </div>

            {preset === 'custom' && (
              <>
                <div>
                  <label className="field-label">Width (mm, 20–120)</label>
                  <input
                    type="number"
                    className="input"
                    min={20}
                    max={120}
                    value={widthMm}
                    onChange={(e) => setWidthMm(Math.max(20, Math.min(120, Number(e.target.value) || 50)))}
                  />
                </div>
                <div>
                  <label className="field-label">Height (mm, 15–120)</label>
                  <input
                    type="number"
                    className="input"
                    min={15}
                    max={120}
                    value={heightMm}
                    onChange={(e) => setHeightMm(Math.max(15, Math.min(120, Number(e.target.value) || 25)))}
                  />
                </div>
              </>
            )}

            <div>
              <label className="field-label">Printer</label>
              <select
                className="input"
                value={printerName}
                onChange={(e) => setPrinterName(e.target.value)}
              >
                <option value="">Choose in print dialog / system default</option>
                {printers.map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.displayName} {p.isDefault ? '(Default)' : ''}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: 'flex', alignItems: 'flex-end', paddingBottom: 6 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={showPrice}
                  onChange={(e) => setShowPrice(e.target.checked)}
                />
                Show PKR selling price on label
              </label>
            </div>
          </div>

          <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: 0 }}>
            Note: The Windows thermal printer driver must support and be configured for {widthMm} mm × {heightMm} mm paper size.
          </p>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
            <button type="button" className="btn" onClick={onClose} disabled={printing}>
              Close
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void handlePrint()}
              disabled={printing || !svgResult.svg || printers.length === 0}
            >
              <Printer size={15} />
              {printing ? 'Printing...' : `Print ${copies} Label${copies > 1 ? 's' : ''}`}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
