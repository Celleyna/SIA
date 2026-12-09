<?php
declare(strict_types=1);

function startPayment(PDO $db, array $request, array $input): array {
    if ($request['status'] !== 'awaiting_payment' || !$request['total_amount']) {
        reject(409, 'This request is not awaiting payment.');
    }
    $method = textInput($input, 'method', 24);
    if (!in_array($method, ['demowallet', 'over_the_counter'], true)) reject(422, 'Choose a payment method.');

    $payment = livePayment($db, $request);
    if ($payment) {
        if ($payment['method'] !== $method) reject(409, 'This request already has a payment in progress.');
        return $payment;
    }

    $code = null;
    if ($method === 'demowallet') {
        // Use the same transaction lock as DemoWallet to coordinate ledger writes.
        query($db, 'SELECT pg_advisory_xact_lock(1146571852, 1)');
        $merchant = 'w_' . substr(hash('sha256', 'CAMPACT DemoWallet payments'), 0, 24);
        query($db, "INSERT INTO demowallet.wallets (id, name) VALUES (?, 'CAMPACT Registrar') ON CONFLICT (id) DO NOTHING", [$merchant]);
        $code = 'qr_' . bin2hex(random_bytes(12));
        query($db, "INSERT INTO demowallet.payment_requests (code, merchant_id, amount, status, created_at) VALUES (?, ?, ?, 'pending', now())",
            [$code, $merchant, $request['total_amount']]);
    }

    return query($db, 'INSERT INTO payments (request_id, method, amount, demowallet_request_code) VALUES (?, ?, ?, ?) RETURNING *',
        [$request['id'], $method, $request['total_amount'], $code])->fetch();
}

function livePayment(PDO $db, array $request): ?array {
    $payment = query($db, "SELECT * FROM payments WHERE request_id = ? AND gateway IN ('pending', 'paid') AND verification <> 'rejected' FOR UPDATE",
        [$request['id']])->fetch();
    return $payment ?: null;
}

function checkDemoPayment(PDO $db, array $request, array $user): array {
    $payment = livePayment($db, $request);
    if (!$payment || $payment['method'] !== 'demowallet') reject(404, 'DemoWallet payment request not found.');
    return recordDemoReceipt($db, $request, $payment, $user);
}

function recordDemoReceipt(PDO $db, array $request, array $payment, array $user): array {
    if ($payment['gateway'] === 'paid') return $payment;
    if ($request['status'] !== 'awaiting_payment') reject(409, 'This request is not awaiting payment.');

    $receipt = query($db, "SELECT t.reference, t.created_at
        FROM demowallet.payment_requests r
        JOIN demowallet.transactions t ON t.reference = r.payment_reference AND t.request_code = r.code
        WHERE r.code = ? AND r.status = 'paid' AND t.kind = 'payment'
          AND t.recipient_id = r.merchant_id AND t.amount = r.amount AND r.amount = ?",
        [$payment['demowallet_request_code'], $payment['amount']])->fetch();
    if (!$receipt) return $payment;

    $payment = query($db, "UPDATE payments SET gateway = 'paid', verification = 'pending', paid_at = ?, demowallet_reference = ? WHERE id = ? RETURNING *",
        [$receipt['created_at'], $receipt['reference'], $payment['id']])->fetch();
    query($db, "INSERT INTO payment_events (payment_id, event_id, event_type) VALUES (?, ?, 'payment.paid')",
        [$payment['id'], $receipt['reference']]);
    changeRequestStatus($db, $request, 'verifying_payment');
    audit($db, $user, 'payment_received', $payment['txn_no'], 'pending', 'paid');
    return $payment;
}

function escalatedPaymentCase(PDO $db, array $request): ?array {
    if ($request['status'] !== 'on_hold') return null;
    return query($db, "SELECT e.id, e.payment_id FROM exceptions e
        JOIN payments p ON p.id = e.payment_id AND p.request_id = e.request_id
        WHERE e.request_id = ? AND e.status = 'open' AND e.action = 'escalated_to_accounting'
          AND p.verification = 'rejected'
        ORDER BY e.id DESC LIMIT 1 FOR UPDATE OF e", [$request['id']])->fetch() ?: null;
}

function accountingPayment(PDO $db, array $request, ?array $case): ?array {
    if (!$case) return livePayment($db, $request);
    return query($db, 'SELECT * FROM payments WHERE id = ? FOR UPDATE', [$case['payment_id']])->fetch() ?: null;
}

function rejectPayment(PDO $db, array $request, array $actor, array $input): array {
    $remarks = textInput($input, 'remarks', 1500);
    $paymentId = positiveId($input['payment_id'] ?? null);
    $case = escalatedPaymentCase($db, $request);
    $payment = accountingPayment($db, $request, $case);
    if (!$payment || (int) $payment['id'] !== $paymentId ||
        (!$case && !in_array($request['status'], ['awaiting_payment', 'verifying_payment'], true))) {
        reject(409, 'This payment is no longer available for rejection.');
    }
    if ($payment['method'] === 'demowallet' && !$case) {
        $payment = recordDemoReceipt($db, $request, $payment, $actor);
        if ($payment['gateway'] !== 'paid') reject(409, 'DemoWallet has not recorded a payment.');
    }
    query($db, "UPDATE payments SET verification = 'rejected', reject_remarks = ? WHERE id = ?", [$remarks, $paymentId]);
    if ($case) {
        query($db, 'UPDATE exceptions SET action = NULL, reason = NULL WHERE id = ?', [$case['id']]);
    } else {
        $case = query($db, 'INSERT INTO exceptions (request_id, payment_id, type, opened_by)
            VALUES (?, ?, ?, ?) RETURNING id',
            [$request['id'], $paymentId, $payment['gateway'] === 'paid' ? 'disputed_payment' : 'failed_payment', $actor['id']])->fetch();
    }
    changeRequestStatus($db, $request, 'on_hold', 'Accounting rejected payment verification. The case is with Registrar for review.');
    audit($db, $actor, 'rejected_payment', $payment['txn_no'], $payment['verification'], 'rejected', $remarks);
    return ['status' => 'on_hold', 'exception_id' => $case['id']];
}

function verifyPayment(PDO $db, array $request, array $actor, array $input): array {
    $case = escalatedPaymentCase($db, $request);
    $payment = accountingPayment($db, $request, $case);
    if (!$payment) reject(404, 'Payment attempt not found.');
    if ($payment['verification'] === 'verified') {
        return query($db, 'SELECT or_no FROM official_receipts WHERE payment_id = ?', [$payment['id']])->fetch();
    }

    if (!$case && $payment['method'] === 'demowallet') $payment = recordDemoReceipt($db, $request, $payment, $actor);
    if ($payment['method'] === 'over_the_counter' && ($case || $request['status'] === 'awaiting_payment') && $payment['gateway'] === 'pending') {
        $counter = textInput($input, 'counter_ref', 120);
        $payment = query($db, "UPDATE payments SET gateway = 'paid', paid_at = now(), counter_ref = ? WHERE id = ? RETURNING *",
            [$counter, $payment['id']])->fetch();
    }
    if ($payment['gateway'] !== 'paid') reject(409, 'Payment has not been received.');
    if (!$case && !in_array($request['status'], ['awaiting_payment', 'verifying_payment'], true)) reject(409, 'This request is not ready for payment verification.');

    query($db, "UPDATE payments SET verification = 'verified', verified_by = ?, verified_at = now() WHERE id = ?", [$actor['id'], $payment['id']]);
    $receiptNo = textInput($input, 'receipt_no', 80, false);
    $receipt = $receiptNo === ''
        ? query($db, 'INSERT INTO official_receipts (payment_id, issued_by) VALUES (?, ?) RETURNING or_no', [$payment['id'], $actor['id']])->fetch()
        : query($db, 'INSERT INTO official_receipts (payment_id, issued_by, or_no) VALUES (?, ?, ?)
            ON CONFLICT (or_no) DO NOTHING RETURNING or_no', [$payment['id'], $actor['id'], $receiptNo])->fetch();
    if (!$receipt) reject(409, 'That official receipt number is already in use.');
    changeRequestStatus($db, $request, 'processing');
    if ($case) {
        query($db, "UPDATE exceptions SET status = 'resolved', action = 'resolved', resolved_by = ?, resolved_at = now()
            WHERE id = ?", [$actor['id'], $case['id']]);
    }
    audit($db, $actor, 'verified_payment', $payment['txn_no'], 'paid', 'verified');
    return $receipt;
}
