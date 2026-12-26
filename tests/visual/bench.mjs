import { chromium } from 'playwright';
import { CHROME, GAME, stubRadio } from '../harness.mjs';
const tag=process.argv[2]||'scene';
(await import('node:fs')).mkdirSync('review',{recursive:true});
const b=await chromium.launch({executablePath:CHROME,args:['--enable-unsafe-swiftshader','--enable-precise-memory-info']});
try{
const p=await b.newPage({viewport:{width:800,height:450}});
let errors=[];
p.on('pageerror',e=>{if(!errors.length)console.error(String(e));errors.push(String(e))});
p.on('console',m=>{if(/error|warning/.test(m.type())&&!/map load failed|geocode failed|ERR_FAILED|ERR_ABORTED|ReadPixels|GPU stall/.test(m.text()))errors.push(m.text().slice(0,350))});
await p.route(/^https?:/,r=>r.abort());await stubRadio(p);
await p.goto(GAME);await p.click('#go');await p.waitForFunction(()=>window.__s?.()==='play');
const result=await p.evaluate(async tag=>{
if(!__setMode3d(true)||SOFT3D)throw Error('No hardware API');
const gl=GL.gl;let calls=0;
for(let k of ['drawArrays','drawElements','drawArraysInstanced']){let f=gl[k].bind(gl);gl[k]=(...a)=>{calls++;return f(...a)}}
state='pause'; const c=P.car;
let best=0; for(let r of __roadList())if(r.drive&&r.w>=8)for(let i=1;i<r.pts.length;i++){const a=r.pts[i-1],d=r.pts[i],l=Math.hypot(d.x-a.x,d.y-a.y);if(Math.hypot(a.x,a.y)<500&&l>best){best=l;c.x=a.x*.68+d.x*.32;c.y=a.y*.68+d.y*.32;c.z=terrainH(c.x,c.y);c.h=Math.atan2(d.y-a.y,d.x-a.x)}} c.color='#bd3726';c.l=4.6;c.w=2;traffic=[];peds=[];
cam.x=c.x;cam.y=c.y;cam.shake=0;
if(typeof CityFX!=='undefined')CityFX.weather='rain';
let frames=[];
for(const theme of ['day','dusk']){
applyTheme(theme);
for(let i=0;i<20;i++){
await new Promise(requestAnimationFrame);G3.cam.h=c.h;G3.cam.y=3.7;G3.cam.d=10;calls=0;render3D();
if(i===10)var t=performance.now();
}
const ms=(performance.now()-t)/9;
frames.push({theme,x:c.x,y:c.y,h:c.h,fps:+(1000/ms).toFixed(2),ms:+ms.toFixed(2),calls,instances:typeof CityFX==="undefined"?0:CityFX.count/12,heapMB:Math.round(performance.memory.usedJSHeapSize/1048576),error:gl.getError(),image:gl.canvas.toDataURL()});
}return frames;
},tag);
const fs=await import('node:fs');
for(const f of result){fs.writeFileSync('review/'+tag+'-'+f.theme+'.png',Buffer.from(f.image.split(',')[1],'base64'));delete f.image}
console.log(JSON.stringify({result,errors}));if(errors.length||result.some(f=>f.error))process.exitCode=1;
}finally{await b.close()}
