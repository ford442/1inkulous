import { VIEW_VISIBLE } from '../sim/fog'
import type { PlanetMesh } from './mesh/cubeSphere'

/**
 * The fog of war on the GPU: an r8unorm array of six layers, one per cube
 * face, a texel per mesh vertex, which shaders/lib/fog.wgsl samples by
 * direction.
 *
 * The core's view changes in steps of whole nodes, every few simulation
 * steps; what is uploaded eases towards it, so sight spreads and lapses
 * smoothly. Cosmetic: nothing reads the eased values but the shaders.
 */

/** The time the shown fog takes to close 63% of the way to the core's. */
export const FOG_FADE_SECONDS = 0.3

/**
 * Eases `shown` (a value a nav node, 0..255) towards `view`, or towards all
 * visible where there is none, over `dt` seconds. True if anything moved.
 */
export function fadeFog(shown: Float32Array, view: Uint8Array | null, dt: number): boolean {
  const blend = 1 - Math.exp(-Math.max(0, dt) / FOG_FADE_SECONDS)
  let moved = false
  for (let node = 0; node < shown.length; node += 1) {
    const target = view ? view[node]! : VIEW_VISIBLE
    const now = shown[node]!
    if (now === target) {
      continue
    }
    const next = now + (target - now) * blend
    // Within half a level the texel would not change: there.
    shown[node] = Math.abs(target - next) < 0.5 ? target : next
    moved = true
  }
  return moved
}

export type FogTexture = {
  readonly view: GPUTextureView
  readonly sampler: GPUSampler
  /** `view` is the core's bytes for the player's tribe, or null to show everything. */
  update(view: Uint8Array | null, dt: number): void
  destroy(): void
}

export function createFogTexture(device: GPUDevice, mesh: Pick<PlanetMesh, 'resolution' | 'weldIds' | 'weldCount'>): FogTexture {
  const side = mesh.resolution + 1
  const size = { width: side, height: side, depthOrArrayLayers: 6 }
  const texture = device.createTexture({
    label: 'fog-of-war',
    size,
    format: 'r8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  })
  const shown = new Float32Array(mesh.weldCount).fill(VIEW_VISIBLE)
  // Vertex order is texel order: face, then row, then column.
  const texels = new Uint8Array(side * side * 6).fill(VIEW_VISIBLE)
  const upload = () =>
    device.queue.writeTexture({ texture }, texels, { bytesPerRow: side, rowsPerImage: side }, size)
  upload()
  let first = true

  return {
    view: texture.createView({ dimension: '2d-array' }),
    sampler: device.createSampler({ label: 'fog-of-war', magFilter: 'linear', minFilter: 'linear' }),
    update(view, dt) {
      // The first fog there is is shown as it stands: the match opens in it
      // rather than fading into it. Until the core has taken its first step it
      // calls everything visible, which is not that yet.
      const snap = first && view !== null && view.some((level) => level !== VIEW_VISIBLE)
      if (snap) {
        first = false
      }
      if (!fadeFog(shown, view, snap ? Infinity : dt)) {
        return
      }
      for (let vertex = 0; vertex < texels.length; vertex += 1) {
        texels[vertex] = Math.round(shown[mesh.weldIds[vertex]!]!)
      }
      upload()
    },
    destroy() {
      texture.destroy()
    },
  }
}
