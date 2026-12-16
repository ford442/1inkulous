/** Types for the part of bundle-size.mjs that the TypeScript tests import. */
export type Category = 'entry' | 'worker' | 'wasm' | 'lazy' | 'media' | 'other'
export function categorize(path: string, entries: Set<string>): Category
