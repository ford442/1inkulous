/**
 * Fog of war as the page applies it: the enemies the player cannot see are not
 * drawn, not heard and not chosen, and what the shaders and a worker are given
 * is the core's own view. The core's side of it (who sees what, the AI, the
 * spells, the state hash) is cpp/tests/test_visibility.cpp.
 *
 * The entity pass runs as it does in the browser, on a device that only keeps
 * what is written and drawn.
 *
 * Run: npm run test:visibility   (after npm run build:wasm)
 */
import { createEntityPasses } from '../src/engine/passes/entities.ts'
import type { PipelineFactory } from '../src/engine/materials.ts'
import type { FrameInfo, RenderPass } from '../src/engine/passes/pass.ts'
import { fadeFog, FOG_FADE_SECONDS } from '../src/engine/fogTexture.ts'
import type { Vec3 } from '../src/engine/math.ts'
import { witnesses, witnessesLanding } from '../src/game/fog.ts'
import { createGame } from '../src/game/game.ts'
import { VIEW_EXPLORED, VIEW_UNEXPLORED, VIEW_VISIBLE } from '../src/sim/fog.ts'
import { createSimulationHandle } from '../src/sim/handle.ts'
import { serveCore, type HostPort } from '../src/sim/host.ts'
import { createSimulation, Spell, SpellResult, type Simulation } from '../src/sim/simulation.ts'
import type { ClientPort } from '../src/sim/workerClient.ts'
import { check, finish } from './lib/check.ts'
import { nth } from './lib/nth.ts'
import { openingWorld } from './worlds.ts'

// --- a device that remembers what it was asked to draw ------------------------

Object.assign(globalThis, {
  GPUBufferUsage: { VERTEX: 1, COPY_DST: 2, UNIFORM: 4 },
  GPUTextureUsage: { TEXTURE_BINDING: 1, COPY_DST: 2 },
  GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
})

type FakeBuffer = { label: string; floats: Float32Array }

function fakeGpu() {
  const buffers = new Map<string, FakeBuffer>()
  const device = {
    createBuffer({ label, size }: { label: string; size: number }) {
      const buffer = { label, floats: new Float32Array(size / 4) }
      buffers.set(label, buffer)
      return buffer
    },
    queue: {
      writeBuffer(buffer: FakeBuffer, offset: number, data: Float32Array, from = 0, size = data.length - from) {
        buffer.floats.set(data.subarray(from, from + size), offset / 4)
      },
    },
  } as unknown as GPUDevice
  const factory = {
    device,
    material: ({ label }: { label: string }) => ({ pipeline: { label }, shadowPipeline: { label } }),
  } as unknown as PipelineFactory
  return { device, factory, buffers }
}

/** The instances each pipeline was asked to draw in the scene. */
function drawCounts(passes: RenderPass[], frame: FrameInfo): Map<string, number> {
  const counts = new Map<string, number>()
  let label = ''
  const encoder = {
    setPipeline(pipeline: { label: string }) {
      label = pipeline.label
    },
    setBindGroup() {},
    setVertexBuffer() {},
    draw(_vertices: number, instances: number) {
      counts.set(label, (counts.get(label) ?? 0) + instances)
    },
  } as unknown as GPURenderPassEncoder
  for (const pass of passes) pass.encode(encoder, 'scene', frame)
  return counts
}

// --- the opening match --------------------------------------------------------

const core = await createSimulation()
const handle = createSimulationHandle(core)
const simulation: Simulation = handle.simulation
const game = createGame(simulation, { scenario: openingWorld() })
const mine = game.match.playerTribe
const theirs = 1
const { fog, planet } = game
const seconds = (s: number) => {
  for (let i = 0; i < Math.round(s * 20); i += 1) core.tick(50)
}
// The core's AI stays at home, so nobody moves but by what is set up here.
core.disableAi(theirs)

const stride = game.followers.instanceFloats
const tribeAt = 6
const rows = (data: Float32Array, width: number) =>
  Array.from({ length: data.length / width }, (_, i) => data.subarray(i * width, (i + 1) * width))
const of = (data: Float32Array, width: number, tribe: number) =>
  rows(data, width).filter((row) => row[tribeAt] === tribe)
const directionOf = (row: Float32Array): Vec3 => {
  const [x, y, z] = [row[0]!, row[1]!, row[2]!]
  const length = Math.hypot(x, y, z)
  return [x / length, y / length, z / length]
}

const gpu = fakeGpu()
const { entities } = createEntityPasses(gpu.device, gpu.factory, game, {})
function drawFrame() {
  const frame = { game, dt: 1 / 60, effects: [] } as unknown as FrameInfo
  entities.prepare!(frame)
  const counts = drawCounts([entities], frame)
  const written = (label: string, width: number) =>
    rows(gpu.buffers.get(`${label}-instances`)!.floats.subarray(0, (counts.get(label) ?? 0) * width), width)
  return {
    followers: written('followers', stride),
    huts: written('huts', game.huts.instanceFloats),
  }
}

seconds(0.5)
const enemies = of(simulation.followerInstances(), stride, theirs)
const enemyShaman = directionOf(simulation.followerInstances().subarray(
  simulation.shamanId(theirs) * stride, (simulation.shamanId(theirs) + 1) * stride))
const enemyHuts = () => of(simulation.hutInstances(), game.huts.instanceFloats, theirs).length
seconds(0.5)

check('setup: the other tribe has people and a hut', enemies.length > 0 && enemyHuts() > 0,
  `${enemies.length} people, ${enemyHuts()} huts`)
check('the player sees through its own tribe', fog.viewer === mine && fog.view() !== null)
check('its own village is in sight, the enemy shaman\'s ground never seen',
  fog.level(...game.match.playerHome!) === VIEW_VISIBLE && fog.level(...enemyShaman) === VIEW_UNEXPLORED &&
    fog.unexplored(enemyShaman))

let drawn = drawFrame()
const ownPeople = of(simulation.followerInstances(), stride, mine).length
check('hidden enemies are not drawn: not one of them reaches the GPU',
  drawn.followers.every((row) => row[tribeAt] !== theirs), `${drawn.followers.length} followers drawn`)
check('nor their huts', drawn.huts.every((row) => row[tribeAt] !== theirs) &&
  drawn.huts.length === simulation.hutCount - enemyHuts(), `${drawn.huts.length} of ${simulation.hutCount} huts`)
check('all the player\'s own people are', drawn.followers.filter((row) => row[tribeAt] === mine).length === ownPeople,
  `${ownPeople}`)
check('the core\'s buffer is left as it was', of(simulation.followerInstances(), stride, theirs).length === enemies.length)
check('a click cannot put a spell on ground nobody has seen',
  simulation.checkSpell(Spell.blast, mine, enemyShaman) !== SpellResult.ok)

// A lookout of the player's beside them, and they are there.
const scout = simulation.spawnFollower(enemyShaman.map((c, i) => c + (i === 0 ? 0.06 : 0)) as Vec3, mine)
seconds(0.5)
drawn = drawFrame()
const enemyRows = drawn.followers.filter((row) => row[tribeAt] === theirs)
check('seen, they are drawn', scout >= 0 && enemyRows.length > 0 && fog.level(...enemyShaman) === VIEW_VISIBLE,
  `${enemyRows.length} of ${enemies.length}`)
check('and only those in sight', enemyRows.every((row) => fog.level(row[0]!, row[1]!, row[2]!) === VIEW_VISIBLE))
check('with their hut', drawn.huts.filter((row) => row[tribeAt] === theirs).length === enemyHuts())
const firstEnemy = drawn.followers.findIndex((row) => row[tribeAt] === theirs)
check('after the player\'s own, whose slots do not move for them',
  drawn.followers.slice(firstEnemy).every((row) => row[tribeAt] !== mine))

// The lookout falls: the ground is remembered, the people on it are not shown.
simulation.setFollowerHealth(scout, 0)
seconds(0.5)
drawn = drawFrame()
check('the lookout gone, the ground stays explored', fog.level(...enemyShaman) === VIEW_EXPLORED &&
  !fog.unexplored(enemyShaman))
check('and the enemies on it are hidden again', drawn.followers.every((row) => row[tribeAt] !== theirs) &&
  drawn.huts.every((row) => row[tribeAt] !== theirs))

// --- what is heard ------------------------------------------------------------

const home = game.match.playerHome!
check('an enemy\'s death in the fog is not witnessed, one at home is',
  !witnesses(fog, { type: 'death', tribe: theirs, position: enemyShaman } as never) &&
    witnesses(fog, { type: 'death', tribe: theirs, position: home } as never))
check('nor its spell landing', !witnessesLanding(fog, { tribe: theirs, target: enemyShaman } as never) &&
  witnessesLanding(fog, { tribe: theirs, target: home } as never) &&
  witnessesLanding(fog, { tribe: mine, target: enemyShaman } as never))

// --- the fade to the texture --------------------------------------------------

const shown = new Float32Array([VIEW_VISIBLE, VIEW_VISIBLE])
const view = new Uint8Array([VIEW_UNEXPLORED, VIEW_VISIBLE])
fadeFog(shown, view, FOG_FADE_SECONDS)
check('the shown fog eases towards the core\'s', nth(shown, 0) > 50 && nth(shown, 0) < 150 && shown[1] === VIEW_VISIBLE,
  `${nth(shown, 0).toFixed(0)}`)
for (let i = 0; i < 200; i += 1) fadeFog(shown, view, 1 / 60)
check('and gets there', shown[0] === VIEW_UNEXPLORED && !fadeFog(shown, view, 1 / 60))

// --- a worker's snapshot carries it -------------------------------------------

for (const shared of [true, false]) {
  const label = shared ? 'shared' : 'transfer'
  const local = await createSimulation()
  const workerHandle = createSimulationHandle(local)
  createGame(workerHandle.simulation, { scenario: openingWorld() })
  const channel = new MessageChannel()
  serveCore(channel.port2 as unknown as HostPort)
  const worker = await workerHandle.moveToWorker(channel.port1 as unknown as ClientPort, {
    clock: 'manual',
    shared,
    viewer: mine,
  })
  for (let t = 0; t < 1000; t += 50) {
    worker.advance(50)
    local.tick(50)
  }
  await worker.flush()
  worker.tick(1000)
  const there = worker.visibility(mine)
  const here = local.visibility(mine)
  check(`${label}: the worker's view is the core's, byte for byte`,
    there !== null && here !== null && there.length === here.length && there.every((v, i) => v === here[i]) &&
      there.includes(VIEW_VISIBLE) && there.includes(VIEW_UNEXPLORED))
  check(`${label}: and nobody else's is published`, worker.visibility(theirs) === null)
  channel.port1.close()
  channel.port2.close()
}

check('the planet has a view for every node', simulation.visibility(mine)!.length === planet.mesh.weldCount)

finish('visibility')
