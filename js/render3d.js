"use strict";
/* VICE MAPS — The same city, from behind the car.

   Part of a set of plain <script> files sharing one global scope. They are NOT
   modules on purpose: ES modules are blocked over file://, and opening
   index.html straight off disk with no build step is the point of this thing.
   Load order is fixed in index.html and matters — this one comes last of the
   renderers, because it owns render() and toScreen() and dispatches to the 2D
   pair by name.

   BOTH VIEWS SHIP. This does not replace render.js; the button in the corner
   picks one. That decision costs a dispatcher and buys three things worth more
   than it: the top-down game keeps working exactly as it did on machines with no
   WebGL2, every 2D test in the suite stays meaningful, and a bug can be bisected
   by pressing a button rather than by checking out a different branch.

   WHAT IS SHARED AND WHAT IS NOT. The world, the physics, the missions, the
   police, the streaming, the radar, the big map and the whole HUD are shared and
   untouched — the radar is a separate canvas and the HUD is DOM. What is new is
   this file, gl.js under it, and the two files that give the car a third
   dimension to be in. The objective arrow is shared too, which is why toScreen()
   has to mean something here: it is projected through the 3D camera and drawn on
   the 2D canvas, which sits over the WebGL one as a transparent overlay.

   HOW THE GEOMETRY IS BATCHED. Per 512 m cell, built once, kept on the GPU, and
   culled as a unit against the frustum. That matches how the world arrives —
   tiles stream in and get recycled — and it means nothing is rebuilt per frame
   except the things that actually move. A cell is built on the frame it is first
   needed, one per frame, so driving into a new district costs a few frames of
   empty ground at the horizon rather than a stall.

   ONE LIGHT, AND IT CASTS. There is a sun in daylight and a moon at dusk: a
   single directional source, drawn in the sky where its own rays say it is, with
   a real shadow map under it. Everything the sun can see is rendered once more
   from the sun's point of view, and the depth that comes back is what every
   surface in the main pass asks before deciding whether it is lit. */

let MODE3D = false;
let SOFT3D = false;      // the chase view, without a GPU

/* How far the world is drawn, in metres. Fog closes over the last third of it,
   so cells stop existing behind a wall of sky rather than popping out of a clear
   view. */
const VIEW3 = 760;
const FOG0 = 300;
const CELL3 = 512;
const CELL_CAP = 44;                 // cells kept on the GPU before the far ones go
const GND_DIV = 16;                  // ground tessellation per cell: 32 m a quad
const SEG_MAX = 24;                  // road segments longer than this split to follow hills

/* THE SHADOW MAP covers a square this many metres either side of the car.

   170 is a deliberate compromise and worth stating. One map has one resolution,
   and spreading 2048 texels over a kilometre gives four-metre shadow pixels —
   a building's shadow becomes a staircase. Spreading them over 340 metres gives
   17 cm, which is sharp enough for a kerb. What that costs is shadows only near
   the car, and that turns out not to matter: past 300 m the fog has started and
   by 760 there is nothing left to shade. A cascaded map would fix it properly
   and is three times the code for scenery you can barely see. */
const WHEEL_R2 = 90 * 90;            // past this a wheel is not worth the triangles
const WIN_MIN_H = 5.5;               // shorter than this is a shed, and gets no windows
/* And taller than THIS is a block rather than a shop. Eleven metres is three
   storeys: an old-town corner with a bakery under it is two and a bit, and a
   socialist-era slab starts at four. */
const LOW_H = 11.0;
/* HOW TALL AN ARCHWAY IS. Used twice and it has to be the same twice: the wall
   shader discards below it, and the tunnel's own walls and ceiling are built to
   it. A soffit at 4.2 over a hole cut at 3.8 is a stripe of daylight. */
const GATE_H = 4.2;
const SHADOW_R = 170;
/* AND IT IS SIZED TO THE SCREEN IT SHADOWS, which it was not.

   2048 everywhere, re-rendered every frame, is 4.2 million depth texels a frame.
   On a phone the visible image is about 1.0 million pixels — so four fifths of
   every frame's fragment work was going into a shadow map, and only a fifth into
   the picture. That is the shape of a device that gets warm holding a steady
   frame rate, which is exactly what was reported.

   The rule is that the shadow must not cost more fragments than the colour
   buffer it is sampled into. Below two megapixels — every phone, and a windowed
   desktop — 1024 is the answer, and what it costs is texel size over the 340 m
   square: 17 cm becomes 33 cm. Thirty-three centimetres is still finer than a
   kerbstone, and it is being resolved on a six-inch screen through fog that
   starts at 300 m. Above two megapixels there is a real display to earn it and
   the map goes back to 2048.

   Chosen once, at init, off the canvas the game came up at. A rotation changes
   which side is longer and barely moves the product, and rebuilding a depth
   attachment mid-drive to chase that would cost more than it saves. */
const SHADOW_MAX = 2048;
function shadowSizeFor(px) { return px >= 2.0e6 ? SHADOW_MAX : 1024; }

/* Palette slots for the ground pass. Their COLOURS live in a uniform array, not
   in the vertex buffer, so pressing N to swap dusk for daylight changes six
   vec3s and redraws — it does not rebuild a single triangle. That is the same
   promise resolveColours() makes in the 2D game, kept the same way. */
const PAL_GROUND = 0, PAL_PARK = 1, PAL_KERB = 2, PAL_ROAD = 3, PAL_BIG = 4, PAL_LINE = 5;

/* Two looks, as the 2D themes are two looks. Sky, sun and shadow are 3D-only
   concerns — the top-down view has no horizon and fakes its lighting by
   multiplying wall colours — so they live here rather than in THEMES.

   THE LIGHT VALUES ARE DERIVED, NOT PICKED. Each theme in util.js already states
   exactly how bright a wall and a roof are meant to be: dusk multiplies the
   material by 0.17 for a wall and 0.30 for a roof, daylight by 0.66 and 1.00.
   Those numbers are the two views' only chance of looking like the same game, so
   amb and lc here are solved backwards out of them — with this light direction a
   roof collects amb·1.30 + lc·0.73 and a lit wall amb + lc·0.56, and the pairs
   below land within a few percent of what the 2D renderer paints. Eyeballing
   them instead is how you get a night that reads as an overcast afternoon, which
   is exactly what the first attempt at this did.

   `shadowK` is how dark a shaded surface goes. It is nowhere near zero and must
   not be: a shadow is the absence of the SUN, not the absence of light, and the
   sky still fills it. At dusk it is barely anything, because at dusk almost all
   the light is ambient already.

   THE LIGHT IS LOW — around 30° for the sun, 22° for the moon — and that is the
   one place this deliberately parts company with the 2D theme. The theme's
   numbers imply a source almost directly overhead, which is what makes a roof
   brighter than a wall; but a source overhead casts a shadow the length of its
   own building's footprint, and the whole reason for having a sun at all is the
   shadow it throws down a street. Low light also means a lit wall ends up
   brighter than a roof, which is not a mismatch to apologise for — it is what
   late afternoon looks like. */
/* AND THE SUN IS IN THE SOUTH, because this city is at 44° north and the sun
   has never once been anywhere else.

   ld points TOWARDS the light. +x is east and +z is south — projY negates
   latitude, so a larger world y is a lower latitude — and both themes used to
   carry a negative z, which put the sun in the NORTH-west and lit every north
   face while the south of every building sat in shadow all day. Nobody who has
   not stood in the street would spot it from a screenshot; anybody who lives
   there sees it immediately, and it was reported from Belgrade.

   Flipping that one sign puts both themes in the south-west — bearing 226 and
   230°, elevation 18 and 16° — which is a northern-hemisphere afternoon going
   into evening, and the low angle the shadows were tuned for in the first
   place. */
const SKY = {
  dusk: {
    // a shade above PAL.ground on purpose, so the horizon is a line rather than
    // the place two identical blacks meet
    sky: [.105, .062, .175], amb: [.085, .070, .135], lc: [.15, .125, .17],
    ld: [-.70, .26, .58], shadowK: .82,
    // overhead at dusk is nearly black; the last of the light is on the skyline
    zen: [.035, .022, .085], glow: [.16, .09, .20],
    // after dark a third of the windows are somebody's front room
    glass: [.10, .11, .17], win: [1, .80, .46], winK: .32, glassE: .34,
    orb: { col: [.80, .84, 1], r: 11, halo: 3.0, ha: .12 }       // the moon
  },
  day: {
    sky: [.62, .70, .80], amb: [.34, .355, .39], lc: [.64, .60, .53],
    ld: [-.66, .30, .64], shadowK: .58,
    /* The zenith of the reference photograph, near enough. It is a much stronger
       blue than the horizon, and getting that difference wrong in either
       direction is the difference between "outdoors" and "a grey backdrop". */
    zen: [.20, .38, .68], glow: [.30, .26, .17],
    // daylight glass is the sky reflected in it, and almost nothing is lit
    glass: [.30, .37, .47], win: [1, .93, .74], winK: .03, glassE: 0,
    orb: { col: [1, .95, .78], r: 17, halo: 3.6, ha: .22 }       // the sun
  }
};

/* CSS colour to a 0..1 triple. The palette is written as strings because the 2D
   canvas takes strings; this is the one place that has to care. */
function col3(s) {
  const c = parseColour(s);
  if (c) return [c[0] / 255, c[1] / 255, c[2] / 255];
  const m = /rgba?\(([^)]+)\)/.exec(String(s));
  if (!m) return [1, 0, 1];                       // magenta: a missing colour should be loud
  const p = m[1].split(',').map(parseFloat);
  return [(p[0] || 0) / 255, (p[1] || 0) / 255, (p[2] || 0) / 255];
}
function colA(s) {
  const m = /rgba\(([^)]+)\)/.exec(String(s));
  return m ? (parseFloat(m[1].split(',')[3]) || 1) : 1;
}
const mix3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/* ------------------------------ shaders ------------------------------ */
const VS_COMMON = `#version 300 es
in vec3 aPos; in vec3 aNrm;
uniform mat4 uVP, uLVP;
out vec3 vN; out float vD; out vec4 vL;
`;

const FS_HEAD = `#version 300 es
precision mediump float;
precision mediump sampler2DShadow;
in vec3 vN; in float vD; in vec4 vL;
uniform vec3 uLdir, uLcol, uAmb, uFog;
uniform vec2 uFogR;
uniform sampler2DShadow uShadow;
/* x is one texel of the shadow map; y is 1 when there is a shadow map at all,
   so a machine that could not allocate one still renders, just unshadowed. */
uniform vec2 uSmap;
out vec4 outC;

/* HOW MUCH OF THE SUN THIS FRAGMENT CAN SEE, 0 to 1.

   sampler2DShadow is doing more work here than it looks. With the texture's
   compare mode set, one texture() call does the depth comparison AND bilinear
   filtering of the COMPARISON — so a single tap is already four samples' worth
   of softening, in hardware, for free. Four taps on top of that is sixteen
   effective samples, which is what turns a staircase into an edge.

   The last two lines are the part that is easy to leave out and impossible to
   unsee: the map only covers a few hundred metres, so without a fade the
   shadowed region ends at a hard straight line across the road. */
float sunlit() {
  if (uSmap.y < 0.5) return 1.0;
  vec3 q = vL.xyz / vL.w * 0.5 + 0.5;
  if (q.z > 1.0 || min(q.x, q.y) < 0.0 || max(q.x, q.y) > 1.0) return 1.0;
  float t = uSmap.x;
  float s = texture(uShadow, vec3(q.xy + vec2(-t, -t), q.z))
          + texture(uShadow, vec3(q.xy + vec2( t, -t), q.z))
          + texture(uShadow, vec3(q.xy + vec2(-t,  t), q.z))
          + texture(uShadow, vec3(q.xy + vec2( t,  t), q.z));
  vec2 e = abs(q.xy - 0.5) * 2.0;
  return mix(1.0, s * 0.25, clamp((1.0 - max(e.x, e.y)) * 7.0, 0.0, 1.0));
}

vec4 fogged(vec3 c) {
  float f = clamp((vD - uFogR.x) / (uFogR.y - uFogR.x), 0.0, 1.0);
  return vec4(mix(c, uFog, f), 1.0);
}
`;

const SH_LIT_V = VS_COMMON + `in vec3 aCol;
in vec4 aWall;
/* WHETHER SOMEBODY HAS PAINTED THIS WALL, and if so, with which seed.

   Zero on everything nobody has touched, which is nearly every wall in the city
   — a roof, a car, a pedestrian and a tunnel soffit all pass zero and take the
   plain path. Anything else is a tag, and the VALUE is the building's own random
   number: the fragment shader builds its letters out of it, so one block's tag
   differs from the next one's and neither changes as you drive past it.

   One float rather than a colour, because the ink is derived from the wall it is
   on rather than carried alongside it — see the tag block in the fragment
   shader. Slot 8, which was the first free one.

   TWO NUMBERS IN ONE FLOAT: whole part and fraction. The fraction is the seed.
   The whole part is HOW FAR THE PAVEMENT IS ABOVE THIS BUILDING'S FOOT, in
   metres, and without it the tag is underground.

   A wall is built from the LOWEST corner of its footprint, a metre further down
   again — see the cell builder's own base, which sinks it into the hill on
   purpose so a block on a slope has no gap under its high side. On the
   procedural terrain this game generates, that is 0.4 to 3.5 m below the ground
   you actually walk on beside it, measured across the first eight buildings of a
   fixture city. A band at 0.35 to 2.45 m up the wall is therefore, most of the
   time, entirely buried — which is exactly what the first version of this drew,
   and it took a height ramp rendered as colour bands to see that the strip was
   not missing but under the grass.

   Whole metres is enough. The band is a little over two metres tall, so half a
   metre of rounding still leaves it over the ground floor, and a float carries a
   two-digit whole part and a usable fraction without either intruding on the
   other. Declared highp for the same reason vW is: at mediump a value of 30.9
   resolves to about 0.03, and the fraction is the whole point of it. */
in float aTag;
out highp vec2 facadeXZ;out vec3 vC; out highp vec3 vW; out highp vec2 vGate; out highp float vTag;
void main() {
  vec4 p = uVP * vec4(aPos, 1.0);
  gl_Position = p; facadeXZ=aPos.xz;vN = aNrm; vC = aCol; vD = p.w; vL = uLVP * vec4(aPos, 1.0);
  /* HOW FAR ALONG THE FACADE THIS VERTEX SITS — worked out here rather than
     stored, because it is already in the buffer twice over.

     A vertical wall's tangent is its own normal turned a quarter turn in the
     ground plane, so the horizontal coordinate of a facade is one dot product
     with a vector every wall vertex already carries. That is a whole texture
     coordinate for nothing, and it is CONTINUOUS ROUND A CORNER: both walls of a
     corner measure from the same world origin, so the window grid does not jump
     where two walls of one building meet, which is exactly what a per-wall 0..1
     coordinate would have done.

     aWall is the part that cannot be derived: how far up the wall this vertex is
     and how tall the wall is in total. Both are needed to lay floors out from
     the pavement instead of from an arbitrary zero, and to stop the top floor
     being sliced in half by the roofline. Anything that is not a facade — a
     roof, a car, a pedestrian — passes zeroes and takes the plain path. */
  vec2 t = vec2(-aNrm.z, aNrm.x);
  float tl = length(t);
  vW = vec3(tl > 0.001 ? dot(aPos.xz, t / tl) : 0.0, aWall.xy);
  /* AND WHERE THE ARCHWAY IS THROUGH THIS WALL, in the same coordinate — the
     centre of the opening and its half width, worked out on the CPU where the
     wall's own line and the road's crossing point are both to hand, and zero on
     every wall that has no road through it. */
  vGate = aWall.zw;
  vTag = aTag;
}`;
/* vW IS DECLARED highp AND HAS TO BE. It carries a world coordinate, and this
   world is thirty-six kilometres across — so that number reaches ±18000, and the
   whole point of it is the fractional part.

   A fragment shader here runs at mediump, which is ten bits of mantissa. At
   18000 that is a resolution of about sixteen metres, and fract() of a value
   quantised to sixteen metres is not a window grid, it is noise that snaps
   between two values as you drive. Desktop drivers almost all promote mediump to
   full float, which is exactly why this cost nothing to get wrong here and would
   have shipped broken to every phone: iOS runs mediump as genuine half
   precision. In highp the same coordinate resolves to about a millimetre.

   AND SO IS vGate, WHICH I MISSED WHEN I ADDED IT. It carries the archway's
   centre in the very same coordinate as vW.x — the same basis, the same origin,
   the same range — and the shader's test is `abs(vW.x - vGate.x) < vGate.y`
   against a half width of about 1.75 m. Comparing a millimetre-accurate value
   with one quantised to metres does not put the hole in the wrong place by a
   little; past about two kilometres from the search centre the quantisation step
   exceeds the whole opening, so the hole lands off the road or does not appear
   at all.

   It was reported as "holes seen only from one side of the building, on Safari",
   which is exactly the shape of it: the two walls the road crosses have gate
   coordinates of opposite sign, so they round independently — one can survive
   while the other does not. And it was Safari because it could only ever have
   been Safari. Every desktop driver, and the SwiftShader this project's tests
   run on, promotes mediump to full float, so the whole class of fault is
   invisible here. That is why the second half of tests/archway.mjs quantises the
   coordinate deliberately rather than waiting to observe it. */

/* uPaint is the difference between a building and a car.

   A building's colour in the buffer is raw material — the concrete a mapper
   typed in — and the theme's light is what makes it a night-time building. A
   car's is its paint, and drawCar() in the 2D renderer puts that on the canvas
   at full strength in both themes, because a car is a lacquered object under
   street lights rather than a lump of masonry. Running the dusk light over a
   neon pink car turns it into a dark grey one, which is what the first version
   of this did — the fleet went from a Vice City car park to a queue of gravel.

   So cars keep their colour and take only enough shading to tell one face from
   another, and enough of the shadow term to sit in one rather than glow in it.
   Same program, same buffer, one uniform flipped between two draw calls that
   were already separate. */
/* TWO VARIANTS, AND THE ONLY DIFFERENCE IS THE ARCHWAY.

   `discard` is not free on a phone. Apple's GPU — like every tile-based deferred
   renderer — resolves hidden surfaces before it shades them, and a fragment
   shader that MIGHT throw a fragment away makes that impossible: the depth of a
   wall is not known until the shader has run, so the hardware gives up on
   rejecting anything early and shades every fragment of every building behind
   every other one. It is a property of the shader being COMPILED with a discard
   in it, not of the discard being reached, so putting it behind `if` bought
   nothing. A city seen down a long street is several buildings deep, and this
   turned all of that overdraw back on.

   That is why the phone got warm, and it is a regression I introduced with the
   archway. I did test it — and measured no difference — but I measured it in
   headless Chromium, which rasterises with SwiftShader on the CPU, and a
   software rasteriser has no hidden-surface removal to lose in the first place.
   The test could not have detected this, and I read the null result as evidence
   rather than as no evidence.

   So the discard is compiled in only for the cells that actually contain a
   building with a road through it — 48 of 4,288 in the captured city, which is
   nearly always no cells at all — and every other cell is drawn by a program
   with no discard anywhere in it, which is what shipped before archways existed.
   The two are linked from one source and share fixed attribute slots, so the
   same vertex arrays feed either. */
const SH_LIT_F = gate => FS_HEAD + `in highp vec2 facadeXZ;uniform highp vec4 street[8];uniform sampler2D shopAtlas;uniform float evening;in vec3 vC; in highp vec3 vW; in highp vec2 vGate;
in highp float vTag;
uniform float uPaint;
uniform vec3 uGlass, uWinCol;
/* The render: a grey tile cut from a photograph of a Belgrade wall, tiled off the
   same world-anchored facade coordinate the window grid uses. uGrimeK is 0 until
   it has decoded, and 0 for cars, which have paint rather than render. */
uniform sampler2D uGrime;
uniform float uGrimeK;
/* How short a building has to be to be a shop rather than a block. Zero turns
   the shopfronts off, which is how a test renders the identical frame without
   them. */
uniform float uLowH;
/* How tall a wall has to be before it gets windows. Sheds and lock-ups do not,
   and a test sets it out of reach to render the identical frame with the facades
   plain — which costs nothing, because the comparison is on the fast path
   already and would be there whatever the number was. */
uniform float uWinK, uGlassE, uWinMin;

/* A HASH THAT DOES NOT USE sin(), for the same reason the varying above is
   highp. The usual fract(sin(dot(p, k)) * 43758.5) is fine when p is a screen
   coordinate and useless when it is a floor()ed world one: p reaches six
   thousand here, the dot product reaches two million, and sin() of two million
   in single precision has three bits of fraction left in its argument. Whole
   districts would light the same window pattern, and change it as you drove.

   This one folds the magnitude away in the first line — fract() BEFORE anything
   large happens — so it keeps its full range whatever p is. */
float h21(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

/* ONE UNREADABLE LETTER, BUILT RATHER THAN DRAWN.

   The obvious way to put text on a wall is a texture atlas of an alphabet, and
   it is the wrong way here twice over: this game ships no font file, and what is
   wanted is not an alphabet. Real graffiti on a real ground floor is a name
   written fast in one movement by somebody who already knows what it says — the
   letters are the shape of the hand rather than of the alphabet, and a stranger
   reads them as three angry strokes.

   So that is what this is: THREE STROKES at angles and offsets drawn from the
   hash, clipped to the letter's own cell. Each is the distance to an infinite
   line, thresholded with smoothstep so it antialiases for free, and the maximum
   of the three is the ink. It costs no texture, no font and no memory, it is
   different in every cell and identical every frame, and at a glance down a
   street it reads as somebody's tag.

   uv is 0..1 across the cell and 0..1 up the band. seed is the cell's own
   number — the building's random value folded with which letter along the wall
   this is, so the tag does not repeat along a long block and does not change as
   you drive. */
float tagInk(vec2 uv, float seed) {
  float m = 0.0;
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float a = h21(vec2(seed + fi * 7.1, 11.7)) * 3.14159;
    float o = h21(vec2(seed + fi * 13.3, 23.9)) - 0.5;
    vec2 d = vec2(cos(a), sin(a));
    // distance to a line through the cell centre, offset across its own normal
    float t = abs(dot(uv - 0.5, vec2(-d.y, d.x)) - o * 0.52);
    m = max(m, 1.0 - smoothstep(0.055, 0.105, t));
  }
  /* And the stroke stops at the edge of its cell rather than running into the
     next letter, which is what turns a field of crossing lines into writing. */
  vec2 e = min(uv, 1.0 - uv);
  return m * smoothstep(0.0, 0.05, min(e.x, e.y));
}

void main() {
  /* THE ARCHWAY, cut out of the wall rather than modelled.

     A drivable centreline through a footprint is a tunnel, a gateway or a block
     built over the street, and the game has always known about them: those
     buildings stop colliding, and the top-down view draws them at 45% alpha. The
     chase view drew a solid box, so you drove through what looked like a wall.

     DISCARD, NOT GEOMETRY. Splitting a wall into two panels and a header at
     build time is the textbook answer and it is a great deal of code for a hole:
     the wall already carries a world-anchored coordinate along its own length
     and a height above the pavement, which is exactly what a rectangle wants.
     The far wall is cut by the same road, so you see through both — which is
     what a passage looks like — and the roof is a top face, back-facing from
     underneath, so it does not hang in the opening.

     Before anything else in this shader, because a discarded fragment should not
     pay for a shadow lookup or a window grid — and compiled in at all only for
     the cells that have an archway in them, for the reason set out above. */
  /* ONE FLOAT CARRYING TWO NUMBERS, AND A GAP BETWEEN THEM SO THEY CAN BE TOLD
     APART AGAIN. aTag packs the wall's burial depth in its whole part and the
     graffiti seed in its fraction — but vTag is INTERPOLATED, so a wall whose
     three corners all carry a flat 2.0 arrives here as 1.9999998 as often as
     2.0000002, and fract() of the first is 0.9999998. Read with a bare fract()
     that is a graffiti seed of almost one on a wall nobody has sprayed, and a
     burial of one metre where there are two.

     So the seed is written into 0.15..0.85 (see aTag, where it is packed) and
     the two are separated with a tenth of a unit of slack at each end, which is
     four orders of magnitude more than the interpolator's error and still
     leaves the seed seven tenths of a unit to vary in. Everything downstream
     reads tBury and tSeed rather than floor() and fract(). */
  float tBury = floor(vTag + 0.1);
  float tSeed = vTag - tBury;
  float tagged = step(0.05, tSeed);
${gate ? `
  /* THE OPENING, MEASURED FROM THE ROAD AND SHAPED LIKE AN ARCH.
     Two things were wrong with the square slot this replaces, and the second is
     what made it look like a slot.
     FROM THE ROAD, not from the wall's buried foot. A wall is built from the
     lowest corner of its footprint less a metre, so the pavement in the passage
     is somewhere above zero in this coordinate — 0.4 to 1.5 m across the 48
     archways of a captured Belgrade district. Cutting to a fixed 4.2 up from the
     foot therefore cut a 4.2 metre hole and buried the bottom of it, leaving as
     little as 2.7 m of opening above the road. tBury is that burial; see the
     note on aTag and the unpacking just above.
     AND SQUARE-HEADED, WHICH WAS TRIED THE OTHER WAY ROUND. A round head was the
     obvious thing to add — an arch is a shape a building was built with, a
     rectangle is a hole punched in one — and it is invisible: the passage is
     lined with a flat soffit at exactly the height the head would spring from,
     so the lintel occludes the whole of the curve from every angle you can see
     the opening from. A shape the geometry cannot back up is not a shape. These
     are 1960s Belgrade blocks with concrete lintels over their passages, and a
     square head is what they have. */
  if (vGate.y > 0.0) {
    float gh = vW.y - tBury;
    if (gh > -1.0 && gh < ${GATE_H.toFixed(2)} && abs(vW.x - vGate.x) < vGate.y) discard;
  }` : ''}

  vec3 nn = normalize(vN);
  float sh = sunlit();
  float d = max(dot(nn, uLdir), 0.0);
  float s = max(nn.y, 0.0) * 0.30;
  vec3 base = vC;

  /* THE RENDER, which is the difference between a wall and a coloured slab.

     Real render is never flat: it is patched where it has been repaired, stained
     under every sill, cracked along the line of every floor slab. None of that is
     worth a shader, and all of it is in one photograph of one Belgrade block.

     TILED OFF THE SAME COORDINATE THE WINDOWS USE, so it is anchored to the world
     rather than to the wall: it runs continuously round a corner, it does not
     stretch on a long block or squeeze on a short one, and it does not swim as you
     drive. Four metres a tile.

     The tile is grey around a mean of 0.5, so doubling it gives a multiplier
     around 1.0: it says where the wall is dirty and leaves the theme to say what
     colour it is. (No backticks in here, and no dollar-brace either — every
     shader in this file is a JavaScript template literal, and a backtick in a
     GLSL comment ends it. This one did, and the file threw "2 is not a function"
     on load, which is what a stray asterisk two lines down parses as.)
     Facades only: vW is zero on a roof or a car, and sampling one texel of a tile
     for every roof in the city would be a flat tint applied for no reason. */
  if (uGrimeK > 0.0 && uPaint < 0.5 && abs(nn.y) < 0.5 && vW.z > 0.001) {
    float grime = texture(uGrime, vec2(vW.x, vW.y) * 0.25).r;
    base *= mix(1.0, grime * 2.0, uGrimeK);
  }

  /* THE TAG, ACROSS THE GROUND FLOOR.

     Put exactly where the windows are NOT: the block below already leaves
     everything under uLowH plain, because a real ground floor is shopfronts and
     shutters rather than the same window repeated — which is also precisely the
     part of a building that gets painted. So the two never fight for the same
     band and neither had to be moved to make room for the other.

     THE INK COMES OFF THE WALL IT IS ON rather than being carried with the tag.
     A tag has to read against its own wall, and the two sides are a dark red and
     a near-black: one ink cannot serve both, and a second attribute to carry it
     would be a whole vertex channel for a colour that is a function of one the
     buffer already holds. Mixing towards white by a fixed amount gives pale pink
     on the red and pale grey on the black, which is what both of them want.

     Skipped on everything that is not a painted facade: vTag is zero on every
     wall nobody has sprayed, on every roof, on every car and on every tunnel
     soffit, so this is one comparison against zero for the whole city. */
  if (tagged > 0.5 && abs(nn.y) < 0.5 && vW.z > 0.001) {
    /* Whole part: how far the pavement is above this wall's buried foot. The
       band is measured from there rather than from zero, or it is underground —
       see the note on aTag. Fraction: the seed the letters are built from, and
       zero on a wall nobody has painted. It is the FRACTION that says whether
       there is a tag here, because the whole part is now carried by every wall
       for the archway's sake. */
    float lo = tBury + 0.4;
    float hi = min(tBury + 2.7, vW.z * 0.72);
    if (vW.y > lo && vW.y < hi) {
      float gx = vW.x * 0.645;                    // about 1.55 m to a letter
      float cell = floor(gx);
      vec2 uv = vec2(fract(gx), (vW.y - lo) / max(hi - lo, 0.001));
      float ink = tagInk(uv, tSeed * 97.0 + cell * 3.7);
      base = mix(base, mix(vec3(1.0), base, 0.42), ink * 0.95);
    }
  }

  /* WINDOWS, which is the whole difference between a city and a heap of boxes.

     A real street is not made of flat coloured slabs — it is rows of glass, and
     the eye reads those rows as scale before it reads anything else. Everything
     needed is already here: a horizontal coordinate from the vertex shader, a
     height above the pavement, and the wall's own height to know where to stop.

     The grid is anchored to the WORLD, not to the wall, so a long block's
     windows line up along its whole length and round its corners. Floors are
     3.15 m and bays 2.85 m, which are ordinary numbers for the kind of interwar
     and socialist-era block the reference photograph is full of. The ground
     floor is left plain below 2.6 m — real ground floors are shopfronts,
     doorways and shutters, not the same window repeated — and the top 1.2 m is
     left plain as a cornice, so the roofline does not cut a row of windows in
     half.

     ANTIALIASING IS NOT OPTIONAL HERE. A 2.85 m bay is well under a pixel by the
     time a block is a hundred metres away, and a hard step() against a
     sub-pixel pattern is a wall of crawling static as the camera moves. fwidth
     gives the width of one pixel in grid units, which does two jobs: it softens
     each window edge to exactly one pixel, and when it grows past about half a
     cell the pattern dissolves back into plain wall — which is what a distant
     facade looks like anyway. */
  /* SHOPFRONTS, because most of an old Belgrade street is two storeys and a
     shop, and the rule below draws that as a blank box with one row of windows
     floating on it. A low building is not a tall one scaled down: it has an
     opening at pavement level nearly as wide as its bay, a painted fascia board
     over the top of it, and then ONE storey of taller windows.

     Half the shops are shuttered, off the same hash the lit windows use, so a
     parade is not one unit repeated — which is what the photographs of this
     corner show: a roller shutter, then glass, then a shutter under an awning.

     THE RIBS ON A SHUTTER ARE THE ALIASING TRAP. They are 60 mm apart, which is
     well under a pixel from across the road, so their amplitude is faded out by
     fwidth exactly like the window grid — otherwise every shuttered shop in the
     city crawls as the camera moves. */
  float shopGlass = 0.0, shopShut = 0.0, fascia = 0.0, rib = 1.0;
  bool low = uLowH > 0.0 && vW.z > 0.001 && vW.z < uLowH;
  if (uPaint < 0.5 && abs(nn.y) < 0.5 && low) {
    float up = vW.y;
    float bay = vW.x / 3.6;
    float fb = fract(bay);
    float wbx = max(fwidth(bay), 1e-4), wby = max(fwidth(up), 1e-4);
    float aa = clamp(1.0 - wbx * 2.2, 0.0, 1.0);
    float bx = smoothstep(0.13 - wbx, 0.13 + wbx, fb)
             * (1.0 - smoothstep(0.87 - wbx, 0.87 + wbx, fb));
    float by = smoothstep(0.30 - wby, 0.30 + wby, up)
             * (1.0 - smoothstep(2.85 - wby, 2.85 + wby, up));
    float open = bx * by * aa;
    float shut = step(0.5, h21(vec2(floor(bay), vW.z)));
    shopGlass = open * (1.0 - shut);
    shopShut = open * shut;
    rib = 1.0 + 0.16 * sin(up * 104.0) * clamp(1.0 - wby * 30.0, 0.0, 1.0);
    fascia = (smoothstep(2.95 - wby, 2.95 + wby, up)
            - smoothstep(3.45 - wby, 3.45 + wby, up)) * aa;
  }

  float win = 0.0, onLit = 0.0;
  if (uPaint < 0.5 && vW.z > uWinMin && abs(nn.y) < 0.5) {
    /* Above the fascia on a shop, above the pavement on a block. */
    float sill = low ? 3.7 : 2.6;
    float up = vW.y, top = vW.z - 1.2;
    if (up > sill && up < top) {
      vec2 cell = vec2(vW.x / 2.85, (up - sill) / 3.15);
      vec2 f = fract(cell);
      vec2 w = max(fwidth(cell), vec2(1e-4));
      float mx = smoothstep(0.25 - w.x, 0.25 + w.x, f.x)
               * (1.0 - smoothstep(0.72 - w.x, 0.72 + w.x, f.x));
      float my = smoothstep(0.17 - w.y, 0.17 + w.y, f.y)
               * (1.0 - smoothstep(0.66 - w.y, 0.66 + w.y, f.y));
      win = mx * my * clamp(1.0 - max(w.x, w.y) * 2.2, 0.0, 1.0);
      /* Which windows have a light on. Seeded from the cell's world position and
         the building's height, so it is stable — a window does not flicker as
         you drive past it — and no two blocks light the same pattern. */
      onLit = step(1.0 - uWinK, h21(floor(cell)));
      win*=.55+.45*smoothstep(.0,.024+w.x,abs(f.x-.49));
      vec2 brick=vec2(cell.x*5.,up*7.);
      brick.x+=mod(floor(brick.y),2.)*.5;
      vec2 edge=abs(fract(brick)-.5);
      base*=1.-.16*smoothstep(.41,.5,max(edge.x,edge.y))*(1.-smoothstep(10.,28.,vD));
    }
    /* The bottom two metres of a real wall are darker than the rest: soot,
       rain-splash, and the pavement's own shadow. It costs one mix and it is
       what stops a building looking like it was pasted onto the ground. */
    base *= mix(0.70, 1.0, clamp(up / 2.6, 0.0, 1.0));
  }

  vec3 lit = base * (uAmb * (1.0 + s) + uLcol * d * sh);
  vec3 paint = base * (0.55 + 0.45 * d * sh);
  /* A SPRAYED WALL IS PAINT, ON THE SAME REASONING AS A CAR — and it has to be,
     rather than being a nicety. The dusk theme lands every masonry wall in the
     city within a few points of the same violet-grey, because after dark the
     colour is meant to come from the neon and the street lights; a red block run
     through that is a violet-grey block, and the whole feature is invisible from
     sunset to sunrise. The uniform does it for cars, per draw call; this does it
     for the handful of walls somebody has painted, per fragment, in the middle of
     a batch of masonry that must go on being masonry. */
  /* THE FRACTION, NOT THE WHOLE NUMBER — the same distinction the graffiti
     branch above makes, and this line was missed when that one was changed.
     aTag used to be nonzero only on a sprayed wall, so "vTag > 0" meant "this
     is paint"; it now carries the archway's burial depth in its whole part on
     EVERY wall, so that test turned every building sunk half a metre or more
     into its own terrain into flat unlit paint — no sun on it, no shading down
     the walls, the grime at full contrast. It is the fraction that says a wall
     has been sprayed. facade.mjs caught this as the facade's edge density
     doubling; it looks like a blotchy grey slab where a shaded wall should be. */
  vec3 c = mix(lit, paint, max(uPaint, tagged));

  if (fascia > 0.004) {
    /* FIVE COLOURS A SHOP MIGHT ACTUALLY HAVE PAINTED, not a hash spread over
       the whole hue circle. The first version built the colour from three
       fractions of one random number, which is a uniform sample of RGB — and a
       uniform sample of RGB is mostly colours nobody paints anything: it drew a
       parade of magenta and acid yellow. Seeded off the bay and the wall height,
       so the same shop is the same colour every time you drive past it. */
    float k = h21(vec2(floor(vW.x / 3.6) + 31.0, vW.z));
    vec3 board = vec3(0.42, 0.11, 0.11);           // oxblood
    if (k > 0.2) board = vec3(0.13, 0.21, 0.36);   // navy
    if (k > 0.4) board = vec3(0.17, 0.28, 0.21);   // dark green
    if (k > 0.6) board = vec3(0.60, 0.56, 0.46);   // cream
    if (k > 0.8) board = vec3(0.50, 0.39, 0.17);   // ochre
    vec3 ink=board*(uAmb*1.25+uLcol*d*sh*.9);
    float poster=fract(vW.x/3.6);
    float edge=smoothstep(.11,.13,poster)*(1.-smoothstep(.87,.89,poster));
    float rim=1.-smoothstep(.014,.037,abs(abs(vW.y-3.2)-.18));
    float row=floor(k*8.);
    vec2 signUV=vec2(1.-poster,(row+clamp((3.45-vW.y)*2.,.01,.99))/8.);
    float letters=texture(shopAtlas,signUV).r;
    vec3 neon=mix(vec3(.63,.84,1.),vec3(1.,.83,.54),step(.3,k));
    ink=ink*.72+edge*neon*(rim*.36*uWinK+letters*(.68+uWinK*3.6));
    c=mix(c,ink,fascia);
  }
  /* A roller shutter is painted metal: it takes the light the wall takes and
     gives nothing back, which is what separates it from the glass beside it. */
  if (shopShut > 0.004)
    c = mix(c, vec3(0.52, 0.51, 0.48) * rib * (uAmb * 1.15 + uLcol * d * sh * 0.6), shopShut);
  /* And a shop window is glass with a room behind it, so more of them are lit
     after dark than the flats above: a closed shop still leaves one on. */
  if (shopGlass > 0.004) {
    vec3 gg = uGlass * (uAmb * 1.15 + uLcol * d * sh * 0.5 + uGlassE);
    float on = step(0.55, h21(vec2(floor(vW.x / 3.6) + 97.0, vW.z)));
    vec2 pane=vec2(fract(vW.x/3.6),vW.y);
    float frame=smoothstep(.008,.022,abs(pane.x-.5))*smoothstep(.02,.065,abs(pane.y-2.3));
    float blinds=.78+.22*smoothstep(.06,.21,fract(pane.x*7.));
    float shelf=mix(.34,1.,smoothstep(.64,1.4,pane.y));
    float rail=1.-smoothstep(.015,.055,abs(fract(pane.y*1.65)-.2));
    float goods=step(.53,h21(floor(pane*vec2(17.,1.65))))*step(fract(pane.y*1.65),.6);
    vec3 interior=uWinCol*blinds*(.19+.41*shelf+.48*rail-.18*goods);
    c=mix(c,frame*mix(gg,interior,on*clamp(uWinK*3.6,0.,1.)),shopGlass);
  }

  if (win > 0.004) {
    /* Glass takes very little diffuse light and a lot of whatever is opposite
       it, so it stays dark on a lit wall and dark on an unlit one — which is why
       a window reads as a hole rather than as a patch of paint. A lit one is
       emissive and ignores the sun entirely.

       uGlassE is what a dark window still gives back after sunset: the sky, the
       street below it, the lamp on the corner. Without it the dusk theme's
       ambient is so low that an unlit facade is a black rectangle with a few
       yellow squares floating on it, and the wall next to the camera — the one
       filling a third of the screen — has no grid at all. Daylight sets it to
       zero, because in daylight the reflection is already in the diffuse term. */
    vec3 g = uGlass * (uAmb * 1.30 + uLcol * d * sh * 0.55 + uGlassE);
    float sill=vW.y-(low?3.7:2.6);
    vec2 pane=fract(vec2(vW.x/2.85,sill/3.15));
    float shade=.63+.37*smoothstep(.21,.61,pane.y);
    float frame=.43+.57*smoothstep(.006,.02+fwidth(pane.y),abs(pane.y-.54));
    vec3 curtain=mix(vec3(.68,.81,1.),uWinCol,step(.23,h21(floor(vec2(vW.x/2.85,sill/3.15))+57.)));
    c=mix(c,mix(g,curtain*1.31*shade,onLit)*frame,win);
  }
  if(evening>.01&&vW.z>0.&&vD<90.&&abs(nn.y)<.6){
    float spill=0.;
    for(int i=0;i<8;i++){
      highp vec2 q=street[i].xy-facadeXZ;
      float d2=dot(q,q)+pow(abs(vW.y-5.5),2.);
      float fall=max(0.,1.-d2*.006);
      spill+=street[i].z*fall*fall*max(0.,dot(q,nn.xz))*inversesqrt(1.+d2);
    }
    float cornice=1.-smoothstep(.04,.12,abs(vW.y-3.53));
    c+=evening*(1.-smoothstep(55.,90.,vD))*(1.-win*.82)*
       (vec3(1.,.74,.46)*spill*(.12+vC*.64)+vec3(.085,.065,.045)*cornice);
  }
  outC = fogged(c);
}`;

const SH_GND_V = VS_COMMON + `in float aPal;
flat out int vP;out highp vec3 world;
void main() {
  world=aPos;vec4 p = uVP * vec4(aPos, 1.0);
  gl_Position = p; vN = aNrm; vP = int(aPal); vD = p.w; vL = uLVP * vec4(aPos, 1.0);
}`;

/* THE GROUND IS NOT LIT THE WAY THE BUILDINGS ARE, and that is deliberate.

   A building carries a raw material colour and the theme is what turns it into
   something to draw. The ground, the parks and the roads do not: PAL.road is
   already the final dusk road colour, chosen by eye against PAL.ground. Running
   a light over it a second time multiplies a number that has had its
   multiplication, and the first attempt at this file did exactly that — dusk
   came out as a black rectangle with a slightly less black rectangle on it.

   So a flat surface here is EXACTLY the palette colour, and the shading term is
   only the difference between this surface's angle and a flat one's. A road
   across a hillside catches more or less than the same road on the level, the
   values agree with the top-down view metre for metre, and nothing is darkened
   twice. The shadow is then a separate multiply, because a shadow is a fact
   about the sun and not about the paint. */
const SH_GND_F = FS_HEAD + `flat in int vP;
uniform vec3 uPal[8];uniform sampler2D mirrorMap;
uniform highp vec2 screen;uniform highp vec4 rainData,vehicle,lamps[8];uniform highp vec2 roadFX;
in highp vec3 world;uniform highp vec3 eye;uniform float normals;uniform sampler2D grain;uniform float materials;
float specular(vec3 n,vec3 v,vec3 l,float rough,float metal){
  vec3 h=normalize(v+l);
  float a=rough*rough,k=(rough+1.)*(rough+1.)*.125;
  float nh=max(dot(n,h),0.),nv=max(dot(n,v),.01),nl=max(dot(n,l),0.);
  float f=mix(.04,.65,metal)+(1.-mix(.04,.65,metal))*pow(1.-max(dot(h,v),0.),5.);
  float t=nh*nh*(a*a-1.)+1.;
  return min(.65,f*a*a*nl/(12.566*t*t*mix(nv,1.,k)*mix(nl,1.,k)));
}
uniform float uShadowK;
void main() {
  vec3 nn = normalize(vN);
  float k = clamp(1.0 + (dot(nn, uLdir) - uLdir.y) * 1.15, 0.55, 1.5);
  float shade=sunlit();
  vec3 base=uPal[vP]*k*mix(uShadowK,1.,shade);
  if(materials>.5&&vP>=2&&vP<=5){
    vec4 m=texture(grain,world.xz*.36);
    vec2 uv=world.xz*.14;
    float stain=texture(grain,uv*.15).b;
    float crack=abs(fract(uv.x+sin(uv.y*9.)*.05+stain*.12)-.5);
    float occ=1.-.26*(1.-smoothstep(.001,.006+fwidth(crack),crack))*(1.-smoothstep(6.,45.,vD));
    // Keep coarse aggregate visible when the fine layer has mipmapped away.
    vec2 chips=texture(grain,world.xz*.046).rg-.5;
    vec2 slope=normals*((m.rg-.5)*.65+chips*.52);
    vec3 n=normalize(nn+vec3(slope.x,0.,slope.y));
    float relief=dot(n-nn,uLdir);
    base*=1.+relief*(.32+.78*shade);
    vec3 v=normalize(eye-world);
    base*=occ*(.27+.84*m.b+.14*stain);
    if(vP==3||vP==4)base*=vec3(.69,.75,.82);
    base+=uLcol*shade*specular(n,v,uLdir,m.a,0.);
  }
  if(materials>.5&&vP==2){
    highp vec2 tile=world.xz*1.62;
    tile.x+=.5*mod(floor(tile.y),2.);
    vec2 edges=abs(fract(tile)-.5);
    float joint=smoothstep(.464,.5,max(edges.x,edges.y))*(1.-smoothstep(10.,38.,vD));
    float tone=texture(grain,(floor(tile)+.5)/256.).b;
    base=mix(vec3(.44,.425,.39),vec3(.185,.185,.206),rainData.w)*(.69+tone*.46-.21*joint)*mix(.65,1.,shade);
  }
  if(vP==3||vP==4)base=mix(base,vec3(.86,.9,1.)*dot(base,vec3(.3,.6,.1))*.87,rainData.w*.94);
  if(vP==6)base*=mix(1.,.52,rainData.w);
  if(vP>=2&&vD<160.){
    highp vec2 delta=world.xz-vehicle.xy;
    vec2 car=vec2(dot(delta,vehicle.zw),dot(delta,vec2(-vehicle.w,vehicle.z)));
    float contact=1.-smoothstep(.73,1.35,length(car/vec2(2.86,1.34)));
    float night=rainData.w, wet=rainData.x;
    if(wet>.01&&vP>=3&&vP<=5){
      vec4 g=texture(grain,world.xz*.064);
      float depth=smoothstep(.68,.88,texture(grain,world.xz*.0125).b+.12*(g.a-.7));
      float puddle=wet*(.32+.68*depth);
      vec2 ripple=vec2(0.);
      if(rainData.z>0.){
        vec2 p=world.xz*2.;
        float age=fract(rainData.z*1.6+dot(floor(p),vec2(.23,.47)));
        vec2 q=fract(p)-.5;
        ripple=q*sin((length(q)-age*.45)*65.)*exp(-38.*abs(length(q)-age*.45))*(1.-age);
      }
      vec2 uv=gl_FragCoord.xy/screen+(g.rg-.5)*vec2(.045,.11)*(1.-.87*depth)+.018*ripple;
      vec3 env=uFog;
      if(rainData.y>.5){
        vec3 refl=texture(mirrorMap,uv).rgb;
        // Broken reflection on rough patches, tight highlights in deep puddles.
        vec2 spread=vec2(0.,.009)*(1.-depth);
        refl=mix(refl,.5*(texture(mirrorMap,uv+spread).rgb+texture(mirrorMap,uv-spread).rgb),.52);
        env=mix(env,refl,1.-smoothstep(.22,2.,abs(world.y-roadFX.x)));
      }
      float fres=pow(1.-max(0.,normalize(eye-world).y),3.);
      base=mix(base*(1.-.24*wet),env,puddle*(.28+.56*fres));
    }
    if(night>.01){
      float lateral=(abs(car.y)-.79)/(.64+.125*max(0.,car.x));
      float beam=exp(-lateral*lateral)*smoothstep(1.7,5.,car.x)*(1.-smoothstep(6.,34.,car.x));
      base+=night*vec3(.40,.39,.34)*beam;
      for(int i=0;i<8;i++){
        vec2 d=world.xz-lamps[i].xy;
        float fall=max(0.,1.-dot(d,d)*.0085);
        base+=night*lamps[i].z*fall*fall*vec3(.44,.31,.19);
      }
      base+=night*vec3(.43,.018,.01)*exp(-length(vec2(car.x+2.6,abs(car.y)-.74))*1.65);
    }
    base*=1.-roadFX.y*contact*.78;
  }
  outC=fogged(base);
}`;

/* Particles, tyre marks, street lights, the sun itself: no lighting, straight
   colour and alpha.

   aUV is what tells a soft thing from a hard one, and it does it without a
   second program or a uniform to flip between them. A glow is built with its
   corners at (±1, ±1) and fades to nothing at radius one; a tyre mark is built
   with every corner at (0, 0), which is the centre of that falloff, so it comes
   out flat and fully opaque. One buffer, one draw, both shapes.

   Hard-edged glows were the first version of this, and a street lamp is six
   metres up while the camera is six metres up — so driving past one put a
   seven-metre opaque rectangle across half the screen. */
const SH_FX_V = `#version 300 es
in vec3 aPos; in vec4 aCol; in vec2 aUV;
uniform mat4 uVP;
out vec4 vC; out vec2 vU;
void main() { gl_Position = uVP * vec4(aPos, 1.0); vC = aCol; vU = aUV; }`;
const SH_FX_F = `#version 300 es
precision mediump float;
in vec4 vC; in vec2 vU;
out vec4 outC;
void main() {
  float a = vC.a * (1.0 - smoothstep(0.0, 1.0, length(vU)));
  if (a <= 0.004) discard;
  outC = vec4(vC.rgb, a);
}`;

/* A SIGN: one textured quad, alpha-cut, fogged like everything else so a name a
   quarter of a mile away fades into the haze with the building carrying it. It
   takes the theme's ambient rather than the sun, because a fascia sign is lit
   from in front at night and painted white by day, and either way it should not
   go black when it happens to face away from the sun. */
const SH_SIGN_V = `#version 300 es
in vec3 aPos; in vec2 aUV; in vec3 aInk0; in vec3 aInk1;
uniform mat4 uVP;
out vec2 vU; out float vD; out vec3 vI0; out vec3 vI1;
void main() {
  vec4 p = uVP * vec4(aPos, 1.0);
  gl_Position = p; vU = aUV; vD = p.w; vI0 = aInk0; vI1 = aInk1;
}`;
const SH_SIGN_F = `#version 300 es
precision mediump float;
in vec2 vU; in float vD; in vec3 vI0; in vec3 vI1;
uniform sampler2D uTex;
uniform vec3 uFog;
uniform vec2 uFogR;
uniform float uDay;
out vec4 outC;
void main() {
  vec4 t = texture(uTex, vU);
  if (t.a <= 0.02) discard;
  float f = clamp((vD - uFogR.x) / (uFogR.y - uFogR.x), 0.0, 1.0);
  /* The glyphs are white and their rim is black; multiplying by the ink colour
     tints the letters without touching the rim — black stays black whatever it
     is multiplied by — which is what lets a dark ink read against a pale stucco
     wall without losing its outline.

     BOTH THEMES' INKS RIDE IN THE MESH and a uniform picks between them. The
     colour is per BUILDING now, so it cannot be a uniform; and it cannot be one
     baked colour either, because a cell's geometry is built once and cached for
     as long as you are near it, while pressing N to swap dusk for daylight has
     to change every sign in the city on the same frame. Carrying both costs six
     floats a vertex on the smallest mesh in the world and keeps the theme
     switch free — and it keeps the arithmetic that derives them in ONE place,
     js/util.js, rather than restating the theme's wall transform in GLSL where
     it would quietly drift. */
  vec3 ink = mix(vI0, vI1, uDay);
  outC = vec4(mix(t.rgb * ink, uFog, f), t.a * (1.0 - f));
}`;

/* A TREE: two quads crossed at right angles, with one cutout texture on both.

   Which is how every tree in San Andreas is drawn, and it is the right answer
   for the same reason it was then. A tree has no flat sides, so any amount of
   modelled geometry is an approximation of a shape the eye already knows; a
   photograph of the silhouette is a better one, and it costs four triangles
   instead of twenty-one. Crossed rather than turned to face you because a
   billboard that pivots is obvious the moment two of them are near each other
   or you drive a circle round one — the cross has a real orientation, it just
   happens to look the same from most of them.

   ALPHA TESTED FOR ITS SHAPE, THEN BLENDED FOR ITS BODY, which is two different
   things and the distinction is what keeps this cheap.

   The cutout is still a hard test: a texel is leaf or it is not, and the ones
   that are not are discarded. That is what gives the silhouette a crisp edge and
   what lets the tree WRITE DEPTH like anything solid — so it is still drawn in
   any order, still lives in the same static per-cell mesh as the buildings, and
   still needs no sorting.

   What changed is that the leaf itself is only half opaque, so the street shows
   through it. Asked for, and it is the right call for this game: a plane tree in
   full leaf is two storeys of solid green standing between the camera and the
   road, and a chase camera behind a car spends a lot of its time looking through
   one. Half is enough to read as foliage and little enough to drive by.

   DEPTH IS STILL WRITTEN, which is the part that matters for everything drawn
   after this pass. The signs and the cars come later and are depth-tested
   against the trees, so a car behind a tree is still behind it. Turning depth
   writes off — the usual move for transparent geometry — would let every car in
   the city draw straight over the foliage in front of it. */
const SH_TREE_V = `#version 300 es
in vec3 aPos; in vec2 aUV;
uniform mat4 uVP;
out vec2 vU; out float vD;
void main() { vec4 p = uVP * vec4(aPos, 1.0); gl_Position = p; vU = aUV; vD = p.w; }`;
const SH_TREE_F = `#version 300 es
precision mediump float;
in vec2 vU; in float vD;
uniform sampler2D uTex;
uniform vec3 uFog, uLit;
uniform vec2 uFogR;
uniform float uAlpha;
out vec4 outC;
void main() {
  vec4 t = texture(uTex, vU);
  /* Half, not "greater than nothing". A soft edge kept as a fringe of
     half-transparent pixels writes depth for the whole fringe and punches a halo
     of nothing through whatever is behind it. This is the SHAPE test and it is
     unrelated to uAlpha below, which is how solid the leaf that survives it is. */
  if (t.a < 0.5) discard;
  float f = clamp((vD - uFogR.x) / (uFogR.y - uFogR.x), 0.0, 1.0);
  outC = vec4(mix(t.rgb * uLit, uFog, f), uAlpha);
}`;
/* How solid a leaf is. Half, as asked — see the note above SH_TREE_V for why a
   tree you can see the road through is the right answer for a chase camera. */
const TREE_ALPHA = 0.5;

/* THE CAR, which is the one thing in this world that is a MODEL rather than
   geometry generated from the map.

   Everything else here is built in world space and poured into a shared buffer,
   because a building never moves and a tyre mark never turns. A car does both,
   forty times a frame, and re-transforming four hundred triangles per car on the
   CPU to put them in a shared buffer would be several hundred thousand vertex
   transforms a frame in JavaScript for no reason at all. So the mesh is uploaded
   once, in the car's own coordinates, and each car is a model matrix.

   uMVP and uMLVP arrive pre-multiplied — the projection times the view times the
   model, worked out once per car on the CPU — so the vertex shader costs exactly
   what the static one costs and the whole difference is a handful of uniforms
   per draw.

   uNM is the awkward one and it is not the model matrix's rotation. The car's
   forward, lateral and up vectors have three DIFFERENT lengths, being half a
   length, half a width and half a height, so the model transform carries a
   non-uniform scale and normals pushed through it come out pointing off the
   surface — a long car would light as though it were leaning. The inverse
   transpose is what fixes that, and for a matrix whose columns are orthogonal it
   is just each column divided by its own length squared, which is what
   render3d.js hands over.

   THE PAINT IS A PALETTE LOOKUP, the same trick the ground uses. Slot zero is
   the car's own colour and changes per draw; the rest — glass, tyre, alloy, tail
   light, headlight, trim — are the same on every car in the city, which is what
   makes a pink car with black tyres possible at all. A mesh with one baked
   texture atlas, which is how the ready-made low-poly car kits are built, cannot
   do that: it would be one colour for the whole fleet. */
const SH_CAR_V = `#version 300 es
in vec3 aPos; in vec3 aNrm; in float aPal;
uniform mat4 uMVP, uMLVP;out vec3 localPos;uniform vec3 wheels;
uniform mat3 uNM;
out vec3 vN; out float vD; out vec4 vL; flat out int vP;
void main() {
  localPos=aPos;vec3 point=aPos;
  if(aPal==2.||aPal==3.){
    vec3 axle=vec3(sign(point.x)*.60,.435,sign(point.z)*.95);
    vec3 q=(point-axle)*vec3(2.,.725,1.);
    float s=sin(wheels.x),c=cos(wheels.x);
    q.xy=mat2(c,-s,s,c)*q.xy;
    if(point.x>0.){s=sin(wheels.y);c=cos(wheels.y);q.xz=mat2(c,s,-s,c)*q.xz;}
    point=axle+q/vec3(2.,.725,1.);
  }else point.x*=1.-wheels.z*smoothstep(.68,1.,point.x)*.14;
  vec4 p = uMVP * vec4(point, 1.0);
  gl_Position = p; vD = p.w;
  vN = uNM * aNrm;
  vP = int(aPal);
  vL = uMLVP * vec4(aPos, 1.0);
}`;

/* Lit as PAINT, not as masonry — the same reasoning as the uPaint branch next
   door. A car is a lacquered object under street lights and the 2D view draws it
   at full strength in both themes; running the dusk light over a neon pink car
   turns it into a grey one. So it keeps its colour and takes only enough shading
   to tell one panel from another, plus enough of the shadow term to sit in a
   shadow rather than glow in it.

   Two materials break that rule on purpose. Glass barely takes diffuse light at
   all and mostly shows what is opposite it, so it stays dark and reads as a hole
   rather than as a dark patch of paint. Lamps ignore the sun completely, because
   a tail light is a light. */
const SH_CAR_F = FS_HEAD + `flat in int vP;
uniform vec3 uCarPal[7];in vec3 localPos;uniform vec3 viewCar;uniform sampler2D wearMap,skyProbe,plate;uniform float ibl,coat;uniform float lacquer,lampPower;uniform vec3 autoLight;
void main() {
  vec3 nn = normalize(vN);
  float sh = sunlit();
  float d = max(dot(nn, uLdir), 0.0);
  vec3 c = uCarPal[vP];
  vec3 lit = c * (0.55 + 0.45 * d * sh);
  if (vP == 1) lit = c * (uAmb * 2.2 + uLcol * d * sh * 0.5) + vec3(0.035, 0.04, 0.055);
  if (vP >= 4 && vP <= 5) lit = c*lampPower;
  if(lacquer>.5&&(vP==0||vP==1||vP==3)){
    vec3 v=normalize(viewCar),r=reflect(-v,nn);
    float f=.06+.65*pow(1.-abs(dot(nn,v)),4.);
    vec3 env=mix(uAmb*.16,uFog,smoothstep(-.18,.36,r.y));
    vec3 orm=texture(wearMap,vec2(localPos.x+localPos.z,localPos.y)*.63).rgb;
    if(ibl>.5){
      vec2 uv=vec2(dot(r,uLdir),r.y)*.5+.5;
      env=textureLod(skyProbe,uv,vP==1?.2:orm.g*2.).rgb*2.;
      lit*=.78+.34*textureLod(skyProbe,vec2(.5,nn.y*.5+.5),3.).rgb;
    }
    f=mix(f,.69,orm.b*.5);
    if(vP==0)f*=coat;
    float dirt=.5+.5*sin(312.*localPos.x+sin(localPos.z*70.));
    lit=mix(lit,env,vP==1?.6:f)+coat*uLcol*pow(max(dot(r,uLdir),0.),96.)*sh;
    lit*=mix(1.,orm.r,.34)*(1.-.19*dirt*(1.-smoothstep(.4,1.,localPos.y)));
    vec3 halfV=normalize(v+uLdir);
    float nh=max(dot(halfV,nn),0.),a=max(.08,orm.g*orm.g);
    float t=nh*nh*(a*a-1.)+1.;
    lit+=coat*uLcol*sh*.012*a*a/(t*t+.0003);
  }
  if(vP==1){
    float border=smoothstep(.62,.74,abs(localPos.z));
    lit=mix(lit,vec3(.038,.041,.052),border*.8);
    if(localPos.x<-.65)lit*=.9+.1*smoothstep(.04,.21,fract(localPos.y*15.));
  }
  if(vP==4){
    float side=localPos.z;
    if(abs(side)<.43&&autoLight.x>.5)lit=vec3(1.6,1.55,1.35);
    if(side*autoLight.y>.54)lit=vec3(2.,.68,.04);
    float band=abs(localPos.y-1.14);
    float lens=1.-smoothstep(.13,.16,band);
    lit*=lens*(.76+.24*cos(localPos.y*53.));
    if(band<.022)lit*=.26;
    if(abs(side)>.63&&localPos.y>1.16)lit=mix(lit,vec3(.93,.36,.055),.69);
  }
  if(vP==6&&localPos.x< -1.03&&abs(localPos.z)<.28&&abs(localPos.y-.7)<.1){
    lit=texture(plate,vec2(.5+localPos.z/.56,.5-(localPos.y-.7)/.2)).rgb;
  }
  if(vP==6&&localPos.x< -1.05&&localPos.y<.53){
    float r=length((localPos.zy-vec2(.50,.43))*vec2(1.,.86));
    lit=mix(vec3(.025),vec3(.53),smoothstep(.052,.075,r));
  }
  if(vP==0&&abs(localPos.z)>.75)lit*=1.-autoLight.z*.65*step(.97,fract(localPos.y*26.+sin(localPos.x*14.)));
  if(vP==3)lit*=.4+.6*step(.45,fract(atan(localPos.y-.435,(abs(localPos.x)-.60)*2.75)*.96));
  outC = fogged(lit);
}`;

/* THE SKY, which used to be gl.clearColor and one flat number.

   A real sky is never one colour. It is deep overhead and pale at the horizon,
   because looking up is a short path through the air and looking level is a very
   long one — and that gradient is most of what tells you a picture was taken
   outdoors. The reference photograph makes the point better than any amount of
   tuning: the blue directly above the roofline is several shades darker than the
   blue between the buildings.

   It is drawn as ONE TRIANGLE covering the screen, not two, and not a quad: a
   single oversized triangle has no seam down the diagonal where the two halves
   of a quad meet, and shades fewer fragments. gl_VertexID makes it, so it needs
   no vertex buffer at all.

   The view ray comes from the camera's own basis passed as a mat3 rather than
   from inverting the view-projection, because the three vectors are sitting
   right there in the view matrix and a 4×4 inverse is a hundred lines this file
   would then have to keep correct. Scale the columns by the tangents of the half
   angles and the interpolated result IS the world-space direction through that
   pixel. */
const SH_SKY_V = `#version 300 es
uniform mat3 uCamB;
out vec3 vDir;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0;
  vDir = uCamB * vec3(p, 1.0);
  gl_Position = vec4(p, 1.0, 1.0);
}`;
const SH_SKY_F = `#version 300 es
precision mediump float;
in vec3 vDir;
uniform vec3 uZen, uHor, uLdir, uGlow;
uniform highp vec2 uCloud;
highp float humidity(highp vec2 p){
  return fract(sin(dot(mod(p,85.),vec2(113.19,76.35)))*17483.71);
}
highp float cloudNoise(highp vec2 p){
  highp vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(humidity(i),humidity(i+vec2(1,0)),f.x),mix(humidity(i+vec2(0,1)),humidity(i+1.),f.x),f.y);
}
out vec4 outC;
void main() {
  vec3 d = normalize(vDir);
  /* pow on the height, not the height itself: a linear ramp puts the pale band
     halfway up the screen, where no sky has ever put it. The horizon haze is a
     thin thing hugging the skyline and the blue takes over quickly above it. */
  float up = clamp(d.y, 0.0, 1.0);
  vec3 c = mix(uHor, uZen, pow(up, 0.42));
  /* Below the horizon is haze fading down, so a camera tipped forward over a
     crest does not show a hard edge under the ground it is about to draw. */
  c = mix(c, uHor, clamp(-d.y * 6.0, 0.0, 1.0));
  // the sun's or moon's own glow spread into the air around it
  float g = pow(max(dot(d, uLdir), 0.0), 5.0);
  if(up>.005&&uCloud.x>.01){
    highp vec2 p=d.xz/(up+.11)*1.15+vec2(.012,.004)*uCloud.y;
    float n=cloudNoise(p)*.6+cloudNoise(2.4*p)*.26+cloudNoise(5.1*p)*.14;
    c=mix(c,uHor*(.52+.48*n),smoothstep(.13,.69,n)*uCloud.x*smoothstep(.0,.13,up));
  }
  outC = vec4(c + uGlow * g*(1.-.85*uCloud.x), 1.0);
}`;

/* The shadow pass. Position in, depth out, nothing else — the fragment shader
   writes no colour because there is no colour buffer attached to write it to. */
const SH_DEP_V = `#version 300 es
in vec3 aPos;
uniform mat4 uVP;
void main() { gl_Position = uVP * vec4(aPos, 1.0); }`;
const SH_DEP_F = `#version 300 es
precision mediump float;
void main() {}`;

/* ------------------------------ state ------------------------------ */
const G3 = {
  ready: false,
  lit: null, gnd: null, fx: null, dep: null, sky: null, car: null,   // programs
  carVao: null, carN: 0,                          // the car mesh, uploaded once
  skyVao: null,                                   // the fullscreen triangle's empty VAO
  sm: null,                                       // the shadow map, or null
  cells: new Map(),                               // key -> built cell
  idx: new Map(),                                 // key -> buildings by centroid
  seen: 0,                                        // how much of W.buildings is indexed
  roadN: -1, parkN: -1,                           // world-shape signature, for invalidation
  VP: M4.make(), V: M4.make(), Pm: M4.make(),
  Vl: M4.make(), Pl: M4.make(), LVP: M4.make(),   // the sun's point of view
  planes: [],
  cars: null, fxm: null,                          // per-frame streams
  cam: { h: 0, d: 15, y: 7, ex: 0, ey: 0, ez: 0 },
  // set by the test hook only: renders the identical frame with the sun's
  // shadows switched off, so a difference can be attributed to exactly one thing
  noShadow: false,
  noWin: false, plainCars: false,
  built: 0, drawn: 0, tris: 0, shadowTris: 0
};

/* Scratch for the per-car draws. Allocated once: a frame with forty cars in it
   would otherwise make forty matrices, forty normal matrices and forty of each
   product, every frame, for the garbage collector to deal with mid-drive. */
const CARM = { m: M4.make(), nm: new Float32Array(9), mvp: M4.make(), mlvp: M4.make(),
               pal: new Float32Array(21) };

const cellKey = (kx, kz) => kx + ',' + kz;
const cellOf = v => Math.floor(v / CELL3);

function initGL3() {
  if (G3.ready) return true;
  const gl = GL.gl;
  if (!gl) return false;
  G3.lit = GL.program(SH_LIT_V, SH_LIT_F(false));      // no discard: nearly every cell
  G3.litGate = GL.program(SH_LIT_V, SH_LIT_F(true));   // the few with a road through them
  G3.gnd = GL.program(SH_GND_V, SH_GND_F);
  G3.fx = GL.program(SH_FX_V, SH_FX_F);
  G3.dep = GL.program(SH_DEP_V, SH_DEP_F);
  G3.sky = GL.program(SH_SKY_V, SH_SKY_F);
  G3.car = GL.program(SH_CAR_V, SH_CAR_F);
  G3.sign = GL.program(SH_SIGN_V, SH_SIGN_F);
  G3.tree = GL.program(SH_TREE_V, SH_TREE_F);
  {
    const m = carMesh();
    const mesh = GL.mesh(m, [[G3.car.a.aPos, 3], [G3.car.a.aNrm, 3], [G3.car.a.aPal, 1]]);
    G3.carVao = mesh ? mesh.vao : null;
    G3.carN = mesh ? mesh.n : 0;
  }
  /* A draw call with no attributes still needs SOME vertex array bound, and
     whatever was left bound from the last mesh would have its attributes enabled
     and its buffer read — legal, but it makes a driver fetch data nothing uses.
     One empty VAO, made once. */
  G3.skyVao = gl.createVertexArray();
  /* A shadow map is a nice-to-have, not a requirement. If the depth texture will
     not allocate — an old driver, a tight memory budget — uSmap.y stays zero and
     every surface reports itself fully lit, which is the picture this had before
     shadows existed rather than a black screen. */
  G3.sm = GL.shadowMap(shadowSizeFor(Math.floor(VW * DPR) * Math.floor(VH * DPR)));
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.CULL_FACE);
  gl.cullFace(gl.BACK);
  G3.ready = true;
  return true;
}

/* A lost context takes every buffer, texture and program with it. Drop the lot
   and let the next frame notice G3.ready is false and build it again. */
function glContextLost() {
  CityFX.rearCopy=CityFX.rearView=CityFX.wingView=null;
  CityFX.plate=CityFX.shop=CityFX.mist=CityFX.probe=CityFX.wear=null;
  CityFX.prog=CityFX.mirror=CityFX.scene=CityFX.post=null;
  G3.ready = false;
  G3.cells.clear();
  G3.cars = G3.fxm = null;
  G3.sm = null;
  G3.skyVao = null;
  G3.carVao = null; G3.carN = 0;
  GL.gl = null;
}

/* ------------------------------ the index ------------------------------ */
/* Buildings, filed by the cell their centroid falls in. Appended to as tiles
   stream in; thrown away and rebuilt whole when the world SHRINKS, because
   evictFarTiles filters W.buildings and there is no way to tell from the outside
   which ones went. That happens every few hundred metres at most, and rebuilding
   an index over a few thousand centroids is well under a millisecond — the
   expensive part is the GPU geometry, and only the cells still on screen get
   rebuilt, one per frame. */
/* A building ALREADY in the world has changed, so whatever was built for its
   cell is now out of date. syncIndex3 covers buildings that are new — it drops
   the cell of every arrival — but not one that has been standing for a minute
   and has just been handed the name of the shop on its ground floor. Called
   from world.js when that happens; a no-op before the chase view has ever been
   switched on, which is why it checks for the map at all. */
function dirtyCellAt(x, z) {
  if (!G3.cells) return;
  const k = cellKey(cellOf(x), cellOf(z));
  const c = G3.cells.get(k);
  if (c) { freeCell(c); G3.cells.delete(k); }
}

function syncIndex3() {
  if (W.buildings.length < G3.seen) {
    G3.idx.clear();
    dropAllCells();
    G3.seen = 0;
  }
  for (let i = G3.seen; i < W.buildings.length; i++) {
    const b = W.buildings[i];
    const k = cellKey(cellOf(b.cx), cellOf(b.cy));
    const a = G3.idx.get(k);
    if (a) a.push(b); else G3.idx.set(k, [b]);
    // whatever was already built for that cell is now missing a building
    const c = G3.cells.get(k);
    if (c) { freeCell(c); G3.cells.delete(k); }
  }
  G3.seen = W.buildings.length;

  /* Roads and parks have no per-cell index — they are walked from the spatial
     hash at build time — so a change in either invalidates everything. Roads
     only ever grow once a skeleton is up, so in practice this fires while a
     district streams in and then never again. */
  if (W.roads.length !== G3.roadN || W.parks.length !== G3.parkN) {
    G3.roadN = W.roads.length; G3.parkN = W.parks.length;
    dropAllCells();
  }
}
function freeCell(c) { GL.free(c.gnd); GL.free(c.lit); GL.free(c.sgn); GL.free(c.tre); GL.free(c.wood); }
function dropAllCells() {
  for (const c of G3.cells.values()) freeCell(c);
  G3.cells.clear();
}

/* ------------------------------ cell geometry ------------------------------ */
/* A quad from four corners, with one normal, into a ground buffer. */
function gquad(o, ax, ay, az, bx, by, bz, cx2, cy2, cz2, dx, dy, dz, nx, ny, nz, pal) {
  o.push(ax, ay, az, nx, ny, nz, pal, bx, by, bz, nx, ny, nz, pal, cx2, cy2, cz2, nx, ny, nz, pal);
  o.push(ax, ay, az, nx, ny, nz, pal, cx2, cy2, cz2, nx, ny, nz, pal, dx, dy, dz, nx, ny, nz, pal);
}

/* A polyline drawn as a flat ribbon lying on the ground.

   Long segments are cut down to SEG_MAX so the ribbon follows the hills instead
   of tunnelling through them — a 200 m straight drawn as one quad is a straight
   line in space, and the hill it crosses comes through the middle of the road.
   And each interior joint gets a patch across it, because 3D has no equivalent
   of the round line joins the 2D renderer leans on: without it every bend in
   every street has a notch bitten out of the outside of it. */
function ribbon(o, pts, w, pal, lift, x0, z0, x1, z1) {
  const hw = w * .5;
  for (let i = 1; i < pts.length; i++) {
    const ax = pts[i - 1].x, az = pts[i - 1].y, bx = pts[i].x, bz = pts[i].y;
    // only the segments belonging to this cell, decided by midpoint so a road
    // crossing four cells is drawn once in each and never twice in either
    const mx = (ax + bx) * .5, mz = (az + bz) * .5;
    if (mx < x0 || mx >= x1 || mz < z0 || mz >= z1) continue;
    const dx = bx - ax, dz = bz - az;
    const L = Math.hypot(dx, dz);
    if (L < 1e-4) continue;
    const ux = dx / L, uz = dz / L;
    const px = -uz * hw, pz = ux * hw;
    const steps = Math.max(1, Math.ceil(L / SEG_MAX));
    for (let s = 0; s < steps; s++) {
      const t0 = s / steps, t1 = (s + 1) / steps;
      const sx = ax + dx * t0, sz = az + dz * t0;
      const ex = ax + dx * t1, ez = az + dz * t1;
      const y0 = terrainH(sx - px, sz - pz) + lift, y1 = terrainH(sx + px, sz + pz) + lift;
      const y2 = terrainH(ex + px, ez + pz) + lift, y3 = terrainH(ex - px, ez - pz) + lift;
      gquad(o, sx - px, y0, sz - pz, sx + px, y1, sz + pz,
               ex + px, y2, ez + pz, ex - px, y3, ez - pz, 0, 1, 0, pal);
    }
    // the patch over the joint into the next segment
    if (i < pts.length - 1) {
      const nx2 = pts[i + 1].x - bx, nz2 = pts[i + 1].y - bz;
      const nl = Math.hypot(nx2, nz2);
      if (nl > 1e-4) {
        let jx = ux + nx2 / nl, jz = uz + nz2 / nl;
        const jl = Math.hypot(jx, jz) || 1;
        jx /= jl; jz /= jl;
        const qx = -jz * hw, qz = jx * hw, rx = jx * hw, rz = jz * hw;
        const y = terrainH(bx, bz) + lift;
        gquad(o, bx - qx - rx, y, bz - qz - rz, bx + qx - rx, y, bz + qz - rz,
                 bx + qx + rx, y, bz + qz + rz, bx - qx + rx, y, bz - qz + rz, 0, 1, 0, pal);
      }
    }
  }
}

/* The dashed centre line, as real dashes. Only on roads wide enough to have one,
   which is the same test the 2D renderer makes. */
function dashes(o, pts, lift, x0, z0, x1, z1) {
  // A narrow 17 cm stripe at real road scale.
  const ON = 3.2, OFF = 5.4, HW = .085;
  for (let i = 1; i < pts.length; i++) {
    const ax = pts[i - 1].x, az = pts[i - 1].y, bx = pts[i].x, bz = pts[i].y;
    const mx = (ax + bx) * .5, mz = (az + bz) * .5;
    if (mx < x0 || mx >= x1 || mz < z0 || mz >= z1) continue;
    const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz);
    if (L < ON) continue;
    const ux = dx / L, uz = dz / L, px = -uz * HW, pz = ux * HW;
    for (let d = 0; d + ON < L; d += ON + OFF) {
      const sx = ax + ux * d, sz = az + uz * d;
      const ex = ax + ux * (d + ON), ez = az + uz * (d + ON);
      const y = terrainH((sx + ex) * .5, (sz + ez) * .5) + lift;
      gquad(o, sx - px, y, sz - pz, sx + px, y, sz + pz,
               ex + px, y, ez + pz, ex - px, y, ez - pz, 0, 1, 0, PAL_LINE);
    }
  }
}

/* A POLYGON CUT DOWN TO A RECTANGLE — Sutherland–Hodgman, four half-planes.

   Each pass keeps the vertices on the inside of one edge and inserts the crossing
   point wherever the outline steps over it, so a convex window like a cell always
   leaves a simple polygon that earClip can triangulate. A shape entirely outside
   comes back empty, which the caller reads as "nothing of this park is here". */
const cutAt = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
function clipToCell(pts, x0, z0, x1, z1) {
  const inside = [p => p.x >= x0, p => p.x <= x1, p => p.y >= z0, p => p.y <= z1];
  const cross = [
    (a, b) => cutAt(a, b, (x0 - a.x) / ((b.x - a.x) || 1e-9)),
    (a, b) => cutAt(a, b, (x1 - a.x) / ((b.x - a.x) || 1e-9)),
    (a, b) => cutAt(a, b, (z0 - a.y) / ((b.y - a.y) || 1e-9)),
    (a, b) => cutAt(a, b, (z1 - a.y) / ((b.y - a.y) || 1e-9))
  ];
  let cur = pts;
  for (let k = 0; k < 4 && cur.length; k++) {
    const next = [];
    for (let i = 0, j = cur.length - 1; i < cur.length; j = i++) {
      const A = cur[j], B = cur[i];
      const ia = inside[k](A), ib = inside[k](B);
      if (ib) { if (!ia) next.push(cross[k](A, B)); next.push(B); }
      else if (ia) next.push(cross[k](A, B));
    }
    cur = next;
  }
  return cur;
}

/* THE NAME OVER THE DOOR.

   OpenStreetMap knows what a great many of these buildings are called — 329 of
   the 3502 in the bundled Stari grad capture carry a name, and the shops and
   garages inside the rest carry their own. A city where the casino says GRAND
   CASINO ADMIRAL across its parapet is a different place from one made of
   anonymous boxes, and it is the single cheapest thing that can be done with
   data already in the payload.

   A SIGN IS A TEXTURE, and text is the one thing WebGL cannot draw. So the
   letters are painted with the 2D canvas — the same one the radar uses — into a
   shared atlas, and each sign is one quad reading one cell of it. The atlas is
   allocated once at a fixed size and written a cell at a time with
   texSubImage2D, because re-uploading a megabyte every time a new shop comes
   into view is exactly the kind of thing that turns a smooth drive into a
   stutter.

   Sixty-four cells, and no eviction. Signs are baked into a cell's static mesh
   with their texture coordinates already in the buffer, so recycling a slot
   would silently rename a building three streets back. When the atlas is full,
   later names simply do not get a sign — which is a city with fewer signs in it,
   not a city with wrong ones. */
const SIGN_W = 256, SIGN_H = 64, SIGN_COLS = 4, SIGN_ROWS = 16;
const SIGN_MAX = SIGN_COLS * SIGN_ROWS;
const SIGN = { tex: null, cv: null, g: null, map: new Map(), n: 0 };

function signSlot(text) {
  if (SIGN.map.has(text)) return SIGN.map.get(text);
  if (SIGN.n >= SIGN_MAX) return null;
  const gl = GL.gl;
  if (!gl) return null;
  if (!SIGN.tex) {
    SIGN.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, SIGN.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, SIGN_W * SIGN_COLS, SIGN_H * SIGN_ROWS,
                  0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    SIGN.cv = document.createElement('canvas');
    SIGN.cv.width = SIGN_W; SIGN.cv.height = SIGN_H;
    SIGN.g = SIGN.cv.getContext('2d');
  }
  const i = SIGN.n++;
  const col = i % SIGN_COLS, row = (i / SIGN_COLS) | 0;
  const g = SIGN.g;
  g.clearRect(0, 0, SIGN_W, SIGN_H);
  /* Upper case and the HUD's condensed face, because that is what a fascia sign
     looks like and because narrow letters fit more of a long Serbian name across
     a wall. Cyrillic and Latin both come out of the same font stack. */
  const label = text.toUpperCase();
  const face = getComputedStyle(document.body).getPropertyValue('--hud');
  g.textBaseline = 'alphabetic';
  g.textAlign = 'left';
  /* SHRUNK TO FIT, NOT SQUEEZED. The first version scaled the letters
     horizontally to make a long name fit the cell, which turned GRAND CASINO
     ADMIRAL into a column of vertical bars. A name that needs more room gets a
     smaller point size instead, and the QUAD gets wider — because a long name
     genuinely is wider relative to its height, and the sign on the wall should
     say so. */
  const room = SIGN_W - 10;
  let px = 46;
  g.font = px + 'px ' + face;
  const w0 = Math.max(1, g.measureText(label).width);
  if (w0 > room) { px = Math.max(13, Math.floor(px * room / w0)); g.font = px + 'px ' + face; }
  const m = g.measureText(label);
  const asc = m.actualBoundingBoxAscent || px * 0.72;
  const dsc = m.actualBoundingBoxDescent || 0;
  const x = 5, y = Math.min(SIGN_H - 5, (SIGN_H + asc - dsc) / 2);
  // a dark rim so white letters still read against a pale stucco wall
  g.lineWidth = Math.max(3, px * 0.12); g.lineJoin = 'round';
  g.strokeStyle = 'rgba(0,0,0,.55)';
  g.strokeText(label, x, y);
  g.fillStyle = '#fff';
  g.fillText(label, x, y);
  gl.bindTexture(gl.TEXTURE_2D, SIGN.tex);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, col * SIGN_W, row * SIGN_H,
                   gl.RGBA, gl.UNSIGNED_BYTE, SIGN.cv);
  /* THE QUAD IS THE INK, not the cell. Mapping the whole 256x64 cell onto the
     wall would hang the letters in the middle of a large invisible rectangle —
     they would come out a third of the size asked for, with the rest of the sign
     padding. So the box the glyphs actually cover is measured and only that is
     mapped, which makes `h` on the wall the height of the letters themselves. */
  const pad = 4;
  const bx0 = Math.max(0, x - pad), bx1 = Math.min(SIGN_W, x + Math.min(room, m.width) + pad);
  const by0 = Math.max(0, y - asc - pad), by1 = Math.min(SIGN_H, y + dsc + pad);
  const AW = SIGN_W * SIGN_COLS, AH = SIGN_H * SIGN_ROWS;
  const s = {
    u0: (col * SIGN_W + bx0) / AW,
    u1: (col * SIGN_W + bx1) / AW,
    v0: (row * SIGN_H + by0) / AH,
    v1: (row * SIGN_H + by1) / AH,
    aspect: (bx1 - bx0) / Math.max(1, by1 - by0)
  };
  SIGN.map.set(text, s);
  return s;
}

/* Letters standing off the wall they are bolted to, which is what stops them
   fighting the masonry for the same depth and is also what a channel-letter sign
   physically does. */
const SIGN_STANDOFF = 0.18;
/* Worked out separately from the pushing so a test can ask where a sign WOULD go
   without reading it back off the GPU. Returns null when the building does not
   get one, and otherwise the two ends of the sign, its top and bottom, and the
   wall it is on. */
function signQuad(b, fp, wind, top, foot) {
  const s = signSlot(b.sign);
  if (!s) return null;
  /* THE WIDEST WALL GETS IT. A name goes on the front of a building, and the
     front of a building in a footprint with no other information is its longest
     side — which for a block on a corner is the one facing the main road.

     TIES GO TO THE WALL FACING SOUTH, and they have to be broken by something,
     because "the first one I found" depends on which vertex OpenStreetMap
     happened to start the ring at and which way round it wound it. A square
     building has four equally widest walls, so the same building drawn from the
     same place would put its name on a different one depending on how the
     outline was listed — winding.mjs exists to catch exactly that and duly
     caught it, half a per cent of the frame moving, all of it lettering.

     South rather than a coin toss because at 44° north that is the lit side and
     the side a boulevard is usually on. Breaking the tie on the midpoint instead
     was the first attempt: also deterministic, and it hung half the signs on
     north walls where the test camera could not see them and neither could a
     driver. */
  const n = fp.length;
  let a = null, c = null, bl = 0, bs = -2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const L = Math.hypot(fp[i].x - fp[j].x, fp[i].y - fp[j].y);
    if (L < 10) continue;                     // no wall worth signing
    // the outward normal of this wall, and how far south it points
    const u = wind > 0 ? fp[i] : fp[j], v = wind > 0 ? fp[j] : fp[i];
    const south = (v.x - u.x) / L;            // nz of (-(ez), ex): +1 is due south
    const win = !a ? true
      : L > bl + 0.05 ? true
      : L < bl - 0.05 ? false
      : south > bs;
    if (win) { a = fp[j]; c = fp[i]; bl = L; bs = south; }
  }
  if (!a) return null;
  const p = wind > 0 ? c : a, q = wind > 0 ? a : c;
  const ex = (q.x - p.x) / bl, ez = (q.y - p.y) / bl;
  const nx = -ez, nz = ex;                    // outward, matching the wall's own
  /* SIZED OFF THE BUILDING, THEN CUT DOWN TO THE WALL. Letters get a fifth of
     the facade's height, which is what a fascia sign takes on a real one, and
     the width follows from the name's own proportions. Only if that would run
     off the end of the wall does the width lead instead — a long name on a
     narrow shopfront gets smaller letters, exactly as it would in the street.

     Doing it the other way round was the first attempt and produced seven metres
     of lettering on a ninety-metre casino: a stamp, not a sign. */
  const wallH = top - foot;
  let h = clamp(wallH * 0.20, 1.2, 6);
  let w = h * s.aspect;
  if (w > bl * 0.8) { w = bl * 0.8; h = w / s.aspect; }
  if (h < 0.8) return null;                   // too small to read; leave it off
  const cxp = p.x + ex * bl / 2, czp = p.y + ez * bl / 2;
  const y1 = top - Math.max(0.5, h * 0.35), y0 = y1 - h;
  if (y0 < foot + 0.5) return null;           // no room under the roofline
  const ox = nx * SIGN_STANDOFF, oz = nz * SIGN_STANDOFF;
  const L = { x: cxp - ex * w / 2 + ox, z: czp - ez * w / 2 + oz };
  const R = { x: cxp + ex * w / 2 + ox, z: czp + ez * w / 2 + oz };
  return { L, R, y0, y1, s, w, h, wall: bl };
}
/* THE BUILDING'S OWN COLOUR, WORKED OUT ONCE AND CARRIED BY THE VERTICES.

   Both themes' inks go in, because a cell is built once and kept while you are
   near it and the theme can change under it — see the note in the shader. The
   material is the same [r,g,b] the wall is drawn from, so a caption and the
   thing it is bolted to are the same colour by construction rather than by two
   pieces of code agreeing.

   b.food is still parsed and still tested; it simply no longer picks a colour,
   because every caption now takes its building's. It is left in place as the
   hook it would need to be if an accent for eateries is ever wanted back. */
const SIGN_MAT = [180, 178, 172];
function pushSign(out, b, fp, wind, top, foot) {
  const q = signQuad(b, fp, wind, top, foot);
  if (!q) return;
  const { L, R, y0, y1, s } = q;
  const mat = b.mWall || SIGN_MAT;
  const d = signInk(mat, 'dusk'), y = signInk(mat, 'day');
  const i0 = d[0] / 255, i1 = d[1] / 255, i2 = d[2] / 255;
  const j0 = y[0] / 255, j1 = y[1] / 255, j2 = y[2] / 255;
  out.push(L.x, y0, L.z, s.u0, s.v1, i0, i1, i2, j0, j1, j2,
           R.x, y0, R.z, s.u1, s.v1, i0, i1, i2, j0, j1, j2,
           R.x, y1, R.z, s.u1, s.v0, i0, i1, i2, j0, j1, j2);
  out.push(L.x, y0, L.z, s.u0, s.v1, i0, i1, i2, j0, j1, j2,
           R.x, y1, R.z, s.u1, s.v0, i0, i1, i2, j0, j1, j2,
           L.x, y1, L.z, s.u0, s.v0, i0, i1, i2, j0, j1, j2);
}

/* STREET TREES.

   Belgrade's boulevards are lined with plane trees and its blocks are green
   behind them, and a city drawn without any is a model of a city rather than a
   place. OpenStreetMap does map individual trees, but sparsely and unevenly —
   whole avenues that plainly have them carry none — so these are generated
   instead, which was the way it was asked for.

   WHERE A TREE CAN ACTUALLY STAND: on the verge beside a drivable road, off the
   tarmac, and not inside a building. The first two are grid lookups the game
   already keeps for the off-road penalty; the third is the same bucket walk that
   marks a POI's building. Anything that fails is simply not planted, so a tree
   never appears in a wall or in the middle of a carriageway.

   AND IN THE SAME PLACE EVERY TIME. The position along the road decides
   everything — spacing, height, how green it is — through a hash of the
   coordinate, so a cell dropped and rebuilt comes back identical and two
   players in the same street see the same trees. The spacing is walked from the
   start of each SEGMENT rather than from the cell, so a tree lands in exactly
   one cell and the row does not restart at every cell boundary. */
const TREE_GAP = 9, TREE_VERGE = 2.6;
/* Integer hash rather than sin(): the argument here is a world coordinate that
   reaches ±18000, and sin() of a number that size has almost no fraction left —
   the same reason the window shader carries its own. */
function hash2(x, z) {
  let h = Math.imul(Math.round(x * 8) | 0, 374761393) ^ Math.imul(Math.round(z * 8) | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function insideBuilding(x, y) {
  const arr = W.buckets.get(Math.floor(x / W.bcell) + ',' + Math.floor(y / W.bcell));
  if (!arr) return false;
  for (const bi of arr) {
    const b = W.buildings[bi];
    if (x < b.bb.x0 || x > b.bb.x1 || y < b.bb.y0 || y > b.bb.y1) continue;
    if (pointInPoly(b.pts, x, y)) return true;
  }
  return false;
}
/* THE TREE ITSELF, painted once into a texture.

   Drawn rather than downloaded, for the same reason everything else here is:
   this game has no assets, it has code, and a plane tree is a trunk and a mass
   of overlapping foliage. Two dozen circles with a little variation in size and
   tone gives a silhouette with holes near the edges, which is what stops a
   cutout tree reading as a green lollipop.

   PREMULTIPLIED BY NOTHING AND FILTERED WITHOUT MIPMAPS. The alpha test wants a
   hard edge; a mipmapped cutout fades its own silhouette away at distance and
   the avenue thins out as you drive down it. */
const TREE_TEX = { tex: {} };

/* THE TREES ARE ARITHMETIC. js/proctex.js grows them at load out of a recursive
   branching and two scales of fBm — see the long note at the top of that file for
   why those two fractals and not others. There used to be three .js files here
   holding 216 KB of base64 photographs; there is now nothing to decode, nothing
   to wait for, and no fallback path, because generation is synchronous and cannot
   half-arrive the way an <img> could. */

/* Which set the theme wants, resolved every time rather than cached: the answer
   changes when the sun goes down. */
function treeKind() { return themeName === 'day' ? 'day' : 'night'; }

/* Keep the baked lighting. Each atlas is generated
   under the light it belongs to: the night one is lit from below by the street
   lamp under it, the day one from above. Running the theme over either a second
   time leaves a black smudge on the pavement at night and a tree in permanent
   shade by day. `th` is kept because soft3d.js reads the middle component. */
function treeLit(th) {
  if(treeKind()==='night')return [.70,.70,.70];
  // Transmitted daylight lifts the canopy against bright, hazy skies.
  const lift=.18*clamp(th.lc[0],0,1);
  return [1+lift,1+lift,1+lift*.65];
}

/* Named separately from the upload, because the renderer that most needs this is
   the one with no GL to upload it to: soft3d.js draws the same canvas with
   drawImage. */
function treeCanvas() { return procTreeAtlas(treeKind()); }

/* THE WALL RENDER, uploaded once. js/proctex.js generates a seamless grey tile —
   broad patches, ridged cracks and fine aggregate, all periodic so the tile wraps
   by construction rather than by cross-fading its own edges. The wall shader
   multiplies it over whatever colour the theme gave the masonry.

   MIPMAPPED AND REPEATING, which is the opposite of what the tree wants and for
   the opposite reason. A cutout has a silhouette to protect and no repetition, so
   mipmapping fades it away at distance; this repeats every four metres, so by the
   time a block is far enough to matter there are several tiles to a pixel and
   what you want is their average. Without mipmaps a distant facade is crawling
   static. */
const GRIME = { tex: null };
function grimeTexture() {
  const gl = GL.gl;
  if (!gl) return null;
  if (GRIME.tex) return GRIME.tex;
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, procWallTile());
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  GRIME.tex = tex;
  return tex;
}
/* How much of it to mix in. Not a theme value: render is a fact about the
   building, not about the time of day. */
const GRIME_K = 0.80;

/* HOW MANY TREES ARE IN THE ATLAS, and the reason it is one number rather than
   one per kind: the column a tree uses is baked into its cell's UVs, and the
   theme can change under a cell that was built hours ago. Both atlases are laid
   out the same way, and this is where both renderers read the count from. */
function treeCols() { return TREE_COLS_N; }

function treeTexture() {
  const kind = treeKind();
  if (TREE_TEX.tex[kind]) return TREE_TEX.tex[kind];
  const gl = GL.gl;
  if (!gl) return null;
  const cv = treeCanvas();
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  TREE_TEX.tex[kind] = tex;
  return tex;
}

/* Two quads, crossed, both carrying one tree out of the atlas. Four triangles,
   twenty floats a vertex fewer than the old crown, and a shape the eye reads as a
   tree from any direction rather than as a faceted blob from one.

   WHICH TREE, AND WHICH WAY ROUND. One tree stamped down both verges of a
   boulevard reads as wallpaper however good the tree is. The texture holds two,
   and each tree picks its column from its own hash and is mirrored on half of
   those — four apparent trees out of one texture and one draw call, since the
   mirror is a swap of two floats that were going into the buffer anyway.

   Off SEPARATE hashes rather than off bits of `k`, which is already spoken for by
   the height and the rotation: a column that correlated with height would give
   every young tree the same size and undo the point of having two. */
/* HOW TALL A TREE IS, in one place because two renderers draw it. The GL path
   bakes the height into the geometry and the software path projects a foot and a
   top; they used to carry a copy each of `8.5 + k * 5.0`, which is the kind of
   duplicate that stays right until the day somebody changes one of them.

   AND UP TO THREE TIMES THAT IN A PARK. Asked for as "3x higher than usual"
   first, and then as "not only 3x tall but in random range from 1x to 3x" — so
   the multiplier is a range now rather than a number. A street tree is 8.5 to
   13.5 m; a park tree is that times anything from one to three, which puts the
   band at 8.5 to 40.5 and means a park is saplings and half-grown trees under a
   few mature ones rather than a stand of identical giants. That is what a real
   park looks like, and it is cheaper: the fill a tree costs goes with the square
   of its height, so the average park tree is now a good deal less than the 3x
   one it replaces.

   OFF A SEPARATE HASH from the base height, for the reason the paragraph above
   this one gives about the atlas column: hash2(x, z) is already spoken for, and
   a multiplier drawn from the same number would hand every tall-for-its-kind
   tree the big multiplier as well. The two would compound, the band would come
   out bimodal — a crowd of small ones and a crowd of enormous ones with nothing
   between — and the point of a range is the middle of it.

   The multiplier is applied to the height alone; the width follows from it in
   pushTree, so a big tree is a big tree and not a stretched one. */
const TREE_H = 8.5, TREE_H_VAR = 5.0, PARK_TALL = 3;
function treeHeight(x, z, tall) {
  const k = TREE_H + hash2(x, z) * TREE_H_VAR;
  return tall ? k * (1 + hash2(x + 5.13, z - 3.77) * (PARK_TALL - 1)) : k;
}
function pushTree(o, x, z, note, tall) {
  const k = hash2(x, z);
  const y = terrainH(x, z);
  const H = treeHeight(x, z, tall);           // 8.5 to 13.5 m, or three times it
  const Wd = H * 0.62;                        // the texture is about as wide as tall
  note(y); note(y + H);
  const a = k * Math.PI;                      // each tree turned a little, from its own hash
  const c1 = Math.cos(a) * Wd / 2, s1 = Math.sin(a) * Wd / 2;
  const c2 = Math.cos(a + Math.PI / 2) * Wd / 2, s2 = Math.sin(a + Math.PI / 2) * Wd / 2;
  const cols = treeCols();
  const col = Math.min(cols - 1, Math.floor(hash2(x, z + 7.77) * cols));
  const mir = hash2(x + 7.77, z) < 0.5;
  /* HELD OFF THE COLUMN BOUNDARY BY HALF A TEXEL. Sampling is linear, so a u of
     exactly 0.5 on a two-column atlas blends the last texel of one tree with the
     first texel of the next — which draws a faint vertical line down the middle
     of every crown. The atlases are 160 and 192 pixels a column, so two
     thousandths clears both, and it costs a third of a pixel off each edge. */
  const e = 0.002;
  const lo = col / cols + e, hi = (col + 1) / cols - e;
  const uL = mir ? hi : lo, uR = mir ? lo : hi;
  const quad = (dx, dz) => {
    o.push(x - dx, y, z - dz, uL, 0,
           x + dx, y, z + dz, uR, 0,
           x + dx, y + H, z + dz, uR, 1);
    o.push(x - dx, y, z - dz, uL, 0,
           x + dx, y + H, z + dz, uR, 1,
           x - dx, y + H, z - dz, uL, 1);
  };
  quad(c1, s1);
  quad(c2, s2);
}

/* A PARK TREE IS GROWN, NOT STAMPED.
 *
 * Asked for after the first version went in: use tree algorithms to generate
 * them. js/proctex.js already grows one — a recursive branching, each generation
 * shorter and thinner than its parent, forking wider as it goes — but it grows
 * it in TWO dimensions and paints the result into a sprite, and a sprite scaled
 * to forty metres is a forty-metre picture of a tree. Standing under one you saw
 * a flat plank for a trunk. So the same recursion runs here in three, and what
 * comes out is geometry.
 *
 * THE BRANCHES ARE LIT GEOMETRY AND THE LEAVES ARE NOT. A limb is an opaque
 * three-sided tapered prism in the ordinary building mesh, so it takes the sun,
 * the shadow pass and the fog like everything else in the city, and it costs
 * nothing to overdraw. The foliage stays in the tree mesh — the same fractal
 * atlas, the same half-transparency — but as a dozen small clusters hung off the
 * outer twigs instead of one crown-sized billboard. That is the principle the
 * 2D grower already states and could not act on: a canopy's outline should come
 * from where the branches actually reached.
 *
 * IT ALSO COSTS LESS THAN THE BILLBOARD IT REPLACES. Twelve clusters at a third
 * of the width each add up to rather less blended area than two full-height
 * quads, and blended area was the whole expense of the tall trees — the branches
 * that replace it are opaque and go through early-z like a wall.
 *
 * THREE SIDES, AND DEPTH THREE. Both are budgets rather than ideals: a park cell
 * holds a few hundred of these, so a limb is six triangles and a tree is about
 * fifteen limbs. From a car you read a trunk, a fork and a mass of leaves, and
 * the fourth generation of twigs is a triangle apiece at that distance.
 *
 * GROWN INTO A LIST, MEASURED, AND THEN FITTED — the same lesson as the atlas,
 * where a tree that grew off the top of its cell came out with a straight edge.
 * A random walk does not know how tall it will get, and this one has to end up
 * exactly as tall as treeHeight says it is, or the height the rest of the game
 * believes in is a different number from the one on the screen. */
const LIMB_SIDES = 3, LIMB_DEPTH = 3, LIMB_SPREAD = 0.85, LIMB_RATIO = 0.74;
const PHYLLO = 2.399963;                        // the angle a real stem rolls between leaves
const BARK = [86 / 255, 74 / 255, 60 / 255];  // theme-free: the lit pass does the light
function growTree3(lit, tre, x, z, H, note) {
  /* Its own stream, seeded off the position like everything else planted here,
     so a cell dropped and rebuilt grows the same tree in the same place. Xorshift
     rather than a linear congruential generator for the reason the atlas gives:
     consecutive draws here are an angle and then a length. */
  let s = (Math.imul(Math.round(x * 16) | 0, 374761393) ^
           Math.imul(Math.round(z * 16) | 0, 668265263) ^ 0x9e3779b9) >>> 0;
  const rnd = () => {
    s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
  const limbs = [], leaves = [];
  let top = 0;
  const grow = (px, py, pz, dx, dy, dz, len, rad, depth) => {
    const ex = px + dx * len, ey = py + dy * len, ez = pz + dz * len;
    const r2 = rad * 0.62;
    limbs.push([px, py, pz, ex, ey, ez, rad, r2]);
    if (ey > top) top = ey;
    // leaves on the outer TWO generations, not only the last: hang them off the
    // tips alone and the crown comes out hollow with the trunk showing through
    if (depth <= 1) leaves.push([ex, ey, ez, len]);
    if (depth <= 0) return;
    const gen = LIMB_DEPTH - depth;                       // 0 at the trunk
    // the fork angle opens with every generation — a trunk forks tightly and
    // twigs splay, which is what makes the silhouette tall below and broad above
    const sp = LIMB_SPREAD * (0.40 + gen * 0.30);
    /* A FRAME TO FORK IN. Any vector not parallel to the limb gives one; up is
       the obvious choice and the one that fails, because the trunk IS up. */
    let ax = 0, ay = 1, az = 0;
    if (Math.abs(dy) > 0.9) { ax = 1; ay = 0; }
    let ux = ay * dz - az * dy, uy = az * dx - ax * dz, uz = ax * dy - ay * dx;
    let ul = Math.hypot(ux, uy, uz) || 1;
    ux /= ul; uy /= ul; uz /= ul;
    const vx = dy * uz - dz * uy, vy = dz * ux - dx * uz, vz = dx * uy - dy * ux;
    const n = rnd() < 0.25 ? 3 : 2;
    const roll = rnd() * Math.PI * 2;
    for (let i = 0; i < n; i++) {
      const t = sp * (0.7 + rnd() * 0.6);
      const phi = roll + i * PHYLLO + (rnd() - 0.5) * 0.5;
      const ct = Math.cos(t), st = Math.sin(t), cp = Math.cos(phi), sp2 = Math.sin(phi);
      let nx = dx * ct + (ux * cp + vx * sp2) * st;
      let ny = dy * ct + (uy * cp + vy * sp2) * st;
      let nz = dz * ct + (uz * cp + vz * sp2) * st;
      const nl = Math.hypot(nx, ny, nz) || 1;
      grow(ex, ey, ez, nx / nl, ny / nl, nz / nl,
           len * (LIMB_RATIO + rnd() * 0.10), r2, depth - 1);
    }
  };
  grow(0, 0, 0, 0, 1, 0, 0.42, 0.042, LIMB_DEPTH);
  const k = H / (top || 1);                    // fitted, so the tree is the height it claims
  const y0 = terrainH(x, z);
  note(y0); note(y0 + H);

  for (const [ax, ay, az, bx, by, bz, r0, r1] of limbs) {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const L = Math.hypot(dx, dy, dz) || 1;
    const ex = dx / L, ey = dy / L, ez = dz / L;
    let px = 0, py = 1, pz = 0;
    if (Math.abs(ey) > 0.9) { px = 1; py = 0; }
    let ux = py * ez - pz * ey, uy = pz * ex - px * ez, uz = px * ey - py * ex;
    const ul = Math.hypot(ux, uy, uz) || 1;
    ux /= ul; uy /= ul; uz /= ul;
    const vx = ey * uz - ez * uy, vy = ez * ux - ex * uz, vz = ex * uy - ey * ux;
    const ring = (cx, cy, cz, r, i) => {
      const a = i / LIMB_SIDES * Math.PI * 2;
      const c = Math.cos(a) * r * k, s2 = Math.sin(a) * r * k;
      return [cx + ux * c + vx * s2, cy + uy * c + vy * s2, cz + uz * c + vz * s2];
    };
    const A = [x + ax * k, y0 + ay * k, z + az * k];
    const B = [x + bx * k, y0 + by * k, z + bz * k];
    for (let i = 0; i < LIMB_SIDES; i++) {
      const p0 = ring(A[0], A[1], A[2], r0, i), p1 = ring(A[0], A[1], A[2], r0, i + 1);
      const q0 = ring(B[0], B[1], B[2], r1, i), q1 = ring(B[0], B[1], B[2], r1, i + 1);
      // the outward normal of this face: across the pair, then along the limb
      const mx = (p0[0] + p1[0]) / 2 - A[0], my = (p0[1] + p1[1]) / 2 - A[1],
            mz = (p0[2] + p1[2]) / 2 - A[2];
      const ml = Math.hypot(mx, my, mz) || 1;
      const nx = mx / ml, ny = my / ml, nz = mz / ml;
      // no window grid, no gate, nothing to paint: bark is bark
      for (const v of [p0, p1, q1, p0, q1, q0])
        lit.push(v[0], v[1], v[2], nx, ny, nz, BARK[0], BARK[1], BARK[2], 0, 0, 0, 0, 0);
    }
  }

  /* THE FOLIAGE, still the atlas. Crossed pairs like the billboard, because from
     any one viewpoint a cross reads as a picture of leaves — but a third of the
     size and a dozen of them, hung where the twigs ended. Each takes its column
     and its mirror from its own position, so no two clusters on one tree are the
     same picture. */
  const cols = treeCols(), e = 0.002;
  for (const [lx, ly, lz, len] of leaves) {
    const cx = x + lx * k, cy = y0 + ly * k, cz = z + lz * k;
    const R = Math.max(1.2, len * k * 1.5);
    const col = Math.min(cols - 1, Math.floor(hash2(cx, cz + 7.77) * cols));
    const mir = hash2(cx + 7.77, cz) < 0.5;
    const lo = col / cols + e, hi = (col + 1) / cols - e;
    const uL = mir ? hi : lo, uR = mir ? lo : hi;
    const a = hash2(cx, cz) * Math.PI;
    const quad = (dx, dz) => {
      tre.push(cx - dx, cy - R / 2, cz - dz, uL, 0,
               cx + dx, cy - R / 2, cz + dz, uR, 0,
               cx + dx, cy + R / 2, cz + dz, uR, 1);
      tre.push(cx - dx, cy - R / 2, cz - dz, uL, 0,
               cx + dx, cy + R / 2, cz + dz, uR, 1,
               cx - dx, cy + R / 2, cz - dz, uL, 1);
    };
    quad(Math.cos(a) * R / 2, Math.sin(a) * R / 2);
    quad(Math.cos(a + Math.PI / 2) * R / 2, Math.sin(a + Math.PI / 2) * R / 2);
    note(cy + R / 2);
  }
}

function treesAlong(o, r, x0, z0, x1, z1, note, sites) {
  const off = r.w / 2 + TREE_VERGE;
  for (let i = 0; i < r.pts.length - 1; i++) {
    const a = r.pts[i], b = r.pts[i + 1];
    const dx = b.x - a.x, dy = b.y - a.y;
    const L = Math.hypot(dx, dy);
    if (L < 4) continue;
    const ex = dx / L, ey = dy / L, px = -ey, py = ex;
    for (let s = TREE_GAP * 0.5; s < L; s += TREE_GAP) {
      for (let side = -1; side <= 1; side += 2) {
        const j = hash2(a.x + ex * s, a.y + ey * s + side);
        if (j < 0.08) continue;               // gaps: driveways, corners, a stump
        const d = off + j * 1.6;
        const tx = a.x + ex * s + px * d * side, tz = a.y + ey * s + py * d * side;
        // exactly one cell owns it, so a tree is never built twice
        if (tx < x0 || tx >= x1 || tz < z0 || tz >= z1) continue;
        if (onTarmac(tx, tz) || insideBuilding(tx, tz)) continue;
        pushTree(o, tx, tz, note);
        if (sites) sites.push(tx, tz);
      }
    }
  }
}

/* AND THE PARKS THEMSELVES, WHICH HAD NONE.
 *
 * Reported from a green square in Stari grad with not one tree standing in it:
 * planting was only ever done along drivable roads, so a park was a flat green
 * polygon with a row of street trees around its edge. Every one of the 375 green
 * areas in that capture was bare inside.
 *
 * A LATTICE, NOT AN EDGE WALK. A road is a line and its trees are spaced along
 * it; a park is an area and wants filling. The lattice is world-aligned rather
 * than park-aligned or cell-aligned, so the same tree comes back in the same
 * place whichever cell asks and however the park is clipped — the same rule the
 * street trees follow, for the same reason. Each lattice square offers one site,
 * jittered inside itself off its own hash, so the result is a stand of trees and
 * not an orchard.
 *
 * THE GROUND IS WALKED ONCE, NOT ONCE PER PARK — which is the difference between
 * a tree and two trees in the same hole. OSM greens overlap constantly: a grass
 * polygon inside a park, a garden inside the grass, the same lawn mapped twice by
 * two surveys. Asking each park to plant its own lattice put 91 of 622 trees down
 * twice in the capture this was reported from, each one a second set of quads
 * exactly on top of the first, invisible in a screenshot and paid for on every
 * frame. So the lattice belongs to the ground: each square offers one site, and
 * the parks are asked whether anybody owns it.
 *
 * ONE CELL OWNS EACH TREE. The lattice is world-aligned rather than cell-aligned,
 * so the same square gives the same point whichever cell is asking; the range is
 * widened by one square because a square straddling the boundary has to be
 * offered to both sides, and the point is then accepted only by the cell it
 * actually lands in.
 *
 * Small greens mostly come out empty, which is right: a 5 by 5 metre garden
 * catches a 20 m lattice about one time in sixteen, so it has a tree in it now
 * and then, and forty metres of plane tree over a courtyard that size would be
 * absurd. No area rule needed — the spacing is the rule.
 *
 * TWENTY METRES, AND THE NUMBER IS A FILL-RATE BUDGET. A tree three times as
 * tall covers nine times the screen, and these are alpha-blended quads that
 * write depth: a closed canopy is expensive in a way a closed row of buildings
 * is not, because every layer of it is drawn. Standing in the middle of the
 * largest park in the Palilula capture, spacing them at 14 m took the render
 * from 9.7 ms a frame to 22.9 on the software rasteriser — half a frame gone to
 * one park. At 20 m it is 11.5, the canopy still closes overhead, and the small
 * courtyard greens this was reported from get three or four apiece. */
const PARK_GAP = 20;
function plantParks(o, lit, x0, z0, x1, z1, note, sites) {
  const fs = [];
  for (const f of W.parks)
    if (!(f.bb.x1 < x0 || f.bb.x0 >= x1 || f.bb.y1 < z0 || f.bb.y0 >= z1)) fs.push(f);
  if (!fs.length) return;
  const g = PARK_GAP;
  const i1 = Math.floor(x1 / g) + 1, j1 = Math.floor(z1 / g) + 1;
  for (let i = Math.floor(x0 / g) - 1; i <= i1; i++)
    for (let j = Math.floor(z0 / g) - 1; j <= j1; j++) {
      const gx = i * g, gz = j * g;
      if (hash2(gx, gz) < 0.12) continue;     // a clearing, a path, a pond
      const tx = gx + hash2(gx + 3.31, gz) * g;
      const tz = gz + hash2(gx, gz + 3.31) * g;
      if (tx < x0 || tx >= x1 || tz < z0 || tz >= z1) continue;
      let green = false;
      for (const f of fs) {
        if (tx < f.bb.x0 || tx > f.bb.x1 || tz < f.bb.y0 || tz > f.bb.y1) continue;
        if (pointInPoly(f.pts, tx, tz)) { green = true; break; }
      }
      if (!green) continue;
      // the same two refusals the street trees make: never on the tarmac, never
      // inside a building, because parks and footprints do overlap in the data
      if (onTarmac(tx, tz) || insideBuilding(tx, tz)) continue;
      /* Grown when there is somewhere to put the branches, and a billboard when
         there is not: the software renderer and the site-gathering callers ask
         for positions only, and neither has a lit mesh to grow into. */
      if (lit) growTree3(lit, o, tx, tz, treeHeight(tx, tz, true), note);
      else pushTree(o, tx, tz, note, true);
      if (sites) sites.push(tx, tz);
    }
}

/* Everything in one 512 m square, turned into two GPU meshes. */
/* pos(3) + nrm(3) + col(3) + wall(4) + tag(1) — 14 floats a vertex, and the one
   place that layout is written down for ANYTHING THE LIT PROGRAM DRAWS. The tag
   is zero on everything nobody has painted, which is nearly every vertex in the
   city; it is the building's own random seed on a wall somebody has.

   THE WORD "ANYTHING" IS THE WHOLE POINT OF THIS COMMENT, and it is here because
   the layout used to be written down twice — once for the cell meshes and once,
   spelled out in full, for the moving stream of cars and pedestrians. Two copies
   of a vertex layout is two things to remember, and adding the tag to one of them
   was enough to shift every vertex after the first MONUMENT in a cell: monuments
   are built through pushBox, pushBox serves both streams, and it was still
   writing thirteen floats into a fourteen-float buffer. A cell with a statue in
   it drew its buildings as garbage.

   That shipped, and the suite was green, because monuments are the one piece of
   real-city furniture none of the synthetic fixtures had. So: one list, both
   streams, and GL.mesh now says so out loud if a buffer ever disagrees with it. */
/* Written once as names and widths, because the two things that need it want
   different halves: the binder wants the attribute slots, which only exist once
   a program has been linked, and everybody who writes a vertex wants the total
   — including a test, which runs with no GL context at all and could otherwise
   only get the stride by writing it down a second time. Which is the mistake
   the paragraph above is about. */
const LIT_LAYOUT = [['aPos', 3], ['aNrm', 3], ['aCol', 3], ['aWall', 4], ['aTag', 1]];
const LIT_FLOATS = LIT_LAYOUT.reduce((n, s) => n + s[1], 0);
const LIT_ATTR = () => LIT_LAYOUT.map(([k, n]) => [G3.lit.a[k], n]);
/* A PERSON, out of six boxes and a stride.

   They were one box: 0.64 m square, 1.7 m tall, in one of the six fluorescent
   colours the cars are painted. At any distance that is a bollard, and a street
   with forty bollards on it reads as a street with forty bollards on it.

   Six boxes is the fewest that reads as a human being from a car: two legs, a
   torso, two arms and a head. What actually sells it is not the count, it is
   that THE LEGS SWING. A walking figure is recognised by its gait long before
   its outline resolves, and the gait is one sine wave — the phase is carried on
   the pedestrian and advanced by the distance walked rather than by time, so
   somebody moving slowly takes slower steps instead of jogging on the spot.

   ORIENTED TO THE WAY THEY ARE FACING, so the swing is fore-and-aft rather than
   sideways. Everything is worked out in the person's own frame and rotated on
   the way out, which is one sin and one cos for the whole figure. */
const PED_H = 1.74;
/* Where a body folds, and how high off the ground it lies once it has. The hip
   is the top of the legs and the bottom of the torso, which is the same 0.85
   both are built from below; LIE_H is half the torso's own thickness, so a
   figure flat on its back has its back on the pavement rather than in it. */
const PED_HIP = 0.85, LIE_H = 0.15;
function pushPerson(out, p) {
  const y0 = terrainH(p.x, p.y);
  const ch = Math.cos(p.h), sh = Math.sin(p.h);
  const shirt = parseColour(p.shirt) || [70, 80, 100];
  const trews = parseColour(p.trews) || [50, 55, 70];
  const skin = parseColour(p.skin) || [230, 200, 170];
  /* UPRIGHT, OR NOT. p.lie is how far this person has gone over about their own
     lateral axis — 0 on their feet, PI/2 flat out, anything in between while
     they are folding up or tumbling through the air. The whole figure is turned
     by it here rather than each pose being modelled separately, which is what
     makes an ambulance casualty and somebody a van has just hit the same six
     boxes in the same code.
   *
     PIVOTED AT THE HIPS, not at the feet: a body rotating about its ankles
     sweeps its head through a metre and three quarters and looks like a felled
     tree, where a real fall folds around the middle. And the axis itself comes
     DOWN as they go over — at PI/2 it sits at LIE_H, half a torso's thickness
     off the pavement, which is where the spine of somebody lying on their back
     actually is. Left at hip height they would lie flat in mid-air. */
  const t = p.lie || 0;
  const ct = Math.cos(t), st = Math.sin(t);
  /* THE PIVOT COMES DOWN ALONG THE ARC THE HIP ACTUALLY TRAVELS, which is what
     these two cosines are. Interpolating it straight from hip height to lying
     height on sin(t) reaches the two ends correctly and sags in the middle: at
     forty-five degrees it put the axis at 0.36 where the feet needed 0.67, and
     the legs swept a third of a metre through the pavement halfway down every
     fall. Weighted by the angle instead, the figure grazes the ground at every
     point of the arc and never crosses it. */
  const axis = PED_HIP * Math.abs(ct) + LIE_H * Math.abs(st);
  const lift = p.pz || 0;
  /* One box, given in the walker's own axes: u runs forward, v across, and the
     eight corners come out in the order pushBox wants them. */
  const limb = (fwd, side, base, top, halfF, halfS, col) => {
    const b = [];
    for (const uy of [base, top])
      for (const [a, o] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const f0 = fwd + a * halfF, sdd = side + o * halfS, u0 = uy - PED_HIP;
        const f = f0 * ct + u0 * st;
        const u = u0 * ct - f0 * st + axis + lift;
        b.push(p.x + ch * f - sh * sdd, y0 + u, p.y + sh * f + ch * sdd);
      }
    pushBox(out, b, col[0] / 255, col[1] / 255, col[2] / 255);
  };
  /* The stride. One leg forward while the other is back, and the arms opposite
     to the legs, which is what people actually do and what makes a walk read as
     a walk rather than as a shuffle. */
  /* AND THE STRIDE GOES OUT AS THEY GO DOWN. Forward becomes UP once somebody is
     on their back, so a stride left running puts one leg a quarter of a metre in
     the air and the other the same distance into the pavement — measured on a
     real casualty, 0.46 m of body where a person lying flat is 0.23 and a foot
     eight centimetres underground. Faded out by the cosine of the same angle
     that lays them down, so the legs come together over the fall rather than
     snapping straight the moment it starts. */
  const sw = Math.sin(p.step) * .26 * Math.max(0, ct);
  limb(sw, -.11, 0, .86, .10, .075, trews);          // legs
  limb(-sw, .11, 0, .86, .10, .075, trews);
  /* The torso is WIDER THAN THE HEAD by enough to read as shoulders, which is
     most of what makes a silhouette human at fifteen metres — the first version
     had them within a couple of centimetres of each other and the figure came
     out as a post with a knob on it. */
  limb(0, 0, .84, 1.45, .115, .215, shirt);          // torso
  limb(-sw * .7, -.28, .86, 1.41, .075, .062, shirt); // arms, counter-swinging
  limb(sw * .7, .28, .86, 1.41, .075, .062, shirt);
  limb(0, 0, 1.46, PED_H, .105, .105, skin);         // head
}

function buildCell(kx, kz) {
  const x0 = kx * CELL3, z0 = kz * CELL3, x1 = x0 + CELL3, z1 = z0 + CELL3;
  const gnd = [], lit = [], sgn = [], tre = [];
  /* THE WALLS WITH A HOLE IN THEM, kept apart from every other triangle in the
     cell. They are drawn by the one program that has a discard compiled into it,
     and the whole point of that program is that as little as possible goes
     through it — see the note above SH_LIT_F.

     PER WALL, NOT PER CELL, and the difference is everything. Flagging the cell
     was the first attempt and it moved nothing: a cell is 512 m of city and
     holds a few hundred buildings, so one archway anywhere in it puts all of
     them back on the slow path. Measured on the bundled city, all three of the
     three cells in view were flagged. It is the individual wall panel that has
     the hole, and there are a handful of those in a city. */
  const litG = [];
  const wood = [];       // branches: lit like a building, but not a shadow caster
  let ymin = Infinity, ymax = -Infinity;
  const note = y => { if (y < ymin) ymin = y; if (y > ymax) ymax = y; };

  /* THE GROUND, tessellated so it has the shape the physics thinks it has. A
     flat quad here and a car climbing a hill is a car climbing nothing. */
  const st = CELL3 / GND_DIV;
  const hs = [], ns = [];
  for (let i = 0; i <= GND_DIV; i++) for (let j = 0; j <= GND_DIV; j++) {
    const x = x0 + i * st, z = z0 + j * st;
    const g = terrainGrad(x, z);
    hs[i * (GND_DIV + 1) + j] = g.h;
    // the surface normal of a heightfield is (-dh/dx, 1, -dh/dz), normalised
    const l = Math.hypot(g.gx, 1, g.gy) || 1;
    ns[i * (GND_DIV + 1) + j] = [-g.gx / l, 1 / l, -g.gy / l];
    note(g.h);
  }
  const at = (i, j) => i * (GND_DIV + 1) + j;
  for (let i = 0; i < GND_DIV; i++) for (let j = 0; j < GND_DIV; j++) {
    const xa = x0 + i * st, xb = xa + st, za = z0 + j * st, zb = za + st;
    const p = [[xa, hs[at(i, j)], za, ns[at(i, j)]], [xb, hs[at(i + 1, j)], za, ns[at(i + 1, j)]],
               [xb, hs[at(i + 1, j + 1)], zb, ns[at(i + 1, j + 1)]], [xa, hs[at(i, j + 1)], zb, ns[at(i, j + 1)]]];
    /* WOUND SO THE FRONT FACE POINTS UP. The corners go round the quad in +x
       then +z, and a triangle taken in that order has its normal pointing at the
       ground — so with back-face culling on, the entire terrain was invisible
       and every frame showed the sky where the ground should be, with the roads
       (which happen to be wound the other way) hanging in it. */
    for (const t of [[0, 2, 1], [0, 3, 2]])
      for (const v of t) {
        const q = p[v];
        gnd.push(q[0], q[1], q[2], q[3][0], q[3][1], q[3][2], PAL_GROUND);
      }
  }

  /* Parks, roads and their markings, stacked a few centimetres above the ground
     in the order the 2D renderer paints them. The offsets are what keeps them
     apart in the depth buffer — at 300 m a 24-bit depth buffer resolves about
     half a centimetre, so six is comfortable and none of it is visible. */
  /* PARKS ARE CLIPPED TO THE CELL, not filed under the cell their middle is in.

     They used to be drawn once, in whichever cell held the centroid, so that a
     park spanning four cells was not drawn four times. The flaw is that the
     centroid's cell may not be BUILT: cells are built out to VIEW3 and evicted
     behind you, and a park big enough to matter is easily big enough for its
     middle to sit outside that radius while its edge is under your wheels. The
     whole park then vanishes from the world while the map — which draws
     W.parks straight, with no cell rule — still shows it green. Reported as
     exactly that.

     Clipping each park to the cell it is being built into draws every part of it
     exactly once, in the cell that owns that part, which is what the roads have
     always done through ribbon(). A park is visible whenever the ground under it
     is. */
  for (const f of W.parks) {
    if (f.bb.x1 < x0 || f.bb.x0 >= x1 || f.bb.y1 < z0 || f.bb.y0 >= z1) continue;
    const poly = clipToCell(f.pts, x0, z0, x1, z1);
    if (poly.length < 3) continue;
    const tri = earClip(poly);
    for (let i = 0; i < tri.length; i += 3) {
      const p0 = poly[tri[i]], p1 = poly[tri[i + 1]], p2 = poly[tri[i + 2]];
      // as with the roofs below: which way an ear-clipped triangle faces depends
      // on the footprint's own winding, so take the order that points upward
      const cr = (p1.x - p0.x) * (p2.y - p0.y) - (p1.y - p0.y) * (p2.x - p0.x);
      for (const p of cr > 0 ? [p0, p2, p1] : [p0, p1, p2])
        gnd.push(p.x, terrainH(p.x, p.y) + .06, p.y, 0, 1, 0, PAL_PARK);
    }
  }

  const pad = 24;
  const rs = roadsIn(x0 - pad, z0 - pad, x1 + pad, z1 + pad);
  for (const r of rs) ribbon(gnd,r.pts,r.w+(r.drive?5.2:2.4),PAL_KERB,.12,x0,z0,x1,z1);
  for (const r of rs) if(r.drive)ribbon(gnd,r.pts,r.w+.35,6,.15,x0,z0,x1,z1);
  for (const r of rs) ribbon(gnd, r.pts, r.w, r.w >= 11 ? PAL_BIG : PAL_ROAD, .18, x0, z0, x1, z1);
  for (const r of rs) if (r.w >= 8) dashes(gnd, r.pts, .24, x0, z0, x1, z1);

  /* THE BUILDINGS. Walls with a real outward normal — which is what replaces the
     2D renderer's trick of multiplying every wall colour by 0.17 to imply a
     light direction. Here the normal does it, so the material colour goes into
     the buffer untinted and a theme change never touches this geometry.

     The base is dropped to the lowest corner of the footprint and then a metre
     further, so a block on a slope is buried into the hill rather than standing
     on one leg with daylight under the other three. */
  const bs = G3.idx.get(cellKey(kx, kz));
  if (bs) for (const b of bs) {
    if (b.mono) { monument(lit, b, note); continue; }
    const n = b.pts.length;
    let base = Infinity;
    for (let i = 0; i < n; i++) { const h = terrainH(b.pts[i].x, b.pts[i].y); if (h < base) base = h; }
    base -= 1;
    const top = terrainH(b.cx, b.cy) + b.h;
    note(base); note(top);
    const fp = b.pts;
    /* A PAINTED WALL BRINGS ITS OWN MATERIAL AND ITS OWN SEED.

       The material, because the shader is about to light this as paint rather
       than as masonry (see the vTag branch beside uPaint) and paint is a colour
       rather than a stone the evening acts on. The seed, because the tag's
       letters are built from it in the fragment shader — nonzero is the whole
       signal that this wall has been sprayed at all.

       `tag` is deliberately not the side: which colour it is is already in the
       three floats beside it, and the ink is derived from those. */
    const team = b.turf && typeof TEAMS !== 'undefined' ? TEAMS[b.turf] : null;
    const wall = team ? team.mWall : b.mWall, roof = team ? team.mRoof : b.mRoof;
    /* HOW FAR THE PAVEMENT IS ABOVE THE FOOT OF THIS WALL, in whole metres,
       carried in the whole part of the tag with the seed in the fraction. `base`
       is the lowest corner of the footprint less a metre; the ground somebody
       stands on to paint it is the terrain at the centre, which is what the roof
       is measured from too. On this game's procedural terrain the gap runs from
       0.4 to 3.5 m, which is more than the height of the band. */
    /* THE WHOLE PART IS CARRIED BY EVERY WALL NOW, not only a painted one.

       It was added for the graffiti, which is why it used to be zero on
       everything nobody had sprayed — but the archway needs exactly the same
       number for exactly the same reason, and needed it first: the cut in the
       wall is measured up from the wall's buried foot, so the opening is short
       by however far the pavement is above it. Measured across all 48 archways
       in a captured Belgrade district: 0.4 to 1.5 m of a 4.2 m opening, a
       median loss of 8% and a worst case of 35%.

       Measured AT THE GATE where there is one, rather than at the building's
       centre. The cut is what this number is for on such a wall, and the ground
       that matters to a passage is the ground in the passage. A painted archway
       building therefore anchors its tag to the gate's pavement instead of its
       centre's — a difference of centimetres across one footprint, and the
       arithmetic below stays one number rather than two. */
    const gateGround = b.gate && b.gate.n ? terrainH(b.gate.x, b.gate.y) : terrainH(b.cx, b.cy);
    const bury = clamp(Math.round(gateGround - (base + 1)), 0, 30);
    /* THE SEED SITS IN 0.15..0.85, WELL CLEAR OF BOTH ENDS. It used to run
       0.05..0.95, which was fine while this number reached the shader intact —
       it does not: vTag is interpolated across the triangle, so an unpainted
       wall carrying a flat 2.0 arrives as 1.9999998 as often as 2.0000002, and
       fract() of the first is a seed of almost one. Both readers now allow a
       tenth of a unit of slack at each end (see the unpacking at the top of the
       fragment shader), and the seed keeps seven tenths to vary in, which is
       more than a scrawl of letters can tell apart anyway. */
    const tag = bury + (team ? (b.tagSeed == null ? .5 : .15 + b.tagSeed * .7) : 0);
    const wr = wall[0] / 255, wg = wall[1] / 255, wb = wall[2] / 255;
    /* WHICH WAY ROUND THE OUTLINE IS LISTED, and why both the normal and the
       triangles have to be told.

       OpenStreetMap does not agree on a direction for a building's outline: of
       the 3502 buildings in the bundled Stari grad capture, 1855 run one way
       and 1647 the other. So the outward side of a wall cannot be read off the
       edge alone — hence `wind`, which flips the normal for a footprint listed
       the other way round.

       THE NORMAL IS ONLY HALF OF IT. The GPU decides what to draw by the order
       the triangle's own corners arrive in, not by the normal it carries, and
       that order comes straight from the direction the outline is walked. So a
       clockwise building used to get a correct normal — lit correctly, windows
       in the right place — on triangles the hardware then culled as
       back-facing. The near walls vanished and you looked straight into the far
       ones from behind: an open book standing in the street where a block
       should be, reported as "some buildings look like walls". Walking the edge
       backwards for those buildings turns the triangles round to match the
       normal, and costs nothing. */
    const wind = windingOf(fp);
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const p = wind > 0 ? fp[i] : fp[j], q = wind > 0 ? fp[j] : fp[i];
      const ax = p.x, az = p.y, bx = q.x, bz = q.y;
      const ex = bx - ax, ez = bz - az;
      const L = Math.hypot(ex, ez);
      if (L < 1e-4) continue;
      // outward, in the ground plane — the edge is already reversed above for a
      // clockwise footprint, so the normal follows it without a sign of its own
      const nx = -ez / L, nz = ex / L;
      /* aWall is (how far up this vertex is, how tall this wall is). The base is
         a metre INTO the hill, so the height that matters to the facade is
         measured from the ground at the footprint rather than from the buried
         corner — otherwise a block on a slope would start its ground floor
         underground at one end and a metre up in the air at the other. */
      const foot = base + 1, H = top - foot;
      /* IS THE ARCHWAY IN THIS WALL? Two questions, and both are needed. The
         gate has to project onto this wall's own length — the same dot product
         the vertex shader uses, so the two agree to the millimetre — and the
         wall has to run CLOSE TO IT. Without the second test a road crossing a
         rectangular building would cut all four walls: the two it goes through,
         and the two running alongside it, whose length the crossing point
         projects onto perfectly happily from three metres away.

         And nothing under five metres gets one, because a gateway 4.2 m high
         through a four-metre shed is not an archway, it is a demolished shed. */
      let gc = 0, gw = 0;
      if (b.passable && b.gate && b.gate.n && b.h > 5 && (b.gate.ux || b.gate.uy)) {
        /* WHERE THE ROAD CROSSES THIS WALL, by intersecting the line it takes
           with the wall's own segment. The previous version asked whether the
           wall ran close to the crossing's CENTRE, which is the middle of the
           building and therefore the furthest point from every wall it has: on
           this real Belgrade block the nearest wall came out 2.6 m away against
           a 2.5 m test, and no wall in the city was ever cut.

           s is how far along the wall the crossing falls, 0 at one end and 1 at
           the other, so a wall the road misses is rejected by the same equation
           that places the hole in the ones it hits. */
        const g = b.gate;
        const ux = g.ux, uy = g.uy;
        const den = ex * uy - ez * ux;                 // 0 when wall and road are parallel
        if (Math.abs(den) > 1e-6) {
          const s = ((g.x - ax) * uy - (g.y - az) * ux) / den;
          if (s >= 0 && s <= 1) {
            const px = ax + ex * s, pz = az + ez * s;
            /* And within the stretch the road actually occupies inside the
               footprint, so an L-shaped block does not get a hole in a wing the
               road only reaches by being extended to infinity. */
            const pr = px * ux + pz * uy;
            // the two crossings themselves, worked out in markPassable — see the
            // note there. Exact, so half a metre of tolerance is all it needs.
            if (pr > g.wmin - .5 && pr < g.wmax + .5) {
              gc = px * -nz + pz * nx;
              gw = g.w;
            }
          }
        }
      }
      // gw is non-zero only where the road genuinely crosses THIS wall
      const into = gw > 0 ? litG : lit;
      into.push(ax, base, az, nx, 0, nz, wr, wg, wb, -1, H, gc, gw, tag,
                bx, base, bz, nx, 0, nz, wr, wg, wb, -1, H, gc, gw, tag,
                bx, top, bz, nx, 0, nz, wr, wg, wb, H, H, gc, gw, tag);
      into.push(ax, base, az, nx, 0, nz, wr, wg, wb, -1, H, gc, gw, tag,
                bx, top, bz, nx, 0, nz, wr, wg, wb, H, H, gc, gw, tag,
                ax, top, az, nx, 0, nz, wr, wg, wb, H, H, gc, gw, tag);
    }
    /* THE INSIDE OF THE ARCHWAY.

       Cutting the hole is not the same as building the passage. The discard
       above opens the near wall and the far one, and between them there was
       nothing at all — you saw straight through a building as though its walls
       were paper, with no jambs beside you and no ceiling overhead. Asked for
       directly: "just change the 3d shape of the building a bit".

       So the road's own line through the footprint gets two side walls and a
       soffit. pmin and pmax are how far along that line the centreline actually
       runs inside the building, which is the length of the passage; the ends are
       pushed out a little past both so the jambs meet the walls they pass
       through rather than stopping short of them and leaving a slot.

       Facing INWARD, all three, because the only place they are ever seen from
       is inside. And they carry no aWall and no gate: a tunnel wall has no
       window grid, and nothing may cut a hole in the hole. */
    const gt = b.gate;
    if (b.passable && gt && gt.n && b.h > 5 && (gt.ux || gt.uy)) {
      const ux = gt.ux, uy = gt.uy;
      const c = gt.x * ux + gt.y * uy;
      /* JUST ENOUGH TO CLOSE THE SEAM, AND NOT A CENTIMETRE MORE.
         This was a metre and a half at each end, to be sure the jambs met the
         walls they pass through rather than stopping short and leaving a slot.
         A metre and a half past the footprint is a metre and a half OUT IN THE
         STREET: the lining stood proud of the facade as two grey slabs beside
         the opening and a lintel above it, wider than the hole they were meant
         to line. It was invisible only because the lining was single-sided and
         faced away from anyone outside — so the moment it could be seen from
         both sides, as asked, the overhang was the first thing you saw.
         The walls are flat quads with no thickness, so twenty centimetres of
         overlap closes the seam from any angle. */
      const OVER = 0.2;
      const ax0 = gt.x + (gt.wmin - c - OVER) * ux, az0 = gt.y + (gt.wmin - c - OVER) * uy;
      const ax1 = gt.x + (gt.wmax - c + OVER) * ux, az1 = gt.y + (gt.wmax - c + OVER) * uy;
      const px = -uy, pz = ux, w = gt.w;
      /* THE PASSAGE STANDS ON THE ROAD, NOT ON THE WALL'S BURIED FOOT.
         The cut in the wall is measured from the pavement at the gate — it has to
         be, or the opening is short by however far the wall is sunk — so the
         soffit has to be measured from there too. Left where it was, the arch
         rises above its own ceiling and you look through the top of it into the
         building's empty inside, which reads as a dark band across the head of
         the opening. That is what the through-view check caught.
         The floor is dropped half a metre below the road so the jambs meet the
         ground along the whole passage rather than only where the terrain
         happens to match the one point the gate was measured at. */
      const gFloor = terrainH(gt.x, gt.y);
      const foot = gFloor - 0.5, ceil = gFloor + GATE_H;
      // a shaded interior: the same masonry, minus the daylight it never gets
      const ir = wr * 0.62, ig = wg * 0.62, ib = wb * 0.62;
      /* DRAWN FROM BOTH SIDES, which the first version of this was not.
         "Facing INWARD, all three, because the only place they are ever seen from
         is inside" — and that is wrong the moment you are not on the passage's
         own axis. Look at an archway from anywhere off to one side and the line
         of sight enters through the opening and leaves through a jamb, and a
         single-sided jamb is not there from behind: you see straight through the
         lining into the building's empty inside. Asked for as "they should look
         good from each side", which is exactly the symptom.
         Six more triangles per archway, on 48 of a district's 4,288 buildings. */
      const face = (x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3, nx2, ny2, nz2) => {
        // no aWall, no gate and no tag: a tunnel wall has no window grid, nothing
        // may cut a hole in the hole, and nobody paints the inside of a passage
        lit.push(x0, y0, z0, nx2, ny2, nz2, ir, ig, ib, 0, 0, 0, 0, 0,
                 x1, y1, z1, nx2, ny2, nz2, ir, ig, ib, 0, 0, 0, 0, 0,
                 x2, y2, z2, nx2, ny2, nz2, ir, ig, ib, 0, 0, 0, 0, 0);
        lit.push(x0, y0, z0, nx2, ny2, nz2, ir, ig, ib, 0, 0, 0, 0, 0,
                 x2, y2, z2, nx2, ny2, nz2, ir, ig, ib, 0, 0, 0, 0, 0,
                 x3, y3, z3, nx2, ny2, nz2, ir, ig, ib, 0, 0, 0, 0, 0);
      };
      const quad = (x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3, nx2, ny2, nz2) => {
        face(x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3, nx2, ny2, nz2);
        // and the same surface the other way round, winding reversed with it
        face(x3, y3, z3, x2, y2, z2, x1, y1, z1, x0, y0, z0, -nx2, -ny2, -nz2);
      };
      // the two jambs, each facing the middle of the passage
      quad(ax0 + px * w, foot, az0 + pz * w, ax1 + px * w, foot, az1 + pz * w,
           ax1 + px * w, ceil, az1 + pz * w, ax0 + px * w, ceil, az0 + pz * w, -px, 0, -pz);
      quad(ax1 - px * w, foot, az1 - pz * w, ax0 - px * w, foot, az0 - pz * w,
           ax0 - px * w, ceil, az0 - pz * w, ax1 - px * w, ceil, az1 - pz * w, px, 0, pz);
      // and the soffit over it, facing down
      quad(ax0 - px * w, ceil, az0 - pz * w, ax1 - px * w, ceil, az1 - pz * w,
           ax1 + px * w, ceil, az1 + pz * w, ax0 + px * w, ceil, az0 + pz * w, 0, -1, 0);
      note(ceil);
    }

    // the roof, which is the one part that genuinely needs a triangulator
    const tri = earClip(fp);
    const rr = roof[0] / 255, rg = roof[1] / 255, rb = roof[2] / 255;
    for (let i = 0; i < tri.length; i += 3) {
      const p0 = fp[tri[i]], p1 = fp[tri[i + 1]], p2 = fp[tri[i + 2]];
      const cr = (p1.x - p0.x) * (p2.y - p0.y) - (p1.y - p0.y) * (p2.x - p0.x);
      for (const p of cr > 0 ? [p0, p2, p1] : [p0, p1, p2])
        lit.push(p.x, top, p.y, 0, 1, 0, rr, rg, rb, 0, 0, 0, 0, 0);   // no facade, no tag
    }
    // and its name across the widest wall, if OSM gave it one
    if (b.sign) pushSign(sgn, b, fp, wind, top, base + 1);
  }

  // the planting, last, because it needs the buildings' footprints to avoid
  for (const r of rs) if (r.drive) treesAlong(tre, r, x0, z0, x1, z1, note);
  plantParks(tre, wood, x0, z0, x1, z1, note);

  if (!isFinite(ymin)) { ymin = 0; ymax = 1; }
  return {
    sites:citySites(rs,bs,x0,z0,x1,z1), kx, kz, x0, z0, x1, z1, y0: ymin - 2, y1: ymax + 2,
    gnd: GL.mesh(new Float32Array(gnd), [[G3.gnd.a.aPos, 3], [G3.gnd.a.aNrm, 3], [G3.gnd.a.aPal, 1]]),
    /* One attribute layout for both, because they are the same vertices drawn by
       two builds of the same shader — and because the slots are bound to fixed
       numbers before linking, either program can read either mesh. */
    litG: litG.length ? GL.mesh(new Float32Array(litG), LIT_ATTR()) : null,
    lit: GL.mesh(new Float32Array(lit), LIT_ATTR()),
    /* THE BRANCHES, IN A MESH OF THEIR OWN, and the reason is the shadow pass.
       They are ordinary lit geometry and want the sun, the fog and the grime
       like a wall — but casting them costs a second run over every twig in the
       wood, which measured 6 ms a frame standing in a park, and the front-face
       culling the caster relies on assumes closed volumes, which an open-ended
       tapered tube is not. Trees have never cast shadows here; this keeps it
       that way, deliberately, and says so. */
    wood: wood.length ? GL.mesh(new Float32Array(wood), LIT_ATTR()) : null,
    sgn: sgn.length ? GL.mesh(new Float32Array(sgn),
                              [[G3.sign.a.aPos, 3], [G3.sign.a.aUV, 2],
                               [G3.sign.a.aInk0, 3], [G3.sign.a.aInk1, 3]]) : null,
    tre: tre.length ? GL.mesh(new Float32Array(tre), [[G3.tree.a.aPos, 3], [G3.tree.a.aUV, 2]]) : null
  };
}

/* A MEMORIAL, built rather than drawn.

   Four courses, because that is what a monument is when you strip it to blocks
   you can see from a car: steps at the bottom, a plinth, a shaft, and something
   on top. Getting the proportions right matters far more than detail at this
   distance — a figure is a tenth of the height and the plinth is a third, and a
   shape with those ratios reads as a monument at two hundred metres while a
   plain column reads as a chimney.

   Stone, not masonry, and NO aWall on any of it: the window shader keys on a
   wall's height being non-zero, and rows of lit windows up a statue would be
   worse than leaving the square empty. The figure is bronze and much darker,
   which is what separates a monument from a pillar at a glance. */
const MONU_TOP = { obelisk: [.62, .70, .62], monument: [.36, .40, .34],
                   statue: [.30, .34, .30], memorial: [.34, .38, .32] };
function monument(lit, b, note) {
  const kind = (b.mono && b.mono.kind) || 'memorial';
  // the footprint's own radius, so a mapped outline keeps its real size
  let rx = (b.bb.x1 - b.bb.x0) * .5, rz = (b.bb.y1 - b.bb.y0) * .5;
  rx = clamp(rx, 1.6, 9); rz = clamp(rz, 1.6, 9);
  let base = Infinity;
  for (const p of b.pts) { const h = terrainH(p.x, p.y); if (h < base) base = h; }
  base -= .6;
  const H = b.h;
  note(base); note(base + H);

  const stone = [.74, .72, .67], dark = [.52, .50, .46];
  const t = MONU_TOP[kind] || MONU_TOP.memorial;
  /* Fractions of the total height. The steps are a low wide skirt, the plinth is
     the block with the name on it, the shaft carries most of the height, and the
     figure is what makes it a memorial rather than a pillar. An obelisk skips
     the figure and tapers instead, which is what an obelisk is. */
  const step = H * .06, plinth = H * .26, shaft = H * .58;
  const box = (y0, y1, hx, hz, c) => {
    const p = [];
    for (const uy of [y0, y1])
      for (const [a, o] of [[-1, -1], [1, -1], [1, 1], [-1, 1]])
        p.push(b.cx + a * hx, uy, b.cy + o * hz);
    pushBox(lit, p, c[0], c[1], c[2]);
  };
  box(base, base + step, rx * 1.5, rz * 1.5, dark);              // the steps
  box(base + step, base + step + plinth, rx, rz, stone);         // the plinth
  const sy = base + step + plinth;
  if (kind === 'obelisk') {
    // a taper rather than a figure: narrower at the top, and nothing on it
    box(sy, sy + shaft + H * .10, rx * .52, rz * .52, stone);
    box(sy + shaft + H * .10, base + H, rx * .18, rz * .18, stone);
  } else {
    box(sy, sy + shaft, rx * .60, rz * .60, stone);               // the shaft
    // and the figure, offset nothing and squarer than the shaft below it
    box(sy + shaft, base + H, rx * .40, rz * .40, t);
  }
}

/* ------------------------------ dynamic bits ------------------------------ */
/* A cuboid, from the eight corners body3d.js works out, into the lit stream.
   Twelve triangles with a real face normal each, which is what makes a rolled
   car read as rolled rather than as a rectangle at a funny angle. */
const BOX_FACES = [
  [0, 1, 2, 3], [7, 6, 5, 4], [4, 5, 1, 0], [6, 7, 3, 2], [5, 6, 2, 1], [7, 4, 0, 3]
];
function pushBox(o, p, r, g, b) {
  for (const f of BOX_FACES) {
    const ax = p[f[0] * 3], ay = p[f[0] * 3 + 1], az = p[f[0] * 3 + 2];
    const bx = p[f[1] * 3], by = p[f[1] * 3 + 1], bz = p[f[1] * 3 + 2];
    const cx = p[f[2] * 3], cy = p[f[2] * 3 + 1], cz = p[f[2] * 3 + 2];
    const dx = p[f[3] * 3], dy = p[f[3] * 3 + 1], dz = p[f[3] * 3 + 2];
    let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    /* Five trailing zeroes: aWall, the archway, and the tag. Nothing built out of
       boxes is a facade, nothing has a passage cut through it, and nobody paints
       a car — but the COUNT has to match LIT_ATTR whatever the values are,
       because this one function feeds two different buffers: the moving stream
       of cars and people, and the cell a monument is built into. */
    o.push(ax, ay, az, nx, ny, nz, r, g, b, 0, 0, 0, 0, 0, bx, by, bz, nx, ny, nz, r, g, b, 0, 0, 0, 0, 0, cx, cy, cz, nx, ny, nz, r, g, b, 0, 0, 0, 0, 0);
    o.push(ax, ay, az, nx, ny, nz, r, g, b, 0, 0, 0, 0, 0, cx, cy, cz, nx, ny, nz, r, g, b, 0, 0, 0, 0, 0, dx, dy, dz, nx, ny, nz, r, g, b, 0, 0, 0, 0, 0);
  }
}

const BOXTMP = [];

/* ANY SMALLER BOX INSIDE THE BODY'S OWN FRAME, in normalised coordinates where
   ±1 is the body's own surface along forward, lateral and up. Wheels use it, and
   it is what keeps them attached: the axes are recovered from the eight corners
   carBox already worked out, so a wheel inherits the pitch, the roll and the
   airborne spin exactly, with no second rotation to disagree with the first.

   `l0` must stay below `l1`. The corner order matches carBox's, and reversing
   the lateral pair would reverse the winding of every face with it — which
   back-face culling would then turn inside out. */
const SUBTMP = [];
function subBox(src, out, f0, f1, l0, l1, u0, u1) {
  const F = [], L = [], U = [], c = [];
  for (let k = 0; k < 3; k++) {
    F[k] = (src[3 + k] - src[k]) * .5;              // half-length, forward
    L[k] = (src[9 + k] - src[k]) * .5;              // half-width, lateral
    U[k] = (src[12 + k] - src[k]) * .5;             // half-height, up
    // corner 0 is at (-1, -1, -1), so the centre is one of each away from it
    c[k] = src[k] + F[k] + L[k] + U[k];
  }
  let n = 0;
  for (const u of [u0, u1]) for (const [f, l] of [[f0, l0], [f1, l0], [f1, l1], [f0, l1]])
    for (let k = 0; k < 3; k++) out[n++] = c[k] + F[k] * f + L[k] * l + U[k] * u;
  return out;
}

/* A CAR, OUT OF NINE BOXES.

   The reference photograph is a row of parked cars, and none of what makes them
   read as cars was here: they were a coloured cuboid with a second cuboid
   standing on it, full length, like a lorry cab on a skip. The list of what was
   missing is short and every item is cheap.

   WHEELS, and a gap for them to sit in. What identifies a parked car at a glance
   is the dark space under the sill with something round and black in it. Adding
   wheels to a box that already reaches the tarmac does nothing — the first
   attempt proved it — so the painted body comes UP and the wheels fill what is
   now empty underneath, standing slightly proud besides, which is what puts them
   in view from dead ahead and dead behind rather than only from the side.

   A BONNET AND A BOOT. The old cabin ran the whole length of the roof, and that
   single fact is most of why the shape read as a van. A car's glasshouse is
   inset at both ends and narrower than its body, and once it is, the thing has a
   front and a back from any angle.

   LIGHTS. Four small boxes, red at the back and pale at the front, which cost
   almost nothing and are the difference between a shape and a vehicle — most of
   all at dusk, when a street of them is a street of tail lights.

   THE NUMBERS ARE IN THE BODY'S OWN FRAME, where ±1 is its surface along
   forward, lateral and up, and they are chosen against real proportions: the
   sill at 32 cm off the road, the beltline at about a metre, the roof at 1.6 m,
   wheels 62 cm across. carBox is untouched — it is the collision volume the
   physics reasons about, and this is the same eight corners read as a frame to
   hang smaller shapes off, so a rolled or airborne car brings every part of
   itself with it and nothing can drift out of alignment.

   Past 90 m all of it collapses back to the two boxes it used to be. At that
   range a wheel is a pixel and a half and a headlamp is less, and the far half
   of a busy street is most of the cars on screen — in the shadow pass as well as
   the colour one. */
const BODY_LO = -.56;                     // the sill: where paint starts, off the road
const WHEELS = [[-.86, -.44], [.44, .86]];
const LAMPS = [[-.86, -.40], [.40, .86]];
function pushCar(o, src, r, g, b, full) {
  /* The glasshouse. Dark, and it keeps a trace of the body colour rather than
     going to a flat black, because at dusk the paint is how you tell one car
     from another and the roof is a good part of what you can see of it. */
  const gr = r * .22 + .045, gg = g * .23 + .05, gb = b * .28 + .07;
  if (!full) {
    // far away: the two boxes this used to be, sitting on the road as before
    pushBox(o, subBox(src, SUBTMP, -1, 1, -1, 1, -1, .45), r, g, b);
    pushBox(o, subBox(src, SUBTMP, -.66, .32, -.8, .8, .40, 1.23), gr, gg, gb);
    return;
  }
  pushBox(o, subBox(src, SUBTMP, -1, 1, -1, 1, BODY_LO, .41), r, g, b);
  // inset at both ends and narrower: the bonnet and the boot are what is left
  pushBox(o, subBox(src, SUBTMP, -.66, .32, -.8, .8, .30, 1.23), gr, gg, gb);
  for (const s of [-1, 1]) {
    for (const [f0, f1] of WHEELS)
      pushBox(o, subBox(src, SUBTMP, f0, f1, s < 0 ? -1.06 : .86, s < 0 ? -.86 : 1.06, -1, -.15),
              .062, .058, .07);
    const [l0, l1] = LAMPS[s < 0 ? 0 : 1];
    pushBox(o, subBox(src, SUBTMP, -1.02, -.94, l0, l1, .02, .30), .78, .07, .05);   // tail
    pushBox(o, subBox(src, SUBTMP, .94, 1.02, l0, l1, .02, .30), .95, .93, .78);     // head
  }
}

/* AN APPLIANCE, WHICH IS NOT A CAR WITH A ROOF IN THE MIDDLE.
 *
 * Reported from play: the fire shift only repainted the car. Paint was never
 * going to do it — what says fire engine is the SHAPE, a tall slab of bodywork
 * with a small cab stuck on the front of it and a ladder along the top, and a
 * saloon in red is a saloon in red however much red you use.
 *
 * So this replaces pushCar for that one vehicle rather than adding to it: the
 * glasshouse in the middle, the tapered bonnet and the boot are exactly what a
 * fire engine does not have. Everything is still built out of the same eight
 * corners every other livery uses, so it inherits the pitch, the roll and the
 * airborne spin for free, and it is the SHIFT that makes the vehicle 7.4 m long
 * and 2.7 tall — the numbers below are fractions of whatever body they are given
 * and would draw a toy on a car-sized box.
 *
 * Three axles, because two on a seven-metre wheelbase reads as a stretched
 * limousine; the rearmost pair sit together the way a real tender's do. */
const FIRE_LADDER = [.79, .82, .85];       // rail colour, near enough to aluminium
const FIRE_AXLES = [[.34, .70], [-.52, -.16], [-.92, -.56]];
function pushFireEngine(o, src, col) {
  const r = col[0], g = col[1], b = col[2];
  const gr = r * .20 + .04, gg = g * .21 + .05, gb = b * .26 + .07;
  /* THE BODY: full width, full length behind the cab, and TALL — the top of it
     is where a car's roof would be, which is the whole silhouette. */
  pushBox(o, subBox(src, SUBTMP, -1, .30, -1, 1, BODY_LO, .74), r, g, b);
  // the cab, a little narrower and a little shorter, sat on the front
  pushBox(o, subBox(src, SUBTMP, .28, 1, -.94, .94, BODY_LO, .52), r, g, b);
  pushBox(o, subBox(src, SUBTMP, .30, .98, -.90, .90, .46, .96), gr, gg, gb);
  /* THE WHITE BAND down each flank, the one marking every appliance carries, and
     the locker shutters under it — four dark panels, which is what the side of a
     pump actually looks like and what stops the body reading as a plain crate. */
  for (const side of [-1, 1]) {
    const l0 = side < 0 ? -1.012 : .992, l1 = side < 0 ? -.992 : 1.012;
    pushBox(o, subBox(src, SUBTMP, -.98, .98, l0, l1, .04, .22), .95, .96, .98);
    for (let i = 0; i < 4; i++) {
      const f0 = -.94 + i * .30;
      pushBox(o, subBox(src, SUBTMP, f0, f0 + .24, l0, l1, .28, .68), .13, .10, .11);
    }
  }
  /* THE LADDER, stowed along the roof. Two rails and nine rungs: the rungs are
     what make it read as a ladder rather than as a pair of pipes, and at this
     size they are the cheapest recognisable thing on the whole vehicle. */
  const [lr, lg, lb] = FIRE_LADDER;
  for (const side of [-1, 1]) {
    const c0 = side * .40;
    pushBox(o, subBox(src, SUBTMP, -.98, .30, c0 - .06, c0 + .06, .76, .86), lr, lg, lb);
  }
  for (let i = 0; i < 9; i++) {
    const f0 = -.94 + i * .145;
    pushBox(o, subBox(src, SUBTMP, f0, f0 + .05, -.40, .40, .78, .84), lr, lg, lb);
  }
  // wheels: three axles, and the pair at the back close together
  for (const s of [-1, 1]) for (const [f0, f1] of FIRE_AXLES)
    pushBox(o, subBox(src, SUBTMP, f0, f1, s < 0 ? -1.06 : .86, s < 0 ? -.86 : 1.06, -1, -.10),
            .062, .058, .07);
  // lamps, on the ends of a body that is longer than a car's
  for (const s of [-1, 1]) {
    const [l0, l1] = LAMPS[s < 0 ? 0 : 1];
    pushBox(o, subBox(src, SUBTMP, -1.02, -.96, l0, l1, .06, .34), .78, .07, .05);
    pushBox(o, subBox(src, SUBTMP, .96, 1.02, l0, l1, .06, .34), .95, .93, .78);
  }
}
/* And the bar over the cab, which alternates exactly as the patrol cars' does —
   same clock, same convention, so the two read as the same city's vehicles. */
function pushFireBar(o, src, blink) {
  pushBox(o, subBox(src, SUBTMP, .34, .60, -.86, .86, .96, 1.04), .07, .08, .10);
  for (const side of [-1, 1]) {
    const lit = (side < 0) === blink;
    const c = side < 0 ? (lit ? POL_LAMP : POL_DIM) : (lit ? POL_RED_DIM : POL_RED);
    pushBox(o, subBox(src, SUBTMP, .38, .56, side < 0 ? -.82 : .04, side < 0 ? -.04 : .82,
                      1.02, 1.14), c[0], c[1], c[2]);
  }
}

/* SERBIAN POLICE LIVERY, added on top of whichever body was drawn.

   Looked up rather than invented: a Belgrade patrol car is WHITE with a blue
   chequer band along the flank, the Cyrillic ПОЛИЦИЈА wordmark, and a blue LED
   lightbar. Not the red-and-blue bar this had, which is a North American
   convention and reads as the wrong country to anyone who lives there.

   Drawn from the car's own eight corners rather than baked into the mesh, so it
   sits correctly on BOTH bodies — the detailed model up close and the two-box
   version at distance — and rides the pitch and roll with them.

   ONLY THE BLUE SQUARES ARE EMITTED. A Sillitoe chequer is a checkerboard of
   blue on white, and the white half is the car's own paint, so half the pattern
   is free: emit where (row + column) is even and the body shows through the
   rest. Two rows of seven over the doors is what reads as chequered at the
   distance you actually see a police car from, which is the whole test — a
   finer grid turns to mush by the time it is three cars ahead of you.

   The wordmark is deliberately absent. At this scale it would be two pixels of
   noise along the door, and noise on a white panel reads as dirt rather than as
   lettering. */
const POL_BLUE = [.055, .21, .60];
/* THE BAR IS BLUE AND RED, one end each, alternating.

   A real Belgrade bar is blue at both ends — that is what the livery research
   turned up and what this was built as first. Blue and red is a deliberate
   choice on top of the accurate livery: it is what a police car reads as in a
   game like this one, and it is what was asked for. The chequer, the white body
   and the wordmark-free flank are still the real thing.

   Each end keeps its colour whether or not it is firing; only the brightness
   swaps. A lamp that goes black when off means that from the side — which is
   how you mostly see a police car — half the time the roof has nothing on it. */
const POL_LAMP = [.30, .62, 1];
const POL_DIM = [.10, .30, .78];
const POL_RED = [1, .22, .18];
const POL_RED_DIM = [.46, .07, .06];
const POL_COLS = 7, POL_ROWS = 2;
function pushPolice(o, src, blink) {
  // the band sits over the doors, just proud of the paint so it cannot z-fight
  const y0 = .10, y1 = .46, S = 1.012;
  const fw = 1.72 / POL_COLS, rh = (y1 - y0) / POL_ROWS;
  for (const side of [-1, 1]) {
    for (let i = 0; i < POL_COLS; i++) for (let j = 0; j < POL_ROWS; j++) {
      if ((i + j) % 2) continue;                    // the white half is the paint
      const f0 = -.86 + fw * i, u0 = y0 + rh * j;
      pushBox(o, subBox(src, SUBTMP, f0, f0 + fw,
                        side < 0 ? -S : S - .02, side < 0 ? -S + .02 : S,
                        u0, u0 + rh),
              POL_BLUE[0], POL_BLUE[1], POL_BLUE[2]);
    }
  }
  /* The bar itself: two blue lamps on a dark plinth, alternating, so it reads as
     flashing from behind as well as from the side. Serbian bars are blue at both
     ends — there is no red half to alternate with, so what alternates is which
     end is lit. */
  pushBox(o, subBox(src, SUBTMP, -.30, .18, -.72, .72, 1.20, 1.30), .07, .08, .10);
  for (const side of [-1, 1]) {
    /* BOTH ENDS ARE BLUE, ALWAYS. Only which one is BRIGHT alternates.

     The unlit end started at near-black, which is what a switched-off lamp looks
     like from the front — and from the side, which is how you mostly see a
     police car, it meant that half the time the roof had no blue on it at all.
     A real bar is a blue lamp at each end whether or not it is firing. */
    const lit = (side < 0) === blink;
    // the near end blue, the far end red, and which one is bright alternates
    const c = side < 0 ? (lit ? POL_LAMP : POL_DIM)
                       : (lit ? POL_RED_DIM : POL_RED);
    pushBox(o, subBox(src, SUBTMP, -.26, .14, side < 0 ? -.68 : .04, side < 0 ? -.04 : .68,
                      1.28, 1.42), c[0], c[1], c[2]);
  }
}

/* THE OTHER TWO LIVERIES, built the same way pushPolice is: out of the car's own
   eight corners, so they land on the detailed body up close and on the two-box
   version at distance without either one knowing about them, and they ride the
   pitch and the roll with the paint they sit on.

   The roof matters more here than the flank does. This game is played from
   behind and slightly above, and on a phone the car is an inch tall — a marking
   on the door is four pixels of noise, while the roof is the largest unbroken
   surface you ever see of your own car. So the cross and the sign go on top,
   which is also where a real ambulance and a real cab put them, for the same
   reason: to be read from above. */
const AMB_RED = [.85, .12, .18];
const ROOF = 1.23;                        // where the glasshouse ends and the sky starts
/* AN AMBULANCE, WHICH IS A VAN.
 *
 * Reported from play: it should look more like an ambulance. It was a saloon
 * with a red cross painted on it, and a red cross on a hatchback is a hatchback
 * with a sticker — the same thing the fire shift was before it got a body, and
 * the fix is the same one. A box behind a low cab, which is the silhouette of
 * every ambulance there is, built out of the car's own eight corners so it
 * inherits the pitch and the roll like everything else, and sized in fractions
 * of whatever body the shift gives it: six metres long and two and a half tall.
 *
 * The markings still go on top of it, unchanged — pushAmbulance below is the
 * livery and this is the vehicle, and keeping them apart is what lets the cross
 * land on the flat side of a van instead of the curved flank of a car. */
function pushAmbulanceBody(o, src, col) {
  const r = col[0], g = col[1], b = col[2];
  const gr = r * .20 + .04, gg = g * .21 + .05, gb = b * .26 + .07;
  // the box: full width, full height, everything behind the cab
  pushBox(o, subBox(src, SUBTMP, -1, .10, -1, 1, BODY_LO, .80), r, g, b);
  // the cab, lower and a shade narrower, and its glasshouse
  pushBox(o, subBox(src, SUBTMP, .06, 1, -.95, .95, BODY_LO, .40), r, g, b);
  pushBox(o, subBox(src, SUBTMP, .10, .96, -.90, .90, .34, .82), gr, gg, gb);
  /* THE WINDOWS IN THE BOX, high up and only at the front of it. A blank white
     slab reads as a delivery lorry; two panes of glass behind the cab are what
     make it a vehicle people ride in. */
  for (const side of [-1, 1]) {
    const l0 = side < 0 ? -1.012 : .992, l1 = side < 0 ? -.992 : 1.012;
    pushBox(o, subBox(src, SUBTMP, -.22, .04, l0, l1, .46, .72), gr, gg, gb);
  }
  // wheels, and the lamps on a body that is longer than a car's
  for (const s2 of [-1, 1]) {
    for (const [f0, f1] of AMB_AXLES)
      pushBox(o, subBox(src, SUBTMP, f0, f1, s2 < 0 ? -1.06 : .86, s2 < 0 ? -.86 : 1.06, -1, -.12),
              .062, .058, .07);
    const [l0, l1] = LAMPS[s2 < 0 ? 0 : 1];
    pushBox(o, subBox(src, SUBTMP, -1.02, -.96, l0, l1, .06, .32), .78, .07, .05);
    pushBox(o, subBox(src, SUBTMP, .96, 1.02, l0, l1, .04, .28), .95, .93, .78);
  }
}
const AMB_AXLES = [[.40, .76], [-.80, -.44]];
/* And the bar over its cab, on the same clock as every other one in the city. */
function pushAmbulanceBar(o, src, blink) {
  pushBox(o, subBox(src, SUBTMP, .16, .44, -.84, .84, .82, .90), .07, .08, .10);
  for (const side of [-1, 1]) {
    const lit = (side < 0) === blink;
    const c = side < 0 ? (lit ? POL_LAMP : POL_DIM) : (lit ? POL_RED_DIM : POL_RED);
    pushBox(o, subBox(src, SUBTMP, .20, .40, side < 0 ? -.80 : .04, side < 0 ? -.04 : .80,
                      .88, 1.00), c[0], c[1], c[2]);
  }
}

/* THE LIVERY, on the van the function above built. Kept separate from the body
   for the reason the police one is: a marking that knows nothing about the shape
   under it lands on whichever shape is there. These numbers are the VAN's — the
   roof of the box is at .80, not at a car's glasshouse — and the cross is on the
   flank as well as on top, because the flank is what the traffic beside you
   sees and the roof is what you see of your own vehicle. */
const AMB_ROOF = .80;
function pushAmbulance(o, src) {
  const R = AMB_RED;
  // the band along each flank, and a cross standing on it
  for (const side of [-1, 1]) {
    const l0 = side < 0 ? -1.012 : .992, l1 = side < 0 ? -.992 : 1.012;
    pushBox(o, subBox(src, SUBTMP, -.98, .98, l0, l1, .10, .30), R[0], R[1], R[2]);
    pushBox(o, subBox(src, SUBTMP, -.78, -.34, l0, l1, .46, .60), R[0], R[1], R[2]);
    pushBox(o, subBox(src, SUBTMP, -.63, -.49, l0, l1, .34, .72), R[0], R[1], R[2]);
  }
  /* AND ON THE ROOF, centred on the box. The box runs from -1 to .10, so a cross
     centred on the whole vehicle would hang off the front of it over the cab. */
  const cf = -.45, T = .19;
  pushBox(o, subBox(src, SUBTMP, cf - .40, cf + .40, -T, T, AMB_ROOF, AMB_ROOF + .06),
          R[0], R[1], R[2]);
  pushBox(o, subBox(src, SUBTMP, cf - T, cf + T, -.66, .66, AMB_ROOF, AMB_ROOF + .06),
          R[0], R[1], R[2]);
}
/* ---- the lorry and the bus ----
 *
 * The two shapes an ordinary street has in it that a car mesh cannot stand in
 * for. Built the same way the appliance and the van are — out of the car's own
 * eight corners, so they inherit the heading, the pitch and the roll — and for
 * the same reason: a bus is not a saloon with more paint on it, it is a
 * different silhouette, and the silhouette is the whole recognition.
 *
 * WHAT MAKES EACH ONE READ AT A DISTANCE, which is where they are seen from:
 * the lorry is a gap. A cab, air, and then a box taller than the cab — that
 * break is what says lorry rather than van, and it is visible long after any
 * detail on the body has stopped being. The bus is the window band: one
 * unbroken line of glass from the windscreen to the back, which nothing else on
 * the road has. Everything else here is trim. */
const LORRY_AXLES = [[.46, .78], [-.62, -.30], [-.98, -.66]];
const LORRY_CHASSIS = [.10, .10, .11];
function pushLorry(o, src, col) {
  const r = col[0], g = col[1], b = col[2];
  const gr = r * .20 + .04, gg = g * .21 + .05, gb = b * .26 + .07;
  // the chassis rail the whole thing stands on, and what shows through the gap
  pushBox(o, subBox(src, SUBTMP, -1, 1, -.72, .72, BODY_LO, -.30),
          LORRY_CHASSIS[0], LORRY_CHASSIS[1], LORRY_CHASSIS[2]);
  // the cab: short, at the very front, with its glasshouse above the waist
  pushBox(o, subBox(src, SUBTMP, .52, 1, -.96, .96, BODY_LO, .34), r, g, b);
  pushBox(o, subBox(src, SUBTMP, .56, .98, -.92, .92, .30, .84), gr, gg, gb);
  /* THE BOX, and the GAP in front of it. It starts at .30 while the cab ends at
     .52, so there are two tenths of the vehicle's length with nothing but
     chassis in them — that is the break the whole shape is recognised by, and
     closing it turns the lorry back into a van. The box is also taller than the
     cab, which is the other half of the profile. */
  pushBox(o, subBox(src, SUBTMP, -1, .30, -1, 1, -.30, .96), r, g, b);
  /* Two pale bands and the ribs between them: a curtain-sided trailer is a
     frame with fabric stretched over it, and at any distance the ribs are what
     stops the flank reading as one flat slab of colour. */
  for (const side of [-1, 1]) {
    const l0 = side < 0 ? -1.012 : .992, l1 = side < 0 ? -.992 : 1.012;
    pushBox(o, subBox(src, SUBTMP, -.98, .28, l0, l1, .88, .96), .90, .91, .94);
    pushBox(o, subBox(src, SUBTMP, -.98, .28, l0, l1, -.26, -.16), .90, .91, .94);
    for (let i = 0; i < 6; i++) {
      const f0 = -.94 + i * .21;
      pushBox(o, subBox(src, SUBTMP, f0, f0 + .04, l0, l1, -.14, .86), gr, gg, gb);
    }
  }
  // rear doors, which is the one face of a lorry everybody spends time behind
  pushBox(o, subBox(src, SUBTMP, -1.012, -.992, -.94, -.03, -.22, .90), gr, gg, gb);
  pushBox(o, subBox(src, SUBTMP, -1.012, -.992, .03, .94, -.22, .90), gr, gg, gb);
  for (const s of [-1, 1]) for (const [f0, f1] of LORRY_AXLES)
    pushBox(o, subBox(src, SUBTMP, f0, f1, s < 0 ? -1.06 : .86, s < 0 ? -.86 : 1.06, -1, -.24),
            .062, .058, .07);
  for (const s of [-1, 1]) {
    const [l0, l1] = LAMPS[s < 0 ? 0 : 1];
    pushBox(o, subBox(src, SUBTMP, -1.02, -.96, l0, l1, -.24, -.02), .78, .07, .05);
    pushBox(o, subBox(src, SUBTMP, .96, 1.02, l0, l1, -.20, .06), .95, .93, .78);
  }
}

const BUS_AXLES = [[.42, .72], [-.74, -.44]];
function pushBus(o, src, col) {
  const r = col[0], g = col[1], b = col[2];
  const gr = r * .17 + .035, gg = g * .18 + .045, gb = b * .24 + .065;
  // one body, the whole length and the whole height: a bus has no bonnet
  pushBox(o, subBox(src, SUBTMP, -1, 1, -1, 1, BODY_LO, .92), r, g, b);
  /* THE WINDOW BAND. One unbroken run of glass from behind the windscreen to
     the back panel, at head height, down both flanks — the single thing that
     says bus from three streets away. The pillars are drawn ON it rather than
     the glass being drawn in pieces between them, which is both fewer boxes and
     the right look: a modern bus is a glass tube with thin uprights. */
  const gu0 = .30, gu1 = .78;
  for (const side of [-1, 1]) {
    const l0 = side < 0 ? -1.012 : .992, l1 = side < 0 ? -.992 : 1.012;
    pushBox(o, subBox(src, SUBTMP, -.94, .80, l0, l1, gu0, gu1), gr, gg, gb);
    for (let i = 0; i < 7; i++) {
      const f0 = -.92 + i * .25;
      pushBox(o, subBox(src, SUBTMP, f0, f0 + .045, l0, l1, gu0, gu1), r, g, b);
    }
    // the skirt below the floor line, darker, where a real one carries its bays
    pushBox(o, subBox(src, SUBTMP, -.98, .98, l0, l1, BODY_LO, -.34), LORRY_CHASSIS[0], LORRY_CHASSIS[1], LORRY_CHASSIS[2]);
  }
  /* THE TWO DOORS, on the kerb side only — which is the side a bus opens and
     the side that tells you which way it is pointing. */
  for (const f0 of [.34, -.36]) {
    pushBox(o, subBox(src, SUBTMP, f0, f0 + .26, .992, 1.012, -.30, gu1), gr, gg, gb);
  }
  // windscreen and back window, both nearly the full width of the vehicle
  pushBox(o, subBox(src, SUBTMP, .992, 1.012, -.90, .90, .22, .82), gr, gg, gb);
  pushBox(o, subBox(src, SUBTMP, -1.012, -.992, -.90, .90, .30, .80), gr, gg, gb);
  // and the destination blind over the windscreen, lit, which every bus has
  pushBox(o, subBox(src, SUBTMP, .992, 1.014, -.62, .62, .84, .92), .93, .88, .55);
  for (const s of [-1, 1]) for (const [f0, f1] of BUS_AXLES)
    pushBox(o, subBox(src, SUBTMP, f0, f1, s < 0 ? -1.06 : .86, s < 0 ? -.86 : 1.06, -1, -.30),
            .062, .058, .07);
  for (const s of [-1, 1]) {
    const [l0, l1] = LAMPS[s < 0 ? 0 : 1];
    pushBox(o, subBox(src, SUBTMP, -1.02, -.96, l0, l1, -.28, -.06), .78, .07, .05);
    pushBox(o, subBox(src, SUBTMP, .96, 1.02, l0, l1, -.26, -.02), .95, .93, .78);
  }
}

const TAXI_DARK = [.075, .085, .105];
const TAXI_SIGN = [1, .84, .30];
const TAXI_COLS = 9, TAXI_ROWS = 2;
function pushTaxi(o, src) {
  /* THE CHEQUER, and only the dark half of it — the light squares are the cab's
     own yellow, exactly as the police band leaves the white squares to the
     paint. Nine columns rather than the police car's seven: a taxi chequer is a
     finer pattern than a Sillitoe one, and it is the difference between the two
     that says which of them you are looking at. */
  const y0 = .08, y1 = .44;
  const fw = 1.72 / TAXI_COLS, rh = (y1 - y0) / TAXI_ROWS;
  for (const side of [-1, 1]) {
    for (let i = 0; i < TAXI_COLS; i++) for (let j = 0; j < TAXI_ROWS; j++) {
      if ((i + j) % 2) continue;
      const f0 = -.86 + fw * i, u0 = y0 + rh * j;
      pushBox(o, subBox(src, SUBTMP, f0, f0 + fw,
                        side < 0 ? -1.012 : .992, side < 0 ? -.992 : 1.012, u0, u0 + rh),
              TAXI_DARK[0], TAXI_DARK[1], TAXI_DARK[2]);
    }
  }
  /* AND THE ROOF SIGN, which is the part that does the work here. The chase
     camera sits behind the car and looks along it, so the flank chequer is very
     nearly edge-on and the roof is most of what you can see — measured, the sign
     is worth about thirty screen pixels at driving distance and the chequer is
     worth none of them. It is sized to be read, not to be to scale. */
  pushBox(o, subBox(src, SUBTMP, -.42, .08, -.34, .34, ROOF, ROOF + .05),
          TAXI_DARK[0], TAXI_DARK[1], TAXI_DARK[2]);
  pushBox(o, subBox(src, SUBTMP, -.38, .04, -.30, .30, ROOF + .05, ROOF + .26),
          TAXI_SIGN[0], TAXI_SIGN[1], TAXI_SIGN[2]);
}

/* THE MODEL MATRIX FOR ONE CAR, read straight out of the eight corners carBox
   already worked out. Those corners carry the heading, the pitch and the roll
   the physics computed, so nothing here re-derives a rotation — two rotations
   derived separately disagree the moment either is anything but flat, and a
   barrel roll is exactly when someone is looking closely.

   Corner 0 sits at local (-1, 0, -1), corner 1 at (+1, 0, -1), corner 3 at
   (-1, 0, +1) and corner 4 at (-1, 2, -1), so the images of the three local unit
   vectors are half-differences of those, and the local origin is one forward and
   one lateral step in from corner 0.

   The normal matrix is the inverse transpose, which for a matrix with orthogonal
   columns is each column over its own length squared. It matters because the
   three columns have three different lengths — half a length, half a width, half
   a height — so a normal pushed through the model matrix unaltered comes out
   tilted, and a long car would light as though it were leaning. */
function carModel(src, m, nm) {
  const F = [], U = [], L = [];
  for (let k = 0; k < 3; k++) {
    F[k] = (src[3 + k] - src[k]) * .5;
    L[k] = (src[9 + k] - src[k]) * .5;
    U[k] = (src[12 + k] - src[k]) * .5;
  }
  for (let k = 0; k < 3; k++) {
    m[k] = F[k]; m[4 + k] = U[k]; m[8 + k] = L[k];
    m[12 + k] = src[k] + F[k] + L[k];
  }
  m[3] = m[7] = m[11] = 0; m[15] = 1;
  const fl = F[0] * F[0] + F[1] * F[1] + F[2] * F[2] || 1;
  const ul = U[0] * U[0] + U[1] * U[1] + U[2] * U[2] || 1;
  const ll = L[0] * L[0] + L[1] * L[1] + L[2] * L[2] || 1;
  for (let k = 0; k < 3; k++) { nm[k] = F[k] / fl; nm[3 + k] = U[k] / ul; nm[6 + k] = L[k] / ll; }
}

function carColour(c) {
  const q = parseColour(c.color) || [255, 80, 200];
  return [q[0] / 255, q[1] / 255, q[2] / 255];
}

/* ------------------------------ the camera ------------------------------ */
/* Behind and above, looking at a point in front. It reuses the camera the 2D
   game already smooths — cam.x/cam.y lead the car and settle at a rate tuned
   against how the car actually drives — and only turns that into an eye and a
   target. The one thing added is a heading of its own, lagged, so a handbrake
   turn swings the world round rather than snapping it. */
function camera3D(dt) {
  const c = P.car;
  const spd = Math.hypot(c.vx, c.vy);
  const k = clamp(spd / TOP_SPEED, 0, 1);
  const C = G3.cam;
  /* In a drift the car points somewhere other than where it is going, and a
     camera locked to the nose spends the whole slide staring at a kerb. It
     follows the heading, but slowly, and slower still the faster you go.
   *
     AND IN REVERSE IT COMES ROUND THE OTHER SIDE. viewHeading is the heading
     plus half a turn once you are properly backing up — see the note beside it
     in game.js for why that needs two thresholds. The lag does the rest: the
     eye is placed on a circle around the car, so half a turn of target swings it
     round the outside over about half a second rather than cutting through. */
  C.h += angDiff(C.h, viewHeading(c)) * decay(lerp(5.5, 2.6, k), dt);
  C.d += (lerp(10.2, 21, k) * lerp(1.22, 1, zoomK) - C.d) * decay(2.2, dt);
  /* LOW, AND LOOKING NEARLY LEVEL. The first version sat six metres up and
     aimed at the car's roofline, which is an 18° downward tilt — a view of a lot
     of tarmac, very little of what is coming, and no sky at all. Dropping the
     eye and lifting the aim point brings it to about 5°, which is where every
     chase camera in every driving game sits, and it is also what puts the
     horizon and the low sun inside the frame instead of above it. */
  C.y += (lerp(3.35, 5.5, k) - C.y) * decay(2.2, dt);

  const cz = c.z || 0;
  /* The TARGET is the 2D camera's point, which already leads the car. The EYE
     hangs off the car itself, and that distinction is the whole framing:
     cam.x/cam.y run up to 26 metres ahead at speed, so an eye placed relative to
     THEM ends up on the bonnet at exactly the moment you most want to see where
     you are going. */
  let tx = cam.x, tz = cam.y, ty = cz + 2.4;
  let ex = c.x - Math.cos(C.h) * C.d, ez = c.y - Math.sin(C.h) * C.d;
  /* The eye may never go under the hill behind you. On a climb the ground
     immediately behind the car is higher than the car, and an eye at a fixed
     height above the CAR ends up inside it — which draws the inside of a
     hillside across the whole screen. */
  let ey = Math.max(cz + C.y, terrainH(ex, ez) + 2.6);
  if (cam.shake > 0) {
    const s = cam.shake * .9;
    ex += rand(-1, 1) * s; ey += rand(-1, 1) * s; ez += rand(-1, 1) * s;
  }
  const forward=CityFX.camera!=='chase';
  if(forward){
    const hood=CityFX.camera==='hood', dx=Math.cos(c.h),dz=Math.sin(c.h);
    ex=c.x+dx*(hood?1.48:.12);ez=c.y+dz*(hood?1.48:.12);ey=cz+(hood?1.28:1.47);
    if(!hood){ex+=dz*.33;ez-=dx*.33;ey+=.035*Math.sin(SIMT*9)*k;}
    tx=ex+dx*18;tz=ez+dz*18;ty=ey-.67+9*(c.dip||0)+terrainH(tx,tz)-terrainH(ex,ez);
  }else{
    ey+=4*(c.dip||0);
    let allowed=1;
    for(let i=1;i<24;i++){
      const f=i/24;
      if(insideBuilding(lerp(c.x,ex,f),lerp(c.y,ez,f))){allowed=Math.max(.08,f-.065);break}
    }
    C.clearance=Math.min(allowed,lerp(C.clearance??1,allowed,decay(4,dt)));
    ex=lerp(c.x,ex,C.clearance);ez=lerp(c.y,ez,C.clearance);
    if(C.clearance<.45){tx+=Math.cos(C.h)*4;tz+=Math.sin(C.h)*4}
  }
  C.fov=1.02+(CityFX.speedFov?.19*k:0);
  C.ex = ex; C.ey = ey; C.ez = ez;
  M4.lookAt(G3.V, ex, ey, ez, tx, ty, tz, 0, 1, 0);
  M4.perspective(G3.Pm, C.fov, Math.max(VW, 1) / Math.max(VH, 1), 1.0, VIEW3 + CELL3);
  M4.mul(G3.VP, G3.Pm, G3.V);
  frustumOf(G3.VP, G3.planes);
}

/* WHAT THE SUN CAN SEE. An orthographic box around the car, looking down the
   light direction.

   The last four lines are the reason this is a function and not two calls. The
   map is a fixed grid of texels in the sun's space, and the box it covers moves
   with the car — so a surface can slide between texels frame to frame, and the
   shadow edge crawls and boils along a wall while you drive in a straight line.
   Snapping the projection to whole texels pins the grid to the world instead,
   and the crawling stops dead. */
function shadowView() {
  const th = CityFX.sky || SKY[themeName] || SKY.dusk;
  const ld = th.ld;
  const l = Math.hypot(ld[0], ld[1], ld[2]) || 1;
  const Lx = ld[0] / l, Ly = ld[1] / l, Lz = ld[2] / l;
  const c = P.car;
  // biased ahead of the car, because that is the half of the map you are looking at
  const cxw = c.x + Math.cos(G3.cam.h) * SHADOW_R * .35;
  const czw = c.y + Math.sin(G3.cam.h) * SHADOW_R * .35;
  const cyw = terrainH(cxw, czw);
  const D = SHADOW_R * 2.6;
  M4.lookAt(G3.Vl, cxw + Lx * D, cyw + Ly * D, czw + Lz * D, cxw, cyw, czw, 0, 1, 0);
  M4.ortho(G3.Pl, -SHADOW_R, SHADOW_R, -SHADOW_R, SHADOW_R, 1, D * 2.2);
  M4.mul(G3.LVP, G3.Pl, G3.Vl);

  const S = G3.sm ? G3.sm.size : SHADOW_MAX;
  const o = M4.xform(G3.LVP, 0, 0, 0);
  const tx = o[0] * S * .5, ty = o[1] * S * .5;
  G3.LVP[12] += (Math.round(tx) - tx) * 2 / S;
  G3.LVP[13] += (Math.round(ty) - ty) * 2 / S;
}

/* Where a world point lands on the screen, for the objective arrow and for
   anything else that has to agree with what is drawn. Same signature and same
   units as the 2D one, and the dispatcher below is what makes them one name.

   The behind-the-camera case matters more here than it ever did in 2D: a
   top-down camera can always see a bearing, and this one cannot see half the
   world. Projecting a point behind the eye through the matrix gives a position
   mirrored through the centre of the screen, which would send the arrow to the
   pickup exactly the wrong way. It is worked out in view space instead, where
   "behind" is simply a positive z. */
function toScreen3D(wx, wy) {
  const y = terrainH(wx, wy) + 1;
  const v = M4.xform(G3.V, wx, y, wy);
  /* BEHIND THE EYE, worked out as a BEARING rather than as a position.

     Two things went wrong here when it was a position. Both signs were inverted
     against the branch below — v[0] positive is to the right, and this sent it
     left — so the arrow flipped a full half turn through the middle of the
     screen the moment a target crossed behind the camera. A pickup sitting near
     that boundary crosses it over and over, which is the arrow "jumping from
     side to side". And a target DIRECTLY behind has v[0] and v[1] both at zero,
     which landed on the screen centre, where drawArrow's own "it is on screen,
     no arrow needed" test fires and the arrow disappears altogether — precisely
     when it is most wanted.

     A bearing has neither failure. Zero is straight ahead and ±π is directly
     behind, so the screen direction (sin θ, −cos θ) points right at a quarter
     turn, down at a half, and is never undefined. It also meets the projection
     continuously: at θ = ±90° the perspective divide is already throwing the
     point off the side of the screen, and this puts it in the same place. */
  if (v[2] > -1) {
    const th = Math.atan2(v[0], -v[2]);
    return [VW / 2 + Math.sin(th) * VW, VH / 2 - Math.cos(th) * VH];
  }
  const p = M4.xform(G3.Pm, v[0], v[1], v[2]);
  const w = p[3] || 1e-6;
  return [(p[0] / w * .5 + .5) * VW, (-p[1] / w * .5 + .5) * VH];
}

/* ------------------------------ the frame ------------------------------ */
let last3 = 0;
function render3D() {
  const gl = GL.gl;
  if (!gl || !initGL3()) { render2D(); return; }
  const c = P.car;

  const now = performance.now();
  const dt = clamp((now - last3) / 1000, 0.001, 0.1);
  last3 = now;
  cityAdapt(dt);

  camera3D(dt);
  CityFX.sky=citySky(dt);shadowView();
  syncIndex3();

  /* The radar is shared with the 2D view and rotates with `rot`, so the same
     three numbers have to mean the same thing here. HX/HY are the screen centre
     because nothing in 3D has a projection origin on the canvas. */
  rot = -Math.PI / 2 - G3.cam.h;
  cs = Math.cos(rot); sn = Math.sin(rot);
  HX = VW / 2; HY = VH / 2;

  const th = CityFX.sky || SKY[themeName] || SKY.dusk;
  const ld = th.ld, ll = Math.hypot(ld[0], ld[1], ld[2]) || 1;
  const LD = [ld[0] / ll, ld[1] / ll, ld[2] / ll];

  /* ---- which cells, and build at most one of them ---- */
  const kx0 = cellOf(cam.x - VIEW3), kx1 = cellOf(cam.x + VIEW3);
  const kz0 = cellOf(cam.y - VIEW3), kz1 = cellOf(cam.y + VIEW3);
  const want = [];
  for (let i = kx0; i <= kx1; i++) for (let j = kz0; j <= kz1; j++) {
    const dx = Math.max(Math.abs(cam.x - (i + .5) * CELL3) - CELL3 / 2, 0);
    const dz = Math.max(Math.abs(cam.y - (j + .5) * CELL3) - CELL3 / 2, 0);
    const d = Math.hypot(dx, dz);
    if (d > VIEW3) continue;
    want.push({ i, j, d });
  }
  want.sort((a, b) => a.d - b.d);

  /* ONE CELL A FRAME. Building one is an ear-clip over every footprint in a
     quarter of a square kilometre, which is single-digit milliseconds in a dense
     centre — fine once, and a stutter every time you cross a boundary if it were
     done on demand for all of them. Nearest first, so the gap that fills last is
     always at the horizon where the fog is already eating it. The first frame in
     3D is allowed a bigger bite, because the alternative is twenty frames of
     empty ground while the player watches. */
  let budget = G3.cells.size ? 1 : 12;
  G3.drawn = 0; G3.tris = 0; G3.shadowTris = 0;
  const draw = [];
  for (const w of want) {
    const k = cellKey(w.i, w.j);
    let cell = G3.cells.get(k);
    if (!cell) {
      if (budget <= 0) continue;
      budget--;
      cell = buildCell(w.i, w.j);
      G3.cells.set(k, cell);
      G3.built++;
    }
    if (!boxInFrustum(G3.planes, cell.x0, cell.y0, cell.z0, cell.x1, cell.y1, cell.z1)) continue;
    draw.push(cell);
  }

  /* ---- everything that moves, rebuilt every frame ---- */
  cityPrepare(gl,draw);
  const dyn = [];
  const R2 = 420 * 420;
  const near = o => dist2(o.x, o.y, cam.x, cam.y) < R2;
  /* NEAR CARS ARE THE MESH, FAR ONES ARE THE BOXES, and the split is what makes
     both affordable. The mesh is four hundred triangles and costs a draw call
     and six uniforms per car; the boxes are two per car and cost nothing extra,
     because they go into the same stream everything else does and leave in one
     draw. Past ninety metres a car is thirty pixels tall and the difference
     between them is not visible, so the far half of a busy street — which is
     most of the cars on screen — never pays for a windscreen. */
  const meshCars = [];
  const addCar = q => {
    if (!near(q)||q===P.car&&CityFX.camera!=='chase') return;
    const col = carColour(q);
    carBox(q, BOXTMP);
    const liv = q.livery || (q.kind === 'cop' ? 'police' : null);
    /* THE FIRE ENGINE IS ITS OWN BODY, so it skips both the car mesh and the
       plain-box car entirely. The others are markings ON a car; this one is not
       a car. */
    if (liv === 'fire') {
      pushFireEngine(dyn, BOXTMP, col);
      pushFireBar(dyn, BOXTMP, Math.floor((q.blink || 0) * 7) % 2 === 0);
      return;
    }
    if (liv === 'ambulance') {
      pushAmbulanceBody(dyn, BOXTMP, col);
      pushAmbulance(dyn, BOXTMP);
      pushAmbulanceBar(dyn, BOXTMP, Math.floor((q.blink || 0) * 7) % 2 === 0);
      return;
    }
    // and the two ordinary big vehicles, which carry no markings at all
    if (liv === 'lorry') { pushLorry(dyn, BOXTMP, col); return; }
    if (liv === 'bus') { pushBus(dyn, BOXTMP, col); return; }
    if (!G3.plainCars && G3.carVao && dist2(q.x, q.y, cam.x, cam.y) < WHEEL_R2)
      meshCars.push({ src: BOXTMP.slice(), col,car:q });
    else pushCar(dyn, BOXTMP, col[0], col[1], col[2], false);
    // the livery goes into the plain stream either way — it is the same eight
    // corners, so it lands on the detailed body and the distant one alike
    if (liv === 'police') pushPolice(dyn, BOXTMP, Math.floor((q.blink || 0) * 7) % 2 === 0);
    else if (liv === 'taxi') pushTaxi(dyn, BOXTMP);
  };
  for (const t of traffic) addCar(t);
  for (const k of cops) addCar(k);
  if (!P.dead || Math.floor(P.deadT * 8) % 2 === 0) addCar(c);
  for (const p of peds) {
    if (!near(p)) continue;
    pushPerson(dyn, p);
  }
  // the same list the cells use, not a second copy of it — see LIT_ATTR
  if (dyn.length) G3.cars = GL.stream(G3.cars, new Float32Array(dyn), LIT_ATTR());

  /* ---- pass one: the world as the sun sees it ----

     Buildings and cars only. The terrain is a receiver and not a caster: these
     hills are gentle enough that a slope shadowing the next slope is worth
     almost nothing to look at, and putting the ground mesh through a second time
     would roughly double the pass for it.

     polygonOffset rather than a bias in the shader. The classic shadow-acne
     problem is a lit surface sampling its own depth and deciding it is behind
     itself; nudging the depths away during the pass that WRITES them fixes it
     once, for every receiver, instead of at every place that reads. */
  if (G3.sm && CityFX.shadows) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, G3.sm.fb);
    gl.viewport(0, 0, G3.sm.size, G3.sm.size);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(G3.dep.p);
    gl.uniformMatrix4fv(G3.dep.u.uVP, false, G3.LVP);
    /* FRONT faces culled, not back, and only in this pass. What gets written is
       then the far side of every building as the sun sees it — so a sunlit wall's
       own depth is a whole building's thickness behind it and it can never decide
       it is standing in its own shadow. That is the acne this had: a stair-step
       pattern crawling over every wall that faced anywhere near the light.

       It works because these are closed volumes. Buildings are walls plus a roof
       with their base buried a metre into the hill, and cars are cuboids; nothing
       cast here is a single-sided sheet, which is the one shape this trick breaks
       on. The offset stays as a small second line of defence for the grazing
       case. */
    gl.cullFace(gl.FRONT);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.4, 2.5);
    for (const cell of draw) if (cell.lit) {
      gl.bindVertexArray(cell.lit.vao);
      gl.drawArrays(gl.TRIANGLES, 0, cell.lit.n);
      G3.shadowTris += cell.lit.n / 3;
    }
    /* CARS CAST THE OTHER WAY ROUND, and they have to.

       Front-face culling works for a building because its far side from the sun
       is metres behind its near side. A car is a box a metre and a half tall
       sitting on the road: its far side IS the road, so the depth written under
       it is the road's own depth and the road promptly decides it is not in
       shadow. Which is what happened — buildings threw clean shadows across the
       street and the car in the middle of it threw none at all, in broad
       daylight.

       So the dynamic batch writes its sunward faces instead, with enough offset
       that the roof does not shade itself. */
    if (dyn.length && G3.cars.n) {
      gl.cullFace(gl.BACK);
      gl.polygonOffset(2.6, 5.0);
      gl.bindVertexArray(G3.cars.vao);
      gl.drawArrays(gl.TRIANGLES, 0, G3.cars.n);
      G3.shadowTris += G3.cars.n / 3;
    }
    /* The near cars go through the same depth program one at a time, with the
       sun's view-projection folded into each car's model matrix before it is
       handed over as uVP. Same reasoning as the batch above: sunward faces, not
       far ones, because a car's far side from the sun IS the road under it. */
    if (meshCars.length && G3.carVao) {
      gl.cullFace(gl.BACK);
      gl.polygonOffset(2.6, 5.0);
      gl.bindVertexArray(G3.carVao);
      for (const q of meshCars) {
        carModel(q.src, CARM.m, CARM.nm);
        M4.mul(CARM.mlvp, G3.LVP, CARM.m);
        gl.uniformMatrix4fv(G3.dep.u.uVP, false, CARM.mlvp);
        gl.drawArrays(gl.TRIANGLES, 0, G3.carN);
        G3.shadowTris += G3.carN / 3;
      }
    }
    // Sample the same cutout as the visible canopy so gaps transmit light.
    if(CityFX.treeShadows)drawTrees(G3.LVP,true);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.cullFace(gl.BACK);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /* ---- pass two: the world as you see it ---- */
  cityBegin(gl);
  gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
  gl.clearColor(th.sky[0], th.sky[1], th.sky[2], 1);
  gl.depthMask(true);
  gl.disable(gl.BLEND);
  gl.enable(gl.DEPTH_TEST);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  /* ---- the sky, first, so everything else lands on top of it ----

     No depth test and no depth write: it is behind everything by definition, and
     the clear has just wiped the buffer anyway. The camera basis is lifted
     straight out of the view matrix — the first three columns of a lookAt ARE
     right, up and backward, expressed as rows — scaled so the interpolated
     vector through a pixel is that pixel's world-space view ray. */
  {
    const tanY = Math.tan(G3.cam.fov / 2), tanX = tanY * Math.max(VW, 1) / Math.max(VH, 1);
    const V = G3.V;
    const B = new Float32Array([
      V[0] * tanX, V[4] * tanX, V[8] * tanX,
      V[1] * tanY, V[5] * tanY, V[9] * tanY,
      -V[2], -V[6], -V[10]
    ]);
    gl.useProgram(G3.sky.p);
    CityFX.rays=B;
    gl.uniformMatrix3fv(G3.sky.u.uCamB, false, B);
    gl.uniform2f(G3.sky.u.uCloud,CityFX.cloud,CityFX.clock);
    gl.uniform3fv(G3.sky.u.uZen, th.zen);
    gl.uniform3fv(G3.sky.u.uHor, th.sky);
    gl.uniform3fv(G3.sky.u.uLdir, LD);
    gl.uniform3fv(G3.sky.u.uGlow, th.glow);
    gl.depthMask(false);
    gl.disable(gl.DEPTH_TEST);
    gl.bindVertexArray(G3.skyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
  }

  if (G3.sm) {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, G3.sm.tex);
  }
  const setCommon = pr => {
    gl.uniformMatrix4fv(pr.u.uVP, false, G3.VP);
    gl.uniformMatrix4fv(pr.u.uLVP, false, G3.LVP);
    gl.uniform3fv(pr.u.uLdir, LD);
    gl.uniform3fv(pr.u.uLcol, th.lc);
    gl.uniform3fv(pr.u.uAmb, th.amb);
    gl.uniform3fv(pr.u.uFog, th.sky);
    gl.uniform2f(pr.u.uFogR, CityFX.haze?lerp(FOG0,7,CityFX.fog):FOG0,CityFX.haze?lerp(VIEW3,136,CityFX.fog):VIEW3);
    gl.uniform1i(pr.u.uShadow, 0);
    const on = G3.sm && CityFX.shadows && !G3.noShadow;
    gl.uniform2f(pr.u.uSmap, on ? 1 / G3.sm.size : 0, on ? 1 : 0);
  };

  gl.activeTexture(gl.TEXTURE3);
  const gt = grimeTexture();
  const useLit = prog => {
    gl.useProgram(prog.p);
    setCommon(prog);
    gl.uniform4fv(prog.u.street,CityFX.lamps);
    gl.uniform1f(prog.u.evening,CityFX.lights?CityFX.night:0);
    gl.activeTexture(gl.TEXTURE10);gl.bindTexture(gl.TEXTURE_2D,CityFX.shop);
    gl.uniform1i(prog.u.shopAtlas,10);
    gl.uniform3fv(prog.u.uGlass, th.glass);
    gl.uniform3fv(prog.u.uWinCol, th.win);
    gl.uniform1f(prog.u.uWinK, CityFX.lights?th.winK:0);
    gl.uniform1f(prog.u.uGlassE, th.glassE);
    gl.uniform1f(prog.u.uWinMin, G3.noWin ? 1e9 : WIN_MIN_H);
    gl.uniform1f(prog.u.uLowH, G3.noShop ? 0 : LOW_H);
    gl.uniform1f(prog.u.uPaint, 0);            // masonry: the theme's light makes it
    /* SET EVEN WHEN THERE IS NOTHING TO BIND. A sampler uniform defaults to unit
       0, and unit 0 holds the shadow map — a sampler2D and a sampler2DShadow
       pointing at the same unit is an INVALID_OPERATION at draw time in WebGL2,
       whether or not the shader ever reaches the sample. So uGrime always names a
       unit of its own, and an empty one reads as WebGL's default black texture
       that nothing samples because uGrimeK is zero. */
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, gt);
    gl.uniform1i(prog.u.uGrime, 3);
    gl.uniform1f(prog.u.uGrimeK, gt && !G3.noGrime ? GRIME_K : 0);
  };
  const mirror=cityMirror(gl,draw,th,useLit,vp=>{
    drawTrees(vp);
    drawNearCars(vp);
  });
  gl.useProgram(G3.gnd.p);
  cityRoad(gl,G3.gnd.u,mirror);
  setCommon(G3.gnd);
  gl.activeTexture(gl.TEXTURE4);gl.bindTexture(gl.TEXTURE_2D,CityFX.tex);
  gl.uniform1f(G3.gnd.u.normals,+CityFX.normals);gl.uniform1i(G3.gnd.u.grain,4);gl.uniform1f(G3.gnd.u.materials,+CityFX.materials);
  gl.uniform3f(G3.gnd.u.eye,G3.cam.ex,G3.cam.ey,G3.cam.ez);
  gl.uniform1f(G3.gnd.u.uShadowK, th.shadowK);
  const P8 = new Float32Array(24);
  const put = (i, c3) => { P8[i * 3] = c3[0]; P8[i * 3 + 1] = c3[1]; P8[i * 3 + 2] = c3[2]; };
  const roadC = col3(PAL.road);
  put(PAL_GROUND, col3(PAL.ground));
  put(PAL_PARK, col3(PAL.park));
  put(PAL_KERB, col3(PAL.kerb));
  put(6,[.63,.61,.55]);
  put(PAL_ROAD, roadC);
  put(PAL_BIG, col3(PAL.roadBig));
  // the centre line is drawn opaque, so its alpha is folded into the road under it
  put(PAL_LINE, mix3(roadC, col3(PAL.line), colA(PAL.line)));
  gl.uniform3fv(G3.gnd.u.uPal, P8);
  for (const cell of draw) if (cell.gnd) {
    gl.bindVertexArray(cell.gnd.vao);
    gl.drawArrays(gl.TRIANGLES, 0, cell.gnd.n);
    G3.tris += cell.gnd.n / 3;
  }

  /* THE MASONRY, in two passes over one set of buffers.

     The programs differ only in whether the archway discard is compiled into
     them — see the note above SH_LIT_F — so everything they are told is the
     same, which is why it is said once here and applied to whichever is asked
     for. Attribute slots are bound to fixed numbers before linking, so a cell's
     vertex array feeds either program. */
  const drawLit = key => {
    let tris = 0;
    for (const cell of draw) if (cell[key]) {
      gl.bindVertexArray(cell[key].vao);
      gl.drawArrays(gl.TRIANGLES, 0, cell[key].n);
      G3.tris += cell[key].n / 3;
      tris += cell[key].n / 3;
      // G3.drawn counts CELLS in view, so only the pass every cell has is tallied
      if (key === 'lit') G3.drawn++;
    }
    return tris;
  };
  /* The pierced walls first and everything else second, so the program left
     bound at the end is the plain one — which is the one the cars want below,
     and the one every `useProgram(G3.lit.p)` further down restores to. */
  G3.gateTris = 0;
  if (draw.some(c => c.litG)) {
    useLit(G3.litGate);
    G3.gateTris = Math.round(drawLit('litG'));
  }
  cityDraw(gl,G3.VP,th);
  useLit(G3.lit);
  drawLit('lit');
  drawLit('wood');
  /* ---- the planting ----

     Alpha-tested, so it writes depth and needs no sorting: a tree occludes what
     is behind it and is occluded by what is in front, in any order. Drawn with
     culling off, because a cross of two quads is meant to be seen from both
     sides of each. */
  drawTrees(G3.VP);
  function drawTrees(vp,depthOnly=false) {
    const tex = G3.noTrees ? null : treeTexture();
    if (tex) {
      gl.useProgram(G3.tree.p);
      gl.uniformMatrix4fv(G3.tree.u.uVP, false, vp);
      gl.uniform3fv(G3.tree.u.uFog, th.sky);
      gl.uniform2f(G3.tree.u.uFogR, FOG0, VIEW3);
      /* One light term for the whole tree, since a billboard has no normal worth
         the name: the theme's ambient plus half its sun, or a flat term for the
         photographed one that already has a street lamp in it. */
      const tl = treeLit(th);
      gl.uniform3f(G3.tree.u.uLit, tl[0], tl[1], tl[2]);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(G3.tree.u.uTex, 2);
      /* Read through G3 so it can be moved at runtime: tests/foliage.mjs renders
         the same frame at 1.0 and at 0.5 and checks the second lands halfway
         between the first and the tree-less background, which is the only way to
         measure "half transparent" rather than assert it. */
      gl.uniform1f(G3.tree.u.uAlpha, G3.treeAlpha == null ? TREE_ALPHA : G3.treeAlpha);
      gl.disable(gl.CULL_FACE);
      /* BLENDED, BUT STILL WRITING DEPTH — see the note above SH_TREE_V. The
         depth mask is deliberately left alone: the signs and the cars are drawn
         after this and have to be able to go behind a tree. */
      if(!depthOnly)gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      for (const cell of draw) if (cell.tre) {
        if(vp!==G3.VP&&(c.x<cell.x0-110||c.x>cell.x1+110||c.y<cell.z0-110||c.y>cell.z1+110))continue;
        gl.bindVertexArray(cell.tre.vao);
        gl.drawArrays(gl.TRIANGLES, 0, cell.tre.n);
        if(depthOnly)G3.shadowTris+=cell.tre.n/3;
        else G3.tris += cell.tre.n / 3;
      }
      gl.disable(gl.BLEND);
      gl.enable(gl.CULL_FACE);
      gl.useProgram(G3.lit.p);
    }
  }

  /* ---- the names on the buildings ----

     After the masonry and before the cars, because a sign is bolted to a wall
     and a car can park in front of it. Depth test on so it is hidden by whatever
     is between you and it, depth WRITE off because the glyphs are cut out with
     alpha and the transparent corners of the quad would otherwise punch a
     rectangular hole in everything drawn afterwards. */
  if (SIGN.tex) {
    gl.useProgram(G3.sign.p);
    gl.uniformMatrix4fv(G3.sign.u.uVP, false, G3.VP);
    gl.uniform3fv(G3.sign.u.uFog, th.sky);
    gl.uniform2f(G3.sign.u.uFogR, FOG0, VIEW3);
    /* BLUE BY DAY, warm at dusk.

       White by day was what shipped, and it read as a decal rather than as
       paint: white glyphs under a bright sky have nothing above them to be
       lighter than, so the lettering sat on the facade instead of on it. Real
       shopfront signage in a city like this is painted, and painted signage is
       almost never white on masonry.

       The blue is chosen for LUMA as much as for hue, because the letters have
       to read at the far end of a street against two very different walls. At
       0.48 it is clearly lighter than dark brick and clearly darker than pale
       stucco, so neither wall can swallow it — a deeper, more "correct" signage
       blue goes to mud on the brick, and a paler one disappears on the render.

       Dusk keeps the lamp colour the street lights use, so a fascia sign after
       dark belongs to the same night as everything under it. */
    /* ONE UNIFORM NOW, AND IT IS NOT A COLOUR. The ink is the building's own,
       so it rides in the mesh; this only says which of the two baked inks —
       dusk or daylight — the frame wants. Pressing N moves every sign in the
       city on the frame it is pressed, with nothing rebuilt.

       The blue and the yellow that used to live here are gone with it. They
       were two house colours chosen to read against masonry in general; a
       caption is the colour of ITS building now, which is what was asked for,
       and the readable-against-its-own-wall problem that creates is solved
       where the colour is worked out rather than here. */
    gl.uniform1f(G3.sign.u.uDay, themeName === 'day' ? 1 : 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, SIGN.tex);
    gl.uniform1i(G3.sign.u.uTex, 1);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    for (const cell of draw) if (cell.sgn) {
      gl.bindVertexArray(cell.sgn.vao);
      gl.drawArrays(gl.TRIANGLES, 0, cell.sgn.n);
      G3.tris += cell.sgn.n / 3;
    }
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.useProgram(G3.lit.p);
  }

  if (dyn.length && G3.cars.n) {
    /* NAMED RATHER THAN INHERITED. There are two lit programs now and uniforms
       belong to a program, so setting uPaint on G3.lit while G3.litGate happened
       to be bound would leave the cars drawn masonry-dark by whichever one the
       last block left current. */
    gl.useProgram(G3.lit.p);
    gl.uniform1f(G3.lit.u.uPaint, 1);          // paint: keeps its colour after dark
    gl.bindVertexArray(G3.cars.vao);
    gl.drawArrays(gl.TRIANGLES, 0, G3.cars.n);
    G3.tris += G3.cars.n / 3;
  }

  /* ---- and the near cars, one draw each ---- */
  drawNearCars(G3.VP);
  function drawNearCars(vp) {
    if(!meshCars.length||!G3.carVao)return;
    gl.useProgram(G3.car.p);
    setCommon(G3.car);
    gl.activeTexture(gl.TEXTURE7);gl.bindTexture(gl.TEXTURE_2D,CityFX.wear);
    gl.uniform1i(G3.car.u.wearMap,7);
    gl.activeTexture(gl.TEXTURE11);gl.bindTexture(gl.TEXTURE_2D,CityFX.plate);
    gl.uniform1i(G3.car.u.plate,11);
    gl.uniform1f(G3.car.u.coat,+CityFX.coat);
    cityProbe(gl,th,G3.car.u);
    // everything but the paint is the same on every car in the city, so the tail
    // of the palette is uploaded once and only slot zero moves
    for (let i = 1; i < CAR_PAL.length; i++) {
      CARM.pal[i * 3] = CAR_PAL[i][0]; CARM.pal[i * 3 + 1] = CAR_PAL[i][1];
      CARM.pal[i * 3 + 2] = CAR_PAL[i][2];
    }
    gl.bindVertexArray(G3.carVao);
    for (const q of meshCars) {
      if(vp!==G3.VP&&dist2(q.car.x,q.car.y,c.x,c.y)>55**2)continue;
      carModel(q.src, CARM.m, CARM.nm);
      M4.mul(CARM.mvp, vp, CARM.m);
      M4.mul(CARM.mlvp, G3.LVP, CARM.m);
      gl.uniformMatrix4fv(G3.car.u.uMVP, false, CARM.mvp);
      gl.uniformMatrix4fv(G3.car.u.uMLVP, false, CARM.mlvp);
      gl.uniformMatrix3fv(G3.car.u.uNM, false, CARM.nm);
      CARM.pal[0] = q.col[0]; CARM.pal[1] = q.col[1]; CARM.pal[2] = q.col[2];
      gl.uniform3fv(G3.car.u.uCarPal, CARM.pal);
      const car=q.car, damage=clamp(1-car.hp/100,0,1);
      gl.uniform3f(G3.car.u.wheels,car.spinAngle||0,(car.steer||0)*.42,damage);
      gl.uniform3f(G3.car.u.autoLight,+!!car.backing,CityFX.lights&&Math.abs(car.steer)>.5&&SIMT%1<.48?Math.sign(car.steer):0,damage);
      gl.uniform1f(G3.car.u.lampPower,CityFX.lights?1+CityFX.night*.55+(q.car.braking?1.3:0):.55);
      gl.uniform1f(G3.car.u.lacquer,+CityFX.materials);
      gl.uniform3f(G3.car.u.viewCar,G3.cam.ex-CARM.m[12],G3.cam.ey-CARM.m[13],G3.cam.ez-CARM.m[14]);
      gl.drawArrays(gl.TRIANGLES, 0, G3.carN);
      G3.tris += G3.carN / 3;
    }
  }

  /* ---- pass three: tyre marks, then everything that glows ---- */
  const FXATTR = [[G3.fx.a.aPos, 3], [G3.fx.a.aCol, 4], [G3.fx.a.aUV, 2]];
  const fx = [];
  // a flat quad: every uv at the centre of the falloff, so the shader leaves it alone
  const hard = (o, ax, ay, az, bx, by, bz, cx2, cy2, cz2, dx, dy, dz, r, g, b, a) => {
    o.push(ax, ay, az, r, g, b, a, 0, 0, bx, by, bz, r, g, b, a, 0, 0, cx2, cy2, cz2, r, g, b, a, 0, 0);
    o.push(ax, ay, az, r, g, b, a, 0, 0, cx2, cy2, cz2, r, g, b, a, 0, 0, dx, dy, dz, r, g, b, a, 0, 0);
  };
  for (const m of marks) {
    if (!near(m)) continue;
    const a = clamp(m.life / MARK_LIFE, 0, 1) * .5;
    const y = terrainH(m.x, m.y) + .26;
    const o = m.w * .35, dx = Math.cos(m.h) * 1.2, dz = Math.sin(m.h) * 1.2;
    const px = -Math.sin(m.h) * .22, pz = Math.cos(m.h) * .22;
    for (const s of [1, -1]) {
      const bx = m.x - Math.sin(m.h) * o * s, bz = m.y + Math.cos(m.h) * o * s;
      hard(fx, bx - dx - px, y, bz - dz - pz, bx + dx - px, y, bz + dz - pz,
               bx + dx + px, y, bz + dz + pz, bx - dx + px, y, bz - dz + pz, .04, .02, .06, a);
    }
  }
  if (fx.length) {
    gl.useProgram(G3.fx.p);
    gl.uniformMatrix4fv(G3.fx.u.uVP, false, G3.VP);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    G3.fxm = GL.stream(G3.fxm, new Float32Array(fx), FXATTR);
    gl.bindVertexArray(G3.fxm.vao);
    gl.drawArrays(gl.TRIANGLES, 0, G3.fxm.n);
  }

  // sparks, smoke, fireballs, street lights and the sun: additive, always facing you
  const add = [];
  const camR = [G3.V[0], G3.V[4], G3.V[8]], camU = [G3.V[1], G3.V[5], G3.V[9]];
  const bill = (x, y, z, r, cr, cg, cb, ca) => {
    const rx = camR[0] * r, ry = camR[1] * r, rz = camR[2] * r;
    const ux = camU[0] * r, uy = camU[1] * r, uz = camU[2] * r;
    const v = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
    for (const [a, b] of v)
      add.push(x + rx * a + ux * b, y + ry * a + uy * b, z + rz * a + uz * b, cr, cg, cb, ca, a, b);
  };

  cityAtmosphere(bill,c);
  /* THE SUN, OR THE MOON. Placed along the light direction, so it is genuinely
     where the shading says it is — walk round a building at dusk and the moon is
     on the side the shadows point away from, because both read the same vector.

     Far out but inside the far plane, and depth-tested, so a tower in front of
     it blocks it. It is deliberately NOT fogged: haze dims a hillside because
     there is air in the way, and the same air is what makes a low sun a disc you
     can look at. */
  {
    const C = G3.cam, o = th.orb, D = VIEW3 * .82;
    const ox = C.ex + LD[0] * D, oy = C.ey + LD[1] * D, oz = C.ez + LD[2] * D;
    bill(ox, oy, oz, o.r * o.halo, o.col[0], o.col[1], o.col[2], o.ha);
    bill(ox, oy, oz, o.r, o.col[0], o.col[1], o.col[2], .95);
  }

  for (const p of parts) {
    if (!near(p)) continue;
    const a = clamp(p.life * 2, 0, 1);
    const q = parseColour(p.col) || [255, 200, 120];
    const r = p.soft ? (p.r || .5) * (1 + (1 - p.life / p.life0) * 1.9) : (p.r || .28);
    /* THE HEIGHT, for the ones that have one. Smoke that does not rise is a
       stain on the pavement — this is the view a column of smoke exists for, and
       it is the difference between seeing a fire from three streets away and not
       knowing there is one. Everything else has no z and sits where it did. */
    bill(p.x, terrainH(p.x, p.y) + .6 + r + (p.z || 0), p.y, r,
         q[0] / 255, q[1] / 255, q[2] / 255, p.soft ? a * .3 : a);
  }
  for (const b of blasts) {
    const t = clamp(b.life / .55, 0, 1);
    const by = terrainH(b.x, b.y) + b.r * .6;
    /* DEEPER BY DAY, for the reason the top-down fireball is — the same additive
       blend over the same brighter ground, which saturates red and carries green
       up with it until the ball reads yellow. Measured in the 2D view, where
       crashes.mjs counts the pixels: 419 orange against 346 yellow in daylight,
       against 1251 and none at dusk, and back to 490 against none with the
       colours deepened. This is the same correction applied to the same
       arrangement; the numbers come from the view that has a counter on it. */
    const day = themeName === 'day';
    bill(b.x, by, b.y, b.r, 1, day ? .14 : .30, 0, t * .7);
    bill(b.x, by, b.y, b.r * .34, 1, day ? .56 : .76, day ? .25 : .42,
         t * t * t * (day ? .4 : .8));
  }

  /* THE MARKERS, which the chase view simply did not draw.

     The top-down game paints a marker on the ground at the objective and at
     every landmark, and none of that survived the move to 3D: the pickup existed
     on the radar and on the city map and nowhere you could see it out of the
     windscreen. Reported, exactly, as being able to see the pink and yellow
     things only on the map.

     A ground marker is the wrong answer here anyway. From a camera six metres up
     behind a car, a disc painted on the tarmac is a thin ellipse hidden behind
     the next vehicle, and it is invisible from more than a street away — which
     is most of the time, because a delivery is routinely a kilometre off. So
     these are BEACONS: a column of light standing where the marker is.

     FIFTY-FIVE METRES for the objective, which is a number and not a flourish.
     The column is depth-tested like everything else, so a building in front of
     it hides it, and that is right — a light you can see through a wall reads as
     a bug. But it has to clear the roofline it is standing behind, and these
     blocks run twenty to thirty metres, so the column has to be taller than the
     street it is in. Landmarks get a short one instead, and only within 150 m,
     because a garage is a convenience rather than a destination and a skyline of
     beacons is worse than none. */
  {
    /* A column faces the camera about its own vertical axis, not about the
       camera's up — a light shaft that tips over when you crest a hill stops
       being a shaft. So the horizontal axis is the camera's right vector
       flattened onto the ground and renormalised. */
    let hx = camR[0], hz = camR[2];
    const hl = Math.hypot(hx, hz) || 1;
    hx /= hl; hz /= hl;
    /* The UVs are what make it a flame rather than a slab. The fx shader fades
       on length(uv), so a corner at (±1, 0) is already gone at the base edge and
       (0, 1) is gone at the top: full brightness up the centre of the base,
       nothing at the sides, nothing at the tip. */
    /* AND IT FADES OUT AS YOU REACH IT, for the same reason the street lamps do:
       a billboard seen from the inside is a wash over the whole screen.

       This was reported after being BUSTED, which is the case that makes it
       unavoidable — you are booked at the station and respawn on the kerb beside
       it, which is to say standing inside that station's own beacon. Measured, a
       beacon at zero distance lifts the mean brightness of the ENTIRE frame from
       28.1 to 34, a pale haze across the road that decays to nothing by about a
       hundred metres. Nothing is blown out and no single pixel looks wrong, which
       is why it reads as fog rather than as a bug.

       The shaft is the part that has to go: it is a vertical billboard the camera
       can be inside, and it is tallest and widest exactly where it is least
       useful, because a column marking a spot you are already standing on tells
       you nothing. The corona stays — it is flat on the tarmac, seen from six
       metres up, and it is the right marker at arm's length. */
    const fadeIn = (x, z, near, span) => {
      const d = Math.hypot(x - G3.cam.ex, z - G3.cam.ez);
      return clamp((d - near) / span, 0, 1);
    };
    const shaft = (x, z, h, w, cr, cg, cb, a, lift) => {
      if (a <= 0.004) return;
      const y = terrainH(x, z) + (lift || 0);
      const v = [[-1, 0], [1, 0], [1, 1], [-1, 0], [1, 1], [-1, 1]];
      for (const [u, t] of v)
        add.push(x + hx * w * u, y + .25 + h * t, z + hz * w * u, cr, cg, cb, a, u, t);
    };
    // and a corona on the tarmac underneath it, so the spot itself is marked
    const corona = (x, z, r, cr, cg, cb, a) => {
      const v = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
      for (const [u, t] of v)
        add.push(x + u * r, terrainH(x + u * r, z + t * r) + .30, z + t * r, cr, cg, cb, a, u, t);
    };
    const goal = missionGoal();
    const tgt = goal && goal.at;
    if (tgt) {
      const q = parseColour(goal.col) || [255, 79, 216];
      const cr = q[0] / 255, cg = q[1] / 255, cb = q[2] / 255;
      /* Gone under sixteen metres and at full strength by forty-two. The pickup
         itself triggers at seven, so the column is there for the whole approach
         and only stands down once you are close enough that the corona under
         your wheels is the clearer marker. */
      const k = fadeIn(tgt.x, tgt.y, 16, 26);
      shaft(tgt.x, tgt.y, 55, 3.4, cr, cg, cb, .42 * k);
      shaft(tgt.x, tgt.y, 26, 1.6, cr, cg, cb, .34 * k);      // a brighter core
      corona(tgt.x, tgt.y, 6.5, cr, cg, cb, .40);
    }
    for (const p of W.pois) {
      if (dist2(p.x, p.y, cam.x, cam.y) > 150 * 150) continue;
      const q = parseColour(POI_COL[p.kind]) || [255, 255, 255];
      /* A shorter column, so a shorter fade — but the same rule, and this is the
         one you end up standing in after a bust or a trip to the hospital.

         STOOD ON THE ROOF WHEN THE LANDMARK IS A BUILDING. p.lift is the height
         of whatever footprint the POI sits inside, worked out in world.js. A
         hospital mapped the way form has its POI at the middle of its own floor,
         and thirteen metres of column inside a twenty-metre block never reaches
         daylight — so the marker for the one thing you are trying to find is the
         one thing you cannot see. On the roof it reads as a sign on the
         building, which is what it is for. */
      shaft(p.x, p.y, 13, 1.5, q[0] / 255, q[1] / 255, q[2] / 255,
            .30 * fadeIn(p.x, p.y, 10, 18), p.lift);
      corona(p.x, p.y, 3.2, q[0] / 255, q[1] / 255, q[2] / 255, .26);
    }
  }

  /* THE STREET LIGHTS, which are most of what this game looks like after dark.
     The 2D view blits a pre-tinted glow sprite for each; here they are additive
     billboards standing six metres up, which is where a lamp is. Same list, same
     colours, same one-in-six chance of being neon rather than sodium — the
     difference is that in 3D you drive under them. */
  if (W.lights && PAL.lights) {
    const C = G3.cam;
    let n = 0;
    for (const L of W.lights) {
      if (n > 260) break;
      if (dist2(L.x, L.y, cam.x, cam.y) > 240 * 240) continue;
      n++;
      const q = parseColour(L.c) || [255, 210, 160];
      const ly = terrainH(L.x, L.y) + 6;
      /* Fade a lamp out as you reach it. The eye is about six metres up and so is
         the lamp, so a glow you drive INTO is one whose billboard the camera ends
         up inside — and a billboard seen from the inside is a coloured wash over
         the entire screen. It is gone by the time that could happen, which is
         also what a light you have driven under does. */
      const d = Math.hypot(L.x - C.ex, ly - C.ey, L.y - C.ez);
      const a = clamp((d - 11) / 14, 0, 1) * .34;
      if (a <= 0) continue;
      bill(L.x, ly, L.y, 7.5, q[0] / 255, q[1] / 255, q[2] / 255, a);
    }
  }

  if (add.length) {
    gl.useProgram(G3.fx.p);
    gl.uniformMatrix4fv(G3.fx.u.uVP, false, G3.VP);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.depthMask(false);
    G3.fxm = GL.stream(G3.fxm, new Float32Array(add), FXATTR);
    gl.bindVertexArray(G3.fxm.vao);
    gl.drawArrays(gl.TRIANGLES, 0, G3.fxm.n);
  }
  gl.depthMask(true);
  gl.disable(gl.BLEND);
  gl.bindVertexArray(null);

  citySpray(gl,th);
  cityFinish(gl,LD);
  if(CityFX.camera==='cockpit')cabinRearView(gl,c,th,useLit,drawNearCars);
  trimCells();

  /* ---- the 2D canvas on top, for everything that is not the world ---- */
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.clearRect(0, 0, VW, VH);
  if(CityFX.camera!=='chase')cityCabin(c);
  drawArrow();
  drawHUD();
  drawMini();
}

/* Cells you have driven away from. Kept generously — turning round on a street
   you just drove down must not rebuild it — and dropped furthest-first once
   there are more than the cap. */
function trimCells() {
  if (G3.cells.size <= CELL_CAP) return;
  const all = [...G3.cells.entries()]
    .map(([k, c]) => ({ k, c, d: dist2((c.x0 + c.x1) / 2, (c.z0 + c.z1) / 2, cam.x, cam.y) }))
    .sort((a, b) => b.d - a.d);
  for (let i = 0; i < all.length - CELL_CAP; i++) {
    freeCell(all[i].c);
    G3.cells.delete(all[i].k);
  }
}

/* ------------------------------ the switch ------------------------------ */
/* One name, two renderers. Everything outside this file — main.js's loop, the
   test hooks, drawArrow, drawBuilding — calls render() and toScreen() and never
   learns which one it got. */
/* THREE VIEWS, ONE SWITCH. SOFT is the chase view drawn on the 2D canvas, for
   the browsers that have no WebGL at all — it is a different rasteriser, not a
   different game, so everything above this line treats it as the chase view. */
function render() { MODE3D ? (SOFT3D ? render3DSoft() : render3D()) : render2D(); }
function toScreen(wx, wy) { return MODE3D ? toScreen3D(wx, wy) : toScreen2D(wx, wy); }

function resize3D() {
  const el = $('gl');
  if (!el || !GL.gl) return;
  // same rule as the 2D canvases: assigning either dimension clears the buffer,
  // so a resize that changes nothing must write nothing
  const w = Math.max(1,Math.floor(VW*DPR*CityFX.scale)), h = Math.max(1,Math.floor(VH*DPR*CityFX.scale));
  if (el.width !== w) el.width = w;
  if (el.height !== h) el.height = h;
}

/* Returns whether it worked, because a browser without WebGL2 has to be told
   rather than left looking at a black rectangle. */
function setMode3D(on) {
  if (on && !MODE3D) {
    SOFT3D = false;
    GL.attempts++;
    /* AND SAY SO IN THE LOG. This used to put a toast on the screen and leave no
       trace anywhere else, so a report of "3D is not available again" arrived
       with a log that recorded mirror timings, the car's position and nothing at
       all about the one thing that had gone wrong. initGL3 compiles every shader
       in the game, so it is caught as well: a link error on one phone's driver
       is a plausible cause and would otherwise escape as a bare stack trace. */
    let ok = false, err = '';
    try { ok = !!GL.init($('gl')) && initGL3(); }
    catch (e) { err = String(e && e.message || e); }
    if (!ok) {
      const why = GL.fail || err || 'initGL3 returned false';
      if (typeof LOG !== 'undefined' && LOG.note) LOG.note('gl', '3D refused: ' + why);
      /* NO WEBGL IS NOT NO CHASE VIEW. It used to be: the button said "3D NEEDS
         WEBGL2" and put you back in the top-down game, which on a browser with
         WebGL switched off means never seeing the thing at all — and that is a
         browser, not a broken phone. Everything the GL renderer uses except the
         GL is ordinary JavaScript, so the same street is drawn on the 2D canvas
         instead. It gives up the shading, the shadows and the window grid; it
         keeps being behind the car in a street with depth.

         The toast still names the fault, because one of the two is something the
         player can go and change: a missing constructor means WebGL is switched
         off in this browser, which on iOS is what Lockdown Mode does. */
      SOFT3D = true;
      const none = typeof WebGL2RenderingContext === 'undefined' &&
                   typeof WebGLRenderingContext === 'undefined';
      toast(txt(none ? 'toast.noWebgl' : 'toast.slowWay'), 3000);
    }
  }
  MODE3D = !!on;
  /* The terrain and the 2D game are mutually exclusive on purpose. With TERRAIN
     off, terrainH() is a constant zero and every vertical term in the physics is
     multiplied by nothing — the top-down game is exactly the game it was, and
     the tests written against it stay honest. */
  TERRAIN = MODE3D;
  terrainSeed();
  $('gl').classList.toggle('on', MODE3D && !SOFT3D);
  $('modeN').textContent = MODE3D ? '2D' : '3D';
  $('modeBtn').title = txt(MODE3D ? 'btn.to2d' : 'btn.to3d');
  document.body.classList.toggle('mode-3d', MODE3D);
  /* The car has no height until the ground under it has one, and the first
     ground step reads an undefined z as "place me". Clearing it on the way in
     AND on the way out means switching views mid-corner never launches anything. */
  const all = [P.car].concat(traffic, cops);
  for (const q of all) if (q) { q.z = undefined; q.air = false; q.flip = 0; q.pitch = q.roll = 0; }
  G3.cam.h = P.car ? P.car.h : 0;
  last3 = performance.now();
  dropAllCells();
  resize();
  try { localStorage.setItem('vm3d', MODE3D ? '1' : '0'); } catch (e) {}
  return true;
}

/* Whatever view you were last in, put back at the moment the city appears.
   Silently: a player who chose 3D on a machine that has since lost WebGL2 gets
   the top-down game and no scolding, because there is nothing they can do about
   it and the game works either way. */
/* THE CHASE VIEW IS THE DEFAULT NOW, on every system and browser that can draw
   it at all — which, since the software renderer exists, is all of them.

   It used to default to the top-down view and wait to be asked. That made the
   3D button a thing you had to find, and the view the game is really about the
   one most people never saw. The stored preference still wins in BOTH
   directions: `'0'` is a player who pressed 2D and meant it, and only a missing
   key is a player who has never expressed one.

   AND "CAN DRAW IT" INCLUDES WITHOUT A GPU. If WebGL2 will not start, SOFT3D
   draws the same street on the 2D canvas — slower and plainer, but it is the
   chase view, and setMode3D falls back to it by itself. So there is no hardware
   test here: the only thing that sends somebody to the top-down game is asking
   for it. */
function restoreView3D() {
  let saved = null;
  try { saved = localStorage.getItem('vm3d'); } catch (e) {}
  /* ?view=2d / ?view=3d PINS IT, above the stored preference and above the
     default. Two uses, and the second is why it is in the product rather than in
     a test helper: it is how you ask somebody to try the other renderer without
     talking them through a button, and it is how the test suite measures the
     PHYSICS without paying for the chase view.

     That second one is not a convenience. Headless Chromium rasterises 3D
     through SwiftShader at about eight frames a second, and the loop caps the
     physics at five steps a frame — so below twelve fps the simulated clock runs
     slower than the wall clock, and a test that holds the accelerator for five
     real seconds gets three simulated ones. Making 3D the default turned that
     from a thing a few tests opted into to a thing every test paid: the same
     five second hold reached 250 km/h before and 119 after, with nothing about
     the driving changed. */
  const q = (typeof location !== 'undefined' && /[?&]view=(2d|3d)/.exec(location.search || ''));
  if (q) { if ((q[1] === '3d') !== MODE3D) setMode3D(q[1] === '3d'); return; }
  if (saved === '0') return;                  // asked for the top-down game, and meant it
  if (MODE3D) return;
  /* HARDWARE FIRST, and if it starts, everybody gets the chase view. */
  if (GL.init($('gl')) && initGL3()) { setMode3D(true); return; }
  /* AND IF IT DOES NOT, only somebody who ASKED for 3D gets the software
     renderer. That is the "if possible" in the request, and it is not a
     technicality: SOFT3D draws the same street on the 2D canvas at a few frames
     a second. For a player who chose it over a blank 3D button that is a fair
     trade; for a phone that has just opened the game — an iPhone in Lockdown
     Mode, say, where WebGL is switched off for every site — it is a first
     impression of a game that runs badly. They get the top-down game, which is
     fast and complete, and the 3D button is still there to be pressed. */
  if (saved === '1') setMode3D(true);
}
