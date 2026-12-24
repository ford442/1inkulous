import type { Game } from '../../game/game'
import type { Targets } from './targets'

/** Which GPU render pass a draw call is being recorded into. */
export type Stage = 'shadow' | 'scene' | 'post'

/**
 * What one frame hands every pass. Built afresh each frame; the entity pass
 * fills in the counts it uploaded so the passes after it (particles, the build
 * ghost) need not work them out again.
 */
export type FrameInfo = {
  readonly game: Game
  /** Seconds since the last frame, capped. */
  readonly dt: number
  /** The frame's clock reading, in milliseconds. */
  readonly now: number
  /** What the world did since last frame, taken once for everyone. */
  readonly effects: ReturnType<Game['takeEffects']>
  readonly landings: ReturnType<Game['takeSpellLandings']>
  /** The boats and huts there are this frame, set by the entity pass. */
  boatData: Float32Array
  boatCount: number
  hutData: Float32Array
  hutCount: number
  /** Whether the build ghost sits in the hut buffer after the real huts. */
  hutGhost: boolean
}

/**
 * One stage of the frame. The renderer only orders these and owns the bind
 * groups they share; everything a stage needs for itself lives in the stage.
 */
export type RenderPass = {
  readonly label: string
  /** The drawing buffer's targets were (re)made: rebuild whatever reads them. */
  resize(targets: Targets): void
  /** CPU-side work before any encoding: uploads, bookkeeping, particle bursts. */
  prepare?(frame: FrameInfo): void
  /** Records what works out what the camera and the sun can see. `view` is the frame's `CullView`. */
  cull?(pass: GPUComputePassEncoder, view: GPUBindGroup): void
  /** Records what writes out what `cull` chose, where that is a job of its own. */
  expand?(pass: GPUComputePassEncoder): void
  /** Whether this frame's compute pass has anything of this stage's to run. */
  wantsCompute?(): boolean
  compute?(pass: GPUComputePassEncoder, frame: FrameInfo): void
  /** Records draws into the shadow, scene or post pass; ignores stages it is not in. */
  encode(pass: GPURenderPassEncoder, stage: Stage, frame: FrameInfo): void
  destroy(): void
}
