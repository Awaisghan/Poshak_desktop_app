import { HardDrive, LogOut, ShieldCheck } from 'lucide-react';
import { Badge } from '../components/ui/Badge';

interface TopBarProps {
  title: string;
  version?: string;
  offlineReady: boolean;
  userEmail?: string | null;
  onLogout: () => void;
}

export function TopBar({ title, version, offlineReady, userEmail, onLogout }: TopBarProps) {
  return (
    <header className="topbar">
      <h1 className="topbar-title">{title}</h1>
      <div className="topbar-meta">
        <Badge variant={offlineReady ? 'success' : 'warning'}>
          <HardDrive size={12} />
          {offlineReady ? 'Offline Storage Ready' : 'Storage Check Pending'}
        </Badge>
        <Badge variant="neutral">
          <ShieldCheck size={12} />
          {version ? `v${version}` : 'v0.1.0'}
        </Badge>
        {userEmail && <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{userEmail}</span>}
        <button type="button" className="btn" onClick={onLogout} style={{ padding: '4px 10px' }}>
          <LogOut size={13} />
          Logout
        </button>
      </div>
    </header>
  );
}
