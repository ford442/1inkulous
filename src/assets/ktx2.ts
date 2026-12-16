/**
 * Which GPU format a KTX2 texture is transcoded to, decided from the device's
 * features. Pure — no GPU, no transcoder — so `test:textures` can check the
 * choice for every combination of features.
 *
 * The files on disk are Basis Universal (UASTC or ETC1S), which is not a GPU
 * format but a compact intermediate that the transcoder (`src/assets/basis.ts`)
 * turns into the one the device can read. Preference is by quality and size:
 * BC7 and ASTC 4x4 are both 8 bits a pixel and near-lossless from UASTC; ETC2
 * (ETC1's 4 bits for an opaque texture) is what many phones have and the
 * smallest; plain RGBA8 is what the transcoder makes when the device has no
 * compressed format at all — the picture is the same, the memory four times
 * what ASTC takes.
 */
import type { GpuFeatures } from '../engine/webgpu'

/** The families, best first. */
export type TextureFamily = 'bc7' | 'astc' | 'etc2' | 'rgba8'

export type TextureTarget = {
  readonly family: TextureFamily
  /** The `GPUTextureFormat` to create the texture with (sRGB: these are colours). */
  readonly gpu: GPUTextureFormat
  /** The transcoder's target-format number (basis_universal's `transcoder_texture_format`). */
  readonly basis: number
  /** Bytes in one block (one texel for RGBA8). */
  readonly blockBytes: number
  /** Texels along a block's side: 4 for the compressed formats, 1 for RGBA8. */
  readonly blockSize: number
}

/** `transcoder_texture_format`, the numbers the transcoder takes (cTFETC1_RGB = 0 …). */
export const BASIS_TARGET = {
  etc1: 0,
  etc2Rgba: 1,
  bc7Opaque: 6,
  bc7Alpha: 7,
  astc4x4: 10,
  rgba32: 13,
} as const

/** The family to use on a device with these features. */
export function chooseFamily(features: Pick<GpuFeatures, 'textureCompressionBc' | 'textureCompressionAstc' | 'textureCompressionEtc2'>): TextureFamily {
  if (features.textureCompressionAstc) {
    return 'astc'
  }
  if (features.textureCompressionBc) {
    return 'bc7'
  }
  if (features.textureCompressionEtc2) {
    return 'etc2'
  }
  return 'rgba8'
}

/** The transcode target for a family and a texture that has, or has not, an alpha channel. */
export function targetFor(family: TextureFamily, hasAlpha: boolean): TextureTarget {
  switch (family) {
    case 'astc':
      return { family, gpu: 'astc-4x4-unorm-srgb', basis: BASIS_TARGET.astc4x4, blockBytes: 16, blockSize: 4 }
    case 'bc7':
      return {
        family,
        gpu: 'bc7-rgba-unorm-srgb',
        basis: hasAlpha ? BASIS_TARGET.bc7Alpha : BASIS_TARGET.bc7Opaque,
        blockBytes: 16,
        blockSize: 4,
      }
    case 'etc2':
      return hasAlpha
        ? { family, gpu: 'etc2-rgba8unorm-srgb', basis: BASIS_TARGET.etc2Rgba, blockBytes: 16, blockSize: 4 }
        : { family, gpu: 'etc2-rgb8unorm-srgb', basis: BASIS_TARGET.etc1, blockBytes: 8, blockSize: 4 }
    case 'rgba8':
      return { family, gpu: 'rgba8unorm-srgb', basis: BASIS_TARGET.rgba32, blockBytes: 4, blockSize: 1 }
  }
}

/** The bytes one mip level of `width`×`height` takes in `target`, and the row pitch they are laid out with. */
export function levelLayout(
  target: TextureTarget,
  width: number,
  height: number,
): { bytesPerRow: number; rows: number; bytes: number; copyWidth: number; copyHeight: number } {
  const blocksX = Math.ceil(width / target.blockSize)
  const blocksY = Math.ceil(height / target.blockSize)
  const bytesPerRow = blocksX * target.blockBytes
  return {
    bytesPerRow,
    rows: blocksY,
    bytes: bytesPerRow * blocksY,
    // A copy into a block format covers whole blocks, even where the mip is smaller than one.
    copyWidth: blocksX * target.blockSize,
    copyHeight: blocksY * target.blockSize,
  }
}

/** The 12 bytes every KTX 2.0 file starts with: «KTX 20», then a line-ending check. */
export const KTX2_IDENTIFIER = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a] as const

/** Whether `bytes` begins as a KTX2 file. The transcoder does the real validation. */
export function isKtx2(bytes: Uint8Array): boolean {
  return bytes.length >= 80 && KTX2_IDENTIFIER.every((value, i) => bytes[i] === value)
}
