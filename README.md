# NEERTRACE INDIA

**Every Drop. Every Location. Every Moment.**  
*Civic Drinking-Water Infrastructure Reliability, Multi-Signal Verification & Restoration Proof Platform*  
**Pilot Region:** Mysuru, Karnataka, India · **Track:** Techfest 2026–27 Campus to Cloud Hackathon (AWS)

## Overview

NEERTRACE INDIA addresses three structural gaps in public drinking-water access across Indian cities:

1. **Invisible Failures**: Citizens lack verified real-time visibility into whether public water kiosks, RO plants, and transit taps are operational.
2. **Unreliable Single Reports**: Unvalidated complaints or raw OpenStreetMap pins can mislead commuters or flood operations teams.
3. **Unverified Restorations**: Marking a repair ticket closed does not prove clean water flow has resumed.

## Core Innovation: NEERTRACE Reliability Intelligence Engine (NRIE)

- **Module A — Multi-Signal Failure Intelligence** (`shared/nrie.ts`): Evaluates citizen reports using Haversine GPS proximity validation, 6-hour duplicate suppression, burst anomaly detection, and independent-user corroboration. A single unverified report never promotes an incident to `VERIFIED`.
- **Module B — Transparent Water Reliability Score (0–100)**: Combines 5 documented weights (`30%` recent verified observations, `25%` current availability, `20%` failure absence, `15%` maintenance record, `10%` historical uptime) alongside an explicit Confidence % (`HIGH` / `MEDIUM` / `LOW`). Stale (>72h) or unverified discovery points lower confidence rather than producing false positives.
- **Module C — Restoration Proof Engine**: Separates repair completion from public restoration. Requires field checklist completion, repair notes, and independent post-repair verification (or a documented administrator override written to the immutable audit log).

## Quick Start (Local Full-Stack Runtime)

```bash
npm install
npm run lint
npm test
npm run dev
```

Open `http://localhost:3000`.

### Mysuru Pilot Demo Credentials

Password for all seeded pilot accounts: `Neertrace@2026` (or use the 1-click Pilot Demo buttons inside the Sign In modal):

- Citizen 1: `ananya.citizen@neertrace.in`
- Citizen 2: `karthik.citizen@neertrace.in`
- Field Worker: `mahesh.field@neertrace.in`
- Operations Manager: `raghavendra.ops@neertrace.in`
- Super Admin: `kavitha.admin@neertrace.in`

## Repository & Documentation

- `docs/ARCHITECTURE.md` — System topology, NRIE dataflow, and AWS serverless blueprint
- `docs/API_DOCUMENTATION.md` — Versioned `/api/v1/*` endpoint specifications
- `docs/DATABASE_SCHEMA.md` — SQLite & DynamoDB single-table access patterns
- `docs/SECURITY.md` — RBAC, input sanitization, signed uploads, and secret management
- `docs/DEPLOYMENT.md` — AWS SAM deployment, OIDC CI/CD, Free Tier cost controls, and rollback
- `docs/TESTING.md` — Automated unit, integration, security, and browser verification guide
- `docs/HACKATHON_SUBMISSION.md` — Idea Brief, AWS Build Summary, <3-minute Demo Script, and Judge Q&A
