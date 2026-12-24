import type { Vec3 } from '../../engine/math'
import type { NavCommitOptions, NavGraphUpload, WorldGenParams } from './types'
import { DEFAULT_WORLDGEN } from './types'
import type { CoreContext } from './context'

/** The navigation graph and the terrain the core walks over. */
export function navApi({ module, nav }: CoreContext) {
  return {
    uploadNavGraph(graph: NavGraphUpload, heights: Float32Array, commit: NavCommitOptions) {
      // `TypedArray.set` bounds-checks against the whole heap view, not against
      // the region the core allocated, so an oversized array here would scribble
      // over unrelated core memory without raising anything.
      if (
        graph.directions.length !== graph.nodeCount * 3 ||
        graph.neighborOffsets.length !== graph.nodeCount + 1 ||
        graph.neighbors.length !== graph.linkCount ||
        heights.length !== graph.nodeCount
      ) {
        throw new Error(
          `Navigation graph arrays do not match ${graph.nodeCount} nodes and ` +
            `${graph.linkCount} links, or the heights do not match its nodes.`,
        )
      }

      if (module._core_nav_alloc(graph.nodeCount, graph.linkCount) !== 1) {
        throw new Error(
          `Simulation core rejected a navigation graph of ${graph.nodeCount} nodes ` +
            `and ${graph.linkCount} links.`,
        )
      }

      // Byte offsets into linear memory; the typed-array views are indexed in
      // elements, hence the shifts. HEAP views are re-read here because an
      // allocation above may have grown — and so replaced — them.
      module.HEAPF32.set(graph.directions, module._core_nav_directions() >> 2)
      module.HEAP32.set(graph.neighborOffsets, module._core_nav_neighbor_offsets() >> 2)
      module.HEAP32.set(graph.neighbors, module._core_nav_neighbors() >> 2)
      // The one time TypeScript writes walkable height.
      module.HEAPF32.set(heights, module._core_nav_heights() >> 2)

      module._core_terrain_set_max_height(commit.maxHeight ?? 0)
      module._core_nav_commit(commit.planetRadius, commit.maxSlope ?? 0)
      // The core validates the CSR topology on commit and simply stays unready
      // if it does not hold. Fail here rather than leaving a world whose units
      // silently refuse every order.
      if (module._core_nav_ready() !== 1) {
        throw new Error(
          'Simulation core rejected the navigation graph topology on commit.',
        )
      }
      nav.nodeCount = graph.nodeCount
    },

    get navReady() {
      return module._core_nav_ready() === 1
    },

    navHeights() {
      if (nav.nodeCount === 0) {
        return new Float32Array(0)
      }
      const start = module._core_nav_heights() >> 2
      return module.HEAPF32.subarray(start, start + nav.nodeCount)
    },

    /**
     * What `tribe` sees, a byte a nav node (`VIEW_*`), read straight out of the
     * core's memory: nothing is copied, so re-read it every frame. Null for a
     * bad tribe or before the graph is uploaded.
     */
    visibility(tribe: number) {
      const start = module._core_visibility_ptr(tribe)
      if (start === 0) {
        return null
      }
      return module.HEAPU8.subarray(start, start + nav.nodeCount)
    },

    terrainHeightAt(direction: Vec3) {
      return module._core_terrain_height_at(direction[0], direction[1], direction[2])
    },

    sculptTerrain(centre: Vec3, angularRadius: number, delta: number) {
      return (
        module._core_terrain_sculpt(centre[0], centre[1], centre[2], angularRadius, delta) === 1
      )
    },

    flattenTerrain(centre: Vec3, angularRadius: number, targetHeight: number, rate: number) {
      return (
        module._core_terrain_flatten(
          centre[0],
          centre[1],
          centre[2],
          angularRadius,
          targetHeight,
          rate,
        ) === 1
      )
    },

    takeTerrainDirty() {
      const first = module._core_terrain_dirty_first()
      const last = module._core_terrain_dirty_last()
      if (last < first) {
        return null
      }
      module._core_terrain_clear_dirty()
      return { first, last }
    },

    generateTerrain(params: WorldGenParams) {
      const p = { ...DEFAULT_WORLDGEN, ...params }
      return module._core_terrain_generate(
        p.seed | 0,
        p.land,
        p.continents,
        p.continentSize,
        p.continentWeight,
        p.frequency,
        p.octaves,
        p.persistence,
        p.lacunarity,
        p.warp,
        p.ridges,
        p.relief,
        p.peak,
        p.smoothing,
      )
    },

    setTerrainHeights(heights: Float32Array) {
      // The same bounds check as the upload: a long array would write past
      // the core's heights into whatever lies after them.
      if (heights.length !== nav.nodeCount || nav.nodeCount === 0) {
        throw new Error(`${heights.length} heights for a ground of ${nav.nodeCount} nodes.`)
      }
      module.HEAPF32.set(heights, module._core_nav_heights() >> 2)
      module._core_terrain_touch_all()
    },

    nearestWalkableNode(direction: Vec3) {
      return module._core_nav_nearest_walkable(direction[0], direction[1], direction[2])
    },

    clearWorld() {
      module._core_world_clear()
    },
  }
}
