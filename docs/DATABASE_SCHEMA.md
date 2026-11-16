# Database Schema & Access Patterns

## Relational Tables (Local Pilot SQLite) & DynamoDB Entity Mapping

1. **Users** (`PK: USER#<id>`, `SK: PROFILE`): `id, email, name, passwordHash, role, ward, emailVerified, createdAt`
2. **WaterPoints** (`PK: WP#<id>`, `SK: META`, `GSI1PK: WARD#<ward>`): `id, code, name, address, ward, latitude, longitude, category, operatingSchedule, verificationStatus, reportedStatus, sensorStatus, adminVerifiedStatus, effectiveStatus, lastVerifiedAt, reliabilityScore, confidencePct, confidenceLabel, evidenceCount, dataSource, isDemoData, uptimeObservedPct, observationCount`
3. **Reports** (`PK: WP#<waterPointId>`, `SK: REPORT#<createdAt>#<id>`): `id, waterPointId, incidentId, userId, category, description, latitude, longitude, distanceMeters, photoUrl, confidence, flagsJson, status, idempotencyKey`
4. **Incidents** (`PK: INC#<id>`, `SK: META`, `GSI1PK: STAGE#<stage>`): `id, waterPointId, stage, severity, category, title, summary, reportCount, uniqueReporterCount, assignedToUserId, overrideReason, anomalyFlagsJson, restorationConfidence, resolvedAt`
5. **VerificationRecords** (`PK: WP#<waterPointId>`, `SK: VERIF#<createdAt>#<id>`)
6. **MaintenanceJobs** (`PK: JOB#<id>`, `SK: META`, `GSI1PK: WORKER#<assignedToId>`)
7. **Notifications** (`PK: NOTIF#<targetRole>`, `SK: <createdAt>#<id>`)
8. **AuditLogs** (`PK: AUDIT#<date>`, `SK: <createdAt>#<id>`)
9. **DataSources** & **DeviceTelemetry**
