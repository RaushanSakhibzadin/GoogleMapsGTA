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
  const result = await p.evaluate(() => {
    state='pause';
    MODE3D=true;
    SOFT3D=false;
    const r={drive:true,w:8,pts:[{x:-35,y:0},{x:0,y:0},{x:35,y:0}]};
    const s={drive:true,w:8,pts:[{x:0,y:0},{x:0,y:35}]};
    W.buckets.clear();
    roadsIn=()=>[r,s];
    traffic.length=cops.length=peds.length=0;
    P.car.x=P.car.y=40;
    const F=CityFX;
    F.roads=null;
    cityJunctions();
    const node=F.junctions[0];
    node.phase=SIMT=0;
    function pieces(signals,crossings){
      F.signals=signals;
      F.crossings=crossings;
      F.count=0;
      citySignals();
      return F.count/12;
    }
    const counts=[pieces(false,false),pieces(true,false),pieces(false,true),pieces(true,true)];
    const walker=makePed(-7,5.5,r,1,1,1);
    peds.push(walker);
    function waiting(){
      walkPed(walker,1/60);
      return !walker.crossing && walker.y===5.5 && walker.x===-7;
    }
    const green=waiting();
    SIMT=23;
    const tooLate=waiting();
    SIMT=11;
    const car={road_:r,idx:1,dir:1,x:-16,y:-2,h:0,vx:10,vy:0,l:4,w:2};
    traffic.push(car);
    const blocked=waiting();
    traffic.pop();
    walkPed(walker,1/60);
    SIMT=0;
    car.x=-14;
    const yields=citySignalStop(car);
    F.crossings=false;
    for(let i=0;i<400&&walker.crossing;i++)walkPed(walker,1/60);
    return {counts,green,tooLate,blocked,yields,clear:!citySignalStop(car),
      end:[walker.x,walker.y,walker.side]};
  });
  assert.deepEqual(result,{counts:[0,9,27,36],green:true,tooLate:true,blocked:true,
    yields:true,clear:true,end:[-7,-5.5,-1]});
  assert.deepEqual(errors,[]);
  console.log('T junction, independent markings, curb waits, yielding and safe exit passed.');
} finally {
  await browser.close();
}
