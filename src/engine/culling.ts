/**
 * What the camera and the sun can see: the tests the GPU's culling passes make
 * (shaders/lib/cull.wgsl), and the block of numbers they make them with.
 *
 * Everything is tested as a sphere round it, against two things: the edges of
 * the view, and the planet itself, which hides whatever is over its horizon.
 * The planet is taken for that as a ball just inside the drawn ground, so what
 * it is said to hide is hidden whatever the hills do. The tests only ever err
 * towards drawing.
 *
 * The shader has its own copy of the tests; `npm run test:gpu` holds these to
 * what is really on screen, and `npm run check:webgpu` holds the shader's
 * counts to these.
 */
import type { Mat4, Vec3 } from './math'

/**
 * `struct CullView` in shaders/lib/cull.wgsl, in floats: planes(5 x 4) eye(4)
 * sun(4) lens(4).
 */
export const CULL_FLOATS = 32
export const CULL_BYTES = CULL_FLOATS * 4
/** Float offsets of each field in the block. */
export const CULL = { planes: 0, eye: 20, sun: 24, lens: 28 } as const
const PLANES = 5

/**
 * Below this many pixels tall a thing is drawn from its coarse mesh, whose
 * detail is about a pixel at that size (mesh/coarsen.ts).
 */
export const FAR_PIXELS = 6
/**
 * A terrain patch drops to a coarser level while that level's quads stay within
 * this many pixels across. Triangles much smaller than this cost the GPU more
 * to set up than to fill; quads much larger would show, since the coast runs
 * between vertices and shifts when some are left out.
 */
export const QUAD_PIXELS = 4
/**
 * The resolution no level of the terrain goes below. It is the default
 * planet's, so that one is always drawn whole.
 */
export const COARSEST_RESOLUTION = 24

export type CullInput = {
  /** The camera's reversed-Z view-projection. */
  readonly viewProj: Mat4
  readonly eye: Vec3
  readonly fovY: number
  /** Height of the drawing buffer, in device pixels. */
  readonly pixels: number
  /** Unit vector towards the sun. */
  readonly sun: Vec3
  /** How far between their two poses moving things are drawn. */
  readonly stepAlpha: number
  readonly planetRadius: number
  /** Quads along a face edge of the planet's mesh. */
  readonly resolution: number
  /** The coarsest level a patch may be drawn at (`terrainLevels`). */
  readonly coarsest: number
  /** False draws everything, in full: for comparing. */
  readonly enabled: boolean
}

/** Fills the block the culling shaders read. */
export function writeCullView(input: CullInput, out: Float32Array = new Float32Array(CULL_FLOATS)): Float32Array {
  frustumPlanes(input.viewProj, out)
  out.set([...input.eye, input.stepAlpha], CULL.eye)
  out.set([...input.sun, occluderRadius(input.planetRadius, input.resolution)], CULL.sun)
  out.set(
    [
      input.pixels / (2 * Math.tan(input.fovY / 2)),
      input.enabled ? 1 : 0,
      input.coarsest,
      (input.planetRadius * Math.PI) / 2 / input.resolution,
    ],
    CULL.lens,
  )
  return out
}

/**
 * The view's left, right, bottom, top and near planes as (normal, offset), each
 * facing in: a point is inside where dot(normal, p) + offset >= 0. There is no
 * far one; the planet is never that far away.
 */
function frustumPlanes(m: Mat4, out: Float32Array = new Float32Array(PLANES * 4)): Float32Array {
  const row = (r: number, c: number) => m[c * 4 + r]!
  for (let plane = 0; plane < PLANES; plane += 1) {
    // w + x, w - x, w + y, w - y; and w - z, since reversed Z has near at 1.
    const axis = plane < 4 ? plane >> 1 : 2
    const sign = plane === 0 || plane === 2 ? 1 : -1
    const v = [0, 1, 2, 3].map((c) => row(3, c) + sign * row(axis, c))
    const length = Math.hypot(v[0]!, v[1]!, v[2]!) || 1
    for (let c = 0; c < 4; c += 1) {
      out[plane * 4 + c] = v[c]! / length
    }
  }
  return out
}

/**
 * The ball inside the planet's drawn surface. Its flat quads cut below the
 * sphere their corners stand on, the most at the middle of the widest one,
 * which is never coarser than `COARSEST_RESOLUTION`'s.
 */
function occluderRadius(planetRadius: number, resolution: number): number {
  return planetRadius * Math.cos((Math.SQRT2 * Math.PI) / 4 / Math.min(resolution, COARSEST_RESOLUTION))
}

/** Whether a sphere is wholly past one edge of the view. */
export function outsideView(view: Float32Array, x: number, y: number, z: number, reach: number): boolean {
  for (let plane = 0; plane < PLANES; plane += 1) {
    const at = CULL.planes + plane * 4
    if (view[at]! * x + view[at + 1]! * y + view[at + 2]! * z + view[at + 3]! < -reach) {
      return true
    }
  }
  return false
}

/**
 * Whether the planet hides a sphere from the eye: it is past the circle where
 * lines of sight graze the planet, and inside the cone they make.
 */
function overHorizon(view: Float32Array, x: number, y: number, z: number, reach: number): boolean {
  const [ex, ey, ez] = [view[CULL.eye]!, view[CULL.eye + 1]!, view[CULL.eye + 2]!]
  const radius = view[CULL.sun + 3]!
  const far = Math.hypot(ex, ey, ez)
  if (far <= radius) {
    return false
  }
  const along = (x * ex + y * ey + z * ez) / far
  const aside = Math.sqrt(Math.max(x * x + y * y + z * z - along * along, 0))
  const sine = radius / far
  const cosine = Math.sqrt(1 - sine * sine)
  return along + reach <= radius * sine && (far - along) * sine - aside * cosine >= reach
}

/** The same from the sun, whose light comes in parallel: the planet's shadow is a tube. */
function inPlanetShadow(view: Float32Array, x: number, y: number, z: number, reach: number): boolean {
  const along = x * view[CULL.sun]! + y * view[CULL.sun + 1]! + z * view[CULL.sun + 2]!
  const aside = Math.sqrt(Math.max(x * x + y * y + z * z - along * along, 0))
  return along + reach <= 0 && aside + reach <= view[CULL.sun + 3]!
}

/** Whether the camera could see any of a sphere. */
export function cameraSees(view: Float32Array, x: number, y: number, z: number, reach: number): boolean {
  return view[CULL.lens + 1]! < 0.5 || !(outsideView(view, x, y, z, reach) || overHorizon(view, x, y, z, reach))
}

/** Whether the sun could light any of a sphere: whether it can cast a shadow. */
export function sunSees(view: Float32Array, x: number, y: number, z: number, reach: number): boolean {
  return view[CULL.lens + 1]! < 0.5 || !inPlanetShadow(view, x, y, z, reach)
}

/** Device pixels `size` covers at a point, or at the near side of a sphere round it. */
export function pixelsAcross(view: Float32Array, x: number, y: number, z: number, size: number, reach = 0): number {
  const distance = Math.hypot(x - view[CULL.eye]!, y - view[CULL.eye + 1]!, z - view[CULL.eye + 2]!) - reach
  return (size * view[CULL.lens]!) / Math.max(distance, 1e-3)
}

/** The level a terrain patch is drawn at: each has half the quads a side of the one before. */
export function patchLevel(view: Float32Array, x: number, y: number, z: number, reach: number): number {
  if (view[CULL.lens + 1]! < 0.5) {
    return 0
  }
  const quad = pixelsAcross(view, x, y, z, view[CULL.lens + 3]!, reach)
  let level = 0
  while (level < view[CULL.lens + 2]! && quad * 2 ** (level + 1) <= QUAD_PIXELS) {
    level += 1
  }
  return level
}
