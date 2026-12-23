import { ByteReader, ByteWriter, decodeCommand, encodeCommand, readCommand, writeCommand, type TribeCommand } from './codec'
import type { Seat } from './commands'

/**
 * When each command lands, and — with peers — when the clock may move.
 *
 * Every command the host applies comes out of a session, stamped with the
 * step it lands on: the host asks `ready(step)` before it runs a step and
 * applies `take(step)` first. There are two sessions:
 *
 * - **Solo**: single player. A local command lands `inputDelay` steps from
 *   now (0 by default: the step it arrives on, as it always did), and the
 *   clock never waits.
 * - **Lockstep**: one peer of a match. Each peer sends exactly one frame per
 *   step — the commands it gives for that step, empty when it gives none, so
 *   silence can be told from lag — `delay` steps ahead of its own clock. A
 *   peer runs step N only once it holds every peer's frame for N, and applies
 *   them in peer order, so every peer applies the same commands on the same
 *   step. At every checkpoint the peers swap state hashes; the first that
 *   disagrees stops the match. When a peer goes, the rest agree on the step its
 *   tribes go to the AI (see `left`); when it comes back, one of them says in a
 *   frame which step it takes them back on, and sends it the match as it stood
 *   at that frame (see `admit`).
 *
 * Either way a command goes through the binary codec before it is applied:
 * what lands on the core is what a peer would have decoded.
 */

/** A command due on a step: who gave it, and the client's id for its result (local only). */
export type Due = {
  /** The peer that gave it; -1 for the match itself (a handover to the AI). */
  readonly peer: number
  readonly command: TribeCommand
  readonly id: number | null
}

export type NetEvent =
  /** A checkpoint two peers disagree on: the match stops there. */
  | { readonly kind: 'desync'; readonly step: number; readonly ours: number; readonly theirs: number; readonly peer: number }
  /** A peer has gone quiet; the rest are agreeing on when its tribes go to the AI. */
  | { readonly kind: 'dropping'; readonly peer: number }
  /** Agreed: from `step` on the AI plays `tribes`. */
  | { readonly kind: 'dropped'; readonly peer: number; readonly step: number; readonly tribes: readonly number[] }
  /** A command its sender's seat may not give: ignored on every peer. */
  | {
      readonly kind: 'rejected'
      readonly peer: number
      readonly step: number
      readonly op: string
      readonly tribe: number
      readonly reason: string
    }
  /** A dropped peer is back: from `step` on it plays `tribes` again. */
  | { readonly kind: 'returned'; readonly peer: number; readonly step: number; readonly tribes: readonly number[] }
  /** The others dropped this peer: it plays on alone, out of the match. */
  | { readonly kind: 'kicked' }

/** Input delay in steps: where it starts, and the range it adapts within. */
export type DelayRange = { readonly floor: number; readonly ceiling: number; readonly initial?: number }

export const DEFAULT_DELAY: Required<DelayRange> = { floor: 2, ceiling: 12, initial: 3 }

export interface Session {
  readonly self: number
  /** How many peers the match started with (1 solo). */
  readonly peerCount: number
  seatOf(peer: number): Seat
  /** A command given here, with the client's result id. Throws when it will not encode. */
  local(command: TribeCommand, id: number | null, step: number): void
  /** At the boundary before `step` runs: send whatever is owed by now. */
  pump(step: number, now: number): void
  /** Whether every command due on `step` is here. */
  ready(step: number): boolean
  /** The commands due on `step`, in the order every peer applies them. */
  take(step: number): Due[]
  /** A step just ended on a checkpoint. */
  checkpoint(step: number, hash: number): void
  receive(from: number, bytes: Uint8Array, now: number): void
  /** The transport lost `peer`. */
  left(peer: number): void
  /** The transport has a link to `peer` again: the same player, on a new page perhaps. */
  joined(peer: number): void
  /**
   * Peers the last `take` let back in on this one's word, who are owed the
   * match as it stands before those commands are applied: `sendState` to each.
   */
  takeReturning(): number[]
  /** Sends `peer` the match (`encodeMatchState`) as it stood at the boundary before `step`. */
  sendState(peer: number, step: number, match: Uint8Array): void
  /** This peer is on its way back and not yet due: its clock need not wait for real time. */
  catchingUp(step: number): boolean
  /** Peers whose frame for `step` has not come. */
  waitingFor(step: number): number[]
  readonly delay: number
  /** Smoothed round trip to the slowest peer, ms; 0 solo. */
  readonly rttMs: number
  /** Stopped for good: a desync, or this peer was dropped. */
  readonly halted: boolean
  takeEvents(): NetEvent[]
}

/** The round trip a command takes through the codec: what a peer would decode. */
function roundTrip(command: TribeCommand): TribeCommand {
  return decodeCommand(encodeCommand(command))
}

/** Commands waiting for their step, by step. */
class Schedule {
  private readonly byStep = new Map<number, Due[]>()

  add(step: number, dues: readonly Due[]) {
    const list = this.byStep.get(step)
    if (list) {
      list.push(...dues)
    } else if (dues.length > 0) {
      this.byStep.set(step, [...dues])
    }
  }

  take(step: number): Due[] {
    const list = this.byStep.get(step) ?? []
    this.byStep.delete(step)
    return list
  }

  /** The earliest step anything waits for. */
  get earliest(): number {
    let min = Infinity
    for (const step of this.byStep.keys()) min = Math.min(min, step)
    return min
  }
}

// --- solo -----------------------------------------------------------------------

export class SoloSession implements Session {
  readonly self = 0
  readonly peerCount = 1
  readonly rttMs = 0
  readonly halted = false
  private readonly schedule = new Schedule()
  private readonly seat: Seat
  readonly delay: number

  constructor(seat: Seat, delay = 0) {
    this.seat = seat
    this.delay = delay
  }

  seatOf(): Seat {
    return this.seat
  }

  local(command: TribeCommand, id: number | null, step: number) {
    this.schedule.add(step + this.delay, [{ peer: 0, command: roundTrip(command), id }])
  }

  pump() {}

  ready() {
    return true
  }

  take(step: number): Due[] {
    if (this.schedule.earliest < step) {
      throw new Error(`A command for step ${this.schedule.earliest} was still waiting at step ${step}.`)
    }
    return this.schedule.take(step)
  }

  checkpoint() {}
  receive() {}
  left() {}
  joined() {}
  sendState() {}

  takeReturning(): number[] {
    return []
  }

  catchingUp() {
    return false
  }

  waitingFor(): number[] {
    return []
  }

  takeEvents(): NetEvent[] {
    return []
  }
}

// --- lockstep -------------------------------------------------------------------

/** First byte of every message between peers. */
const KIND = { frame: 1, hash: 2, ping: 3, pong: 4, drop: 5, rejoin: 6, state: 7 } as const

/** How often a peer pings the others, in ms. */
const PING_EVERY_MS = 250
/** How often the input delay may move one step towards what the round trip asks. */
const ADAPT_EVERY_MS = 1000
/**
 * Steps between the match a returning peer is sent and the step its frames
 * are due from: time for it to arrive, load and catch up before anyone waits.
 * Never less than two input delays, so no frame it sent before it left can be
 * taken for one of these.
 */
const RETURN_AFTER_STEPS = 40
/** A state goes out in pieces: some browsers will not send a message over 64 KiB. */
const STATE_CHUNK_BYTES = 48 * 1024
/** Messages kept from a peer on its way back, until the frame that lets it in comes up. */
const MAX_EARLY = 4096

export type LockstepOptions = {
  /** This peer's place in `seats`. */
  readonly self: number
  /** Every peer's seat, in peer order: the order frames are applied in. */
  readonly seats: readonly Seat[]
  /** The step the match starts on: the first every peer sends a frame for. */
  readonly start: number
  /** Real milliseconds per step, for turning a round trip into steps. */
  readonly stepRealMs: number
  readonly delay?: DelayRange
  /** Sends a message to every other peer, or to `to` alone. */
  readonly send: (bytes: Uint8Array, to?: number) => void
  /** This peer is coming back to a match under way: what it was sent (`start` is its step). */
  readonly returning?: ReturnState
}

/**
 * A departure being agreed. Each peer says how far it holds the gone one's
 * frames *and* who it counts, its view, and says so again whenever that
 * changes. A view everyone in it has spoken in is the agreement: see `settle`.
 */
type Departure = {
  /** The views we have spoken in, in order. */
  readonly views: number[]
  /** Peers known to have gone since it began, ours or anyone's word, a bit each. Only grows. */
  out: number
  /** Everything said, ours and theirs, first hand or passed on: view → peer → how far it holds. */
  readonly said: Map<number, Map<number, number>>
}

/** A view as one number: who is here, a bit each, and above those who has gone since. */
const OUT_SHIFT = 256
const viewOf = (here: number, out: number) => here + out * OUT_SHIFT
const outOf = (view: number) => Math.floor(view / OUT_SHIFT)
const isIn = (mask: number, peer: number) => ((mask >> peer) & 1) !== 0

/** Steps a peer's frames are not due: from its handover until it is back, if it is. */
type Absence = { readonly from: number; readonly until: number }

/** `peer` is back in the match, its frames due from step `at`: on the page that asked with this number. */
type Return = { readonly peer: number; readonly at: number; readonly page: number }

type Held = { readonly dues: readonly Due[]; readonly returns: readonly Return[] }

/** What a returning peer is sent: the match at `step`, and what lockstep holds from there on. */
export type ReturnState = {
  readonly step: number
  /** Every absence so far, by peer; the returning peer's own ends on the step it is due. */
  readonly absences: readonly (readonly Absence[])[]
  /** Frame bodies for `step` and after, by the peer that gave them. */
  readonly frames: readonly { readonly peer: number; readonly body: Uint8Array }[]
  /** The match itself: `decodeMatchState` (./save). */
  readonly match: Uint8Array
}

const isOpen = (absence: Absence) => absence.until === Infinity

export class LockstepSession implements Session {
  readonly self: number
  readonly peerCount: number
  private readonly seats: readonly Seat[]
  private readonly stepRealMs: number
  private readonly floor: number
  private readonly ceiling: number
  private readonly sendRaw: (bytes: Uint8Array, to?: number) => void
  private current: number
  /** Every step up to here has been taken: its commands applied or on their way. */
  private taken: number
  private readonly frames = new Map<number, Map<number, Held>>()
  /** Per peer: the first step whose frame has not come, and the ones past it that have. */
  private readonly contiguous: number[]
  private readonly ahead: Set<number>[]
  /** Raw frame bodies by peer and step, kept a while to relay when their sender goes. */
  private readonly recent: Map<number, Uint8Array>[]
  private sentThrough: number
  private queue: { command: TribeCommand; id: number | null }[] = []
  /**
   * When each peer's tribes were the AI's: agreed handovers, and returns. The
   * last one is open while the peer is gone. How many there are numbers a
   * peer's departures, so word of one is never taken for word of the next.
   */
  private readonly absences: Absence[][]
  /** Peers being dropped, until the step is agreed. */
  private readonly dropping = new Map<number, Departure>()
  /** Peers the transport has no link to. */
  private readonly unlinked = new Set<number>()
  /** Peers who have asked to come back, by the number of the page that asked. */
  private readonly wanting = new Map<number, number>()
  /** Those a frame of ours already lets in, until it comes up. */
  private readonly offered = new Set<number>()
  /** Let in by our frame, and owed the match. */
  private returning: number[] = []
  /** Messages from, or about, a gone peer that belong after its return. */
  private readonly early = new Map<number, Uint8Array[]>()
  /** Peers let in whose first frame has not come: the step they catch up from, and the page let in. */
  private readonly catching = new Map<number, { readonly from: number; readonly page: number }>()
  private readonly ourHashes = new Map<number, number>()
  private readonly theirHashes = new Map<number, Map<number, number>>()
  private readonly rtt: (number | null)[]
  private readonly rttDeviation: number[]
  private lastPing = -Infinity
  private lastAdapt = -Infinity
  private currentDelay: number
  private stopped = false
  private events: NetEvent[] = []

  constructor(options: LockstepOptions) {
    const delay = { ...DEFAULT_DELAY, ...options.delay }
    this.self = options.self
    this.seats = options.seats
    this.peerCount = options.seats.length
    this.stepRealMs = options.stepRealMs
    this.floor = Math.max(1, delay.floor)
    this.ceiling = Math.max(this.floor, delay.ceiling)
    this.currentDelay = Math.min(this.ceiling, Math.max(this.floor, delay.initial))
    this.sendRaw = options.send
    this.current = options.start
    this.taken = options.start - 1
    this.sentThrough = options.start - 1
    this.absences = this.seats.map((_, peer) => [...(options.returning?.absences[peer] ?? [])])
    this.contiguous = this.seats.map(() => options.start)
    this.ahead = this.seats.map(() => new Set())
    this.recent = this.seats.map(() => new Map())
    this.rtt = this.seats.map(() => null)
    this.rttDeviation = this.seats.map(() => 0)
    if (this.self < 0 || this.self >= this.peerCount) {
      throw new RangeError(`peer ${this.self} is not one of ${this.peerCount}`)
    }
    if (options.returning) this.resume(options.returning)
  }

  /** Takes up a match under way: our frames are due from the end of our absence. */
  private resume(state: ReturnState) {
    this.absences.forEach((absences, peer) => {
      const last = absences[absences.length - 1]
      if (!last || isOpen(last)) return
      // Someone else on the way back too: nothing of theirs is due before that.
      this.contiguous[peer] = Math.max(state.step, last.until)
    })
    const ours = this.contiguous[this.self]!
    if (ours <= state.step) {
      throw new RangeError('The match sent to this peer does not say when it is due back.')
    }
    this.sentThrough = ours - 1
    for (const { peer, body } of state.frames) {
      const frame = decodeFrameBody(body)
      if (peer !== this.self && peer < this.peerCount && this.needs(peer, frame.step)) this.hold(peer, frame, body)
    }
  }

  get delay(): number {
    return this.currentDelay
  }

  get rttMs(): number {
    let worst = 0
    for (const [peer, rtt] of this.rtt.entries()) {
      if (rtt !== null && !this.isGone(peer)) worst = Math.max(worst, rtt)
    }
    return worst
  }

  get halted(): boolean {
    return this.stopped
  }

  seatOf(peer: number): Seat {
    const seat = this.seats[peer]
    if (!seat) throw new RangeError(`no peer ${peer}`)
    return seat
  }

  takeEvents(): NetEvent[] {
    const out = this.events
    this.events = []
    return out
  }

  local(command: TribeCommand, id: number | null) {
    // Encoded now so a command that will not go on the wire is refused here,
    // where it was given, rather than when its frame is sent.
    encodeCommand(command)
    this.queue.push({ command, id })
  }

  pump(step: number, now: number) {
    this.current = step
    if (this.stopped) return
    // Frames up to `delay` steps ahead, the waiting commands in the first.
    while (this.sentThrough < step + this.currentDelay) {
      this.sentThrough += 1
      const queued = this.queue
      this.queue = []
      const body = encodeFrameBody(
        this.sentThrough,
        queued.map((q) => q.command),
        this.offerReturns(this.sentThrough),
      )
      this.sendRaw(withHeader(KIND.frame, this.self, body))
      // Applied here as the peers will read it: decoded from the same bytes.
      const decoded = decodeFrameBody(body)
      this.store(this.self, decoded.step, {
        dues: decoded.commands.map((command, i) => ({ peer: this.self, command, id: queued[i]?.id ?? null })),
        returns: decoded.returns,
      }, body)
    }
    if (now - this.lastPing >= PING_EVERY_MS && this.peerCount > 1) {
      this.lastPing = now
      const out = new ByteWriter()
      out.u8(KIND.ping)
      out.u8(this.self)
      out.f64(now)
      this.sendRaw(out.finish())
    }
    if (now - this.lastAdapt >= ADAPT_EVERY_MS) {
      this.lastAdapt = now
      this.adapt()
    }
  }

  /** Moves the delay one step towards what the slowest round trip asks for. */
  private adapt() {
    let wanted = this.floor
    for (const [peer, rtt] of this.rtt.entries()) {
      if (rtt === null || peer === this.self || this.isGone(peer)) continue
      // Half a round trip to get here, room for its jitter, and one step for
      // the frame to be in hand before it is due.
      const oneWay = rtt / 2 + 2 * (this.rttDeviation[peer] ?? 0)
      wanted = Math.max(wanted, Math.ceil(oneWay / this.stepRealMs) + 1)
    }
    wanted = Math.min(this.ceiling, Math.max(this.floor, wanted))
    if (wanted > this.currentDelay) this.currentDelay += 1
    else if (wanted < this.currentDelay) this.currentDelay -= 1
  }

  /** Is a frame due from `peer` for `step`? Not between its handover and its return. */
  private needs(peer: number, step: number): boolean {
    return !this.absences[peer]!.some((absence) => step >= absence.from && step < absence.until)
  }

  /** The absence `peer` is in, once agreed; null while it is in the match. */
  private absence(peer: number): Absence | null {
    const last = this.absences[peer]!.at(-1)
    return last && isOpen(last) ? last : null
  }

  private isGone(peer: number): boolean {
    return this.absence(peer) !== null
  }

  catchingUp(step: number): boolean {
    return !this.stopped && step < (this.absences[this.self]!.at(-1)?.until ?? 0)
  }

  ready(step: number): boolean {
    return !this.stopped && (step <= this.taken || this.waitingFor(step).length === 0)
  }

  waitingFor(step: number): number[] {
    if (step <= this.taken) return []
    const held = this.frames.get(step)
    const out: number[] = []
    for (let peer = 0; peer < this.peerCount; peer += 1) {
      if (this.needs(peer, step) && !held?.has(peer)) out.push(peer)
    }
    return out
  }

  take(step: number): Due[] {
    if (step <= this.taken) return []
    if (step !== this.taken + 1) {
      throw new Error(`Step ${step} taken after step ${this.taken}: lockstep skipped a step.`)
    }
    this.taken = step
    const held = this.frames.get(step)
    this.frames.delete(step)
    const out: Due[] = []
    // Tribes change hands first, on the agreed step, before anyone's orders:
    // back to a player who returns, then to the AI for one who goes (for one
    // who came back only to go again, the AI has the last word).
    for (const op of ['disableAi', 'enableAi'] as const) {
      this.absences.forEach((absences, peer) => {
        if (!absences.some((absence) => (op === 'disableAi' ? absence.until : absence.from) === step)) return
        for (const tribe of this.tribesOf(peer)) {
          out.push({ peer: -1, command: { op, args: [tribe], tribe: -1 }, id: null })
        }
      })
    }
    for (let peer = 0; peer < this.peerCount; peer += 1) {
      if (!this.needs(peer, step)) continue
      out.push(...(held?.get(peer)?.dues ?? []))
    }
    for (let peer = 0; peer < this.peerCount; peer += 1) {
      if (!this.needs(peer, step)) continue
      for (const back of held?.get(peer)?.returns ?? []) this.admit(back, step, peer)
    }
    // Keep a frame body a while after it is applied: a peer behind us may need
    // it relayed if its sender goes. One on its way back is behind by more.
    const keep = Math.min(step - this.ceiling - 4, this.furthestBehind())
    for (const recent of this.recent) {
      for (const at of recent.keys()) {
        if (at < keep) recent.delete(at)
      }
    }
    return out
  }

  /** The step the slowest peer catching up started from; Infinity when nobody is. */
  private furthestBehind(): number {
    return Math.min(...[...this.catching.values()].map((late) => late.from))
  }

  private tribesOf(peer: number): readonly number[] {
    const { controls } = this.seatOf(peer)
    return controls === 'all' ? [] : controls
  }

  // --- coming back ---------------------------------------------------------------

  /**
   * Who our frame for `step` lets back in: everyone who has asked, once their
   * handover is behind us. Only the first peer still here says so; it goes in
   * a frame because every peer reads that frame before it runs that step, so
   * all of them expect the returning peer from the same step on.
   */
  private offerReturns(step: number): Return[] {
    if (this.livePeers()[0] !== this.self) return []
    const out: Return[] = []
    for (const [peer, page] of [...this.wanting].sort((a, b) => a[0] - b[0])) {
      const absence = this.absence(peer)
      if (!absence || absence.from > this.taken || this.offered.has(peer)) continue
      this.offered.add(peer)
      out.push({ peer, page, at: step + Math.max(RETURN_AFTER_STEPS, 2 * this.ceiling + 1) })
    }
    return out
  }

  /**
   * `sponsor`'s frame for `step` lets a peer back in. Every peer sends it what
   * it needs from us from here on: our frames for this step and after (the
   * later ones reach it as they go out), and what we know of anyone leaving.
   * The sponsor adds the match itself, which its host takes before this
   * step's commands are applied; if the sponsor has gone, the page has either
   * been sent it already or given up.
   */
  private admit({ peer, at, page }: Return, step: number, sponsor: number) {
    if (sponsor === this.self) this.offered.delete(peer)
    const absence = peer < this.peerCount ? this.absence(peer) : null
    // Already let in by another's frame; or this is us, and we know.
    if (!absence || peer === this.self || absence.from > step || at <= step) return
    this.absences[peer]!.splice(-1, 1, { from: absence.from, until: at })
    // Nothing kept from before it left may stand in for what it sends now.
    this.contiguous[peer] = at
    this.ahead[peer]!.clear()
    for (const frameStep of this.recent[peer]!.keys()) if (frameStep >= at) this.recent[peer]!.delete(frameStep)
    for (const held of this.frames.values()) held.delete(peer)
    this.rtt[peer] = null
    this.rttDeviation[peer] = 0
    this.catching.set(peer, { from: step, page })
    this.events.push({ kind: 'returned', peer, step: at, tribes: [...this.tribesOf(peer)] })

    for (const [frameStep, body] of this.recent[this.self]!) {
      if (frameStep >= step) this.sendRaw(withHeader(KIND.frame, this.self, body), peer)
    }
    const asked = this.wanting.get(peer)
    let welcome = asked === undefined || asked === page
    if (sponsor === this.self) {
      // Not while anyone's departure is open: the rest may settle it without
      // this peer, on a step it would by then have run past.
      welcome = asked === page && this.dropping.size === 0
      if (welcome) this.returning.push(peer)
    }
    // It is one more to agree with, on anyone leaving meanwhile.
    this.review()
    for (const [gone, departure] of this.dropping) {
      this.sendRaw(this.dropMessage(gone, this.absences[gone]!.length, -1, departure), peer)
    }
    const early = this.early.get(peer) ?? []
    this.early.delete(peer)
    for (const bytes of early) this.receive(peer, bytes, this.lastPing)
    // Gone again before it was let in, or not the page this return was for. A
    // page still asking has another coming.
    if (this.unlinked.has(peer) || !welcome) this.leaving(peer)
    this.settle()
  }

  takeReturning(): number[] {
    const out = this.returning
    this.returning = []
    return out
  }

  sendState(peer: number, step: number, match: Uint8Array) {
    const frames = this.recent.flatMap((bodies, from) =>
      [...bodies].filter(([at]) => at >= step).map(([, body]) => ({ peer: from, body })),
    )
    const payload = encodeReturnState({ step, absences: this.absences, frames, match })
    const pieces = Math.max(1, Math.ceil(payload.length / STATE_CHUNK_BYTES))
    for (let piece = 0; piece < pieces; piece += 1) {
      const out = new ByteWriter()
      out.u8(KIND.state)
      out.u8(this.self)
      out.varuint(pieces)
      out.varuint(piece)
      out.raw(payload.subarray(piece * STATE_CHUNK_BYTES, (piece + 1) * STATE_CHUNK_BYTES))
      this.sendRaw(out.finish(), peer)
    }
  }

  joined(peer: number) {
    this.unlinked.delete(peer)
    // Whatever its old page sent is nothing to do with its new one. What others
    // said of it still stands.
    this.early.set(peer, (this.early.get(peer) ?? []).filter((bytes) => bytes[1] !== peer))
  }

  // --- frames --------------------------------------------------------------------

  private store(peer: number, step: number, frame: Held, body: Uint8Array) {
    let held = this.frames.get(step)
    if (!held) {
      held = new Map()
      this.frames.set(step, held)
    }
    held.set(peer, frame)
    this.recent[peer]?.set(step, body)
    const ahead = this.ahead[peer]!
    if (step >= this.contiguous[peer]!) {
      ahead.add(step)
      while (ahead.delete(this.contiguous[peer]!)) {
        this.contiguous[peer]! += 1
        // Its first frame since it was let in, not one relayed from before.
        if (this.catching.delete(peer)) this.wanting.delete(peer)
      }
    }
  }

  private hold(peer: number, { step, commands, returns }: Frame, body: Uint8Array) {
    this.store(peer, step, { dues: commands.map((command) => ({ peer, command, id: null })), returns }, body)
  }

  /**
   * A frame from `origin`. Duplicates, and frames for steps already taken,
   * are dropped. Once `origin` is being dropped only relayed frames count:
   * what we said we hold of it must stay true until the handover is agreed,
   * or we could run past the step the others settle on.
   */
  private ingest(origin: number, body: Uint8Array, relayed: boolean) {
    if (origin === this.self || origin < 0 || origin >= this.peerCount) return
    if (!relayed && (this.dropping.has(origin) || this.isGone(origin))) return
    const frame = decodeFrameBody(body)
    if (frame.step <= this.taken || !this.needs(origin, frame.step) || this.frames.get(frame.step)?.has(origin)) return
    this.hold(origin, frame, body)
  }

  checkpoint(step: number, hash: number) {
    if (this.stopped) return
    this.ourHashes.set(step, hash)
    const out = new ByteWriter()
    out.u8(KIND.hash)
    out.u8(this.self)
    out.varuint(step)
    out.u32(hash)
    this.sendRaw(out.finish())
    this.compare(step)
  }

  private compare(step: number) {
    const ours = this.ourHashes.get(step)
    const theirs = this.theirHashes.get(step)
    if (ours === undefined || !theirs) return
    for (const [peer, hash] of [...theirs.entries()].sort((a, b) => a[0] - b[0])) {
      if (hash !== ours && !this.stopped) {
        this.stopped = true
        this.events.push({ kind: 'desync', step, ours, theirs: hash, peer })
      }
    }
    // Both sides of every comparison seen: forget it.
    if (theirs.size >= this.livePeers().length - 1) {
      this.ourHashes.delete(step)
      this.theirHashes.delete(step)
    }
  }

  private livePeers(): number[] {
    return this.seats.map((_, peer) => peer).filter((peer) => !this.isGone(peer))
  }

  receive(_from: number, bytes: Uint8Array, now: number) {
    if (this.stopped || bytes.length < 2) return
    const input = new ByteReader(bytes)
    const kind = input.u8()
    const origin = input.u8()
    if (origin >= this.peerCount) return
    const early = kind === KIND.frame || kind === KIND.hash || (kind === KIND.drop && !this.isExpected(origin))
    if (early && this.isGone(origin)) {
      // On its way back, and here before the frame that lets it in; or a last
      // word from before it left, which will match nothing by then.
      this.keepEarly(origin, bytes)
      return
    }
    switch (kind) {
      case KIND.frame:
        this.ingest(origin, bytes.subarray(2), false)
        return
      case KIND.hash: {
        const step = input.varuint()
        const hash = input.u32()
        let theirs = this.theirHashes.get(step)
        if (!theirs) {
          theirs = new Map()
          this.theirHashes.set(step, theirs)
        }
        theirs.set(origin, hash)
        this.compare(step)
        return
      }
      case KIND.ping: {
        const out = new ByteWriter()
        out.u8(KIND.pong)
        out.u8(this.self)
        out.u8(origin)
        out.f64(input.f64())
        this.sendRaw(out.finish())
        return
      }
      case KIND.pong: {
        if (input.u8() !== this.self) return
        const sample = now - input.f64()
        const previous = this.rtt[origin] ?? null
        if (previous === null) {
          this.rtt[origin] = sample
        } else {
          this.rttDeviation[origin] = 0.75 * this.rttDeviation[origin]! + 0.25 * Math.abs(sample - previous)
          this.rtt[origin] = 0.875 * previous + 0.125 * sample
        }
        return
      }
      case KIND.drop:
        this.receiveDrop(origin, input, bytes)
        return
      case KIND.rejoin:
        // It may be here before we have settled that it left: it waits for that.
        if (origin === this.self) return
        this.wanting.set(origin, input.u32())
        // Let in already, but on a page that is no longer there: this one has
        // nothing to play from until it is let in itself.
        if (this.catching.has(origin) && this.catching.get(origin)!.page !== this.wanting.get(origin)) {
          this.leaving(origin)
        }
        this.settle()
        return
    }
  }

  private keepEarly(peer: number, bytes: Uint8Array) {
    const list = this.early.get(peer) ?? []
    if (list.length < MAX_EARLY) list.push(bytes)
    this.early.set(peer, list)
  }

  left(peer: number) {
    if (peer === this.self || peer < 0 || peer >= this.peerCount) return
    this.unlinked.add(peer)
    this.wanting.delete(peer)
    this.leaving(peer)
    this.settle()
  }

  // --- going -----------------------------------------------------------------------
  //
  // When a peer goes, the rest may hold different amounts of what it sent, and
  // must still hand its tribes over on one step. Nobody can have run past the
  // furthest anyone holds (running a step takes the gone peer's frame for it),
  // so the step after that is safe, if everyone counts the same "anyone":
  // while they talk another may go, or one that had gone come back.
  //
  // So a report is made in a view: who the speaker counts as here, and who it
  // knows to have gone since. The first of our views in which every member has
  // spoken settles it. Views only move one way (a peer once out stays out of
  // that departure's; one let back in is in it), so everyone passes through
  // the views they share in the same order; and since each message passes on
  // everything its sender has been told, whoever could complete a later view
  // can complete the earlier one too. Everyone settles on the same view, and
  // so on the same step.

  private isHere(peer: number): boolean {
    return !this.isGone(peer) && !this.dropping.has(peer)
  }

  /**
   * Let back in by a frame we hold but have not come to, from a sponsor now
   * leaving: 'here' if it may have been sent the match and be playing already,
   * 'lost' if its page has gone since. Null for anyone else.
   */
  private expected(peer: number): 'here' | 'lost' | null {
    if (this.dropping.size === 0 || !this.isGone(peer)) return null
    for (const sponsor of this.dropping.keys()) {
      for (const [step, held] of this.frames) {
        if (step >= this.contiguous[sponsor]!) continue
        const back = held.get(sponsor)?.returns.find((other) => other.peer === peer)
        if (back) {
          const page = this.wanting.get(peer) ?? back.page
          return this.unlinked.has(peer) || page !== back.page ? 'lost' : 'here'
        }
      }
    }
    return null
  }

  private isExpected(peer: number): boolean {
    return this.expected(peer) === 'here'
  }

  private leaving(peer: number) {
    if (this.dropping.has(peer) || this.isGone(peer)) return
    this.dropping.set(peer, { views: [], out: 0, said: new Map() })
    this.events.push({ kind: 'dropping', peer })
  }

  /** Says again, of every departure still open, how far we hold it, if whom we count has changed. */
  private review() {
    if (this.dropping.size === 0) return
    let here = 0
    let out = 0
    for (let peer = 0; peer < this.peerCount; peer += 1) {
      const expected = this.expected(peer)
      if (this.isHere(peer) || expected === 'here') here |= 1 << peer
      if (this.dropping.has(peer) || expected === 'lost') out |= 1 << peer
    }
    for (const [peer, departure] of this.dropping) {
      departure.out |= out
      const view = viewOf(here, departure.out)
      if (departure.views.at(-1) === view) continue
      if (!departure.views.includes(view)) departure.views.push(view)
      note(departure, view, this.self, this.contiguous[peer]! - 1)
      this.sendRaw(this.dropMessage(peer, this.absences[peer]!.length, -1, departure))
    }
    // What someone we now count had to say of it before we did.
    for (let peer = 0; peer < this.peerCount; peer += 1) {
      const early = this.early.get(peer)
      if (!early || !this.isExpected(peer)) continue
      const isDrop = (bytes: Uint8Array) => bytes[0] === KIND.drop && bytes[1] === peer
      this.early.set(peer, early.filter((bytes) => !isDrop(bytes)))
      for (const bytes of early) if (isDrop(bytes)) this.receive(peer, bytes, this.lastPing)
    }
  }

  /**
   * What we know of `peer`'s departure (its `number`th), the step agreed if it
   * is (-1 if not), and its frames themselves from as far back as anyone still
   * running can be (we hold every frame up to the step we are on, and nobody
   * is more than a delay behind us but those catching up), so whoever holds
   * the most gives the rest what they lack.
   */
  private dropMessage(peer: number, number: number, step: number, departure: Departure | null): Uint8Array {
    const out = new ByteWriter()
    out.u8(KIND.drop)
    out.u8(this.self)
    out.u8(peer)
    out.varuint(number)
    out.varint(step)
    const said = [...(departure?.said ?? [])].flatMap(([view, by]) => [...by].map(([who, have]) => ({ view, who, have })))
    out.varuint(said.length)
    for (const { view, who, have } of said) {
      out.varuint(view)
      out.u8(who)
      out.varint(have)
    }
    const from = Math.min(this.current - this.ceiling - 2, this.furthestBehind())
    const held = step < 0 ? this.contiguous[peer]! : step
    const relay = [...this.recent[peer]!].filter(([at]) => at >= from && at < held).sort((a, b) => a[0] - b[0])
    out.varuint(relay.length)
    for (const [, body] of relay) {
      out.varuint(body.length)
      out.raw(body)
    }
    return out.finish()
  }

  private receiveDrop(origin: number, input: ByteReader, bytes: Uint8Array) {
    const peer = input.u8()
    const number = input.varuint()
    const settled = this.absences[peer]?.length
    if (settled === undefined) return
    const step = input.varint()
    if (number < settled) {
      // Agreed here already. Whoever is still asking came to it late: tell them.
      if (step < 0 && number === settled - 1 && peer !== this.self) {
        this.sendRaw(this.dropMessage(peer, number, this.absences[peer]![number]!.from, null), origin)
      }
      return
    }
    if (peer === this.self) {
      // The others have given our tribes to the AI: we are out.
      this.stopped = true
      this.events.push({ kind: 'kicked' })
      return
    }
    if (this.isGone(peer)) {
      // It left again, and we have not come to the frame that let it back.
      this.keepEarly(peer, bytes)
      return
    }
    // The last of what a peer had to say went into our own reports when we
    // took it to be leaving: hearing more now would be hearing it alone.
    if (this.dropping.has(origin)) return
    this.leaving(peer)
    const departure = this.dropping.get(peer)!
    for (let count = input.varuint(); count > 0; count -= 1) {
      const view = input.varuint()
      departure.out |= outOf(view)
      note(departure, view, input.u8(), input.varint())
    }
    for (let count = input.varuint(); count > 0; count -= 1) {
      this.ingest(peer, input.raw(input.varuint()), true)
    }
    if (step >= 0) this.conclude(peer, step)
    this.settle()
  }

  /** Says what has changed, and settles every departure whose first complete view is in. */
  private settle() {
    for (;;) {
      this.review()
      const settled = [...this.dropping].flatMap(([peer, { views, said }]) => {
        const view = views.find((candidate) => {
          const by = said.get(candidate)
          return by !== undefined && this.seats.every((_, member) => !isIn(candidate, member) || by.has(member))
        })
        return view === undefined ? [] : [{ peer, step: Math.max(...said.get(view)!.values()) + 1 }]
      })[0]
      if (!settled || this.stopped) return
      this.conclude(settled.peer, settled.step)
    }
  }

  /** `peer`'s tribes go to the AI on `step`. Said to all, for any who could not tell. */
  private conclude(peer: number, step: number) {
    this.sendRaw(this.dropMessage(peer, this.absences[peer]!.length, step, this.dropping.get(peer) ?? null))
    this.dropping.delete(peer)
    this.catching.delete(peer)
    if (step <= this.taken) {
      // Settled without us, on a step we have run with its orders: we are not
      // in the match the others are. They never let us in, or are told we left.
      this.sendRaw(this.dropMessage(this.self, this.absences[this.self]!.length, -1, null))
      this.stopped = true
      this.events.push({ kind: 'kicked' })
      return
    }
    this.absences[peer]!.push({ from: step, until: Infinity })
    this.events.push({ kind: 'dropped', peer, step, tribes: [...this.tribesOf(peer)] })
  }
}

/** Notes what `who` said in `view`. Said once; hearing it again changes nothing. */
function note(departure: Departure, view: number, who: number, have: number) {
  let by = departure.said.get(view)
  if (!by) {
    by = new Map()
    departure.said.set(view, by)
  }
  if (!by.has(who)) by.set(who, have)
}

// --- frames on the wire -----------------------------------------------------------

type Frame = { readonly step: number; readonly commands: readonly TribeCommand[]; readonly returns: readonly Return[] }

function encodeFrameBody(step: number, commands: readonly TribeCommand[], returns: readonly Return[]): Uint8Array {
  const out = new ByteWriter()
  out.varuint(step)
  out.varuint(commands.length)
  for (const command of commands) writeCommand(out, command)
  // Nearly every frame lets nobody in, and says so with nothing at all.
  if (returns.length > 0) {
    out.varuint(returns.length)
    for (const { peer, at, page } of returns) {
      out.u8(peer)
      out.varuint(at)
      out.u32(page)
    }
  }
  return out.finish()
}

function decodeFrameBody(body: Uint8Array): Frame {
  const input = new ByteReader(body)
  const step = input.varuint()
  const commands: TribeCommand[] = []
  for (let count = input.varuint(); count > 0; count -= 1) commands.push(readCommand(input))
  const returns: Return[] = []
  for (let count = input.done ? 0 : input.varuint(); count > 0; count -= 1) {
    returns.push({ peer: input.u8(), at: input.varuint(), page: input.u32() })
  }
  return { step, commands, returns }
}

function withHeader(kind: number, origin: number, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(body.length + 2)
  out[0] = kind
  out[1] = origin
  out.set(body, 2)
  return out
}

// --- a returning peer, before it has a session --------------------------------------

/**
 * What a peer broadcasts once its world is built and it is ready to be sent
 * the match. `page` is a number of its own, any will do that its last one did
 * not have: it tells the others which of a player's pages they are hearing from.
 */
export function rejoinMessage(self: number, page: number): Uint8Array {
  const out = new ByteWriter()
  out.u32(page)
  return withHeader(KIND.rejoin, self, out.finish())
}

function encodeReturnState(state: ReturnState): Uint8Array {
  const out = new ByteWriter()
  out.varuint(state.step)
  out.varuint(state.absences.length)
  for (const absences of state.absences) {
    out.varuint(absences.length)
    for (const absence of absences) {
      out.varuint(absence.from)
      out.varint(isOpen(absence) ? -1 : absence.until)
    }
  }
  out.varuint(state.frames.length)
  for (const { peer, body } of state.frames) {
    out.u8(peer)
    out.varuint(body.length)
    out.raw(body)
  }
  out.varuint(state.match.length)
  out.raw(state.match)
  return out.finish()
}

function decodeReturnState(bytes: Uint8Array): ReturnState {
  const input = new ByteReader(bytes)
  const step = input.varuint()
  const absences = Array.from({ length: input.varuint() }, () =>
    Array.from({ length: input.varuint() }, (): Absence => {
      const from = input.varuint()
      const until = input.varint()
      return { from, until: until < 0 ? Infinity : until }
    }),
  )
  const frames = Array.from({ length: input.varuint() }, () => ({ peer: input.u8(), body: input.raw(input.varuint()) }))
  const match = input.raw(input.varuint())
  return { step, absences, frames, match }
}

/** Puts a sent match back together from its pieces: call it with every message; the state once it is whole. */
export function stateAssembler(): (bytes: Uint8Array) => ReturnState | null {
  const pieces = new Map<number, Uint8Array>()
  return (bytes) => {
    if (bytes[0] !== KIND.state) return null
    const input = new ByteReader(bytes.subarray(2))
    const count = input.varuint()
    const piece = input.varuint()
    pieces.set(piece, input.rest())
    if (pieces.size < count) return null
    const out = new ByteWriter()
    for (let i = 0; i < count; i += 1) out.raw(pieces.get(i)!)
    return decodeReturnState(out.finish())
  }
}
