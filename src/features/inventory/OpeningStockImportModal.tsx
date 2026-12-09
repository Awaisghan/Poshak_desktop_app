import { useEffect, useState } from 'react';
import { Download, FileSpreadsheet, ShieldAlert, Upload } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Modal } from '../../components/ui/Modal';
import type { OpeningStockPreviewResult, OpeningStockStatus } from '../../types/ipc';

interface OpeningStockImportModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: (message: string) => void;
}

const SAMPLE_CSV = [
  'barcode,sku,quantity,cost_per_unit_pkr,cost_unknown,notes',
  'PSK000000001,,10,2800.00,false,Initial rack stock',
  ',RS-001-M-BLK,5,,true,Old stock without receipt',
].join('\n');

export function OpeningStockImportModal({ open, onClose, onSuccess }: OpeningStockImportModalProps) {
  const [status, setStatus] = useState<OpeningStockStatus | null>(null);
  const [fileName, setFileName] = useState('');
  const [fileBase64, setFileBase64] = useState('');
  const [preview, setPreview] = useState<OpeningStockPreviewResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Exceptional second opening import safeguards
  const [confirmSecond, setConfirmSecond] = useState(false);
  const [confirmDupVariants, setConfirmDupVariants] = useState(false);
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (!open || !window.poshak) return;
    let cancelled = false;
    window.poshak.inventory.getOpeningStatus().then((res) => {
      if (cancelled) return;
      setPreview(null);
      setFileName('');
      setFileBase64('');
      setError(null);
      setConfirmSecond(false);
      setConfirmDupVariants(false);
      setReason('');
      if (res.ok) setStatus(res.data);
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const handleDownloadTemplate = () => {
    const blob = new Blob([SAMPLE_CSV], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'poshak-opening-stock-template.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !window.poshak) return;
    setError(null);
    setPreview(null);

    if (file.size > 5 * 1024 * 1024) {
      setError('File exceeds the 5 MB limit.');
      return;
    }

    setLoading(true);
    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 1) {
        binary += String.fromCharCode(bytes[i]);
      }
      const b64 = btoa(binary);
      setFileName(file.name);
      setFileBase64(b64);

      const res = await window.poshak.inventory.previewOpeningImport({
        fileName: file.name,
        fileBase64: b64,
      });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setPreview(res.data);
    } finally {
      setLoading(false);
    }
  };

  const handleCommit = async () => {
    if (!window.poshak || !preview || !fileBase64) return;
    setError(null);
    setCommitting(true);
    try {
      const res = await window.poshak.inventory.commitOpeningImport({
        fileName,
        fileBase64,
        confirmExceptionalSecondImport: confirmSecond,
        confirmDuplicateVariantSupplement: confirmDupVariants,
        reason: reason.trim() || undefined,
      });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      onSuccess(
        `Committed opening stock (${res.data.totalRows} rows, ${res.data.totalUnits} units, known cost ${res.data.knownCostTotalDisplay}).`,
      );
      onClose();
    } finally {
      setCommitting(false);
    }
  };

  const canCommit =
    Boolean(preview) &&
    !preview?.duplicateFile &&
    (preview?.errorRows.length ?? 1) === 0 &&
    (preview?.validRows.length ?? 0) > 0 &&
    (!preview?.isInitialized || (confirmSecond && reason.trim().length > 0)) &&
    ((preview?.variantsWithExistingOpeningStock ?? 0) === 0 || confirmDupVariants);

  return (
    <Modal open={open} title="Opening Stock Import (.xlsx / .csv)" onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {status?.isInitialized && status.lastImport && (
          <div className="alert alert-warning" style={{ fontSize: 12 }}>
            <strong>Opening stock already initialized</strong> on{' '}
            {new Date(status.lastImport.createdAt).toLocaleString()} ({status.lastImport.fileName},{' '}
            {status.lastImport.totalUnits} units). Use <strong>Stock In</strong> for normal arrivals.
          </div>
        )}

        {error && <div className="alert alert-error">{error}</div>}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn" onClick={handleDownloadTemplate}>
            <Download size={14} />
            Download CSV Template
          </button>

          <label className="btn btn-primary" style={{ cursor: 'pointer' }}>
            <Upload size={14} />
            {loading ? 'Validating...' : 'Select .xlsx or .csv'}
            <input
              type="file"
              accept=".xlsx,.csv"
              style={{ display: 'none' }}
              onChange={(e) => void handleFileChange(e)}
            />
          </label>
        </div>

        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
          Required columns: <code>barcode</code> or <code>sku</code>, <code>quantity</code>,{' '}
          <code>cost_per_unit_pkr</code>. Optional: <code>cost_unknown</code> (<code>true</code>/<code>false</code>),{' '}
          <code>notes</code>. If <code>cost_unknown=true</code>, leave cost blank.
        </div>

        {preview && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {preview.duplicateFile && (
              <div className="alert alert-error">
                This exact file (SHA-256 match) was already imported as &ldquo;{preview.duplicateFile.fileName}&rdquo;.
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Badge variant="success">Valid Rows: {preview.summary.totalValidRows}</Badge>
              <Badge variant={preview.summary.totalErrorRows > 0 ? 'danger' : 'neutral'}>
                Errors: {preview.summary.totalErrorRows}
              </Badge>
              <Badge variant="neutral">Total Units: {preview.summary.totalUnits}</Badge>
              <Badge variant="neutral">Known Cost: {preview.summary.knownCostTotalDisplay}</Badge>
              {preview.summary.unknownCostUnits > 0 && (
                <Badge variant="warning">Unknown Cost Units: {preview.summary.unknownCostUnits}</Badge>
              )}
            </div>

            {preview.errorRows.length > 0 && (
              <div
                style={{
                  maxHeight: 160,
                  overflowY: 'auto',
                  border: '1px solid var(--border)',
                  borderRadius: 6,
                  padding: 8,
                  fontSize: 12,
                }}
              >
                {preview.errorRows.map((err) => (
                  <div key={`${err.rowNumber}-${err.code}`} style={{ color: '#dc2626', marginBottom: 4 }}>
                    Row {err.rowNumber}: {err.message}
                  </div>
                ))}
              </div>
            )}

            {preview.isInitialized && preview.errorRows.length === 0 && !preview.duplicateFile && (
              <div
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  padding: 10,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  background: 'var(--bg-subtle)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 12 }}>
                  <ShieldAlert size={14} />
                  Exceptional Supplemental Opening Import Confirmation
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={confirmSecond}
                    onChange={(e) => setConfirmSecond(e.target.checked)}
                  />
                  I confirm this is an exceptional supplemental opening-stock import (not normal Stock In).
                </label>
                {preview.variantsWithExistingOpeningStock > 0 && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                    <input
                      type="checkbox"
                      checked={confirmDupVariants}
                      onChange={(e) => setConfirmDupVariants(e.target.checked)}
                    />
                    {preview.variantsWithExistingOpeningStock} variant(s) already have opening stock batches; confirm supplementing without duplicating prior counts.
                  </label>
                )}
                <input
                  className="input"
                  placeholder="Mandatory reason for exceptional second opening import..."
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </div>
            )}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="btn" onClick={onClose} disabled={committing}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canCommit || committing}
            onClick={() => void handleCommit()}
          >
            <FileSpreadsheet size={15} />
            {committing ? 'Committing...' : 'Commit Opening Stock'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
