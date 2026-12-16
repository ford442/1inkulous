/**
 * The same core on every JavaScript engine: `npm run check:engines`.
 *
 * Lockstep plays one match on several machines and trusts each to compute
 * the same world, so the core's arithmetic has to come out bit for bit the
 * same wherever it runs — not only in Node, but in each browser's own
 * WebAssembly engine. This plays the opening replay
 * (scripts/replays/opening.replay.json.gz, 10,000 steps with the AI on both
 * sides) in Node (V8) and, through Playwright, in Chromium (V8), Firefox
 * (SpiderMonkey) and WebKit (JavaScriptCore), and fails unless every engine
 * passes every checkpoint with the same state hash as Node, and ends on the
 * hash the replay was recorded with.
 *
 * Not a `test:*` script: it needs Firefox and WebKit as well as Chromium
 * (`npx playwright install --with-deps chromium firefox webkit`), so CI gives
 * it a job of its own. `--engines chromium,firefox` runs some of them.
 *
 * When an engine disagrees, the first checkpoint it parts at is where to
 * start; the usual suspect is a floating-point flag in cpp/CMakeLists.txt
 * that lets the compiler fuse or reorder arithmetic (strict FP is the rule
 * there), or a libm call whose result is not pinned down.
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { createServer } from 'vite'
import { playReplay, readReplay } from '../src/sim/replay.ts'
import { createSimulation } from '../src/sim/simulation.ts'
import { check, finish } from './lib/check.ts'

type BrowserType = {
  launch: (options?: object) => Promise<{
    newPage: () => Promise<{
      on: (event: 'console' | 'pageerror', listener: (value: { type?: () => string; text?: () => string }) => void) => void
      goto: (url: string) => Promise<unknown>
      waitForFunction: (fn: () => unknown, arg: null, options: { timeout: number }) => Promise<unknown>
      evaluate: <T>(fn: () => T) => Promise<T>
    }>
    version: () => string
    close: () => Promise<void>
  }>
}

type EngineReport = {
  done: boolean
  error?: string
  userAgent: string
  core?: string
  steps?: number
  final?: { step: number; hash: number }
  checkpoints?: [number, number][]
  divergedAt?: number | null
  ms?: number
}

const ROOT = resolve(import.meta.dirname, '..')
const FIXTURE = resolve(ROOT, 'scripts/replays/opening.replay.json.gz')
const ENGINES = ['chromium', 'firefox', 'webkit'] as const
const at = process.argv.indexOf('--engines')
const wanted = at >= 0 ? (process.argv[at + 1] ?? '').split(',').filter(Boolean) : [...ENGINES]
const hex = (hash: number) => (hash >>> 0).toString(16).padStart(8, '0')

// Node first: the reference every browser is held to.
const replay = readReplay(gunzipSync(readFileSync(FIXTURE)))
const reference = await createSimulation({ stepMs: replay.stepMs })
const started = performance.now()
const ours = playReplay(reference, replay)
const nodeCheckpoints = new Map(reference.checkpoints().map((c) => [c.step, c.hash]))
console.log(`node ${process.version} (V8 ${process.versions.v8}): ${ours.final.step} steps, ` +
  `${nodeCheckpoints.size} checkpoints, final ${hex(ours.final.hash)} in ${((performance.now() - started) / 1000).toFixed(1)}s`)
check('Node plays the opening replay to the hash it was recorded with', ours.matches,
  ours.divergedAt ? `parts at step ${ours.divergedAt.step}` : hex(ours.final.hash))

const playwright = createRequire(import.meta.url)('playwright') as Record<string, BrowserType>
const server = await createServer({ root: ROOT, logLevel: 'error', server: { port: 0, host: '127.0.0.1' } })
await server.listen()
const address = server.httpServer!.address()
const port = typeof address === 'object' && address ? address.port : 0

try {
  for (const name of wanted) {
    const type = playwright[name]
    if (!type || !(ENGINES as readonly string[]).includes(name)) {
      check(`${name} is an engine this check knows`, false, `one of ${ENGINES.join(', ')}`)
      continue
    }
    let browser: Awaited<ReturnType<BrowserType['launch']>>
    try {
      browser = await type.launch()
    } catch (error) {
      check(`${name} starts`, false, `${String(error).split('\n')[0]} (npx playwright install --with-deps ${name})`)
      continue
    }
    try {
      const page = await browser.newPage()
      page.on('pageerror', (error) => console.error(`[${name}] ${String(error)}`))
      page.on('console', (message) => {
        if (message.type?.() === 'error') console.error(`[${name}] ${message.text?.()}`)
      })
      await page.goto(`http://127.0.0.1:${port}/scripts/engines-check/index.html`)
      await page.waitForFunction(() => (globalThis as { __engine?: { done: boolean } }).__engine?.done, null, { timeout: 240_000 })
      const result = await page.evaluate(() => (globalThis as unknown as { __engine: EngineReport }).__engine)
      console.log(`\n${name} ${browser.version()}: ${result.userAgent}`)
      if (result.error || !result.final || !result.checkpoints) {
        check(`${name} plays the opening replay`, false, result.error ?? 'no result')
        continue
      }
      console.log(`  ${result.final.step} steps, ${result.checkpoints.length} checkpoints, final ${hex(result.final.hash)} in ${((result.ms ?? 0) / 1000).toFixed(1)}s`)
      const theirs = new Map(result.checkpoints)
      const parted = [...nodeCheckpoints].find(([step, hash]) => theirs.get(step) !== hash)
      check(`${name}: the same core`, result.core === reference.version, `${result.core} vs ${reference.version}`)
      check(`${name}: every checkpoint has Node's state hash`,
        parted === undefined && theirs.size === nodeCheckpoints.size,
        parted
          ? `first parts at step ${parted[0]}: ${hex(theirs.get(parted[0]) ?? 0)} here, ${hex(parted[1])} in Node`
          : `${theirs.size} checkpoints`)
      check(`${name}: it ends where the recording did`, result.final.step === replay.final.step && result.final.hash === replay.final.hash,
        `step ${result.final.step} ${hex(result.final.hash)}, recorded ${replay.final.step} ${hex(replay.final.hash)}`)
    } finally {
      await browser.close()
    }
  }
} finally {
  await server.close()
}

finish('engine')
