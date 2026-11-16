# NEERTRACE INDIA — System Architecture

## 1. High-Level Topology

- **Client (React 19 + TypeScript + Tailwind CSS + MapLibre GL JS)**: Responsive single-page application consuming `/api/v1/*` and subscribing to `/ws` WebSocket updates.
- **API & Intelligence Layer (`server.ts` / AWS API Gateway + Lambda)**: Versioned REST handlers with JWT/Cognito verification, RBAC guards, rate limiting, idempotency protection, and the NRIE engine (`shared/nrie.ts`).
- **Persistence**: File-backed SQLite (`data/neertrace.db`) in the local full-stack runtime; Amazon DynamoDB (`neertrace-core`) with Streams and GSI1 in AWS production.
- **External Data Adapters (`server/adapters.ts`)**: Pluggable ingestion for OpenStreetMap Overpass API (`OSM_DISCOVERY`), manual municipal JSON imports, citizen/field streams, and optional IoT telemetry.
- **Hybrid AI Layer (`server/ai.ts`)**: Runs deterministic NRIE scoring and statistical Z-score anomaly checks first, optionally invoking server-side `@google/genai` (`gemini-4-hydrogen`) for incident summarization.
