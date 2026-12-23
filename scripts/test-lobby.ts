/**
 * The lobby, headless: what two pages must agree on before a match, and the
 * relay that introduces them.
 *
 * - The relay (server/signal.mjs) makes rooms by code, lets up to four in,
 *   says who came and went, and hands an SDP or ICE candidate from one member
 *   to another — copied field by field, so anything else (a frame, a command)
 *   is refused, not passed on. Once locked, a room takes nobody new, but
 *   lets back in whoever shows the pass its match was locked with.
 * - The lobby's pure parts: the fingerprint two members compare (the world's
 *   canonical text, the core version, the command table) and the reason given
 *   when they differ; the tribes people can play and who gets which; the
 *   plans refused; the seats a plan makes.
 * - The world builder's take on a match: people's tribes are nobody's AI, the
 *   rest are the AI's, and single player is as it was.
 * - What the page shows: the HUD's match line, the desync panel's text, the
 *   code box, and where the relay and the ICE servers come from.
 *
 * Run: npm run test:lobby
 */
import { startSignal } from '../server/signal.mjs'
import { controlOf } from '../src/world/build.ts'
import { netConfig, PUBLIC_STUN } from '../src/net/config.ts'
import {
  defaultTribes,
  fingerprintOf,
  mismatch,
  planProblem,
  playableTribes,
  scenarioHash,
  seatsOf,
  type MatchPlan,
} from '../src/net/lobby.ts'
import { COMMAND_TABLE_ID } from '../src/sim/commands.ts'
import { netLine } from '../src/ui/hud.ts'
import { cleanCode, memberLabel } from '../src/ui/lobby.ts'
import { desyncText, readPlace, rejoinQuery } from '../src/net/play.ts'
import { parseScenario, type Scenario } from '../src/world/schema.ts'
import { skirmishWorld } from '../src/world/skirmish.ts'
import { readFileSync } from 'node:fs'
import { check, finish } from './lib/check.ts'

// --- the relay ------------------------------------------------------------------------

type Message = Record<string, unknown> & { type: string }

/** A member's socket, with every message it was sent kept to wait on. */
async function member(port: number) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`)
  const inbox: Message[] = []
  const waiting: { test: (m: Message) => boolean; resolve: (m: Message) => void }[] = []
  socket.onmessage = (event: MessageEvent) => {
    const message = JSON.parse(String(event.data)) as Message
    const at = waiting.findIndex((w) => w.test(message))
    if (at >= 0) waiting.splice(at, 1)[0]!.resolve(message)
    else inbox.push(message)
  }
  await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = reject
  })
  return {
    send: (message: unknown) => socket.send(typeof message === 'string' ? message : JSON.stringify(message)),
    sendBinary: (bytes: Uint8Array<ArrayBuffer>) => socket.send(bytes),
    next(test: (m: Message) => boolean = () => true, ms = 2000): Promise<Message | null> {
      const at = inbox.findIndex(test)
      if (at >= 0) return Promise.resolve(inbox.splice(at, 1)[0]!)
      return new Promise((resolve) => {
        const entry = { test, resolve: (m: Message | null) => resolve(m) }
        waiting.push(entry as never)
        setTimeout(() => {
          const index = waiting.indexOf(entry as never)
          if (index >= 0) {
            waiting.splice(index, 1)
            resolve(null)
          }
        }, ms)
      })
    },
    /** Nothing of this type arrives within `ms`. */
    async silent(type: string, ms = 300) {
      return (await this.next((m) => m.type === type, ms)) === null
    },
    close: () => socket.close(),
  }
}

{
  const relay = await startSignal({ port: 0, host: '127.0.0.1', log: () => {} })
  try {
    const host = await member(relay.port)
    host.send({ type: 'create' })
    const made = await host.next((m) => m.type === 'room')
    const code = String(made?.room)
    check('the relay makes a room with a five-letter code, its maker member 0',
      /^[A-Z2-9]{5}$/.test(code) && made?.you === 0 && Array.isArray(made?.peers) && (made.peers as unknown[]).length === 0, code)

    const stray = await member(relay.port)
    stray.send({ type: 'join', room: 'ZZZZZ' })
    const noRoom = await stray.next((m) => m.type === 'error')
    check('a code with no room is refused, saying so', String(noRoom?.reason).includes('no room'), String(noRoom?.reason))
    stray.close()

    const guest = await member(relay.port)
    guest.send({ type: 'join', room: code.toLowerCase() })
    const joined = await guest.next((m) => m.type === 'room')
    const told = await host.next((m) => m.type === 'peer')
    check('a joiner gets the next id and who is already there; the room hears of it',
      joined?.you === 1 && JSON.stringify(joined.peers) === '[0]' && told?.id === 1)

    guest.send({ type: 'signal', to: 0, description: { type: 'offer', sdp: 'v=0 offer', frame: [1, 2, 3] }, command: 'castSpell' })
    const offer = await host.next((m) => m.type === 'signal')
    check('an offer is handed across, and only the offer: nothing that rode along with it',
      JSON.stringify(offer) === JSON.stringify({ type: 'signal', from: 1, description: { type: 'offer', sdp: 'v=0 offer' } }),
      JSON.stringify(offer))

    host.send({ type: 'signal', to: 1, candidate: { candidate: 'candidate:1 1 udp 1 127.0.0.1 5000 typ host', sdpMid: '0', sdpMLineIndex: 0, extra: 'x' } })
    const ice = await guest.next((m) => m.type === 'signal')
    check('an ICE candidate is handed across with its four fields alone',
      JSON.stringify(ice?.candidate) === JSON.stringify({ candidate: 'candidate:1 1 udp 1 127.0.0.1 5000 typ host', sdpMid: '0', sdpMLineIndex: 0, usernameFragment: null }))
    host.send({ type: 'signal', to: 1, candidate: null })
    const last = await guest.next((m) => m.type === 'signal')
    check('and the end of candidates too', last !== null && last.candidate === null)

    guest.send({ type: 'signal', to: 0, frame: [1, 2, 3] })
    guest.send({ type: 'signal', to: 0, description: { type: 'rollback', sdp: 'x' } })
    guest.send({ type: 'signal', to: 0, candidate: { candidate: 7 } })
    const refusals = [await guest.next((m) => m.type === 'error'), await guest.next((m) => m.type === 'error'), await guest.next((m) => m.type === 'error')]
    check('game data is not a signal: anything but SDP or ICE is refused, not relayed',
      refusals.every((r) => r !== null) && (await host.silent('signal')), refusals.map((r) => r?.reason).join('; '))
    guest.sendBinary(new Uint8Array([1, 7, 0, 0]))
    check('and so is anything binary', (await guest.next((m) => m.type === 'error')) !== null && (await host.silent('signal')))
    const big = await member(relay.port)
    const bigClosed = new Promise((resolve) => setTimeout(() => resolve(false), 2000))
    big.send({ type: 'join', room: code, pad: 'x'.repeat(20_000) })
    check('a message past the size limit gets nowhere', (await Promise.race([big.next((m) => m.type === 'room', 500), bigClosed])) === null)
    big.close()

    const others = [await member(relay.port), await member(relay.port)]
    for (const other of others) other.send({ type: 'join', room: code })
    const fourth = await others[1]!.next((m) => m.type === 'room')
    const fifth = await member(relay.port)
    fifth.send({ type: 'join', room: code })
    const full = await fifth.next((m) => m.type === 'error')
    check('a room holds four, as a world holds four tribes', fourth?.you !== undefined && String(full?.reason).includes('full'), String(full?.reason))
    fifth.close()

    others[1]!.close()
    const gone = await host.next((m) => m.type === 'gone')
    check('the room hears when a member goes', gone?.id === fourth?.you)

    guest.send({ type: 'lock' })
    const late = await member(relay.port)
    late.send({ type: 'join', room: code })
    const stillOpen = await late.next((m) => m.type === 'room')
    check('only the maker can lock a room', stillOpen !== null)
    late.close()
    const pass = 'c0ffee'.repeat(5)
    host.send({ type: 'lock', pass })
    await new Promise((resolve) => setTimeout(resolve, 100))
    const later = await member(relay.port)
    later.send({ type: 'join', room: code })
    const started = await later.next((m) => m.type === 'error')
    check('a locked room takes nobody new', String(started?.reason).includes('started'), String(started?.reason))
    later.send({ type: 'join', room: code, pass: 'c0ffee'.repeat(4) })
    check('nor for a pass that is not the match\'s', (await later.next((m) => m.type === 'error')) !== null)
    // The page it left may not be known to be gone yet: past four, for a while.
    const back = [await member(relay.port), await member(relay.port), await member(relay.port)]
    for (const socket of back) socket.send({ type: 'join', room: code, pass })
    const returned = await Promise.all(back.map((socket) => socket.next((m) => m.type === 'room')))
    check('but a player who shows it is let back in, as a new member', returned.every((m) => m !== null) &&
      Number(returned[0]?.you) > Number(fourth?.you) && (returned[0]?.peers as number[]).includes(0),
      returned.map((m) => String(m?.you)).join(', '))
    const more = [await member(relay.port), await member(relay.port), await member(relay.port)]
    for (const socket of more) socket.send({ type: 'join', room: code, pass })
    const answers = await Promise.all(more.map((socket) => socket.next()))
    check('though not without end', answers.some((m) => String(m?.reason).includes('full')))
    for (const socket of [later, ...back, ...more]) socket.close()

    const open = await member(relay.port)
    open.send({ type: 'create' })
    const plain = String((await open.next((m) => m.type === 'room'))?.room)
    open.send({ type: 'lock' })
    await new Promise((resolve) => setTimeout(resolve, 100))
    const none = await member(relay.port)
    none.send({ type: 'join', room: plain, pass: null })
    check('a room locked without a pass has no way back', (await none.next((m) => m.type === 'error')) !== null)
    for (const socket of [open, none]) socket.close()

    for (const socket of [host, guest, others[0]!]) socket.close()
    await new Promise((resolve) => setTimeout(resolve, 200))
    check('an empty room is gone', !relay.rooms.has(code))
  } finally {
    await relay.close()
  }
}

// --- what two members agree on ----------------------------------------------------------

const threeFires = parseScenario(JSON.parse(readFileSync(new URL('../public/worlds/three-fires.json', import.meta.url), 'utf8')))
const random = skirmishWorld(7)
{
  const a = fingerprintOf(threeFires, '0.15.0')
  check('a world hashes the same every time, and to its canonical text', scenarioHash(threeFires) === scenarioHash(parseScenario(JSON.parse(JSON.stringify(threeFires)))) &&
    /^[0-9a-f]{8}$/.test(a.scenario) && a.table === COMMAND_TABLE_ID)
  check('the same world, core and commands: nothing in the way', mismatch(a, fingerprintOf(threeFires, '0.15.0')) === null)
  const moved: Scenario = { ...threeFires, tribes: threeFires.tribes.map((t, i) => (i === 1 ? { ...t, braves: (t.braves ?? 0) + 1 } : t)) }
  const world = mismatch(fingerprintOf(moved, '0.15.0'), a)
  check('one brave more is another world, and the refusal says so', world !== null && world.startsWith('the world differs'), String(world))
  const core = mismatch(fingerprintOf(threeFires, '0.14.0'), a)
  check('another core version is refused, naming both', core !== null && core.includes('0.14.0') && core.includes('0.15.0'), String(core))
  const table = mismatch({ ...a, table: a.table ^ 1 }, a)
  check('another command table is refused', table !== null && table.startsWith('the commands differ'), String(table))
  check('a seed draws the same world on both sides, and another seed another',
    scenarioHash(skirmishWorld(7)) === scenarioHash(random) && scenarioHash(skirmishWorld(8)) !== scenarioHash(random))
}

// --- who plays what ------------------------------------------------------------------------

{
  const playable = playableTribes(threeFires)
  check('the tribes people can play: the world\'s own player first, every non-empty tribe',
    playable[0]?.tribe === threeFires.tribes.find((t) => t.control === 'player')?.tribe &&
      playable.length === threeFires.tribes.filter((t) => t.control !== 'none').length,
    playable.map((t) => `${t.tribe} ${t.name}`).join(', '))
  check('one each, in that order', JSON.stringify(defaultTribes(threeFires, 2)) === JSON.stringify(playable.slice(0, 2).map((t) => t.tribe)))
  check('and none when there are more players than tribes', defaultTribes(threeFires, playable.length + 1) === null)
  const plan: MatchPlan = { world: { world: 'three-fires' }, seed: 4242, order: [0, 3], tribes: [0, 1] }
  check('a good plan passes', planProblem(plan, threeFires) === null)
  const bad: [string, MatchPlan][] = [
    ['alone', { ...plan, order: [0], tribes: [0] }],
    ['two on one tribe', { ...plan, tribes: [1, 1] }],
    ['a tribe the world lacks', { ...plan, tribes: [0, 3] }],
    ['a tribe short', { ...plan, tribes: [0] }],
    ['the same member twice', { ...plan, order: [0, 0] }],
    ['a seed past 32 bits', { ...plan, seed: 2 ** 33 }],
  ]
  for (const [what, wrong] of bad) {
    const problem = planProblem(wrong, threeFires)
    check(`a plan with ${what} is refused`, problem !== null, String(problem))
  }
  const seats = seatsOf(plan)
  check('each peer\'s seat is its own tribe and no say over the world',
    JSON.stringify(seats) === JSON.stringify([{ tribe: 0, controls: [0], world: false }, { tribe: 1, controls: [1], world: false }]))

  const tribes = threeFires.tribes
  const match = tribes.map((t) => controlOf(t, { humans: [0, 2] }))
  check('in a match, people\'s tribes are theirs and every other is the AI\'s',
    tribes.every((t, i) => match[i] === (t.control === 'none' ? 'none' : [0, 2].includes(t.tribe) ? 'player' : 'ai')),
    match.join(', '))
  const unclaimed = tribes.find((t) => t.control === 'player')!
  check('the world\'s own player goes to the AI when nobody takes it', controlOf(unclaimed, { humans: [9] }) === 'ai')
  check('single player is as it was', tribes.every((t) => controlOf(t, {}) === t.control && controlOf(t, { allAi: true }) === 'ai'))
}

// --- what the page shows --------------------------------------------------------------------

{
  check('the HUD says who the match is waiting for', netLine({ waitingFor: ['Red', 'Yellow'], delay: 3, rttMs: 80, notice: null }) === 'waiting for Red, Yellow…')
  const quiet = netLine({ waitingFor: [], delay: 4, rttMs: 61.7, notice: 'Red left; the AI plays them from step 807' })
  check('and otherwise how the link stands, and the latest news', quiet.includes('4 steps') && quiet.includes('62 ms') && quiet.includes('step 807'), quiet)
  const desync = desyncText(1300, 0x1a2b3c4d, 0xdeadbeef, 'Red')
  check('the desync panel names the checkpoint and both hashes', desync.includes('step 1300') && desync.includes('1a2b3c4d') && desync.includes('deadbeef') && desync.includes('Red'), desync)
  check('the code box takes a code however it is typed', cleanCode(' kr-bvk ') === 'KRBVK')
  check('the host\'s list names members', memberLabel(0, true, '0.15.0') === 'You (host)' && memberLabel(2, false, '0.15.0') === 'Player 3 · core 0.15.0')

  const place = { room: 'KRBVK', peer: 2, pass: 'c0ffee' }
  check('a tab\'s place in a match reads back, and nothing else does',
    JSON.stringify(readPlace(JSON.stringify(place))) === JSON.stringify(place) &&
      [null, '', '{', '7', '{"room":"KRBVK","peer":"2","pass":"x"}'].every((text) => readPlace(text) === null))
  check('the way back keeps how the page is run, and drops what it was opened to play',
    rejoinQuery('KRBVK', '?host&world=three-fires&seed=4&signal=ws://r:1&stun=none') === '?signal=ws%3A%2F%2Fr%3A1&stun=none&rejoin=KRBVK',
    rejoinQuery('KRBVK', '?host&world=three-fires&seed=4&signal=ws://r:1&stun=none'))

  const page = { protocol: 'https:', hostname: 'game.example' }
  const plain = netConfig(new URLSearchParams(), {}, page)
  check('the relay defaults to this host over wss, ICE to public STUN',
    plain.signalUrl === 'wss://game.example:8787' && plain.iceServers.length === 1 && plain.iceServers[0] === PUBLIC_STUN, plain.signalUrl)
  const configured = netConfig(new URLSearchParams(), {
    VITE_SIGNAL_URL: 'wss://relay.example/signal',
    VITE_TURN_URLS: 'turn:turn.example:3478, turns:turn.example:5349',
    VITE_TURN_USERNAME: 'user',
    VITE_TURN_CREDENTIAL: 'secret',
  }, page)
  const turn = configured.iceServers[1]
  check('a TURN server is configuration: urls, username and credential',
    configured.signalUrl === 'wss://relay.example/signal' && JSON.stringify(turn) === JSON.stringify({ urls: ['turn:turn.example:3478', 'turns:turn.example:5349'], username: 'user', credential: 'secret' }))
  const local = netConfig(new URLSearchParams('signal=ws://127.0.0.1:9&stun=none'), {}, { protocol: 'http:', hostname: 'localhost' })
  check('the page can name its relay and go without STUN', local.signalUrl === 'ws://127.0.0.1:9' && local.iceServers.length === 0)
}

finish('lobby')
