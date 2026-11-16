# Automated Testing Guide

## Unit & API Integration Tests
Runs `shared/nrie.test.ts` (NRIE Modules A, B, C, anomaly detection, alternative finder) and `tests/api.test.ts` (auth, RBAC 403 checks, idempotency, and full 13-step Mysuru persistence workflow):

```bash
npm run lint
npm test
npm run build
```
