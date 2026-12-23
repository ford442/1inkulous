/**
 * Two browsers, one match: `npm run test:netplay`.
 *
 * Starts the signalling relay (server/signal.mjs) and a Vite server, then
 * opens scripts/netplay-check/ in two Chromium contexts — two separate
 * players as far as the pages can tell. The first makes a room, the second
 * joins it by the code, and they play five minutes of a match (6000 steps,
 * run at `--speed` times real time) over WebRTC data channels, each giving
 * its own orders, and one of them an order for a tribe it does not play. Fails
 * unless:
 *
 *   - both pages reach the end, every checkpoint they both passed has the
 *     same state hash, and the match was not stopped for a desync;
 *   - the order for someone else's tribe was refused, and logged, on both.
 *
 * Then the guest reloads its page. The host must hand its tribe to the AI, let
 * the new page back in and send it the match; the page must carry on from
 * there without playing it again, and the two must agree at every checkpoint
 * on. Last it goes for good, and the tribe is the AI's.
 *
 * Needs the core built (`npm run build:wasm`) and Playwright's Chromium.
 *
 *   npm run test:netplay -- --steps 2000 --speed 20 --world random:7
 */
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createServer } from 'vite'
import { startSignal } from '../server/signal.mjs'

const root = resolve(import.meta.dirname, '..')
const option = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`)
  return at >= 0 && process.argv[at + 1] !== undefined ? process.argv[at + 1] : fallback
}
const STEPS = Number(option('steps', 6000))
const SPEED = Number(option('speed', 10))
const WORLD = option('world', 'three-fires')
/** How far the match goes on once the guest is back. */
const BACK_STEPS = 1500
const TIMEOUT_MS = Number(option('timeout', 300_000))

let chromium
try {
  ;({ chromium } = createRequire(import.meta.url)('playwright'))
} catch {
  console.error('test:netplay needs Playwright with Chromium.')
  process.exit(2)
}

let failed = false
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed = true
}

const signal = await startSignal({ port: 0, host: '127.0.0.1', log: () => {} })
const server = await createServer({ root, logLevel: 'error', server: { port: 0, host: '127.0.0.1' } })
await server.listen()
const { port } = server.httpServer.address()
// Host candidates as plain addresses, not mDNS names a container cannot resolve.
const browser = await chromium.launch({ args: ['--disable-features=WebRtcHideLocalIpsWithMdns'] })
const pages = []
try {
  const open = async (name, query) => {
    const context = await browser.newContext()
    const page = await context.newPage()
    const logs = []
    page.on('console', (message) => {
      const text = message.text()
      logs.push(`${message.type()}: ${text}`)
      if (message.type() === 'error') console.error(`[${name}] ${text}`)
    })
    page.on('pageerror', (error) => console.error(`[${name}] ${error}`))
    const base = `http://127.0.0.1:${port}/scripts/netplay-check/index.html`
    const common = `signal=ws://127.0.0.1:${signal.port}&steps=${STEPS}&speed=${SPEED}&world=${encodeURIComponent(WORLD)}`
    await page.goto(`${base}?${query}&${common}`)
    const entry = { name, page, logs }
    pages.push(entry)
    return entry
  }
  const report = (entry) => entry.page.evaluate(() => globalThis.__net)

  const started = performance.now()
  const host = await open('host', 'role=host')
  await host.page.waitForFunction(() => globalThis.__net?.room || globalThis.__net?.phase === 'failed', null, { timeout: 30_000 })
  const room = (await report(host)).room
  check('the host made a room on the relay', typeof room === 'string' && room.length === 5, String(room))
  const guest = await open('guest', `role=join&code=${room}&illegal=1`)

  // Both to the end, or either one failing or stopped.
  const finished = () =>
    ['done', 'failed'].includes(globalThis.__net?.phase) || globalThis.__net?.events?.some((e) => e.kind === 'desync')
  let lastLog = 0
  for (;;) {
    const reports = await Promise.all(pages.map(report))
    if (performance.now() - lastLog > 10_000) {
      lastLog = performance.now()
      console.log(`  ${reports.map((r, i) => `${pages[i].name} ${r.phase} step ${r.step ?? 0}`).join(' · ')}`)
    }
    const done = await Promise.all(pages.map((entry) => entry.page.evaluate(finished)))
    if (done.every(Boolean)) break
    if (performance.now() - started > TIMEOUT_MS) {
      check('both pages finished in time', false, `${(TIMEOUT_MS / 1000).toFixed(0)}s`)
      break
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  const seconds = (performance.now() - started) / 1000
  const [a, b] = await Promise.all(pages.map(report))
  for (const [entry, r] of [[host, a], [guest, b]]) {
    if (r.phase === 'failed') console.error(`[${entry.name}] ${r.error}`)
  }
  check('both pages played to the end', a.phase === 'done' && b.phase === 'done', `${a.phase} / ${b.phase}`)
  const desyncs = [...a.events, ...b.events].filter((event) => event.kind === 'desync')
  check('neither page saw a desync', desyncs.length === 0, desyncs.map((e) => `step ${e.step}`).join(', '))

  if (a.result && b.result) {
    const theirs = new Map(b.result.checkpoints)
    const shared = a.result.checkpoints.filter(([step]) => theirs.has(step))
    const differing = shared.filter(([step, hash]) => theirs.get(step) !== hash)
    const matchSteps = shared.filter(([step]) => step > 0)
    check(`the match ran ${STEPS} steps, ${((STEPS * 50) / 60000).toFixed(1)} minutes of game time`, Math.min(a.result.final.step, b.result.final.step) >= STEPS,
      `${a.result.final.step} / ${b.result.final.step} steps, ${(a.result.elapsedMs / 60000).toFixed(1)} min simulated`)
    check('every checkpoint both pages passed has the same state hash', differing.length === 0 && matchSteps.length >= STEPS / 100,
      differing.length > 0
        ? `first differs at step ${differing[0][0]}`
        : `${shared.length} checkpoints equal, the last at step ${shared.at(-1)?.[0]}`)
    console.log(`  peers: host tribe ${a.tribe}, guest tribe ${b.tribe}; orders ${a.issued.legal} + ${b.issued.legal}; ` +
      `input delay ${a.result.delay}/${b.result.delay} steps, round trip ${a.result.rttMs.toFixed(1)}/${b.result.rttMs.toFixed(1)} ms; ${seconds.toFixed(1)}s`)
  }

  // The guest ordered the host's tribe about: both must have refused it, and said so.
  const refusedOn = (r) => r.events.filter((event) => event.kind === 'rejected' && event.peer === b.self && event.op === 'disableAi')
  check('the guest gave one order for a tribe it does not play', b.issued.illegal === 1)
  const refusedA = refusedOn(a)
  const refusedB = refusedOn(b)
  check('it was refused on both pages, at the same step', refusedA.length === 1 && refusedB.length === 1 && refusedA[0].step === refusedB[0].step,
    refusedA[0] ? `step ${refusedA[0].step}: ${refusedA[0].reason}` : 'not refused')
  const logged = pages.every((entry) => entry.logs.some((line) => line.includes('[lockstep] ignored') && line.includes('disableAi')))
  check('and logged on both', logged)
  const otherRefusals = [...a.events, ...b.events].filter((event) => event.kind === 'rejected' && event.op !== 'disableAi')
  check('no legal order was refused', otherRefusals.length === 0, otherRefusals.map((e) => `${e.op}: ${e.reason}`).slice(0, 3).join('; '))

  // The guest reloads: a new page, which knows the match only by its place in it.
  if (a.phase === 'done' && b.phase === 'done') {
    const left = (await report(host)).step
    const more = left + BACK_STEPS
    const url = new URL(guest.page.url())
    url.searchParams.set('role', 'rejoin')
    url.searchParams.set('steps', String(more))
    await guest.page.goto(url.href)
    await guest.page
      .waitForFunction(() => ['done', 'failed'].includes(globalThis.__net?.phase), null, { timeout: 60_000 })
      .catch(() => null)
    const c = await report(guest)
    if (c.phase !== 'done') console.error(`[guest] ${c.phase}: ${c.error ?? `step ${c.step}`}`)
    check('the guest reloads its page and comes back to the match', c.phase === 'done' && c.self === b.self && c.tribe === b.tribe,
      c.phase === 'done' ? `from step ${c.from}, played on to ${c.result.final.step}` : c.phase)
    if (c.result) {
      const d = await host.page.evaluate(() => globalThis.__match())
      const theirs = new Map(d.checkpoints)
      const shared = c.result.checkpoints.filter(([step]) => theirs.has(step))
      const differing = shared.filter(([step, hash]) => theirs.get(step) !== hash)
      check('it was sent the match, not made to play it again', c.from >= left)
      check('every checkpoint agrees, those from before it left included', differing.length === 0 && shared.length >= more / 100 - 1,
        differing.length > 0 ? `first differs at step ${differing[0][0]}` : `${shared.length} checkpoints equal`)
      check('its replay is the whole match', c.result.replays)
      check('and the ground it picks on is the match\'s', c.result.ground)
      const dropped = d.events.filter((e) => e.kind === 'dropped' && e.peer === b.self)
      const returned = d.events.filter((e) => e.kind === 'returned' && e.peer === b.self)
      check('the host gave its tribe to the AI and then back to it', dropped.length === 1 && returned.length === 1 && dropped[0].step <= returned[0].step,
        `AI from step ${dropped[0]?.step}, back from step ${returned[0]?.step}`)
      const unwell = [...c.events, ...d.events].filter((e) => ['desync', 'kicked'].includes(e.kind))
      check('and nobody fell out of step', unwell.length === 0, JSON.stringify(unwell.slice(0, 2)))
    }
  }

  // The guest closes its tab: the host's channel closes, and its tribe goes to the AI.
  if (a.phase === 'done' && b.phase === 'done') {
    await guest.page.context().close()
    const dropped = await host.page
      .waitForFunction((peer) => globalThis.__net.events.filter((e) => e.kind === 'dropped' && e.peer === peer)[1], b.self, { timeout: 20_000 })
      .then((handle) => handle.jsonValue())
      .catch(() => null)
    check('when the guest leaves, the host hands its tribe to the AI', dropped !== null && dropped.tribes.includes(b.tribe),
      dropped ? `from step ${dropped.step}` : 'no drop agreed')
  }
} finally {
  await browser.close()
  await server.close()
  await signal.close()
}

if (failed) {
  console.error('\nnetplay check failed')
  process.exit(1)
}
console.log('\nnetplay check passed')
