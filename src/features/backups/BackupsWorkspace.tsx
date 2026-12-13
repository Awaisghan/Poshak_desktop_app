import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  DatabaseBackup,
  Download,
  FolderOpen,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { DataTable, type ColumnDef } from '../../components/ui/DataTable';
import type { BackupItem, BackupListResult, BackupVerifyResult } from '../../types/ipc';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function BackupsWorkspace({ onRestored }: { onRestored?: () => void }) {
  const [data, setData] = useState<BackupListResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [busyName, setBusyName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [verifyMap, setVerifyMap] = useState<Record<string, BackupVerifyResult>>({});

  // Restore confirmation dialog state
  const [restoreTarget, setRestoreTarget] = useState<BackupItem | null>(null);
  const [restorePassword, setRestorePassword] = useState('');
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  // Delete confirmation state
  const [deleteTarget, setDeleteTarget] = useState<BackupItem | null>(null);

  const loadBackups = useCallback(async () => {
    if (!window.poshak?.backups) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await window.poshak.backups.list();
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setData(res.data);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadBackups();
    }, 0);
    return () => clearTimeout(t);
  }, [loadBackups]);

  const handleCreateBackup = async () => {
    if (!window.poshak?.backups || creating) return;
    setCreating(true);
    setError(null);
    setBanner(null);
    try {
      const res = await window.poshak.backups.create();
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setBanner(
        `Verified full workspace backup "${res.data.name}" created (${formatBytes(res.data.sizeBytes)}).`,
      );
      await loadBackups();
    } finally {
      setCreating(false);
    }
  };

  const handleVerify = async (item: BackupItem) => {
    if (!window.poshak?.backups || busyName) return;
    setBusyName(item.name);
    setError(null);
    setBanner(null);
    try {
      const res = await window.poshak.backups.verify({ name: item.name });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setVerifyMap((prev) => ({ ...prev, [item.name]: res.data }));
      if (res.data.valid) {
        setBanner(`Verified "${item.name}": ${res.data.message}`);
      } else {
        setError(`Verification FAILED for "${item.name}": ${res.data.message}`);
      }
    } finally {
      setBusyName(null);
    }
  };

  const handleExport = async (item: BackupItem) => {
    if (!window.poshak?.backups || busyName) return;
    setBusyName(item.name);
    setError(null);
    setBanner(null);
    try {
      const res = await window.poshak.backups.exportToFolder({ name: item.name });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      if (!res.data.cancelled && res.data.exportedPath) {
        setBanner(`Exported verified backup to: ${res.data.exportedPath}`);
      }
    } finally {
      setBusyName(null);
    }
  };

  const handleOpenFolder = async () => {
    if (!window.poshak?.backups) return;
    setError(null);
    const res = await window.poshak.backups.openFolder();
    if (!res.ok) {
      setError(res.error.message);
    } else if (!res.data.opened && res.data.error) {
      setError(res.data.error);
    }
  };

  const handleConfirmRestore = async () => {
    if (!window.poshak?.backups || !restoreTarget || restoring) return;
    if (!restorePassword) {
      setRestoreError('Please enter your owner password to confirm restore.');
      return;
    }
    setRestoring(true);
    setRestoreError(null);
    try {
      const res = await window.poshak.backups.restore({
        name: restoreTarget.name,
        password: restorePassword,
      });
      if (!res.ok) {
        setRestoreError(res.error.message);
        return;
      }
      setRestoreTarget(null);
      setRestorePassword('');
      onRestored?.();
    } finally {
      setRestoring(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!window.poshak?.backups || !deleteTarget) return;
    const name = deleteTarget.name;
    setDeleteTarget(null);
    setBusyName(name);
    setError(null);
    setBanner(null);
    try {
      const res = await window.poshak.backups.delete({ name });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setBanner(`Deleted backup "${name}".`);
      await loadBackups();
    } finally {
      setBusyName(null);
    }
  };

  const columns: ColumnDef<BackupItem>[] = [
    {
      key: 'name',
      header: 'Backup Name',
      render: (b) => {
        const v = verifyMap[b.name];
        return (
          <div>
            <strong style={{ fontFamily: 'monospace', fontSize: 12 }}>{b.name}</strong>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              {new Date(b.createdAt).toLocaleString()}
              {b.appVersion ? ` · v${b.appVersion}` : ''}
            </div>
            {v && (
              <div
                style={{
                  fontSize: 11,
                  marginTop: 2,
                  color: v.valid ? 'var(--success)' : 'var(--danger)',
                }}
              >
                {v.valid ? '✓ Verified OK' : `✗ Failed: ${v.message}`}
              </div>
            )}
          </div>
        );
      },
    },
    {
      key: 'kind',
      header: 'Type',
      render: (b) => (
        <Badge variant={b.kind === 'WORKSPACE_BUNDLE' ? 'accent' : 'neutral'}>
          {b.kind === 'WORKSPACE_BUNDLE' ? 'Full Workspace' : 'SQLite Snapshot'}
        </Badge>
      ),
    },
    {
      key: 'size',
      header: 'Size & Images',
      render: (b) => (
        <div style={{ fontSize: 12 }}>
          <strong>{formatBytes(b.sizeBytes)}</strong>
          {b.kind === 'WORKSPACE_BUNDLE' && (
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              {b.imageCount} image(s)
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (b) => (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn"
            style={{ padding: '4px 8px', fontSize: 12 }}
            disabled={busyName === b.name}
            onClick={() => void handleVerify(b)}
            title="Run SQLite integrity check & SHA-256 verification"
          >
            <ShieldCheck size={13} /> Verify
          </button>
          <button
            type="button"
            className="btn"
            style={{ padding: '4px 8px', fontSize: 12 }}
            disabled={busyName === b.name}
            onClick={() => void handleExport(b)}
            title="Copy verified backup to USB drive or another folder"
          >
            <Download size={13} /> Export to USB
          </button>
          <button
            type="button"
            className="btn"
            style={{ padding: '4px 8px', fontSize: 12, color: 'var(--warning)' }}
            disabled={busyName === b.name}
            onClick={() => {
              setRestoreTarget(b);
              setRestorePassword('');
              setRestoreError(null);
            }}
          >
            <RotateCcw size={13} /> Restore
          </button>
          <button
            type="button"
            className="btn"
            style={{ padding: '4px 8px', fontSize: 12, color: 'var(--danger)' }}
            disabled={busyName === b.name}
            onClick={() => setDeleteTarget(b)}
          >
            <Trash2 size={13} />
          </button>
        </div>
      ),
    },
  ];

  const latestBackup = data?.items[0] ?? null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Card
        title="Local Backups & Safe Restore"
        subtitle="Create verified offline backups of your entire POSHAK database and product images, export copies to USB, or safely restore with automatic pre-restore snapshots."
        actions={
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn" disabled={loading} onClick={() => void loadBackups()}>
              <RefreshCw size={14} /> Refresh
            </button>
            <button type="button" className="btn" onClick={() => void handleOpenFolder()}>
              <FolderOpen size={14} /> Open Backup Folder
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={creating}
              onClick={() => void handleCreateBackup()}
            >
              <DatabaseBackup size={14} /> {creating ? 'Creating Backup...' : 'Create Backup Now'}
            </button>
          </div>
        }
      >
        {error && <div className="alert alert-error">{error}</div>}
        {banner && <div className="alert alert-success">{banner}</div>}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10, marginBottom: 14 }}>
          <Card title="Active Database Size">
            <div style={{ fontSize: 20, fontWeight: 700 }}>
              {formatBytes(data?.currentDbSizeBytes ?? 0)}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              SQLite WAL · Online safe backup
            </div>
          </Card>
          <Card title="Saved Backups">
            <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--accent)' }}>
              {data?.items.length ?? 0}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              Includes full workspace &amp; pre-migration snapshots
            </div>
          </Card>
          <Card title="Latest Backup">
            <div style={{ fontSize: 14, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
              {latestBackup ? (
                <>
                  <CheckCircle2 size={16} color="var(--success)" />
                  {new Date(latestBackup.createdAt).toLocaleDateString()}
                </>
              ) : (
                <span style={{ color: 'var(--warning)' }}>No backup yet</span>
              )}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              {latestBackup ? new Date(latestBackup.createdAt).toLocaleTimeString() : 'Click Create Backup Now'}
            </div>
          </Card>
        </div>

        {data?.backupsDir && (
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 10 }}>
            <strong>Backup Folder:</strong>{' '}
            <span style={{ fontFamily: 'monospace' }}>{data.backupsDir}</span>
          </div>
        )}

        <DataTable
          columns={columns}
          rows={data?.items ?? []}
          rowKey={(b) => b.name}
          emptyMessage={
            loading
              ? 'Loading local backups...'
              : 'No backups found yet. Click "Create Backup Now" to save your first verified backup.'
          }
        />
      </Card>

      {/* Restore Confirmation Dialog */}
      {restoreTarget && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 50,
            padding: 16,
          }}
        >
          <div style={{ maxWidth: 460, width: '100%' }}>
            <Card
              title="Confirm Safe Backup Restore"
              subtitle={`Restore "${restoreTarget.name}" (${restoreTarget.kind === 'WORKSPACE_BUNDLE' ? 'Full Workspace' : 'SQLite Snapshot'})`}
            >
              <div className="alert alert-warning" style={{ fontSize: 12, marginBottom: 12 }}>
                <strong>Important:</strong> Restoring will replace the current active database with this
                backup. POSHAK will automatically take a safety snapshot of your current database first,
                and you will be asked to log in again after restore completes.
              </div>
              {restoreError && <div className="alert alert-error">{restoreError}</div>}
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                Owner Password (Required)
              </label>
              <input
                type="password"
                className="input"
                style={{ width: '100%', marginBottom: 14 }}
                placeholder="Enter your owner password"
                value={restorePassword}
                onChange={(e) => setRestorePassword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleConfirmRestore();
                }}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button
                  type="button"
                  className="btn"
                  disabled={restoring}
                  onClick={() => setRestoreTarget(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={restoring}
                  onClick={() => void handleConfirmRestore()}
                >
                  {restoring ? 'Restoring...' : 'Confirm & Restore'}
                </button>
              </div>
            </Card>
          </div>
        </div>
      )}

      {/* Delete Confirmation Dialog */}
      {deleteTarget && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 50,
            padding: 16,
          }}
        >
          <div style={{ maxWidth: 420, width: '100%' }}>
            <Card title="Delete Local Backup">
              <p style={{ fontSize: 13, marginTop: 0 }}>
                Are you sure you want to permanently delete backup{' '}
                <strong style={{ fontFamily: 'monospace' }}>{deleteTarget.name}</strong>? This does not
                affect your active shop database.
              </p>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn" onClick={() => setDeleteTarget(null)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn"
                  style={{ background: 'var(--danger)', color: '#fff', borderColor: 'var(--danger)' }}
                  onClick={() => void handleConfirmDelete()}
                >
                  Delete Backup
                </button>
              </div>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
