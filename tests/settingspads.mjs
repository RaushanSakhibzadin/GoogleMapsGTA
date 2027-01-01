// An open settings panel overlaps the pedals while the simulation is still running.
import { chromium, devices } from 'playwright';
import assert from 'node:assert/strict';
import { CHROME, GAME, stubRadio } from './harness.mjs';

const browser = await chromium.launch({ executablePath: CHROME });
try {
  const p = await browser.newPage({ ...devices['iPhone 13'], viewport: { width: 375, height: 640 } });
  const errors = [];
  p.on('pageerror', e => errors.push(String(e)));
  await p.route(/^https?:/, r => r.abort());
  await stubRadio(p);
  await p.goto(GAME);
  await p.tap('#go');
  await p.waitForFunction(() => window.__s?.() === 'play');
  assert.equal(await p.evaluate(() => window.__ctrl()), 'pads');
  for (const id of ['tL','tR','tA','tB']) assert.ok(await p.locator('#'+id).isVisible());
  await p.tap('#mixBtn');
  await p.tap('#citySettings summary');
  const box = p.locator('#city-crossings');
  const point = await box.evaluate(el => {
    const menu = document.getElementById('mix');
    const gas = document.getElementById('tA').getBoundingClientRect();
    const center = () => {
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    };
    menu.scrollTop += center().y - (gas.y + gas.height / 2);
    const { x, y } = center();
    if (padAt(x, y)?.prop !== 'a' || document.elementFromPoint(x,y) !== el)
      throw Error('The checkbox must cover the accelerator');
    window.padEvents = [];
    document.addEventListener('touchstart', () => window.padEvents.push(touch.a));
    return { x, y };
  });
  const before = await box.isChecked();
  for (const expected of [!before, before]) {
    await p.touchscreen.tap(point.x, point.y);
    await p.waitForTimeout(160);
    assert.equal(await box.isChecked(), expected);
    assert.equal(await p.evaluate(() => CityFX.crossings), expected);
  }
  await p.tap('#mixBtn');
  await p.touchscreen.tap(point.x, point.y);
  assert.deepEqual(await p.evaluate(() => window.padEvents), [0, 0, 0, 1]);
  assert.equal(await p.evaluate(() => touch.a), 0);
  assert.deepEqual(errors, []);
  console.log('Settings receive both taps. The accelerator works after closing settings.');
} finally {
  await browser.close();
}
