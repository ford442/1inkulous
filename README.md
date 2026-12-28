# 1inkulous
An original god game on a spherical world: lead a small tribe and its shaman,
reshape the ground, and win the planet. Its names, art, sound and worlds are its
own, and new ones must be too (see [public/CREDITS.md](public/CREDITS.md#adding-an-asset)).

Rendering, input and UI are TypeScript on WebGPU. The simulation is C++ compiled
to WebAssembly and runs on its own Worker, so the heavy work — pathfinding, AI,
sphere maths — stays out of the JS main thread.

The world is built on the main thread with every command recorded; the worker
replays that log onto its own core, proves it got the same world by digest, and
from then on owns the fixed-step clock (`src/sim/host.ts`). The main thread sends
commands and reads each finished step from a snapshot (`src/sim/workerClient.ts`):
a SharedArrayBuffer triple buffer when the page is cross-origin isolated, posted
copies when not. `?core=main` keeps the core in-process, which is also how the
Node tests drive it. Serve with `Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp` for the shared path; `vite` and
`vite preview` already do. A match picked up again, from a save or by a player
rejoining, goes to the worker as its state instead of being replayed (see
[Saves and snapshots](#saves-and-snapshots)).

```
src/engine/   WebGPU device and features, materials, renderer, particles, GPU timer, picking, math
src/engine/shaders/   the WGSL; shaders/lib/ holds what they #include
src/assets/   the manifest, the asset manager, the glTF reader, and a loaded model made into a follower
src/audio/    the Web Audio engine, its mixer and settings, the synthesised sounds, listener geometry
src/game/     planet mesh view, terrain hand-off, orbit camera, brush, followers, huts, trees, game events
src/world/    worlds as data: the scenario schema, the builder, match rules, AI personalities, the campaign
src/editor/   the in-browser world editor (loaded only with ?editor)
src/input/    keyboard and pointer capture
src/sim/      typed bridge across the WebAssembly boundary
src/wasm/     build output (generated) + the typings: core.d.ts, core-abi.d.ts from core_abi.h, core-limits.ts from the C++ ceilings
public/worlds/  the shipped worlds, one scenario file each, and index.json, the campaign
cpp/          simulation core: fixed-step clock, terrain and world generation, navigation graph, followers, huts, trees, wood, tribe AI
```

## Prerequisites

- **Node** 20.19 or newer (22.13 or newer on the 22 line)
  to run and build the game; `npm test` and the other TypeScript scripts need 22
  or newer, as Node 20 cannot strip types
- **CMake** 3.21 or newer
- **Emscripten SDK**, with `emcc` and `emcmake` on `PATH`. The release the repo is
  built and tested with is pinned in `.emsdk-version` (CI installs that one too)

The simulation core is not optional: the app fails to start without it, and every
build script that needs `emcc` stops with install instructions rather than
skipping the core silently.

Install the SDK once:

```sh
git clone https://github.com/emscripten-core/emsdk.git
cd emsdk && ./emsdk install "$(cat /path/to/1inkulous/.emsdk-version)" && ./emsdk activate "$(cat /path/to/1inkulous/.emsdk-version)"
```

Then activate it in each shell — add it to your shell profile so `npm` scripts
inherit it:

```sh
source /path/to/emsdk/emsdk_env.sh
emcc -v   # confirm
```

## Build and run

Built and tested with Emscripten **7.0.1**, the release named in `.emsdk-version`.
CI installs that exact release and caches it; `scripts/build-wasm.sh` warns when
`emcc` is a different one.

| Command | What it does |
| --- | --- |
| `npm run dev` | Builds the WASM core, then starts the Vite dev server |
| `npm run dev:web` | Dev server only — fast path when `src/wasm/` is already current |
| `npm run dev:debug` | Builds the debug core, then serves it (see [Debug build](#debug-build)) |
| `npm run build` | WASM core, then `tsc`, then the production bundle |
| `npm run build:web` | Skips the WASM step; fails if `src/wasm/core.js` is absent |
| `npm run build:wasm` | Compiles `cpp/` into `src/wasm/core.js` + `core.wasm` (release) |
| `npm run build:wasm:debug` | Opt-in `-O0 -g -sASSERTIONS=2` core, in its own directory |
| `npm test` | Every `test:*` script below, one after another, with a summary. This is what CI runs |
| `npm run test:lint` | ESLint (typescript-eslint, flat config) over `src/`, `scripts/` and `server/` |
| `npm run gen:abi` | Regenerates `src/wasm/core-abi.d.ts` from `core_abi.h` |
| `npm run gen:catalog` | Regenerates `cpp/include/1inkulous/catalog.gen.hpp` and `src/sim/catalog.gen.ts` from `content/catalog.json` |
| `npm run test:types` | `tsc` over `src/` and every `scripts/**/*.ts` with the project's strict options (`tsconfig.scripts.json`): a test script that reads `array[i]` unchecked, or drifts from a type it uses, is a compile error. Tests read indexed data through `nth`/`triple` in `scripts/lib/nth.ts`, which throw instead of yielding `undefined`; they share `check`/`finish` from `scripts/lib/check.ts` |
| `npm run test:abi` | `core-abi.d.ts` is what `core_abi.h` produces now, and `core_abi.cpp` exports exactly what the header declares; needs no build |
| `npm run test:core` | Headless checks of the core in Node (no browser needed) |
| `npm run test:select` | Rubber-band selection and the pointer gestures behind it |
| `npm run test:huts` | Hut picking and build mode against a fake core; then placing, entering, breeding and routing round a hut on the real core and planet |
| `npm run test:boats` | Boat picking, the HUD line, the boat yard's site message, the splash and horn, and the boat mesh (faces outward, a sail); then the clicks on the real core: board, select the boat, sail to a coast, the party ashore, and the selection let go when the boat is gone |
| `npm run test:shaman` | Shaman, mana and the four spells — cast, cancelled, short of mana, cooling down, and one enemy shaman — first on the core alone (no planet module), then aimed and cast through the game module |
| `npm run test:terrain` | The core owns the ground: the brush moves core, graph, feet and mesh together, and a pick agrees with a path |
| `npm run test:economy` | Chopping, what huts cost, eject, training a warrior and a kill: on the core alone, then through the game modules |
| `npm run test:ai` | The enemy tribe grows, chops, builds, trains and attacks; bridges when it can pay; swamps a crowd; and stops taking orders while its shaman is down. Scenario outcomes and the opening game are checked too, and a full match of two warlords on Temple Reach that trains every role, mans and fires a tower, converts and shoots; on The Wide Water, an ocean wider than any bridge, a tribe that ferries beats one that does not (either side), two that ferry find a winner, and two that do not find none |
| `npm run test:memory` | The core's heap holds the opening world and a full tribe without growing, and the module declares a ceiling |
| `npm run test:worker` | The core moved to a worker over a MessageChannel, both transports: the log replays to the same world and state hash, commands and queries answer, and the host's replay plays back to the same hash; Temple Reach on the AI in lockstep with an in-process core, every step's events (conversions and bolts included) and every tower's garrison the same; and The Wide Water the same way until a boat lands, its tribe, state, passengers and health in the snapshot every step |
| `npm run test:visibility` | Fog of war as the page applies it: enemies out of sight never reach the instance buffers the real entity pass writes, appear when a lookout sees them and vanish when it falls; what is heard, the shader's fade, and a worker's snapshot carrying the player's view and nobody else's (see [Fog of war](#fog-of-war)) |
| `npm run test:scenarios` | Worlds as data: every shipped world and the catalogue parse; a broken world is refused saying where (a typo, two shamans, a height field the wrong length, …); canonical text reads back as itself; a seed and parameters generate the same ground to the bit, with the land asked for; every shipped world builds as its file says, and its baked copy is the same world to the state hash; the editor's edits survive export → import → export byte for byte and build the world it showed; every shipped world, all tribes on the AI, finishes; the campaign remembers wins, whatever storage does |
| `npm run test:replay` | Determinism: the opening world, both tribes on the AI, 10,000 steps on ragged frame times, replayed twice to the same state hash and every checkpoint; another seed, a nudged order and a late one are each caught; the checked-in recording still plays to its hash; no `Math.random` in `src/sim` or `src/game`. `-- file.replay.json` plays a saved replay instead; `-- --record` re-records the checked-in one |
| `npm run test:lockstep` | Lockstep without a network: the command codec round-trips every op losslessly in tens of bytes, refuses malformed input, and reads the binary and JSON replays alike; single player with an input delay; then two cores on one thread over `MessageChannel`s with 20–150 ms latency, 30% jitter and reordering, each giving random legal (and some illegal) orders for 10,000 steps, on 20 seeds — equal state hashes at every checkpoint, illegal orders refused alike, the input delay following the latency; one float nudged in one core is caught at the next checkpoint, naming the step; a third peer dropped is handed to the AI on a step both others agree. `--seeds N`, `--seed X` |
| `npm run test:rejoin` | Leaving a lockstep match and coming back, over the same simulated network: either of two peers goes, the AI plays its tribe, it is sent the match on a fresh core and plays on, every checkpoint equal and its replay whole; then three peers leaving and returning at random, two at once or while another is on its way back, on 12 seeds. `--seeds N`, `--seed N` |
| `npm run test:save` | Saves: every shipped world played for a random while, saved, taken through a file's bytes and put back on a fresh core — the same hash there and 700 steps on, and a whole replay; a loaded match handed to the worker without being replayed, both transports; 800 damaged saves and 400 damaged snapshots refused with the core untouched; when autosaves are made and dropped. `--seed N` plays other matches |
| `npm run test:page` | The game's own page in headless Chromium: a match saved from the menu, the page closed, and the match continued, loaded and deleted, on the worker and with `?core=main`; two players through the lobby, one of whom reloads and is back in the match. Needs the core built and Playwright's Chromium |
| `npm run test:lobby` | The signalling relay (rooms by code, four at most, locked once a match starts but to who shows its pass; SDP and ICE copied field by field and anything else refused) and the lobby's agreement: the world's canonical-text hash, the core version and the command table compared, and the refusal naming which differs; who plays which tribe; the HUD's match line and the desync panel's text; where the relay and ICE servers come from |
| `npm run test:netplay` | Two Chromium contexts play five minutes of a match (6000 steps, at 10× speed) through the relay and WebRTC data channels, each giving its own orders: every checkpoint the same on both, an order for the other's tribe refused and logged on both, the guest reloading its page and coming back to a match that still agrees at every checkpoint, and the AI taking the guest's tribe when its tab closes. Needs the core built and Playwright's Chromium. `--steps`, `--speed`, `--world` |
| `npm run test:interpolation` | Followers drawn between steps: at 144 Hz on a 30 Hz core a walker moves the same distance every frame (and would stutter without it), the previous pose is the one the step began from, someone set down is not slid, and the shader and renderer source say the same |
| `npm run test:gpu` | Drawing-buffer sizing, limit and feature planning, GPU error reporting and loss messages, GPU timings, WGSL `#include`/`#ifdef`, the frame and particle layouts shader and CPU share, the particle ring, what every spell and drawn event throws up, the hut smoke's rate, reversed Z, the shadow box, the sun, spell landings, what the GPU culls (nothing in sight is, with counts of drawn and culled at three resolutions and distances; the terrain's patches, their bounds and levels; indirect draws with and without `indirect-first-instance`), and what the renderer's source must keep true |
| `npm run test:shaders` | Compile every composed shader in headless WebGPU, including the f16 variant when available; requires Playwright's Chromium (`npx playwright install chromium`) |
| `npm run test:assets` | The asset path with no browser: the glTF reader on plain, quantised and meshopt-compressed files (one of them the real optimiser's output), node transforms, every refusal; a model made into a follower, and the procedural pawn written out and read back as itself; the manager's progress, caching, optional versus required, cancelling and index; the loading bar's numbers |
| `npm run test:audio` | Sound with no speaker: settings and `localStorage` (hostile storage included), the listener's geometry, the events the world raises (chops, huts, casts, deaths) and which sound each makes, and the engine driven against a stand-in `AudioContext` that refuses what the real one refuses — mute and volume restored on load, voices capped, samples over synthesis |
| `npm run test:textures` | The terrain textures without a GPU: the real Basis transcoder run in Node over the shipped KTX2 files for BC7, ASTC, ETC2 and RGBA8 (sizes, mips, the exact bytes the upload needs, mean colour against the generator), the format chosen for every combination of features (and `?features=none`), layer mismatches refused, the manifest, credits and asset index, the transcoder only ever imported lazily and counted as `lazy` by the bundle report, and the encoder's command line |
| `npm run test:animation` | The follower's animation without a GPU: the rig and its six clips through the glTF reader, skinning (bind pose reproduces the mesh, a looped clip ends where it begins), the baked texture against the skeleton to half precision, the shipped `public/models` against the repository's own rig, the file's validation, chop/fight marking and death ghosts, and that nothing in `src/sim` or `src/game` knows about any of it |
| `npm run test:events` | The sound events against the real game, with the core in-process and behind a worker: a follower killed, a tree planted and chopped down (six blows, one felling), a hut raised, a Blast cast, a preacher converting an enemy brave, a firewarrior's bolt — each reported once, where it happened, and the opening seconds quiet. The worker run is what proves the events survive the snapshot proxy |
| `npm run test:deploy` | What `deploy.py` would upload, with no network: the page and every other file without a content hash in its name each time, a hashed asset only when the server does not have it whole. Needs Python 3 |
| `npm run test:bundle` | The bundle-size report: files sorted into categories, sizes measured, budgets enforced with an exit code, and that CI runs it |
| `npm run check:webgpu` | The real game drawn in headless Chromium on a software GPU: every shader compiles, no validation errors, GPU normals match the CPU's, particles and timings work, what is culled is what cannot be seen, with and without optional features; a loaded glTF replaces the followers on screen; every synthesised sound renders offline; the audio engine, HUD and `localStorage` work in the browser's own. Needs the core built and Playwright; not part of `npm test` (see [Headless WebGPU check](#headless-webgpu-check)) |
| `npm run check:engines` | The opening replay on every engine: Node, then Chromium (V8), Firefox (SpiderMonkey) and WebKit (JavaScriptCore) through Playwright, each held to Node's state hash at every checkpoint and to the recorded final hash. Needs `npx playwright install --with-deps chromium firefox webkit`; CI runs it in a job of its own, not in `npm test` (see [Multiplayer](#multiplayer)) |
| `npm run signal` | The signalling relay for multiplayer, `server/signal.mjs`, on port 8787 (`--port`, or `PORT`) |
| `npm run report:bundle` | What `dist/` weighs, by category and file, raw/gzip/brotli, against `bundle-budget.json` — after `npm run build`. CI runs it and puts the table in the job summary |
| `npm run assets:rig` | Writes the repository's rigged, animated follower (`scripts/follower-rig.ts`) out as a `.glb` |
| `npm run assets:vat` | Bakes a rigged model's clips into `public/models/follower.vat.json` and `.bin`, the vertex-animation texture the follower shader plays |
| `npm run assets:follower` | Writes the procedural follower out as `assets/models/follower.glb`, a working example of the model conventions |
| `npm run assets:optimize` | `assets/models/*.glb` → `public/models/`, welded, quantised and meshopt-compressed by glTF Transform |
| `npm run assets:textures` | Draws the terrain's four tiles (`scripts/terrain-art.mjs`) and encodes them to `public/textures/*.ktx2` through glTF Transform's `etc1s` (or `-- --mode uastc`) command, which calls KTX-Software's `toktx` — a native program that must be on `PATH` (see [Textures](#textures)) |
| `npm run clean:wasm` | Removes the CMake build directories and generated artifacts |

`npm test` finds the `test:*` scripts in `package.json` itself, so a new one is
run — locally and in CI — without being listed anywhere else. `npm test -- core
huts` runs just those.

`src/wasm/core.js` and `core.wasm` are generated and git-ignored. The C ABI is
declared once, in `cpp/include/1inkulous/core_abi.h`; the `_core_*` typings
(`src/wasm/core-abi.d.ts`, doc comments and all) are generated from it by
`npm run gen:abi` and checked in, and `core.d.ts` adds only the Emscripten
runtime half (`HEAPF32` and friends). The same command emits `core-limits.ts`
from the constexpr ceilings (`kMaxFollowers`, `kMaxHuts`, `kMaxTrees`,
`kMaxTribes`, `kMaxStepEvents`, `kMaxBoats`) and the step event's width (`kStepEventFloats`) so the snapshot, the renderer and the scenario
schema size their buffers from the headers. Edit the header, run `gen:abi`,
commit both: `npm run test:abi` fails when either generated file is stale, when
a declaration `core_abi.cpp` does not export (or an export it does not declare),
and when one of those ceilings is copied by hand again.

### The catalog: spells, roles and hut kinds

The rows that both the core and the TypeScript need live once, in
`content/catalog.json`: each spell (id, hotkey, display name, cost, range,
radius, cast and cooldown seconds), each role (speed, damage, reach, aggro,
shot, conversion) and each hut kind (capacity, wood, what it trains, train
seconds, garrison, footprint), plus the AI personality names the scenario schema
accepts. `npm run gen:catalog` turns it into `cpp/include/1inkulous/catalog.gen.hpp`
(the `enum class` values, counts and `constexpr` tables) and
`src/sim/catalog.gen.ts` (the const objects and types, counts, names and hotkeys,
which `spell.ts`, `role.ts`, `hutSite.ts`, the HUD's spell slots and the scenario
schema read). `npm run test:abi` fails when either is stale or when anything
declares the enums or tables again. Row order is the enum value, which crosses
the ABI and enters the state hash: only append.

Behaviour stays code. A spell's effect is a `case` in `Shamans::judge` and
`Shamans::apply`; both switch over an `enum class` with no `default:`, and the
core builds with `-Wall -Werror`, so a catalog row with no `case` does not
compile. `burstsForLanding` (`src/engine/particles.ts`) has the same guard
against the generated TypeScript. A new spell is therefore the catalog row, its
`case`s, its look and its test; the HUD slot, hotkey, scenario key and the ABI's
count follow. It also moves the replay, since a spell adds cooldown and unlock
state to the hash: re-record `scripts/replays/opening.replay.json.gz` for it.

The Emscripten glue targets `web,worker,node` — the Node environment is what lets
`npm run test:core` run in CI. That is why a production build prints one
informational notice about `node:module` being externalised for the browser; the
branch that would use it never executes there.

### The release core

`npm run build:wasm` links `-O3 -flto`, with `-fno-rtti -fno-exceptions` (nothing
in `cpp/` uses either, so a stray `throw` is a build error). Linear memory is
sized rather than left to grow: 32 MB to start, 128 MB at most. The build prints
what the binary declares, read back out of the `.wasm`:

```
wasm core (Release) written to src/wasm/  (206K core.wasm, memory 32MB initial, 128MB maximum)
```

A full tribe (`kMaxFollowers`) all sent across the default planet, huts and all,
peaks around 3 MB; `npm run test:memory` watches that it never grows the heap.
Growth stays enabled so a bigger planet still loads, but the ceiling means a
leak — or a planet raised past what the numbers were sized for — aborts at a
stack trace instead of swelling the tab. The footprint scales with the planet's
node count (resolution 48 is about 8 MB, 96 about 29 MB, 160 about 80 MB), so
raise `CORE_INITIAL_MEMORY` and `CORE_MAXIMUM_MEMORY` in `cpp/CMakeLists.txt` on
purpose when the planet grows. Pthreads are off, so no COOP/COEP headers are
needed. `-msimd128` was tried and left off: it did not move route or step times
on the 3600-node graph outside noise.

### Debug build

`npm run build:wasm:debug` compiles `-O0 -g -sASSERTIONS=2` into
`cpp/build-wasm-debug/out/`: its own build directory and its own output, so it
can neither overwrite the release core in `src/wasm/` nor be picked up by
`npm run dev`. Point the tools at it with `CORE_WASM_DIR`:

```sh
npm run dev:debug                                  # build it, then serve it
CORE_WASM_DIR=cpp/build-wasm-debug/out npm test    # or run the tests against it
```

The time budgets in `test:core` (a mass order inside a frame, and so on) are
claims about the release build; against a core loaded this way they are printed
but not enforced.

### Native tests and tooling

The core also builds as a plain static library, with a doctest suite in
`cpp/tests/` that drives it directly — the clock, the nav graph, terrain and
generated worlds, followers, huts, trees and wood, combat, shamans and spells
and their unlocks, the AI and its personalities, the C ABI, snapshots (every
shipped world saved and loaded, and thousands of damaged ones refused),
and that a run is deterministic (what the worker's replay relies on). No
Emscripten is needed. Every way of building `cpp/` is a preset in
`cpp/CMakePresets.json`, and `scripts/build-wasm.sh` and CI use those names:

| Preset | What it is |
| --- | --- |
| `wasm-release`, `wasm-debug` | What `npm run build:wasm` and `build:wasm:debug` run, through `emcmake` |
| `native-debug` | The library and `core_tests`, `-O0 -g` |
| `native-asan` | The same under AddressSanitizer and UBSan (`-fsanitize=address,undefined`); a report aborts, so `ctest` fails on it |
| `native-tidy` | Builds the core under clang-tidy (`.clang-tidy`), every finding an error |

```sh
cd cpp
cmake --preset native-debug && cmake --build --preset native-debug && ctest --preset native-debug
cmake --preset native-asan  && cmake --build --preset native-asan  && ctest --preset native-asan
build/native-debug/tests/core_tests -tc='*follower*'   # one group; -ltc lists them
```

The core is held to `-Wall -Wextra -Wconversion -Werror` in every build (turn the
`-Werror` off with `-DCORE_WERROR=OFF` while experimenting), and `.clang-format`
is the style it is written in: `clang-format -i cpp/src/* cpp/include/1inkulous/*
cpp/tests/*`. CI runs the debug and ASan builds next to the wasm one, and checks
format and clang-tidy in a separate job.

Source layout: `followers.cpp` is the follower set itself (spawn, selection, the
shaman, instances); `follower_orders.cpp` routes an order into formation slots;
`follower_steering.cpp` is the per-step walking; `follower_jobs.cpp` the hut and
tree a follower is sent to; `follower_combat.cpp` health and the fight. Likewise
`nav.cpp` builds and queries the graph and `nav_search.cpp` searches it. The
`*_internal.hpp` headers beside them are private to those files.

## Versions

Releases are numbered by [Semantic Versioning](https://semver.org). The number
lives in `package.json`, a release is the git tag `vX.Y.Z` on `main`, and
[CHANGELOG.md](CHANGELOG.md) says what changed. A change a player or developer
would notice adds a line under *Unreleased* in the same pull request. To
release, rename that section to the version and date, run
`npm version X.Y.Z --no-git-tag-version`, merge, and tag the merge commit.

## Rendering

A frame is six passes:

1. **cull** — compute: which followers, trees, huts, boats and patches of the
   planet the camera and the sun can see, and in how much detail.
2. **terrain** — compute: the triangles of the patches that were chosen.
3. **compute** — only when there is work: normals for the terrain a sculpt or
   spell just moved, and the spell particles.
4. **shadow** — the planet, followers, trees and huts into a 2048² depth map
   from the sun: one orthographic cascade around the whole planet, where a
   follower is about 20 texels tall.
5. **scene** — into 4x multisampled `rgba16float` colour over a reversed-Z
   `depth32float` buffer: the planet; followers, trees and huts; then, blended
   (premultiplied alpha), the sea, the air, the build ghost and the particles.
6. **post** — the resolved scene through the exposure curve
   (`1 - exp(-1.35 * color)`) onto the canvas. This is the only tone mapping:
   everything before it is linear, so the air and the particles add light
   rather than painting over a finished picture.

What is on the planet:

- **Sun and shadows.** The sun follows the camera as a three-quarter key light
  by default, so whichever side the player orbits to is lit. `N` stops it
  there and turns the planet under it instead (`src/game/sun.ts`): a
  two-minute day, a night side lit only by moonlight and hut doors, dusk along
  the terminator. Shadows are 9 taps of a hardware comparison filter, with
  slope-scaled bias and a normal offset against acne on the curved ground.
- **Sea.** A second sphere just above sea level, drawn from the planet's own
  vertex and index buffers (`water.wgsl`), so it follows every edit with no
  buffer of its own. Each vertex reads the ground beneath it from the planet
  vertex it is built on: shallows and a band of moving foam appear exactly
  where the ground nears the surface, which is what makes a Swamp or Flatten
  read. Swell, a sun glint and sky reflection at grazing angles.
- **Air.** A shell drawn inside out (`atmosphere.wgsl`): each pixel marches its
  view ray through it, blue where the sun is high, warmer where sunlight has
  come a long way through the air. A thin veil over the ground, a glow past
  the limb.
- **Spell effects.** When a spell lands (either tribe's; `src/game/spellEffects.ts`
  hears it from the core), a compute pass spawns particles into an 8192-slot
  ring and moves them every frame (`particle_step.wgsl`); the scene draws them
  from the same buffer. The CPU sends only where and what — debris and sparks
  for Blast, rising bubbles for Swamp, dust for Flatten, sand for a bridge
  (`burstsForLanding` in `particles.ts`). No particle comes back to the CPU.
- **World effects.** The people's own doings ride the same ring, off the same
  event channel the speakers hear (`game.takeEffects()`): a tree felled throws
  wood chips and a puff of leaves, a hut going up kicks dust, a birth lifts a
  few gold sparks, a death leaves a soft pale puff, a warrior finishing
  training sparks in its role's colour (`burstsForEvent`, one `switch` over
  every `GameEvent` with no `default:`, so a new event is a compile error until
  it has a look or says in a `case` that it has none). A hut with someone home
  also breathes a thin smoke, a long-lived emitter rather than a burst
  (`createHutSmoke`): each chimney puffs on its own phase, every 0.45 s, and a
  wisp lives 4 s. Births and trainings come from the core's `birth` and
  `warriorTrained` step events; they have no sound. None of this is read back,
  and none of it is in the state hash or a snapshot.
- **Terrain normals on the GPU.** After a sculpt the CPU moves the vertices
  (picking and the core need positions) and leaves normals to a compute pass
  over the dirty range (`terrain_normals.wgsl`), the same area-weighted sum
  across welded seams the CPU made. `?normals=cpu` keeps them on the CPU.

How it is put together:

- **Culling on the GPU.** The CPU uploads everything there is and draws a fixed
  handful of indirect calls; how much each one draws is worked out on the GPU,
  from the same frame's camera, and never comes back. `src/engine/culling.ts`
  has the tests: everything is a sphere, dropped if it is off an edge of the
  screen or over the planet's horizon, and left out of the shadow map if it is
  in the planet's own shadow. They only err towards drawing.
  - *Followers, trees, huts, boats* (`instances.ts`, `cull_instances.wgsl`): the
    core's rows go up as they are, every kind in one storage buffer. A row that
    is seen has its number put in its draw's list, and the vertex shader reads
    the row by that number (`lib/instances.wgsl`). Lists keep the order of the
    rows, so two followers on one spot do not flicker. Under 6 pixels tall a
    follower, tree or boat is drawn from a coarser index list over the same
    vertices (`mesh/coarsen.ts`), which is why it works for any mesh and for the
    animation texture.
  - *Terrain* (`terrainPatches.ts`, `cull_terrain.wgsl`, `terrain_indices.wgsl`):
    the planet is cut into patches of 8×8 quads, windows on the one vertex
    buffer. Each picks a level of detail — every vertex, every second or every
    fourth — while that level's quads stay within 4 pixels, and never coarser
    than the default planet: so resolution 24 is always drawn whole, and larger planets
    drop detail only from far off. Along an edge with a coarser neighbour a
    patch slides its vertices onto the neighbour's, so there are no cracks and
    no skirts. A resolution that is not a multiple of 8 is culled but keeps
    full detail. Sculpting measures again only the patches it touched.
  - Picking and the core use the whole mesh on the CPU, as before.

  At resolution 96 with all 1024 followers spread over the planet, the opening
  view draws 511 of them and 60,416 of 110,592 ground triangles. `?culling=off`
  draws everything in full, for comparing. There is no occlusion pass (Hi-Z):
  the camera always looks at the planet from outside, so the horizon already
  hides nearly all that is hidden.
- **Materials.** `src/engine/materials.ts` builds every scene pipeline from a
  short description (shader, vertex layout, blend, culling, whether it casts a
  shadow). Bind groups follow one convention: `@group(0)` is the frame
  (camera, sun, shadow map; `shaders/lib/frame.wgsl`), set once per pass;
  `@group(1)` is a material's own resources; `@group(2)` is per draw. A mesh
  drawn once per core instance is one entry in `passes/entities.ts`.
  A material that casts shadows gets a depth-only pipeline over the same
  vertex shader; the shadow pass binds a copy of the frame whose `viewProj` is
  the sun's.
- **Shaders** are `.wgsl` files in `src/engine/shaders/`. `#include "lib/x.wgsl"`
  pulls in shared code — `frame.wgsl` (the uniform block), `lighting.wgsl`
  (sun, sky, shadow), `surface.wgsl` (standing things up on the sphere),
  `tonemap.wgsl` — each at most once per shader. Includes are resolved at
  build time by a Vite plugin (`scripts/wgsl.mjs`; the Node tests' loader uses
  the same code), which leaves comments out of a production build. `#ifdef NAME` / `#else` / `#endif` are resolved at runtime
  from the device's features (`src/engine/wgsl.ts`), keeping line numbers.
- **Device.** `src/engine/webgpu.ts` asks for the high-performance adapter and
  falls back to the default one. When neither exists, or the browser has no
  WebGPU at all, the page says so in a sentence instead of a stack trace. The
  adapter, its limits and the features requested are logged at startup.
  Limits are requested only where the frame needs more than WebGPU guarantees
  (today it does not, so none are). If the GPU cannot meet a need, startup
  says which.
- **Adapter.** The high-performance GPU is asked for. `?power=low` asks for the
  low-power one instead, to spare a laptop's battery; either is a hint the
  browser may ignore.
- **Optional features**, each requested only when the adapter has it, and none
  needed:
  - `timestamp-query`: GPU time per pass in the HUD's perf line
    (`gpu …ms (cull … · terrain … · compute … · shadow … · scene … · post …)`).
    Without it the line says `gpu n/a` rather than showing a CPU number.
  - `shader-f16`: particles stored at half precision, 32 bytes instead of 48.
  - `indirect-first-instance`: an indirect draw can say where in the list of
    visible instances it starts, so the list is bound once. Without it the list
    is bound again, at an offset, before each draw. Culling is the same.
  - `texture-compression-bc`, `-astc`, `-etc2`: the GPU block format the
    terrain's KTX2 textures are transcoded to (BC7, ASTC 4x4, ETC2: desktop,
    Apple, most phones). With none of them the transcoder writes plain RGBA8,
    four times the memory of ASTC for the same picture.

  `?features=none` (or `?features=-timestamp-query,-shader-f16`, or
  `-texture-compression-bc` and so on) withholds them, to run the paths an
  adapter without them takes.
- **Terrain textures.** The planet is drawn at once in its procedural colours
  and swaps to four tiles — sand, grass, rock, snow — when they have loaded
  (`?terrain=procedural` keeps the colours). `planet.wgsl` blends them by
  elevation and by slope, from the normal against the planet's local up (steep
  ground sheds soil and snow and shows rock), and projects them *triplanar*: the
  three axis-aligned planes weighted by `|normal|⁴`, so a sphere has no seams
  and a cliff no stretched streaks. Layers that weigh under 1% are not sampled
  (`textureSampleGrad`, with derivatives taken in uniform control flow). See
  [Textures](#textures).
- **Depth.** Reversed Z into `depth32float`: near is 1, far is 0, so the
  float's precision lands where perspective needs it and the planet's limb
  does not fight with the sea at any zoom.
- **Canvas.** Opaque and explicitly sRGB: the composite writes display-referred
  values into the non-sRGB format. Canvas tone mapping is left alone; the
  composite's exposure curve is the one.
- **Resolution.** The canvas is laid out at 1024x768 CSS pixels and its drawing
  buffer follows `devicePixelRatio`, capped at 2: 2048x1536 on a 2x display. It
  is checked every frame, so zooming the page or moving the window to another
  monitor resizes it. Input and picking never leave CSS pixels.
- **Failure.** If the GPU device is lost the frame loop stops and the HUD is
  replaced with what happened and a Reload button. A GPU validation error is
  logged once per distinct message rather than every frame.

### Headless WebGPU check

`npm run check:webgpu` (`scripts/check-webgpu.mjs`) serves the repo with Vite
and opens `scripts/webgpu-check/` in headless Chromium on its software WebGPU
adapter (SwiftShader, via `--enable-unsafe-webgpu --enable-features=Vulkan
--use-angle=swiftshader --use-webgpu-adapter=swiftshader`). The page builds
the real game on the real core and draws it with the real renderer, then
checks:

- every shader module compiles (`getCompilationInfo`), and nothing raises a
  GPU validation error;
- the frame shows the planet, and the background survives the exposure curve;
- after a sculpt, the normals the GPU rebuilt match the CPU's (to within 0.1°);
- a Blast landing, and the world's events (a felled tree, a hut, a birth, a death, a training), put particles on screen; `N` turns the day;
- the fog of war darkens the ground out of sight (it is lifted for the checks above, so that they see the whole face of the planet);
- with `timestamp-query`, GPU pass timings come back; without, none are claimed.

It runs eight times: with every optional feature the adapter has, with
`?features=none`, twice more with the followers replaced by a loaded glTF
(see [Assets and audio](#assets-and-audio)), twice with them animated, and twice
to check what is culled (`culling.ts`): the default planet and a crowded one of
resolution 96, each drawn with culling and without. The counts the GPU made have
to be the ones `src/engine/culling.ts` makes, the triangles it wrote to have no
crack in them, and the two pictures to match. In the first, the page also renders
each synthesised sound offline and drives the real audio engine and HUD. The
frames are saved as PNGs (to `webgpu-check-out/`, or the directory given as an
argument) to look at.

The swap is checked from outside: one variant loads the optimiser's copy of the
pawn (`scripts/fixtures/follower.optimized.glb`) and the other a box, each
through the game's own manifest, manager and mesh glue, and the village in
each close-up is compared with the procedural pawn's — the loaded pawn must
differ by almost nothing, the box by thousands of pixels. Only the village is
compared: the sea is animated from the wall clock, so a page that took longer
to start has other waves, and comparing whole frames would count water.

Two things to know about it. Headless Chromium here cannot present to a
canvas: the first frame drawn to `getCurrentTexture()` loses the device. So
the check renders with `offscreen: true`, which draws the final pass into a
texture of its own that `capture()` reads back; everything before that is the
game's own path. And SwiftShader has no `shader-f16`, so the half-precision
particle path is checked only by `test:gpu`'s layout and `#ifdef` checks, not
compiled on that adapter. Install Chromium with `npx playwright install chromium`.
The full rendering check is not in `npm test`; `test:shaders` compiles every
shader entry module in headless WebGPU, and is included in `npm test`.

## Assets and audio

Everything is procedural today — the pawn, the huts, the trees, every sound —
and the game needs no file to run. This is the path real art and sound take
when they arrive: a manifest, a loader with progress, a glTF reader, and a
Web Audio engine. Each piece is *optional by construction*: a file in
`public/` replaces a built-in, and with none the built-in plays.

### Loading

`src/assets/manifest.ts` is the one typed list of what the game can load, each
entry with a kind (`model`, `audio`, `binary`), a URL relative to the page, an
`optional` flag and a group: `boot` assets are fetched behind the loading
screen, `deferred` ones (sound, which cannot even be decoded until the browser
lets the page play) in the background afterwards. Every entry is optional
today, and `test:assets` fails if one is not, or if a file lands in
`public/models` or `public/audio` that the manifest does not name.

`src/assets/manager.ts` loads it:

- **Progress.** Bytes as they stream in, over everything asked for so far;
  `onProgress` feeds the HUD's loading screen, which fades in a beat late
  (CSS) so a start that takes no time never flashes it, and is removed when the
  renderer is up. Startup is four stages — core, world, assets, renderer — and
  the bar is how many are done, the assets' bytes filling their own quarter.
  Fetching starts at once and runs alongside the core.
- **Caching.** A loaded asset is kept and handed to every later `load`; two
  callers asking at once share one request. The browser's HTTP cache sits
  underneath; files in `public/` are not content-hashed, so how long they live
  is the host's cache headers' call.
- **Absent is not broken.** An optional asset that is missing, or will not
  parse, is `null` with one line in the console and the built-in stays. A
  required one throws an `AssetError` naming the file and why, and the page's
  fatal message says so. Abort signals are honoured and an aborted load is not
  remembered as a failure.
- **No 404s.** The build emits `assets-index.json` — what `public/models` and
  `public/audio` hold, with sizes (`scripts/assets-index.mjs`; the dev server
  serves it live). The manager reads it first and does not ask for what is not
  listed, so a start with no art is not a column of red 404s on a static host,
  and each listed file's size is known before its first byte.

### Models

`src/assets/gltf.ts` reads glTF 2.0 — a `.glb`, or a `.gltf` with embedded
buffers — for **geometry and materials only**: positions, normals, indices with
every node transform applied (mirroring fixes the winding), and each
primitive's material name and base colour. It also reads one skin (joints,
inverse bind matrices, per-vertex joints and weights) and the animations that
move its joints — translation, rotation and scale channels, linear or step —
which the baker below uses; the game draws a loaded static mesh as it always
did. Textures and morph targets are skipped; anything that would change the geometry and cannot be
honoured (Draco, GPU instancing) is refused by name rather than drawn wrong. It
reads what the optimiser writes: `KHR_mesh_quantization`, and
`EXT_meshopt_compression` through [meshoptimizer](https://github.com/zeux/meshoptimizer)'s
wasm decoder, which is a lazy chunk (about 7 kB gzipped) that a game with no
compressed model never downloads.

**Swapping the follower.** The renderer draws a `FollowerMesh`; it does not
know where one came from. `src/assets/followerModel.ts` makes one from a loaded
model, `src/assets/models.ts` is the "if `model.follower` came in and is usable,
else the procedural pawn" glue, and `main.ts` hands the result to
`createRenderer({ followerMesh })`. Nothing in `src/sim` or `src/game` imports
the loader (`test:assets` checks that), and the shader's per-instance work —
tribe colour, selection, the shaman's stature, a warrior's gear — applies to
whatever mesh it is given. The conventions an artist follows:

- glTF's own axes: +Y up, the follower faces +Z.
- **Parts by material name.** A material named `band` or `club` is the
  warrior's headband or club, drawn only on a warrior; any other material is
  the body, tinted in the tribe's colour (the file's base colour is not used).
- The body is scaled to the follower's height, stood on y = 0 and centred on
  x/z, whatever units the file is in; the band and club keep their place
  relative to it.
- The selection ring is added by the loader, not authored.
- At most 2000 triangles (a thousand followers go through the scene and shadow
  passes every frame); over it, the model is refused with a warning and the pawn
  stays.

`npm run assets:follower` writes the procedural pawn out as
`assets/models/follower.glb` — a working example that already follows all of
the above. `npm run assets:optimize` runs `assets/models/*.glb` through
[glTF Transform](https://gltf-transform.dev) (`optimize`, meshopt, pinned to a
version through `npx` rather than added to the repo) into `public/models/`: the
example goes from 12.8 kB to 5.9 kB. Two things it taught: `--palette false` is
passed because palettes merge materials, and the optimiser's `dedup` merges
materials with *identical settings* regardless — so give a model's parts
different base colours (the example does) or the band and club fold into the
body. `scripts/fixtures/follower.optimized.glb` is that output, kept as a
fixture: `test:assets` holds every triangle of the procedural pawn to a twin in
it, in the right part, to the precision 16-bit positions and 8-bit normals
allow.

### Textures

The planet's ground is four tiles — sand, grass, rock, snow — in `public/textures/`
as **KTX2** files holding Basis Universal data (ETC1S). They are original: drawn
by arithmetic in `scripts/terrain-art.mjs` (tileable noise; no source images),
in linear light so they sit where the procedural colours they replace sat.

- **Runtime.** The manifest has four optional `deferred` texture slots
  (`texture.terrain.*`, kind `texture`: the manager hands back the encoded
  bytes, as it does for sound). When all four are in, `renderer.loadTerrainTextures`
  loads the **Basis Universal transcoder** — `basis_transcoder.js` and `.wasm`,
  vendored in `src/assets/basis/` with their Apache-2.0 licence — through a
  dynamic import, so a game that never needs it never downloads it, and the
  bundle report counts it under `lazy`, not `entry`. Each file is transcoded to
  what the device supports, chosen from the features it was created with
  (`src/assets/ktx2.ts`): ASTC 4x4, else BC7, else ETC2, else RGBA8. They are
  uploaded as one `texture_2d_array` with every mip, sampled trilinear and
  anisotropic, repeating. Any failure — a missing file, a corrupt one, layers
  of different sizes — leaves the procedural colours and logs why.
- **Offline.** `npm run assets:textures` draws the tiles and encodes them with
  glTF Transform's `etc1s` command (`--mode uastc` for the other bitstream),
  which is its `toktx()` transform: `@gltf-transform/core` puts the images in a
  Document, the pinned CLI (the one `assets:optimize` uses) encodes, and
  `scripts/optimize-models.mjs` reads the KTX2 images back out into
  `public/textures/`. The encoder itself is **KTX-Software's `toktx`**, a native
  program that must be on `PATH`: download the release named in
  `.ktx-software-version` from its
  [releases page](https://github.com/KhronosGroup/KTX-Software/releases)
  (on Linux the `.deb` extracts with `dpkg-deb -x` and works from where it is).
  CI installs and caches that release the way it caches Emscripten, then
  encodes the tiles afresh and checks them against what is shipped.
- **Size.** Four 512² tiles with full mip chains: **146,714 bytes** as ETC1S —
  7% of the 2,000,000 byte `media` budget, which is unchanged. The same tiles as
  UASTC are 1,400,064 bytes (70% of it), the reason ETC1S is the one shipped;
  both bitstreams transcode through the same path. On the GPU they take 1.3 MiB
  as ASTC or BC7, 0.7 MiB as ETC2, 5.3 MiB as RGBA8. The transcoder is the
  expensive part, and it is lazy: 241.7 kB gzipped of wasm and 11.5 kB of
  script, `lazy` budget 290,000 bytes (it was 18,000).
- **Checks.** `test:textures` runs the real transcoder in Node over the shipped
  files for every GPU family. `check:webgpu` draws the planet with and without
  them on the same view through the offscreen `capture()` — about 158,000
  pixels differ, against 6,800 between two procedural frames — in the
  all-features run (ASTC here) and in `?features=none` (RGBA8).

**Animation.** Followers are animated by *vertex-animation textures* (VAT), a
purely visual layer: the instance buffer is still fourteen floats, no
animation state enters the core, the state hash or a replay, and the flags the
core already writes choose the clip.

- **The texture.** `npm run assets:vat` bakes a skinned glTF clip by clip into
  `public/models/follower.vat.json` (clips, frame counts, rates, bounds) and
  `follower.vat.bin`: an `rgba16float` texture one texel per vertex wide and two
  rows per frame tall — positions, then normals — in follower heights, feet on
  y = 0. The vertices are the triangles unrolled in draw order, so the vertex
  shader reads its own texel with `textureLoad` and `vertex_index`; there is no
  sampler and no optional feature. With no file argument the baker uses the
  repository's own rig (`scripts/follower-rig.ts`: eleven joints, a lathe
  torso, band, club, and the six clips written as glTF keyframes), so all of it
  is original art; `npm run assets:rig` writes that rig out as a `.glb`, and
  `npm run assets:vat -- rig.glb outDir` bakes any rigged model that has clips
  named `idle`, `walk`, `chop`, `pray`, `fight` and `death`. `test:animation`
  proves the file holds what the skeleton says at each frame (to half
  precision) and that `public/models` is what the repository's rig bakes to.
  The texture is **423 kB** (630 vertices × 42 frames), 21% of the 2 MB media
  budget.
- **Which clip.** `follower.wgsl` (the `FOLLOWER_VAT` variant) picks it from the
  instance flags: walking → walk, casting (a shaman, a preacher channelling) →
  pray, else idle. Chopping and fighting are not in the core's flags, so
  `src/engine/activity.ts` marks them on a copy of the instance data each frame
  with a spatial hash — a stationary brave beside a tree being felled chops, a
  stationary warrior with an enemy in reach fights — in bits above anything the
  core sets. The phase is the render clock plus a hash of the instance, so a
  crowd does not march in step; two frames are blended.
- **Death.** The dead follower is gone from the next snapshot, so the renderer
  turns the `death` event into a short-lived *ghost*: one more instance after
  the live ones, at the dead follower's last pose (found in the previous
  frame's buffer, else a stand-in), whose age is carried in its flags so the
  shader plays the one-shot death clip from the start and the ghost is dropped
  when it ends (1.2 s).
- **Without it.** If the two files are missing or do not parse, the renderer
  keeps the static follower (a warning says why); `createRenderer({ clock })`
  exists so a check can fix the render clock.

### Sound

`src/audio/engine.ts` is a Web Audio graph and a mixer:

```
voice ─ [low-pass if hidden] ─ [panner] ─┐
                                         ├─ sfx ─┐
voice (a UI sound) ──────────────────────┴─ ui ──┤
music ───────────────────────────────────────────┴─ master ─ limiter ─ out
```

- **Locked until the player acts.** Browsers will not start audio before a
  click or key, so no `AudioContext` exists until the first press
  (`engine.attach`). A sound asked for before then is dropped, not queued. The
  context is suspended while the page is hidden.
- **Positional.** A sound with a world position goes through an equal-power
  `PannerNode` against a listener that follows the orbit camera
  (`listenerPoseFromView`): it pans with the view and falls off with distance
  (full volume inside one planet radius, half at three). One on the far side of
  the planet is quieter and duller — the segment from the camera to it passes
  through the planet (`src/audio/spatial.ts`).
- **Voices.** At most 24 at once, per-sound caps, and a cooldown per sound — a
  crowd chopping is a rhythm, not a buzz. Each voice's nodes are disconnected
  when its time is up.
- **Settings.** Mute and four volumes (master, music, sfx, ui) in
  `localStorage` under `1inkulous.audio.v1`, restored before the first sample
  and saved on every change. Storage that throws (private windows, blocked
  site data) or holds junk costs nothing but the memory: every field falls back
  to its default on its own. Muting glides the master to zero and stops voices
  from being built at all. The HUD has a mute button and a master slider; `K`
  toggles mute.
- **Synthesised, with recordings over them.** Each sound — chop, build
  complete, spell cast, spell impact, death, conversion, bolt, UI click — has a voice written in a
  few lines of oscillators and noise (`src/audio/sounds.ts`), so the game has
  sound from the first commit and none of it is anyone else's. The manifest lists
  `audio/<name>.ogg` for each; when the file is present and decodes, it plays
  instead (from a copy, so the cached file stays whole). `audio/music.ogg`, if
  present, loops on the music bus; there is no synthesised music.

**Sound events ride the same channel as the particles.** `game.takeEvents()`
(`src/game/gameEvents.ts`) is the spell landings the particles are made from
and the rest of what the world did: a chop blow (the tree's chop progress
crossing one of six marks), a tree felled, a hut built (huts go up whole, so
this is also when building completes), a spell cast and one landing, a death,
a conversion and a bolt, plus a birth and a warrior trained, which the speakers
ignore (these last four straight from the core's step events, which also feed
the renderer through `game.takeEffects()`).
The core does not push events — it keeps state — so these are *read* from it,
by looking at what changed since the last step (and not at all on frames
where none ran). That keeps them out of the
worker's snapshots, the state hash and the replays: an event is a view of the
simulation, never part of it. A death is a tribe with fewer people
(`population`), placed by comparing this frame's followers with last frame's —
the core removes the dead from a dense list, so whoever no longer lines up is
the gap; someone thrown across the map by a Blast is still themselves, and
someone walking into a hut leaves the list without leaving the tribe, so
neither is a death. `src/audio/events.ts` says which sound each event makes.
`npm run test:events` checks all of it against the real game, in-process and
behind a worker; it also shows the volume to expect — with the enemy felling
its own forest, about three chop events a second arrive planet-wide, which the
per-sound cooldown and voice caps exist for.

### Budgets

`npm run report:bundle` (after `npm run build`) measures every file in
`dist/` raw, gzipped and brotlied, sorts them into what the player pays for —
`entry` (the page, its script and style), `worker`, `wasm`, `lazy` (the meshopt
decoder, the Basis texture transcoder and its wasm, the world editor and multiplayer), `media` (`public/models`, `public/audio`, `public/textures` and
`public/worlds`), `other` — and checks
each category's *transfer* size (gzip for what compresses, raw for models and
audio, which are already coded) against `bundle-budget.json`. Over a budget it
exits 1. CI runs it after the production build, puts the table in the job
summary, and keeps the JSON as an artifact even when the budget fails. Budgets
sit 10–30% over what each code category weighs today, with 2 MB for art,
sound and worlds together; raising one is a deliberate edit in the pull
request that needs it — worlds as data (the scenario schema and its validator,
the builder, the campaign and menu) raised `entry`, the world generator
`wasm`, and the editor `lazy`; engaging, conversion, firewarriors, the three
new buildings and the AI that uses them raised `wasm` again (70 000 to
74 000 bytes; the core grew 4.6 kB gzipped); boats — the sea layer, the
boat yard and the AI that ferries — raised `wasm` to 84 000 (the core grew
9.4 kB gzipped, 69.0 to 78.4 kB), `entry` to 86 000 (76.8 to 81.0 kB: the
boat mesh, picking, HUD line and sounds) and `worker` to 10 500 (9.3 to
9.9 kB: the snapshot's boat region); lockstep raised `worker` to 16 500 (9.9
to 15.5 kB: every command, single player's too, now goes through a session,
the binary codec and the authority table on the worker) and `lazy` to 18 000
(10.9 to 16.9 kB: the lobby, WebRTC and the relay's client, a chunk of their
own that only `?host`, `?join` and `?rejoin` load, so `entry` stayed within its budget at
83.0 kB); terrain textures raised `entry` to 90 000 (83.0 to 85.9 kB: the
format choice, the upload and the textured planet's pipeline) and `lazy` to
290 000 (16.9 to 270.1 kB: the Basis transcoder's wasm, 241.7 kB gzipped, and its
script), with the four textures, 146.7 kB, in `media`.
Animated followers raised `entry` to 94 000 (83.0 to 87.8 kB: the
glTF reader's skins and clips, the vertex-animation texture's parser and mesh,
the clip picker and the activity marker, and the animated vertex shader) and
put 423 kB of baked texture in `media`, which is 21% of its 2 MB.
The combined bundle is reported in the CI job summary; the shared `entry`
budget is 102 000 bytes to cover both features.
Saves and rejoining raised `wasm` to 94 000 (80.4 to 87.8 kB: every system's
state written out field by field and read back checked), `worker` to 21 000
(16.1 to 19.6 kB: the match state's format, and letting a peer back into a
lockstep match) and `entry` to 108 000 (97.4 to 102.0 kB: the save file, its
store and the menu).

### Licences

Everything shown and played is original to this repository or listed, with its
licence, in `public/CREDITS.md`, which ships with the game. `test:assets` fails
if a file in `public/models` or `public/audio` is not named there.

### Not done yet

- **Animation.** Followers play idle, walk, chop, pray, fight and die from
  baked vertex-animation textures (see [Models](#models)). Not done: blending
  *between* clips (a clip changes at a frame boundary), GPU skeletal animation,
  and animation for huts, trees and boats.
- **Textures.** The planet's four terrain tiles are textured (see
  [Textures](#textures)); the glTF reader still skips a model's own textures,
  and huts, trees, boats and followers remain flat-coloured.
- **Other meshes.** Huts and trees could be swapped the way the follower is;
  only the follower is wired.
- **Content.** No recorded sample, music or model ships; the manifest slots and
  the synthesised voices are what there is. There is no ambience, and orders
  and selection are silent.
- **Sound events** are derived from state, so a death that coincides with
  someone entering a hut in the same frame can be placed at the wrong person,
  and a tree built over after being half-chopped counts as felled.
- **The size report** is absolute: it does not compare with the base branch.

## The JS/WASM boundary

TypeScript owns rendering; C++ owns simulation. They meet at one call:

```ts
const simulation = await createSimulation()   // src/sim/simulation.ts
simulation.tick(deltaMs)                      // once per frame
```

`tick` hands the frame's elapsed time to the core, which consumes whole fixed
steps (50ms, 20Hz) so simulation behaviour does not depend on frame rate, and
returns how many ran. A long stall is capped rather than replayed in a burst.
`stepAlpha` is what is left over, as a fraction of a step; the renderer draws
each follower that far between the pose the last step began from and the one it
left (see [Smooth motion](#smooth-motion)). `runSteps(n)` runs exactly `n` steps
whatever the frame time: what a replay drives the core with.

Only scalars cross the boundary per frame. Bulk state is read directly out of
the module's linear memory (`simulation.module.HEAPF32` and friends, exported
for exactly this) rather than marshalled through call arguments — that is how
follower positions reach the renderer, how the walkable graph gets in, and how
the terrain heights come back out to the mesh.

## Smooth motion

The simulation steps at 20 Hz and the display runs at whatever it runs at, so
drawing only what the last step left makes a walker stand still for several
frames and then jump. Instead each follower's instance carries two poses — the
position and heading the last step left, and the ones it began from (floats
8–13, `kInstancePrevOffset`) — and `follower.wgsl` draws between them by the
step alpha, handed over in `cameraPos.w`. The unit directions are blended and
renormalised and the height blended on its own, so the path follows the planet;
over one step a walker turns a few thousandths of a radian, where this and a
true slerp differ by far less than a pixel. Someone put somewhere rather than
walked there — spawned, set down off a hut's pad, thrown by a spell — has both
poses equal and is drawn where they are.

In-process the alpha is the core's leftover over the step. On a worker the host
stamps each snapshot with the leftover and when its clock last ran, on the
`performance.timeOrigin` timeline both threads share; the client adds the time
since, and holds at 1 if the worker is late rather than drawing past it.
Picking still reads the current pose, at most a step (a fifth of a pawn's width)
ahead of the drawn one. Huts and trees do not move, so they have one pose.
`npm run test:interpolation` checks the maths through `interpolatePose`
(`src/game/followers.ts`), the TypeScript twin of the shader's blend.

## Determinism and replays

The core is deterministic: the same seed and the same commands, each landing
between the same two steps, give the same match — bit for bit, in Node or a
browser, on the main thread or a worker, in a release core or a debug one. That
is the ground replays, reproducible bug reports and lockstep multiplayer stand
on. What keeps it true:

- **One source of chance.** `MatchRandom` (`cpp/include/1inkulous/random.hpp`,
  xorshift32) is owned by the simulation and seeded once as the match starts
  (`seedMatch`, the first thing building a world does, and the last: see
  [Worlds](#worlds)). The forest is drawn from it; anything else in the core
  that wants a random choice draws from it too. A generated world's ground
  comes from a generator of its own, seeded by the terrain's seed.
  Nothing on the TypeScript side of the simulation may call `Math.random`, and
  `test:replay` fails if `src/sim` or `src/game` does.
- **Commands land between steps.** Every change to the core is a command
  (`COMMAND_OPS` in `src/sim/commands.ts`), and every command is recorded
  stamped with the step count it was applied at: by the handle while the core
  is in-process, by the host once it is on the worker. The host's clock runs
  one step at a time and applies every command due on a step before running
  it, so a command always lands on a step boundary — in single player the step
  it arrives on (or `inputDelay` steps later), in a match the step every peer
  scheduled it for (see [Multiplayer](#multiplayer)). Frame ticks are not
  recorded: the stamps already say how many steps ran.
- **Strict floating point.** No `-ffast-math`, `-Ofast` or contraction into
  fused multiply-adds: `cpp/CMakeLists.txt` passes `-fno-fast-math
  -ffp-contract=off` and refuses to configure with relaxed flags. One wasm
  build of libm serves every platform, so `sin` and `cos` agree too.

**The state hash** (`core_state_hash`, `cpp/src/state_hash.cpp`) is FNV-1a over
everything that decides the next step: every follower's position, route,
timers and orders, the huts, trees, stores, mana, casts and cooldowns, the AI's
minds, the ground, and the random state. Render buffers, scratch and the
accumulator are left out. The core takes it every 100 steps as a checkpoint (5
s at 20 Hz), kept for the match; two cores that part company say roughly when.
It is what lockstep peers swap to catch a desync and the regression oracle the
tests use. A system that gains state deciding what it does next must add it in
`state_hash.cpp`.

**A replay** is `{ format, coreVersion, seed, stepMs, commands, checkpoints,
final }` (`src/sim/replay.ts`): the stamped log from the first command, with the
checkpoints and final hash it was recorded with. `playReplay` runs it on a fresh
core in exact steps and reports whether every checkpoint and the final hash
agree, and if not, the first checkpoint that did not. Its text form is JSON,
with the graph upload's typed arrays in base64; the opening match's is about
280 KB. Format 2 stamps each command with the tribe that gave it, so a match's
replay scopes each player's selection as the match did; format 1 files (no
tribes) still read and play. `writeReplay`/`readReplay` give the binary form,
through the command codec (`src/sim/codec.ts`): the match part of the opening
replay is 178 bytes instead of about 1 KB of JSON, and `readReplay` takes
either form.

- `?seed=1234` starts the world with that match seed instead of its own;
  the console logs the world and seed of every match.
- `__1inkulous.saveReplay()` in the browser console downloads the match so far,
  wherever the core is running. That file is the bug report.
- `npm run test:replay -- that.replay.json` plays one back and says whether it
  still holds.
- `scripts/replays/opening.replay.json.gz` is a 10,000-step recording of the
  opening world (the campaign's first) with both tribes on the AI. `test:replay` holds the core to its
  hash, so **any change to what the simulation does fails it**. When the change
  is meant, re-record with `npm run test:replay -- --record` and commit the new
  file with the change that moved it. Run `CORE_WASM_DIR=cpp/build-wasm-debug/out
  npm run test:replay` to hold the debug build to the same numbers.

### Saves and snapshots

A replay says how a match got where it is; a **snapshot** is where it is.
`Simulation::save_snapshot` (`cpp/src/serialize.cpp`) writes the core's whole
state as bytes, 35–50 KB of them, and `load_snapshot` puts it back, in about
a millisecond each: resuming takes much the same an hour in as a
minute in. The rule both are held to is `hash(load(save(S))) == hash(S)`, and
that the next step does what it would have done.

- **The format** (`cpp/include/1inkulous/serialize.hpp`) is a header — magic,
  format, length, checksum, state hash — and then every system's fields one by
  one, little-endian, no struct copied whole. The planet's graph is not in it:
  whoever loads builds the same world first, and a fingerprint of the graph
  refuses any other. It covers what the state hash covers, with the pending step
  events and the checkpoints so far. The previous pose followers and boats are
  drawn from is left out: for one step they are drawn where they stand.
- **Adding state to a system** takes a line in its `*_fields` function, which
  saving and loading share, beside the one in `state_hash.cpp`. State in the hash
  but not the snapshot fails the hash check on load. Bump `kSnapshotFormat` when
  the bytes change meaning; older snapshots are then refused.
- **Nothing read is trusted.** Lengths are checked before anything is allocated,
  ids, enums and numbers against what the core can hold, and the loaded state
  against its hash. A refused snapshot leaves the core as it was.
- Across the ABI: `core_snapshot_size`, `core_snapshot_buffer` (room for one in
  the heap), `core_snapshot_write`, and `core_snapshot_read`, which returns a
  `SnapshotError`. In TypeScript, `simulation.saveState()` and `loadState()`,
  which throws `SnapshotRefused`.

**A save** (`src/sim/save.ts`) is a snapshot with the world it was played on, as
the scenario's own text, and every command so far, so a resumed match still
exports its whole replay. It has a header with a format and checksum of its own.
Saves are kept in IndexedDB (`src/sim/saveStore.ts`), in this browser only.

- The world menu has *Save the match*, *Load a match…* and, when there is an
  earlier one, *Continue*. `?load=<slot>` is what they go to.
- The game autosaves every minute of play and when the tab is hidden, in a slot
  per match: opening the page starts a new match, and that never writes over the
  last one. Three are kept, and a match's own goes when it ends.
- A save from another version of the core loads as long as the snapshot format is
  the same; its replay may then not hold, as with any replay from another core.
- Matches between people are not saved; see [coming back](#coming-back) instead.

## Multiplayer

Up to four people play one world, each a tribe, in **lockstep**: every page
runs the whole simulation, and they exchange only the orders each player
gives. The same world, core and commands, applied on the same steps, are the
same match everywhere, so nothing else needs to cross the network.

**Playing.** In the world menu, *Play this world with others…* (or a URL with
`?host`) makes a room for the world on screen and shows its code; the others
choose *Join a match…* and enter the code, or open `?join=CODE`. The host gives
each player a tribe — every tribe nobody takes is the AI's, the world's own
player included — and starts. The HUD's line under the clock shows the input
delay and round trip, and *waiting for Red…* when someone is late. The brush is
single player's: in a match the ground moves only by spells.

**Commands, scheduled** (`src/sim/commands.ts`, `src/sim/lockstep.ts`). A
command is `{ op, args, tribe }`, stamped with the step it lands on. The host
(`src/sim/host.ts`) holds each until its step and applies everything due on
step N, in peer order, before it runs N. Single player goes through the same
path, a session of one. Every op names its **authority**: the world (only
single player's seat may sculpt or set stores), a tribe argument, the
selection, or the owner of a hut or boat. A command its sender's seat may not
give is ignored on every peer at the same step, and logged (`[lockstep]
ignored …`). While a command runs, the core scopes selection to its tribe
(`core_set_command_tribe`), so players' selections live side by side in one
world.

**The clock.** Each peer sends exactly one frame per step — its orders for
that step, empty when it gives none, so silence can be told from lag — `delay`
steps ahead of its own clock, and runs step N only once it holds every peer's
frame for N. The delay follows the measured round trip: `ceil((rtt/2 +
2·jitter) / step) + 1`, between 2 and 12 steps, moving one step a second at
most. At every checkpoint the peers swap state hashes. The first that differs
stops the match on every page, naming the checkpoint and both hashes, and offers
each player their replay to download. When a peer's channel closes, the rest
agree on a step — one past the last frame any of them holds from it — at which
the AI takes its tribe, and play on. They have to agree on who is counting too:
each says how far it holds the lost frames together with whom it still counts
as there, and says so again when that changes, so any number may go at once.

<a id="coming-back"></a>
**Coming back.** A player whose page was reloaded, crashed or was left behind
goes back to the match: a match's page goes by `?rejoin=CODE` and keeps its
place in the tab, so reloading it is all it takes. One of the players still there
says in a frame that the peer is back from a step 40 on, so every page hands the
tribe back on the same step; at that frame it sends the peer the match, a
snapshot and the commands so far; and the peer loads it, runs the steps it is
behind by without waiting for real time, and is in time for its own first frame.
Nobody waits for it meanwhile. If someone leaves while a page is on its way back
it may have to try again. After a desync there is nothing to come back to, and
once everyone has gone there is nobody to be sent the match by.

**On the wire.** Commands are binary (`src/sim/codec.ts`): one op byte (its
place in `COMMAND_OPS`), the tribe, then each argument by its schema — varints,
`f64`s, raw typed arrays — so an order is tens of bytes. The schemas are
type-checked against `Simulation`'s methods, and `COMMAND_TABLE_ID` hashes the
table so two builds that would read commands differently refuse each other.

**Transport** (`src/net/`). Peers meet through a signalling relay,
`server/signal.mjs` (`npm run signal`), whose rooms are five-letter codes. It
hands an SDP offer or answer or an ICE candidate from one member to another,
copied field by field; anything else is refused, so no game data passes
through it. Each pair of peers then opens an `RTCPeerConnection` with two
negotiated data channels, both reliable and ordered: `lobby` (JSON) and `game`
(the lockstep bytes, bridged to the core's worker over a `MessagePort`).
Configuration:

| Setting | Default |
| --- | --- |
| `VITE_SIGNAL_URL` at build time, or `?signal=` | `ws(s)://<this host>:8787` |
| ICE | `stun:stun.l.google.com:19302`; `?stun=none` drops it |
| `VITE_TURN_URLS` (comma-separated), `VITE_TURN_USERNAME`, `VITE_TURN_CREDENTIAL` | none: TURN is configuration, not hosted here |

**The lobby** (`src/net/lobby.ts`). Before anyone plays, every member builds the
host's world from its own files and compares the hash of its canonical text
(`stringifyScenario`), the core version and the command table with the host's,
and refuses on any difference, saying which. Only once all have accepted does
the host say go, and the relay locks the room.

The room outlives the lobby: it is where a player comes back to. The host deals
a random pass with the plan and locks the room with it, and the relay lets in
only who shows it. Each player still there checks it again, with the core and the
command table, before it gives a new page its old place. That needs the players'
connections to the relay to have lasted: if the relay restarts, the match goes
on, but nobody can come back to it.

**Testing it.** `test:lockstep` plays matches between two or three cores in one
Node process over a simulated network (latency, jitter, reordering) for 10,000
steps on 20 seeds. `test:rejoin` has them leave and come back at random over the
same network. `test:netplay` plays five minutes between two browser contexts
through the real relay and WebRTC, and then reloads one. `check:engines` holds Chromium,
Firefox and WebKit to Node's hashes on the opening replay; if an engine ever
disagrees, look first at the floating-point flags in `cpp/CMakeLists.txt`.

Not done yet: matchmaking, accounts, spectators, chat, rollback, a hosted TURN
server, more than four players, joining a match one was not in from the start.
A desync stops the match: there is no resynchronising from a snapshot.

## Controls

| Input | Does |
| --- | --- |
| Right-drag | Orbit the planet |
| Wheel | Zoom |
| `1`–`4` | Cardinal views |
| `0`, `Home`, middle-click | Reset the view |
| `WASD` / arrows, `Q`/`E` | Orbit and zoom from the keyboard |
| Drag a box | Select every on-screen follower inside it |
| Shift-drag a box | Add those followers to the selection |
| Click a follower | Select it |
| Shift-click a follower | Add to (or drop from) the selection |
| Click bare ground | Clear the selection |
| Right-click | Send the selected followers walking there |
| Ctrl + right-click, or hold `R` + right-click | Attack-move: walk there, taking on enemies met on the way |
| `5` / `6` / `7` / `8` | Select every one of your braves / warriors / preachers / firewarriors (Shift adds; the shaman is never picked) |
| Hold `C` + left / right drag | Raise / lower terrain |
| Hold `C` + Shift + left drag | Flatten terrain to the height where the stroke began |
| `B` | Build mode: place a hut (`B`, `Esc` or right-click cancels) |
| `T` | Build mode: place a training hut (`T`, `Esc` or right-click cancels; `B` switches) |
| `Y` / `U` / `I` | Build mode: a temple / a fire hut / a guard tower (the same rules as `T`) |
| `O` | Build mode: a boat yard, on the shore by open water (the same rules as `T`) |
| Click, in build mode | Build there, if the site is good and the tribe has the wood (Shift keeps placing) |
| Right-click a hut | Send the selected braves inside (a guard tower: a warrior or firewarrior) |
| Right-click your hut, nothing selected | Send everyone inside back out |
| Right-click a tree | Send up to three of the selected braves to chop it |
| Click your boat | Select it (the followers' selection is let go) |
| Right-click a boat, followers selected | Send them aboard, as many as it has room for (not the shaman) |
| Right-click, a boat selected | Sail there: on the sea, to that point; on land, to the coast nearest it, and the party aboard goes ashore and walks up to it |
| Hold `C` + wheel, `[` `]` | Brush size, brush strength |
| `F` | Select the shaman and centre the view on her |
| `L` | Aim a Land Bridge (`L`, `Esc`, `B` or right-click puts it away) |
| `X` / `V` / `M` / `G` | Aim Blast / Flatten / Swamp / Lightning (the same key, `Esc`, `B` or right-click puts it away; another spell's key switches) |
| Click, while aiming | Cast there: a disc spell on the click, a bridge from the shaman to it (Shift keeps aiming) |
| Drag, while aiming a bridge | Raise land from where the drag began to where it ends |
| Order the shaman, while she casts | Cancels the cast; so does casting another spell |
| `N` | Turn the day: the sun stops following the camera and the planet turns under it (`N` again brings it back) |
| `K` | Mute / unmute sound (the HUD's button does the same, and its slider sets the volume) |
| `P` | The world menu (the HUD's `worlds` button does the same): the campaign, a random world, a world file, the editor. The world stands still while it is open |

Shift-click toggles one follower; Shift-drag adds everyone in the box. A plain
drag replaces the selection, and a click that does not move stays a single
pick. Hold `C` to sculpt: the brush has first claim on the mouse while it is
held, so a sculpt stroke never also picks a follower or starts a selection box.
Right-drag orbits; a right-click that stays put still sends the selection.
Build mode owns the left button while it is on, so placing a hut never starts
a selection box; C still wins over it, so a pad can be flattened without
leaving build mode.

## Followers

The first units on the planet. They live entirely inside the C++ core — their
positions, their paths, the A* search behind an order, and the steering that
keeps a group from piling up — and TypeScript only builds the graph they walk,
turns clicks and box drags into orders, and draws them.

**The walkable graph is the planet mesh's welded vertex grid.** One node per
distinct surface position, linked 8 ways within each cube face. Choosing the
*welded* vertices is what makes the sphere tractable: the six faces meet at
seams where duplicate vertices already share a weld id, so linking through the
weld table stitches the faces together and a path can walk off the edge of one
face onto the next without any face-adjacency table. See `src/game/navGraph.ts`.

**The core owns the terrain.** Nav nodes are the welded vertices, so the
core's one float per node *is* the ground. On load `createTerrain`
(`src/game/terrain.ts`) uploads the graph's topology and seeds those heights
from the generated field — the only time TypeScript writes walkable height.
After that every edit is a core call: `Terrain::sculpt` and `Terrain::flatten`
(`cpp/src/terrain.cpp`) for the brush, the same calls from inside the core for
a spell. Each edit widens a dirty node range; once a frame `syncMesh` copies
those nodes onto every mesh vertex sharing their weld id, and the renderer
uploads the touched vertex range as it always has. Picking reads height from
the core on the same triangle a walker uses, so a click lands where a path
does. Raise a ridge across a walking follower's way and it looks for another;
if there is none, it gives up and stops where it stands.

**A step is refused above a slope of 0.55** — height change over arc length, a
shade under 30 degrees — and water is never walkable. Path cost is the true
length over the ground, so a detour round a hill can beat climbing it, while the
A* heuristic ignores climb and therefore stays admissible. A diagonal link is
only taken when its whole quad is good ground, so a route never cuts the corner
of a pond or the foot of a cliff.

**Routes are string-pulled.** A* over the grid gives a staircase of nodes; the
core then pulls it tight, jumping from each waypoint to the furthest later one
it can see along the great circle, so open ground is crossed in one straight
leg and a detour hugs the corners it has to. "Can see" means every point of the
leg stands on good ground: the core reads the terrain under a point as the
triangle of the nearest node's fan that holds it, and a corner carrying more
than a sliver of weight has to be land and within a step's slope of the
others. Routes are held to that strictly (2% of the weight); each step a
walker takes is held to it loosely (15%), which covers anything the line test
could miss between its samples, so a leg it was given is always one it can
walk. See `NavGrid::clear_line` in `cpp/src/nav.cpp` and `NavGrid::smooth_path` in
`cpp/src/nav_search.cpp`.

**Positions are free, not snapped to nodes.** A follower is a direction on the
sphere plus its height, read off that same triangle, so its feet follow the
ground between nodes. Each fixed step has three passes (`FollowerSet::step` in
`cpp/src/follower_steering.cpp`):

1. *Steer.* A walker heads for its next waypoint. Someone ahead of it and
   close to its line, standing or coming the other way, gets stepped round —
   always to the side they are not on, so a head-on pair passes. Someone
   walking the same way is followed at a spacing instead. Within a couple of
   spacings of a corner it looks past it every quarter second, so a crowd
   rounds a corner instead of queueing for the exact point.
2. *Separate.* Anyone closer than the spacing (0.024 on the unit planet, a
   gap's worth wider than a pawn) is pushed apart, half each — except that a
   walker never yields to someone standing still. The bystander shuffles
   aside if the ground lets it; if it is pinned, the walker squeezes past.
3. *Settle.* Everyone's feet go back on the ground, which may have been
   sculpted under them.

Both neighbour queries share one hash of follower positions, rebuilt by a sort
every step.

**A group order gives everyone a spot.** The click's point becomes the middle
of a hex packing a shade wider than the spacing, laid out over ground the goal
connects to. The group's routes come from one Dijkstra out from the goal rather
than one A* each; each follower's route is that, then out along the flood to
its own spot. Spots fill from the far side back — far along the way the routes
actually arrive, not along the straight line from home — so nobody pushes
through the ones who got there first.

**Stuck is handled in layers.** A walker blocked by the ground slides along it
before re-routing, and re-routes at most three times without reaching a
waypoint, eight stalls per order in all, before it gives up. One held up in a
crowd waits up to 20 seconds per stall before that counts, and one stopped at
the edge of its own formation has arrived.

**Rendering is two instanced draws**, however many followers there are: the
ones near enough to see well, and the rest (see [Rendering](#rendering)). The core
keeps a packed instance buffer (position, heading, tribe, flags, and the
position and heading the last step began from — see [Smooth
motion](#smooth-motion)); the renderer
copies it out of linear memory once per frame and the GPU draws those of the
tribe that can be seen. The selection ring is part of the same mesh and collapses to a
degenerate point in the vertex shader when the follower is not selected, which
is cheaper than a second pipeline. A follower's role rides in the same flags
word, from bit 3 up (`kRoleShift`), and the vertex shader reads it: a warrior
is a shade stockier, with a bone-white headband and a dark club; a preacher is
tall and slight in a violet-shifted robe with a gold band and no club; a
firewarrior wears an ember-shifted robe, a soot band and a glowing staff. The
band and club are two more parts of that mesh that collapse the same way on
whoever does not carry them. A shift, not a new colour: the tribe still
reads first.

`core_nav_route` and `core_follower_route` copy a route — raw or smoothed, or
what a follower has left to walk — into a scratch buffer, for tests and for a
debug overlay later. They are a view: TypeScript never keeps a copy of a path.

### Cost

Measured by `npm run test:core` on a graph the size of the real one (3600 nodes,
~28000 links, against the default planet's 3458 and ~26000):

- A 60-follower order across the diagonal of the world: **5–7 ms** — one
  search covering the whole patch, a formation, and a string-pull with a line
  test the length of the world for every follower. It happens on a click, not
  per frame; on the real planet a typical order is 1–6 ms.
- Stepping 60 walking followers out of one stack: **~0.1 ms** per fixed step,
  20 times a second. On the real planet the HUD's `sim` slice stays at
  0.1–0.2 ms per frame with the whole village on the move.

So the simulation is not the constraint at this scale; the render side is one
extra draw call and a 2 KB buffer upload per frame. The HUD's fps line averages
those three slices over half a second (`sim` is `tick`, `game` is input/sculpt/
orders, `draw` is the CPU side of the WebGPU encode).

Most of an order is the line tests. Most of a step is the neighbour queries
and reading the ground under each follower, both linear in the population.

### Not done yet

- A narrow pass takes a crowd a while: they queue through it a few abreast.
  Across 90 random 60-follower orders on the default planet, about 99% stand
  in formation at the end and none are left walking, but the slowest order
  took nearly two minutes.
- String-pulled corners sit exactly on the obstacle's corner node, so a crowd
  converges on one point there; offsetting corners by the spacing would widen
  the stream.
- Avoidance is reactive (look ahead, step aside), not velocity-obstacle
  planning, so two crowds crossing still jostle where they meet.
- Followers are placeholder pawns in the placeholder tribe colours (blue,
  red, yellow, green); unique art comes later — a loaded glTF can already take
  the pawn's place without touching the simulation (see [Assets and
  audio](#assets-and-audio)), though a loaded model is a static mesh; the pawn is
  animated by its baked texture. A match
  uses blue and red (see [The match](#the-match)).

## Huts

The first game loop, as in the original: flatten a pad, drop a hut, send
people in, and the hut breeds more. One structure owns every building —
placement, kind, tribe, door, occupants, breeding, training and the nodes it
stands on. It lives in the C++ core next to the followers
(`cpp/src/huts.cpp`); TypeScript runs build mode, picks huts under the cursor
and draws them (`src/game/huts.ts`). There are two kinds, on the same site
and footprint rules: the dwelling described here (B); the training hut (T),
temple (Y) and fire hut (U) in [Wood, trees and warriors](#wood-trees-and-warriors);
the guard tower (I) in [Fighting](#fighting); and the boat yard (O) in
[Boats](#boats).

**A hut stands on a nav node, and its footprint is that node and its
neighbours.** Placing snaps to the node nearest the click. Every footprint
node has to be dry, and the footprint nodes plus sixteen samples of the
ground under the walls (on the wall and halfway in) may differ by no more than
0.0025 between highest and lowest — about 4% of the tallest terrain, so a
slope gentle enough to walk is still not a floor. A footprint may not overlap
or touch another hut's, which leaves at least one free node between two huts:
a lane to walk. On the default planet little land passes as it is, so most
huts start with the flatten brush: hold C and Shift and drag, and
the ground under the brush is pulled level with wherever the stroke began. It
is the core's `Terrain::flatten`, the sibling of `sculpt`, so builders and
spells in the core can use it too. A pad levels in a fraction of a second at default strength.

In build mode the brush disc becomes the hut's footprint — it reaches the
furthest footprint node, the same patch that has to be level and that the hut
will block — green where the core would build and red where it would not, with
a see-through ghost of the hut on the snapped node and the reason on the HUD
(water, too uneven, too close to another hut, not enough wood). The door
faces the camera. Placing never sculpts.

**Huts cost wood.** A tribe's first dwelling is free, so the opening village
can build before anyone has felled a tree; every one after costs 10 wood,
a training hut 15, a temple or fire hut 20, a guard tower 15 and a boat
yard 15 (`kHutRules` in `huts.hpp`). The core judges the price with the site: a site the
ground would take but the stockpile cannot pay for is refused, nothing is
spent, and the ghost shows red with the price on the HUD. A hut placed
unclaimed through the core (no tribe) is free. `core_huts_clear` gives the
free hut back.

**Huts block walking.** Once a hut stands, its footprint nodes are blocked in
`NavGrid`, and `walkable()` — which path search, string-pulling (`clear_line`)
and the loose ground test of every step all read — refuses them exactly as it
refuses water. A route to the far side goes round, a diagonal does not cut
the pad, and anyone walking when a hut goes up is routed again. A follower
standing on the pad when the hut appears is set down on the nearest free node.
Sculpting under a standing hut carries it with the ground; the footprint stays
blocked.

**Going in.** Right-click a hut with followers selected and the nearest
braves among them walk to it, as many as it has room for (three) once anyone
already on the way is counted. It is an ordinary group move to the hut's door, round the
pad, with the hut remembered on each follower, so formation and avoidance work
as they do for any order. A hut placed with B belongs to the player's tribe,
and only that tribe goes in (one placed unclaimed through the core belongs to
the first tribe sent to it). The shaman never goes in, and nor do trained
roles, except a warrior or firewarrior into a guard tower. A follower that comes
within reach — the ring of free nodes round the pad, and a body's width more —
goes inside: it leaves the follower set and becomes one of the hut's
occupants. One that stops short, or gets another order, drops the enter
order.

**Breeding.** A hut with people in it breeds one follower per 30
occupant-seconds — one birth every 30 seconds with one inside, every 10 with
three. Newborns step out of the door and stand there; separation spreads them
out. The occupants stay inside. The HUD's population line counts everyone,
outside and in.

**Coming out.** Right-click one of your own huts with nobody selected and
everyone inside steps back out of the door as braves (`core_hut_eject`),
the reverse of going in. They rejoin the follower set, so they stop when it
reaches `kMaxFollowers`; whoever does not fit stays inside. Emptying a
training hut lets the trainee out a brave again and puts the wood back.

**Rendering is one more instanced draw**: the core keeps a packed hut buffer
(position, heading, tribe, occupants, kind) beside the follower one. The roof
takes the owning tribe's colour, and the door glows once someone lives
there. Every kind is the same mesh drawn to its own width and height, in its
own walls and roof (`kindLook` in `hut.wgsl`): a training hut taller and
narrower in dark timber under slate; a temple broad and pale under gold, its
door burning white; a fire hut charred under an ember roof, its door red; a
guard tower a thin stone spire twice a dwelling's height; a boat yard low
and wide in brown timber. The ghost is one more instance on the end of that
buffer, drawn blended, with the kind being placed.

### Not done yet

- Sculpting under a hut moves it with the ground rather than damaging it.
- Paths go round a pad corner to corner; there is no corner offset or
  velocity-obstacle steering yet, so a crowd hugs the footprint.
- No upgrades.

## Wood, trees and warriors

The first match economy: a brave gathers, a hut breeds, a training hut
spends wood and a person to make someone who can fight. All of it is in the
core; TypeScript turns clicks into orders and draws the buffers.

**Wood is one number per tribe**, in the core's `Stockpile`
(`cpp/include/1inkulous/tribes.hpp`), shown on the HUD beside mana. It
starts at nothing. Only buildings spend it.

**Trees.** At match start the core scatters as many trees as the world asks
(`trees.scatter`; see [Worlds](#worlds)) over dry land above the shore — walkable nodes with no water next door — from the heights it
already owns (`TreeSet::spawn`, `cpp/src/trees.cpp`), keeping a node clear
round each, drawn from the match's generator so the same seed starts a match
the same way twice (see [Determinism and replays](#determinism-and-replays)). A tree is a point, not an obstacle, with a packed instance buffer of
its own (position, heading, size, chop progress) and one more instanced
draw. A hut raised over a tree clears it, and ground sculpted under the sea
drowns it; neither gives wood.

**Chopping.** Right-click a tree with braves selected and up to three of the
nearest walk to it, each to its own spot a spacing out round the trunk, with
the tree remembered on them the way a hut is. Within 0.05 of the trunk a
brave chops: four brave-seconds fell a tree, so three together take under
two. The tree leans over as the chop goes on, then leaves the set, and its 5
wood go to the tribe of whoever landed the last blow. Any other order drops
the chop; one that stops short drops it too. Warriors and the shaman do not
chop.

**Roles.** Every follower has one (`Role` in `followers.hpp`): brave (the
default), warrior, preacher or firewarrior. The shaman stays a flag on a
brave. A role changes only constants (`kRoleStats`):

| Role | Speed | Does | Reach | Notices enemies within |
| --- | --- | --- | --- | --- |
| Brave | 1 | chops, goes into huts | — | — |
| Warrior | 1.25 | strikes for 20 health a second | 0.04 | 0.14 |
| Preacher | 0.9 | talks an enemy brave or warrior over in 6 seconds | 0.07 | 0.12 |
| Firewarrior | 1.1 | shoots a bolt for 25 every 2 seconds | 0.11 | 0.16 |

Distances are radians on the planet; a spacing between two followers is
0.024.

**Training.** Send a brave into a training building while the tribe has the
wood for the kit. The wood is paid at the door, the brave is consumed, and a
little later someone else steps out. Each holds one at a time, and turns a
brave away while the tribe cannot pay.

| Building | Key | Costs | Makes | Kit | Takes |
| --- | --- | --- | --- | --- | --- |
| Training hut | `T` | 15 wood | a warrior | 5 wood | 8 s |
| Temple | `Y` | 20 wood | a preacher | 8 wood | 10 s |
| Fire hut | `U` | 20 wood | a firewarrior | 10 wood | 10 s |

Emptying one lets the trainee out a brave again and puts the kit's wood back.

**Combat**: see [Fighting](#fighting).

`npm run test:economy` checks all of it on the core alone — a forest planted
and replanted from a seed, a tree chopped by one brave and by three, the free
first hut and the refused second, an eject, a warrior trained and a kill —
and then the same orders through the game modules with synthetic clicks.

### Not done yet

- A brave fells one tree and stops; nobody looks for the next one, and the
  wood arrives without being carried home.
- No spies, super-warriors, boats or balloons; no vault of knowledge.
- Chopping and striking are animated by the follower's baked clips, chosen from
  where the follower stands; the game itself is still a timer and a removed
  instance.

## Fighting

All of it is in the core, every fixed step after everyone has moved: first
who goes after whom (`FollowerSet::engage`, `cpp/src/follower_engage.cpp`),
then the blows, bolts and sermons (`FollowerSet::fight`,
`cpp/src/follower_combat.cpp`), then the towers (`HutSet::guard`). Both run
on a neighbour index built at `kSeekReach` (0.16), the widest any role looks;
a native test holds every role's reach and aggro inside it.

**Engage and defend.** An idle warrior, preacher or firewarrior picks the
nearest enemy inside its aggro radius — nearest first, ties to the lowest id,
so it is deterministic — remembers where it stood, and goes after them,
re-routing every half second as they move and holding once within 80% of its
reach. A preacher only picks enemy braves and warriors, never a shaman, a
preacher or a firewarrior. Nobody chases further than 0.3 from where they
stood (`kEngageLeash`): past that, or once the target is dead, converted or
gone, they walk back. Braves, the shaman, anyone with a hut or a tree to go
to, and anyone walking a plain move order mind their own business.

**Retaliation.** A blow records who struck (`Damage::source_id`), and an idle
fighter answers its attacker first, even from beyond its aggro radius, within
the same leash.

**Attack-move.** Ctrl + right-click (or R + right-click) is
`core_follower_order_attack`: the selection walks there as for a move, but
its fighters take on whoever they meet, then pick up the march where they
left it. Braves in the selection just walk.

**Melee.** A warrior strikes the nearest enemy within 0.04 for 20 health a
second: five seconds to cut down someone alone, whatever their role. All the
blows of a step land together, and anyone at zero health is taken out of the
set.

**Conversion.** A preacher standing still beside an enemy brave or warrior
(within 0.07) talks to them; six seconds on, they change tribe, keeping their
role, and a `kConverted` event names who changed, the tribe they left
(`tribe`), the preacher (`source_id`, `source_tribe`) and the preacher's
place (the origin). A preacher who takes any blow loses the channel and
starts again. The timer and its target are in the state hash. Anyone chasing
someone who is now a friend stops.

**Firewarriors** shoot: hitscan, the nearest enemy within 0.11, 25 health
every two seconds. No projectile is simulated — the blow lands that step —
and a `kBolt` event carries the shooter as origin and the one hit as
direction, which the renderer turns into a streak of particles from one to
the other (`burstsForBolt` in `src/engine/particles.ts`; the particle
system's bursts gained an optional end point for it). Nothing per shot lives
in the simulation but the shooter's cooldown.

**Guard towers** (`I`, 15 wood) hold one warrior or firewarrior. Manned, a
tower shoots the nearest enemy within 0.2 for 15 every 2.5 seconds, its bolt
starting from the top of the tower; the garrison's role is kept, and comes
back out with them on an eject. A tower blocks its footprint like any hut and
rides the ground when it is sculpted.

**Events** (`events.hpp`): `kConverted` (7) and `kBolt` (8) join the step
events, and every event now has an origin, so `kStepEventFloats` is 15. The
game maps them to `converted` and `bolt` game events for the speakers (a
rising chime, a hiss; a tower's deeper) and the particles.

`test_engage.cpp` covers engaging and killing, the aggro edge, a brave who
never engages, the leash and the walk back, retaliation from beyond aggro, a
plain move against an attack-move, a conversion completing (and its event), a
preacher's choice of target, a struck preacher starting over, a firewarrior's
bolt and cooldown, a manned tower shooting and its garrison coming out, and
temple and fire hut training.

### Not done yet

- No formations: a group engages one by one, each on its nearest enemy.
- A convert stays where they were converted; nobody walks them home, so two
  tribes' preachers can trade the same brave back and forth until someone
  strikes one of the preachers.
- The HUD does not yet say who is in a tower; the garrison's role reaches the
  main thread (`hutGarrison`, `HUT_META.garrison` in a worker snapshot) but
  only the tests read it.

## The shaman and her spells

One special unit and four spells, and the spells only work because the world
already has live heights and a walkable graph.

**The shaman is a follower with a flag.** She spawns at the heart of her
tribe's village, before its braves, as that tribe's shaman: `kFlagShaman` in the instance buffer, drawn taller and in a pale robe
over her tribe colour. Everything else — selecting, box selection, move
orders, avoidance — is the follower code, unchanged. She never goes into a
hut. Ids shift as followers go inside, so the core looks her up by tribe
(`core_shaman`) instead of anyone keeping her number.

**Mana is one number per tribe.** Every fixed step each tribe gains
`population × 1` mana per second, counting followers outside and occupants
inside huts, up to 1000. The HUD shows the player's mana and current income.

**Every spell goes through one path.** A spell is an id (`Spell` in
`cpp/include/1inkulous/shaman.hpp`), and there are two calls:
`Shamans::check(spell, tribe, target)` says whether it would go ahead and, if
not, why; `Shamans::cast(spell, tribe, target)` runs the same check and, if it
passes, starts the cast. The player's keys reach them through
`core_spell_check` / `core_spell_cast`; the enemy tribe's AI calls the same
two from inside the core (see [The match](#the-match)). Each spell's cost,
range, cast time, cooldown and radius are one row of `kSpellRules`, not
anything the input code knows:

| Spell | Key | Mana | Radius | Cast | Cooldown | Does |
| --- | --- | --- | --- | --- | --- | --- |
| Land Bridge | `L` | 200 | 0.09 a stamp | 1s | 3s | Raises a strip along the great circle between two points |
| Blast | `X` | 200 | 0.1 | 1s | 4s | Raises a hill 0.02 high, the way the brush does, and throws everyone standing on it out past the rim |
| Flatten | `V` | 150 | 0.16 | 1s | 3s | Pulls the disc to the height at its centre: a pad `B` accepts, even for a click a little off it |
| Swamp | `M` | 250 | 0.12 | 1.5s | 5s | Drops the disc to sea level, so its nodes are water and routes go round |
| Lightning | `G` | 200 | 0.04 | 1s | 4s | Strikes one follower for 20 health, the warrior's damage number |

Every target must be within 0.3 of her (a few cells), and a bridge's both
ends. A cast takes its cast time: she stops where she stands and carries
`kFlagCasting` (her robe goes gold) while the disc pulses on the ground where
it will land, a ring closing in from the rim. A move order, a second cast or
being pushed out of range ends it early with nothing spent. When the time is
up the check runs again on the world as it is then — the ground may have
changed, the mana may have gone — and only if it still passes is the mana
spent, the cooldown started and the ground written, by the core, through
`Terrain::sculpt` and `Terrain::flatten`. No TypeScript runs to finish a
cast, the graph is never rebuilt, and the mesh picks the change up from the
dirty range at the end of the frame. A refused or cancelled cast spends
nothing and writes no height. The terrain edits have dry runs
(`Terrain::would_sculpt`, `would_flatten`), which is how a check tells
"nothing to do" without touching the ground.

What each spell asks of the target, in `Shamans::judge`:

- **Land Bridge**: at least one end ashore — dry, or within 0.1 of walkable
  land, in which case it is pulled onto that land so the bridge lands rather
  than stopping short (one end at sea is a pier; two are refused) — and the
  line must cross water, sampled a fraction of a cell at a time with the same
  weight rule routes use. It lands as stamps half a stamp apart along the
  line, each lifting its centre to the crest (0.01 above sea level) and doing
  nothing where the ground is already higher. The stamps stay readable for
  drawing and tests.
- **Blast**: something to raise, or someone to throw. Anyone inside the disc
  is set down a body's width past its rim, straight away from the centre, on
  that point if it can be stood on and on the nearest walkable node if not;
  anyone walking is routed again from there.
- **Flatten**: a centre above water (a pad at sea level is a swamp), and
  ground that is not level already.
- **Swamp**: ground that is not water already. A follower caught on it is set
  down on the nearest dry node and stops; anyone walking a route over it is
  routed round, or stopped if there is no longer a way.
- **Lightning**: a living follower within the target disc, including friendly
  followers and shamans, within the caster's range. The nearest to the aim
  point is struck (ties go to the lowest follower id). It reselects at landing, and fizzles without cost
  if nobody remains. Damage and deaths use the ordinary combat path.

While aiming, the cursor disc marks the spell's disc — a bridge's far end at
the strip's width — green where the core would cast it and red where it would
not. The HUD's spell row lists every spell's key, name and cost, the seconds
one has left to rest, a cast under way, and for the spell being aimed, the
go-ahead or the reason it is red (short of mana, out of range, nothing to do,
under water, still resting).

`npm run test:shaman` checks all of this twice. First on the core alone —
topology and a flat seed in, a moat dug with the core's sculpt, every spell
refused, started, landed and walked over, a cast cancelled by an order, by a
second cast and by being thrown out of range, one that runs out of mana
before it lands, and a held key bouncing off the cooldown — with no planet
module at all. Then through the game module: the keys, the clicks and drags,
the HUD row, a cancel, and the mesh matching the core after each cast.

### Not done yet

- The vault.
- Swarm, earthquake, erode, volcano, hypnotise, angel of death.
- Spells are sculpted earth like any other, so the brush can undo them, and
  followers standing on a bridge's path are lifted with the ground. Blast
  moves the people it throws in one step, not along an arc. Every spell also
  throws up particles where it lands (`burstsForLanding`, see "Spell effects" under the renderer);
  those are drawn, never simulated, so they change nothing in the state hash.
- Swamp does not spare huts: one standing in the disc keeps its footprint
  blocked on ground that is now water.
- No line-of-sight rule: a target in sight may be behind a hill.

## Fog of war

A tribe sees what is near its own people, huts and boats, remembers the ground
it has seen, and knows nothing of the rest. The core works this out
(`Visibility`, `cpp/src/visibility.cpp`), so every peer of a match agrees on
it.

**Two bitsets a tribe, over the nav graph's nodes**: *visible* now, and
*explored* ever. Every five steps (a quarter of a second) they are rebuilt:
each living follower, hut and boat floods out over the graph from the node
nearest it, as far as its `sight` in `content/catalog.json` — the shaman
0.24, a brave or preacher 0.22, a warrior 0.24, a firewarrior or boat 0.26, a
hut 0.22 and a guard tower 0.5. Hills block nothing. Both sets are in the
state hash and in snapshots.

**What it holds the players to.**

- A spell needs its target in sight, and a Land Bridge both its ends
  (`SpellResult::kFogged`: "nobody can see there — send a scout"). Blast and
  Lightning find no enemy their caster's tribe cannot see.
- A hut goes only on explored ground, and only explored trees can be chopped.
- The AI plays by the same rule. It goes after the enemy followers it can see,
  builds and forages on ground it knows, and with nobody in sight its idle
  fighters and preachers go out to the edge of the explored ground to look.
  Across water, its boats and Land Bridge make for land it has not reached.

**What the page does with it** (`src/game/fog.ts`). The core publishes a byte a
node per tribe — 0 never seen, 128 explored, 255 visible — read straight out
of linear memory (`core_visibility_ptr`), or from the worker's snapshot, which
carries the player's only. Enemy followers, huts and boats out of sight are
left out of the instance buffers and cannot be picked, and what they do there
is neither drawn nor heard. The bytes go to the GPU as an `r8unorm` texture
array, a layer to a cube face, eased over a few tenths of a second, and the planet, sea and tree
shaders darken by it (`lib/fog.wgsl`): explored ground out of sight to 45% of
its light, unexplored ground to 12%. The editor has no fog.

This is a fairness rule between players who run the game as written, not a
secret kept from them: in lockstep every page simulates the whole world.

## Boats

Land Bridge joins two coasts a strait apart; a boat crosses what no bridge
spans. The core owns them (`BoatSet`, `cpp/src/boats.cpp`), beside the
followers and huts; TypeScript picks, orders and draws them
(`src/game/boats.ts`).

**The sea is a second layer of the same graph.** `NavGrid` has one A* and
one string-puller, and both take a `NavLayer`: `kLand` accepts what a
follower walks (dry, unbuilt, a step's slope), `kSea` what a boat floats on.
A node is *open water* when it and every neighbour are wet — the sea is flat
at sea level, so that is what depth is — and *sailable* when it is open water
or one link off it, the shallow margin that lets a boat lie alongside a beach.
A Swamp's puddle or a two-cell creek has no open water in it and is not sea. A
diagonal step at sea needs the quad's other two corners wet, so a route never
cuts the tip of a headland. *Dockside* land is walkable ground with sailable
water next door: where people board and land. The land layer reads exactly
what it read before, so every land route is the route it was.

**A boat yard** (`O`, 15 wood) stands on the hut rules plus one: sailable
water within a Flatten's radius of the pad's edge (`kNoShore`, "a boat yard
stands on the shore, by open water"). Send a brave in and, after 10 seconds
and 12 wood, it launches a boat (`kVehicleRules` in the catalog: six aboard,
40 health, half as fast again as a brave walks) onto the water beside it, and the brave
walks back out. With no room on the water the boat waits, built.

**Boarding** is going into a hut by another door. Right-click a boat with
followers selected and the nearest of them (never the shaman) walk to the
dockside node nearest it, marked `Passage::kEmbarking`; within reach of the
boat while it is moored alongside, each leaves the follower set and becomes a
passenger, carried as what it was — role and health. **Sailing**: select the
boat (click it) and right-click. On the sea it sails there; on land it sails
to the water off the coast nearest the click and, on arriving, its passengers
step ashore as ordinary followers marked `Passage::kDisembarking` and walk up
the beach to where it was sent. Passengers count in their tribe's population.

**The ground can move under a boat.** A Blast, a Land Bridge or the brush
that lifts its water beaches it: it stops, its passengers step off onto the
nearest walkable ground (usually the very land that beached it, so no one is
left on water), and it floats again when water comes back. A landed party is
ordinary followers, so a Swamp or a sculpt under them does what it does to
anyone. Lightning strikes a boat as it strikes a follower; at no health it
sinks with everyone aboard.

**The AI ferries** (personality `ferry`, on by default; `gentle` never). When
no strait within Land Bridge's range of its land reaches the enemy (or it does
not bridge) and the sea joins the two coasts, it builds a yard on its own
coast, sends a brave in to launch a boat, puts a muster of idle fighters
aboard, sails them to the coast nearest the enemy shaman, lands them, and
brings the empty boat home. On a world a bridge can span it plays as it did.

**Everything decides the next step, so everything is hashed**: each boat's
pose, route, state, health and passengers, a follower's boat and passage, a
yard's shore reach and the `ferry` weight. Boats reach TypeScript the way
followers do — one packed instance buffer (16 floats: pose, heading, tribe,
state, the pose the step began from, passengers, health), at most `kMaxBoats`
(32) — and through the worker's snapshot in a region of their own.

**Drawing** is a third instanced mesh: a procedural hull with a mast, a sail
in the tribe's colour and the selection ring (`boatMesh.ts`, `boat.wgsl`),
drawn between the step's two poses by `step_alpha` like a follower
(`lib/pose.wgsl` is shared), at the water's radius, bobbing and rolling.
A boat under way leaves a wake on the GPU particles; a launch, landing or
sinking splashes; setting sail sounds a horn.

### Not done yet

- Balloons. Deferred: boats make every shipped world crossable, and a
  balloon is the same vehicle on a third layer (every node) once wanted.
- Boats do not fight each other or ram; only Lightning hurts one.
- A tower or firewarrior does not shoot at a boat.
- The AI ferries fighters only, one boatload at a time; it does not settle
  across the sea or send its shaman.

## The match

A world is played as a match: one tribe is the player's (tribe 0, blue), the
rest are the core's, up to four in all. Only the player's people can be
clicked or boxed into the selection; the HUD has a line for every rival — its
people, mana, wood, the AI's personality and what it did last. Where every
village stands and what it starts with is the world's business: see
[Worlds](#worlds).

**The AI is in the core** (`TribeAi`, `cpp/include/1inkulous/tribe_ai.hpp`),
and it does not run every 50 ms step: every couple of seconds (a
personality's `thinkSeconds`), for each tribe handed to it (`core_ai_enable`),
it does at most one thing, the first of the list below. It knows only what
its tribe has seen (see [Fog of war](#fog-of-war)): where the list says the
enemy, that is the nearest enemy shaman in sight, or failing that the nearest
enemy hut on explored ground.

1. If the shaman is idle and a spell is legal and useful, cast it. **Land
   Bridge** only when water cuts the tribe's warriors off from the enemy (or,
   with no enemy known, when they have nothing left to explore on foot): a
   flood fill from a warrior finds his landmass and one from the enemy finds
   theirs — both taking only the steps a route would — and the
   narrowest crossing between the two within the spell's range is the bridge.
   If she is out of range she first walks to its near end. If the tribe cannot
   pay, or has not unlocked the spell, she does neither. **Swamp**, else
   **Blast**, centred on the enemy with the most other enemies round them
   (the personality's `patch`, three by default) in her range, never with one
   of her own people or her huts in the disc.
2. If the wood allows and there are fewer huts (of every kind) than
   `hutCap`, build, the free first dwelling excepted: a training hut if there
   is none; then a temple if the personality wants `preachers` and has none;
   then a fire hut if it wants `firewarriors` and has none; then guard towers
   up to `towers`; otherwise a dwelling — on the nearest level site within
   `buildReach` of home, its door facing away from home so doorsteps stay
   clear of the village's lanes. With none level, she **Flattens** the
   nearest uneven site she can reach, clear of every hut, and the hut goes up
   on a later think.
3. If fewer braves are housed than the tribe keeps breeding (`settle`), send
   idle braves into a dwelling with room — one always stays out.
4. If braves are idle and trees stand within `forageReach` of home, send them
   to chop. One is kept back when a training building could take him.
5. If a training building has room and the wood allows, send a brave in: a
   temple while the tribe has fewer preachers than `preachers`, then a fire
   hut while it has fewer firewarriors than `firewarriors`, else a training
   hut for a warrior.
6. If a guard tower is empty, send an idle fighter at home into it, a
   firewarrior by choice.
7. If `defend` is on and an enemy is inside the village (within
   `buildReach` of home), attack-move the idle fighters at home onto the
   nearest one.
8. If preachers are idle, attack-move them at the nearest enemy brave or
   warrior in sight, or out to look for one, with up to `escort` idle fighters
   from home walking with them.
9. If the enemy is across water no bridge spans and the personality
   `ferry`s, cross by boat: build a boat yard on the coast, send a brave in
   to launch a boat, put a muster of idle fighters aboard, sail them to the
   coast nearest the enemy shaman and land them, and bring the empty boat
   home (see [Boats](#boats)).
10. If warriors or firewarriors are idle, attack-move them at the enemy, or
   with none known out to the edge of the explored ground: those already out
   in the field at once, those at home once there are `muster` of them. Every think resends the idle ones to where the
   enemy is now; on the way they take on whoever they meet (see
   [Fighting](#fighting)).

Every one of these is the call the player's input reaches: `Shamans::cast`,
`HutSet::place`, `HutSet::order_enter`, `TreeSet::order_chop`,
`FollowerSet::order_move`, `FollowerSet::order_attack`,
`BoatSet::order_board` and `BoatSet::order_sail`.

The new knobs default to off (`preachers`, `firewarriors` and `towers` 0,
`defend` false), so a default personality builds and trains what it always
did. It still plays a little differently from before this change, because
every follower now engages on its own: its warriors' march is an attack-move
that stops to fight what it meets, idle warriors at home answer raiders
without being told, and its huts' doors face outwards.

**A shaman can die** from warrior damage like anyone else. When she does, her
tribe has fallen (`core_shaman_fallen`): its people stop, drop out of the
selection and refuse orders. A scenario can set `rules.reincarnationSteps`:
after that many fixed steps she returns at the nearest owned hut to her
initial point, or at that point if there is no hut, and her tribe answers
orders again. Zero or omission makes death permanent. Saltmarsh uses 200 steps
(10 seconds at the default 50 ms step) and population or survival victory.

The core's match is over when all shamans are down and none can return
(`core_match_over`). The legacy `core_match_winner` remains available for ABI
compatibility but reports -1 under this rule; scenario outcomes name the
winner. Scenario rules can end the match earlier: conquest requires
every rival to be permanently down, survival requires the player's shaman
to stand at the target time, and population requires the target headcount.
A temporarily fallen player has not lost; a permanently fallen player has.
The return timer and its configuration are included in the state hash.

### Not done yet

- Balloons (see [Boats](#boats)).
- A dwelling is only filled by a personality that `settle`s; the others do
  not grow: braves become
  warriors until it runs out of braves or wood.
- Pathfinding for armies. Warriors walk as one ordinary group order.
- The AI does not bring its converts home, and does not pull a garrison out
  of a tower to attack.

## Worlds

The game boots from a **scenario file**: a whole world as JSON — the planet
and its ground, the forest, up to four tribes with where they start and what
they start with, and the rules of the match. The shipped ones are in
`public/worlds/`, one file each, with `index.json` naming the campaign. Nothing
in `src/game` lays a match out any more; `src/world/build.ts` builds whatever
the file says.

```
?                     the campaign's next world (the first, on a first visit)
?world=the-narrows    a shipped world by id
?random=1234          a world drawn from a seed: terrain, rivals and all
?editor               the world editor, on the world it would otherwise play
?draft                the editor's draft, played (its Play-test button)
?seed=7               any of the above with another match seed
```

### The format

Checked with a [valibot](https://valibot.dev) schema (`src/world/schema.ts`)
when a world loads, and by `npm run test:scenarios` for every shipped one. A
world that is wrong is refused with every problem and where it is
(`tribes[1].ai: ai must be one of steady, gentle, …`), including what no
schema can say: one shaman a tribe, the player as tribe 0, a height field the
length of its planet. Optional fields stay out of the parsed document — the
defaults live in the builder — so a file written back says no more than it
did.

| Field | What it is |
| --- | --- |
| `format`, `id`, `name`, `description`, `author` | `1`; a lower-case id (the file's name); what the menu and HUD show; the briefing |
| `seed` | The match seed: the scattered forest and every random choice the core makes |
| `planet.resolution`, `radius`, `maxHeight` | Quads a cube face edge, 4 to 96 (24 is about 3,500 nodes; multiples of 8 let far terrain drop detail); defaults 1 and 0.06 |
| `planet.terrain` | `{ "kind": "generated", "seed", …parameters }`, `{ "kind": "heights", "encoding": "f32-base64", "data" }` (every node's height, exactly), or `{ "kind": "flat", "height" }` |
| `trees` | `scatter` (how many, drawn from the seed), `groves` (trees each village is sure of nearby), `at` (each as `[x, y, z]` or `[x, y, z, size, turn]`) |
| `tribes[]` | `tribe` (colour slot 0–3), `name`, `control` (`player`, `ai`, `none`), `ai` (a personality, or one with weights changed), `home` (a direction or `"auto"`), `shaman`, `braves`, `warriors`, `preachers`, `firewarriors`, `units[]` (`{ role, at }`, role `brave`, `warrior`, `preacher`, `firewarrior` or `shaman`), `huts[]` (`{ kind, at?, door? }`, kind `dwelling`, `training`, `temple`, `fireHut` or `tower`), `wood`, `mana`, `spells` |
| `rules.victory` | Any of `{ "kind": "conquest" }`, `{ "kind": "survive", "seconds" }`, `{ "kind": "population", "count" }` |
| `rules.reincarnationSteps` | Whole fixed steps before a fallen shaman returns; `0` or omitted makes death permanent. Use a non-conquest victory when all shamans can return indefinitely |
| `rules.spells` | Per spell (`landBridge`, `blast`, `flatten`, `swamp`, `lightning`): `"now"`, `"never"`, or the population that unlocks it. A tribe's own `spells` override it |
| `rules.placement` | For `"auto"` homes: `apart` (fewest radians between villages), `walkable` (all on the first village's landmass, the default) or `separate` (each on a landmass of its own) |

Directions are from the planet's centre and need not be unit length. The
canonical text (`stringifyScenario`, `src/world/format.ts`) puts keys in the
schema's order and anything short on one line, so files diff cleanly.

### Building a world

`buildWorld` lays a scenario onto a fresh core in one fixed order, which is
part of what a world is: the match seed; the planet and its ground; every
tribe's home (given, or for `"auto"` the flattest inland ground far enough
from the others, judged before anything is levelled); the huts, each on a pad
levelled for it unless the ground is given exactly (a site is judged before it
is levelled, so one passed over leaves the ground alone); the forest; the
people, the shaman first and the rest spread over walkable ground round home;
each tribe's wood, mana, unlocks and AI weights; **the match seed again**, so
the match starts from the same random state however the world was built; and
in play, the AI switched on.

Every direction the builder works out is rounded to six places before the
core sees it, and every one it was given is passed as given. So `baked` — the
scenario again with every home, hut, person and tree written in where it
ended up, nothing left to `"auto"` or chance, scattered trees with the size and
lean the core drew (`core_tree_size`, `core_tree_turn`, planted back by
`core_tree_plant`) — builds the *same* world, to the state hash. That is what
the editor works on.

### Procedural ground

A generated world's ground is made in the core (`cpp/src/worldgen.cpp`,
`core_terrain_generate`), not uploaded: a seed and a few numbers in, one
height per node out, from a generator of its own so the match's random state
is untouched. Layered 3D simplex noise on the sphere (no seams, no poles),
domain-warped, over `continents` seeded plateaus of `continentSize` radians;
the sea is put wherever it leaves exactly `land` of the nodes dry. A second
field of the same octaves — part ridged noise (`ridges`) — says how high the
land stands, rising from a walkable shore above the drawn sea; `relief` (in
quarter steps) shapes it and `peak` caps it, and `smoothing` takes the
one-node islands out of the coast and the steps out of the hills. A replay of
a generated world carries the parameters, not the heights.

### The campaign

`index.json` lists the campaign — *The Long Tide* — and what each world
teaches:

| World | Teaches | Against |
| --- | --- | --- |
| Ember Shoal | Wood, huts and warriors. Blast unlocks at 22 people; win by conquest or by holding out ten minutes | the Reedfolk (gentle) |
| Temple Reach | Conversion: you start with a temple and two preachers, and win by growing to thirty, by birth or by persuasion. The rival preaches too, and keeps a guard tower | the Stonewatch (gentle) |
| The Narrows | Land Bridge: two continents across a strait, each village on its own | the Cinder Clan (steady) |
| The Wide Water | Boats: two continents across a sea no bridge spans; build a yard and ferry warriors over | the Tidewardens (admiral) |
| Saltmarsh | Spells that unlock as you grow: Swamp and Lightning at 24 people, for both sides; or win by growing to 50 | the Mirewalkers (raider) |
| Three Fires | Three tribes and every spell | the Stonebinders (builder) and the Ashen Host (warlord) |

The names, places and story are this game's own. Progress — the worlds won —
is kept in `localStorage` (`1inkulous.campaign.v1`), guarded like the sound
settings: storage that throws or holds nonsense starts the campaign afresh
rather than failing. A world opens once the one before it is won; the menu
(`P`) lists them, with a random world, a world file and the editor beside.
Every shipped world is played to the end with the core on every side by
`npm run test:scenarios`, so a change that leaves one unfinishable fails CI.

### AI personalities

A personality is the fourteen weights of `inkulous::AiPersonality`, handed in by
`core_ai_configure` (`src/world/personalities.ts`); the core decides nothing
by name, and an unconfigured tribe plays as the AI always did.

| Personality | Thinks every | Huts | Casts at | Musters | Breeds | Bridges | Preachers | Firewarriors | Towers | Escort | Defends | Ferries |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `gentle` | 4 s | 5 | never | 4 | 1 | no | 2 | 0 | 1 | 1 | yes | no |
| `steady` | 2 s | 4 | 3 | 1 | 0 | yes | 0 | 0 | 0 | 2 | no | yes |
| `builder` | 2 s | 6 | 4 | 5 | 3 | yes | 0 | 0 | 0 | 2 | no | yes |
| `raider` | 1.5 s | 4 | 2 | 2 | 2 | yes | 0 | 3 | 0 | 2 | no | yes |
| `warlord` | 1 s | 6 | 2 | 4 | 3 | yes | 2 | 3 | 2 | 3 | yes | yes |
| `admiral` | 1.5 s | 5 | 3 | 6 | 2 | no | 0 | 0 | 0 | 2 | no | yes |

So the gentle talks rather than fights, the raider shoots first, and the
warlord fields everything; the admiral never bridges, and takes six to sea. `steady` and `builder` keep the defaults, under
which the AI builds and trains what it did before. The gentle's and raider's
hut caps went up by the buildings they now want, since the cap counts every
kind.

A world can name one (`"ai": "raider"`) or change some weights
(`"ai": { "personality": "builder", "muster": 3 }`).

### Spell progression

`core_spell_set_unlock(tribe, spell, at)`: every spell starts unlocked; `0`
unlocks one now, `-1` locks it for the match, and a positive number locks it
until the tribe's population first reaches that many (counted each step, as
mana is), after which it stays. A locked spell is refused with result 12
(`SpellResult.locked`), for the AI exactly as for the player; the HUD's spell
row shows the lock and the population it opens at.

### The world editor

`?editor` opens the world as its baked document; every change is a new
document built again on the same planet by the same builder, so what it shows
is what the file will load as. Hold `C` to sculpt as in play (the ground is
saved as an exact height field when the stroke ends); click to place the
chosen tool for the chosen tribe — brave, warrior, preacher, firewarrior,
shaman (a second moves the first), dwelling, training hut, temple, fire hut,
guard tower, tree — or to erase whatever stands nearest.
The panel holds the world's name, id, seed and briefing; the generator's
parameters (Generate replaces sculpted ground); every tribe — who plays it,
its personality, wood and mana — and adding or removing one; the ways to win
and every spell's unlock; and Export (downloads `<id>.json`), Import and
Play-test (plays the draft in this tab; the end of the match offers the way
back). The document operations are plain functions (`src/editor/document.ts`);
`test:scenarios` puts a world through every one of them, then export → import
→ export, and checks the text is the same to the byte and builds the world
the editor showed to the state hash.

### Not done yet

- Spies, super-warriors and the other roles past these four.
- A match between people plays only a shipped world or a seed: the editor's
  draft is not sent to the others.
- Resizing a planet in the editor: a world of another resolution is a new
  page (Import does that for you).
- The editor has no undo; Export often.

## Design notes

The brainstorming conversation that started the project:


I have an idea for a new game - 1inkulous - we remake populous-3 in a web wasm webgpu context redoing all of the graphics/sounds/animations as like a clone :)

That sounds like an incredible project! Populous: The Beginning (Populous 3) is an absolute classic, and bringing that unique spherical-world RTS gameplay into the modern era is a fantastic concept.

Rebuilding it for the browser is highly ambitious but entirely feasible with today's web technologies. Here is a breakdown of why your tech stack is a great fit, along with a few major challenges you will want to prepare for.

Why Your Tech Stack is Perfect
WebGPU: This is the real game-changer here. The original game relied heavily on real-time terrain deformation (raising/lowering land, volcanoes, earthquakes). WebGPU's compute shaders will allow you to handle complex terrain mesh updates and massive particle systems for spells with incredible efficiency directly in the browser.

WebAssembly (WASM): RTS games are CPU-intensive. You have to handle pathfinding for hundreds of followers, enemy AI, and constant state updates. Writing your core logic in a performance-heavy language (like C++, Rust, or Zig) and compiling to WASM will give you the near-native performance you need to keep the simulation running smoothly at 60+ FPS.

The Asset Overhaul (Graphics, Sounds, Animations)
Redoing all the assets is arguably the most labor-intensive part of a clone, but it gives you total creative freedom.

Visual Style: You can decide whether to keep the charming, low-poly, chunky aesthetic of the 1998 original but with modern lighting (PBR materials, dynamic shadows), or go for a completely high-fidelity, realistic look.

Animations: Modern skeletal animation blending will make the followers and shamans look much more lifelike when transitioning between chopping wood, praying, and fighting.

Key Challenges to Anticipate
Spherical Mathematics: The defining feature of Populous 3 is playing on a globe. Pathfinding (A*), line-of-sight calculations, and grid-based building placement are notoriously difficult on a sphere compared to a flat plane. You will likely need to implement an icosphere or a subdivided cube-sphere logic.

Intellectual Property (IP): Since Electronic Arts (EA) owns the Populous IP, you will need to make sure "1inkulous" is a spiritual successor rather than a 1:1 direct rip-off. You can recreate the mechanics, but you must create 100% original art, sound, lore, and names to stay legally safe.

The Shaman's AI: Coding the enemy Shamans to intelligently build bases, gather mana, and strategically cast spells against the player is a complex AI programming challenge.

It is a massive undertaking, but the god-game genre is ripe for a web-based revival. What programming language or framework are you thinking of using for the core logic before compiling it down to WASM (e.g., Rust with Bevy, C++ with Emscripten, or something else)?

ok. i would want to keep faithful to the game's maps/scale/mechanics for fans of the original. ideas about the name?

Staying hyper-faithful to the original scale and mechanics is exactly what the Populous: The Beginning community wants. The "Retro HD" treatment — modern engine, identical gameplay — is highly successful for classic RTS games.

Just a quick word of caution: while game mechanics cannot be copyrighted, level layouts and specific character designs can be. If you recreate the original 25 solar system maps 1:1, you risk a cease-and-desist from EA. You can keep the feel and scale identical, but you should scramble the exact topography just enough to be legally distinct.

Regarding the name, "1inkulous" is a fun working title, but for a public release, you want something that evokes the nostalgic feel of the original without triggering trademark algorithms.

Here are a few naming angles that signal to fans exactly what the game is, while keeping you legally safe:

The "Synonym" Approach
These names play on the word "Populous" (meaning heavily populated) but use different words, winking at the fans.

Multitude

The Populace

Myriad: The Beginning

Legion's Dawn

The Shaman & Tribe Focus
Populous 3 broke away from the traditional "God Game" by putting a physical Shaman on the battlefield. These names lean into that core mechanic.

Shaman's Path

The Matriarch

Mana Sphere

Tribal Genesis

The World & Shape Focus
The most iconic part of the game was the wrapping spherical planets. These names highlight the unique map structure.

Firmament

Aetheria

Orbitus RTS

Hemisphere

If you want to keep your "1ink" branding, you could use a subtitle structure like 1ink presents: Firmament or Multitude (A 1ink Engine Game).

Want to brainstorm how to handle the spherical map mathematics in WASM?

Yes

how to start up the first repo structure to use probably js and ts with npm and then add c++ later

Setting up the repository correctly from day one is crucial, especially when you are planning a hybrid architecture where TypeScript handles the rendering (WebGPU) and UI, while C++ eventually handles the heavy simulation logic (WASM).

The best tool for this modern web stack is Vite. It is incredibly fast, supports TypeScript natively, and has excellent plugins for handling WebAssembly when you are ready to introduce C++.

Here is a step-by-step guide to laying the foundation for your engine.

1. Initialize the Project
Open your terminal and use npm with Vite to scaffold a vanilla TypeScript project.

Bash
npm create vite@latest 1inkulous -- --template vanilla-ts
cd 1inkulous
npm install
2. The Ideal Hybrid Directory Structure
Once Vite generates the base files, you will want to restructure it to prepare for a game engine scale. Create the folders so your project looks like this:

Plaintext
1inkulous/
├── public/              # Static files served directly (not bundled)
│   ├── models/          # 3D meshes
│   ├── textures/        # Albedo, normal maps, etc.
│   └── audio/           # Sound effects and music
├── src/                 # TypeScript Frontend & WebGPU
│   ├── engine/          # WebGPU initialization, shaders, pipelines
│   ├── game/            # Game state sync (talking to WASM later)
│   ├── ui/              # HTML/CSS HUD and Menus
│   ├── input/           # Mouse, keyboard, and camera controls
│   └── main.ts          # Main entry point
├── cpp/                 # 🚀 Your C++ Core (Staging for later)
│   ├── src/             # C++ source (pathfinding, AI, sphere math)
│   ├── include/         # C++ headers
│   └── CMakeLists.txt   # Build config (for Emscripten later)
├── index.html           # Main HTML canvas container
├── package.json         # NPM dependencies and scripts
├── tsconfig.json        # TypeScript configuration
├── tsconfig.scripts.json # the same, plus scripts/**/*.ts and Node's types (`npm run test:types`)
└── vite.config.ts       # Bundler config (you will add WASM support here)
3. Why This Structure Works
Strict Separation of Concerns: By isolating src/ (TypeScript) and cpp/ (C++), you prevent the two ecosystems from getting tangled. The browser handles what it does best (graphics, input, audio), and C++ handles what it does best (raw CPU number-crunching).

The WASM Bridge: When you are ready to write C++, you will use Emscripten (emcc). Emscripten will compile the code in your cpp/ folder and output a .wasm binary file and a .js "glue" file. You will instruct Emscripten to drop those built files directly into your public/ or src/ directory, where your TypeScript code can fetch and instantiate them.

Vite Configuration: You will eventually create a vite.config.ts file in the root. When the time comes, you can easily add plugins like vite-plugin-wasm to handle the asynchronous loading of your C++ module.

This gives you a clean sandbox to start building out your WebGPU triangle-rendering today, with a clear home for your C++ logic tomorrow.
