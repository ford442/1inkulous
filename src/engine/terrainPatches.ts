/**
 * The planet's mesh drawn in patches the GPU chooses (shaders/cull_terrain.wgsl
 * and terrain_indices.wgsl): each frame it works out which patches the camera
 * and the sun can see and at what level of detail, writes the triangles of those
 * into one index buffer, and the ground, the sea and the shadow map are one
 * indirect draw each over the vertices the mesh always had.
 *
 * Nothing here needs an optional feature, and nothing comes back to the CPU:
 * picking and the core go on using the whole mesh.
 */
import type { PipelineFactory } from './materials'
import type { PlanetMesh } from './mesh/cubeSphere'
import { createPatches, PATCH_BYTES, sphereIndices, updatePatchBounds } from './mesh/patches'
import cullTerrain from './shaders/cull_terrain.wgsl'
import terrainIndices from './shaders/terrain_indices.wgsl'

const WORKGROUP = 64
/** The lists, in the shader's order. */
const LISTS = ['ground', 'sea', 'shadow'] as const
export type TerrainList = (typeof LISTS)[number]
/** One drawIndexedIndirect. */
const DRAW_WORDS = 5

export type TerrainPatchBuffers = {
  /** The coarsest level a patch may be drawn at. */
  readonly coarsest: number
  /** Before any encoding: measures what moved, and starts this frame's lists empty. */
  update(moved: { min: number; max: number } | null): void
  /** Chooses the patches. `view` is the frame's `CullView`. */
  cull(pass: GPUComputePassEncoder, view: GPUBindGroup): void
  /** Writes their triangles. */
  expand(pass: GPUComputePassEncoder): void
  /** Draws a list; the vertex buffer is the caller's. */
  draw(pass: GPURenderPassEncoder, list: TerrainList): void
  /** Draws the whole sphere, near side and far, at the coarsest level. */
  drawSphere(pass: GPURenderPassEncoder): void
  /** What the GPU chose, for the check: read `buffers` once a frame is submitted. */
  readonly chosen: { readonly buffers: readonly GPUBuffer[]; read(data: readonly ArrayBuffer[]): TerrainCounts }
  destroy(): void
}

/** The triangles of the planet drawn in a frame, by list, and how many there are in all. */
export type TerrainCounts = Record<TerrainList, number> & {
  readonly all: number
  /** The ground's own, as corners. */
  readonly groundIndices: Uint32Array
}

/** The largest buffer the patches need: every index of the mesh, once a list. */
export function patchIndexBytes(mesh: PlanetMesh): number {
  return mesh.indices.byteLength * LISTS.length
}

export function createTerrainPatches(
  factory: PipelineFactory,
  mesh: PlanetMesh,
  options: { seaRadius: number; meshIndices: GPUBuffer },
): TerrainPatchBuffers {
  const { device } = factory
  const patches = createPatches(mesh)
  const buffer = (label: string, size: number, usage: number) => device.createBuffer({ label, size, usage })

  const patchBuffer = buffer('terrain-patches', patches.count * PATCH_BYTES, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST)
  const levels = buffer('terrain-levels', patches.count * 4, GPUBufferUsage.STORAGE)
  const jobs = buffer('terrain-jobs', patches.count * LISTS.length * 16, GPUBufferUsage.STORAGE)
  const visible = buffer('terrain-indices', patchIndexBytes(mesh), GPUBufferUsage.STORAGE | GPUBufferUsage.INDEX | GPUBufferUsage.COPY_SRC)
  const draws = buffer(
    'terrain-draws',
    LISTS.length * DRAW_WORDS * 4,
    GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
  )
  const workgroups = buffer(
    'terrain-workgroups',
    12,
    GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST,
  )
  // Each list has room for the whole mesh and starts empty.
  const noDraws = new Uint32Array(LISTS.flatMap((_, list) => [0, 1, list * mesh.indices.length, 0, 0]))
  const noWorkgroups = new Uint32Array([0, 1, 1])

  // The far side of the air is drawn too, so it cannot use the lists; its shader
  // works from the ray and only needs a sphere to start it.
  const sphere = patches.coarsest > 0 ? sphereIndices(mesh, patches.coarsest) : null
  const sphereBuffer = sphere
    ? buffer('terrain-sphere', sphere.byteLength, GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST)
    : null
  if (sphere && sphereBuffer) {
    device.queue.writeBuffer(sphereBuffer, 0, sphere)
  }

  const storage = (binding: number, type: GPUBufferBindingType): GPUBindGroupLayoutEntry => ({
    binding,
    visibility: GPUShaderStage.COMPUTE,
    buffer: { type },
  })
  const cullEntries = [
    storage(0, 'read-only-storage'),
    storage(1, 'storage'),
    storage(2, 'storage'),
    storage(3, 'storage'),
    storage(4, 'storage'),
  ]
  const pickLevels = factory.compute('cull-terrain', cullTerrain, 'cs_levels', [factory.cullLayout, cullEntries])
  // The layout is the first's, so one bind group serves both.
  const pickPatches = factory.compute('cull-terrain', cullTerrain, 'cs_patches', pickLevels.layouts)
  // The workgroup count is not among these: a dispatch cannot read its size from
  // a buffer it could also write.
  const writeIndices = factory.compute(
    'terrain-indices',
    terrainIndices,
    'cs_indices',
    [[storage(0, 'read-only-storage'), storage(1, 'read-only-storage'), storage(2, 'storage')]],
    { vertexStride: mesh.resolution + 1 },
  )
  const group = (layout: GPUBindGroupLayout, buffers: GPUBuffer[]) =>
    device.createBindGroup({ layout, entries: buffers.map((each, binding) => ({ binding, resource: { buffer: each } })) })
  const cullGroup = group(pickLevels.layouts[1]!, [patchBuffer, levels, jobs, draws, workgroups])
  const indexGroup = group(writeIndices.layouts[0]!, [patchBuffer, jobs, visible])

  return {
    coarsest: patches.coarsest,
    update(moved) {
      const measured = moved && updatePatchBounds(patches, mesh, options.seaRadius, moved)
      if (measured) {
        const at = measured.first * PATCH_BYTES
        device.queue.writeBuffer(patchBuffer, at, patches.words.buffer, at, (measured.last + 1) * PATCH_BYTES - at)
      }
      device.queue.writeBuffer(draws, 0, noDraws)
      device.queue.writeBuffer(workgroups, 0, noWorkgroups)
    },
    cull(pass, view) {
      const groups = Math.ceil(patches.count / WORKGROUP)
      pass.setBindGroup(0, view)
      pass.setBindGroup(1, cullGroup)
      pass.setPipeline(pickLevels.pipeline)
      pass.dispatchWorkgroups(groups)
      pass.setPipeline(pickPatches.pipeline)
      pass.dispatchWorkgroups(groups)
    },
    expand(pass) {
      pass.setPipeline(writeIndices.pipeline)
      pass.setBindGroup(0, indexGroup)
      pass.dispatchWorkgroupsIndirect(workgroups, 0)
    },
    draw(pass, list) {
      pass.setIndexBuffer(visible, 'uint32')
      pass.drawIndexedIndirect(draws, LISTS.indexOf(list) * DRAW_WORDS * 4)
    },
    drawSphere(pass) {
      pass.setIndexBuffer(sphereBuffer ?? options.meshIndices, 'uint32')
      pass.drawIndexed(sphere?.length ?? mesh.indices.length)
    },
    chosen: {
      buffers: [draws, visible],
      read([counted, written]) {
        const words = new Uint32Array(counted!)
        const [ground, sea, shadow] = LISTS.map((_, list) => words[list * DRAW_WORDS]! / 3) as [number, number, number]
        return { ground, sea, shadow, all: mesh.triangleCount, groundIndices: new Uint32Array(written!, 0, ground * 3) }
      },
    },
    destroy() {
      for (const each of [patchBuffer, levels, jobs, visible, draws, workgroups, sphereBuffer]) {
        each?.destroy()
      }
    },
  }
}
