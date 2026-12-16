/**
 * The planet's four terrain tiles as one GPU texture array — sand, grass,
 * rock, snow — made from four KTX2 files.
 *
 * Each file is transcoded (src/assets/basis.ts) to the block format the device
 * can read, chosen from its features (src/assets/ktx2.ts), and every mip of
 * every file is written to its layer. The shader (planet.wgsl, `TERRAIN_TEXTURES`)
 * blends the layers by elevation and slope and projects them triplanar.
 *
 * Nothing here is needed to draw the planet: until the files have loaded and
 * transcoded, the planet keeps its procedural colours, and if any step fails
 * it keeps them for good, with a warning that says why.
 */
import { chooseFamily, levelLayout, type TextureTarget } from '../assets/ktx2'
import type { Transcoder, TranscodedTexture } from '../assets/basis'
import type { GpuFeatures } from './webgpu'

export type TerrainTextures = {
  readonly texture: GPUTexture
  readonly view: GPUTextureView
  readonly sampler: GPUSampler
  readonly target: TextureTarget
  readonly width: number
  readonly height: number
  readonly layers: number
  readonly mipLevels: number
  readonly encoding: TranscodedTexture['encoding']
  /** Bytes on the GPU, all layers, all mips. */
  readonly gpuBytes: number
}

export class TerrainTextureError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'TerrainTextureError'
  }
}

/**
 * The layers, transcoded: every one must agree on size, mip count and format,
 * since they are slices of one array. Throws `TerrainTextureError` when not.
 */
export function transcodeLayers(
  transcoder: Transcoder,
  files: readonly (ArrayBuffer | Uint8Array)[],
  features: GpuFeatures,
): TranscodedTexture[] {
  if (files.length === 0) {
    throw new TerrainTextureError('no terrain textures were given')
  }
  const family = chooseFamily(features)
  const layers = files.map((file, index) => {
    try {
      return transcoder.transcode(file, family)
    } catch (error) {
      throw new TerrainTextureError(`terrain layer ${index}: ${error instanceof Error ? error.message : String(error)}`, {
        cause: error,
      })
    }
  })
  const first = layers[0]!
  layers.forEach((layer, index) => {
    if (
      layer.width !== first.width ||
      layer.height !== first.height ||
      layer.levels.length !== first.levels.length ||
      layer.target.gpu !== first.target.gpu
    ) {
      throw new TerrainTextureError(
        `terrain layer ${index} is ${layer.width}x${layer.height} with ${layer.levels.length} mips as ${layer.target.gpu}, ` +
          `but layer 0 is ${first.width}x${first.height} with ${first.levels.length} as ${first.target.gpu}`,
      )
    }
  })
  return layers
}

/** Uploads transcoded layers as a 2D array texture, mips included, with a repeating trilinear sampler. */
export function uploadTerrainTextures(device: GPUDevice, layers: readonly TranscodedTexture[]): TerrainTextures {
  const first = layers[0]!
  const { target } = first
  const mipLevels = first.levels.length
  const texture = device.createTexture({
    label: 'terrain-textures',
    size: [first.width, first.height, layers.length],
    mipLevelCount: mipLevels,
    format: target.gpu,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  })
  let gpuBytes = 0
  layers.forEach((layer, index) => {
    layer.levels.forEach((level, mip) => {
      const layout = levelLayout(target, level.width, level.height)
      device.queue.writeTexture(
        { texture, mipLevel: mip, origin: [0, 0, index] },
        level.data as Uint8Array<ArrayBuffer>,
        { bytesPerRow: layout.bytesPerRow, rowsPerImage: layout.rows },
        [layout.copyWidth, layout.copyHeight, 1],
      )
      gpuBytes += layout.bytes
    })
  })
  const sampler = device.createSampler({
    label: 'terrain-sampler',
    magFilter: 'linear',
    minFilter: 'linear',
    mipmapFilter: 'linear',
    addressModeU: 'repeat',
    addressModeV: 'repeat',
    maxAnisotropy: 4,
  })
  return {
    texture,
    view: texture.createView({ dimension: '2d-array' }),
    sampler,
    target,
    width: first.width,
    height: first.height,
    layers: layers.length,
    mipLevels,
    encoding: first.encoding,
    gpuBytes,
  }
}

/** `@group(1)` of the textured planet material. */
export function terrainMaterialEntries(): GPUBindGroupLayoutEntry[] {
  return [
    { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d-array' } },
    { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
  ]
}
