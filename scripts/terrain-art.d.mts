/** Types for terrain-art.mjs, so the TypeScript tests that import it are checked. */
export const TILE_SIZE: number
export const TERRAIN_LAYERS: readonly string[]
/** One tile as sRGB bytes, four channels, `size`×`size`. */
export function drawTile(name: string, size?: number): Uint8Array
export function encodePng(pixels: Uint8Array, width: number, height: number): Buffer
export function drawTerrainTiles(size?: number): { name: string; png: Buffer }[]
