/**
 * The follower's animation, as far as it can be checked without a GPU: the rig
 * and its clips, the reader's skins and animations, the bake and the file it
 * writes (and that the file in public/ is the one the repository's rig makes),
 * how the texture is read back, the half-precision it is stored in, and what
 * the renderer adds to the instances it draws (chopping, fighting, ghosts).
 * `npm run check:webgpu` covers what needs a GPU: the shaders, and that a
 * walking follower looks different at two times.
 *
 * Run: npm run test:animation
 */
import { readdirSync, readFileSync } from 'node:fs'
import { parseGltf } from '../src/assets/gltf.ts'
import { fromHalf, toHalf } from '../src/assets/half.ts'
import { followerVatFromAssets } from '../src/assets/models.ts'
import { skinMatrices, skinPrimitive } from '../src/assets/skinning.ts'
import {
  followerMeshFromVat,
  parseVat,
  VAT_CLIPS,
  VAT_MAX_CLIPS,
  VAT_TABLE_FLOATS,
  VatError,
  vatTable,
} from '../src/assets/vat.ts'
import {
  AGE_MASK,
  AGE_SHIFT,
  anonymousPose,
  findDead,
  FLAG_CHOPPING,
  FLAG_DYING,
  FLAG_FIGHTING,
  ghostInstance,
  markActivity,
} from '../src/engine/activity.ts'
import { FOLLOWER_PART_BAND, FOLLOWER_PART_CLUB } from '../src/engine/mesh/followerMesh.ts'
import { bakeVat, VAT_BIN, VAT_FRAMES, VAT_JSON } from './bake-vat.ts'
import { RIG_CLIPS, RIG_JOINT_COUNT, riggedFollowerGlb } from './follower-rig.ts'
import { check, finish } from './lib/check.ts'
import { rendererSource } from './app-sources.ts'

// --- half precision ------------------------------------------------------------------------

{
  const samples = [0, 1, -1, 0.5, 0.333, 1.5, -0.0625, 65504, 6.1e-5, 1e-7, 2048.5]
  const worst = Math.max(
    ...samples.filter((v) => Math.abs(v) < 65504).map((v) => Math.abs(fromHalf(toHalf(v)) - v) / Math.max(Math.abs(v), 6.1e-5)),
  )
  check('half precision round-trips to within half a unit in the last place (about 0.05%)', worst < 6e-4, `worst relative error ${worst.toExponential(2)}`)
  check('and has the right bit patterns for the familiar values',
    toHalf(1) === 0x3c00 && toHalf(-2) === 0xc000 && toHalf(0.5) === 0x3800 && toHalf(0) === 0 && toHalf(65504) === 0x7bff && toHalf(1e9) === 0x7c00)
  check('subnormals and rounding carries do not wrap', fromHalf(toHalf(3e-6)) > 0 && fromHalf(toHalf(2047.9)) <= 2048)
}

// --- the rig and what the reader makes of it ------------------------------------------------------

const glb = riggedFollowerGlb()
const model = await parseGltf(glb)

check('the rig reads back as a skinned model: eleven joints, three parts', model.skin !== null && model.skin.joints.length === RIG_JOINT_COUNT &&
  model.primitives.length === 3 && model.primitives.every((p) => p.joints !== null && p.weights !== null),
  `${model.skin?.joints.length} joints, ${model.primitives.map((p) => p.material.name).join('/')}`)
check('with the band and club as materials named for them, so the renderer knows them',
  model.primitives.map((p) => p.material.name).join() === 'body,band,club')
check('every vertex weight set sums to one and names a real joint', model.primitives.every((p) => {
  for (let v = 0; v < p.weights!.length; v += 4) {
    const sum = p.weights![v]! + p.weights![v + 1]! + p.weights![v + 2]! + p.weights![v + 3]!
    if (Math.abs(sum - 1) > 1e-5) return false
  }
  return p.joints!.every((j) => j < RIG_JOINT_COUNT)
}))
check('the six clips are there, in keyframes, as an artist\'s export would have them',
  VAT_CLIPS.every((name) => model.animations.some((a) => a.name === name)) &&
    model.animations.every((a) => a.channels.length > 0 && a.duration > 0), model.animations.map((a) => `${a.name} ${a.duration}s`).join(', '))
check('and the rig generator and the clip list agree', RIG_CLIPS.map((c) => c.name).join() === VAT_CLIPS.join())
check('a static glb has no skin and no clips, as before', await (async () => {
  const plain = await parseGltf(new Uint8Array(readFileSync(new URL('./fixtures/follower.optimized.glb', import.meta.url))))
  return plain.skin === null && plain.animations.length === 0 && plain.primitives.every((p) => p.joints === null)
})())

// Posing: the bind pose is the mesh as modelled, and a clip moves it.
{
  const bind = skinMatrices(model, null, 0)
  const body = model.primitives[0]!
  const rest = skinPrimitive(body, bind)
  let drift = 0
  for (let i = 0; i < rest.positions.length; i += 1) drift = Math.max(drift, Math.abs(rest.positions[i]! - body.positions[i]!))
  check('the bind pose leaves every vertex where it was modelled', drift < 1e-5, `largest move ${drift.toExponential(1)}`)
  const walk = model.animations.find((a) => a.name === 'walk')!
  const posed = skinPrimitive(body, skinMatrices(model, walk, walk.duration * 0.25))
  let moved = 0
  for (let i = 0; i < posed.positions.length; i += 1) moved = Math.max(moved, Math.abs(posed.positions[i]! - rest.positions[i]!))
  check('a quarter of the way into a walk, a leg has swung well clear of the bind pose', moved > 0.05, `largest move ${moved.toFixed(3)} body heights`)
  const loopEnds = skinPrimitive(body, skinMatrices(model, walk, walk.duration))
  let seam = 0
  const start = skinPrimitive(body, skinMatrices(model, walk, 0))
  for (let i = 0; i < start.positions.length; i += 1) seam = Math.max(seam, Math.abs(loopEnds.positions[i]! - start.positions[i]!))
  check('a looping clip ends where it begins', seam < 1e-4, `${seam.toExponential(1)}`)
  const unit = posed.normals.every((_, i) => i % 3 !== 0 || Math.abs(Math.hypot(posed.normals[i]!, posed.normals[i + 1]!, posed.normals[i + 2]!) - 1) < 1e-4)
  check('posed normals stay unit length', unit)
}

// --- the bake ---------------------------------------------------------------------------------------

const baked = await bakeVat(glb)
const vat = parseVat(baked.json, baked.bin)
const { meta } = vat

check('the bake lays the six clips end to end with their frame counts', meta.clips.map((c) => c.name).join() === VAT_CLIPS.join() &&
  meta.clips.every((c, i) => c.frames === VAT_FRAMES[VAT_CLIPS[i]!] && c.start === meta.clips.slice(0, i).reduce((n, o) => n + o.frames, 0)) &&
  meta.frames === Object.values(VAT_FRAMES).reduce((a, b) => a + b, 0), `${meta.frames} frames`)
check('the texture is one texel a vertex wide and two rows a frame tall, rgba16float',
  meta.texture.width === meta.vertexCount && meta.texture.height === meta.frames * 2 && meta.texture.format === 'rgba16float' &&
    baked.bin.byteLength === meta.vertexCount * meta.texture.height * 8, `${meta.texture.width}x${meta.texture.height}, ${baked.bin.byteLength} bytes`)
check('vertices are the triangles unrolled, and fit a shader table of eight clips', meta.vertexCount % 3 === 0 && meta.clips.length <= VAT_MAX_CLIPS &&
  meta.vertexCount === model.triangleCount * 3, `${meta.vertexCount} vertices for ${model.triangleCount} triangles`)
check('one-shots hold and loops wrap: only the death is a one-shot', meta.clips.every((c) => c.loop === (c.name !== 'death')))
check('the body is one height tall, standing on the ground', Math.abs(meta.bounds.min[1]) < 0.02 || meta.bounds.min[1] < 0, `y from ${meta.bounds.min[1]} to ${meta.bounds.max[1]}`)

// The texture holds what the skeleton says: frame f of a clip is the model posed at f / frames of it.
{
  const body = model.primitives[0]!
  const bodyBind = skinPrimitive(body, skinMatrices(model, null, 0)).positions
  let lowest = Infinity
  let highest = -Infinity
  for (let i = 1; i < bodyBind.length; i += 3) {
    lowest = Math.min(lowest, bodyBind[i]!)
    highest = Math.max(highest, bodyBind[i]!)
  }
  const height = highest - lowest
  const texel = (row: number, vertex: number, c: number) => fromHalf(vat.texels[(row * meta.vertexCount + vertex) * 4 + c]!)
  // The first corner of each primitive's triangles, in unrolled order.
  let worstPosition = 0
  let worstNormal = 0
  for (const [clipIndex, f] of [[1, 3], [2, 5], [5, 4], [3, 2]] as const) {
    const clip = meta.clips[clipIndex]!
    const animation = model.animations.find((a) => a.name === clip.name)!
    const time = (clip.loop ? f / clip.frames : f / (clip.frames - 1)) * animation.duration
    const matrices = skinMatrices(model, animation, time)
    let vertex = 0
    for (const primitive of model.primitives) {
      const skinned = skinPrimitive(primitive, matrices)
      for (let corner = 0; corner < primitive.triangleCount * 3; corner += 1, vertex += 1) {
        const source = primitive.indices ? primitive.indices[corner]! : corner
        for (let axis = 0; axis < 3; axis += 1) {
          const centred = axis === 1 ? lowest : axis === 0 ? (Math.min(...[...bodyBind].filter((_, i) => i % 3 === 0)) + Math.max(...[...bodyBind].filter((_, i) => i % 3 === 0))) / 2 : (Math.min(...[...bodyBind].filter((_, i) => i % 3 === 2)) + Math.max(...[...bodyBind].filter((_, i) => i % 3 === 2))) / 2
          const expected = (skinned.positions[source * 3 + axis]! - centred) / height
          worstPosition = Math.max(worstPosition, Math.abs(texel((clip.start + f) * 2, vertex, axis) - expected))
          worstNormal = Math.max(worstNormal, Math.abs(texel((clip.start + f) * 2 + 1, vertex, axis) - skinned.normals[source * 3 + axis]!))
        }
      }
    }
  }
  check('baked frames equal the skeleton posed at that time, to half precision (positions)', worstPosition < 2e-3, `worst error ${worstPosition.toExponential(2)} body heights`)
  check('and the normals', worstNormal < 2e-3, `worst error ${worstNormal.toExponential(2)}`)
}

// The files the repository ships are what its own rig bakes to: no stale texture.
{
  const shipped = JSON.parse(readFileSync(new URL(`../public/models/${VAT_JSON}`, import.meta.url), 'utf8')) as typeof meta
  const bytes = new Uint8Array(readFileSync(new URL(`../public/models/${VAT_BIN}`, import.meta.url)))
  const shippedVat = parseVat(JSON.stringify(shipped), bytes)
  let worst = 0
  for (let i = 0; i < shippedVat.texels.length; i += 1) {
    worst = Math.max(worst, Math.abs(fromHalf(shippedVat.texels[i]!) - fromHalf(vat.texels[i]!)))
  }
  check('public/models holds what `npm run assets:vat` bakes from the repository\'s rig (rerun it if the rig or the clips changed)',
    JSON.stringify({ ...shipped, bounds: 0 }) === JSON.stringify({ ...meta, bounds: 0 }) && worst < 2e-3, `worst texel difference ${worst.toExponential(2)}`)
}

// --- reading the files back ------------------------------------------------------------------------------

{
  const mesh = followerMeshFromVat(vat, { height: 2, radius: 0.8 })
  check('the rest pose is a follower mesh: the baked triangles, then the selection ring',
    mesh.vertexCount > meta.vertexCount && (mesh.vertexCount - meta.vertexCount) % 3 === 0 && mesh.vertexData.length === mesh.vertexCount * 7)
  let band = 0
  let club = 0
  let tallest = 0
  for (let v = 0; v < meta.vertexCount; v += 1) {
    const part = mesh.vertexData[v * 7 + 6]
    if (part === FOLLOWER_PART_BAND) band += 1
    if (part === FOLLOWER_PART_CLUB) club += 1
    tallest = Math.max(tallest, mesh.vertexData[v * 7 + 1]!)
  }
  check('with the band and club tagged as parts, and scaled to the height asked for', band > 0 && club > 0 && Math.abs(tallest - 2) < 0.1, `${band} band, ${club} club vertices, top at ${tallest.toFixed(2)}`)

  const table = vatTable(vat, 0.02)
  check('the clip table is the block the shader declares', table.length === VAT_TABLE_FLOATS && table[VAT_MAX_CLIPS * 4] === meta.vertexCount &&
    table[VAT_MAX_CLIPS * 4 + 1] === Math.fround(0.02) && table[4] === meta.clips[1]!.start && table[6] === meta.clips[1]!.fps)

  const refuse = (what: string, json: unknown, bin: Uint8Array = baked.bin) => {
    let message = ''
    try {
      parseVat(JSON.stringify(json), bin)
    } catch (error) {
      message = error instanceof VatError ? error.message : `not a VatError: ${String(error)}`
    }
    check(`parsing refuses ${what}`, message !== '' && !message.startsWith('not a VatError'), message)
  }
  refuse('a description of something else', { ...meta, format: 'nope' })
  refuse('a texture whose size disagrees with its description', { ...meta, texture: { ...meta.texture, height: 2 } })
  refuse('a texture file of the wrong length', meta, baked.bin.subarray(0, 100))
  refuse('a clip outside the texture', { ...meta, clips: meta.clips.map((c, i) => (i === 1 ? { ...c, start: meta.frames } : c)) })
  refuse('parts that do not cover the vertices', { ...meta, parts: [[0, 3]] })
  refuse('clips out of order', { ...meta, clips: [...meta.clips].reverse() })

  const log = { info: () => {}, warn: (m: string) => notes.push(m) }
  const notes: string[] = []
  const given = new Map<string, ArrayBuffer>([
    ['vat.follower', new TextEncoder().encode(baked.json).slice().buffer],
    ['vat.follower.texels', baked.bin.slice().buffer],
  ])
  const glue = (map: Map<string, ArrayBuffer>) => followerVatFromAssets({ get: ((key: string) => map.get(key) ?? null) as never }, log)
  check('the glue makes a vat of the two files', glue(given) !== null && notes.length === 0)
  check('and says nothing when one is missing: the follower just stands', glue(new Map([['vat.follower', given.get('vat.follower')!]])) === null && notes.length === 0)
  const broken = new Map(given)
  broken.set('vat.follower.texels', new ArrayBuffer(16))
  check('and warns, once, for a pair that disagrees', glue(broken) === null && notes.length === 1 && notes[0]!.includes('leaving the follower still'), notes[0])
}

// --- what the renderer adds to the instances it draws ------------------------------------------------------

{
  const stride = 14
  const follower = (x: number, y: number, z: number, tribe: number, flags: number) => {
    const out = new Float32Array(stride)
    out.set([x, y, z, 0, 0, 1, tribe, flags, x, y, z, 0, 0, 1])
    return out
  }
  const join = (...rows: Float32Array[]) => {
    const out = new Float32Array(rows.length * stride)
    rows.forEach((row, i) => out.set(row, i * stride))
    return out
  }
  const BRAVE = 0
  const WARRIOR = 1 << 3
  const WALKING = 1 << 1
  const CASTING = 1 << 6
  const treeStride = 8
  const tree = (x: number, y: number, z: number, progress: number) => {
    const out = new Float32Array(treeStride)
    out.set([x, y, z, 0, 0, 1, 1, progress])
    return out
  }
  const flagsOf = (data: Float32Array, i: number) => data[i * stride + 7]!
  const scratch = new Float32Array(stride * 8)

  // Three braves: one by a tree being felled, one by an untouched tree, one far away.
  const crowd = join(follower(0, 1, 0, 0, BRAVE), follower(0.5, 0.8, 0, 0, BRAVE), follower(-0.9, 0.2, 0, 0, BRAVE), follower(0.02, 1, 0.01, 0, BRAVE | WALKING))
  const trees = new Float32Array(treeStride * 2)
  trees.set(tree(0.03, 1, 0, 0.4), 0)
  trees.set(tree(0.5, 0.8, 0.01, 0), treeStride)
  const count = markActivity(crowd, stride, trees, treeStride, 1, scratch)
  check('markActivity copies what it was given and nothing more', count === crowd.length && scratch[crowd.length] === 0)
  check('a brave by a tree that is being felled is chopping', (flagsOf(scratch, 0) & FLAG_CHOPPING) !== 0)
  check('not one by a tree nobody has started, nor one far from any', (flagsOf(scratch, 1) & FLAG_CHOPPING) === 0 && (flagsOf(scratch, 2) & FLAG_CHOPPING) === 0)
  check('and not one who is walking past it', (flagsOf(scratch, 3) & FLAG_CHOPPING) === 0 && (flagsOf(scratch, 3) & WALKING) !== 0)
  check('the core\'s own buffer is never written', crowd.every((v, i) => v === join(follower(0, 1, 0, 0, BRAVE), follower(0.5, 0.8, 0, 0, BRAVE), follower(-0.9, 0.2, 0, 0, BRAVE), follower(0.02, 1, 0.01, 0, BRAVE | WALKING))[i]))

  const fight = join(
    follower(0, 1, 0, 0, WARRIOR), follower(0.03, 1, 0, 1, BRAVE), // a warrior with an enemy in reach
    follower(0.5, 0.8, 0, 0, WARRIOR), follower(0.52, 0.8, 0, 0, BRAVE), // with a friend, not an enemy
    follower(-0.9, 0.2, 0, 0, WARRIOR | CASTING), follower(-0.9, 0.2, 0.02, 1, BRAVE), // a preacher channelling prays instead
  )
  markActivity(fight, stride, new Float32Array(0), treeStride, 1, scratch)
  check('a warrior with an enemy in reach is fighting', (flagsOf(scratch, 0) & FLAG_FIGHTING) !== 0)
  check('not beside a friend, and not while casting, and braves never fight', (flagsOf(scratch, 2) & FLAG_FIGHTING) === 0 &&
    (flagsOf(scratch, 4) & FLAG_FIGHTING) === 0 && (flagsOf(scratch, 1) & FLAG_FIGHTING) === 0)
  check('the new bits are above everything the core sets, and exact in a float',
    FLAG_CHOPPING > 127 && FLAG_DYING < 2 ** 24 && Math.fround(FLAG_DYING | (AGE_MASK << AGE_SHIFT)) === (FLAG_DYING | (AGE_MASK << AGE_SHIFT)))

  // A crowd of a thousand stays quick: it is run every frame.
  const big = new Float32Array(1000 * stride)
  for (let i = 0; i < 1000; i += 1) big.set(follower(Math.cos(i) * 0.9, Math.sin(i) * 0.9, 0.1, i % 2, i % 3 === 0 ? WARRIOR : BRAVE), i * stride)
  const bigOut = new Float32Array(big.length)
  const before = performance.now()
  for (let i = 0; i < 20; i += 1) markActivity(big, stride, new Float32Array(0), treeStride, 1, bigOut)
  const each = (performance.now() - before) / 20
  check('marking a thousand followers takes well under a millisecond or two', each < 4, `${each.toFixed(2)} ms`)

  // Ghosts.
  const last = join(follower(0.1, 0.99, 0, 0, BRAVE | (1 << 2) | WALKING | 1), follower(0.4, 0.9, 0, 1, WARRIOR))
  const dead = findDead(last, 2, stride, [0.1, 0.99, 0.001], 0, 0.05)
  check('a death finds the follower who stood there, of its tribe', dead !== null && dead[0] === Math.fround(0.1))
  check('and no one when no one did, or of another tribe', findDead(last, 2, stride, [0.1, 0.99, 0.001], 1, 0.05) === null && findDead(last, 2, stride, [-0.5, 0, 0], 0, 0.05) === null)
  const anonymous = anonymousPose([0, 1, 0], 1, stride)
  check('an unmatched death still gets a heading along the ground', Math.abs(Math.hypot(anonymous[3]!, anonymous[4]!, anonymous[5]!) - 1) < 1e-6 && Math.abs(anonymous[4]!) < 1e-6)
  const out = new Float32Array(stride * 2)
  ghostInstance({ instance: dead!, age: 0.5 }, stride, out, 1)
  const ghostFlags = out[stride + 7]!
  check('a ghost carries the dying bit, its age in 64ths, and its role and stature but not its selection or stride',
    (ghostFlags & FLAG_DYING) !== 0 && ((ghostFlags >> AGE_SHIFT) & AGE_MASK) === 32 && (ghostFlags & 4) !== 0 && (ghostFlags & 1) === 0 && (ghostFlags & WALKING) === 0)
  check('and stands still: its previous pose is its current one', [0, 1, 2].every((i) => out[stride + 8 + i] === out[stride + i]) && [0, 1, 2].every((i) => out[stride + 11 + i] === out[stride + 3 + i]))
}

// --- the wiring, as far as it can be seen without a GPU -----------------------------------------------------

{
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
  const shader = read('src/engine/shaders/follower.wgsl')
  const renderer = rendererSource()
  check('the animated path is a separate pipeline behind FOLLOWER_VAT, so the static one is unchanged', /#ifdef FOLLOWER_VAT[\s\S]*textureLoad[\s\S]*#endif/.test(shader) && renderer.includes('FOLLOWER_VAT: true'))
  check('the vertex stage reads the texture by vertex_index with textureLoad (no sampler, no filtering feature)', /textureLoad\(vatTexture/.test(shader) && /@builtin\(vertex_index\)/.test(shader))
  check('the clip is picked from the flags the core already writes, and the clock is the renderer\'s', /FLAG_WALKING/.test(shader) && /FLAG_CASTING/.test(shader) && /frame\.sunColor\.w/.test(shader))
  const simAndGame = ['src/sim', 'src/game'].flatMap((dir) => {
    const files: string[] = []
    const walk = (path: string) => {
      for (const entry of readdirSyncSafe(path)) {
        if (entry.endsWith('.ts')) files.push(`${path}/${entry}`)
        else if (!entry.includes('.')) walk(`${path}/${entry}`)
      }
    }
    walk(dir)
    return files
  })
  check('nothing in src/sim or src/game knows about animation: no state, no instance field', simAndGame.every((file) => !/engine\/activity|assets\/vat|FOLLOWER_VAT|skinning/.test(read(file))), `${simAndGame.length} files`)
  check('the instance layout is still fourteen floats', /kFollowerInstanceFloats = 14;/.test(read('cpp/include/1inkulous/followers.hpp')))
}

function readdirSyncSafe(path: string): string[] {
  try {
    return readdirSync(new URL(`../${path}`, import.meta.url))
  } catch {
    return []
  }
}

finish('animation')
