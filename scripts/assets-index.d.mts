/** Types for assets-index.mjs, so the TypeScript tests that import it are checked. */
export const INDEXED_FOLDERS: readonly string[]
export const INDEX_FILE: string
/** `{ 'models/follower.glb': 5940, … }` for `publicDir`. */
export function scanAssets(publicDir: string): Record<string, number>
export function assetsIndexPlugin(): import('vite').Plugin
