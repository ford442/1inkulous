/**
 * The browser's way into the lazy transcoder: fetch its wasm (a hashed asset
 * Vite emits next to the chunk) and start it. Imported dynamically, so
 * everything it pulls in — the transcoder script, its wasm — is a lazy chunk.
 * Tests import `basis.ts` directly and read the wasm from disk.
 */
import wasmUrl from './basis/basis_transcoder.wasm?url'
import { createTranscoder, type Transcoder } from './basis'

export type { Transcoder, TranscodedTexture } from './basis'

export async function loadTranscoder(fetchFn: typeof fetch = (...args) => fetch(...args)): Promise<Transcoder> {
  const response = await fetchFn(new URL(wasmUrl, document.baseURI))
  if (!response.ok) {
    throw new Error(`the Basis transcoder's wasm did not load (${response.status})`)
  }
  return createTranscoder(await response.arrayBuffer())
}
