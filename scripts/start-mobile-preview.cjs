const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { createHash, randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');
const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const { createServer, request } = require('node:http');
const { join, resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const checkout = resolve(__dirname, '..');
const workspace = resolve(checkout, '..');
const walletRoot = join(checkout, 'api/mock-payment');
const previewName = 'COMPACT Mobile';
const walletPreviewName = 'DemoWallet Mobile';
const pgBin = process.env.SIA_MOBILE_PG_BIN || 'C:/Program Files/PostgreSQL/18/bin';
const dataDir = resolve(process.env.SIA_MOBILE_DATA_DIR || join(workspace, '.demowallet-postgres'));
const bundledTunnel = join(workspace, 'cloudflared-preview.exe');
const cloudflared = process.env.SIA_MOBILE_CLOUDFLARED || (existsSync(bundledTunnel) ? bundledTunnel : 'cloudflared');
const db = JSON.parse(readFileSync(join(dataDir, 'credentials.json'), 'utf8').replace(/^\uFEFF/, ''));
const statePath = join(dataDir, 'phone-preview-state.json');
const previous = process.argv.includes('--resume') ? JSON.parse(readFileSync(statePath, 'utf8')) : null;
if (previous && !/^campact_phone_[a-f0-9]{10}$/.test(previous.database)) {
  throw Error('The saved state does not identify a phone test database.');
}
const proxyPort = previous && previous.proxyPort !== 8892 ? 8892 : 8792;
const campactPort = proxyPort + 1, walletPort = proxyPort + 2;
const database = previous?.database ?? 'campact_phone_' + randomBytes(5).toString('hex');
const accessPassword = previous?.accessPassword ?? randomBytes(10).toString('hex');
const accessCookie = randomBytes(32).toString('hex');
const studentPassword = randomBytes(8).toString('hex');
const newPassword = () => randomBytes(14).toString('hex');
const campus = previous?.campus ?? {
  admin: {school_id: 'PHONE-ADMIN', full_name: 'Phone Test Administrator', password: newPassword()},
  student: {school_id: 'PHONE-STUDENT', full_name: 'Phone Test Student', program: 'Demo Program', password: studentPassword},
  accounting: {school_id: 'PHONE-ACCOUNTING', full_name: 'Phone Test Accounting', password: newPassword()},
  registrar: {school_id: 'PHONE-REGISTRAR', full_name: 'Phone Test Registrar', password: newPassword()},
};
const walletLogin = previous?.walletLogin ?? {username: 'phone_student', password: studentPassword};
const processes = [];
const expiresAt = Date.now() + 90 * 60 * 1000;

function run(executable, args, options = {}) {
  const result = spawnSync(executable, args, {windowsHide: true, encoding: 'utf8', ...options});
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(`${executable} exited ${result.status}: ${result.stderr?.trim() || 'no diagnostics'}`);
  return result.stdout?.trim() || '';
}

function start(executable, args, options = {}) {
  const child = spawn(executable, args, {windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], ...options});
  processes.push(child);
  child.stderr.on('data', () => {});
  return child;
}

function setupDatabase() {
  const common = ['-X', '-q', '-h', '127.0.0.1', '-p', String(db.port), '-v', 'ON_ERROR_STOP=1'];
  const psql = join(pgBin, 'psql.exe');
  const ready = spawnSync(join(pgBin, 'pg_isready.exe'), ['-h', '127.0.0.1', '-p', String(db.port), '-t', '2'], {windowsHide: true});
  if (ready.status !== 0) {
    const cluster = join(dataDir, 'cluster');
    if (!existsSync(cluster)) throw Error('Start the configured local PostgreSQL server before launching the preview.');
    run(join(pgBin, 'pg_ctl.exe'), ['-D', cluster, '-l', join(dataDir, 'postgres.log'),
      '-o', `-h 127.0.0.1 -p ${db.port}`, '-w', 'start'], {stdio: 'ignore'});
  }
  if (previous) return;
  run(psql, [...common, '-U', 'demowallet_setup', '-d', 'postgres', '-c', `CREATE DATABASE ${database} OWNER demowallet_app`],
    {env: {...process.env, PGPASSWORD: db.adminPassword}});
  const appArgs = [...common, '-U', 'demowallet_app', '-d', database];
  const env = {...process.env, PGPASSWORD: db.appPassword};
  const schema = join(checkout, 'database/schema.sql');
  run(psql, [...appArgs, '-f', join(walletRoot, 'database/schema.sql')], {env});
  run(psql, [...appArgs, '-f', existsSync(schema) ? schema : join(checkout, 'campact_db.sql')], {env});
}

const gateHtml = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${previewName}</title><style>body{font:1rem system-ui;margin:12vh auto;padding:0 1rem;max-width:26rem;color:#780d22}input,button{font:inherit;box-sizing:border-box;padding:.7rem}input{display:block;width:100%;margin:.4rem 0 1rem}</style><h1>${previewName}</h1><form method="post" action="/preview-login"><label>Preview password<input name="password" type="password" required></label><button>Open preview</button></form></html>`;

function send(response, status, body, type = 'text/plain; charset=utf-8') {
  response.writeHead(status, {'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'"});
  response.end(body);
}

async function handle(incoming, outgoing) {
  if (Date.now() >= expiresAt) return send(outgoing, 410, 'This phone test preview expired.');
  const url = new URL(incoming.url, 'http://127.0.0.1');
  if (url.pathname === '/preview-login' && incoming.method === 'POST') {
    let body = '';
    for await (const part of incoming) {
      body += part;
      if (body.length > 1024) return send(outgoing, 413, 'Request too large.');
    }
    const value = new URLSearchParams(body).get('password') || '';
    const matched = timingSafeEqual(createHash('sha256').update(value).digest(), createHash('sha256').update(accessPassword).digest());
    if (!matched) return send(outgoing, 403, gateHtml, 'text/html; charset=utf-8');
    outgoing.writeHead(303, {'Location': '/', 'Cache-Control': 'no-store',
      'Set-Cookie': `__Host-campact-phone=${accessCookie}; Path=/; Secure; HttpOnly; SameSite=Lax`});
    return outgoing.end();
  }
  const cookies = (incoming.headers.cookie || '').split(';').map(value => value.trim());
  if (!cookies.includes(`__Host-campact-phone=${accessCookie}`)) {
    return send(outgoing, 403, gateHtml, 'text/html; charset=utf-8');
  }
  const campactHome = url.pathname === '/' || url.pathname === '/index.html';
  const walletHome = url.pathname === '/wallet/' || url.pathname === '/wallet/index.html';
  if (incoming.method === 'GET' && (campactHome || walletHome)) {
    const page = walletHome
      ? readFileSync(join(walletRoot, 'public/index.html'), 'utf8')
        .replace('<title>DemoWallet | Simulation</title>', `<title>${walletPreviewName} | Simulation</title>`)
        .replace('<strong>◆ DemoWallet</strong>', `<strong>◆ ${walletPreviewName}</strong>`)
      : readFileSync(join(checkout, 'index.html'), 'utf8')
        .replace('<title>CAMPACT</title>', `<title>${previewName}</title>`);
    outgoing.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'});
    return outgoing.end(page);
  }
  const isWalletPage = url.pathname.startsWith('/wallet/');
  const isWalletApi = url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/campact/');
  const targetPort = isWalletPage || isWalletApi ? walletPort : campactPort;
  const path = (isWalletPage ? url.pathname.slice('/wallet'.length) : url.pathname) + url.search;
  const headers = {...incoming.headers, host: `127.0.0.1:${targetPort}`};
  headers.cookie = cookies.filter(value => !value.startsWith('__Host-campact-phone=')).join('; ');
  const proxy = request({host: '127.0.0.1', port: targetPort, path, method: incoming.method, headers}, response => {
    outgoing.writeHead(response.statusCode, {...response.headers, 'cache-control': 'no-store'});
    response.pipe(outgoing);
  });
  proxy.on('error', () => send(outgoing, 502, 'The local test app is unavailable.'));
  incoming.pipe(proxy);
}

const server = createServer((req, res) => handle(req, res).catch(() => send(res, 400, 'Invalid request.')));

function tunnelUrl() {
  return new Promise((resolveUrl, reject) => {
    const tunnel = start(cloudflared, ['tunnel', '--url', `http://127.0.0.1:${proxyPort}`,
      '--protocol', 'http2', '--no-autoupdate']);
    const timer = setTimeout(() => reject(Error('The HTTPS tunnel did not return a URL.')), 35000);
    let output = '';
    tunnel.stderr.on('data', part => {
      output = (output + part).slice(-8000);
      const match = output.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (!match) return;
      clearTimeout(timer);
      resolveUrl(match[0]);
    });
    tunnel.on('error', error => { clearTimeout(timer); reject(error); });
    tunnel.on('exit', code => { clearTimeout(timer); reject(Error(`Cloudflare stopped (${code}). ${output.split('\n').slice(-4).join(' ')}`)); });
  });
}

async function ready(url) {
  for (let i = 0; i < 15; i++) {
    try {
      const response = await fetch(url, {signal: AbortSignal.timeout(2000)});
      if (response.ok) return response.json();
    } catch {}
    await delay(250);
  }
  throw Error(`Preview health check failed: ${url}`);
}

async function jsonCall(url, body, headers = {}) {
  const response = await fetch(url, {method: 'POST', body: JSON.stringify(body),
    headers: {'Content-Type': 'application/json', ...headers}, signal: AbortSignal.timeout(6000)});
  const value = await response.json();
  assert.ok(response.ok, value.error || `HTTP ${response.status}`);
  return {response, value};
}

async function seedPreview(portal, demo) {
  const auth = {'X-CAMPACT-Request': '1'};
  const login = await jsonCall(portal + '/login', {...campus.admin, role: 'admin'}, auth);
  const adminCookie = login.response.headers.get('set-cookie').split(';')[0];
  for (const role of ['student', 'accounting', 'registrar']) {
    await jsonCall(portal + '/users', {...campus[role], role}, {...auth, Cookie: adminCookie});
  }
  const payer = await jsonCall(demo + '/accounts/register', {...walletLogin, name: 'Phone Test Wallet'});
  await jsonCall(demo + '/cash-in', {amount: 1000}, {Authorization: `Bearer ${payer.value.token}`, 'Idempotency-Key': randomUUID()});

  const studentLogin = await jsonCall(portal + '/login', {...campus.student, role: 'student'}, auth);
  const studentHeaders = {...auth, Cookie: studentLogin.response.headers.get('set-cookie').split(';')[0]};
  const catalog = await fetch(portal + '/services', {headers: studentHeaders, signal: AbortSignal.timeout(6000)});
  assert.ok(catalog.ok, 'The student service catalog is unavailable.');
  const service = (await catalog.json()).find(item => item.fee_per_copy > 0);
  assert.ok(service, 'No paid document service is available for the phone test.');
  const document = await jsonCall(portal + '/requests', {service_id: service.id, copies: 1, description: 'Cross-device payment test'}, studentHeaders);
  const payment = await jsonCall(portal + '/requests/' + document.value.id + '/start-payment', {method: 'demowallet'}, studentHeaders);
  return {requestNumber: document.value.request_no, code: payment.value.demowallet_request_code, amount: payment.value.amount};
}

async function main() {
  await new Promise((done, fail) => { server.once('error', fail); server.listen(proxyPort, '127.0.0.1', done); });
  setupDatabase();
  const url = await tunnelUrl();
  const dsn = `pgsql:host=127.0.0.1;port=${db.port};dbname=${database}`;
  const env = {...process.env, CAMPACT_PG_DSN: dsn, CAMPACT_PG_USER: 'demowallet_app', CAMPACT_PG_PASSWORD: db.appPassword,
    MOCK_WALLET_PG_DSN: dsn, MOCK_WALLET_PG_USER: 'demowallet_app', MOCK_WALLET_PG_PASSWORD: db.appPassword,
    CAMPACT_SECURE_COOKIES: '1', CAMPACT_DEMOWALLET_URL: url + '/wallet/'};
  if (!previous) run('php', [join(checkout, 'backend/bootstrap-admin.php')], {env, input: JSON.stringify(campus.admin)});
  start('php', ['-S', `127.0.0.1:${campactPort}`, 'router.php'], {cwd: checkout, env});
  start('php', ['-S', `127.0.0.1:${walletPort}`, '-t', 'public', 'router.php'], {cwd: walletRoot, env});
  const portal = `http://127.0.0.1:${campactPort}/api/campact`;
  const demo = `http://127.0.0.1:${walletPort}/api`;
  await Promise.all([ready(portal + '/health'), ready(demo + '/health')]);
  const phoneTest = previous ? previous.phoneTest : await seedPreview(portal, demo);

  let denied;
  for (let i = 0; i < 12; i++) {
    try {
      denied = await fetch(url, {signal: AbortSignal.timeout(3000)});
      if (denied.status === 403 && (await denied.text()).includes(`<h1>${previewName}</h1>`)) break;
    } catch {}
    denied = undefined;
    await delay(500);
  }
  assert.ok(denied, 'The public HTTPS preview did not reach the password gate.');
  const unlock = await fetch(url + '/preview-login', {method: 'POST', redirect: 'manual',
    body: new URLSearchParams({password: accessPassword}), signal: AbortSignal.timeout(8000)});
  assert.equal(unlock.status, 303);
  const headers = {Cookie: unlock.headers.get('set-cookie').split(';')[0]};
  const assets = ['app.js', 'campact-live.js', 'styles.css', 'assets/campact-logo.png',
    'assets/pup-san-pedro-campus.jpg', 'assets/pup-san-pedro-seal.webp'];
  const [app, wallet, landing, walletLanding, ...servedAssets] = await Promise.all([
    '/api/campact/health', '/api/health', '/', '/wallet/', ...assets.map(path => '/' + path),
  ].map(async path => {
    const response = await fetch(url + path, {headers, signal: AbortSignal.timeout(8000)});
    assert.ok(response.ok, `${path} returned HTTP ${response.status}`);
    return response;
  }));
  assert.equal((await app.json()).demowallet_url, url + '/wallet/');
  assert.equal((await wallet.json()).storage, 'postgresql');
  assert.ok((await landing.text()).includes(`<title>${previewName}</title>`));
  const walletPage = await walletLanding.text();
  assert.ok(walletPage.includes(`<title>${walletPreviewName} | Simulation</title>`));
  assert.ok(walletPage.includes(`<strong>◆ ${walletPreviewName}</strong>`));
  await Promise.all(servedAssets.map(async (response, index) => {
    const path = assets[index];
    assert.equal(createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex'),
      createHash('sha256').update(readFileSync(join(checkout, path))).digest('hex'), `${path} must match the current checkout`);
  }));
  writeFileSync(statePath, JSON.stringify({url, expiresAt, accessPassword, database, campus, walletLogin, phoneTest, proxyPort}, null, 2));
  console.log(`READY: ${previewName} verified over protected HTTPS with both PostgreSQL apps.`);
  setTimeout(stop, Math.max(0, expiresAt - Date.now()));
}

function stop() {
  server.close();
  for (const child of processes) if (child.exitCode === null) child.kill();
}

process.once('SIGTERM', stop);
main().catch(error => { console.error(error.message); stop(); process.exitCode = 1; });
