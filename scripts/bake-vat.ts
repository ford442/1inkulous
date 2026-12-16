/**
 * Bakes a skinned glTF into a vertex-animation texture: `npm run assets:vat`.
 *
 *   npm run assets:vat                       the repo's own rig -> public/models/
 *   npm run assets:vat -- in.glb [out-dir]   any skinned glb with the six clips
 *
 * Each clip (idle, walk, chop, pray, fight, death) is sampled at evenly spaced
 * times, the skeleton posed and every vertex blended (src/assets/skinning.ts),
 * and the result written into an `rgba16float` texture: a row of positions and
 * a row of normals per frame, one texel a vertex, clips end to end. Alongside
 * goes a small JSON of frame counts, rates and bounds (`VatMeta` in
 * src/assets/vat.ts, which also says how to read the two files back).
 *
 * The vertex order is the model's triangles unrolled, primitive by primitive —
 * what `followerMeshFromModel` emits — and positions are scaled to a body one
 * unit tall standing on y = 0, centred on x and z, by the same rule that
 * function applies, so the baked follower stands where a loaded one would.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { followerPartOfMaterial } from '../src/assets/followerModel.ts'
import { parseGltf, type GltfAnimation } from '../src/assets/gltf.ts'
import { toHalf } from '../src/assets/half.ts'
import { skinMatrices, skinPrimitive } from '../src/assets/skinning.ts'
import { VAT_CLIPS, type VatClip, type VatMeta } from '../src/assets/vat.ts'
import { FOLLOWER_PART_BODY } from '../src/engine/mesh/followerMesh.ts'
import { riggedFollowerGlb } from './follower-rig.ts'

/** Frames baked per clip. Enough that blending two neighbours in the shader reads as smooth. */
export const VAT_FRAMES: Readonly<Record<(typeof VAT_CLIPS)[number], number>> = {
  idle: 6,
  walk: 8,
  chop: 8,
  pray: 6,
  fight: 8,
  death: 6,
}
/** Clips that play once and hold their last frame. */
const ONE_SHOT: ReadonlySet<string> = new Set(['death'])

export const VAT_JSON = 'follower.vat.json'
export const VAT_BIN = 'follower.vat.bin'

export type BakedVat = { meta: VatMeta; json: string; bin: Uint8Array }

export async function bakeVat(glb: Uint8Array): Promise<BakedVat> {
  const model = await parseGltf(glb)
  if (!model.skin) {
    throw new Error('the model has no skin: there is nothing to animate')
  }

  // The vertices as the loader unrolls them, remembering where each came from.
  type Source = { primitive: number; vertex: number; part: number }
  const sources: Source[] = []
  model.primitives.forEach((primitive, index) => {
    if (!primitive.joints || !primitive.weights) {
      throw new Error(`primitive "${primitive.name}" is not skinned`)
    }
    const part = followerPartOfMaterial(primitive.material.name)
    for (let corner = 0; corner < primitive.triangleCount * 3; corner += 1) {
      sources.push({ primitive: index, vertex: primitive.indices ? primitive.indices[corner]! : corner, part })
    }
  })
  const vertexCount = sources.length

  // Scale and origin, from the body in its bind pose.
  const bind = skinMatrices(model, null, 0)
  const bindPose = model.primitives.map((primitive) => skinPrimitive(primitive, bind))
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  model.primitives.forEach((primitive, index) => {
    if (followerPartOfMaterial(primitive.material.name) !== FOLLOWER_PART_BODY) {
      return
    }
    const { positions } = bindPose[index]!
    for (let i = 0; i < positions.length; i += 3) {
      for (let axis = 0; axis < 3; axis += 1) {
        min[axis] = Math.min(min[axis]!, positions[i + axis]!)
        max[axis] = Math.max(max[axis]!, positions[i + axis]!)
      }
    }
  })
  const bodyHeight = max[1]! - min[1]!
  if (!(bodyHeight > 1e-9)) {
    throw new Error('the model has no body to stand on the ground')
  }
  const scale = 1 / bodyHeight
  const origin = [(min[0]! + max[0]!) / 2, min[1]!, (min[2]! + max[2]!) / 2]

  // The clips, in the order the shader numbers them.
  const byName = new Map<string, GltfAnimation>(model.animations.map((animation) => [animation.name, animation]))
  const clips: VatClip[] = []
  let frames = 0
  for (const name of VAT_CLIPS) {
    const animation = byName.get(name)
    if (!animation) {
      throw new Error(`the model has no "${name}" clip (it has ${[...byName.keys()].join(', ') || 'none'})`)
    }
    const count = VAT_FRAMES[name]
    const loop = !ONE_SHOT.has(name)
    clips.push({ name, start: frames, frames: count, fps: +((loop ? count : count - 1) / animation.duration).toFixed(4), loop })
    frames += count
  }

  const texels = new Uint16Array(vertexCount * frames * 2 * 4)
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  clips.forEach((clip) => {
    const animation = byName.get(clip.name)!
    for (let f = 0; f < clip.frames; f += 1) {
      const time = (clip.loop ? f / clip.frames : f / (clip.frames - 1)) * animation.duration
      const posed = skinMatrices(model, animation, time)
      const skinned = model.primitives.map((primitive) => skinPrimitive(primitive, posed))
      const row = (clip.start + f) * 2
      sources.forEach((source, v) => {
        const { positions, normals } = skinned[source.primitive]!
        for (let axis = 0; axis < 3; axis += 1) {
          const value = (positions[source.vertex * 3 + axis]! - origin[axis]!) * scale
          lo[axis] = Math.min(lo[axis]!, value)
          hi[axis] = Math.max(hi[axis]!, value)
          texels[(row * vertexCount + v) * 4 + axis] = toHalf(value)
          texels[((row + 1) * vertexCount + v) * 4 + axis] = toHalf(normals[source.vertex * 3 + axis]!)
        }
      })
    }
  })

  const parts: [number, number][] = []
  for (const { part } of sources) {
    const last = parts[parts.length - 1]
    if (last && last[0] === part) {
      last[1] += 1
    } else {
      parts.push([part, 1])
    }
  }

  const bin = new Uint8Array(texels.buffer)
  const round = (v: number) => +v.toFixed(4)
  const meta: VatMeta = {
    format: 'follower-vat',
    version: 1,
    vertexCount,
    frames,
    clips,
    bounds: { min: [round(lo[0]!), round(lo[1]!), round(lo[2]!)], max: [round(hi[0]!), round(hi[1]!), round(hi[2]!)] },
    parts,
    texture: { width: vertexCount, height: frames * 2, format: 'rgba16float', byteLength: bin.byteLength },
  }
  return { meta, json: JSON.stringify(meta, null, 1) + '\n', bin }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const input = args[0] ? resolve(args[0]) : null
  const outDir = resolve(args[1] ?? join(import.meta.dirname, '..', 'public', 'models'))
  const glb = input ? new Uint8Array(readFileSync(input)) : riggedFollowerGlb()
  const baked = await bakeVat(glb)
  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(outDir, VAT_JSON), baked.json)
  writeFileSync(join(outDir, VAT_BIN), baked.bin)
  const { meta } = baked
  console.log(
    `baked ${meta.vertexCount} vertices x ${meta.frames} frames (${meta.clips.map((c) => `${c.name} ${c.frames}@${c.fps}`).join(', ')})\n` +
      `wrote ${join(outDir, VAT_JSON)} and ${join(outDir, VAT_BIN)} (${baked.bin.byteLength} bytes of texture)`,
  )
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) {
  await main()
}
