import {
  addSelectionRing,
  createBuilder,
  finishFollowerMesh,
  FOLLOWER_PART_BAND,
  FOLLOWER_PART_BODY,
  FOLLOWER_PART_CLUB,
  type FollowerMesh,
} from '../engine/mesh/followerMesh'
import { fromHalf } from './half'

/**
 * A follower's vertex-animation texture: every vertex of the model, at every
 * frame of every clip, baked offline (`scripts/bake-vat.ts`) so the GPU can
 * pose a thousand instanced followers with a texture read each and no skinning.
 *
 * Two files, because a texture's texels are bytes and the rest is a few lines
 * of facts: `follower.vat.json` (this file's `VatMeta`) and `follower.vat.bin`
 * (the texels). The texture is `rgba16float`, `vertexCount` wide and two rows
 * a frame — row `2f` holds frame `f`'s positions, row `2f + 1` its normals —
 * with the clips laid end to end down it. Positions are in follower heights:
 * the body stands on y = 0, centred on x and z, one unit tall, +Y up and facing
 * +Z, so the renderer scales by the height it is told (the model's own units
 * never reach it). Vertices are the model's triangles unrolled — the order
 * `followerMeshFromModel` uses — so the file is its own mesh: the rest pose is
 * the first frame of `idle`, and `parts` says which vertices are the band and
 * club.
 *
 * Nothing here is in the simulation: the shader picks a clip from the instance
 * flags and a frame from the render clock.
 */

/** The clips the shader knows by number, in this order. */
export const VAT_CLIPS = ['idle', 'walk', 'chop', 'pray', 'fight', 'death'] as const
export type VatClipName = (typeof VAT_CLIPS)[number]

/** The most clips the shader's table holds. */
export const VAT_MAX_CLIPS = 8

export type VatClip = {
  readonly name: VatClipName
  /** The first frame's index in the texture (a row is `2 * (start + frame)`). */
  readonly start: number
  readonly frames: number
  /** Frames per second at normal speed. */
  readonly fps: number
  /** A loop wraps; a one-shot (the death) holds its last frame. */
  readonly loop: boolean
}

export type VatMeta = {
  readonly format: 'follower-vat'
  readonly version: 1
  /** Animated vertices: the texture's width. */
  readonly vertexCount: number
  /** Frames over every clip: the texture is twice this tall. */
  readonly frames: number
  readonly clips: readonly VatClip[]
  /** Over every position of every frame, in follower heights. */
  readonly bounds: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] }
  /** Run-lengths of the vertices' parts: `[part, count]`, in vertex order. */
  readonly parts: readonly (readonly [number, number])[]
  readonly texture: { readonly width: number; readonly height: number; readonly format: 'rgba16float'; readonly byteLength: number }
}

export type FollowerVat = {
  readonly meta: VatMeta
  /** The texels, half-precision bit patterns: RGBA per texel, row-major. */
  readonly texels: Uint16Array
}

export class VatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'VatError'
  }
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** Reads the two files into a `FollowerVat`, or throws a `VatError` saying what is wrong. */
export function parseVat(json: ArrayBuffer | Uint8Array | string, bin: ArrayBuffer | Uint8Array): FollowerVat {
  let raw: unknown
  try {
    raw = JSON.parse(typeof json === 'string' ? json : new TextDecoder().decode(json))
  } catch {
    throw new VatError('the animation description is not JSON')
  }
  const meta = raw as Partial<VatMeta> | null
  if (!meta || meta.format !== 'follower-vat' || meta.version !== 1) {
    throw new VatError('not a follower animation (format "follower-vat", version 1)')
  }
  const { vertexCount, frames, clips, texture, parts, bounds } = meta
  if (!isNumber(vertexCount) || !isNumber(frames) || !Array.isArray(clips) || !texture || !Array.isArray(parts) || !bounds) {
    throw new VatError('the animation description is missing fields')
  }
  if (vertexCount < 3 || vertexCount % 3 !== 0 || frames < 1) {
    throw new VatError(`${vertexCount} vertices over ${frames} frames is not a whole mesh`)
  }
  if (texture.format !== 'rgba16float' || texture.width !== vertexCount || texture.height !== frames * 2) {
    throw new VatError('the texture does not match the vertex and frame counts')
  }
  const byteLength = vertexCount * frames * 2 * 8
  if (texture.byteLength !== byteLength) {
    throw new VatError(`the texture should be ${byteLength} bytes, not ${texture.byteLength}`)
  }
  const data = bin instanceof Uint8Array ? bin : new Uint8Array(bin)
  if (data.byteLength !== byteLength) {
    throw new VatError(`the texture file is ${data.byteLength} bytes; the description says ${byteLength}`)
  }
  if (clips.length > VAT_MAX_CLIPS) {
    throw new VatError(`${clips.length} clips; the shader holds ${VAT_MAX_CLIPS}`)
  }
  VAT_CLIPS.forEach((name, index) => {
    const clip = clips[index]
    if (!clip || clip.name !== name) {
      throw new VatError(`clip ${index} should be "${name}"`)
    }
    if (!isNumber(clip.start) || !isNumber(clip.frames) || !isNumber(clip.fps) || clip.frames < 1 || clip.fps <= 0 ||
      clip.start < 0 || clip.start + clip.frames > frames) {
      throw new VatError(`clip "${name}" has frames outside the texture`)
    }
  })
  let counted = 0
  for (const part of parts) {
    if (!Array.isArray(part) || !isNumber(part[0]) || !isNumber(part[1]) || part[1] < 0) {
      throw new VatError('a part run is not [part, count]')
    }
    counted += part[1]
  }
  if (counted !== vertexCount) {
    throw new VatError(`the parts cover ${counted} vertices, not ${vertexCount}`)
  }
  // Copied: the bytes may sit unaligned inside a larger buffer.
  const texels = new Uint16Array(byteLength / 2)
  new Uint8Array(texels.buffer).set(data)
  return { meta: meta as VatMeta, texels }
}

/** A texel's four channels as floats. */
function texel(vat: FollowerVat, row: number, vertex: number, out: number[]): void {
  const at = (row * vat.meta.vertexCount + vertex) * 4
  for (let c = 0; c < 4; c += 1) {
    out[c] = fromHalf(vat.texels[at + c]!)
  }
}

/**
 * The rest pose as the follower mesh the renderer draws: frame 0 of `idle`, in
 * world units, plus the selection ring (which is UI, not part of the animation:
 * it follows the shader's `vertex_index >= vertexCount` out of the texture).
 */
export function followerMeshFromVat(vat: FollowerVat, options: { height: number; radius: number }): FollowerMesh {
  const builder = createBuilder()
  const rest = vat.meta.clips[0]!.start * 2
  const p = [0, 0, 0, 0]
  const n = [0, 0, 0, 0]
  let vertex = 0
  for (const [part, count] of vat.meta.parts) {
    const kind = part === FOLLOWER_PART_BAND || part === FOLLOWER_PART_CLUB ? part : FOLLOWER_PART_BODY
    for (let i = 0; i < count; i += 1, vertex += 1) {
      texel(vat, rest, vertex, p)
      texel(vat, rest + 1, vertex, n)
      builder.data.push(p[0]! * options.height, p[1]! * options.height, p[2]! * options.height, n[0]!, n[1]!, n[2]!, kind)
    }
  }
  addSelectionRing(builder, options.radius)
  return finishFollowerMesh(builder)
}

/** The uniform block the follower shader reads, mirroring `struct VatTable`: 8 clips (start, frames, fps, loop) then (vertices, height, 0, 0). */
export const VAT_TABLE_FLOATS = VAT_MAX_CLIPS * 4 + 4

export function vatTable(vat: FollowerVat, height: number): Float32Array {
  const table = new Float32Array(VAT_TABLE_FLOATS)
  vat.meta.clips.forEach((clip, index) => {
    table.set([clip.start, clip.frames, clip.fps, clip.loop ? 1 : 0], index * 4)
  })
  table.set([vat.meta.vertexCount, height, 0, 0], VAT_MAX_CLIPS * 4)
  return table
}
