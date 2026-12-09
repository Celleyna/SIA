<?php
declare(strict_types=1);

// Column name => existing API state field. All SQL identifiers come from this map.
const DEMOWALLET_TABLES = [
    'wallets' => ['wallets', 'id', ['name' => 'name', 'balance' => 'balance', 'legacy_token_hash' => 'hash']],
    'accounts' => ['accounts', 'id', ['wallet_id' => 'wallet', 'password_hash' => 'password']],
    'sessions' => ['sessions', 'token_hash', ['wallet_id' => 'wallet', 'expires_at' => 'expires']],
    'requests' => ['payment_requests', 'code', [
        'merchant_id' => 'merchant', 'amount' => 'amount', 'status' => 'status',
        'created_at' => 'created_at', 'payment_reference' => 'reference',
    ]],
    'transactions' => ['transactions', 'reference', [
        'kind' => 'type', 'sender_id' => 'from', 'recipient_id' => 'to', 'amount' => 'amount',
        'request_code' => 'request', 'created_at' => 'created_at',
    ]],
    'keys' => ['idempotency_keys', 'id', ['digest' => 'digest', 'result' => 'result']],
];

// Same advisory lock CAMPACT takes when it creates a DemoWallet payment request.
const DEMOWALLET_LEDGER_LOCK = [1146571852, 1];
// Newest rows returned by the list endpoints (the full history is never needed to serve one wallet).
const DEMOWALLET_LIST_LIMIT = 500;
const DEMOWALLET_CONNECT_TIMEOUT = 5;

/** An empty variable counts as "not configured", so JSON mode still works after `VAR=` is exported. */
function demoWalletUsesPostgres(): bool {
    $dsn = getenv('MOCK_WALLET_PG_DSN');
    return is_string($dsn) && $dsn !== '';
}

/** Raised when PostgreSQL cannot be reached or is too busy; api.php maps it to HTTP 503. */
final class DemoWalletUnavailable extends RuntimeException {}

function demoWalletPostgres(): PDO {
    $dsn = getenv('MOCK_WALLET_PG_DSN');
    if (!is_string($dsn) || !str_starts_with($dsn, 'pgsql:')) {
        throw new RuntimeException('MOCK_WALLET_PG_DSN must be a PostgreSQL PDO DSN.');
    }
    if (!preg_match('/(?:^|;)connect_timeout=/', $dsn)) $dsn .= ';connect_timeout=' . DEMOWALLET_CONNECT_TIMEOUT;
    for ($attempt = 1;; $attempt++) {
        try {
            return new PDO($dsn, getenv('MOCK_WALLET_PG_USER') ?: '', getenv('MOCK_WALLET_PG_PASSWORD') ?: '', [
                PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
                PDO::ATTR_EMULATE_PREPARES => false,
                PDO::ATTR_TIMEOUT => DEMOWALLET_CONNECT_TIMEOUT,
            ]);
        } catch (PDOException $error) {
            // One quick retry rides out a restart or a momentary connection-slot shortage.
            if ($attempt >= 2) throw new DemoWalletUnavailable('Storage is unavailable.', 503, $error);
            usleep(250000);
        }
    }
}

/** Maps a database-level failure that a client can simply retry to a DemoWalletUnavailable. */
function demoWalletTransientError(Throwable $error): ?DemoWalletUnavailable {
    if ($error instanceof DemoWalletUnavailable) return $error;
    if (!$error instanceof PDOException) return null;
    $state = (string) ($error->errorInfo[0] ?? $error->getCode());
    // 55P03 lock timeout, 40P01 deadlock, 40001 serialization, 57014 statement timeout, 08xxx connection.
    if (in_array($state, ['55P03', '40P01', '40001', '57014'], true) || str_starts_with($state, '08')) {
        return new DemoWalletUnavailable('Storage is busy.', 503, $error);
    }
    return null;
}

/** Converts one database row to the API's state entry. */
function demoWalletEntry(string $collection, string $key, array $fields, array $row): array {
    $id = $row[$key];
    $entry = match ($collection) {
        'wallets' => ['id' => $id],
        'requests' => ['code' => $id, 'simulation' => true],
        'transactions' => ['reference' => $id, 'unit' => 'DEMO_CREDITS', 'status' => 'succeeded', 'simulation' => true],
        default => [],
    };
    foreach ($fields as $column => $field) {
        if ($row[$column] === null && in_array($column, ['legacy_token_hash', 'payment_reference'], true)) {
            continue;
        }
        $entry[$field] = match ($column) {
            'balance', 'amount', 'expires_at' => (int) $row[$column],
            'sender_id' => $row[$column] ?? 'DEMO_FAUCET',
            'created_at' => (new DateTimeImmutable($row[$column]))->setTimezone(new DateTimeZone('UTC'))->format(DATE_ATOM),
            'result' => json_decode($row[$column], true, 512, JSON_THROW_ON_ERROR),
            default => $row[$column],
        };
    }
    return $entry;
}

/** Loads the rows of one collection that match $where into $state (parameters are always bound). */
function demoWalletLoad(PDO $db, array &$state, string $collection, string $where = '', array $params = [], string $tail = ''): array {
    [$table, $key, $fields] = DEMOWALLET_TABLES[$collection];
    $columns = implode(', ', [$key, ...array_keys($fields)]);
    $statement = $db->prepare("SELECT $columns FROM demowallet.$table" . ($where === '' ? '' : " WHERE $where") . $tail);
    $statement->execute($params);
    $loaded = [];
    while (($row = $statement->fetch(PDO::FETCH_ASSOC)) !== false) {
        $state[$collection][$row[$key]] = $loaded[$row[$key]] = demoWalletEntry($collection, $key, $fields, $row);
    }
    return $loaded;
}

function demoWalletEmptyState(): array {
    return array_fill_keys(array_keys(DEMOWALLET_TABLES), []);
}

/** Whole ledger. Only the JSON importer needs this; request handling uses the scoped reader below. */
function readDemoWalletState(PDO $db): array {
    $state = demoWalletEmptyState();
    foreach (DEMOWALLET_TABLES as $collection => [$table]) {
        $order = in_array($collection, ['requests', 'transactions'], true) ? ' ORDER BY recorded_order' : '';
        demoWalletLoad($db, $state, $collection, '', [], $order);
    }
    return $state;
}

/**
 * Loads only the rows one API call can touch, so latency no longer grows with the size of the ledger.
 * $scope keys (all optional): session, legacy_hash, account, request, transaction, wallets[], idem,
 * list_requests, list_transactions. Rows are tracked by the same keys the handlers already use.
 */
function readDemoWalletScopedState(PDO $db, array $scope): array {
    $state = demoWalletEmptyState();
    $wallets = array_values(array_filter($scope['wallets'] ?? [], 'is_string'));
    $authWallet = null;

    if (isset($scope['session'])) {
        foreach (demoWalletLoad($db, $state, 'sessions', 'token_hash = ?', [$scope['session']]) as $session) {
            $wallets[] = $authWallet = $session['wallet'];
        }
    } elseif (isset($scope['legacy_hash'])) {
        foreach (demoWalletLoad($db, $state, 'wallets', 'legacy_token_hash = ?', [$scope['legacy_hash']]) as $wallet) {
            $authWallet = $wallet['id'];
        }
    }
    if (isset($scope['account'])) {
        foreach (demoWalletLoad($db, $state, 'accounts', 'id = ?', [$scope['account']]) as $account) $wallets[] = $account['wallet'];
    }
    if (isset($scope['request'])) {
        foreach (demoWalletLoad($db, $state, 'requests', 'code = ?', [$scope['request']]) as $request) $wallets[] = $request['merchant'];
    }
    if (isset($scope['transaction'])) {
        foreach (demoWalletLoad($db, $state, 'transactions', 'reference = ?', [$scope['transaction']]) as $transaction) {
            array_push($wallets, $transaction['from'], $transaction['to']);
        }
    }
    if ($authWallet !== null) {
        $limit = ' LIMIT ' . DEMOWALLET_LIST_LIMIT;
        if (!empty($scope['list_requests'])) {
            $rows = demoWalletLoad($db, $state, 'requests', 'merchant_id = ?', [$authWallet], ' ORDER BY recorded_order DESC' . $limit);
            $state['requests'] = array_reverse($rows, true) + $state['requests'];
        }
        if (!empty($scope['list_transactions'])) {
            $rows = demoWalletLoad($db, $state, 'transactions', 'sender_id = ? OR recipient_id = ?', [$authWallet, $authWallet],
                ' ORDER BY recorded_order DESC' . $limit);
            $state['transactions'] = array_reverse($rows, true) + $state['transactions'];
            foreach ($rows as $transaction) array_push($wallets, $transaction['from'], $transaction['to']);
        }
        if (isset($scope['idem'])) {
            demoWalletLoad($db, $state, 'keys', 'id = ?', [$authWallet . ':' . $scope['idem']]);
        }
        $wallets[] = $authWallet;
    }

    $wallets = array_values(array_diff(array_unique($wallets), ['DEMO_FAUCET', '']));
    $missing = array_values(array_diff($wallets, array_keys($state['wallets'])));
    if ($missing) {
        demoWalletLoad($db, $state, 'wallets', 'id IN (' . implode(', ', array_fill(0, count($missing), '?')) . ')', $missing);
    }
    return $state;
}

function writeDemoWalletState(PDO $db, array $before, array $after): void {
    foreach (DEMOWALLET_TABLES as $collection => [$table, $key, $fields]) {
        $previous = $before[$collection];
        $current = $after[$collection];
        $changed = array_filter($current, fn($entry, $id) => ($previous[$id] ?? null) !== $entry, ARRAY_FILTER_USE_BOTH);
        if (!$changed) continue;

        $names = array_keys($fields);
        $columns = implode(', ', [$key, ...$names]);
        $parameters = implode(', ', array_fill(0, count($names) + 1, '?'));
        $updates = implode(', ', array_map(fn($column) => "$column = EXCLUDED.$column", $names));
        $upsert = $db->prepare("INSERT INTO demowallet.$table ($columns) VALUES ($parameters)
            ON CONFLICT ($key) DO UPDATE SET $updates");

        foreach ($changed as $id => $entry) {
            $values = [$id];
            foreach ($fields as $column => $field) {
                $value = $entry[$field] ?? null;
                $values[] = match ($column) {
                    'sender_id' => $value === 'DEMO_FAUCET' ? null : $value,
                    'result' => json_encode($value, JSON_THROW_ON_ERROR),
                    default => $value,
                };
            }
            $upsert->execute($values);
        }
    }

    // Logout and session expiry are the only operations that remove stored rows.
    $removedSessions = array_diff_key($before['sessions'], $after['sessions']);
    if ($removedSessions) {
        $delete = $db->prepare('DELETE FROM demowallet.sessions WHERE token_hash = ?');
        foreach (array_keys($removedSessions) as $hash) $delete->execute([$hash]);
    }
}

/** Housekeeping that the scoped reader cannot do implicitly: expired sessions and stale idempotency keys. */
function demoWalletPrune(PDO $db): void {
    $db->prepare('DELETE FROM demowallet.sessions WHERE expires_at <= ?')->execute([time()]);
    // A client has no reason to replay an Idempotency-Key a week later. Older databases may predate the column.
    $hasColumn = $db->query("SELECT 1 FROM information_schema.columns WHERE table_schema = 'demowallet'
        AND table_name = 'idempotency_keys' AND column_name = 'created_at'")->fetchColumn();
    if ($hasColumn) $db->exec("DELETE FROM demowallet.idempotency_keys WHERE created_at < now() - interval '7 days'");
}

/**
 * Runs $operation against the ledger inside one transaction.
 *  - $scope === null: whole ledger (importer).
 *  - $write === false: read-only snapshot, no ledger lock; a mutation is rejected.
 *  - $write === true: serialised behind the ledger lock so balances, receipts and requests commit together.
 */
function demoWalletPostgresTransaction(callable $operation, ?array $scope = null, bool $write = true): mixed {
    try {
        $db = demoWalletPostgres();
        $db->beginTransaction();
        try {
            if (!$write) $db->exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
            // Fail fast with a retryable 503 instead of queueing forever behind a stuck writer.
            $db->exec("SET LOCAL lock_timeout = '5s'");
            $db->exec("SET LOCAL statement_timeout = '15s'");
            $db->exec("SET LOCAL TIME ZONE 'UTC'");
            if ($write) $db->query('SELECT pg_advisory_xact_lock(' . implode(', ', DEMOWALLET_LEDGER_LOCK) . ')');
            $state = $scope === null ? readDemoWalletState($db) : readDemoWalletScopedState($db, $scope);
            $before = $state;
            $result = $operation($state);
            if ($before !== $state) {
                if (!$write) throw new RuntimeException('A read-only request tried to change the ledger.');
                writeDemoWalletState($db, $before, $state);
            }
            if ($write && $scope !== null && isset($scope['account'])) demoWalletPrune($db);
            $db->commit();
            return $result;
        } finally {
            if ($db->inTransaction()) $db->rollBack();
        }
    } catch (Throwable $error) {
        throw demoWalletTransientError($error) ?? $error;
    }
}
