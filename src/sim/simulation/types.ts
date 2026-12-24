import type { Vec3 } from '../../engine/math'
import type { CoreModule } from '../../wasm/core.js'
import type { HutKind, HutSite } from '../hutSite'
import type { Spell, SpellResult } from '../spell'
import type { Role } from '../role'
import type { AiAction, AiWeights } from '../ai'
import type { BoatState, Passage } from '../boat'

/**
 * The JS side of the WASM boundary.
 *
 * Rendering stays in TypeScript; simulation lives in C++ behind `tick`. Only
 * scalars cross per frame — as state grows, it should be read out of
 * `module.HEAPF32` and friends rather than marshalled through calls.
 */

/** The navigation graph the core paths over, as TypeScript hands it in. */
export type NavGraphUpload = {
  readonly nodeCount: number
  readonly linkCount: number
  readonly directions: Float32Array
  readonly neighborOffsets: Int32Array
  readonly neighbors: Int32Array
}

export type NavCommitOptions = {
  planetRadius: number
  /** Steepest walkable ground as height over run. Omit for the core's default. */
  maxSlope?: number
  /** Highest the terrain may be raised, above sea level. Omit for no ceiling. */
  maxHeight?: number
}

/** An inclusive run of nav node ids. */
export type NodeRange = { readonly first: number; readonly last: number }


/**
 * What the core's world generator takes (inkulous::WorldGenParams in
 * cpp/include/1inkulous/worldgen.hpp, which says what each one does). Every
 * field but the seed may be left out for the core's default.
 */
export type WorldGenParams = {
  readonly seed: number
  readonly land?: number
  readonly continents?: number
  readonly continentSize?: number
  readonly continentWeight?: number
  readonly frequency?: number
  readonly octaves?: number
  readonly persistence?: number
  readonly lacunarity?: number
  readonly warp?: number
  readonly ridges?: number
  readonly relief?: number
  readonly peak?: number
  readonly smoothing?: number
}

/** The core's defaults, field for field. */
export const DEFAULT_WORLDGEN: Required<Omit<WorldGenParams, 'seed'>> = {
  land: 0.4,
  continents: 3,
  continentSize: 0.8,
  continentWeight: 0.55,
  frequency: 1.8,
  octaves: 5,
  persistence: 0.5,
  lacunarity: 2,
  warp: 0.25,
  ridges: 0.3,
  relief: 1.5,
  peak: 0.9,
  smoothing: 1,
}

/** A hut site as the core judged it. */
export type HutSiteReport = {
  readonly site: HutSite
  /** The anchor node's unit direction, where the hut would stand; null with no node. */
  readonly centre: Vec3 | null
  /** Angle in radians from the centre to the furthest footprint node. */
  readonly footprint: number
}

/**
 * What the last Land Bridge to land laid. The core has already raised the
 * land; this is for drawing and for tests.
 */
export type LandBridgePlan = {
  /** Stamp centres along the bridge, as unit directions, in order. */
  readonly stamps: readonly Vec3[]
  /** Angular radius of each stamp, in radians. */
  readonly stampRadius: number
  /** Height above sea level the centre line is raised to. */
  readonly height: number
}

/** A spell's fixed rules, as the core holds them. */
export type SpellRules = {
  /** Mana, spent when the cast lands. */
  readonly cost: number
  /** Furthest its target may be from the shaman, in world units along the ground. */
  readonly range: number
  readonly castSeconds: number
  /** Seconds after it lands before the tribe may cast it again. */
  readonly cooldownSeconds: number
}

/** A cast under way. */
export type SpellCast = {
  readonly spell: Spell
  /** 0..1 through the cast time. */
  readonly progress: number
  /** Where it lands: the disc's centre, a bridge's far end. */
  readonly target: Vec3
  /** The disc's angular radius, in radians. */
  readonly radius: number
}

/** How a tribe's most recent cast ended. */
export type SpellEnd = {
  /** Goes up by one each time a cast ends; 0 before the first. */
  readonly count: number
  readonly spell: Spell
  /** `SpellResult.ok` when it landed; otherwise why not. */
  readonly result: SpellResult
}

export type SimEventType =
  | 'death'
  | 'birth'
  | 'treeFelled'
  | 'spellLanded'
  | 'hutPlaced'
  | 'warriorTrained'
  | 'converted'
  | 'bolt'
  | 'boatLaunched'
  | 'boatSailed'
  | 'boatLanded'
  | 'boatSunk'

/** An event in the latest completed simulation step. Direction is a unit vector. */
export type SimEvent = {
  readonly type: SimEventType
  readonly step: number
  readonly tribe: number
  readonly sourceTribe: number
  readonly sourceId: number
  /** Damage kind, spell id, or hut kind, according to type. */
  readonly kind: number
  readonly role: number
  readonly shaman: boolean
  readonly dir: Vec3
  /** Wood for a tree, angular radius for a spell, damage for a bolt. */
  readonly amount: number
  readonly value: number
  /**
   * Where an event between two places started — the shooter of a bolt, the
   * preacher of a conversion — as a unit vector; zeros for the rest.
   */
  readonly origin: Vec3
}

export type Simulation = {
  /** Core version reported by the module, e.g. "0.2.0". */
  readonly version: string
  /** Fixed step length in milliseconds. */
  readonly stepMs: number
  /** Fixed steps run since load. */
  readonly stepCount: number
  /** Events in the latest completed step, not a queue of earlier steps. */
  readonly stepEvents: SimEvent[]
  /** Simulated time in milliseconds — whole steps only. */
  readonly elapsedMs: number
  /**
   * Feeds a frame's elapsed time to the core and returns how many fixed steps
   * ran. 0 is normal on a frame shorter than one step.
   */
  tick: (deltaMs: number) => number
  /**
   * How far the clock is from the last step towards the next, in [0, 1). Each
   * follower is drawn that far from its previous pose to its current one, so
   * motion is smooth whatever the display rate.
   */
  readonly stepAlpha: number
  /** Clears the clock and its checkpoints. */
  reset: () => void
  /**
   * Runs exactly `count` fixed steps, leaving the frame-time accumulator
   * alone: how a replay (src/sim/replay.ts) or a lockstep peer drives the
   * core. Returns how many ran.
   */
  runSteps: (count: number) => number

  /**
   * Seeds the match's random generator, the core's only source of chance.
   * Call it as the match starts, before anything draws from it (the forest).
   */
  seedMatch: (seed: number) => void
  /** What the match was last seeded with; a fresh core holds the default. */
  readonly matchSeed: number
  /**
   * The core's hash of everything that decides the next step, as a uint32.
   * Two cores fed the same seed and commands on the same steps agree on it.
   */
  stateHash: () => number
  /** The hash every `checkpointEvery` steps since the clock was cleared, oldest first. */
  checkpoints: () => { readonly step: number; readonly hash: number }[]
  readonly checkpointEvery: number

  /**
   * The whole match as bytes (cpp/include/1inkulous/serialize.hpp), but for the
   * planet's graph, which whoever loads it has built already. Throws before
   * there is a graph to stand on. Not a command: nothing changes.
   */
  saveState: () => Uint8Array
  /**
   * Puts a saved match back, on the same planet it was saved on: from here the
   * core runs as the one that saved it would have. Throws a `SnapshotRefused`,
   * and leaves the core as it was, for bytes it will not take.
   */
  loadState: (state: Uint8Array) => void

  /**
   * Uploads the walkable graph and seeds the terrain with `heights`, one per
   * node — the generated field. Done once: from then on the core owns the
   * heights, and only the terrain calls below change them.
   */
  uploadNavGraph: (
    graph: NavGraphUpload,
    heights: Float32Array,
    options: NavCommitOptions,
  ) => void
  readonly navReady: boolean

  /**
   * Live, read-only view of the core's height per node. Re-read it rather than
   * keeping it: the view is invalidated when linear memory grows.
   */
  navHeights: () => Float32Array
  /** Terrain height under a direction, on the triangle a walker there stands on. */
  terrainHeightAt: (direction: Vec3) => number
  /**
   * Fog of war: `tribe`'s view, a byte a nav node (`VIEW_*` in ../fog), or
   * null where there is none to read. A view into the core's memory (or the
   * latest snapshot), so re-read it every frame. On a worker only the local
   * player's tribe is published; any other is null.
   */
  visibility: (tribe: number) => Uint8Array | null
  /**
   * Raises (positive delta) or lowers the terrain inside an angular radius,
   * with a smooth falloff to the edge. Returns true if anything moved.
   */
  sculptTerrain: (centre: Vec3, angularRadius: number, delta: number) => boolean
  /**
   * Pulls the terrain inside an angular radius towards `targetHeight`, by at
   * most `rate` at the centre. Returns true if anything moved.
   */
  flattenTerrain: (
    centre: Vec3,
    angularRadius: number,
    targetHeight: number,
    rate: number,
  ) => boolean
  /**
   * The nodes any edit has moved since the last call, and clears them; null
   * when nothing has. What the mesh has to copy back.
   */
  takeTerrainDirty: () => NodeRange | null
  /**
   * Replaces the whole ground with a generated world: a seed and parameters,
   * run in the core. Marks every node dirty. Returns how many nodes are land.
   */
  generateTerrain: (params: WorldGenParams) => number
  /**
   * Replaces the whole ground with these heights, one per node: a scenario's
   * own height field, or the editor putting its ground back. Marks every node
   * dirty.
   */
  setTerrainHeights: (heights: Float32Array) => void
  /**
   * The walkable node nearest a direction, or -1. What a placement snaps to:
   * every follower and tree stands on one.
   */
  nearestWalkableNode: (direction: Vec3) => number
  /**
   * Takes everything off the world but the ground and the clock: followers,
   * huts, trees, mana, casts, unlocks, wood and the AI. The editor rebuilds a
   * world on this.
   */
  clearWorld: () => void

  spawnFollower: (direction: Vec3, tribe: number) => number
  readonly followerCount: number
  readonly selectedFollowerCount: number
  setFollowerSelected: (id: number, selected: boolean) => void
  clearFollowerSelection: () => void
  /**
   * The tribe the commands that follow are given for, or -1 for none. While
   * one is set, selection is that tribe's alone: other tribes' followers
   * cannot be picked up, a clear clears only its own, and every order for
   * "the selected" moves only its own. Not a command: `applyCommand` sets it
   * round each command that carries a tribe and puts it back.
   */
  setCommandTribe: (tribe: number) => void
  /** Sends every selected follower to a terrain direction. Returns how many routed. */
  orderFollowerMove: (direction: Vec3) => number
  /**
   * The attack-move: the same walk, but warriors, preachers and firewarriors
   * take on an enemy that comes near on the way, then walk on.
   */
  orderFollowerAttack: (direction: Vec3) => number
  /** The enemy a follower has taken on, or -1. */
  followerTarget: (id: number) => number
  /** For tests and scenarios: moves a follower to another tribe. */
  convertFollower: (id: number, tribe: number) => boolean
  /** 0 brave, 1 warrior, 2 preacher, 3 firewarrior; -1 for a bad id. */
  followerRole: (id: number) => Role | -1
  /** For tests and scenarios: false for a bad id or the shaman. */
  setFollowerRole: (id: number, role: Role) => boolean
  followerHealth: (id: number) => number
  /** For tests and scenarios; a follower set to 0 is gone after the next step. */
  setFollowerHealth: (id: number, health: number) => void
  readonly followerMaxHealth: number
  /** The tree a follower is on its way to chop, or -1. */
  followerTree: (id: number) => number
  /**
   * Live view of the packed instance buffer — `followerInstanceFloats` floats
   * per follower, in id order. Re-read it every frame: the pointer moves as the
   * population grows and the view is invalidated when linear memory grows.
   */
  followerInstances: () => Float32Array
  readonly followerInstanceFloats: number

  /**
   * Whether `tribe` could build a hut of `kind` on the nav node nearest a
   * direction, and if not, why — with that node's direction, where the hut
   * would be centred, and the angle to the edge of the footprint it would
   * block. Null centre when there is no node. Without a tribe (or with a
   * negative one) only the ground is judged; the kind defaults to a dwelling.
   */
  hutSite: (direction: Vec3, kind?: HutKind, tribe?: number) => HutSiteReport
  /**
   * Builds a hut of `kind` (a dwelling by default) there, door along
   * `heading`, owned by `tribe` (negative: unclaimed, and free, until someone
   * goes in), and charges the tribe its wood. Blocks the footprint to walking.
   * Returns its id, or -1 if refused. Does not sculpt.
   */
  placeHut: (direction: Vec3, heading: Vec3, tribe: number, kind?: HutKind) => number
  /** Wood `tribe`'s next hut of `kind` costs: 0 for its first dwelling. */
  hutCost: (kind: HutKind, tribe: number) => number
  /** -1 while unclaimed, or for a bad id. */
  hutTribe: (id: number) => number
  /** -1 for a bad id. */
  hutKind: (id: number) => HutKind | -1
  readonly hutCount: number
  /** Followers inside every hut together. */
  readonly housedCount: number
  hutOccupants: (id: number) => number
  /** The role manning a guard tower, or -1 (empty, not a tower, bad id). */
  hutGarrison: (id: number) => Role | -1
  /** Sends selected braves into a hut (fighters into a tower), as many as fit. Returns how many went. */
  orderEnterHut: (id: number) => number
  /** Sends everyone inside a hut back out of the door as braves. Returns how many. */
  ejectHut: (id: number) => number
  /** Live view of the hut instance buffer, `hutInstanceFloats` per hut. Re-read per frame. */
  hutInstances: () => Float32Array
  readonly hutInstanceFloats: number
  /** Hut footprint radius in world units, as the core places them. */
  readonly hutRadius: number
  /** People per dwelling, and per training hut. */
  readonly hutCapacity: number
  readonly trainingCapacity: number
  /** Wood one warrior's training costs, and how long it takes. */
  readonly warriorCost: number
  readonly trainSeconds: number
  /** Per hut kind, in id order: how many it holds. */
  readonly hutCapacities: readonly number[]
  /** Per hut kind, in id order: wood a trainee's kit costs (0 for a kind that trains nobody). */
  readonly traineeCosts: readonly number[]
  /** How far a manned guard tower shoots, in world units. */
  readonly towerReach: number
  /** Seconds a preacher talks before someone changes tribe. */
  readonly convertSeconds: number

  /** Wood a tribe holds. */
  wood: (tribe: number) => number
  setWood: (tribe: number, wood: number) => void
  /**
   * Scatters up to `count` trees, replacing any, drawn from the match's
   * generator: seed the match first. Returns how many stand.
   */
  spawnTrees: (count: number) => number
  readonly treeCount: number
  /** Live view of the tree instance buffer, `treeInstanceFloats` per tree. Re-read per frame. */
  treeInstances: () => Float32Array
  readonly treeInstanceFloats: number
  /** Sends selected braves to chop a tree. Returns how many went. */
  orderChop: (id: number) => number
  /** 0..1 through chopping; -1 for a bad id. */
  treeProgress: (id: number) => number
  /**
   * Plants one tree on the walkable node nearest a direction: `size` a
   * multiple of the placeholder (default 1), `turn` its lean in radians round
   * the node (default 0). Its id, or -1. For tests, scenarios and the editor.
   */
  plantTree: (direction: Vec3, size?: number, turn?: number) => number
  /** A tree's size and lean, as `plantTree` takes them; 0 for a bad id. */
  treeSize: (id: number) => number
  treeTurn: (id: number) => number
  /** Wood a felled tree gives, and the brave-seconds it takes. */
  readonly woodPerTree: number
  readonly chopSeconds: number

  /**
   * Puts a boat of `tribe` on the sailable water nearest a direction. Its id,
   * or -1. For tests, scenarios and the editor; a boat yard is the way in play.
   */
  spawnBoat: (direction: Vec3, tribe: number) => number
  readonly boatCount: number
  /**
   * Live view of the boat instance buffer, `boatInstanceFloats` per boat (see
   * BOAT_INSTANCE in ./boat), drawn between two poses like followers.
   */
  boatInstances: () => Float32Array
  readonly boatInstanceFloats: number
  /** -1 for a bad id. */
  boatTribe: (id: number) => number
  boatState: (id: number) => BoatState | -1
  boatPassengers: (id: number) => number
  /** The dock node a boat lies alongside, or -1 when nobody can board it. */
  boatDock: (id: number) => number
  boatHealth: (id: number) => number
  /** For tests and scenarios; a boat set to 0 sinks with all hands next step. */
  setBoatHealth: (id: number, health: number) => void
  /** Sends the selected followers of a boat's tribe aboard it, as many as fit. Returns how many went. */
  orderBoardBoat: (id: number) => number
  /**
   * Sends a boat across the sea to a point, or, when the point is on land, to
   * the coast nearest it to put its passengers ashore. False if it cannot go.
   */
  orderSailBoat: (id: number, target: Vec3) => boolean
  /** The boat a follower is boarding or has just left, or -1; and which. */
  followerBoat: (id: number) => number
  followerPassage: (id: number) => Passage | -1
  /** People a boat carries, its health new, a yard's wood and seconds for one, its speed. */
  readonly boatCapacity: number
  readonly boatMaxHealth: number
  readonly boatCost: number
  readonly boatBuildSeconds: number
  readonly boatSpeed: number
  /** How close a dock must lie for boarding and landing, in world units. */
  readonly dockReach: number

  /** Spawns a tribe's shaman. Returns her follower id, or -1 if refused. */
  spawnShaman: (direction: Vec3, tribe: number) => number
  /** A tribe's shaman's follower id, or -1. Ids shift; look it up each time. */
  shamanId: (tribe: number) => number
  mana: (tribe: number) => number
  /** Mana a tribe is gaining per second right now. */
  manaIncome: (tribe: number) => number
  /** Everyone of a tribe, walking or inside a hut, as of the last step. */
  population: (tribe: number) => number
  setMana: (tribe: number, mana: number) => void
  readonly manaMax: number
  /** Each spell's rules, indexed by `Spell`. */
  readonly spellRules: readonly SpellRules[]
  /** Angular radius in radians of the disc a spell writes; for a bridge, of each stamp. */
  spellRadius: (spell: Spell) => number
  /**
   * Whether a tribe's shaman could cast `spell` at `target`, and if not, why.
   * `origin` is a Land Bridge's near end; omit it for wherever she stands.
   * Changes nothing.
   */
  checkSpell: (spell: Spell, tribe: number, target: Vec3, origin?: Vec3 | null) => SpellResult
  /**
   * The same check; on `ok` she stops and starts casting. Nothing is spent
   * until it lands, a cast time later — see `spellCasting` and `lastSpellEnd`.
   */
  castSpell: (spell: Spell, tribe: number, target: Vec3, origin?: Vec3 | null) => SpellResult
  /** Ends a tribe's cast in progress, with nothing spent. */
  cancelSpell: (tribe: number) => void
  /** The cast a tribe has under way, or null. */
  spellCasting: (tribe: number) => SpellCast | null
  /** Seconds before a tribe may cast `spell` again; 0 when it may. */
  spellCooldown: (tribe: number, spell: Spell) => number
  lastSpellEnd: (tribe: number) => SpellEnd
  /** The stamps of the last Land Bridge to land, or null if none has. */
  landBridgePlan: () => LandBridgePlan | null
  /**
   * Holds a spell back from a tribe: `at` 0 unlocks it now, SPELL_NEVER (-1)
   * locks it for the match, a positive number locks it until the tribe's
   * population first reaches that. A locked spell is refused as
   * `SpellResult.locked`, for the AI as for the player.
   */
  setSpellUnlock: (tribe: number, spell: Spell, at: number) => void
  /** 0 unlocked, SPELL_NEVER, or the population still to reach. */
  spellUnlockAt: (tribe: number, spell: Spell) => number

  /** True while the tribe's shaman is down: its people take no orders. */
  shamanFallen: (tribe: number) => boolean
  /** Set the reincarnation delay in fixed steps; 0 disables reincarnation. */
  setReincarnationSteps: (steps: number) => void
  /** Steps until return, or -1 if this tribe has no pending return. */
  shamanReturnSteps: (tribe: number) => number
  /** True when all started shamans are down and none has a pending return. */
  readonly matchOver: boolean
  /** The core reports no winner (-1); scenario victory is decided separately. */
  readonly matchWinner: number

  /**
   * Hands a tribe to the core's AI, which thinks every `aiThinkSeconds` and
   * gives the same orders and casts the player's clicks do. False for a tribe
   * with neither a hut nor a shaman.
   */
  enableAi: (tribe: number) => boolean
  disableAi: (tribe: number) => void
  aiEnabled: (tribe: number) => boolean
  /** What the tribe's last think did. */
  aiLastAction: (tribe: number) => AiAction
  /** Thinks that did something, and thinks in all. */
  aiActions: (tribe: number) => number
  aiThinks: (tribe: number) => number
  readonly aiThinkSeconds: number
  /**
   * The weights a tribe's AI plays by (see src/world/personalities.ts). Kept
   * across enableAi; clearWorld puts the defaults back. False for a bad tribe.
   */
  configureAi: (tribe: number, weights: AiWeights) => boolean
  /** The weights as the core holds them, clamped. */
  aiWeights: (tribe: number) => AiWeights

  /** Escape hatch for future bulk reads straight out of linear memory. */
  readonly module: CoreModule
}

export type SimulationOptions = {
  /** Fixed step length in ms. Omit for the core's default (50ms = 20Hz). */
  stepMs?: number
}
