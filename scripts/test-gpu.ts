/**
 * The device setup and the frame's sizing, as far as they can be checked
 * without a GPU: how the drawing buffer follows devicePixelRatio while input
 * stays in CSS pixels, which limits get requested, what a lost device or a GPU
 * error looks like to the player and to the console, and a few facts about the
 * renderer's source that only show up on screen otherwise (the exposure curve
 * is applied once, at the end; every scene pipeline is multisampled).
 *
 * And the parts of the new frame that are plain arithmetic: which optional
 * features get requested, GPU timings, WGSL composition and #ifdefs, the
 * frame and particle layouts the shaders and the CPU must agree on, the
 * particle ring, reversed Z, the shadow box, the sun and spell landings; and
 * what the GPU culls: that nothing in sight is among it, and how much it is.
 * `npm run check:webgpu` covers what needs a GPU.
 *
 * Run: npm run test:gpu
 */
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  CULL,
  CULL_FLOATS,
  cameraSees,
  COARSEST_RESOLUTION,
  FAR_PIXELS,
  patchLevel,
  pixelsAcross,
  QUAD_PIXELS,
  sunSees,
  writeCullView,
} from '../src/engine/culling.ts'
import { passDurations } from '../src/engine/gpuTimer.ts'
import { createInstances, instanceBytes, KIND_COUNT, KIND_WORDS, meshReach, type InstancedKind } from '../src/engine/instances.ts'
import { FRAME, FRAME_BYTES, FRAME_FLOATS, type PipelineFactory } from '../src/engine/materials.ts'
import { mat4LookAt, mat4Multiply, mat4PerspectiveReversedZ, type Vec3 } from '../src/engine/math.ts'
import { coarseIndices, MESH_VERTEX_FLOATS } from '../src/engine/mesh/coarsen.ts'
import { createFollowerMesh, FOLLOWER_PART_RING } from '../src/engine/mesh/followerMesh.ts'
import {
  createPatches,
  PATCH,
  PATCH_QUADS,
  PATCH_WET,
  PATCH_WORDS,
  sphereIndices,
  terrainLevels,
  updatePatchBounds,
} from '../src/engine/mesh/patches.ts'
import { createTreeMesh } from '../src/engine/mesh/treeMesh.ts'
import {
  applyHeightField,
  consumeDirtyRange,
  createPlanetMesh,
  refreshVertices,
  VERTEX_FLOATS,
} from '../src/engine/mesh/cubeSphere.ts'
import {
  BURST_FLOATS,
  burstsForBolt,
  burstsForConversion,
  burstsForEvent,
  burstsForLanding,
  createHutSmoke,
  MAX_BURSTS,
  SMOKE_INTERVAL,
  SMOKE_LIFE,
  packBursts,
  PARTICLE_BYTES,
  PARTICLE_CAPACITY,
  STEP_FLOATS,
} from '../src/engine/particles.ts'
import { BOAT_BOB, FOLLOWER_STRETCH, HUT_STRETCH } from '../src/engine/passes/entities.ts'
import { linearClear, sunShadowMatrix } from '../src/engine/renderer.ts'
import {
  createGpuErrorReporter,
  deviceLossMessage,
  planFeatures,
  planRequiredLimits,
  requestAdapter,
  unsupportedMessage,
  WebGpuUnavailableError,
  withheldFeatures,
} from '../src/engine/webgpu.ts'
import { parseFlags, worldQuery } from '../src/app/flags.ts'
import { specializeWgsl } from '../src/engine/wgsl.ts'
import { EFFECT_EVENTS, type GameEvent } from '../src/game/gameEvents.ts'
import { createSpellEvents, type SpellEventSource } from '../src/game/spellEffects.ts'
import { createSun, DAY_SECONDS, dayStart, followSunDirection, SPIN_AXIS, turnSun } from '../src/game/sun.ts'
import type { InputSnapshot } from '../src/input/input.ts'
import type { SpellCast, SpellEnd } from '../src/sim/simulation.ts'
import { Spell, SpellResult, SPELLS } from '../src/sim/spell.ts'
import { gpuLine } from '../src/ui/hud.ts'
import { composeWgsl, stripWgslComments } from './wgsl.mjs'
import {
  CANVAS_ASPECT,
  CANVAS_HEIGHT,
  CANVAS_WIDTH,
  drawingBufferSize,
  effectivePixelRatio,
  MAX_PIXEL_RATIO,
} from '../src/viewport.ts'
import { nth } from './lib/nth.ts'
import { check, finish } from './lib/check.ts'
import { rendererSource } from './app-sources.ts'

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const withoutComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')

// --- the drawing buffer follows devicePixelRatio ------------------------------

const size = (ratio: number) => drawingBufferSize(ratio)
check('1x draws at the CSS size', size(1).width === 1024 && size(1).height === 768)
check('2x draws at twice the CSS size', size(2).width === 2048 && size(2).height === 1536,
  `${size(2).width}x${size(2).height}`)
check('past the cap it stops at 2x', size(3).width === 2048 && size(3).height === 1536 &&
  MAX_PIXEL_RATIO === 2, `3x asks for ${size(3).width}x${size(3).height}`)
check('a fractional ratio rounds to whole pixels',
  size(1.5).width === 1536 && size(1.5).height === 1152 &&
    size(1.25).width === 1280 && size(1.25).height === 960,
  `1.5x ${size(1.5).width}x${size(1.5).height}, 1.25x ${size(1.25).width}x${size(1.25).height}`)
check('a zoomed-out page draws 1:1 with its device pixels',
  size(0.5).width === 512 && size(0.5).height === 384)
check('a ratio that says nothing falls back to 1x',
  [0, -2, NaN, Infinity, -Infinity].every((ratio) => effectivePixelRatio(ratio) === 1) &&
    size(NaN).width === 1024)
check('the buffer never collapses to nothing', size(1e-9).width >= 1 && size(1e-9).height >= 1)
check('and keeps the viewport aspect at every ratio',
  [0.5, 1, 1.25, 1.5, 1.75, 2, 2.5, 3].every((ratio) => {
    const { width, height } = size(ratio)
    return Math.abs(width / height - CANVAS_ASPECT) < 0.002
  }))

// --- input stays in CSS pixels ------------------------------------------------

type Listener = (event: Record<string, unknown>) => void
const listeners = new Map<string, Listener[]>()
const target = {
  addEventListener(type: string, fn: Listener) {
    listeners.set(type, [...(listeners.get(type) ?? []), fn])
  },
  removeEventListener() {},
  dispatch(type: string, event: Record<string, unknown>) {
    for (const fn of listeners.get(type) ?? []) fn(event)
  },
}
// A 2x display: the drawing buffer is twice the CSS box, and the page says so.
Object.assign(globalThis, { window: { ...target, devicePixelRatio: 2 } })
const canvas = {
  ...target,
  width: 2048,
  height: 1536,
  tabIndex: 0,
  focus() {},
  setPointerCapture() {},
  releasePointerCapture() {},
  hasPointerCapture: () => true,
}
const { createInput } = await import('../src/input/input.ts')
const input = createInput(canvas as unknown as HTMLCanvasElement)
const point = (type: string, x: number, y: number) =>
  canvas.dispatch(type, {
    button: 0, pointerId: 1, offsetX: x, offsetY: y, movementX: 0, movementY: 0,
    ctrlKey: false, shiftKey: false, preventDefault() {},
  })

point('pointerdown', CANVAS_WIDTH / 2, CANVAS_HEIGHT / 2)
point('pointerup', CANVAS_WIDTH / 2, CANVAS_HEIGHT / 2)
const click = input.snapshot().pointer.clicks[0]
check('a click at the middle of the CSS box is the middle of NDC, on a 2x display',
  click !== undefined && Math.abs(click.ndc.x) < 1e-9 && Math.abs(click.ndc.y) < 1e-9,
  click ? `ndc ${click.ndc.x}, ${click.ndc.y}` : 'no click')
check('and its position is reported in CSS pixels, not drawing-buffer pixels',
  click?.position.x === CANVAS_WIDTH / 2 && click.position.y === CANVAS_HEIGHT / 2,
  click ? `${click.position.x}, ${click.position.y}` : '')
input.endFrame()
point('pointerdown', CANVAS_WIDTH, CANVAS_HEIGHT)
point('pointerup', CANVAS_WIDTH, CANVAS_HEIGHT)
const corner = input.snapshot().pointer.clicks[0]
check('the far corner of the CSS box is NDC (1, -1), not (0.5, -0.5)',
  corner !== undefined && Math.abs(corner.ndc.x - 1) < 1e-9 && Math.abs(corner.ndc.y + 1) < 1e-9,
  corner ? `ndc ${corner.ndc.x}, ${corner.ndc.y}` : 'no click')

// --- limits ---------------------------------------------------------------------

const adapter = {
  maxBufferSize: 1024 ** 3,
  maxUniformBufferBindingSize: 65536,
  maxStorageBufferBindingSize: 1024 ** 3,
  maxStorageBuffersPerShaderStage: 10,
}
const today = {
  maxBufferSize: 500_000,
  maxUniformBufferBindingSize: 192,
  maxStorageBufferBindingSize: 500_000,
  maxStorageBuffersPerShaderStage: 5,
}

check('a frame inside the defaults requests no limits at all',
  Object.keys(planRequiredLimits(today, adapter).requiredLimits).length === 0 &&
    planRequiredLimits(today, adapter).shortfalls.length === 0)

const big = planRequiredLimits({ ...today, maxBufferSize: 512 * 1024 ** 2 }, adapter)
check('a buffer past the guaranteed size is requested, alone',
  big.requiredLimits.maxBufferSize === 512 * 1024 ** 2 &&
    !('maxUniformBufferBindingSize' in big.requiredLimits) && big.shortfalls.length === 0)

const tooBig = planRequiredLimits({ ...today, maxBufferSize: 2 * 1024 ** 3 }, adapter)
check('one the adapter cannot give is a shortfall with a reason, not a request',
  tooBig.shortfalls.length === 1 && nth(tooBig.shortfalls, 0).includes('maxBufferSize') &&
    Object.keys(tooBig.requiredLimits).length === 0, tooBig.shortfalls[0])

check('an adapter that does not report the limit at all cannot be assumed to have it',
  planRequiredLimits({ ...today, maxBufferSize: 512 * 1024 ** 2 }, {}).shortfalls.length === 1)

const storage = planRequiredLimits({ ...today, maxStorageBufferBindingSize: 200 * 1024 ** 2, maxStorageBuffersPerShaderStage: 9 }, adapter)
check('storage buffers past the guaranteed size or number are requested the same way',
  storage.requiredLimits.maxStorageBufferBindingSize === 200 * 1024 ** 2 &&
    storage.requiredLimits.maxStorageBuffersPerShaderStage === 9 && Object.keys(storage.requiredLimits).length === 2)
const tooMany = planRequiredLimits({ ...today, maxStorageBuffersPerShaderStage: 12 }, adapter)
check('and a shortfall of them is told as a number, not in megabytes',
  tooMany.shortfalls.join() === 'maxStorageBuffersPerShaderStage: the game needs 12 but this GPU allows 10', tooMany.shortfalls[0])

// --- what the player and the console are told ---------------------------------

const missing = unsupportedMessage(true)
const insecure = unsupportedMessage(false)
check('no navigator.gpu on a secure page says the browser lacks WebGPU',
  /does not support WebGPU/.test(missing) && /Chrome/.test(missing))
check('and on an insecure page says that, a different fix',
  /http/.test(insecure) && /https/.test(insecure) && insecure !== missing)
check('both are whole sentences', missing.endsWith('.') && insecure.endsWith('.'))
check('the error class carries its sentence', new WebGpuUnavailableError(missing).message === missing &&
  new WebGpuUnavailableError(missing) instanceof Error)

const lossText = deviceLossMessage({ reason: 'unknown', message: 'GPU hung' })
check('a lost device says what happened and how to go on',
  /lost/.test(lossText) && /reload/i.test(lossText) && lossText.includes('unknown') &&
    lossText.includes('GPU hung'), lossText)
check('and copes with a loss that has no message',
  /destroyed/.test(deviceLossMessage({ reason: 'destroyed', message: '' })))

// --- GPU errors do not flood -----------------------------------------------------

{
  const reported: string[] = []
  let prevented = 0
  const handle = createGpuErrorReporter((message) => reported.push(message), 3)
  const send = (message: string) => handle({ error: { message }, preventDefault: () => { prevented += 1 } })

  for (let frame = 0; frame < 1000; frame += 1) send('buffer is invalid')
  check('the same error every frame is reported once', reported.length === 1 &&
    reported[0] === 'buffer is invalid', `${reported.length} reports from 1000 events`)
  send('pipeline is invalid')
  send('bind group is invalid')
  check('different errors each get a line', reported.length === 3)
  send('a fourth kind')
  send('a fifth kind')
  send('a fourth kind')
  check('past the limit it says so once and goes quiet', reported.length === 4 &&
    /suppressed/.test(nth(reported, 3)), `${reported.length} reports`)
  check('every event is cancelled, so the browser adds no console flood of its own',
    prevented === 1000 + 5, `${prevented} prevented`)
}

// --- optional features: what is asked for, and what the game does without ---

const ALL = [
  'timestamp-query',
  'shader-f16',
  'texture-compression-bc',
  'texture-compression-astc',
  'texture-compression-etc2',
  'indirect-first-instance',
]
{
  const none = planFeatures([])
  check('an adapter with no optional features is asked for none, and every path is off',
    none.requiredFeatures.length === 0 && !none.enabled.timestampQuery && !none.enabled.shaderF16 &&
      !none.enabled.textureCompressionBc && !none.enabled.textureCompressionAstc && !none.enabled.textureCompressionEtc2 &&
      !none.enabled.indirectFirstInstance)
  const all = planFeatures([...ALL, 'float32-filterable', 'subgroups'])
  check('an adapter gets only the supported features the renderer uses',
    all.requiredFeatures.length === ALL.length && ALL.every((name) => all.requiredFeatures.includes(name as never)) &&
      all.enabled.timestampQuery && all.enabled.shaderF16 && all.enabled.textureCompressionBc &&
      all.enabled.textureCompressionAstc && all.enabled.textureCompressionEtc2 && all.enabled.indirectFirstInstance,
    all.requiredFeatures.join(', '))
  const some = planFeatures(['timestamp-query'])
  check('a feature the adapter lacks is never requested',
    some.requiredFeatures.length === 1 && some.enabled.timestampQuery && !some.enabled.shaderF16)
  const desktop = planFeatures(['texture-compression-bc'])
  check('the texture-compression families are separate: a desktop adapter has BC alone',
    desktop.enabled.textureCompressionBc && !desktop.enabled.textureCompressionAstc && !desktop.enabled.textureCompressionEtc2 &&
      desktop.requiredFeatures.join() === 'texture-compression-bc')
  const withheld = planFeatures(ALL, ['timestamp-query', 'texture-compression-bc'])
  check('a withheld feature is left off even where the adapter has it',
    !withheld.enabled.timestampQuery && withheld.enabled.shaderF16 && !withheld.enabled.textureCompressionBc &&
      withheld.enabled.textureCompressionAstc && !withheld.requiredFeatures.includes('timestamp-query'))
  check('?features=none withholds every optional feature, the texture formats too',
    withheldFeatures('none').length === ALL.length && planFeatures(ALL, withheldFeatures('none')).requiredFeatures.length === 0)
  check('?features=-shader-f16 withholds just that one, and ignores what it does not know',
    withheldFeatures('-shader-f16,-made-up,timestamp-query').join() === 'shader-f16')
  check('?features=-texture-compression-bc takes the BC formats away and leaves the rest',
    withheldFeatures('-texture-compression-bc').join() === 'texture-compression-bc')
check('no ?features= withholds nothing', withheldFeatures(null).length === 0 && withheldFeatures('').length === 0)
}

// --- which adapter is asked for ----------------------------------------------------

{
  const asked: (string | undefined)[] = []
  const adapter = {} as GPUAdapter
  const gpu = {
    requestAdapter: async (options?: GPURequestAdapterOptions) => {
      asked.push(options?.powerPreference)
      return adapter
    },
  } as unknown as GPU
  await requestAdapter(gpu)
  await requestAdapter(gpu, 'low-power')
  check('the high-performance adapter is asked for, unless low power is', asked.join() === 'high-performance,low-power', asked.join())
  check('?power=low is the only value that asks for low power',
    parseFlags('?power=low').power === 'low' && parseFlags('?power=high').power === null && parseFlags('').power === null)
  check('and it survives a move to another world', worldQuery({ world: 'x' }, '?power=low') === 'world=x&power=low')
}

// --- GPU timings ------------------------------------------------------------------

{
  const stamps = [1_000_000n, 1_500_000n, 2_000_000n, 4_250_000n, 0n, 0n, 9n, 5n]
  const durations = passDurations(stamps, ['compute', 'shadow', 'scene', 'post'])
  check('timestamps become milliseconds per pass',
    durations[0]?.ms === 0.5 && durations[1]?.ms === 2.25, JSON.stringify(durations.slice(0, 2)))
  check('a pass with no stamps, or stamps that run backwards, gives no number',
    durations[2] === null && durations[3] === null)
  check('the HUD says plainly when the GPU cannot be timed',
    /n\/a/.test(gpuLine(null, false)) && gpuLine(null, true) === 'gpu —')
  const line = gpuLine({ totalMs: 2.75, passes: [{ name: 'shadow', ms: 0.5 }, { name: 'scene', ms: 2.25 }, { name: 'compute', ms: 0 }] }, true)
  check('and otherwise gives the total and each pass that ran', line === 'gpu 2.75ms (shadow 0.50 · scene 2.25)', line)
}

// --- WGSL composition -----------------------------------------------------------------

{
  const files: Record<string, string> = {
    '/s/main.wgsl': '#include "lib/a.wgsl"\n#include "lib/b.wgsl"\nfn main() {}\n',
    '/s/lib/a.wgsl': '#include "common.wgsl"\nfn a() {}\n',
    '/s/lib/b.wgsl': '#include "common.wgsl"\nfn b() {}\n',
    '/s/lib/common.wgsl': 'struct Common { x: f32 }\n',
    '/s/loop.wgsl': '#include "loop2.wgsl"\n',
    '/s/loop2.wgsl': '#include "loop.wgsl"\n',
    '/s/missing.wgsl': '#include "nope.wgsl"\n',
  }
  const reader = (file: string) => {
    const text = files[file]
    if (text === undefined) throw new Error(`no ${file}`)
    return text
  }
  const composed = composeWgsl('/s/main.wgsl', reader)
  check('an include shared by two includes is pulled in once',
    (composed.code.match(/struct Common/g)?.length ?? 0) === 1 && /fn a\(\)/.test(composed.code) &&
      /fn b\(\)/.test(composed.code) && !/#include/.test(composed.code))
  check('and every file that went in is reported, for the dev server to watch', composed.files.length === 4)
  let cycle = ''
  try { composeWgsl('/s/loop.wgsl', reader) } catch (error) { cycle = String(error) }
  check('an include cycle is an error that names the chain', /cycle/.test(cycle) && /loop2\.wgsl/.test(cycle), cycle)
  let missing = ''
  try { composeWgsl('/s/missing.wgsl', reader) } catch (error) { missing = String(error) }
  check('a missing include names the file and who asked for it', /nope\.wgsl/.test(missing) && /missing\.wgsl/.test(missing), missing)
}

{
  const source = 'a\n#ifdef F16\nb\n#ifndef X\nc\n#else\nd\n#endif\n#else\ne\n#endif\nf'
  const on = specializeWgsl(source, { F16: true })
  const off = specializeWgsl(source, {})
  check('#ifdef keeps its branch when the feature is on', on.split('\n').filter(Boolean).join('') === 'abcf', on)
  check('and the #else when it is off', off.split('\n').filter(Boolean).join('') === 'aef', off)
  check('line numbers survive, so a compile error still points at the right line',
    on.split('\n').length === source.split('\n').length && off.split('\n').length === source.split('\n').length)
  const throws = (code: string) => { try { specializeWgsl(code); return false } catch { return true } }
  check('an unbalanced #ifdef, #else or #endif is an error, not a silently wrong shader',
    throws('#ifdef A\nx') && throws('#endif') && throws('#else') && throws('#ifdef A\n#else\n#else\n#endif'))
}

// --- the shaders, composed as the GPU gets them ----------------------------------------

const shaderDir = new URL('../src/engine/shaders/', import.meta.url)
const shaderNames = readdirSync(shaderDir).filter((name) => name.endsWith('.wgsl'))
const composedShaders = new Map(
  shaderNames.map((name) => [name, composeWgsl(fileURLToPath(new URL(name, shaderDir))).code] as const),
)
check('every shader composes', composedShaders.size >= 10, [...composedShaders.keys()].join(', '))
check('the build ships them without their comments, every line where it was',
  [...composedShaders.values()].every((code) => {
    const shipped = stripWgslComments(code).split('\n')
    return !shipped.some((line) => line.includes('//')) &&
      code.split('\n').every((line, i) => line.replace(/\/\/.*/, '').trimEnd() === shipped[i]!.trimEnd())
  }) && !read('src/engine/shaders/planet.wgsl').includes('/*'))

for (const [name, code] of composedShaders) {
  const curves = code.match(/exp\(-1\.35 \* color\)/g)?.length ?? 0
  check(`${name} ${name === 'composite.wgsl' ? 'applies the exposure curve, once' : 'leaves exposure to the composite'}`,
    curves === (name === 'composite.wgsl' ? 1 : 0), `${curves}`)
  const frames = code.match(/struct Frame \{/g)?.length ?? 0
  check(`${name} declares the frame at most once`, frames <= 1, `${frames}`)
  check(`${name} does not redeclare legacy Uniforms`,
    !/\bstruct\s+Uniforms\b/.test(withoutComments(code)))
}
for (const name of ['planet', 'follower', 'hut', 'tree']) {
  const source = withoutComments(read(`src/engine/shaders/${name}.wgsl`))
  const code = withoutComments(composedShaders.get(`${name}.wgsl`) ?? '')
  check(`${name} uses the shared frame and lighting`,
    !/\bstruct\s+Frame\b/.test(source) &&
      (code.match(/\bstruct\s+Frame\s*\{/g)?.length ?? 0) === 1 &&
      /#include\s+"lib\/lighting\.wgsl"/.test(source) && /\bfn\s+litSurface\s*\(/.test(code))
}
check('water leaves positive terrain dry',
  /if\s*\(\s*input\.ground\s*>\s*0\.0\s*\)\s*\{\s*discard\s*;/.test(
    withoutComments(composedShaders.get('water.wgsl') ?? ''),
  ))
{
  const mesh = createPlanetMesh({ resolution: 24, radius: 1 })
  const lengths = Array.from({ length: mesh.vertexCount }, (_, v) => {
    const i = v * VERTEX_FLOATS
    return Math.hypot(mesh.vertexData[i]!, mesh.vertexData[i + 1]!, mesh.vertexData[i + 2]!)
  })
  check('sea-level vertex roundoff fits the water shader tolerance',
    lengths.every((length) => Math.abs(length - mesh.radius) <= mesh.radius * 0.0000002) &&
      /abs\(height\)\s*<=\s*frame\.params\.x\s*\*\s*0\.0000002/.test(composedShaders.get('water.wgsl') ?? ''))
}

// The frame block's floats, from the struct itself: what FRAME_FLOATS must match.
{
  const frameStruct = /struct Frame \{([\s\S]*?)\n\}/.exec(read('src/engine/shaders/lib/frame.wgsl'))?.[1] ?? ''
  const fields = [...frameStruct.matchAll(/^\s*(\w+):\s*(mat4x4f|vec4f)/gm)]
  const floats = fields.reduce((sum, [, , type]) => sum + (type === 'mat4x4f' ? 16 : 4), 0)
  check('FRAME_FLOATS matches struct Frame in frame.wgsl', floats === FRAME_FLOATS && FRAME_BYTES === FRAME_FLOATS * 4,
    `${floats} in the struct, ${FRAME_FLOATS} in materials.ts`)
  const offsets = fields.map(([, field]) => FRAME[field as keyof typeof FRAME])
  let at = 0
  const inOrder = fields.every(([, field, type], i) => {
    const ok = offsets[i] === at
    at += type === 'mat4x4f' ? 16 : 4
    return ok && field !== undefined
  })
  check('and each FRAME offset is where its field sits', inOrder, fields.map(([, f]) => f).join(', '))
}

// struct Particle, laid out by WGSL's rules in both variants. The f16 one
// cannot be run here (SwiftShader has no shader-f16), so this is what keeps
// PARTICLE_BYTES honest for it.
{
  const LAYOUT: Record<string, { size: number; align: number }> = {
    f32: { size: 4, align: 4 }, f16: { size: 2, align: 2 },
    vec3f: { size: 12, align: 16 }, vec3h: { size: 6, align: 8 }, vec4f: { size: 16, align: 16 },
  }
  const structSize = (body: string) => {
    let offset = 0
    let align = 1
    for (const [, type] of body.matchAll(/^\s*\w+:\s*(\w+),/gm)) {
      const layout = LAYOUT[type!]!
      offset = Math.ceil(offset / layout.align) * layout.align + layout.size
      align = Math.max(align, layout.align)
    }
    return Math.ceil(offset / align) * align
  }
  const particle = read('src/engine/shaders/lib/particle.wgsl')
  const [f16Body, f32Body] = [...particle.matchAll(/struct Particle \{([\s\S]*?)\n\}/g)].map((m) => m[1]!)
  check('a particle is PARTICLE_BYTES.f32 bytes without shader-f16',
    structSize(f32Body!) === PARTICLE_BYTES.f32, `${structSize(f32Body!)}`)
  check('and PARTICLE_BYTES.f16 with it, a third smaller',
    structSize(f16Body!) === PARTICLE_BYTES.f16 && PARTICLE_BYTES.f16 < PARTICLE_BYTES.f32, `${structSize(f16Body!)}`)
  check('the f16 variant enables f16 before anything else in both particle shaders',
    ['particle_step.wgsl', 'particle_draw.wgsl'].every((name) => {
      const code = specializeWgsl(composedShaders.get(name)!, { SHADER_F16: true })
      const firstStatement = code.split('\n').map((line) => line.replace(/\/\/.*/, '').trim()).find(Boolean)
      return firstStatement === 'enable f16;'
    }))
  check('and the f32 variant never mentions f16 types',
    ['particle_step.wgsl', 'particle_draw.wgsl'].every((name) =>
      !/\b(f16|vec3h|enable)\b/.test(withoutComments(specializeWgsl(composedShaders.get(name)!, {})))))
}

// --- particles: the ring, and what each spell throws up --------------------------------

{
  const burst = (count: number) => ({
    center: [0, 1, 0] as [number, number, number], radius: 0.1, color: [1, 1, 1] as [number, number, number],
    size: 0.01, count, speed: 0.1, life: 1, spread: 0.5, variation: 0.2,
  })
  const packed = packBursts([burst(100), burst(50)], 8150, { dt: 0.016, planetRadius: 1, gravity: 0.35, capacity: 8192 })
  const counts = new Uint32Array(packed.data.buffer, 16, 4)
  check('bursts take the next slots of the ring and wrap round it',
    packed.data[8 + 8] === 8150 && packed.data[8 + BURST_FLOATS + 8] === (8150 + 100) % 8192 &&
      packed.cursor === (8150 + 150) % 8192, `cursor ${packed.cursor}`)
  check('the step is told the capacity and how many to spawn', counts[0] === 8192 && counts[1] === 150 && packed.data[3] === 2)
  const flood = packBursts(Array.from({ length: 40 }, () => burst(500)), 0, { dt: 0.016, planetRadius: 1, gravity: 0.35, capacity: 8192 })
  check(`past ${MAX_BURSTS} bursts the rest wait, and a frame never spawns more than the ring holds`,
    flood.bursts <= MAX_BURSTS && flood.total <= 8192, `${flood.bursts} bursts, ${flood.total} particles`)
  check('a burst with no particles takes no slot',
    packBursts([burst(0), burst(10)], 0, { dt: 0, planetRadius: 1, gravity: 0, capacity: 64 }).bursts === 1)
  check('the step block is the size the shader declares', packed.data.length === STEP_FLOATS && STEP_FLOATS === 8 + MAX_BURSTS * BURST_FLOATS)
  check('flood: how many bursts were dealt with, so the rest can wait for the next frame',
    flood.used === flood.bursts && flood.used < 40, `${flood.used} used`)
  const disc = packed.data[8 + 16 + 3]
  check('a disc burst is not a streak (its toward.w is 0)', disc === 0, `${disc}`)
  {
    const from: [number, number, number] = [0, 1.02, 0]
    const to: [number, number, number] = [0.1, 1.01, 0]
    const bolt = burstsForBolt({ tower: false }, from, to, 1)
    const tower = burstsForBolt({ tower: true }, from, to, 1)
    const streak = packBursts(bolt, 0, { dt: 0.016, planetRadius: 1, gravity: 0.35, capacity: 8192 })
    const toward = Array.from(streak.data.subarray(8 + 16, 8 + 20))
    check('a bolt is a streak from the shooter to the one hit, lifted off the ground',
      Math.abs(toward[0]! - to[0]) < 1e-6 && Math.abs(toward[1]! - to[1]) < 1e-6 && toward[2] === 0 && toward[3]! > 0, toward.join(','))
    check('and a spit of sparks where it lands', bolt.length === 2 && bolt[1]!.center === to && !bolt[1]!.to)
    check("a tower's bolt starts higher than a firewarrior's", (tower[0]!.lift ?? 0) > (bolt[0]!.lift ?? 0))
    check('a conversion is a rising column', burstsForConversion(to, 1).every((one) => one.size < 0 && one.count > 0))
  }

  const surface: [number, number, number] = [0, 1.01, 0]
  const looks = SPELLS.map((spell) => burstsForLanding({ spell, radius: 0.1 }, surface, 1))
  check('every spell throws something up when it lands', looks.every((bursts) => bursts.length > 0 &&
    bursts.every((b) => b.count > 0 && b.life > 0 && b.center === surface)))
  check('Swamp\'s bubbles rise (negative size); Blast\'s debris falls',
    looks[Spell.swamp]!.some((b) => b.size < 0) && looks[Spell.blast]!.every((b) => b.size > 0))
  check('and one spell landing fits the ring several times over',
    looks.every((bursts) => bursts.reduce((sum, b) => sum + b.count, 0) * 4 <= PARTICLE_CAPACITY))
}

// --- what the world's people throw up: events, and the smoke over a hut -------------------

{
  const at: [number, number, number] = [0, 1.01, 0]
  const origin: [number, number, number] = [0.1, 1.01, 0]
  const there = [0, 0, 0] as [number, number, number]
  // One of every event type; a new GameEvent type is a compile error here too.
  const events: Record<GameEvent['type'], GameEvent> = {
    chop: { type: 'chop', position: there },
    treeFelled: { type: 'treeFelled', position: there },
    hutBuilt: { type: 'hutBuilt', position: there, tribe: 0, kind: 0 },
    spellCast: { type: 'spellCast', position: there, tribe: 0, spell: Spell.blast },
    spellLanded: { type: 'spellLanded', position: there, tribe: 0, spell: Spell.blast },
    death: { type: 'death', position: there, tribe: 0 },
    converted: { type: 'converted', position: there, tribe: 0, from: 1, preacher: there },
    bolt: { type: 'bolt', position: there, origin: there, tribe: 0, tower: false },
    boat: { type: 'boat', what: 'landed', position: there, tribe: 0 },
    birth: { type: 'birth', position: there, tribe: 0 },
    warriorTrained: { type: 'warriorTrained', position: there, tribe: 0, role: 1 },
  }
  const looks = (event: GameEvent) => burstsForEvent(event, { at, origin }, 1)
  const drawn = (Object.keys(events) as GameEvent['type'][]).filter((type) => looks(events[type]).length > 0)
  check('every event the renderer drains has a look, and none it does not drain has one',
    [...EFFECT_EVENTS].every((type) => drawn.includes(type)) && drawn.every((type) => EFFECT_EVENTS.has(type)),
    `drawn: ${drawn.join(', ')}`)
  check('every look is a real burst that fits the ring several times over',
    drawn.every((type) => {
      const bursts = looks(events[type])
      return bursts.every((b) => b.count > 0 && b.life > 0 && (b.center === at || b.center === origin)) &&
        bursts.reduce((sum, b) => sum + b.count, 0) * 8 <= PARTICLE_CAPACITY
    }))
  check('an event with no ground under it draws nothing',
    burstsForEvent(events.death, { at: null, origin: null }, 1).length === 0)
  check('a death is a soft rising puff, a felled tree throws chips that fall',
    looks(events.death).every((b) => b.size < 0) && looks(events.treeFelled).some((b) => b.size > 0))
  check('three roles are told apart by their sparks',
    new Set([1, 2, 3].map((role) => looks({ ...events.warriorTrained, role } as GameEvent)[0]!.color.join())).size === 3)
  check('a bolt streaks from where it was fired', looks(events.bolt)[0]!.to === at && looks(events.bolt)[0]!.center === origin)

  // The smoke: occupied huts only, one puff per interval each, a long life.
  const stride = 9
  const huts = new Float32Array(stride * 3)
  huts.set([0, 1, 0, 0, 0, 1, 0, 3, 0], 0) // occupied
  huts.set([1, 0, 0, 0, 0, 1, 0, 0, 0], stride) // empty
  huts.set([0, 0, 1, 0, 0, 1, 0, -1, 0], stride * 2) // a build ghost
  const smoke = createHutSmoke({ planetRadius: 1, roofHeight: 0.02 })
  let puffs = 0
  let steps = 0
  const dt = 1 / 60
  for (let t = 0; t < 10; t += dt) {
    steps += 1
    puffs += smoke.tick(dt, huts, stride, 7).length
  }
  const expected = 10 / SMOKE_INTERVAL
  check('smoke: an occupied hut puffs once per interval; an empty hut and a ghost never do',
    Math.abs(puffs - expected) <= 1, `${puffs} puffs in ${steps} frames, expected about ${expected.toFixed(1)}`)
  const one = createHutSmoke({ planetRadius: 1, roofHeight: 0.02 }).tick(SMOKE_INTERVAL * 2, huts, stride, 7)
  check('and the puff starts above the roof and rises for a long while',
    one.length === 1 && one[0]!.center[1]! > 1.0199 && one[0]!.size < 0 && one[0]!.life === SMOKE_LIFE && SMOKE_LIFE > 3,
    one.map((b) => b.center.join(',')).join(' '))
  check('smoke never exceeds a frame\'s burst budget for a village of a hundred huts',
    (() => {
      const village = new Float32Array(stride * 100)
      for (let i = 0; i < 100; i += 1) village.set([0, 1, 0, 0, 0, 1, 0, 2, 0], i * stride)
      const city = createHutSmoke({ planetRadius: 1, roofHeight: 0.02 })
      let worst = 0
      for (let t = 0; t < 5; t += dt) worst = Math.max(worst, city.tick(dt, village, stride, 7).length)
      return worst <= 8
    })(), 'a hundred identical huts start in the same phase unless the hash spreads them')
}

// --- frame maths: reversed Z, the shadow box, the clear colour -------------------------

{
  const p = mat4PerspectiveReversedZ(Math.PI / 3, 4 / 3, 0.05, 100)
  const depthAt = (z: number) => (p[10]! * z + p[14]!) / (p[11]! * z)
  check('reversed Z puts the near plane at depth 1 and the far plane at 0',
    Math.abs(depthAt(-0.05) - 1) < 1e-6 && Math.abs(depthAt(-100)) < 1e-6,
    `${depthAt(-0.05)}, ${depthAt(-100)}`)
  check('and depth falls with distance', depthAt(-1) > depthAt(-10) && depthAt(-10) > depthAt(-50))

  const radius = 1
  const maxHeight = 0.06
  let inside = true
  let worst = 0
  for (const sun of [[0.3, 0.8, 0.5], [0, 1, 0], [0, -1, 0], [1, 0, 0], [-0.6, -0.2, 0.77]] as [number, number, number][]) {
    const len = Math.hypot(...sun)
    const m = sunShadowMatrix([sun[0] / len, sun[1] / len, sun[2] / len], radius, maxHeight)
    for (let i = 0; i < 200; i += 1) {
      const a = (i * 2.399963) % (Math.PI * 2)
      const z = 1 - (2 * (i + 0.5)) / 200
      const r = Math.sqrt(1 - z * z) * (radius + maxHeight)
      const v = [Math.cos(a) * r, Math.sin(a) * r, z * (radius + maxHeight)]
      const x = m[0]! * v[0]! + m[4]! * v[1]! + m[8]! * v[2]! + m[12]!
      const y = m[1]! * v[0]! + m[5]! * v[1]! + m[9]! * v[2]! + m[13]!
      const d = m[2]! * v[0]! + m[6]! * v[1]! + m[10]! * v[2]! + m[14]!
      worst = Math.max(worst, Math.abs(x), Math.abs(y))
      inside &&= Math.abs(x) <= 1 && Math.abs(y) <= 1 && d >= 0 && d <= 1
    }
  }
  check('the shadow map holds the whole planet and its peaks from any sun, the pole included',
    inside && worst > 0.9, `widest at ${worst.toFixed(3)} of the map`)

  const display: [number, number, number] = [0.04, 0.05, 0.09]
  const linear = linearClear(display)
  check('the linear clear colour comes back out of the exposure curve as the game\'s background',
    linear.every((c, i) => Math.abs(1 - Math.exp(-1.35 * c) - display[i]!) < 1e-9))
}

// --- the sun ------------------------------------------------------------------------------

{
  const unit = (v: number[]) => Math.abs(Math.hypot(...v) - 1) < 1e-9
  const eye: [number, number, number] = [0.5, 1.2, 2.8]
  const follow = followSunDirection(eye)
  const toEye = (() => { const l = Math.hypot(...eye); return eye.map((c) => c / l) })()
  check('the following sun is a unit vector on the viewer\'s side of the planet',
    unit(follow) && follow[0] * toEye[0]! + follow[1] * toEye[1]! + follow[2] * toEye[2]! > 0.4)
  const same = (a: number[], b: number[]) => a.every((c, i) => Math.abs(c - b[i]!) < 1e-9)
  check('the turning sun stays a unit vector all day, and is back where it began a day later',
    [0, 0.13, 0.25, 0.5, 0.77, 0.999].every((f) => unit(turnSun(follow, f))) && same(turnSun(follow, 1), follow) &&
      same(turnSun(follow, 0), follow))
  const along = (v: number[]) => v[0]! * SPIN_AXIS[0] + v[1]! * SPIN_AXIS[1] + v[2]! * SPIN_AXIS[2]
  check('it turns about the planet\'s axis: its height over the equator never changes',
    [0.1, 0.4, 0.8].every((f) => Math.abs(along(turnSun(follow, f)) - along(follow)) < 1e-9))
  const overPole = dayStart(SPIN_AXIS)
  check('a sun over the pole is brought down far enough that the day has a night',
    unit(overPole) && Math.abs(along(overPole)) < 0.6 && same(dayStart(follow), follow))
  const sun = createSun()
  const press = (codes: string[]) => ({ keys: new Set<string>(), pressed: new Set(codes) }) as unknown as InputSnapshot
  sun.update(16, press([]), eye)
  check('the sun follows the camera until N is pressed', sun.mode === 'follow' && sun.dayFraction === null)
  const before = sun.direction
  sun.update(0, press(['KeyN']), eye)
  check('N turns the day on, without the sun jumping',
    sun.mode === 'cycle' && before.every((c, i) => Math.abs(c - sun.direction[i]!) < 1e-9))
  const start = sun.dayFraction!
  sun.update(DAY_SECONDS * 250, press([]), eye)
  check('and the day turns: a quarter of it passes in a quarter of DAY_SECONDS',
    Math.abs(((sun.dayFraction! - start + 1) % 1) - 0.25) < 1e-9)
  sun.update(0, press(['KeyN']), eye)
  check('N again puts the sun back with the camera', sun.mode === 'follow')
}

// --- spell landings, as the renderer hears of them ---------------------------------------

{
  const casting = new Map<number, SpellCast | null>()
  const ends = new Map<number, SpellEnd>()
  const source: SpellEventSource = {
    spellCasting: (tribe) => casting.get(tribe) ?? null,
    lastSpellEnd: (tribe) => ends.get(tribe) ?? { count: 0, spell: Spell.blast, result: SpellResult.ok },
  }
  const events = createSpellEvents(source, [0, 1])
  const target: [number, number, number] = [0, 0, 1]
  casting.set(0, { spell: Spell.blast, progress: 0.4, target, radius: 0.08 })
  check('nothing lands while a cast is under way', events.poll().length === 0)
  casting.set(0, null)
  ends.set(0, { count: 1, spell: Spell.blast, result: SpellResult.ok })
  const landed = events.poll()
  check('a cast that ends well lands where it was aimed, once',
    landed.length === 1 && landed[0]!.spell === Spell.blast && landed[0]!.target === target &&
      landed[0]!.radius === 0.08 && events.poll().length === 0)
  casting.set(1, { spell: Spell.swamp, progress: 0.9, target, radius: 0.1 })
  events.poll()
  casting.set(1, null)
  ends.set(1, { count: 1, spell: Spell.swamp, result: SpellResult.cancelled })
  check('one cut short lands nothing', events.poll().length === 0)
  casting.set(0, { spell: Spell.flatten, progress: 0.9, target: [1, 0, 0], radius: 0.05 })
  events.poll()
  ends.set(0, { count: 2, spell: Spell.flatten, result: SpellResult.ok })
  casting.set(0, { spell: Spell.blast, progress: 0.01, target, radius: 0.08 })
  const both = events.poll()
  check('a cast that lands as the next begins goes where it was aimed, not where the next is',
    both.length === 1 && both[0]!.spell === Spell.flatten && both[0]!.target[0] === 1)
}

// --- normals left to the GPU ---------------------------------------------------------------

{
  const mesh = createPlanetMesh({ resolution: 6, radius: 1 })
  consumeDirtyRange(mesh)
  mesh.normalsOnGpu = true
  const normalsBefore = Array.from({ length: mesh.vertexCount }, (_, v) => mesh.vertexData.slice(v * VERTEX_FLOATS + 3, v * VERTEX_FLOATS + 6))
  const moved = 20
  mesh.heights[moved] = 0.2
  refreshVertices(mesh, [moved])
  const range = consumeDirtyRange(mesh)
  const untouched = normalsBefore.every((n, v) => n.every((c, i) => c === mesh.vertexData[v * VERTEX_FLOATS + 3 + i]))
  // Every vertex the CPU would have given a new normal must be in the range the GPU recomputes.
  const reference = createPlanetMesh({ resolution: 6, radius: 1 })
  consumeDirtyRange(reference)
  reference.heights[moved] = 0.2
  refreshVertices(reference, [moved])
  const cpuRange = consumeDirtyRange(reference)
  check('with normals on the GPU the CPU moves the vertex but leaves every normal alone', untouched &&
    mesh.vertexData[moved * VERTEX_FLOATS]! !== normalsBefore[0]![0])
  check('and marks dirty every vertex whose normal the CPU would have changed',
    range !== null && cpuRange !== null && range.min <= cpuRange.min && range.max >= cpuRange.max,
    `${range?.min}..${range?.max} covers ${cpuRange?.min}..${cpuRange?.max}`)
}

// --- what the GPU culls -----------------------------------------------------------------

{
  // The shaders' own copies of the layouts and the numbers.
  const words = (struct: string, name: string) => {
    const size: Record<string, number> = { f32: 1, u32: 1, vec3f: 3, vec4f: 4, vec4u: 4, 'array<vec4f, 5>': 20 }
    const body = new RegExp(`struct ${name} \\{([\\s\\S]*?)\\n\\}`).exec(struct)?.[1] ?? ''
    return [...withoutComments(body).matchAll(/(\w+):\s*([^\n]+),/g)].map(([, field, type]) => ({ field, size: size[type!] ?? NaN }))
  }
  const sum = (fields: { size: number }[]) => fields.reduce((total, { size }) => total + size, 0)
  const cull = read('src/engine/shaders/lib/cull.wgsl')
  const patch = read('src/engine/shaders/lib/patch.wgsl')
  const things = read('src/engine/shaders/cull_instances.wgsl')
  const terrain = read('src/engine/shaders/cull_terrain.wgsl')
  check('CULL_FLOATS matches struct CullView', sum(words(cull, 'CullView')) === CULL_FLOATS &&
    CULL.eye === 20 && CULL.sun === 24 && CULL.lens === 28)
  check('PATCH_WORDS matches struct Patch', sum(words(patch, 'Patch')) === PATCH_WORDS &&
    words(patch, 'Patch').map(({ field }) => field).join() === Object.keys(PATCH).join())
  check('KIND_WORDS and KIND_COUNT match the instance cull', sum(words(things, 'Kind')) === KIND_WORDS && KIND_WORDS % 4 === 0 &&
    things.includes(`const KINDS: u32 = ${KIND_COUNT}u;`))
  check('the shaders switch detail at the sizes culling.ts says',
    things.includes(`const FAR_PIXELS: f32 = ${FAR_PIXELS.toFixed(1)};`) && terrain.includes(`const QUAD_PIXELS: f32 = ${QUAD_PIXELS.toFixed(1)};`))
  check('the index pass has an invocation for every quad of a patch',
    read('src/engine/shaders/terrain_indices.wgsl').includes(`@workgroup_size(${PATCH_QUADS ** 2})`))
}

{
  // How large the shaders draw things, which the spheres they are tested as
  // have to hold.
  const looks = [...read('src/engine/shaders/hut.wgsl').matchAll(/return KindLook\(([\d.]+), ([\d.]+),/g)]
  check('no kind of hut is drawn larger than it is culled as', looks.length === 6 &&
    Math.max(...looks.map(([, width]) => Number(width))) === HUT_STRETCH[0] &&
    Math.max(...looks.map(([, , height]) => Number(height))) === HUT_STRETCH[1])
  const follower = read('src/engine/shaders/follower.wgsl')
  const [girth, preacher, stature] = [
    /let girth = mix\([^\n]*, ([\d.]+), shaman\)/.exec(follower)?.[1],
    /mix\(1\.0 \+ ([\d.]+) \* preacher/.exec(follower)?.[1],
    /\* preacher, ([\d.]+), shaman\), 1\.0, part == PART_RING/.exec(follower)?.[1],
  ].map(Number)
  check('nor any follower: the shaman is the largest', girth === FOLLOWER_STRETCH[0] && stature === FOLLOWER_STRETCH[1] &&
    1 + preacher! < stature)
  check('and a boat rides the swell no further than that allows for',
    Number(/let bob = ([\d.]+) \* frame\.params\.x/.exec(read('src/engine/shaders/boat.wgsl'))?.[1]) === BOAT_BOB)
  const bound = [...composedShaders].map(([, code]) => withoutComments(code).match(/var<storage/g)?.length ?? 0)
  check('no shader has more storage buffers bound than the device is asked for',
    read('src/engine/renderer.ts').includes(`const STORAGE_BUFFERS = ${Math.max(...bound)}\n`), `${Math.max(...bound)}`)
}

// A world with hills and seas, and a camera over it.
const RADIUS = 1
const SEA = 1.002
const world = (resolution: number) => {
  const mesh = createPlanetMesh({ resolution, radius: RADIUS })
  applyHeightField(mesh, (x, y, z) => Math.max(0, 0.05 * Math.sin(5 * x + 1) * Math.cos(4 * y) + 0.03 * Math.sin(9 * z)))
  return mesh
}
const FOV = Math.PI / 4
const lookFrom = (direction: Vec3, distance: number, resolution: number, options: { pixels?: number; enabled?: boolean } = {}) => {
  const length = Math.hypot(...direction)
  const eye = direction.map((c) => (c / length) * distance) as Vec3
  const viewProj = mat4Multiply(mat4PerspectiveReversedZ(FOV, 4 / 3, 0.05, 100), mat4LookAt(eye, [0, 0, 0], [0, 1, 0]))
  const view = writeCullView({
    viewProj,
    eye,
    fovY: FOV,
    pixels: options.pixels ?? 768,
    sun: [0.6, 0.48, 0.64],
    stepAlpha: 1,
    planetRadius: RADIUS,
    resolution,
    coarsest: terrainLevels(resolution),
    enabled: options.enabled ?? true,
  })
  return { eye, viewProj, view }
}
// Whether a point is really in sight, worked out the long way: on screen, and
// with nothing of a ball the size of the planet's lowest ground in between.
const inSight = ({ eye, viewProj }: { eye: Vec3; viewProj: Float32Array }, p: Vec3, ball: number) => {
  const clip = [0, 1, 2, 3].map((r) => viewProj[r]! * p[0] + viewProj[4 + r]! * p[1] + viewProj[8 + r]! * p[2] + viewProj[12 + r]!)
  if (Math.abs(clip[0]!) > clip[3]! || Math.abs(clip[1]!) > clip[3]! || clip[2]! > clip[3]!) return false
  const ray = p.map((c, i) => c - eye[i]!) as Vec3
  const a = ray.reduce((s, c) => s + c * c, 0)
  const b = ray.reduce((s, c, i) => s + c * eye[i]!, 0)
  const near = Math.min(1, Math.max(0, -b / a))
  return Math.hypot(...eye.map((c, i) => c + ray[i]! * near)) >= ball
}
const DIRECTIONS: Vec3[] = [[0, 0, 1], [1, 0.4, 0.2], [-0.5, 0.9, 0.3], [0.1, -1, 0.2], [-0.7, -0.6, -0.7]]

for (const resolution of [24, 60, 96]) {
  const mesh = world(resolution)
  const patches = createPatches(mesh)
  updatePatchBounds(patches, mesh, SEA, { min: 0, max: mesh.vertexCount - 1 })
  const { floats, words: ints, count } = patches
  const field = (patch: number, at: number) => ints[patch * PATCH_WORDS + at]!
  const all = Array.from({ length: count }, (_, patch) => patch)
  const centre = (patch: number) =>
    [0, 1, 2].map((axis) => floats[patch * PATCH_WORDS + PATCH.centre + axis]!) as Vec3
  const reach = (patch: number) => floats[patch * PATCH_WORDS + PATCH.reach]!
  const vertices = (patch: number) => {
    const out: number[] = []
    for (let y = 0; y <= field(patch, PATCH.height); y += 1) {
      for (let x = 0; x <= field(patch, PATCH.width); x += 1) {
        out.push(field(patch, PATCH.origin) + y * (resolution + 1) + x)
      }
    }
    return out
  }
  const ground = (vertex: number) => [0, 1, 2].map((axis) => mesh.vertexData[vertex * VERTEX_FLOATS + axis]!) as Vec3
  const sea = (vertex: number) => [0, 1, 2].map((axis) => mesh.directions[vertex * 3 + axis]! * SEA) as Vec3
  const apart = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

  check(`${resolution}: setup: the world has hills and seas`, mesh.heights.some((h) => h > 0.05) &&
    mesh.heights.filter((h) => h === 0).length > mesh.vertexCount / 5)
  const quads = all.reduce((sum, patch) => sum + field(patch, PATCH.width) * field(patch, PATCH.height), 0)
  check(`${resolution}: the patches cover every quad once`, quads * 2 === mesh.triangleCount, `${count} patches`)
  check(`${resolution}: each patch has a neighbour across every edge, who has it as one`,
    all.every((patch) => [0, 1, 2, 3].every((edge) => {
      const other = field(patch, PATCH.neighbours + edge)
      return other !== patch && [0, 1, 2, 3].some((back) => field(other, PATCH.neighbours + back) === patch)
    })) || resolution % PATCH_QUADS !== 0)
  check(`${resolution}: a patch's sphere holds all its ground, and the sea where there is any`,
    all.every((patch) => vertices(patch).every((vertex) => apart(ground(vertex), centre(patch)) <= reach(patch) &&
      ((field(patch, PATCH.flags) & PATCH_WET) === 0 || apart(sea(vertex), centre(patch)) <= reach(patch)))))
  check(`${resolution}: and every patch with ground at the waterline draws the sea`,
    all.every((patch) => ((field(patch, PATCH.flags) & PATCH_WET) !== 0) === vertices(patch).some((vertex) => mesh.heights[vertex] === 0)))

  // Drawn and culled, from close, the opening distance and far.
  for (const distance of [1.9, 3, 8]) {
    let drawn = 0
    let shadowed = 0
    let lost = 0
    for (const direction of DIRECTIONS) {
      const camera = lookFrom(direction, distance, resolution)
      const { view } = camera
      for (const patch of all) {
        const shown = cameraSees(view, ...centre(patch), reach(patch))
        drawn += shown ? 1 : 0
        shadowed += sunSees(view, ...centre(patch), reach(patch)) ? 1 : 0
        if (!shown && vertices(patch).some((vertex) => inSight(camera, ground(vertex), RADIUS) || inSight(camera, sea(vertex), RADIUS))) {
          lost += 1
        }
      }
    }
    const total = count * DIRECTIONS.length
    check(`${resolution}: from ${distance} radii no patch in sight is culled`, lost === 0, `${lost} lost`)
    check(`${resolution}: and a good part of the planet is`, drawn > 0 && drawn < total * (resolution === 24 ? 0.85 : 0.75) && shadowed < total,
      `${drawn} drawn, ${total - drawn} culled of ${total}; ${shadowed} in the shadow map`)
  }

  // Editing one vertex measures its own patches again, and only them.
  const edited = 7 * (resolution + 1) + 5
  mesh.heights[edited] = 0.3
  refreshVertices(mesh, [edited])
  const measured = updatePatchBounds(patches, mesh, SEA, { min: edited, max: edited })
  const again = createPatches(mesh)
  updatePatchBounds(again, mesh, SEA, { min: 0, max: mesh.vertexCount - 1 })
  check(`${resolution}: an edit measures its patches again, and leaves them as if all had been`,
    measured !== null && measured.last - measured.first < count / 4 && ints.every((word, i) => word === again.words[i]),
    `patches ${measured?.first}..${measured?.last}`)
}

{
  check('the default planet has one level of detail, and is always drawn whole',
    terrainLevels(24) === 0 && terrainLevels(COARSEST_RESOLUTION) === 0 && terrainLevels(8) === 0)
  check('larger ones have more, none coarser than the default planet',
    [48, 64, 96, 160, 192].map(terrainLevels).join() === '1,1,2,2,3')
  check('a planet not cut evenly has one, since its edges could not meet', terrainLevels(60) === 0)

  const levels = (distance: number, pixels: number, enabled = true) => {
    const { view } = lookFrom([0, 0, 1], distance, 96, { pixels, enabled })
    return patchLevel(view, 0, 0, 1, 0.05)
  }
  check('detail falls with distance and rises with the screen',
    levels(2, 768) === 0 && levels(20, 768) === 2 && levels(20, 768) >= levels(20, 2160) && levels(8, 2160) === 0)
  check('and with culling off everything is drawn in full', levels(20, 768, false) === 0 &&
    cameraSees(lookFrom([0, 0, 1], 3, 96, { enabled: false }).view, 0, 0, -1, 0.01))

  // The air's sphere: closed, whatever the level.
  const mesh = createPlanetMesh({ resolution: 96, radius: 1 })
  const closed = (indices: Uint32Array) => {
    const edges = new Set<string>()
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => mesh.weldIds[indices[i + k]!]!)
      edges.add(`${a},${b}`).add(`${b},${c}`).add(`${c},${a}`)
    }
    return edges.size === indices.length && [...edges].every((edge) => edges.has(edge.split(',').reverse().join()))
  }
  const coarse = sphereIndices(mesh, 2)
  check('the air is drawn over a coarser sphere, with no holes', coarse.length === mesh.indices.length / 16 && closed(coarse) &&
    sphereIndices(mesh, 0) === mesh.indices)
}

{
  // Followers all over the planet, tested as the GPU tests them.
  const reach = 0.04
  const crowd = Array.from({ length: 1024 }, (_, i): Vec3 => {
    const y = 1 - (2 * (i + 0.5)) / 1024
    const ring = Math.sqrt(1 - y * y)
    return [ring * Math.cos(i * 2.399963), y, ring * Math.sin(i * 2.399963)]
  })
  for (const distance of [1.9, 3, 8]) {
    const camera = lookFrom([0.3, 0.5, 0.8], distance, 96)
    const drawn = crowd.filter((p) => cameraSees(camera.view, ...p, reach))
    const lost = crowd.filter((p) => !cameraSees(camera.view, ...p, reach) &&
      // Its feet, and as far up as it goes.
      [1, 1 + reach].some((up) => inSight(camera, p.map((c) => c * up) as Vec3, RADIUS)))
    const far = drawn.filter((p) => pixelsAcross(camera.view, ...p, 0.02) < FAR_PIXELS)
    check(`from ${distance} radii no follower in sight is culled, and half of them are`,
      lost.length === 0 && drawn.length > 0 && drawn.length < crowd.length * 0.65,
      `${drawn.length} drawn (${far.length} from the far mesh), ${crowd.length - drawn.length} culled`)
  }
  const { view } = lookFrom([0, 0, 1], 3, 96)
  const lit = crowd.filter((p) => sunSees(view, ...p, reach))
  check('one in the planet\'s own shadow is left out of the shadow map', lit.length < crowd.length &&
    crowd.every((p) => sunSees(view, ...p, reach) || p[0] * 0.6 + p[1] * 0.48 + p[2] * 0.64 < 0),
    `${lit.length} of ${crowd.length} cast one`)
}

{
  // The far mesh: the same vertices, fewer triangles, the same size.
  const mesh = createFollowerMesh({ height: 1, radius: 0.4 })
  const cell = 1 / 4
  const coarse = coarseIndices(mesh, cell, new Set([FOLLOWER_PART_RING]))
  const at = (vertex: number, axis: number) => mesh.vertexData[vertex * MESH_VERTEX_FLOATS + axis]!
  const top = (vertices: Iterable<number>) => Math.max(...[...vertices].filter((v) => at(v, 6) === 0).map((v) => at(v, 1)))
  const every = Array.from({ length: mesh.vertexCount }, (_, vertex) => vertex)
  const ring = (vertices: Iterable<number>) => [...vertices].filter((v) => at(v, 6) === FOLLOWER_PART_RING).length
  check('a coarse mesh is fewer of the same triangles\' vertices', coarse.length % 3 === 0 && coarse.length < mesh.vertexCount * 0.75 &&
    coarse.every((vertex) => vertex < mesh.vertexCount), `${coarse.length / 3} of ${mesh.triangleCount} triangles`)
  check('as tall to within a cell, with the selection ring whole', Math.abs(top(coarse) - top(every)) <= cell && ring(coarse) === ring(every))
}

{
  // One buffer for everything and one draw a list, with and without the feature.
  Object.assign(globalThis, {
    GPUBufferUsage: { VERTEX: 1, COPY_DST: 2, UNIFORM: 4, INDEX: 8, STORAGE: 16, INDIRECT: 32, COPY_SRC: 64 },
    GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
  })
  type Fake = { label: string; bytes: Uint8Array }
  const setUp = (indirectFirstInstance: boolean) => {
    const buffers = new Map<string, Fake>()
    const device = {
      createBuffer: ({ label, size }: { label: string; size: number }) => {
        const made = { label, bytes: new Uint8Array(size) }
        buffers.set(label, made)
        return made
      },
      createBindGroup: () => ({}),
      queue: {
        writeBuffer(buffer: Fake, offset: number, data: Float32Array | Uint32Array, from = 0, size = data.length - from) {
          buffer.bytes.set(new Uint8Array(data.buffer, data.byteOffset + from * 4, size * 4), offset)
        },
      },
    }
    const factory = {
      device,
      material: ({ label }: { label: string }) => ({ pipeline: label, shadowPipeline: `${label}-shadow`, materialLayout: {} }),
      compute: (_: string, __: string, entry: string) => ({ pipeline: entry, layouts: [{}, {}] }),
    } as unknown as PipelineFactory
    const pawn = createFollowerMesh({ height: 0.02, radius: 0.008 })
    const tree = createTreeMesh({ height: 0.04, radius: 0.02 })
    const kind = (label: string, mesh: InstancedKind['mesh'], rowFloats: number, capacity: number): InstancedKind =>
      ({ label, code: '', mesh, height: 0.02, reach: meshReach(mesh), rowFloats, capacity })
    const kinds = [kind('a', pawn, 14, 100), kind('b', tree, 8, 50), kind('c', tree, 9, 20), kind('d', tree, 16, 10)]
    const made = createInstances(factory, kinds, { indirectFirstInstance })
    const calls: { pipeline: string; list: number; draw: number }[] = []
    let pipeline = ''
    let list = -1
    let binds = 0
    const pass = {
      setPipeline: (next: string) => { pipeline = next },
      setBindGroup() {},
      setIndexBuffer() {},
      setVertexBuffer(slot: number, _: Fake, offset = 0) {
        if (slot === 1) { list = offset / 4; binds += 1 }
      },
      drawIndexedIndirect: (_: Fake, offset: number) => calls.push({ pipeline, list, draw: offset / 20 }),
    } as unknown as GPURenderPassEncoder
    made.begin([70, 40, 0, 3])
    made.draw(pass, 'scene')
    const scene = calls.splice(0)
    const sceneBinds = binds
    made.draw(pass, 'shadow')
    const args = new Uint32Array(buffers.get('instance-draws')!.bytes.buffer)
    return { made, kinds, buffers, scene, sceneBinds, shadow: calls, args }
  }
  const withFeature = setUp(true)
  const without = setUp(false)
  const firstInstance = ({ args }: typeof withFeature) => Array.from({ length: KIND_COUNT * 3 }, (_, draw) => args[draw * 5 + 4]!)
  check('every kind\'s rows are in one storage buffer', withFeature.buffers.get('instances')!.bytes.length === instanceBytes(withFeature.kinds) &&
    instanceBytes(withFeature.kinds) === (100 * 14 + 50 * 8 + 20 * 9 + 10 * 16) * 4)
  check('a frame starts with nothing drawn: the GPU counts from there',
    withFeature.args.every((word, i) => i % 5 !== 1 || word === 0) && withFeature.args.every((word, i) => i % 5 !== 0 || word > 0))
  check('with indirect-first-instance the list is bound once, and each draw says where its own begins',
    withFeature.sceneBinds === 1 && withFeature.scene.every(({ list }) => list === 0) &&
      firstInstance(withFeature).join() === '0,100,200,300,350,400,450,470,490,510,520,530', firstInstance(withFeature).join())
  check('without it no draw does, and the list is bound at the same places instead',
    firstInstance(without).every((first) => first === 0) && without.scene.length === withFeature.scene.length &&
      [...without.scene, ...without.shadow].every(({ list, draw }) => list === firstInstance(withFeature)[draw]),
    without.scene.map(({ list }) => list).join())
  check('a kind with nobody in it is not drawn', withFeature.scene.every(({ pipeline }) => pipeline !== 'c') &&
    withFeature.shadow.map(({ pipeline }) => pipeline).join() === 'a-shadow,b-shadow,d-shadow')

  withFeature.args[1 * 5 + 1] = 30
  const [counts] = withFeature.made.counts.read(withFeature.args.buffer as ArrayBuffer)
  check('and what the GPU counted can be read back: drawn against uploaded', counts!.rows === 70 && counts!.near === 30 &&
    counts!.triangles * 7 === counts!.allTriangles * 3, `${counts!.near} of ${counts!.rows}`)
}

// --- the renderer's source, for what only shows on screen ------------------------

const renderer = rendererSource()
const materials = read('src/engine/materials.ts')
const context = read('src/engine/webgpu.ts')

check('the shaders are files, not strings inside the renderer',
  !/\/\*\s*wgsl\s*\*\//.test(renderer) &&
    ['planet', 'follower', 'hut', 'tree', 'water', 'atmosphere', 'composite'].every((name) =>
      new RegExp(`shaders/${name}\\.wgsl'`).test(renderer)))
check('render pipelines come from the material factory, not hand-built in the renderer',
  (withoutComments(renderer).match(/createRenderPipeline\(/g)?.length ?? 0) === 1,
  'only the composite, which draws to the screen rather than the scene')
check('every scene pipeline is multisampled', /multisample:\s*\{\s*count:\s*SAMPLE_COUNT\s*\}/.test(withoutComments(materials)) &&
  (withoutComments(materials).match(/fragment:/g)?.length ?? 0) === 1)
check('what can be seen is worked out before anything is drawn, and timed',
  /TIMED_PASSES = \['cull', 'terrain', 'compute', 'shadow', 'scene', 'post'\]/.test(renderer) &&
    renderer.indexOf("label: 'cull', ...timed('cull')") > 0 &&
    renderer.indexOf("label: 'cull', ...timed('cull')") < renderer.indexOf("label: 'terrain', ...timed('terrain')") &&
    renderer.indexOf("label: 'terrain', ...timed('terrain')") < renderer.indexOf("...timed('shadow')"))
check('the sample count is 4', /export const SAMPLE_COUNT = 4\b/.test(materials))
check('colour and depth targets are multisampled to match',
  (withoutComments(renderer).match(/sampleCount:\s*SAMPLE_COUNT/g)?.length ?? 0) === 2)
check('the scene is linear float, resolved before the composite reads it',
  /SCENE_FORMAT: GPUTextureFormat = 'rgba16float'/.test(materials) &&
    /resolveTarget:\s*frameTargets\.resolveView/.test(withoutComments(renderer)))
check('depth is depth32float with reversed Z: cleared to 0, tested greater',
  /DEPTH_FORMAT: GPUTextureFormat = 'depth32float'/.test(materials) && /SCENE_DEPTH_CLEAR = 0\b/.test(materials) &&
    /SCENE_DEPTH_COMPARE: GPUCompareFunction = 'greater'/.test(materials) &&
    /mat4PerspectiveReversedZ\(/.test(renderer))

const configure = withoutComments(context)
check('the canvas is opaque', /alphaMode:\s*'opaque'/.test(configure) && !/premultiplied/.test(configure))
check('the canvas explicitly uses sRGB', /colorSpace:\s*'srgb'/.test(configure))
check('the canvas context gets no tone mapping of its own',
  !/toneMapping/.test(configure) && !/toneMapping/.test(withoutComments(renderer)))
check('optional features are requested only from the plan',
  /requiredFeatures:\s*featurePlan\.requiredFeatures/.test(configure))

finish('gpu')
