/** Types for wgsl.mjs, so the TypeScript tests that import it are checked. */
export function composeWgsl(
  path: string,
  read?: (file: string) => string,
): { code: string; files: string[] }
export function stripWgslComments(code: string): string
export function wgslPlugin(): import('vite').Plugin
