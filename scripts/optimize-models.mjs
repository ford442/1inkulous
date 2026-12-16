#!/usr/bin/env node
//
// Optimises source models for the game: `npm run assets:optimize`.
//
//   npm run assets:optimize                 assets/models/*.glb -> public/models/
//   npm run assets:optimize -- in/ out/     any other pair of directories
//
// Each .glb goes through glTF Transform's `optimize` — welded and indexed,
// positions and normals quantised (KHR_mesh_quantization), buffers compressed
// with meshopt (EXT_meshopt_compression) — which src/assets/gltf.ts reads. It
// runs @gltf-transform/cli through npx at a pinned version rather than adding
// it, and its native dependencies, to the repo; the first run downloads it.
//
// Run it as `node scripts/optimize-models.mjs textures [--mode etc1s|uastc] [--out dir]`
// (`npm run assets:textures`) for the textures.
//
// Two flags are not the defaults, and why:
//   --palette false         palettes merge materials, and the follower's band and
//                           club are told apart from its body by material name.
//   --texture-compress false  textures are not read by the loader yet (see
//                           README, "Assets and audio"), so there is nothing to
//                           compress and no need for its image tooling.
//
// Textures are the other half: `npm run assets:textures` draws the terrain's
// four tiles (scripts/terrain-art.mjs — original, procedural, no source files),
// puts them in a glTF Document with @gltf-transform/core, and runs the
// `etc1s` or `uastc` command of the same pinned CLI over it. Those two commands
// are glTF Transform's `toktx()` transform, which encodes each image to KTX2
// with Basis Universal by calling KTX-Software's **`toktx`** program — a native
// binary this script does not install: it must be on PATH (see "toktx" below).
// The .ktx2 files are written to public/textures/, where the game's lazy
// Basis transcoder (src/assets/basis.ts) turns them into BC7, ASTC or ETC2 as
// the GPU supports.
//
// glTF optimisers also merge materials whose settings are identical (`dedup`),
// which cannot be turned off here: give a model's parts different base colours
// (`npm run assets:follower` writes an example that does).

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export const GLTF_TRANSFORM_VERSION = '4.5.1'

/**
 * The KTX-Software release whose `toktx` the encoder needs, named in
 * .ktx-software-version like .emsdk-version names Emscripten. CI downloads
 * that release's Linux package and caches it under the version
 * (.github/workflows/ci.yml); locally, any 4.x on PATH works. The package is
 * self-contained: toktx finds libktx by rpath, so extracting it is installing it.
 */
export const KTX_SOFTWARE_VERSION = readFileSync(join(import.meta.dirname, '../.ktx-software-version'), 'utf8').trim()

/** What `npm run assets:textures` encodes with, by mode: UASTC for quality, ETC1S for size. */
export const TEXTURE_MODES = ['etc1s', 'uastc']

/**
 * Arguments to the glTF Transform CLI for one mode. ETC1S is the small one;
 * UASTC the sharp one — written without Zstandard (`--zstd 0`) so the browser
 * needs nothing but the Basis transcoder to read it. Mipmaps are on (the
 * default), because a planet seen from far away is all minified texture.
 */
export function textureArgs(mode, input, output, quality) {
  const common = ['--yes', `@gltf-transform/cli@${GLTF_TRANSFORM_VERSION}`, mode, input, output, '--slots', 'baseColorTexture']
  return mode === 'uastc'
    ? [...common, '--level', '2', '--zstd', '0']
    : [...common, '--quality', String(quality ?? 160), '--compression', '2']
}

/** Throws a message that says how to get `toktx` when it is not on PATH. */
export function requireToktx() {
  const found = spawnSync('toktx', ['--version'], { encoding: 'utf8' })
  if (found.error || found.status !== 0) {
    throw new Error(
      'toktx (KTX-Software) is not on PATH, and the Basis encoder in glTF Transform calls it.\n' +
        `       Install KTX-Software ${KTX_SOFTWARE_VERSION}: https://github.com/KhronosGroup/KTX-Software/releases\n` +
        '       (on Linux, the .deb extracts with `dpkg-deb -x`; put its usr/bin on PATH).',
    )
  }
  return (found.stdout || found.stderr).trim()
}

/** The twelve bytes every KTX 2.0 file starts with. */
export const KTX2_IDENTIFIER = Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a])

/**
 * Draws the terrain tiles and encodes them to `outDir/<layer>.ktx2`.
 * Returns what it wrote: `[{ name, file, bytes }]`.
 */
export async function encodeTerrainTextures(outDir, { mode = 'etc1s', quality, size, log = console.log } = {}) {
  if (!TEXTURE_MODES.includes(mode)) {
    throw new Error(`unknown mode ${mode}: use ${TEXTURE_MODES.join(' or ')}`)
  }
  log(`toktx ${requireToktx()}`)
  const { Document, NodeIO } = await import('@gltf-transform/core')
  const { ALL_EXTENSIONS } = await import('@gltf-transform/extensions')
  const { inspect } = await import('@gltf-transform/functions')
  const { drawTerrainTiles } = await import('./terrain-art.mjs')

  const doc = new Document()
  const buffer = doc.createBuffer()
  for (const { name, png } of drawTerrainTiles(size)) {
    const texture = doc.createTexture(name).setImage(png).setMimeType('image/png').setURI(`${name}.png`)
    doc.createMaterial(name).setBaseColorTexture(texture)
  }
  doc.getRoot().listAccessors().forEach((accessor) => accessor.setBuffer(buffer))

  const work = mkdtempSync(join(tmpdir(), 'terrain-textures-'))
  try {
    const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
    const source = join(work, 'terrain.glb')
    const encoded = join(work, 'terrain.ktx2.glb')
    writeFileSync(source, await io.writeBinary(doc))
    const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx'
    const run = spawnSync(npx, textureArgs(mode, source, encoded, quality), {
      stdio: 'inherit',
      shell: process.platform === 'win32',
    })
    if (run.status !== 0) {
      throw new Error(`gltf-transform ${mode} failed (exit ${run.status})`)
    }
    const result = await io.read(encoded)
    mkdirSync(outDir, { recursive: true })
    const written = []
    for (const texture of result.getRoot().listTextures()) {
      const bytes = Buffer.from(texture.getImage())
      if (texture.getMimeType() !== 'image/ktx2' || !bytes.subarray(0, 12).equals(KTX2_IDENTIFIER)) {
        throw new Error(`${texture.getName()} did not come out as KTX2 (${texture.getMimeType()})`)
      }
      const file = join(outDir, `${texture.getName()}.ktx2`)
      writeFileSync(file, bytes)
      written.push({ name: texture.getName(), file, bytes: bytes.length })
    }
    log(
      inspect(result)
        .textures.properties.map((t) => `  ${t.name}: ${t.resolution}, ${t.size} bytes, ${t.gpuSize} bytes on the GPU`)
        .join('\n'),
    )
    return written
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

async function texturesMain() {
  const args = process.argv.slice(3)
  const flag = (name, fallback) => {
    const at = args.indexOf(`--${name}`)
    return at >= 0 ? args[at + 1] : fallback
  }
  const root = resolve(import.meta.dirname, '..')
  const out = resolve(flag('out', join(root, 'public/textures')))
  const mode = flag('mode', 'etc1s')
  try {
    const written = await encodeTerrainTextures(out, { mode, quality: flag('quality') })
    const total = written.reduce((sum, { bytes }) => sum + bytes, 0)
    for (const { name, bytes } of written) {
      console.log(`${name}.ktx2: ${bytes} bytes`)
    }
    console.log(`${written.length} textures, ${total} bytes (${mode}) in ${out}`)
  } catch (error) {
    console.error(`error: ${error.message}`)
    process.exit(1)
  }
}

export function optimizeArgs(input, output) {
  return [
    '--yes',
    `@gltf-transform/cli@${GLTF_TRANSFORM_VERSION}`,
    'optimize',
    input,
    output,
    '--compress',
    'meshopt',
    '--texture-compress',
    'false',
    '--palette',
    'false',
  ]
}

function main() {
  const root = resolve(import.meta.dirname, '..')
  const source = resolve(process.argv[2] ?? join(root, 'assets/models'))
  const target = resolve(process.argv[3] ?? join(root, 'public/models'))

  if (!existsSync(source)) {
    console.error(
      `error: ${source} does not exist. Put source models (.glb) there, or name a directory.\n` +
        '       `npm run assets:follower` writes the procedural follower out as a starting point.',
    )
    process.exit(2)
  }
  const files = readdirSync(source).filter((name) => name.toLowerCase().endsWith('.glb'))
  if (files.length === 0) {
    console.error(`error: no .glb files in ${source}`)
    process.exit(2)
  }
  mkdirSync(target, { recursive: true })

  const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx'
  let failed = 0
  for (const name of files) {
    const input = join(source, name)
    const output = join(target, name)
    console.log(`\n=== ${name}`)
    const run = spawnSync(npx, optimizeArgs(input, output), {
      stdio: 'inherit',
      shell: process.platform === 'win32',
    })
    if (run.status === 0) {
      const before = statSync(input).size
      const after = statSync(output).size
      console.log(`${name}: ${before} -> ${after} bytes (${((after / before) * 100).toFixed(0)}%)`)
    } else {
      failed += 1
      console.error(`error: could not optimise ${name}`)
    }
  }
  if (failed > 0) {
    process.exit(1)
  }
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) {
  if (process.argv[2] === 'textures') {
    texturesMain()
  } else {
    main()
  }
}
