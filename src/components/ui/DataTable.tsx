import type { ReactNode } from 'react';

export interface ColumnDef<T> {
  key: string;
  header: string;
  width?: string | number;
  render: (row: T) => ReactNode;
}

interface DataTableProps<T> {
  columns: Array<ColumnDef<T>>;
  rows: T[];
  rowKey: (row: T) => string;
  emptyMessage?: string;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
}

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  emptyMessage = 'No records found.',
  hasMore = false,
  loadingMore = false,
  onLoadMore,
}: DataTableProps<T>) {
  if (rows.length === 0) {
    return <p style={{ margin: 0, color: 'var(--text-muted)' }}>{emptyMessage}</p>;
  }

  return (
    <div>
      <div style={{ overflowX: 'auto' }}>
        <table className="kv-table">
          <thead>
            <tr>
              {columns.map((col) => (
                <th key={col.key} style={{ width: col.width }}>
                  {col.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={rowKey(row)}>
                {columns.map((col) => (
                  <td key={col.key}>{col.render(row)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {hasMore && onLoadMore && (
        <div style={{ marginTop: 14 }}>
          <button type="button" className="btn" onClick={onLoadMore} disabled={loadingMore}>
            {loadingMore ? 'Loading...' : 'Load More'}
          </button>
        </div>
      )}
    </div>
  );
}
