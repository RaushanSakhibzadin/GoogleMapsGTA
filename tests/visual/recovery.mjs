import {chromium} from 'playwright';
import {CHROME,GAME,stubRadio} from '../harness.mjs';
import assert from 'node:assert/strict';
const b=await chromium.launch({executablePath:CHROME});
try {
  const p=await b.newPage();
  await p.route(/^https?:/,r=>r.abort());await stubRadio(p);
  await p.goto(GAME);
  const result=await p.evaluate(async()=>{
    let reject;fetchStreets=()=>new Promise((_,r)=>reject=r);
    state='play';setOrigin(44,20);RETRY.city={lat:35,lon:139};
    const q=retryCity(),during=[GEO.lat0,GEO.lon0];
    loadGen++;setOrigin(48,2);reject(Error('timeout'));
    await q.catch(()=>{});
    const after=[GEO.lat0,GEO.lon0];
    requestAnimationFrame=()=>0;update=render=()=>{};
    lastT=acc=SIMT=0;
    for(let i=1;i<=80;i++)loop(i*125);
    const slow=SIMT;
    for(let i=1;i<=60;i++)loop(10000+i*1000/60);
    return {during,after,slow,recovery:SIMT-slow};
  });
  console.log(result);
  assert.deepEqual(result.during,[44,20]);assert.deepEqual(result.after,[48,2]);
  assert.ok(Math.abs(result.slow-10)<.02,"At 8 FPS, ten seconds of driving must simulate ten seconds");
  assert.ok(result.recovery>=.98&&result.recovery<1.04);
}finally{await b.close()}
