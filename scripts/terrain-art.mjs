/**
 * The terrain's four tiles — sand, grass, rock, snow — drawn from nothing but
 * arithmetic, so they are original to this repository (public/CREDITS.md) and
 * reproducible: `npm run assets:textures` runs this, then encodes the result
 * to KTX2 (scripts/optimize-models.mjs). No photographs, no scans, no outside
 * art; the seeds below are the only "source file".
 *
 * Every tile wraps: the noise is periodic in the tile, so a texture repeated
 * across the planet by the triplanar projection has no seams.
 *
 * The tiles are drawn in linear light, matching the planet shader's procedural
 * colours (the fallback these replace), and written as sRGB bytes: the KTX2
 * files are sampled through sRGB formats and the GPU decodes them back.
 */
import { deflateSync, crc32 } from 'node:zlib'

export const TILE_SIZE = 512

/** The layers in the order the planet shader indexes them: elevation order. */
export const TERRAIN_LAYERS = ['sand', 'grass', 'rock', 'snow']

/** A well mixed 32-bit hash of a lattice point. */
function hash(ix, iy, seed) {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed, 2147483647)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

const smooth = (t) => t * t * (3 - 2 * t)
const mix = (a, b, t) => a + (b - a) * t
const clamp01 = (v) => Math.min(1, Math.max(0, v))

/** Value noise in [0, 1) that repeats every `period` lattice cells. */
function noise(x, y, period, seed) {
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const fx = smooth(x - x0)
  const fy = smooth(y - y0)
  const at = (ix, iy) => hash(((ix % period) + period) % period, ((iy % period) + period) % period, seed)
  return mix(mix(at(x0, y0), at(x0 + 1, y0), fx), mix(at(x0, y0 + 1), at(x0 + 1, y0 + 1), fx), fy)
}

/** Fractal noise over `octaves`, `u` and `v` in [0, 1) across the tile. */
function fbm(u, v, base, octaves, seed) {
  let sum = 0
  let weight = 0
  let amplitude = 1
  let period = base
  for (let o = 0; o < octaves; o += 1) {
    sum += amplitude * noise(u * period, v * period, period, seed + o * 31)
    weight += amplitude
    amplitude *= 0.5
    period *= 2
  }
  return sum / weight
}

/** Distances to the nearest and second nearest of one jittered point per cell, wrapping. */
function worley(u, v, cells, seed) {
  const x = u * cells
  const y = v * cells
  const cx = Math.floor(x)
  const cy = Math.floor(y)
  let f1 = Infinity
  let f2 = Infinity
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      const gx = cx + dx
      const gy = cy + dy
      const wx = ((gx % cells) + cells) % cells
      const wy = ((gy % cells) + cells) % cells
      const px = gx + hash(wx, wy, seed)
      const py = gy + hash(wx, wy, seed + 7)
      const d = Math.hypot(px - x, py - y)
      if (d < f1) {
        f2 = f1
        f1 = d
      } else if (d < f2) {
        f2 = d
      }
    }
  }
  return { f1, f2 }
}

/** Linear light to an sRGB byte. */
const encode = (linear) => {
  const c = clamp01(linear)
  return 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055)
}

const lerp3 = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)]
const scale3 = (c, s) => [c[0] * s, c[1] * s, c[2] * s]

const TILES = {
  // Wind-rippled sand: broad warm patches, fine ripples bent by noise, grain.
  sand(u, v) {
    const patch = fbm(u, v, 3, 4, 11)
    const warp = fbm(u, v, 4, 3, 17)
    const ripple = 0.5 + 0.5 * Math.sin((u * 18 + warp * 5 + v * 4) * Math.PI * 2)
    const grain = noise(u * 256, v * 256, 256, 23)
    const base = lerp3([0.62, 0.54, 0.34], [0.80, 0.72, 0.50], patch)
    return scale3(base, 0.9 + 0.1 * ripple * (0.6 + 0.4 * patch) + 0.08 * (grain - 0.5))
  },
  // Grass: green patches, dark clumps, fine blade streaks that run one way.
  grass(u, v) {
    const patch = fbm(u, v, 4, 5, 31)
    const clump = fbm(u, v, 12, 3, 37)
    const blades = noise(u * 64, v * 256, 64, 41) * 0.6 + noise(u * 128, v * 512, 128, 43) * 0.4
    const base = lerp3([0.17, 0.36, 0.13], [0.30, 0.52, 0.22], patch)
    const shade = 0.72 + 0.28 * blades + 0.18 * (clump - 0.5)
    return scale3(base, clamp01(shade) * 1.08)
  },
  // Rock: banded stone with dark cracks along cell edges and flecks.
  rock(u, v) {
    const body = fbm(u, v, 3, 6, 51)
    const band = 0.5 + 0.5 * Math.sin((v * 5 + body * 3) * Math.PI * 2)
    const { f1, f2 } = worley(u, v, 6, 53)
    const crack = 1 - clamp01((f2 - f1) / 0.12)
    const fleck = noise(u * 200, v * 200, 200, 57)
    const base = lerp3([0.26, 0.24, 0.22], [0.48, 0.44, 0.40], body)
    return scale3(base, 0.9 + 0.12 * band - 0.3 * crack * crack + 0.1 * (fleck - 0.5))
  },
  // Snow: soft drifts, blue-grey hollows, a faint sparkle.
  snow(u, v) {
    const drift = fbm(u, v, 3, 5, 61)
    const sparkle = noise(u * 300, v * 300, 300, 67)
    const base = lerp3([0.70, 0.78, 0.90], [0.97, 0.98, 1.0], drift)
    return scale3(base, 0.97 + 0.05 * (sparkle > 0.93 ? 1 : 0) - 0.03 * (1 - drift))
  },
}

/** One tile as sRGB bytes (drawn in linear light), `size`×`size`, four channels, alpha opaque. */
export function drawTile(name, size = TILE_SIZE) {
  const draw = TILES[name]
  if (!draw) {
    throw new Error(`no tile called ${name}`)
  }
  const pixels = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const [r, g, b] = draw((x + 0.5) / size, (y + 0.5) / size)
      const at = (y * size + x) * 4
      pixels[at] = Math.round(encode(r))
      pixels[at + 1] = Math.round(encode(g))
      pixels[at + 2] = Math.round(encode(b))
      pixels[at + 3] = 255
    }
  }
  return pixels
}

/** A PNG (8-bit RGB, no filtering) of `pixels`, which are RGBA bytes. */
export function encodePng(pixels, width, height) {
  const rows = Buffer.alloc(height * (1 + width * 3))
  for (let y = 0; y < height; y += 1) {
    const row = y * (1 + width * 3)
    rows[row] = 0
    for (let x = 0; x < width; x += 1) {
      const from = (y * width + x) * 4
      const to = row + 1 + x * 3
      rows[to] = pixels[from]
      rows[to + 1] = pixels[from + 1]
      rows[to + 2] = pixels[from + 2]
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body) >>> 0, body.length + 4)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8 // bit depth
  header[9] = 2 // truecolour
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/** Every tile as `{ name, png }`. */
export function drawTerrainTiles(size = TILE_SIZE) {
  return TERRAIN_LAYERS.map((name) => ({ name, png: encodePng(drawTile(name, size), size, size) }))
}
