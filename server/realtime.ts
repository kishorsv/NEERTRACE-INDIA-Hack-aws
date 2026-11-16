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
  event: RealtimeEventType;
  payload: unknown;
  timestamp: string;
}

let wss: WebSocketServer | null = null;

export function attachRealtimeWebSocket(server: HttpServer): void {
  wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', (socket) => {
    socket.send(
      JSON.stringify({
        event: 'system:connected',
        payload: { message: 'Connected to NEERTRACE live telemetry stream' },
        timestamp: new Date().toISOString(),
      })
    );
  });
}

export function broadcastRealtimeEvent(event: RealtimeEventType, payload: unknown): void {
  if (!wss) return;
  const message: RealtimeMessage = {
    event,
    payload,
    timestamp: new Date().toISOString(),
  };
  const serialized = JSON.stringify(message);
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(serialized);
    }
  }
}

export function closeRealtimeWebSocket(): void {
  if (!wss) return;
  for (const client of wss.clients) {
    client.terminate();
  }
  wss.close();
  wss = null;
}
