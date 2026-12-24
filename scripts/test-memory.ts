/**
 * The core's linear memory is sized, not left to grow. Growing it is not free:
 * it replaces every typed-array view over the heap (the instance buffers the
 * renderer reads each frame) and can stall a frame while the browser copies.
 * So the opening village, and the worst a match can ask of the planet — a full
 * tribe, as many huts as will stand and a full fleet, all of them sent across
 * the world —
 * must fit in the heap the module starts with.
 *
 * It also reports how much heap that actually took, which is the number
 * INITIAL_MEMORY is sized from (cpp/CMakeLists.txt): build with a small
 * -DCORE_INITIAL_MEMORY plus linear growth and the final size is the footprint.
 *
 * And it holds the other half of the bargain: the module declares a ceiling, so
 * a leak aborts instead of growing without limit.
 *
 * Run: npm run test:memory   (after npm run build:wasm)
 */
import type { Vec3 } from '../src/engine/math.ts'
import { createGame } from '../src/game/game.ts'
import { openingWorld } from './worlds.ts'
import { createPlanet } from '../src/game/planet.ts'
import { createTerrain } from '../src/game/terrain.ts'
import { createSimulation, type Simulation } from '../src/sim/simulation.ts'
import { MAX_BOATS, MAX_FOLLOWERS, MAX_HUTS } from '../src/wasm/core-limits.ts'
import { coreDir } from './core-dir.mjs'
import { readMemoryLimitsFile } from './wasm-memory.mjs'
import { nth, triple } from './lib/nth.ts'
import { check, finish } from './lib/check.ts'

const MB = 1024 * 1024
const megabytes = (bytes: number) => `${(bytes / MB).toFixed(2)}MB`

/**
 * A watch on the heap. Growing linear memory detaches the old ArrayBuffer and
 * installs a new one, so identity is a complete test for "did it grow".
 */
function watchHeap(simulation: Simulation) {
  const initial = simulation.module.HEAPU8.buffer
  const initialBytes = initial.byteLength
  return {
    initialBytes,
    grew: () => simulation.module.HEAPU8.buffer !== initial,
    bytes: () => simulation.module.HEAPU8.byteLength,
  }
}

const normalize = (v: Vec3): Vec3 => {
  const length = Math.hypot(...triple(v))
  return [v[0] / length, v[1] / length, v[2] / length]
}

function runSeconds(simulation: Simulation, seconds: number): void {
  for (let i = 0; i < seconds * 20; i += 1) simulation.tick(50)
}

function selectAll(simulation: Simulation): void {
  for (let id = 0; id < simulation.followerCount; id += 1) {
    simulation.setFollowerSelected(id, true)
  }
}

// --- what the binary declares --------------------------------------------

{
  const limits = readMemoryLimitsFile(`${coreDir()}/core.wasm`)
  check('the module declares its memory', limits !== null)
  check('and a ceiling, so a leak aborts instead of growing the tab',
    limits?.maximumBytes != null && limits.maximumBytes <= 256 * MB,
    limits ? `${megabytes(limits.initialBytes)} initial, ${limits.maximumBytes === null ? 'no maximum' : megabytes(limits.maximumBytes) + ' maximum'}` : '')
}

// --- the opening village --------------------------------------------------

{
  const simulation = await createSimulation()
  const heap = watchHeap(simulation)
  const game = createGame(simulation, { scenario: openingWorld() })

  check('the opening village is on the planet',
    game.followers.count > 0 && simulation.navReady,
    `${game.followers.count} followers, ${game.huts.count} huts`)

  // Send everyone across the island to the rival village, sculpt under
  // them, and let it play out.
  selectAll(simulation)
  const home = game.match.playerHome ?? ([0, 0, 1] as Vec3)
  const away = game.match.tribes.find((tribe) => tribe.tribe !== game.match.playerTribe)?.home ??
    normalize([-home[0], -home[1], -home[2]])
  const routed = simulation.orderFollowerMove(away)
  game.terrain.sculpt(home, 0.12, 0.01)
  game.terrain.flatten(away, 0.1, 0.01, 0.01)
  runSeconds(simulation, 30)
  game.terrain.syncMesh()

  check('the whole tribe took the order', routed > 0, `${routed} routed`)
  check('the opening village never grows the heap', !heap.grew(),
    `${megabytes(heap.initialBytes)} initial, ${megabytes(heap.bytes())} after 30s`)
}

// --- the worst case ---------------------------------------------------------

/**
 * A full tribe and as many huts as the planet takes, all ordered across the
 * world. The default planet is too small to hold kMaxHuts (the footprints run
 * out of land first), so a planet at twice its resolution covers the ceiling.
 */
async function fillToTheCaps(resolution: number, label: string, wantAllHuts: boolean) {
  const simulation = await createSimulation()
  const heap = watchHeap(simulation)
  const planet = createPlanet({ resolution })
  const terrain = createTerrain(planet, simulation)
  const { graph } = terrain

  // Land nodes, spread out: where followers stand and huts could go. And the
  // sea, where the fleet goes.
  const land: Vec3[] = []
  const sea: Vec3[] = []
  const heights = simulation.navHeights()
  for (let node = 0; node < graph.nodeCount; node += 1) {
    if (nth(heights, node) > 0) {
      land.push(triple(graph.directions, node * 3))
    } else {
      sea.push(triple(graph.directions, node * 3))
    }
  }
  check(`${label}: there is land to fill`, land.length > MAX_HUTS, `${land.length} land nodes`)

  // Level the ground first, so the hut sites are not refused for slope.
  for (const direction of land) {
    terrain.flatten(direction, 0.06, planet.maxHeight * 0.1, planet.maxHeight)
  }
  terrain.syncMesh()

  // Wood enough for every hut: this is about the heap, not the economy.
  for (let tribe = 0; tribe < 4; tribe += 1) simulation.setWood(tribe, 1_000_000)
  let huts = 0
  for (let i = 0; i < land.length && huts < MAX_HUTS; i += 1) {
    if (simulation.placeHut(nth(land, i), nth(land, (i + 1) % land.length), i % 4) >= 0) huts += 1
  }
  check(`${label}: huts fill ${wantAllHuts ? 'to the ceiling' : 'the land'}`,
    simulation.hutCount === huts && (wantAllHuts ? huts === MAX_HUTS : huts > 0),
    `${huts} of ${MAX_HUTS}`)

  for (let i = 0; simulation.followerCount < MAX_FOLLOWERS; i += 1) {
    if (simulation.spawnFollower(nth(land, (i * 7) % land.length), i % 4) < 0) break
  }
  check(`${label}: the tribe fills to the ceiling`, simulation.followerCount === MAX_FOLLOWERS,
    `${simulation.followerCount} followers`)

  // kMaxBoats, every one sent to the far side of the sea from where it lies.
  for (let i = 0; i < sea.length && simulation.boatCount < MAX_BOATS; i += 1) {
    simulation.spawnBoat(nth(sea, (i * 37) % sea.length), i % 4)
  }
  check(`${label}: the fleet fills to the ceiling`, simulation.boatCount === MAX_BOATS,
    `${simulation.boatCount} of ${MAX_BOATS} boats`)
  let sailing = 0
  for (let id = 0; id < simulation.boatCount; id += 1) {
    const at = simulation.boatInstances().subarray(id * simulation.boatInstanceFloats, id * simulation.boatInstanceFloats + 3)
    // The furthest water it can reach: a sea may be cut off from the rest.
    const away = sea
      .map((point) => ({ point, near: point[0] * at[0]! + point[1] * at[1]! + point[2] * at[2]! }))
      .sort((p, q) => p.near - q.near)
    for (let k = 0; k < away.length; k += Math.max(1, Math.floor(away.length / 64))) {
      if (simulation.orderSailBoat(id, away[k]!.point)) {
        sailing += 1
        break
      }
    }
  }

  // One search each for the whole tribe, then the long steady state.
  selectAll(simulation)
  const [farX, farY, farZ] = nth(land, Math.floor(land.length / 2))
  const routed = simulation.orderFollowerMove(normalize([-farX, -farY, -farZ]))
  runSeconds(simulation, 20)

  check(`${label}: the fleet sails`, sailing > simulation.boatCount / 2, `${sailing} of ${simulation.boatCount} under way`)

  check(`${label}: a full tribe routes`, routed > 0, `${routed} of ${simulation.followerCount}`)
  check(`${label}: never grows the heap`, !heap.grew(),
    `${megabytes(heap.initialBytes)} initial, ${megabytes(heap.bytes())} after`)
}

await fillToTheCaps(24, 'default planet', false)
await fillToTheCaps(48, 'twice the resolution', true)
// The largest a world file may ask for (src/world/schema.ts).
await fillToTheCaps(96, 'the largest planet', true)

finish('memory')
