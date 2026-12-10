/** Types for wasm-memory.mjs, so the TypeScript tests that import it are checked. */
export interface MemoryLimits {
  initialBytes: number
  maximumBytes: number | null
  shared: boolean
}
export function readMemoryLimits(wasm: Uint8Array | ArrayBuffer): MemoryLimits | null
export const readMemoryLimitsFile: (path: string) => MemoryLimits | null
