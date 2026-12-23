import { ByteReader, ByteWriter, CODEC_VERSION, readCommand, writeCommand } from './codec'
import { COMMAND_TABLE_ID } from './commands'
import type { StampedCommand } from './replay'
import type { Simulation } from './simulation'

/**
 * A match put down and picked up again.
 *
 * The core writes its whole state as bytes (`saveState`, the format in
 * cpp/include/1inkulous/serialize.hpp); a `MatchState` is that with the
 * commands that led there, so a match resumed from one can still be exported
 * as a replay from its very first step. The same thing is what a save file
 * holds and what a player rejoining a lockstep match is sent (./lockstep).
 *
 * The planet's graph is in neither: whoever loads builds the world first, from
 * the same scenario, and puts the state on it. That is why a save carries its
 * world as text rather than by name — a shipped world may change under it.
 *
 * A save file is, little-endian throughout: the magic, SAVE_FORMAT, the length
 * and FNV-1a checksum of the rest, then the rest. Saves come off a disk and
 * out of other people's hands, so nothing is taken on trust: a file that is
 * cut short, altered or written by another format is refused, and the core
 * checks its own part again as it loads.
 */

/** Bumped whenever the bytes of a save change meaning. Older ones are refused. */
export const SAVE_FORMAT = 1

/** "1nkS": what a save starts with, beside a replay's "1nkR". */
const MAGIC = [0x31, 0x6e, 0x6b, 0x53] as const
/** Magic, format, length, checksum. */
const HEADER_BYTES = 13

/** A match as it stood at the start of a step. */
export type MatchState = {
  /** The core that saved it. One that reads the same snapshot format can load it. */
  readonly coreVersion: string
  readonly stepMs: number
  readonly step: number
  /** The core's state hash there. */
  readonly hash: number
  /** The core's own bytes: `Simulation.saveState`. */
  readonly state: Uint8Array
  /** Every command since the world was built: with the world's own, the whole replay. */
  readonly commands: readonly StampedCommand[]
}

/** A save: a match, and the world to put it back on. */
export type SavedGame = {
  /** What the player sees in the list: the world's name. */
  readonly name: string
  /** When it was saved, in ms since the epoch. */
  readonly savedAt: number
  /** The scenario's canonical text (src/world/format.ts), with the match's seed in it. */
  readonly scenario: string
  /** Where the page got the world from, for what the end of the match offers; the page's own JSON. */
  readonly origin: string
  readonly match: MatchState
}

/** `simulation` as it stands, with the commands it took since its world was built. */
export function takeMatchState(simulation: Simulation, commands: readonly StampedCommand[]): MatchState {
  return {
    coreVersion: simulation.version,
    stepMs: simulation.stepMs,
    step: simulation.stepCount,
    hash: simulation.stateHash(),
    state: simulation.saveState(),
    commands: [...commands],
  }
}

/** FNV-1a over bytes. */
function checksum(bytes: Uint8Array): number {
  let hash = 0x811c9dc5
  for (const byte of bytes) {
    hash = Math.imul(hash ^ byte, 0x01000193)
  }
  return hash >>> 0
}

function writeMatch(out: ByteWriter, match: MatchState): void {
  out.u8(CODEC_VERSION)
  out.u32(COMMAND_TABLE_ID)
  out.text(match.coreVersion)
  out.f64(match.stepMs)
  out.varuint(match.step)
  out.u32(match.hash)
  out.varuint(match.state.length)
  out.raw(match.state)
  out.varuint(match.commands.length)
  let step = 0
  for (const command of match.commands) {
    out.varuint(command.step - step)
    step = command.step
    writeCommand(out, { ...command, tribe: command.tribe ?? -1 })
  }
}

function readMatch(input: ByteReader): MatchState {
  const codec = input.u8()
  const table = input.u32()
  if (codec !== CODEC_VERSION || table !== COMMAND_TABLE_ID) {
    throw new Error('it was written by another version of the game')
  }
  const coreVersion = input.text()
  const stepMs = input.f64()
  const step = input.varuint()
  const hash = input.u32()
  const state = input.raw(input.varuint())
  const commands: StampedCommand[] = []
  let at = 0
  for (let count = input.varuint(); count > 0; count -= 1) {
    at += input.varuint()
    const command = readCommand(input)
    commands.push((command.tribe < 0 ? { op: command.op, args: command.args, step: at } : { ...command, step: at }) as StampedCommand)
  }
  if (at > step) {
    throw new Error('it holds a command from after it was saved')
  }
  return { coreVersion, stepMs, step, hash, state, commands }
}

/** A match state on its own, as it is sent to a player rejoining. */
export function encodeMatchState(match: MatchState): Uint8Array {
  const out = new ByteWriter()
  writeMatch(out, match)
  return out.finish()
}

export function decodeMatchState(bytes: Uint8Array): MatchState {
  return readMatch(new ByteReader(bytes))
}

/** A save as the bytes of a file. */
export function encodeSave(save: SavedGame): Uint8Array {
  const body = new ByteWriter()
  body.text(save.name)
  body.f64(save.savedAt)
  body.text(save.scenario)
  body.text(save.origin)
  writeMatch(body, save.match)
  const rest = body.finish()
  const out = new ByteWriter()
  for (const byte of MAGIC) out.u8(byte)
  out.u8(SAVE_FORMAT)
  out.u32(rest.length)
  out.u32(checksum(rest))
  out.raw(rest)
  return out.finish()
}

/** A save from its bytes. Throws, saying what is wrong with it, for anything that is not one. */
export function decodeSave(bytes: Uint8Array): SavedGame {
  const refuse = (why: string): never => {
    throw new Error(`This save cannot be loaded: ${why}.`)
  }
  if (bytes.length < HEADER_BYTES || !MAGIC.every((byte, i) => bytes[i] === byte)) {
    refuse('it is not a saved match')
  }
  const header = new ByteReader(bytes.subarray(MAGIC.length))
  const format = header.u8()
  if (format !== SAVE_FORMAT) {
    refuse(`it is in save format ${format}, and this version of the game reads ${SAVE_FORMAT}`)
  }
  const length = header.u32()
  const sum = header.u32()
  const rest = bytes.subarray(HEADER_BYTES)
  if (rest.length !== length) {
    refuse('it is cut short, or has something after its end')
  }
  if (checksum(rest) !== sum) {
    refuse('it is damaged')
  }
  try {
    const input = new ByteReader(rest)
    const name = input.text()
    const savedAt = input.f64()
    const scenario = input.text()
    const origin = input.text()
    const match = readMatch(input)
    if (!input.done) {
      throw new Error('it has something after its end')
    }
    return { name, savedAt, scenario, origin, match }
  } catch (error) {
    return refuse(error instanceof Error ? error.message : String(error))
  }
}
