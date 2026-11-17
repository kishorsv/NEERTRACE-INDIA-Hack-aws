import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bell,
  Droplets,
  LogOut,
  Map as MapIcon,
  Menu,
  Moon,
  Radio,
  ShieldCheck,
  Sun,
  User as UserIcon,
  Wrench,
  X,
} from 'lucide-react';
import type {
  IncidentRecord,
  NotificationRecord,
  ProximityAlertMatch,
  UserRecord,
  WaterPoint,
} from '../shared/types';
import {
  apiFetch,
  clearAuthSession,
  connectRealtimeSocket,
  getStoredToken,
  getStoredUser,
} from './utils/api';
import {
  WifiOff,
  RefreshCw,
} from 'lucide-react';
import {
  cacheWaterPointsSnapshot,
  getCachedWaterPointsSnapshot,
  listPendingSubmissions,
  syncPendingSubmissions,
} from './utils/offlineDb';
import {
  getBrowserNotificationPermission,
  loadProximityGuardState,
  registerProximityServiceWorker,
  runProximityCheckAtCoords,
  saveProximityGuardState,
  type ProximityGuardState,
} from './utils/proximityMonitor';
import { BrandMark } from './components/BrandMark';
import { LandingPage } from './components/LandingPage';
import { AuthModal } from './components/AuthModal';
import { DashboardOverview, type OverviewPayload } from './components/DashboardOverview';

const MysuruMap = React.lazy(() => import('./components/MysuruMap').then((m) => ({ default: m.MysuruMap })));
const WaterPointsView = React.lazy(() => import('./components/WaterPointsView').then((m) => ({ default: m.WaterPointsView })));
const CitizenReportView = React.lazy(() => import('./components/CitizenReportView').then((m) => ({ default: m.CitizenReportView })));
const FieldWorkerView = React.lazy(() => import('./components/FieldWorkerView').then((m) => ({ default: m.FieldWorkerView })));
const AnalyticsView = React.lazy(() => import('./components/AnalyticsView').then((m) => ({ default: m.AnalyticsView })));
const AdminConsoleView = React.lazy(() => import('./components/AdminConsoleView').then((m) => ({ default: m.AdminConsoleView })));
const WaterPointDetailDrawer = React.lazy(() =>
  import('./components/WaterPointDetailDrawer').then((m) => ({ default: m.WaterPointDetailDrawer }))
);
const NotificationsDrawer = React.lazy(() =>
  import('./components/NotificationsDrawer').then((m) => ({ default: m.NotificationsDrawer }))
);

function WorkspaceSkeleton() {
  return (
    <div className="space-y-4 animate-pulse" aria-busy="true" aria-label="Loading view">
      <div className="h-8 w-56 rounded-lg bg-slate-200 dark:bg-slate-800" />
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="h-28 rounded-xl bg-slate-200 dark:bg-slate-800" />
        <div className="h-28 rounded-xl bg-slate-200 dark:bg-slate-800" />
        <div className="h-28 rounded-xl bg-slate-200 dark:bg-slate-800" />
      </div>
      <div className="h-72 rounded-xl bg-slate-200 dark:bg-slate-800" />
    </div>
  );
}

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
  const [selectedWaterPointId, setSelectedWaterPointId] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('focusWp');
  });
  const [preselectedReportWpId, setPreselectedReportWpId] = useState<string | null>(null);

  const [waterPoints, setWaterPoints] = useState<WaterPoint[]>([]);
  const [incidents, setIncidents] = useState<IncidentRecord[]>([]);
  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [apiHealthy, setApiHealthy] = useState(true);

  // Background 500m proximity geofence monitor state
  const [proximityState, setProximityState] = useState<ProximityGuardState>(() =>
    loadProximityGuardState()
  );
  const proximityStateRef = useRef<ProximityGuardState>(proximityState);
  proximityStateRef.current = proximityState;

  const [activeInsideAlerts, setActiveInsideAlerts] = useState<ProximityAlertMatch[]>([]);
  const [proximityBannerAlerts, setProximityBannerAlerts] = useState<ProximityAlertMatch[]>([]);
  const [notificationPermission, setNotificationPermission] = useState<
    NotificationPermission | 'unsupported'
  >(() => getBrowserNotificationPermission());
  const [proximityError, setProximityError] = useState<string | null>(null);
  const [checkingProximity, setCheckingProximity] = useState(false);

  const [offlineErrorBanner, setOfflineErrorBanner] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [servingOfflineCache, setServingOfflineCache] = useState(false);
  const [cachedAtIso, setCachedAtIso] = useState<string | null>(null);
  const [pendingOfflineCount, setPendingOfflineCount] = useState(0);
  const [syncingOfflineQueue, setSyncingOfflineQueue] = useState(false);
  const [offlineSyncNotice, setOfflineSyncNotice] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    localStorage.setItem('neertrace_theme', darkMode ? 'dark' : 'light');
  }, [darkMode]);

  const refreshOfflineMeta = useCallback(async () => {
    const [pending, snap] = await Promise.all([
      listPendingSubmissions().catch(() => []),
      getCachedWaterPointsSnapshot().catch(() => ({ waterPoints: [], cachedAt: null })),
    ]);
    setPendingOfflineCount(pending.length);
    if (snap.cachedAt) setCachedAtIso(snap.cachedAt);
  }, []);

  const loadAllData = useCallback(async () => {
    try {
      const [wpRes, incRes, ovRes, notRes, healthRes] = await Promise.all([
        apiFetch<{ waterPoints: WaterPoint[]; offlineCache?: boolean; cachedAt?: string }>('/api/v1/water-points?limit=100'),
        apiFetch<{ incidents: IncidentRecord[]; offlineCache?: boolean }>('/api/v1/incidents'),
        apiFetch<OverviewPayload & { offlineCache?: boolean }>('/api/v1/analytics/overview'),
        apiFetch<{ notifications: NotificationRecord[] }>('/api/v1/notifications').catch(() => ({ notifications: [] as NotificationRecord[] })),
        apiFetch<{ status: string }>('/api/v1/health').catch(() => ({ status: 'OFFLINE' })),
      ]);
      setWaterPoints(wpRes.waterPoints);
      setIncidents(incRes.incidents);
      setOverview(ovRes);
      setNotifications(notRes.notifications);
      const fromOfflineSw = Boolean(wpRes.offlineCache);
      setServingOfflineCache(fromOfflineSw || !navigator.onLine);
      setApiHealthy(!fromOfflineSw && healthRes.status === 'HEALTHY');
      if (!fromOfflineSw && wpRes.waterPoints.length > 0) {
        cacheWaterPointsSnapshot(wpRes.waterPoints).then(refreshOfflineMeta).catch(() => undefined);
      } else if (wpRes.cachedAt) {
        setCachedAtIso(wpRes.cachedAt);
      }
      setOfflineErrorBanner(null);
    } catch {
      const cached = await getCachedWaterPointsSnapshot().catch(() => ({ waterPoints: [], cachedAt: null }));
      if (cached.waterPoints.length > 0) {
        setWaterPoints(cached.waterPoints);
        setCachedAtIso(cached.cachedAt);
        setServingOfflineCache(true);
      } else {
        setOfflineErrorBanner('Connectivity lost and no cached water-point snapshot exists yet.');
      }
      setApiHealthy(false);
    }
  }, [refreshOfflineMeta]);

  const handleManualOfflineSync = useCallback(async () => {
    setSyncingOfflineQueue(true);
    setOfflineSyncNotice(null);
    try {
      const result = await syncPendingSubmissions();
      await refreshOfflineMeta();
      if (result.synced > 0) {
        setOfflineSyncNotice(
          result.remaining > 0
            ? `Synced ${result.synced} offline item(s) via Service Worker/IndexedDB; ${result.remaining} pending.`
            : `Synced ${result.synced} queued offline submission(s) to server.`
        );
        await loadAllData();
      } else if (result.remaining > 0 && result.lastError) {
        setOfflineSyncNotice(`Sync deferred (${result.remaining} pending): ${result.lastError}`);
      }
    } finally {
      setSyncingOfflineQueue(false);
    }
  }, [loadAllData, refreshOfflineMeta]);

  useEffect(() => {
    const verifyAndLoad = async () => {
      if (getStoredToken() && navigator.onLine) {
        try {
          const profileRes = await apiFetch<{ user: UserRecord }>('/api/v1/profile');
          setCurrentUser(profileRes.user);
        } catch (err) {
          // Only clear stored session on explicit 401/auth rejection, not offline network errors
          const msg = err instanceof Error ? err.message.toLowerCase() : '';
          if (msg.includes('invalid') || msg.includes('expired') || msg.includes('authentication')) {
            clearAuthSession();
            setCurrentUser(null);
          }
        }
      }
      await refreshOfflineMeta();
      await loadAllData();
    };
    verifyAndLoad();
  }, [loadAllData, refreshOfflineMeta]);

  // Track online/offline state, Service Worker sync completions, and auto-replay IndexedDB queue
  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      setServingOfflineCache(false);
      handleManualOfflineSync();
      loadAllData();
    };
    const onOffline = () => {
      setIsOnline(false);
      setServingOfflineCache(true);
    };
    const onQueueChanged = () => {
      refreshOfflineMeta();
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('neertrace:offline-queue-changed', onQueueChanged);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('neertrace:offline-queue-changed', onQueueChanged);
    };
  }, [handleManualOfflineSync, loadAllData, refreshOfflineMeta]);

  // Register Service Worker and listen for notification click focus & SW sync events
  useEffect(() => {
    registerProximityServiceWorker();
    const onSwMessage = (event: MessageEvent) => {
      if (event.data?.type === 'FOCUS_WATER_POINT' && event.data.waterPointId) {
        setViewMode('workspace');
        setSelectedWaterPointId(String(event.data.waterPointId));
      } else if (event.data?.type === 'OFFLINE_QUEUE_SYNCED') {
        refreshOfflineMeta();
        if (Number(event.data.synced || 0) > 0) {
          setOfflineSyncNotice(
            `Service Worker synced ${event.data.synced} offline item(s) from IndexedDB.`
          );
          loadAllData();
        }
      }
    };
    const onCustomFocus = (event: Event) => {
      const detail = (event as CustomEvent<{ waterPointId?: string }>).detail;
      if (detail?.waterPointId) {
        setViewMode('workspace');
        setSelectedWaterPointId(detail.waterPointId);
      }
    };
    navigator.serviceWorker?.addEventListener('message', onSwMessage);
    window.addEventListener('neertrace:focus-water-point', onCustomFocus);
    return () => {
      navigator.serviceWorker?.removeEventListener('message', onSwMessage);
      window.removeEventListener('neertrace:focus-water-point', onCustomFocus);
    };
  }, [loadAllData, refreshOfflineMeta]);

  const performProximityEvaluation = useCallback(
    async (
      latitude: number,
      longitude: number,
      source: 'GPS' | 'SIMULATED',
      accuracy?: number
    ) => {
      setCheckingProximity(true);
      setProximityError(null);
      setNotificationPermission(getBrowserNotificationPermission());
      try {
        const result = await runProximityCheckAtCoords({
          latitude,
          longitude,
          accuracy,
          source,
          currentState: proximityStateRef.current,
          incidents,
          waterPoints,
          userRole: currentUser?.role,
        });
        proximityStateRef.current = result.nextState;
        setProximityState(result.nextState);
        setActiveInsideAlerts(result.response.activeInsideAlerts);
        if (result.response.triggeredAlerts.length > 0) {
          setProximityBannerAlerts((prev) => {
            const existingIds = new Set(prev.map((a) => a.incidentId));
            const additions = result.response.triggeredAlerts.filter(
              (a) => !existingIds.has(a.incidentId)
            );
            return [...additions, ...prev];
          });
        }
        if (result.response.persistedNotificationsCount > 0) {
          loadAllData();
        }
      } catch (err) {
        setProximityError(err instanceof Error ? err.message : 'Proximity evaluation failed');
      } finally {
        setCheckingProximity(false);
      }
    },
    [incidents, waterPoints, currentUser?.role, loadAllData]
  );

  // Background geolocation watcher + 30s background heartbeat + visibility check
  useEffect(() => {
    if (!proximityState.enabled) return;

    let watchId: number | null = null;
    if ('geolocation' in navigator) {
      watchId = navigator.geolocation.watchPosition(
        (pos) => {
          performProximityEvaluation(
            pos.coords.latitude,
            pos.coords.longitude,
            'GPS',
            pos.coords.accuracy
          );
        },
        (err) => {
          setProximityError(
            err.code === 1
              ? 'Location permission denied. You can still use Mysuru geofence test controls inside Notifications.'
              : 'Device GPS unavailable right now. Background check remains armed for coordinate updates.'
          );
        },
        { enableHighAccuracy: true, maximumAge: 15000, timeout: 10000 }
      );
    }

    const triggerLastKnownOrCurrentCheck = () => {
      const coords = proximityStateRef.current.lastCoordinates;
      if (coords) {
        performProximityEvaluation(coords.latitude, coords.longitude, coords.source, coords.accuracy);
      } else if ('geolocation' in navigator) {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            performProximityEvaluation(
              pos.coords.latitude,
              pos.coords.longitude,
              'GPS',
              pos.coords.accuracy
            );
          },
          () => {
            // Silent on background poll if GPS unavailable
          },
          { enableHighAccuracy: false, maximumAge: 30000, timeout: 8000 }
        );
      }
    };

    const intervalId = window.setInterval(triggerLastKnownOrCurrentCheck, 30000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible' || document.visibilityState === 'hidden') {
        triggerLastKnownOrCurrentCheck();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      if (watchId !== null && 'geolocation' in navigator) {
        navigator.geolocation.clearWatch(watchId);
      }
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [proximityState.enabled, performProximityEvaluation]);

  // Re-evaluate last known location automatically if a new High-Urgency failure arrives over WebSocket
  useEffect(() => {
    if (!proximityState.enabled) return;
    const coords = proximityStateRef.current.lastCoordinates;
    if (coords && incidents.length > 0 && waterPoints.length > 0) {
      performProximityEvaluation(coords.latitude, coords.longitude, coords.source, coords.accuracy);
    }
  }, [incidents.length]);

  const handleToggleProximityWatch = async () => {
    const nextEnabled = !proximityStateRef.current.enabled;
    setProximityError(null);

    if (nextEnabled && typeof window !== 'undefined' && 'Notification' in window) {
      if (Notification.permission === 'default') {
        try {
          const perm = await Notification.requestPermission();
          setNotificationPermission(perm);
        } catch {
          setNotificationPermission(getBrowserNotificationPermission());
        }
      } else {
        setNotificationPermission(getBrowserNotificationPermission());
      }
    }

    const updated: ProximityGuardState = {
      ...proximityStateRef.current,
      enabled: nextEnabled,
    };
    proximityStateRef.current = updated;
    saveProximityGuardState(updated);
    setProximityState(updated);
  };

  // Demo & verification helpers for Mysuru 500m geofence entry & exit
  const handleSimulateEntry500m = async () => {
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'default') {
      try {
        const perm = await Notification.requestPermission();
        setNotificationPermission(perm);
      } catch {
        // Ignore
      }
    }
    if (!proximityStateRef.current.enabled) {
      const armed: ProximityGuardState = { ...proximityStateRef.current, enabled: true };
      proximityStateRef.current = armed;
      saveProximityGuardState(armed);
      setProximityState(armed);
    }
    // Coordinates ~110m south-west of Suburb KSRTC Bus Stand Standpost (wp-mys-03 HIGH failure at 12.3132, 76.6579)
    await performProximityEvaluation(12.3125, 76.6572, 'SIMULATED');
  };

  const handleSimulateExitGeofence = async () => {
    // Coordinates at K.R. Circle (12.3078, 76.6528) — ~817m away (> 550m hysteresis exit threshold)
    await performProximityEvaluation(12.3078, 76.6528, 'SIMULATED');
    setProximityBannerAlerts([]);
  };

  // Real-time WebSocket synchronization (active in workspace mode, coalesced over 450ms bursts)
  useEffect(() => {
    if (viewMode !== 'workspace') return;
    let coalesceTimer: number | null = null;
    const disconnect = connectRealtimeSocket((event) => {
      if (
        event === 'water_point:updated' ||
        event === 'incident:updated' ||
        event === 'report:created' ||
        event === 'maintenance:updated' ||
        event === 'notification:created' ||
        event === 'system:synced'
      ) {
        if (coalesceTimer !== null) window.clearTimeout(coalesceTimer);
        coalesceTimer = window.setTimeout(() => {
          coalesceTimer = null;
          loadAllData();
        }, 450);
      }
    });
    return () => {
      if (coalesceTimer !== null) window.clearTimeout(coalesceTimer);
      disconnect();
    };
  }, [viewMode, loadAllData]);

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
              onClick={handleToggleProximityWatch}
              aria-label={proximityState.enabled ? 'Disable 500m background proximity alerts' : 'Enable 500m background proximity alerts'}
              className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
                proximityState.enabled
                  ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Radio className="w-3.5 h-3.5" />
              <span>{proximityState.enabled ? '500m Watch On' : '500m Watch'}</span>
            </button>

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
              onClick={() => {
                setNotificationPermission(getBrowserNotificationPermission());
                setNotifDrawerOpen(true);
              }}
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
          {(!isOnline || servingOfflineCache || pendingOfflineCount > 0 || offlineSyncNotice || offlineErrorBanner) && (
            <div
              role="status"
              data-testid="offline-status-banner"
              className={`mb-4 p-3.5 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs no-print ${
                !isOnline || servingOfflineCache
                  ? 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200'
                  : 'border-sky-200 dark:border-sky-900 bg-sky-50 dark:bg-sky-950/30 text-sky-900 dark:text-sky-200'
              }`}
            >
              <div className="flex items-start gap-2.5">
                <WifiOff className="w-4 h-4 mt-0.5 shrink-0" />
                <div>
                  <div className="font-semibold">
                    {!isOnline || servingOfflineCache
                      ? 'Offline Mode Active — IndexedDB Cached Water Point Status'
                      : pendingOfflineCount > 0
                        ? `Connectivity Restored — ${pendingOfflineCount} Queued Submission(s) in IndexedDB`
                        : 'Offline Sync Status'}
                  </div>
                  <div className="text-[11px] opacity-90 mt-0.5">
                    {offlineErrorBanner
                      ? offlineErrorBanner
                      : offlineSyncNotice
                        ? offlineSyncNotice
                        : `${waterPoints.length} water point(s) cached${
                            cachedAtIso ? ` at ${new Date(cachedAtIso).toLocaleTimeString()}` : ''
                          } · ${pendingOfflineCount} queued report/field action(s) stored in IndexedDB.`}
                  </div>
                </div>
              </div>
              {pendingOfflineCount > 0 && isOnline && (
                <button
                  type="button"
                  disabled={syncingOfflineQueue}
                  onClick={handleManualOfflineSync}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 rounded-lg shrink-0 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingOfflineQueue ? 'animate-spin' : ''}`} />
                  <span>{syncingOfflineQueue ? 'Syncing IndexedDB...' : `Sync ${pendingOfflineCount} Queued`}</span>
                </button>
              )}
            </div>
          )}

          {proximityBannerAlerts.length > 0 && (
            <div
              role="alert"
              className="mb-5 p-4 rounded-xl border border-rose-300 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3 no-print"
            >
              <div className="flex items-start gap-3">
                <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 mt-0.5 shrink-0" />
                <div className="text-xs">
                  <div className="font-semibold text-rose-900 dark:text-rose-200">
                    High-Urgency Failure Entered (Within 500m): {proximityBannerAlerts[0].waterPointName}
                  </div>
                  <p className="text-rose-800 dark:text-rose-300 mt-0.5 tabular-nums">
                    {proximityBannerAlerts[0].title} · {proximityBannerAlerts[0].distanceMeters}m away · Severity {proximityBannerAlerts[0].severity}.
                    {proximityBannerAlerts[0].alternatives[0]
                      ? ` Nearest operational alternative: ${proximityBannerAlerts[0].alternatives[0].waterPoint.name} (${proximityBannerAlerts[0].alternatives[0].distanceMeters}m).`
                      : ''}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setSelectedWaterPointId(proximityBannerAlerts[0].waterPointId)}
                  className="px-3 py-1.5 text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 rounded-lg"
                >
                  Inspect Site
                </button>
                <button
                  type="button"
                  onClick={() => setProximityBannerAlerts([])}
                  aria-label="Dismiss proximity alert banner"
                  className="px-2.5 py-1.5 text-xs text-rose-800 dark:text-rose-300 border border-rose-300 dark:border-rose-800 rounded-lg hover:bg-rose-100 dark:hover:bg-rose-900/40"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          <Suspense fallback={<WorkspaceSkeleton />}>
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
                proximityEnabled={proximityState.enabled}
                nearestHighUrgencyMeters={proximityState.nearestDistanceMeters}
                activeInsideAlerts={activeInsideAlerts}
                onToggleProximityWatch={handleToggleProximityWatch}
                onOpenNotifications={() => setNotifDrawerOpen(true)}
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
          </Suspense>
        </main>
      </div>

      <Suspense fallback={null}>
        {selectedWaterPointId && (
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
        )}

        {notifDrawerOpen && (
          <NotificationsDrawer
            open={notifDrawerOpen}
            notifications={notifications}
            currentUser={currentUser}
            proximityState={proximityState}
            activeInsideAlerts={activeInsideAlerts}
            notificationPermission={notificationPermission}
            proximityError={proximityError}
            checkingProximity={checkingProximity}
            onToggleProximityWatch={handleToggleProximityWatch}
            onSimulateEntry500m={handleSimulateEntry500m}
            onSimulateExitGeofence={handleSimulateExitGeofence}
            onInspectWaterPoint={(wpId) => setSelectedWaterPointId(wpId)}
            onClose={() => setNotifDrawerOpen(false)}
            onMarkedRead={loadAllData}
          />
        )}
      </Suspense>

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
