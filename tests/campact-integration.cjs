const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

const campact = process.env.CAMPACT_TEST_URL;
const wallet = process.env.DEMOWALLET_TEST_URL;
const adminId = process.env.CAMPACT_TEST_ADMIN_ID;
const adminPassword = process.env.CAMPACT_TEST_ADMIN_PASSWORD;

function client() {
  let session = '';
  return async (route, body, expected = 200) => {
    const headers = {Cookie: session};
    if (body) Object.assign(headers, {'Content-Type': 'application/json', 'X-CAMPACT-Request': '1'});
    const result = await fetch(`${campact}/api/campact/${route}`, {
      method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined,
    });
    const next = result.headers.get('set-cookie');
    if (next) session = next.split(';')[0];
    const data = await result.json();
    assert.equal(result.status, expected, `${route}: ${data.error || result.status}`);
    return data;
  };
}

async function demo(route, token, body, expected = 200) {
  const headers = token ? {Authorization: `Bearer ${token}`} : {};
  if (body) Object.assign(headers, {'Content-Type': 'application/json', 'Idempotency-Key': randomUUID()});
  const result = await fetch(`${wallet}/api/${route}`, {method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined});
  const data = await result.json();
  assert.equal(result.status, expected, `${route}: ${data.error || result.status}`);
  return data;
}

async function run() {
  assert.ok(campact && wallet && adminId && adminPassword, 'Use an isolated database and supply the integration test environment variables.');
  const anon = client(), admin = client();
  assert.equal((await anon('health')).status, 'ok');
  assert.equal((await demo('health')).storage, 'postgresql');
  await anon('requests', undefined, 401);
  await anon('announcements', undefined, 401);
  await anon('login', {school_id: adminId, password: 'wrong-password'}, 401);
  await admin('login', {school_id: adminId, password: adminPassword, role: 'admin'});
  const suffix = randomUUID().slice(0, 8);
  async function roleUser(role, name, password = 'demo-only-test-password') {
    const school_id = `${role}-${name}-${suffix}`;
    const record = await admin('users', {role, school_id, full_name: name, password, program: 'Test Program'});
    const use = client();
    await use('login', {school_id, password, role});
    return {record, use};
  }
  const student = (await roleUser('student', 'Student', 'student123')).use;
  const other = await roleUser('student', 'Other');
  const accounting = (await roleUser('accounting', 'Accounting')).use;
  const registrar = (await roleUser('registrar', 'Registrar')).use;
  await anon('login', {school_id: other.record.school_id, password: 'student123', role: 'student'}, 401);
  await student('users', undefined, 403);

  const notice = {title: 'Registrar window hours', body: 'Pickup starts at 9 AM.\nBring your school ID.'};
  await student('announcements', notice, 403);
  await admin('announcements', {...notice, audience: 'unknown'}, 422);
  const shared = await admin('announcements', notice);
  const limited = await admin('announcements', {...notice, audience: 'student'});
  const studentNotices = await student('announcements');
  assert.equal(studentNotices.find(row => row.id === shared.id)?.body, notice.body);
  assert.ok(studentNotices.some(row => row.id === limited.id));
  assert.ok((await accounting('announcements')).some(row => row.id === shared.id));
  assert.ok(!(await registrar('announcements')).some(row => row.id === limited.id));
  const archiveNotice = `announcements/${limited.id}/archive`;
  await registrar(archiveNotice, {}, 403);
  await admin(archiveNotice, {});
  await admin(archiveNotice, {});
  assert.ok(!(await student('announcements')).some(row => row.id === limited.id));
  assert.equal((await admin('announcements')).find(row => row.id === limited.id)?.is_active, false);
  const announcementAudit = (await admin('audit')).filter(row => row.record === `Announcement #${limited.id}`);
  assert.deepEqual(announcementAudit.map(row => row.change_to), ['archived', 'published']);

  const services = await student('services');
  const categories = await student('ticket-categories');
  assert.ok(categories.length);
  const paid = services.find(service => service.fee_per_copy > 0);
  const free = services.find(service => service.fee_per_copy === 0);
  assert.ok(paid, 'Expected at least one paid service');

  await student('requests', {service_id: paid.id, copies: 1, ticket_category_id: 2147483647}, 422);
  const request = await student('requests', {service_id: paid.id, copies: 1, ticket_category_id: categories[0].id, description: 'Integration test'});
  const path = `requests/${request.id}`;
  assert.equal(request.status, 'awaiting_payment');
  assert.equal((await student(path)).ticket_category_id, categories[0].id);
  await other.use(path, undefined, 404);
  await other.use(`${path}/start-payment`, {method: 'demowallet'}, 404);
  await registrar(`${path}/ready`, {}, 409);
  await admin(`${path}/verify-payment`, {}, 403);
  const first = await student(`${path}/start-payment`, {method: 'demowallet'});
  const repeat = await student(`${path}/start-payment`, {method: 'demowallet'});
  assert.equal(first.demowallet_request_code, repeat.demowallet_request_code);
  await student(`${path}/start-payment`, {method: 'over_the_counter'}, 409);
  await accounting(`${path}/verify-payment`, {}, 409);

  const payer = await demo('wallets', null, {name: 'CAMPACT test payer'}, 201);
  await demo('cash-in', payer.token, {amount: 1000});
  const transaction = await demo('payments', payer.token, {code: first.demowallet_request_code});
  await demo('payments', payer.token, {code: first.demowallet_request_code}, 409);
  assert.equal((await demo('me', payer.token)).balance, 1000 - paid.fee_per_copy);
  const receipt = await student(`${path}/check-payment`, {});
  assert.equal(receipt.demowallet_reference, transaction.reference);
  assert.equal((await student(path)).status, 'verifying_payment');
  const studentSummary = (await student('requests')).find(row => row.id === request.id);
  assert.ok(Number.isFinite(Date.parse(studentSummary.created_at)));
  assert.equal(studentSummary.gateway, 'paid');
  assert.equal(studentSummary.verification, 'pending');
  assert.equal(studentSummary.student_name, undefined);
  assert.ok(!(await other.use('requests')).some(row => row.id === request.id));
  assert.equal((await registrar('requests')).find(row => row.id === request.id).student_name, 'Student');
  await registrar(`${path}/ready`, {}, 409);
  await student(`${path}/verify-payment`, {}, 403);
  const official = await accounting(`${path}/verify-payment`, {});
  assert.match(official.or_no, /^OR-/);
  assert.equal((await accounting('requests')).find(row => row.id === request.id).verification, 'verified');
  assert.deepEqual(await accounting(`${path}/verify-payment`, {}), official);
  const processing = await registrar(path);
  assert.equal(processing.status, 'processing');
  assert.equal(processing.steps.length, 3);
  await registrar(`${path}/ready`, {}, 409);
  for (const step of processing.steps) await registrar(`${path}/step`, {step_id: step.id});
  await registrar(`${path}/ready`, {});
  assert.equal((await registrar(path)).release, undefined);
  await registrar(`${path}/release`, {received_by: 'Demo pickup'}, 422);
  await registrar(`${path}/release`, {received_by: 'Demo pickup', id_checked: true});
  const release = (await registrar(path)).release;
  assert.equal(release.received_by, 'Demo pickup');
  assert.ok(Number.isFinite(Date.parse(release.released_at)));
  assert.equal((await registrar(path)).status_history[0].new_status, 'released');
  assert.equal((await accounting(path)).release, undefined);
  const released = await student(path);
  assert.equal(released.release, undefined);
  assert.equal(released.status_history, undefined);
  assert.equal(released.status, 'released');
  assert.equal(released.payment.or_no, official.or_no);
  assert.ok(Object.values(released.tracker).every(Boolean));

  const counter = await student('requests', {service_id: paid.id, copies: 1});
  await student(`requests/${counter.id}/start-payment`, {method: 'over_the_counter'});
  await accounting(`requests/${counter.id}/verify-payment`, {}, 422);
  await accounting(`requests/${counter.id}/verify-payment`, {counter_ref: `DEMO-${suffix}`, receipt_no: official.or_no}, 409);
  const counterReceipt = await accounting(`requests/${counter.id}/verify-payment`,
    {counter_ref: `DEMO-${suffix}`, receipt_no: `MANUAL-${suffix}`});
  assert.equal(counterReceipt.or_no, `MANUAL-${suffix}`);
  assert.equal((await student(`requests/${counter.id}`)).status, 'processing');
  if (free) assert.equal((await student('requests', {service_id: free.id, copies: 1})).status, 'processing');

  const disputed = await student('requests', {service_id: paid.id, copies: 1});
  const disputedPath = `requests/${disputed.id}`;
  const attempt = await student(`${disputedPath}/start-payment`, {method: 'demowallet'});
  const rejectInput = {payment_id: attempt.id, remarks: 'Receipt details need review'};
  await accounting(`${disputedPath}/reject-payment`, rejectInput, 409);
  await demo('cash-in', payer.token, {amount: paid.fee_per_copy});
  const disputedReceipt = await demo('payments', payer.token, {code: attempt.demowallet_request_code});
  const ledgerBefore = await demo('me', payer.token);
  await student(`${disputedPath}/reject-payment`, rejectInput, 403);
  await accounting(`${disputedPath}/reject-payment`, {...rejectInput, remarks: '  '}, 422);
  const rejected = await accounting(`${disputedPath}/reject-payment`, rejectInput);
  const casePath = `exceptions/${rejected.exception_id}`;
  await accounting(`${disputedPath}/reject-payment`, rejectInput, 409);
  await student(`${disputedPath}/start-payment`, {method: 'demowallet'}, 409);
  await registrar(`${disputedPath}/ready`, {}, 409);
  await registrar(`${disputedPath}/release`, {received_by: 'Blocked pickup'}, 409);
  await student('exceptions', undefined, 403);
  await student('payment-history', undefined, 403);
  await other.use(disputedPath, undefined, 404);
  assert.equal((await registrar('exceptions')).find(row => row.id === rejected.exception_id).type, 'disputed_payment');
  const paymentHistory = (await accounting('payment-history')).find(row => row.payment_id === attempt.id);
  assert.equal(paymentHistory.gateway, 'paid');
  assert.equal(paymentHistory.verification, 'rejected');
  assert.equal((await accounting(`payment-history/${attempt.id}`)).payment.demowallet_reference, disputedReceipt.reference);
  await accounting(`${casePath}/escalate`, {reason: 'Not the Registrar'}, 403);
  await registrar(`${casePath}/escalate`, {reason: ' '}, 422);
  await registrar(`${casePath}/escalate`, {reason: 'Compare the original DemoWallet receipt'});
  await registrar(`${casePath}/return`, {reason: 'Case has already been escalated'}, 409);
  assert.ok((await accounting('requests')).find(row => row.id === disputed.id).escalated);
  assert.ok((await accounting('exceptions')).some(row => row.id === rejected.exception_id));
  await accounting(`${disputedPath}/reject-payment`, {...rejectInput, remarks: 'Student must confirm the request'});
  await registrar(`${casePath}/return`, {reason: 'Confirm that the request matches your receipt'});
  assert.equal((await student(disputedPath)).status, 'incomplete');
  assert.equal((await student(disputedPath)).exception.action, 'returned_to_student');
  await student(`${disputedPath}/start-payment`, {method: 'demowallet'}, 409);
  await other.use(`${disputedPath}/review-returned-payment`, {}, 404);
  await student(`${disputedPath}/review-returned-payment`, {});
  const reviewedReceipt = await accounting(`${disputedPath}/verify-payment`, {});
  assert.match(reviewedReceipt.or_no, /^OR-/);
  assert.equal((await registrar('exceptions')).find(row => row.id === rejected.exception_id).status, 'resolved');
  assert.equal((await student(disputedPath)).status, 'processing');
  assert.equal((await demo('me', payer.token)).balance, ledgerBefore.balance);
  assert.deepEqual(await demo(`transactions/${disputedReceipt.reference}`, payer.token), disputedReceipt);

  const rejectedCounter = await student('requests', {service_id: paid.id, copies: 1});
  const counterPath = `requests/${rejectedCounter.id}`;
  const oldCounter = await student(`${counterPath}/start-payment`, {method: 'over_the_counter'});
  const failedCase = await accounting(`${counterPath}/reject-payment`, {payment_id: oldCounter.id, remarks: 'No cashier receipt'});
  await registrar(`exceptions/${failedCase.exception_id}/return`, {reason: 'Choose a payment method and provide a receipt'});
  assert.equal((await student(counterPath)).status, 'awaiting_payment');
  const newCounter = await student(`${counterPath}/start-payment`, {method: 'over_the_counter'});
  assert.notEqual(newCounter.id, oldCounter.id);
  await accounting(`${counterPath}/reject-payment`, {payment_id: oldCounter.id, remarks: 'Stale form'}, 409);
  await accounting(`${counterPath}/verify-payment`, {counter_ref: `RETRY-${suffix}`});
  assert.equal((await accounting(`payment-history/${oldCounter.id}`)).payment.verification, 'rejected');
  assert.equal((await accounting(`payment-history/${newCounter.id}`)).payment.verification, 'verified');

  const correctionPath = `requests/${counter.id}`;
  await student(correctionPath + '/open-correction', {type: 'incomplete_request', reason: 'Missing page'}, 403);
  const correction = await registrar(correctionPath + '/open-correction', {type: 'incomplete_request', reason: 'Missing page'});
  const correctionCase = `exceptions/${correction.id}`;
  await registrar(correctionPath + '/ready', {}, 409);
  await registrar(correctionCase + '/return', {reason: 'Clarify the destination school.'});
  await other.use(correctionPath + '/resubmit-correction', {note: 'Wrong account'}, 404);
  await student(correctionPath + '/resubmit-correction', {note: 'The destination is Demo School.'});
  await registrar(correctionCase + '/escalate', {reason: 'Confirm that the receipt remains valid.'});
  await accounting(correctionCase + '/refer-back', {reason: 'Receipt remains valid.'});
  await registrar(correctionCase + '/resolve', {reason: 'Corrected details were reviewed.'});
  assert.equal((await student(correctionPath)).status, 'processing');
  assert.equal((await student(correctionPath)).payment.or_no, counterReceipt.or_no);

  await student('role-permissions', undefined, 403);
  const rules = await admin('role-permissions');
  assert.ok(rules.some(row => row.role === 'registrar' && row.permission === 'process_release' && row.editable));
  await admin('role-permissions', {role: 'admin', permissions: {manage_users: false}}, 422);
  await admin('role-permissions', {role: 'registrar', permissions: {process_release: false}});
  await registrar(correctionPath + '/ready', {}, 403);
  await admin('role-permissions', {role: 'registrar', permissions: {process_release: true}});
  await registrar(correctionPath + '/ready', {}, 409);
  assert.equal((await admin('request-volume')).length, 6);
  await student('audit/export', undefined, 403);
  assert.ok((await admin('audit/export')).some(row => row.record === request.request_no && row.reason.includes('confirmed ID')));

  const resetPath = `users/${other.record.id}/password-reset`;
  await student(resetPath, {}, 403);
  const obsolete = await admin(resetPath, {});
  const reset = await admin(resetPath, {});
  assert.equal(reset.expires_in_minutes, 30);
  await anon('password-reset', {code: obsolete.code, password: 'new-demo-password'}, 422);
  await anon('password-reset', {code: reset.code, password: 'new-demo-password'});
  await anon('password-reset', {code: reset.code, password: 'another-demo-password'}, 422);
  await other.use('me', undefined, 401);
  await other.use('login', {school_id: other.record.school_id, password: 'new-demo-password', role: 'student'});

  assert.ok((await admin('audit')).some(row => row.record === request.request_no && row.action === 'released_document'));
  assert.ok((await admin('audit')).some(row => row.record === attempt.txn_no && row.action === 'rejected_payment'));
  await admin(`users/${other.record.id}/status`, {status: 'deactivated'});
  await other.use('me', undefined, 401);
  await student('logout', {});
  await student('me', undefined, 401);
  assert.equal((await fetch(`${campact}/campact_db.sql`)).status, 404);
  assert.equal((await fetch(`${campact}/database/schema.sql`)).status, 404);
  assert.equal((await fetch(`${campact}/api/mock-payment/public/api.php`)).status, 404);
  console.log('PASS: CAMPACT announcements, role isolation, DemoWallet payment, receipt, processing, release, rejection, Registrar exceptions, payment history, counter payments, audit, and session revocation.' +
    (free ? ' Free requests passed.' : ' The current catalog has no free service.'));
}

run().catch(error => { console.error(error); process.exitCode = 1; });
