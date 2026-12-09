# DemoWallet — standalone mock payment system

Simulation only. No real money, actual GCash accounts, or external gateways. Independent of CAMPACT.

## PostgreSQL setup

Create a database and a dedicated login role in PostgreSQL (you can use pgAdmin 4). Make that role the database owner, connect to the new database with it, and run `database/schema.sql`. PHP requires `pdo_pgsql`.

Set these environment variables before starting PHP:

| Variable | Example |
| --- | --- |
| `MOCK_WALLET_PG_DSN` | `pgsql:host=127.0.0.1;port=5432;dbname=demowallet` |
| `MOCK_WALLET_PG_USER` | `demowallet_app` |
| `MOCK_WALLET_PG_PASSWORD` | Password for the database role |

To move an existing JSON demo ledger, stop the old PHP server and run `php database/import-json.php path/to/wallet.json` with the PostgreSQL variables set. The import checks that the target is empty and copies wallets, password and token hashes, sessions, requests, receipts, and idempotency records in one transaction. Keep the original file as a backup.

From this folder, start the app with `php -S 127.0.0.1:8765 -t public router.php`. `GET /api/health` reports `storage: postgresql` for a working database connection. Without `MOCK_WALLET_PG_DSN`, existing JSON installs still use `MOCK_WALLET_DATA` or the default `data/` directory.

PostgreSQL stores the wallet, transaction, and payment-request records in separate tables. DemoWallet uses a transaction-level lock to serialize ledger writes so balances, receipts, and paid requests commit together.

## Use the demo

Open http://127.0.0.1:8765. Create two fictional accounts, add demo credits to the payer, create a merchant payment request, then paste its code in the payer wallet. You can sign in to the same account in another browser that reaches this server. If you have an existing wallet access token, open that wallet and use **Set up account sign-in** to keep its balance and history. This retires the old access token.

API base: /api. JSON. Use Authorization: Bearer <demo token> except health and wallet creation. Supply an Idempotency-Key (8–100 alphanumeric characters, underscores or hyphens) for state changes except wallet creation. Retry with the same key and exact body.

Account endpoints are `POST accounts/register {name, username, password}`, `POST accounts/login {username, password}`, `POST accounts/link {username, password}`, and `POST accounts/logout`. Register and login require no bearer token. Link requires the existing wallet token, and logout uses the current account session token. These endpoints do not use idempotency keys. Register, login, and link return a bearer token valid for 24 hours. Signing out revokes that session; sessions on other browsers remain valid.

Endpoints: GET health, POST wallets {name}, GET me, POST cash-in {amount}, POST transfers {recipient,amount}, POST requests {amount}, GET requests, GET requests/{code}, POST payments {code}, POST cancel {code}, GET transactions, GET transactions/{reference}. Amounts are integer demo credits.

Never commit database credentials or demo ledger files. Run this demo locally. Run `node tests/smoke.cjs --cli` for PHP tests, or `node tests/smoke.cjs` with the app running. Point the test run at a separate PostgreSQL test database with the same schema or an isolated `MOCK_WALLET_DATA` directory, because the suite creates demo data.
