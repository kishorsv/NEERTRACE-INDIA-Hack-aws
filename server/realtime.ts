import crypto from 'crypto';
import type { Server as HttpServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';

export type RealtimeEventType =
  | 'water_point:updated'
  | 'incident:updated'
  | 'report:created'
  | 'maintenance:updated'
  | 'notification:created'
  | 'system:synced';

export interface RealtimeMessage {
  eventId: string;
  event: RealtimeEventType;
  payload: unknown;
  timestamp: string;
}

const MAX_WS_CLIENTS = 500;
const HEARTBEAT_INTERVAL_MS = 30_000;
const MAX_BACKPRESSURE_BYTES = 512 * 1024;

interface TrackedSocket extends WebSocket {
  isAlive?: boolean;
}

let wss: WebSocketServer | null = null;
let heartbeatTimer: NodeJS.Timeout | null = null;
let totalBroadcasts = 0;
let droppedBackpressure = 0;

export function attachRealtimeWebSocket(server: HttpServer): void {
  wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });

  wss.on('connection', (socket: TrackedSocket) => {
    if (wss && wss.clients.size > MAX_WS_CLIENTS) {
      socket.close(1013, 'Realtime stream at capacity');
      return;
    }

    socket.isAlive = true;
    socket.on('pong', () => {
      socket.isAlive = true;
    });

    socket.send(
      JSON.stringify({
        eventId: `evt-${crypto.randomUUID().slice(0, 10)}`,
        event: 'system:connected',
        payload: { message: 'Connected to NEERTRACE live telemetry stream' },
        timestamp: new Date().toISOString(),
      })
    );
  });

  heartbeatTimer = setInterval(() => {
    if (!wss) return;
    for (const client of wss.clients as Set<TrackedSocket>) {
      if (client.isAlive === false) {
        client.terminate();
        continue;
      }
      client.isAlive = false;
      try {
        client.ping();
      } catch {
        client.terminate();
      }
    }
  }, HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref?.();
}

export function broadcastRealtimeEvent(event: RealtimeEventType, payload: unknown): void {
  if (!wss || wss.clients.size === 0) return;
  const message: RealtimeMessage = {
    eventId: `evt-${crypto.randomUUID().slice(0, 10)}`,
    event,
    payload,
    timestamp: new Date().toISOString(),
  };
  const serialized = JSON.stringify(message);
  totalBroadcasts++;

  for (const client of wss.clients) {
    if (client.readyState !== WebSocket.OPEN) continue;
    if (client.bufferedAmount > MAX_BACKPRESSURE_BYTES) {
      droppedBackpressure++;
      continue;
    }
    try {
      client.send(serialized);
    } catch {
      // Ignore closed socket race
    }
  }
}

export function getRealtimeStats() {
  return {
    connectedClients: wss ? wss.clients.size : 0,
    maxClients: MAX_WS_CLIENTS,
    totalBroadcasts,
    droppedBackpressure,
  };
}

export function closeRealtimeWebSocket(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (!wss) return;
  for (const client of wss.clients) {
    client.terminate();
  }
  wss.close();
  wss = null;
}
