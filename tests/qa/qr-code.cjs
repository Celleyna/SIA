'use strict';
// QA suite: the DemoWallet QR generator (public/qr.js) must produce codes that a real, independent QR reader decodes.
// Needs the optional dev dependencies: npm i -D playwright jsqr pngjs
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { assert, test, skip, finish } = require('./lib.cjs');

(async () => {
  console.log('QR code generation');
  let chromium, jsQR, PNG;
  try { ({ chromium } = require('playwright')); jsQR = require('jsqr'); ({ PNG } = require('pngjs')); }
  catch { skip('TC-QR-*', 'QR decode checks', 'install optional dev dependencies: npm i -D playwright jsqr pngjs'); return finish('qr-code'); }

  const source = fs.readFileSync(path.join(__dirname, '..', '..', 'api', 'mock-payment', 'public', 'qr.js'), 'utf8');
  const browser = await chromium.launch(); const page = await browser.newPage({ viewport: { width: 420, height: 420 } });
  await page.setContent('<body style="margin:0;background:#fff"></body>'); await page.addScriptTag({ content: source });
  const decode = async value => {
    await page.evaluate(v => { document.body.innerHTML = qrSvg(v); const s = document.querySelector('svg'); s.setAttribute('width', 330); s.setAttribute('height', 330); }, value);
    const png = PNG.sync.read(await page.screenshot({ clip: { x: 0, y: 0, width: 330, height: 330 } }));
    return (jsQR(new Uint8ClampedArray(png.data), png.width, png.height) || {}).data;
  };
  try {
    await test('TC-QR-001', '300 random payment codes (qr_ + 24 hex) all decode back to the exact code', async () => {
      let bad = 0; for (let i = 0; i < 300; i++) { const code = 'qr_' + randomBytes(12).toString('hex'); if (await decode(code) !== code) bad++; }
      assert.equal(bad, 0, `${bad} of 300 codes failed to decode`);
    });
    await test('TC-QR-002', 'Edge payloads decode: all-zero, all-f, shortest and longest allowed', async () => {
      for (const v of ['qr_' + '0'.repeat(24), 'qr_' + 'f'.repeat(24), 'a', 'x'.repeat(32)]) assert.equal(await decode(v), v, v);
    });
    await test('TC-QR-003', 'A payload over 32 bytes is refused instead of drawing a corrupt code', async () => {
      const failed = await page.evaluate(() => { try { qrSvg('y'.repeat(33)); return false; } catch { return true; } });
      assert.ok(failed);
    });
  } finally { await browser.close(); }
  finish('qr-code');
})().catch(error => { console.error(error); process.exitCode = 1; });
