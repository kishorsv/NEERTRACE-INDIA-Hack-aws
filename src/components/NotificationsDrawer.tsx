import React from 'react';
import { AlertTriangle, Bell, Check, Navigation, Radio, X } from 'lucide-react';
import type { NotificationRecord, ProximityAlertMatch, UserRecord } from '../../shared/types';
import { apiFetch } from '../utils/api';
import type { ProximityGuardState } from '../utils/proximityMonitor';

interface NotificationsDrawerProps {
  open: boolean;
  notifications: NotificationRecord[];
  currentUser: UserRecord | null;
  proximityState: ProximityGuardState;
  activeInsideAlerts: ProximityAlertMatch[];
  notificationPermission: NotificationPermission | 'unsupported';
  proximityError: string | null;
  checkingProximity: boolean;
  onToggleProximityWatch: () => void;
  onSimulateEntry500m: () => void;
  onSimulateExitGeofence: () => void;
  onInspectWaterPoint: (waterPointId: string) => void;
  onClose: () => void;
  onMarkedRead: () => void;
}

export function NotificationsDrawer({
  open,
  notifications,
  currentUser,
  proximityState,
  activeInsideAlerts,
  notificationPermission,
  proximityError,
  checkingProximity,
  onToggleProximityWatch,
  onSimulateEntry500m,
  onSimulateExitGeofence,
  onInspectWaterPoint,
  onClose,
  onMarkedRead,
}: NotificationsDrawerProps) {
  if (!open) return null;

  const markRead = async (id: string) => {
    if (!currentUser) return;
    try {
      await apiFetch(`/api/v1/notifications/${id}/read`, { method: 'PATCH' });
      onMarkedRead();
    } catch {
      // Ignore if unauthenticated
    }
  };

  const formatDist = (meters: number | null) => {
    if (meters === null) return 'None open';
    return meters >= 1000 ? `${(meters / 1000).toFixed(2)} km` : `${meters} m`;
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/50"
      role="dialog"
      aria-modal="true"
      aria-label="Notifications and 500m proximity watch panel"
    >
      <div className="w-full max-w-md bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 h-full overflow-y-auto p-5 flex flex-col gap-5">
        <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <Bell className="w-4 h-4 text-sky-600" />
            <span>Notifications &amp; 500m Proximity Guard</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close notifications"
            className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Background Geolocation 500m Proximity Guard */}
        <section className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-white">
                <Radio className={`w-3.5 h-3.5 ${proximityState.enabled ? 'text-emerald-600' : 'text-slate-400'}`} />
                <span>Background 500m Failure Watch</span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                Monitors geolocation in the background and dispatches a push notification upon entering 500m of an open High or Critical urgency failure.
              </p>
            </div>
            <button
              type="button"
              onClick={onToggleProximityWatch}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg shrink-0 transition-colors ${
                proximityState.enabled
                  ? 'bg-emerald-700 text-white hover:bg-emerald-800'
                  : 'bg-sky-700 text-white hover:bg-sky-800'
              }`}
            >
              {proximityState.enabled ? 'Watching On' : 'Enable Watch'}
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2 text-[11px] pt-1 border-t border-slate-200 dark:border-slate-800 tabular-nums">
            <div>
              <span className="text-slate-500 block">Browser Push Permission</span>
              <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 capitalize">
                {notificationPermission}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block">Nearest High-Urgency</span>
              <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                {formatDist(proximityState.nearestDistanceMeters)}
              </span>
            </div>
            <div className="col-span-2">
              <span className="text-slate-500 block">Last Geolocation Check</span>
              <span className="font-mono text-slate-700 dark:text-slate-300">
                {proximityState.lastCoordinates
                  ? `${proximityState.lastCoordinates.latitude.toFixed(4)}, ${proximityState.lastCoordinates.longitude.toFixed(4)} (${proximityState.lastCoordinates.source}) · ${new Date(proximityState.lastCoordinates.updatedAt).toLocaleTimeString()}`
                  : 'Not yet sampled'}
              </span>
            </div>
          </div>

          {proximityError && (
            <div className="p-2.5 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 text-[11px] text-amber-800 dark:text-amber-300">
              {proximityError}
            </div>
          )}

          {activeInsideAlerts.length > 0 && (
            <div className="space-y-1.5 pt-1">
              <div className="text-[11px] font-semibold text-rose-700 dark:text-rose-400 flex items-center gap-1">
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>Inside 500m Geofence ({activeInsideAlerts.length})</span>
              </div>
              {activeInsideAlerts.map((alert) => (
                <div
                  key={alert.incidentId}
                  className="p-2.5 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50/70 dark:bg-rose-950/20 text-[11px] flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 dark:text-white truncate">
                      {alert.waterPointName}
                    </div>
                    <div className="text-slate-600 dark:text-slate-300 tabular-nums">
                      {alert.severity} · {alert.distanceMeters}m away
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onInspectWaterPoint(alert.waterPointId);
                      onClose();
                    }}
                    className="px-2.5 py-1 text-[11px] font-semibold text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-800 rounded hover:bg-rose-100 dark:hover:bg-rose-950 shrink-0"
                  >
                    Inspect
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              disabled={checkingProximity}
              onClick={onSimulateEntry500m}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-white dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 disabled:opacity-50"
            >
              <Navigation className="w-3 h-3 text-rose-600" />
              <span>{checkingProximity ? 'Checking...' : 'Test 500m Entry (Bus Stand)'}</span>
            </button>
            <button
              type="button"
              disabled={checkingProximity}
              onClick={onSimulateExitGeofence}
              className="px-2.5 py-1.5 text-[11px] font-medium border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-white dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 disabled:opacity-50"
            >
              Simulate Exit (&gt;500m)
            </button>
          </div>
        </section>

        {/* System & Proximity Notifications Feed */}
        <div className="space-y-3">
          <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            Recent Alerts &amp; Dispatch Feed ({notifications.length})
          </div>
          {notifications.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">No notifications available.</p>
          ) : (
            notifications.map((n) => (
              <div
                key={n.id}
                className={`p-3 rounded-lg border text-xs ${
                  n.read
                    ? 'border-slate-200 dark:border-slate-800 opacity-75'
                    : n.type === 'HIGH_URGENCY_PROXIMITY'
                      ? 'border-rose-300 dark:border-rose-900 bg-rose-50/50 dark:bg-rose-950/20'
                      : 'border-sky-200 dark:border-sky-900 bg-sky-50/50 dark:bg-sky-950/20'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="font-semibold text-slate-900 dark:text-white">{n.title}</span>
                  {currentUser && !n.read && (
                    <button
                      type="button"
                      onClick={() => markRead(n.id)}
                      aria-label={`Mark notification ${n.title} as read`}
                      className="text-sky-700 dark:text-sky-400 hover:underline inline-flex items-center gap-0.5 shrink-0"
                    >
                      <Check className="w-3 h-3" />
                      <span>Read</span>
                    </button>
                  )}
                </div>
                <p className="text-slate-600 dark:text-slate-300 mt-1">{n.message}</p>
                <div className="text-[11px] font-mono text-slate-400 mt-1.5">
                  {n.type === 'HIGH_URGENCY_PROXIMITY' ? '500m Proximity Push' : n.deliveryStatus} · Target: {n.targetRole} · {new Date(n.createdAt).toLocaleString()}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
