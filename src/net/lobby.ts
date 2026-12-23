import { COMMAND_TABLE_ID, fnv1a, type Seat } from '../sim/commands'
import { stringifyScenario } from '../world/format'
import type { Scenario } from '../world/schema'
import { bridgeMesh, type Bridge } from './bridge'
import { createMesh, type Mesh } from './mesh'
import { openSignal, type SignalClient } from './signal'

/**
 * The lobby: a room, who is in it, and the match they agree to play.
 *
 * The host makes a room and gets its code; each joiner enters the code, and
 * every member opens data channels to every other (./mesh). The host then
 * names the match — the world, the match seed, which tribe each member plays —
 * and sends it out. Before anyone plays, each member builds its own copy of
 * that world from its own files and compares, with the host's:
 *
 *   - the hash of the world's canonical text (stringifyScenario),
 *   - the core's version, and
 *   - the command table's id (COMMAND_TABLE_ID),
 *
 * and refuses on any difference, saying which. Only when every member has
 * accepted does the host say go. Lockstep needs nothing else to agree on: the
 * same world, core and commands, applied on the same steps, are the same
 * match on every machine.
 *
 * A match under way keeps its door open to its own players: one that lost its
 * page comes back to the room with the match's pass (`openRejoin`), links to
 * everyone again, and each lets it back into its place (`keepDoor`). What it is
 * sent of the match itself goes over the game channels: src/sim/lockstep.ts.
 *
 * Everything here is protocol, no DOM: the page's panel (src/ui/lobby.ts) and
 * the two-browser test drive the same object.
 */

/** A world every member can build from its own files: a shipped world, or one from a seed. */
export type WorldRef = { readonly world: string } | { readonly random: number }

export type MatchPlan = {
  readonly world: WorldRef
  /** The match seed, which every member builds with. */
  readonly seed: number
  /** Member ids in lockstep order: a member's place here is its peer index. The host is first. */
  readonly order: readonly number[]
  /** The tribe each peer plays, by peer index. */
  readonly tribes: readonly number[]
}

/** What two members must hold the same before they play together. */
export type Fingerprint = { readonly scenario: string; readonly core: string; readonly table: number }

/** A tribe someone can play: any the world does not leave empty. */
export type Playable = { readonly tribe: number; readonly name: string }

export type LobbyMember = {
  readonly id: number
  /** Its core version and command table, once it has said hello. */
  readonly core: string | null
  readonly table: number | null
  /** Who it has open channels to. */
  readonly links: readonly number[]
}

/** A player's place in a match: all a page needs to come back to it. */
export type Place = {
  readonly room: string
  /** Its peer index. */
  readonly peer: number
  /** The match's secret, which only its players were told. */
  readonly pass: string
}

export type AgreedMatch = {
  readonly plan: MatchPlan
  readonly scenario: Scenario
  /** This member's peer index. */
  readonly self: number
  readonly place: Place
  /** Set when this page is coming back to it: `HostOptions.lockstep.returning`. */
  readonly returning: { readonly absent: readonly number[] } | null
  /** Every peer's seat, by peer index: `HostOptions.lockstep.seats`. */
  readonly seats: readonly Seat[]
  /** The host's `net` port: transfer it with the core's `init`. */
  readonly net: MessagePort
  readonly mesh: Mesh
  /** Closes every channel and the relay. The match is over for this page. */
  readonly leave: () => void
}

export type Lobby = {
  readonly room: string
  readonly you: number
  readonly host: boolean
  /** Everyone else in the room with an open channel, by id. */
  readonly members: readonly LobbyMember[]
  /** A line for the panel: what is happening, or what went wrong. */
  readonly status: string
  /** Called after anything above changes. */
  onChange: (() => void) | null
  /** The host: everyone is joined to everyone, and has said hello. */
  readonly ready: boolean
  /** The host: send the plan; resolves once every member accepted and was told to go. */
  start: (plan: Omit<MatchPlan, 'order'> & { readonly order?: readonly number[] }) => Promise<void>
  /** Settles once a match is agreed and started, with everything the page needs to play it. */
  readonly agreed: Promise<AgreedMatch>
  leave: () => void
}

export type LobbyOptions = {
  readonly signalUrl: string
  readonly iceServers: readonly RTCIceServer[]
  /** null makes a room; a code joins one. */
  readonly room: string | null
  /** The core version this page runs. */
  readonly core: string
  /** Builds a world from its reference, from this page's own files. */
  readonly load: (world: WorldRef) => Promise<Scenario>
  /** How long the host waits for every member to accept. */
  readonly acceptTimeoutMs?: number
}

type LobbyMessage =
  | { readonly type: 'hello'; readonly core: string; readonly table: number; readonly links: readonly number[] }
  | { readonly type: 'start'; readonly plan: MatchPlan; readonly fingerprint: Fingerprint; readonly pass: string }
  | { readonly type: 'accept' }
  | { readonly type: 'refuse'; readonly reason: string }
  | { readonly type: 'go' }
  | { readonly type: 'abort'; readonly reason: string }
  /** A player back on a new page, to everyone in the match. Answered with a welcome, or a refusal. */
  | { readonly type: 'rejoin'; readonly peer: number; readonly pass: string; readonly core: string; readonly table: number }
  | {
      readonly type: 'welcome'
      readonly plan: MatchPlan
      readonly fingerprint: Fingerprint
      /** Who has each place now, by peer index; null where nobody is. */
      readonly members: readonly (number | null)[]
    }

// --- pure ------------------------------------------------------------------------

/** The hash of a world's canonical text, as hex: the same world, the same hash, on any machine. */
export function scenarioHash(scenario: Scenario): string {
  return fnv1a(stringifyScenario(scenario)).toString(16).padStart(8, '0')
}

export function fingerprintOf(scenario: Scenario, core: string): Fingerprint {
  return { scenario: scenarioHash(scenario), core, table: COMMAND_TABLE_ID }
}

/** Why two members cannot play together, or null when they can. */
export function mismatch(ours: Fingerprint, theirs: Fingerprint): string | null {
  if (ours.core !== theirs.core) {
    return `the core differs: this page runs ${ours.core}, the host ${theirs.core}`
  }
  if (ours.table !== theirs.table) {
    return `the commands differ: this page's table is ${hex(ours.table)}, the host's ${hex(theirs.table)}`
  }
  if (ours.scenario !== theirs.scenario) {
    return `the world differs: this page's copy hashes to ${ours.scenario}, the host's to ${theirs.scenario}`
  }
  return null
}

/** The tribes people can play, the world's own player first. */
export function playableTribes(scenario: Scenario): Playable[] {
  const playable = scenario.tribes
    .filter((tribe) => tribe.control !== 'none')
    .map((tribe) => ({ tribe: tribe.tribe, name: tribe.name ?? DEFAULT_NAMES[tribe.tribe] ?? `Tribe ${tribe.tribe}`, player: tribe.control === 'player' }))
  playable.sort((a, b) => Number(b.player) - Number(a.player))
  return playable.map(({ tribe, name }) => ({ tribe, name }))
}

const DEFAULT_NAMES = ['Blue', 'Red', 'Yellow', 'Green']

/** One tribe each, in the world's order; null when there are more members than tribes. */
export function defaultTribes(scenario: Scenario, members: number): number[] | null {
  const playable = playableTribes(scenario)
  return members <= playable.length ? playable.slice(0, members).map((tribe) => tribe.tribe) : null
}

/** What is wrong with a plan for this world, or null. */
export function planProblem(plan: MatchPlan, scenario: Scenario): string | null {
  if (plan.order.length < 2) return 'a match needs two players or more'
  if (plan.tribes.length !== plan.order.length) return 'every player needs a tribe'
  if (new Set(plan.order).size !== plan.order.length) return 'a member is in the match twice'
  if (new Set(plan.tribes).size !== plan.tribes.length) return 'two players have the same tribe'
  const playable = new Set(playableTribes(scenario).map((tribe) => tribe.tribe))
  const outside = plan.tribes.find((tribe) => !playable.has(tribe))
  if (outside !== undefined) return `this world has no tribe ${outside} to play`
  if (!Number.isInteger(plan.seed) || plan.seed < 0 || plan.seed > 0xffffffff) return 'the match seed is not a 32-bit number'
  return null
}

/** Each peer's seat: its own tribe, and no say over the world (the brush is single player's). */
export function seatsOf(plan: MatchPlan): Seat[] {
  return plan.tribes.map((tribe) => ({ tribe, controls: [tribe], world: false }))
}

const hex = (value: number) => value.toString(16).padStart(8, '0')

/** A message from another member, checked: anything can arrive on a channel. */
function readMessage(value: unknown): LobbyMessage | null {
  if (!value || typeof value !== 'object') return null
  const message = value as Record<string, unknown>
  const whole = (x: unknown): x is number => Number.isInteger(x)
  const wholes = (x: unknown): x is number[] => Array.isArray(x) && x.every(whole)
  const isPass = (x: unknown): x is string => typeof x === 'string' && x.length <= 64
  switch (message.type) {
    case 'hello':
      return typeof message.core === 'string' && whole(message.table) && wholes(message.links)
        ? { type: 'hello', core: message.core, table: message.table, links: message.links }
        : null
    case 'rejoin':
      return whole(message.peer) && isPass(message.pass) && typeof message.core === 'string' && whole(message.table)
        ? { type: 'rejoin', peer: message.peer, pass: message.pass, core: message.core, table: message.table }
        : null
    case 'start':
    case 'welcome': {
      const plan = message.plan as Record<string, unknown> | null
      const print = message.fingerprint as Record<string, unknown> | null
      if (!plan || !print || !wholes(plan.order) || !wholes(plan.tribes) || !whole(plan.seed)) return null
      const world = plan.world as Record<string, unknown> | null
      const ref: WorldRef | null =
        world && typeof world.world === 'string' ? { world: world.world }
        : world && whole(world.random) ? { random: world.random }
        : null
      if (!ref || typeof print.scenario !== 'string' || typeof print.core !== 'string' || !whole(print.table)) return null
      const agreed = {
        plan: { world: ref, seed: plan.seed, order: plan.order, tribes: plan.tribes },
        fingerprint: { scenario: print.scenario, core: print.core, table: print.table },
      }
      if (message.type === 'start') return isPass(message.pass) ? { type: 'start', ...agreed, pass: message.pass } : null
      const { members } = message
      return Array.isArray(members) && members.length === plan.order.length && members.every((x) => x === null || whole(x))
        ? { type: 'welcome', ...agreed, members: members as (number | null)[] }
        : null
    }
    case 'accept':
    case 'go':
      return { type: message.type }
    case 'refuse':
    case 'abort':
      return { type: message.type, reason: typeof message.reason === 'string' ? message.reason.slice(0, 300) : 'no reason given' }
    default:
      return null
  }
}

/** 128 random bits, as hex. */
const freshPass = () => Array.from(crypto.getRandomValues(new Uint32Array(4)), hex).join('')

// --- a match under way ---------------------------------------------------------------

type Door = {
  readonly mesh: Mesh
  readonly bridge: Bridge
  readonly plan: MatchPlan
  readonly fingerprint: Fingerprint
  readonly place: Place
}

/** Answers a player asking for its place back: the place, or why not. */
function answerReturn({ mesh, bridge, plan, fingerprint, place }: Door, from: number, message: LobbyMessage) {
  if (message.type !== 'rejoin') return
  const refuse = (reason: string) => mesh.sendLobby(from, { type: 'refuse', reason })
  if (message.pass !== place.pass) return refuse('this page is not in the match')
  if (message.peer === place.peer || !(message.peer in plan.tribes)) return refuse('that place is not free')
  const problem = mismatch({ ...fingerprint, core: message.core, table: message.table }, fingerprint)
  if (problem) return refuse(problem)
  bridge.readmit(message.peer, from)
  mesh.sendLobby(from, { type: 'welcome', plan, fingerprint, members: [...bridge.members] })
}

/** Lets the match's own players back in, for as long as it runs. */
function keepDoor(door: Door) {
  door.mesh.handlers.lobby = (from, value) => {
    const message = readMessage(value)
    if (message) answerReturn(door, from, message)
  }
}

export type RejoinOptions = Pick<LobbyOptions, 'signalUrl' | 'iceServers' | 'core' | 'load'> & {
  readonly place: Place
  /** How long the players still there have to answer. */
  readonly timeoutMs?: number
}

/**
 * Comes back to a match from a new page: into its room, a channel to everyone
 * still playing, and each one's word that the place is ours again. Resolves
 * with the match as a new one does, its world loaded but not yet built.
 */
export async function openRejoin(options: RejoinOptions): Promise<AgreedMatch> {
  const { place, core } = options
  const signal = await openSignal(options.signalUrl, place.room, place.pass)
  const mesh = createMesh(signal, options.iceServers)
  let door: Door | null = null
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(door ? 'Not every player could be reached' : `Nobody in room ${place.room} answered`)),
        options.timeoutMs ?? 15_000,
      )
      const welcomed = new Set<number>()
      // Others on their way back too, who asked before we could tell them anything.
      const early: [number, LobbyMessage][] = []
      const settle = () => {
        if (!door?.bridge.members.every((member) => member === null || member === mesh.you || welcomed.has(member))) return
        clearTimeout(timer)
        if (welcomed.size > 0) resolve()
        else reject(new Error('Everyone else has left the match'))
      }
      mesh.handlers.open = (id) =>
        mesh.sendLobby(id, { type: 'rejoin', peer: place.peer, pass: place.pass, core, table: COMMAND_TABLE_ID })
      mesh.handlers.closed = (id) => {
        welcomed.delete(id)
        settle()
      }
      mesh.handlers.lobby = (from, value) => {
        const message = readMessage(value)
        if (message?.type === 'refuse') {
          clearTimeout(timer)
          reject(new Error(`Not let back in: ${message.reason}`))
        } else if (message?.type === 'welcome') {
          if (!door) {
            const { plan, fingerprint, members } = message
            door = { mesh, plan, fingerprint, place, bridge: bridgeMesh(mesh, members, true) }
            for (const [id, asked] of early) answerReturn(door, id, asked)
          }
          welcomed.add(from)
          settle()
        } else if (message) {
          if (door) answerReturn(door, from, message)
          else early.push([from, message])
        }
      }
      // The newcomer offers, as in the lobby. A page that is gone will not answer.
      for (const id of signal.info.peers) mesh.connect(id)
    })
    const { plan, fingerprint, bridge } = door!
    keepDoor(door!)
    const scenario = await options.load(plan.world)
    const problem = planProblem(plan, scenario) ?? mismatch(fingerprintOf(scenario, core), fingerprint)
    if (problem) throw new Error(`Not the same match: ${problem}`)
    return {
      plan,
      scenario,
      self: place.peer,
      place,
      returning: { absent: bridge.members.flatMap((member, peer) => (member === null ? [peer] : [])) },
      seats: seatsOf(plan),
      net: bridge.port,
      mesh,
      leave: () => {
        bridge.dispose()
        mesh.close()
        signal.close()
      },
    }
  } catch (error) {
    // `door` as the callbacks left it, which the compiler does not follow.
    ;(door as Door | null)?.bridge.dispose()
    mesh.close()
    signal.close()
    throw error
  }
}

// --- the lobby ----------------------------------------------------------------------

const HOST = 0

export async function openLobby(options: LobbyOptions): Promise<Lobby> {
  const signal: SignalClient = await openSignal(options.signalUrl, options.room)
  const mesh = createMesh(signal, options.iceServers)
  const { room, you } = signal.info
  const isHost = you === HOST
  const acceptTimeoutMs = options.acceptTimeoutMs ?? 20_000
  const hellos = new Map<number, { core: string; table: number; links: readonly number[] }>()
  type Pending = { plan: MatchPlan; scenario: Scenario; fingerprint: Fingerprint; pass: string; bridge: Bridge }
  let status = isHost ? `Room ${room}: waiting for players` : `Joined room ${room}: connecting`
  let left = false
  /** A joiner's accepted plan, waiting for the go; the host's plan while members answer. */
  let pending: Pending | null = null
  let answers: Map<number, LobbyMessage> | null = null
  let answered: (() => void) | null = null

  let settle!: (match: AgreedMatch) => void
  let fail!: (error: Error) => void
  const agreed = new Promise<AgreedMatch>((resolve, reject) => {
    settle = resolve
    fail = reject
  })
  // A page that never waits on it should not see an unhandled rejection.
  agreed.catch(() => {})

  const lobby: Lobby = {
    room,
    you,
    host: isHost,
    get members() {
      return [...mesh.links].sort((a, b) => a - b).map((id) => {
        const hello = hellos.get(id)
        return { id, core: hello?.core ?? null, table: hello?.table ?? null, links: hello?.links ?? [] }
      })
    },
    get status() {
      return status
    },
    onChange: null,
    get ready() {
      const others = [...mesh.links]
      return (
        others.length > 0 &&
        others.every((id) => {
          const hello = hellos.get(id)
          return hello !== undefined && others.every((other) => other === id || hello.links.includes(other))
        })
      )
    },
    start: (plan) => start(plan),
    agreed,
    leave,
  }

  const changed = (next?: string) => {
    if (next !== undefined) status = next
    lobby.onChange?.()
  }

  const hello = () => {
    for (const id of mesh.links) {
      mesh.sendLobby(id, { type: 'hello', core: options.core, table: COMMAND_TABLE_ID, links: [...mesh.links] })
    }
  }

  const finish = ({ plan, scenario, fingerprint, pass, bridge }: Pending) => {
    const self = plan.order.indexOf(you)
    const place: Place = { room, peer: self, pass }
    keepDoor({ mesh, bridge, plan, fingerprint, place })
    // A link to a player coming back is not news to the lobby.
    mesh.handlers.open = undefined
    settle({
      plan,
      scenario,
      self,
      place,
      returning: null,
      seats: seatsOf(plan),
      net: bridge.port,
      mesh,
      leave: () => {
        bridge.dispose()
        leave()
      },
    })
  }

  function leave() {
    if (left) return
    left = true
    pending?.bridge.dispose()
    mesh.close()
    signal.close()
    fail(new Error('left the lobby'))
  }

  async function start(request: Omit<MatchPlan, 'order'> & { readonly order?: readonly number[] }): Promise<void> {
    if (!isHost) throw new Error('only the host starts the match')
    if (pending) throw new Error('the match is already starting')
    const plan: MatchPlan = { ...request, order: request.order ?? [you, ...lobby.members.map((member) => member.id)] }
    if (plan.order[0] !== you) throw new Error('the host plays first')
    const missing = plan.order.find((id) => id !== you && !mesh.links.has(id))
    if (missing !== undefined) throw new Error(`member ${missing} is not connected`)
    const scenario = await options.load(plan.world)
    const problem = planProblem(plan, scenario)
    if (problem) throw new Error(problem)
    const fingerprint = fingerprintOf(scenario, options.core)
    const bridge = bridgeMesh(mesh, plan.order)
    const pass = freshPass()
    const starting: Pending = { plan, scenario, fingerprint, pass, bridge }
    pending = starting
    answers = new Map()
    changed('Starting: every player is checking the world')
    const others = plan.order.filter((id) => id !== you)
    const everyone = new Promise<void>((resolve) => {
      answered = () => {
        if (others.every((id) => answers!.has(id))) resolve()
      }
    })
    for (const id of others) mesh.sendLobby(id, { type: 'start', plan, fingerprint, pass })
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), acceptTimeoutMs)
    })
    const outcome = await Promise.race([everyone.then(() => 'answered' as const), late])
    clearTimeout(timer)
    const refusals = others
      .map((id) => [id, answers!.get(id)] as const)
      .filter(([, answer]) => answer?.type !== 'accept')
      .map(([id, answer]) =>
        answer?.type === 'refuse' ? `player ${plan.order.indexOf(id) + 1} refused: ${answer.reason}`
        : outcome === 'late' ? `player ${plan.order.indexOf(id) + 1} did not answer`
        : `player ${plan.order.indexOf(id) + 1} left`,
      )
    answers = null
    answered = null
    if (refusals.length > 0 || left) {
      const reason = refusals.join('; ') || 'the host left'
      for (const id of others) mesh.sendLobby(id, { type: 'abort', reason })
      bridge.dispose()
      pending = null
      changed(`Not started: ${reason}`)
      throw new Error(reason)
    }
    signal.lock(pass)
    for (const id of others) mesh.sendLobby(id, { type: 'go' })
    changed('Go')
    finish(starting)
  }

  /** A joiner's answer to the host's plan. */
  const consider = async (plan: MatchPlan, theirs: Fingerprint, pass: string): Promise<string | null> => {
    if (plan.order[0] !== HOST) return 'the plan does not start with the host'
    if (!plan.order.includes(you)) return 'this page is not in the plan'
    const missing = plan.order.find((id) => id !== you && !mesh.links.has(id))
    if (missing !== undefined) return `this page has no channel to member ${missing}`
    let scenario: Scenario
    try {
      scenario = await options.load(plan.world)
    } catch (error) {
      return `this page cannot build the world: ${error instanceof Error ? error.message : String(error)}`
    }
    const problem = planProblem(plan, scenario) ?? mismatch(fingerprintOf(scenario, options.core), theirs)
    if (problem) return problem
    pending?.bridge.dispose()
    pending = { plan, scenario, fingerprint: theirs, pass, bridge: bridgeMesh(mesh, plan.order) }
    return null
  }

  mesh.handlers.open = () => {
    hello()
    changed(isHost ? `Room ${room}: ${mesh.links.size + 1} players` : `Room ${room}: connected to ${mesh.links.size}`)
  }
  mesh.handlers.closed = (id) => {
    hellos.delete(id)
    hello()
    if (answers && pending?.plan.order.includes(id) && !answers.has(id)) {
      answers.set(id, { type: 'refuse', reason: 'left the room' })
      answered?.()
    }
    if (!isHost && id === HOST && !pending) {
      changed('The host left the room')
      return
    }
    changed()
  }
  mesh.handlers.lobby = (from, value) => {
    const message = readMessage(value)
    if (!message) return
    if (message.type === 'hello') {
      hellos.set(from, message)
      changed()
    } else if (isHost && (message.type === 'accept' || message.type === 'refuse')) {
      answers?.set(from, message)
      answered?.()
    } else if (!isHost && from === HOST && message.type === 'start') {
      changed('The host is starting: checking the world')
      void consider(message.plan, message.fingerprint, message.pass).then((reason) => {
        if (reason) {
          mesh.sendLobby(HOST, { type: 'refuse', reason })
          changed(`Refused the match: ${reason}`)
        } else {
          mesh.sendLobby(HOST, { type: 'accept' })
          changed('Accepted: waiting for the go')
        }
      })
    } else if (!isHost && from === HOST && message.type === 'go' && pending) {
      finish(pending)
    } else if (!isHost && from === HOST && message.type === 'abort') {
      pending?.bridge.dispose()
      pending = null
      changed(`The host called it off: ${message.reason}`)
    }
  }
  signal.handlers.closed = () => {
    if (!pending) changed('The signalling relay went away')
  }

  // The newcomer offers; everyone already here answers.
  for (const id of signal.info.peers) mesh.connect(id)
  return lobby
}
