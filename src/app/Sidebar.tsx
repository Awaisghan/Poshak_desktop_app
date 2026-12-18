import { NAV_GROUPS, type ModuleId } from './navConfig';

interface SidebarProps {
  activeModule: ModuleId;
  onSelect: (id: ModuleId) => void;
}

export function Sidebar({ activeModule, onSelect }: SidebarProps) {
  return (
    <aside className="sidebar" aria-label="Primary navigation">
      <div className="sidebar-brand">
        <div className="sidebar-brand-identity">
          <div className="sidebar-brand-mark" aria-hidden="true">
            <svg width="26" height="22" viewBox="0 0 220 96" fill="none" xmlns="http://www.w3.org/2000/svg">
              <defs>
                <linearGradient id="sbHangerGold" x1="25" y1="8" x2="195" y2="86" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#FFE07A" />
                  <stop offset="50%" stopColor="#F5B800" />
                  <stop offset="100%" stopColor="#D68600" />
                </linearGradient>
              </defs>
              <path
                d="M103 22C103 14.8 108.8 9 116 9C123.2 9 129 14.8 129 21.5C129 27.5 124.2 31.5 117.5 34.2L114 35.8V42"
                stroke="url(#sbHangerGold)"
                strokeWidth="10"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M114 40L30 78C25.5 80 26.8 87 32.5 85.6C68 77 114 72.5 187.5 86C193 87 194.5 80 189.5 77.6L114 40Z"
                stroke="url(#sbHangerGold)"
                strokeWidth="10"
                strokeLinejoin="round"
                fill="none"
              />
            </svg>
          </div>
          <div>
            <span className="sidebar-brand-title">PoShak</span>
            <span className="sidebar-brand-sub">Ready-Made Suit Shop</span>
          </div>
        </div>
        <span className="sidebar-offline-pill">Offline</span>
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
                    <Icon size={16} strokeWidth={isActive ? 2.2 : 1.85} />
                    <span className="nav-item-label">{item.label}</span>
                  </span>
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="sidebar-dev-footer">
        <div className="sidebar-dev-credit">
          <span className="dev-white">Developed by </span>
          <span className="dev-red">Awais Ghani</span>
        </div>
        <div className="sidebar-dev-url">www.codxpy.com</div>
      </div>
    </aside>
  );
}
