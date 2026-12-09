'use strict';
// QA suite: DemoWallet mock payment API - contract, validation, security, idempotency, concurrency.
const { assert, test, finish, wallet, newWallet, randomUUID } = require('./lib.cjs');

(async () => {
  console.log('DemoWallet API');
  const payer = await newWallet('QA payer', 5000);
  const merchant = await newWallet('QA merchant');

  // ---- Contract & transport
  await test('TC-WAL-001', 'Health endpoint reports simulation + PostgreSQL storage', async () => {
    const r = await wallet('health');
    assert.equal(r.status, 200); assert.equal(r.data.simulation, true); assert.equal(r.data.storage, 'postgresql');
  });
  await test('TC-WAL-002', 'Responses carry no-store and nosniff headers', async () => {
    const r = await wallet('me', { token: payer.token });
    assert.equal(r.headers.get('cache-control'), 'no-store'); assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  });
  await test('TC-WAL-003', 'Unknown route -> 404 JSON; unsupported method -> 404 JSON (no stack trace)', async () => {
    const a = await wallet('nope', { token: payer.token }); assert.equal(a.status, 404); assert.ok(a.data.error);
    const b = await wallet('me', { token: payer.token, method: 'DELETE' }); assert.equal(b.status, 404);
    assert.ok(!JSON.stringify([a.data, b.data]).includes('.php'));
  });
  await test('TC-WAL-004', 'Malformed JSON -> 400, oversize body -> 413', async () => {
    assert.equal((await wallet('cash-in', { token: payer.token, raw: '{bad' })).status, 400);
    assert.equal((await wallet('cash-in', { token: payer.token, raw: '[]' })).status, 400);
    assert.equal((await wallet('cash-in', { token: payer.token, raw: JSON.stringify({ amount: 1, pad: 'x'.repeat(17000) }) })).status, 413);
  });

  // ---- Authentication
  await test('TC-WAL-010', 'Missing / malformed / wrong tokens -> 401', async () => {
    assert.equal((await wallet('me')).status, 401);
    assert.equal((await wallet('me', { token: 'nonsense' })).status, 401);
    assert.equal((await wallet('me', { token: 'demo_' + 'a'.repeat(24) })).status, 401);
    assert.equal((await wallet('me', { token: 'session_' + 'a'.repeat(48) })).status, 401);
  });
  await test('TC-WAL-011', 'Token of one wallet cannot read another wallet\'s receipt', async () => {
    const t = (await wallet('cash-in', { token: payer.token, body: { amount: 1 } })).data;
    assert.equal((await wallet(`transactions/${t.reference}`, { token: merchant.token })).status, 404);
    assert.equal((await wallet(`transactions/${t.reference}`, { token: payer.token })).status, 200);
  });

  // ---- Amount validation (boundary values)
  for (const [id, amount, status] of [['012', 0, 422], ['013', 1, 200], ['014', 1000000, 200], ['015', 1000001, 422],
    ['016', -5, 422], ['017', 2.5, 422], ['018', '10', 422], ['019', true, 422], ['020', null, 422]]) {
    await test(`TC-WAL-${id}`, `Cash-in amount ${JSON.stringify(amount)} -> ${status}`, async () => {
      const w = await newWallet('boundary');
      assert.equal((await wallet('cash-in', { token: w.token, body: { amount } })).status, status);
    });
  }
  await test('TC-WAL-021', 'Wallet credit ceiling (1,000,000,000) enforced', async () => {
    const w = await newWallet('rich');
    for (let i = 0; i < 1000; i++) { const r = await wallet('cash-in', { token: w.token, body: { amount: 1000000 } }); assert.equal(r.status, 200); }
    assert.equal((await wallet('cash-in', { token: w.token, body: { amount: 1 } })).status, 409);
  });

  // ---- Transfers
  await test('TC-WAL-030', 'Transfer rejects self, unknown recipient, insufficient funds', async () => {
    const w = await newWallet('t', 100);
    assert.equal((await wallet('transfers', { token: w.token, body: { recipient: w.id, amount: 1 } })).status, 422);
    assert.equal((await wallet('transfers', { token: w.token, body: { recipient: 'w_doesnotexist', amount: 1 } })).status, 422);
    assert.equal((await wallet('transfers', { token: w.token, body: { recipient: merchant.id, amount: 101 } })).status, 409);
  });
  await test('TC-WAL-031', 'Transfer moves exact credits and history records both sides', async () => {
    const a = await newWallet('a', 300), b = await newWallet('b');
    const t = await wallet('transfers', { token: a.token, body: { recipient: b.id, amount: 120 } });
    assert.equal(t.status, 200);
    assert.equal((await wallet('me', { token: a.token })).data.balance, 180);
    assert.equal((await wallet('me', { token: b.token })).data.balance, 120);
    assert.equal((await wallet('transactions', { token: b.token })).data[0].reference, t.data.reference);
  });

  // ---- Idempotency
  await test('TC-WAL-040', 'Missing or malformed Idempotency-Key on a state change -> 422', async () => {
    assert.equal((await wallet('cash-in', { token: payer.token, body: { amount: 1 }, key: null })).status, 422);
    assert.equal((await wallet('cash-in', { token: payer.token, body: { amount: 1 }, key: 'short' })).status, 422);
  });
  await test('TC-WAL-041', 'Same key + same body replays the original result once; different body -> 409', async () => {
    const w = await newWallet('idem'); const key = randomUUID();
    const first = await wallet('cash-in', { token: w.token, body: { amount: 50 }, key });
    const again = await wallet('cash-in', { token: w.token, body: { amount: 50 }, key });
    assert.equal(again.data.reference, first.data.reference);
    assert.equal((await wallet('me', { token: w.token })).data.balance, 50);
    assert.equal((await wallet('cash-in', { token: w.token, body: { amount: 51 }, key })).status, 409);
  });
  await test('TC-WAL-042', 'Same key used by two different wallets does not collide', async () => {
    const a = await newWallet('k1'), b = await newWallet('k2'); const key = randomUUID();
    assert.equal((await wallet('cash-in', { token: a.token, body: { amount: 5 }, key })).status, 200);
    assert.equal((await wallet('cash-in', { token: b.token, body: { amount: 5 }, key })).status, 200);
    assert.equal((await wallet('me', { token: b.token })).data.balance, 5);
  });

  // ---- Payment requests
  await test('TC-WAL-050', 'Payment request lifecycle: pending -> paid; double pay -> 409; owner-only cancel', async () => {
    const req = (await wallet('requests', { token: merchant.token, body: { amount: 75 } })).data;
    assert.match(req.code, /^qr_[a-f0-9]{24}$/);
    const before = (await wallet('me', { token: merchant.token })).data.balance;
    assert.equal((await wallet('payments', { token: payer.token, body: { code: req.code } })).status, 200);
    assert.equal((await wallet('payments', { token: payer.token, body: { code: req.code } })).status, 409);
    assert.equal((await wallet('me', { token: merchant.token })).data.balance, before + 75);
    assert.equal((await wallet('cancel', { token: merchant.token, body: { code: req.code } })).status, 409);
  });
  await test('TC-WAL-051', 'A non-owner cannot cancel; a cancelled request cannot be paid', async () => {
    const req = (await wallet('requests', { token: merchant.token, body: { amount: 10 } })).data;
    assert.equal((await wallet('cancel', { token: payer.token, body: { code: req.code } })).status, 404);
    assert.equal((await wallet('cancel', { token: merchant.token, body: { code: req.code } })).status, 200);
    assert.equal((await wallet('payments', { token: payer.token, body: { code: req.code } })).status, 409);
  });
  await test('TC-WAL-052', 'Paying an unknown / malformed code -> 404', async () => {
    assert.equal((await wallet('payments', { token: payer.token, body: { code: 'qr_' + '0'.repeat(24) } })).status, 404);
    assert.equal((await wallet('payments', { token: payer.token, body: { code: { x: 1 } } })).status, 404);
  });
  await test('TC-WAL-053', 'Request list is private to its merchant and ordered newest first', async () => {
    const m = await newWallet('m'); const a = (await wallet('requests', { token: m.token, body: { amount: 1 } })).data;
    const b = (await wallet('requests', { token: m.token, body: { amount: 2 } })).data;
    const list = (await wallet('requests', { token: m.token })).data;
    assert.deepEqual(list.map(r => r.code), [b.code, a.code]);
    assert.equal((await wallet('requests', { token: payer.token })).data.some(r => r.code === a.code), false);
  });

  // ---- Accounts
  const user = 'qa_' + randomUUID().slice(0, 8);
  await test('TC-WAL-060', 'Register validation: username charset/length, password 8-72 bytes, display name', async () => {
    const bad = [{ username: 'ab', password: 'long-enough-1' }, { username: 'has space', password: 'long-enough-1' },
      { username: user + 'x', password: 'short' }, { username: user + 'y', password: 'p'.repeat(73) }];
    for (const b of bad) assert.equal((await wallet('accounts/register', { body: { name: 'N', ...b }, key: null })).status, 422, JSON.stringify(b));
    assert.equal((await wallet('accounts/register', { body: { name: '', username: user + 'z', password: 'long-enough-1' }, key: null })).status, 422);
    assert.equal((await wallet('accounts/register', { body: { name: 'n'.repeat(81), username: user + 'w', password: 'long-enough-1' }, key: null })).status, 422);
  });
  await test('TC-WAL-061', 'Register -> login (case-insensitive username) -> duplicate rejected -> logout revokes only that session', async () => {
    const reg = await wallet('accounts/register', { body: { name: 'QA User', username: user, password: 'long-enough-1' }, key: null });
    assert.equal(reg.status, 201);
    const dup = await wallet('accounts/register', { body: { name: 'Dup', username: user.toUpperCase(), password: 'long-enough-1' }, key: null });
    assert.equal(dup.status, 409);
    const login = await wallet('accounts/login', { body: { username: user.toUpperCase(), password: 'long-enough-1' }, key: null });
    assert.equal(login.status, 200);
    assert.equal((await wallet('accounts/logout', { token: login.data.token, body: {}, key: null })).status, 200);
    assert.equal((await wallet('me', { token: login.data.token })).status, 401);
    assert.equal((await wallet('me', { token: reg.data.token })).status, 200);
  });
  await test('TC-WAL-062', 'Unknown user and wrong password are indistinguishable (same status and message)', async () => {
    const a = await wallet('accounts/login', { body: { username: user, password: 'wrong-password' }, key: null });
    const b = await wallet('accounts/login', { body: { username: 'nobody_' + user, password: 'wrong-password' }, key: null });
    assert.equal(a.status, 401); assert.deepEqual(a.data, b.data);
  });
  await test('TC-WAL-063', 'Unknown-user login costs about as much as a wrong-password login (no timing oracle)', async () => {
    const time = async name => { const t = performance.now(); await wallet('accounts/login', { body: { username: name, password: 'wrong-password' }, key: null }); return performance.now() - t; };
    const med = async name => { const v = []; for (let i = 0; i < 5; i++) v.push(await time(name)); return v.sort((x, y) => x - y)[2]; };
    const known = await med(user), unknown = await med('nobody_' + user);
    assert.ok(Math.abs(known - unknown) < Math.max(25, known * 0.5), `known ${known.toFixed(0)}ms vs unknown ${unknown.toFixed(0)}ms`);
  });

  // ---- Concurrency (the ledger must never double-spend or double-apply)
  await test('TC-WAL-070', '20 parallel payments of ONE request code -> exactly one succeeds, merchant credited once', async () => {
    const m = await newWallet('conc-m'); const w = await newWallet('conc-p', 10000);
    const req = (await wallet('requests', { token: m.token, body: { amount: 100 } })).data;
    const rs = await Promise.all(Array.from({ length: 20 }, () => wallet('payments', { token: w.token, body: { code: req.code } })));
    assert.equal(rs.filter(r => r.status === 200).length, 1); assert.ok(rs.every(r => [200, 409].includes(r.status)), rs.map(r => r.status).join());
    assert.equal((await wallet('me', { token: m.token })).data.balance, 100);
    assert.equal((await wallet('me', { token: w.token })).data.balance, 9900);
  });
  await test('TC-WAL-071', 'No double-spend: 10 parallel transfers of 60 from a 100 balance -> one succeeds', async () => {
    const a = await newWallet('ds-a', 100), b = await newWallet('ds-b');
    const rs = await Promise.all(Array.from({ length: 10 }, () => wallet('transfers', { token: a.token, body: { recipient: b.id, amount: 60 } })));
    assert.equal(rs.filter(r => r.status === 200).length, 1);
    assert.equal((await wallet('me', { token: a.token })).data.balance, 40); assert.equal((await wallet('me', { token: b.token })).data.balance, 60);
  });
  await test('TC-WAL-072', '15 parallel retries with the SAME idempotency key apply once and return one reference', async () => {
    const w = await newWallet('conc-idem'); const key = randomUUID();
    const rs = await Promise.all(Array.from({ length: 15 }, () => wallet('cash-in', { token: w.token, body: { amount: 7 }, key })));
    assert.ok(rs.every(r => r.status === 200), rs.map(r => r.status).join());
    assert.equal(new Set(rs.map(r => r.data.reference)).size, 1);
    assert.equal((await wallet('me', { token: w.token })).data.balance, 7);
  });
  await test('TC-WAL-073', '40 parallel distinct cash-ins sum exactly (no lost updates)', async () => {
    const w = await newWallet('conc-sum');
    const rs = await Promise.all(Array.from({ length: 40 }, (_, i) => wallet('cash-in', { token: w.token, body: { amount: i + 1 } })));
    assert.ok(rs.every(r => r.status === 200), rs.map(r => r.status).join());
    assert.equal((await wallet('me', { token: w.token })).data.balance, (40 * 41) / 2);
  });

  finish('wallet-api');
})().catch(error => { console.error(error); process.exitCode = 1; });
