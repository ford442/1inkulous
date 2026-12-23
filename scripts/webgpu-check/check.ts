/**
 * The browser half of `npm run check:webgpu` (scripts/check-webgpu.mjs runs
 * it in headless Chromium). Builds the real game on the real core, draws it
 * with the real renderer — offscreen, so it works where a headless browser
 * cannot present to a canvas — and reports to `window.__check`:
 *
 * - every shader module's compilation messages (an error fails the check);
 * - which optional features the device got, and GPU pass timings when it can
 *   measure them;
 * - after a sculpt, whether the normals the GPU rebuilt match the CPU's;
 * - that a spell landing puts particles on screen, and the day–night sun;
 * - the frames themselves, as RGBA, for the runner to save as PNGs.
 *
 * `?features=` withholds optional features, as in the game.
 *
 * `?follower=vat` draws them animated, from the vertex-animation texture the
 * repository ships (public/models/follower.vat.*), loaded through the real
 * manifest and manager; the page then checks that a walking follower looks
 * different at two times and that a death draws a ghost falling over.
 *
 * `?follower=fixture` draws the followers from the optimiser-made glTF in
 * scripts/fixtures, `?follower=box` from a deliberately different shape, both
 * loaded through the real manifest, asset manager and mesh glue (a stand-in
 * `fetch` serves the bytes). The runner compares their close-ups with the
 * procedural pawn's. Without `?follower` and `?features` the page also renders
 * every synthesised sound offline and drives the real audio engine and HUD
 * against the browser's own `AudioContext` and `localStorage`.
 */
import { createGameAssets } from '../../src/assets/manager'
import { followerMeshFromAssets, followerVatFromAssets } from '../../src/assets/models'
import { createAudioEngine } from '../../src/audio/engine'
import { AUDIO_SETTINGS_KEY } from '../../src/audio/settings'
import { createNoise, SOUND_IDS, SOUNDS } from '../../src/audio/sounds'
import type { ShaderDiagnostic } from '../../src/engine/materials'
import { chooseFamily } from '../../src/assets/ktx2'
import { createRenderer } from '../../src/engine/renderer'
import { withheldFeatures } from '../../src/engine/webgpu'
import { refreshGeometry, VERTEX_FLOATS } from '../../src/engine/mesh/cubeSphere'
import { FOLLOWER_HEIGHT_FRACTION, FOLLOWER_RADIUS_FRACTION } from '../../src/game/followers'
import { createGame } from '../../src/game/game'
import { fetchWorld } from '../../src/world/campaign'
import type { InputSnapshot } from '../../src/input/input'
import { createSimulation } from '../../src/sim/simulation'
import { Spell } from '../../src/sim/spell'
import { createHud } from '../../src/ui/hud'
import { CANVAS_ASPECT } from '../../src/viewport'
import { writeGlb } from '../glb-writer'

type Frame = { name: string; width: number; height: number; rgba: string }
type Result = {
  ok: boolean
  failures: string[]
  notes: string[]
  features: Record<string, boolean>
  status: string
  diagnostics: ShaderDiagnostic[]
  gpu: unknown
  normals: { compared: number; worstDegrees: number } | null
  /** Triangles in the follower mesh the renderer was given, when it was given one. */
  followerTriangles: number | null
  frames: Frame[]
}

const failures: string[] = []
const notes: string[] = []
const check = (name: string, condition: boolean, detail = '') => {
  if (!condition) failures.push(detail ? `${name} — ${detail}` : name)
  else notes.push(detail ? `ok ${name} — ${detail}` : `ok ${name}`)
}

const idle = (pressed: string[] = []): InputSnapshot => ({
  keys: new Set(),
  pressed: new Set(pressed),
  pointer: {
    position: null,
    ndc: null,
    delta: { x: 0, y: 0 },
    buttons: { left: false, middle: false, right: false },
    wheel: 0,
    dragging: false,
    dragRect: null,
    drags: [],
    clicks: [],
  },
})

const base64 = (bytes: Uint8Array) => {
  let out = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(out)
}

/** A box 0.5 wide and 1 tall: nothing like the pawn, so a swap shows. */
function boxGlb(): Uint8Array {
  const [w, h, d] = [0.25, 1, 0.25]
  const p = (x: number, y: number, z: number): [number, number, number] => [x * w, y * h, z * d]
  // 12 triangles, counter-clockwise from outside.
  const quads: [number, number, number][][] = [
    [p(-1, 0, 1), p(1, 0, 1), p(1, 1, 1), p(-1, 1, 1)],
    [p(1, 0, -1), p(-1, 0, -1), p(-1, 1, -1), p(1, 1, -1)],
    [p(1, 0, 1), p(1, 0, -1), p(1, 1, -1), p(1, 1, 1)],
    [p(-1, 0, -1), p(-1, 0, 1), p(-1, 1, 1), p(-1, 1, -1)],
    [p(-1, 1, 1), p(1, 1, 1), p(1, 1, -1), p(-1, 1, -1)],
    [p(-1, 0, -1), p(1, 0, -1), p(1, 0, 1), p(-1, 0, 1)],
  ]
  const positions: number[] = []
  for (const [a, b, c, e] of quads) {
    positions.push(...a!, ...b!, ...c!, ...a!, ...c!, ...e!)
  }
  return writeGlb([{ material: 'body', positions: new Float32Array(positions) }])
}

/**
 * The game's own asset manager, with a `fetch` that serves the one model the
 * variant asks for and nothing else: the real manifest, URL handling,
 * streaming, parsing and mesh glue, without a file in `public/`.
 */
function assetsServing(bytes: () => Promise<Uint8Array>) {
  const serve = (async (input: RequestInfo | URL) => {
    if (String(input).endsWith('models/follower.glb')) {
      const body = await bytes()
      return new Response(body.slice().buffer, {
        headers: { 'content-type': 'model/gltf-binary', 'content-length': String(body.length) },
      })
    }
    return new Response('not here', { status: 404 })
  }) as typeof fetch
  return createGameAssets({ fetch: serve, baseUrl: location.href })
}

/** Each synthesised sound rendered offline: audible, finite, and over by its own end. */
async function checkSynthesis() {
  const rate = 44100
  for (const id of SOUND_IDS) {
    const ctx = new OfflineAudioContext(1, rate * 3, rate)
    const noise = createNoise(ctx)
    const seconds = SOUNDS[id].synth({ ctx, out: ctx.destination, when: 0.01, noise, pitch: 1 })
    const data = (await ctx.startRendering()).getChannelData(0)
    let peak = 0
    let finite = true
    let lastAudible = 0
    for (let i = 0; i < data.length; i += 1) {
      const v = data[i]!
      finite &&= Number.isFinite(v)
      peak = Math.max(peak, Math.abs(v))
      if (Math.abs(v) > 1e-3) lastAudible = i
    }
    const endsAt = lastAudible / rate
    check(`${id}: renders audible sound`, finite && peak > 0.05 && peak < 3, `peak ${peak.toFixed(2)}`)
    check(`${id}: is over when its recipe says (${seconds.toFixed(2)}s)`, endsAt > 0.02 && endsAt <= 0.01 + seconds + 0.15,
      `last audible at ${endsAt.toFixed(2)}s`)
  }
}

/** The real engine and HUD against the browser's AudioContext and localStorage. */
async function checkAudioEngine() {
  localStorage.removeItem(AUDIO_SETTINGS_KEY)
  const hud = createHud()
  hud.setLoading({ label: 'Loading assets', fraction: 0.4 })
  const label = document.querySelector('#hud-loading-label')?.textContent ?? ''
  check('the loading screen shows its label and percentage', label === 'Loading assets — 40%', label)
  check('and a progress bar the screen reader can read',
    document.querySelector('.loading-bar')?.getAttribute('aria-valuenow') === '40')
  hud.setLoading(null)
  check('and goes away when told', document.querySelector('#hud-loading') === null)

  const make = () =>
    createAudioEngine({ planetRadius: 1, createContext: () => new AudioContext() })
  const engine = make()
  hud.bindAudio({
    setMuted: (muted) => engine.setMuted(muted),
    setMasterVolume: (volume) => engine.setVolume('master', volume),
  })
  check('before a gesture the engine is locked', engine.state === 'locked')
  engine.unlock()
  engine.setListener({ position: [0, 0, 3], forward: [0, 0, -1], up: [0, 1, 0] })
  for (let i = 0; i < 40 && engine.state !== 'running'; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  check('the browser lets it run', engine.state === 'running', engine.state)
  check('a sound at a place plays through the browser\'s panner', engine.play('chop', [0, 0, 1]) && engine.voiceCount === 1)
  check('as does one behind the planet', engine.play('spellImpact', [0, 0, -1]) && engine.voiceCount === 2)
  check('and a UI sound', engine.play('click'))

  const mute = document.querySelector<HTMLButtonElement>('#hud-audio-mute')!
  hud.setAudio({ muted: engine.settings.muted, master: engine.settings.master, state: engine.state })
  check('the mute button reads sound on', mute.textContent === 'sound on', mute.textContent ?? '')
  mute.click()
  hud.setAudio({ muted: engine.settings.muted, master: engine.settings.master, state: engine.state })
  check('clicking it mutes the engine', engine.settings.muted && mute.textContent === 'sound off' && mute.getAttribute('aria-pressed') === 'true')
  check('and nothing plays while it is muted', !engine.play('death', [0, 0, 1]))
  const volume = document.querySelector<HTMLInputElement>('#hud-audio-volume')!
  volume.value = '30'
  volume.dispatchEvent(new Event('input'))
  check('the slider sets the master volume', Math.abs(engine.settings.master - 0.3) < 1e-9)

  const stored = JSON.parse(localStorage.getItem(AUDIO_SETTINGS_KEY) ?? 'null') as { muted?: boolean; master?: number } | null
  check('both are in localStorage', stored?.muted === true && stored.master === 0.3, JSON.stringify(stored))
  const reloaded = make()
  check('and a fresh engine, as after a reload, comes back muted at that volume', reloaded.settings.muted && Math.abs(reloaded.settings.master - 0.3) < 1e-9)
  reloaded.unlock()
  check('and plays nothing until unmuted', !reloaded.play('chop', [0, 0, 1]))
  reloaded.setMuted(false)
  for (let i = 0; i < 40 && reloaded.state !== 'running'; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  check('unmuting makes it sound again', reloaded.play('chop', [0, 0, 1]))
  localStorage.removeItem(AUDIO_SETTINGS_KEY)
}

async function run(): Promise<Result> {
  const params = new URLSearchParams(location.search)
  const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas')!
  const core = await createSimulation()
  // From the dev server's root, where public/worlds is served, not this page's directory.
  const game = createGame(core, { scenario: await fetchWorld('ember-shoal', fetch, `${location.origin}/`), seed: 1 })
  // The fog of war is lifted, so that the frames below see the whole face of the
  // planet, and put back for its own check at the end.
  const sight = game.fog.view
  game.fog.view = () => null

  // A loaded follower, if the variant asks for one: through the game's own
  // manifest, manager and glue, as main.ts does it.
  const mode = params.get('follower')
  let followerMesh: ReturnType<typeof followerMeshFromAssets> = null
  if (mode === 'fixture' || mode === 'box') {
    const assets = assetsServing(async () =>
      mode === 'box'
        ? boxGlb()
        : new Uint8Array(await (await fetch('/scripts/fixtures/follower.optimized.glb')).arrayBuffer()),
    )
    await assets.load('model.follower')
    followerMesh = followerMeshFromAssets(assets, {
      height: game.planet.radius * FOLLOWER_HEIGHT_FRACTION,
      radius: game.planet.radius * FOLLOWER_RADIUS_FRACTION,
    })
    check('the model loaded through the manager becomes a follower mesh', followerMesh !== null,
      followerMesh ? `${followerMesh.triangleCount} triangles` : 'the glue refused it')
  }

  // The baked animation, as main.ts loads it: the real files, the real glue.
  let followerVat: ReturnType<typeof followerVatFromAssets> = null
  if (mode === 'vat') {
    const assets = createGameAssets({ baseUrl: `${location.origin}/`, index: null })
    await Promise.all([assets.load('vat.follower'), assets.load('vat.follower.texels')])
    followerVat = followerVatFromAssets(assets)
    check('the shipped animation loads through the manager', followerVat !== null)
  }

  // The renderer's clock is the real one until the vat checks take it over, so
  // the same pose can be drawn at chosen times.
  let virtualMs: number | null = null
  const renderer = await createRenderer(canvas, game, {
    offscreen: true,
    withholdFeatures: withheldFeatures(params.get('features')),
    clock: () => virtualMs ?? performance.now(),
    ...(followerMesh ? { followerMesh } : {}),
    ...(followerVat ? { followerVat } : {}),
  })
  if (followerMesh) {
    check('the renderer draws the loaded mesh, not the procedural pawn',
      renderer.statusMessage.includes(`followers instanced (${followerMesh.triangleCount} triangles each)`), renderer.statusMessage)
  }

  const frames: Frame[] = []
  const draw = async (count: number, input: InputSnapshot = idle()) => {
    for (let i = 0; i < count; i += 1) {
      core.tick(16)
      game.update(16, i === 0 ? input : idle(), CANVAS_ASPECT)
      renderer.render(game)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }
  const capture = async (name: string) => {
    const shot = await renderer.capture()
    frames.push({ name, width: shot.width, height: shot.height, rgba: base64(shot.pixels) })
    return shot
  }

  // --- shaders -----------------------------------------------------------------
  await draw(3)
  const diagnostics = await renderer.diagnostics()
  const errors = diagnostics.flatMap((d) => d.messages.filter((m) => m.type === 'error').map((m) => `${d.label}:${m.line} ${m.message}`))
  check('every shader compiles', errors.length === 0, errors.join('\n') || `${diagnostics.length} modules`)
  const labels = new Set(diagnostics.map((d) => d.label))
  for (const expected of ['planet', 'water', 'atmosphere', 'followers', 'huts', 'hut-ghost', 'trees', 'particles', 'particle-step', 'terrain-normals', 'composite']) {
    check(`the ${expected} shader was built`, labels.has(expected))
  }

  // --- a frame, and that it shows something -----------------------------------
  await draw(20)
  const day = await capture('follow-sun')
  const at = (x: number, y: number) => {
    const i = (Math.floor(y) * day.width + Math.floor(x)) * 4
    return [day.pixels[i]!, day.pixels[i + 1]!, day.pixels[i + 2]!]
  }
  const centre = at(day.width / 2, day.height / 2)
  const corner = at(4, 4)
  check('the planet is drawn at the centre of the frame', centre.some((c, i) => Math.abs(c - corner[i]!) > 20),
    `centre ${centre}, corner ${corner}`)
  check('the background keeps the game\'s clear colour through the exposure curve',
    corner.every((c, i) => Math.abs(c - [10, 13, 23][i]!) <= 3), `corner ${corner}`)

  // --- the village up close: where a different follower shows -----------------------
  {
    const home = game.match.playerHome ?? [0, 1, 0]
    game.camera.focusOn(home, true)
    const zoom = idle()
    await draw(2)
    game.update(16, { ...zoom, pointer: { ...zoom.pointer, wheel: -60 } }, CANVAS_ASPECT)
    await draw(40)
    await capture('closeup')
    // Back to the opening shot, as createGame left it, for the checks below.
    game.camera.reset()
    game.camera.focusOn(home, true)
    await draw(30)
  }

  {
    // --- the terrain textures: the planet looks different with them ------------------
    // The golden-frame test: the same view, drawn with the procedural colours and
    // then with the four KTX2 layers transcoded to whatever this adapter reads
    // (RGBA8 under ?features=none). The sea moves with the wall clock, so a second
    // procedural frame is taken first, to know how much two frames of the same
    // picture differ by themselves.
    const procedural = await capture('terrain-procedural')
    await draw(3)
    const proceduralAgain = await renderer.capture()
    const count = (a: Uint8Array, b: Uint8Array, threshold: number) => {
      let n = 0
      for (let i = 0; i < a.length; i += 4) {
        if (Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(a[i + 2]! - b[i + 2]!) > threshold) n += 1
      }
      return n
    }
    const baseline = count(procedural.pixels, proceduralAgain.pixels, 12)

    const layers: ArrayBuffer[] = []
    for (const name of ['sand', 'grass', 'rock', 'snow']) {
      layers.push(await (await fetch(`/textures/${name}.ktx2`)).arrayBuffer())
    }
    const report = await renderer.loadTerrainTextures(layers)
    const expected = chooseFamily(renderer.features)
    check('the four KTX2 terrain layers transcode and upload', report !== null && report.layers === 4 && report.mipLevels === 10,
      report ? `${report.width}x${report.height} ${report.encoding} as ${report.format}, ${(report.gpuBytes / 1024).toFixed(0)} KiB, ${report.ms.toFixed(0)} ms` : 'null')
    check(`and they were transcoded to the family this adapter's features pick (${expected})`, report?.family === expected, report?.family)
    await draw(3)
    const textured = await capture('terrain-textured')
    const changedPixels = count(procedural.pixels, textured.pixels, 12)
    check('the planet with textures differs from the procedural fallback', changedPixels > 5000 && changedPixels > baseline * 20,
      `${changedPixels} pixels differ (two procedural frames differ by ${baseline})`)

    // And the fallback is intact: switching the textures off gives the procedural look back.
    renderer.setTerrainTextures(false)
    await draw(3)
    const off = await renderer.capture()
    const restored = count(procedural.pixels, off.pixels, 12)
    check('switching them off brings the procedural colours back', restored < changedPixels / 10, `${restored} pixels differ from the first procedural frame`)
    renderer.setTerrainTextures(true)
    await draw(3)
  }

  // --- the animated follower: it walks, and it falls over when it dies ---------------
  if (followerVat) {
    check('the renderer draws the animated mesh', renderer.statusMessage.includes(`followers instanced (${followerVat.meta.vertexCount / 3 + 40} triangles each)`),
      renderer.statusMessage)
    const stride = core.followerInstanceFloats
    const start = game.match.playerHome ?? [0, 1, 0]
    const walker = core.spawnFollower(start, 0)
    const side: [number, number, number] = [start[1], -start[0], 0]
    const reach = Math.hypot(...side) || 1
    const goal: [number, number, number] = [start[0] + (side[0] / reach) * 0.4, start[1] + (side[1] / reach) * 0.4, start[2]]
    const length = Math.hypot(...goal)
    core.clearFollowerSelection()
    core.setFollowerSelected(walker, true)
    core.orderFollowerMove([goal[0] / length, goal[1] / length, goal[2] / length])
    core.clearFollowerSelection()
    let flags = 0
    for (let i = 0; i < 40 && (flags & 2) === 0; i += 1) {
      core.tick(50)
      flags = core.followerInstances()[walker * stride + 7]!
    }
    check('a follower sent across the ground is flagged walking', (flags & 2) !== 0, `flags ${flags}`)

    // Freeze the world where the walker is, frame the camera on them, and let
    // only the render clock move.
    const at = core.followerInstances().slice(walker * stride, walker * stride + 3)
    game.camera.focusOn([at[0]!, at[1]!, at[2]!], true)
    for (let i = 0; i < 3; i += 1) game.update(16, idle(), CANVAS_ASPECT)
    game.update(16, { ...idle(), pointer: { ...idle().pointer, wheel: -140 } }, CANVAS_ASPECT)
    for (let i = 0; i < 40; i += 1) game.update(16, idle(), CANVAS_ASPECT)
    const around = { x0: 452, y0: 334, x1: 572, y1: 434 }
    const frameAt = async (ms: number, name: string) => {
      virtualMs = 1_000_000 + ms
      renderer.render(game)
      renderer.render(game)
      return capture(name)
    }
    const diff = (a: { pixels: Uint8Array; width: number }, b: { pixels: Uint8Array }, region = around) => {
      let count = 0
      for (let y = region.y0; y < region.y1; y += 1) {
        for (let x = region.x0; x < region.x1; x += 1) {
          const i = (y * a.width + x) * 4
          if (Math.abs(a.pixels[i]! - b.pixels[i]!) > 16 || Math.abs(a.pixels[i + 1]! - b.pixels[i + 1]!) > 16 || Math.abs(a.pixels[i + 2]! - b.pixels[i + 2]!) > 16) count += 1
        }
      }
      return count
    }
    const first = await frameAt(0, 'walk-0')
    const second = await frameAt(400, 'walk-400')
    const again = await frameAt(0, 'walk-0-again')
    const half = diff(first, second)
    check('a walking follower draws differently at two times (the legs have swung)', half > 12, `${half} pixels differ over half a cycle`)
    check('and the same at the same time (the pose is a function of the clock)', diff(first, again) <= 5, `${diff(first, again)} pixels differ over no time`)

    // A death, as the core reports it: a ghost falls over where the walker was.
    const takeEffects = game.takeEffects
    let sent = false
    game.takeEffects = () => {
      const real = takeEffects()
      if (!sent) {
        sent = true
        real.push({ type: 'death', position: [at[0]!, at[1]!, at[2]!], tribe: 0 })
      }
      return real
    }
    // Frames 100 ms apart, as the renderer caps a step at that.
    const through = async (fromMs: number, toMs: number) => {
      for (let t = fromMs; t < toMs; t += 100) {
        virtualMs = 1_000_000 + t
        renderer.render(game)
      }
    }
    await through(10_000, 10_200)
    const soon = await frameAt(10_300, 'death-start')
    await through(10_300, 10_900)
    const late = await frameAt(10_900, 'death-late')
    check('a death draws a ghost that falls over where the walker stood', diff(soon, late) > 20, `${diff(soon, late)} pixels differ as it falls`)
    await through(10_900, 12_300)
    const gone = await frameAt(12_300, 'death-gone')
    check('and the ghost is gone once its clip is over', diff(late, gone) > 20, `${diff(late, gone)} pixels differ after it goes`)
    virtualMs = null
    game.takeEffects = takeEffects
  }

  // --- GPU normals match the CPU's after a sculpt -------------------------------
  const home = game.match.playerHome ?? [0, 1, 0]
  await game.terrain.sculpt(home, 0.12, game.planet.maxHeight * 0.6)
  await draw(4)
  let normals: Result['normals'] = null
  if (game.planet.mesh.normalsOnGpu) {
    const gpu = await renderer.readPlanetVertices()
    const reference = structuredClone(game.planet.mesh)
    reference.normalsOnGpu = false
    refreshGeometry(reference)
    let worst = 0
    let compared = 0
    for (let v = 0; v < reference.vertexCount; v += 1) {
      const b = v * VERTEX_FLOATS
      const dot = gpu[b + 3]! * reference.vertexData[b + 3]! + gpu[b + 4]! * reference.vertexData[b + 4]! +
        gpu[b + 5]! * reference.vertexData[b + 5]!
      worst = Math.max(worst, Math.acos(Math.min(1, Math.max(-1, dot))) * 180 / Math.PI)
      compared += 1
    }
    normals = { compared, worstDegrees: worst }
    check('GPU normals after a sculpt match the CPU\'s to within 0.1°', worst < 0.1, `worst ${worst.toFixed(4)}° over ${compared} vertices`)
  }
  await capture('after-sculpt')

  // --- a spell landing puts particles up ---------------------------------------
  const before = await renderer.capture()
  const take = game.takeSpellLandings
  let once = true
  game.takeSpellLandings = () => {
    const real = take()
    if (once) {
      once = false
      real.push({ spell: Spell.blast, tribe: 0, target: home, radius: 0.08 })
    }
    return real
  }
  await draw(12)
  const blast = await capture('blast')
  let changed = 0
  for (let i = 0; i < blast.pixels.length; i += 4) {
    if (Math.abs(blast.pixels[i]! - before.pixels[i]!) > 24) changed += 1
  }
  check('a blast landing changes the picture (particles)', changed > 200, `${changed} pixels changed`)

  // --- what the world's people do puts particles up too ----------------------------
  {
    const frame = await renderer.capture()
    const takeEffects = game.takeEffects
    let sent = false
    const spot: [number, number, number] = [home[0] * game.planet.radius, home[1] * game.planet.radius, home[2] * game.planet.radius]
    game.takeEffects = () => {
      const real = takeEffects()
      if (!sent) {
        sent = true
        real.push(
          { type: 'treeFelled', position: spot },
          { type: 'hutBuilt', position: spot, tribe: 0, kind: 0 },
          { type: 'birth', position: spot, tribe: 0 },
          { type: 'death', position: spot, tribe: 0 },
          { type: 'warriorTrained', position: spot, tribe: 0, role: 1 },
        )
      }
      return real
    }
    await draw(10)
    const shot = await capture('world-effects')
    let moved = 0
    for (let i = 0; i < shot.pixels.length; i += 4) {
      if (Math.abs(shot.pixels[i]! - frame.pixels[i]!) > 24) moved += 1
    }
    check('a tree felled, a hut raised, a birth, a death and a training put particles up', moved > 150, `${moved} pixels changed`)
  }

  // --- the day turns ------------------------------------------------------------
  game.sun.update(0, idle(['KeyN']), game.camera.eye)
  check('N turns the sun to the day cycle', game.sun.mode === 'cycle')
  await draw(4)
  await capture('day-cycle')

  // --- fog of war: what nobody has in sight is dark -----------------------------
  // The first fog the renderer is given appears at once, with no fade to wait on.
  // (In the base variants only: the animated ones are near their time limit.)
  if (mode === null) {
    const clear = await renderer.capture()
    game.fog.view = sight
    await draw(3)
    const fogged = await capture('fog-of-war')
    let darkened = 0
    for (let i = 0; i < fogged.pixels.length; i += 4) {
      const lost = clear.pixels[i]! - fogged.pixels[i]! + clear.pixels[i + 1]! - fogged.pixels[i + 1]! +
        clear.pixels[i + 2]! - fogged.pixels[i + 2]!
      if (lost > 30) darkened += 1
    }
    check('the fog of war darkens the ground out of sight', darkened > 20000, `${darkened} pixels darker`)
  }

  // --- GPU timings ---------------------------------------------------------------
  await draw(10)
  await new Promise((resolve) => setTimeout(resolve, 200))
  const gpu = renderer.takeGpuTimings()
  if (renderer.features.timestampQuery) {
    check('timestamp-query gives GPU pass timings', gpu !== null && gpu.totalMs > 0,
      gpu ? `${gpu.totalMs.toFixed(3)}ms over ${gpu.frames} frames` : 'none')
  } else {
    check('without timestamp-query there are no GPU timings, and nothing pretends otherwise',
      gpu === null && !renderer.gpuTimingSupported)
  }

  if (mode === null && !params.has('features')) {
    await checkSynthesis()
    await checkAudioEngine()
  }

  return {
    ok: failures.length === 0,
    failures,
    notes,
    features: { ...renderer.features },
    status: renderer.statusMessage,
    diagnostics,
    gpu,
    normals,
    followerTriangles: followerMesh ? followerMesh.triangleCount : null,
    frames,
  }
}

const target = window as unknown as { __check?: Result | { ok: false; failures: string[] } }
run()
  .then((result) => {
    target.__check = result
  })
  .catch((error: unknown) => {
    target.__check = { ok: false, failures: [`the check threw: ${error instanceof Error ? error.stack ?? error.message : String(error)}`] }
  })
