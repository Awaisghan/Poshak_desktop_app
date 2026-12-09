import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import type { AuditCursor, AuditLogItem } from '../../types/ipc';

function formatPktTimestamp(iso: string) {
  try {
    return new Intl.DateTimeFormat('en-PK', {
      timeZone: 'Asia/Karachi',
      dateStyle: 'medium',
      timeStyle: 'medium',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function AuditLogsView() {
  const [items, setItems] = useState<AuditLogItem[]>([]);
  const [nextCursor, setNextCursor] = useState<AuditCursor | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchPage = useCallback(async (cursor?: AuditCursor | null) => {
    if (!window.poshak?.audit) {
      return { items: [] as AuditLogItem[], nextCursor: null, error: 'Audit IPC bridge unavailable.' };
    }
    const res = await window.poshak.audit.list({ limit: 25, cursor: cursor ?? null });
    if (!res.ok) {
      return { items: [] as AuditLogItem[], nextCursor: null, error: res.error.message };
    }
    return { items: res.data.items, nextCursor: res.data.nextCursor, error: null };
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchPage(null)
      .then((res) => {
        if (cancelled) return;
        setItems(res.items);
        setNextCursor(res.nextCursor);
        setError(res.error);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to load audit logs.');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [fetchPage]);

  const handleRefresh = async () => {
    setLoading(true);
    setError(null);
    const res = await fetchPage(null);
    setItems(res.items);
    setNextCursor(res.nextCursor);
    setError(res.error);
    setLoading(false);
  };

  const handleLoadMore = async () => {
    if (!nextCursor) return;
    setLoadingMore(true);
    const res = await fetchPage(nextCursor);
    if (res.error) {
      setError(res.error);
    } else {
      setItems((prev) => [...prev, ...res.items]);
      setNextCursor(res.nextCursor);
    }
    setLoadingMore(false);
  };

  return (
    <Card
      title="Audit Logs"
      subtitle="Immutable append-only activity trail (Asia/Karachi local time)."
      actions={
        <button type="button" className="btn" onClick={() => void handleRefresh()} disabled={loading}>
          <RefreshCw size={14} />
          Refresh
        </button>
      }
    >
      {error && (
        <div style={{ marginBottom: 12 }}>
          <Badge variant="danger">{error}</Badge>
        </div>
      )}

      {items.length === 0 && !loading ? (
        <p style={{ margin: 0, color: 'var(--text-muted)' }}>
          No audit log entries recorded yet. Updating settings will record entries here.
        </p>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table className="kv-table">
            <thead>
              <tr>
                <th>Time (PKT)</th>
                <th>Actor</th>
                <th>Action</th>
                <th>Entity</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                    {formatPktTimestamp(item.createdAt)}
                  </td>
                  <td>{item.actorName}</td>
                  <td>
                    <Badge variant="accent">{item.action}</Badge>
                  </td>
                  <td className="mono">
                    {item.entityType}
                    {item.entityId ? `:${item.entityId}` : ''}
                  </td>
                  <td className="mono" style={{ fontSize: 12, maxWidth: 360, wordBreak: 'break-word' }}>
                    {item.afterJson ?? item.beforeJson ?? '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {nextCursor && (
        <div style={{ marginTop: 14 }}>
          <button
            type="button"
            className="btn"
            onClick={() => void handleLoadMore()}
            disabled={loadingMore}
          >
            {loadingMore ? 'Loading...' : 'Load Older Entries'}
          </button>
        </div>
      )}
    </Card>
  );
}
