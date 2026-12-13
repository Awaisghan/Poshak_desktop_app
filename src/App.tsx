import { useCallback, useEffect, useState } from 'react';
import { Layout } from './app/Layout';
import { ALL_NAV_ITEMS, type ModuleId } from './app/navConfig';
import { Badge } from './components/ui/Badge';
import { Card } from './components/ui/Card';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { AuditLogsView } from './features/audit/AuditLogsView';
import { LoginView } from './features/auth/LoginView';
import { SetupOwnerView } from './features/auth/SetupOwnerView';
import { ProductsWorkspace } from './features/products/ProductsWorkspace';
import { BarcodesWorkspace } from './features/barcodes/BarcodesWorkspace';
import { InventoryWorkspace } from './features/inventory/InventoryWorkspace';
import { SuppliersView } from './features/suppliers/SuppliersView';
import { PurchasesWorkspace } from './features/purchases/PurchasesWorkspace';
import { PosWorkspace } from './features/pos/PosWorkspace';
import { ReturnsWorkspace } from './features/returns/ReturnsWorkspace';
import { CustomersWorkspace } from './features/customers/CustomersWorkspace';
import { CashWorkspace } from './features/cash/CashWorkspace';
import { ExpensesWorkspace } from './features/expenses/ExpensesWorkspace';
import { DashboardWorkspace } from './features/dashboard/DashboardWorkspace';
import { ProfitLossView } from './features/reports/ProfitLossView';
import { StockReportsView } from './features/reports/StockReportsView';
import { BackupsWorkspace } from './features/backups/BackupsWorkspace';
import { SettingsView } from './features/settings/SettingsView';
import type { AuthStatus, SystemHealth, SystemInfo } from './types/ipc';

export function App() {
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [activeModule, setActiveModule] = useState<ModuleId>('dashboard');
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [health, setHealth] = useState<SystemHealth | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(false);

  const fetchAuthStatus = useCallback(async () => {
    if (!window.poshak?.auth) {
      return {
        status: null as AuthStatus | null,
        error: 'Electron IPC bridge is unavailable. Launch inside Electron desktop window.',
      };
    }
    const res = await window.poshak.auth.getStatus();
    if (!res.ok) {
      return { status: null, error: res.error.message };
    }
    return { status: res.data, error: null };
  }, []);

  const fetchSystemStatus = useCallback(async () => {
    if (!window.poshak?.system) {
      return {
        info: null,
        health: null,
        error: 'Electron IPC bridge is unavailable.',
      };
    }

    const [infoRes, healthRes] = await Promise.all([
      window.poshak.system.getInfo(),
      window.poshak.system.healthCheck(),
    ]);

    return {
      info: infoRes.ok ? infoRes.data : null,
      health: healthRes.ok ? healthRes.data : null,
      error: !infoRes.ok
        ? infoRes.error.message
        : !healthRes.ok
          ? healthRes.error.message
          : null,
    };
  }, []);

  const refreshAuthAndSystem = useCallback(async () => {
    const authRes = await fetchAuthStatus();
    setAuthStatus(authRes.status);
    setAuthError(authRes.error);

    if (authRes.status?.authenticated) {
      setLoading(true);
      const sysRes = await fetchSystemStatus();
      setInfo(sysRes.info);
      setHealth(sysRes.health);
      setError(sysRes.error);
      setLoading(false);
    } else {
      setInfo(null);
      setHealth(null);
    }
  }, [fetchAuthStatus, fetchSystemStatus]);

  useEffect(() => {
    let cancelled = false;
    fetchAuthStatus()
      .then(async (authRes) => {
        if (cancelled) return;
        setAuthStatus(authRes.status);
        setAuthError(authRes.error);

        if (authRes.status?.authenticated) {
          const sysRes = await fetchSystemStatus();
          if (cancelled) return;
          setInfo(sysRes.info);
          setHealth(sysRes.health);
          setError(sysRes.error);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setAuthError(err instanceof Error ? err.message : 'Failed to check authentication.');
      });
    return () => {
      cancelled = true;
    };
  }, [fetchAuthStatus, fetchSystemStatus]);

  const handleRefreshSystem = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchSystemStatus();
      setInfo(res.info);
      setHealth(res.health);
      setError(res.error);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to query system status.');
    } finally {
      setLoading(false);
    }
  }, [fetchSystemStatus]);

  const handleLogout = useCallback(async () => {
    if (!window.poshak?.auth) return;
    await window.poshak.auth.logout();
    setInfo(null);
    setHealth(null);
    setActiveModule('dashboard');
    await refreshAuthAndSystem();
  }, [refreshAuthAndSystem]);

  if (authError) {
    return (
      <div style={{ padding: 32, maxWidth: 520, margin: '64px auto' }}>
        <Card title="POSHAK Startup Error">
          <Badge variant="danger">{authError}</Badge>
        </Card>
      </div>
    );
  }

  if (!authStatus) {
    return (
      <div style={{ padding: 32, maxWidth: 420, margin: '64px auto' }}>
        <Card title="POSHAK">
          <p style={{ margin: 0, color: 'var(--text-muted)' }}>Checking security status...</p>
        </Card>
      </div>
    );
  }

  if (!authStatus.isSetupComplete) {
    return (
      <ErrorBoundary>
        <SetupOwnerView onSuccess={() => void refreshAuthAndSystem()} />
      </ErrorBoundary>
    );
  }

  if (!authStatus.authenticated) {
    return (
      <ErrorBoundary>
        <LoginView onSuccess={() => void refreshAuthAndSystem()} />
      </ErrorBoundary>
    );
  }

  const activeNav = ALL_NAV_ITEMS.find((item) => item.id === activeModule) ?? ALL_NAV_ITEMS[0];

  return (
    <ErrorBoundary>
      <Layout
        activeModule={activeModule}
        activeTitle={activeNav.label}
        onSelectModule={setActiveModule}
        version={info?.version}
        offlineReady={health?.status === 'ready'}
        userEmail={authStatus.user?.email}
        onLogout={() => void handleLogout()}
      >
        {activeModule === 'dashboard' ? (
          <DashboardWorkspace
            info={info}
            health={health}
            systemError={error}
            systemLoading={loading}
            onRefreshSystem={() => void handleRefreshSystem()}
            onNavigate={setActiveModule}
          />
        ) : activeModule === 'products' ? (
          <ProductsWorkspace />
        ) : activeModule === 'barcodes' ? (
          <BarcodesWorkspace />
        ) : activeModule === 'inventory' ? (
          <InventoryWorkspace />
        ) : activeModule === 'suppliers' ? (
          <SuppliersView />
        ) : activeModule === 'purchases' ? (
          <PurchasesWorkspace />
        ) : activeModule === 'pos' ? (
          <PosWorkspace />
        ) : activeModule === 'returns' ? (
          <ReturnsWorkspace />
        ) : activeModule === 'customers' ? (
          <CustomersWorkspace />
        ) : activeModule === 'cash' ? (
          <CashWorkspace />
        ) : activeModule === 'expenses' ? (
          <ExpensesWorkspace />
        ) : activeModule === 'reports-pl' ? (
          <ProfitLossView />
        ) : activeModule === 'reports-stock' ? (
          <StockReportsView />
        ) : activeModule === 'backups' ? (
          <BackupsWorkspace onRestored={() => void refreshAuthAndSystem()} />
        ) : activeModule === 'settings' ? (
          <SettingsView onPasswordChanged={() => void refreshAuthAndSystem()} />
        ) : activeModule === 'audit' ? (
          <AuditLogsView />
        ) : (
          <Card
            title={activeNav.label}
            subtitle="This module is scheduled in the approved phase roadmap."
            actions={<Badge variant="accent">Planned — Phase {activeNav.phase}</Badge>}
          >
            <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
              No mock or placeholder business data is shown here. This module will be implemented
              with full SQLite persistence, validation, and tests in Phase {activeNav.phase}.
            </p>
          </Card>
        )}
      </Layout>
    </ErrorBoundary>
  );
}

export default App;
