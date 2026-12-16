/**
 * What the renderer adds to the followers it draws, for animation only.
 *
 * The core's instance buffer says whether a follower is walking, what role it
 * has and whether it is casting; it does not say who is felling a tree or
 * trading blows, because nothing in the simulation needs to ask. The animated
 * pawn wants to know, so the renderer works it out from what it already has —
 * the follower and tree instance data it uploads — and sets three flag bits
 * the core never uses, on a copy. The simulation, the instance layout and the
 * state hash do not see any of it.
 *
 * - **chopping**: a brave standing within reach of a tree that has taken some
 *   chopping and is not yet down.
 * - **fighting**: a warrior or firewarrior standing with an enemy in reach.
 * - **dying**: not a live follower at all but the ghost of one the core has
 *   already removed, drawn for the length of the death clip. Its age rides in
 *   the flags, in 64ths of a second, so the shader needs no clock of its own
 *   for it.
 *
 * Everything is a view: nothing here is written back.
 */

/** Bits above anything the core sets (kFlag* and the role stop at bit 6). */
export const FLAG_CHOPPING = 1 << 20
export const FLAG_FIGHTING = 1 << 21
export const FLAG_DYING = 1 << 22
/** A ghost's age is `(flags >> AGE_SHIFT) & AGE_MASK` 64ths of a second. */
export const AGE_SHIFT = 8
export const AGE_MASK = 127
export const AGE_TICKS = 64

const FLAG_WALKING = 1 << 1
const FLAG_CASTING = 1 << 6
const ROLE_SHIFT = 3
const ROLE_MASK = 7
const ROLE_BRAVE = 0
const ROLE_WARRIOR = 1
const ROLE_FIREWARRIOR = 3

/** Follower instance layout, in floats: position(3), heading(3), tribe, flags, then the previous pose. */
const TRIBE = 6
const FLAGS = 7
/** Tree instance layout: position(3), heading(3), size, chop progress. */
const TREE_PROGRESS = 7

/** How near counts as "at it", in planet radii: a little past the core's own reach. */
export const CHOP_REACH = 0.07
export const FIGHT_REACH = 0.06

/** The flags a follower carries once its activity is known. */
export function roleOf(flags: number): number {
  return (flags >> ROLE_SHIFT) & ROLE_MASK
}

/** A cell-keyed index of points, for "who is near whom" in a thousand-follower crowd without n². */
function bucket(size: number) {
  const cells = new Map<number, number[]>()
  const key = (x: number, y: number, z: number) => {
    const ix = Math.floor(x / size) + 512
    const iy = Math.floor(y / size) + 512
    const iz = Math.floor(z / size) + 512
    return (ix * 1024 + iy) * 1024 + iz
  }
  return {
    add(index: number, x: number, y: number, z: number) {
      const k = key(x, y, z)
      const list = cells.get(k)
      if (list) list.push(index)
      else cells.set(k, [index])
    },
    /** Calls `visit` for every index in the 27 cells round the point, until it returns true. */
    near(x: number, y: number, z: number, visit: (index: number) => boolean) {
      for (let dx = -1; dx <= 1; dx += 1) {
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dz = -1; dz <= 1; dz += 1) {
            const list = cells.get(key(x + dx * size, y + dy * size, z + dz * size))
            if (list) {
              for (const index of list) {
                if (visit(index)) return true
              }
            }
          }
        }
      }
      return false
    },
  }
}

/**
 * Copies `followers` into `out` with the activity bits set, and returns the
 * count of floats copied. `out` must hold at least as many floats as `followers`.
 * Distances are in the instance data's own units; `radius` is the planet's, so
 * the reaches above (in planet radii) can be turned into them.
 */
export function markActivity(
  followers: Float32Array,
  stride: number,
  trees: Float32Array,
  treeStride: number,
  radius: number,
  out: Float32Array,
): number {
  const length = Math.floor(followers.length / stride) * stride
  out.set(followers.subarray(0, length))
  const count = length / stride
  if (count === 0) {
    return 0
  }

  const chopReach = CHOP_REACH * radius
  const fightReach = FIGHT_REACH * radius

  // Trees with some chopping done and not down yet.
  const chopped = bucket(chopReach)
  const treeCount = Math.floor(trees.length / treeStride)
  const felling: number[] = []
  for (let t = 0; t < treeCount; t += 1) {
    const at = t * treeStride
    const progress = trees[at + TREE_PROGRESS]!
    if (progress > 0 && progress < 1) {
      chopped.add(felling.length, trees[at]!, trees[at + 1]!, trees[at + 2]!)
      felling.push(at)
    }
  }

  // Warriors look for enemies, so everyone goes into one index by tribe-blind
  // position and the tribe is compared on the way out.
  const crowd = bucket(fightReach)
  let fighters = 0
  for (let f = 0; f < count; f += 1) {
    const at = f * stride
    crowd.add(f, out[at]!, out[at + 1]!, out[at + 2]!)
    const role = roleOf(out[at + FLAGS]!)
    if (role === ROLE_WARRIOR || role === ROLE_FIREWARRIOR) fighters += 1
  }

  for (let f = 0; f < count; f += 1) {
    const at = f * stride
    const flags = out[at + FLAGS]!
    if ((flags & (FLAG_WALKING | FLAG_CASTING)) !== 0) {
      continue
    }
    const x = out[at]!
    const y = out[at + 1]!
    const z = out[at + 2]!
    const role = roleOf(flags)
    if (role === ROLE_BRAVE && felling.length > 0) {
      const found = chopped.near(x, y, z, (index) => {
        const tree = felling[index]!
        return Math.hypot(trees[tree]! - x, trees[tree + 1]! - y, trees[tree + 2]! - z) <= chopReach
      })
      if (found) {
        out[at + FLAGS] = flags | FLAG_CHOPPING
      }
    } else if ((role === ROLE_WARRIOR || role === ROLE_FIREWARRIOR) && fighters > 0) {
      const tribe = out[at + TRIBE]!
      const found = crowd.near(x, y, z, (other) => {
        if (other === f) return false
        const o = other * stride
        return out[o + TRIBE] !== tribe && Math.hypot(out[o]! - x, out[o + 1]! - y, out[o + 2]! - z) <= fightReach
      })
      if (found) {
        out[at + FLAGS] = flags | FLAG_FIGHTING
      }
    }
  }
  return length
}

/** Length of the death clip plus a beat, in seconds: how long a ghost is kept. */
export const GHOST_SECONDS = 1.2
/** Most ghosts at once; a massacre shows its first few dozen. */
export const MAX_GHOSTS = 64

export type Ghost = {
  /** The follower's last drawn pose: position(3), heading(3), tribe, flags, previous pose(6). */
  readonly instance: Float32Array
  /** Seconds since it died. */
  age: number
}

/**
 * A ghost's instance for drawing: the last pose, standing still (previous equals
 * current, so nothing glides), with the dying bit and its age in the flags.
 */
export function ghostInstance(ghost: Ghost, stride: number, out: Float32Array, at: number): void {
  const base = at * stride
  out.set(ghost.instance, base)
  // Hold still: the previous pose is the current one.
  for (let i = 0; i < 3; i += 1) {
    out[base + 8 + i] = ghost.instance[i]!
    out[base + 11 + i] = ghost.instance[3 + i]!
  }
  const age = Math.min(AGE_MASK, Math.floor(ghost.age * AGE_TICKS))
  // A casting or selected follower does not die casting or selected.
  const keep = (ghost.instance[FLAGS]! & ((ROLE_MASK << ROLE_SHIFT) | 4)) >>> 0
  out[base + FLAGS] = FLAG_DYING | (age << AGE_SHIFT) | keep
}

/**
 * The follower a death belongs to: the nearest of the same tribe in the last
 * frame's instances, if one stood within `reach` of where the core says it
 * fell, as a copy of its pose; otherwise null. Deaths are events, not
 * followers, so this is how a ghost finds its heading and its role.
 */
export function findDead(
  last: Float32Array,
  count: number,
  stride: number,
  position: readonly [number, number, number],
  tribe: number,
  reach: number,
): Float32Array | null {
  let best = -1
  let bestDistance = reach
  for (let f = 0; f < count; f += 1) {
    const at = f * stride
    if (Math.round(last[at + TRIBE]!) !== tribe) continue
    const d = Math.hypot(last[at]! - position[0], last[at + 1]! - position[1], last[at + 2]! - position[2])
    if (d <= bestDistance) {
      best = f
      bestDistance = d
    }
  }
  return best < 0 ? null : last.slice(best * stride, best * stride + stride)
}

/** A pose at `position` facing any way along the ground, for a death nobody can be matched to. */
export function anonymousPose(position: readonly [number, number, number], tribe: number, stride: number): Float32Array {
  const [x, y, z] = position
  const length = Math.hypot(x, y, z) || 1
  const up = [x / length, y / length, z / length] as const
  const axis = Math.abs(up[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]
  let hx = up[1] * axis[2]! - up[2] * axis[1]!
  let hy = up[2] * axis[0]! - up[0] * axis[2]!
  let hz = up[0] * axis[1]! - up[1] * axis[0]!
  const norm = Math.hypot(hx, hy, hz) || 1
  hx /= norm
  hy /= norm
  hz /= norm
  const pose = new Float32Array(stride)
  pose.set([x, y, z, hx, hy, hz, tribe, 0])
  return pose
}
