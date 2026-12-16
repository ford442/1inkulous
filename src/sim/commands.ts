import type { Vec3 } from '../engine/math'
import type { Simulation } from './simulation'

/**
 * The calls that change the core, as data.
 *
 * Each command is named after the method it replays on the in-process adapter
 * so the two cannot drift: a command is that method's name and exactly its
 * arguments, plus the tribe it was given for and, once scheduled, the step it
 * lands on. Everything that has to know about a command reads it from the one
 * table here, `COMMAND_SPECS`:
 *
 * - how its arguments go on the wire (src/sim/codec.ts writes and reads them
 *   from the schema alone, so a new command needs no codec change);
 * - who may give it (`authorize`, run by the host as the command lands);
 * - whether it acts on a tribe's selection (`applyCommand` scopes it).
 *
 * The schema of every entry is checked against the method's own parameters at
 * compile time, so adding a command to `COMMAND_OPS` without a spec, or with
 * one that does not fit the method, does not build.
 */

/**
 * Every command. The position in this list is the command's code on the wire
 * and in a binary replay: add new ones at the end. Moving or removing one
 * changes `COMMAND_TABLE_ID`, and peers or replays written with the old table
 * are then refused rather than misread.
 */
export const COMMAND_OPS = [
  'tick',
  'reset',
  'seedMatch',
  'uploadNavGraph',
  'sculptTerrain',
  'flattenTerrain',
  'takeTerrainDirty',
  'generateTerrain',
  'setTerrainHeights',
  'clearWorld',
  'spawnFollower',
  'setFollowerSelected',
  'clearFollowerSelection',
  'orderFollowerMove',
  'orderFollowerAttack',
  'convertFollower',
  'setFollowerRole',
  'setFollowerHealth',
  'placeHut',
  'orderEnterHut',
  'ejectHut',
  'setWood',
  'spawnTrees',
  'orderChop',
  'plantTree',
  'spawnBoat',
  'setBoatHealth',
  'orderBoardBoat',
  'orderSailBoat',
  'spawnShaman',
  'setReincarnationSteps',
  'setMana',
  'castSpell',
  'cancelSpell',
  'setSpellUnlock',
  'enableAi',
  'disableAi',
  'configureAi',
] as const satisfies readonly (keyof Simulation)[]

export type CommandOp = (typeof COMMAND_OPS)[number]

type MethodArgs<K extends keyof Simulation> = Simulation[K] extends (...args: infer A) => unknown
  ? A
  : never

/** One change to the core: a move order is `{ op: 'orderFollowerMove', args: [target] }`. */
export type Command = { [K in CommandOp]: { readonly op: K; readonly args: MethodArgs<K> } }[CommandOp]

/**
 * A command as lockstep carries it: the tribe it was given for (-1 for the
 * world's own commands: building, sculpting, scenario setup) and the step it
 * lands on, applied after exactly that many steps and before the next.
 */
export type ScheduledCommand = Command & { readonly step: number; readonly tribe: number }

export type CommandResult<K extends CommandOp> = ReturnType<Simulation[K]>

const COMMAND_SET: ReadonlySet<string> = new Set(COMMAND_OPS)
export const isCommandOp = (name: PropertyKey): name is CommandOp =>
  typeof name === 'string' && COMMAND_SET.has(name)

// --- argument schemas ---------------------------------------------------------

/**
 * How one argument goes on the wire. Lossless, so a command decoded on a peer
 * hands the core exactly the bits it was given here:
 *
 *   int    a safe integer, zigzag varint (ids, tribes, kinds, counts, seeds)
 *   f64    any number, 8 bytes
 *   bool   1 byte
 *   vec3   three f64
 *   f32s   a Float32Array, its length then its bytes; i32s likewise
 *   opt    a trailing argument or field that may be left out
 *   nullable  the same, or null
 *   struct  an object's fields in the order the schema lists them
 */
export type ArgSchema =
  | 'int'
  | 'f64'
  | 'bool'
  | 'vec3'
  | 'f32s'
  | 'i32s'
  | { readonly opt: ArgSchema }
  | { readonly nullable: ArgSchema }
  | { readonly struct: { readonly [field: string]: ArgSchema } }

/** The schema a value of type T must be given. */
type SchemaOf<T> = [T] extends [boolean]
  ? 'bool'
  : [T] extends [number]
    ? 'int' | 'f64'
    : [T] extends [Float32Array]
      ? 'f32s'
      : [T] extends [Int32Array]
        ? 'i32s'
        : [T] extends [Vec3 | Readonly<Vec3>]
          ? 'vec3'
          : [T] extends [object]
            ? { readonly struct: { readonly [K in keyof T]-?: Pick<T, K> extends Required<Pick<T, K>> ? SchemaOf<T[K]> : Optional<T[K]> } }
            : never

type Optional<T> = null extends T
  ? { readonly nullable: SchemaOf<Exclude<T, null | undefined>> }
  : { readonly opt: SchemaOf<Exclude<T, undefined>> }

/** A schema per parameter; optional ones (always trailing) as `opt` or `nullable`. */
type ArgsSchema<P extends readonly unknown[]> = P extends readonly []
  ? readonly []
  : P extends readonly [infer H, ...infer T]
    ? readonly [SchemaOf<H>, ...ArgsSchema<T>]
    : OptionalArgs<Required<P>>

/** The optional tail: every one of them optional, since only trailing parameters can be. */
type OptionalArgs<P extends readonly unknown[]> = P extends readonly [infer H, ...infer T]
  ? readonly [Optional<H>, ...OptionalArgs<T>]
  : readonly []

// --- authority ----------------------------------------------------------------

/**
 * Who may give a command, read by `authorize`:
 *
 *   world      only a seat that may change the world itself: the world's
 *              building, the editor, single player's sculpting and cheats
 *   tribe      args[arg] is the tribe it acts for, and must be the command's
 *   selection  acts on the command tribe's selected followers; the core keeps
 *              every tribe's selection apart (core_set_command_tribe)
 *   hut, boat  args[arg] must be a hut or boat of the command's tribe
 *   local      never scheduled or sent: a frame's tick, the mesh's bookkeeping
 */
export type Authority =
  | { readonly by: 'world' }
  | { readonly by: 'tribe'; readonly arg: number }
  | { readonly by: 'selection' }
  | { readonly by: 'hut'; readonly arg: number }
  | { readonly by: 'boat'; readonly arg: number }
  | { readonly by: 'local' }

export type CommandSpec<K extends CommandOp> = {
  readonly args: ArgsSchema<MethodArgs<K>>
  readonly authority: Authority
}

const world = { by: 'world' } as const
const selection = { by: 'selection' } as const
const local = { by: 'local' } as const
const tribeAt = (arg: number) => ({ by: 'tribe', arg }) as const
const OPT_F64 = { opt: 'f64' } as const

/** Every command's schema and authority. */
export const COMMAND_SPECS: { readonly [K in CommandOp]: CommandSpec<K> } = {
  tick: { args: ['f64'], authority: local },
  reset: { args: [], authority: world },
  seedMatch: { args: ['int'], authority: world },
  uploadNavGraph: {
    args: [
      {
        struct: {
          nodeCount: 'int',
          linkCount: 'int',
          directions: 'f32s',
          neighborOffsets: 'i32s',
          neighbors: 'i32s',
        },
      },
      'f32s',
      { struct: { planetRadius: 'f64', maxSlope: { opt: 'f64' }, maxHeight: { opt: 'f64' } } },
    ],
    authority: world,
  },
  sculptTerrain: { args: ['vec3', 'f64', 'f64'], authority: world },
  flattenTerrain: { args: ['vec3', 'f64', 'f64', 'f64'], authority: world },
  takeTerrainDirty: { args: [], authority: local },
  generateTerrain: {
    args: [
      {
        struct: {
          seed: 'int',
          land: OPT_F64,
          continents: OPT_F64,
          continentSize: OPT_F64,
          continentWeight: OPT_F64,
          frequency: OPT_F64,
          octaves: OPT_F64,
          persistence: OPT_F64,
          lacunarity: OPT_F64,
          warp: OPT_F64,
          ridges: OPT_F64,
          relief: OPT_F64,
          peak: OPT_F64,
          smoothing: OPT_F64,
        },
      },
    ],
    authority: world,
  },
  setTerrainHeights: { args: ['f32s'], authority: world },
  clearWorld: { args: [], authority: world },
  spawnFollower: { args: ['vec3', 'int'], authority: world },
  setFollowerSelected: { args: ['int', 'bool'], authority: selection },
  clearFollowerSelection: { args: [], authority: selection },
  orderFollowerMove: { args: ['vec3'], authority: selection },
  orderFollowerAttack: { args: ['vec3'], authority: selection },
  convertFollower: { args: ['int', 'int'], authority: world },
  setFollowerRole: { args: ['int', 'int'], authority: world },
  setFollowerHealth: { args: ['int', 'f64'], authority: world },
  placeHut: { args: ['vec3', 'vec3', 'int', { opt: 'int' }], authority: tribeAt(2) },
  orderEnterHut: { args: ['int'], authority: selection },
  ejectHut: { args: ['int'], authority: { by: 'hut', arg: 0 } },
  setWood: { args: ['int', 'f64'], authority: world },
  spawnTrees: { args: ['int'], authority: world },
  orderChop: { args: ['int'], authority: selection },
  plantTree: { args: ['vec3', { opt: 'f64' }, { opt: 'f64' }], authority: world },
  spawnBoat: { args: ['vec3', 'int'], authority: world },
  setBoatHealth: { args: ['int', 'f64'], authority: world },
  orderBoardBoat: { args: ['int'], authority: selection },
  orderSailBoat: { args: ['int', 'vec3'], authority: { by: 'boat', arg: 0 } },
  spawnShaman: { args: ['vec3', 'int'], authority: world },
  setReincarnationSteps: { args: ['int'], authority: world },
  setMana: { args: ['int', 'f64'], authority: world },
  castSpell: { args: ['int', 'int', 'vec3', { nullable: 'vec3' }], authority: tribeAt(1) },
  cancelSpell: { args: ['int'], authority: tribeAt(0) },
  setSpellUnlock: { args: ['int', 'int', 'f64'], authority: world },
  enableAi: { args: ['int'], authority: tribeAt(0) },
  disableAi: { args: ['int'], authority: tribeAt(0) },
  configureAi: {
    args: [
      'int',
      {
        struct: {
          thinkSeconds: 'f64',
          hutCap: 'f64',
          buildReach: 'f64',
          forageReach: 'f64',
          patch: 'f64',
          muster: 'f64',
          settle: 'f64',
          bridges: 'bool',
          preachers: 'f64',
          firewarriors: 'f64',
          towers: 'f64',
          escort: 'f64',
          defend: 'bool',
          ferry: 'bool',
        },
      },
    ],
    authority: world,
  },
}

/**
 * What identifies this table: every op in order with its schema. Peers compare
 * it before a match and a binary replay carries it, so two builds whose
 * commands would be read differently refuse each other instead.
 */
export const COMMAND_TABLE_ID: number = fnv1a(JSON.stringify(COMMAND_OPS.map((op) => [op, COMMAND_SPECS[op].args])))

/** FNV-1a over a string's UTF-16 code units: the same number on every engine. */
export function fnv1a(text: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)
  }
  return hash >>> 0
}

// --- seats --------------------------------------------------------------------

/**
 * Who a sender is: the local player, or one peer of a lockstep match. Every
 * command is checked against its sender's seat as it lands.
 */
export type Seat = {
  /**
   * The tribe its commands act for when the command names none of its own:
   * whose selection a click picks up and orders. -1 for nobody's (a world
   * with every tribe on the AI, or the editor).
   */
  readonly tribe: number
  /** The tribes it may command: 'all' in single player. */
  readonly controls: readonly number[] | 'all'
  /** Whether it may change the world itself (see Authority 'world'). */
  readonly world: boolean
}

/** Single player: one seat with every tribe and the world. As it always was. */
export const soloSeat = (tribe: number): Seat => ({ tribe, controls: 'all', world: true })

export const controls = (seat: Seat, tribe: number): boolean =>
  seat.controls === 'all' || seat.controls.includes(tribe)

/** The tribe a command from `seat` is given for: its tribe argument if it has one, the world's (-1) for world commands, else the seat's. */
export function commandTribe(command: Command, seat: Seat): number {
  const authority = COMMAND_SPECS[command.op].authority
  if (authority.by === 'tribe') {
    const tribe = command.args[authority.arg]
    return typeof tribe === 'number' ? tribe : -1
  }
  return authority.by === 'world' ? -1 : seat.tribe
}

/** What `authorize` reads off the core: who owns a hut or a boat right now. */
export type OwnerReads = Pick<Simulation, 'hutTribe' | 'boatTribe'>

/**
 * Null when `seat` may give `command` now, else why not. Runs as the command
 * lands — on every peer, on the same step, against the same core — so every
 * peer refuses the same commands and their cores stay alike.
 */
export function authorize(core: OwnerReads, command: ScheduledCommand, seat: Seat): string | null {
  const authority = COMMAND_SPECS[command.op].authority
  const tribe = command.tribe
  if (authority.by === 'local') {
    return `${command.op} is not a command to send`
  }
  if (authority.by === 'world' || tribe < 0) {
    return seat.world ? null : `${command.op} changes the world, which this seat may not`
  }
  if (!Number.isInteger(tribe) || !controls(seat, tribe)) {
    return `tribe ${tribe} is not this seat's to command`
  }
  if (authority.by === 'tribe' && command.args[authority.arg] !== tribe) {
    return `${command.op} acts for tribe ${String(command.args[authority.arg])}, not tribe ${tribe}`
  }
  if (authority.by === 'hut' || authority.by === 'boat') {
    const id = command.args[authority.arg] as number
    const owner = authority.by === 'hut' ? core.hutTribe(id) : core.boatTribe(id)
    if (owner !== tribe) {
      return `${authority.by} ${id} belongs to tribe ${owner}, not tribe ${tribe}`
    }
  }
  return null
}

/**
 * Applies a command to the core. One with a tribe (≥ 0) is applied with the
 * core's command tribe set to it, so whatever it does to "the selected" is
 * done to that tribe's selection only; without one (every command recorded
 * before commands carried a tribe, and the world's own) the selection is
 * everyone's, as it always was.
 */
export function applyCommand(simulation: Simulation, command: Command & { readonly tribe?: number }): unknown {
  const method = simulation[command.op] as (...args: readonly unknown[]) => unknown
  const tribe = command.tribe ?? -1
  if (tribe < 0) {
    return method.apply(simulation, command.args)
  }
  simulation.setCommandTribe(tribe)
  try {
    return method.apply(simulation, command.args)
  } finally {
    simulation.setCommandTribe(-1)
  }
}
