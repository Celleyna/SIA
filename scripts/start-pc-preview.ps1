param(
    [ValidatePattern('^[A-Za-z0-9.-]+$')][string] $DbHost = '127.0.0.1',
    [ValidateRange(1, 65535)][int] $DbPort = 5432,
    [ValidatePattern('^[A-Za-z0-9_-]+$')][string] $Database = 'campact_dev',
    [ValidatePattern('^[A-Za-z0-9_-]+$')][string] $DbUser = 'demowallet_app',
    [ValidateRange(1024, 65535)][int] $CampactPort = 8080,
    [ValidateRange(1024, 65535)][int] $WalletPort = 8765,
    [switch] $DemoAccounts
)

$ErrorActionPreference = 'Stop'
if ($CampactPort -eq $WalletPort) { throw 'Use a different port for each preview.' }

$php = (Get-Command php -CommandType Application -ErrorAction Stop).Source
$extensions = & $php -m
if ($LASTEXITCODE -ne 0 -or $extensions -notcontains 'pdo_pgsql') {
    throw 'Enable the pdo_pgsql extension in the PHP installation on your PATH.'
}

$root = Split-Path -Parent $PSScriptRoot
$campactUrl = "http://127.0.0.1:$CampactPort"
$walletUrl = "http://127.0.0.1:$WalletPort"
$dsn = "pgsql:host=$DbHost;port=$DbPort;dbname=$Database"
$password = $env:CAMPACT_PG_PASSWORD
if (!$password) {
    $secret = Read-Host "PostgreSQL password for $DbUser" -AsSecureString
    $password = [System.Net.NetworkCredential]::new('', $secret).Password
}

$config = @{
    CAMPACT_PG_DSN = $dsn
    CAMPACT_PG_USER = $DbUser
    CAMPACT_PG_PASSWORD = $password
    CAMPACT_DEMOWALLET_URL = "$walletUrl/"
    CAMPACT_SECURE_COOKIES = '0'
    MOCK_WALLET_PG_DSN = $dsn
    MOCK_WALLET_PG_USER = $DbUser
    MOCK_WALLET_PG_PASSWORD = $password
}

function Start-PreviewApp([string] $workingDirectory, [string[]] $arguments) {
    $start = [Diagnostics.ProcessStartInfo]::new($php)
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.WorkingDirectory = $workingDirectory
    foreach ($argument in $arguments) { $start.ArgumentList.Add($argument) }
    foreach ($key in $config.Keys) { $start.Environment[$key] = $config[$key] }
    return [Diagnostics.Process]::Start($start)
}

function Wait-PreviewHealth([Diagnostics.Process] $process, [string] $uri) {
    $lastFailure = 'The app did not report a healthy database connection.'
    for ($attempt = 0; $attempt -lt 12; $attempt++) {
        if ($process.HasExited) {
            throw "The PHP process for $uri exited with code $($process.ExitCode). Check the port and PHP startup output."
        }
        try {
            $result = Invoke-RestMethod -Uri $uri -NoProxy -TimeoutSec 2
            if ($result.status -eq 'ok') { return $result }
        } catch {
            $lastFailure = $_.Exception.Message
        }
        Start-Sleep -Milliseconds 250
    }
    throw "Preview unavailable at $uri. $lastFailure Check the database login and both schemas."
}

$campact = $null
$wallet = $null
try {
    if ($DemoAccounts) {
        $seed = Start-PreviewApp $root @('backend/seed-demo-accounts.php')
        $seed.WaitForExit()
        if ($seed.ExitCode -ne 0) { throw 'CAMPACT demo account setup failed.' }
    }
    $campact = Start-PreviewApp $root @('-S', "127.0.0.1:$CampactPort", 'router.php')
    $wallet = Start-PreviewApp (Join-Path $root 'api/mock-payment') @('-S', "127.0.0.1:$WalletPort", '-t', 'public', 'router.php')
    $portal = Wait-PreviewHealth $campact "$campactUrl/api/campact/health"
    $ledger = Wait-PreviewHealth $wallet "$walletUrl/api/health"
    if ($portal.demowallet_url -ne "$walletUrl/" -or $ledger.storage -ne 'postgresql') {
        throw 'Both previews must be connected to the configured PostgreSQL database.'
    }

    Write-Host "CAMPACT:    $campactUrl/"
    Write-Host "DemoWallet: $walletUrl/"
    Write-Host 'Both local previews are using PostgreSQL. Press Ctrl+C to stop them.'
    while (!$campact.HasExited -and !$wallet.HasExited) { Start-Sleep -Seconds 1 }
    throw 'A preview server stopped unexpectedly.'
} finally {
    foreach ($process in @($campact, $wallet)) {
        if ($null -ne $process -and !$process.HasExited) {
            $process.Kill()
            $process.WaitForExit(5000) | Out-Null
        }
    }
}
