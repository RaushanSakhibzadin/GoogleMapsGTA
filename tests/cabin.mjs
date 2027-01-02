import {chromium,devices} from 'playwright';
import {CHROME,GAME,stubRadio} from './harness.mjs';
import assert from 'node:assert/strict';
const browser=await chromium.launch({executablePath:CHROME,args:['--enable-unsafe-swiftshader']});
try {
  const p=await browser.newPage({...devices['iPhone 13'],viewport:{width:390,height:720},deviceScaleFactor:1});
  const errors=[];
  p.on('pageerror',e=>errors.push(String(e)));
  await p.route(/^https?:/,r=>r.abort());
  await stubRadio(p);
  await p.goto(GAME);
  await p.evaluate(()=>setLang('ru'));
  await p.tap('#go');
  await p.waitForFunction(()=>window.__s?.()==='play');
  await p.tap('#mixBtn');
  const select=p.locator('#city-camera');
  assert.ok(await select.isVisible());
  assert.equal(await select.locator('[value=cockpit]').textContent(),'Из салона');
  await select.selectOption('cockpit');
  await p.tap('#mixBtn');
  assert.deepEqual(await p.evaluate(()=>[MODE3D,CityFX.camera,CTRL]),[true,'cockpit','pads']);
  await p.keyboard.press('c');
  assert.equal(await select.inputValue(),'chase');
  await p.keyboard.press('c');
  assert.equal(await select.inputValue(),'cockpit');
  await p.reload();
  assert.equal(await select.inputValue(),'cockpit');
  assert.deepEqual(errors,[]);
}finally{await browser.close()}
