# City rendering branch

Open index.html, press Drive and use the gear icon → Graphics & driving.
For the wet evening look, choose High, rain and the chase camera, then press N during daylight.
Press V for the existing top-down view. The map, keyboard and touch controls still use the original application.
All new artwork and audio are generated locally. The Belgrade data and original attribution remain in the project.

## Defaults

Desktop starts at High. Coarse pointers start at Medium with automatic resolution.
Low skips the shadow pass, reflection pass, material detail and most post-processing. Medium brings back a small planar reflection and sun shadows. High adds bloom, ripples and blur. Ultra increases reflection resolution and prop range.
Graphics settings use local storage under cityFX2. Simulation handling, pedestrian crossings and continuous lighting are opt-in. Daylight and dry roads remain the opening conditions.

## Integration

- js/cityfx.js builds deterministic decoration groups for streamed 512 metre cells, packs visible boxes into one fixed-capacity GPU instance stream, manages render targets and generates the material maps.
- js/render3d.js uses the original WebGL2 world and sun passes. A camera-local water plane reflects masonry, emissive details and proxy lights. The ground program blends reflections with filtered surface noise and a sky approximation. A floating point scene buffer is requested only where rendering and blending are supported. The final image goes through one fullscreen pass before the HUD.
- js/entities.js and js/body3d.js handle wet traction, optional acceleration and steering changes, suspension and wheel state. js/game.js handles signal stops and deferred map loads. Traffic signals are inferred from shared way nodes. They are simulated, not a real traffic feed.
- js/render.js caches projected road paths with weak keys. js/soft3d.js rejects off-camera buildings. These modes retain the simpler renderer. Use WebGL2 for the full visual package.

## Validation

Install the repository's Playwright dependency with npm install --prefix tests. Set CHROMIUM to a compatible executable when needed. Run from the repository root.

```sh
node tools/stamp.mjs --check
node tests/visual/check.mjs
node tests/visual/recovery.mjs
node tests/visual/bench.mjs scene
node tests/run.mjs audio bootguard camview drift gameplay jobs nogl offline real retry stamp
```

The capture test saves two PNGs under review/ and prints the final draw count, JavaScript heap, frame interval and errors. It disables external requests, fixes the car pose and removes moving traffic for comparison. Full hardware and long-session testing is still needed. Use the same viewport, weather and quality setting to compare optimizations. Keep CPU-heavy browser runs sequential.

## Limits

The new shading combines a microfacet road highlight and painted-car highlights with the existing palette lighting. It does not convert every material to a physically calibrated pipeline. Reflections use a local flat plane and exclude full moving vehicles, trees and some signs. The cockpit is a drawn overlay. Spray, beams and rain are particles or screen effects. Contact shadows approximate occlusion under the player. Procedural street props are decorative and are not surveyed locations or collision obstacles. Signals and pedestrian phases are simplified. Hardware frame-rate targets and bounded memory over extended sessions remain unverified.
