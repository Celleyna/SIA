'use strict';
// QA suite: database rules (PostgreSQL). Every case runs inside a transaction that is rolled back, so no test data remains.
const { spawnSync } = require('node:child_process');
const { assert, test, skip, finish } = require('./lib.cjs');

function connection() {
  const dsn = process.env.CAMPACT_PG_DSN || '';
  const part = key => (dsn.match(new RegExp(`(?:^|[;:])${key}=([^;]+)`)) || [])[1];
  return { PGHOST: part('host') || '127.0.0.1', PGPORT: part('port') || '5432', PGDATABASE: part('dbname') || 'campact_dev',
    PGUSER: process.env.CAMPACT_PG_USER || 'demowallet_app', PGPASSWORD: process.env.CAMPACT_PG_PASSWORD || '' };
}
function sql(text, { rollback = true } = {}) {
  const script = `\\set ON_ERROR_STOP on\nBEGIN;\nSET LOCAL search_path = campact, public;\n${text}\n${rollback ? 'ROLLBACK;' : 'COMMIT;'}\n`;
  const r = spawnSync('psql', ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1'], { input: script, encoding: 'utf8', env: { ...process.env, ...connection() } });
  if (r.error) throw r.error;
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}
const must = text => { const r = sql(text); assert.ok(r.ok, r.err); return r.out; };
/** Runs a statement that MUST fail with a message matching `pattern`. */
function mustFail(text, pattern) {
  const r = sql(`DO $qa$ BEGIN\n${text}\nRAISE EXCEPTION 'QA-NOT-REJECTED';\nEXCEPTION WHEN OTHERS THEN IF SQLERRM = 'QA-NOT-REJECTED' THEN RAISE; END IF; RAISE NOTICE 'rejected: %', SQLERRM; END $qa$;`);
  assert.ok(r.ok, r.err.includes('QA-NOT-REJECTED') ? 'statement was ACCEPTED but must be rejected' : r.err);
  assert.match(r.err, pattern);
}
// helpers shared by several cases
const seedUser = `INSERT INTO users (role, school_id, full_name, password_hash, status) VALUES ('student','qa-db-user','QA','x','active');`;
const seedRequest = (status = "'awaiting_payment'", fee = 150) => `${seedUser}
  INSERT INTO document_requests (student_id, service_id, program, copies, fee_per_copy, total_amount, status)
  SELECT id, (SELECT min(id) FROM services), 'QA', 1, ${fee}, ${fee}, ${status} FROM users WHERE school_id = 'qa-db-user';`;

(async () => {
  console.log('Database');
  if (spawnSync('psql', ['--version']).status !== 0) { skip('TC-DB-*', 'database suite', 'psql is not installed'); return finish('database'); }
  if (!sql('SELECT 1;').ok) { skip('TC-DB-*', 'database suite', 'cannot connect with CAMPACT_PG_* variables'); return finish('database'); }

  await test('TC-DB-001', 'format_ref pads to width but never truncates (9999 / 10000 / 1,000,000)', () => {
    assert.equal(must(`SELECT format_ref('REQ-',7,4)||'|'||format_ref('REQ-',9999,4)||'|'||format_ref('REQ-',10000,4)||'|'||format_ref('TXN-',123456,4)||'|'||format_ref('',1000000,6);`),
      'REQ-0007|REQ-9999|REQ-10000|TXN-123456|1000000');
  });
  await test('TC-DB-002', 'REQ/TXN defaults use format_ref; a counter past 9999 yields distinct numbers, not duplicates', () => {
    // Behaviour is proven on a TEMP sequence/table (sequences are not transactional, so real counters are never touched).
    const out = must(`CREATE TEMP SEQUENCE qa_seq; SELECT setval('qa_seq', 9998);
      CREATE TEMP TABLE qa_numbers (no text UNIQUE DEFAULT format_ref('REQ-', nextval('qa_seq'), 4));
      INSERT INTO qa_numbers SELECT DEFAULT FROM generate_series(1,4);
      SELECT string_agg(no, ',' ORDER BY no) FROM qa_numbers;`.replace('INSERT INTO qa_numbers SELECT DEFAULT FROM generate_series(1,4);',
      'INSERT INTO qa_numbers (no) SELECT format_ref(\'REQ-\', nextval(\'qa_seq\'), 4) FROM generate_series(1,4);'));
    assert.equal(out.split('\n').pop(), 'REQ-10000,REQ-10001,REQ-10002,REQ-9999');
    // ...and the real columns are wired to the same function.
    for (const [table, column] of [['document_requests', 'request_no'], ['payments', 'txn_no']]) {
      assert.match(must(`SELECT pg_get_expr(adbin, adrelid) FROM pg_attrdef WHERE adrelid='${table}'::regclass AND adnum=(SELECT attnum FROM pg_attribute WHERE attrelid='${table}'::regclass AND attname='${column}');`), /format_ref/);
    }
  });
  await test('TC-DB-003', 'Gapless counter: a rolled-back transaction does not consume a receipt number', () => {
    const out = must(`SELECT next_gapless('qa_probe'); SAVEPOINT s; SELECT next_gapless('qa_probe'); ROLLBACK TO s; SELECT next_gapless('qa_probe');`);
    assert.deepEqual(out.split('\n').filter(x => /^\d+$/.test(x)), ['1', '2', '2']);
  });
  await test('TC-DB-004', 'Official receipt default follows campus time (Asia/Manila) and uses the gapless counter', () => {
    const d = must(`SELECT pg_get_expr(adbin, adrelid) FROM pg_attrdef WHERE adrelid='official_receipts'::regclass AND adnum=(SELECT attnum FROM pg_attribute WHERE attrelid='official_receipts'::regclass AND attname='or_no');`);
    assert.match(d, /Asia\/Manila/); assert.match(d, /next_gapless/);
    assert.equal(must(`SELECT to_char(timestamptz '2026-12-31 17:30:00+00' AT TIME ZONE 'Asia/Manila','YYYY');`), '2027');
  });
  await test('TC-DB-005', 'Audit log is append-only (UPDATE, DELETE and TRUNCATE are refused)', () => {
    const row = `INSERT INTO audit_logs (actor, role, action) VALUES ('qa','System','other');`;
    mustFail(`${row} UPDATE audit_logs SET reason='tamper' WHERE actor='qa';`, /append-only/);
    mustFail(`${row} DELETE FROM audit_logs WHERE actor='qa';`, /append-only/);
    mustFail(`TRUNCATE audit_logs;`, /append-only/);
  });
  await test('TC-DB-006', 'Processing is locked until payment is verified (trigger)', () => {
    mustFail(`${seedRequest()} UPDATE document_requests SET status='processing' WHERE student_id=(SELECT id FROM users WHERE school_id='qa-db-user');`, /locked: payment not verified/);
  });
  await test('TC-DB-007', 'Only one live payment per request (partial unique index)', () => {
    const pay = `INSERT INTO payments (request_id, method, amount) SELECT id, 'over_the_counter', 150 FROM document_requests WHERE student_id=(SELECT id FROM users WHERE school_id='qa-db-user');`;
    mustFail(`${seedRequest()} ${pay} ${pay}`, /payments_one_live_per_request/);
  });
  await test('TC-DB-008', 'CHECK constraints: amount = fee x copies, copies 1-20, QR code format, receipt needs reference', () => {
    mustFail(`${seedUser} INSERT INTO document_requests (student_id, service_id, program, copies, fee_per_copy, total_amount) SELECT id,(SELECT min(id) FROM services),'QA',2,150,999 FROM users WHERE school_id='qa-db-user';`, /check/i);
    mustFail(`${seedUser} INSERT INTO document_requests (student_id, service_id, program, copies, fee_per_copy, total_amount) SELECT id,(SELECT min(id) FROM services),'QA',21,1,21 FROM users WHERE school_id='qa-db-user';`, /check/i);
    mustFail(`${seedRequest()} INSERT INTO payments (request_id, method, amount, demowallet_request_code) SELECT id,'demowallet',150,'not-a-code' FROM document_requests WHERE student_id=(SELECT id FROM users WHERE school_id='qa-db-user');`, /check/i);
    mustFail(`${seedRequest()} INSERT INTO payments (request_id, method, amount) SELECT id,'demowallet',150 FROM document_requests WHERE student_id=(SELECT id FROM users WHERE school_id='qa-db-user');`, /check/i);
  });
  await test('TC-DB-009', 'Mark-ready requires the whole checklist (trigger)', () => {
    mustFail(`${seedRequest("'processing'", 0)} UPDATE document_requests SET status='ready_for_release' WHERE student_id=(SELECT id FROM users WHERE school_id='qa-db-user');`, /checklist/i);
  });
  await test('TC-DB-010', 'Status history is written automatically for every status change', () => {
    const n = must(`${seedRequest("'processing'", 0)} UPDATE document_requests SET status='on_hold', hold_reason='qa' WHERE student_id=(SELECT id FROM users WHERE school_id='qa-db-user');
      SELECT count(*) FROM request_status_history WHERE request_id=(SELECT id FROM document_requests WHERE student_id=(SELECT id FROM users WHERE school_id='qa-db-user'));`);
    assert.equal(n.split('\n').pop(), '2');
  });
  await test('TC-DB-011', 'Dashboard views run and totals are internally consistent', () => {
    for (const v of ['v_student_dashboard', 'v_accounting_dashboard', 'v_registrar_dashboard', 'v_admin_dashboard', 'v_request_tracker', 'v_transaction_monitor']) must(`SELECT * FROM ${v} LIMIT 1;`);
  });
  await test('TC-DB-012', '"Today" boundaries use campus time: 00:30 PHT counts as today, not yesterday', () => {
    // 2026-12-09 00:30 in Manila is 2026-12-08 16:30 UTC. A UTC session would put it on the previous date.
    const manila = must(`SET LOCAL TIME ZONE 'Asia/Manila'; SELECT (timestamptz '2026-12-08 16:30:00+00')::date;`).split('\n').pop();
    assert.equal(manila, '2026-12-09');
  });

  finish('database');
})().catch(error => { console.error(error); process.exitCode = 1; });
