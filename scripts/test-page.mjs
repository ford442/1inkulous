/* global document, indexedDB, GPUTextureUsage, HTMLCanvasElement */
/**
 * Putting a match down and picking it up in the game itself: `npm run test:page`.
 *
 * Opens the real page in headless Chromium (on its software WebGPU adapter),
 * plays a little, and goes through the menu as a player would: saves the
 * match, closes the page, finds it under Continue and Load, and carries on.
 * Beside it two players meet in the lobby and one of them reloads its page.
 * Fails unless the match that comes back is the one that was put down — the
 * replay it exports has every checkpoint from before the save, and plays from
 * the first step — on the worker and with the core on the page; and unless a
 * save that has been damaged is refused in the menu with the match left alone;
 * and unless the reloaded player is back in the match, its tribe its own again.
 *
 * What a save holds is test:save's, and what the players send each other
 * test:rejoin's and test:netplay's; this is IndexedDB, the menus and the page.
 *
 * Needs the core built (`npm run build:wasm`) and Playwright's Chromium.
 */
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createServer } from 'vite'
import { startSignal } from '../server/signal.mjs'

const root = resolve(import.meta.dirname, '..')
let chromium
try {
  ;({ chromium } = createRequire(import.meta.url)('playwright'))
} catch {
  console.error('test:page needs Playwright with Chromium.')
  process.exit(2)
}

let failed = false
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed = true
}

const server = await createServer({ root, logLevel: 'error', server: { port: 0, host: '127.0.0.1' } })
await server.listen()
const signal = await startSignal({ port: 0, host: '127.0.0.1', log: () => {} })
const base = `http://127.0.0.1:${server.httpServer.address().port}/`
const browser = await chromium.launch({
  args: [
    '--enable-unsafe-webgpu',
    '--enable-features=Vulkan',
    // Host candidates as plain addresses, not mDNS names a container cannot resolve.
    '--disable-features=WebRtcHideLocalIpsWithMdns',
    '--use-angle=swiftshader',
    '--use-webgpu-adapter=swiftshader',
  ],
})

/**
 * The software adapter loses its device on putting a frame on a canvas, so the
 * canvas gives out a texture nobody looks at. With nothing put on screen
 * nothing would hold the frames back either, so each waits for the last one to
 * be drawn. All else is the page as it is.
 */
const offscreen = () => {
  let device = null
  const nextFrame = globalThis.requestAnimationFrame.bind(globalThis)
  globalThis.requestAnimationFrame = (callback) => {
    if (!device) return nextFrame(callback)
    void device.queue.onSubmittedWorkDone().then(() => nextFrame(callback))
    return 0
  }
  const getContext = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function (kind, ...rest) {
    if (kind !== 'webgpu') return getContext.call(this, kind, ...rest)
    let texture = null
    let setup = null
    return {
      canvas: this,
      configure: (configuration) => {
        setup = configuration
        device = configuration.device
      },
      unconfigure: () => {},
      getConfiguration: () => setup,
      getCurrentTexture: () => {
        if (texture?.width !== this.width || texture.height !== this.height) {
          texture = setup.device.createTexture({
            size: [this.width, this.height],
            format: setup.format,
            usage: setup.usage ?? GPUTextureUsage.RENDER_ATTACHMENT,
          })
        }
        return texture
      },
    }
  }
}

/** The match as the page has it: `saveReplay()`'s data, without the download. */
const matchOn = (page) =>
  page.evaluate(async () => {
    const { seed, commands, checkpoints, final } = await globalThis.__1inkulous.exportReplay()
    return { seed, commands: commands.length, first: commands[0]?.op, checkpoints: checkpoints.map((c) => [c.step, c.hash]), final }
  })

/** A browser of its own, with what went wrong on its pages. */
async function player() {
  const context = await browser.newContext({ viewport: { width: 480, height: 270 } })
  await context.addInitScript(offscreen)
  const errors = []
  const open = async (url) => {
    const page = await context.newPage()
    page.on('pageerror', (error) => errors.push(String(error)))
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
    await page.goto(url)
    return page
  }
  const quiet = () => errors.filter((text) => !/favicon|404/.test(text))
  /** Until the match has run `steps`. A page still loading, or being left, has none. */
  const played = async (page, steps) => {
    for (const until = performance.now() + 60_000; performance.now() < until; ) {
      const step = await page
        .evaluate(async () => (await globalThis.__1inkulous?.exportReplay())?.final.step ?? 0)
        .catch(() => 0)
      if (step >= steps) return
      await new Promise((done) => setTimeout(done, 200))
    }
    throw new Error(`the match did not get to step ${steps}: ${errors.join(' | ')}`)
  }
  const openMenu = async (page) => {
    // The core runs before there is a picture, and the keys come with the picture.
    await page.waitForFunction(() => !document.body.innerText.includes('Starting the renderer') &&
      !document.body.innerText.includes('starting renderer'))
    await page.keyboard.press('p')
    await page.locator('.menu h2').waitFor({ timeout: 5000 })
  }
  return { context, open, played, openMenu, quiet }
}

async function visit(core) {
  const say = (label, ok, detail) => check(`core on the ${core === 'main' ? 'page' : 'worker'}: ${label}`, ok, detail)
  const kept = core === 'main' ? '&core=main' : ''
  const { context, open, played, openMenu, quiet } = await player()
  const status = (page) => page.locator('.menu-status')

  const first = await open(`${base}?world=the-narrows&seed=99${kept}`)
  await played(first, 210)
  await openMenu(first)
  say('a first visit has nothing to continue', (await first.getByRole('button', { name: 'Continue' }).count()) === 0)
  await first.getByRole('button', { name: 'Save the match' }).click()
  await status(first).filter({ hasText: 'Saved: ' }).waitFor()
  const before = await matchOn(first)
  say('the menu says it is saved, and which', /The Narrows — 0:1\d played, saved/.test(await status(first).textContent()),
    await status(first).textContent())
  await first.close()

  const second = await open(`${base}?world=ember-shoal${kept}`)
  await played(second, 5)
  await openMenu(second)
  await Promise.all([
    second.waitForEvent('framenavigated'),
    second.getByRole('button', { name: 'Continue' }).click(),
  ])
  await played(second, before.final.step + 60)
  const after = await matchOn(second)
  const theirs = new Map(after.checkpoints)
  say('Continue goes to the saved match, where it was', after.seed === 99 && after.first === 'seedMatch' &&
    after.final.step >= before.final.step + 60 && before.checkpoints.length >= 2 &&
    before.checkpoints.every(([step, hash]) => theirs.get(step) === hash),
    `saved at step ${before.final.step}, now at ${after.final.step}, ${before.checkpoints.length} checkpoints from before at ${new URL(second.url()).search}`)

  // One of them altered on disk, behind the page's back.
  await second.evaluate(async () => {
    const settled = (request) => new Promise((done, fail) => {
      request.onsuccess = () => done(request.result)
      request.onerror = () => fail(request.error)
    })
    const database = await settled(indexedDB.open('1inkulous'))
    const store = database.transaction('saves', 'readwrite').objectStore('saves')
    const [record] = await settled(store.getAll())
    record.bytes[2000] ^= 1
    await settled(store.put({ ...record, slot: 'save-damaged', name: 'Damaged' }))
    database.close()
  })
  await openMenu(second)
  await second.getByRole('button', { name: 'Load a match…' }).click()
  await second.locator('.menu-saves').getByRole('button', { name: /^Damaged/ }).click()
  await status(second).filter({ hasText: 'cannot be loaded' }).waitFor()
  say('a damaged save is refused in the menu, and the page stays', /load=(save|auto)-\d+/.test(second.url()), await status(second).textContent())
  const lines = second.locator('.menu-saves li')
  const count = await lines.count()
  await second.getByRole('button', { name: /^Delete Damaged/ }).click()
  await second.waitForFunction((were) => document.querySelectorAll('.menu-saves li').length === were - 1, count)
  say('and can be deleted', (await second.getByRole('button', { name: /^Damaged/ }).count()) === 0, `${count} saves, then ${count - 1}`)
  await Promise.all([
    second.waitForEvent('framenavigated'),
    second.locator('.menu-saves').getByRole('button', { name: /^The Narrows/ }).last().click(),
  ])
  await played(second, before.final.step + 5)
  say('Load goes to the one picked', (await matchOn(second)).seed === 99)
  say('without an error on the way', quiet().length === 0, quiet().slice(0, 3).join(' | '))
  await context.close()
}

async function together() {
  const say = (label, ok, detail) => check(`between two: ${label}`, ok, detail)
  const [one, two] = [await player(), await player()]
  const relay = `signal=ws://127.0.0.1:${signal.port}&stun=none`
  const host = await one.open(`${base}?host&world=three-fires&${relay}`)
  const code = await host.locator('.lobby-code strong').textContent()
  const guest = await two.open(`${base}?join=${code}&${relay}`)
  await host.getByRole('button', { name: 'Start the match' }).and(host.locator(':enabled')).click()
  await Promise.all([one.played(host, 60), two.played(guest, 60)])
  const address = new URL(guest.url()).searchParams
  say('a page in a match goes by the way back to it', address.get('rejoin') === code && !address.has('join') && address.get('stun') === 'none',
    new URL(guest.url()).search)

  const before = await matchOn(guest)
  await guest.reload()
  await two.played(guest, before.final.step + 40)
  await host.waitForFunction(() => document.body.innerText.includes('is back, from step'), null, { timeout: 30_000 })
  await two.played(guest, before.final.step + 160)
  // The guest first: the host then has at least the checkpoints it has, or will within a step or two.
  const theirs = await matchOn(guest)
  await one.played(host, theirs.final.step)
  const ours = await matchOn(host)
  const hashes = new Map(ours.checkpoints)
  const shared = theirs.checkpoints.filter(([step]) => hashes.has(step))
  say('reloading it goes back to the match, which is the same on both', shared.length >= 2 &&
    shared.every(([step, hash]) => hashes.get(step) === hash) && theirs.first === 'seedMatch',
    `reloaded at step ${before.final.step}, now at ${theirs.final.step}, ${shared.length} checkpoints equal`)
  say('without an error on the way', one.quiet().length + two.quiet().length === 0, [...one.quiet(), ...two.quiet()].slice(0, 3).join(' | '))

  const stranger = await one.open(`${base}?rejoin=${code}&${relay}`)
  await stranger.locator('.lobby-status').filter({ hasText: 'was not in the match' }).waitFor()
  await stranger.getByRole('button', { name: 'Play alone' }).click()
  await one.played(stranger, 5)
  say('a tab that was not in it is told so, and can play alone', !stranger.url().includes('rejoin'), new URL(stranger.url()).search)
  await Promise.all([one.context.close(), two.context.close()])
}

try {
  // Two players' browsers as far as the pages can tell, so side by side.
  await Promise.all([visit('worker'), visit('main'), together()])
} catch (error) {
  check('the page did what was asked of it', false, String(error))
} finally {
  await browser.close()
  await server.close()
  await signal.close()
}

if (failed) {
  console.error('\npage check failed')
  process.exit(1)
}
console.log('\npage check passed')
