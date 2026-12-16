/**
 * The browser half of `npm run check:engines` (scripts/check-engines.ts opens
 * it in Chromium, Firefox and WebKit). Plays the opening replay
 * (scripts/replays/opening.replay.json.gz) on this engine's WebAssembly and
 * reports every checkpoint the core passed, for the runner to hold against
 * what Node's V8 made of the same replay.
 *
 * Reports to `globalThis.__engine`.
 */
import { playReplay, readReplay } from '../../src/sim/replay'
import { createSimulation } from '../../src/sim/simulation'

type Report = {
  done: boolean
  error?: string
  userAgent: string
  core?: string
  steps?: number
  recorded?: { step: number; hash: number }
  final?: { step: number; hash: number }
  checkpoints?: [number, number][]
  divergedAt?: number | null
  ms?: number
}

const report: Report = { done: false, userAgent: navigator.userAgent }
Object.assign(globalThis, { __engine: report })
const say = (text: string) => {
  const status = document.querySelector('#status')
  if (status) status.textContent = text
}

/** The fixture as served: still gzipped, unless something on the way undid it. */
async function fixtureBytes(): Promise<Uint8Array> {
  const response = await fetch(new URL('../replays/opening.replay.json.gz', import.meta.url))
  if (!response.ok) throw new Error(`the opening replay: ${response.status} ${response.statusText}`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

async function main() {
  const replay = readReplay(await fixtureBytes())
  say(`playing ${replay.final.step} steps`)
  const core = await createSimulation({ stepMs: replay.stepMs })
  const started = performance.now()
  const result = playReplay(core, replay)
  report.ms = performance.now() - started
  report.core = core.version
  report.steps = core.stepCount
  report.recorded = { step: replay.final.step, hash: replay.final.hash }
  report.final = { step: result.final.step, hash: result.final.hash }
  report.checkpoints = core.checkpoints().map((checkpoint) => [checkpoint.step, checkpoint.hash])
  report.divergedAt = result.divergedAt?.step ?? null
  report.done = true
  say(`done: step ${result.final.step}, hash ${result.final.hash.toString(16)}`)
}

main().catch((error: unknown) => {
  console.error(error)
  report.error = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error)
  report.done = true
  say(`failed: ${report.error}`)
})
