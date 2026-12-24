/**
 * A coarser version of a mesh, for drawing it small: a shorter index list over
 * the same vertices.
 *
 * Vertices are gathered into the cells of a grid, each cell's are drawn at one
 * of them, and the triangles that collapse are dropped. A cell is chosen to be
 * about a pixel at the size the coarse mesh takes over, so what is lost is what
 * could not be seen. No vertex is moved or added, which is what lets it work on
 * any mesh the renderer is given — procedural, loaded from a file, or posed by
 * the vertex-animation texture, whose columns are vertex numbers.
 */

export type MeshSource = {
  /** Interleaved: position(3), normal(3), part(1). */
  readonly vertexData: Float32Array
  readonly vertexCount: number
}

/** Floats in a vertex of every mesh an instance is drawn with. */
export const MESH_VERTEX_FLOATS = 7
const NORMAL = 3
const PART = 6

/** The mesh as it is: every vertex in order. */
export function fullIndices(mesh: MeshSource): Uint32Array {
  return Uint32Array.from({ length: mesh.vertexCount }, (_, vertex) => vertex)
}

/**
 * The index list of `mesh` with everything inside a `cell` (world units) drawn
 * as one point. Parts are never merged into each other, and those in `keep` are
 * left whole: a selection ring is a line, and would vanish.
 */
export function coarseIndices(mesh: MeshSource, cell: number, keep: ReadonlySet<number> = new Set()): Uint32Array {
  const { vertexData: data, vertexCount } = mesh
  const at = (vertex: number, field: number) => data[vertex * MESH_VERTEX_FLOATS + field]!
  const spot = (vertex: number) => `${at(vertex, 0)},${at(vertex, 1)},${at(vertex, 2)}`

  // Each cell's vertices, by where they are: flat shading puts several at one spot.
  const cells = new Map<string, Map<string, number[]>>()
  const cellOf = (vertex: number) =>
    [at(vertex, PART), ...[0, 1, 2].map((axis) => Math.round(at(vertex, axis) / cell))].join()
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const key = cellOf(vertex)
    const spots = cells.get(key) ?? new Map<string, number[]>()
    cells.set(key, spots)
    const here = spots.get(spot(vertex))
    if (here) here.push(vertex)
    else spots.set(spot(vertex), [vertex])
  }

  // The spot each cell is drawn at: the one furthest from the mesh's axis, so
  // the outline does not shrink.
  const chosen = new Map<string, number[]>()
  for (const [key, spots] of cells) {
    let best: number[] = []
    let reach = -1
    for (const vertices of spots.values()) {
      const out = Math.hypot(at(vertices[0]!, 0), at(vertices[0]!, 2))
      if (out > reach) {
        reach = out
        best = vertices
      }
    }
    chosen.set(key, best)
  }

  const indices: number[] = []
  const seen = new Set<string>()
  for (let first = 0; first + 2 < vertexCount; first += 3) {
    const corners = [first, first + 1, first + 2]
    if (keep.has(at(first, PART))) {
      indices.push(...corners)
      continue
    }
    const moved = corners.map((vertex) => {
      // Of the vertices at that spot, the one lit most like this triangle.
      let best = vertex
      let alike = -Infinity
      for (const other of chosen.get(cellOf(vertex))!) {
        const dot =
          at(other, NORMAL) * at(vertex, NORMAL) +
          at(other, NORMAL + 1) * at(vertex, NORMAL + 1) +
          at(other, NORMAL + 2) * at(vertex, NORMAL + 2)
        if (dot > alike) {
          alike = dot
          best = other
        }
      }
      return best
    })
    const spots = moved.map(spot)
    if (spots[0] === spots[1] || spots[1] === spots[2] || spots[2] === spots[0]) {
      continue
    }
    // Two triangles can land on each other; one is enough. Which way round it
    // faces counts, so the corners are only rotated to compare.
    const start = spots.indexOf([...spots].sort()[0]!)
    const key = [0, 1, 2].map((i) => spots[(start + i) % 3]).join('|')
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    indices.push(...moved)
  }
  return Uint32Array.from(indices)
}
