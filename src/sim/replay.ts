import { fromBase64, toBase64 } from './base64'
import { ByteReader, ByteWriter, CODEC_VERSION, readCommand, writeCommand } from './codec'
import { applyCommand, COMMAND_TABLE_ID, type Command, type CommandOp } from './commands'
import type { Simulation } from './simulation'

/**
 * Matches as data: the command log, stamped with steps, and the replays built
 * from it.
 *
 * The core is deterministic: the same seed and the same commands, each landing
 * between the same two steps, give the same state hash after every step. So a
 * match is fully described by `{ seed, version, commands }`, every command
 * stamped with the step count it was applied at — applied after that many
 * steps and before the next. Frame times never enter it: replaying runs exact
 * steps (`runSteps`), so it does not matter how the original frames fell.
 *
 * The log is recorded wherever commands enter the core: by the handle while
 * the core is in-process (src/sim/handle.ts), and by the host once it is on a
 * worker (src/sim/host.ts), which is also where lockstep will take its turns.
 */

/**
 * Bumped when the shape below changes. 2 added each command's tribe; a
 * format-1 replay (no tribes: every command applied as the world's) still
 * plays, as it was recorded.
 */
export const REPLAY_FORMAT = 2
export const READABLE_FORMATS: readonly number[] = [1, 2]

/**
 * A command and the step count it was applied at, with the tribe it was given
 * for: -1, or left out, for the world's own (and for every format-1 command).
 */
export type StampedCommand = Command & { readonly step: number; readonly tribe?: number }

/** The core's state hash as step `step` ended. */
export type Checkpoint = { readonly step: number; readonly hash: number }

export type Replay = {
  readonly format: 1 | 2
  /** The core that recorded it, e.g. "0.14.0". Another core may well disagree. */
  readonly coreVersion: string
  /** What the match was seeded with; the seeding itself is in `commands`. */
  readonly seed: number
  readonly stepMs: number
  readonly commands: readonly StampedCommand[]
  /** The core's checkpoints as recorded, oldest first. */
  readonly checkpoints: readonly Checkpoint[]
  /** Where the recording stopped, and the state hash there. */
  readonly final: Checkpoint
}

/**
 * Not part of a match. A tick is wall time — the step stamps already say how
 * many steps ran — and taking the terrain's dirty range is the mesh's
 * bookkeeping, done every frame.
 */
const UNRECORDED: ReadonlySet<CommandOp> = new Set<CommandOp>(['tick', 'takeTerrainDirty'])

export const isRecorded = (op: CommandOp): boolean => !UNRECORDED.has(op)

/** What a recorder needs of the core: which step it is on. */
type Clock = { readonly stepCount: number }

export type CommandRecorder = {
  readonly commands: readonly StampedCommand[]
  /**
   * Stamps `command` with the clock's step and keeps a copy, if it is part of
   * a match. A command that carries a tribe keeps it.
   */
  record: (command: Command & { readonly tribe?: number }) => void
  /** Adds a command already stamped: one from a saved match, say. */
  append: (command: StampedCommand) => void
}

/** A log that carries on from `initial`, which must already be stamped. */
export function createRecorder(clock: Clock, initial: readonly StampedCommand[] = []): CommandRecorder {
  const commands: StampedCommand[] = [...initial]
  return {
    commands,
    append: (command) => void commands.push(command),
    record(command) {
      if (!isRecorded(command.op)) {
        return
      }
      // A copy: the caller may reuse its vectors.
      const args = structuredClone(command.args)
      const step = clock.stepCount
      commands.push(
        (command.tribe === undefined
          ? { op: command.op, args, step }
          : { op: command.op, args, step, tribe: command.tribe }) as StampedCommand,
      )
    },
  }
}

/**
 * Runs `simulation` forward to `step` in exact steps. A step already passed is
 * an error: the log is out of order, or it was played onto the wrong core.
 */
export function advanceTo(simulation: Simulation, step: number): void {
  const owed = step - simulation.stepCount
  if (owed < 0) {
    throw new Error(`A command stamped step ${step} reached a core already at step ${simulation.stepCount}.`)
  }
  if (owed > 0) {
    simulation.runSteps(owed)
  }
}

/** Plays a stamped log onto a fresh core: each command after exactly its steps. */
export function playCommands(simulation: Simulation, commands: readonly StampedCommand[]): void {
  for (const command of commands) {
    advanceTo(simulation, command.step)
    applyCommand(simulation, command)
  }
}

/** The match so far on `simulation`, from the log that built it. */
export function exportReplay(simulation: Simulation, commands: readonly StampedCommand[]): Replay {
  return {
    format: REPLAY_FORMAT,
    coreVersion: simulation.version,
    seed: simulation.matchSeed,
    stepMs: simulation.stepMs,
    commands: [...commands],
    checkpoints: simulation.checkpoints(),
    final: { step: simulation.stepCount, hash: simulation.stateHash() },
  }
}

export type ReplayResult = {
  /** Where the replay ended and the hash there; `final` of a faithful replay. */
  readonly final: Checkpoint
  /** True when every checkpoint and the final hash agree with the recording. */
  readonly matches: boolean
  /** The first recorded checkpoint this run disagreed with, if any: roughly when it parted. */
  readonly divergedAt: Checkpoint | null
  /** False when the replay was recorded by another core version: a mismatch may be expected. */
  readonly sameCore: boolean
}

/**
 * Plays `replay` onto `simulation`, a fresh core, and says whether it came out
 * the same. The core must have been created with the replay's step length.
 */
export function playReplay(simulation: Simulation, replay: Replay): ReplayResult {
  if (!READABLE_FORMATS.includes(replay.format)) {
    throw new Error(`Replay format ${String(replay.format)} is not one of ${READABLE_FORMATS.join(', ')}.`)
  }
  if (simulation.stepMs !== replay.stepMs) {
    throw new Error(`The replay steps every ${replay.stepMs}ms; this core every ${simulation.stepMs}ms.`)
  }
  playCommands(simulation, replay.commands)
  advanceTo(simulation, replay.final.step)

  const final = { step: simulation.stepCount, hash: simulation.stateHash() }
  const ours = new Map(simulation.checkpoints().map((c) => [c.step, c.hash]))
  const divergedAt = replay.checkpoints.find((c) => ours.get(c.step) !== c.hash) ?? null
  return {
    final,
    matches: divergedAt === null && final.hash === replay.final.hash && final.step === replay.final.step,
    divergedAt,
    sameCore: replay.coreVersion === simulation.version,
  }
}

// --- text form --------------------------------------------------------------
//
// The first form replays took, and still the checked-in fixture's. Readable,
// diffable, and about ten times the size of the binary form below.

/**
 * JSON, with the typed arrays a graph upload carries written as base64 so a
 * replay of the real planet stays a few hundred kilobytes rather than a few
 * megabytes of number lists. Little-endian, as wasm and every browser are.
 */
export function encodeReplay(replay: Replay): string {
  return JSON.stringify(replay, (_key, value: unknown) => {
    if (value instanceof Float32Array) {
      return { $f32: toBase64(value) }
    }
    if (value instanceof Int32Array) {
      return { $i32: toBase64(value) }
    }
    return value
  })
}

export function decodeReplay(text: string): Replay {
  return JSON.parse(text, (_key, value: unknown) => {
    if (value && typeof value === 'object') {
      const tagged = value as { $f32?: string; $i32?: string }
      if (typeof tagged.$f32 === 'string') {
        return new Float32Array(fromBase64(tagged.$f32))
      }
      if (typeof tagged.$i32 === 'string') {
        return new Int32Array(fromBase64(tagged.$i32))
      }
    }
    return value
  }) as Replay
}

// --- binary form --------------------------------------------------------------

/** "1nkR": what a binary replay starts with, so a reader can tell it from JSON. */
const MAGIC = [0x31, 0x6e, 0x6b, 0x52] as const

/**
 * A replay as bytes: the magic, the codec's version and the command table's
 * id (a replay written against another table is refused, not misread), then
 * the header, every command (step as a delta from the one before, then the
 * command as a lockstep frame carries it) and the checkpoints.
 */
export function writeReplay(replay: Replay): Uint8Array {
  const out = new ByteWriter()
  for (const byte of MAGIC) out.u8(byte)
  out.u8(CODEC_VERSION)
  out.u32(COMMAND_TABLE_ID)
  out.u8(replay.format)
  out.text(replay.coreVersion)
  out.u32(replay.seed)
  out.f64(replay.stepMs)
  out.varuint(replay.commands.length)
  let step = 0
  for (const command of replay.commands) {
    out.varuint(command.step - step)
    step = command.step
    writeCommand(out, { ...command, tribe: command.tribe ?? -1 })
  }
  out.varuint(replay.checkpoints.length)
  step = 0
  for (const checkpoint of replay.checkpoints) {
    out.varuint(checkpoint.step - step)
    step = checkpoint.step
    out.u32(checkpoint.hash)
  }
  out.varuint(replay.final.step)
  out.u32(replay.final.hash)
  return out.finish()
}

/** Is `bytes` a binary replay (rather than JSON text)? */
export const isBinaryReplay = (bytes: Uint8Array): boolean => MAGIC.every((byte, i) => bytes[i] === byte)

/** A replay from its bytes: the binary form, or the JSON text form of either format. */
export function readReplay(bytes: Uint8Array): Replay {
  if (!isBinaryReplay(bytes)) {
    return decodeReplay(new TextDecoder().decode(bytes))
  }
  const input = new ByteReader(bytes)
  for (let i = 0; i < MAGIC.length; i += 1) input.u8()
  const codec = input.u8()
  if (codec !== CODEC_VERSION) {
    throw new Error(`This replay was written by command codec ${codec}; this build reads ${CODEC_VERSION}.`)
  }
  const table = input.u32()
  if (table !== COMMAND_TABLE_ID) {
    throw new Error(
      `This replay was written against another command table (${table.toString(16)}, ` +
        `this build has ${COMMAND_TABLE_ID.toString(16)}).`,
    )
  }
  const format = input.u8()
  if (format !== 1 && format !== 2) {
    throw new Error(`Replay format ${format} is not one of ${READABLE_FORMATS.join(', ')}.`)
  }
  const coreVersion = input.text()
  const seed = input.u32()
  const stepMs = input.f64()
  const commands: StampedCommand[] = []
  let step = 0
  for (let count = input.varuint(); count > 0; count -= 1) {
    step += input.varuint()
    const command = readCommand(input)
    commands.push((command.tribe < 0 ? { op: command.op, args: command.args, step } : { ...command, step }) as StampedCommand)
  }
  const checkpoints: Checkpoint[] = []
  step = 0
  for (let count = input.varuint(); count > 0; count -= 1) {
    step += input.varuint()
    checkpoints.push({ step, hash: input.u32() })
  }
  const final = { step: input.varuint(), hash: input.u32() }
  return { format, coreVersion, seed, stepMs, commands, checkpoints, final }
}
