"use strict";
/* VICE MAPS — Cars, traffic, police, pedestrians — and the driving physics they share.

   Part of a set of plain <script> files sharing one global scope. They are NOT
   modules on purpose: ES modules are blocked over file://, and opening
   index.html straight off disk with no build step is the point of this thing.
   Load order is fixed in index.html and matters. */

/* ------------------------------ 4. entities ------------------------------ */
/* EVERY TENTH VEHICLE IN TRAFFIC IS SOMETHING OTHER THAN A CAR.
 *
 * Asked for as a lorry, a bus, an appliance, a patrol car and an ambulance, one
 * in ten. A street of nothing but hatchbacks in nine colours reads as a
 * screensaver; one bus in it reads as a city.
 *
 * COUNTED, NOT ROLLED. "Every tenth" is exactly that — a counter, so ten cars is
 * reliably one of these and not a coin that can come up short six times running.
 * The five are taken in turn for the same reason: a random pick of five over the
 * handful that are on screen at once will happily show three ambulances and no
 * bus, and the point of the feature is the variety.
 *
 * THE SHAPE IS THE VEHICLE. Every one of these is drawn out of the car's own
 * eight corners, so making it longer, wider and taller here is what makes it a
 * bus — see pushLorry and pushBus in js/render3d.js, and the appliance and the
 * van that were already there for the shifts. They are given a real mass with
 * it, because a twelve-tonne bus that shunts like a hatchback is a worse lie
 * than one that looks wrong, and a real top speed, because these things do not
 * keep up with traffic and a city where they do has no texture in it either.
 *
 * The patrol car is the odd one out: it is a car, so it keeps the car's body and
 * takes only the livery. It is ALSO not a pursuer — cops[] is what chases you.
 * This is a patrol car going about its business, which is what most of them are
 * doing most of the time. */
const TRAFFIC_EVERY = 10;
const TRAFFIC_KINDS = [
  { livery: 'lorry',     l: 8.2,  w: 2.45, bh: 3.10, mass: 9,    top: [8, 12],  col: null },
  { livery: 'bus',       l: 10.4, w: 2.55, bh: 3.15, mass: 11,   top: [8, 12],  col: '#c9962f' },
  { livery: 'fire',      l: 7.4,  w: 2.50, bh: 2.70, mass: 8,    top: [9, 13],  col: '#e0301f' },
  { livery: 'police',    l: 4.7,  w: 2.05, bh: 1.50, mass: 1.35, top: [12, 17], col: '#eef1f6' },
  { livery: 'ambulance', l: 6.0,  w: 2.25, bh: 2.55, mass: 4,    top: [10, 15], col: '#f4f6fa' }
];
let trafficSeq = 0, carSeq = 0;
function makeCar(x, y, h, kind) {
  const isCop = kind === 'cop';
  return {
    id: ++carSeq,
    x, y, h, vx: 0, vy: 0, kind,
    w: isCop ? 2.05 : rand(1.85, 2.15),
    l: isCop ? 4.7 : rand(4.1, 4.9),
    hp: 100, maxSpeed: isCop ? TOP_SPEED * .6 : (kind === 'player' ? TOP_SPEED : rand(11, 17)),
    /* The player's engine has to out-pull the drag, or the number on the clock is
       a lie: constant force against linear drag settles at accel/0.32, and at 28
       that is 87 m/s — 315 km/h — so the 360 ceiling was never reachable. At 40
       the CLAMP is what limits top speed, which is what a top speed should be. */
    accel: isCop ? 28 : (kind === 'player' ? 40 : 7),
    turn: isCop ? 2.5 : 2.7,
    color: isCop ? '#f2f4f8' : pick(PAL.carBody),
    /* Markings painted on top of the paint, or null for a car that is just a
       car. Patrol cars carry theirs by kind; the player's is whichever shift
       they are on. */
    livery: isCop ? 'police' : null,
    mass: kind === 'player' ? 3 : isCop ? 1.35 : 1,
    steer: 0, road: true, dead: false, hitCd: 0,
    /* THE 3D BODY — see body3d.js. Height above the terrain, attitude, and the
       rates that carry a tumble through the air. Declared here so every car has
       one shape whichever view is running; in the 2D view TERRAIN is off and
       nothing ever writes to any of them. z starts undefined on purpose: the
       first ground step reads that as "never been placed" and snaps the car to
       whatever the terrain is under it, which is also how a respawn on the far
       side of a valley avoids being launched. */
    z: undefined, vz: 0, pitch: 0, roll: 0, pv: 0, rv: 0,
    air: false, flip: 0, climb: 0, gz: 0,
    bh: isCop ? 1.5 : rand(1.32, 1.58),          // body height, for the cuboid
    // traffic path state
    road_: null, idx: 0, dir: 1, blink: 0
  };
}
/* Applied AFTER makeCar rather than inside it, because it overwrites half of
   what makeCar just decided and reading it interleaved with the defaults would
   hide which of the two won. Callers that want an ordinary car — the police
   shift's quarry, anything spawned for a mission — simply do not call it. */
function serviceVehicle(c) {
  const k = TRAFFIC_KINDS[(trafficSeq / TRAFFIC_EVERY | 0) % TRAFFIC_KINDS.length];
  c.livery = k.livery;
  c.l = k.l; c.w = k.w; c.bh = k.bh;
  c.mass = k.mass;
  c.maxSpeed = rand(k.top[0], k.top[1]);
  if (k.col) c.color = k.col;
  return c;
}
// and the counter that decides. One call per car that joins the traffic.
function nextTrafficCar(c) {
  return (++trafficSeq % TRAFFIC_EVERY === 0) ? serviceVehicle(c) : c;
}

const P = {                       // player + run state
  car: null, cash: 0, score: 0, wanted: 0, cool: 0,
  bustT: 0, dead: false, deadT: 0, spawn: { x: 0, y: 0, h: 0 }, recover: null,
  hitCd: 0, horn: 0
};
let traffic = [], cops = [], peds = [], marks = [], parts = [], blasts = [];
/* A full 180 lays rubber for most of a second, and the arc has to still be there
   when you look back at it. Each mark is its own stroke, so the cap is a frame
   budget as much as a memory one — the draw loop culls to the view to earn it. */
const MAX_MARKS = 760, MARK_LIFE = 9;
const SPIN_SECS = .85;      // how long a committed 180 takes, eased in and out
// full throttle and going nowhere for this long means something has you pinned
const STUCK_SECS = 1.3;
/* fire and chase are the two goals that are not a point you drive to and stop
   at; fare is whoever is waiting on the pavement, riding says they are in the
   car, and rider is that same person kept aside while they are — because a
   passenger has to be put back on the street when the ride ends. */
const MISSION = { state: 'none', pick: null, drop: null, time: 0, reward: 0, done: 0,
                  fire: null, chase: null, fare: null, riding: false, rider: null };

/* WHERE THE OTHER CARS ARE, in buckets, rebuilt once a frame.

   Traffic used to find its neighbours by walking the whole list — and it did it
   from inside the per-car update, so the sweep was every car against every other
   one: 255 cars in daylight is sixty-five thousand distance tests a frame, each
   pair visited twice. Bucketed at 26 m a car looks at the handful actually near
   it, which is what makes both the collisions and the new keep-your-distance
   check affordable at all.

   Rebuilt rather than maintained: cars move every frame, a whole rebuild is one
   pass over the list, and an index that has to be kept correct as cars spawn,
   die and get culled is a bug waiting to happen. */
const TCELL = 26;
const TG = new Map();
const TNEAR = [];
const tkey = (gx, gy) => gx * 8192 + gy;
function gridAdd(t) {
  const k = tkey(Math.floor(t.x / TCELL), Math.floor(t.y / TCELL));
  const a = TG.get(k);
  if (a) a.push(t); else TG.set(k, [t]);
}
function trafficGrid() {
  TG.clear();
  for (let i = 0; i < traffic.length; i++) {
    traffic[i].i = i;                          // pair ordering, so each pair resolves once
    gridAdd(traffic[i]);
  }
}
// the cars in this cell and the eight around it. One shared array — the callers
// read it and are done with it before anything else asks.
function nearTraffic(x, y) {
  TNEAR.length = 0;
  const gx = Math.floor(x / TCELL), gy = Math.floor(y / TCELL);
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
    const a = TG.get(tkey(gx + i, gy + j));
    if (a) for (let n = 0; n < a.length; n++) TNEAR.push(a[n]);
  }
  return TNEAR;
}

/* How much room traffic leaves. GAP_STOP is a car length and a half of hard
   brake; between there and GAP_SEE it lifts off proportionally, so a queue
   settles into a rolling gap instead of the brake/floor-it concertina that
   ends in a shunt. AI_HIT is the closing speed two AI cars have to meet at
   before it counts as a crash — higher than the player's, because nose to tail
   in traffic is the normal state and a kiss at walking pace is not a collision. */
const GAP_STOP = 7, GAP_SEE = 22, AI_HIT = 9;

/* THE EDGE OF THE SCREEN IS WHERE TRAFFIC BEGINS AND ENDS.

   Cars used to live out to 780 m while the view is about 170 m across, so nine
   tenths of them were driving around, crashing and exploding somewhere you could
   never see. They are kept just past the corner of the screen now: TRAFFIC_PAD
   metres beyond the furthest visible point, which is enough that nothing pops
   into existence in frame and little enough that nothing is simulated for no
   reason.

   The radius is a circle around the car, not the screen rectangle, so spinning
   on the spot reveals nothing that was culled — the camera sits at 60% of the
   viewport height and shows more road ahead than behind, and the circle covers
   the far corner in every direction. */
const TRAFFIC_PAD = 150;
const trafficR = () => Math.hypot(VW, VH) / 2 / cam.s + TRAFFIC_PAD;

/* New cars arrive in the band between the edge of the screen and the cull
   radius, biased to the road ahead — you drive INTO traffic, you don't watch it
   materialise in the mirror. `ahead` is the direction to favour; roadPoint takes
   a heading band, so this asks for the far side first and settles for anywhere
   in the ring if that stretch of road has nothing on it. */
function spawnTraffic(n, wide) {
  /* `wide` fills the whole ring, for a standing start: opening a city with every
     car in the outer band means the street you are actually parked on is empty
     until something happens to drive down it. Every top-up after that arrives at
     the edge. */
  const r1 = trafficR() - 4;
  const r0 = wide ? 30 : trafficR() - TRAFFIC_PAD * .7;
  for (let i = 0; i < n; i++) {
    const p = roadPoint(P.car.x, P.car.y, r0, r1, 140) || roadPoint(P.car.x, P.car.y, r0, r1)
           || roadPoint(P.car.x, P.car.y, 30, r1);
    if (!p) continue;
    /* Not on top of one that is already there. roadPoint picks a spot on a way
       without looking, so two cars in the same tick could land on the same metre
       of tarmac — which reads as one car with a shadow, and then as a shunt when
       the overlap resolves. */
    /* Which way along the way, and therefore which way the car FACES. It used to
       be given p.h whichever direction it had been assigned, so half the traffic
       spawned pointing backwards down its own lane and spent its first seconds
       swinging round. */
    const dir = Math.random() < .5 ? 1 : -1;
    const h = dir > 0 ? p.h : p.h + Math.PI;
    const off = laneOffset(p.road);
    const sx = p.x + Math.cos(h + Math.PI / 2) * off;
    const sy = p.y + Math.sin(h + Math.PI / 2) * off;
    let taken = false;
    for (const o of nearTraffic(sx, sy)) if (dist2(o.x, o.y, sx, sy) < 49) { taken = true; break; }
    if (taken) continue;
    const c = nextTrafficCar(makeCar(sx, sy, h, 'traffic'));
    // the spawn point already knows which way it sits on — no search needed
    c.road_ = p.road; c.idx = p.idx; c.dir = dir;
    c.i = traffic.length;
    traffic.push(c);
    // into the grid straight away, or the next car in this same call cannot see
    // it — the grid is only rebuilt once a frame, and a whole rush hour is
    // spawned in one tick
    gridAdd(c);
  }
}
/* ONE TRAFFIC CAR, ON A ROAD, WHEREVER YOU ASK FOR IT.

   spawnTraffic fills the ring around the player and is the wrong tool for the
   police shift, which wants a single car a long way off and wants to know which
   one it got. Same construction — the lane offset, the heading that matches the
   direction of travel, the way and node it starts on — so what comes back is an
   ordinary car that drives like the rest of the traffic, and is one of them. */
function spawnOneCar(minD, maxD) {
  const p = roadPoint(P.car.x, P.car.y, minD, maxD, 140) ||
            roadPoint(P.car.x, P.car.y, minD, maxD);
  if (!p) return null;
  const dir = Math.random() < .5 ? 1 : -1;
  const h = dir > 0 ? p.h : p.h + Math.PI;
  const off = laneOffset(p.road);
  /* NOT nextTrafficCar. The one caller of this is the police shift picking a
     car to chase, and a chase after a bus is not the job that was handed out —
     it also has to be catchable, which a vehicle capped at 12 m/s trivially is
     and an eleven-tonne one is not once it is in front of you. */
  const c = makeCar(p.x + Math.cos(h + Math.PI / 2) * off,
                    p.y + Math.sin(h + Math.PI / 2) * off, h, 'traffic');
  c.road_ = p.road; c.idx = p.idx; c.dir = dir;
  c.i = traffic.length;
  traffic.push(c);
  gridAdd(c);
  return c;
}

// Re-home a car onto some nearby way (used when one runs out of road).
function rehome(c) {
  const p = roadPoint(c.x, c.y, 0, 260, 140) || roadPoint(c.x, c.y, 0, 260) || roadPoint(c.x, c.y, null);
  if (!p) return false;
  const dir = Math.random() < .5 ? 1 : -1;
  const h = dir > 0 ? p.h : p.h + Math.PI;
  const off = laneOffset(p.road);
  c.x = p.x + Math.cos(h + Math.PI / 2) * off;
  c.y = p.y + Math.sin(h + Math.PI / 2) * off;
  c.h = h;
  c.road_ = p.road; c.idx = p.idx; c.dir = dir;
  return true;
}
/* PEDESTRIANS WALK ON THE PAVEMENT, AND THE PAVEMENT IS A ROAD'S EDGE.

   They used to be a random walk: spawned somewhere off a carriageway, given a
   heading, and turned by a random amount every few seconds. The only thing
   keeping them off the tarmac was a rule that reversed them if a step took them
   from off-road to on-road — which does nothing about the far more common case
   of a walk that drifts steadily away from any street at all, and after a minute
   the city had people standing in the middle of car parks, inside courtyards and
   out in open ground, facing nothing.

   So a pedestrian is bound to a way, exactly the way traffic is: it holds the
   road, the node it is walking towards, and which way along. What makes it a
   pavement rather than a lane is one number — the offset is the carriageway's
   half width plus a metre and a half, so they walk just outside the kerb of
   whatever they are on, and a wide boulevard puts them further out than a back
   street without anything having to know which is which.

   AT THE END OF THE WAY THEY TURN ROUND rather than being re-homed. Re-homing is
   a teleport, and a person vanishing from one pavement and appearing on another
   is worse than a person walking back the way they came — which is a thing
   people actually do. The side is flipped at the same time, so they come back
   along the other pavement instead of retracing the same line. */
const PAVE_GAP = 1.5;          // metres beyond the kerb to the middle of the walk

function pedShirt() {
  /* Clothes, not neon. They were picked from the same palette the cars use,
     which is six fluorescent colours, and a person is not a car. */
  return pick(['#3f4a63', '#6b3f3f', '#2f5646', '#5a4a6b', '#7a6a4a', '#40506b',
               '#8a4a55', '#3a3f4a', '#6b5a3f', '#4a6b63']);
}
function pedSkin() {
  return pick(['#f0c9a6', '#d9a878', '#b07d52', '#8a5a38', '#5e3a24', '#f5ddc0']);
}
function makePed(x, y, road, idx, dir, side) {
  return {
    x, y, road, idx, dir, side,
    /* Set when this person is the point of the current job: 'wait' for a fare
       who has flagged you down, 'down' for a casualty. Either way they stop
       walking, because a target that strolls off is a target you cannot reach. */
    hurt: false,
    h: 0, spd: rand(1.0, 1.7),
    shirt: pedShirt(), trews: pedShirt(), skin: pedSkin(),
    // where in the stride they are, so a crowd is not one person copied
    step: Math.random() * Math.PI * 2,
    col: '#ffe36a',                       // the radar dot, which wants to be seen
    t: rand(0, 10), dead: false,
    /* ON THEIR FEET OR NOT. `lie` is how far over they have gone, in radians
       about their own lateral axis: 0 upright, PI/2 flat on the ground, and any
       number in between or beyond while they are in the air. Everything that
       draws a person reads this one angle — see pushPerson — so a casualty who
       is ill and a pedestrian who has just been hit by a van are the same pose
       arrived at two different ways.
       pz is height above the pavement and the pv* are the velocity carrying
       them there, which is only ever non-zero for the second kind. */
    lie: 0, lieV: 0, pz: 0, pvx: 0, pvy: 0, pvz: 0, struck: 0, downT: 0
  };
}
/* KNOCKED OFF THEIR FEET, AND SOMETIMES CLEAN OFF THE GROUND.
 *
 * Asked for as "the pedestrian who gets hit by a car" lying down too, "you can
 * add some flying". So: below a brisk speed they simply fold up where they
 * stand, and above it they are thrown along the way the car was going and
 * tumble while they go. The split is at 9 m/s because that is about 32 km/h —
 * the speed at which being hit by a car stops being a shove and starts being
 * something that picks you up, which is also roughly where the real injury
 * curves turn.
 *
 * They are NOT deleted. A body that vanishes in a puff of sparks the instant it
 * is touched was the old behaviour and it is the thing this replaces: what a
 * street looks like after you have driven through it is part of what driving
 * through it means. They are culled on a timer like everything else. */
const PED_FLY_MIN = 9;               // m/s: the shove/throw threshold
const PED_G = 17;                    // gravity for a body, a shade brisk to read well
const PED_DOWN_SECS = 22;            // how long one stays on the pavement
function knockPed(p, vx, vy, spd) {
  if (p.struck) return false;        // already down; a second wheel over them adds nothing
  p.struck = 1;
  p.hurt = 'down';
  p.downT = PED_DOWN_SECS;
  const s = Math.hypot(vx, vy) || 1;
  const fly = spd > PED_FLY_MIN;
  /* Thrown at a fraction of what hit them, not at all of it: a person is not a
     billiard ball, and most of the energy goes into them rather than into
     moving them. */
  const k = fly ? .40 : .22;
  p.pvx = vx / s * spd * k;
  p.pvy = vy / s * spd * k;
  p.pvz = fly ? 2.0 + Math.min(spd, 30) * .16 : 0;
  // which way they go over, and how fast. A throw tumbles; a shove just folds.
  p.lieV = (fly ? rand(2.6, 4.4) : rand(2.0, 3.0));
  return true;
}
/* One step of being on the floor. Runs in place of the walk, so a body neither
   strolls off nor stands in the road it was knocked into. */
function stepDowned(p, dt) {
  if (p.downT > 0) p.downT -= dt;
  if (p.pz > 0 || p.pvz > 0) {
    p.pvz -= PED_G * dt;
    p.pz += p.pvz * dt;
    p.x += p.pvx * dt; p.y += p.pvy * dt;
    p.lie += p.lieV * dt;
    if (p.pz <= 0) {
      /* Landed. Flat, whichever way round the tumble left them — a body that
         came to rest at forty degrees is a body standing on its head. */
      p.pz = 0; p.pvz = 0; p.lieV = 0;
      p.pvx *= .10; p.pvy *= .10;
      p.lie = Math.PI / 2;
    }
    return;
  }
  if (p.lie < Math.PI / 2) p.lie = Math.min(Math.PI / 2, p.lie + p.lieV * dt);
  // whatever slide is left, bled off fast — tarmac is not ice
  p.x += p.pvx * dt; p.y += p.pvy * dt;
  const damp = Math.pow(.015, dt);
  p.pvx *= damp; p.pvy *= damp;
}
function spawnPeds(n) {
  for (let i = 0; i < n; i++) {
    const p = roadPoint(P.car.x, P.car.y, 40, 400);
    if (!p) continue;
    const side = pick([-1, 1]);
    const dir = Math.random() < .5 ? 1 : -1;
    const q = pedWalkPoint(p.road, p.idx, dir, side);
    peds.push(makePed(q ? q.x : p.x, q ? q.y : p.y, p.road, p.idx, dir, side));
  }
}

/* Where the pavement is, at node `idx` of `r`, on `side`, for someone walking in
   `dir`. Returns the point and the direction of travel, or null if the road has
   gone away under it — which happens: ways are streamed in and out. */
function pedWalkPoint(r, idx, dir, side) {
  if (!r || !r.pts || r.pts.length < 2) return null;
  const i = clamp(idx, 0, r.pts.length - 1);
  const a = r.pts[i];
  /* THE SEGMENT THIS NODE BELONGS TO, taken backwards from the target where
     there is a node behind it and forwards where there is not.

     Clamping the index was the first version and it is wrong at exactly the two
     places every pedestrian eventually reaches: at either end of a way, i - dir
     clamps back to i, the "segment" is a point, its length is zero, and the
     fallback heading of due east was used to place the pavement. So the last
     node of every street put its walkers an arbitrary five metres east of it —
     which on a north-south street is the middle of the carriageway. Three of
     thirty-four were standing in their own road because of it. */
  let j = i - dir, flip = 1;
  if (j < 0 || j >= r.pts.length) { j = i + dir; flip = -1; }
  if (j < 0 || j >= r.pts.length) return null;
  const b = r.pts[j];
  let hx = (a.x - b.x) * flip, hy = (a.y - b.y) * flip;
  const L = Math.hypot(hx, hy);
  if (L < 1e-6) return null;
  hx /= L; hy /= L;
  const off = pedOffset(r);
  // perpendicular, to the side this one walks on
  return { x: a.x - hy * off * side, y: a.y + hx * off * side, hx, hy };
}
const pedOffset = r => (r.w || 6) * .5 + PAVE_GAP;

/* AND THE PAVEMENT IS HELD TO, not merely aimed at.

   Walking towards an offset node keeps them beside the road on a straight, and
   cuts the corner on a bend: the straight line between two pavement points
   either side of a bend passes inside it, and inside a bend is the carriageway.
   So the lateral position is corrected against the segment they are actually on
   — and only when they have ended up ON the tarmac, so a walk down a straight is
   untouched and this costs one projection a frame for the few who need it. */
/* THE WHOLE WAY, NOT THE SEGMENT THEY CAME ALONG. This measured the walker
   against one segment: the one behind them, which is the wrong one at exactly
   the place the correction exists for. Coming into the inside of a bend they
   are still comfortably clear of the segment BEHIND — so it returned "already
   on the pavement" — while standing well inside the carriageway of the one
   ahead. Widening it to both segments at their node fixed most of it and left a
   rarer case behind, which was found by asking WHICH segment a walker in the
   road was actually in: a way with four points and a hairpin in it, walking
   towards node 2 and standing 1.9 m inside segment 0. Being on the pavement of
   your own leg is no comfort when the other leg of the same street runs under
   your feet.
   So every segment of the way is considered, with a bounding-box reject that
   throws out all but the two or three that could possibly matter, and the
   walker is pushed clear of whichever they are actually in. TWICE, because
   stepping out of one leg of a hairpin can land in the other; a third pass
   never fired on any road measured. */
function pedHold(p) {
  const r = p.road;
  if (!r || !r.pts || r.pts.length < 2) return;
  const half = (r.w || 6) * .5, want = pedOffset(r);
  for (let pass = 0; pass < 2; pass++) {
    let bl = Infinity, bx = 0, by = 0, bnx = 0, bny = 0;
    for (let k = 0; k < r.pts.length - 1; k++) {
      const a = r.pts[k], b = r.pts[k + 1];
      // nothing outside the carriageway's own box can be within half of it
      if (p.x < Math.min(a.x, b.x) - half || p.x > Math.max(a.x, b.x) + half ||
          p.y < Math.min(a.y, b.y) - half || p.y > Math.max(a.y, b.y) + half) continue;
      const ex = b.x - a.x, ey = b.y - a.y;
      const L2 = ex * ex + ey * ey;
      if (L2 < 1e-6) continue;
      const t = clamp(((p.x - a.x) * ex + (p.y - a.y) * ey) / L2, 0, 1);
      const cx = a.x + ex * t, cy = a.y + ey * t;
      const lat = Math.hypot(p.x - cx, p.y - cy);
      if (lat >= bl) continue;
      const L = Math.sqrt(L2);
      bl = lat; bx = cx; by = cy;
      bnx = -ey / L; bny = ex / L;                 // perpendicular to the segment
    }
    if (bl >= half) return;                        // clear of every carriageway
    // out to the side they are already nearer, which is the pavement they were on
    const sgn = (p.x - bx) * bnx + (p.y - by) * bny >= 0 ? 1 : -1;
    p.x = bx + bnx * want * sgn;
    p.y = by + bny * want * sgn;
    // counted, so a test can tell a step from a step plus a sideways correction
    p.holds = (p.holds || 0) + 1;
  }
}

function walkPed(p, dt) {
  if(CityFX.crossings&&p.crossing){
    const q=p.crossing,dx=q.x-p.x,dy=q.y-p.y,d=Math.hypot(dx,dy);
    if(d<.3){p.side*=-1;p.crossing=null;return}
    if(nearTraffic(p.x,p.y).some(t=>dist2(t.x,t.y,p.x,p.y)<12))return;
    p.x+=dx*dt*1.9/d;p.y+=dy*dt*1.9/d;p.h=Math.atan2(dy,dx);p.step+=dt*5;return;
  }
  const q = pedWalkPoint(p.road, p.idx, p.dir, p.side);
  if (!q) {                                  // the way was streamed out from under them
    const n = roadPoint(p.x, p.y, 0, 260) || roadPoint(p.x, p.y, 0, 600);
    if (!n) return;
    p.road = n.road; p.idx = n.idx; p.dir = Math.random() < .5 ? 1 : -1;
    return;
  }
  let dx = q.x - p.x, dy = q.y - p.y;
  const d = Math.hypot(dx, dy) || 1e-6;
  if (d < 1.2) {
    const node=CityFX.nodes?.get(cityNodeKey(p.road.pts[p.idx]||q));
    if(MODE3D&&!SOFT3D&&CityFX.crossings&&CityFX.signals&&node&&p.lastCross!==node&&cityRed(node,Math.atan2(q.hy,q.hx))&&hash2(q.x,q.y)<.35){
      p.lastCross=node;p.crossing=pedWalkPoint(p.road,p.idx,p.dir,-p.side);return;
    }
    // arrived at this node: on to the next one, or turn round at the end
    const next = p.idx + p.dir;
    if (next < 0 || next >= p.road.pts.length) {
      p.dir = -p.dir;
      p.side = -p.side;                      // back along the other pavement
      p.idx = clamp(p.idx + p.dir, 0, p.road.pts.length - 1);
    } else p.idx = next;
    return;
  }
  /* AND THEY DO NOT WALK THROUGH BUILDINGS. A pavement offset from a centreline
     is right nearly everywhere and wrong where a footprint has been mapped over
     the verge, so the far side is tried before giving up — which is what a person
     would do, and costs one lookup on the frame it happens. */
  const step = p.spd * dt;
  const nx = p.x + dx / d * step, ny = p.y + dy / d * step;
  if (typeof solidAt === 'function' && solidAt(nx, ny)) { p.side = -p.side; return; }
  p.x = nx; p.y = ny;
  pedHold(p);
  p.h = Math.atan2(dy, dx);
  // the stride, at about two paces a second at walking pace
  p.step += step * 2.6;
}
// Returns false when there is nowhere to put a unit, so callers can stop asking.
function spawnCop() {
  /* Widening bands, never "anywhere". The old fallback was roadPoint(x, y, null)
     — a random road in the whole world — which in an 18 km city puts the unit
     kilometres away, and the 700 m cull above deletes it on the next frame. It
     looked like it worked only because the top-up ran sixty times a second and
     eventually rolled a near one; rate-limiting that top-up made a latent bug
     visible. Every band here is inside the cull radius. */
  const p = roadPoint(P.car.x, P.car.y, 150, 320) ||
            roadPoint(P.car.x, P.car.y, 90, 480) ||
            roadPoint(P.car.x, P.car.y, 40, 660);
  if (!p) return false;
  cops.push(makeCar(p.x, p.y, p.h, 'cop'));
  return true;
}
/* Top the pursuit up to the wanted level, never looping forever if spawning
   fails. Returns whether it managed to fill, so the caller can back off from a
   search that is not going to succeed rather than repeat it every frame. */
function stockCops(target) {
  let guard = 8;
  while (cops.length < target && guard-- > 0) { if (!spawnCop()) return false; }
  return true;
}

/* ------------------------------ 5. physics ------------------------------ */
/* Off the road without the perk. Constant engine force against linear drag
   settles at accel/drag, so 40/9.5 is about 4.2 m/s — the ceiling is a shade
   above that so the number on the clock is one the car genuinely reaches
   rather than an asymptote it creeps towards, same argument as the top speed. */
/* Whether the PLAYER's steering flips when the car is going backwards, the way a
   real one does. Declared here rather than in io.js, which is where it is set
   from: drive() reads it, entities.js loads first, and a test that calls drive()
   without ever touching the settings must not find it in a temporal dead zone.
   Off by default — see the long note at the bottom of drive(). */
let REV_REAL = false;
const STRAY_DRAG = 9.5;
const STRAY_TOP = 4.5;              // ≈16 km/h
const STRAY_TOL = 10;               // metres of slack before any of it applies

/* WHICH SIDE OF THE WHITE LINE A CAR BELONGS ON.

   Every way in this world is a centreline, and traffic drove straight down it —
   so two cars going opposite ways along the same street occupied the same metre
   of tarmac and passed through each other, and a street with cars on it looked
   like a single file down the middle rather than like a road.

   A quarter of the width puts a car in the middle of its own half: 2 m on a
   residential street, 2.75 on a secondary, 4.25 on a motorway. Clamped at both
   ends — a 5 m service road has no room for a full offset and a motorway does
   not need one that wide, since this is one lane each way however many are
   painted on.

   RIGHT IS h + π/2 in this coordinate system, where +y is south: heading east
   at h = 0, that is (0, 1), which is south, which is the driver's right. Traffic
   here drives on the right, like the city it is modelled on. Cars travelling the
   other way along the same centreline compute their own right from their own
   heading and land on the opposite side, which is what makes the two streams
   appear without anything having to arrange them. */
const laneOffset = r => clamp(((r && r.w) || 8) * .25, 1.2, 3.5);
/* Back towards the tarmac you left. This fights the very drag that makes the
   crawl — the pull goes into world velocity, and the next frame decomposes it
   and damps it again at 6.5 sideways — so it has to be a good deal larger than
   the speed it is trying to produce. At 20 it settles around 3 m/s of drift
   back towards the road, which reads as the car leaning that way rather than
   being yanked. At 7 it moved the car two metres in five seconds, which is
   indistinguishable from not being there at all. */
function drive(c, throttle, brake, steerIn, hand, dt) {
  /* AIRBORNE. Everything in this function below this line is about tyres on
     tarmac — grip, drag, the kerb pull, the off-road crawl — and there are no
     tyres on anything. body3d.js takes the whole step instead. */
  /* Returning the SAME SHAPE as the bottom of this function, because the caller
     reads it — `P.slip = v.vl` in game.js. A bare `return` here type-errored on
     the first frame of every jump, which is a crash you only meet once there is
     something to jump off. */
  if (TERRAIN && c.air) {
    flyCar(c, throttle, brake, steerIn, dt);
    const fc = Math.cos(c.h), fs = Math.sin(c.h);
    return { vf: c.vx * fc + c.vy * fs, vl: -c.vx * fs + c.vy * fc };
  }
  /* ON ITS ROOF. The controls are disconnected until it rights itself, and what
     is left is a car sliding on its own bodywork — which is the extra drag added
     below, not a separate model. */
  const flipped = TERRAIN && c.flip > 0;
  if (flipped) {
    c.flip -= dt;
    if (c.flip <= 0) c.flip = 0;
    throttle = false; brake = false; steerIn = 0; hand = false;
  }

  const cs = Math.cos(c.h), sn = Math.sin(c.h);
  // decompose velocity into forward / lateral against the car's heading
  let vf = c.vx * cs + c.vy * sn;
  let vl = -c.vx * sn + c.vy * cs;

  c.road = onRoad(c.x, c.y);
  /* THE ROAD IS THE GAME, unless you're a supporter. Off the tarmac the car
     drops to walking pace and leans back towards it. GHOST lifts that and the
     building collision with it — that pair is the whole perk.

     Three guards on this, and each one is load-bearing:
     · the player only. Traffic and police share drive(), and a cop that crawls
       the moment it leaves the road cannot follow you across a car park, which
       makes a five-star chase a farce. Same reason `hand` and the tyre-mark
       threshold are already player-only.
     · not while GHOST is on, obviously.
     · and only where we actually KNOW there is no road — see roadDataHere().
       Ground that simply hasn't streamed yet must stay fast, or this rebuilds
       the frontier-crawl bug by hand. */
  /* How far the nearest tarmac is, when it might matter. It used to aim a pull
     back towards the road as well; now it only decides whether this is genuinely
     off-road or a metre of disagreement between the mask and the drawn width. */
  /* AND AN APPLIANCE IS ALLOWED OFF THE ROAD. Reported from play: on the fire
     shift the car crawls as you close on the burning building, and it should
     not. A fire is not on a street — it is a building, and the last thirty
     metres to one are a forecourt, a yard or a verge. c.offroad is set by the
     shift, the same way the livery, the body and the mass are, so drive() needs
     to know nothing about jobs. */
  const maybeStray = c.kind === 'player' && !GHOST && !c.offroad &&
                     !onTarmac(c.x, c.y) && roadDataHere(c.x, c.y);
  const near = maybeStray ? nearestRoadDir(c.x, c.y) : null;
  /* The tolerance is the important part. The mask is 8 m cells stamped along
     centrelines, and the roads are DRAWN from the same widths — but the two do
     not agree to the metre, and a single cell of disagreement used to be free
     and is now a car stopped dead on tarmac. Anything within a cell or so of
     paved ground is treated as on it. False negatives here cost nothing; false
     positives look like a broken game. */
  const stray = maybeStray && (!near || near.d > STRAY_TOL);
  const grip = c.road ? 1 : .58;
  // a wrecked car limps — the player's own top speed stays honest
  const wear = c.kind === 'player' ? 1 : lerp(.32, 1, clamp(c.hp / 100, 0, 1));
  const top = stray ? STRAY_TOP : c.maxSpeed * grip * wear;

  /* INERTIA. Nothing in a car happens the instant you ask for it: the engine
     takes a moment to come on song and a moment to fall off it, and the brakes
     bite rather than grab. Torque used to appear and vanish on the same frame as
     the button, which is what made the car feel like it was being dragged around
     rather than driven. These are first-order lags, so they cost one number each
     and the car still reaches exactly the same top speed. */
  c.gasT = c.gasT || 0; c.brakeT = c.brakeT || 0;
  c.gasT += ((throttle ? 1 : 0) - c.gasT) * decay(throttle ? 5.5 : 8, dt);
  c.brakeT += ((brake ? 1 : 0) - c.brakeT) * decay(brake ? 11 : 14, dt);

  const wet=CityFX.wetGrip&&c.road?CityFX.wet:0;
  c.braking=brake&&vf>.8;c.backing=vf<-.8;
  c.spinAngle=((c.spinAngle||0)+vf*dt/.315)%(2*Math.PI);
  const ax=clamp((vf-(c.lastForward??vf))/dt,-14,14);
  c.lastForward=vf;
  const pitchTarget=CityFX.suspension&&!c.air?ax*.0032:0;
  c.springV=((c.springV||0)+(pitchTarget-(c.dip||0))*105*dt)*Math.exp(-12*dt);
  c.dip=(c.dip||0)+c.springV*dt;
  c.lean=lerp(c.lean||0,CityFX.suspension&&!c.air?clamp(c.steer*vf*.003,-.075,.075):0,decay(6,dt));
  const sim=CityFX.simDrive&&c.kind==='player';
  // Constant engine force against linear drag, with a hard ceiling. The old model
  // faded the engine out as (1 - v/top) while drag kept pulling, so top speed was
  // an asymptote you could never actually reach — 46 m/s on paper, 38 in practice.
  if (c.gasT > .002) vf += (sim?9.4:c.accel) * (1-.18*wet) * dt * c.gasT * (vf < 0 ? 2.2 : 1);
  if (c.brakeT > .002) vf -= (sim?(vf>.8?12:4):(vf > .8 ? c.accel * 1.9 : c.accel * .55)) * (1-.26*wet) * dt * c.brakeT;
  if (!throttle && !brake) vf -= vf * decay(.9, dt);                 // engine braking

  vf -= vf * decay(c.road ? (sim?.06+.00055*Math.abs(vf):.32) : stray ? STRAY_DRAG : 1.5, dt);   // drag / rough ground
  if (hand) vf -= vf * decay(.5, dt);        // a locked rear axle scrubs speed
  if (flipped) vf -= vf * decay(3.4, dt);    // bodywork on tarmac is not a tyre

  /* THE HILL. Gravity's component along the road: it takes speed away climbing
     and gives it back descending, which is the whole reason a hill is worth
     driving over rather than looking at. It applies with the engine off and at a
     standstill too, so leaving the car on a grade rolls it down one.

     The ceiling lifts downhill rather than staying put. Clamping a descent to
     the same top speed as the flat means the hill you can see is steep produces
     a speedometer that does not move, which reads as the slope not being
     modelled at all — and a fifth over, bled straight back off by drag at the
     bottom, is exactly what a real car does. */
  let topK = 1;
  if (TERRAIN) {
    const g = terrainGrad(c.x, c.y);
    const fall = -(g.gx * cs + g.gy * sn);     // positive when the ground drops ahead
    vf += fall * SLOPE_G * dt;
    topK += clamp(fall, 0, .35) * 1.2;
  }
  vf = clamp(vf, -top * .45, top * topK);                       // maxSpeed means maxSpeed

  /* Lateral grip: the handbrake lets the back end go, which is half of a drift.
     Through a committed 180 it is released almost entirely, so the car keeps the
     momentum it went in with and travels its original line while the nose comes
     round — that is the difference between a drift and a pirouette. */
  const lat = c.spin ? .3 : hand ? 1.7 : (c.road ? 9.5*(1-.38*wet) : 6.5);
  vl -= vl * decay(lat, dt);

  const spd = Math.abs(vf);
  const rolling = clamp(spd / 4.5, 0, 1);      // nothing pivots from a standstill

  /* Steering normally fades with speed, down to a third of its authority. Held,
     it stops fading — the rear is unloaded, so the nose still bites — but it is
     deliberately NOT boosted beyond that: the 180 below is what comes round, and
     stacking a boost on top of it just means holding the button spins you like a
     top instead of giving you the half turn you asked for. What the handbrake
     buys you here is the slide, and the freedom to hold one through a bend. */
  const auth = hand ? .92 : lerp(1, .34, clamp(spd / 30, 0, 1));
  /* The wheels take a moment to come round, and a moment to straighten. This is
     what makes a car feel like it has a nose: steerIn went straight into the
     heading before, so the car changed direction on the exact frame you touched
     the key and snapped back the frame you let go. Faster to straighten than to
     turn, the way a real rack self-centres. c.steer was already on every car and
     had never been used for anything. */
  c.steer += (steerIn - c.steer) * decay(Math.abs(steerIn) > Math.abs(c.steer) ? 7 : 11, dt);
  const yaw = c.steer * c.turn * auth * rolling * (sim?clamp(13/Math.max(1,Math.abs(vf)),.24,1):1);

  /* REVERSING, AND WHOSE IDEA OF IT.
   *
   * A real car reversing rotates the other way: heading rate is (v/L)·tan δ, and
   * v is negative, so turning the wheel left swings the nose right. That is what
   * this did for everybody, and it is correct — and it is also the single most
   * complained-about thing in every driving game that does it, because a thumb
   * on a stick is not a pair of hands on a wheel. Reported here as exactly that:
   * "when I put it back and side, the side should be inverted".
   *
   * So the player gets the stick taken literally by default — back-and-left
   * reverses to the left — and REV_REAL puts the car's own physics back for
   * anyone who wants it. AI cars are never asked: they steer towards a target by
   * computing an angle, and an angle that lies to them is a cop reversing into a
   * wall it was trying to avoid.
   *
   * A DRIFT IS STILL NOT REVERSING, whichever way round it is set. vf goes
   * negative as the heading swings past 90° in a 180, and inverting there made
   * the car rotate back and fight its own spin exactly halfway through it. */
  const backwards = !hand && vf < -.5;
  const flipSteer = backwards && (c.kind !== 'player' || REV_REAL);
  c.h += yaw * dt * (flipSteer ? -1 : 1);

  /* THE TURN. Once armed, the heading is driven straight to its target angle on
     a smoothstep — eased in and eased out, so it loads up, whips through the
     middle and settles rather than snapping to a stop. Driving the angle rather
     than applying a torque is what makes it land on the number exactly, every
     time, instead of depending on how long you happened to hold the button. */
  if (c.spin) {
    c.spin.t += dt;
    const u = clamp(c.spin.t / c.spin.secs, 0, 1);
    c.h = c.spin.from + c.spin.dir * c.spin.rad * (u * u * (3 - 2 * u));
    if (u >= 1) c.spin = null;
  }

  const cs2 = Math.cos(c.h), sn2 = Math.sin(c.h);
  c.vx = cs2 * vf - sn2 * vl;
  c.vy = sn2 * vf + cs2 * vl;

  /* THE KERB PULL IS GONE. It leaned the car back across towards the nearest
     road whenever it was off the tarmac, on the argument that a crawl with
     nothing pulling you back reads as a car that has simply stopped working.
     Reported from play as the opposite: "fix the side moving effect any time the
     car crawls" — being dragged sideways while already down to walking pace is
     not a car that wants the road, it is a car that will not go where it is
     pointed, and it is worst in exactly the place you most need control, which
     is threading between two buildings towards something. The crawl itself
     stays; the steering is yours. */

  /* WHERE THE BODY WAS BEFORE THIS STEP. buildingCollide needs somewhere to put
     a car back to when both walls of a gap are pushing it out at once, and the
     only place that is certainly clear is the place it came from. */
  c.px = c.x; c.py = c.y;
  c.x += c.vx * dt; c.y += c.vy * dt;

  /* And now the vertical half of the step: what height the wheels are at, which
     way the body is leaning, and whether that last crest just launched it. */
  if (TERRAIN) groundCar(c, throttle, brake, dt);

  /* Tyre lines. The old threshold wanted 5.5 m/s of lateral slip — more than the
     old handbrake could ever produce, so a drift laid no rubber at all. Held, the
     rear is being dragged from the moment the tail steps out, so it marks; and a
     committed 180 marks for its whole arc regardless, because that arc IS the
     manoeuvre and it should be there on the road behind you afterwards. */
  /* Traffic and police keep the old, much higher slip threshold. Dropping it to
     2.6 for everyone meant a five-star scrum had thirty cars laying rubber at
     once, which filled the buffer with other people's skids and cost half the
     frame rate. Your own drift is the thing worth drawing. */
  const slipMark = c.kind === 'player' ? 2.6 : 5.5;
  if ((c.spin || (spd > 3 && ((hand && c.kind === 'player') || Math.abs(vl) > slipMark))) &&
      marks.length < MAX_MARKS) {
    marks.push({ x: c.x, y: c.y, h: c.h, w: c.w, life: MARK_LIFE });
    // rubber smoke off the rear, drifting out along the slide
    if (c.kind === 'player' && parts.length < 300 && Math.random() < .42) {
      const life = rand(.55, 1.15);
      parts.push({ x: c.x - Math.cos(c.h) * c.l * .4 + rand(-.7, .7),
                   y: c.y - Math.sin(c.h) * c.l * .4 + rand(-.7, .7),
                   vx: -Math.sin(c.h) * vl * .1 + rand(-1, 1),
                   vy: Math.cos(c.h) * vl * .1 + rand(-1, 1),
                   life, life0: life, r: rand(.55, 1.1), soft: true, col: '#cdc6d6' });
    }
  }
  return { vf, vl };
}

/* Keep entities inside the fetched patch of world. Returns whether it actually
   had to clamp, because being held here is indistinguishable from being broken:
   the throttle is down, the speedo reads walking pace, and there is nothing in
   front of the car to explain it. The caller says so out loud. */
function fence(c) {
  const m = 25;
  let hit = false;
  if (c.x < W.minX + m) { c.x = W.minX + m; c.vx = Math.abs(c.vx) * .3; hit = true; }
  if (c.x > W.maxX - m) { c.x = W.maxX - m; c.vx = -Math.abs(c.vx) * .3; hit = true; }
  if (c.y < W.minY + m) { c.y = W.minY + m; c.vy = Math.abs(c.vy) * .3; hit = true; }
  if (c.y > W.maxY - m) { c.y = W.maxY - m; c.vy = -Math.abs(c.vy) * .3; hit = true; }
  return hit;
}

/* Is this spot inside a building you would actually hit? Bucketed, so it costs a
   couple of point tests — the drive-through landmarks and archways don't count,
   since driving into one of those is the whole idea. */
function solidAt(x, y) {
  const arr = W.buckets.get(Math.floor(x / W.bcell) + ',' + Math.floor(y / W.bcell));
  if (!arr) return false;
  for (const bi of arr) {
    const b = W.buildings[bi];
    if (b && !b.passable && pointInPoly(b.pts, x, y)) return true;
  }
  return false;
}

function pointInPoly(pts, x, y) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x, yi = pts[i].y, xj = pts[j].x, yj = pts[j].y;
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function nearestEdge(pts, x, y) {
  let bx = 0, by = 0, bd = Infinity;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const ax = pts[j].x, ay = pts[j].y, ex = pts[i].x - ax, ey = pts[i].y - ay;
    const L = ex * ex + ey * ey || 1e-6;
    let t = ((x - ax) * ex + (y - ay) * ey) / L; t = clamp(t, 0, 1);
    const px = ax + ex * t, py = ay + ey * t;
    const d = dist2(px, py, x, y);
    if (d < bd) { bd = d; bx = px; by = py; }
  }
  return { x: bx, y: by, d: Math.sqrt(bd) };
}

/* A CAR IS A BODY, NOT A POINT — which is the whole of the "you can drive
 * between two buildings" report, and the whole of the wedge that follows it.
 *
 * This tested ONE point, the centre of the car, and returned on the first
 * building it found it inside. Two things fell out of that, and they are the same
 * bug seen from either end:
 *
 *   A 2 m wide car whose CENTRE is in a 1.2 m gap is inside neither footprint, so
 *   it drove down the gap with a metre of bodywork buried in the wall on each
 *   side. That is the picture that was reported.
 *
 *   And when the centre did cross a wall, it was pushed out of that building —
 *   often straight into the one opposite, which was never consulted because the
 *   function had already returned. Next frame the other one pushed it back. That
 *   is the wedge, and no amount of throttle gets you out of it because both
 *   walls are winning.
 *
 * So: eight samples around the car's own rectangle in its own heading frame, all
 * the overlapping buildings gathered once, and the deepest penetration resolved.
 * If a second push OPPOSES the first — which is exactly what a gap narrower than
 * the car produces, and nothing else does — the car is put back where it started
 * the step and stopped. A gap you cannot fit through is a wall, not a corridor,
 * and that is true for the police and the traffic as well because they all come
 * through here.
 *
 * PUT BACK ONLY IF THERE IS SOMEWHERE TO PUT IT. If the pre-step position is
 * itself buried — a car that spawned inside a footprint, or one shoved in by a
 * blast — restoring it would be a life sentence. Then the deepest push is
 * applied instead and the car works its way out, which is what UNSTICK in
 * game.js is for. */
const BODY_PTS = [[.5, .5], [.5, -.5], [-.5, .5], [-.5, -.5],
                  [.5, 0], [-.5, 0], [0, .5], [0, -.5]];
const BLD_SKIN = 0.06;          // a few centimetres of daylight, so it is not re-inside next frame
const BLD_CAND = [];            // scratch: the buildings a body can currently reach
function buildingsNear(x, y, r) {
  BLD_CAND.length = 0;
  const k0x = Math.floor((x - r) / W.bcell), k1x = Math.floor((x + r) / W.bcell);
  const k0y = Math.floor((y - r) / W.bcell), k1y = Math.floor((y + r) / W.bcell);
  for (let kx = k0x; kx <= k1x; kx++) for (let ky = k0y; ky <= k1y; ky++) {
    const arr = W.buckets.get(kx + ',' + ky); if (!arr) continue;
    for (const bi of arr) {
      const b = W.buildings[bi];
      // a road runs through it: tunnel or archway. And the null guard matters —
      // something can empty W.buildings without clearing the hash, and this runs
      // inside the physics loop
      if (!b || b.passable) continue;
      if (x + r < b.bb.x0 || x - r > b.bb.x1 || y + r < b.bb.y0 || y - r > b.bb.y1) continue;
      if (BLD_CAND.indexOf(b) < 0) BLD_CAND.push(b);
    }
  }
  return BLD_CAND;
}
// is any part of this car's body inside a wall, with the body put at x,y?
function bodyBuried(c, x, y, cands) {
  const cs = Math.cos(c.h), sn = Math.sin(c.h);
  for (const [fx, fy] of BODY_PTS) {
    const ox = fx * c.l, oy = fy * c.w;
    const px = x + cs * ox - sn * oy, py = y + sn * ox + cs * oy;
    for (const b of cands) {
      if (px < b.bb.x0 || px > b.bb.x1 || py < b.bb.y0 || py > b.bb.y1) continue;
      if (pointInPoly(b.pts, px, py)) return true;
    }
  }
  return false;
}
function buildingCollide(c) {
  c.wall = false;              // touching one THIS step: see the wedge clock in game.js
  const reach = Math.hypot(c.l, c.w) * .5 + 1;
  const cands = buildingsNear(c.x, c.y, reach);
  if (!cands.length) return 0;
  /* The candidate list is shared scratch and bodyBuried() below re-walks it, so
     it is copied the moment there is anything to resolve — cheap, and only on
     the frames where a car is actually touching something. */
  const cs = Math.cos(c.h), sn = Math.sin(c.h);
  let bx = 0, by = 0, deep = 0;              // the deepest push, and how deep
  for (const [fx, fy] of BODY_PTS) {
    const ox = fx * c.l, oy = fy * c.w;
    const px = c.x + cs * ox - sn * oy, py = c.y + sn * ox + cs * oy;
    for (const b of cands) {
      if (px < b.bb.x0 || px > b.bb.x1 || py < b.bb.y0 || py > b.bb.y1) continue;
      if (!pointInPoly(b.pts, px, py)) continue;
      const e = nearestEdge(b.pts, px, py);
      // out of the wall: from the sample towards the nearest edge, and past it
      let nx = e.x - px, ny = e.y - py;
      const nl = Math.hypot(nx, ny) || 1e-6;
      nx /= nl; ny /= nl;
      const push = nl + BLD_SKIN;
      if (push > deep) { deep = push; bx = nx; by = ny; }
      break;                                  // one wall per sample is enough
    }
  }
  if (!deep) return 0;
  c.wall = true;
  const cands2 = cands.slice();
  const hit = Math.hypot(c.vx, c.vy);
  const rx = c.x + bx * deep, ry = c.y + by * deep;
  /* AND THEN ASK WHETHER THAT ACTUALLY FIXED ANYTHING.
   *
   * This is the whole of "a gap narrower than the car is a wall", and it took
   * two goes to get right. The first version compared the pushes against each
   * other and called it squeezed when two of them opposed — which is true of a
   * car sitting exactly in the middle of a slot, and false of one hugging the
   * left-hand block. That one touches ONE wall per frame, gets pushed right into
   * the other, touches that one next frame, gets pushed back — and threads the
   * gap sideways while its forward speed is never once cancelled, because
   * neither push has a forward component. It went twenty metres down a 1.2 m
   * slot with the assertion watching.
   *
   * So the test is not "do these two pushes disagree" but "is the place this
   * push leads to any better" — which is exact, needs no threshold, and is one
   * more sweep of the same eight points on the frames where a car is touching
   * something at all. If the resolved position is buried too, there is nowhere
   * to go: back where it came from, and stopped. */
  if (bodyBuried(c, rx, ry, cands2)) {
    if (c.px !== undefined && !bodyBuried(c, c.px, c.py, cands2)) { c.x = c.px; c.y = c.py; }
    else { c.x = rx; c.y = ry; }              // already buried when it got here: work out
    c.vx = c.vy = 0;
    return hit;
  }
  c.x = rx; c.y = ry;
  const into = -(c.vx * bx + c.vy * by);      // closing speed into the wall
  if (into > 0) {
    // cancel the closing speed, plus a little bounce, along the wall's normal
    c.vx += bx * into * 1.5; c.vy += by * into * 1.5;
    return into;
  }
  return 0;
}

/* Impact speed into health lost. Gentle nudges are ignored, or cars idling into
   each other in slow traffic would grind themselves to death. The short cooldown
   is because updateTraffic visits each pair twice a frame. */
function damageCar(c, rel) {
  if (!c || c.dead || rel < 5.5 || c.hitCd > 0) return 0;
  const dmg = clamp((rel - 5.5) * 1.5, 0, 60);
  c.hp -= dmg;
  c.hitCd = .35;
  return dmg;
}

/* Orange going-up-in-flames, plus a blast that hurts whatever is stood too close.
   Nothing in here explodes anything directly: it only deals damage, and the normal
   per-frame health check turns any neighbour it flattens into its own explosion on
   the next frame. That's what makes chains work without recursion. */
function explode(x, y) {
  blasts.push({ x, y, r: 3, life: .55, max: 16 });
  for (let i = 0; i < 26; i++) {
    const a = rand(0, TAU), s = rand(4, 30);
    parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s,
      life: rand(.35, 1.1), r: rand(.3, 1.1),
      col: pick(['#ff8a2a', '#ff7418', '#ffa347', '#ff5a1f', '#ff9130', '#ffd06a']) });
  }
  for (let i = 0; i < 10; i++) {      // smoke, slower and darker
    const a = rand(0, TAU), s = rand(1, 7);
    parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s,
      life: rand(.8, 1.8), r: rand(.8, 2), col: '#4a4048' });
  }
  SFX.boom(earshot(x, y));
  cam.shake = Math.min(1, cam.shake + clamp(90 / (10 + dist(x, y, P.car.x, P.car.y)), 0, .8));

  // the blast itself — everything nearby, the player included
  const R = 15;
  for (const o of traffic) hurtByBlast(o, x, y, R);
  for (const o of cops) hurtByBlast(o, x, y, R);
  const pd = dist(P.car.x, P.car.y, x, y);
  if (pd < R && !P.dead) {
    hurtPlayer((1 - pd / R) * BLAST_MAX, 'blast');
    if (P.car.hp <= 0) { P.car.hp = 0; wasted(); }
  }
}
function hurtByBlast(o, x, y, R) {
  if (o.dead) return;
  const d = dist(o.x, o.y, x, y);
  if (d < R) o.hp -= (1 - d / R) * 55;
}

// wrecked cars burn; a wisp now and then so the speed drop reads as damage
function smoke(c) {
  parts.push({ x: c.x + rand(-1, 1), y: c.y + rand(-1, 1), vx: rand(-1.5, 1.5), vy: rand(-1.5, 1.5),
    life: rand(.5, 1.1), r: rand(.35, .8), col: c.hp < 22 ? '#3a3238' : '#565060' });
}

// Health hit zero: blow it up and let the list filters drop it.
let WRECKS = 0;                           // how many cars have gone up, ever
function wreck(c) {
  if (c.dead) return;
  c.dead = true;
  WRECKS++;
  explode(c.x, c.y);
}

// One place that decides whether a car is still with us, run once per car per frame.
function checkWreck(c, dt) {
  c.hitCd -= dt;
  if (c.dead) return;
  if (c.hp <= 0) { wreck(c); return; }
  if (c.hp < 45) { c.smokeT = (c.smokeT || 0) - dt; if (c.smokeT <= 0) { c.smokeT = rand(.05, .18); smoke(c); } }
}

/* Two cars pushed apart, and the momentum swapped between them.

   MASS is what stops you getting pinned. The exchange used to be symmetric, so
   driving into a stopped car you gained accel*dt each frame and gave 0.78 of the
   closing speed straight back — that settles at a crawl and holds there, which
   is being stuck behind a car you ought to be able to shove aside. Traffic
   panic-brakes near a wanted player, so it is often stopped dead in the way.
   The player is simply heavier: it keeps most of its speed and the other car
   takes the shove. Between two AI cars the masses are equal and this is exactly
   the old behaviour. */
/* CARRIED ON THE CAR RATHER THAN LOOKED UP BY KIND, because the player's mass is
   no longer one number: a fire appliance is fourteen tonnes against a hatchback's
   one and a half, and it has to shove like it. setJob writes it, makeCar gives
   everything a default, and this stays one property read in the hottest loop in
   the game. */
const massOf = c => c.mass || 1;
/* WHERE TWO CARS ACTUALLY TOUCH.

   This was a circle: contact when the centres came within (la + lb) * 0.34,
   about 3.06 m for two ordinary cars. A car in this game is 4.5 m long and 2 m
   wide, and a single radius cannot describe that shape — it is wrong in both
   directions at once, and it was reported as the sideways one:

     SIDE BY SIDE two cars touch when their centres are 2.0 m apart, so a 3.06 m
     circle fires with a clear metre of daylight between them. That is "cars do
     not hit each other visually but the hit happens".

     NOSE TO TAIL they touch at 4.5 m, so the same circle does not fire until
     they have driven a metre and a half into each other.

   Shrinking the radius, which is what was asked for, fixes the first and makes
   the second worse. So the test is the shape instead: two oriented rectangles,
   by the separating axis theorem — four axes, the two cars' own — which is
   exact for boxes and about forty arithmetic operations. It also hands back a
   BETTER NORMAL than the centre-to-centre one the circle used: a car clipped
   down its flank is now pushed sideways rather than diagonally away from the
   other car's middle. */
function obbHit(a, b) {
  const ca = Math.cos(a.h), sa = Math.sin(a.h);
  const cb = Math.cos(b.h), sb = Math.sin(b.h);
  const dx = b.x - a.x, dy = b.y - a.y;
  const al = a.l * .5, aw = a.w * .5, bl = b.l * .5, bw = b.w * .5;
  let over = Infinity, nx = 0, ny = 0;
  /* Only four axes, not eight: a rectangle's two edge normals are its own
     forward and its own right, and the second pair is the same two vectors
     negated, which project identically. */
  const axes = [ca, sa, -sa, ca, cb, sb, -sb, cb];
  for (let i = 0; i < 8; i += 2) {
    const ux = axes[i], uy = axes[i + 1];
    // how far each box reaches along this axis
    const ra = Math.abs(ca * ux + sa * uy) * al + Math.abs(-sa * ux + ca * uy) * aw;
    const rb = Math.abs(cb * ux + sb * uy) * bl + Math.abs(-sb * ux + cb * uy) * bw;
    const sep = dx * ux + dy * uy;
    const o = ra + rb - Math.abs(sep);
    if (o <= 0) return null;             // a gap on this axis: no contact at all
    if (o < over) {
      over = o;
      // pointing from a towards b, so the push separates them
      const sgn = sep < 0 ? -1 : 1;
      nx = ux * sgn; ny = uy * sgn;
    }
  }
  return { nx, ny, over };
}

function carsCollide(a, b) {
  /* A cheap reject first. Nothing can touch beyond the sum of the two
     half-diagonals, and most pairs the grid hands over are nowhere near. */
  const dx = b.x - a.x, dy = b.y - a.y;
  const d2 = dx * dx + dy * dy;
  const reach = (Math.hypot(a.l, a.w) + Math.hypot(b.l, b.w)) * .5;
  if (d2 > reach * reach || d2 < 1e-6) return 0;
  const hit = obbHit(a, b);
  if (!hit) return 0;
  const nx = hit.nx, ny = hit.ny;
  const ia = 1 / massOf(a), ib = 1 / massOf(b), inv = ia + ib;
  // the lighter car is moved further out of the overlap
  const over = hit.over;
  a.x -= nx * over * (ia / inv); a.y -= ny * over * (ia / inv);
  b.x += nx * over * (ib / inv); b.y += ny * over * (ib / inv);
  const rel = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
  if (rel <= 0) return 0;
  // 1.56 keeps equal-mass impacts identical to the old flat .78
  const j = rel * 1.56 / inv;
  a.vx -= nx * j * ia; a.vy -= ny * j * ia;
  b.vx += nx * j * ib; b.vy += ny * j * ib;
  return rel;
}
