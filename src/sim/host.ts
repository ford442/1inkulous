import {
  applyCommand,
  authorize,
  commandTribe,
  createTripleBuffer,
  encodeStepEvents,
  H,
  HUT_KIND_COUNT,
  HUT_META,
  MAX_BOATS,
  MAX_FOLLOWERS,
  MAX_HUTS,
  MAX_STEP_EVENTS,
  MAX_TREES,
  MAX_TRIBES,
  snapshotLayout,
  SPELL_COUNT,
  stateDigest,
  T,
  tripleBufferWriter,
  viewSnapshot,
  type FromHost,
  type HostToNet,
  type NetToHost,
  type ScheduledCommand,
  type Seat,
  type SnapshotLayout,
  type ToHost,
} from './protocol'
import {
  LockstepSession,
  rejoinMessage,
  SoloSession,
  stateAssembler,
  type Due,
  type NetEvent,
  type ReturnState,
  type Session,
} from './lockstep'
import { createRecorder, exportReplay, playCommands, type CommandRecorder, type StampedCommand } from './replay'
import { VIEW_VISIBLE } from './fog'
import { decodeMatchState, encodeMatchState, takeMatchState } from './save'
import { createSimulation, type Simulation } from './simulation'
import type { HutKind } from './hutSite'
import type { Spell } from './spell'

/** The two ends a host needs: a worker's `self`, or one side of a MessageChannel. */
export type HostPort = {
  onmessage: ((event: MessageEvent) => void) | null
  postMessage: (message: unknown, transfer: Transferable[]) => void
}

/** For tests: a look at the core, and the clock to read. */
export type HostHooks = {
  /** The core once the log has been replayed onto it. */
  readonly ready?: (core: Simulation) => void
  /** Before each step the host runs, with the step count it runs from. */
  readonly beforeStep?: (core: Simulation, step: number) => void
  /** The time, in ms, that pings and waits are measured in: `performance.now` by default. */
  readonly now?: () => number
}

/**
 * How many of `tribe`'s followers are selected. A match keeps every player's
 * selection in the one world; a page's "anyone selected?" is about its own.
 */
function selectedOf(sim: Simulation, tribe: number, count: number): number {
  const data = sim.followerInstances()
  const stride = sim.followerInstanceFloats
  let selected = 0
  for (let id = 0; id < count; id += 1) {
    if (data[id * stride + FOLLOWER_TRIBE] === tribe && ((data[id * stride + FOLLOWER_FLAGS]! | 0) & 1) !== 0) {
      selected += 1
    }
  }
  return selected
}

/** Instance floats: the tribe and the flags (bit 0 selected), as followers.hpp packs them. */
const FOLLOWER_TRIBE = 6
const FOLLOWER_FLAGS = 7

/** Single player's seat: every tribe and the world, and no tribe of its own. */
const EVERYONE: Seat = { tribe: -1, controls: 'all', world: true }
/** A frame's worth of catch-up at most, single player: as the core's own clock caps it. */
const MAX_FRAME_MS = 250
/** How long a peer coming back waits to be sent the match, in real time. */
const STATE_TIMEOUT_MS = 20_000
/** How long a peer waits before it says who it is waiting for: not every late frame is news. */
const WAIT_SHOWN_AFTER_MS = 150

/** Puts the planet the world was built on, and nothing else of the log, on a fresh core. */
function uploadPlanet(core: Simulation, log: readonly StampedCommand[]): void {
  const upload = log.find((command) => command.op === 'uploadNavGraph')
  if (!upload) {
    throw new Error('A match cannot be resumed without the planet it was played on.')
  }
  applyCommand(core, upload)
}

/**
 * Says this peer is back, and waits for one of the others to send the match.
 * Everything else that comes in meanwhile is kept, in order, for the session.
 */
function awaitMatch(
  net: MessagePort,
  self: number,
  absent: readonly number[],
): Promise<{ sent: ReturnState; kept: NetToHost[] }> {
  return new Promise((resolve, reject) => {
    const kept: NetToHost[] = []
    // As the links stand when the match comes: who was away when we asked may
    // be back in it, by the same frame or an earlier one.
    const unlinked = new Set(absent)
    const assemble = stateAssembler()
    const fail = (why: string) => {
      clearTimeout(timer)
      reject(new Error(why))
    }
    const timer = setTimeout(() => fail('Nobody sent the match: the other players may have gone.'), STATE_TIMEOUT_MS)
    net.onmessage = (event: MessageEvent) => {
      const message = event.data as NetToHost
      if (message.type === 'recv') {
        const sent = assemble(new Uint8Array(message.bytes))
        if (sent) {
          clearTimeout(timer)
          for (const peer of unlinked) kept.push({ type: 'left', peer })
          resolve({ sent, kept })
          return
        }
        kept.push(message)
      } else if (message.type === 'joined') {
        unlinked.delete(message.peer)
        // It was not there to hear us ask, and it may be the one to answer.
        ask(message.peer)
      } else if (!unlinked.has(message.peer)) {
        // It may have been the one to send it, and there is no asking twice.
        fail('A player left while this page was rejoining. Try again.')
      }
    }
    const page = crypto.getRandomValues(new Uint32Array(1))[0]!
    const ask = (to?: number) => {
      const bytes = rejoinMessage(self, page).slice().buffer
      net.postMessage({ type: 'send', bytes, ...(to === undefined ? {} : { to }) } satisfies HostToNet, [bytes])
    }
    ask()
  })
}

/**
 * The core's side of the channel: owns the WebAssembly module and the
 * fixed-step clock, and publishes a snapshot after anything changes.
 *
 * Every command reaches the core through a session (./lockstep): stamped with
 * the step it lands on, checked against its sender's seat, and applied at that
 * step's boundary before the step runs. Single player is a session of one,
 * whose commands land on the step they arrive at; a lockstep peer holds its
 * clock until every peer's frame for the next step is in. Either way the
 * clock runs one step at a time, so a command due between two steps of a
 * frame lands between exactly those two.
 *
 * Transport-agnostic, so a Node test can run it over a MessageChannel on one
 * thread — or two of them, as two peers of a match.
 */
export function serveCore(port: HostPort, hooks: HostHooks = {}): void {
  const now = hooks.now ?? (() => performance.now())
  let core: Simulation | null = null
  let session: Session = new SoloSession(EVERYONE)
  let seat: Seat = EVERYONE
  // Whose fog of war the snapshots carry.
  let viewer = -1
  let netPort: MessagePort | null = null
  let speed = 1
  let lockstep = false
  // Game time owed to the clock, in ms: what it has not yet run in steps.
  let owedMs = 0
  let catchUpMs = MAX_FRAME_MS
  let waitingSince = -1
  let waitingMask = 0
  let results: { id: number; value: unknown }[] = []
  // The match so far: the world-building log, then every command since.
  let recorder: CommandRecorder | null = null
  // How much of it is the world's own: a save carries only what came after.
  let built = 0
  let layout: SnapshotLayout | null = null
  let manual = false
  let paused = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let lastTime = 0
  // When the clock last ran, on the epoch timeline both threads share.
  let clockAt = -1
  let simMsTotal = 0
  let simStepsTotal = 0
  // Terrain edits are sticky in the header: see H.terrainRev.
  let terrainRev = 0
  let dirtyFirst = -1
  let dirtyLast = -1
  let writer: ReturnType<typeof tripleBufferWriter> | null = null
  const pool: ArrayBuffer[] = []
  // Messages that arrive while the module is still loading wait their turn.
  const backlog: ToHost[] = []

  const send = (message: FromHost, transfer: Transferable[] = []) => port.postMessage(message, transfer)

  const fill = (buffer: ArrayBufferLike) => {
    const sim = core!
    const shape = layout!
    const { header, floats } = viewSnapshot(buffer, shape)
    header[H.seq]! += 1
    header[H.stepMs] = sim.stepMs
    header[H.stepCount] = sim.stepCount
    header[H.elapsedMs] = sim.elapsedMs
    const followers = Math.min(sim.followerCount, MAX_FOLLOWERS)
    const huts = Math.min(sim.hutCount, MAX_HUTS)
    const trees = Math.min(sim.treeCount, MAX_TREES)
    const boats = Math.min(sim.boatCount, MAX_BOATS)
    header[H.followerCount] = followers
    header[H.selectedCount] = seat.tribe >= 0 ? selectedOf(sim, seat.tribe, followers) : sim.selectedFollowerCount
    header[H.hutCount] = huts
    header[H.housedCount] = sim.housedCount
    header[H.treeCount] = trees
    header[H.boatCount] = boats
    header[H.matchOver] = sim.matchOver ? 1 : 0
    header[H.matchWinner] = sim.matchWinner
    const events = sim.stepEvents
    if (events.length > MAX_STEP_EVENTS) throw new RangeError('Too many step events for a snapshot')
    header[H.eventCount] = events.length
    encodeStepEvents(events, floats, shape.events)

    const dirty = sim.takeTerrainDirty()
    if (dirty) {
      terrainRev += 1
      dirtyFirst = dirty.first
      dirtyLast = dirty.last
    }
    header[H.terrainRev] = terrainRev
    header[H.dirtyFirst] = dirtyFirst
    header[H.dirtyLast] = dirtyLast
    header[H.simMsTotal] = simMsTotal
    header[H.simStepsTotal] = simStepsTotal
    header[H.pendingMs] = owedMs
    header[H.clockAt] = manual ? -1 : clockAt
    header[H.matchSeed] = sim.matchSeed
    const checkpoints = sim.module._core_checkpoint_count()
    header[H.checkpointStep] = checkpoints > 0 ? sim.module._core_checkpoint_step(checkpoints - 1) : 0
    header[H.checkpointHash] = checkpoints > 0 ? sim.module._core_checkpoint_hash(checkpoints - 1) >>> 0 : 0
    header[H.netWaiting] = waitingMask
    header[H.netDelay] = lockstep ? session.delay : 0
    header[H.netRttMs] = session.rttMs
    header[H.netHalted] = session.halted ? 1 : 0
    header[H.viewer] = viewer
    const fog = new Uint8Array(buffer, shape.visibility * 4, shape.nodeCount)
    const seen = viewer >= 0 ? sim.visibility(viewer) : null
    if (seen) {
      fog.set(seen)
    } else {
      fog.fill(VIEW_VISIBLE)
    }

    for (let tribe = 0; tribe < MAX_TRIBES; tribe += 1) {
      const at = H.tribes + tribe * T.size
      header[at + T.wood] = sim.wood(tribe)
      header[at + T.mana] = sim.mana(tribe)
      header[at + T.income] = sim.manaIncome(tribe)
      header[at + T.population] = sim.population(tribe)
      header[at + T.shamanId] = sim.shamanId(tribe)
      header[at + T.fallen] = sim.shamanFallen(tribe) ? 1 : 0
      header[at + T.returnSteps] = sim.shamanReturnSteps(tribe)
      header[at + T.aiEnabled] = sim.aiEnabled(tribe) ? 1 : 0
      header[at + T.aiLastAction] = sim.aiLastAction(tribe)
      header[at + T.aiActions] = sim.aiActions(tribe)
      header[at + T.aiThinks] = sim.aiThinks(tribe)
      const cast = sim.spellCasting(tribe)
      header[at + T.castSpell] = cast ? cast.spell : -1
      header[at + T.castProgress] = cast ? cast.progress : 0
      header[at + T.castX] = cast ? cast.target[0] : 0
      header[at + T.castY] = cast ? cast.target[1] : 0
      header[at + T.castZ] = cast ? cast.target[2] : 0
      header[at + T.castRadius] = cast ? cast.radius : 0
      const ended = sim.lastSpellEnd(tribe)
      header[at + T.endCount] = ended.count
      header[at + T.endSpell] = ended.spell
      header[at + T.endResult] = ended.result
      for (let spell = 0; spell < SPELL_COUNT; spell += 1) {
        header[at + T.cooldowns + spell] = sim.spellCooldown(tribe, spell as Spell)
        header[at + T.unlocks + spell] = sim.spellUnlockAt(tribe, spell as Spell)
      }
      for (let kind = 0; kind < HUT_KIND_COUNT; kind += 1) {
        header[at + T.hutCosts + kind] = sim.hutCost(kind as HutKind, tribe)
      }
    }

    floats.set(sim.followerInstances().subarray(0, followers * shape.followerFloats), shape.followers)
    floats.set(sim.hutInstances().subarray(0, huts * shape.hutFloats), shape.huts)
    floats.set(sim.treeInstances().subarray(0, trees * shape.treeFloats), shape.trees)
    floats.set(sim.boatInstances().subarray(0, boats * shape.boatFloats), shape.boats)
    floats.set(sim.navHeights(), shape.heights)
    for (let id = 0; id < huts; id += 1) {
      const at = shape.hutMeta + id * HUT_META.size
      floats[at + HUT_META.tribe] = sim.hutTribe(id)
      floats[at + HUT_META.kind] = sim.hutKind(id)
      floats[at + HUT_META.occupants] = sim.hutOccupants(id)
      floats[at + HUT_META.garrison] = sim.hutGarrison(id)
    }
  }

  let seq = 0
  const publish = () => {
    if (writer) {
      fill(writer.slot)
      writer.publish()
      return
    }
    const buffer = pool.pop() ?? new ArrayBuffer(layout!.bytes)
    // A recycled buffer carries an old sequence; restamp from ours.
    new Float64Array(buffer, 0, 1)[0] = seq
    fill(buffer)
    seq += 1
    send({ type: 'snapshot', buffer }, [buffer])
  }

  /** The match as it stands: what a save holds, and what a returning peer is sent. */
  const currentMatch = () => takeMatchState(core!, recorder!.commands.slice(built))

  /** Applies commands due now, each checked against its sender's seat. How many landed. */
  const apply = (dues: readonly Due[]): number => {
    const sim = core!
    let applied = 0
    for (const due of dues) {
      const command = { ...due.command, step: sim.stepCount } as ScheduledCommand
      // The match's own commands (a handover to the AI) need no seat.
      const refused = due.peer < 0 ? null : authorize(sim, command, session.seatOf(due.peer))
      if (refused !== null) {
        const event: NetEvent = {
          kind: 'rejected',
          peer: due.peer,
          step: sim.stepCount,
          op: command.op,
          tribe: command.tribe,
          reason: refused,
        }
        console.warn(`[lockstep] ignored ${command.op} from peer ${due.peer} on step ${sim.stepCount}: ${refused}`)
        send({ type: 'net', events: [event] })
        continue
      }
      recorder!.record(command)
      const value = applyCommand(sim, command)
      if (due.id !== null) {
        results.push({ id: due.id, value })
      }
      applied += 1
    }
    return applied
  }

  /**
   * Gives the clock `ms` more and runs every step it can: at each boundary the
   * session sends what it owes, then — if every command for that step is
   * in — they are applied and, if the time is owed, the step runs.
   */
  const drive = (ms: number): { steps: number; applied: number } => {
    const sim = core!
    const started = now()
    const gained = ms * speed
    owedMs = lockstep ? Math.min(owedMs + gained, catchUpMs) : owedMs + Math.min(gained, MAX_FRAME_MS)
    let steps = 0
    let applied = 0
    let simMs = 0
    for (;;) {
      const step = sim.stepCount
      session.pump(step, started)
      if (!session.ready(step)) {
        break
      }
      const due = session.take(step)
      // Someone comes back at this step: the match as it is before its commands.
      const returning = session.takeReturning()
      if (returning.length > 0) {
        const match = encodeMatchState(currentMatch())
        for (const peer of returning) session.sendState(peer, step, match)
      }
      applied += apply(due)
      // Coming back ourselves, the steps the others have already run are not
      // waited for in real time.
      const catchingUp = session.catchingUp(step)
      if ((owedMs < sim.stepMs && !catchingUp) || session.halted) {
        break
      }
      hooks.beforeStep?.(sim, step)
      const before = performance.now()
      sim.runSteps(1)
      simMs += performance.now() - before
      if (!catchingUp) owedMs -= sim.stepMs
      steps += 1
      if (sim.stepCount % sim.checkpointEvery === 0) {
        session.checkpoint(sim.stepCount, sim.stateHash())
      }
    }
    clockAt = performance.timeOrigin + performance.now()
    if (steps > 0) {
      simMsTotal += simMs
      simStepsTotal += steps
    }
    // Stalled: the time is owed but a peer's frame is not here. Said after a
    // moment, so a frame that is merely late does not flash a banner.
    const stalled = !session.halted && owedMs >= sim.stepMs && !session.ready(sim.stepCount)
    if (stalled && waitingSince < 0) {
      waitingSince = started
    } else if (!stalled) {
      waitingSince = -1
    }
    const mask =
      waitingSince >= 0 && started - waitingSince >= WAIT_SHOWN_AFTER_MS
        ? session.waitingFor(sim.stepCount).reduce((bits, peer) => bits | (1 << peer), 0)
        : 0
    const changed = mask !== waitingMask
    waitingMask = mask
    const events = session.takeEvents()
    if (events.length > 0) {
      for (const event of events) {
        if (event.kind === 'desync') {
          console.error(
            `[lockstep] desync at the checkpoint on step ${event.step}: ` +
              `${event.ours.toString(16)} here, ${event.theirs.toString(16)} on peer ${event.peer}`,
          )
        } else if (event.kind === 'returned') {
          console.info(`[lockstep] peer ${event.peer} is back, and has tribe ${event.tribes.join(', ')} from step ${event.step}`)
        } else if (event.kind === 'dropped') {
          console.warn(`[lockstep] peer ${event.peer} left; the AI takes tribe ${event.tribes.join(', ')} from step ${event.step}`)
        }
      }
      send({ type: 'net', events })
    }
    if (results.length > 0) {
      send({ type: 'results', results })
      results = []
    }
    return { steps, applied: applied + (changed || events.length > 0 ? 1 : 0) }
  }

  const schedule = () => {
    if (manual || paused || timer !== null || !core || session.halted) {
      return
    }
    // Sleep until the next step is due rather than spinning; while waiting on
    // a peer, a frame's arrival wakes the loop sooner (see the net port).
    const stepRealMs = core.stepMs / speed
    const due = (core.stepMs - owedMs) / speed
    const wait = waitingSince >= 0 ? Math.min(stepRealMs, 20) : due
    timer = setTimeout(loop, Math.max(1, wait))
  }

  function loop() {
    timer = null
    const time = performance.now()
    const { steps, applied } = drive(time - lastTime)
    lastTime = time
    if (steps > 0 || applied > 0) {
      publish()
    }
    schedule()
  }

  /** What the transport said, for the session. */
  const hear = (message: NetToHost) => {
    if (message.type === 'recv') {
      session.receive(message.from, new Uint8Array(message.bytes), now())
    } else if (message.type === 'joined') {
      session.joined(message.peer)
    } else {
      session.left(message.peer)
    }
  }

  /** A peer's message, or a peer gone: what it makes ready runs now rather than at the next tick. */
  const onNet = (message: NetToHost) => {
    if (!core) {
      return
    }
    hear(message)
    if (manual) {
      if (drive(0).applied > 0) {
        publish()
      }
    } else if (waitingSince >= 0 && timer !== null) {
      clearTimeout(timer)
      loop()
    }
  }

  const handle = async (message: ToHost) => {
    switch (message.type) {
      case 'init': {
        const options = message.options
        manual = options.clock === 'manual'
        speed = options.speed !== undefined && options.speed > 0 ? options.speed : 1
        core = await createSimulation(options.stepMs === undefined ? {} : { stepMs: options.stepMs })
        built = message.log.length
        const net = message.net ?? null
        let resume = message.resume ?? null
        let back: Awaited<ReturnType<typeof awaitMatch>> | null = null
        if (options.lockstep?.returning && net) {
          back = await awaitMatch(net, options.lockstep.self, options.lockstep.returning.absent)
          resume = decodeMatchState(back.sent.match)
        }
        if (resume) {
          uploadPlanet(core, message.log)
          core.loadState(resume.state)
        } else {
          playCommands(core, message.log)
        }
        recorder = createRecorder(core, [...message.log, ...(resume?.commands ?? [])])
        hooks.ready?.(core)
        if (options.lockstep) {
          const { lockstep: match } = options
          const peer = match.seats[match.self]
          if (!peer || !net) {
            throw new Error('A lockstep host needs its own seat among the seats, and a net port.')
          }
          seat = peer
          lockstep = true
          catchUpMs = match.catchUpMs ?? 1000
          netPort = net
          session = new LockstepSession({
            self: match.self,
            seats: match.seats,
            start: core.stepCount,
            stepRealMs: core.stepMs / speed,
            ...(match.delay ? { delay: match.delay } : {}),
            ...(back ? { returning: back.sent } : {}),
            send: (bytes, to) => {
              const copy = bytes.slice().buffer
              net.postMessage(
                { type: 'send', bytes: copy, ...(to === undefined ? {} : { to }) } satisfies HostToNet,
                [copy],
              )
            },
          })
          if (back) {
            // What came in while the match was on its way, and time to make up.
            for (const kept of back.kept) hear(kept)
            owedMs = catchUpMs
          }
          net.onmessage = (event: MessageEvent) => {
            busy = busy.then(() => onNet(event.data as NetToHost)).catch(report)
          }
        } else {
          seat = options.seat ?? EVERYONE
          session = new SoloSession(seat, Math.max(0, Math.floor(options.inputDelay ?? 0)))
        }

        viewer = options.viewer ?? seat.tribe

        // Digest before the snapshot's first fill clears the terrain's dirty range.
        const digest = stateDigest(core)
        const hash = core.stateHash()
        layout = snapshotLayout(
          core.navHeights().length,
          core.followerInstanceFloats,
          core.hutInstanceFloats,
          core.treeInstanceFloats,
          core.boatInstanceFloats,
        )
        const shared =
          message.options.shared && typeof SharedArrayBuffer !== 'undefined'
            ? createTripleBuffer(layout.bytes)
            : null
        writer = shared ? tripleBufferWriter(shared) : null
        // The first snapshot goes out before `ready`, so the client never has
        // a frame with nothing to read.
        publish()
        send({ type: 'ready', digest, hash, layout, shared })
        lastTime = performance.now()
        clockAt = performance.timeOrigin + lastTime
        schedule()
        while (backlog.length > 0) {
          await handle(backlog.shift()!)
        }
        return
      }
      case 'commands': {
        // Each takes its place in the session: the step it arrived on (single
        // player), or the next frame out (lockstep). Never mid-step: the clock
        // only runs in `drive`.
        message.commands.forEach((command, i) => {
          const tribed = { ...command, tribe: commandTribe(command, seat) }
          try {
            session.local(tribed, message.ids[i] ?? null, core!.stepCount)
          } catch (error) {
            console.warn(`[host] ${command.op} cannot be sent and was dropped:`, error)
          }
        })
        // Straight away, so a selection or an order shows on the next frame
        // rather than at the next step.
        if (drive(0).applied > 0) {
          publish()
        }
        return
      }
      case 'query': {
        const { query } = message
        const value =
          query.op === 'hutSite' ? core!.hutSite(...query.args) : core!.checkSpell(...query.args)
        send({ type: 'answer', id: message.id, value })
        return
      }
      case 'replay':
        send({ type: 'answer', id: message.id, value: exportReplay(core!, recorder!.commands) })
        return
      case 'save': {
        const match = currentMatch()
        send({ type: 'answer', id: message.id, value: match }, [match.state.buffer as ArrayBuffer])
        return
      }
      case 'advance': {
        const { steps, applied } = drive(message.ms)
        if (steps > 0 || applied > 0) {
          publish()
        }
        return
      }
      case 'pause':
        // A match does not stop for one peer's hidden tab: the others would
        // wait on it. Its clock keeps running.
        if (lockstep) {
          return
        }
        paused = true
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
        return
      case 'resume':
        if (paused) {
          paused = false
          // A hidden tab is not owed the time it was away.
          lastTime = performance.now()
          clockAt = performance.timeOrigin + lastTime
          schedule()
        }
        return
      case 'recycle':
        if (layout && message.buffer.byteLength === layout.bytes && pool.length < 4) {
          pool.push(message.buffer)
        }
        return
      case 'dispose':
        paused = true
        if (timer !== null) {
          clearTimeout(timer)
        }
        port.onmessage = null
        if (netPort) {
          netPort.onmessage = null
          netPort.close()
        }
        return
    }
  }

  const report = (error: unknown) => {
    send({ type: 'error', message: error instanceof Error ? error.stack ?? error.message : String(error) })
  }
  let busy = Promise.resolve()
  port.onmessage = (event: MessageEvent) => {
    const message = event.data as ToHost
    if (!core && message.type !== 'init') {
      backlog.push(message)
      return
    }
    // In order, even across the init's await.
    busy = busy.then(() => handle(message)).catch(report)
  }
}
