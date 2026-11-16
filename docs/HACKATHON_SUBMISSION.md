# NEERTRACE INDIA — Hackathon Submission Deliverables

## A. Idea Brief

- **Problem**: Public drinking-water kiosks, transit taps, and RO stations across Indian cities lack reliable operational status. Citizens encounter dry or damaged points without warning, unverified single complaints create noise, and closed maintenance tickets rarely prove water is actually flowing again.
- **Target Users**: Daily commuters and residents (Citizens), municipal water technicians (Field Workers), urban water operations supervisors (Operations Managers), and civic governance administrators (Super Administrators).
- **Why It Matters in India**: Reliable access to safe public drinking water directly reduces heat-stress exposure, out-of-pocket bottled water spending for low-income commuters, and municipal response delays across dense transit hubs.
- **Existing Limitations**: Existing grievance portals log isolated tickets without verifying proximity, corroboration, reliability confidence, or post-repair restoration proof, and static maps conflate unverified crowd pins with guaranteed supply.
- **Proposed Solution**: NEERTRACE INDIA introduces the **NEERTRACE Reliability Intelligence Engine (NRIE)**—combining multi-signal failure corroboration, an explainable 0–100 Water Reliability Score with confidence attenuation on stale data, and a Restoration Proof workflow.
- **Innovation**: Strict separation of `reportedStatus`, `sensorStatus`, and `adminVerifiedStatus`; non-hallucinating hybrid AI summarization; and verified nearby alternative water point routing.
- **Pilot Scope**: Mysuru, Karnataka, India (12 mapped pilot locations across Devaraja, Lashkar, Mandi Mohalla, Saraswathipuram, Nazarbad, Vijayanagar, Bannimantap, Hebbal, and Chamundi Foothills, plus live OpenStreetMap Overpass discovery integration).
- **Scalability**: Built on a serverless-first AWS blueprint (Cognito, API Gateway HTTP API, Lambda, DynamoDB, S3, EventBridge/SQS) designed to scale ward-by-ward across Karnataka and Indian Smart Cities while staying within AWS Free Tier limits for pilot workloads.

## B. AWS Build Summary

- **Frontend Hosting**: React 19 + TypeScript + Tailwind CSS + MapLibre GL JS deployed via AWS Amplify Hosting or S3 + CloudFront.
- **Authentication**: Amazon Cognito User Pools with RBAC groups (`CITIZEN`, `FIELD_WORKER`, `OPS_MANAGER`, `SUPER_ADMIN`).
- **Backend & API**: Amazon API Gateway HTTP API (`/api/v1/*`) + AWS Lambda (Node.js 22 TypeScript) with request IDs, sliding-window rate limiting, and idempotency keys.
- **Database**: Amazon DynamoDB (`PAY_PER_REQUEST`, PITR enabled) with single-table + GSI1 access patterns and DynamoDB Streams.
- **Real-Time Updates**: API Gateway WebSocket API / AppSync triggered by DynamoDB Streams for live dashboard updates.
- **Storage & Background Jobs**: Private S3 bucket with presigned uploads and 90-day lifecycle transition; EventBridge 6-hour freshness schedule and SQS Dead-Letter Queue.
- **Monitoring & Cost Control**: CloudWatch Alarms on Lambda errors, AWS Budget alerts, Pay-Per-Request DynamoDB sizing, and zero always-on EC2 instances.

## C. Under-3-Minute Demo Video Script

- **0:00–0:30 (Problem & Landing)**: Open NEERTRACE INDIA landing page. Show real database-backed Mysuru kiosk counters and explain the three gaps: invisible failures, noisy reports, and unproven repairs.
- **0:30–1:05 (Map & Reliability Score)**: Enter the Live Geospatial Map (MapLibre GL JS). Click `Suburb KSRTC Bus Stand` (`UNAVAILABLE`) and `Vijayanagar Circle` (`OSM Discovery` low-confidence warning). Show the transparent 5-factor 0–100 Reliability Score and Nearby Verified Operational Alternatives.
- **1:05–1:55 (Multi-Signal Corroboration)**: Sign in as Citizen 1 (`Ananya Rao`) and submit a geotagged `No Water` report on `K.R. Circle`. Point out that the incident stays `SUSPECTED` (never auto-verified). Switch to Citizen 2 (`Karthik Gowda`) and submit supporting evidence → incident promotes to `CORROBORATED` in real time.
- **1:55–2:40 (Repair & Restoration Proof)**: Switch to Ops Manager (`Raghavendra K.`) → verify failure & assign Field Worker (`Mahesh Kumar`). Switch to Field Worker → complete checklist & submit for Restoration Check. Ops Manager confirms Restoration Proof → K.R. Circle returns to `OPERATIONAL`, audit log records every action, and Analytics CSV exports live DB records.

## D. Judge Q&A Preparation

1. **What is the actual problem?** Lack of trustworthy, up-to-date verification of whether public drinking-water points are operational, under repair, or genuinely restored after maintenance.
2. **Why are existing solutions insufficient?** Grievance portals accept unvalidated tickets and close them when a crew reports "done" without verifying water availability or directing citizens to working nearby alternatives.
3. **What is your innovation?** The NRIE engine: multi-signal corroboration, confidence-attenuated 0–100 reliability scoring, strict provenance separation, and mandatory Restoration Proof before resolving incidents.
4. **How does AI work?** Deterministic rules and statistical Z-score anomaly checks run on the backend first; optional server-side Google Gemini (`gemini-4-hydrogen`) generates operational summaries and highlights conflicting evidence with strict guardrails against fabricating evidence or certifying water safety.
5. **How is data verified?** Geolocation Haversine distance checks, 6-hour duplicate suppression, >=2 independent user corroboration, physical field checklists, and Ops/Admin verification with immutable audit logs.
6. **Why did you choose AWS?** Serverless services (Lambda, DynamoDB On-Demand, HTTP API, Cognito, S3) eliminate idle server costs, fit the AWS Free Tier for city pilots, and scale cleanly per municipal ward.
7. **How does the database work?** Persistent relational SQLite for the self-contained pilot runtime and a 1-to-1 DynamoDB single-table + GSI1 schema (`infrastructure/template.yaml`) for AWS production deployment.
8. **How do you protect user information?** Explicit geolocation consent, private S3 storage with presigned uploads, bcrypt password hashing, JWT/Cognito RBAC enforcement, rate limiting, and zero hardcoded secrets.
9. **What happens when an API fails?** External adapters (OpenStreetMap Overpass) use 7s timeouts, exponential backoff retries, caching, and degrade gracefully to `DEGRADED` status while preserving verified registry data.
10. **What is your measurable real-world impact?** Faster failure verification, reduced wasted commuter trips via verified alternative routing, elimination of premature ticket closures, and ward-level accountability metrics.
