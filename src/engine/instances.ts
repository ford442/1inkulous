/**
 * Everything drawn once per core instance — followers, trees, huts, boats — as
 * one set of buffers the GPU picks from.
 *
 * The rows go up as the core packs them, every kind in one storage buffer. A
 * compute pass (shaders/cull_instances.wgsl) tests each against the camera and
 * the sun, picks its near or far mesh, and writes the numbers of the rows that
 * are seen into a list per draw, in order, along with how many. The draws are
 * indirect, so the CPU's part is the same whether a thousand are on screen or
 * none.
 *
 * The meshes share one vertex and one index buffer, and the lists one buffer
 * read as a per-instance attribute. With `indirect-first-instance` each draw
 * says where in it its list begins, and everything is bound once a pass; without,
 * the list is bound at its own offset before each draw.
 */
import type { Material, PipelineFactory } from './materials'
import { FAR_PIXELS } from './culling'
import { coarseIndices, fullIndices, MESH_VERTEX_FLOATS, type MeshSource } from './mesh/coarsen'
import cullInstances from './shaders/cull_instances.wgsl'
import type { WgslDefines } from './wgsl'

const WORKGROUP = 64
/** `struct Kind` in shaders/cull_instances.wgsl, in words, and how many it declares. */
export const KIND_WORDS = 12
export const KIND_COUNT = 4
const KIND_FIELDS = { count: 2, before: 3 } as const
const NONE = 0xffffffff
/** One drawIndexedIndirect. */
const DRAW_WORDS = 5
/** Each kind's draws, in the shader's order. */
const LISTS = { shadow: 0, near: 1, far: 2 } as const
const LIST_COUNT = 3
/** A far mesh that saves less than this much of the near one is not worth a draw. */
const FAR_SAVES = 0.25

const meshLayout: GPUVertexBufferLayout = {
  arrayStride: MESH_VERTEX_FLOATS * 4,
  attributes: [
    { shaderLocation: 0, offset: 0, format: 'float32x3' },
    { shaderLocation: 1, offset: 12, format: 'float32x3' },
    { shaderLocation: 2, offset: 24, format: 'float32' },
  ],
}
/** The row to draw: the shaders read the row itself from the instance buffer. */
const rowLayout: GPUVertexBufferLayout = {
  arrayStride: 4,
  stepMode: 'instance',
  attributes: [{ shaderLocation: 3, offset: 0, format: 'uint32' }],
}

export type InstancedKind = {
  label: string
  code: string
  mesh: MeshSource
  /** Height of the mesh, in world units: what its size on screen goes by. */
  height: number
  /** The furthest any of it is drawn from its row's position, in world units, at size 1. */
  reach: number
  /** Parts the far mesh keeps whole. */
  keep?: ReadonlySet<number>
  /** Floats in a row. Its first three are the position. */
  rowFloats: number
  /** Rows there is room for. */
  capacity: number
  /** The field holding the position the last step began from, if it moves. */
  previous?: number
  /** The field holding its size, if they differ. */
  scale?: number
  /** `#ifdef` names for the shader, as `MaterialOptions.defines`. */
  defines?: WgslDefines
  /** Its own resources at `@group(1)`, from binding 1: 0 is the instance buffer. */
  resources?: { entries: GPUBindGroupLayoutEntry[]; bindings: GPUBindGroupEntry[] }
}

export type Instances = {
  /** Copies `count` rows of kind `kind` in, from its row `at`. */
  write(kind: number, data: Float32Array, count: number, at?: number): void
  /** Before any encoding: how many rows of each kind there are this frame. */
  begin(counts: readonly number[]): void
  /** Chooses the rows. `view` is the frame's `CullView`. */
  cull(pass: GPUComputePassEncoder, view: GPUBindGroup): void
  draw(pass: GPURenderPassEncoder, stage: 'shadow' | 'scene'): void
  /** A blended material for drawing one row of a kind by itself, outside the lists. */
  single(kind: number, row: number, label: string): (pass: GPURenderPassEncoder) => void
  /** What the GPU counted, for the check: read `buffer` once a frame is submitted. */
  readonly counts: { readonly buffer: GPUBuffer; read(data: ArrayBuffer): InstanceCounts[] }
  destroy(): void
}

/** One kind's part of a frame. */
export type InstanceCounts = {
  readonly label: string
  /** Rows uploaded. */
  readonly rows: number
  /** Rows drawn: by the camera near and far, and into the shadow map. */
  readonly near: number
  readonly far: number
  readonly shadow: number
  /** What was drawn for the camera, and what drawing every row in full would have been. */
  readonly triangles: number
  readonly allTriangles: number
  /** What each row was tested as. */
  readonly reach: number
  readonly height: number
  readonly hasFar: boolean
}

/** Bytes of the instance buffer for these kinds. */
export function instanceBytes(kinds: readonly { rowFloats: number; capacity: number }[]): number {
  return kinds.reduce((sum, kind) => sum + kind.rowFloats * kind.capacity * 4, 0)
}

/** The furthest of a mesh's vertices from its foot, stretched across and up by the most its shader does. */
export function meshReach(mesh: MeshSource, [across, up]: readonly [number, number] = [1, 1]): number {
  let furthest = 0
  for (let vertex = 0; vertex < mesh.vertexCount; vertex += 1) {
    const at = vertex * MESH_VERTEX_FLOATS
    const [x, y, z] = [mesh.vertexData[at]!, mesh.vertexData[at + 1]!, mesh.vertexData[at + 2]!]
    furthest = Math.max(furthest, Math.hypot(x * across, y * up, z * across))
  }
  return furthest
}

export function createInstances(
  factory: PipelineFactory,
  kinds: readonly InstancedKind[],
  options: { indirectFirstInstance: boolean },
): Instances {
  const { device } = factory
  if (kinds.length !== KIND_COUNT) {
    throw new Error(`cull_instances.wgsl is written for ${KIND_COUNT} kinds, not ${kinds.length}`)
  }
  const make = (label: string, size: number, usage: number, data?: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>) => {
    const buffer = device.createBuffer({ label, size, usage: usage | GPUBufferUsage.COPY_DST })
    if (data) {
      device.queue.writeBuffer(buffer, 0, data)
    }
    return buffer
  }

  // --- the meshes, end to end -----------------------------------------------

  // The first kind's vertices are numbered from 0, as the follower's animation
  // texture needs: the others' index lists are shifted to where theirs start.
  const vertices: number[] = []
  const indices: number[] = []
  const template: number[] = []
  const kindWords = new Uint32Array(KIND_COUNT * KIND_WORDS)
  const kindFloats = new Float32Array(kindWords.buffer)
  let floatsBefore = 0
  let visibleBefore = 0
  const ranges = kinds.map((kind, index) => {
    const base = vertices.length / MESH_VERTEX_FLOATS
    const append = (list: Uint32Array) => {
      const first = indices.length
      for (const vertex of list) indices.push(base + vertex)
      return { first, count: list.length }
    }
    const near = append(fullIndices(kind.mesh))
    const coarse = coarseIndices(kind.mesh, kind.height / FAR_PIXELS, kind.keep)
    const far = coarse.length <= near.count * (1 - FAR_SAVES) ? append(coarse) : null
    for (const value of kind.mesh.vertexData) vertices.push(value)

    kindWords.set(
      [
        floatsBefore, kind.rowFloats, 0, 0,
        kind.previous ?? NONE, kind.scale ?? NONE, index * LIST_COUNT, visibleBefore,
        kind.capacity, far ? 1 : 0,
      ],
      index * KIND_WORDS,
    )
    kindFloats.set([kind.reach, kind.height], index * KIND_WORDS + 10)
    const lists = [near, near, far ?? near].map(({ first, count }, list) => {
      const visible = visibleBefore + list * kind.capacity
      template.push(count, 0, first, 0, options.indirectFirstInstance ? visible : 0)
      return visible
    })
    const range = { firstFloat: floatsBefore, near, far, lists }
    floatsBefore += kind.rowFloats * kind.capacity
    visibleBefore += kind.capacity * LIST_COUNT
    return range
  })

  const { VERTEX, INDEX, STORAGE, UNIFORM, INDIRECT, COPY_SRC } = GPUBufferUsage
  const vertexBuffer = make('instance-meshes', vertices.length * 4, VERTEX, new Float32Array(vertices))
  const indexBuffer = make('instance-mesh-indices', indices.length * 4, INDEX, new Uint32Array(indices))
  const rows = make('instances', instanceBytes(kinds), STORAGE)
  const visible = make('instances-visible', visibleBefore * 4, STORAGE | VERTEX)
  // A bit a row for each list, a workgroup's 64 rows at a time.
  const groups = Math.ceil(kinds.reduce((sum, kind) => sum + kind.capacity, 0) / WORKGROUP)
  const seen = make('instances-seen', groups * (WORKGROUP / 8) * LIST_COUNT, STORAGE)
  const drawTemplate = new Uint32Array(template)
  const draws = make('instance-draws', drawTemplate.byteLength, STORAGE | INDIRECT | COPY_SRC, drawTemplate)
  const kindBuffer = make('instance-kinds', kindWords.byteLength, UNIFORM)

  // --- pipelines ------------------------------------------------------------

  const material = (index: number, label: string, blended: boolean): { material: Material; group: GPUBindGroup } => {
    const kind = kinds[index]!
    const made = factory.material({
      label,
      code: kind.code,
      vertexBuffers: [meshLayout, rowLayout],
      constants: { firstFloat: ranges[index]!.firstFloat, rowFloats: kind.rowFloats },
      materialEntries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        ...(kind.resources?.entries ?? []),
      ],
      ...(blended ? { blend: 'premultiplied' as const } : { castsShadow: true }),
      ...(kind.defines ? { defines: kind.defines } : {}),
    })
    const group = device.createBindGroup({
      label,
      layout: made.materialLayout!,
      entries: [{ binding: 0, resource: { buffer: rows } }, ...(kind.resources?.bindings ?? [])],
    })
    return { material: made, group }
  }
  const materials = kinds.map((kind, index) => material(index, kind.label, false))

  const storage = (binding: number, type: GPUBufferBindingType): GPUBindGroupLayoutEntry => ({
    binding,
    visibility: GPUShaderStage.COMPUTE,
    buffer: { type },
  })
  const test = factory.compute('cull-instances', cullInstances, 'cs_test', [
    factory.cullLayout,
    [
      storage(0, 'read-only-storage'),
      storage(1, 'uniform'),
      storage(2, 'storage'),
      storage(3, 'storage'),
      storage(4, 'storage'),
    ],
  ])
  // The layout is the first's, so one bind group serves both.
  const list = factory.compute('cull-instances', cullInstances, 'cs_list', test.layouts)
  const cullGroup = device.createBindGroup({
    label: 'cull-instances',
    layout: test.layouts[1]!,
    entries: [rows, kindBuffer, draws, visible, seen].map((buffer, binding) => ({ binding, resource: { buffer } })),
  })

  let total = 0
  let counts: readonly number[] = kinds.map(() => 0)
  const singles: GPUBuffer[] = []

  return {
    write(kind, data, count, at = 0) {
      const { rowFloats, capacity } = kinds[kind]!
      const n = Math.min(count, capacity - at)
      if (n > 0) {
        device.queue.writeBuffer(rows, (ranges[kind]!.firstFloat + at * rowFloats) * 4, data as Float32Array<ArrayBuffer>, 0, n * rowFloats)
      }
    },
    begin(next) {
      counts = [...next]
      total = 0
      counts.forEach((count, index) => {
        kindWords[index * KIND_WORDS + KIND_FIELDS.count] = count
        kindWords[index * KIND_WORDS + KIND_FIELDS.before] = total
        total += count
      })
      device.queue.writeBuffer(kindBuffer, 0, kindWords)
      device.queue.writeBuffer(draws, 0, drawTemplate)
    },
    cull(pass, view) {
      if (total === 0) {
        return
      }
      pass.setBindGroup(0, view)
      pass.setBindGroup(1, cullGroup)
      for (const { pipeline } of [test, list]) {
        pass.setPipeline(pipeline)
        pass.dispatchWorkgroups(Math.ceil(total / WORKGROUP))
      }
    },
    draw(pass, stage) {
      pass.setVertexBuffer(0, vertexBuffer)
      pass.setIndexBuffer(indexBuffer, 'uint32')
      if (options.indirectFirstInstance) {
        pass.setVertexBuffer(1, visible)
      }
      materials.forEach(({ material: made, group }, index) => {
        if (counts[index] === 0) {
          return
        }
        pass.setPipeline(stage === 'shadow' ? made.shadowPipeline! : made.pipeline)
        pass.setBindGroup(1, group)
        const lists = stage === 'shadow' ? [LISTS.shadow] : ranges[index]!.far ? [LISTS.near, LISTS.far] : [LISTS.near]
        for (const list of lists) {
          if (!options.indirectFirstInstance) {
            pass.setVertexBuffer(1, visible, ranges[index]!.lists[list]! * 4)
          }
          pass.drawIndexedIndirect(draws, (index * LIST_COUNT + list) * DRAW_WORDS * 4)
        }
      })
    },
    single(kind, row, label) {
      const { material: made, group } = material(kind, label, true)
      const list = make(label, 4, VERTEX, new Uint32Array([row]))
      singles.push(list)
      const { first, count } = ranges[kind]!.near
      return (pass) => {
        pass.setPipeline(made.pipeline)
        pass.setBindGroup(1, group)
        pass.setVertexBuffer(0, vertexBuffer)
        pass.setVertexBuffer(1, list)
        pass.setIndexBuffer(indexBuffer, 'uint32')
        pass.drawIndexed(count, 1, first)
      }
    },
    counts: {
      buffer: draws,
      read(data) {
        const words = new Uint32Array(data)
        return kinds.map((kind, index) => {
          const drawn = (list: number) => words[(index * LIST_COUNT + list) * DRAW_WORDS + 1]!
          const { near, far } = ranges[index]!
          return {
            label: kind.label,
            rows: counts[index]!,
            near: drawn(LISTS.near),
            far: drawn(LISTS.far),
            shadow: drawn(LISTS.shadow),
            triangles: (drawn(LISTS.near) * near.count + drawn(LISTS.far) * (far?.count ?? 0)) / 3,
            allTriangles: (counts[index]! * near.count) / 3,
            reach: kind.reach,
            height: kind.height,
            hasFar: far !== null,
          }
        })
      },
    },
    destroy() {
      for (const buffer of [vertexBuffer, indexBuffer, rows, visible, seen, draws, kindBuffer, ...singles]) {
        buffer.destroy()
      }
    },
  }
}
