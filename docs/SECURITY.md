# Security & Data Protection

- **Role-Based Access Control**: Self-registration assigns `CITIZEN` only. Admin, Ops Manager, and Field Worker routes enforce JWT signature verification and role checks on every server request.
- **No Exposed Secrets**: `GEMINI_API_KEY` and `JWT_SECRET` are read strictly on the server via `process.env`. Never commit `.env` files.
- **Input & Upload Validation**: Photo uploads validate MIME type (`image/png`, `image/jpeg`, `image/webp`) and enforce size caps; SQLite queries use parameterized statements exclusively.
- **Geolocation Consent & Privacy**: Location coordinates are captured only when user consent is checked; personal data collection is minimized.
- **Immutable Audit Trail**: All status overrides, verifications, role changes, and data imports write to `audit_logs` with actor ID, timestamp, and reason.
