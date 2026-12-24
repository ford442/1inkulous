import type { Game } from '../../game/game'
import { HutSite } from '../../sim/hutSite'
import { SpellResult } from '../../sim/spell'
import { CANVAS_ASPECT } from '../../viewport'
import { CULL_BYTES, CULL_FLOATS, writeCullView } from '../culling'
import { createFogTexture } from '../fogTexture'
import { FRAME, FRAME_BYTES, FRAME_FLOATS, SHADOW_FORMAT, type PipelineFactory } from '../materials'
import {
  mat4LookAt,
  mat4Multiply,
  mat4Orthographic,
  mat4PerspectiveReversedZ,
  type Mat4,
  type Vec3,
} from '../math'
import type { PlanetMesh } from '../mesh/cubeSphere'

/**
 * Near plane is close enough for the tightest zoom, far plane loose enough for
 * the widest. With reversed Z into a float depth buffer the ratio between them
 * hardly matters for precision any more.
 */
const NEAR_PLANE = 0.05
const FAR_PLANE = 100

/** One cascade over the whole planet: at 2048 a follower is ~20 texels tall. */
export const SHADOW_SIZE = 2048
/** How much of the sun a shadow takes away; the sky still lights the rest. */
const SHADOW_STRENGTH = 0.85
/** The air's outer edge, in planet radii. */
const AIR_RADIUS = 1.12
/**
 * The sea's surface above the sea bed, in max land heights. Generated land
 * starts above it (kShore in cpp/src/worldgen.cpp), so dry ground is never
 * drawn under water.
 */
export const WATER_LIFT = 0.04
/** Noon sunlight. The same warm white the shaders used before the sun moved. */
const SUN_COLOR: Vec3 = [1.0, 0.97, 0.9]

/**
 * The colour to clear the linear scene to so that, after the exposure curve,
 * the background is `display`: the inverse of 1 - exp(-1.35 x).
 */
export function linearClear(display: readonly [number, number, number]): [number, number, number] {
  const inverse = (c: number) => -Math.log(1 - Math.min(Math.max(c, 0), 0.999)) / 1.35
  return [inverse(display[0]), inverse(display[1]), inverse(display[2])]
}

/**
 * The sun's view of the planet for the shadow map: an orthographic box that
 * just holds the planet and its highest peaks, looking along the sunlight.
 * Ordinary Z (near 0, far 1).
 */
export function sunShadowMatrix(
  sun: Vec3,
  radius: number,
  maxHeight: number,
  out: Mat4 = new Float32Array(16),
): Mat4 {
  const extent = (radius + maxHeight) * 1.05
  const distance = radius * 4
  const eye: Vec3 = [sun[0] * distance, sun[1] * distance, sun[2] * distance]
  const up: Vec3 = Math.abs(sun[1]) > 0.99 ? [1, 0, 0] : [0, 1, 0]
  const view = mat4LookAt(eye, [0, 0, 0], up)
  const projection = mat4Orthographic(extent, extent, distance - extent * 1.2, distance + extent * 1.2)
  return mat4Multiply(projection, view, out)
}

/** How a frame is drawn, beyond what the game says is in it. */
export type FrameView = {
  /** Height of the drawing buffer, in device pixels. */
  readonly pixels: number
  /** The coarsest level a patch of the planet may be drawn at. */
  readonly coarsest: number
  /** False draws everything there is, in full. */
  readonly culling: boolean
}

/**
 * The frame's uniform block, the sun's shadow map, the fog of war and the
 * `@group(0)` bind groups built from them: what every pass shares, and so what the renderer owns.
 */
export type FrameBlock = {
  /** `@group(0)` for the scene pass: the camera's block and the shadow map. */
  readonly sceneGroup: GPUBindGroup
  /** `@group(0)` for the shadow pass: the sun's block and a stand-in map. */
  readonly shadowGroup: GPUBindGroup
  /** `@group(0)` for the passes that cull: what the camera and the sun can see. */
  readonly cullGroup: GPUBindGroup
  /** The `CullView` last uploaded (src/engine/culling.ts). */
  readonly cullView: Float32Array
  readonly shadowView: GPUTextureView
  /** Works the blocks out from the game and uploads them for every pass. */
  update(game: Game, now: number, dt: number, view: FrameView): void
  destroy(): void
}

export function createFrameBlock(
  device: GPUDevice,
  factory: PipelineFactory,
  mesh: PlanetMesh,
  startedAt: number,
): FrameBlock {
  const fog = createFogTexture(device, mesh)
  const frameData = new Float32Array(FRAME_FLOATS)
  const projection = new Float32Array(16)
  const lightViewProj = new Float32Array(16)
  const frameBuffer = device.createBuffer({
    label: 'frame',
    size: FRAME_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  })
  // The shadow pass's copy: the same block with the sun's viewProj.
  const shadowFrameBuffer = device.createBuffer({
    label: 'frame-shadow',
    size: FRAME_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  })
  const cullView = new Float32Array(CULL_FLOATS)
  const cullBuffer = device.createBuffer({
    label: 'cull-view',
    size: CULL_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  })
  const shadowMap = device.createTexture({
    label: 'shadow-map',
    size: { width: SHADOW_SIZE, height: SHADOW_SIZE },
    format: SHADOW_FORMAT,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  })
  const shadowView = shadowMap.createView()
  // What the shadow pass binds where the shadow map goes: a texture cannot be
  // drawn into and read in the same pass.
  const shadowStandIn = device.createTexture({
    label: 'shadow-map-stand-in',
    size: { width: 1, height: 1 },
    format: SHADOW_FORMAT,
    usage: GPUTextureUsage.TEXTURE_BINDING,
  })
  const shadowSampler = device.createSampler({
    label: 'shadow',
    compare: 'less-equal',
    magFilter: 'linear',
    minFilter: 'linear',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
  })
  const frameGroup = (buffer: GPUBuffer, shadow: GPUTextureView) =>
    device.createBindGroup({
      layout: factory.frameLayout,
      entries: [
        { binding: 0, resource: { buffer } },
        { binding: 1, resource: shadow },
        { binding: 2, resource: shadowSampler },
        { binding: 3, resource: fog.view },
        { binding: 4, resource: fog.sampler },
      ],
    })

  return {
    sceneGroup: frameGroup(frameBuffer, shadowView),
    shadowGroup: frameGroup(shadowFrameBuffer, shadowStandIn.createView()),
    cullGroup: device.createBindGroup({
      label: 'cull-view',
      layout: factory.cullLayout,
      entries: [{ binding: 0, resource: { buffer: cullBuffer } }],
    }),
    cullView,
    shadowView,
    update(game, now, dt, view) {
      fog.update(game.fog.view(), dt)

      const { camera, sun, sculptor, huts: hutState, shaman, planet } = game

      // The CSS viewport's aspect ratio, the same one picking is given. The
      // drawing buffer rounds to whole pixels, so its own ratio can differ in
      // the fourth decimal place; sharing one value keeps a click on the pixel
      // it was drawn at.
      mat4PerspectiveReversedZ(camera.fovY, CANVAS_ASPECT, NEAR_PLANE, FAR_PLANE, projection)
      mat4Multiply(projection, camera.viewMatrix, frameData.subarray(FRAME.viewProj, FRAME.viewProj + 16))
      const light = sun.direction
      sunShadowMatrix(light, planet.radius, planet.maxHeight, lightViewProj)
      frameData.set(lightViewProj, FRAME.lightViewProj)

      // The brush cursor while sculpting; otherwise, while a spell is aimed,
      // the disc it would write (a bridge's far end, at the strip's width),
      // green where the core would cast it; otherwise, while she casts, that
      // disc pulsing where it will land; otherwise, in build mode, the hut's
      // footprint and whether it can go there.
      const aim = sculptor.armed ? null : shaman.preview
      const cast = sculptor.armed || aim ? null : shaman.casting
      const ghost = hutState.ghost
      const hover = sculptor.armed
        ? sculptor.hoverDirection
        : aim
          ? aim.to
          : cast
            ? cast.target
            : (ghost?.direction ?? null)
      // The hut disc reaches the furthest footprint node: the patch the core
      // will block, and the patch that has to be level.
      const cursorRadius = sculptor.armed
        ? sculptor.brushRadius
        : aim
          ? shaman.radiusOf(aim.spell)
          : cast
            ? cast.radius
            : (ghost?.footprint ?? 0) || hutState.radius / planet.radius

      const eye = camera.eye
      // How far through the cast she is, for the pulse; 0 is a steady disc.
      frameData.set([light[0], light[1], light[2], cast ? Math.max(cast.progress, 1e-3) : 0], FRAME.sunDir)
      // How far between their two poses the followers are drawn this frame.
      frameData.set([eye[0], eye[1], eye[2], game.followers.stepAlpha], FRAME.cameraPos)
      const brushMode =
        sculptor.mode === 'raise' ? 1 : sculptor.mode === 'lower' ? -1 : sculptor.mode === 'flatten' ? 2 : 0
      const site = aim
        ? aim.result === SpellResult.ok
          ? 1
          : -1
        : cast
          ? 2
          : !sculptor.armed && ghost
            ? ghost.site === HutSite.ok
              ? 1
              : -1
            : 0
      frameData.set([planet.radius, planet.maxHeight, brushMode, site], FRAME.params)
      // A zero radius switches the cursor off in the shader.
      frameData.set(hover ? [hover[0], hover[1], hover[2], cursorRadius] : [0, 0, 0, 0], FRAME.brush)
      // Seconds, wrapped every hour so f32 keeps sub-millisecond steps.
      const seconds = ((now - startedAt) / 1000) % 3600
      frameData.set([SUN_COLOR[0], SUN_COLOR[1], SUN_COLOR[2], seconds], FRAME.sunColor)
      frameData.set(
        [
          planet.radius * AIR_RADIUS,
          SHADOW_STRENGTH,
          1 / SHADOW_SIZE,
          planet.radius + planet.maxHeight * WATER_LIFT,
        ],
        FRAME.world,
      )
      device.queue.writeBuffer(frameBuffer, 0, frameData)
      writeCullView(
        {
          viewProj: frameData.subarray(FRAME.viewProj, FRAME.viewProj + 16),
          eye,
          fovY: camera.fovY,
          pixels: view.pixels,
          sun: light,
          stepAlpha: game.followers.stepAlpha,
          planetRadius: planet.radius,
          resolution: mesh.resolution,
          coarsest: view.coarsest,
          enabled: view.culling,
        },
        cullView,
      )
      device.queue.writeBuffer(cullBuffer, 0, cullView)
      frameData.set(lightViewProj, FRAME.viewProj)
      device.queue.writeBuffer(shadowFrameBuffer, 0, frameData)
    },
    destroy() {
      frameBuffer.destroy()
      shadowFrameBuffer.destroy()
      cullBuffer.destroy()
      shadowMap.destroy()
      shadowStandIn.destroy()
      fog.destroy()
    },
  }
}
