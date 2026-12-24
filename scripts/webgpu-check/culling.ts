/**
 * `?culling`: what the GPU leaves out of a frame, checked where it can be seen.
 *
 * Two worlds are drawn from several places, each with culling and without: the
 * default planet, which has to look the same, and one of the largest, with every
 * follower there is spread over it. For each picture the counts the GPU left in
 * its indirect draws are read back and held to the same tests made here
 * (src/engine/culling.ts), and the triangles it wrote for the ground are
 * searched for cracks between patches of different detail.
 */
import { followerVatFromAssets } from '../../src/assets/models'
import { createGameAssets } from '../../src/assets/manager'
import { CULL, cameraSees, FAR_PIXELS, outsideView, patchLevel, pixelsAcross, sunSees } from '../../src/engine/culling'
import type { Vec3 } from '../../src/engine/math'
import { VERTEX_FLOATS } from '../../src/engine/mesh/cubeSphere'
import { createPatches, PATCH, PATCH_WET, PATCH_WORDS, updatePatchBounds } from '../../src/engine/mesh/patches'
import { WATER_LIFT } from '../../src/engine/passes/frame'
import { createRenderer, type CullingReport } from '../../src/engine/renderer'
import { withheldFeatures } from '../../src/engine/webgpu'
import { interpolatePose } from '../../src/game/followers'
import { createGame, type Game } from '../../src/game/game'
import { createSimulation } from '../../src/sim/simulation'
import { CANVAS_ASPECT } from '../../src/viewport'
import { fetchWorld } from '../../src/world/campaign'
import { MAX_FOLLOWERS } from '../../src/wasm/core-limits'
import { base64, idle, type Frame } from './shared'

const failures: string[] = []
const notes: string[] = []
const frames: Frame[] = []
const check = (name: string, condition: boolean, detail = '') => {
  const line = detail ? `${name} — ${detail}` : name
  if (condition) notes.push(`ok ${line}`)
  else failures.push(line)
}

/** What the GPU should have counted for one kind, from the rows it was given. */
function expectedInstances(view: Float32Array, data: Float32Array, stride: number, kind: CullingReport['instances'][number]) {
  const moves = kind.label === 'followers' || kind.label === 'boats'
  const seen = { near: 0, far: 0, shadow: 0 }
  for (let row = 0; row < data.length / stride; row += 1) {
    const at = row * stride
    const drawn = moves ? interpolatePose(data, stride, row, view[CULL.eye + 3]!) : data.subarray(at, at + 3)
    const p: Vec3 = [drawn[0]!, drawn[1]!, drawn[2]!]
    const size = kind.label === 'trees' ? data[at + 6]! : 1
    if (cameraSees(view, ...p, kind.reach * size)) {
      seen[kind.hasFar && pixelsAcross(view, ...p, kind.height * size) < FAR_PIXELS ? 'far' : 'near'] += 1
    }
    if (sunSees(view, ...p, kind.reach * size)) seen.shadow += 1
  }
  return seen
}

/** The same for the terrain, and how many patches were drawn at each level. */
function expectedTerrain(view: Float32Array, game: Game) {
  const { mesh, radius, maxHeight } = game.planet
  const patches = createPatches(mesh)
  updatePatchBounds(patches, mesh, radius + maxHeight * WATER_LIFT, { min: 0, max: mesh.vertexCount - 1 })
  const triangles = { ground: 0, sea: 0, shadow: 0 }
  const levels = [0, 0, 0, 0]
  for (let patch = 0; patch < patches.count; patch += 1) {
    const at = patch * PATCH_WORDS
    const [x, y, z, reach] = patches.floats.subarray(at, at + 4) as unknown as [number, number, number, number]
    const [width, height] = [patches.words[at + PATCH.width]!, patches.words[at + PATCH.height]!]
    if (cameraSees(view, x, y, z, reach)) {
      const level = patchLevel(view, x, y, z, reach)
      levels[level]! += 1
      triangles.ground += 2 * (width >> level) * (height >> level)
      if (patches.words[at + PATCH.flags]! & PATCH_WET) triangles.sea += 2 * (width >> level) * (height >> level)
    }
    if (sunSees(view, x, y, z, reach)) triangles.shadow += 2 * width * height
  }
  return { ...triangles, levels }
}

/**
 * Edges of the drawn ground, facing the camera and on screen, with a triangle
 * on one side only: there would be a hole there, or a crack where one side's
 * edge has a corner the other's has not.
 */
function openEdges(indices: Uint32Array, view: Float32Array, game: Game): number {
  const { weldIds, directions, vertexData } = game.planet.mesh
  const eye = [view[CULL.eye]!, view[CULL.eye + 1]!, view[CULL.eye + 2]!]
  const distance = Math.hypot(...eye)
  const faces = (vertex: number) =>
    [0, 1, 2].reduce((sum, axis) => sum + (directions[vertex * 3 + axis]! * eye[axis]!) / distance, 0) >
    game.planet.radius / distance + 0.1
  const onScreen = (vertex: number) => {
    const at = vertex * VERTEX_FLOATS
    return !outsideView(view, vertexData[at]!, vertexData[at + 1]!, vertexData[at + 2]!, 0)
  }
  const edges = new Map<string, boolean>()
  for (let i = 0; i < indices.length; i += 3) {
    for (let k = 0; k < 3; k += 1) {
      const [a, b] = [indices[i + k]!, indices[i + ((k + 1) % 3)]!]
      if (weldIds[a] !== weldIds[b]) {
        edges.set(`${weldIds[a]},${weldIds[b]}`, faces(a) && faces(b) && (onScreen(a) || onScreen(b)))
      }
    }
  }
  return [...edges].filter(([edge, seen]) => seen && !edges.has(edge.split(',').reverse().join())).length
}

async function checkWorld(resolution: number, crowded: boolean) {
  const params = new URLSearchParams(location.search)
  const core = await createSimulation()
  const scenario = structuredClone(await fetchWorld('ember-shoal', fetch, `${location.origin}/`))
  const game = createGame(core, { scenario: { ...scenario, planet: { ...scenario.planet, resolution } }, seed: 1 })
  game.fog.view = () => null
  for (let i = 0; crowded && core.followerCount < MAX_FOLLOWERS && i < MAX_FOLLOWERS * 4; i += 1) {
    const y = 1 - (2 * ((i % MAX_FOLLOWERS) + 0.5)) / MAX_FOLLOWERS
    const ring = Math.sqrt(1 - y * y)
    core.spawnFollower([ring * Math.cos(i * 2.399963), y, ring * Math.sin(i * 2.399963)], i % 4)
  }
  const assets = createGameAssets({ baseUrl: `${location.origin}/`, index: null })
  await Promise.all([assets.load('vat.follower'), assets.load('vat.follower.texels')])
  const followerVat = followerVatFromAssets(assets)

  // The clock stands still from picture to picture, so that the sea does.
  const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas')!
  const renderer = await createRenderer(canvas, game, {
    offscreen: true,
    withholdFeatures: withheldFeatures(params.get('features')),
    clock: () => 1_000_000,
    ...(followerVat ? { followerVat } : {}),
  })
  const label = `${resolution}${crowded ? ', crowded' : ''}`
  const errors = (await renderer.diagnostics()).flatMap((d) => d.messages.filter((m) => m.type === 'error').map((m) => `${d.label}:${m.line} ${m.message}`))
  check(`${label}: every shader compiles`, errors.length === 0, errors.join('\n'))

  const home = game.match.playerHome ?? [0, 1, 0]
  const views: { name: string; at: Vec3; wheel: number }[] = [
    { name: 'opening', at: home, wheel: 0 },
    { name: 'near', at: [home[1], home[2], home[0]], wheel: -300 },
    { name: 'far', at: [-home[0], home[2], home[1]], wheel: 900 },
  ]
  let levelsSeen = 0
  for (const { name, at, wheel } of views) {
    game.camera.reset()
    game.camera.focusOn(at, true)
    for (let i = 0; i < 60; i += 1) {
      core.tick(16)
      game.update(16, i === 0 ? { ...idle(), pointer: { ...idle().pointer, wheel } } : idle(), CANVAS_ASPECT)
    }
    renderer.render(game)
    const report = await renderer.readCulling()
    const culled = await renderer.capture()
    renderer.setCulling(false)
    renderer.render(game)
    const everything = await renderer.readCulling()
    const whole = await renderer.capture()
    renderer.setCulling(true)
    frames.push({ name: `${resolution}-${name}`, width: culled.width, height: culled.height, rgba: base64(culled.pixels) })

    // Counts: a sphere right on a boundary may round either way on the GPU.
    const rows = [game.followers.drawn(), game.trees.instances(), game.huts.drawn(), game.boats.drawn()]
    const strides = [game.followers, game.trees, game.huts, game.boats].map((kind) => kind.instanceFloats)
    report.instances.forEach((kind, index) => {
      const expected = expectedInstances(report.view, rows[index]!, strides[index]!, kind)
      if (kind.rows > 0) {
        check(`${label}, ${name}: the GPU drew the ${kind.label} it should`,
          (['near', 'far', 'shadow'] as const).every((list) => Math.abs(kind[list] - expected[list]) <= 1),
          `${kind.near + kind.far} of ${kind.rows} drawn (${kind.far} far), ${kind.rows - kind.near - kind.far} culled, ` +
            `${kind.shadow} in the shadow map; ${kind.triangles} of ${kind.allTriangles} triangles`)
      }
    })
    const { terrain } = report
    const expected = expectedTerrain(report.view, game)
    levelsSeen = Math.max(levelsSeen, expected.levels.filter((count) => count > 0).length)
    check(`${label}, ${name}: and the terrain`,
      (['ground', 'sea', 'shadow'] as const).every((list) => Math.abs(terrain[list] - expected[list]) <= terrain.all * 0.005),
      `${terrain.ground} of ${terrain.all} triangles (patches by level ${expected.levels.join('/')}), sea ${terrain.sea}, shadow ${terrain.shadow}`)
    const open = openEdges(terrain.groundIndices, report.view, game)
    check(`${label}, ${name}: with no holes or cracks in it`, open === 0, `${open} open edges`)
    check(`${label}, ${name}: with culling off everything is drawn, in full`,
      everything.terrain.ground === terrain.all && everything.instances.every((kind) => kind.near === kind.rows && kind.shadow === kind.rows))

    let differ = 0
    let worst = 0
    for (let i = 0; i < culled.pixels.length; i += 4) {
      const by = Math.max(...[0, 1, 2].map((c) => Math.abs(culled.pixels[i + c]! - whole.pixels[i + c]!)))
      if (by > 16) differ += 1
      worst = Math.max(worst, by)
    }
    // Only from far off is anything drawn in less detail; otherwise the pictures are the same.
    const allowed = name !== 'far' ? 0 : resolution === 24 ? 60 : 1500
    check(`${label}, ${name}: the picture is the one that drawing everything gives`, differ <= allowed,
      `${differ} pixels differ, by ${worst} levels at most`)
  }
  check(`${label}: ${resolution === 24 ? 'the terrain is always drawn whole' : 'patches of different detail were side by side'}`,
    resolution === 24 ? levelsSeen === 1 : levelsSeen > 1)
  return renderer
}

async function run() {
  await checkWorld(24, false)
  const renderer = await checkWorld(96, true)
  const gpu = renderer.takeGpuTimings()
  if (renderer.features.timestampQuery) {
    check('the culling passes are timed', ['cull', 'terrain'].every((name) => gpu?.passes.some((pass) => pass.name === name)))
  }
  return { ok: failures.length === 0, failures, notes, frames, gpu, status: renderer.statusMessage, features: { ...renderer.features } }
}

const target = window as unknown as { __check?: unknown }
run().then((result) => {
  target.__check = result
}).catch((error: unknown) => {
  target.__check = { ok: false, failures: [`the check threw: ${error instanceof Error ? error.stack ?? error.message : String(error)}`] }
})
