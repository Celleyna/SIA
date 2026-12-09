'use strict';
// QA suite: CAMPACT API - transport guards, validation, role isolation, numbering, concurrency, DemoWallet integration.
const { assert, env, test, finish, wallet, newWallet, campactClient, provision, paidService, percentile } = require('./lib.cjs');

(async () => {
  console.log('CAMPACT API');
  const anon = campactClient();
  const { admin, users } = await provision();
  const { student, accounting, registrar } = Object.fromEntries(Object.entries(users).map(([k, v]) => [k, v.client]));
  const service = await paidService(student);

  // ---- Transport & request guards
  await test('TC-CAM-001', 'Health reports database latency and DemoWallet storage status', async () => {
    const r = await anon('health');
    assert.equal(r.status, 200); assert.equal(r.data.status, 'ok'); assert.equal(r.data.demowallet_storage, 'connected');
    assert.ok(typeof r.data.db_ms === 'number' && r.data.db_ms < 500, `db_ms=${r.data.db_ms}`);
  });
  await test('TC-CAM-008', 'Database session runs on campus time (Asia/Manila) so "today", weekly and OR-year figures are correct', async () => {
    assert.equal((await anon('health')).data.timezone, process.env.CAMPACT_TIMEZONE || 'Asia/Manila');
  });
  await test('TC-CAM-002', 'Security headers present (no-store, nosniff, X-Frame-Options DENY)', async () => {
    const r = await anon('health');
    assert.equal(r.headers.headers.get('cache-control'), 'no-store'); assert.equal(r.headers.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.headers.get('x-frame-options'), 'DENY');
  });
  await test('TC-CAM-003', 'CSRF guard: POST without X-CAMPACT-Request or without JSON content-type -> 415', async () => {
    assert.equal((await student('requests', { service_id: service.id, copies: 1 }, { marker: null })).status, 415);
    assert.equal((await student('requests', { service_id: service.id, copies: 1 }, { contentType: 'text/plain' })).status, 415);
    assert.equal((await student('requests', { service_id: service.id, copies: 1 }, { contentType: 'application/x-www-form-urlencoded' })).status, 415);
  });
  await test('TC-CAM-004', 'Malformed JSON / JSON array -> 400; oversize -> 413; PUT/DELETE -> 405', async () => {
    assert.equal((await student('requests', undefined, { raw: '{oops' })).status, 400);
    assert.equal((await student('requests', undefined, { raw: '[1,2]' })).status, 400);
    assert.equal((await student('requests', undefined, { raw: JSON.stringify({ description: 'x'.repeat(17000) }) })).status, 413);
    assert.equal((await student('requests', undefined, { method: 'PUT', raw: '{}' })).status, 405);
    assert.equal((await student('requests', undefined, { method: 'DELETE' })).status, 405);
  });
  await test('TC-CAM-005', 'Every protected route rejects an anonymous caller with 401', async () => {
    for (const route of ['me', 'dashboard', 'requests', 'requests/1', 'announcements', 'services', 'ticket-categories', 'exceptions',
      'payment-history', 'users', 'role-permissions', 'audit', 'audit/export', 'request-volume', 'integration']) {
      assert.equal((await anon(route)).status, 401, route);
    }
  });
  await test('TC-CAM-006', 'Source, schema, tests and the mock API are not served over HTTP', async () => {
    for (const p of ['backend/api.php', 'backend/database.php', 'database/schema.sql', 'database/seed.sql', 'tests/qa/lib.cjs',
      'tests/campact-integration.cjs', '.git/config', 'README.md', 'api/mock-payment/accounts.php', 'api/mock-payment/public/api.php', 'package.json']) {
      assert.equal((await fetch(`${env.campact}/${p}`)).status, 404, p);
    }
  });
  await test('TC-CAM-007', 'Session cookie is HttpOnly + SameSite=Lax + path=/', async () => {
    const c = campactClient();
    const r = await c('login', { school_id: users.student.school_id, password: users.student.password, role: 'student' });
    assert.equal(r.status, 200); assert.match(r.setCookie, /HttpOnly/i); assert.match(r.setCookie, /SameSite=Lax/i); assert.match(r.setCookie, /path=\//i);
  });

  // ---- Authentication
  await test('TC-CAM-010', 'Login: wrong password, wrong role, unknown ID -> 401 with no account enumeration', async () => {
    const a = await anon('login', { school_id: users.student.school_id, password: 'definitely-wrong' });
    const b = await anon('login', { school_id: 'no-such-user-' + users.student.school_id, password: 'definitely-wrong' });
    assert.equal(a.status, 401); assert.deepEqual(a.data, b.data);
    assert.equal((await anon('login', { school_id: users.student.school_id, password: users.student.password, role: 'admin' })).status, 401);
  });
  await test('TC-CAM-011', 'Login input validation: short password / NUL byte / non-string -> 422', async () => {
    assert.equal((await anon('login', { school_id: 'x', password: 'short' })).status, 422);
    assert.equal((await anon('login', { school_id: 'x\u0000y', password: 'long-enough-pw' })).status, 422);
    assert.equal((await anon('login', { school_id: ['a'], password: 'long-enough-pw' })).status, 422);
  });
  await test('TC-CAM-012', 'Unknown-ID login costs about as much as a wrong-password login (no timing oracle)', async () => {
    const med = async id => { const v = []; for (let i = 0; i < 5; i++) { const t = performance.now(); await anon('login', { school_id: id, password: 'wrong-password-1' }); v.push(performance.now() - t); } return v.sort((x, y) => x - y)[2]; };
    const known = await med(users.student.school_id), unknown = await med('ghost-' + users.student.school_id);
    assert.ok(Math.abs(known - unknown) < Math.max(25, known * 0.5), `known ${known.toFixed(0)}ms vs unknown ${unknown.toFixed(0)}ms`);
  });
  await test('TC-CAM-013', 'Concurrent logins of one account do not block each other behind a row lock', async () => {
    const start = performance.now();
    const rs = await Promise.all(Array.from({ length: 8 }, () => campactClient()('login', { school_id: users.student.school_id, password: users.student.password, role: 'student' })));
    const elapsed = performance.now() - start;
    assert.ok(rs.every(r => r.status === 200), rs.map(r => r.status).join());
    return { parallel_logins: 8, wall_ms: Math.round(elapsed) };
  });

  // ---- Request validation
  const base = { service_id: service.id, copies: 1 };
  for (const [id, label, patch, status] of [
    ['020', 'copies = 0', { copies: 0 }, 422], ['021', 'copies = 21', { copies: 21 }, 422], ['022', 'copies = -1', { copies: -1 }, 422],
    ['023', 'copies = 1.5', { copies: 1.5 }, 422], ['024', 'copies = "1" (string)', { copies: '1' }, 422], ['025', 'unknown service', { service_id: 99999 }, 422],
    ['026', 'service_id as string', { service_id: 'abc' }, 422], ['027', 'description 1501 chars', { description: 'd'.repeat(1501) }, 422],
    ['028', 'unknown ticket category', { ticket_category_id: 32000 }, 422], ['029', 'copies = 20 (maximum)', { copies: 20 }, 200],
  ]) {
    await test(`TC-CAM-${id}`, `Create request with ${label} -> ${status}`, async () => {
      assert.equal((await student('requests', { ...base, ...patch })).status, status);
    });
  }
  await test('TC-CAM-030', 'Total amount = fee x copies, frozen at submission', async () => {
    const r = await student.expect('requests', { ...base, copies: 3 });
    assert.equal((await student.expect(`requests/${r.id}`)).total_amount, service.fee_per_copy * 3);
  });

  // ---- Role isolation matrix
  await test('TC-CAM-040', 'Role matrix: each role is refused the other roles\' routes (403)', async () => {
    const forbidden = [[student, ['users', 'exceptions', 'payment-history', 'role-permissions', 'audit', 'request-volume', 'integration']],
      [accounting, ['users', 'role-permissions', 'audit', 'request-volume', 'integration']],
      [registrar, ['users', 'role-permissions', 'audit', 'payment-history', 'integration']]];
    for (const [client, routes] of forbidden) for (const route of routes) assert.equal((await client(route)).status, 403, route);
    assert.equal((await student('announcements', { title: 'x', body: 'y' })).status, 403);
    assert.equal((await registrar('announcements', { title: 'x', body: 'y' })).status, 403);
  });
  await test('TC-CAM-041', 'A student cannot see or act on another student\'s request (404)', async () => {
    const r = await student.expect('requests', base);
    const other = campactClient(); const id = 'qa-other-' + Date.now(); const pw = 'qa-demo-password';
    await admin.expect('users', { role: 'student', school_id: id, full_name: 'Other', password: pw, program: 'QA' });
    await other.expect('login', { school_id: id, password: pw });
    for (const [route, body] of [[`requests/${r.id}`], [`requests/${r.id}/start-payment`, { method: 'demowallet' }], [`requests/${r.id}/check-payment`, {}]]) {
      assert.equal((await other(route, body)).status, 404, route);
    }
    assert.ok(!(await other.expect('requests')).some(x => x.id === r.id));
  });

  // ---- Reference numbering
  await test('TC-CAM-050', 'Request numbers are unique and well formed across 30 parallel submissions', async () => {
    const rs = await Promise.all(Array.from({ length: 30 }, () => student('requests', base)));
    assert.ok(rs.every(r => r.status === 200), rs.map(r => r.status).join());
    const nos = rs.map(r => r.data.request_no);
    assert.equal(new Set(nos).size, 30); assert.ok(nos.every(n => /^REQ-\d{4,}$/.test(n)), nos.join());
  });
  const counterReceipt = async (tag) => {
    const r = await student.expect('requests', base);
    await student.expect(`requests/${r.id}/start-payment`, { method: 'over_the_counter' });
    return accounting.expect(`requests/${r.id}/verify-payment`, { counter_ref: `QA-${tag}` });
  };
  const tail = or => Number(or.or_no.match(/(\d+)$/)[1]);
  await test('TC-CAM-051', 'Official receipt numbers are sequential with no gaps (6 receipts)', async () => {
    const numbers = [];
    for (let i = 0; i < 6; i++) numbers.push(tail(await counterReceipt('seq' + i)));
    for (let i = 1; i < numbers.length; i++) assert.equal(numbers[i], numbers[i - 1] + 1, numbers.join());
  });
  await test('TC-CAM-052', 'Official receipt numbers stay unique and contiguous under 8 parallel verifications', async () => {
    const reqs = [];
    for (let i = 0; i < 8; i++) { const r = await student.expect('requests', base); await student.expect(`requests/${r.id}/start-payment`, { method: 'over_the_counter' }); reqs.push(r); }
    const rs = await Promise.all(reqs.map((r, i) => accounting(`requests/${r.id}/verify-payment`, { counter_ref: `QA-par${i}` })));
    assert.ok(rs.every(r => r.status === 200), rs.map(r => r.status + JSON.stringify(r.data)).join());
    const n = rs.map(r => tail(r.data)).sort((a, b) => a - b);
    assert.equal(new Set(n).size, 8); assert.equal(n[7] - n[0], 7, n.join());
  });
  await test('TC-CAM-053', 'A rejected duplicate manual OR number does not consume an automatic number', async () => {
    const first = await counterReceipt('dup-a');
    const r = await student.expect('requests', base);
    await student.expect(`requests/${r.id}/start-payment`, { method: 'over_the_counter' });
    assert.equal((await accounting(`requests/${r.id}/verify-payment`, { counter_ref: 'QA-dup', receipt_no: first.or_no })).status, 409);
    const next = await accounting.expect(`requests/${r.id}/verify-payment`, { counter_ref: 'QA-dup' });
    assert.equal(tail(next), tail(first) + 1);
  });

  // ---- DemoWallet integration & concurrency
  await test('TC-CAM-060', '10 parallel start-payment calls create ONE payment and ONE DemoWallet code', async () => {
    const r = await student.expect('requests', base);
    const rs = await Promise.all(Array.from({ length: 10 }, () => student(`requests/${r.id}/start-payment`, { method: 'demowallet' })));
    assert.ok(rs.every(x => x.status === 200), rs.map(x => x.status).join());
    assert.equal(new Set(rs.map(x => x.data.id)).size, 1); assert.equal(new Set(rs.map(x => x.data.demowallet_request_code)).size, 1);
    assert.match(rs[0].data.demowallet_request_code, /^qr_[a-f0-9]{24}$/);
  });
  await test('TC-CAM-061', 'Pay in DemoWallet -> 10 parallel check-payment calls record the payment exactly once', async () => {
    const r = await student.expect('requests', base);
    const p = await student.expect(`requests/${r.id}/start-payment`, { method: 'demowallet' });
    const payer = await newWallet('qa-payer', service.fee_per_copy);
    const receipt = await wallet('payments', { token: payer.token, body: { code: p.demowallet_request_code } });
    assert.equal(receipt.status, 200);
    const rs = await Promise.all(Array.from({ length: 10 }, () => student(`requests/${r.id}/check-payment`, {})));
    assert.ok(rs.every(x => x.status === 200), rs.map(x => x.status).join());
    assert.ok(rs.every(x => x.data.demowallet_reference === receipt.data.reference));
    const detail = await student.expect(`requests/${r.id}`);
    assert.equal(detail.status, 'verifying_payment'); assert.equal(detail.payment.gateway, 'paid');
    const official = await accounting.expect(`requests/${r.id}/verify-payment`, {});
    assert.match(official.or_no, /^OR-\d{4}-\d{6,}$/);
  });
  await test('TC-CAM-062', 'Payment not yet made in DemoWallet is NOT recorded by check-payment', async () => {
    const r = await student.expect('requests', base);
    await student.expect(`requests/${r.id}/start-payment`, { method: 'demowallet' });
    const out = await student.expect(`requests/${r.id}/check-payment`, {});
    assert.equal(out.gateway, 'pending'); assert.equal((await student.expect(`requests/${r.id}`)).status, 'awaiting_payment');
    assert.equal((await accounting(`requests/${r.id}/verify-payment`, {})).status, 409);
  });
  await test('TC-CAM-063', 'Student cannot verify their own payment or release their own document', async () => {
    const r = await student.expect('requests', base);
    await student.expect(`requests/${r.id}/start-payment`, { method: 'over_the_counter' });
    assert.equal((await student(`requests/${r.id}/verify-payment`, { counter_ref: 'self' })).status, 403);
    assert.equal((await student(`requests/${r.id}/release`, { received_by: 'me', id_checked: true })).status, 403);
  });

  // ---- Response time budget (single user, warm)
  await test('TC-CAM-070', 'Read endpoints answer fast: p95 < 250 ms over 30 calls each', async () => {
    const metrics = {};
    for (const [name, client, route] of [['dashboard', student, 'dashboard'], ['requests', student, 'requests'], ['payment_history', accounting, 'payment-history'], ['audit', admin, 'audit']]) {
      const v = [];
      for (let i = 0; i < 30; i++) { const t = performance.now(); const r = await client(route); assert.equal(r.status, 200, route); v.push(performance.now() - t); }
      metrics[name + '_p95_ms'] = Math.round(percentile(v, 0.95));
      assert.ok(percentile(v, 0.95) < 250, `${route} p95 ${percentile(v, 0.95).toFixed(0)}ms`);
    }
    return metrics;
  });

  finish('campact-api');
})().catch(error => { console.error(error); process.exitCode = 1; });
