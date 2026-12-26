import {chromium} from 'playwright';
import {CHROME,GAME,stubRadio} from '../harness.mjs';
import assert from 'node:assert/strict';
const b=await chromium.launch({executablePath:CHROME,args:['--enable-unsafe-swiftshader']});
try{
  const page=await b.newPage({viewport:{width:640,height:360}}), errors=[];
  page.on('pageerror',e=>errors.push(String(e)));
  page.on('console',m=>{if(/GL_INVALID|shader:|link:/.test(m.text()))errors.push(m.text())});
  await page.route(/^https?:/,r=>r.abort());await stubRadio(page);
  await page.goto(GAME);await page.click('#go');
  await page.waitForFunction(()=>window.__s?.()==='play');
  const res=await page.evaluate(async()=>{
    if(!__setMode3d(true)||SOFT3D)throw Error('WebGL2 required');
    const F=CityFX,gl=GL.gl,results=[];
    state='pause';
    P.car.vx=18*Math.cos(P.car.h);P.car.vy=18*Math.sin(P.car.h);
    for(const [quality,weather,camera] of [
      ['Low','sunny','chase'],['Medium','fog','hood'],['High','rain','cockpit'],['Ultra','rain','chase'],
      ['High','after rain','chase'],['Low','cloudy','chase'],['High','auto','chase']]){
      for(const [k,v] of Object.entries({quality,weather,camera})){
        const el=document.getElementById('city-'+k);el.value=v;el.dispatchEvent(new Event('change'));
      }
      for(let i=0;i<3;i++){await new Promise(requestAnimationFrame);render3D()}
      if(weather==='after rain'&&(F.downpour||F.wet<.95||!F.probe||!F.mirror?.ok))
        throw Error('Missing sunset probe or wet surface');
      if(['High','Ultra'].includes(quality)&&F.wet>.5&&!F.emitters)throw Error('No wheel spray');
      if(F.wet===0&&F.emitters)throw Error('Dry road spray');
      const px=new Uint8Array(4);gl.readPixels(gl.canvas.width>>1,gl.canvas.height>>1,1,1,gl.RGBA,gl.UNSIGNED_BYTE,px);
      results.push([F.quality,F.weather,F.camera,gl.canvas.width,gl.getError(),px[3],F.count/12]);
    }
    const n={h:0,other:Math.PI/2,phase:0};
    for(let i=0;i<24;i++){n.phase=i;if(!cityRed(n,0)&&!cityRed(n,Math.PI/2))throw Error('signal conflict')}
    return results;
  });
  console.log(res,errors);assert.equal(res.length,7);assert.ok(res.every(r=>r[4]===0&&r[5]===255));assert.deepEqual(errors,[]);
}finally{await b.close()}
