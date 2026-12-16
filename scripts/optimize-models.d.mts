/** Types for the parts of optimize-models.mjs that the TypeScript tests import. */
export const GLTF_TRANSFORM_VERSION: string
export const KTX_SOFTWARE_VERSION: string
export const TEXTURE_MODES: readonly string[]
export const KTX2_IDENTIFIER: Buffer
export function optimizeArgs(input: string, output: string): string[]
export function textureArgs(mode: string, input: string, output: string, quality?: string | number): string[]
export function requireToktx(): string
export function encodeTerrainTextures(
  outDir: string,
  options?: { mode?: string; quality?: string | number; size?: number; log?: (message: string) => void },
): Promise<{ name: string; file: string; bytes: number }[]>
