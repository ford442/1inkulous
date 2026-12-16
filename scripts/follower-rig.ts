/**
 * The follower with a skeleton: a rigged, animated pawn written as a .glb, so
 * the vertex-animation bake (`scripts/bake-vat.ts`) has a skinned glTF to
 * sample without depending on art from outside the repository.
 *
 * It is the procedural pawn's cousin: the same lathed torso, the same warrior's
 * headband and club (materials named `band` and `club`, which is how the
 * renderer knows them), plus the two arms and two legs a walk needs. Eleven
 * joints; every vertex is weighted to one joint, except the torso, which
 * blends hips to chest to head so it bends instead of folding. Six clips, each
 * written as keyframes the way an artist's export would be: `idle`, `walk`,
 * `chop`, `pray`, `fight` loop; `death` plays once and ends lying down.
 *
 * Authored at a height of 1, facing +Z with +Y up. "Right" is +X. A positive
 * rotation about X tips the up-vector toward +Z, so a hanging limb swings
 * backward with it and forward with a negative one.
 */
import { buildGlb } from './glb-writer.ts'

// --- the skeleton -------------------------------------------------------------------

type Vec3 = readonly [number, number, number]

type Joint = { name: string; parent: number; world: Vec3 }

/** Eleven joints, parents before children. Positions are the bind pose, in world space. */
const JOINTS: readonly Joint[] = [
  { name: 'hips', parent: -1, world: [0, 0.3, 0] },
  { name: 'chest', parent: 0, world: [0, 0.48, 0] },
  { name: 'head', parent: 1, world: [0, 0.66, 0] },
  { name: 'shoulderL', parent: 1, world: [-0.25, 0.54, 0] },
  { name: 'elbowL', parent: 3, world: [-0.25, 0.4, 0] },
  { name: 'shoulderR', parent: 1, world: [0.25, 0.54, 0] },
  { name: 'elbowR', parent: 5, world: [0.25, 0.4, 0] },
  { name: 'hipL', parent: 0, world: [-0.11, 0.3, 0] },
  { name: 'kneeL', parent: 7, world: [-0.11, 0.165, 0] },
  { name: 'hipR', parent: 0, world: [0.11, 0.3, 0] },
  { name: 'kneeR', parent: 9, world: [0.11, 0.165, 0] },
]
const J = Object.fromEntries(JOINTS.map((joint, index) => [joint.name, index])) as Record<string, number>

export const RIG_JOINT_COUNT = JOINTS.length

// --- the mesh ---------------------------------------------------------------------------

type Weights = readonly (readonly [joint: number, weight: number])[]

type Part = {
  material: string
  color: readonly [number, number, number, number]
  positions: number[]
  normals: number[]
  joints: number[]
  weights: number[]
}

function newPart(material: string, color: Part['color']): Part {
  return { material, color, positions: [], normals: [], joints: [], weights: [] }
}

/** One flat-shaded triangle: its face normal on all three corners, each corner weighted by `weigh`. */
function triangle(part: Part, a: Vec3, b: Vec3, c: Vec3, weigh: (at: Vec3) => Weights): void {
  const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
  let nx = e1[1]! * e2[2]! - e1[2]! * e2[1]!
  let ny = e1[2]! * e2[0]! - e1[0]! * e2[2]!
  let nz = e1[0]! * e2[1]! - e1[1]! * e2[0]!
  const length = Math.hypot(nx, ny, nz) || 1
  nx /= length
  ny /= length
  nz /= length
  for (const corner of [a, b, c]) {
    part.positions.push(corner[0], corner[1], corner[2])
    part.normals.push(nx, ny, nz)
    const slots = weigh(corner)
    const total = slots.reduce((sum, [, weight]) => sum + weight, 0) || 1
    for (let slot = 0; slot < 4; slot += 1) {
      const entry = slots[slot]
      part.joints.push(entry ? entry[0] : 0)
      part.weights.push(entry ? entry[1] / total : 0)
    }
  }
}

const only = (joint: number) => (): Weights => [[joint, 1]]

/**
 * A box, wound counter-clockwise from outside, all of it on one joint. `caps`
 * says which ends are drawn: a limb's ends inside the torso or against the next
 * segment are never seen, and a vertex costs a texel at every baked frame.
 */
function box(
  part: Part,
  center: Vec3,
  half: Vec3,
  y0: number,
  y1: number,
  weigh: (at: Vec3) => Weights,
  caps: 'top' | 'bottom' | 'both' | 'none' = 'none',
): void {
  const corner = (sx: number, y: number, sz: number): Vec3 => [center[0] + sx * half[0], y, center[2] + sz * half[2]]
  const lo = [corner(-1, y0, -1), corner(1, y0, -1), corner(1, y0, 1), corner(-1, y0, 1)] as const
  const hi = [corner(-1, y1, -1), corner(1, y1, -1), corner(1, y1, 1), corner(-1, y1, 1)] as const
  for (let side = 0; side < 4; side += 1) {
    const n = (side + 1) % 4
    triangle(part, lo[side]!, hi[side]!, lo[n]!, weigh)
    triangle(part, lo[n]!, hi[side]!, hi[n]!, weigh)
  }
  if (caps === 'top' || caps === 'both') {
    triangle(part, hi[0], hi[3], hi[2], weigh)
    triangle(part, hi[0], hi[2], hi[1], weigh)
  }
  if (caps === 'bottom' || caps === 'both') {
    triangle(part, lo[0], lo[1], lo[2], weigh)
    triangle(part, lo[0], lo[2], lo[3], weigh)
  }
}

const SEGMENTS = 8
/** The torso and head as (height, radius) pairs, the procedural pawn's profile on a pair of legs. */
const TORSO: readonly (readonly [number, number])[] = [
  [0.3, 0.3],
  [0.38, 0.29],
  [0.5, 0.21],
  [0.62, 0.17],
  [0.7, 0.29],
  [0.86, 0.27],
  [1.0, 0.07],
]

/** Hips below the waist, chest through the ribs, head above the neck, blended between. */
const torsoWeights = ([, y]: Vec3): Weights => {
  const smooth = (edge0: number, edge1: number) => {
    const t = Math.min(Math.max((y - edge0) / (edge1 - edge0), 0), 1)
    return t * t * (3 - 2 * t)
  }
  const toChest = smooth(0.36, 0.5)
  const toHead = smooth(0.6, 0.68)
  const slots: [number, number][] = []
  for (const [joint, weight] of [
    [J.hips!, 1 - toChest],
    [J.chest!, toChest * (1 - toHead)],
    [J.head!, toHead],
  ] as const) {
    if (weight > 1e-6) {
      slots.push([joint, weight])
    }
  }
  return slots
}

/** The three parts of the rigged pawn, ready to write. */
export function riggedParts(): Part[] {
  const body = newPart('body', [0.55, 0.55, 0.55, 1])
  const band = newPart('band', [0.95, 0.92, 0.84, 1])
  const club = newPart('club', [0.3, 0.19, 0.1, 1])

  const ring = (level: readonly [number, number], segment: number): Vec3 => {
    const angle = (segment / SEGMENTS) * Math.PI * 2
    return [Math.cos(angle) * level[1], level[0], Math.sin(angle) * level[1]]
  }
  for (let band_ = 0; band_ < TORSO.length - 1; band_ += 1) {
    for (let segment = 0; segment < SEGMENTS; segment += 1) {
      const next = (segment + 1) % SEGMENTS
      const a = ring(TORSO[band_]!, segment)
      const b = ring(TORSO[band_]!, next)
      const c = ring(TORSO[band_ + 1]!, segment)
      const d = ring(TORSO[band_ + 1]!, next)
      triangle(body, a, c, b, torsoWeights)
      triangle(body, b, c, d, torsoWeights)
    }
  }
  const crown = TORSO[TORSO.length - 1]!
  for (let segment = 0; segment < SEGMENTS; segment += 1) {
    const next = (segment + 1) % SEGMENTS
    triangle(body, ring(crown, next), ring(crown, segment), [0, 1, 0], torsoWeights)
  }

  // The headband: a short band of quads round the brow, on the head.
  for (let segment = 0; segment < SEGMENTS; segment += 1) {
    const next = (segment + 1) % SEGMENTS
    const a = ring([0.72, 0.32], segment)
    const b = ring([0.72, 0.32], next)
    const c = ring([0.8, 0.32], segment)
    const d = ring([0.8, 0.32], next)
    triangle(band, a, c, b, only(J.head!))
    triangle(band, b, c, d, only(J.head!))
  }

  // Legs: a thigh on the hip joint and a shin on the knee, either side.
  for (const [side, hip, knee] of [[-1, J.hipL!, J.kneeL!], [1, J.hipR!, J.kneeR!]] as const) {
    box(body, [side * 0.11, 0, 0], [0.055, 0, 0.06], 0.165, 0.31, only(hip))
    box(body, [side * 0.11, 0, 0.01], [0.05, 0, 0.065], 0, 0.165, only(knee), 'bottom')
  }
  // Arms: the upper arm on the shoulder, the forearm on the elbow.
  for (const [side, shoulder, elbow] of [[-1, J.shoulderL!, J.elbowL!], [1, J.shoulderR!, J.elbowR!]] as const) {
    box(body, [side * 0.25, 0, 0], [0.05, 0, 0.05], 0.4, 0.55, only(shoulder))
    box(body, [side * 0.25, 0, 0], [0.045, 0, 0.045], 0.26, 0.4, only(elbow), 'bottom')
  }
  // The club, in the right hand and so on the forearm: it swings with it.
  box(club, [0.31, 0, 0.02], [0.025, 0, 0.025], 0.24, 0.5, only(J.elbowR!))
  box(club, [0.31, 0, 0.02], [0.06, 0, 0.06], 0.5, 0.82, only(J.elbowR!), 'top')

  return [body, band, club]
}

// --- the clips --------------------------------------------------------------------------

type Euler = readonly [x: number, y: number, z: number]

/** What a clip asks of the skeleton at one moment: joint rotations (Euler, radians), the hips' own offset and scale. */
type Pose = {
  rotation: Readonly<Record<string, Euler>>
  /** Added to the hips' bind translation. */
  hips?: Vec3
  hipsScale?: number
}

export type RigClip = {
  name: string
  /** Seconds for one cycle (or the whole of a one-shot). */
  duration: number
  loop: boolean
  /** Keyframes written: the cycle's length, plus a closing key for a loop. */
  keys: number
  pose: (t: number) => Pose
}

const TAU = Math.PI * 2
const smooth = (t: number) => {
  const x = Math.min(Math.max(t, 0), 1)
  return x * x * (3 - 2 * x)
}
const between = (t: number, a: number, b: number) => smooth((t - a) / (b - a))

export const RIG_CLIPS: readonly RigClip[] = [
  {
    name: 'idle',
    duration: 2.4,
    loop: true,
    keys: 12,
    pose: (t) => {
      const s = Math.sin(t * TAU)
      return {
        rotation: {
          chest: [0.05 * s, 0, 0],
          head: [0.04 * s, 0.22 * Math.sin(t * TAU + 1), 0],
          shoulderL: [0, 0, -0.08 - 0.05 * s],
          shoulderR: [0, 0, 0.08 + 0.05 * s],
        },
        hips: [0, 0.006 * s, 0],
      }
    },
  },
  {
    name: 'walk',
    duration: 0.8,
    loop: true,
    keys: 8,
    pose: (t) => {
      const phase = t * TAU
      const swing = Math.sin(phase)
      const lift = (p: number) => 0.8 * Math.max(0, Math.cos(p))
      return {
        rotation: {
          hipL: [-0.7 * swing, 0, 0],
          kneeL: [lift(phase), 0, 0],
          hipR: [0.7 * swing, 0, 0],
          kneeR: [lift(phase + Math.PI), 0, 0],
          shoulderL: [0.6 * swing, 0, -0.05],
          elbowL: [-0.35, 0, 0],
          shoulderR: [-0.6 * swing, 0, 0.05],
          elbowR: [-0.35, 0, 0],
          chest: [0.06, 0.16 * swing, 0],
          head: [-0.06, -0.12 * swing, 0],
        },
        hips: [0, 0.018 * Math.cos(2 * phase), 0],
      }
    },
  },
  {
    // The right arm raises the axe overhead, brings it down hard and eases back.
    name: 'chop',
    duration: 0.9,
    loop: true,
    keys: 12,
    pose: (t) => {
      const up = between(t, 0, 0.5) - between(t, 0.5, 0.58)
      const down = between(t, 0.5, 0.6) - between(t, 0.6, 1)
      const raise = -(0.4 + 2.2 * up) + 1.1 * down
      return {
        rotation: {
          shoulderR: [raise, 0, 0.1],
          elbowR: [-0.5 + 0.35 * down, 0, 0],
          shoulderL: [-0.7, 0, -0.1],
          elbowL: [-0.6, 0, 0],
          chest: [0.12 + 0.35 * down - 0.1 * up, 0.15 * (up - down), 0],
          hipL: [-0.25, 0, 0],
          hipR: [0.2, 0, 0],
          head: [0.12 * down, 0, 0],
        },
        hips: [0, -0.02 * down, 0.01 * down],
      }
    },
  },
  {
    // Both arms lifted, the head bowed, a slow sway.
    name: 'pray',
    duration: 2.4,
    loop: true,
    keys: 12,
    pose: (t) => {
      const s = Math.sin(t * TAU)
      const c = Math.cos(t * TAU)
      return {
        rotation: {
          shoulderL: [-2.5 - 0.12 * s, 0, -0.25],
          elbowL: [-0.55 - 0.1 * s, 0, 0],
          shoulderR: [-2.5 - 0.12 * s, 0, 0.25],
          elbowR: [-0.55 - 0.1 * s, 0, 0],
          head: [0.28 + 0.1 * s, 0, 0],
          chest: [0.04 * c, 0, 0.05 * s],
          hipL: [0.1, 0, 0],
          kneeL: [0.1, 0, 0],
          hipR: [0.1, 0, 0],
          kneeR: [0.1, 0, 0],
        },
        hips: [0, -0.012 + 0.006 * c, 0],
      }
    },
  },
  {
    // A wind-up and a heavy swing of the club arm over a lunge.
    name: 'fight',
    duration: 0.7,
    loop: true,
    keys: 10,
    pose: (t) => {
      const wind = between(t, 0, 0.4) - between(t, 0.4, 0.5)
      const strike = between(t, 0.4, 0.5) - between(t, 0.5, 1)
      return {
        rotation: {
          shoulderR: [-(0.5 + 1.9 * wind) + 1.7 * strike, 0, 0.15],
          elbowR: [-0.4 + 0.2 * strike, 0, 0],
          shoulderL: [-1.0, 0, -0.2],
          elbowL: [-0.9, 0, 0],
          chest: [0.15 + 0.2 * strike, 0.5 * (wind - 1.4 * strike), 0],
          hipL: [-0.55, 0, 0],
          kneeL: [0.35, 0, 0],
          hipR: [0.4, 0, 0],
          kneeR: [0.5, 0, 0],
          head: [-0.1, -0.2 * (wind - 1.4 * strike), 0],
        },
        hips: [0, -0.04, 0.03 * strike - 0.01 * wind],
      }
    },
  },
  {
    // Falls backward and ends lying down, then sinks away.
    name: 'death',
    duration: 1.1,
    loop: false,
    keys: 12,
    pose: (t) => {
      const fall = between(t, 0, 0.55)
      const sink = between(t, 0.7, 1)
      return {
        rotation: {
          hips: [-Math.PI / 2 * fall, 0, 0],
          chest: [-0.15 * fall, 0, 0],
          head: [-0.2 * fall, 0.2 * fall, 0],
          shoulderL: [-0.6 * fall, 0, -0.9 * fall],
          shoulderR: [-0.9 * fall, 0, 0.8 * fall],
          hipL: [0.15 * fall, 0, 0],
          hipR: [0.35 * fall, 0, 0],
        },
        hips: [0, -0.18 * fall - 0.12 * sink, 0],
        hipsScale: 1 - 0.95 * sink,
      }
    },
  },
]

/** Quaternion (x y z w) of Euler angles applied about X, then Y, then Z. */
function quaternion([x, y, z]: Euler): [number, number, number, number] {
  const [cx, sx] = [Math.cos(x / 2), Math.sin(x / 2)]
  const [cy, sy] = [Math.cos(y / 2), Math.sin(y / 2)]
  const [cz, sz] = [Math.cos(z / 2), Math.sin(z / 2)]
  // q = qz * qy * qx
  return [
    cz * cy * sx - sz * sy * cx,
    cz * sy * cx + sz * cy * sx,
    sz * cy * cx - cz * sy * sx,
    cz * cy * cx + sz * sy * sx,
  ]
}

// --- writing it -------------------------------------------------------------------------

/** The follower rig as a .glb: skinned mesh, skeleton and every clip. */
export function riggedFollowerGlb(): Uint8Array {
  const parts = riggedParts()
  const chunks: Uint8Array[] = []
  let size = 0
  const bufferViews: object[] = []
  const accessors: object[] = []

  const add = (data: Uint8Array, target?: number): number => {
    const start = size
    const padded = (data.length + 3) & ~3
    chunks.push(data, new Uint8Array(padded - data.length))
    size += padded
    bufferViews.push({ buffer: 0, byteOffset: start, byteLength: data.length, ...(target ? { target } : {}) })
    return bufferViews.length - 1
  }
  const bytes = (array: Float32Array | Uint16Array) => new Uint8Array(array.buffer, array.byteOffset, array.byteLength)
  const accessor = (
    data: Float32Array | Uint16Array,
    componentType: number,
    type: string,
    count: number,
    extra: object = {},
    target?: number,
  ): number => {
    accessors.push({ bufferView: add(bytes(data), target), componentType, count, type, ...extra })
    return accessors.length - 1
  }

  const materials = parts.map((part) => ({
    name: part.material,
    pbrMetallicRoughness: { baseColorFactor: [...part.color] },
  }))
  const primitives = parts.map((part, material) => {
    const positions = new Float32Array(part.positions)
    const min = [Infinity, Infinity, Infinity]
    const max = [-Infinity, -Infinity, -Infinity]
    for (let i = 0; i < positions.length; i += 3) {
      for (let axis = 0; axis < 3; axis += 1) {
        min[axis] = Math.min(min[axis]!, positions[i + axis]!)
        max[axis] = Math.max(max[axis]!, positions[i + axis]!)
      }
    }
    return {
      attributes: {
        POSITION: accessor(positions, 5126, 'VEC3', positions.length / 3, { min, max }, 34962),
        NORMAL: accessor(new Float32Array(part.normals), 5126, 'VEC3', positions.length / 3, {}, 34962),
        JOINTS_0: accessor(new Uint16Array(part.joints), 5123, 'VEC4', positions.length / 3, {}, 34962),
        WEIGHTS_0: accessor(new Float32Array(part.weights), 5126, 'VEC4', positions.length / 3, {}, 34962),
      },
      material,
      mode: 4,
    }
  })

  // Nodes: 0 the scene root, 1 the skinned mesh, then one per joint.
  const jointNode = (joint: number) => 2 + joint
  const nodes: object[] = [
    { name: 'follower', children: [1, jointNode(0)] },
    { name: 'follower-mesh', mesh: 0, skin: 0 },
  ]
  JOINTS.forEach((joint) => {
    const parent = joint.parent < 0 ? [0, 0, 0] : JOINTS[joint.parent]!.world
    nodes.push({
      name: joint.name,
      translation: joint.world.map((v, axis) => +(v - parent[axis]!).toFixed(6)),
      ...(JOINTS.some((other) => other.parent === JOINTS.indexOf(joint))
        ? { children: JOINTS.flatMap((other, index) => (other.parent === JOINTS.indexOf(joint) ? [jointNode(index)] : [])) }
        : {}),
    })
  })

  const inverseBind = new Float32Array(JOINTS.length * 16)
  JOINTS.forEach((joint, index) => {
    inverseBind.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -joint.world[0], -joint.world[1], -joint.world[2], 1], index * 16)
  })
  const skin = {
    joints: JOINTS.map((_, index) => jointNode(index)),
    inverseBindMatrices: accessor(inverseBind, 5126, 'MAT4', JOINTS.length),
    skeleton: jointNode(0),
  }

  const animations = RIG_CLIPS.map((clip) => {
    const count = clip.loop ? clip.keys + 1 : clip.keys
    const times = new Float32Array(count)
    const samples: Pose[] = []
    for (let k = 0; k < count; k += 1) {
      // A loop's closing key repeats the first, so it wraps without a hitch.
      const t = clip.loop ? k / clip.keys : k / (clip.keys - 1)
      times[k] = t * clip.duration
      samples.push(clip.pose(clip.loop && k === clip.keys ? 0 : t))
    }
    const input = accessor(times, 5126, 'SCALAR', count, { min: [0], max: [clip.duration] })
    const samplers: object[] = []
    const channels: object[] = []
    const channel = (node: number, path: string, data: Float32Array, type: string) => {
      samplers.push({ input, output: accessor(data, 5126, type, count), interpolation: 'LINEAR' })
      channels.push({ sampler: samplers.length - 1, target: { node, path } })
    }
    for (const joint of JOINTS) {
      const index = JOINTS.indexOf(joint)
      const rotations = new Float32Array(count * 4)
      samples.forEach((pose, k) => rotations.set(quaternion(pose.rotation[joint.name] ?? [0, 0, 0]), k * 4))
      channel(jointNode(index), 'rotation', rotations, 'VEC4')
    }
    const hips = new Float32Array(count * 3)
    const hipsScale = new Float32Array(count * 3)
    samples.forEach((pose, k) => {
      const offset = pose.hips ?? [0, 0, 0]
      hips.set([JOINTS[0]!.world[0] + offset[0], JOINTS[0]!.world[1] + offset[1], JOINTS[0]!.world[2] + offset[2]], k * 3)
      const scale = pose.hipsScale ?? 1
      hipsScale.set([scale, scale, scale], k * 3)
    })
    channel(jointNode(0), 'translation', hips, 'VEC3')
    if (samples.some((pose) => pose.hipsScale !== undefined)) {
      channel(jointNode(0), 'scale', hipsScale, 'VEC3')
    }
    return { name: clip.name, samplers, channels }
  })

  const bin = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    bin.set(chunk, at)
    at += chunk.length
  }
  return buildGlb(
    {
      asset: { version: '2.0', generator: '1inkulous scripts/follower-rig' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes,
      meshes: [{ name: 'follower', primitives }],
      skins: [skin],
      animations,
      materials,
      accessors,
      bufferViews,
      buffers: [{ byteLength: bin.length }],
    },
    bin,
  )
}
