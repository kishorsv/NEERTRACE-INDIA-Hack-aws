# API Documentation (`/api/v1`)

All endpoints return JSON, include an `X-Request-Id` response header, and enforce role-based access control via `Authorization: Bearer <token>`.

## Authentication & Profile
- `POST /api/v1/auth/register` — Register a Citizen account (`role` locked to `CITIZEN`)
- `POST /api/v1/auth/login` — Authenticate and receive JWT token
- `POST /api/v1/auth/logout` — Session logout
- `POST /api/v1/auth/forgot-password` & `POST /api/v1/auth/reset-password`
- `GET /api/v1/profile`, `PATCH /api/v1/profile`

## Water Points
- `GET /api/v1/water-points` — Query with `q`, `status`, `verification`, `ward`, `page`, `limit`
- `GET /api/v1/water-points/:id` — Returns point details, NRIE `ReliabilityAssessment`, incidents, reports, verifications, telemetry, and verified nearby alternatives
- `POST /api/v1/water-points` (`OPS_MANAGER`, `SUPER_ADMIN`)
- `PATCH /api/v1/water-points/:id` (`OPS_MANAGER`, `SUPER_ADMIN`)
- `DELETE /api/v1/water-points/:id` (`SUPER_ADMIN`)

## Reports, Incidents, Verifications & Maintenance
- `GET /api/v1/reports`, `POST /api/v1/reports` (supports `idempotencyKey`), `PATCH /api/v1/reports/:id`
- `GET /api/v1/incidents`, `POST /api/v1/incidents`, `PATCH /api/v1/incidents/:id`
- `POST /api/v1/verifications`, `GET /api/v1/verifications/:id`
- `GET /api/v1/maintenance`, `POST /api/v1/maintenance`, `PATCH /api/v1/maintenance/:id`

## Analytics, AI & System
- `GET /api/v1/analytics/overview`, `/reliability`, `/restoration`, `/export.csv`
- `POST /api/v1/ai/analyze` — Hybrid deterministic + Gemini briefing
- `GET /api/v1/health`, `GET /api/v1/system/data-sources`, `POST /api/v1/system/sync-osm`, `POST /api/v1/system/import`
- `GET /api/v1/admin/users`, `PATCH /api/v1/admin/users/:id/role`, `GET /api/v1/admin/audit-logs`
