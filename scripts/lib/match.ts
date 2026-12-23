/**
 * A match for peers to play in a test: the world built once and its log kept,
 * a player who clicks at random but legally (mostly), and the comparison of
 * two cores' checkpoints. Shared by the lockstep and rejoin tests, which run it
 * over the loopback harness (./loopback.ts).
 */
import type { Vec3 } from '../../src/engine/math.ts'
import { createGame } from '../../src/game/game.ts'
import type { Seat } from '../../src/sim/commands.ts'
import { createSimulationHandle } from '../../src/sim/handle.ts'
import { HUT_KIND_COUNT, SPELL_COUNT } from '../../src/sim/protocol.ts'
import type { StampedCommand } from '../../src/sim/replay.ts'
import { createSimulation, type Simulation } from '../../src/sim/simulation.ts'
import type { Scenario } from '../../src/world/schema.ts'
import type { Peer } from './loopback.ts'

export type Built = { log: readonly StampedCommand[]; shadow: Simulation; homes: (Vec3 | null)[]; tribes: number[] }

/** A world built in-process, its log recorded; every tribe on the AI unless `human` says otherwise. */
export async function buildMatch(scenario: Scenario, seed: number, human: readonly number[] = []): Promise<Built> {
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

export const seatFor = (tribe: number): Seat => ({ tribe, controls: tribe >= 0 ? [tribe] : [], world: false })

export const normalize = (v: Vec3): Vec3 => {
  const length = Math.hypot(...v) || 1
  return [v[0] / length, v[1] / length, v[2] / length]
}

/**
 * What a player might click: select some of theirs, send them, cast, build,
 * chop — through the client, as the game would. Now and then something they
 * may not do, which every peer must refuse alike; returns how many of those.
 */
export function playerTurn(peer: Peer, tribe: number, built: Built, random: () => number, quiet: boolean): number {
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

/** Checkpoints two cores both took, and the first they disagree on. */
export function compareCheckpoints(a: Simulation, b: Simulation) {
  const theirs = new Map(b.checkpoints().map((c) => [c.step, c.hash]))
  const shared = a.checkpoints().filter((c) => theirs.has(c.step))
  const parted = shared.find((c) => theirs.get(c.step) !== c.hash) ?? null
  return { shared: shared.length, parted }
}
