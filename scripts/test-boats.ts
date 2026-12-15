/**
 * Boats, from the TypeScript side: what the player clicks and what they see
 * and hear. The core's own rules — the sea layer, boarding, landing, beaching,
 * sinking and the AI's ferry — are its doctests (cpp/tests/test_boats.cpp,
 * cpp/tests/test_sea.cpp) and test:ai's Wide Water matches; this holds the
 * glue to them:
 *
 *   picking a boat under the cursor, and not one behind the planet;
 *   right-clicking a boat with followers selected boards them, a left-click
 *   selects one of the player's boats (and only the player's), a right-click
 *   then sails it — across the sea, or to a coast to land the party;
 *   the HUD's boat line, the boat yard on the build menu and its site message;
 *   the sounds boat events make; the mesh facing outward.
 *
 * Run: npm run test:boats   (after npm run build:wasm)
 */
import { createPlanetMesh } from '../src/engine/mesh/cubeSphere.ts'
import { BOAT_PART_SAIL, BOAT_VERTEX_FLOATS, createBoatMesh } from '../src/engine/mesh/boatMesh.ts'
import { mat4LookAt, type Vec3 } from '../src/engine/math.ts'
import { screenRay, worldToNdc, type RayCamera } from '../src/engine/picking.ts'
import { BOAT_SELECTED, boatIdUnderRay, createBoats } from '../src/game/boats.ts'
import type { GameEvent } from '../src/game/gameEvents.ts'
import { siteProblem } from '../src/game/huts.ts'
import { buildNavGraph } from '../src/game/navGraph.ts'
import { createPlanet } from '../src/game/planet.ts'
import { MAX_WALKABLE_SLOPE } from '../src/game/terrain.ts'
import { soundForEvent } from '../src/audio/events.ts'
import type { InputSnapshot, PointerClick, PointerSnapshot } from '../src/input/input.ts'
import { BOAT_INSTANCE, BoatState, Passage } from '../src/sim/boat.ts'
import { HutSite } from '../src/sim/hutSite.ts'
import { Role, createSimulation } from '../src/sim/simulation.ts'
import { boatLine, hutLine } from '../src/ui/hud.ts'
import { CANVAS_ASPECT } from '../src/viewport.ts'
import { check, finish } from './lib/check.ts'

const normalize = (v: Vec3): Vec3 => {
  const length = Math.hypot(v[0], v[1], v[2])
  return [v[0] / length, v[1] / length, v[2] / length]
}
const scale = (v: Vec3, s: number): Vec3 => [v[0] * s, v[1] * s, v[2] * s]
/** On the meridian through +z, `polar` radians from the north pole. */
const meridian = (polar: number): Vec3 => [0, Math.cos(polar), Math.sin(polar)]
const polarOf = (v: ArrayLike<number>) => Math.acos(Math.max(-1, Math.min(1, v[1]! / Math.hypot(v[0]!, v[1]!, v[2]!))))

const cameraAt = (eye: Vec3): RayCamera => ({
  eye,
  viewMatrix: mat4LookAt(eye, [0, 0, 0], Math.abs(eye[1]) > 0.9 * Math.hypot(...eye) ? [0, 0, 1] : [0, 1, 0]),
  fovY: Math.PI / 4,
})

// --- picking -----------------------------------------------------------------

{
  const stride = 16
  const LENGTH = 0.05
  const instances = new Float32Array(3 * stride)
  instances.set([0, 0, 1], 0)
  instances.set([0, 0, -1], stride)
  instances.set([0.3, 0, 0.954], stride * 2)
  const eye: Vec3 = [0, 0, 6]
  const camera = cameraAt(eye)
  check('a ray through a boat picks it, not the one behind the planet',
    boatIdUnderRay(instances, stride, screenRay(camera, 0, 0, CANVAS_ASPECT), eye, LENGTH) === 0)
  const side = worldToNdc(camera, [0.3, 0, 0.954], CANVAS_ASPECT)!
  check('a ray at the side boat picks that one',
    boatIdUnderRay(instances, stride, screenRay(camera, side.x, side.y, CANVAS_ASPECT), eye, LENGTH) === 2)
  const miss = worldToNdc(camera, [0.15, 0, 0.99], CANVAS_ASPECT)!
  check('open water between them picks nothing',
    boatIdUnderRay(instances, stride, screenRay(camera, miss.x, miss.y, CANVAS_ASPECT), eye, LENGTH) === -1)
}

// --- the HUD, the build menu and the sounds -------------------------------------

{
  check('no boats, no boat line', boatLine({ count: 0, selected: -1, notice: null }) === '')
  check('boats and none selected: how to command one',
    boatLine({ count: 2, selected: -1, notice: null }).startsWith('2 boats · click one'))
  check('one selected: how to sail it', boatLine({ count: 1, selected: 0, notice: null }).includes('right-click the sea'))
  check('a notice wins', boatLine({ count: 1, selected: 0, notice: '3 boarding' }) === '3 boarding')
  const menu = hutLine({
    building: false, buildKind: null, dwellingCost: 0, trainingCost: 15, costs: [0, 15, 20, 20, 25, 15],
    ghost: null, count: 1, housedCount: 0, capacity: 3, population: 10, notice: null,
  })
  check('the build menu offers the boat yard on O', menu.includes('O boat yard (15 wood)'), menu)
  check('a yard away from the sea says so', siteProblem(HutSite.noShore).includes('shore'), siteProblem(HutSite.noShore))

  const at: Vec3 = [0, 0, 1]
  const sound = (what: 'launched' | 'sailed' | 'landed' | 'sunk') =>
    soundForEvent({ type: 'boat', what, position: at, tribe: 0 } satisfies GameEvent)
  check('a boat setting sail sounds its horn, where it is', sound('sailed')?.sound === 'horn' && sound('sailed')?.at === at)
  check('a launch and a landing splash', sound('launched')?.sound === 'splash' && sound('landed')?.sound === 'splash')
  check('and one going down splashes lower and louder',
    sound('sunk')?.sound === 'splash' && (sound('sunk')?.options?.pitch ?? 1) < 1 && (sound('sunk')?.options?.gain ?? 1) > 1)
}

// --- the mesh --------------------------------------------------------------------

{
  const mesh = createBoatMesh({ length: 0.05, beam: 0.02 })
  const data = mesh.vertexData
  let inward = 0
  let sail = 0
  for (let v = 0; v < mesh.vertexCount; v += 3) {
    const at = v * BOAT_VERTEX_FLOATS
    const part = data[at + 6]!
    if (part === BOAT_PART_SAIL) {
      sail += 1
      continue
    }
    if (part !== 0) continue
    const centre = [0, 1, 2].map((k) => (data[at + k]! + data[at + 7 + k]! + data[at + 14 + k]!) / 3)
    const normal = [data[at + 3]!, data[at + 4]!, data[at + 5]!]
    const area = Math.hypot(
      (data[at + 8]! - data[at + 1]!) * (data[at + 16]! - data[at + 2]!) - (data[at + 9]! - data[at + 2]!) * (data[at + 15]! - data[at + 1]!),
      (data[at + 9]! - data[at + 2]!) * (data[at + 14]! - data[at]!) - (data[at + 7]! - data[at]!) * (data[at + 16]! - data[at + 2]!),
      (data[at + 7]! - data[at]!) * (data[at + 15]! - data[at + 1]!) - (data[at + 8]! - data[at + 1]!) * (data[at + 14]! - data[at]!),
    )
    // The hull's middle is about the waterline at the keel's middle.
    if (area > 1e-12 && centre[0]! * normal[0]! + centre[1]! * normal[1]! + centre[2]! * normal[2]! < 0) inward += 1
  }
  check('the hull faces outward, every face of it', inward === 0, `${inward} inward of ${mesh.triangleCount}`)
  check('and it has a sail', sail > 0, `${mesh.triangleCount} triangles, ${sail} of them sail`)
}

// --- clicks, against the real core ------------------------------------------------

{
  // Two polar continents with an ocean between, wider than a Land Bridge.
  const RADIUS = 1
  const MAX_HEIGHT = 0.06
  const LAND = MAX_HEIGHT / 3
  const graph = buildNavGraph(createPlanetMesh({ resolution: 24, radius: RADIUS }))
  const heights = new Float32Array(graph.nodeCount)
  for (let node = 0; node < graph.nodeCount; node += 1) {
    const polar = polarOf(graph.directions.subarray(node * 3, node * 3 + 3))
    heights[node] = polar < 0.6 || polar > Math.PI - 0.6 ? LAND : 0
  }
  const sim = await createSimulation()
  sim.uploadNavGraph(graph, heights, { planetRadius: RADIUS, maxSlope: MAX_WALKABLE_SLOPE, maxHeight: MAX_HEIGHT })
  const run = (seconds: number, until: () => boolean = () => false) => {
    for (let i = 0; i < seconds * 20 && !until(); i += 1) sim.runSteps(1)
  }

  const planet = createPlanet({ resolution: 24, terrain: 'flat', radius: RADIUS })
  const boats = createBoats(planet, sim, { playerTribe: () => 0 })
  check('a boat is about three of the player\'s people long', boats.length > 0 && boats.length > boats.beam)

  const ours = sim.spawnBoat(meridian(0.68), 0)
  const theirs = sim.spawnBoat(normalize([0.3, Math.cos(0.68), Math.sin(0.68)]), 1)
  check('boats float where they are put, ours alongside a dock', ours === 0 && theirs === 1 &&
    sim.boatCount === 2 && sim.boatDock(ours) >= 0 && sim.boatState(ours) === BoatState.moored)
  const party: number[] = []
  for (let i = 0; i < 3; i += 1) {
    const id = sim.spawnFollower(normalize([0.02 * i, Math.cos(0.45), Math.sin(0.45)]), 0)
    sim.setFollowerRole(id, Role.warrior)
    party.push(id)
  }

  const boatAt = (id: number): Vec3 => {
    const data = sim.boatInstances()
    const base = id * sim.boatInstanceFloats
    return [data[base]!, data[base + 1]!, data[base + 2]!]
  }
  const pointer = (clicks: PointerClick[]): PointerSnapshot => ({
    position: { x: 0, y: 0 }, ndc: { x: 0, y: 0 }, delta: { x: 0, y: 0 },
    buttons: { left: false, middle: false, right: false }, wheel: 0, dragging: false, dragRect: null, drags: [], clicks,
  })
  const click = (button: 'left' | 'right', ndc = { x: 0, y: 0 }): PointerClick =>
    ({ button, position: { x: 0, y: 0 }, ndc, ctrlKey: false, shiftKey: false, held: new Set() })
  const frame = (camera: RayCamera, clicks: PointerClick[]) => {
    const input: InputSnapshot = { keys: new Set(), pressed: new Set(), pointer: pointer(clicks) }
    return boats.update(16, input, { camera, aspect: CANVAS_ASPECT })
  }

  // Looking straight down on our boat: it is in the middle of the view.
  const overBoat = cameraAt(scale(normalize(boatAt(ours)), 1.6))
  for (const id of party) sim.setFollowerSelected(id, true)
  const board = click('right')
  check('right-clicking a boat with followers selected is a boarding order, not a move',
    frame(overBoat, [board]).consumed.has(board))
  check('and they set off for its dock', party.every((id) => sim.followerPassage(id) === Passage.embarking &&
    sim.followerBoat(id) === ours), boats.notice ?? '')
  check('the HUD says how many went', boats.notice === '3 boarding', boats.notice ?? '')
  run(30, () => sim.boatPassengers(ours) === 3)
  check('and they go aboard', sim.boatPassengers(ours) === 3 && sim.followerCount === 0,
    `${sim.boatPassengers(ours)} aboard`)

  // Their boat, picked: not ours to command.
  const overTheirs = cameraAt(scale(normalize(boatAt(theirs)), 1.6))
  const theirsClick = click('left')
  check('a left-click on another tribe\'s boat does not select it',
    !frame(overTheirs, [theirsClick]).consumed.has(theirsClick) && boats.selected === -1)

  const pick = click('left')
  check('a left-click on ours selects it', frame(overBoat, [pick]).consumed.has(pick) && boats.selected === ours)
  check('and marks it for the shader to ring', boats.instances()[ours * sim.boatInstanceFloats + BOAT_INSTANCE.state] ===
    BoatState.moored + BOAT_SELECTED && boats.instances()[theirs * sim.boatInstanceFloats + BOAT_INSTANCE.state] === BoatState.moored)
  check('without touching the core\'s own buffer',
    sim.boatInstances()[ours * sim.boatInstanceFloats + BOAT_INSTANCE.state] === BoatState.moored)

  // Looking down on the southern continent's coast: a right-click there lands
  // the party.
  const coast = meridian(Math.PI - 0.4)
  const overCoast = cameraAt(scale(coast, 1.6))
  const sail = click('right')
  check('a right-click with a boat selected is a sailing order',
    frame(overCoast, [sail]).consumed.has(sail) && sim.boatState(ours) === BoatState.landing, boats.notice ?? '')
  check('to land them, since it was land', boats.notice === 'sailing to land them there', boats.notice ?? '')
  run(120, () => sim.followerCount === 3)
  check('they come ashore on the far continent', sim.followerCount === 3 && sim.boatPassengers(ours) === 0 &&
    Array.from({ length: 3 }, (_, id) => polarOf(sim.followerInstances().subarray(id * sim.followerInstanceFloats))).every((p) => p > Math.PI - 0.7))

  // Picking followers lets the boat go.
  sim.setFollowerSelected(0, true)
  frame(overBoat, [])
  check('selecting followers lets go of the boat', boats.selected === -1)
  sim.clearFollowerSelection()
  check('a sunk boat is let go too', (() => {
    frame(cameraAt(scale(normalize(boatAt(ours)), 1.6)), [click('left')])
    if (boats.selected !== ours) return false
    sim.setBoatHealth(ours, 0)
    run(0.2)
    frame(overBoat, [])
    return boats.selected === -1 && sim.boatCount === 1
  })())
}

finish('boat')
