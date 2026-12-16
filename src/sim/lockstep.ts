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
 *   tribes go to the AI (see `left`).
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

  waitingFor(): number[] {
    return []
  }

  takeEvents(): NetEvent[] {
    return []
  }
}

// --- lockstep -------------------------------------------------------------------

/** First byte of every message between peers. */
const KIND = { frame: 1, hash: 2, ping: 3, pong: 4, drop: 5 } as const

/** How often a peer pings the others, in ms. */
const PING_EVERY_MS = 250
/** How often the input delay may move one step towards what the round trip asks. */
const ADAPT_EVERY_MS = 1000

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
  /** Broadcasts a message to every other peer. */
  readonly send: (bytes: Uint8Array) => void
}

type Report = { readonly have: number }

export class LockstepSession implements Session {
  readonly self: number
  readonly peerCount: number
  private readonly seats: readonly Seat[]
  private readonly stepRealMs: number
  private readonly floor: number
  private readonly ceiling: number
  private readonly sendRaw: (bytes: Uint8Array) => void
  private current: number
  /** Every step up to here has been taken: its commands applied or on their way. */
  private taken: number
  private readonly frames = new Map<number, Map<number, Due[]>>()
  /** Per peer: the first step whose frame has not come, and the ones past it that have. */
  private readonly contiguous: number[]
  private readonly ahead: Set<number>[]
  /** Raw frame bodies by peer and step, kept a while to relay when their sender goes. */
  private readonly recent: Map<number, Uint8Array>[]
  private sentThrough: number
  private queue: { command: TribeCommand; id: number | null }[] = []
  /** The step a gone peer's tribes go to the AI, once agreed. */
  private readonly handover = new Map<number, number>()
  /** Peers being dropped: who has said how far they hold its frames. */
  private readonly dropping = new Map<number, Map<number, Report>>()
  private readonly gone = new Set<number>()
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
    this.contiguous = this.seats.map(() => options.start)
    this.ahead = this.seats.map(() => new Set())
    this.recent = this.seats.map(() => new Map())
    this.rtt = this.seats.map(() => null)
    this.rttDeviation = this.seats.map(() => 0)
    if (this.self < 0 || this.self >= this.peerCount) {
      throw new RangeError(`peer ${this.self} is not one of ${this.peerCount}`)
    }
  }

  get delay(): number {
    return this.currentDelay
  }

  get rttMs(): number {
    let worst = 0
    for (const [peer, rtt] of this.rtt.entries()) {
      if (rtt !== null && !this.gone.has(peer)) worst = Math.max(worst, rtt)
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
      )
      this.sendRaw(withHeader(KIND.frame, this.self, body))
      // Applied here as the peers will read it: decoded from the same bytes.
      const decoded = decodeFrameBody(body)
      this.store(this.self, decoded.step, decoded.commands.map((command, i) => ({
        peer: this.self,
        command,
        id: queued[i]?.id ?? null,
      })), body)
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
      if (rtt === null || peer === this.self || this.gone.has(peer)) continue
      // Half a round trip to get here, room for its jitter, and one step for
      // the frame to be in hand before it is due.
      const oneWay = rtt / 2 + 2 * (this.rttDeviation[peer] ?? 0)
      wanted = Math.max(wanted, Math.ceil(oneWay / this.stepRealMs) + 1)
    }
    wanted = Math.min(this.ceiling, Math.max(this.floor, wanted))
    if (wanted > this.currentDelay) this.currentDelay += 1
    else if (wanted < this.currentDelay) this.currentDelay -= 1
  }

  /** Is `peer` owed a frame for `step`? Not once it is gone and its handover has come. */
  private needs(peer: number, step: number): boolean {
    const handover = this.handover.get(peer)
    return handover === undefined || step < handover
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
    // A handover first: the AI takes the tribe on the agreed step, before anyone's orders.
    for (const [peer, at] of [...this.handover.entries()].sort((a, b) => a[0] - b[0])) {
      if (at !== step) continue
      const seat = this.seatOf(peer)
      const tribes = seat.controls === 'all' ? [] : seat.controls
      for (const tribe of tribes) {
        out.push({ peer: -1, command: { op: 'enableAi', args: [tribe], tribe: -1 }, id: null })
      }
    }
    for (let peer = 0; peer < this.peerCount; peer += 1) {
      if (!this.needs(peer, step)) continue
      out.push(...(held?.get(peer) ?? []))
    }
    // Keep a frame body a while after it is applied: a peer behind us may need
    // it relayed if its sender goes.
    const keep = step - this.ceiling - 4
    for (const recent of this.recent) {
      for (const at of recent.keys()) {
        if (at < keep) recent.delete(at)
      }
    }
    return out
  }

  private store(peer: number, step: number, dues: Due[], body: Uint8Array) {
    let held = this.frames.get(step)
    if (!held) {
      held = new Map()
      this.frames.set(step, held)
    }
    held.set(peer, dues)
    this.recent[peer]?.set(step, body)
    const ahead = this.ahead[peer]!
    if (step >= this.contiguous[peer]!) {
      ahead.add(step)
      while (ahead.delete(this.contiguous[peer]!)) {
        this.contiguous[peer]! += 1
      }
    }
  }

  /**
   * A frame from `origin`. Duplicates, and frames for steps already taken,
   * are dropped. Once `origin` is being dropped only relayed frames count:
   * what we said we hold of it must stay true until the handover is agreed,
   * or we could run past the step the others settle on.
   */
  private ingest(origin: number, body: Uint8Array, relayed: boolean) {
    if (origin === this.self || origin < 0 || origin >= this.peerCount) return
    if (!relayed && (this.dropping.has(origin) || this.gone.has(origin))) return
    const { step, commands } = decodeFrameBody(body)
    if (step <= this.taken || !this.needs(origin, step) || this.frames.get(step)?.has(origin)) return
    this.store(origin, step, commands.map((command) => ({ peer: origin, command, id: null })), body)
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
    return this.seats.map((_, peer) => peer).filter((peer) => !this.gone.has(peer))
  }

  receive(_from: number, bytes: Uint8Array, now: number) {
    if (this.stopped || bytes.length < 2) return
    const input = new ByteReader(bytes)
    const kind = input.u8()
    const origin = input.u8()
    switch (kind) {
      case KIND.frame:
        this.ingest(origin, bytes.subarray(2), false)
        return
      case KIND.hash: {
        if (this.gone.has(origin)) return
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
      case KIND.drop: {
        const dropped = input.u8()
        const have = input.varint()
        const relayed: Uint8Array[] = []
        for (let count = input.varuint(); count > 0; count -= 1) {
          relayed.push(input.raw(input.varuint()))
        }
        if (dropped === this.self) {
          // The others have given our tribes to the AI: we are out.
          this.stopped = true
          this.events.push({ kind: 'kicked' })
          return
        }
        for (const body of relayed) this.ingest(dropped, body, true)
        this.report(dropped)
        this.dropping.get(dropped)?.set(origin, { have })
        this.resolve(dropped)
        return
      }
    }
  }

  left(peer: number) {
    if (peer === this.self || this.gone.has(peer) || this.handover.has(peer)) return
    this.report(peer)
    this.resolve(peer)
  }

  /**
   * Says how far we hold `peer`'s frames, with the frames themselves from as
   * far back as anyone still running can be (we hold every frame up to the
   * step we are on, and nobody is more than a delay behind us), so whoever
   * holds the most gives the rest what they lack. Once.
   */
  private report(peer: number) {
    if (this.dropping.has(peer) || this.handover.has(peer)) return
    const reports = new Map<number, Report>()
    this.dropping.set(peer, reports)
    this.events.push({ kind: 'dropping', peer })
    const have = this.contiguous[peer]! - 1
    reports.set(this.self, { have })
    const from = this.current - this.ceiling - 2
    const relay = [...this.recent[peer]!.entries()]
      .filter(([step]) => step >= from && step <= have)
      .sort((a, b) => a[0] - b[0])
    const out = new ByteWriter()
    out.u8(KIND.drop)
    out.u8(this.self)
    out.u8(peer)
    out.varint(have)
    out.varuint(relay.length)
    for (const [, body] of relay) {
      out.varuint(body.length)
      out.raw(body)
    }
    this.sendRaw(out.finish())
  }

  /**
   * Once every peer still here has reported, the handover is the step after
   * the furthest any of them holds: nobody has run past it (running a step
   * takes the gone peer's frame for it), and the frames before it are all
   * held by someone and relayed. Every peer works it out from the same
   * reports, so every peer hands over on the same step.
   */
  private resolve(peer: number) {
    const reports = this.dropping.get(peer)
    if (!reports) return
    const needed = this.livePeers().filter((p) => p !== peer)
    if (!needed.every((p) => reports.has(p))) return
    const step = Math.max(...[...reports.values()].map((report) => report.have)) + 1
    this.dropping.delete(peer)
    this.gone.add(peer)
    this.handover.set(peer, step)
    const seat = this.seatOf(peer)
    this.events.push({ kind: 'dropped', peer, step, tribes: seat.controls === 'all' ? [] : [...seat.controls] })
    // Another drop may have been waiting on this peer's report.
    for (const other of [...this.dropping.keys()]) this.resolve(other)
  }
}

// --- frames on the wire -----------------------------------------------------------

function encodeFrameBody(step: number, commands: readonly TribeCommand[]): Uint8Array {
  const out = new ByteWriter()
  out.varuint(step)
  out.varuint(commands.length)
  for (const command of commands) writeCommand(out, command)
  return out.finish()
}

function decodeFrameBody(body: Uint8Array): { step: number; commands: TribeCommand[] } {
  const input = new ByteReader(body)
  const step = input.varuint()
  const commands: TribeCommand[] = []
  for (let count = input.varuint(); count > 0; count -= 1) commands.push(readCommand(input))
  return { step, commands }
}

function withHeader(kind: number, origin: number, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(body.length + 2)
  out[0] = kind
  out[1] = origin
  out.set(body, 2)
  return out
}
