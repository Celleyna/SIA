#!/usr/bin/env node
'use strict';
// Runs every QA suite and writes tests/qa/results/summary.md.
//   node tests/qa/run-all.cjs            use apps that are already running (CAMPACT_TEST_URL / DEMOWALLET_TEST_URL)
//   node tests/qa/run-all.cjs --start    start both PHP apps on free ports first, stop them afterwards
// Needs a DISPOSABLE database with both schemas applied and demo accounts seeded (see README).
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const resultsDir = path.join(__dirname, 'results');
const freePort = () => new Promise(resolve => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const waitFor = async (url, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { try { if ((await fetch(url)).ok) return; } catch {} await new Promise(r => setTimeout(r, 250)); } throw new Error(`${url} did not become healthy`); };

(async () => {
  const children = [];
  const env = { ...process.env };
  env.MOCK_WALLET_PG_DSN ||= env.CAMPACT_PG_DSN; env.MOCK_WALLET_PG_USER ||= env.CAMPACT_PG_USER; env.MOCK_WALLET_PG_PASSWORD ||= env.CAMPACT_PG_PASSWORD;
  if (process.argv.includes('--start')) {
    if (!env.CAMPACT_PG_DSN) { console.error('Set CAMPACT_PG_DSN / CAMPACT_PG_USER / CAMPACT_PG_PASSWORD first.'); process.exit(2); }
    const [walletPort, campactPort] = [await freePort(), await freePort()];
    env.CAMPACT_TEST_URL = `http://127.0.0.1:${campactPort}`; env.DEMOWALLET_TEST_URL = `http://127.0.0.1:${walletPort}`; env.CAMPACT_DEMOWALLET_URL = `${env.DEMOWALLET_TEST_URL}/`;
    const serve = (port, args) => children.push(spawn('php', ['-S', `127.0.0.1:${port}`, ...args], { cwd: root, env: { ...env, PHP_CLI_SERVER_WORKERS: '4' }, stdio: 'ignore' }));
    serve(walletPort, ['-t', 'api/mock-payment/public', 'api/mock-payment/router.php']); serve(campactPort, ['router.php']);
    await waitFor(`${env.DEMOWALLET_TEST_URL}/api/health`); await waitFor(`${env.CAMPACT_TEST_URL}/api/campact/health`);
  }
  const suites = ['wallet-api', 'campact-api', 'database', 'performance', 'qr-code', 'ui-e2e'];
  fs.rmSync(resultsDir, { recursive: true, force: true }); fs.mkdirSync(resultsDir, { recursive: true });
  let failed = 0;
  for (const suite of suites) {
    const r = spawnSync('node', [path.join(__dirname, `${suite}.cjs`)], { cwd: root, env, stdio: 'inherit' });
    if (r.status !== 0) failed++;
  }
  // Existing regression suites that shipped with the project.
  const legacy = [['TC-REG-001', 'Admin navigation smoke test', ['smoke-test.cjs']], ['TC-REG-002', 'CAMPACT <-> DemoWallet integration flow', ['tests/campact-integration.cjs']]];
  const regression = legacy.map(([id, title, args]) => { const r = spawnSync('node', args, { cwd: root, env: { ...env, CAMPACT_TEST_ADMIN_ID: env.CAMPACT_TEST_ADMIN_ID || 'admin', CAMPACT_TEST_ADMIN_PASSWORD: env.CAMPACT_TEST_ADMIN_PASSWORD || 'admin123' }, encoding: 'utf8' }); if (r.status !== 0) failed++; console.log(`  ${r.status === 0 ? 'PASS' : 'FAIL'}  ${id}  ${title}`); return { id, title, status: r.status === 0 ? 'PASS' : 'FAIL' }; });
  fs.writeFileSync(path.join(resultsDir, 'regression.json'), JSON.stringify({ suite: 'regression', results: regression }, null, 2));

  const rows = []; const totals = { PASS: 0, FAIL: 0, SKIP: 0 };
  for (const file of fs.readdirSync(resultsDir).filter(f => f.endsWith('.json') && f !== 'summary.json').sort()) {
    const { suite, results } = JSON.parse(fs.readFileSync(path.join(resultsDir, file), 'utf8'));
    for (const r of results) { totals[r.status]++; rows.push(`| ${r.id} | ${suite} | ${r.title.replace(/\|/g, '\\|')} | ${r.status} |`); }
  }
  const md = `# QA run summary\n\nRun: ${new Date().toISOString()}\n\n**${totals.PASS} passed, ${totals.FAIL} failed, ${totals.SKIP} skipped**\n\n| ID | Suite | Test | Result |\n|---|---|---|---|\n${rows.join('\n')}\n`;
  fs.writeFileSync(path.join(resultsDir, 'summary.md'), md);
  console.log(`\nTOTAL: ${totals.PASS} passed, ${totals.FAIL} failed, ${totals.SKIP} skipped  (details: tests/qa/results/summary.md)`);
  children.forEach(c => c.kill());
  process.exit(totals.FAIL || failed ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
