# CAMPACT

CAMPACT is a desktop and mobile portal for school document requests, payment verification, and registrar processing. It integrates with **DemoWallet**, a standalone payment simulator that uses fictional demo credits. No real money is involved.

For the integrated demo, CAMPACT and DemoWallet run as two separate PHP apps. They share one PostgreSQL database but use separate schemas (`campact` and `demowallet`).

## Quick start

**Option A — Docker (nothing else to install):**

```bash
cp .env.example .env          # optional: set CAMPACT_DB_PASSWORD
docker compose up --build
```

CAMPACT: <http://localhost:8080> · DemoWallet: <http://localhost:8765>. The database, both schemas and the demo accounts are created automatically on first start.

**Option B — Linux/macOS without Docker** (needs PHP 8.1+ with `pdo_pgsql`, PostgreSQL and `psql`). Create the role and an empty database once (see step 2 below), then:

```bash
export CAMPACT_PG_PASSWORD=choose-a-demo-password
./scripts/dev.sh              # applies schemas on first run, seeds demo accounts, starts both apps
```

**Option C — Windows:** follow the step-by-step instructions below (`scripts/start-pc-preview.ps1`).

Demo logins: `admin / admin123`, `accounting / accounting123`, `registrar / registrar123`, `student / student123` (local demos only — see the warning below).

**Upgrading a database created from an older version?** Run `database/migrations/001_reference_numbers_and_timezone.sql` once and re-run `api/mock-payment/database/schema.sql`.

## Features

- **Student requests and payments:** Students submit requests from the service catalog. Free requests go straight to Registrar processing. Paid requests get a unique DemoWallet payment code or can be paid over the counter.
- **Accounting verification:** Accounting verifies DemoWallet receipts or records counter references, then issues an official demo receipt (`OR-...`).
- **Registrar processing and release:** The Registrar completes a 3-step checklist, marks the document ready, and records who received it.
- **Administration:** Admins create accounts, activate or deactivate non-admin users, issue one-time password reset codes, publish campus announcements to everyone or a specific role, and review audit logs and integration status.

## Prerequisites

- **PHP 8.1 or later** with the `pdo_pgsql` extension enabled in `php.ini`. Run `php -m` to check.
- **PostgreSQL** (for example, version 18) with `psql` on your `PATH`.
- **pgAdmin 4** (optional) for inspecting the database.
- **Node.js** (optional) for the smoke and integration tests.
- **PowerShell 7 (`pwsh`)** (optional) for the one-command Windows launcher. Windows PowerShell 5.1 works if you start the two servers manually.

## Setup

The commands below use PowerShell. On macOS or Linux, replace `$env:NAME = "value"` with `export NAME="value"`.

### 1. Get the code

```bash
git clone https://github.com/jaycobs121104/SIA.git
cd SIA
```

You can also download the ZIP and extract it to a folder such as `C:\SIA-main`.

### 2. Create the database role and database

In pgAdmin 4, expand your PostgreSQL server, right-click the default **postgres** database, and choose **Query Tool**. You only use `postgres` to run these commands; the web-app gets its own database at the folder already.

Run these two statements one at a time. Choose your own demo password:

```sql
CREATE ROLE demowallet_app LOGIN PASSWORD 'choose-a-demo-password';
```

```sql
CREATE DATABASE campact_dev OWNER demowallet_app;
```

### 3. Apply the schemas

From the repository root, apply the DemoWallet schema first and the CAMPACT schema second. Run both as `demowallet_app` so that role owns every database object.

```powershell
$env:PGPASSWORD = "choose-a-demo-password"
psql -h 127.0.0.1 -U demowallet_app -d campact_dev -f api/mock-payment/database/schema.sql
psql -h 127.0.0.1 -U demowallet_app -d campact_dev -f database/schema.sql
```

Apply each schema to a fresh database (the DemoWallet schema is also safe to re-run for upgrades). Older checkouts name the CAMPACT schema `campact_db.sql`. To start over on a development database, drop and recreate `campact_dev`, then repeat this step.

### 4. Start both apps

#### Option A: One-command launcher (PowerShell 7, Windows)

From the repository root:

```powershell
pwsh -ExecutionPolicy Bypass -File ./scripts/start-pc-preview.ps1 -Database campact_dev -DbUser demowallet_app -DemoAccounts
```

The script asks for the database password unless `$env:CAMPACT_PG_PASSWORD` is set. It seeds the demo accounts, checks that both apps are healthy, and prints their links. Use `-DbPort`, `-CampactPort`, or `-WalletPort` if the default ports are taken. Press **Ctrl+C** to stop both apps.

#### Option B: Two terminals (any OS)

**Terminal 1: DemoWallet** at http://127.0.0.1:8765

```powershell
$env:MOCK_WALLET_PG_DSN = "pgsql:host=127.0.0.1;port=5432;dbname=campact_dev"
$env:MOCK_WALLET_PG_USER = "demowallet_app"
$env:MOCK_WALLET_PG_PASSWORD = "choose-a-demo-password"
php -S 127.0.0.1:8765 -t api/mock-payment/public api/mock-payment/router.php
```

**Terminal 2: CAMPACT** at http://127.0.0.1:8080

```powershell
$env:CAMPACT_PG_DSN = "pgsql:host=127.0.0.1;port=5432;dbname=campact_dev"
$env:CAMPACT_PG_USER = "demowallet_app"
$env:CAMPACT_PG_PASSWORD = "choose-a-demo-password"
$env:CAMPACT_DEMOWALLET_URL = "http://127.0.0.1:8765/"
php backend/seed-demo-accounts.php
php -S 127.0.0.1:8080 router.php
```

Run `seed-demo-accounts.php` only once per database. If you serve CAMPACT over HTTPS through an authorized reverse proxy, also set `$env:CAMPACT_SECURE_COOKIES = "1"`.

### 5. Sign in

Open http://127.0.0.1:8080 and choose a role. You should see a sign-in form.

If the page says **For design preview only** instead, CAMPACT can’t reach its backend. Make sure you started it with `router.php` (not by opening `index.html` directly) and that the database variables are set in that terminal.

The seed script creates these accounts:

| Role | School ID | Password |
| :--- | :--- | :--- |
| Student | `student` | `student123` |
| Accounting | `accounting` | `accounting123` |
| Registrar | `registrar` | `registrar123` |
| Admin | `admin` | `admin123` |

> **Local use only.** These passwords are public. Don’t seed them on a shared or hosted preview, and don’t leave them active while the apps are reachable on a school or public network.

**Custom admin instead of the seeded accounts:** on a database you have *not* seeded, run `php backend/bootstrap-admin.php` and pass JSON with `school_id`, `full_name`, and `password` on standard input. The bootstrap refuses to run while any active admin exists. After signing in, create the other accounts under **User management**. Student accounts need a program.

## How the workflow fits together

1. **Submit a request (Student).** The student picks a document from the service catalog. Free requests go straight to Registrar processing.
2. **Pay (Student and DemoWallet).** For a paid request, the student chooses DemoWallet or counter payment. With DemoWallet, CAMPACT generates a `qr_...` payment code for the exact amount. The student opens DemoWallet, signs in or registers a separate DemoWallet account, adds demo credits, pays with the code, and then selects **Check payment** in CAMPACT.
3. **Verify payment (Accounting).** CAMPACT matches the stored DemoWallet receipt to the request and amount. Accounting verifies it and issues an official demo receipt (`OR-...`). For counter payments, Accounting enters the cashier reference while recording and verifying the payment.
4. **Process and release (Registrar).** The Registrar completes the checklist, marks the request ready, and records who received the document. The student can follow the request’s progress and see the receipt.
5. **Administer (Admin).** Admins manage accounts, issue 30-minute one-time password reset codes (used from **Forgot password**, or from the command line with `php backend/bootstrap-admin.php --issue-reset SCHOOL-ID`), publish or archive announcements, and review audit logs and integration status. Publishing and archiving are recorded in the audit log.

## Using CAMPACT on a phone

CAMPACT works in mobile browsers.

**Hosted HTTPS preview:** open the shared link on your phone, enter the preview password if asked, and sign in with your assigned role. DemoWallet opens from the student payment screen.

**Local preview from your PC (same Wi-Fi):**

1. Find your PC’s IPv4 address by running `ipconfig` and looking under your active Wi-Fi or Ethernet adapter (for example, `192.168.1.10`).
2. Start both apps bound to `0.0.0.0` so other devices on the network can reach them. Set the same database variables as in step 4, Option B.

   DemoWallet:

   ```powershell
   php -S 0.0.0.0:8765 -t api/mock-payment/public api/mock-payment/router.php
   ```

   CAMPACT (use your PC’s IP in the DemoWallet link):

   ```powershell
   $env:CAMPACT_DEMOWALLET_URL = "http://192.168.1.10:8765/"
   php -S 0.0.0.0:8080 router.php
   ```

3. If Windows Firewall asks, allow ports 8080 and 8765 on **private** networks only.
4. On a phone connected to the same Wi-Fi, open `http://192.168.1.10:8080`. Don’t use `127.0.0.1` on the phone; that address points to the phone itself.

Only do this on a network you trust, since anyone on it can reach the apps and the demo accounts.

## Inspecting data and running tests

**pgAdmin 4:** register a connection with host `127.0.0.1`, port `5432`, database `campact_dev`, and user `demowallet_app`. Then open **Databases → campact_dev → Schemas** to find `campact` and `demowallet`.

**Smoke test** (no backend needed):

```bash
node smoke-test.cjs
```

**Integration test:** run both apps against a disposable database, because the suite creates accounts, requests, and payments. Set `CAMPACT_TEST_URL`, `DEMOWALLET_TEST_URL`, `CAMPACT_TEST_ADMIN_ID`, and `CAMPACT_TEST_ADMIN_PASSWORD`, then run:

```bash
node tests/campact-integration.cjs
```

## Quality assurance

The full QA report is in [`docs/quality-assurance/QA-Documentation.md`](docs/quality-assurance/QA-Documentation.md) (also as a Word file). It lists every defect found and fixed, the 96 automated checks, before/after performance numbers, and the remaining risks.

```bash
npm install && npx playwright install chromium   # one time (browser + QR suites only)
export CAMPACT_PG_DSN="pgsql:host=127.0.0.1;port=5432;dbname=campact_test"
export CAMPACT_PG_USER=demowallet_app CAMPACT_PG_PASSWORD=your-password
npm test                                         # starts both apps, runs all suites, writes tests/qa/results/summary.md
```

Run it against a **disposable** database (schemas applied and demo accounts seeded). The same command runs automatically on every push through GitHub Actions (`.github/workflows/ci.yml`).

## Hosting on GitHub

GitHub stores the code and runs the automated QA on every push; it cannot run PHP/PostgreSQL itself (GitHub Pages is static-only). To run the system from the repository, use **GitHub Codespaces** (open a terminal and run `docker compose up --build`, then open the forwarded ports) or deploy the `Dockerfile` to any container host (for example Render, Railway or Fly.io) with a managed PostgreSQL database. Before any shared or public deployment, read the residual risks in the QA document — especially: do not seed the public demo passwords, add HTTPS and rate limiting in front of the app.

```bash
git init -b main && git add . && git commit -m "CAMPACT with QA fixes and test suite"
git remote add origin https://github.com/<your-user>/<your-repo>.git
git push -u origin main
```

## Keep out of Git

Never commit database passwords, `credentials.json`, preview state files, or DemoWallet ledger data.
