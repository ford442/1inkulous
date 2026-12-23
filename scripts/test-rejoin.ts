/**
 * Leaving a lockstep match and coming back to it, over the loopback harness.
 *
 * - One peer goes, the AI has its tribe; it comes back on a fresh core, is sent
 *   the match by one of the others, catches up and plays on. Every checkpoint
 *   agrees on every peer, the ones from while it was away included, and the
 *   replay it exports is the whole match, from the first step.
 * - It works whoever goes: the first peer too, which is the one that would
 *   otherwise answer.
 * - The fuzz: three peers over a bad network, each leaving and returning at
 *   random, sometimes two at once, sometimes while another is on its way
 *   back. At the end everyone is brought back, and every core must agree.
 *
 * Run: npm run test:rejoin   (after npm run build:wasm)
 *      npm run test:rejoin -- --seed 1234   one fuzz seed, to reproduce a failure
 */
import type { NetEvent } from '../src/sim/lockstep.ts'
import { playReplay } from '../src/sim/replay.ts'
import { createSimulation } from '../src/sim/simulation.ts'
import { check, finish } from './lib/check.ts'
import { seededRandom, startLoopback, type Loopback } from './lib/loopback.ts'
import { buildMatch, compareCheckpoints, playerTurn, seatFor, type Built } from './lib/match.ts'
import { openingWorld, shippedWorld } from './worlds.ts'

const args = process.argv.slice(2)
const argValue = (name: string) => {
  const at = args.indexOf(name)
  return at >= 0 ? args[at + 1] : undefined
}
const SEEDS = argValue('--seed') !== undefined
  ? [Number(argValue('--seed'))]
  : Array.from({ length: Number(argValue('--seeds') ?? 12) }, (_, i) => 500 + i * 7919)

const warn = console.warn
console.warn = (...parts: unknown[]) => {
  if (typeof parts[0] === 'string' && parts[0].startsWith('[lockstep]')) return
  warn(...parts)
}
console.info = () => {}

/** Drives a loopback, everyone who is there clicking now and then. */
function director(loopback: Loopback, built: Built, seed: number) {
  const random = seededRandom(seed ^ 0x5eed)
  const events: { peer: number; event: NetEvent }[] = []
  const seen = new Map<object, number>()
  const here = new Set(loopback.peers.map((peer) => peer.index))
  const joining = new Set<number>()
  let failed = 0

  const collect = () => {
    for (const index of here) {
      const peer = loopback.peers[index]!
      const from = seen.get(peer) ?? 0
      for (const event of peer.events.slice(from)) events.push({ peer: index, event })
      seen.set(peer, peer.events.length)
    }
  }
  const tick = async () => {
    for (const index of here) {
      if (random() < 0.12) playerTurn(loopback.peers[index]!, built.tribes[index]!, built, random, true)
    }
    await loopback.tick(50)
    collect()
  }
  const steps = () => Math.min(...[...here].map((index) => loopback.peers[index]!.core.stepCount))

  return {
    here,
    joining,
    events,
    random,
    tick,
    steps,
    get failed() {
      return failed
    },
    leave(peer: number, within = 0) {
      here.delete(peer)
      loopback.leave(peer, within)
    },
    rejoin(peer: number) {
      joining.add(peer)
      return loopback.rejoin(peer).then(
        () => {
          joining.delete(peer)
          here.add(peer)
        },
        () => {
          // As the page would: it closes, and may be opened again.
          failed += 1
          joining.delete(peer)
          loopback.leave(peer)
        },
      )
    },
    /** Ticks until everyone here has run `target` steps, or until nothing moves. */
    async until(target: number, during?: () => void) {
      let last = -1
      let still = 0
      while (steps() < target) {
        during?.()
        await tick()
        still = steps() === last ? still + 1 : 0
        last = steps()
        if (still > 600) {
          const waits = [...here].map((i) => `${i} at ${loopback.peers[i]!.core.stepCount} waits for ${loopback.peers[i]!.client.lockstep.waitingFor.join('+')}`)
          throw new Error(`stuck at step ${last}: ${waits.join('; ')}; joining ${[...joining].join(',')}`)
        }
      }
    },
  }
}

const quiet = { latencyMs: 60, jitter: 0.3, reorder: 0.3 }

for (const [who, name] of [[1, 'the second of two peers'], [0, 'the first of two peers']] as const) {
  console.log(`\n--- ${name} leaves, and comes back`)
  const seed = 77 + who
  const other = 1 - who
  const built = await buildMatch(openingWorld(), seed, [0, 1])
  const loopback = await startLoopback({ log: built.log, shadow: built.shadow, seats: [seatFor(0), seatFor(1)], network: quiet, seed })
  const match = director(loopback, built, seed)
  await match.until(700)
  match.leave(who, 100)
  await match.until(1500)
  const stayed = loopback.peers[other]!
  check('the AI has its tribe while it is away', stayed.core.aiEnabled(who))
  const leftAt = stayed.core.stepCount
  const back = match.rejoin(who)
  while (match.joining.has(who)) await match.tick()
  await back
  const returned = loopback.peers[who]!
  check('it was sent the match, not made to play it again', returned.core.stepCount >= leftAt, `at step ${returned.core.stepCount}`)
  await match.until(2600)
  const news = match.events.filter((e) => e.event.kind === 'returned')
  const news0 = news[0]?.event
  check('it is said to be back, and from which step', news.length === 1 && news[0]!.peer === other &&
    news0?.kind === 'returned' && news0.peer === who && news0.tribes[0] === who, JSON.stringify(news0))
  check('the tribe is its own again, on both', !stayed.core.aiEnabled(who) && !returned.core.aiEnabled(who))
  const ours = match.random
  let issued = 0
  await match.until(3000, () => {
    if (ours() < 0.3) issued += 1
  })
  const compared = compareCheckpoints(stayed.core, returned.core)
  check('every checkpoint agrees, from the first', compared.parted === null && compared.shared >= 30,
    `${compared.shared} checkpoints${compared.parted ? `, apart at ${compared.parted.step}` : ''}`)
  check('and neither saw a desync', !match.events.some((e) => e.event.kind === 'desync' || e.event.kind === 'kicked') && issued > 0)
  const replay = await returned.client.exportReplay()
  const mine = replay.commands.filter((c) => c.step > returned.core.stepCount - 1000 && c.tribe === who)
  check('its orders count again', mine.length > 0, `${mine.length} commands since`)
  const again = playReplay(await createSimulation(), replay)
  check('and the replay it exports is the whole match', again.matches && replay.commands[0]!.step === 0,
    `${replay.commands.length} commands to step ${replay.final.step}`)
  loopback.dispose()
}

console.log(`\n--- three peers coming and going, ${SEEDS.length} seeds`)
let bad = 0
let returns = 0
let retries = 0
let overlaps = 0
for (const seed of SEEDS) {
  const random = seededRandom(seed)
  const built = await buildMatch(shippedWorld('three-fires'), seed, [0, 1, 2])
  const loopback = await startLoopback({
    log: built.log,
    shadow: built.shadow,
    seats: [seatFor(0), seatFor(1), seatFor(2)],
    network: { latencyMs: 20 + Math.floor(random() * 120), jitter: 0.3, reorder: 0.3 },
    seed,
  })
  const match = director(loopback, built, seed)
  let trouble = ''
  try {
    await match.until(3000, () => {
      const absent = [0, 1, 2].filter((peer) => !match.here.has(peer) && !match.joining.has(peer))
      // Someone settled must always be left to hold the match.
      if (match.here.size > 1 && random() < 0.012) {
        const going = [...match.here][Math.floor(random() * match.here.size)]!
        if (match.joining.size > 0) overlaps += 1
        match.leave(going, 300)
      }
      if (absent.length > 0 && random() < 0.03) {
        returns += 1
        void match.rejoin(absent[Math.floor(random() * absent.length)]!)
      }
    })
    // Everyone back, however many tries it takes, and a while together.
    for (let i = 0; i < 400 && match.here.size < 3; i += 1) {
      for (const peer of [0, 1, 2]) if (!match.here.has(peer) && !match.joining.has(peer)) void match.rejoin(peer)
      await match.until(match.steps() + 5)
    }
    await match.until(match.steps() + 400)
  } catch (error) {
    trouble = error instanceof Error ? error.message : String(error)
  }
  retries += match.failed
  const [a, b, c] = loopback.peers as [Loopback['peers'][number], Loopback['peers'][number], Loopback['peers'][number]]
  const parted = [compareCheckpoints(a.core, b.core), compareCheckpoints(b.core, c.core)]
  const stopped = match.events.filter((e) => e.event.kind === 'desync' || e.event.kind === 'kicked')
  if (!trouble && match.here.size < 3) trouble = `only ${[...match.here].join(',')} came back`
  if (!trouble && stopped.length > 0) trouble = JSON.stringify(stopped[0])
  if (!trouble && parted.some((p) => p.parted !== null || p.shared < 30)) trouble = `parted at ${parted.map((p) => p.parted?.step ?? '-').join('/')}`
  if (!trouble && [a, b, c].some((peer) => [0, 1, 2].some((tribe) => peer.core.aiEnabled(tribe)))) trouble = 'the AI still has a tribe'
  if (trouble) {
    bad += 1
    check(`seed ${seed}: everyone back, and every core alike`, false, trouble)
  }
  loopback.dispose()
}
check('every seed ended with everyone back and every checkpoint equal', bad === 0,
  `${returns} returns, ${overlaps} departures while another was on its way back, ${retries} had to try again`)

finish('rejoin')
process.exit()
