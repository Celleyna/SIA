'use strict';
// QA suite: browser end-to-end (Chromium). Needs: npm i -D playwright   (then: npx playwright install chromium)
const { assert, env, test, skip, finish, wallet, newWallet, provision, paidService, campactClient, randomUUID } = require('./lib.cjs');

(async () => {
  console.log('UI end-to-end');
  let chromium;
  try { ({ chromium } = require('playwright')); } catch { skip('TC-UI-*', 'browser checks', 'install optional dev dependency: npm i -D playwright'); return finish('ui-e2e'); }
  const { admin, users } = await provision();
  const service = await paidService(users.student.client);
  const browser = await chromium.launch();

  async function signIn(page, role, who) {
    await page.goto(env.campact);
    await page.getByRole('button', { name: role, exact: true }).click();
    await page.locator('input[name=school_id]').fill(who.school_id);
    await page.locator('input[name=password]').fill(who.password);
    await page.getByRole('button', { name: 'Log in', exact: true }).click();
    await page.locator('.content').waitFor({ timeout: 10000 });
  }
  const fresh = async (options = {}) => { const context = await browser.newContext(options); return { context, page: await context.newPage() }; };

  try {
    await test('TC-UI-001', 'Student pays in DemoWallet and the screen confirms by itself (no "Check payment" click needed)', async () => {
      const { context, page } = await fresh();
      try {
        const request = await users.student.client.expect('requests', { service_id: service.id, copies: 1 });
        await signIn(page, 'Student', users.student);
        await page.getByRole('button', { name: `Pay now ${request.request_no}` }).click();
        await page.getByRole('button', { name: 'Pay now', exact: true }).click();
        const code = await page.locator('#student-payment-code').inputValue();
        assert.match(code, /^qr_[a-f0-9]{24}$/);
        const payer = await newWallet('ui payer', service.fee_per_copy);
        assert.equal((await wallet('payments', { token: payer.token, body: { code } })).status, 200);
        const started = Date.now();
        await page.locator('#live-message', { hasText: 'Payment received' }).waitFor({ timeout: 20000 });
        return { auto_confirm_seconds: Math.round((Date.now() - started) / 100) / 10 };
      } finally { await context.close(); }
    });

    await test('TC-UI-002', 'A transient 503 on a read is retried automatically and the page still loads', async () => {
      const { context, page } = await fresh();
      try {
        await signIn(page, 'Student', users.student);
        let calls = 0;
        await page.route('**/api/campact/requests', route => (++calls === 1 ? route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"busy"}' }) : route.continue()));
        await page.reload();
        await page.locator('.content').waitFor({ timeout: 10000 });
        await page.waitForFunction(() => document.querySelector('.content')?.textContent.length > 40, null, { timeout: 10000 });
        assert.ok(calls >= 2, `requests endpoint called ${calls} time(s)`);
        assert.ok(!(await page.locator('#live-message').innerText()).includes('busy'));
      } finally { await context.close(); }
    });

    await test('TC-UI-003', 'Network failure on a save shows a clear message instead of hanging', async () => {
      const { context, page } = await fresh();
      try {
        await signIn(page, 'Student', users.student);
        await page.getByRole('button', { name: 'Open menu' }).click();
        await page.getByRole('button', { name: 'New request', exact: true }).click();
        await page.locator('select[name=service_id]').selectOption({ index: 1 });
        await page.locator('select[name=ticket_category_id]').selectOption({ index: 1 });
        await page.route('**/api/campact/requests', route => route.abort('connectionrefused'));
        await page.getByRole('button', { name: 'Submit request' }).click();
        await page.locator('.live-message', { hasText: 'Could not reach CAMPACT' }).first().waitFor({ timeout: 10000 });
        assert.equal(await page.getByRole('button', { name: 'Submit request' }).isDisabled(), false, 'button must be usable again');
      } finally { await context.close(); }
    });

    await test('TC-UI-004', 'Stored XSS: HTML in an announcement is shown as text and never executes', async () => {
      const marker = randomUUID().slice(0, 6);
      await admin.expect('announcements', { title: `<img src=x onerror="window.__xss='${marker}'">`, body: `<script>window.__xss='${marker}'</script><b>bold</b>`, audience: 'student' });
      const { context, page } = await fresh();
      try {
        await signIn(page, 'Student', users.student);
        await page.locator('.announcement', { hasText: 'bold' }).first().waitFor({ timeout: 10000 });
        assert.equal(await page.evaluate(() => window.__xss), undefined, 'injected script ran');
        assert.ok((await page.locator('.announcement').first().innerText()).includes('<'));
      } finally { await context.close(); }
    });

    await test('TC-UI-005', 'Phone width (375 px): sign-in and dashboard have no horizontal scroll', async () => {
      const { context, page } = await fresh({ viewport: { width: 375, height: 740 }, isMobile: true });
      try {
        await page.goto(env.campact); await page.getByRole('button', { name: 'Student', exact: true }).waitFor();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'role picker overflows');
        await signIn(page, 'Student', users.student);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'dashboard overflows');
      } finally { await context.close(); }
    });

    await test('TC-UI-006', 'Signing out ends the session: back/refresh cannot reopen the dashboard', async () => {
      const { context, page } = await fresh();
      try {
        await signIn(page, 'Student', users.student);
        await page.getByRole('button', { name: 'Open menu' }).click();
        await page.getByRole('button', { name: 'Sign out' }).click();
        await page.getByRole('button', { name: 'Student', exact: true }).waitFor({ timeout: 10000 });
        await page.reload();
        await page.getByRole('button', { name: 'Student', exact: true }).waitFor({ timeout: 10000 });
        assert.equal((await context.request.get(`${env.campact}/api/campact/me`)).status(), 401);
      } finally { await context.close(); }
    });
  } finally { await browser.close(); }
  finish('ui-e2e');
})().catch(error => { console.error(error); process.exitCode = 1; });
