# Mobile presentation preview

This Windows launcher opens a temporary, password-protected Cloudflare link for **COMPACT Mobile** and **DemoWallet Mobile**. It uses a separate PostgreSQL demo database and fictional credits.

## Prerequisites

- Node.js, PHP with `pdo_pgsql`, PostgreSQL, and Cloudflare's `cloudflared` executable.
- A local PostgreSQL server with the `demowallet_setup` login authorized to create databases owned by `demowallet_app`. The app login owns the preview database and installs the two schemas.
- A private `credentials.json` outside the checkout containing the local PostgreSQL `port`, the setup login's `adminPassword`, and the app login's `appPassword`. By default the script uses the `.demowallet-postgres` folder next to the checkout. Set `SIA_MOBILE_DATA_DIR` to use another folder outside the checkout.

On this setup, the launcher can start a PostgreSQL cluster already initialized in that folder under `cluster`. Otherwise, start PostgreSQL before running the launcher. Set `SIA_MOBILE_PG_BIN` if the PostgreSQL binaries are in a different directory. Set `SIA_MOBILE_CLOUDFLARED` to the executable path if `cloudflared` is unavailable on PATH or as `cloudflared-preview.exe` next to the checkout.

## Start the preview

From the repository root in PowerShell, run:

```powershell
node .\scripts\start-mobile-preview.cjs
```

Wait for **READY** and leave the window open. In a second PowerShell window opened at the same repository root, retrieve the links and demo credentials:

```powershell
$dataDir = $env:SIA_MOBILE_DATA_DIR
if (!$dataDir) { $dataDir = Join-Path (Split-Path (Get-Location).Path) '.demowallet-postgres' }
$preview = Get-Content (Join-Path $dataDir 'phone-preview-state.json') -Raw | ConvertFrom-Json
"COMPACT Mobile    $($preview.url)/"
"DemoWallet Mobile $($preview.url)/wallet/"
"Preview password  $($preview.accessPassword)"
"Student login     $($preview.campus.student.school_id) / $($preview.campus.student.password)"
"Wallet login      $($preview.walletLogin.username) / $($preview.walletLogin.password)"
"Payment code      $($preview.phoneTest.code)"
```

The browser unlock applies to both pages. If the unlock opens COMPACT Mobile, reopen the wallet link to reach DemoWallet Mobile. Each preview runs for 90 minutes. Keep `credentials.json` and the generated `phone-preview-state.json` out of Git.

Run `node .\scripts\start-mobile-preview.cjs --resume` to make a new link with the saved demo database and accounts. Any completed payment remains in the history. To pay again after resuming, start a new request in COMPACT Mobile and use its new payment code.

Run the launcher from the updated checkout when refreshing the link. Before it prints `READY`, it verifies that both apps respond through the protected URL and that the served CAMPACT scripts, stylesheet, and branding files match that checkout.
