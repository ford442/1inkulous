/**
 * Transcoding KTX2 (Basis Universal: ETC1S or UASTC) to a GPU format, with the
 * wasm transcoder from `src/assets/basis/`. Nothing here touches the GPU or
 * the DOM, so the tests run it in Node on the real files.
 *
 * This module is the *lazy* part: it holds the transcoder's script, so it is
 * only ever imported through `basisLoader.ts`, which the renderer imports
 * dynamically. A game with no KTX2 texture never downloads it, and the
 * bundle report counts it under `lazy`, not `entry`.
 */
import BASIS from './basis/basis_transcoder.js'
import type { BasisModule } from './basis/basis_transcoder.js'
import { isKtx2, levelLayout, targetFor, type TextureFamily, type TextureTarget } from './ktx2'

export class Ktx2Error extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'Ktx2Error'
  }
}

export type TranscodedLevel = {
  readonly data: Uint8Array
  /** The level's size in texels, before it is padded to whole blocks. */
  readonly width: number
  readonly height: number
}

export type TranscodedTexture = {
  readonly target: TextureTarget
  readonly width: number
  readonly height: number
  readonly hasAlpha: boolean
  /** Which Basis bitstream the file held. */
  readonly encoding: 'etc1s' | 'uastc'
  /** Level 0 first, then each mip down to 1×1. */
  readonly levels: readonly TranscodedLevel[]
}

export type Transcoder = {
  /** Transcodes one 2D, single-layer KTX2 file for a device of this `family`. */
  transcode: (file: ArrayBuffer | Uint8Array, family: TextureFamily) => TranscodedTexture
}

let pending: Promise<BasisModule> | null = null

/**
 * Starts the transcoder from its wasm bytes. One instance serves every file,
 * and asking twice returns the same one (the module is megabytes of memory).
 */
export function createTranscoder(wasmBinary: ArrayBuffer | Uint8Array): Promise<Transcoder> {
  pending ??= BASIS({ wasmBinary }).then((module) => {
    module.initializeBasis()
    if (module.KTX2File === undefined) {
      throw new Ktx2Error('the Basis transcoder is too old to read KTX2 files')
    }
    return module
  })
  return pending.then((module) => ({
    transcode: (file, family) => transcodeKtx2(module, file, family),
  }))
}

/** Forgets the started transcoder. For tests that want a fresh one. */
export function resetTranscoder(): void {
  pending = null
}

export function transcodeKtx2(
  module: BasisModule,
  file: ArrayBuffer | Uint8Array,
  family: TextureFamily,
): TranscodedTexture {
  const bytes = file instanceof Uint8Array ? file : new Uint8Array(file)
  if (!isKtx2(bytes)) {
    throw new Ktx2Error('not a KTX2 file')
  }
  const ktx = new module.KTX2File(bytes)
  try {
    if (!ktx.isValid()) {
      throw new Ktx2Error('the transcoder could not read this KTX2 file')
    }
    if (ktx.isHDR()) {
      throw new Ktx2Error('HDR textures are not supported')
    }
    const encoding = ktx.isUASTC() ? 'uastc' : ktx.isETC1S() ? 'etc1s' : null
    if (!encoding) {
      throw new Ktx2Error('the file is neither UASTC nor ETC1S')
    }
    if ((ktx.getLayers() || 1) !== 1 || ktx.getFaces() !== 1) {
      throw new Ktx2Error('only plain 2D, one-layer textures are read: the terrain array is built from one file per layer')
    }
    const width = ktx.getWidth()
    const height = ktx.getHeight()
    const levelCount = ktx.getLevels()
    if (!width || !height || !levelCount) {
      throw new Ktx2Error('the texture has no size')
    }
    if (width % 4 !== 0 || height % 4 !== 0) {
      throw new Ktx2Error('texture sizes must be multiples of four (a compressed texture is whole blocks)')
    }
    const hasAlpha = ktx.getHasAlpha()
    const target = targetFor(family, hasAlpha)
    if (!ktx.startTranscoding()) {
      throw new Ktx2Error('the transcoder could not start on this file')
    }
    const levels: TranscodedLevel[] = []
    for (let level = 0; level < levelCount; level += 1) {
      const info = ktx.getImageLevelInfo(level, 0, 0)
      const data = new Uint8Array(ktx.getImageTranscodedSizeInBytes(level, 0, 0, target.basis))
      if (!ktx.transcodeImage(data, level, 0, 0, target.basis, 0, -1, -1)) {
        throw new Ktx2Error(`transcoding mip ${level} failed`)
      }
      const layout = levelLayout(target, info.origWidth, info.origHeight)
      if (data.length !== layout.bytes) {
        throw new Ktx2Error(`mip ${level} came out ${data.length} bytes, expected ${layout.bytes} for ${target.gpu}`)
      }
      levels.push({ data, width: info.origWidth, height: info.origHeight })
    }
    return { target, width, height, hasAlpha, encoding, levels }
  } finally {
    ktx.close()
    ktx.delete()
  }
}
