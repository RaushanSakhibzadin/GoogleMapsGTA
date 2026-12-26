"use strict";
// The cell owns the sites. Only visible instances occupy the shared GPU stream.
const CityFX = {
  quality:'High',weather:'sunny',camera:'chase',props:true,materials:true,lights:true,
  reflections:true,ripples:true,shadows:true,bloom:true,haze:true,beams:true,
  rain:true,spray:true,grade:true,ao:true,blur:true,aa:true,cycle:false,
  suspension:true,wetGrip:true,signals:true,crossings:false,ambience:true,adaptive:false,scale:1,wet:0,night:0,
  clock:0, speedFov:true,simDrive:false,exposure:1, lamps:new Float32Array(32), stream:new Float32Array(12*16000)
};
function citySites(rs,bs,x0,z0,x1,z1){
  const groups=[];
  function site(x,z,h,y=terrainH(x,z)){
    const a=Math.cos(h),b=Math.sin(h),parts=[];
    groups.push({x,z,parts});
    return (u,v,w,l,t,d,col,e=0)=>parts.push(x+a*u-b*w,y+v,z+b*u+a*w,h,l,t,d,e,
      (col>>16)/255,((col>>8)&255)/255,(col&255)/255,0);
  }
  const iron=0x414955;
  for(const r of rs)if(r.drive)for(let i=1;i<r.pts.length;i++){
    const a=r.pts[i-1],b=r.pts[i],dx=b.x-a.x,dz=b.y-a.y,L=Math.hypot(dx,dz);
    if(L<9)continue;
    const h=Math.atan2(dz,dx);
    for(let s=5;s<L-2;s+=16){
      const k=hash2(a.x+s,a.y), side=k<.5?-1:1;
      const off=(r.w*.5+1.05)*side;
      const x=a.x+(dx*s-dz*off)/L,z=a.y+(dz*s+dx*off)/L;
      if(x<x0||x>=x1||z<z0||z>=z1||insideBuilding(x,z)||cityRoadHit(x,z))continue;
      const box=site(x,z,h),j=(s-5)%32===0?0:hash2(z+1,x);
      if(j<.42){
        box(0,3.4,0,.135,6.8,.135,iron);box(0,.45,0,.27,.9,.27,iron);
        box(0,6.75,-side*.86,.12,.12,1.8,iron);
        box(0,6.65,-side*1.65,.45,.16,.88,0xffdfae,1);
      }else if(j<.53){
        box(0,1.25,0,.08,2.5,.08,iron);box(0,2.3,0,.1,.72,.64,0x265c9e);
        box(0,2.32,0,.12,.12,.48,0xe4eff1);
      }else if(j<.64){
        box(0,.52,0,1.9,.12,.55,0xa26b43);box(0,.82,.25*side,1.9,.43,.09,0x865132);
        for(const u of [-.7,.7])box(u,.23,0,.12,.5,.44,iron);
      }else if(j<.73){
        box(0,4,0,.2,8,.2,0x635142);box(0,7.6,0,.2,.14,2,iron);
      }else if(j<.84){
        for(let u=-2;u<=2;u++)box(u,.5,0,.08,1,.08,iron);
        for(let v of [.35,.92])box(0,v,0,4,.08,.08,iron);
      }else if(r.w>=7){
        box(0,.59,0,4.1,.8,1.68,[0x767e82,0x953b31,0x37435a,0xd4c9b2][k*4|0]);
        box(-.16,1.17,0,2.3,.52,1.5,0x293646);
        for(const u of [-1.35,1.35])box(u,.33,0,.64,.64,1.73,0x19191c);
      }else box(0,.48,0,.55,.96,.55,0x37504c);
    }
  }
  for(const b of bs||[]){
    if(b.mono||b.h<6||!b.pts.length)continue;
    const k=hash2(b.cx,b.cy),top=terrainH(b.cx,b.cy)+b.h;
    if(k<.6&&insideBuilding(b.cx,b.cy))site(b.cx,b.cy,k*3,top)(0,.62,0,2,1.24,1.6,0x8a8983);
    const fp=b.pts,wind=windingOf(fp);
    for(let i=0;i<fp.length;i++){
      let a=fp[i],d=fp[(i+1)%fp.length];if(wind>0)[a,d]=[d,a];
      const h=Math.atan2(d.y-a.y,d.x-a.x),L=Math.hypot(d.x-a.x,d.y-a.y);
      if(L<8)continue;
      const x=(a.x+d.x)/2,z=(a.y+d.y)/2;
      if(cityRoadHit(x-Math.sin(h)*1.1,z+Math.cos(h)*1.1))continue;
      const box=site(x,z,h,top-b.h);
      if(k<.38)box(0,3,.15,Math.min(6,L*.65),.28,.28,k<.19?0x50daf3:0xff6b43,2);
      if(k>.45)for(let v=3.3;v<Math.min(23,b.h-2);v+=3.3){
        box(0,v,.49,3.5,.16,1,0xb5afa5);box(0,v+.85,.94,3.5,.08,.08,iron);
        for(let u of [-1.68,0,1.68])box(u,v+.44,.94,.07,.88,.07,iron);
      }
    }
  }
  return groups;
}
function cityInit(gl){
  const F=CityFX;
  F.prog=GL.program(`#version 300 es
  layout(location=0) in vec4 center;
  layout(location=1) in vec4 sizeE;
  layout(location=2) in vec4 color;
  uniform mat4 vp;uniform float night;out vec3 rgb;out float dist;
  void main(){
    int face=gl_VertexID/6,i=gl_VertexID%6;
    vec2 uv=vec2(i==1||i==2||i==4?1.:-1.,i==2||i==4||i==5?1.:-1.);
    vec3 p=vec3(uv,face%2==0?1.:-1.);
    if(face>=4)p=p.zxy;else if(face>=2)p=p.xzy;
    float a=cos(center.w),b=sin(center.w);p*=.5*sizeE.xyz;
    p.xz=mat2(a,b,-b,a)*p.xz;
    gl_Position=vp*vec4(center.xyz+p,1.);dist=gl_Position.w;
    rgb=color.rgb*(sizeE.w>0.?1.+night*1.4:mix(face==2?1.:face>=4?.73:.54,.24,night));
  }`,`#version 300 es
  precision highp float;in vec3 rgb;in float dist;uniform vec3 fog;out vec4 frag;
  void main(){frag=vec4(mix(rgb,fog,smoothstep(50.,230.,dist)),1.);}`);
  F.vao=gl.createVertexArray();gl.bindVertexArray(F.vao);
  F.buf=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,F.buf);
  gl.bufferData(gl.ARRAY_BUFFER,F.stream.byteLength,gl.DYNAMIC_DRAW);
  for(let i=0;i<3;i++){gl.enableVertexAttribArray(i);gl.vertexAttribPointer(i,4,gl.FLOAT,false,48,i*16);gl.vertexAttribDivisor(i,1)}
  gl.bindVertexArray(null);
  cityWear(gl);
  // Packed tangent normal XY, albedo and roughness.
  let seed=421,rand01=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
  const data=new Uint8Array(256*256*4);
  for(let i=0;i<data.length;i+=4){
    data[i]=90+rand01()*76;data[i+1]=90+rand01()*76;data[i+2]=140+rand01()*115;data[i+3]=120+rand01()*115;
  }
  F.tex=gl.createTexture();gl.activeTexture(gl.TEXTURE4);gl.bindTexture(gl.TEXTURE_2D,F.tex);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,256,256,0,gl.RGBA,gl.UNSIGNED_BYTE,data);gl.generateMipmap(gl.TEXTURE_2D);
}
function cityPrepare(gl,draw){
  const F=CityFX;if(!F.prog)cityInit(gl);
  F.count=0;
  F.lamps.fill(0);let lamp=0;cityJunctions();
  citySignals();
  const r={Low:65,Medium:110,High:165,Ultra:215}[F.quality];

  if(F.props)for(const cell of draw)for(const g of cell.sites){
    const d=dist2(g.x,g.z,P.car.x,P.car.y);
    if(!boxInFrustum(G3.planes,g.x-4,g.parts[1]-3,g.z-4,g.x+4,g.parts[1]+24,g.z+4))continue;
    if(d>r*r||d>90*90&&g.parts.length>72||F.count+g.parts.length>F.stream.length)continue;
    if(d<55*55&&g.parts[43]===1&&lamp<32){
      F.lamps[lamp++]=g.parts[36];F.lamps[lamp++]=g.parts[38];F.lamps[lamp++]=1;lamp++;
    }
    F.stream.set(g.parts,F.count);F.count+=g.parts.length;
  }
  F.staticCount=F.count;
  // Only the mirrored pass needs these lamp proxies. The main pass has the car mesh.
  if(F.lights&&F.wet>.01&&F.reflections)for(const car of traffic){
    if(car.dead||dist2(car.x,car.y,P.car.x,P.car.y)>6400||F.count+48>F.stream.length)continue;
    const a=Math.cos(car.h),b=Math.sin(car.h);
    for(const side of [-.62,.62])for(const front of [-1,1]){
      const d=front*car.l*.5;
      F.stream.set([car.x+a*d-b*side,(car.z||0)+.74,car.y+b*d+a*side,car.h,.12,.22,.38,1,1,front>0?.93:.04,front>0?.74:.03,0],F.count);
      F.count+=12;
    }
  }
  if(!F.count)return;gl.bindBuffer(gl.ARRAY_BUFFER,F.buf);gl.bufferSubData(gl.ARRAY_BUFFER,0,F.stream,0,F.count);
}
function cityDraw(gl,vp,th){
  const F=CityFX,n=vp===G3.VP?F.staticCount:F.count;if(!n)return;
  const p=F.prog;gl.useProgram(p.p);gl.uniformMatrix4fv(p.u.vp,false,vp);
  gl.uniform1f(p.u.night,F.lights?F.night:0);gl.uniform3fv(p.u.fog,th.sky);
  gl.disable(gl.CULL_FACE);gl.bindVertexArray(F.vao);gl.drawArraysInstanced(gl.TRIANGLES,0,36,n/12);gl.enable(gl.CULL_FACE);
}

// Fixed-size reflection target, one local horizontal plane. Slopes fade to the sky probe.
function cityTarget(gl,key,w,h,hdr){
  const F=CityFX,old=F[key];
  if(old&&old.w===w&&old.h===h)return old;
  if(old){gl.deleteFramebuffer(old.fb);gl.deleteTexture(old.tex);gl.deleteRenderbuffer(old.depth)}
  const t={w,h,fb:gl.createFramebuffer(),tex:gl.createTexture(),depth:gl.createRenderbuffer()};
  gl.bindFramebuffer(gl.FRAMEBUFFER,t.fb);gl.activeTexture(gl.TEXTURE6);
  gl.bindTexture(gl.TEXTURE_2D,t.tex);
  for(const p of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,p,gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  gl.texStorage2D(gl.TEXTURE_2D,1,hdr?gl.RGBA16F:gl.RGBA8,w,h);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,t.tex,0);
  gl.bindRenderbuffer(gl.RENDERBUFFER,t.depth);
  gl.renderbufferStorage(gl.RENDERBUFFER,gl.DEPTH_COMPONENT16,w,h);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,t.depth);
  t.ok=gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);F[key]=t;return t;
}
function cityMirror(gl,draw,th,useLit){
  const F=CityFX;
  if(!F.reflections||F.wet<.02||F.quality==='Low')return null;
  const ratio=F.quality==='Ultra'?.65:F.quality==='High'?.45:.27;
  const m=cityTarget(gl,'mirror',Math.max(1,gl.drawingBufferWidth*ratio|0),Math.max(1,gl.drawingBufferHeight*ratio|0),false);
  if(!m.ok)return null;
  const vp=new Float32Array(G3.VP),floor=terrainH(P.car.x,P.car.y)+.18;
  for(let i=0;i<4;i++){vp[12+i]+=2*floor*vp[4+i];vp[4+i]*=-1}
  gl.bindFramebuffer(gl.FRAMEBUFFER,m.fb);gl.viewport(0,0,m.w,m.h);
  gl.clearColor(...th.sky,1);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
  gl.cullFace(gl.FRONT);useLit(G3.lit);gl.uniformMatrix4fv(G3.lit.u.uVP,false,vp);
  for(const cell of draw)if(cell.lit&&P.car.x>cell.x0-110&&P.car.x<cell.x1+110&&P.car.y>cell.z0-110&&P.car.y<cell.z1+110){
    gl.bindVertexArray(cell.lit.vao);gl.drawArrays(gl.TRIANGLES,0,cell.lit.n);
  }
  cityDraw(gl,vp,th);gl.cullFace(gl.BACK);gl.bindFramebuffer(gl.FRAMEBUFFER,F.active?F.scene.fb:null);
  gl.viewport(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight);return m.tex;
}
function cityRoad(gl,u,mirror){
  const F=CityFX,c=P.car;
  gl.activeTexture(gl.TEXTURE5);gl.bindTexture(gl.TEXTURE_2D,mirror||F.tex);
  gl.uniform1i(u.mirrorMap,5);gl.uniform2f(u.screen,gl.drawingBufferWidth,gl.drawingBufferHeight);
  gl.uniform4f(u.rainData,F.wet,mirror?1:0,F.ripples?F.clock:0,F.lights?F.night:0);
  gl.uniform4f(u.vehicle,c.x,c.y,Math.cos(c.h),Math.sin(c.h));
  gl.uniform2f(u.roadFX,terrainH(c.x,c.y)+.18,+F.ao);
  gl.uniform4fv(u.lamps,F.lamps);
}

function citySky(dt){
  const F=CityFX, time=SIMT;
  F.clock=time;
  const phase=F.cycle?.5-.5*Math.cos(time*.006):0;
  F.night=themeName==='day'?phase:1-phase;
  const mode=F.weather==='auto'?['sunny','cloudy','rain','fog'][Math.floor(time/75)%4]:F.weather;
  const k=state==='pause'?1:decay(.38,dt);
  F.wet+=((mode==='rain'?1:0)-F.wet)*k;
  F.cloud=(F.cloud||0)+((mode==='sunny'?0:mode==='cloudy'?.65:1)-(F.cloud||0))*k;
  F.fog=(F.fog||0)+((mode==='fog'?1:.35*F.wet)-(F.fog||0))*k;
  F.exposure+=(1+.28*F.night-F.exposure)*decay(1.7,dt);
  const th={...SKY[themeName]};
  for(const key of ['sky','zen','amb','lc','ld','glow','win','glass']){
    th[key]=SKY.day[key].map((v,i)=>lerp(v,SKY.dusk[key][i],F.night));
  }
  for(const key of ['shadowK','winK','glassE'])th[key]=lerp(SKY.day[key],SKY.dusk[key],F.night);
  for(const key of ['sky','zen','amb','lc']){
    th[key]=th[key].map((v,i)=>{
      const nd=[.095,.145,.22][i];
      if(key==='lc')return v*(1-.42*F.cloud);
      if(key==='amb')return v+nd*F.night*.5;
      return lerp(v,nd*(key==='zen'?.38:1),F.night*.84)*(1-.22*F.cloud);
    });
  }
  return th;
}
function cityBegin(gl){
  const F=CityFX;
  F.active=false;
  if(!(F.aa||F.bloom||F.grade||F.blur||F.rain&&F.wet>.01))return;
  if(!F.post){
    F.hdr=!!gl.getExtension('EXT_color_buffer_float')&&!!gl.getExtension('EXT_float_blend');
    F.post=GL.program(`#version 300 es
    out vec2 uv;
    void main(){uv=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(uv*2.-1.,0.,1.);}`,
    `#version 300 es
    precision highp float;
    in vec2 uv;uniform sampler2D scene;uniform vec4 optics,climate;uniform vec2 px;uniform float exposure;
    out vec4 outC;
    float hash(vec2 p){return fract(sin(dot(p,vec2(71.17,13.51)))*4187.31);}
    vec3 bright(vec2 q){vec3 s=texture(scene,q).rgb;return s*smoothstep(.83,1.32,max(s.r,max(s.g,s.b)));}
    void main(){
      vec3 c=texture(scene,uv).rgb;
      if(optics.x>.5){
        vec3 a=texture(scene,uv+vec2(px.x,0.)).rgb,b=texture(scene,uv-vec2(px.x,0.)).rgb;
        vec3 d=texture(scene,uv+vec2(0.,px.y)).rgb,e=texture(scene,uv-vec2(0.,px.y)).rgb;
        c=mix(c,(a+b+d+e)*.25,.32*smoothstep(.16,.7,length(a-b)+length(d-e)));
      }
      if(optics.y>.5){
        vec3 glow=vec3(0.);
        for(int i=0;i<12;i++){
          float a=float(i)*2.4;
          glow+=bright(uv+vec2(cos(a),sin(a))*px*(2.+float(i)));
        }
        c+=glow*.023;
      }
      if(optics.z>.01){
        vec2 dv=(uv-.5)*optics.z*.014;
        c=mix(c,(texture(scene,uv+dv).rgb+texture(scene,uv-dv).rgb)*.5,.36*smoothstep(.15,.5,length(uv-.5)));
      }
      if(climate.x>.01){
        vec2 p=uv*vec2(130.,15.);p.x+=uv.y*4.;
        p.y+=climate.y*13.+hash(vec2(floor(p.x),1.))*32.;
        float streak=(1.-smoothstep(.0,.085,abs(fract(p.x)-.5)))*(1.-smoothstep(.0,.23,abs(fract(p.y)-.5)));
        c+=climate.x*streak*step(.68,hash(floor(p)))*(.12+c*.23);
      }
      if(optics.w>.5){
        vec3 x=max(c*exposure,vec3(0.));
        vec3 film=x*(2.51*x+.03)/(x*(2.43*x+.59)+.14);
        c=mix(x,film,.41);
        float y=dot(c,vec3(.2126,.7152,.0722));
        c=mix(vec3(y),c,.9);
        c+=climate.z*mix(vec3(.0,.012,.034),vec3(.05,.015,-.02),smoothstep(.18,.85,y));
        c*=1.-.16*dot(uv-.5,uv-.5);
      }
      outC=vec4(c,1.);
    }`);
  }
  const t=cityTarget(gl,'scene',gl.drawingBufferWidth,gl.drawingBufferHeight,F.hdr);
  F.active=t.ok;if(t.ok)gl.bindFramebuffer(gl.FRAMEBUFFER,t.fb);
}
function cityFinish(gl){
  const F=CityFX;if(!F.active)return;
  const p=F.post,u=p.u;
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.disable(gl.DEPTH_TEST);gl.useProgram(p.p);
  gl.activeTexture(gl.TEXTURE6);gl.bindTexture(gl.TEXTURE_2D,F.scene.tex);gl.uniform1i(u.scene,6);
  gl.uniform2f(u.px,1/F.scene.w,1/F.scene.h);
  gl.uniform4f(u.optics,+F.aa,+F.bloom,F.blur?Math.min(1,Math.hypot(P.car.vx,P.car.vy)/80):0,+F.grade);
  gl.uniform4f(u.climate,F.rain?F.wet:0,F.clock,F.night,0);gl.uniform1f(u.exposure,F.exposure);
  gl.bindVertexArray(null);gl.drawArrays(gl.TRIANGLES,0,3);gl.enable(gl.DEPTH_TEST);
}
function cityAtmosphere(bill,c){
  const F=CityFX,a=Math.cos(c.h),b=Math.sin(c.h),v=Math.hypot(c.vx,c.vy);
  if(F.lights&&F.beams&&F.night>.02){
    const power=F.night*(.28+F.fog);
    for(let i=0;i<32;i+=4)if(F.lamps[i+2]){
      let x=F.lamps[i],z=F.lamps[i+1],y=terrainH(x,z);
      bill(x,y+6.6,z,1.6,1,.74,.4,.55*F.night);
      for(let j=0;j<7;j++)bill(x,y+6-j,z,.52+j*.34,1,.75,.46,.065*power);
    }
    for(let j=3;j<17;j++)for(const side of [-1,1])
      bill(c.x+a*j-b*side*.8,c.z+.68,c.y+b*j+a*side*.8,.45+j*.085,.9,.88,.72,.026*power);
  }
  if(F.spray&&F.wet>.02&&v>4){
    for(let i=0;i<28;i++){
      const t=(F.clock*2.8+i*.147)%1,u=2+t*Math.min(v*.19,6),w=(i%2?1:-1)*(.85+t*.82);
      bill(c.x-a*u-b*w,c.z+.16+1.7*t*(1-t),c.y-b*u+a*w,.09+t*.52,.68,.76,.86,F.wet*(1-t)*.23);
    }
  }
}
function cityCabin(c){
  ctx.save();ctx.translate(VW/2,VH);ctx.scale(VW,VH);
  const hood=CityFX.camera==='hood', paint=ctx.createLinearGradient(0,-.19,0,0);
  paint.addColorStop(0,hood?c.color:'#292e37');paint.addColorStop(1,'#080d14');
  ctx.fillStyle=paint;ctx.beginPath();ctx.moveTo(-.54,0);ctx.lineTo(-.4,-.13);
  ctx.quadraticCurveTo(0,-.2,.4,-.13);ctx.lineTo(.54,0);ctx.fill();
  if(!hood){
    ctx.scale(VH/VW,1);ctx.rotate(c.steer*.6);ctx.lineWidth=.034;
    ctx.strokeStyle='#121418';ctx.beginPath();ctx.arc(0,0,.206,0,7);ctx.stroke();
    ctx.fillStyle='#292c32';ctx.fillRect(-.21,-.048,.42,.034);
  }
  ctx.restore();
}

// The driving mask is intentionally generous. Props need the actual ribbon edge.
function cityRoadHit(x,z,margin=.15){
  for(const r of roadsIn(x-16,z-16,x+16,z+16)){
    for(let i=1;i<r.pts.length;i++){
      const a=r.pts[i-1],b=r.pts[i],dx=b.x-a.x,dz=b.y-a.y;
      const t=clamp(((x-a.x)*dx+(z-a.y)*dz)/(dx*dx+dz*dz||1),0,1);
      if(dist2(x,z,a.x+t*dx,a.y+t*dz)<(r.w*.5+margin)**2)return true;
    }
  }
  return false;
}
// Local intersection cache, refreshed after streaming or moving 70 metres.
function cityJunctions(){
  const F=CityFX,c=P.car;
  if(F.roads===W.roads&&F.nRoads===W.roads.length&&dist2(F.jx,F.jz,c.x,c.y)<4900)return;
  F.jx=c.x;F.jz=c.y;F.roads=W.roads;F.nRoads=W.roads.length;
  F.nodes=new Map();F.junctions=[];
  const seen=new Map();
  for(const r of roadsIn(c.x-240,c.y-240,c.x+240,c.y+240)){
    if(!r.drive||r.w<6)continue;
    for(let i=0;i<r.pts.length;i++){
      const a=r.pts[i],b=r.pts[i+1]||r.pts[i-1];
      if(!b||dist2(c.x,c.y,a.x,a.y)>240**2)continue;
      const k=cityNodeKey(a),h=Math.atan2(b.y-a.y,b.x-a.x);
      const first=seen.get(k);
      if(!first){seen.set(k,{r,h,i});continue}
      if(first.r===r||Math.abs(Math.sin(h-first.h))<.61||F.nodes.has(k)||Math.max(r.w,first.r.w)<8)continue;
      const node={x:a.x,z:a.y,h:first.h,other:h,phase:hash2(a.x,a.y)*24,width:first.r.w,otherWidth:r.w};
      // Keep only real approaches. A T junction has no fourth zebra crossing.
      node.arms=[];
      for(const [road,index,crossWidth] of [[first.r,first.i,r.w],[r,i,first.r.w]]){
        for(const dir of [-1,1]){
          const end=road.pts[index],start=road.pts[index-dir];
          if(!start)continue;
          const dx=end.x-start.x,dz=end.y-start.y,L=Math.hypot(dx,dz);
          const setback=Math.max(7,crossWidth*.5+2);
          if(L<setback+1.2)continue;
          const ax=dx/L,az=dz/L,x=end.x-ax*setback,z=end.y-az*setback;
          const off=pedOffset(road);
          let clear=true;
          for(let t=-off;t<=off;t+=.5)if(solidAt(x-az*t,z+ax*t)){clear=false;break}
          if(!clear||solidAt(x-az*off,z+ax*off))continue;
          node.arms.push({road,index,dir,x,z,ax,az,h:Math.atan2(az,ax),w:road.w,off});
        }
      }
      F.nodes.set(k,node);F.junctions.push(node);
    }
  }
}
const cityNodeKey=p=>Math.round(p.x*4)+','+Math.round(p.y*4);
function cityPhase(n,h){
  const inFirst=Math.abs(Math.cos(h-n.h))>=Math.abs(Math.cos(h-n.other));
  return (SIMT+n.phase+(inFirst?0:12))%24;
}
function cityRed(n,h){return cityPhase(n,h)>=10}
function crossingArm(road,index,dir){
  const point=road.pts[index];
  const node=point&&CityFX.nodes?.get(cityNodeKey(point));
  return node?.arms.find(a=>a.road===road&&a.index===index&&a.dir===dir);
}
function crossingOccupied(a){
  return peds.some(p=>!p.dead&&!p.hurt&&p.crossing?.road===a.road&&
    p.crossing.index===a.index&&p.crossing.dir===a.dir);
}
function citySignalStop(t){
  if(!CityFX.nodes||(!CityFX.signals&&!CityFX.crossings&&!peds.some(p=>p.crossing)))return false;
  const p=t.road_.pts;
  for(let i=t.idx,j=0;j<4&&p[i];i+=t.dir,j++){
    const node=CityFX.nodes.get(cityNodeKey(p[i]));
    if(!node)continue;
    const arm=crossingArm(t.road_,i,t.dir);
    if(!arm)continue;
    const dx=arm.x-t.x,dz=arm.z-t.y;
    const ahead=dx*arm.ax+dz*arm.az;
    const speed=Math.hypot(t.vx,t.vy);
    if(ahead<0||ahead>t.l*.5+2.1+speed*.18+speed*speed/21)continue;
    if(Math.abs(dx*arm.az-dz*arm.ax)>arm.off)continue;
    if((CityFX.signals&&cityRed(node,arm.h))||crossingOccupied(arm))return true;
  }
  return false;
}
function cityWalkCrossing(p,dt){
  // Finish a crossing even if settings change or the junction cache is rebuilt.
  if(p.crossing){
    const a=p.crossing;
    const dx=a.x+a.az*a.off*p.side-p.x,dy=a.z-a.ax*a.off*p.side-p.y;
    const d=Math.hypot(dx,dy),step=Math.min(d,dt*1.9);
    if(d>0){
      p.x+=dx*step/d;p.y+=dy*step/d;p.h=Math.atan2(dy,dx);p.step+=step*2.6;
    }
    if(d<=step){p.side*=-1;p.crossing=null}
    return true;
  }
  if(!MODE3D||SOFT3D||!CityFX.crossings||!p.road)return false;
  const a=crossingArm(p.road,p.idx,p.dir);
  if(!a||p.lastCross===a.road.pts[a.index])return false;
  const x=a.x-a.az*a.off*p.side,y=a.z+a.ax*a.off*p.side;
  if(dist2(x,y,p.x,p.y)>.45*.45)return false;
  const node=CityFX.nodes.get(cityNodeKey(a.road.pts[a.index]));
  if(CityFX.signals){
    const phase=cityPhase(node,a.h);
    if(phase<10||24-phase<Math.min(13,2*a.off/1.9+.45))return true;
  }
  // Check the entire stripe, including traffic approaching from the far lane.
  const blocked=c=>{
    if(c.dead)return false;
    const dx=c.x-a.x,dz=c.y-a.z;
    const along=Math.abs(dx*a.ax+dz*a.az),across=Math.abs(dx*a.az-dz*a.ax);
    if(across>a.off+c.w*.5)return false;
    const approaching=(dx*c.vx+dz*c.vy)<0;
    return along<1.5+c.l*.5+(approaching?Math.hypot(c.vx,c.vy)*1.4:0);
  };
  if(blocked(P.car)||traffic.some(blocked)||cops.some(blocked))return true;
  p.lastCross=a.road.pts[a.index];p.crossing=a;
  return true;
}
function citySignals(){
  const F=CityFX;
  if((!F.signals&&!F.crossings)||!F.junctions)return;
  function box(x,y,z,h,w,t,d,col,e){
    if(F.count+12>F.stream.length)return;
    F.stream.set([x,y,z,h,w,t,d,e,col[0],col[1],col[2],0],F.count);F.count+=12;
  }
  for(const n of F.junctions){
    if(dist2(n.x,n.z,P.car.x,P.car.y)>130**2)continue;
    for(const arm of n.arms){
      const {h,w,ax:a,az:b}=arm;
      if(F.signals){
        const x=arm.x-(w*.5+.62)*b,z=arm.z+(w*.5+.62)*a;
        const y=terrainH(x,z),red=cityRed(n,h),steel=[.16,.17,.2];
        box(x,y+1.62,z,h,.11,3.24,.11,steel,0);
        box(x,y+3.45,z,h,.31,1.06,.46,steel,0);
        box(x-a*.18,y+(red?3.76:3.14),z-b*.18,h,.075,.27,.28,red?[1,.06,.025]:[.02,1,.54],1);
      }
      if(!F.crossings)continue;
      const count=Math.max(2,Math.round(w/.91)),pitch=w/count;
      for(let i=0;i<count;i++){
        const offset=(i+.5)*pitch-w*.5;
        const u=arm.x-b*offset,v=arm.z+a*offset;
        box(u,terrainH(u,v)+.215,v,h,1.9,.013,pitch*.52,[.88,.88,.84],0);
      }
    }
  }
}

const cityLabels={props:'Street furniture',materials:'Surface detail',lights:'Emissive lights',shadows:'Sun shadows',
  reflections:'Wet reflections',ripples:'Ripples',rain:'Rain streaks',spray:'Tire spray',haze:'Weather haze',beams:'Light shafts',
  bloom:'Bloom',aa:'Edge smoothing',grade:'Filmic color',blur:'Motion blur',ao:'Contact shadow',cycle:'Day / night cycle',
  adaptive:'Adaptive resolution',speedFov:'Speed zoom',simDrive:'Simulation handling',suspension:'Suspension',wetGrip:'Wet grip',
  signals:'Traffic lights',crossings:'Pedestrian crossings',ambience:'Road sound'};
const cityOptions={quality:['Low','Medium','High','Ultra'],weather:['sunny','cloudy','fog','rain','auto'],camera:['chase','hood','cockpit']};
function cityPreset(level){
  const F=CityFX,i=cityOptions.quality.indexOf(level);
  Object.assign(F,{quality:level,props:true,shadows:i>0,materials:i>0,reflections:i>0,bloom:i>1,aa:i>0,grade:i>0,
    blur:i>1,beams:i>0,ripples:i>1,spray:i>0,adaptive:i<2,scale:[.7,.86,1,1][i]});
}
function citySettings(){
  const F=CityFX,menu=document.getElementById('citySettings');
  let saved={};
  try{saved=JSON.parse(store.get('cityFX2','{}'))||{}}catch{}
  const keys=[...Object.keys(cityOptions),...Object.keys(cityLabels)];
  cityPreset(cityOptions.quality.includes(saved.quality)?saved.quality:matchMedia('(pointer:coarse)').matches?'Medium':'High');
  const ui={};
  const refresh=()=>{for(const k of keys)ui[k][cityOptions[k]?'value':'checked']=F[k]};
  for(const k of keys){
    const options=cityOptions[k],label=document.createElement('label'),el=document.createElement(options?'select':'input');
    if(options?options.includes(saved[k]):typeof saved[k]==='boolean')F[k]=saved[k];
    label.textContent=cityLabels[k]||k[0].toUpperCase()+k.slice(1);
    if(options)for(const item of options)el.add(new Option(item,item));else el.type='checkbox';
    ui[k]=el;el.id='city-'+k;label.append(el);menu.append(label);
    el.onchange=()=>{
      F[k]=options?el.value:el.checked;
      if(k==='quality'){cityPreset(el.value);refresh()}
      if(k==='adaptive'&&!F.adaptive)F.scale=1;
      if(k==='quality'||k==='adaptive')resize3D();
      store.set('cityFX2',JSON.stringify(Object.fromEntries(keys.map(key=>[key,F[key]]))));
    };
  }
  if(!F.adaptive&&saved.adaptive===false)F.scale=1;
  refresh();
}
citySettings();
function cityAdapt(dt){
  const F=CityFX;
  if(!F.adaptive||state!=='play')return;
  const target=matchMedia('(pointer:coarse)').matches?1/30:1/60;
  F.average=lerp(F.average||dt,dt,.09);
  F.elapsed=(F.elapsed||0)+dt;
  if(F.elapsed<2)return;
  F.elapsed=0;
  const next=clamp(F.scale+(F.average>target*1.2?-.09:F.average<target*1.03?.035:0),.55,1);
  if(next!==F.scale){F.scale=next;resize3D()}
}

// Small procedural paint wear map. R: cavity AO, G: roughness, B: exposed metal.
// Four RGB565 endpoints per 4x4 tile via BC1 interpolation. Decode the same
// palette on devices without S3TC. An idle job fills in the neutral starter mip.
function cityWear(gl){
  const F=CityFX,tex=F.wear=gl.createTexture();
  gl.activeTexture(gl.TEXTURE7);gl.bindTexture(gl.TEXTURE_2D,tex);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array([255,84,0,255]));
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  const create=()=>{
    if(gl.isContextLost()||F.wear!==tex)return;
    const ext=gl.getExtension('WEBGL_compressed_texture_s3tc');
    const N=128,blocks=new Uint8Array(N*N/2),rgba=new Uint8Array(N*N*4);
    const palette=[[255,81,0],[148,190,206],[219,117,69],[184,154,137]];
    for(let y=0;y<N;y+=4)for(let x=0;x<N;x+=4){
      let j=(y*N+x*4)/2;
      blocks[j++]=0x80;blocks[j++]=0xfa;blocks[j++]=0xf9;blocks[j++]=0x95;
      for(let v=0;v<4;v++){
        let bits=0;
        for(let u=0;u<4;u++){
          const r=hash2(x+u,y+v),code=r<.015?1:r<.04?3:r<.17?2:0;
          bits|=code<<(2*u);
          if(!ext){const i=((y+v)*N+x+u)*4;rgba.set(palette[code],i);rgba[i+3]=255}
        }
        blocks[j++]=bits;
      }
    }
    gl.activeTexture(gl.TEXTURE7);gl.bindTexture(gl.TEXTURE_2D,tex);
    if(ext)gl.compressedTexImage2D(gl.TEXTURE_2D,0,ext.COMPRESSED_RGB_S3TC_DXT1_EXT,N,N,0,blocks);
    else gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,N,N,0,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
    F.compressed=!!ext;
  };
  if(window.requestIdleCallback)requestIdleCallback(create,{timeout:800});else setTimeout(create,0);
}
