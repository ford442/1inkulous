import type { GltfAnimation, GltfChannel, GltfModel, GltfPrimitive } from './gltf'

/**
 * Posing a skinned glTF on the CPU: sample a clip at a time, walk the node tree
 * to get every joint's matrix, and blend each vertex between its (up to four)
 * joints — linear blend skinning, as the spec defines it.
 *
 * The game never does this per frame. `scripts/bake-vat.ts` runs it once per
 * frame of each clip and writes the result into a vertex-animation texture
 * (`src/assets/vat.ts`), which the follower shader reads; the tests run it
 * again to prove the texture holds what the skeleton says. No GPU, no DOM.
 */

/** Column-major 4x4 multiply: `a * b`, written into `out` at `at`. */
function multiplyInto(out: Float64Array, at: number, a: ArrayLike<number>, aAt: number, b: ArrayLike<number>, bAt: number): void {
  for (let column = 0; column < 4; column += 1) {
    for (let row = 0; row < 4; row += 1) {
      let sum = 0
      for (let k = 0; k < 4; k += 1) {
        sum += a[aAt + k * 4 + row]! * b[bAt + column * 4 + k]!
      }
      out[at + column * 4 + row] = sum
    }
  }
}

function composeInto(
  out: Float64Array,
  at: number,
  t: readonly number[],
  q: readonly number[],
  s: readonly number[],
): void {
  const length = Math.hypot(q[0]!, q[1]!, q[2]!, q[3]!) || 1
  const x = q[0]! / length
  const y = q[1]! / length
  const z = q[2]! / length
  const w = q[3]! / length
  out[at] = (1 - 2 * (y * y + z * z)) * s[0]!
  out[at + 1] = 2 * (x * y + z * w) * s[0]!
  out[at + 2] = 2 * (x * z - y * w) * s[0]!
  out[at + 3] = 0
  out[at + 4] = 2 * (x * y - z * w) * s[1]!
  out[at + 5] = (1 - 2 * (x * x + z * z)) * s[1]!
  out[at + 6] = 2 * (y * z + x * w) * s[1]!
  out[at + 7] = 0
  out[at + 8] = 2 * (x * z + y * w) * s[2]!
  out[at + 9] = 2 * (y * z - x * w) * s[2]!
  out[at + 10] = (1 - 2 * (x * x + y * y)) * s[2]!
  out[at + 11] = 0
  out[at + 12] = t[0]!
  out[at + 13] = t[1]!
  out[at + 14] = t[2]!
  out[at + 15] = 1
}

/** Where `time` falls among a channel's keys: the key before, the one after and the way between. */
function locate(times: Float32Array, time: number): { a: number; b: number; f: number } {
  const last = times.length - 1
  if (last < 0) {
    return { a: 0, b: 0, f: 0 }
  }
  if (time <= times[0]!) {
    return { a: 0, b: 0, f: 0 }
  }
  if (time >= times[last]!) {
    return { a: last, b: last, f: 0 }
  }
  let lo = 0
  let hi = last
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (times[mid]! <= time) {
      lo = mid
    } else {
      hi = mid
    }
  }
  return { a: lo, b: hi, f: (time - times[lo]!) / (times[hi]! - times[lo]!) }
}

/** The channel's value at `time`, written into `out` (3 or 4 numbers). */
export function sampleChannel(channel: GltfChannel, time: number, out: number[]): void {
  const width = channel.path === 'rotation' ? 4 : 3
  const { a, b, f } = locate(channel.times, time)
  const step = channel.interpolation === 'STEP'
  if (channel.path !== 'rotation') {
    for (let c = 0; c < 3; c += 1) {
      const va = channel.values[a * 3 + c]!
      const vb = channel.values[b * 3 + c]!
      out[c] = step ? va : va + (vb - va) * f
    }
    return
  }
  if (step || a === b) {
    for (let c = 0; c < width; c += 1) {
      out[c] = channel.values[a * 4 + c]!
    }
    return
  }
  // Spherical interpolation, the short way round.
  let dot = 0
  for (let c = 0; c < 4; c += 1) {
    dot += channel.values[a * 4 + c]! * channel.values[b * 4 + c]!
  }
  const sign = dot < 0 ? -1 : 1
  dot = Math.abs(dot)
  let wa = 1 - f
  let wb = f
  if (dot < 0.9995) {
    const angle = Math.acos(dot)
    const sin = Math.sin(angle)
    wa = Math.sin((1 - f) * angle) / sin
    wb = Math.sin(f * angle) / sin
  }
  for (let c = 0; c < 4; c += 1) {
    out[c] = wa * channel.values[a * 4 + c]! + wb * sign * channel.values[b * 4 + c]!
  }
}

/**
 * Every joint's skin matrix (its world matrix times its inverse bind matrix,
 * 16 numbers each, column-major) with `animation` sampled at `time` — or the
 * bind pose when there is none. A model with no skin has no matrices.
 */
export function skinMatrices(model: GltfModel, animation: GltfAnimation | null, time: number): Float64Array {
  const { skin, nodes } = model
  if (!skin) {
    return new Float64Array(0)
  }
  const translation = nodes.map((node) => [...node.translation])
  const rotation = nodes.map((node) => [...node.rotation])
  const scale = nodes.map((node) => [...node.scale])
  const scratch: number[] = [0, 0, 0, 0]
  for (const channel of animation?.channels ?? []) {
    if (channel.node < 0 || channel.node >= nodes.length) {
      continue
    }
    sampleChannel(channel, time, scratch)
    const target = channel.path === 'translation' ? translation : channel.path === 'rotation' ? rotation : scale
    target[channel.node] = scratch.slice(0, channel.path === 'rotation' ? 4 : 3)
  }

  const world = new Float64Array(nodes.length * 16)
  const done = new Uint8Array(nodes.length)
  const local = new Float64Array(16)
  const resolve = (index: number): void => {
    if (done[index]) {
      return
    }
    done[index] = 1
    const parent = nodes[index]!.parent
    if (parent >= 0) {
      // The parent first: resolving it reuses `local`.
      resolve(parent)
    }
    composeInto(local, 0, translation[index]!, rotation[index]!, scale[index]!)
    if (parent < 0) {
      world.set(local, index * 16)
      return
    }
    multiplyInto(world, index * 16, world, parent * 16, local, 0)
  }

  const out = new Float64Array(skin.joints.length * 16)
  skin.joints.forEach((node, joint) => {
    resolve(node)
    multiplyInto(out, joint * 16, world, node * 16, skin.inverseBindMatrices, joint * 16)
  })
  return out
}

/**
 * One primitive's vertices posed by `matrices`: positions and unit normals,
 * three floats a vertex, in the order the primitive stores them.
 */
export function skinPrimitive(
  primitive: GltfPrimitive,
  matrices: Float64Array,
): { positions: Float32Array; normals: Float32Array } {
  const { positions, normals, joints, weights } = primitive
  const count = positions.length / 3
  const outPositions = new Float32Array(positions.length)
  const outNormals = new Float32Array(positions.length)
  if (!joints || !weights) {
    outPositions.set(positions)
    if (normals) {
      outNormals.set(normals)
    }
    return { positions: outPositions, normals: outNormals }
  }
  for (let v = 0; v < count; v += 1) {
    const px = positions[v * 3]!
    const py = positions[v * 3 + 1]!
    const pz = positions[v * 3 + 2]!
    const nx = normals ? normals[v * 3]! : 0
    const ny = normals ? normals[v * 3 + 1]! : 1
    const nz = normals ? normals[v * 3 + 2]! : 0
    let x = 0
    let y = 0
    let z = 0
    let tx = 0
    let ty = 0
    let tz = 0
    for (let k = 0; k < 4; k += 1) {
      const weight = weights[v * 4 + k]!
      if (weight === 0) {
        continue
      }
      const m = joints[v * 4 + k]! * 16
      x += weight * (matrices[m]! * px + matrices[m + 4]! * py + matrices[m + 8]! * pz + matrices[m + 12]!)
      y += weight * (matrices[m + 1]! * px + matrices[m + 5]! * py + matrices[m + 9]! * pz + matrices[m + 13]!)
      z += weight * (matrices[m + 2]! * px + matrices[m + 6]! * py + matrices[m + 10]! * pz + matrices[m + 14]!)
      tx += weight * (matrices[m]! * nx + matrices[m + 4]! * ny + matrices[m + 8]! * nz)
      ty += weight * (matrices[m + 1]! * nx + matrices[m + 5]! * ny + matrices[m + 9]! * nz)
      tz += weight * (matrices[m + 2]! * nx + matrices[m + 6]! * ny + matrices[m + 10]! * nz)
    }
    const length = Math.hypot(tx, ty, tz) || 1
    outPositions[v * 3] = x
    outPositions[v * 3 + 1] = y
    outPositions[v * 3 + 2] = z
    outNormals[v * 3] = tx / length
    outNormals[v * 3 + 1] = ty / length
    outNormals[v * 3 + 2] = tz / length
  }
  return { positions: outPositions, normals: outNormals }
}
