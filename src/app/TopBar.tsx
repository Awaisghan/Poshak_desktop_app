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
  const initial = userEmail ? userEmail.trim().charAt(0).toUpperCase() : 'O';

  return (
    <header className="topbar">
      <div className="topbar-left">
        <h1 className="topbar-title">{title}</h1>
      </div>
      <div className="topbar-meta">
        <Badge variant={offlineReady ? 'success' : 'warning'}>
          <HardDrive size={12} />
          {offlineReady ? 'Offline Storage Ready' : 'Storage Check Pending'}
        </Badge>
        <Badge variant="neutral">
          <ShieldCheck size={12} />
          {version ? `v${version}` : 'v0.1.0'}
        </Badge>
        {userEmail && (
          <span className="topbar-user-pill">
            <span className="topbar-user-avatar" aria-hidden="true">
              {initial}
            </span>
            <span>{userEmail}</span>
          </span>
        )}
        <button type="button" className="btn topbar-logout-btn" onClick={onLogout}>
          <LogOut size={13} />
          Logout
        </button>
      </div>
    </header>
  );
}
