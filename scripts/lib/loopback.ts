/**
 * Lockstep peers in one Node process: the loopback harness.
 *
 * Every peer is a real `serveCore` host behind a real client
 * (`connectWorkerSimulation`) over MessageChannels, exactly as the game runs a
 * worker. Their net ports meet in a fake network that holds each message for
 * a latency drawn from a seeded generator — a base, some jitter, and now and
 * then a lot more, so messages overtake each other — and delivers it in its
 * own time. Time itself is virtual: the harness moves one clock for everyone
 * and drives each host's manual clock by the same amount, so a match of ten
 * thousand steps takes seconds, and the same seed gives the same latencies.
 *
 * What it does not fake is anything the hosts do: the frames, the input delay,
 * the waits, the checkpoint swaps and the drop agreement are the code the
 * browser runs.
 */
import { serveCore, type HostHooks, type HostPort } from '../../src/sim/host.ts'
import type { NetEvent } from '../../src/sim/lockstep.ts'
import type { HostOptions, NetToHost, Seat } from '../../src/sim/protocol.ts'
import type { StampedCommand } from '../../src/sim/replay.ts'
import type { Simulation } from '../../src/sim/simulation.ts'
import { connectWorkerSimulation, type ClientPort, type WorkerSimulation } from '../../src/sim/workerClient.ts'

/** mulberry32: small, seeded, and the same everywhere. Tests only: the core has its own. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export type NetworkShape = {
  /** One-way latency, virtual ms. */
  readonly latencyMs: number
  /** Each message's latency is the base times 1 ± this, uniformly. */
  readonly jitter: number
  /** The share of messages held back by up to another base latency, past later ones. */
  readonly reorder: number
}

export type Peer = {
  readonly index: number
  readonly client: WorkerSimulation
  /** The host's own core, for reading: never command it directly. */
  readonly core: Simulation
  /** Every net event this peer has reported, in order. */
  readonly events: NetEvent[]
}

type InFlight = { at: number; order: number; from: number; to: number; bytes: ArrayBuffer }

export type Loopback = {
  readonly peers: readonly Peer[]
  /** Virtual ms since the start. */
  readonly now: number
  /** Moves every clock on by `ms`, delivering what falls due on the way. */
  tick: (ms: number) => Promise<void>
  /** Cuts `peer` off from `others` (both ways): nothing more is delivered between them. */
  cut: (peer: number, others: readonly number[]) => void
  /** Tells `to`'s host that `peer` has gone, as a transport would. */
  reportLeft: (to: number, peer: number) => void
  /** How many messages, and bytes, the network has carried. */
  readonly traffic: { messages: number; bytes: number }
  dispose: () => void
}

export type LoopbackOptions = {
  /** The log every peer builds the world from. */
  readonly log: readonly StampedCommand[]
  /** A core already holding that world: the clients' shadow, for constants and the digest check. */
  readonly shadow: Simulation
  readonly seats: readonly Seat[]
  readonly network: NetworkShape
  readonly seed: number
  readonly host?: Partial<HostOptions>
  /** Per peer: a look inside its host (a perturbation, say). */
  readonly hooks?: (peer: number) => Omit<HostHooks, 'now' | 'ready'>
}

const settle = () => new Promise<void>((done) => setImmediate(done))

export async function startLoopback(options: LoopbackOptions): Promise<Loopback> {
  const random = seededRandom(options.seed)
  let now = 0
  let order = 0
  const inFlight: InFlight[] = []
  const cuts = new Set<string>()
  const traffic = { messages: 0, bytes: 0 }
  const netEnds: MessagePort[] = []
  const peers: Peer[] = []

  for (let index = 0; index < options.seats.length; index += 1) {
    const channel = new MessageChannel()
    const net = new MessageChannel()
    let core: Simulation | null = null
    serveCore(channel.port2 as unknown as HostPort, {
      ...options.hooks?.(index),
      now: () => now,
      ready: (ready) => {
        core = ready
      },
    })
    const ours = net.port1
    netEnds.push(ours)
    ours.onmessage = (event: MessageEvent) => {
      const { bytes } = event.data as { bytes: ArrayBuffer }
      for (let to = 0; to < options.seats.length; to += 1) {
        if (to === index || cuts.has(`${index}>${to}`)) continue
        const base = options.network.latencyMs
        let latency = base * (1 + options.network.jitter * (2 * random() - 1))
        if (random() < options.network.reorder) latency += base * random()
        inFlight.push({ at: now + latency, order: order++, from: index, to, bytes: bytes.slice(0) })
        traffic.messages += 1
        traffic.bytes += bytes.byteLength
      }
    }
    const client = await connectWorkerSimulation(
      channel.port1 as unknown as ClientPort,
      options.shadow,
      options.log,
      {
        clock: 'manual',
        ...options.host,
        lockstep: { self: index, seats: options.seats, ...options.host?.lockstep },
      },
      net.port2,
    )
    if (!core) throw new Error(`peer ${index}'s host never handed over its core`)
    peers.push({ index, client, core, events: [] })
  }

  const deliver = () => {
    inFlight.sort((a, b) => a.at - b.at || a.order - b.order)
    while (inFlight.length > 0 && inFlight[0]!.at <= now) {
      const message = inFlight.shift()!
      if (cuts.has(`${message.from}>${message.to}`)) continue
      netEnds[message.to]!.postMessage(
        { type: 'recv', from: message.from, bytes: message.bytes } satisfies NetToHost,
        [message.bytes],
      )
    }
  }

  return {
    peers,
    get now() {
      return now
    },
    traffic,
    async tick(ms: number) {
      now += ms
      deliver()
      // Let the hosts take what was delivered before their clocks move.
      await settle()
      for (const peer of peers) peer.client.advance(ms)
      await Promise.all(peers.map((peer) => peer.client.flush()))
      // And let what they sent reach the network before the next tick.
      await settle()
      for (const peer of peers) {
        // Swap in the newest snapshot, as a frame would: the lockstep status is read from it.
        peer.client.tick(0)
        peer.events.push(...peer.client.takeNetEvents())
      }
    },
    cut(peer, others) {
      for (const other of others) {
        cuts.add(`${peer}>${other}`)
        cuts.add(`${other}>${peer}`)
      }
    },
    reportLeft(to, peer) {
      netEnds[to]!.postMessage({ type: 'left', peer } satisfies NetToHost)
    },
    dispose() {
      for (const peer of peers) peer.client.dispose()
      for (const end of netEnds) end.close()
    },
  }
}
