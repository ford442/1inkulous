import type { Vec3 } from '../engine/math'
import { directionToFaceCoords, type PlanetMesh } from '../engine/mesh/cubeSphere'
import { VIEW_EXPLORED, VIEW_VISIBLE } from '../sim/fog'
import type { SimulationClient } from '../sim/simulation'
import type { GameEvent } from './gameEvents'
import type { SpellLanding } from './spellEffects'

/**
 * Fog of war as this page sees it: what the player's tribe has in sight.
 *
 * The core works it out (and holds spells and the AI to it); this reads its
 * bytes and answers for the page — what is drawn, what a click may pick and
 * what is heard. With no viewer (the editor, a match the core plays on its
 * own) nothing is hidden.
 */
export type Fog = {
  /** The tribe whose eyes the page sees through, or -1. */
  readonly viewer: number
  /** A byte a nav node (`VIEW_*`), or null where nothing is hidden. Re-read every frame. */
  view: () => Uint8Array | null
  /**
   * How well the viewer sees the spot under a point (`VIEW_*`). The point is
   * anywhere along the ray from the planet's centre: a direction or a world
   * position alike.
   */
  level: (x: number, y: number, z: number) => number
  /** Whether something of `tribe` standing there is kept from the viewer. */
  hides: (x: number, y: number, z: number, tribe: number) => boolean
  /** Ground nobody of the viewer's has ever seen. */
  unexplored: (direction: Vec3) => boolean
}

export function createFog(
  mesh: Pick<PlanetMesh, 'resolution' | 'weldIds'>,
  simulation: Pick<SimulationClient, 'visibility'>,
  viewer: () => number,
): Fog {
  const stride = mesh.resolution + 1

  const view = () => {
    const tribe = viewer()
    return tribe < 0 ? null : simulation.visibility(tribe)
  }

  /** The nav node (a welded mesh vertex) nearest a point, by the mesh's own grid. */
  const nodeAt = (x: number, y: number, z: number) => {
    const { face, u, v } = directionToFaceCoords(x, y, z)
    const ix = Math.min(mesh.resolution, Math.max(0, Math.round(u * mesh.resolution)))
    const iy = Math.min(mesh.resolution, Math.max(0, Math.round(v * mesh.resolution)))
    return mesh.weldIds[face * stride * stride + iy * stride + ix]!
  }

  const level = (x: number, y: number, z: number) => {
    const bytes = view()
    return bytes ? (bytes[nodeAt(x, y, z)] ?? VIEW_VISIBLE) : VIEW_VISIBLE
  }

  return {
    get viewer() {
      return viewer()
    },
    view,
    level,
    hides: (x, y, z, tribe) => viewer() >= 0 && tribe !== viewer() && level(x, y, z) < VIEW_VISIBLE,
    unexplored: (direction) => level(direction[0], direction[1], direction[2]) < VIEW_EXPLORED,
  }
}

/**
 * The rows of an instance buffer the viewer may see: its own tribe's first, in
 * their order, then whoever else stands in sight. Own first, so that an enemy
 * stepping into view does not move anyone of the player's to another slot (the
 * follower's animation phase goes by slot). The position is the row's first
 * three floats.
 *
 * Returns `data` itself where nothing is hidden, else a view into `scratch`,
 * which must have room for all of it.
 */
export function drawnInstances(
  data: Float32Array,
  stride: number,
  tribeOffset: number,
  fog: Fog,
  scratch: Float32Array,
): Float32Array {
  if (!fog.view()) {
    return data
  }
  const viewer = fog.viewer
  let used = 0
  for (const own of [true, false]) {
    for (let at = 0; at + stride <= data.length; at += stride) {
      const tribe = data[at + tribeOffset]!
      if ((tribe === viewer) !== own || fog.hides(data[at]!, data[at + 1]!, data[at + 2]!, tribe)) {
        continue
      }
      scratch.set(data.subarray(at, at + stride), used)
      used += stride
    }
  }
  return scratch.subarray(0, used)
}

/** Whether the viewer hears and sees this happen. Its own tribe's doings always reach it. */
export function witnesses(fog: Fog, event: GameEvent): boolean {
  if (fog.viewer < 0) {
    return true
  }
  if ('tribe' in event && event.tribe === fog.viewer) {
    return true
  }
  if (event.type === 'converted' && event.from === fog.viewer) {
    return true
  }
  const seen = (point: Vec3) => fog.level(point[0], point[1], point[2]) === VIEW_VISIBLE
  if (event.type === 'bolt' && seen(event.origin)) {
    return true
  }
  // A death nobody could place is nobody's to have seen.
  return event.position !== null && seen(event.position)
}

/** Whether the viewer sees this spell land. */
export function witnessesLanding(fog: Fog, landing: SpellLanding): boolean {
  return (
    fog.viewer < 0 ||
    landing.tribe === fog.viewer ||
    fog.level(landing.target[0], landing.target[1], landing.target[2]) === VIEW_VISIBLE
  )
}
