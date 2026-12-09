<?php
declare(strict_types=1);

require __DIR__ . '/database.php';
require __DIR__ . '/payments.php';
require __DIR__ . '/workflows.php';

const CAMPACT_SESSION_COOKIE = 'campact_session';

function sessionCookie(string $value, int $expires): void {
    setcookie(CAMPACT_SESSION_COOKIE, $value, [
        'expires' => $expires, 'path' => '/', 'httponly' => true,
        'secure' => getenv('CAMPACT_SECURE_COOKIES') === '1' || ($_SERVER['HTTPS'] ?? '') === 'on',
        'samesite' => 'Lax',
    ]);
}

function loginUser(PDO $db, array $input): array {
    $id = textInput($input, 'school_id', 80);
    $password = passwordInput($input);
    $user = query($db, 'SELECT u.id, u.role, u.full_name, u.school_id, u.status, u.password_hash, p.program
        FROM users u LEFT JOIN student_profiles p ON p.user_id = u.id WHERE u.school_id = ?', [$id])->fetch(); // no row lock: bcrypt below is slow and must not block other requests
    $hash = $user['password_hash'] ?? CAMPACT_DUMMY_HASH;
    if (!password_verify($password, $hash) || !$user || $user['status'] !== 'active') reject(401, 'Invalid school ID or password.');
    if (isset($input['role']) && $input['role'] !== $user['role']) reject(401, 'Invalid school ID or password for this role.');

    $token = bin2hex(random_bytes(32));
    query($db, 'DELETE FROM sessions WHERE expires_at <= now() OR (token_hash = ? AND user_id = ?)', [sessionHash(), $user['id']]);
    query($db, "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, now() + interval '8 hours')", [hash('sha256', $token), $user['id']]);
    query($db, 'UPDATE users SET last_login_at = now() WHERE id = ?', [$user['id']]);
    unset($user['password_hash']);
    return [$user, $token];
}

function sessionHash(): string {
    $cookie = $_COOKIE[CAMPACT_SESSION_COOKIE] ?? '';
    return is_string($cookie) && preg_match('/^[a-f0-9]{64}$/D', $cookie) ? hash('sha256', $cookie) : '';
}

function authenticatedUser(PDO $db): array {
    $user = query($db, "SELECT u.id, u.role, u.school_id, u.full_name, p.program FROM sessions s JOIN users u ON u.id = s.user_id
        LEFT JOIN student_profiles p ON p.user_id = u.id
        WHERE s.token_hash = ? AND s.expires_at > now() AND u.status = 'active'", [sessionHash()])->fetch();
    if (!$user) reject(401, 'Sign in to continue.');
    return $user;
}

function inputBody(): array {
    if (($_SERVER['HTTP_X_CAMPACT_REQUEST'] ?? '') !== '1'
        || strtolower(explode(';', $_SERVER['CONTENT_TYPE'] ?? '')[0]) !== 'application/json') {
        reject(415, 'CAMPACT requests must use JSON.');
    }
    $body = file_get_contents('php://input', false, null, 0, 16385);
    if ($body === false || strlen($body) > 16384) reject(413, 'Request too large.');
    $result = json_decode($body, true);
    if (!is_array($result) || !str_starts_with(ltrim($body), '{')) reject(400, 'Expected a JSON object.');
    return $result;
}

function createRequest(PDO $db, array $user, array $input): array {
    allowRole($user, 'student');
    $service = query($db, 'SELECT id, fee_per_copy FROM services WHERE id = ? AND is_active', [positiveId($input['service_id'] ?? null)])->fetch();
    if (!$service) reject(422, 'Choose an available service.');
    $copies = positiveId($input['copies'] ?? null);
    if ($copies > 20 || $service['fee_per_copy'] * $copies > 1000000) reject(422, 'The requested copy count exceeds the allowed limit.');
    $program = query($db, 'SELECT program FROM student_profiles WHERE user_id = ?', [$user['id']])->fetchColumn();
    if (!$program) reject(409, 'Your student profile has no program. Contact an administrator.');
    $category = array_key_exists('ticket_category_id', $input) && $input['ticket_category_id'] !== null
        ? positiveId($input['ticket_category_id']) : null;
    if ($category !== null && ($category > 32767 || !query($db, 'SELECT 1 FROM ticket_categories WHERE id = ?', [$category])->fetchColumn())) {
        reject(422, 'Choose an available ticket category.');
    }
    $amount = $service['fee_per_copy'] * $copies;
    $status = $amount === 0 ? 'processing' : 'awaiting_payment';
    return query($db, 'INSERT INTO document_requests (student_id, service_id, ticket_category_id, program, copies, description, fee_per_copy, total_amount, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id, request_no, status',
        [$user['id'], $service['id'], $category, $program, $copies, textInput($input, 'description', 1500, false), $service['fee_per_copy'], $amount, $status])->fetch();
}

function positiveId(mixed $value): int {
    if (!is_int($value) || $value < 1 || $value > 2147483647) reject(422, 'Choose a valid record.');
    return $value;
}

function requestDetail(PDO $db, int $id, array $user, ?int $paymentId = null): array {
    if ($user['role'] !== 'student') requirePermission($db, $user, 'view_requests');
    $request = findRequest($db, $id, $user);
    $request['payment'] = query($db, 'SELECT p.id, p.txn_no, p.method, p.gateway, p.verification, p.amount,
        p.demowallet_request_code, p.demowallet_reference, p.reject_remarks, o.or_no
        FROM payments p LEFT JOIN official_receipts o ON o.payment_id = p.id WHERE p.request_id = ?' .
        ($paymentId === null ? ' ORDER BY p.id DESC LIMIT 1' : ' AND p.id = ?'),
        $paymentId === null ? [$id] : [$id, $paymentId])->fetch() ?: null;
    $request['exception'] = query($db, 'SELECT id, status, action, reason, payment_id FROM exceptions
        WHERE request_id = ? ORDER BY id DESC LIMIT 1', [$id])->fetch() ?: null;
    if ($user['role'] === 'student') {
        unset($request['payment']['reject_remarks']);
        if (($request['exception']['action'] ?? null) !== 'returned_to_student') $request['exception'] = null;
    }
    $request['steps'] = query($db, 'SELECT id, label, completed_at FROM processing_steps WHERE request_id = ? ORDER BY step_order', [$id])->fetchAll();
    $request['tracker'] = query($db, 'SELECT submitted, paid, verified, processing, ready, released FROM v_request_tracker WHERE request_id = ?', [$id])->fetch();
    if ($user['role'] === 'registrar') {
        $request['status_history'] = query($db, 'SELECT h.old_status, h.new_status, h.changed_at, u.full_name AS changed_by
            FROM request_status_history h LEFT JOIN users u ON u.id = h.changed_by WHERE h.request_id = ?
            ORDER BY h.id DESC', [$id])->fetchAll();
    }
    if ($user['role'] === 'registrar' && $request['status'] === 'released') {
        $request['release'] = query($db, 'SELECT received_by, released_at FROM releases WHERE request_id = ?', [$id])->fetch() ?: null;
    }
    return $request;
}

function reviewException(PDO $db, array $actor, int $id, string $action, array $input): array {
    $reason = textInput($input, 'reason', 1500);
    $requestId = query($db, 'SELECT request_id FROM exceptions WHERE id = ?', [$id])->fetchColumn();
    if (!$requestId) reject(404, 'Exception case not found.');
    $request = findRequest($db, (int) $requestId, $actor, true);
    $case = query($db, 'SELECT e.status, e.action, e.payment_id, p.gateway, p.verification FROM exceptions e
        LEFT JOIN payments p ON p.id = e.payment_id AND p.request_id = e.request_id
        WHERE e.id = ? FOR UPDATE OF e', [$id])->fetch();
    if (!$case || $case['status'] !== 'open' ||
        !in_array($request['status'], ['on_hold', 'incomplete', 'awaiting_payment', 'verifying_payment'], true)) {
        reject(409, 'This case is no longer available for Registrar review.');
    }
    if ($action === 'refer-back') {
        if ($case['payment_id'] !== null || $case['action'] !== 'escalated_to_accounting') reject(409, 'This correction is not with Accounting.');
        query($db, 'UPDATE exceptions SET action = NULL, reason = ? WHERE id = ?', [$reason, $id]);
        $status = 'on_hold';
        $decision = 'referred_to_registrar';
    } elseif ($case['action']) {
        reject(409, 'This case is already with Accounting.');
    } elseif ($action === 'resolve') {
        if ($case['payment_id'] !== null) reject(409, 'Accounting must resolve a payment exception.');
        $payment = livePayment($db, $request);
        $status = !$request['total_amount'] || ($payment['verification'] ?? null) === 'verified' ? 'processing'
            : (($payment['gateway'] ?? null) === 'paid' ? 'verifying_payment' : 'awaiting_payment');
        query($db, "UPDATE exceptions SET status = 'resolved', action = 'resolved', reason = ?,
            resolved_by = ?, resolved_at = now() WHERE id = ?", [$reason, $actor['id'], $id]);
        $decision = 'resolved';
    } elseif ($action === 'return') {
        query($db, "UPDATE exceptions SET status = 'resolved', action = 'returned_to_student', reason = ?,
            resolved_by = ?, resolved_at = now() WHERE id = ?", [$reason, $actor['id'], $id]);
        $status = $case['verification'] === 'rejected' && $case['gateway'] === 'pending' ? 'awaiting_payment' : 'incomplete';
        $decision = 'returned_to_student';
    } else {
        query($db, "UPDATE exceptions SET action = 'escalated_to_accounting', reason = ? WHERE id = ?", [$reason, $id]);
        $status = 'on_hold';
        $decision = 'escalated_to_accounting';
    }
    changeRequestStatus($db, $request, $status, match ($decision) {
        'escalated_to_accounting' => 'Registrar escalated this case to Accounting.',
        'referred_to_registrar' => 'Accounting referred this correction to the Registrar.',
        default => null,
    });
    audit($db, $actor, 'other', $request['request_no'], 'open', $decision, $reason);
    return ['status' => $status, 'action' => $decision];
}

function resubmitReturnedPayment(PDO $db, array $request, array $actor): array {
    if ($request['status'] !== 'incomplete') reject(409, 'This request has no returned payment to review.');
    $case = query($db, "SELECT e.id FROM exceptions e JOIN payments p ON p.id = e.payment_id AND p.request_id = e.request_id
        WHERE e.request_id = ? AND e.status = 'resolved' AND e.action = 'returned_to_student'
          AND p.gateway = 'paid' AND p.verification = 'rejected'
        ORDER BY e.id DESC LIMIT 1 FOR UPDATE OF e", [$request['id']])->fetch();
    if (!$case) reject(409, 'This request has no returned payment to review.');
    query($db, "UPDATE exceptions SET status = 'open', action = 'escalated_to_accounting',
        resolved_by = NULL, resolved_at = NULL WHERE id = ?", [$case['id']]);
    changeRequestStatus($db, $request, 'on_hold', 'The original payment has been sent back to Accounting for review.');
    audit($db, $actor, 'other', $request['request_no'], 'returned_to_student', 'escalated_to_accounting');
    return ['status' => 'on_hold'];
}

function processRequest(PDO $db, array $request, array $user, string $action, array $input): array {
    if ($action === 'release') {
        if ($request['status'] !== 'ready_for_release') reject(409, 'Mark the request ready before releasing it.');
        if (($input['id_checked'] ?? null) !== true) reject(422, 'Confirm that you checked the ID presented.');
        $receivedBy = textInput($input, 'received_by', 150);
        query($db, 'INSERT INTO releases (request_id, released_by, received_by) VALUES (?, ?, ?)', [$request['id'], $user['id'], $receivedBy]);
        changeRequestStatus($db, $request, 'released');
        audit($db, $user, 'released_document', $request['request_no'], 'ready_for_release', 'released', 'Registrar confirmed ID at pickup.');
        return ['status' => 'released'];
    }

    if ($request['status'] !== 'processing') reject(409, 'This request is not in processing.');
    if ($action === 'step') {
        $updated = query($db, 'UPDATE processing_steps SET completed_by = ?, completed_at = now() WHERE id = ? AND request_id = ?',
            [$user['id'], positiveId($input['step_id'] ?? null), $request['id']]);
        if (!$updated->rowCount()) reject(404, 'Processing step not found.');
        return ['status' => 'processing'];
    }

    $steps = query($db, 'SELECT count(*) AS total, count(*) FILTER (WHERE completed_at IS NULL) AS incomplete FROM processing_steps WHERE request_id = ?', [$request['id']])->fetch();
    if (!$steps['total'] || $steps['incomplete']) reject(409, 'Complete every checklist item before marking this request ready.');
    changeRequestStatus($db, $request, 'ready_for_release');
    return ['status' => 'ready_for_release'];
}

function createUser(PDO $db, array $actor, array $input): array {
    $role = textInput($input, 'role', 16);
    if (!in_array($role, ['student', 'accounting', 'registrar', 'admin'], true)) reject(422, 'Choose a valid role.');
    $user = query($db, "INSERT INTO users (role, school_id, full_name, password_hash, status) VALUES (?, ?, ?, ?, 'active')
        ON CONFLICT (school_id) DO NOTHING RETURNING id, school_id, role, status", [$role, textInput($input, 'school_id', 80),
        textInput($input, 'full_name', 120), password_hash(passwordInput($input), PASSWORD_BCRYPT)])->fetch();
    if (!$user) reject(409, 'That school ID already exists.');
    if ($role === 'student') query($db, 'INSERT INTO student_profiles (user_id, program) VALUES (?, ?)', [$user['id'], textInput($input, 'program', 120)]);
    audit($db, $actor, 'user_saved', $user['school_id'], null, 'active');
    return $user;
}

function dashboard(PDO $db, array $user): array {
    $role = $user['role'];
    $sql = match ($role) {
        'student' => 'SELECT active_requests, awaiting_payment, ready_for_pickup FROM v_student_dashboard WHERE student_id = ?',
        'accounting' => 'SELECT pending, paid_today, failed FROM v_accounting_dashboard',
        'registrar' => 'SELECT new_requests, awaiting_payment_verification, in_processing, ready_for_release FROM v_registrar_dashboard',
        'admin' => 'SELECT active_users, requests_this_month, payments_recorded, flagged_events FROM v_admin_dashboard',
    };
    return array_values(query($db, $sql, $role === 'student' ? [$user['id']] : [])->fetch() ?: [0, 0, 0]);
}

function readRoute(PDO $db, array $user, string $path): mixed {
    if ($path === 'me') return $user;
    if ($path === 'dashboard') return dashboard($db, $user);
    if ($path === 'announcements') {
        $sql = 'SELECT id, title, body, audience, is_active, created_at FROM announcements';
        $admin = $user['role'] === 'admin';
        if (!$admin) $sql .= ' WHERE is_active AND (audience IS NULL OR audience = ?)';
        return query($db, $sql . ' ORDER BY created_at DESC, id DESC', $admin ? [] : [$user['role']])->fetchAll();
    }
    if ($path === 'services') return query($db, 'SELECT id, name, description, fee_per_copy, processing_days FROM services WHERE is_active ORDER BY name')->fetchAll();
    if ($path === 'ticket-categories') return query($db, 'SELECT id, name FROM ticket_categories ORDER BY name')->fetchAll();
    if ($path === 'exceptions') {
        allowRole($user, 'registrar', 'accounting');
        requirePermission($db, $user, 'view_requests');
        $where = $user['role'] === 'accounting' ? " WHERE e.status = 'open' AND e.action = 'escalated_to_accounting'" : '';
        return query($db, "SELECT e.id, e.type, e.status, e.action, e.reason, e.opened_at, e.payment_id,
            r.id AS request_id, r.request_no, student.full_name AS student_name, s.name AS service_name,
            p.txn_no, p.gateway, p.verification, p.reject_remarks
            FROM exceptions e JOIN document_requests r ON r.id = e.request_id
            JOIN users student ON student.id = r.student_id JOIN services s ON s.id = r.service_id
            LEFT JOIN payments p ON p.id = e.payment_id AND p.request_id = r.id" .
            $where . " ORDER BY (e.status = 'open') DESC, e.id DESC")->fetchAll();
    }
    if ($path === 'payment-history' || preg_match('/^payment-history\/([1-9][0-9]{0,9})$/D', $path, $history)) {
        allowRole($user, 'accounting', 'admin');
        requirePermission($db, $user, 'view_requests');
        if (isset($history[1])) {
            $requestId = query($db, 'SELECT request_id FROM payments WHERE id = ?', [$history[1]])->fetchColumn();
            if (!$requestId) reject(404, 'Payment attempt not found.');
            return requestDetail($db, (int) $requestId, $user, (int) $history[1]);
        }
        return query($db, 'SELECT r.id, r.request_no, r.status, r.total_amount, s.name AS service_name,
            p.id AS payment_id, p.txn_no, p.created_at, p.method, p.gateway, p.verification
            FROM payments p JOIN document_requests r ON r.id = p.request_id JOIN services s ON s.id = r.service_id
            ORDER BY p.id DESC')->fetchAll();
    }
    if ($path === 'requests') {
        if ($user['role'] !== 'student') requirePermission($db, $user, 'view_requests');
        $studentName = $user['role'] === 'registrar' ? ', student.full_name AS student_name' : '';
        $sql = 'SELECT r.id, r.request_no, r.status, r.total_amount, r.created_at, s.name AS service_name,
            p.method, p.gateway, p.verification,
            EXISTS (SELECT 1 FROM exceptions e WHERE e.request_id = r.id AND e.status = \'open\'
                AND e.action = \'escalated_to_accounting\' AND e.payment_id = p.id AND p.verification = \'rejected\') AS escalated' .
            $studentName . ' FROM document_requests r
            JOIN services s ON s.id = r.service_id JOIN users student ON student.id = r.student_id
            LEFT JOIN LATERAL (
                SELECT id, method, gateway, verification FROM payments WHERE request_id = r.id ORDER BY id DESC LIMIT 1
            ) p ON true';
        $own = $user['role'] === 'student';
        return query($db, $sql . ($own ? ' WHERE r.student_id = ?' : '') . ' ORDER BY r.id DESC', $own ? [$user['id']] : [])->fetchAll();
    }
    if (preg_match('/^requests\/([1-9][0-9]{0,9})$/D', $path, $m)) return requestDetail($db, (int) $m[1], $user);
    if ($path === 'users') {
        allowRole($user, 'admin');
        requirePermission($db, $user, 'manage_users');
        return query($db, 'SELECT id, school_id, full_name, role, status FROM users ORDER BY full_name, id')->fetchAll();
    }
    if ($path === 'role-permissions') {
        allowRole($user, 'admin');
        requirePermission($db, $user, 'manage_users');
        return rolePermissions($db);
    }
    if ($path === 'audit' || $path === 'audit/export') {
        allowRole($user, 'admin');
        requirePermission($db, $user, 'view_audit_log');
        return query($db, 'SELECT occurred_at, actor, role, action, record, change_from, change_to, reason FROM audit_logs
            ORDER BY id DESC' . ($path === 'audit' ? ' LIMIT 100' : ''))->fetchAll();
    }
    if ($path === 'request-volume') {
        allowRole($user, 'admin');
        requirePermission($db, $user, 'view_requests');
        return query($db, "WITH weeks AS (
            SELECT (date_trunc('week', current_date) - n * interval '1 week')::date AS start_date FROM generate_series(0, 5) AS n
        ) SELECT start_date,
            (SELECT count(*) FROM document_requests WHERE created_at >= start_date AND created_at < start_date + 7) AS submitted,
            (SELECT count(*) FROM releases WHERE released_at >= start_date AND released_at < start_date + 7) AS released
            FROM weeks ORDER BY start_date")->fetchAll();
    }
    if ($path === 'integration') {
        allowRole($user, 'admin');
        return [['name' => 'CAMPACT API', 'status' => 'Online'], ['name' => 'DemoWallet payment storage',
            'status' => query($db, "SELECT to_regclass('demowallet.payment_requests') IS NOT NULL")->fetchColumn() ? 'Connected' : 'Unavailable']];
    }
    reject(404, 'Endpoint not found.');
}

function writeRoute(PDO $db, array $user, string $path, array $input): array {
    setActor($db, $user);
    if ($path === 'requests') return createRequest($db, $user, $input);
    if (preg_match('/^exceptions\/([1-9][0-9]{0,9})\/(return|escalate|resolve|refer-back)$/D', $path, $case)) {
        $accounting = $case[2] === 'refer-back';
        allowRole($user, $accounting ? 'accounting' : 'registrar');
        requirePermission($db, $user, $accounting ? 'verify_payments' : 'process_release');
        return reviewException($db, $user, (int) $case[1], $case[2], $input);
    }
    if ($path === 'announcements') {
        allowRole($user, 'admin');
        $audience = textInput($input, 'audience', 16, false);
        if (!in_array($audience, ['', 'student', 'accounting', 'registrar', 'admin'], true)) reject(422, 'Choose a valid audience.');
        $announcement = query($db, 'INSERT INTO announcements (title, body, audience, posted_by)
            VALUES (?, ?, ?, ?) RETURNING id',
            [textInput($input, 'title', 120), textInput($input, 'body', 2000), $audience === '' ? null : $audience, $user['id']])->fetch();
        audit($db, $user, 'other', 'Announcement #' . $announcement['id'], null, 'published');
        return $announcement;
    }
    if (preg_match('/^announcements\/([1-9][0-9]{0,18})\/archive$/D', $path, $match)) {
        allowRole($user, 'admin');
        $id = filter_var($match[1], FILTER_VALIDATE_INT);
        if ($id === false) reject(404, 'Announcement not found.');
        $updated = query($db, 'UPDATE announcements SET is_active = false WHERE id = ? AND is_active RETURNING id', [$id])->fetch();
        if ($updated) {
            audit($db, $user, 'other', 'Announcement #' . $id, 'published', 'archived');
        } elseif (!query($db, 'SELECT 1 FROM announcements WHERE id = ?', [$id])->fetchColumn()) {
            reject(404, 'Announcement not found.');
        }
        return ['status' => 'archived'];
    }
    if ($path === 'users') {
        allowRole($user, 'admin');
        requirePermission($db, $user, 'manage_users');
        return createUser($db, $user, $input);
    }
    if ($path === 'role-permissions' || preg_match('/^users\/([1-9][0-9]{0,9})\/password-reset$/D', $path, $reset)) {
        allowRole($user, 'admin');
        requirePermission($db, $user, 'manage_users');
        return isset($reset[1]) ? issuePasswordReset($db, $user, (int) $reset[1]) : saveRolePermissions($db, $user, $input);
    }
    if (preg_match('/^users\/([1-9][0-9]{0,9})\/status$/D', $path, $match)) {
        allowRole($user, 'admin');
        requirePermission($db, $user, 'manage_users');
        $target = query($db, 'SELECT id, school_id, role, status FROM users WHERE id = ? FOR UPDATE', [$match[1]])->fetch();
        if (!$target) reject(404, 'User not found.');
        if ($target['role'] === 'admin') reject(409, 'Administrator statuses are managed by the database operator.');
        $status = textInput($input, 'status', 16);
        if (!in_array($status, ['active', 'deactivated'], true)) reject(422, 'Choose a valid account status.');
        if ($target['status'] !== $status) {
            query($db, 'UPDATE users SET status = ? WHERE id = ?', [$status, $target['id']]);
            if ($status === 'deactivated') query($db, 'DELETE FROM sessions WHERE user_id = ?', [$target['id']]);
            audit($db, $user, 'user_saved', $target['school_id'], $target['status'], $status);
        }
        return ['status' => $status];
    }
    if (!preg_match('/^requests\/([1-9][0-9]{0,9})\/(start-payment|check-payment|review-returned-payment|resubmit-correction|verify-payment|reject-payment|open-correction|step|ready|release)$/D', $path, $m)) {
        reject(404, 'Endpoint not found.');
    }
    [, $id, $action] = $m;
    match ($action) {
        'start-payment', 'check-payment', 'review-returned-payment', 'resubmit-correction' => allowRole($user, 'student'),
        'verify-payment', 'reject-payment' => allowRole($user, 'accounting'),
        default => allowRole($user, 'registrar'),
    };
    if (in_array($action, ['verify-payment', 'reject-payment'], true)) requirePermission($db, $user, 'verify_payments');
    if (in_array($action, ['open-correction', 'step', 'ready', 'release'], true)) requirePermission($db, $user, 'process_release');
    $request = findRequest($db, (int) $id, $user, true);
    return match ($action) {
        'start-payment' => startPayment($db, $request, $input),
        'check-payment' => checkDemoPayment($db, $request, $user),
        'review-returned-payment' => resubmitReturnedPayment($db, $request, $user),
        'resubmit-correction' => resubmitCorrection($db, $request, $user, $input),
        'open-correction' => openCorrection($db, $request, $user, $input),
        'verify-payment' => verifyPayment($db, $request, $user, $input),
        'reject-payment' => rejectPayment($db, $request, $user, $input),
        default => processRequest($db, $request, $user, $action, $input),
    };
}

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: DENY');

try {
    $method = $_SERVER['REQUEST_METHOD'];
    $path = substr(parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH), strlen('/api/campact/'));
    if (!in_array($method, ['GET', 'POST'], true)) reject(405, 'Method not allowed.');
    $input = $method === 'POST' ? inputBody() : [];
    $db = connectCampact();

    if ($method === 'GET' && $path === 'health') {
        $started = microtime(true);
        query($db, 'SELECT 1 FROM users LIMIT 1');
        $wallet = query($db, "SELECT to_regclass('demowallet.payment_requests') IS NOT NULL")->fetchColumn();
        $url = getenv('CAMPACT_DEMOWALLET_URL') ?: '';
        $scheme = parse_url($url, PHP_URL_SCHEME);
        $result = ['status' => 'ok', 'demowallet_url' => filter_var($url, FILTER_VALIDATE_URL) && in_array($scheme, ['http', 'https'], true) ? $url : null,
            'demowallet_storage' => $wallet ? 'connected' : 'unavailable', 'db_ms' => round((microtime(true) - $started) * 1000, 1),
            'timezone' => query($db, "SELECT current_setting('TimeZone')")->fetchColumn()];
    } elseif ($method === 'POST' && $path === 'login') {
        [$result, $token] = atomic($db, fn() => loginUser($db, $input));
        sessionCookie($token, time() + 28800);
    } elseif ($method === 'POST' && $path === 'password-reset') {
        $result = atomic($db, fn() => redeemPasswordReset($db, $input));
    } elseif ($method === 'POST' && $path === 'logout') {
        query($db, 'DELETE FROM sessions WHERE token_hash = ?', [sessionHash()]);
        sessionCookie('', time() - 3600);
        $result = ['signed_out' => true];
    } else {
        $user = authenticatedUser($db);
        $result = $method === 'GET' ? readRoute($db, $user, $path) : atomic($db, fn() => writeRoute($db, $user, $path, $input));
    }
    echo json_encode($result, JSON_THROW_ON_ERROR);
} catch (CampactError $error) {
    if ($error->getCode() === 503) header('Retry-After: 2');
    http_response_code($error->getCode());
    echo json_encode(['error' => $error->getMessage()]);
} catch (Throwable $error) {
    error_log($error->getMessage());
    if (isTransientDatabaseError($error)) {
        header('Retry-After: 2');
        http_response_code(503);
        echo json_encode(['error' => 'CAMPACT is busy right now. Nothing was changed; please try again in a moment.']);
    } else {
        http_response_code(500);
        echo json_encode(['error' => 'CAMPACT could not complete this operation.']);
    }
}
