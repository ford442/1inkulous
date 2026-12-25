import type { Game } from '../game/game'
import { effectivePixelRatio, drawingBufferSize } from '../viewport'
import type { FollowerVat } from '../assets/vat'
import { CULL_BYTES } from './culling'
import { createGpuTimer, type GpuTimings } from './gpuTimer'
import { instanceBytes, type InstanceCounts } from './instances'
import {
  createPipelineFactory,
  DEPTH_FORMAT,
  FRAME_BYTES,
  SAMPLE_COUNT,
  SCENE_DEPTH_CLEAR,
  type ShaderDiagnostic,
} from './materials'
import type { FollowerMesh } from './mesh/followerMesh'
import { PARTICLE_BYTES, PARTICLE_CAPACITY, STEP_FLOATS } from './particles'
import { createAtmospherePass } from './passes/atmosphere'
import { createCompositePass } from './passes/composite'
import { createEntityPasses, instanceRows } from './passes/entities'
import { createFrameBlock, linearClear, SHADOW_SIZE } from './passes/frame'
import type { FrameInfo, RenderPass, Stage } from './passes/pass'
import { createParticlesPass } from './passes/particles'
import { createPlanetGeometry, createPlanetPass, type TerrainTextureReport } from './passes/planet'
import { createTargets, destroyTargets, type Targets } from './passes/targets'
import { createWaterPass } from './passes/water'
import { readBuffers } from './readBuffer'
import { patchIndexBytes, type TerrainCounts } from './terrainPatches'
import { type DeviceLoss, type GpuFeatures, initWebGpu } from './webgpu'

export { linearClear, sunShadowMatrix } from './passes/frame'
export type { TerrainTextureReport } from './passes/planet'

/** The passes the GPU timer reports, in frame order. */
const TIMED_PASSES = ['cull', 'terrain', 'compute', 'shadow', 'scene', 'post'] as const
/** The terrain normals' (shaders/terrain_normals.wgsl), and the terrain cull's. */
const STORAGE_BUFFERS = 5

export type RendererOptions = {
  /** Optional device features to leave off even where the adapter has them. */
  withholdFeatures?: readonly string[]
  /** Which GPU to ask for. Defaults to `high-performance`. */
  powerPreference?: GPUPowerPreference
  /**
   * Draws the final frame into a texture of its own instead of the canvas, so
   * `capture` can read it back. For the headless check, where presenting to a
   * canvas is not always possible.
   */
  offscreen?: boolean
  /** Rebuilds sculpted normals on the GPU (the default) or leaves them to the CPU. */
  gpuNormals?: boolean
  /** Draws only what can be seen, at the detail it can be seen in (the default), or everything in full. */
  culling?: boolean
  /**
   * The follower to draw, in place of the procedural pawn — a loaded glTF made
   * into a mesh (src/assets/followerModel.ts). The renderer neither knows nor
   * cares where it came from; the simulation never does.
   */
  followerMesh?: FollowerMesh
  /**
   * A baked vertex-animation texture for the follower (src/assets/vat.ts). With
   * it the follower is drawn animated — walking, chopping, fighting, praying,
   * and falling over when it dies — and `followerMesh` is ignored in favour of
   * the one the texture carries. Without it, the follower is a still pawn.
   * Cosmetic: nothing in the simulation or the instance buffer knows.
   */
  followerVat?: FollowerVat
  /**
   * The clock the frame is timed by, in milliseconds. Defaults to
   * `performance.now`; the headless check passes its own to draw the same
   * pose at two times and compare.
   */
  clock?: () => number
}

/** What the last frame drew, as the GPU counted it, and what it was culled by. */
export type CullingReport = {
  /** The frame's `CullView` (src/engine/culling.ts). */
  readonly view: Float32Array
  readonly instances: readonly InstanceCounts[]
  /** Triangles of the planet's mesh. */
  readonly terrain: TerrainCounts
}

export type Renderer = {
  statusMessage: string
  features: GpuFeatures
  render: (game: Game) => void
  /**
   * Settles once, when the GPU device is lost. After that every call to
   * `render` is wasted work, so the caller should stop its frame loop.
   */
  lost: Promise<DeviceLoss>
  /** GPU time per pass since the last call, or null without timestamp-query. */
  takeGpuTimings: () => GpuTimings | null
  readonly gpuTimingSupported: boolean
  /** Every shader's compilation messages. */
  diagnostics: () => Promise<ShaderDiagnostic[]>
  /** The last frame as RGBA8 rows, top first. Offscreen renderers only. */
  capture: () => Promise<{ width: number; height: number; pixels: Uint8Array }>
  /** The planet's vertex buffer as the GPU has it, for checking GPU normals. */
  readPlanetVertices: () => Promise<Float32Array>
  /** Draws only what can be seen (true) or everything in full, from the next frame. */
  setCulling: (enabled: boolean) => void
  /** How much of the last frame was drawn and how much culled. */
  readCulling: () => Promise<CullingReport>
  /**
   * Gives the planet its terrain textures: four `.ktx2` files (sand, grass,
   * rock, snow) are transcoded, by the lazily loaded Basis transcoder, to the
   * block format this device supports, uploaded as one array and drawn from the
   * next frame. Until then — and for good if anything fails, with a warning —
   * the planet keeps its procedural colours. Resolves to what was made, or null.
   */
  loadTerrainTextures: (files: readonly ArrayBuffer[]) => Promise<TerrainTextureReport | null>
  /** Shows the terrain textures (true, the default once loaded) or the procedural colours. */
  setTerrainTextures: (enabled: boolean) => void
}

export async function createRenderer(
  canvas: HTMLCanvasElement,
  game: Game,
  options: RendererOptions = {},
): Promise<Renderer> {
  // What the frame asks of the device, worked out from the buffers it will
  // make: the planet mesh and the instance buffer are sized for the core's
  // ceilings; the largest uniform block is the particle step's. The mesh, its
  // indices and the instances are all read or written by shaders too.
  const largestBuffer = Math.max(
    game.planet.mesh.vertexData.byteLength,
    patchIndexBytes(game.planet.mesh),
    instanceBytes(instanceRows(game)),
    PARTICLE_CAPACITY * PARTICLE_BYTES.f32,
  )
  const { device, context, format, features, lost } = await initWebGpu(
    canvas,
    {
      maxBufferSize: largestBuffer,
      maxUniformBufferBindingSize: Math.max(FRAME_BYTES, STEP_FLOATS * 4, CULL_BYTES),
      maxStorageBufferBindingSize: largestBuffer,
      maxStorageBuffersPerShaderStage: STORAGE_BUFFERS,
    },
    {
      ...(options.withholdFeatures ? { withhold: options.withholdFeatures } : {}),
      ...(options.powerPreference ? { powerPreference: options.powerPreference } : {}),
    },
  )
  const outputFormat: GPUTextureFormat = options.offscreen ? 'rgba8unorm' : format

  // The drawing buffer is in device pixels; everything else is in CSS pixels.
  // Checked every frame rather than on a resize event: dragging the window to a
  // second monitor or zooming the page changes devicePixelRatio without
  // resizing the canvas's CSS box, and comparing two integers costs nothing.
  const sizeDrawingBuffer = () => {
    const { width, height } = drawingBufferSize(window.devicePixelRatio)
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
  }
  sizeDrawingBuffer()

  const factory = createPipelineFactory(device, { SHADER_F16: features.shaderF16 })
  const timer = createGpuTimer(device, features.timestampQuery, TIMED_PASSES)
  const clock = options.clock ?? (() => performance.now())
  const startedAt = clock()
  let lastFrameAt = startedAt

  // --- the passes, in the order they are recorded ----------------------------

  const { planet } = game
  const gpuNormals = options.gpuNormals ?? true
  planet.mesh.normalsOnGpu = gpuNormals
  const geometry = createPlanetGeometry(factory, game)
  const planetPass = createPlanetPass(device, factory, game, geometry, { gpuNormals, features })
  const waterPass = createWaterPass(factory, geometry)
  const atmospherePass = createAtmospherePass(factory, geometry)
  const { entities, hutGhost, instances, triangles } = createEntityPasses(device, factory, game, {
    followerMesh: options.followerMesh,
    followerVat: options.followerVat,
    indirectFirstInstance: features.indirectFirstInstance,
  })
  let culling = options.culling ?? true
  const particlesPass = createParticlesPass(factory, game, features)
  const compositePass = createCompositePass(device, factory, outputFormat)
  const frameBlock = createFrameBlock(device, factory, planet.mesh, startedAt)

  // The scene's order: opaque first, then everything that blends over it, back
  // to front. The shadow pass records the same list; passes that cast no shadow
  // skip it. The prepare order is the same list, so the particles see what the
  // entities uploaded.
  const scenePasses: RenderPass[] = [planetPass, entities, waterPass, atmospherePass, hutGhost, particlesPass]
  const postPasses: RenderPass[] = [compositePass]
  const allPasses = [...scenePasses, ...postPasses]

  let targets: Targets | null = null
  const ensureTargets = (): Targets => {
    const { width, height } = canvas
    if (targets && targets.width === width && targets.height === height) {
      return targets
    }
    if (targets) {
      destroyTargets(targets)
    }
    targets = createTargets(device, { width, height }, outputFormat, options.offscreen ?? false)
    for (const pass of allPasses) {
      pass.resize(targets)
    }
    return targets
  }

  const timed = (name: (typeof TIMED_PASSES)[number]) => {
    const writes = timer.passWrites(name)
    return writes ? { timestampWrites: writes } : {}
  }

  const featureList = [
    features.timestampQuery && 'GPU timing',
    features.shaderF16 && 'f16 particles',
    features.indirectFirstInstance && 'indirect first instance',
  ].filter(Boolean)

  const record = (pass: GPURenderPassEncoder, passes: RenderPass[], stage: Stage, frame: FrameInfo) => {
    for (const each of passes) {
      each.encode(pass, stage, frame)
    }
  }

  return {
    statusMessage:
      `WebGPU ready — cube-sphere planet (${planet.mesh.triangleCount} triangles) with sea, air and ` +
      `${SHADOW_SIZE}² sun shadows, followers instanced (${triangles.follower} triangles each), ` +
      `huts instanced (${triangles.hut} each), ` +
      `trees instanced (${triangles.tree} each), ` +
      `boats instanced (${triangles.boat} each) — ` +
      `${canvas.width}×${canvas.height} at ${effectivePixelRatio(window.devicePixelRatio)}×, ` +
      `${SAMPLE_COUNT}× MSAA, reversed-Z ${DEPTH_FORMAT}` +
      (featureList.length > 0 ? `, ${featureList.join(', ')}` : ', no optional features'),
    features,
    lost,
    gpuTimingSupported: timer.supported,
    takeGpuTimings: () => timer.take(),
    diagnostics: () => factory.diagnostics(),

    render(currentGame: Game) {
      sizeDrawingBuffer()
      const now = clock()
      const dt = Math.min((now - lastFrameAt) / 1000, 0.1)
      lastFrameAt = now

      const frame: FrameInfo = {
        game: currentGame,
        dt,
        now,
        effects: currentGame.takeEffects(),
        landings: currentGame.takeSpellLandings(),
        boatData: new Float32Array(0),
        boatCount: 0,
        hutData: new Float32Array(0),
        hutCount: 0,
        hutGhost: false,
      }
      frameBlock.update(currentGame, now, dt, {
        pixels: canvas.height,
        coarsest: geometry.patches.coarsest,
        culling,
      })
      for (const pass of scenePasses) {
        pass.prepare?.(frame)
      }

      timer.beginFrame()
      const encoder = device.createCommandEncoder({ label: 'frame' })

      // What can be seen, then the triangles of the terrain that can: the draws
      // below take their counts from these.
      const cull = encoder.beginComputePass({ label: 'cull', ...timed('cull') })
      for (const pass of scenePasses) {
        pass.cull?.(cull, frameBlock.cullGroup)
      }
      cull.end()
      const expand = encoder.beginComputePass({ label: 'terrain', ...timed('terrain') })
      for (const pass of scenePasses) {
        pass.expand?.(expand)
      }
      expand.end()

      if (scenePasses.some((pass) => pass.wantsCompute?.())) {
        const compute = encoder.beginComputePass({ label: 'compute', ...timed('compute') })
        for (const pass of scenePasses) {
          pass.compute?.(compute, frame)
        }
        compute.end()
      }

      const shadowPass = encoder.beginRenderPass({
        label: 'shadow',
        colorAttachments: [],
        depthStencilAttachment: {
          view: frameBlock.shadowView,
          depthClearValue: 1,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
        ...timed('shadow'),
      })
      shadowPass.setBindGroup(0, frameBlock.shadowGroup)
      record(shadowPass, scenePasses, 'shadow', frame)
      shadowPass.end()

      const frameTargets = ensureTargets()
      const clear = linearClear(currentGame.clearColor)
      const scene = encoder.beginRenderPass({
        label: 'scene',
        colorAttachments: [
          {
            view: frameTargets.colorView,
            resolveTarget: frameTargets.resolveView,
            clearValue: { r: clear[0], g: clear[1], b: clear[2], a: 1 },
            loadOp: 'clear',
            storeOp: 'discard',
          },
        ],
        depthStencilAttachment: {
          view: frameTargets.depthView,
          depthClearValue: SCENE_DEPTH_CLEAR,
          depthLoadOp: 'clear',
          depthStoreOp: 'discard',
        },
        ...timed('scene'),
      })
      scene.setBindGroup(0, frameBlock.sceneGroup)
      record(scene, scenePasses, 'scene', frame)
      scene.end()

      const post = encoder.beginRenderPass({
        label: 'post',
        colorAttachments: [
          {
            view: (frameTargets.output ?? context.getCurrentTexture()).createView(),
            loadOp: 'clear',
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
            storeOp: 'store',
          },
        ],
        ...timed('post'),
      })
      record(post, postPasses, 'post', frame)
      post.end()

      timer.resolve(encoder)
      device.queue.submit([encoder.finish()])
      timer.afterSubmit()
    },

    async capture() {
      const output = targets?.output
      if (!output) {
        throw new Error('capture() needs an offscreen renderer that has drawn a frame')
      }
      const { width, height } = output
      const bytesPerRow = Math.ceil((width * 4) / 256) * 256
      const buffer = device.createBuffer({
        label: 'capture',
        size: bytesPerRow * height,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      })
      const encoder = device.createCommandEncoder()
      encoder.copyTextureToBuffer({ texture: output }, { buffer, bytesPerRow }, { width, height })
      device.queue.submit([encoder.finish()])
      await buffer.mapAsync(GPUMapMode.READ)
      const mapped = new Uint8Array(buffer.getMappedRange())
      const pixels = new Uint8Array(width * height * 4)
      for (let y = 0; y < height; y += 1) {
        pixels.set(mapped.subarray(y * bytesPerRow, y * bytesPerRow + width * 4), y * width * 4)
      }
      buffer.unmap()
      buffer.destroy()
      return { width, height, pixels }
    },

    loadTerrainTextures: (files) => planetPass.loadTerrainTextures(files),
    setTerrainTextures: (enabled) => planetPass.setTerrainTextures(enabled),
    readPlanetVertices: () => geometry.readVertices(),
    setCulling(enabled) {
      culling = enabled
    },
    async readCulling() {
      const view = frameBlock.cullView.slice()
      const { patches } = geometry
      const [drawn, ...terrain] = await readBuffers(device, [instances.counts.buffer, ...patches.chosen.buffers])
      return { view, instances: instances.counts.read(drawn!), terrain: patches.chosen.read(terrain) }
    },
  }
}
