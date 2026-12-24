import type { Game } from '../../game/game'
import type { Material, PipelineFactory } from '../materials'
import { consumeDirtyRange, VERTEX_BYTES, VERTEX_FLOATS } from '../mesh/cubeSphere'
import { readBuffers } from '../readBuffer'
import planetShader from '../shaders/planet.wgsl'
import { terrainMaterialEntries, transcodeLayers, uploadTerrainTextures } from '../terrainTextures'
import { createTerrainNormals } from '../terrainNormals'
import { createTerrainPatches, type TerrainList, type TerrainPatchBuffers } from '../terrainPatches'
import type { GpuFeatures } from '../webgpu'
import { WATER_LIFT } from './frame'
import type { RenderPass } from './pass'

/** What `loadTerrainTextures` made, for the check and the console. */
export type TerrainTextureReport = {
  /** The GPU format the layers were transcoded to: BC7, ASTC, ETC2 or RGBA8. */
  format: GPUTextureFormat
  family: 'bc7' | 'astc' | 'etc2' | 'rgba8'
  /** Which Basis bitstream the files held. */
  encoding: 'etc1s' | 'uastc'
  width: number
  height: number
  layers: number
  mipLevels: number
  /** Bytes the texture takes on the GPU. */
  gpuBytes: number
  /** Milliseconds from the call to the texture being ready to draw. */
  ms: number
}

/**
 * The planet's vertex and index buffers, and the one way to draw them: the
 * ground, the sea and the air are all this mesh under different shaders. The
 * ground and the sea draw the patches of it that were chosen this frame; the
 * air, whose far side shows, draws the whole `sphere`.
 */
export type PlanetGeometry = {
  readonly vertices: GPUBuffer
  /** The mesh's own index list, whole. */
  readonly indices: GPUBuffer
  readonly layout: GPUVertexBufferLayout[]
  readonly patches: TerrainPatchBuffers
  draw(
    pass: GPURenderPassEncoder,
    what: TerrainList | 'sphere',
    pipeline: GPURenderPipeline,
    group?: GPUBindGroup,
  ): void
  readVertices(): Promise<Float32Array>
  destroy(): void
}

export function createPlanetGeometry(factory: PipelineFactory, game: Game): PlanetGeometry {
  const { device } = factory
  const { mesh, radius, maxHeight } = game.planet
  const vertices = device.createBuffer({
    label: 'planet-vertices',
    size: mesh.vertexData.byteLength,
    usage:
      GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  })
  const indices = device.createBuffer({
    label: 'planet-indices',
    size: mesh.indices.byteLength,
    usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE,
  })
  device.queue.writeBuffer(indices, 0, mesh.indices)
  const patches = createTerrainPatches(factory, mesh, {
    seaRadius: radius + maxHeight * WATER_LIFT,
    meshIndices: indices,
  })
  return {
    vertices,
    indices,
    patches,
    layout: [
      {
        arrayStride: VERTEX_BYTES,
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' },
          { shaderLocation: 1, offset: 12, format: 'float32x3' },
          { shaderLocation: 2, offset: 24, format: 'float32x2' },
        ],
      },
    ],
    draw(pass, what, pipeline, group) {
      pass.setPipeline(pipeline)
      if (group) {
        pass.setBindGroup(1, group)
      }
      pass.setVertexBuffer(0, vertices)
      if (what === 'sphere') {
        patches.drawSphere(pass)
      } else {
        patches.draw(pass, what)
      }
    },
    async readVertices() {
      const [data] = await readBuffers(device, [vertices])
      return new Float32Array(data!)
    },
    destroy() {
      patches.destroy()
      vertices.destroy()
      indices.destroy()
    },
  }
}

/** The ground: uploads sculpted vertices, rebuilds normals on the GPU, draws and shadows it. */
export type PlanetPass = RenderPass & {
  loadTerrainTextures(files: readonly ArrayBuffer[]): Promise<TerrainTextureReport | null>
  setTerrainTextures(enabled: boolean): void
}

export function createPlanetPass(
  device: GPUDevice,
  factory: PipelineFactory,
  game: Game,
  geometry: PlanetGeometry,
  options: { gpuNormals: boolean; features: GpuFeatures },
): PlanetPass {
  const { mesh } = game.planet
  const normals = options.gpuNormals
    ? createTerrainNormals(factory, mesh, { vertices: geometry.vertices, indices: geometry.indices })
    : null
  const material = factory.material({
    label: 'planet',
    code: planetShader,
    vertexBuffers: geometry.layout,
    castsShadow: true,
  })
  // The textured variant of the planet's material, once the terrain textures
  // have loaded. Until then (and with `setTerrainTextures(false)`) the plain
  // procedural one draws.
  let terrain: { material: Material; group: GPUBindGroup } | null = null
  let terrainEnabled = true
  let dirty: { min: number; max: number } | null = null

  return {
    label: 'planet',
    resize() {},
    prepare() {
      // Terrain edits touch a small patch, so upload only the vertex range that
      // actually changed since the last frame.
      dirty = consumeDirtyRange(mesh)
      if (dirty) {
        device.queue.writeBuffer(
          geometry.vertices,
          dirty.min * VERTEX_BYTES,
          mesh.vertexData,
          dirty.min * VERTEX_FLOATS,
          (dirty.max - dirty.min + 1) * VERTEX_FLOATS,
        )
      }
      geometry.patches.update(dirty)
    },
    cull: (pass, view) => geometry.patches.cull(pass, view),
    expand: (pass) => geometry.patches.expand(pass),
    wantsCompute: () => normals !== null && dirty !== null,
    compute(pass) {
      if (normals && dirty) {
        normals.dispatch(pass, dirty)
      }
    },
    encode(pass, stage) {
      if (stage === 'shadow') {
        geometry.draw(pass, 'shadow', material.shadowPipeline!)
      } else if (stage === 'scene') {
        // Opaque first: everything that blends comes after.
        if (terrain && terrainEnabled) {
          geometry.draw(pass, 'ground', terrain.material.pipeline, terrain.group)
        } else {
          geometry.draw(pass, 'ground', material.pipeline)
        }
      }
    },
    async loadTerrainTextures(files) {
      const started = performance.now()
      try {
        // The transcoder and its wasm are a lazy chunk: only a game that has
        // terrain textures to read ever downloads them.
        const { loadTranscoder } = await import('../../assets/basisLoader')
        const layers = transcodeLayers(await loadTranscoder(), files, options.features)
        const textures = uploadTerrainTextures(device, layers)
        const textured = factory.material({
          label: 'planet-textured',
          code: planetShader,
          defines: { TERRAIN_TEXTURES: true },
          vertexBuffers: geometry.layout,
          materialEntries: terrainMaterialEntries(),
        })
        const group = device.createBindGroup({
          label: 'terrain-textures',
          layout: textured.materialLayout!,
          entries: [
            { binding: 0, resource: textures.view },
            { binding: 1, resource: textures.sampler },
          ],
        })
        terrain = { material: textured, group }
        return {
          format: textures.target.gpu,
          family: textures.target.family,
          encoding: textures.encoding,
          width: textures.width,
          height: textures.height,
          layers: textures.layers,
          mipLevels: textures.mipLevels,
          gpuBytes: textures.gpuBytes,
          ms: performance.now() - started,
        }
      } catch (error) {
        console.warn('[terrain] keeping the procedural colours:', error instanceof Error ? error.message : error)
        return null
      }
    },
    setTerrainTextures(enabled) {
      terrainEnabled = enabled
    },
    destroy() {
      geometry.destroy()
    },
  }
}

