<?php

function accountSessionKey(string $authorization): ?string {
    if (!preg_match('/^Bearer (session_[a-f0-9]{48})$/D', $authorization, $match)) {
        return null;
    }
    return hash('sha256', $match[1]);
}

function startAccountSession(array &$state, string $walletId): array {
    $now = time();
    $state['sessions'] = array_filter($state['sessions'] ?? [], fn($session) => $session['expires'] > $now);
    $token = 'session_' . bin2hex(random_bytes(24));
    $state['sessions'][hash('sha256', $token)] = ['wallet' => $walletId, 'expires' => $now + 86400];
    return ['token' => $token, 'wallet' => wallet($state['wallets'][$walletId])];
}

function accountAction(array &$state, string $route): array {
    if ($route === 'api/accounts/logout') {
        $key = accountSessionKey($_SERVER['HTTP_AUTHORIZATION'] ?? '');
        if ($key === null) fail(401, 'Account session required.');
        unset($state['sessions'][$key]);
        return ['signed_out' => true];
    }

    if (!in_array($route, ['api/accounts/register', 'api/accounts/login', 'api/accounts/link'], true)) {
        fail(404, 'Endpoint not found.');
    }

    $input = body();
    $username = $input['username'] ?? null;
    $password = $input['password'] ?? null;
    $valid = is_string($username) && preg_match('/^[A-Za-z0-9_]{3,32}$/D', $username)
        && is_string($password) && strlen($password) >= 8 && strlen($password) <= 72
        && !str_contains($password, "\0");

    if ($route === 'api/accounts/login') {
        if (!$valid) fail(401, 'Invalid username or password.');
        $account = $state['accounts']['user:' . strtolower($username)] ?? null;
        // The stand-in hash uses the same bcrypt cost as real ones, so an unknown username takes as long as a wrong password.
        $hash = $account['password'] ?? '$2y$10$TDOYPEvdkpGSKxV97mP2M.silfMTgXP6sZxdE30ZaBE77QME4MKj2';
        if (!password_verify($password, $hash) || !$account) fail(401, 'Invalid username or password.');
        return startAccountSession($state, $account['wallet']);
    }

    if (!$valid) {
        fail(422, 'Use 3–32 letters, numbers or underscores for the username and 8–72 bytes for the password.');
    }
    $accountKey = 'user:' . strtolower($username);
    if (isset($state['accounts'][$accountKey])) fail(409, 'That username is already in use.');

    if ($route === 'api/accounts/link') {
        $walletId = auth($state);
        if (!isset($state['wallets'][$walletId]['hash'])) fail(409, 'This wallet already uses an account.');
        unset($state['wallets'][$walletId]['hash']);
    } else {
        $name = $input['name'] ?? null;
        if (!is_string($name) || strlen(trim($name)) < 1 || strlen($name) > 80) {
            fail(422, 'Enter a demo display name (1–80 bytes).');
        }
        $walletId = token('w_');
        $state['wallets'][$walletId] = ['id' => $walletId, 'name' => trim($name), 'balance' => 0];
        http_response_code(201);
    }

    $state['accounts'][$accountKey] = ['wallet' => $walletId, 'password' => password_hash($password, PASSWORD_BCRYPT)];
    return startAccountSession($state, $walletId);
}
