<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') exit(1);
require __DIR__ . '/database.php';

$accounts = [
    'student' => ['Demo Student', 'student123'],
    'accounting' => ['Demo Accounting', 'accounting123'],
    'registrar' => ['Demo Registrar', 'registrar123'],
    'admin' => ['Demo Admin', 'admin123'],
];

try {
    $dsn = getenv('CAMPACT_PG_DSN') ?: '';
    // Only a loopback host is accepted, unless the operator names one extra host on purpose
    // (docker-compose sets CAMPACT_DEMO_SEED_HOST=db for its private, unpublished database container).
    $allowed = '127\.0\.0\.1|localhost|::1';
    $extra = getenv('CAMPACT_DEMO_SEED_HOST') ?: '';
    if (preg_match('/^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/D', $extra)) $allowed .= '|' . preg_quote($extra, '/');
    if (!str_starts_with($dsn, 'pgsql:') || !preg_match('/(?:^|;)host=(?:' . $allowed . ')(?:;|$)/i', substr($dsn, 6))) {
        reject(422, 'Default accounts require a local PostgreSQL server.');
    }
    $db = connectCampact();
    $database = query($db, 'SELECT current_database()')->fetchColumn();
    if (!preg_match('/^campact_(?:dev|demo|test)(?:_[a-z0-9]+)*$/D', $database)) {
        reject(422, 'Use an isolated local CAMPACT development, demo, or test database.');
    }

    $result = atomic($db, function () use ($db, $accounts) {
        $db->exec('LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE');
        $created = 0;
        foreach ($accounts as $role => [$name, $password]) {
            $user = query($db, 'SELECT id, role, full_name, status, password_hash FROM users WHERE school_id = ?', [$role])->fetch();
            if ($user && ($user['role'] !== $role ||
                ($user['full_name'] !== $name && !password_verify($password, $user['password_hash'])))) {
                reject(409, "The username $role is already in use. Use a separate demo database.");
            }
            if (!$user) {
                $user = query($db, "INSERT INTO users (role, school_id, full_name, password_hash, status)
                    VALUES (?, ?, ?, ?, 'active') RETURNING id", [$role, $role, $name, password_hash($password, PASSWORD_BCRYPT)])->fetch();
                $created++;
            }
            if ($role === 'student') {
                query($db, "INSERT INTO student_profiles (user_id, program) VALUES (?, 'Demo Program')
                    ON CONFLICT (user_id) DO NOTHING", [$user['id']]);
            }
        }
        return $created;
    });
    echo "$result CAMPACT demo account(s) created. Existing accounts were kept.\n";
} catch (Throwable $error) {
    fwrite(STDERR, $error->getMessage() . PHP_EOL);
    exit(1);
}
