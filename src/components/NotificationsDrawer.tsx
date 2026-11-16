import React from 'react';
import { Bell, Check, X } from 'lucide-react';
import type { NotificationRecord, UserRecord } from '../../shared/types';
import { apiFetch } from '../utils/api';

interface NotificationsDrawerProps {
  open: boolean;
  notifications: NotificationRecord[];
  currentUser: UserRecord | null;
  onClose: () => void;
  onMarkedRead: () => void;
}

export function NotificationsDrawer({
  open,
  notifications,
  currentUser,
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

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/50"
      role="dialog"
      aria-modal="true"
      aria-label="Notifications panel"
    >
      <div className="w-full max-w-md bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 h-full overflow-y-auto p-5">
        <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <Bell className="w-4 h-4 text-sky-600" />
            <span>System Notifications</span>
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

        <div className="mt-4 space-y-3">
          {notifications.length === 0 ? (
            <p className="text-xs text-slate-500 py-8 text-center">No notifications available.</p>
          ) : (
            notifications.map((n) => (
              <div
                key={n.id}
                className={`p-3 rounded-lg border text-xs ${
                  n.read
                    ? 'border-slate-200 dark:border-slate-800 opacity-75'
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
                  {n.deliveryStatus} · Target: {n.targetRole} · {new Date(n.createdAt).toLocaleString()}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
