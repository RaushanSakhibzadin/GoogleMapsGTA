import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { CHROME,GAME,stubRadio } from './harness.mjs';
const browser=await chromium.launch({executablePath:CHROME});
try{
  const p=await browser.newPage();
  await p.route(/^https?:/,r=>r.abort());await stubRadio(p);
  await p.goto(GAME);await p.click('#go');
  await p.waitForFunction(()=>window.__s?.()==='play');
  const results=await p.evaluate(()=>{
    state='pause';
    const rows=[];
    for(const sim of [true,false])for(const camera of ['chase','cockpit']){
      CityFX.simDrive=sim;CityFX.camera=camera;
      const run=(driveable,kind)=>{
        W.grid=null;fitGrid(-600,-600,600,600);
        markRoads([{drive:driveable,w:8,pts:[{x:-400,y:0},{x:400,y:0}]}]);
        const car={...P.car,kind,x:0,y:0,h:0,vx:20,vy:0,steer:0,gasT:1,brakeT:0};
        for(let i=0;i<120;i++)drive(car,true,false,0,false,1/60);
        return {v:car.vx,road:onRoad(0,0)};
      };
      rows.push([run(true,'player'),run(false,'player'),run(false,'traffic')]);
    }
    return rows;
  });
  for(const [street,walk,traffic] of results){
    assert.equal(walk.road,false);
    assert.ok(walk.v>20,'Full throttle should accelerate on pavement');
    assert.equal(street.v,walk.v);
    assert.ok(traffic.v<walk.v);
  }
}finally{await browser.close()}
