import { useCallback, useEffect, useState } from 'react';
import { AccountSettingsModal } from './components/AccountSettingsModal';
import { AdminConsoleView } from './components/AdminConsoleView';
import { AppShell, type NavTab } from './components/AppShell';
import { ArchitectureDocsView } from './components/ArchitectureDocsView';
import { DashboardView } from './components/DashboardView';
import { GateCheckInView } from './components/GateCheckInView';
import { HostPortalView } from './components/HostPortalView';
import { LoginView } from './components/LoginView';
import { RequestFormModal } from './components/RequestFormModal';
import { RequestsListView } from './components/RequestsListView';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { apiFetch, setSessionToken } from './lib/apiClient';
import {
  cacheAnalytics,
  cacheRequests,
  getCachedAnalytics,
  getCachedRequests,
  getOfflineQueue,
  syncOfflineQueue,
} from './lib/offlineStore';
import type {
  AnalyticsData,
  HostOption,
  NotificationItem,
  User,
  VisitorRequest,
} from './types';

export default function App() {
  const isOnline = useOnlineStatus();
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('hub_plant_theme') || localStorage.getItem('hpsl_theme');
    return saved === 'dark' ? 'dark' : 'light';
  });

  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [globalSearch, setGlobalSearch] = useState('');
  const [newRequestOpen, setNewRequestOpen] = useState(false);
  const [accountSettingsOpen, setAccountSettingsOpen] = useState(false);

  const [requests, setRequests] = useState<VisitorRequest[]>(() => getCachedRequests());
  const [analytics, setAnalytics] = useState<AnalyticsData | null>(() => getCachedAnalytics());
  const [hosts, setHosts] = useState<HostOption[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [outbox, setOutbox] = useState<NotificationItem[]>([]);
  const [loadingData, setLoadingData] = useState(false);

  const [selectedRequest, setSelectedRequest] = useState<VisitorRequest | null>(null);
  const [gateTargetRequest, setGateTargetRequest] = useState<VisitorRequest | null>(null);
  const [pendingSyncCount, setPendingSyncCount] = useState(() => getOfflineQueue().length);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    localStorage.setItem('hub_plant_theme', theme);
  }, [theme]);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 4000);
  }, []);

  const refreshData = useCallback(async () => {
    if (!user) return;
    setLoadingData(true);
    try {
      const reqRes = await apiFetch('/api/requests?limit=200');
      if (reqRes.status === 401) {
        setSessionToken(null);
        setUser(null);
        return;
      }
      if (reqRes.ok) {
        const d = await reqRes.json();
        setRequests(d.requests || []);
        cacheRequests(d.requests || []);
      }

      const anaRes = await apiFetch('/api/analytics');
      if (anaRes.ok) {
        const a = await anaRes.json();
        setAnalytics(a);
        cacheAnalytics(a);
      }

      const notifRes = await apiFetch('/api/notifications');
      if (notifRes.ok) {
        const n = await notifRes.json();
        setNotifications(n.notifications || []);
        setOutbox(n.outbox || []);
      }

      const hostRes = await apiFetch('/api/hosts');
      if (hostRes.ok) {
        const h = await hostRes.json();
        setHosts(h.hosts || []);
      }
    } catch {
      setRequests(getCachedRequests());
      setAnalytics(getCachedAnalytics());
    } finally {
      setLoadingData(false);
    }
  }, [user]);

  // Verify existing session on mount
  useEffect(() => {
    apiFetch('/api/auth/me')
      .then(async (res) => {
        if (res.ok) {
          const data = await res.json();
          if (data.token) setSessionToken(data.token);
          setUser(data.user);
        }
      })
      .catch(() => {
        // Offline check
      })
      .finally(() => setAuthChecked(true));
  }, []);

  // Load operational data after sign-in + poll every 25s
  useEffect(() => {
    if (!user) return;
    void refreshData();
    const interval = setInterval(() => {
      if (navigator.onLine) void refreshData();
    }, 25000);
    return () => clearInterval(interval);
  }, [user, refreshData]);

  // Refresh hosts list when opening RequestFormModal so newly added hosts appear immediately
  const handleOpenNewRequest = async () => {
    setNewRequestOpen(true);
    try {
      const hostRes = await apiFetch('/api/hosts');
      if (hostRes.ok) {
        const h = await hostRes.json();
        setHosts(h.hosts || []);
      }
    } catch {
      // keep cached hosts
    }
  };

  // Auto-sync offline queue when connectivity returns
  const handleSyncNow = useCallback(async () => {
    const result = await syncOfflineQueue();
    setPendingSyncCount(result.remainingCount);
    if (result.syncedCount > 0) {
      showToast(`Synchronized ${result.syncedCount} offline record(s) with local plant server.`);
      void refreshData();
    }
  }, [refreshData, showToast]);

  useEffect(() => {
    if (isOnline && user && getOfflineQueue().length > 0) {
      void handleSyncNow();
    }
  }, [isOnline, user, handleSyncNow]);

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore offline logout
    }
    setSessionToken(null);
    setUser(null);
    setRequests([]);
    setAnalytics(null);
    setNotifications([]);
    setOutbox([]);
    setHosts([]);
    setSelectedRequest(null);
    setGateTargetRequest(null);
    setActiveTab('dashboard');
  };

  const handleMarkRead = async (id: number) => {
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, is_read: 1 } : n)));
    try {
      await apiFetch(`/api/notifications/${id}/read`, { method: 'POST' });
    } catch {
      // ignore offline
    }
  };

  const handleMarkAllRead = async () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, is_read: 1 })));
    try {
      await apiFetch('/api/notifications/read-all', { method: 'POST' });
    } catch {
      // ignore offline
    }
  };

  if (!authChecked) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 text-sm">
        Initializing Hub Plant Access Security...
      </div>
    );
  }

  if (!user) {
    return (
      <LoginView
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onLoginSuccess={(loggedInUser) => {
          setUser(loggedInUser);
          setActiveTab('dashboard');
        }}
      />
    );
  }

  return (
    <AppShell
      user={user}
      activeTab={activeTab}
      onSelectTab={setActiveTab}
      globalSearch={globalSearch}
      onGlobalSearchChange={setGlobalSearch}
      onOpenNewRequest={handleOpenNewRequest}
      onOpenAccountSettings={() => setAccountSettingsOpen(true)}
      onLogout={handleLogout}
      theme={theme}
      onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
      notifications={notifications}
      onMarkAllRead={handleMarkAllRead}
      onMarkRead={handleMarkRead}
      isOnline={isOnline}
      pendingSyncCount={pendingSyncCount}
      onManualSync={handleSyncNow}
    >
      {toastMsg && (
        <div
          role="status"
          className="no-print mb-4 rounded-lg border border-emerald-300 bg-emerald-50 dark:bg-emerald-950/60 dark:border-emerald-800 px-4 py-2.5 text-xs font-medium text-emerald-800 dark:text-emerald-200"
        >
          {toastMsg}
        </div>
      )}

      {activeTab === 'dashboard' && (
        <DashboardView
          user={user}
          analytics={analytics}
          requests={requests}
          loading={loadingData}
          onNavigate={setActiveTab}
          onSelectRequest={(req) => {
            setSelectedRequest(req);
            setActiveTab('requests');
          }}
        />
      )}

      {activeTab === 'requests' && (
        <RequestsListView
          user={user}
          requests={requests}
          globalSearch={globalSearch}
          selectedRequest={selectedRequest}
          onSelectRequest={setSelectedRequest}
          onRefresh={refreshData}
          onOpenGatePass={(req) => {
            setGateTargetRequest(req);
            setActiveTab('gate');
          }}
        />
      )}

      {activeTab === 'gate' && user.permissions.includes('gate:checkin') && (
        <GateCheckInView
          requests={requests}
          initialRequest={gateTargetRequest}
          onRefresh={refreshData}
        />
      )}

      {activeTab === 'host' && user.permissions.includes('host:confirm') && (
        <HostPortalView
          user={user}
          requests={requests}
          analytics={analytics}
          isOnline={isOnline}
          onRefresh={() => {
            setPendingSyncCount(getOfflineQueue().length);
            void refreshData();
          }}
        />
      )}

      {activeTab === 'admin' &&
        (user.permissions.includes('admin:users') ||
          user.permissions.includes('admin:audit') ||
          user.permissions.includes('admin:config') ||
          user.permissions.includes('admin:backup')) && <AdminConsoleView outbox={outbox} currentUser={user} />}

      {activeTab === 'docs' && <ArchitectureDocsView />}

      {((activeTab === 'gate' && !user.permissions.includes('gate:checkin')) ||
        (activeTab === 'host' && !user.permissions.includes('host:confirm')) ||
        (activeTab === 'admin' &&
          !user.permissions.includes('admin:users') &&
          !user.permissions.includes('admin:audit') &&
          !user.permissions.includes('admin:config') &&
          !user.permissions.includes('admin:backup'))) && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-800 p-6 text-sm text-amber-900 dark:text-amber-200">
          Your current role ({user.role_name}) does not have permission to access this module.
        </div>
      )}

      <RequestFormModal
        isOpen={newRequestOpen}
        onClose={() => setNewRequestOpen(false)}
        user={user}
        hosts={hosts}
        isOnline={isOnline}
        onSubmitted={(offlineQueued) => {
          setPendingSyncCount(getOfflineQueue().length);
          if (offlineQueued) {
            showToast('Offline Mode: Request saved locally and queued for automatic synchronization.');
          } else {
            showToast('Visitor request submitted and saved to Excel database.');
            void refreshData();
          }
        }}
      />

      <AccountSettingsModal
        isOpen={accountSettingsOpen}
        onClose={() => setAccountSettingsOpen(false)}
        user={user}
        onUpdated={(updatedUser) => {
          setUser(updatedUser);
          showToast('Account ID / password updated successfully.');
        }}
      />
    </AppShell>
  );
}
