import type { Vec3 } from '../engine/math'
import { screenRay, type Ray, type RayCamera } from '../engine/picking'
import type { InputSnapshot, PointerClick } from '../input/input'
import { BOAT_INSTANCE, BoatState } from '../sim/boat'
import { settle, type SimulationClient } from '../sim/simulation'
import { MAX_BOATS } from '../wasm/core-limits'
import { drawnInstances, type Fog } from './fog'
import type { Planet } from './planet'
import { isSculptModifierIn } from './sculpt'

export { MAX_BOATS }

/**
 * Boats — the crossing a Land Bridge cannot make.
 *
 * The core owns every boat: a boat yard launches one, it sails the sea layer
 * of the nav graph, carries whoever boarded it and lands them on a coast.
 * This module is the glue: it picks a boat under the cursor, keeps which of
 * the player's boats is selected, and turns clicks into orders —
 *
 *   right-click a boat with followers selected: they walk to its dock and
 *   board it;
 *   left-click one of the player's boats: select it;
 *   right-click with a boat selected: sail it there — across open water, or
 *   to the coast nearest a point on land, where it puts its passengers ashore.
 */

/** Stern to bow, and across, as fractions of the planet radius. */
export const BOAT_LENGTH_FRACTION = 0.05
export const BOAT_BEAM_FRACTION = 0.02

/**
 * Added to the state float of the selected boat in the copy handed to the
 * renderer, so the shader rings it. Mirrors SELECTED in boat.wgsl.
 */
export const BOAT_SELECTED = 16

const NOTICE_MS = 2500

export type BoatViewContext = {
  camera: RayCamera
  /** Viewport width / height. */
  aspect: number
}

export type BoatUpdate = {
  /** Clicks this frame that were a boat's: a pick, a boarding or a sailing order. */
  consumed: ReadonlySet<PointerClick>
}

export type Boats = {
  readonly count: number
  /** Stern to bow and across, in world units. */
  readonly length: number
  readonly beam: number
  /** The player's selected boat, or -1. */
  readonly selected: number
  /** A short message about the last order, or null once it has aged out. */
  readonly notice: string | null
  /**
   * The core's boat instance buffer, the selected boat marked: a copy, so
   * re-read it every frame.
   */
  instances: () => Float32Array
  /** The rows to draw: `instances` without the enemy boats in the fog of war. */
  drawn: () => Float32Array
  readonly instanceFloats: number
  update: (deltaMs: number, input: InputSnapshot, view: BoatViewContext) => BoatUpdate
}

export type BoatsOptions = {
  /** The tribe whose boats the player may select and sail; asked each time, as the editor rebuilds. */
  playerTribe: () => number
  /** The player's fog of war: enemy boats in it are neither drawn nor picked. */
  fog?: Fog
}

export function createBoats(planet: Planet, simulation: SimulationClient, options: BoatsOptions): Boats {
  const length = planet.radius * BOAT_LENGTH_FRACTION
  const beam = planet.radius * BOAT_BEAM_FRACTION
  const instanceFloats = simulation.boatInstanceFloats
  let copy = new Float32Array(MAX_BOATS * instanceFloats)
  let selected = -1
  let notice: string | null = null
  let noticeMs = 0

  const say = (text: string) => {
    notice = text
    noticeMs = NOTICE_MS
  }

  let shown = new Float32Array(0)
  const fog = options.fog

  const instances = () => {
    const live = simulation.boatInstances()
    if (copy.length < live.length) {
      copy = new Float32Array(live.length)
    }
    const out = copy.subarray(0, live.length)
    out.set(live)
    if (selected >= 0 && (selected + 1) * instanceFloats <= out.length) {
      out[selected * instanceFloats + BOAT_INSTANCE.state]! += BOAT_SELECTED
    }
    return out
  }

  /** An enemy boat in the fog: as far as a click goes, not there. */
  const hidden = (data: Float32Array, id: number) => {
    const at = id * instanceFloats
    return fog !== undefined && fog.hides(data[at]!, data[at + 1]!, data[at + 2]!, data[at + BOAT_INSTANCE.tribe]!)
  }

  const own = (id: number) => id >= 0 && id < simulation.boatCount && simulation.boatTribe(id) === options.playerTribe()

  return {
    get count() {
      return simulation.boatCount
    },
    length,
    beam,
    get selected() {
      return selected
    },
    get notice() {
      return notice
    },
    instances,
    drawn() {
      const data = instances()
      if (!fog) {
        return data
      }
      if (shown.length < data.length) {
        shown = new Float32Array(data.length)
      }
      return drawnInstances(data, instanceFloats, BOAT_INSTANCE.tribe, fog, shown)
    },
    instanceFloats,

    update(deltaMs: number, input: InputSnapshot, view: BoatViewContext) {
      const consumed = new Set<PointerClick>()
      noticeMs -= deltaMs
      if (noticeMs <= 0) {
        notice = null
      }
      // A boat that sank, or followers picked since: the boat is let go.
      if (!own(selected) || simulation.selectedFollowerCount > 0) {
        selected = -1
      }

      for (const click of input.pointer.clicks) {
        if (click.button === 'middle' || isSculptModifierIn(click.held)) {
          continue
        }
        const ray = screenRay(view.camera, click.ndc.x, click.ndc.y, view.aspect)
        const data = simulation.boatInstances()
        const id = boatIdUnderRay(data, instanceFloats, ray, view.camera.eye, length, (boat) => hidden(data, boat))

        if (click.button === 'left') {
          if (id >= 0 && own(id)) {
            consumed.add(click)
            selected = id
            simulation.clearFollowerSelection()
            say(boatSummary(simulation, id))
          } else {
            selected = -1
          }
          continue
        }

        // Right: followers selected board the boat clicked; otherwise the
        // selected boat sails to the point clicked.
        if (id >= 0 && simulation.selectedFollowerCount > 0) {
          consumed.add(click)
          settle(simulation.orderBoardBoat(id), (sent) => say(sent > 0 ? `${sent} boarding` : boardProblem(simulation, id, options.playerTribe())))
          continue
        }
        if (selected < 0) {
          continue
        }
        const target = planet.pickDirection(ray)
        if (!target) {
          continue
        }
        consumed.add(click)
        const boat = selected
        settle(simulation.orderSailBoat(boat, target), (ok) =>
          say(ok ? (simulation.terrainHeightAt(target) > 0 ? 'sailing to land them there' : 'sailing') : 'no way there by sea'),
        )
      }

      return { consumed }
    },
  }
}

/** "a boat: 3 of 6 aboard, alongside". */
export function boatSummary(simulation: Pick<SimulationClient, 'boatPassengers' | 'boatState' | 'boatCapacity'>, id: number): string {
  const state = simulation.boatState(id)
  const where =
    state === BoatState.sailing || state === BoatState.landing
      ? 'under way'
      : state === BoatState.beached
        ? 'aground'
        : 'right-click the sea or a coast to sail'
  return `a boat: ${simulation.boatPassengers(id)} of ${simulation.boatCapacity} aboard · ${where}`
}

/** Why a boarding order sent nobody, as the HUD says it. */
function boardProblem(simulation: SimulationClient, id: number, playerTribe: number): string {
  if (simulation.boatTribe(id) !== playerTribe) {
    return 'that boat is not ours'
  }
  const state = simulation.boatState(id)
  if (state !== BoatState.moored) {
    return state === BoatState.beached ? 'that boat is aground' : 'that boat is under way'
  }
  if (simulation.boatPassengers(id) >= simulation.boatCapacity) {
    return 'that boat is full'
  }
  return 'nobody selected can board — not the shaman, and only by a boat alongside a shore'
}

/**
 * The boat a ray hits, or -1: each a sphere round its hull, half its length
 * across. Boats on the far side of the planet are skipped with the horizon
 * test followers, huts and trees use.
 */
export function boatIdUnderRay(
  instances: Float32Array,
  stride: number,
  ray: Ray,
  eye: Vec3,
  length: number,
  /** Boats a click passes through: the enemy's, in the fog. */
  skip?: (id: number) => boolean,
): number {
  const count = stride > 0 ? Math.floor(instances.length / stride) : 0
  const reach = length * 0.6
  let best = -1
  let bestDistance = Infinity
  for (let id = 0; id < count; id += 1) {
    const base = id * stride + BOAT_INSTANCE.position
    const px = instances[base]!
    const py = instances[base + 1]!
    const pz = instances[base + 2]!
    if (px * (eye[0] - px) + py * (eye[1] - py) + pz * (eye[2] - pz) <= 0) {
      continue
    }
    const vx = px - ray.origin[0]
    const vy = py - ray.origin[1]
    const vz = pz - ray.origin[2]
    const along = vx * ray.direction[0] + vy * ray.direction[1] + vz * ray.direction[2]
    if (along <= 0) {
      continue
    }
    const off = vx * vx + vy * vy + vz * vz - along * along
    if (off <= reach * reach && along < bestDistance && !skip?.(id)) {
      best = id
      bestDistance = along
    }
  }
  return best
}
