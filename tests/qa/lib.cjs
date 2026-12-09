'use strict';
// Shared helpers for the CAMPACT QA suites. No dependencies beyond Node 18+.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const env = {
  campact: (process.env.CAMPACT_TEST_URL || 'http://127.0.0.1:8080').replace(/\/$/, ''),
  wallet: (process.env.DEMOWALLET_TEST_URL || 'http://127.0.0.1:8765').replace(/\/$/, ''),
  adminId: process.env.CAMPACT_TEST_ADMIN_ID || 'admin',
  adminPassword: process.env.CAMPACT_TEST_ADMIN_PASSWORD || 'admin123',
};

const results = [];
async function test(id, title, fn) {
  const started = performance.now();
  try {
    const metrics = await fn();
    results.push({ id, title, status: 'PASS', ms: Math.round(performance.now() - started), ...(metrics && typeof metrics === 'object' ? { metrics } : {}) });
    console.log(`  PASS  ${id}  ${title}`);
  } catch (error) {
    results.push({ id, title, status: 'FAIL', ms: Math.round(performance.now() - started), error: String(error.message).split('\n')[0] });
    console.log(`  FAIL  ${id}  ${title}\n        ${String(error.message).split('\n')[0]}`);
  }
}
function skip(id, title, reason) {
  results.push({ id, title, status: 'SKIP', ms: 0, error: reason });
  console.log(`  SKIP  ${id}  ${title} (${reason})`);
}
function finish(suite) {
  const dir = path.join(__dirname, 'results');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${suite}.json`), JSON.stringify({ suite, finished: new Date().toISOString(), results }, null, 2));
  const failed = results.filter(r => r.status === 'FAIL').length;
  console.log(`${suite}: ${results.filter(r => r.status === 'PASS').length} passed, ${failed} failed, ${results.filter(r => r.status === 'SKIP').length} skipped`);
  process.exitCode = failed ? 1 : 0;
}

/** DemoWallet HTTP client. Returns {status, data, headers}; never throws on HTTP errors. */
async function wallet(route, { token, body, key, method, headers = {}, raw } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  const post = raw !== undefined || body !== undefined || method === 'POST';
  if (post) { h['Content-Type'] = 'application/json'; if (key !== null) h['Idempotency-Key'] = key || randomUUID(); }
  const res = await fetch(`${env.wallet}/api/${route}`, {
    method: method || (post ? 'POST' : 'GET'), headers: h,
    body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}
async function newWallet(name = 'QA wallet', credits = 0) {
  const created = await wallet('wallets', { body: { name } });
  assert.equal(created.status, 201);
  if (credits) assert.equal((await wallet('cash-in', { token: created.data.token, body: { amount: credits } })).status, 200);
  return { id: created.data.wallet.id, token: created.data.token };
}

/** CAMPACT client with its own cookie jar. */
function campactClient() {
  let cookie = '';
  const call = async (route, body, { method, headers = {}, raw, contentType = 'application/json', marker = '1' } = {}) => {
    const h = { ...headers };
    if (cookie) h.Cookie = cookie;
    const post = body !== undefined || raw !== undefined || method === 'POST';
    if (post) { if (contentType) h['Content-Type'] = contentType; if (marker !== null) h['X-CAMPACT-Request'] = marker; }
    const res = await fetch(`${env.campact}/api/campact/${route}`, {
      method: method || (post ? 'POST' : 'GET'), headers: h,
      body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res, setCookie: set };
  };
  call.expect = async (route, body, status = 200, opts) => {
    const r = await call(route, body, opts);
    assert.equal(r.status, status, `${route}: expected ${status}, got ${r.status} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  return call;
}

/** Admin session plus a fresh user for each role (unique suffix, so reruns never clash). */
async function provision() {
  const admin = campactClient();
  await admin.expect('login', { school_id: env.adminId, password: env.adminPassword, role: 'admin' });
  const suffix = randomUUID().slice(0, 8);
  const users = {};
  for (const role of ['student', 'accounting', 'registrar']) {
    const school_id = `qa-${role}-${suffix}`, password = 'qa-demo-password';
    const record = await admin.expect('users', { role, school_id, full_name: `QA ${role}`, password, program: 'QA Program' });
    const client = campactClient();
    await client.expect('login', { school_id, password, role });
    users[role] = { client, record, school_id, password };
  }
  return { admin, users, suffix };
}
async function paidService(client) {
  const services = await client.expect('services');
  return services.find(s => s.fee_per_copy > 0);
}
const percentile = (values, p) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))];

module.exports = { assert, env, test, skip, finish, wallet, newWallet, campactClient, provision, paidService, percentile, randomUUID };
