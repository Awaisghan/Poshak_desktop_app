import { RefreshCw } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import type { SystemHealth, SystemInfo } from '../../types/ipc';

interface SystemReadinessViewProps {
  info: SystemInfo | null;
  health: SystemHealth | null;
  error: string | null;
  loading: boolean;
  onRefresh: () => void;
}

export function SystemReadinessView({
  info,
  health,
  error,
  loading,
  onRefresh,
}: SystemReadinessViewProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card
        title="Phase 0 — Desktop Foundation & Security Readiness"
        subtitle="Live Electron IPC verification. Business modules and SQLite schema will be added starting in Phase 1."
        actions={
          <button type="button" className="btn" onClick={onRefresh} disabled={loading}>
            <RefreshCw size={14} />
            {loading ? 'Checking...' : 'Re-check'}
          </button>
        }
      >
        {error ? (
          <Badge variant="danger">{error}</Badge>
        ) : (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Badge variant={health?.status === 'ready' ? 'success' : 'warning'}>
              Storage: {health?.status ?? 'checking'}
            </Badge>
            <Badge variant="success">contextIsolation: enabled</Badge>
            <Badge variant="success">nodeIntegration: disabled</Badge>
            <Badge variant="success">sandbox: enabled</Badge>
            <Badge variant={health?.databaseInitialized ? 'success' : 'neutral'}>
              Database: {health?.databaseInitialized ? 'Initialized' : 'Scheduled for Phase 1'}
            </Badge>
          </div>
        )}
      </Card>

      <div className="grid-2">
        <Card title="Application Runtime" subtitle="Reported by Electron main process">
          <table className="kv-table">
            <tbody>
              <tr>
                <th>Application</th>
                <td>{info?.appName ?? '—'}</td>
              </tr>
              <tr>
                <th>Version</th>
                <td className="mono">{info?.version ?? '—'}</td>
              </tr>
              <tr>
                <th>Platform / Arch</th>
                <td className="mono">{info ? `${info.platform} (${info.arch})` : '—'}</td>
              </tr>
              <tr>
                <th>Packaged Build</th>
                <td>{info ? (info.isPackaged ? 'Yes (Production)' : 'No (Development)') : '—'}</td>
              </tr>
            </tbody>
          </table>
        </Card>

        <Card
          title="Offline Data Directories"
          subtitle="Stored in Electron userData (preserved across app updates)"
        >
          <table className="kv-table">
            <tbody>
              <tr>
                <th>Database File</th>
                <td className="mono" style={{ wordBreak: 'break-all' }}>
                  {info?.dbFile ?? '—'}
                </td>
              </tr>
              <tr>
                <th>Backups Folder</th>
                <td className="mono" style={{ wordBreak: 'break-all' }}>
                  {info?.backupsDir ?? '—'}
                </td>
              </tr>
              <tr>
                <th>Images Folder</th>
                <td className="mono" style={{ wordBreak: 'break-all' }}>
                  {info?.imagesDir ?? '—'}
                </td>
              </tr>
              <tr>
                <th>Logs Folder</th>
                <td className="mono" style={{ wordBreak: 'break-all' }}>
                  {info?.logsDir ?? '—'}
                </td>
              </tr>
            </tbody>
          </table>
        </Card>
      </div>
    </div>
  );
}
