import { useEffect, useState } from 'react';
import { Badge } from '../../components/ui/Badge';
import { Modal } from '../../components/ui/Modal';
import type { VariantBatchesResult } from '../../types/ipc';

interface VariantBatchesModalProps {
  open: boolean;
  variantId: string | null;
  onClose: () => void;
  onThresholdUpdated: () => void;
}

export function VariantBatchesModal({
  open,
  variantId,
  onClose,
  onThresholdUpdated,
}: VariantBatchesModalProps) {
  const [data, setData] = useState<VariantBatchesResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [thresholdInput, setThresholdInput] = useState('');
  const [savingThreshold, setSavingThreshold] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !variantId || !window.poshak) return;
    let cancelled = false;

    window.poshak.inventory.listBatches({ variantId }).then((res) => {
      if (cancelled) return;
      setLoading(false);
      setError(null);
      setBanner(null);
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setData(res.data);
      setThresholdInput(res.data.customThreshold !== null ? String(res.data.customThreshold) : '');
    });

    return () => {
      cancelled = true;
    };
  }, [open, variantId]);

  const handleSaveThreshold = async (useGlobalDefault: boolean) => {
    if (!window.poshak || !variantId) return;
    setError(null);
    setBanner(null);

    let parsed: number | null = null;
    if (!useGlobalDefault) {
      if (!/^\d+$/.test(thresholdInput.trim())) {
        setError('Threshold must be a non-negative whole number.');
        return;
      }
      parsed = Number(thresholdInput.trim());
    }

    setSavingThreshold(true);
    try {
      const res = await window.poshak.inventory.updateThreshold({
        variantId,
        lowStockThreshold: parsed,
      });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      const refreshed = await window.poshak.inventory.listBatches({ variantId });
      if (refreshed.ok) {
        setData(refreshed.data);
        setThresholdInput(
          refreshed.data.customThreshold !== null ? String(refreshed.data.customThreshold) : '',
        );
      }
      setBanner(
        parsed === null
          ? 'Reset to global default low-stock threshold.'
          : `Saved custom low-stock threshold (${parsed}).`,
      );
      onThresholdUpdated();
    } finally {
      setSavingThreshold(false);
    }
  };

  return (
    <Modal open={open && Boolean(variantId)} title={`Stock Batches — ${data?.sku ?? ''}`} onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {error && <div className="alert alert-error">{error}</div>}
        {banner && <div className="alert alert-success">{banner}</div>}

        {loading || !data ? (
          <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>Loading batches...</div>
        ) : (
          <>
            <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
              <strong>{data.designName}</strong> ({data.designCode}) · {data.sizeName} / {data.colorName}
            </div>

            <div
              style={{
                border: '1px solid var(--border)',
                borderRadius: 8,
                padding: 10,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ fontSize: 12 }}>
                <strong>Low-Stock Threshold:</strong> Effective{' '}
                <Badge variant="neutral">{data.effectiveThreshold}</Badge>{' '}
                <span style={{ color: 'var(--text-muted)' }}>
                  ({data.customThreshold !== null ? 'Custom override' : `Global default: ${data.globalDefaultThreshold}`})
                </span>
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input
                  type="number"
                  className="input"
                  style={{ width: 90 }}
                  min={0}
                  max={10000}
                  placeholder={`Default (${data.globalDefaultThreshold})`}
                  value={thresholdInput}
                  onChange={(e) => setThresholdInput(e.target.value)}
                />
                <button
                  type="button"
                  className="btn"
                  disabled={savingThreshold || thresholdInput.trim() === ''}
                  onClick={() => void handleSaveThreshold(false)}
                >
                  Save
                </button>
                {data.customThreshold !== null && (
                  <button
                    type="button"
                    className="btn"
                    disabled={savingThreshold}
                    onClick={() => void handleSaveThreshold(true)}
                  >
                    Use Global
                  </button>
                )}
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontWeight: 600, fontSize: 13 }}>
                FIFO Batch Order (Oldest First · Zero-remaining lots preserved for cost history)
              </div>
              {data.batches.length === 0 ? (
                <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>No stock batches recorded yet.</div>
              ) : (
                data.batches.map((b, idx) => (
                  <div
                    key={b.id}
                    style={{
                      border: '1px solid var(--border)',
                      borderRadius: 8,
                      padding: '8px 12px',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                      opacity: b.remainingQty === 0 ? 0.65 : 1,
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 600, fontSize: 12 }}>#{idx + 1}</span>
                        <Badge variant="neutral">{b.sourceType}</Badge>
                        {b.remainingQty === 0 ? (
                          <Badge variant="warning">Depleted (0 left)</Badge>
                        ) : (
                          <Badge variant="success">{b.remainingQty} / {b.receivedQty} left</Badge>
                        )}
                        <Badge variant={b.costStatus === 'KNOWN' ? 'neutral' : 'warning'}>
                          Cost: {b.costPerUnitDisplay}
                        </Badge>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        Received {new Date(b.receivedAt).toLocaleString()}
                        {b.sourceRef ? ` · Ref: ${b.sourceRef}` : ''}
                        {b.notes ? ` · ${b.notes}` : ''}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </Modal>
  );
}
