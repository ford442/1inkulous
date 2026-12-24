import type { PlanetMesh } from './cubeSphere'
import { COARSEST_RESOLUTION } from '../culling'

/**
 * The planet cut into square patches of its own grid, for the GPU to cull and
 * to draw at a level of detail each (src/engine/terrainPatches.ts).
 *
 * A patch is a window on the mesh's vertices and owns none: whatever level it is
 * drawn at, it is an index list over the one vertex buffer that sculpting,
 * the normals pass and picking share. Level `n` draws every `2^n`th row and
 * column of it.
 */

/** Quads along a patch's edge. The index pass writes one patch a workgroup, a quad an invocation. */
export const PATCH_QUADS = 8

/** Numbers per patch in `data`: `struct Patch` in shaders/lib/patch.wgsl. */
export const PATCH_WORDS = 12
export const PATCH_BYTES = PATCH_WORDS * 4
/** Offsets of each field. */
export const PATCH = { centre: 0, reach: 3, neighbours: 4, origin: 8, width: 9, height: 10, flags: 11 } as const
/** The face winds the other way (see createPlanetMesh). */
const PATCH_FLIPPED = 1
/** Some of its ground is at or under the waterline: the sea is drawn over it. */
export const PATCH_WET = 2

export type TerrainPatches = {
  readonly count: number
  /** The coarsest level a patch may be drawn at. */
  readonly coarsest: number
  /** One record a patch, floats and integers over the same buffer. */
  readonly floats: Float32Array
  readonly words: Uint32Array
  /**
   * The cone each patch fills, which no edit changes: the direction of its
   * middle, and the cosine of the angle from there to its furthest vertex.
   */
  readonly cones: Float32Array
}

/**
 * How many times the grid can be halved: never past `COARSEST_RESOLUTION`, and
 * not at all unless whole patches cover a face, since a coarse edge has to meet
 * the same corners from both sides.
 */
export function terrainLevels(resolution: number): number {
  if (resolution % PATCH_QUADS !== 0) {
    return 0
  }
  const halvings = Math.floor(Math.log2(resolution / COARSEST_RESOLUTION))
  return Math.min(Math.max(halvings, 0), Math.log2(PATCH_QUADS))
}

/** The patches of `mesh`. Their bounds are empty until `updatePatchBounds`. */
export function createPatches(mesh: PlanetMesh): TerrainPatches {
  const { resolution, indices, weldIds, directions } = mesh
  const stride = resolution + 1
  const perEdge = Math.ceil(resolution / PATCH_QUADS)
  const count = perEdge * perEdge * 6
  const words = new Uint32Array(count * PATCH_WORDS)
  const cones = new Float32Array(count * 4)

  // Patches by the corners at each end of an edge, to find who is across it.
  const edges = new Map<string, number[]>()
  const edgeKeys: string[] = []
  let patch = 0
  for (let face = 0; face < 6; face += 1) {
    const first = face * stride * stride
    // The face's first triangle is (i0, i0 + stride, i0 + 1) unless flipped.
    const flipped = indices[face * resolution * resolution * 6 + 1] !== first + stride
    for (let py = 0; py < perEdge; py += 1) {
      for (let px = 0; px < perEdge; px += 1, patch += 1) {
        const x = px * PATCH_QUADS
        const y = py * PATCH_QUADS
        const width = Math.min(PATCH_QUADS, resolution - x)
        const height = Math.min(PATCH_QUADS, resolution - y)
        const origin = first + y * stride + x
        const at = patch * PATCH_WORDS
        words[at + PATCH.origin] = origin
        words[at + PATCH.width] = width
        words[at + PATCH.height] = height
        words[at + PATCH.flags] = flipped ? PATCH_FLIPPED : 0

        const corner = (cx: number, cy: number) => weldIds[origin + cy * stride + cx]!
        const [a, b, c, d] = [corner(0, 0), corner(width, 0), corner(0, height), corner(width, height)]
        cones.set(coneOf(directions, origin, width, height, stride), patch * 4)
        // In the shader's order: across x = 0, x = width, y = 0, y = height.
        for (const [from, to] of [[a, c], [b, d], [a, b], [c, d]] as const) {
          const key = from < to ? `${from},${to}` : `${to},${from}`
          edgeKeys.push(key)
          edges.set(key, [...(edges.get(key) ?? []), patch])
        }
      }
    }
  }
  edgeKeys.forEach((key, index) => {
    const own = index >> 2
    // A patch with nobody there (a face not cut evenly) is its own neighbour.
    words[own * PATCH_WORDS + PATCH.neighbours + (index & 3)] = edges.get(key)!.find((other) => other !== own) ?? own
  })

  return { count, coarsest: terrainLevels(resolution), floats: new Float32Array(words.buffer), words, cones }
}

/** The direction of a patch's middle and the cosine to its furthest vertex. */
function coneOf(directions: Float32Array, origin: number, width: number, height: number, stride: number) {
  const middle = [0, 0, 0]
  const each = (visit: (x: number, y: number, z: number) => void) => {
    for (let y = 0; y <= height; y += 1) {
      for (let x = 0; x <= width; x += 1) {
        const at = (origin + y * stride + x) * 3
        visit(directions[at]!, directions[at + 1]!, directions[at + 2]!)
      }
    }
  }
  each((x, y, z) => {
    middle[0]! += x
    middle[1]! += y
    middle[2]! += z
  })
  const length = Math.hypot(...middle)
  const [mx, my, mz] = middle.map((c) => c / length) as [number, number, number]
  let cosine = 1
  each((x, y, z) => {
    cosine = Math.min(cosine, x * mx + y * my + z * mz)
  })
  return [mx, my, mz, cosine]
}

/**
 * Measures the patches with a vertex in `range` again: a sphere round the ground
 * and, where there is any, the sea over it. Returns the first and last patch
 * measured, or null for none.
 */
export function updatePatchBounds(
  patches: TerrainPatches,
  mesh: PlanetMesh,
  seaRadius: number,
  range: { min: number; max: number },
): { first: number; last: number } | null {
  const { floats, words, cones } = patches
  const { heights, radius } = mesh
  const stride = mesh.resolution + 1
  // The water shader's own waterline, with room for how it rounds.
  const waterline = radius * 1e-6
  let first = -1
  let last = -1

  for (let patch = 0; patch < patches.count; patch += 1) {
    const at = patch * PATCH_WORDS
    const origin = words[at + PATCH.origin]!
    const width = words[at + PATCH.width]!
    const height = words[at + PATCH.height]!
    if (origin > range.max || origin + height * stride + width < range.min) {
      continue
    }
    first = first < 0 ? patch : first
    last = patch

    let lowest = Infinity
    let highest = -Infinity
    for (let y = 0; y <= height; y += 1) {
      const row = origin + y * stride
      for (let vertex = row; vertex <= row + width; vertex += 1) {
        const h = heights[vertex]!
        if (h < lowest) lowest = h
        if (h > highest) highest = h
      }
    }
    const wet = lowest <= waterline
    const low = radius + lowest
    const high = Math.max(radius + highest, wet ? seaRadius : 0)

    // The patch is within its cone and between two radii. The point of that
    // furthest from any centre on the cone's axis is on the rim, at one radius
    // or the other.
    const cosine = cones[patch * 4 + 3]!
    const out = ((low + high) / 2) * cosine
    const rim = (r: number) => Math.sqrt(Math.max(r * r + out * out - 2 * r * out * cosine, 0))
    const axis = Math.max(high - out, out - low)
    for (let c = 0; c < 3; c += 1) {
      floats[at + PATCH.centre + c] = cones[patch * 4 + c]! * out
    }
    // A hair over, for the centre rounding to a float.
    floats[at + PATCH.reach] = Math.max(rim(low), rim(high), axis) * 1.0001 + radius * 1e-6
    words[at + PATCH.flags] = (words[at + PATCH.flags]! & ~PATCH_WET) | (wet ? PATCH_WET : 0)
  }
  return first < 0 ? null : { first, last }
}

/** The index list of a whole planet with every patch at one level: no edges to stitch. */
export function sphereIndices(mesh: PlanetMesh, level: number): Uint32Array {
  if (level === 0) {
    return mesh.indices
  }
  const step = 2 ** level
  const { resolution, indices } = mesh
  const stride = resolution + 1
  const out: number[] = []
  for (let face = 0; face < 6; face += 1) {
    const first = face * stride * stride
    const flipped = indices[face * resolution * resolution * 6 + 1] !== first + stride
    for (let y = 0; y < resolution; y += step) {
      for (let x = 0; x < resolution; x += step) {
        const i0 = first + y * stride + x
        const i1 = i0 + step
        const i2 = i0 + step * stride
        const i3 = i2 + step
        out.push(...(flipped ? [i0, i1, i2, i1, i3, i2] : [i0, i2, i1, i1, i2, i3]))
      }
    }
  }
  return Uint32Array.from(out)
}
