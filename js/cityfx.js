"use strict";
// The cell owns the sites. Only visible instances occupy the shared GPU stream.
const CityFX = {
  quality:'High',weather:'sunny',ibl:true,coat:true,normals:true,camera:'chase',props:true,materials:true,lights:true,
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
  const atlas=document.createElement('canvas');
  atlas.width=256;atlas.height=512;
  const pen=atlas.getContext('2d');
  pen.fillStyle='#000';pen.fillRect(0,0,256,512);
  pen.textAlign='center';pen.textBaseline='middle';pen.fillStyle='#fff';
  ['PEKARA','STUDIO','KAFA','KNJIGE','BISTRO','GALERIJA','APOTEKA','KINO'].forEach((label,i)=>{
    pen.font=i%2?'bold 35px serif':'700 35px sans-serif';
    pen.fillText(label,128,i*64+33,176);
  });
  F.shop=gl.createTexture();gl.activeTexture(gl.TEXTURE10);gl.bindTexture(gl.TEXTURE_2D,F.shop);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,atlas);
  gl.generateMipmap(gl.TEXTURE_2D);
  atlas.width=256;atlas.height=64;
  pen.fillStyle='#e4e1d6';pen.fillRect(0,0,256,64);
  pen.fillStyle='#1b4386';pen.fillRect(0,0,23,64);
  pen.fillStyle='#15171b';pen.font='bold 46px monospace';pen.fillText('RCA 045',33,49,214);
  F.plate=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,F.plate);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,atlas);
  gl.generateMipmap(gl.TEXTURE_2D);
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
  // Keep the closest lights, including those just behind the camera.
  if(F.props&&F.lights){
    const nearby=[];
    for(const cell of draw)for(const g of cell.sites){
      if(g.parts[43]!==1||g.parts[5]!==6.8)continue;
      const d=dist2(g.x,g.z,P.car.x,P.car.y);
      if(d<60**2)nearby.push({g,d});
    }
    nearby.sort((a,b)=>a.d-b.d);
    for(const {g} of nearby.slice(0,8)){
      F.lamps.set([g.parts[36],g.parts[38],1,0],lamp);lamp+=4;
    }
  }
  citySignals();
  const r={Low:65,Medium:110,High:165,Ultra:215}[F.quality];

  if(F.props)for(const cell of draw)for(const g of cell.sites){
    const d=dist2(g.x,g.z,P.car.x,P.car.y);
    if(!boxInFrustum(G3.planes,g.x-4,g.parts[1]-3,g.z-4,g.x+4,g.parts[1]+24,g.z+4))continue;
    if(d>r*r||d>90*90&&g.parts.length>72||F.count+g.parts.length>F.stream.length)continue;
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
  if(old){gl.deleteFramebuffer(old.fb);gl.deleteTexture(old.tex);gl.deleteTexture(old.depth)}
  const t={w,h,fb:gl.createFramebuffer(),tex:gl.createTexture(),depth:gl.createTexture()};
  gl.bindFramebuffer(gl.FRAMEBUFFER,t.fb);gl.activeTexture(gl.TEXTURE6);
  gl.bindTexture(gl.TEXTURE_2D,t.tex);
  for(const p of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,p,gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  gl.texStorage2D(gl.TEXTURE_2D,1,hdr?gl.RGBA16F:gl.RGBA8,w,h);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,t.tex,0);
  gl.bindTexture(gl.TEXTURE_2D,t.depth);
  gl.texStorage2D(gl.TEXTURE_2D,1,gl.DEPTH_COMPONENT24,w,h);
  for(const k of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER])gl.texParameteri(gl.TEXTURE_2D,k,gl.NEAREST);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.TEXTURE_2D,t.depth,0);
  t.ok=gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);F[key]=t;return t;
}
function cityMirror(gl,draw,th,useLit,drawDetail){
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
  if(F.quality!=='Medium')drawDetail(vp);
  cityDraw(gl,vp,th);gl.cullFace(gl.BACK);gl.bindFramebuffer(gl.FRAMEBUFFER,F.active?F.scene.fb:null);
  gl.viewport(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight);return m.tex;
}
function cityRoad(gl,u,mirror){
  const F=CityFX,c=P.car;
  gl.activeTexture(gl.TEXTURE5);gl.bindTexture(gl.TEXTURE_2D,mirror||F.tex);
  gl.uniform1i(u.mirrorMap,5);gl.uniform2f(u.screen,gl.drawingBufferWidth,gl.drawingBufferHeight);
  gl.uniform4f(u.rainData,F.wet,mirror?1:0,F.ripples&&F.downpour?F.clock:0,F.lights?F.night:0);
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
  // The road stays wet when the clouds break. Keep the cycle available.
  const clearing=mode==='after rain';
  if(clearing&&!F.cycle)F.night=.27;
  F.downpour=mode==='rain';
  const k=state==='pause'?1:decay(.38,dt);
  F.wet+=((F.downpour||clearing?1:0)-F.wet)*k;
  F.cloud=(F.cloud||0)+((clearing?.24:mode==='sunny'?0:mode==='cloudy'?.65:1)-(F.cloud||0))*k;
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
  th.sky=th.sky.map((v,i)=>lerp(v,[.105,.16,.25][i],F.night*.85));
  th.lc=th.lc.map((v,i)=>lerp(v,[.21,.22,.245][i]*(1-.35*F.cloud),F.night));
  const gold=clearing&&!F.cycle?1:Math.max(0,1-Math.abs(F.night-.44)*3.5);
  if(gold>0){
    const sunset={sky:[.98,.68,.49],zen:[.32,.42,.62],amb:[.35,.31,.33],
      glow:[.88,.49,.18],ld:[-.66,.155,.64],lc:[1.04,.69,.38],win:[1.6,.99,.48]};
    for(const key in sunset)th[key]=th[key].map((v,i)=>lerp(v,sunset[key][i],gold));
    th.winK=lerp(th.winK,.27,gold);
    th.shadowK=lerp(th.shadowK,.52,gold);
    th.orb={col:[2.5,1.85,1.1],r:9,halo:7,ha:.26};
  }
  return th;
}
function cityBegin(gl){
  const F=CityFX;
  F.active=false;
  if(!(F.beams&&F.shadows||F.aa||F.bloom||F.grade||F.blur||F.rain&&F.wet>.01))return;
  if(!F.post){
    F.hdr=!!gl.getExtension('EXT_color_buffer_float')&&!!gl.getExtension('EXT_float_blend');
    F.post=GL.program(`#version 300 es
    out vec2 uv;
    void main(){uv=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(uv*2.-1.,0.,1.);}`,
    `#version 300 es
    precision highp float;
    in vec2 uv;uniform sampler2D scene;uniform vec4 optics,climate;uniform vec2 px;uniform float exposure,depthScale;
    uniform highp sampler2D depthMap;
    uniform highp sampler2DShadow shadowMap;
    uniform mat3 rays;
    uniform mat4 lightVP;
    uniform vec3 eye,sun,scatter;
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
      // Integrate sunlight along the view ray, stopping at the first surface.
      float depth=texture(depthMap,uv).r;
      float dist=1./max(.001,1.-depth*depthScale);
      if(climate.w>.001){
        vec3 ray=rays*vec3(uv*2.-1.,1.);
        float toward=max(dot(normalize(ray),sun),0.);
        float span=min(dist,62.);
        vec3 start=(lightVP*vec4(eye,1.)).xyz*.5+.5;
        vec3 stepL=(lightVP*vec4(ray,0.)).xyz*(.5*span/10.);
        vec3 q=start+stepL*fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711,.00584))));
        float visible=0.;
        for(int i=0;i<10;i++){
          visible+=texture(shadowMap,q);
          q+=stepL;
        }
        c+=scatter*climate.w*visible*(span/620.)*(.036+.32*pow(toward,6.));
      }
      if(optics.y>.5){
        vec3 glow=vec3(0.);
        for(int i=0;i<12;i++){
          float a=float(i)*2.4;
          glow+=bright(uv+vec2(cos(a),sin(a))*px*(1.5+.14*float(i*i)));
        }
        c+=glow*.019;
      }
      if(optics.z>.01){
        // Short shutter, strong at the edges and weak near the chase car.
        vec2 radial=uv-vec2(.5,.54);
        vec2 dv=radial*optics.z*min(.038,.48/dist);
        vec3 trail=vec3(0.);
        for(int i=0;i<4;i++)trail+=texture(scene,uv+dv*(float(i)/3.-.5)).rgb;
        c=mix(c,trail*.25,.82*smoothstep(.16,.47,length(radial)));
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
function cityFinish(gl,LD){
  const F=CityFX;if(!F.active)return;
  const p=F.post,u=p.u;
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.disable(gl.DEPTH_TEST);gl.useProgram(p.p);
  gl.activeTexture(gl.TEXTURE6);gl.bindTexture(gl.TEXTURE_2D,F.scene.tex);gl.uniform1i(u.scene,6);
  gl.activeTexture(gl.TEXTURE9);gl.bindTexture(gl.TEXTURE_2D,F.scene.depth);
  gl.uniform1i(u.depthMap,9);
  gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,G3.sm?.tex||null);
  gl.uniform1i(u.shadowMap,0);
  gl.uniform1f(u.depthScale,1-1/(VIEW3+CELL3));
  const shafts=F.beams&&F.shadows&&G3.sm&&!G3.noShadow&&['High','Ultra'].includes(F.quality);
  if(shafts){
    gl.uniformMatrix3fv(u.rays,false,F.rays);gl.uniformMatrix4fv(u.lightVP,false,G3.LVP);
    gl.uniform3f(u.eye,G3.cam.ex,G3.cam.ey,G3.cam.ez);
    gl.uniform3fv(u.sun,LD);gl.uniform3fv(u.scatter,F.sky.lc);
  }
  gl.uniform2f(u.px,1/F.scene.w,1/F.scene.h);
  gl.uniform4f(u.optics,+F.aa,+F.bloom,F.blur?Math.min(1,Math.hypot(P.car.vx,P.car.vy)/35):0,+F.grade);
  gl.uniform4f(u.climate,F.rain&&F.downpour?F.wet:0,F.clock,F.night,shafts?1-.78*F.cloud:0);gl.uniform1f(u.exposure,F.exposure);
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
  if(F.spray&&F.wet>.02&&v>4&&['Low','Medium'].includes(F.quality)){
    for(let i=0;i<28;i++){
      const t=(F.clock*2.8+i*.147)%1,u=2+t*Math.min(v*.19,6),w=(i%2?1:-1)*(.85+t*.82);
      bill(c.x-a*u-b*w,c.z+.16+1.7*t*(1-t),c.y-b*u+a*w,.09+t*.52,.68,.76,.86,F.wet*(1-t)*.23);
    }
  }
}
// Screen space is shared by the rear render passes and the dashboard trim.
function cabinMirrors(){
  if(SOFT3D||!CityFX.mirrors)return [];
  const w=Math.min(VW*.29,VH*.39);
  const rear=[VW*.56-w*.3,VH*.155,w,w*.254,0];
  return VW>VH*1.25&&CityFX.quality!=='Low'?
    [rear,[VW*.012,VH*.555,VW*.105,VW*.052,-.31]]:[rear];
}
function cabinRearView(gl,c,th,useLit,drawCars){
  const rects=cabinMirrors();
  if(!rects.length)return;
  // Mirrors have independent render targets. A slow rear view should never
  // require drawing the whole neighbourhood again for every steering input.
  const F=CityFX,W=gl.drawingBufferWidth,H=gl.drawingBufferHeight;
  if(!F.rearCopy)F.rearCopy=GL.program(`#version 300 es
    out vec2 uv;
    void main(){uv=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(uv*2.-1.,0.,1.);}`,
    `#version 300 es
    precision mediump float;uniform sampler2D imageRear;in vec2 uv;out vec4 col;
    void main(){col=texture(imageRear,uv);}`);
  const now=performance.now(),frame=now-(F.lastCabinFrame??now);
  F.lastCabinFrame=now;
  // Even below 15 FPS leave frames free for the forward view.
  const interval=Math.max(F.quality==='Medium'?100:66,Math.min(200,frame*1.5));
  for(const [x,y,w,h,side] of rects){
    const rw=Math.min(side?160:320,Math.ceil(w*DPR)),rh=Math.ceil(rw*h/w);
    const target=cityTarget(gl,side?'wingView':'rearView',rw,rh,false);
    if(!target.ok)continue;
    if(now-(target.time??-Infinity)>=interval||Math.abs(c.h-target.heading)>.14||
       dist2(c.x,c.y,target.x,target.y)>100||target.theme!==themeName){
      const view=new Float32Array(16),proj=new Float32Array(16),vp=new Float32Array(16);
      const nearby=Array.from(G3.cells.values()).filter(cell=>
        cell.x0<c.x+110&&cell.x1>c.x-110&&cell.z0<c.y+110&&cell.z1>c.y-110);
      const angle=c.h-side,ex=c.x-Math.cos(c.h)*1.6,ez=c.y-Math.sin(c.h)*1.6,ey=(c.z||0)+1.55;
      M4.lookAt(view,ex,ey,ez,ex-Math.cos(angle),ey-.054,ez-Math.sin(angle),0,1,0);
      M4.perspective(proj,side?.56:.36,w/h,.65,128);
      proj[0]*=-1;
      M4.mul(vp,proj,view);
      gl.bindFramebuffer(gl.FRAMEBUFFER,target.fb);
      gl.cullFace(gl.FRONT);gl.viewport(0,0,rw,rh);
      gl.clearColor(...th.sky,1);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
      for(const [name,pr] of [['gnd',G3.gnd],['lit',G3.lit],['litG',G3.litGate]]){
        if(!nearby.some(cell=>cell[name]))continue;
        if(name==='gnd'){
          gl.useProgram(pr.p);
          cityRoad(gl,pr.u,null);
          gl.uniform3f(pr.u.eye,ex,ey,ez);
        }else useLit(pr);
        gl.uniformMatrix4fv(pr.u.uVP,false,vp);
        gl.uniform2f(pr.u.uFogR,40,125);
        for(const cell of nearby)if(cell[name]){
          gl.bindVertexArray(cell[name].vao);gl.drawArrays(gl.TRIANGLES,0,cell[name].n);
        }
      }
      drawCars(vp);
      gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.cullFace(gl.BACK);
      Object.assign(target,{time:now,x:c.x,y:c.y,heading:c.h,theme:themeName});
    }
    gl.viewport(Math.floor(x*W/VW),Math.floor(H-(y+h)*H/VH),Math.ceil(w*W/VW),Math.ceil(h*H/VH));
    gl.disable(gl.DEPTH_TEST);gl.useProgram(F.rearCopy.p);gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE6);gl.bindTexture(gl.TEXTURE_2D,target.tex);
    gl.uniform1i(F.rearCopy.u.imageRear,6);gl.drawArrays(gl.TRIANGLES,0,3);
    gl.enable(gl.DEPTH_TEST);
  }
  gl.viewport(0,0,W,H);
}
function cityCabin(c){
  const g=ctx,w=VW,h=VH;
  g.save();
  const rect=(x,y,a,b,r,color)=>{
    g.fillStyle=color;g.beginPath();g.roundRect(x,y,a,b,r);g.fill();
  };
  const line=(x,y,X,Y,width,color)=>{
    g.beginPath();g.moveTo(x,y);g.lineTo(X,Y);g.lineWidth=width;g.strokeStyle=color;g.stroke();
  };
  function poly(col,...pts){
    g.beginPath();g.moveTo(pts[0]*w,pts[1]*h);
    for(let i=2;i<pts.length;i+=2)g.lineTo(pts[i]*w,pts[i+1]*h);
    g.closePath();g.fillStyle=col;g.fill();
  }
  function finish(y,Y,...colors){
    const a=g.createLinearGradient(0,y,0,Y);
    colors.forEach((col,i)=>a.addColorStop(i/(colors.length-1),col));return a;
  }
  if(CityFX.camera==='hood'){
    poly(finish(.82*h,h,c.color,'#141419'),0,1,.12,.87,.34,.84,.66,.84,.88,.87,1,1);
    g.restore();return;
  }
  const metal='#676669',rubber='#0b0c10',amber='#ffbc6b';
  const top=finish(0,.12*h,'#050609','#242023','#090b0f');
  poly(top,0,0,1,0,1,.105,.78,.057,.26,.057,0,.11);
  const portrait=w<h;
  for(let i=0;i<2;i++){
    g.save();if(i){g.translate(w,0);g.scale(-1,1)}
    poly('#121317',0,0,.18,0,.045,.664,0,.73,0,.58,.116,.09,0,.12);
    line(.178*w,.015*h,.043*w,.67*h,2,'#494549');
    g.restore();
  }
  for(const [x,y,a,b,side] of cabinMirrors()){
    // The wing mirror sits on top of the pillar in the glass.
    if(side)g.clearRect(x,y,a,b);
    if(!side)line(x+a*.5,h*.05,x+a*.5,y,Math.max(7,a*.06),rubber);
    else line(x+a*.8,y+b,x+a*.98,h*.695,9,rubber);
    g.lineWidth=Math.max(4,a*.04);g.strokeStyle=rubber;g.beginPath();
    g.roundRect(x,y,a,b,b*.17);g.stroke();
    rect(x,y,a,b,b*.16,'rgba(97,153,187,.09)');
    line(x+5,y-1,x+a-5,y-1,1,metal);
  }
  const horizon=portrait?.69:.705;
  poly(finish(h*horizon,h*.84,'#39383a','#15171d','#090b0f'),0,horizon+.04,.18,horizon,.75,horizon,1,horizon+.03,1,1,0,1);
  line(0,h*.817,w,h*.817,3,'#565259');
  for(const x of [.08,.55]){
    line(w*x,h*.705,w*(x+.24),h*.671,3,rubber);
    line(w*(x+.08),h*.678,w*(x+.36),h*.678,4,rubber);
  }
  if(!portrait){
    for(let i=0;i<2;i++){
      const x=w*(.69+i*.112);
      rect(x,h*.754,w*.104,h*.096,5,metal);
      rect(x+2,h*.754+2,w*.104-4,h*.096-4,4,rubber);
      for(let j=1;j<=5;j++)line(x+5,h*(.754+j*.015),x+w*.104-5,h*(.754+j*.015),2,'#353439');
    }
    rect(.69*w,.87*h,.218*w,.08*h,5,'#232329');
    rect(.696*w,.878*h,.206*w,.062*h,4,'#111113');
    g.fillStyle=amber;g.font='bold '+h*.021+'px monospace';g.textAlign='center';
    g.fillText('R C A    /    FM',w*.80,h*.917);
  }
  const speed=Math.hypot(c.vx,c.vy)*3.6;
  g.translate(w*(portrait?.5:.425),h*(portrait?.775:.855));
  const unit=Math.min(w/(portrait?510:1040),h/605);g.scale(unit,unit);
  rect(-181,-93,362,177,72,finish(-93,-45,'#424146','#14151a','#090a0c'));
  rect(-168,-77,336,146,62,'#060709');
  g.textAlign='center';g.textBaseline='middle';
  function gauge(x,v,max,count){
    g.save();g.translate(x,-5);
    const angle=k=>Math.PI*(.77+1.46*k);
    for(const [r,col] of [[63,metal],[61,rubber],[56,'#171719']]){
      g.beginPath();g.arc(0,0,r,0,Math.PI*2);g.fillStyle=col;g.fill();
    }
    for(let i=0;i<=count*4;i++){
      const k=i/(count*4),t=angle(k),a=Math.cos(t),b=Math.sin(t);
      const inner=i%4?51:45;
      line(a*inner,b*inner,a*55,b*55,i%4?1:2,k>.82?'#ff4a2c':amber);
      if(i%4===0){g.fillStyle='#ffdcaf';g.font='bold 10px monospace';g.fillText(Math.round(max*k),a*36,b*36)}
    }
    const t=angle(clamp(v/max,0,1));
    line(-8*Math.cos(t),-8*Math.sin(t),49*Math.cos(t),49*Math.sin(t),2.5,'#ff4d2d');
    rect(-5,-5,10,10,5,'#a5998d');g.fillStyle=amber;g.font='9px monospace';
    g.fillText(max===360?'km/h':'x1000',0,27);g.restore();
  }
  gauge(-91,Math.min(7.8,.82+speed*.026+Math.abs(c.gasT||0)*2),8,8);
  gauge(91,speed,360,6);
  g.fillStyle=amber;g.font='bold 23px monospace';g.fillText(Math.round(speed),0,-22);
  g.font='12px monospace';g.fillText('km/h',0,-3);
  g.font='bold 16px monospace';g.fillText(c.backing?'R':speed<.5?'N':'D',0,19);
  g.translate(0,111);g.rotate((c.steer||0)*1.52);
  for(const [r,size,col] of [[217,35,'#060609'],[217,26,'#1b1b1e'],[228,2,'#504d4c']]){
    g.beginPath();g.arc(0,0,r,0,Math.PI*2);g.lineWidth=size;g.strokeStyle=col;g.stroke();
  }
  for(const sign of [-1,1]){
    line(0,0,sign*214,-35,37,rubber);line(sign*65,-18,sign*195,-39,4,metal);
  }
  rect(-64,-45,128,98,29,'#1c1d21');rect(-27,-18,54,36,12,'#08090a');
  g.fillStyle='#ded9cc';g.font='bold 15px sans-serif';g.fillText('RCA',0,0);
  rect(-5,-230,10,26,2,amber);
  g.restore();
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

const cityLabels={mirrors:'Cabin mirrors',props:'Street furniture',materials:'Surface detail',normals:'Normal maps',coat:'Clearcoat',ibl:'Sky reflections',lights:'Emissive lights',shadows:'Sun shadows',treeShadows:'Foliage shadows',
  reflections:'Wet reflections',ripples:'Ripples',rain:'Rain streaks',spray:'Tire spray',haze:'Weather haze',beams:'Light shafts',
  bloom:'Bloom',aa:'Edge smoothing',grade:'Filmic color',blur:'Motion blur',ao:'Contact shadow',cycle:'Day / night cycle',
  adaptive:'Adaptive resolution',speedFov:'Speed zoom',simDrive:'Simulation handling',suspension:'Suspension',wetGrip:'Wet grip',
  signals:'Traffic lights',crossings:'Pedestrian crossings',ambience:'Road sound'};
const cityOptions={quality:['Low','Medium','High','Ultra'],weather:['sunny','cloudy','fog','rain','after rain','auto'],camera:['chase','hood','cockpit']};
function cityPreset(level){
  const F=CityFX,i=cityOptions.quality.indexOf(level);
  Object.assign(F,{quality:level,mirrors:i>0,props:true,treeShadows:i>1,shadows:i>0,materials:i>0,normals:i>0,coat:i>0,ibl:i>0,reflections:i>0,bloom:i>1,aa:i>0,grade:i>0,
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
    if(k==='camera'){
      label.className='mixRow cameraRow';
      const name=document.createElement('span');
      name.dataset.i18n='view.camera';
      label.firstChild.replaceWith(name);
      for(const option of el.options)option.dataset.i18n='view.'+option.value;
      i18nApply(label);
      menu.before(label);
    }
    el.onchange=()=>{
      F[k]=options?el.value:el.checked;
      if(k==='camera'&&!MODE3D)setMode3D(true);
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

// Prefiltered sky image indexed by solar alignment and elevation.
// Rebuild only when lighting changes, sharing one texture across all cars.
function cityProbe(gl,th,u){
  const F=CityFX;
  gl.activeTexture(gl.TEXTURE8);
  gl.uniform1i(u.skyProbe,8);
  gl.uniform1f(u.ibl,+F.ibl);
  if(!F.ibl){gl.bindTexture(gl.TEXTURE_2D,F.tex);return}
  if(!F.probe){
    F.probe=gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D,F.probe);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    F.probeKey=null;
  }else gl.bindTexture(gl.TEXTURE_2D,F.probe);
  const key=[...th.sky,...th.zen,...th.glow,F.cloud].map(v=>Math.round(v*64)).join();
  if(key===F.probeKey)return;
  F.probeKey=key;
  const data=new Uint8Array(64*32*4);
  for(let j=0;j<32;j++)for(let i=0;i<64;i++){
    const y=j/31*2-1,glare=Math.pow(i/63,26)*(1-F.cloud*.85),k=4*(64*j+i);
    for(let c=0;c<3;c++){
      const sky=lerp(th.sky[c],th.zen[c],Math.sqrt(Math.max(0,y)))+th.glow[c]*glare;
      data[k+c]=Math.min(255,127*lerp(th.amb[c]*.38,sky,clamp(5*y+.66,0,1)));
    }
    data[k+3]=255;
  }
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,64,32,0,gl.RGBA,gl.UNSIGNED_BYTE,data);
  gl.generateMipmap(gl.TEXTURE_2D);
}

// One draw for both tyres of up to eight cars. The GPU advances droplets
// analytically from their age, so there is no per-particle allocation.
function citySpray(gl,th){
  const F=CityFX;
  F.emitters=0;
  if(!F.spray||F.wet<.02||!['High','Ultra'].includes(F.quality))return;
  const stream=F.wakes||(F.wakes=new Float32Array(64));
  function emit(c){
    const a=Math.cos(c.h),b=Math.sin(c.h),v=c.vx*a+c.vy*b;
    if(c.dead||Math.abs(v)<3)return;
    const i=8*F.emitters++;
    stream.set([c.x,(c.z??terrainH(c.x,c.y))+.18,c.y,v,a,b,c.l*.36,c.w*.39],i);
  }
  emit(P.car);
  for(const car of traffic){
    if(F.emitters>=8)break;
    if(dist2(car.x,car.y,P.car.x,P.car.y)<38**2)emit(car);
  }
  if(!F.emitters)return;
  if(!F.mist)F.mist=GL.program(`#version 300 es
  uniform mat4 vp;
  uniform vec4 wakes[16],lamps[8];
  uniform vec3 tint,params;
  out vec4 rgba;
  float rand(float k){return fract(sin(k*72.13)*859.3);}
  void main(){
    int i=gl_InstanceID*2;
    vec4 c=wakes[i],wheel=wakes[i+1];
    float seed=float(gl_VertexID+gl_InstanceID*177);
    float t=fract(params.x*2.35+rand(seed+1.));
    float speed=clamp(abs(c.w)*.045,0.,1.);
    float side=gl_VertexID%2==0?1.:-1.;
    vec2 p=c.xz-wheel.xy*sign(c.w)*(wheel.z+t*min(abs(c.w)*.24,6.));
    p+=vec2(-wheel.y,wheel.x)*side*(wheel.w+t*(rand(seed+3.)-.2)*1.45);
    float h=c.y+t*(1.-t)*speed*(.5+3.2*rand(seed+4.));
    gl_Position=vp*vec4(p.x,h,p.y,1.);
    float radius=gl_VertexID%4<2?.035:.14+t*.52;
    gl_PointSize=clamp(radius*params.z/max(1.,gl_Position.w),1.,86.);
    vec3 color=tint;
    for(int j=0;j<8;j++){
      vec2 d=p-lamps[j].xy;
      color+=vec3(.52,.32,.14)*lamps[j].z*max(0.,1.-dot(d,d)*.016);
    }
    rgba=vec4(color,params.y*speed*(1.-t)*(radius<.1?.57:.16));
  }`,`#version 300 es
  precision highp float;
  in vec4 rgba;out vec4 frag;
  void main(){
    vec2 p=gl_PointCoord*2.-1.;
    float f=max(0.,1.-dot(p,p));
    frag=vec4(rgba.rgb,rgba.a*f*f);
  }`);
  const {p,u}=F.mist;
  gl.useProgram(p);gl.bindVertexArray(null);
  gl.uniformMatrix4fv(u.vp,false,G3.VP);
  gl.uniform4fv(u.wakes,stream);gl.uniform4fv(u.lamps,F.lamps);
  gl.uniform3fv(u.tint,th.amb.map((v,i)=>v*1.22+th.lc[i]*.46));
  gl.uniform3f(u.params,F.clock%160,F.wet,gl.drawingBufferHeight);
  gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
  gl.depthMask(false);
  gl.drawArraysInstanced(gl.POINTS,0,F.quality==='Ultra'?144:88,F.emitters);
  gl.depthMask(true);gl.disable(gl.BLEND);
}
