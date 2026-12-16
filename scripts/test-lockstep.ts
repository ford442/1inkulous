/**
 * Lockstep: scheduled commands, the binary codec, and peers that must stay
 * alike over a bad network.
 *
 * - Every command survives the codec bit for bit, and a move order is tens of
 *   bytes; a replay survives its binary form and is several times smaller.
 * - Single player schedules its commands through the same path: with an input
 *   delay a command lands exactly that many steps later, and a seat that does
 *   not hold a tribe cannot command it.
 * - The loopback harness (scripts/lib/loopback.ts): two hosts, a random but
 *   legal stream of commands from each, 10,000 steps over a network with
 *   latency, jitter and reordering, for 20 seeds. Every checkpoint must agree.
 * - One float nudged in one core is caught at the next checkpoint, named.
 * - A peer that drops out: the others agree on the step its tribe goes to the
 *   AI, relaying its frames to whoever lacks them, and play on alike.
 *
 * Run: npm run test:lockstep   (after npm run build:wasm)
 *      npm run test:lockstep -- --seeds 5     fewer seeds, for a quick look
 *      npm run test:lockstep -- --seed 1234   one seed, to reproduce a failure
 */
import { gunzipSync } from 'node:zlib'
import { readFileSync } from 'node:fs'
import type { Vec3 } from '../src/engine/math.ts'
import { createGame } from '../src/game/game.ts'
import { decodeCommand, encodeCommand, type TribeCommand } from '../src/sim/codec.ts'
import { COMMAND_OPS, COMMAND_TABLE_ID, type Seat } from '../src/sim/commands.ts'
import { createSimulationHandle } from '../src/sim/handle.ts'
import { serveCore, type HostPort } from '../src/sim/host.ts'
import type { NetEvent } from '../src/sim/lockstep.ts'
import { HUT_KIND_COUNT, SPELL_COUNT } from '../src/sim/protocol.ts'
import {
  decodeReplay,
  encodeReplay,
  isBinaryReplay,
  playReplay,
  readReplay,
  writeReplay,
  type StampedCommand,
} from '../src/sim/replay.ts'
import { createSimulation, type Simulation } from '../src/sim/simulation.ts'
import { connectWorkerSimulation, type ClientPort } from '../src/sim/workerClient.ts'
import type { Scenario } from '../src/world/schema.ts'
import { check, finish } from './lib/check.ts'
import { seededRandom, startLoopback, type Loopback, type NetworkShape, type Peer } from './lib/loopback.ts'
import { openingWorld, shippedWorld } from './worlds.ts'

const hex = (hash: number) => hash.toString(16).padStart(8, '0')
const args = process.argv.slice(2)
const argValue = (name: string) => {
  const at = args.indexOf(name)
  return at >= 0 ? args[at + 1] : undefined
}
const STEPS = 10_000

// The host logs every command it refuses, as it should in a browser's console.
// Here the checks count them from the events instead; one line each would
// bury the summary.
const warn = console.warn
console.warn = (...parts: unknown[]) => {
  if (typeof parts[0] === 'string' && parts[0].startsWith('[lockstep] ignored')) return
  warn(...parts)
}
const SEED_COUNT = Number(argValue('--seeds') ?? 20)
const ONE_SEED = argValue('--seed')

// --- the codec ----------------------------------------------------------------------

console.log('\n--- the command codec')
{
  const fixture = decodeReplay(gunzipSync(readFileSync(new URL('replays/opening.replay.json.gz', import.meta.url))).toString('utf8'))
  // Every command the opening match was built and played with, plus one of each
  // the match does not happen to use, with awkward values.
  const extra: TribeCommand[] = [
    { op: 'castSpell', args: [3, 1, [0.1, -0.2, 0.97], null], tribe: 1 },
    { op: 'castSpell', args: [2, 0, [0.1, -0.2, 0.97], [1e-300, -0, 5e300]], tribe: 0 },
    { op: 'castSpell', args: [2, 0, [0.1, -0.2, 0.97]], tribe: 0 },
    { op: 'placeHut', args: [[0, 0, 1], [0, 1, 0], 2], tribe: 2 },
    { op: 'placeHut', args: [[0, 0, 1], [0, 1, 0], 2, 5], tribe: 2 },
    { op: 'plantTree', args: [[0.6, 0.8, 0], 1.25], tribe: -1 },
    { op: 'setFollowerSelected', args: [1023, false], tribe: 3 },
    { op: 'setMana', args: [0, 123.456789], tribe: -1 },
    { op: 'setSpellUnlock', args: [1, 4, -1], tribe: -1 },
    { op: 'seedMatch', args: [0xffffffff], tribe: -1 },
    { op: 'setTerrainHeights', args: [new Float32Array([0, 1.5, Number.MIN_VALUE, 3e38])], tribe: -1 },
  ]
  const all: TribeCommand[] = [
    ...fixture.commands.map((c) => ({ op: c.op, args: c.args, tribe: c.tribe ?? -1 }) as TribeCommand),
    ...extra,
  ]
  const same = (a: unknown, b: unknown): boolean => {
    if (a instanceof Float32Array || a instanceof Int32Array) {
      return (b instanceof Float32Array || b instanceof Int32Array) && a.constructor === b.constructor &&
        a.length === b.length && Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength),
          Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0
    }
    if (typeof a === 'number') return typeof b === 'number' && Object.is(a, b)
    if (a === null || typeof a !== 'object') return a === b
    if (typeof b !== 'object' || b === null) return false
    if (Array.isArray(a) !== Array.isArray(b)) return false
    // Every field that came back is the one that went; an array, every element.
    // A field the schema does not name is not carried (the game hands the graph
    // upload a vertex map the core never reads), which the replay below, played
    // to its hash, shows is no loss.
    const keys = Object.keys(b)
    return (Array.isArray(a) ? a.length === keys.length : keys.length <= Object.keys(a).length) &&
      keys.every((key) => same((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
  }
  const broken = all.filter((command) => !same(command, decodeCommand(encodeCommand(command))))
  check('every command survives the codec, bit for bit in every field the core reads', broken.length === 0,
    `${all.length} commands over ${new Set(all.map((c) => c.op)).size} ops` +
      (broken.length > 0 ? `; broken: ${broken.map((c) => c.op).join(', ')}` : ''))
  const move = encodeCommand({ op: 'orderFollowerMove', args: [[0.1, 0.2, 0.97]], tribe: 1 })
  const select = encodeCommand({ op: 'setFollowerSelected', args: [17, true], tribe: 1 })
  check('a move order is tens of bytes; a selection, a handful', move.length <= 32 && select.length <= 5,
    `${move.length} and ${select.length} bytes`)
  check('an op past the table, or a truncated command, is refused rather than misread', (() => {
    try {
      decodeCommand(new Uint8Array([COMMAND_OPS.length, 0]))
      return false
    } catch {
      try {
        decodeCommand(move.subarray(0, move.length - 1))
        return false
      } catch {
        return true
      }
    }
  })())
  check('the command table has an id peers and replays can compare', Number.isInteger(COMMAND_TABLE_ID) && COMMAND_TABLE_ID > 0,
    hex(COMMAND_TABLE_ID))

  const binary = writeReplay(fixture)
  const json = encodeReplay(fixture)
  const back = readReplay(binary)
  check('a replay survives its binary form', isBinaryReplay(binary) && same(fixture, back),
    `${(binary.length / 1024).toFixed(0)} KB binary vs ${(json.length / 1024).toFixed(0)} KB JSON`)
  // Most of either is the planet's graph. The match after it is the part that grows.
  const played = fixture.commands.filter((c) => c.step > 0)
  const playedBytes = writeReplay({ ...fixture, commands: played }).length - writeReplay({ ...fixture, commands: [] }).length
  const playedJson = JSON.stringify(played).length
  check('and the match in it is several times smaller than as JSON', playedBytes * 3 < playedJson,
    `${played.length} commands: ${playedBytes} bytes vs ${playedJson}`)
  check('the JSON form still reads, through the same reader', readReplay(new TextEncoder().encode(json)).final.hash === fixture.final.hash)
  const core = await createSimulation({ stepMs: fixture.stepMs })
  const replayed = playReplay(core, back)
  check('the format-1 opening replay, read back from binary, still plays to its hash', replayed.matches,
    `${hex(replayed.final.hash)} vs ${hex(fixture.final.hash)}`)
}

// --- worlds and peers ---------------------------------------------------------------

type Built = { log: readonly StampedCommand[]; shadow: Simulation; homes: (Vec3 | null)[]; tribes: number[] }

/** A world built in-process, its log recorded; every tribe on the AI unless `human` says otherwise. */
async function buildMatch(scenario: Scenario, seed: number, human: readonly number[] = []): Promise<Built> {
  const core = await createSimulation()
  const handle = createSimulationHandle(core)
  const game = createGame(handle.simulation, { scenario, seed, allAi: true })
  for (const tribe of human) handle.simulation.disableAi(tribe)
  return {
    log: [...handle.log],
    shadow: core,
    homes: game.world.tribes.map((tribe) => tribe.home ?? null),
    tribes: game.world.tribes.map((tribe) => tribe.tribe),
  }
}

const seatFor = (tribe: number): Seat => ({ tribe, controls: tribe >= 0 ? [tribe] : [], world: false })

const normalize = (v: Vec3): Vec3 => {
  const length = Math.hypot(...v) || 1
  return [v[0] / length, v[1] / length, v[2] / length]
}

/**
 * What a player might click: select some of theirs, send them, cast, build,
 * chop — through the client, as the game would. Now and then something they
 * may not do, which every peer must refuse alike; returns how many of those.
 */
function playerTurn(peer: Peer, tribe: number, built: Built, random: () => number, quiet: boolean): number {
  const sim = peer.client
  const core = peer.core
  const pick = <T>(list: readonly T[]): T | undefined => list[Math.floor(random() * list.length)]
  const near = (at: Vec3 | null | undefined, spread: number): Vec3 =>
    normalize([(at?.[0] ?? 0) + (random() - 0.5) * spread, (at?.[1] ?? 0) + (random() - 0.5) * spread, (at?.[2] ?? 1) + (random() - 0.5) * spread])
  const home = built.homes[built.tribes.indexOf(tribe)] ?? null
  const rivals = built.tribes.filter((t) => t !== tribe)
  const rivalHome = built.homes[built.tribes.indexOf(pick(rivals) ?? 0)] ?? null
  const stride = core.followerInstanceFloats
  const data = core.followerInstances()
  const mine: number[] = []
  for (let id = 0; id < core.followerCount; id += 1) if (data[id * stride + 6] === tribe) mine.push(id)
  const huts = Array.from({ length: core.hutCount }, (_, id) => id)
  const myHuts = huts.filter((id) => core.hutTribe(id) === tribe)
  const theirHuts = huts.filter((id) => core.hutTribe(id) >= 0 && core.hutTribe(id) !== tribe)
  const boats = Array.from({ length: core.boatCount }, (_, id) => id)

  const roll = random()
  if (roll < 0.25) {
    sim.clearFollowerSelection()
    const count = 1 + Math.floor(random() * 6)
    for (let i = 0; i < count; i += 1) {
      const id = pick(mine)
      if (id !== undefined) sim.setFollowerSelected(id, true)
    }
  } else if (roll < 0.43) {
    sim.orderFollowerMove(near(random() < 0.6 ? home : rivalHome, 0.25))
  } else if (roll < 0.53) {
    sim.orderFollowerAttack(near(rivalHome, 0.15))
  } else if (roll < 0.63) {
    sim.castSpell(Math.floor(random() * SPELL_COUNT) as never, tribe, near(random() < 0.5 ? rivalHome : home, 0.2), null)
  } else if (roll < 0.65) {
    sim.cancelSpell(tribe)
  } else if (roll < 0.72) {
    sim.placeHut(near(home, 0.15), near(home, 1), tribe, Math.floor(random() * HUT_KIND_COUNT) as never)
  } else if (roll < 0.77) {
    const hut = pick(myHuts)
    if (hut !== undefined) sim.orderEnterHut(hut)
  } else if (roll < 0.79) {
    const hut = pick(myHuts)
    if (hut !== undefined) sim.ejectHut(hut)
  } else if (roll < 0.86) {
    if (core.treeCount > 0) sim.orderChop(Math.floor(random() * core.treeCount))
  } else if (roll < 0.89) {
    const boat = pick(boats)
    if (boat !== undefined) sim.orderBoardBoat(boat)
  } else if (roll < 0.91) {
    const boat = pick(boats.filter((id) => core.boatTribe(id) === tribe))
    if (boat !== undefined) sim.orderSailBoat(boat, near(rivalHome, 0.2))
  } else if (roll < 0.93 && !quiet) {
    if (random() < 0.7) sim.enableAi(tribe)
    else sim.disableAi(tribe)
  } else if (roll < 0.97) {
    // Not theirs to give: every peer must refuse it, and say so.
    const other = pick(rivals) ?? tribe + 1
    const which = Math.floor(random() * 4)
    if (which === 0) sim.castSpell(0 as never, other, near(home, 0.2), null)
    else if (which === 1) sim.setWood(tribe, 999)
    else if (which === 2) sim.ejectHut(pick(theirHuts) ?? 999)
    else sim.sculptTerrain(near(home, 0.1), 0.05, 0.01)
    return 1
  }
  return 0
}

type Outcome = {
  loopback: Loopback
  illegal: number[]
  ticks: number
  stalledTicks: number
}

/** Plays until every peer still in it has run `steps`, or one stops. */
async function play(
  loopback: Loopback,
  built: Built,
  steps: number,
  options: { seed: number; rate?: number; quiet?: boolean; active?: (peer: number) => boolean; during?: (now: number) => void } ,
): Promise<Outcome> {
  const random = seededRandom(options.seed ^ 0x5eed)
  const rate = options.rate ?? 0.12
  const illegal = loopback.peers.map(() => 0)
  const active = options.active ?? (() => true)
  let ticks = 0
  let stalledTicks = 0
  let lastProgress = 0
  let lastMin = -1
  for (;;) {
    const live = loopback.peers.filter((peer) => active(peer.index))
    const min = Math.min(...live.map((peer) => peer.core.stepCount))
    if (min >= steps || live.some((peer) => peer.client.lockstep.halted)) break
    if (min !== lastMin) {
      lastMin = min
      lastProgress = ticks
    } else if (ticks - lastProgress > 400) {
      throw new Error(`stuck at step ${min} for 400 ticks; waiting for ${live.map((p) => p.client.lockstep.waitingFor.join('+')).join(' / ')}`)
    }
    for (const peer of live) {
      const tribe = built.tribes[peer.index]
      if (tribe !== undefined && random() < rate) {
        illegal[peer.index]! += playerTurn(peer, tribe, built, random, options.quiet ?? false)
      }
    }
    options.during?.(loopback.now)
    await loopback.tick(50)
    ticks += 1
    if (live.some((peer) => peer.client.lockstep.waitingFor.length > 0)) stalledTicks += 1
  }
  return { loopback, illegal, ticks, stalledTicks }
}

/** Checkpoints two cores both took, and the first they disagree on. */
function compareCheckpoints(a: Simulation, b: Simulation) {
  const theirs = new Map(b.checkpoints().map((c) => [c.step, c.hash]))
  const shared = a.checkpoints().filter((c) => theirs.has(c.step))
  const parted = shared.find((c) => theirs.get(c.step) !== c.hash) ?? null
  return { shared: shared.length, parted }
}

const rejectedBy = (events: readonly NetEvent[], peer: number) =>
  events.filter((e) => e.kind === 'rejected' && e.peer === peer)

// --- single player, scheduled -------------------------------------------------------

console.log('\n--- single player: one path, with an input delay and a seat')
{
  const built = await buildMatch(openingWorld(), 7, [0])
  const channel = new MessageChannel()
  let host: Simulation | null = null
  serveCore(channel.port2 as unknown as HostPort, { ready: (core) => (host = core) })
  const client = await connectWorkerSimulation(channel.port1 as unknown as ClientPort, built.shadow, built.log, {
    clock: 'manual',
    inputDelay: 3,
    seat: { tribe: 0, controls: [0], world: false },
  })
  const core = host! as Simulation
  const start = core.stepCount
  const mine = Array.from({ length: core.followerCount }, (_, id) => id)
    .filter((id) => core.followerInstances()[id * core.followerInstanceFloats + 6] === 0)
  const theirs = Array.from({ length: core.followerCount }, (_, id) => id)
    .filter((id) => core.followerInstances()[id * core.followerInstanceFloats + 6] === 1)
  for (const id of mine.slice(1, 4)) client.setFollowerSelected(id, true)
  client.setFollowerSelected(theirs[0]!, true)
  const routed = client.orderFollowerMove(normalize([built.homes[0]![0] + 0.1, built.homes[0]![1], built.homes[0]![2]]))
  await client.flush()
  check('with a delay of 3, nothing lands on the step it was given', core.selectedFollowerCount === 0)
  let answered: number | null = null
  void Promise.resolve(routed).then((n) => (answered = n))
  for (let i = 0; i < 2; i += 1) client.advance(50)
  await client.flush()
  check('nor two steps later', core.selectedFollowerCount === 0 && answered === null, `step ${core.stepCount - start}`)
  client.advance(50)
  await client.flush()
  check('three steps later it lands, and the result comes back then', core.selectedFollowerCount === 3 && answered === 3,
    `${core.selectedFollowerCount} selected, ${answered} routed`)
  check('the other tribe\'s follower could not be picked up: the core keeps selections apart', core.selectedFollowerCount === 3)

  client.castSpell(0 as never, 1, built.homes[0]!, null)
  client.setWood(0, 500)
  const wood = core.wood(0)
  for (let i = 0; i < 4; i += 1) client.advance(50)
  await client.flush()
  const events = client.takeNetEvents()
  check('a spell for a tribe the seat does not hold is ignored, and said so',
    events.some((e) => e.kind === 'rejected' && e.op === 'castSpell' && e.tribe === 1),
    JSON.stringify(events.map((e) => (e.kind === 'rejected' ? `${e.op}: ${e.reason}` : e.kind))))
  check('and so is a change to the world from a seat that may not make one',
    core.wood(0) === wood && events.some((e) => e.kind === 'rejected' && e.op === 'setWood'))
  const replay = await client.exportReplay()
  const recorded = replay.commands.filter((c) => c.step > start)
  check('the log stamps each command with the step it landed on, and its tribe',
    recorded.length > 0 && recorded.every((c) => c.step === start + 3 && c.tribe === 0),
    recorded.map((c) => `${c.op}@${c.step - start}/t${c.tribe}`).join(' '))
  check('and the refused ones are not in it', !recorded.some((c) => c.op === 'castSpell' || c.op === 'setWood'))
  const fresh = await createSimulation()
  check('that log replays to the host\'s hash', playReplay(fresh, replay).matches)
  client.dispose()
}

// --- the loopback fuzz --------------------------------------------------------------

console.log(`\n--- two peers, ${STEPS} steps, a random stream of commands each, over a bad network`)
const seeds = ONE_SEED !== undefined ? [Number(ONE_SEED)] : Array.from({ length: SEED_COUNT }, (_, i) => 1000 + i * 7919)
const delays: { latency: number; delay: number }[] = []
let fuzzFailures = 0
for (const [run, seed] of seeds.entries()) {
  const random = seededRandom(seed)
  const latency = 20 + Math.floor(random() * 130)
  const network: NetworkShape = { latencyMs: latency, jitter: 0.3, reorder: 0.3 }
  const built = await buildMatch(openingWorld(), seed, [])
  const loopback = await startLoopback({
    log: built.log,
    shadow: built.shadow,
    seats: [seatFor(0), seatFor(1)],
    network,
    seed,
  })
  const started = performance.now()
  const outcome = await play(loopback, built, STEPS, { seed })
  const [a, b] = loopback.peers as [Peer, Peer]
  const compared = compareCheckpoints(a.core, b.core)
  const desyncs = [...a.events, ...b.events].filter((e) => e.kind === 'desync')
  const rejectedA = [0, 1].map((p) => rejectedBy(a.events, p).length)
  const rejectedB = [0, 1].map((p) => rejectedBy(b.events, p).length)
  const ok = compared.parted === null && compared.shared >= STEPS / 100 && desyncs.length === 0
  if (!ok) fuzzFailures += 1
  delays.push({ latency, delay: a.client.lockstep.delay })
  const commands = (await a.client.exportReplay()).commands.length - built.log.length
  console.log(`    seed ${seed}: ${latency}ms ±30%, ${commands} commands, ${compared.shared} checkpoints ` +
    `${compared.parted ? `PARTED at ${compared.parted.step}` : 'equal'}, delay ${a.client.lockstep.delay}, ` +
    `${loopback.traffic.messages} messages ${(loopback.traffic.bytes / 1024).toFixed(0)} KB, ` +
    `stalled ${outcome.stalledTicks} ticks, ${((performance.now() - started) / 1000).toFixed(1)}s`)
  if (run === 0 || !ok) {
    check(`seed ${seed}: equal at every checkpoint to step ${STEPS}`, ok,
      compared.parted ? `first apart at step ${compared.parted.step}` : `${compared.shared} checkpoints`)
  }
  check(`seed ${seed}: each peer's illegal commands were refused on both peers alike`,
    rejectedA.every((n, p) => n === rejectedB[p] && n >= outcome.illegal[p]!),
    `issued ${outcome.illegal.join('/')}, refused ${rejectedA.join('/')} here and ${rejectedB.join('/')} there`)
  loopback.dispose()
}
check(`${seeds.length} seeds held equal hashes at every checkpoint over 30% jitter and reordering`, fuzzFailures === 0,
  `${fuzzFailures} parted`)
const sortedDelays = [...delays].sort((x, y) => x.latency - y.latency)
const nearest = sortedDelays[0]!
const furthest = sortedDelays[sortedDelays.length - 1]!
check('the input delay follows the round trip, within its floor and ceiling',
  delays.every((d) => d.delay >= 2 && d.delay <= 12) &&
  (furthest.latency - nearest.latency < 60 || furthest.delay > nearest.delay),
  sortedDelays.map((d) => `${d.latency}ms→${d.delay}`).join(' '))

// --- one float perturbed --------------------------------------------------------------

console.log('\n--- one float in one core, nudged')
{
  const seed = 99
  const built = await buildMatch(openingWorld(), seed)
  const at = 1234
  const node = 777
  const loopback = await startLoopback({
    log: built.log,
    shadow: built.shadow,
    seats: [seatFor(0), seatFor(1)],
    network: { latencyMs: 60, jitter: 0.3, reorder: 0.3 },
    seed,
    hooks: (peer) => ({
      beforeStep: (core, step) => {
        if (peer === 1 && step === at) {
          const heights = core.navHeights()
          heights[node] = Math.fround(heights[node]! + 1e-4)
        }
      },
    }),
  })
  await play(loopback, built, 3000, { seed })
  const expected = (Math.floor(at / 100) + 1) * 100
  const found = loopback.peers.map((peer) => peer.events.find((e) => e.kind === 'desync'))
  check('both peers stop on a desync', found.every((e) => e !== undefined) && loopback.peers.every((p) => p.client.lockstep.halted))
  check(`at the first checkpoint after the nudge, and they name it (step ${expected})`,
    found.every((e) => e?.kind === 'desync' && e.step === expected),
    found.map((e) => (e?.kind === 'desync' ? `step ${e.step}: ${hex(e.ours)} vs ${hex(e.theirs)}` : 'none')).join('; '))
  check('neither ran on past the checkpoint that caught it', loopback.peers.every((p) => p.core.stepCount <= expected + 12),
    loopback.peers.map((p) => p.core.stepCount).join(', '))
  check('and every checkpoint before it agreed', compareCheckpoints(loopback.peers[0]!.core, loopback.peers[1]!.core).parted?.step === expected)

  // The report: each side's replay. Played back, each holds to its own side's
  // hashes; set side by side, they part at the checkpoint the match stopped on.
  const replays = await Promise.all(loopback.peers.map((peer) => peer.client.exportReplay()))
  const ours = replays.map((replay) => replay.checkpoints.find((c) => c.step === expected)?.hash)
  check('each side exports its replay, and the two part at that checkpoint', ours[0] !== undefined && ours[1] !== undefined &&
    ours[0] !== ours[1] && replays[0]!.commands.length === replays[1]!.commands.length,
    `${replays[0]!.commands.length} commands each`)
  loopback.dispose()
}

// --- a peer drops out -----------------------------------------------------------------

console.log('\n--- three peers; one drops out mid-match')
{
  const seed = 4242
  const built = await buildMatch(shippedWorld('three-fires'), seed, [0, 1, 2])
  const loopback = await startLoopback({
    log: built.log,
    shadow: built.shadow,
    seats: [seatFor(0), seatFor(1), seatFor(2)],
    network: { latencyMs: 70, jitter: 0.3, reorder: 0.3 },
    seed,
  })
  // Peer 1 goes quiet to peer 0 first and a beat later to peer 2, so peer 2
  // holds frames peer 0 never got: the agreement has to relay them.
  const cutAt = 40_000
  let stage = 0
  const outcome = await play(loopback, built, 4000, {
    seed,
    quiet: true,
    active: (peer) => peer !== 1 || stage === 0,
    during: (now) => {
      if (stage === 0 && now >= cutAt) {
        loopback.cut(1, [0])
        stage = 1
      } else if (stage === 1 && now >= cutAt + 150) {
        loopback.cut(1, [2])
        stage = 2
      } else if (stage === 2 && now >= cutAt + 2000) {
        loopback.reportLeft(0, 1)
        loopback.reportLeft(2, 1)
        stage = 3
      }
    },
  })
  const [p0, , p2] = loopback.peers as [Peer, Peer, Peer]
  const dropped = [p0, p2].map((peer) => peer.events.find((e) => e.kind === 'dropped'))
  check('both who stay agree on the step peer 1\'s tribe goes to the AI',
    dropped.every((e) => e?.kind === 'dropped' && e.peer === 1) &&
      dropped[0]?.kind === 'dropped' && dropped[1]?.kind === 'dropped' && dropped[0].step === dropped[1].step,
    dropped.map((e) => (e?.kind === 'dropped' ? `step ${e.step}, tribes ${e.tribes.join(',')}` : 'none')).join(' / '))
  check('and the AI has it on both', p0.core.aiEnabled(1) && p2.core.aiEnabled(1))
  const compared = compareCheckpoints(p0.core, p2.core)
  check('they play on alike, before the drop and after it', compared.parted === null && compared.shared >= 39,
    `${compared.shared} checkpoints${compared.parted ? `, apart at ${compared.parted.step}` : ''}, ${outcome.ticks} ticks`)
  loopback.dispose()
}

finish('lockstep')
process.exit()
