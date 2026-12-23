/**
 * The browser half of `npm run test:netplay` (scripts/test-netplay.mjs opens
 * two of these, in two browser contexts). One player of a lockstep match,
 * with no renderer — a headless browser has no GPU to draw on, and the match
 * does not need one — but everything else the game's page uses: the lobby
 * over the signalling relay, WebRTC data channels, the bridge to the core's
 * worker, the world built from its own copy of the files.
 *
 *   ?role=host                    makes a room; publishes its code
 *   ?role=join&code=ABCDE         joins it
 *   ?role=rejoin                  goes back to the match this tab was in
 *   &signal=ws://…                the relay
 *   &world=three-fires            the world to play (the host's choice)
 *   &steps=6000&speed=10          how far to play, and how fast
 *   &illegal=1                    give one order for a tribe this page does not play
 *
 * Reports to `globalThis.__net`: the room, how far it has got, and at the end
 * the match's checkpoints, for the runner to compare with the other page's.
 */
import { createGame } from '../../src/game/game'
import { openLobby, openRejoin, defaultTribes, type AgreedMatch, type Place, type WorldRef } from '../../src/net/lobby'
import { createSimulationHandle, type SimulationHandle } from '../../src/sim/handle'
import type { NetEvent } from '../../src/sim/lockstep'
import { HUT_KIND_COUNT, SPELL_COUNT } from '../../src/sim/protocol'
import { playReplay } from '../../src/sim/replay'
import { createSimulation, type Simulation, type SimulationClient } from '../../src/sim/simulation'
import type { WorkerSimulation } from '../../src/sim/workerClient'
import type { Vec3 } from '../../src/engine/math'
import { fetchWorld } from '../../src/world/campaign'
import { skirmishWorld } from '../../src/world/skirmish'

type Report = {
  phase: 'lobby' | 'building' | 'playing' | 'done' | 'failed'
  room?: string
  step?: number
  /** The step this page's match began at: 0, or where it came back. */
  from?: number
  self?: number
  tribe?: number
  error?: string
  events: NetEvent[]
  waitedSteps: number
  issued: { legal: number; illegal: number }
  result?: {
    checkpoints: [number, number][]
    final: { step: number; hash: number }
    delay: number
    rttMs: number
    elapsedMs: number
    /** The match from its first step plays back to where this page has it. */
    replays: boolean
    /** The page's own mirror of the ground, which picking asks, is the match's. */
    ground: boolean
  }
}

const report: Report = { phase: 'lobby', events: [], waitedSteps: 0, issued: { legal: 0, illegal: 0 } }
Object.assign(globalThis, { __net: report })
const say = (text: string) => {
  const status = document.querySelector('#status')
  if (status) status.textContent = text
}

const params = new URLSearchParams(location.search)
const roleParam = params.get('role')
const role = roleParam === 'join' || roleParam === 'rejoin' ? roleParam : 'host'
/** Where this page notes its place: the tab keeps it across a reload. */
const PLACE = 'netplay-check.place'
const steps = Number(params.get('steps') ?? 6000)
const speed = Number(params.get('speed') ?? 10)
const worldParam = params.get('world') ?? 'three-fires'
const world: WorldRef = worldParam.startsWith('random:') ? { random: Number(worldParam.slice(7)) } : { world: worldParam }

/** A small seeded generator: what each page orders is the same on every run. */
function generator(seed: number) {
  let state = seed >>> 0 || 1
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const normalize = (v: Vec3): Vec3 => {
  const length = Math.hypot(...v) || 1
  return [v[0] / length, v[1] / length, v[2] / length]
}

/** What a player might click: select some of theirs, send them, cast, build. */
function playerTurn(sim: SimulationClient, tribe: number, home: Vec3 | null, rivalHome: Vec3 | null, random: () => number) {
  const pick = <T>(list: readonly T[]): T | undefined => list[Math.floor(random() * list.length)]
  const near = (at: Vec3 | null, spread: number): Vec3 =>
    normalize([(at?.[0] ?? 0) + (random() - 0.5) * spread, (at?.[1] ?? 0) + (random() - 0.5) * spread, (at?.[2] ?? 1) + (random() - 0.5) * spread])
  const stride = sim.followerInstanceFloats
  const data = sim.followerInstances()
  const mine: number[] = []
  for (let id = 0; id < sim.followerCount; id += 1) if (data[id * stride + 6] === tribe) mine.push(id)
  const myHuts = Array.from({ length: sim.hutCount }, (_, id) => id).filter((id) => sim.hutTribe(id) === tribe)
  const roll = random()
  if (roll < 0.3) {
    sim.clearFollowerSelection()
    for (let i = 0; i < 1 + Math.floor(random() * 6); i += 1) {
      const id = pick(mine)
      if (id !== undefined) sim.setFollowerSelected(id, true)
    }
  } else if (roll < 0.55) {
    sim.orderFollowerMove(near(random() < 0.6 ? home : rivalHome, 0.25))
  } else if (roll < 0.65) {
    sim.orderFollowerAttack(near(rivalHome, 0.15))
  } else if (roll < 0.78) {
    sim.castSpell(Math.floor(random() * SPELL_COUNT) as never, tribe, near(random() < 0.5 ? rivalHome : home, 0.2), null)
  } else if (roll < 0.88) {
    sim.placeHut(near(home, 0.15), near(home, 1), tribe, Math.floor(random() * HUT_KIND_COUNT) as never)
  } else if (roll < 0.94) {
    const hut = pick(myHuts)
    if (hut !== undefined) sim.orderEnterHut(hut)
  } else if (sim.treeCount > 0) {
    sim.orderChop(Math.floor(random() * sim.treeCount))
  }
}

/** Whether the core on this page, which picking asks, has the ground as the worker's snapshots have it. */
function sameGround(worker: WorkerSimulation, shadow: Simulation): boolean {
  const ours = shadow.navHeights()
  return worker.navHeights().every((height, node) => height === ours[node])
}

async function main() {
  const base = `${location.origin}/`
  const load = (ref: WorldRef) =>
    'world' in ref ? fetchWorld(ref.world, (...a) => fetch(...a), base) : Promise.resolve(skirmishWorld(ref.random))
  const core = await createSimulation()
  const handle = createSimulationHandle(core)
  const net = {
    signalUrl: params.get('signal') ?? 'ws://localhost:8787',
    // One machine: host candidates are all it takes.
    iceServers: [],
    core: core.version,
    load,
  }
  const match =
    role === 'rejoin'
      ? await openRejoin({ ...net, place: JSON.parse(sessionStorage.getItem(PLACE)!) as Place })
      : await throughLobby(net)
  sessionStorage.setItem(PLACE, JSON.stringify(match.place))
  await play(match, handle, core)
}

async function throughLobby(net: Omit<Parameters<typeof openLobby>[0], 'room'>): Promise<AgreedMatch> {
  const { load } = net
  const lobby = await openLobby({ ...net, room: role === 'host' ? null : params.get('code') })
  report.room = lobby.room
  say(`room ${lobby.room}: ${lobby.status}`)
  lobby.onChange = () => say(`room ${lobby.room}: ${lobby.status}`)
  if (lobby.host) {
    const scenario = await load(world)
    await new Promise<void>((resolve) => {
      const check = () => {
        if (lobby.ready) resolve()
      }
      lobby.onChange = () => {
        say(`room ${lobby.room}: ${lobby.status}`)
        check()
      }
      check()
    })
    const order = [lobby.you, ...lobby.members.map((member) => member.id)]
    await lobby.start({ world, seed: 4242, order, tribes: defaultTribes(scenario, order.length)! })
  }
  return lobby.agreed
}

async function play(match: AgreedMatch, handle: SimulationHandle, core: Simulation) {
  report.phase = 'building'
  const tribe = match.plan.tribes[match.self]!
  report.self = match.self
  report.tribe = tribe
  say(`building ${match.scenario.name} as peer ${match.self}, tribe ${tribe}`)

  const game = createGame(handle.simulation, {
    scenario: { ...match.scenario, seed: match.plan.seed },
    players: { local: tribe, humans: match.plan.tribes },
  })
  const thread = new Worker(new URL('../../src/sim/worker.ts', import.meta.url), { type: 'module' })
  const worker = await handle.moveToWorker(
    thread,
    {
      speed,
      lockstep: { self: match.self, seats: match.seats, ...(match.returning ? { returning: match.returning } : {}) },
    },
    match.net,
  )
  if (match.returning) game.resync()
  report.from = worker.stepCount
  report.phase = 'playing'
  const homes = game.world.tribes
  const home = homes.find((t) => t.tribe === tribe)?.home ?? null
  const rivalHome = homes.find((t) => t.tribe !== tribe)?.home ?? null
  const random = generator(0x1000 + match.self + worker.stepCount)
  const illegalAt = params.has('illegal') ? 400 + 37 * match.self : -1
  let illegalSent = false
  let nextTurn = 0
  let last = performance.now()

  await new Promise<void>((resolve) => {
    const frame = () => {
      const now = performance.now()
      worker.tick(now - last)
      last = now
      report.events.push(...worker.takeNetEvents())
      report.step = worker.stepCount
      if (worker.lockstep.waitingFor.length > 0) report.waitedSteps += 1
      if (worker.lockstep.halted) {
        resolve()
        return
      }
      // An order about every 20 steps, as a busy player might give them.
      if (worker.stepCount >= nextTurn && worker.stepCount < steps) {
        playerTurn(handle.simulation, tribe, home, rivalHome, random)
        report.issued.legal += 1
        nextTurn = worker.stepCount + 10 + Math.floor(random() * 20)
      }
      if (!illegalSent && illegalAt >= 0 && worker.stepCount >= illegalAt) {
        // Not this page's tribe: every peer must refuse it, and say so.
        const other = match.plan.tribes.find((t) => t !== tribe)!
        handle.simulation.disableAi(other)
        illegalSent = true
        report.issued.illegal += 1
      }
      say(`peer ${match.self} (tribe ${tribe}): step ${worker.stepCount} · delay ${worker.lockstep.delay} · rtt ${Math.round(worker.lockstep.rttMs)} ms`)
      if (worker.stepCount >= steps) {
        resolve()
        return
      }
      setTimeout(frame, 16)
    }
    frame()
  })

  const replay = await worker.exportReplay()
  const again = await createSimulation()
  const { matches } = playReplay(again, replay)
  report.result = {
    replays: matches,
    ground: sameGround(worker, core),
    checkpoints: replay.checkpoints.map((checkpoint) => [checkpoint.step, checkpoint.hash]),
    final: { step: replay.final.step, hash: replay.final.hash },
    delay: worker.lockstep.delay,
    rttMs: worker.lockstep.rttMs,
    elapsedMs: worker.elapsedMs,
  }
  // For the runner, once the other page has come back and played on.
  Object.assign(globalThis, {
    __match: async () => ({
      checkpoints: (await worker.exportReplay()).checkpoints.map((checkpoint) => [checkpoint.step, checkpoint.hash]),
      events: report.events,
    }),
  })
  report.phase = 'done'
  say(`done at step ${replay.final.step}`)
  // Keep the clock running and the channels open: the other page may not be there yet.
  setInterval(() => {
    const now = performance.now()
    worker.tick(now - last)
    last = now
    report.events.push(...worker.takeNetEvents())
  }, 50)
}

main().catch((error: unknown) => {
  console.error(error)
  report.phase = 'failed'
  report.error = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error)
  say(`failed: ${report.error}`)
})
