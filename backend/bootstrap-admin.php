<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') exit(1);
require __DIR__ . '/database.php';
require __DIR__ . '/workflows.php';

try {
    if (($argv[1] ?? '') === '--issue-reset') {
        $schoolId = textInput(['school_id' => $argv[2] ?? ''], 'school_id', 80);
        $db = connectCampact();
        $reset = atomic($db, function () use ($db, $schoolId) {
            $admin = query($db, "SELECT id, school_id, role, full_name FROM users
                WHERE school_id = ? AND role = 'admin' AND status = 'active' FOR UPDATE", [$schoolId])->fetch();
            if (!$admin) reject(404, 'Active administrator account not found.');
            return issuePasswordReset($db, $admin, (int) $admin['id'], true);
        });
        echo json_encode($reset, JSON_THROW_ON_ERROR) . PHP_EOL;
        exit;
    }
    $input = json_decode(file_get_contents('php://stdin'), true, 512, JSON_THROW_ON_ERROR);
    if (!is_array($input)) reject(422, 'Expected admin setup fields as JSON.');
    $db = connectCampact();
    $admin = atomic($db, function () use ($db, $input) {
        $db->exec('LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE');
        if (query($db, "SELECT 1 FROM users WHERE role = 'admin' AND status = 'active' LIMIT 1")->fetchColumn()) {
            reject(409, 'An active CAMPACT administrator already exists.');
        }
        return query($db, "INSERT INTO users (role, school_id, full_name, password_hash, status) VALUES ('admin', ?, ?, ?, 'active') RETURNING school_id",
            [textInput($input, 'school_id', 80), textInput($input, 'full_name', 120), password_hash(passwordInput($input), PASSWORD_BCRYPT)])->fetchColumn();
    });
    echo "Created CAMPACT admin: $admin\n";
} catch (Throwable $error) {
    fwrite(STDERR, $error->getMessage() . PHP_EOL);
    exit(1);
}
