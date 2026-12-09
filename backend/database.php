<?php
declare(strict_types=1);

final class CampactError extends RuntimeException {}

function reject(int $status, string $message): never {
    throw new CampactError($message, $status);
}

// bcrypt hash of a throw-away value at the default cost. Used so an unknown school ID costs the same as a wrong password.
const CAMPACT_DUMMY_HASH = '$2y$10$TDOYPEvdkpGSKxV97mP2M.silfMTgXP6sZxdE30ZaBE77QME4MKj2';
const CAMPACT_CONNECT_TIMEOUT = 5;
// All dates, "today" counters, weekly/monthly figures and OR-<year> follow campus time unless overridden.
const CAMPACT_DEFAULT_TIMEZONE = 'Asia/Manila';

function connectCampact(): PDO {
    $dsn = getenv('CAMPACT_PG_DSN');
    if (!$dsn || !str_starts_with($dsn, 'pgsql:')) reject(503, 'CAMPACT storage is unavailable.');
    // Without a timeout an unreachable database makes every page hang until the browser gives up.
    if (!preg_match('/(?:^|;)connect_timeout=/', $dsn)) $dsn .= ';connect_timeout=' . CAMPACT_CONNECT_TIMEOUT;
    for ($attempt = 1;; $attempt++) {
        try {
            $db = new PDO($dsn, getenv('CAMPACT_PG_USER') ?: '', getenv('CAMPACT_PG_PASSWORD') ?: '', [
                PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
                PDO::ATTR_EMULATE_PREPARES => false,
                PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                PDO::ATTR_TIMEOUT => CAMPACT_CONNECT_TIMEOUT,
            ]);
            break;
        } catch (PDOException $error) {
            if ($attempt >= 2) {
                error_log('CAMPACT could not connect: ' . $error->getMessage());
                reject(503, 'CAMPACT storage is temporarily unavailable. Please try again in a moment.');
            }
            usleep(250000); // one quick retry rides out a restart or a momentary connection-slot shortage
        }
    }
    $timezone = getenv('CAMPACT_TIMEZONE') ?: CAMPACT_DEFAULT_TIMEZONE;
    if (!preg_match('/^[A-Za-z0-9_+\-\/]{1,64}$/D', $timezone)) $timezone = CAMPACT_DEFAULT_TIMEZONE;
    // Waiting on a lock or a runaway query fails fast (HTTP 503, retryable) instead of hanging the request.
    $db->exec("SET search_path TO pg_catalog, campact; SET lock_timeout = '5s'; SET statement_timeout = '20s'");
    query($db, "SELECT set_config('TimeZone', ?, false)", [$timezone]);
    return $db;
}

/** True for failures a client can simply retry: lock timeout, deadlock, serialization, statement timeout, dropped connection. */
function isTransientDatabaseError(Throwable $error): bool {
    if (!$error instanceof PDOException) return false;
    $state = (string) ($error->errorInfo[0] ?? $error->getCode());
    return in_array($state, ['55P03', '40P01', '40001', '57014'], true) || str_starts_with($state, '08');
}

function query(PDO $db, string $sql, array $params = []): PDOStatement {
    $statement = $db->prepare($sql);
    $statement->execute($params);
    return $statement;
}

function atomic(PDO $db, callable $operation): mixed {
    $db->beginTransaction();
    try {
        $result = $operation();
        $db->commit();
        return $result;
    } finally {
        if ($db->inTransaction()) $db->rollBack();
    }
}

function textInput(array $input, string $key, int $limit, bool $required = true): string {
    $value = $input[$key] ?? '';
    if (!is_string($value) || str_contains($value, "\0") || strlen($value) > $limit || ($required && trim($value) === '')) {
        reject(422, "Check the $key field.");
    }
    return trim($value);
}

function passwordInput(array $input): string {
    $value = $input['password'] ?? null;
    if (!is_string($value) || strlen($value) < 8 || strlen($value) > 72 || str_contains($value, "\0")) {
        reject(422, 'Use a password of 8 to 72 bytes.');
    }
    return $value;
}

function allowRole(array $user, string ...$roles): void {
    if (!in_array($user['role'], $roles, true)) reject(403, 'This action is unavailable for your role.');
}

function requirePermission(PDO $db, array $user, string $permission): void {
    if (!query($db, 'SELECT granted FROM role_permissions WHERE role = ? AND permission = ?', [$user['role'], $permission])->fetchColumn()) {
        reject(403, 'Your role does not have permission for this action.');
    }
}

function setActor(PDO $db, array $user): void {
    query($db, "SELECT set_config('campact.user_id', ?, true)", [(string) $user['id']]);
}

function audit(PDO $db, array $user, string $action, string $record, ?string $from, string $to, ?string $reason = null): void {
    query($db, 'INSERT INTO audit_logs (user_id, actor, role, action, record, change_from, change_to, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [$user['id'], $user['full_name'], $user['role'], $action, $record, $from, $to, $reason]);
}

function findRequest(PDO $db, int $id, array $user, bool $lock = false): array {
    $sql = 'SELECT r.*, s.name AS service_name FROM document_requests r JOIN services s ON s.id = r.service_id WHERE r.id = ?';
    $params = [$id];
    if ($user['role'] === 'student') {
        $sql .= ' AND r.student_id = ?';
        $params[] = $user['id'];
    }
    $request = query($db, $sql . ($lock ? ' FOR UPDATE OF r' : ''), $params)->fetch();
    if (!$request) reject(404, 'Document request not found.');
    return $request;
}

function changeRequestStatus(PDO $db, array $request, string $status, ?string $holdReason = null): void {
    query($db, 'UPDATE document_requests SET status = ?, hold_reason = ? WHERE id = ?', [$status, $holdReason, $request['id']]);
}
