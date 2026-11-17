# NEERTRACE INDIA — Google Cloud Run Deployment, Scaling & Operations Guide

## 1. Architecture & Honest Scaling Boundaries

NEERTRACE INDIA currently runs as a unified Node.js (Express + `ws`) service backed by **embedded SQLite in WAL mode** (`better-sqlite3`).

### Single-Instance Capacity Profile (Current Storage Mode: `SQLITE_WAL_SINGLE_WRITER`)
- **Cloud Run Settings**: `cpu: 2`, `memory: 1Gi`, `containerConcurrency: 40`, `minScale: 0` (or `1` for zero cold start), **`maxScale: 1`**.
- **Why `maxScale: 1` is enforced**: SQLite stores database files on local container filesystem (or single-writer mounted volume). Spawning multiple Cloud Run containers against separate container disks creates split-brain databases where citizen reports on instance A are invisible to instance B.
- **Persistence Caveat on Cloud Run**: Standard Cloud Run container storage is ephemeral across cold restarts/revisions. For durable SQLite across revisions on a single instance, attach a **Cloud Storage FUSE mount or Persistent Disk** at `/app/data` (with `NEERTRACE_DB_PATH=/app/data/neertrace.db`) OR trigger scheduled snapshots via `POST /api/v1/admin/backup` synced to a GCS bucket.

### Path to Multi-Instance Horizontal Auto-Scaling (`maxScale: 2..20`)
To safely raise `maxScale > 1`, migrate only two stateful boundaries:
1. **Relational Database**: Replace local SQLite with **Cloud SQL for PostgreSQL** (using connection pooling via Cloud SQL Auth Proxy / PgBouncer).
2. **Shared Ephemeral State**: Move `rateBuckets`, `publicReadCache`, and WebSocket `broadcastRealtimeEvent` fan-out to **Cloud Memorystore (Redis)** pub/sub so any instance can serve any user and broadcast live updates globally.

---

## 2. Deployment Commands (Google Cloud Run — `us-west1`)

### Step 1: Provision Secrets (Secret Manager)
Never commit secrets to git or bake them into Docker images.
```bash
echo -n "$(openssl rand -hex 32)" | gcloud secrets create neertrace-jwt-secret --data-file=-
echo -n "YOUR_GEMINI_API_KEY" | gcloud secrets create neertrace-gemini-api-key --data-file=-
```

### Step 2: Build & Push Container Image
```bash
PROJECT_ID=$(gcloud config get-value project)
gcloud artifacts repositories create neertrace --repository-format=docker --location=us-west1 || true
gcloud builds submit --tag us-west1-docker.pkg.dev/${PROJECT_ID}/neertrace/neertrace-india:v2 .
```

### Step 3: Deploy New Revision with Zero Traffic First (Canary Check)
```bash
gcloud run deploy neertrace-india \
  --image us-west1-docker.pkg.dev/${PROJECT_ID}/neertrace/neertrace-india:v2 \
  --region us-west1 \
  --platform managed \
  --allow-unauthenticated \
  --port 8080 \
  --cpu 2 \
  --memory 1Gi \
  --concurrency 40 \
  --timeout 30 \
  --min-instances 0 \
  --max-instances 1 \
  --cpu-boost \
  --no-traffic \
  --tag canary \
  --set-env-vars NODE_ENV=production,NEERTRACE_DB_PATH=/app/data/neertrace.db \
  --set-secrets JWT_SECRET=neertrace-jwt-secret:latest,GEMINI_API_KEY=neertrace-gemini-api-key:latest
```

### Step 4: Verify Canary & Shift Traffic
```bash
# Test readiness & health on canary tag URL:
curl -fsS https://canary---neertrace-india-181315851322.us-west1.run.app/api/v1/ready

# Gradually promote traffic (10% -> 100%):
gcloud run services update-traffic neertrace-india --region us-west1 --to-tags canary=10
gcloud run services update-traffic neertrace-india --region us-west1 --to-latest
```

### Step 5: Instant Rollback Procedure
```bash
# List recent healthy revisions:
gcloud run revisions list --service neertrace-india --region us-west1

# Route 100% of traffic immediately back to prior stable revision:
gcloud run services update-traffic neertrace-india \
  --region us-west1 \
  --to-revisions PREVIOUS_REVISION_NAME=100
```

---

## 3. Observability, Health Probes & Alerting

- **Readiness Probe**: `GET /api/v1/ready` verifies `PRAGMA quick_check` (`ok`), core tables exist, and server is not draining (`SIGTERM` returns `503`).
- **Liveness Probe**: `GET /api/v1/health` reports uptime, database latency, RSS memory, and Gemini configuration status.
- **Admin Telemetry**: `GET /api/v1/system/metrics` (requires `OPS_MANAGER` or `SUPER_ADMIN` JWT) exposes API P50/P95 latency, SQLite query latency, in-flight requests, 4xx/5xx counters, Gemini & Overpass circuit-breaker states, and live WebSocket connection counts.
- **Structured Logging**: In `NODE_ENV=production`, every `/api/*` request emits single-line JSON logs (`requestId`, `method`, `path`, `status`, `durationMs`) ingested automatically by Cloud Logging.

### Recommended Cloud Monitoring Alert Policies
1. **5xx Error Rate > 2%** over 3 minutes -> Page ops & halt rollout.
2. **P95 Request Latency > 1500ms** over 5 minutes -> Inspect `/api/v1/system/metrics` DB latency & circuit breakers.
3. **Container Memory Utilization > 80%** (`>800Mi`) -> Check WebSocket connection count (`MAX_WS_CLIENTS=500`) & cache bounds.
4. **Database Backup Snapshot Failure** -> Verify `POST /api/v1/admin/backup` and GCS export cron.

---

## 4. Cost & Free-Tier Efficiency Strategy

- `minScale: 0`: Zero idle compute billing during low-traffic night hours (`~₹0` when unused; first request incurs ~1s cold start). Set `minScale: 1` only during active pilot events requiring `<100ms` first-byte response.
- **Server-Side AI Caching + Circuit Breaker + Daily Per-User Quota**: Prevents runaway Gemini API token bills under traffic spikes or abuse (`120s` TTL cache + in-flight deduplication + `15/min` & `120/day` per-user quotas).
- **Gzip Compression + Client Image Compression + Vite Code Splitting**: Cuts Cloud Run egress bandwidth by ~65–85% on API payloads and citizen photo uploads.
