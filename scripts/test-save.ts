/**
 * Saving a match and picking it up again: the core's snapshot, the save file
 * around it, and the page's way of putting one back.
 *
 * - Every shipped world is played for a random while by a clicking player and
 *   the AI, saved, taken through the bytes of a file, and put back on a world
 *   built afresh from the save's own text. The two cores must have the same
 *   state hash there and, given the same orders, for hundreds of steps on; and
 *   the replay the resumed match exports must be the whole match.
 * - Moving a resumed match to the worker hands over its state: the worker's
 *   core never plays the match again, and a save taken from there loads too.
 * - A save that is cut short, altered or of another format is refused, and so
 *   is a core snapshot, by a core that is left exactly as it was.
 *
 * - The page's autosave: when it is due, whose it is, and when it goes.
 *
 * The native tests (cpp/tests/test_serialize.cpp) hold the core to the same,
 * under the sanitizers.
 *
 * Run: npm run test:save   (after npm run build:wasm)
 *      npm run test:save -- --seed 1234   other matches than the usual ones
 */
import { createSaves, readOrigin, saveLabel } from '../src/app/saves.ts'
import { createGame } from '../src/game/game.ts'
import { createSimulationHandle, type SimulationHandle } from '../src/sim/handle.ts'
import { serveCore, type HostPort } from '../src/sim/host.ts'
import { stateDigest } from '../src/sim/protocol.ts'
import { playReplay } from '../src/sim/replay.ts'
import { decodeMatchState, decodeSave, encodeMatchState, encodeSave, type MatchState, type SavedGame } from '../src/sim/save.ts'
import { AUTOSAVE_PREFIX, type SaveStore, type SaveSummary } from '../src/sim/saveStore.ts'
import { createSimulation, SnapshotRefused, type Simulation } from '../src/sim/simulation.ts'
import type { ClientPort } from '../src/sim/workerClient.ts'
import { stringifyScenario } from '../src/world/format.ts'
import { readScenario, type Scenario } from '../src/world/schema.ts'
import { check, finish } from './lib/check.ts'
import { seededRandom, type Peer } from './lib/loopback.ts'
import { compareCheckpoints, playerTurn, type Built } from './lib/match.ts'
import { openingWorld, shippedCatalog, shippedWorld } from './worlds.ts'

const seedAt = process.argv.indexOf('--seed')
const SEED = seedAt >= 0 ? Number(process.argv[seedAt + 1]) : 20

const hex = (hash: number) => (hash >>> 0).toString(16).padStart(8, '0')

type Page = { core: Simulation; handle: SimulationHandle; built: Built; tribe: number }

/** What a page does: builds the world, puts the saved match on it if there is one, and plays. */
async function open(scenario: Scenario, saved?: MatchState): Promise<Page> {
  const core = await createSimulation()
  const handle = createSimulationHandle(core)
  const game = createGame(handle.simulation, { scenario, built: () => handle.begin(saved) })
  const tribes = game.world.tribes.map((tribe) => tribe.tribe)
  return {
    core,
    handle,
    tribe: tribes[0]!,
    built: { log: [], shadow: core, homes: game.world.tribes.map((tribe) => tribe.home ?? null), tribes },
  }
}

/** `steps` more, the player clicking on some of them. */
function play(page: Page, steps: number, random: () => number): void {
  const player = { client: page.handle.simulation, core: page.core } as unknown as Peer
  for (let i = 0; i < steps; i += 1) {
    if (random() < 0.12) playerTurn(player, page.tribe, page.built, random, true)
    page.core.runSteps(1)
  }
}

async function put(page: Page, name: string, scenario: Scenario): Promise<Uint8Array> {
  const match = await page.handle.saveMatch()
  return encodeSave({ name, savedAt: 1_700_000_000_000 + SEED, scenario: stringifyScenario(scenario), origin: '{}', match })
}

const reopen = (save: SavedGame) => open(readScenario(save.scenario, 'the save'), save.match)

// --- every shipped world ----------------------------------------------------

console.log(`--- every shipped world, saved after a random while (--seed ${SEED})`)
const ids = shippedCatalog().campaign.worlds.map((world) => world.id)
for (const [index, id] of ids.entries()) {
  const random = seededRandom(SEED * 1000 + index)
  const scenario = { ...shippedWorld(id), seed: Math.floor(random() * 2 ** 32) }
  const page = await open(scenario)
  const steps = 200 + Math.floor(random() * 2200)
  play(page, steps, random)
  const bytes = await put(page, id, scenario)
  const save = decodeSave(bytes)
  const resumed = await reopen(save)
  const there = resumed.core.stateHash() === page.core.stateHash() && resumed.core.stepCount === steps

  // The same orders to both from here: what was not saved shows as they part.
  const next = Math.floor(random() * 2 ** 32)
  play(page, 700, seededRandom(next))
  play(resumed, 700, seededRandom(next))
  const compared = compareCheckpoints(page.core, resumed.core)
  const on = resumed.core.stateHash() === page.core.stateHash() && compared.parted === null &&
    stateDigest(resumed.core) === stateDigest(page.core) &&
    compared.shared === page.core.checkpoints().length

  const replay = await resumed.handle.exportReplay()
  const whole = playReplay(await createSimulation(), replay).matches && replay.final.step === steps + 700
  check(`${id}: the same match after loading, 700 steps on, and as a replay`, there && on && whole,
    `saved at step ${steps}, ${save.match.commands.length} orders, ${(bytes.length / 1024).toFixed(0)} KB, ` +
    `hash ${hex(save.match.hash)}${there ? '' : '; differs at once'}${on ? '' : `; parted at ${compared.parted?.step}`}${whole ? '' : '; replay differs'}`)
}

// --- onto the worker --------------------------------------------------------

for (const shared of [true, false]) {
  const label = shared ? 'shared' : 'transfer'
  console.log(`\n--- a loaded match goes to the worker, ${label}`)
  const random = seededRandom(SEED + 5)
  const scenario = openingWorld()
  const first = await open(scenario)
  play(first, 1500, random)
  const save = decodeSave(await put(first, 'opening', scenario))
  const page = await reopen(save)
  // A page may have run a little of it before its worker is up.
  const early = shared ? 0 : 30
  page.core.runSteps(early)
  first.core.runSteps(early)

  let hosted: Simulation | null = null
  let ran = 0
  const channel = new MessageChannel()
  serveCore(channel.port2 as unknown as HostPort, {
    ready: (core) => (hosted = core),
    beforeStep: () => (ran += 1),
  })
  const worker = await page.handle.moveToWorker(channel.port1 as unknown as ClientPort, { clock: 'manual', shared })
  const core = hosted! as Simulation
  check('the worker has the match where it was saved, without playing it', core.stepCount === 1500 + early && ran === 0 &&
    core.stateHash() === first.core.stateHash() && worker.stepCount === 1500 + early, `step ${core.stepCount}`)
  for (let i = 0; i < 400; i += 1) worker.advance(50)
  await worker.flush()
  first.core.runSteps(core.stepCount - 1500 - early)
  check('and it runs on as the one that was saved did', core.stepCount > 1800 && core.stateHash() === first.core.stateHash(),
    `step ${core.stepCount}`)

  const again = decodeSave(encodeSave({ ...save, match: await page.handle.saveMatch() }))
  const third = await reopen(again)
  check('a save from the worker loads as well', third.core.stepCount === core.stepCount && third.core.stateHash() === core.stateHash())
  const replay = await page.handle.exportReplay()
  check('and the worker exports the match from its first step', playReplay(await createSimulation(), replay).matches &&
    replay.commands.filter((c) => c.step > 0).length >= save.match.commands.filter((c) => c.step > 0).length)
  worker.dispose()
  channel.port1.close()
  channel.port2.close()
}

// --- what is refused --------------------------------------------------------

console.log('\n--- saves that are not to be trusted')
{
  const random = seededRandom(SEED + 9)
  const scenario = openingWorld()
  const page = await open(scenario)
  play(page, 900, random)
  const bytes = await put(page, 'opening', scenario)
  const refusal = (data: Uint8Array): string | null => {
    try {
      decodeSave(data)
      return null
    } catch (error) {
      return (error as Error).message
    }
  }
  const altered = (at: number, value: number) => {
    const copy = bytes.slice()
    copy[at] = value
    return copy
  }
  check('a save reads back as it was written', (() => {
    const save = decodeSave(bytes)
    return save.name === 'opening' && save.savedAt === 1_700_000_000_000 + SEED &&
      save.match.step === 900 && encodeSave(save).every((byte, i) => byte === bytes[i])
  })())
  check('something else entirely is said not to be a save', /not a saved match/.test(refusal(new Uint8Array(100)) ?? ''))
  check('another format says which', /format 99/.test(refusal(altered(4, 99)) ?? ''), refusal(altered(4, 99)) ?? '')
  let accepted = 0
  let vague = 0
  for (let i = 0; i < 400; i += 1) {
    const at = Math.floor(random() * bytes.length)
    const cut = refusal(bytes.subarray(0, at))
    const flipped = refusal(altered(at, bytes[at]! ^ (1 << Math.floor(random() * 8))))
    if (cut === null || flipped === null) accepted += 1
    if (!cut?.startsWith('This save cannot') || !flipped?.startsWith('This save cannot')) vague += 1
  }
  check('any cut or flipped bit is refused, and says so', accepted === 0 && vague === 0, '800 damaged saves')

  // Past the file's own checksum: what the core makes of bytes it is handed.
  const victim = await open(scenario)
  play(victim, 300, random)
  const before = victim.core.stateHash()
  const { state } = decodeSave(bytes).match
  const load = (data: Uint8Array): 'loaded' | 'refused' | 'broke' => {
    try {
      victim.core.loadState(data)
      return 'loaded'
    } catch (error) {
      return error instanceof SnapshotRefused ? 'refused' : 'broke'
    }
  }
  const outcomes = { loaded: 0, refused: 0, broke: 0, changed: 0 }
  for (let i = 0; i < 400; i += 1) {
    const copy = state.slice(0, i % 2 === 0 ? Math.floor(random() * state.length) : state.length)
    if (i % 2 === 1) {
      const at = Math.floor(random() * copy.length)
      copy[at] = copy[at]! ^ (1 << Math.floor(random() * 8))
    }
    outcomes[load(copy)] += 1
    if (victim.core.stateHash() !== before) outcomes.changed += 1
  }
  check('the core refuses every damaged snapshot and is left as it was',
    outcomes.refused === 400 && outcomes.changed === 0, JSON.stringify(outcomes))

  const other = await open({ ...scenario, planet: { ...scenario.planet, resolution: scenario.planet.resolution + 4 } })
  const otherBefore = other.core.stateHash()
  const elsewhere = (() => {
    try {
      other.core.loadState(state)
      return 'loaded'
    } catch (error) {
      return error instanceof SnapshotRefused ? error.message : 'broke'
    }
  })()
  check('a snapshot from another planet is refused', elsewhere !== 'loaded' && elsewhere !== 'broke' &&
    other.core.stateHash() === otherBefore, elsewhere)
  victim.core.loadState(state)
  check('and the core that refused so many takes the good one', victim.core.stateHash() === page.core.stateHash())

  // What a rejoining player is sent is the same match without the file around it.
  const match = decodeSave(bytes).match
  const sent = decodeMatchState(encodeMatchState(match))
  check('a match state survives being sent', sent.hash === match.hash && sent.commands.length === match.commands.length &&
    sent.state.every((byte, i) => byte === match.state[i]))
}

// --- the page's own saves ---------------------------------------------------

console.log('\n--- autosaves')
{
  const scenario = openingWorld()
  const page = await open(scenario)
  const slots = new Map<string, { summary: SaveSummary; bytes: Uint8Array }>()
  const store: SaveStore = {
    list: () => Promise.resolve([...slots.values()].map((s) => s.summary).sort((a, b) => b.savedAt - a.savedAt)),
    load: (slot) => Promise.resolve(slots.has(slot) ? decodeSave(slots.get(slot)!.bytes) : null),
    save(slot, save) {
      const summary = { slot, name: save.name, savedAt: save.savedAt, seconds: (save.match.step * save.match.stepMs) / 1000 }
      slots.set(slot, { summary, bytes: encodeSave(save) })
      return Promise.resolve(summary)
    },
    remove: (slot) => Promise.resolve(void slots.delete(slot)),
  }
  let clock = 1_700_000_000_000
  const settle = () => new Promise((done) => setTimeout(done, 5))
  const origin = { ref: { world: 'ember-shoal' }, campaignId: 'ember-shoal', fromEditor: false }
  const visit = (from: { slot: string; elapsedMs: number } | null = null, autosave = true) => {
    clock += 1000
    return createSaves({ handle: page.handle, scenario, origin, from, autosave, store: () => Promise.resolve(store), now: () => (clock += 1) })
  }
  const autos = () => [...slots.keys()].filter((slot) => slot.startsWith(AUTOSAVE_PREFIX))

  const first = visit()
  first.hidden()
  first.tick(5_000)
  first.hidden()
  await settle()
  check('a match barely begun is not worth an autosave', slots.size === 0)
  first.tick(59_000)
  await settle()
  const early = slots.size
  first.tick(60_000)
  await settle()
  first.tick(61_000)
  first.hidden()
  await settle()
  const [slot] = autos()
  const once = slots.get(slot!)?.summary.savedAt
  first.tick(75_000)
  first.hidden()
  await settle()
  check('one is made a minute in, and again when the tab is hidden, over the last', early === 0 && slots.size === 1 &&
    slots.get(slot!)!.summary.savedAt > once!)
  check('a match does not offer to continue itself', (await first.latest()) === null)

  const second = visit()
  check('the next visit does', (await second.latest())?.slot === slot)
  second.tick(60_000)
  await settle()
  check('and does not write over it', slots.has(slot!) && autos().length === 2)
  const resumed = visit({ slot: slot!, elapsedMs: 75_000 })
  resumed.tick(100_000)
  await settle()
  const kept = slots.get(slot!)!.summary.savedAt
  resumed.tick(135_000)
  await settle()
  check('a match loaded from its autosave goes on using it', autos().length === 2 && slots.get(slot!)!.summary.savedAt > kept)
  const manual = await resumed.save()
  await resumed.finish()
  resumed.tick(400_000)
  await settle()
  check('when a match ends its autosave goes, and the player\'s saves stay', !slots.has(slot!) && slots.has(manual.slot))
  for (let i = 0; i < 4; i += 1) {
    visit().tick(60_000)
    await settle()
  }
  check('only the last few matches keep one', autos().length === 3 && slots.has(manual.slot), autos().join(', '))
  const before = slots.size
  const shared = visit(null, false)
  shared.tick(600_000)
  shared.hidden()
  await settle()
  check('a match between people is not autosaved', slots.size === before)
  const back = await second.load(manual.slot)
  check('a save remembers where its world came from', JSON.stringify(readOrigin(back.origin)) === JSON.stringify(origin) &&
    readOrigin('{"ref":{"world":3}}').ref === null && readOrigin('nonsense').campaignId === null)
  check('its line in the menu says how long was played', /^Ember Shoal — 1:05 played, autosaved /.test(
    saveLabel({ slot: 'auto-1', name: 'Ember Shoal', savedAt: clock, seconds: 65 })))
  check('and one that is gone is said to be', await second.load('save-0').then(() => false, (e: Error) => /no longer there/.test(e.message)))
}

finish('save')
process.exit()
