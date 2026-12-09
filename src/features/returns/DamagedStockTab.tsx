import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Search } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { Modal } from '../../components/ui/Modal';
import type {
  AuditCursor,
  DamagedStockRecordItem,
  DamagedStockStatus,
} from '../../types/ipc';

export function DamagedStockTab() {
  const [items, setItems] = useState<DamagedStockRecordItem[]>([]);
  const [nextCursor, setNextCursor] = useState<AuditCursor | null>(null);
  const [statusFilter, setStatusFilter] = useState<'' | DamagedStockStatus>('QUARANTINED');
  const [conditionFilter, setConditionFilter] = useState<'' | 'DAMAGED' | 'DEFECTIVE'>('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [transitionTarget, setTransitionTarget] = useState<{
    record: DamagedStockRecordItem;
    toStatus: 'WRITTEN_OFF' | 'RETURNED_TO_SUPPLIER';
  } | null>(null);
  const [transitionReason, setTransitionReason] = useState('');
  const [transitionSubmitting, setTransitionSubmitting] = useState(false);
  const [transitionError, setTransitionError] = useState<string | null>(null);

  const loadRecords = useCallback(
    async (cursor?: AuditCursor | null) => {
      if (!window.poshak?.damagedStock) return;
      setLoading(true);
      setError(null);
      try {
        const res = await window.poshak.damagedStock.list({
          limit: 25,
          cursor: cursor ?? null,
          status: statusFilter || undefined,
          condition: conditionFilter || undefined,
          search: search.trim() || undefined,
        });
        if (!res.ok) {
          setError(res.error.message);
          return;
        }
        setItems((prev) => (cursor ? [...prev, ...res.data.items] : res.data.items));
        setNextCursor(res.data.nextCursor);
      } finally {
        setLoading(false);
      }
    },
    [statusFilter, conditionFilter, search],
  );

  useEffect(() => {
    const t = setTimeout(() => {
      void loadRecords(null);
    }, 0);
    return () => clearTimeout(t);
  }, [loadRecords]);

  const handleConfirmTransition = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transitionTarget || !window.poshak?.damagedStock) return;
    if (!transitionReason.trim()) {
      setTransitionError('A transition reason is required.');
      return;
    }

    setTransitionSubmitting(true);
    setTransitionError(null);
    try {
      const res = await window.poshak.damagedStock.transition({
        damagedStockRecordId: transitionTarget.record.id,
        toStatus: transitionTarget.toStatus,
        reason: transitionReason.trim(),
      });
      if (!res.ok) {
        setTransitionError(res.error.message);
        return;
      }
      setTransitionTarget(null);
      setTransitionReason('');
      void loadRecords(null);
    } finally {
      setTransitionSubmitting(false);
    }
  };

  return (
    <Card
      title="Damaged & Defective Stock Quarantine"
      subtitle="Isolated non-sellable inventory. Quarantined items cannot enter POS stock and may only transition to Written Off or Returned to Supplier."
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {(['QUARANTINED', 'WRITTEN_OFF', 'RETURNED_TO_SUPPLIER', ''] as const).map((st) => (
            <button
              key={st || 'ALL'}
              type="button"
              className={`btn ${statusFilter === st ? 'btn-primary' : ''}`}
              onClick={() => setStatusFilter(st)}
            >
              {st === ''
                ? 'All Statuses'
                : st === 'QUARANTINED'
                  ? 'Quarantined'
                  : st === 'WRITTEN_OFF'
                    ? 'Written Off'
                    : 'Returned to Supplier'}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ position: 'relative', flex: 1, minWidth: 220 }}>
            <Search
              size={14}
              style={{ position: 'absolute', left: 10, top: 11, color: 'var(--text-muted)' }}
            />
            <input
              type="text"
              className="input"
              style={{ paddingLeft: 30, width: '100%' }}
              placeholder="Search by SKU, design name, or return no..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <select
            className="input"
            value={conditionFilter}
            onChange={(e) => setConditionFilter(e.target.value as '' | 'DAMAGED' | 'DEFECTIVE')}
          >
            <option value="">All Conditions</option>
            <option value="DAMAGED">DAMAGED</option>
            <option value="DEFECTIVE">DEFECTIVE</option>
          </select>
        </div>

        {error && <div className="alert alert-error">{error}</div>}

        {items.length === 0 ? (
          <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>
            {loading ? 'Loading damaged stock records...' : 'No damaged or defective stock records match this filter.'}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {items.map((rec) => (
              <div
                key={rec.id}
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  padding: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>
                      {rec.variant?.designName ?? 'Item'} · {rec.variant?.sizeName}/{rec.variant?.colorName}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      SKU: {rec.variant?.sku} · Qty: <strong>{rec.quantity}</strong> · Return:{' '}
                      <strong>{rec.returnNo ?? rec.salesReturnId}</strong> · Cost:{' '}
                      {rec.knownCostDisplay}
                      {rec.unknownCostUnits > 0 ? ` (+${rec.unknownCostUnits} unknown)` : ''}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <Badge variant="warning">{rec.condition}</Badge>
                    <Badge
                      variant={
                        rec.status === 'QUARANTINED'
                          ? 'warning'
                          : rec.status === 'WRITTEN_OFF'
                            ? 'danger'
                            : 'accent'
                      }
                    >
                      {rec.status}
                    </Badge>
                  </div>
                </div>

                <div style={{ fontSize: 11, color: 'var(--text-secondary)', background: 'var(--bg-subtle)', padding: 8, borderRadius: 6 }}>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>Transition History</div>
                  {rec.transitions.map((t) => (
                    <div key={t.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <span>
                        {t.fromStatus ? `${t.fromStatus} → ${t.toStatus}` : t.toStatus}:{' '}
                        <em>{t.reason}</em>
                      </span>
                      <span style={{ color: 'var(--text-muted)' }}>
                        {t.actorName} · {new Date(t.transitionedAt).toLocaleString()}
                      </span>
                    </div>
                  ))}
                </div>

                {rec.status === 'QUARANTINED' && (
                  <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        setTransitionReason('');
                        setTransitionError(null);
                        setTransitionTarget({ record: rec, toStatus: 'RETURNED_TO_SUPPLIER' });
                      }}
                    >
                      Return to Supplier
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => {
                        setTransitionReason('');
                        setTransitionError(null);
                        setTransitionTarget({ record: rec, toStatus: 'WRITTEN_OFF' });
                      }}
                    >
                      <AlertTriangle size={13} /> Write Off Loss
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {nextCursor && (
          <div style={{ display: 'flex', justifyContent: 'center' }}>
            <button
              type="button"
              className="btn"
              onClick={() => void loadRecords(nextCursor)}
              disabled={loading}
            >
              {loading ? 'Loading...' : 'Load More'}
            </button>
          </div>
        )}
      </div>

      <Modal
        open={Boolean(transitionTarget)}
        title={
          transitionTarget?.toStatus === 'WRITTEN_OFF'
            ? 'Write Off Quarantined Stock'
            : 'Mark Returned to Supplier'
        }
        onClose={() => setTransitionTarget(null)}
      >
        {transitionTarget && (
          <form
            onSubmit={(e) => void handleConfirmTransition(e)}
            style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
          >
            <div style={{ fontSize: 13 }}>
              Transitioning <strong>{transitionTarget.record.quantity} unit(s)</strong> of{' '}
              <strong>{transitionTarget.record.variant?.sku}</strong> from{' '}
              <strong>QUARANTINED</strong> to <strong>{transitionTarget.toStatus}</strong>. This
              action is permanent and audited.
            </div>
            <div>
              <label style={{ fontSize: 12, fontWeight: 600 }}>Reason (Required)</label>
              <input
                type="text"
                className="input"
                style={{ width: '100%', marginTop: 4 }}
                placeholder="Enter mandatory reason for this transition..."
                value={transitionReason}
                onChange={(e) => setTransitionReason(e.target.value)}
                autoFocus
              />
            </div>
            {transitionError && <div className="alert alert-error">{transitionError}</div>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                className="btn"
                onClick={() => setTransitionTarget(null)}
                disabled={transitionSubmitting}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={transitionSubmitting || !transitionReason.trim()}
              >
                {transitionSubmitting ? 'Saving...' : 'Confirm Transition'}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </Card>
  );
}
