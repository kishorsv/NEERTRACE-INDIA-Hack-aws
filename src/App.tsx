import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BarChart3,
  Bell,
  Droplets,
  LogOut,
  Map as MapIcon,
  Menu,
  Moon,
  ShieldCheck,
  Sun,
  User as UserIcon,
  Wrench,
  X,
} from 'lucide-react';
import type { IncidentRecord, NotificationRecord, UserRecord, WaterPoint } from '../shared/types';
import {
  apiFetch,
  clearAuthSession,
  connectRealtimeSocket,
  getStoredToken,
  getStoredUser,
} from './utils/api';
import { BrandMark } from './components/BrandMark';
import { LandingPage } from './components/LandingPage';
import { AuthModal } from './components/AuthModal';
import { DashboardOverview, type OverviewPayload } from './components/DashboardOverview';
import { MysuruMap } from './components/MysuruMap';
import { WaterPointsView } from './components/WaterPointsView';
import { CitizenReportView } from './components/CitizenReportView';
import { FieldWorkerView } from './components/FieldWorkerView';
import { AnalyticsView } from './components/AnalyticsView';
import { AdminConsoleView } from './components/AdminConsoleView';
import { WaterPointDetailDrawer } from './components/WaterPointDetailDrawer';
import { NotificationsDrawer } from './components/NotificationsDrawer';

type WorkspaceTab = 'overview' | 'map' | 'registry' | 'report' | 'field' | 'analytics' | 'admin';

export default function App() {
  const [viewMode, setViewMode] = useState<'landing' | 'workspace'>(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1' || getStoredToken()) return 'workspace';
    return 'landing';
  });

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('overview');
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    return localStorage.getItem('neertrace_theme') === 'dark';
  });

  const [currentUser, setCurrentUser] = useState<UserRecord | null>(() => getStoredUser());
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [notifDrawerOpen, setNotifDrawerOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [selectedWaterPointId, setSelectedWaterPointId] = useState<string | null>(null);
  const [preselectedReportWpId, setPreselectedReportWpId] = useState<string | null>(null);

  const [waterPoints, setWaterPoints] = useState<WaterPoint[]>([]);
  const [incidents, setIncidents] = useState<IncidentRecord[]>([]);
  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [apiHealthy, setApiHealthy] = useState(true);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    localStorage.setItem('neertrace_theme', darkMode ? 'dark' : 'light');
  }, [darkMode]);

  const loadAllData = useCallback(async () => {
    try {
      const [wpRes, incRes, ovRes, notRes, healthRes] = await Promise.all([
        apiFetch<{ waterPoints: WaterPoint[] }>('/api/v1/water-points?limit=100'),
        apiFetch<{ incidents: IncidentRecord[] }>('/api/v1/incidents'),
        apiFetch<OverviewPayload>('/api/v1/analytics/overview'),
        apiFetch<{ notifications: NotificationRecord[] }>('/api/v1/notifications'),
        apiFetch<{ status: string }>('/api/v1/health'),
      ]);
      setWaterPoints(wpRes.waterPoints);
      setIncidents(incRes.incidents);
      setOverview(ovRes);
      setNotifications(notRes.notifications);
      setApiHealthy(healthRes.status === 'HEALTHY');
    } catch {
      setApiHealthy(false);
    }
  }, []);

  useEffect(() => {
    loadAllData();
  }, [loadAllData, currentUser]);

  // Real-time WebSocket synchronization
  useEffect(() => {
    const disconnect = connectRealtimeSocket((event) => {
      if (
        event === 'water_point:updated' ||
        event === 'incident:updated' ||
        event === 'report:created' ||
        event === 'maintenance:updated' ||
        event === 'notification:created' ||
        event === 'system:synced'
      ) {
        loadAllData();
      }
    });
    return disconnect;
  }, [loadAllData]);

  const handleLogout = async () => {
    try {
      await apiFetch('/api/v1/auth/logout', { method: 'POST' });
    } catch {
      // Ignore
    }
    clearAuthSession();
    setCurrentUser(null);
  };

  const unreadCount = notifications.filter((n) => !n.read).length;

  const navItems: Array<{ id: WorkspaceTab; label: string; icon: React.ReactNode }> = [
    { id: 'overview', label: 'Dashboard', icon: <Activity className="w-4 h-4" /> },
    { id: 'map', label: 'Live Map', icon: <MapIcon className="w-4 h-4" /> },
    { id: 'registry', label: 'Water Points', icon: <Droplets className="w-4 h-4" /> },
    { id: 'report', label: 'Report Issue', icon: <Bell className="w-4 h-4" /> },
    { id: 'field', label: 'Field Ops', icon: <Wrench className="w-4 h-4" /> },
    { id: 'analytics', label: 'Analytics', icon: <BarChart3 className="w-4 h-4" /> },
    { id: 'admin', label: 'Governance', icon: <ShieldCheck className="w-4 h-4" /> },
  ];

  if (viewMode === 'landing') {
    return (
      <>
        <LandingPage
          stats={overview ? overview.totals : null}
          onExplorePlatform={() => setViewMode('workspace')}
          onOpenAuth={() => setAuthModalOpen(true)}
        />
        <AuthModal
          open={authModalOpen}
          onClose={() => setAuthModalOpen(false)}
          onSuccess={(user) => {
            setCurrentUser(user);
            setViewMode('workspace');
          }}
        />
      </>
    );
  }

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-60 shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 no-print">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <button
            type="button"
            onClick={() => setViewMode('landing')}
            className="inline-flex items-center gap-2 text-sm font-bold tracking-tight font-display text-slate-900 dark:text-white"
          >
            <BrandMark className="w-5 h-5 text-sky-700 dark:text-sky-400" />
            <span>NEERTRACE INDIA</span>
          </button>
        </div>

        <nav aria-label="Workspace navigation" className="flex-1 p-3 space-y-1">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                activeTab === item.id
                  ? 'bg-sky-50 dark:bg-sky-950/50 text-sky-800 dark:text-sky-300'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <div className="p-4 border-t border-slate-200 dark:border-slate-800 text-xs space-y-2">
          <div className="text-[11px] text-slate-500">Mysuru Pilot · WebSocket Live</div>
          <button
            type="button"
            onClick={() => setViewMode('landing')}
            className="text-xs font-medium text-sky-700 dark:text-sky-400 hover:underline"
          >
            ← Overview Landing Page
          </button>
        </div>
      </aside>

      {/* Mobile Sidebar Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex bg-slate-950/60">
          <div className="w-64 bg-white dark:bg-slate-900 h-full p-4 flex flex-col">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
              <span className="font-bold text-sm font-display">NEERTRACE INDIA</span>
              <button type="button" onClick={() => setMobileMenuOpen(false)} aria-label="Close navigation menu">
                <X className="w-4 h-4" />
              </button>
            </div>
            <nav className="mt-4 space-y-1 flex-1">
              {navItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-xs font-medium rounded-lg ${
                    activeTab === item.id
                      ? 'bg-sky-50 dark:bg-sky-950/50 text-sky-800 dark:text-sky-300'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </button>
              ))}
            </nav>
          </div>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-20 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 lg:px-6 py-3 flex items-center justify-between gap-4 no-print">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-1.5 rounded-lg border border-slate-200 dark:border-slate-700"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
              <span className="hidden sm:inline">NEERTRACE INDIA / Mysuru Pilot / </span>
              <span className="font-semibold text-slate-900 dark:text-white capitalize">
                {navItems.find((n) => n.id === activeTab)?.label}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={() => setNotifDrawerOpen(true)}
              aria-label={`Open notifications (${unreadCount} unread)`}
              className="relative p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Bell className="w-4 h-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 px-1.5 py-0.2 bg-rose-600 text-white text-[10px] font-mono rounded-full">
                  {unreadCount}
                </span>
              )}
            </button>

            {currentUser ? (
              <div className="flex items-center gap-2 pl-2 border-l border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setAuthModalOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  <UserIcon className="w-3.5 h-3.5 text-sky-600" />
                  <span className="max-w-[130px] truncate">{currentUser.name}</span>
                  <span className="hidden sm:inline text-slate-400 font-mono">({currentUser.role})</span>
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  aria-label="Sign out"
                  className="p-2 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className="px-3.5 py-1.5 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 rounded-lg whitespace-nowrap"
              >
                Sign In / Roles
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-6 max-w-[1440px] w-full mx-auto">
          {activeTab === 'overview' && (
            <DashboardOverview
              overview={overview}
              incidents={incidents}
              apiHealthy={apiHealthy}
              currentUser={currentUser}
              onSelectWaterPoint={(id) => setSelectedWaterPointId(id)}
              onNavigateTab={(t) => setActiveTab(t as WorkspaceTab)}
            />
          )}

          {activeTab === 'map' && (
            <MysuruMap
              waterPoints={waterPoints}
              onSelectWaterPoint={(id) => setSelectedWaterPointId(id)}
            />
          )}

          {activeTab === 'registry' && (
            <WaterPointsView
              waterPoints={waterPoints}
              currentUser={currentUser}
              onSelectWaterPoint={(id) => setSelectedWaterPointId(id)}
              onRefresh={loadAllData}
            />
          )}

          {activeTab === 'report' && (
            <CitizenReportView
              waterPoints={waterPoints}
              preselectedWaterPointId={preselectedReportWpId}
              currentUser={currentUser}
              onRequireAuth={() => setAuthModalOpen(true)}
              onReportSubmitted={loadAllData}
            />
          )}

          {activeTab === 'field' && (
            <FieldWorkerView
              waterPoints={waterPoints}
              currentUser={currentUser}
              onRequireAuth={() => setAuthModalOpen(true)}
              onUpdated={loadAllData}
            />
          )}

          {activeTab === 'analytics' && <AnalyticsView />}

          {activeTab === 'admin' && (
            <AdminConsoleView
              currentUser={currentUser}
              incidents={incidents}
              waterPoints={waterPoints}
              onRequireAuth={() => setAuthModalOpen(true)}
              onRefresh={loadAllData}
            />
          )}
        </main>
      </div>

      <WaterPointDetailDrawer
        waterPointId={selectedWaterPointId}
        currentUser={currentUser}
        onClose={() => setSelectedWaterPointId(null)}
        onReportIssue={(wpId) => {
          setSelectedWaterPointId(null);
          setPreselectedReportWpId(wpId);
          setActiveTab('report');
        }}
      />

      <NotificationsDrawer
        open={notifDrawerOpen}
        notifications={notifications}
        currentUser={currentUser}
        onClose={() => setNotifDrawerOpen(false)}
        onMarkedRead={loadAllData}
      />

      <AuthModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onSuccess={(user) => {
          setCurrentUser(user);
          loadAllData();
        }}
      />
    </div>
  );
}
