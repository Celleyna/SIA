# Changelog

## 1.1.0 — QA release (2026-12-09)

Fixed (details and evidence in `docs/quality-assurance/QA-Documentation.md`):

- **Connection delays:** DemoWallet no longer loads the whole ledger or takes a global lock for reads (120 concurrent reads on a grown ledger: p95 6.6 s → 0.29 s). Connect/lock/statement timeouts with one retry; busy or unreachable storage now returns HTTP 503 + `Retry-After` instead of hanging. Browser calls have a 15 s deadline and automatic retry for reads.
- **Code generation:** `REQ-`/`TXN-` numbers no longer truncate after 9,999 (duplicate-key failures). Official receipt numbers are now gapless. QR generation verified (300/300 decoded).
- **Time zone:** CAMPACT runs on Asia/Manila (`CAMPACT_TIMEZONE`) so daily/weekly/monthly figures and the `OR-` year follow campus time.
- **Payments UX:** DemoWallet payments are detected automatically on the student's payment screen.
- **Security/robustness:** equal-cost login for unknown IDs (no account enumeration by timing), non-object JSON bodies rejected, login no longer locks the user row during bcrypt, empty DSN variable handled, expired sessions/idempotency keys pruned.
- `/health` now reports `db_ms`, `demowallet_storage`, `timezone`.

Added: automated QA suites (`tests/qa`), `npm test`, GitHub Actions CI, Dockerfile + docker-compose, `scripts/dev.sh`, migration `database/migrations/001_reference_numbers_and_timezone.sql`.

Upgrade: run the migration once; re-run `api/mock-payment/database/schema.sql`.
