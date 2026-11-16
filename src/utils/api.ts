import type { UserRecord } from '../../shared/types';

const TOKEN_KEY = 'neertrace_auth_token';
const USER_KEY = 'neertrace_auth_user';

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function getStoredUser(): UserRecord | null {
  const raw = localStorage.getItem(USER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as UserRecord;
  } catch {
    return null;
  }
}

export function setAuthSession(token: string, user: UserRecord): void {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearAuthSession(): void {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

export async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body && typeof options.body === 'string') {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(url, { ...options, headers });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = { error: text };
  }

  if (!res.ok) {
    const errMsg =
      typeof data === 'object' && data !== null && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Request failed (${res.status})`;
    throw new Error(errMsg);
  }

  return data as T;
}

export function connectRealtimeSocket(onEvent: (event: string, payload: unknown) => void): () => void {
  let ws: WebSocket | null = null;
  let closedByUser = false;
  let reconnectTimer: number | null = null;

  const connect = () => {
    if (closedByUser) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;
    ws = new WebSocket(wsUrl);

    ws.onmessage = (evt) => {
      try {
        const parsed = JSON.parse(String(evt.data)) as { event: string; payload: unknown };
        if (parsed.event) {
          onEvent(parsed.event, parsed.payload);
        }
      } catch {
        // Ignore malformed socket frames
      }
    };

    ws.onclose = () => {
      if (!closedByUser && (typeof navigator === 'undefined' || navigator.onLine)) {
        reconnectTimer = window.setTimeout(connect, 3500);
      }
    };
  };

  const handleOnline = () => {
    if (!closedByUser && (!ws || ws.readyState === WebSocket.CLOSED)) {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      connect();
    }
  };

  window.addEventListener('online', handleOnline);
  connect();

  return () => {
    closedByUser = true;
    window.removeEventListener('online', handleOnline);
    if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
    if (ws && ws.readyState === WebSocket.OPEN) ws.close();
  };
}
