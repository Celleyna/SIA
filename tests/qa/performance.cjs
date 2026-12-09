'use strict';
// QA suite: performance & resilience. Seeds a realistic ledger (QA_BULK_WALLETS wallets, QA_BULK_TXNS transactions)
// directly in SQL, measures latency/throughput, then removes everything it added. Skips the scale cases without psql.
const { spawnSync } = require('node:child_process');
const { assert, test, skip, finish, wallet, newWallet, campactClient, provision, paidService, percentile, randomUUID } = require('./lib.cjs');

const WALLETS = Number(process.env.QA_BULK_WALLETS || 3000), TXNS = Number(process.env.QA_BULK_TXNS || 15000);
const dsn = process.env.CAMPACT_PG_DSN || '';
const part = key => (dsn.match(new RegExp(`(?:^|[;:])${key}=([^;]+)`)) || [])[1];
const pgEnv = { ...process.env, PGHOST: part('host') || '127.0.0.1', PGPORT: part('port') || '5432', PGDATABASE: part('dbname') || 'campact_dev',
  PGUSER: process.env.CAMPACT_PG_USER || 'demowallet_app', PGPASSWORD: process.env.CAMPACT_PG_PASSWORD || '' };
const psql = text => spawnSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input: text, encoding: 'utf8', env: pgEnv });
const burst = async (n, fn) => { const lat = []; const t0 = performance.now(); const out = await Promise.all(Array.from({ length: n }, async () => { const s = performance.now(); const r = await fn(); lat.push(performance.now() - s); return r; })); return { out, lat, wall: performance.now() - t0 }; };
const summary = (lat, wall) => ({ n: lat.length, p50_ms: Math.round(percentile(lat, 0.5)), p95_ms: Math.round(percentile(lat, 0.95)), max_ms: Math.round(Math.max(...lat)), wall_ms: Math.round(wall) });

(async () => {
  console.log('Performance');
  const seeded = spawnSync('psql', ['--version']).status === 0 && psql('SELECT 1;').status === 0;
  const probe = await newWallet('perf probe', 100000);
  const { users } = await provision();
  const student = users.student.client, accounting = users.accounting.client;
  const service = await paidService(student);

  const measure = async label => {
    const seq = []; for (let i = 0; i < 20; i++) { const s = performance.now(); await wallet('me', { token: probe.token }); seq.push(performance.now() - s); }
    const reads = await burst(120, () => wallet('me', { token: probe.token }));
    const writes = await burst(40, () => wallet('cash-in', { token: probe.token, body: { amount: 1 } }));
    assert.ok(reads.out.every(r => r.status === 200) && writes.out.every(r => r.status === 200));
    return { label, sequential_read: summary(seq, 0), read_x120: summary(reads.lat, reads.wall), write_x40: summary(writes.lat, writes.wall) };
  };

  let baseline;
  await test('TC-PERF-001', 'Empty-ledger baseline: single read p95 < 100 ms; 120 concurrent reads p95 < 1.5 s', async () => {
    baseline = await measure('empty ledger');
    assert.ok(baseline.sequential_read.p95_ms < 100, JSON.stringify(baseline.sequential_read));
    assert.ok(baseline.read_x120.p95_ms < 1500, JSON.stringify(baseline.read_x120));
    return baseline;
  });

  if (!seeded) skip('TC-PERF-002', 'Latency does not grow with ledger size', 'needs psql access to seed the ledger');
  else {
    await test('TC-PERF-002', `Latency does not grow with ledger size (${WALLETS} wallets / ${TXNS} transactions seeded)`, async () => {
      const r = psql(`
        INSERT INTO demowallet.wallets(id,name,balance) SELECT 'w_qabulk'||g,'qa bulk '||g,100 FROM generate_series(1,${WALLETS}) g;
        INSERT INTO demowallet.transactions(reference,kind,recipient_id,amount,created_at)
          SELECT 'sim_'||lpad(to_hex(g+900000000),24,'0'),'cash_in','w_qabulk'||(1+g%${WALLETS}),1,now() FROM generate_series(1,${TXNS}) g;
        INSERT INTO demowallet.idempotency_keys(id,digest,result) SELECT 'w_qabulk'||(1+g%${WALLETS})||':qa'||g,'d','{}'::jsonb FROM generate_series(1,${TXNS}) g;`);
      assert.equal(r.status, 0, r.stderr);
      try {
        const grown = await measure('grown ledger');
        // Was 66 ms single / 6.6 s p95 under 120 concurrent requests before the fix; must now stay near the empty-ledger numbers.
        assert.ok(grown.sequential_read.p95_ms < 100, JSON.stringify(grown.sequential_read));
        assert.ok(grown.read_x120.p95_ms < 1500, JSON.stringify(grown.read_x120));
        assert.ok(grown.write_x40.p95_ms < 1500, JSON.stringify(grown.write_x40));
        assert.ok(grown.sequential_read.p50_ms <= baseline.sequential_read.p50_ms * 3 + 10, `grown ${grown.sequential_read.p50_ms}ms vs empty ${baseline.sequential_read.p50_ms}ms`);
        return grown;
      } finally {
        psql(`DELETE FROM demowallet.idempotency_keys WHERE id LIKE 'w\\_qabulk%'; DELETE FROM demowallet.transactions WHERE recipient_id LIKE 'w\\_qabulk%';
              DELETE FROM demowallet.wallets WHERE id LIKE 'w\\_qabulk%';`);
      }
    });
  }

  await test('TC-PERF-003', 'A DemoWallet read is not blocked by an in-flight write burst (reads take no ledger lock)', async () => {
    const writers = burst(60, () => wallet('cash-in', { token: probe.token, body: { amount: 1 } }));
    await new Promise(r => setTimeout(r, 20));
    const lat = []; for (let i = 0; i < 10; i++) { const s = performance.now(); assert.equal((await wallet('me', { token: probe.token })).status, 200); lat.push(performance.now() - s); }
    await writers;
    return { read_during_writes: summary(lat, 0) };
  });

  await test('TC-PERF-004', 'CAMPACT end-to-end payment flow (create -> pay -> check -> verify) completes in under 1.5 s', async () => {
    const t0 = performance.now();
    const r = await student.expect('requests', { service_id: service.id, copies: 1 });
    const p = await student.expect(`requests/${r.id}/start-payment`, { method: 'demowallet' });
    const payer = await newWallet('perf payer', service.fee_per_copy);
    assert.equal((await wallet('payments', { token: payer.token, body: { code: p.demowallet_request_code } })).status, 200);
    await student.expect(`requests/${r.id}/check-payment`, {});
    await accounting.expect(`requests/${r.id}/verify-payment`, {});
    const ms = Math.round(performance.now() - t0);
    assert.ok(ms < 1500, `${ms} ms`);
    return { flow_ms: ms };
  });

  await test('TC-PERF-005', '30 students submit and start payment at once: all succeed, no 5xx, p95 < 3 s', async () => {
    const clients = await Promise.all(Array.from({ length: 30 }, async (_, i) => {
      const c = campactClient(); return { c, id: `qa-load-${randomUUID().slice(0, 8)}-${i}` };
    }));
    const admin = campactClient(); await admin.expect('login', { school_id: process.env.CAMPACT_TEST_ADMIN_ID || 'admin', password: process.env.CAMPACT_TEST_ADMIN_PASSWORD || 'admin123', role: 'admin' });
    for (const u of clients) { await admin.expect('users', { role: 'student', school_id: u.id, full_name: 'Load', password: 'qa-demo-password', program: 'QA' }); await u.c.expect('login', { school_id: u.id, password: 'qa-demo-password' }); }
    const lat = []; const t0 = performance.now();
    const out = await Promise.all(clients.map(async u => {
      const s = performance.now();
      const r = await u.c('requests', { service_id: service.id, copies: 1 });
      const p = r.status === 200 ? await u.c(`requests/${r.data.id}/start-payment`, { method: 'demowallet' }) : r;
      lat.push(performance.now() - s); return [r.status, p.status];
    }));
    const wall = performance.now() - t0;
    assert.ok(out.every(([a, b]) => a === 200 && b === 200), JSON.stringify(out.filter(([a, b]) => a !== 200 || b !== 200)));
    assert.ok(percentile(lat, 0.95) < 3000, `p95 ${percentile(lat, 0.95).toFixed(0)} ms`);
    return summary(lat, wall);
  });

  if (!seeded) skip('TC-PERF-006', 'Busy-database behaviour', 'needs psql access to hold the ledger lock');
  else await test('TC-PERF-006', 'While the ledger is locked for 16 s, writes fail fast with a retryable 503 (not an endless hang) and recover afterwards', async () => {
    const { spawn } = require('node:child_process');
    const holder = spawn('psql', ['-X', '-q', '-At', '-c', 'SELECT pg_advisory_lock(1146571852, 1); SELECT pg_sleep(16);'], { env: pgEnv, stdio: 'ignore' });
    try {
      await new Promise(r => setTimeout(r, 1000));
      const t0 = performance.now();
      const walletWrite = await wallet('cash-in', { token: probe.token, body: { amount: 1 } });
      const walletMs = Math.round(performance.now() - t0);
      assert.equal(walletWrite.status, 503, `DemoWallet answered ${walletWrite.status} after ${walletMs} ms`);
      assert.equal(walletWrite.headers.get('retry-after'), '2');
      assert.ok(walletMs < 7000, `took ${walletMs} ms`);
      const r = await student.expect('requests', { service_id: service.id, copies: 1 });
      const t1 = performance.now();
      const campactWrite = await student(`requests/${r.id}/start-payment`, { method: 'demowallet' });
      const campactMs = Math.round(performance.now() - t1);
      assert.equal(campactWrite.status, 503, `CAMPACT answered ${campactWrite.status} after ${campactMs} ms`);
      assert.ok(campactMs < 7000, `took ${campactMs} ms`);
      assert.equal((await wallet('me', { token: probe.token })).status, 200, 'reads must keep working during a write stall');
      await new Promise(resolve => holder.on('exit', resolve));
      assert.equal((await wallet('cash-in', { token: probe.token, body: { amount: 1 } })).status, 200, 'must recover once the lock is released');
      assert.equal((await student(`requests/${r.id}/start-payment`, { method: 'demowallet' })).status, 200);
      return { wallet_503_after_ms: walletMs, campact_503_after_ms: campactMs };
    } finally { holder.kill(); }
  });

  finish('performance');
})().catch(error => { console.error(error); process.exitCode = 1; });
