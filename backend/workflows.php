<?php
declare(strict_types=1);

const EDITABLE_ROLE_PERMISSIONS = [
    'registrar' => ['view_requests', 'process_release'],
    'accounting' => ['view_requests', 'verify_payments'],
    'admin' => ['view_requests', 'view_audit_log'],
];

function rolePermissions(PDO $db): array {
    $rows = query($db, 'SELECT role, permission, granted FROM role_permissions ORDER BY role, permission')->fetchAll();
    foreach ($rows as &$row) $row['editable'] = in_array($row['permission'], EDITABLE_ROLE_PERMISSIONS[$row['role']] ?? [], true);
    return $rows;
}

function saveRolePermissions(PDO $db, array $actor, array $input): array {
    $role = textInput($input, 'role', 16);
    $changes = $input['permissions'] ?? null;
    if (!isset(EDITABLE_ROLE_PERMISSIONS[$role]) || !is_array($changes) || !$changes) reject(422, 'Choose role permissions.');
    ksort($changes);
    foreach ($changes as $permission => $granted) {
        if (!in_array($permission, EDITABLE_ROLE_PERMISSIONS[$role], true) || !is_bool($granted)) {
            reject(422, 'This permission cannot be changed for this role.');
        }
        $current = query($db, 'SELECT granted FROM role_permissions WHERE role = ? AND permission = ? FOR UPDATE', [$role, $permission])->fetch();
        if (!$current || $current['granted'] === $granted) continue;
        $to = $granted ? 'granted' : 'revoked';
        query($db, 'UPDATE role_permissions SET granted = CAST(? AS boolean) WHERE role = ? AND permission = ?',
            [$granted ? 'true' : 'false', $role, $permission]);
        audit($db, $actor, 'changed_permissions', $role . ': ' . $permission, $granted ? 'revoked' : 'granted', $to);
    }
    return rolePermissions($db);
}

function issuePasswordReset(PDO $db, array $actor, int $id, bool $allowAdmin = false): array {
    $user = query($db, 'SELECT id, role, status, school_id FROM users WHERE id = ? FOR UPDATE', [$id])->fetch();
    if (!$user || $user['status'] !== 'active' || ($user['role'] === 'admin' && !$allowAdmin)) {
        reject(409, 'This account requires its administrator or database operator to issue a reset code.');
    }
    $token = bin2hex(random_bytes(24));
    query($db, 'UPDATE password_resets SET used_at = now() WHERE user_id = ? AND used_at IS NULL', [$id]);
    query($db, "INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, now() + interval '30 minutes')",
        [hash('sha256', $token), $id]);
    audit($db, $actor, 'user_saved', $user['school_id'], null, 'password_reset_issued');
    return ['code' => $token, 'expires_in_minutes' => 30];
}

function redeemPasswordReset(PDO $db, array $input): array {
    $code = textInput($input, 'code', 48);
    $password = passwordInput($input);
    if (!preg_match('/^[a-f0-9]{48}$/D', $code)) reject(422, 'Enter a valid, unused reset code.');
    $hash = hash('sha256', $code);
    $user = query($db, "SELECT u.id, u.role, u.status, u.school_id, u.full_name FROM users u
        JOIN password_resets p ON p.user_id = u.id WHERE p.token_hash = ? FOR UPDATE OF u", [$hash])->fetch();
    if (!$user || $user['status'] !== 'active') reject(422, 'Enter a valid, unused reset code.');
    $used = query($db, 'UPDATE password_resets SET used_at = now()
        WHERE token_hash = ? AND used_at IS NULL AND expires_at > now() RETURNING token_hash', [$hash])->fetch();
    if (!$used) reject(422, 'Enter a valid, unused reset code.');
    query($db, 'UPDATE users SET password_hash = ? WHERE id = ?', [password_hash($password, PASSWORD_BCRYPT), $user['id']]);
    query($db, 'DELETE FROM sessions WHERE user_id = ?', [$user['id']]);
    audit($db, $user, 'user_saved', $user['school_id'], null, 'password_reset_completed');
    return ['role' => $user['role']];
}

function openCorrection(PDO $db, array $request, array $actor, array $input): array {
    $type = textInput($input, 'type', 30);
    $reason = textInput($input, 'reason', 1500);
    if (!in_array($type, ['incomplete_request', 'correction_requested'], true)) reject(422, 'Choose a correction type.');
    if (!in_array($request['status'], ['awaiting_payment', 'verifying_payment', 'processing', 'ready_for_release'], true)
        || query($db, "SELECT 1 FROM exceptions WHERE request_id = ? AND status = 'open'", [$request['id']])->fetchColumn()) {
        reject(409, 'This request is unavailable for a new correction.');
    }
    $case = query($db, 'INSERT INTO exceptions (request_id, type, reason, opened_by) VALUES (?, ?, ?, ?) RETURNING id',
        [$request['id'], $type, $reason, $actor['id']])->fetch();
    changeRequestStatus($db, $request, 'on_hold', 'The Registrar opened a correction case.');
    audit($db, $actor, 'other', $request['request_no'], $request['status'], $type, $reason);
    return $case;
}

function resubmitCorrection(PDO $db, array $request, array $actor, array $input): array {
    $note = textInput($input, 'note', 1500);
    if ($request['status'] !== 'incomplete') reject(409, 'There is no returned correction to submit.');
    $case = query($db, "SELECT id FROM exceptions WHERE request_id = ? AND payment_id IS NULL
        AND status = 'resolved' AND action = 'returned_to_student' ORDER BY id DESC LIMIT 1 FOR UPDATE", [$request['id']])->fetch();
    if (!$case) reject(409, 'There is no returned correction to submit.');
    query($db, "UPDATE exceptions SET status = 'open', action = NULL, reason = ?,
        resolved_by = NULL, resolved_at = NULL WHERE id = ?", [$note, $case['id']]);
    changeRequestStatus($db, $request, 'on_hold', 'Your correction has been sent to the Registrar.');
    audit($db, $actor, 'other', $request['request_no'], 'returned_to_student', 'correction_resubmitted', $note);
    return ['status' => 'on_hold'];
}
