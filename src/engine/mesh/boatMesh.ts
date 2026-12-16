import { addSelectionRing, createBuilder, FOLLOWER_PART_RING } from './followerMesh'

/**
 * The placeholder boat: a planked hull with a pointed bow and a square stern,
 * a mast, and one square sail in the tribe's colour, instanced for every boat
 * so a fleet is a single draw.
 *
 * Same conventions as the follower pawn, the hut and the tree: flat-shaded and
 * unindexed, authored in a local frame where y is up out of the planet and z
 * is the boat's heading (the bow), already at world scale. The waterline is
 * y = 0: the hull sits a little below it, the deck above.
 */

/** position(3) + normal(3) + part(1) — the follower layout, so it shares a builder. */
export const BOAT_VERTEX_FLOATS = 7
export const BOAT_VERTEX_BYTES = BOAT_VERTEX_FLOATS * 4

export const BOAT_PART_HULL = 0
/** The follower's ring part, so the shared ring builder marks it right. */
export const BOAT_PART_RING = FOLLOWER_PART_RING
export const BOAT_PART_SAIL = 2
export const BOAT_PART_MAST = 3

export type BoatMesh = {
  readonly vertexData: Float32Array
  readonly vertexCount: number
  readonly triangleCount: number
}

export type BoatMeshOptions = {
  /** Stern to bow, in world units. */
  length: number
  /** Widest across the hull. */
  beam: number
}

/** Proportions, as fractions of the length (l) or the beam (b). */
const KEEL_DEPTH = 0.12 // l, below the waterline
const GUNWALE = 0.1 // l, above it
/** Half-width at each station from stern to bow, as fractions of the beam. */
const STATIONS: ReadonlyArray<readonly [number, number]> = [
  [-0.5, 0.36],
  [-0.25, 0.5],
  [0.1, 0.48],
  [0.32, 0.32],
  [0.5, 0],
]
const MAST_HEIGHT = 0.75 // l
const MAST_RADIUS = 0.025 // l
const MAST_AT = -0.02 // l, along the keel
const SAIL_BOTTOM = 0.2 // l
const SAIL_TOP = 0.68 // l
const SAIL_HALF_WIDTH = 0.42 // b
/** How far the sail bellies forward at its middle, as a fraction of the length. */
const SAIL_BELLY = 0.06

type P = [number, number, number]

export function createBoatMesh(options: BoatMeshOptions): BoatMesh {
  const { length, beam } = options
  const builder = createBuilder()
  const keel = -KEEL_DEPTH * length
  const deck = GUNWALE * length

  // The hull, station by station: each side a strip from the gunwale down to
  // the keel line, which narrows to a point at the bow.
  const side = (sign: number, index: number): { top: P; bottom: P } => {
    const [z, half] = STATIONS[index]!
    return {
      top: [sign * half * beam, deck, z * length],
      // The bilge tucks in under the gunwale, so the hull reads as a hull.
      bottom: [sign * half * beam * 0.35, keel, z * length],
    }
  }
  for (let index = 0; index + 1 < STATIONS.length; index += 1) {
    for (const sign of [-1, 1]) {
      const a = side(sign, index)
      const b = side(sign, index + 1)
      // Counter-clockwise seen from outside the hull.
      if (sign > 0) {
        builder.push(a.top, b.bottom, a.bottom, BOAT_PART_HULL)
        builder.push(a.top, b.top, b.bottom, BOAT_PART_HULL)
      } else {
        builder.push(a.top, a.bottom, b.bottom, BOAT_PART_HULL)
        builder.push(a.top, b.bottom, b.top, BOAT_PART_HULL)
      }
    }
    // The bottom, between the two keel lines.
    const al = side(-1, index).bottom
    const ar = side(1, index).bottom
    const bl = side(-1, index + 1).bottom
    const br = side(1, index + 1).bottom
    builder.push(al, ar, br, BOAT_PART_HULL)
    builder.push(al, br, bl, BOAT_PART_HULL)
    // The deck, open to the sky, a shade of the same wood.
    const tl = side(-1, index).top
    const tr = side(1, index).top
    const ul = side(-1, index + 1).top
    const ur = side(1, index + 1).top
    builder.push(tl, ur, tr, BOAT_PART_HULL)
    builder.push(tl, ul, ur, BOAT_PART_HULL)
  }
  // The transom across the square stern.
  {
    const l = side(-1, 0)
    const r = side(1, 0)
    builder.push(l.top, r.bottom, l.bottom, BOAT_PART_HULL)
    builder.push(l.top, r.top, r.bottom, BOAT_PART_HULL)
  }

  // The mast: a thin square post from the deck up.
  const mastR = MAST_RADIUS * length
  const mastZ = MAST_AT * length
  const mastTop = MAST_HEIGHT * length
  const corners: P[] = [
    [-mastR, 0, mastZ - mastR],
    [mastR, 0, mastZ - mastR],
    [mastR, 0, mastZ + mastR],
    [-mastR, 0, mastZ + mastR],
  ]
  for (let i = 0; i < 4; i += 1) {
    const a = corners[i]!
    const b = corners[(i + 1) % 4]!
    const a0: P = [a[0], deck, a[2]]
    const b0: P = [b[0], deck, b[2]]
    const a1: P = [a[0], mastTop, a[2]]
    const b1: P = [b[0], mastTop, b[2]]
    builder.push(a0, b1, b0, BOAT_PART_MAST)
    builder.push(a0, a1, b1, BOAT_PART_MAST)
  }

  // The sail: a square, bellied forward in the middle, both faces drawn so it
  // reads from either side.
  const sailHalf = SAIL_HALF_WIDTH * beam
  const bottom = SAIL_BOTTOM * length
  const top = SAIL_TOP * length
  const belly = SAIL_BELLY * length
  const front = mastZ + mastR * 1.5
  const grid: P[][] = []
  const columns = 4
  const rows = 3
  for (let row = 0; row <= rows; row += 1) {
    const y = bottom + ((top - bottom) * row) / rows
    const line: P[] = []
    for (let column = 0; column <= columns; column += 1) {
      const u = column / columns
      const x = (u * 2 - 1) * sailHalf
      const v = row / rows
      const bulge = Math.sin(Math.PI * u) * Math.sin(Math.PI * (0.15 + 0.7 * v))
      line.push([x, y, front + belly * bulge])
    }
    grid.push(line)
  }
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const a = grid[row]![column]!
      const b = grid[row]![column + 1]!
      const c = grid[row + 1]![column]!
      const d = grid[row + 1]![column + 1]!
      builder.push(a, b, d, BOAT_PART_SAIL)
      builder.push(a, d, c, BOAT_PART_SAIL)
      builder.push(a, d, b, BOAT_PART_SAIL)
      builder.push(a, c, d, BOAT_PART_SAIL)
    }
  }

  // The selection ring, round the hull at the waterline: the follower's, at
  // the boat's size.
  addSelectionRing(builder, length * 0.42)

  const vertexData = new Float32Array(builder.data)
  const vertexCount = vertexData.length / BOAT_VERTEX_FLOATS
  return { vertexData, vertexCount, triangleCount: vertexCount / 3 }
}
