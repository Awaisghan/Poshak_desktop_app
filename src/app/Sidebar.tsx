import { Badge } from '../components/ui/Badge';
import { NAV_GROUPS, type ModuleId } from './navConfig';

interface SidebarProps {
  activeModule: ModuleId;
  onSelect: (id: ModuleId) => void;
}

export function Sidebar({ activeModule, onSelect }: SidebarProps) {
  return (
    <aside className="sidebar" aria-label="Primary navigation">
      <div className="sidebar-brand">
        <div>
          <span className="sidebar-brand-title">POSHAK</span>
          <span className="sidebar-brand-sub">Ready-Made Suit Shop</span>
        </div>
        <Badge variant="accent">Offline</Badge>
      </div>

      <nav className="sidebar-nav">
        {NAV_GROUPS.map((group) => (
          <div key={group.label} className="nav-group">
            <div className="nav-group-label">{group.label}</div>
            {group.items.map((item) => {
              const Icon = item.icon;
              const isActive = item.id === activeModule;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`nav-item ${isActive ? 'active' : ''}`}
                  onClick={() => onSelect(item.id)}
                >
                  <span className="nav-item-left">
                    <Icon size={16} strokeWidth={1.9} />
                    <span className="nav-item-label">{item.label}</span>
                  </span>
                  {!item.ready && <Badge variant="neutral">P{item.phase}</Badge>}
                </button>
              );
            })}
          </div>
        ))}
      </nav>
    </aside>
  );
}
