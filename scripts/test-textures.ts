/**
 * The terrain textures without a GPU: the shipped KTX2 files, the real Basis
 * transcoder (the very wasm the game downloads) run in Node on them, the format
 * chosen for every combination of device features, the layout of every mip, the
 * art against its generator, the manifest and the credits, how the bundle report
 * sorts the transcoder, and the encoder's command line. `npm run check:webgpu`
 * covers what needs a GPU (the shaders, and that the planet looks different
 * with the textures on).
 *
 * Run: npm run test:textures
 */
import { createRequire } from 'node:module'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { MANIFEST, TERRAIN_TEXTURE_KEYS } from '../src/assets/manifest.ts'
import { BASIS_TARGET, chooseFamily, isKtx2, levelLayout, targetFor, type TextureFamily } from '../src/assets/ktx2.ts'
import { planFeatures, type GpuFeatures } from '../src/engine/webgpu.ts'
import { transcodeLayers, TerrainTextureError } from '../src/engine/terrainTextures.ts'
import type { TranscodedTexture, Transcoder } from '../src/assets/basis.ts'
import { categorize } from './bundle-size.mjs'
import { scanAssets } from './assets-index.mjs'
import { drawTile, TERRAIN_LAYERS, TILE_SIZE } from './terrain-art.mjs'
import { textureArgs, TEXTURE_MODES, GLTF_TRANSFORM_VERSION } from './optimize-models.mjs'
import { check, finish } from './lib/check.ts'
import { rendererSource } from './app-sources.ts'

// The transcoder is an Emscripten module that, under Node, asks for `require`.
;(globalThis as { require?: NodeRequire; __dirname?: string }).require = createRequire(import.meta.url)
;(globalThis as { __dirname?: string }).__dirname = new URL('../src/assets/basis', import.meta.url).pathname
const { createTranscoder, transcodeKtx2, Ktx2Error } = await import('../src/assets/basis.ts')

const root = new URL('../', import.meta.url)
const read = (path: string) => new Uint8Array(readFileSync(new URL(path, root)))
const files = TERRAIN_LAYERS.map((name) => read(`public/textures/${name}.ktx2`))

// --- which format, for which device -----------------------------------------------------------------

{
  const features = (names: string[]): GpuFeatures => planFeatures(names).enabled
  const cases: [string[], TextureFamily][] = [
    [[], 'rgba8'],
    [['texture-compression-etc2'], 'etc2'],
    [['texture-compression-bc'], 'bc7'],
    [['texture-compression-astc'], 'astc'],
    [['texture-compression-bc', 'texture-compression-etc2'], 'bc7'],
    [['texture-compression-astc', 'texture-compression-etc2'], 'astc'],
    [['texture-compression-bc', 'texture-compression-astc', 'texture-compression-etc2'], 'astc'],
  ]
  for (const [names, expected] of cases) {
    const got = chooseFamily(features(names))
    check(`a device with ${names.join(' + ') || 'no texture compression'} gets ${expected}`, got === expected, got)
  }
  check('withholding every feature (?features=none) gives the RGBA8 fallback even on an adapter that has them all',
    chooseFamily(planFeatures(
      ['texture-compression-bc', 'texture-compression-astc', 'texture-compression-etc2'],
      ['texture-compression-bc', 'texture-compression-astc', 'texture-compression-etc2'],
    ).enabled) === 'rgba8')

  const t = (family: TextureFamily, alpha = false) => targetFor(family, alpha)
  check('the GPU formats and block sizes are the ones WebGPU names',
    t('bc7').gpu === 'bc7-rgba-unorm-srgb' && t('bc7').blockBytes === 16 && t('astc').gpu === 'astc-4x4-unorm-srgb' &&
      t('etc2').gpu === 'etc2-rgb8unorm-srgb' && t('etc2').blockBytes === 8 && t('etc2', true).gpu === 'etc2-rgba8unorm-srgb' &&
      t('rgba8').gpu === 'rgba8unorm-srgb' && t('rgba8').blockSize === 1)
  check('and the transcoder targets are basis_universal\'s numbers',
    t('bc7').basis === BASIS_TARGET.bc7Opaque && t('bc7', true).basis === BASIS_TARGET.bc7Alpha && t('astc').basis === 10 &&
      t('etc2').basis === 0 && t('etc2', true).basis === 1 && t('rgba8').basis === 13)
  check('every colour format is sRGB, because these are colours', (['bc7', 'astc', 'etc2', 'rgba8'] as const).every((f) => t(f).gpu.endsWith('-srgb')))
  const l = levelLayout(t('bc7'), 512, 512)
  const tiny = levelLayout(t('bc7'), 1, 1)
  check('a mip layout is whole blocks: 512 is 128 blocks across, and 1x1 still takes one 4x4 block',
    l.bytesPerRow === 128 * 16 && l.rows === 128 && l.bytes === 128 * 128 * 16 && tiny.bytes === 16 && tiny.copyWidth === 4 && tiny.copyHeight === 4)
  check('RGBA8 is four bytes a texel with no padding', levelLayout(t('rgba8'), 3, 5).bytes === 60 && levelLayout(t('rgba8'), 3, 5).copyWidth === 3)
}

// --- the shipped files, through the real transcoder --------------------------------------------------

const transcoder = await createTranscoder(read('src/assets/basis/basis_transcoder.wasm'))
const decoded = new Map<TextureFamily, TranscodedTexture[]>()
{
  check('all four layers are KTX2 files', files.every(isKtx2))
  const families: TextureFamily[] = ['bc7', 'astc', 'etc2', 'rgba8']
  for (const family of families) {
    const started = performance.now()
    const layers = files.map((file) => transcoder.transcode(file, family))
    decoded.set(family, layers)
    const bytes = layers.reduce((n, layer) => n + layer.levels.reduce((m, level) => m + level.data.length, 0), 0)
    const first = layers[0]!
    check(`${family}: four ${first.width}x${first.height} layers with ${first.levels.length} mips, as ${first.target.gpu}`,
      first.width === TILE_SIZE && first.height === TILE_SIZE && first.levels.length === Math.log2(TILE_SIZE) + 1 &&
        layers.every((layer) => layer.target.gpu === first.target.gpu && layer.levels.length === first.levels.length),
      `${(bytes / 1024).toFixed(0)} KiB on the GPU, transcoded in ${(performance.now() - started).toFixed(0)} ms`)
    check(`${family}: every mip is exactly the bytes its layout says (the upload relies on it)`,
      layers.every((layer) => layer.levels.every((level) => level.data.length === levelLayout(layer.target, level.width, level.height).bytes)))
    check(`${family}: and the mip chain halves down to 1x1`,
      first.levels.every((level, i) => level.width === Math.max(1, TILE_SIZE >> i) && level.height === Math.max(1, TILE_SIZE >> i)))
  }
  check('the files are Basis ETC1S (the small mode), alpha-free', decoded.get('rgba8')!.every((layer) => layer.encoding === 'etc1s' && !layer.hasAlpha))
  const sizes = files.map((file) => file.length)
  const total = sizes.reduce((a, b) => a + b, 0)
  check('four textures total well under the 2,000,000 byte media budget with room left for everything else', total < 400_000, `${total} bytes`)

  // The picture: the RGBA8 transcode of each layer averages to the colour its
  // generator drew. ETC1S is lossy, so compare means, not pixels.
  const rgba = decoded.get('rgba8')!
  TERRAIN_LAYERS.forEach((name: string, index: number) => {
    const source = drawTile(name)
    const level = rgba[index]!.levels[0]!.data
    const mean = (pixels: ArrayLike<number>) => {
      const sum = [0, 0, 0]
      for (let i = 0; i < pixels.length; i += 4) for (let c = 0; c < 3; c += 1) sum[c]! += pixels[i + c]!
      return sum.map((v) => v / (pixels.length / 4))
    }
    const a = mean(source)
    const b = mean(level)
    const worst = Math.max(...a.map((v, c) => Math.abs(v - b[c]!)))
    check(`${name} transcodes to the tile its generator draws (mean colour within 4 of 255)`, worst < 4, `${a.map((v) => v.toFixed(0)).join(',')} vs ${b.map((v) => v.toFixed(0)).join(',')}`)
  })
  // The tiles differ from one another, or the splat would be a flat colour.
  const means = rgba.map((layer) => layer.levels[layer.levels.length - 1]!.data.slice(0, 3).join(','))
  check('the four layers are four different colours', new Set(means).size === 4, means.join(' | '))
  check('every layer\'s alpha is opaque', rgba.every((layer) => layer.levels[0]!.data.every((v, i) => i % 4 !== 3 || v === 255)))

  const bad = (what: string, run: () => unknown) => {
    let message = ''
    try {
      run()
    } catch (error) {
      message = error instanceof Ktx2Error ? error.message : `not a Ktx2Error: ${String(error)}`
    }
    check(`the transcoder refuses ${what}`, message !== '' && !message.startsWith('not a Ktx2Error'), message)
  }
  bad('bytes that are not a KTX2 file', () => transcoder.transcode(new Uint8Array(200), 'bc7'))
  bad('a truncated KTX2 file', () => transcoder.transcode(files[0]!.slice(0, 400), 'bc7'))
  const stale = files[0]!.slice()
  stale[3] = stale[3]! ^ 0xff
  bad('a corrupted header', () => transcoder.transcode(stale, 'bc7'))
  void transcodeKtx2
}

// --- layers agree, or the planet keeps its colours ----------------------------------------------------

{
  const features = planFeatures([]).enabled
  const layers = transcodeLayers(transcoder, files, features)
  check('four layers transcode together for a device with no compression', layers.length === 4 && layers[0]!.target.family === 'rgba8')

  const fake = (override: Partial<TranscodedTexture>): Transcoder => {
    let n = 0
    return {
      transcode: (file, family) => {
        const real = transcoder.transcode(file, family)
        n += 1
        return n === 2 ? ({ ...real, ...override } as TranscodedTexture) : real
      },
    }
  }
  const refuses = (what: string, run: () => unknown) => {
    let ok = false
    try {
      run()
    } catch (error) {
      ok = error instanceof TerrainTextureError
    }
    check(`a layer ${what} is refused with a TerrainTextureError`, ok)
  }
  refuses('of another size', () => transcodeLayers(fake({ width: 256 }), files, features))
  refuses('with another mip count', () => transcodeLayers(fake({ levels: layers[1]!.levels.slice(1) }), files, features))
  refuses('that will not transcode', () => transcodeLayers(transcoder, [files[0]!, new Uint8Array(100)], features))
  refuses('missing altogether (no layers at all)', () => transcodeLayers(transcoder, [], features))
}

// --- the manifest, the credits, the index, the bundle report ---------------------------------------------

{
  const textureEntries = Object.entries(MANIFEST).filter(([, spec]) => spec.kind === 'texture')
  check('the manifest has one optional, deferred texture slot per layer, in the shader\'s layer order',
    textureEntries.length === TERRAIN_LAYERS.length &&
      TERRAIN_TEXTURE_KEYS.every((key, i) => {
        const spec = MANIFEST[key]
        return spec.kind === 'texture' && spec.optional === true && spec.group === 'deferred' && spec.url === `textures/${TERRAIN_LAYERS[i]}.ktx2`
      }))
  const dir = new URL('public/textures/', root)
  const present = existsSync(dir) ? readdirSync(dir).filter((name) => !name.startsWith('.')) : []
  check('and the files it names are the files that are shipped, no more', present.sort().join() === TERRAIN_LAYERS.map((n: string) => `${n}.ktx2`).sort().join(), present.join(', '))
  const index = scanAssets(new URL('public/', root).pathname)
  check('the asset index lists the textures, so the manager does not 404 for what is absent',
    TERRAIN_LAYERS.every((n: string) => typeof index[`textures/${n}.ktx2`] === 'number'))

  const shader = readFileSync(new URL('src/engine/shaders/planet.wgsl', root), 'utf8')
  const layerConstants = [...shader.matchAll(/^const (SAND|GRASS|ROCK|SNOW) = (\d);/gm)].map((m) => `${m[1]!.toLowerCase()}=${m[2]}`)
  check('the planet shader\'s layer indices are the manifest\'s order', layerConstants.join() === TERRAIN_LAYERS.map((n: string, i: number) => `${n}=${i}`).join(), layerConstants.join())
  check('and it keeps the procedural colours as the variant without TERRAIN_TEXTURES',
    /#ifdef TERRAIN_TEXTURES[\s\S]*#else[\s\S]*terrainColor\(input\.elevation\)[\s\S]*#endif/.test(shader) && /fn terrainColor/.test(shader))
  check('with triplanar projection and a slope term from the normal',
    /fn triplanar/.test(shader) && /pow\(abs\(normal\)/.test(shader) && /1\.0 - clamp\(dot\(normal, up\)/.test(shader))

  // Lazy means lazy: nothing in the entry's own graph imports the transcoder statically.
  const sources: string[] = []
  const walk = (path: string) => {
    for (const entry of readdirSync(new URL(path, root), { withFileTypes: true })) {
      if (entry.isDirectory()) walk(`${path}${entry.name}/`)
      else if (/\.ts$/.test(entry.name)) sources.push(`${path}${entry.name}`)
    }
  }
  walk('src/')
  const staticImports = sources.filter((file) => {
    if (/^src\/assets\/(basis|basisLoader)\.ts$/.test(file)) return false
    return /^\s*import\s+(?!type\b)[^;'"]*from\s+['"][^'"]*\/(basis|basisLoader)['"]/m.test(readFileSync(new URL(file, root), 'utf8'))
  })
  const renderer = rendererSource()
  check('the transcoder is only imported dynamically (a lazy chunk), never by the entry\'s own imports',
    staticImports.length === 0 && /await import\('(\.\.\/)+assets\/basisLoader'\)/.test(renderer), staticImports.join(', '))

  const entries = new Set(['assets/index-AAAA.js'])
  check('the bundle report counts the transcoder\'s wasm and script as lazy, not wasm or entry',
    categorize('assets/basis_transcoder-Dh7xKq.wasm', entries) === 'lazy' && categorize('assets/basisLoader-Ab12.js', entries) === 'lazy' &&
      categorize('assets/basis_transcoder-Qw12.js', entries) === 'lazy')
  check('the simulation core\'s wasm is still wasm, and the textures are media',
    categorize('assets/core-Ab12.wasm', entries) === 'wasm' && categorize('textures/sand.ktx2', entries) === 'media')
}

// --- the offline encoder -------------------------------------------------------------------------------

{
  check('both Basis modes are offered, ETC1S first (the one shipped)', TEXTURE_MODES.join() === 'etc1s,uastc')
  const etc1s = textureArgs('etc1s', 'in.glb', 'out.glb').join(' ')
  const uastc = textureArgs('uastc', 'in.glb', 'out.glb').join(' ')
  check('the encoder runs the pinned glTF Transform CLI, which calls toktx', etc1s.includes(`@gltf-transform/cli@${GLTF_TRANSFORM_VERSION}`) && etc1s.includes(' etc1s in.glb out.glb') && uastc.includes(' uastc in.glb out.glb'))
  check('UASTC is written without Zstandard, so the browser needs only the Basis transcoder', uastc.includes('--zstd 0') && !etc1s.includes('--zstd'))
  check('only base-colour textures are encoded', etc1s.includes('--slots baseColorTexture') && uastc.includes('--slots baseColorTexture'))
  const package_ = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')) as { devDependencies: Record<string, string> }
  check('@gltf-transform/core, /extensions and /functions are devDependencies at the pinned version',
    ['core', 'extensions', 'functions'].every((name) => package_.devDependencies[`@gltf-transform/${name}`] === GLTF_TRANSFORM_VERSION))
}

finish('textures')
