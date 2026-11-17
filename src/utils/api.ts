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

  const method = (options.method || 'GET').toUpperCase();
  const maxRetries = method === 'GET' ? 2 : 0;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = options.signal ? null : new AbortController();
    const timeoutId = controller
      ? window.setTimeout(() => controller.abort(new Error('Request timed out after 15s')), 15_000)
      : null;

    try {
      const res = await fetch(url, {
        ...options,
        headers,
        signal: options.signal || controller?.signal,
      });
      if (timeoutId !== null) window.clearTimeout(timeoutId);

      // Retry transient upstream 502/503/504 responses on safe GET requests only
      if (method === 'GET' && attempt < maxRetries && (res.status === 502 || res.status === 503 || res.status === 504)) {
        const delayMs = Math.min(2000, 200 * Math.pow(2, attempt)) + Math.floor(Math.random() * 150);
        await new Promise((r) => window.setTimeout(r, delayMs));
        continue;
      }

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
    } catch (err) {
      if (timeoutId !== null) window.clearTimeout(timeoutId);
      const isOnline = typeof navigator === 'undefined' || navigator.onLine;
      const isAbort = err instanceof Error && err.name === 'AbortError';
      if (method === 'GET' && attempt < maxRetries && isOnline && !options.signal && !isAbort) {
        const delayMs = Math.min(2000, 200 * Math.pow(2, attempt)) + Math.floor(Math.random() * 150);
        await new Promise((r) => window.setTimeout(r, delayMs));
        continue;
      }
      throw err;
    }
  }

  throw new Error('Request failed after retries');
}

export function connectRealtimeSocket(onEvent: (event: string, payload: unknown) => void): () => void {
  let ws: WebSocket | null = null;
  let closedByUser = false;
  let reconnectTimer: number | null = null;
  let reconnectAttempt = 0;
  const seenEventIds: string[] = [];
  const seenSet = new Set<string>();

  const rememberEventId = (eventId?: string): boolean => {
    if (!eventId) return true;
    if (seenSet.has(eventId)) return false;
    seenSet.add(eventId);
    seenEventIds.push(eventId);
    if (seenEventIds.length > 250) {
      const oldest = seenEventIds.shift();
      if (oldest) seenSet.delete(oldest);
    }
    return true;
  };

  const connect = () => {
    if (closedByUser) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;
    ws = new WebSocket(wsUrl);

    ws.onopen = () => {
      reconnectAttempt = 0;
    };

    ws.onmessage = (evt) => {
      try {
        const parsed = JSON.parse(String(evt.data)) as { eventId?: string; event: string; payload: unknown };
        if (parsed.event && rememberEventId(parsed.eventId)) {
          onEvent(parsed.event, parsed.payload);
        }
      } catch {
        // Ignore malformed socket frames
      }
    };

    ws.onclose = () => {
      if (!closedByUser && (typeof navigator === 'undefined' || navigator.onLine)) {
        const base = Math.min(20_000, 2000 * Math.pow(2, reconnectAttempt));
        const jitter = Math.floor(Math.random() * 800);
        reconnectAttempt = Math.min(reconnectAttempt + 1, 5);
        reconnectTimer = window.setTimeout(connect, base + jitter);
      }
    };
  };

  const handleOnline = () => {
    if (!closedByUser && (!ws || ws.readyState === WebSocket.CLOSED)) {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      reconnectAttempt = 0;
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
