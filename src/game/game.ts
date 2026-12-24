import type { InputSnapshot, PointerClick } from '../input/input'
import type { SimEvent, Simulation } from '../sim/simulation'
import { createBoats, type Boats } from './boats'
import { createCamera, type Camera } from './camera'
import { createFog, witnesses, witnessesLanding, type Fog } from './fog'
import { createFollowers, type Followers } from './followers'
import { createGameEvents, type GameEvent } from './gameEvents'
import { createHuts, type Huts } from './huts'
import type { Planet } from './planet'
import { buildWorld, rebuildWorld, type BuildMode, type World } from '../world/build'
import { createMatch, type Match } from '../world/match'
import type { Scenario } from '../world/schema'
import { createSculptor, isSculptModifierHeld, type Sculptor } from './sculpt'
import { createShaman, type Shaman } from './shaman'
import { createSpellEvents, type SpellLanding } from './spellEffects'
import { createSun, type Sun } from './sun'
import type { Terrain } from './terrain'
import { createTrees, type Trees } from './trees'

export type Game = {
  clearColor: [number, number, number]
  planet: Planet
  /** The ground, owned by the core; the planet mesh is redrawn from it. */
  terrain: Terrain
  camera: Camera
  sculptor: Sculptor
  followers: Followers
  huts: Huts
  shaman: Shaman
  trees: Trees
  boats: Boats
  /** What the player's tribe can see: nothing is hidden in the editor or a match the core plays alone. */
  fog: Fog
  /** Who is playing whom, and how it is going. */
  readonly match: Match
  /** The world as built: its scenario, every tribe's home, and the explicit copy the editor works on. */
  readonly world: World
  /** Events from the latest completed simulation step (not a backlog). */
  readonly stepEvents: SimEvent[]
  /**
   * Builds `scenario` again on the same planet, everything but the ground
   * cleared and laid out afresh: the editor, after every change. The match
   * and the world above follow it. Throws for a planet of another size.
   */
  rebuild: (scenario: Scenario) => void
  /**
   * The core has moved on from the world built here in one jump (a match
   * rejoined): what it was before is forgotten, so none of it reads as news.
   */
  resync: () => void
  /** Where the light comes from: riding with the camera, or a turning day. */
  sun: Sun
  /**
   * Spells that landed (either tribe's) since the last call, for the renderer
   * to turn into effects. Each is handed out once.
   */
  takeSpellLandings: () => SpellLanding[]
  /**
   * Everything that happened in the world since the last call — a chop, a hut
   * going up, a spell cast or landing, a death — for the speakers. Each is
   * handed out once, and by a drain of its own, so it does not compete with
   * `takeSpellLandings` for the same landings.
   */
  takeEvents: () => GameEvent[]
  /**
   * Bolts fired, followers converted, boats launched, landing or sinking, and
   * deaths since the last call, for the renderer to draw: on the particle
   * system, and as the ghost of someone falling over. A drain of its own, as
   * above.
   * What the renderer draws on the particle system — bolts fired, followers
   * converted, boats launched, landing or sinking, trees felled, huts raised,
   * births, deaths and warriors trained (`EFFECT_EVENTS`) — since the last
   * call. A drain of its own, as above.
   */
  takeEffects: () => GameEvent[]
  /**
   * `aspect` is the viewport's width / height, needed to turn the cursor into a
   * world-space ray for terrain picking.
   */
  update: (deltaMs: number, input: InputSnapshot, aspect: number) => void
}

export type GameOptions = {
  /** The world to play: see src/world/schema.ts. */
  scenario: Scenario
  /**
   * Overrides the scenario's match seed: the scattered forest and every
   * random choice the core makes. The same seed and the same commands give
   * the same match, so this, with the command log, is all a bug report or a
   * replay needs.
   */
  seed?: number
  /** 'play' (default) or 'edit': the editor's world has no AI running. */
  mode?: BuildMode
  /** Every tribe on the AI, the player's too: for tests and demos. */
  allAi?: boolean
  /**
   * A match between people (src/net/lobby.ts): the tribe this page plays,
   * and every tribe someone plays. Those are nobody's AI; the rest are the
   * AI's. The brush stays down — sculpting is single player's — and a decided
   * match leaves the AI as it is, since another page may still be playing.
   */
  players?: { readonly local: number; readonly humans: readonly number[] }
  /**
   * Called once the world is built, before anything here looks at it: where a
   * saved match is put back on the core (`SimulationHandle.begin`).
   */
  built?: () => void
}

/**
 * `simulation` is the C++ core, taken at construction rather than reached for
 * later: the world it owns — the terrain, the navigation graph over it and
 * every follower standing on it — has to exist before the first frame.
 */
export function createGame(simulation: Simulation, options: GameOptions): Game {
  const scenario =
    options.seed === undefined ? options.scenario : { ...options.scenario, seed: options.seed >>> 0 }
  const players = options.players ?? null
  const buildOptions = {
    mode: options.mode ?? 'play',
    allAi: options.allAi ?? false,
    ...(players ? { humans: players.humans } : {}),
  } as const
  // The planet, the ground the core now owns, every tribe and the forest.
  // Its first command seeds the match, so it is the first thing a replay does.
  let world = buildWorld(simulation, scenario, buildOptions)
  const { planet, terrain } = world
  options.built?.()

  const camera = createCamera({
    planetRadius: planet.radius,
    maxTerrainHeight: planet.maxHeight,
  })

  const sculptor = createSculptor(terrain)
  let match = createMatch(world, simulation, players?.local)
  const fog = createFog(planet.mesh, simulation, () => (buildOptions.mode === 'edit' ? -1 : match.playerTribe))
  // The world planted its own forest; this module is the glue for chop orders.
  const trees = createTrees(planet, simulation, { count: 0, fog })
  // The world spawned every tribe. The follower module is only the glue for
  // clicks: it spawns nobody of its own.
  const followers = createFollowers(terrain, simulation, {
    spawnCount: 0,
    shamanTribe: null,
    selectTribe: match.playerTribe,
    ownSelectionOnly: players !== null,
    fog,
  })
  const huts = createHuts(planet, simulation, players?.local, fog)
  const boats = createBoats(planet, simulation, { playerTribe: () => match.playerTribe, fog })
  const shaman = createShaman(planet, simulation, players?.local)

  const sun = createSun()
  const tribes = world.tribes.map((tribe) => tribe.tribe)
  const spellEvents = createSpellEvents(simulation, tribes)
  let landings: SpellLanding[] = []
  const gameEvents = createGameEvents(simulation, { tribes, planetRadius: planet.radius })
  let events: GameEvent[] = []
  let effects: GameEvent[] = []

  // Open on the player's tribe, or the first village there is. A home is
  // wherever the scenario or the flattest land put it, as likely behind the
  // planet as in front.
  const opening = match.playerHome ?? world.tribes.find((tribe) => tribe.home)?.home ?? null
  if (opening) {
    camera.focusOn(opening, true)
  }
  // An outcome decided by the clock or a headcount rather than a fallen
  // shaman: the world stops playing at the moment it was won.
  let decided = false

  /** Whatever the old world landed or said is not this one's. */
  const forget = () => {
    spellEvents.poll()
    gameEvents.reset()
    landings = []
    events = []
    effects = []
  }

  const state = {
    clearColor: [0.04, 0.05, 0.09] as [number, number, number],
  }

  return {
    planet,
    terrain,
    camera,
    sculptor,
    followers,
    huts,
    shaman,
    trees,
    boats,
    fog,
    get match() {
      return match
    },
    get world() {
      return world
    },
    get stepEvents() {
      return simulation.stepEvents
    },
    rebuild(next: Scenario) {
      const populated = rebuildWorld(simulation, terrain, next, buildOptions)
      world = { ...world, ...populated, scenario: next }
      match = createMatch(world, simulation, players?.local)
      decided = false
      forget()
    },
    resync: forget,
    sun,
    takeSpellLandings() {
      const taken = landings
      landings = []
      return taken
    },
    takeEvents() {
      const taken = events
      events = []
      return taken
    },
    takeEffects() {
      const taken = effects
      effects = []
      return taken
    },
    get clearColor() {
      return state.clearColor
    },
    update(deltaMs: number, input: InputSnapshot, aspect: number) {
      // While the brush is armed it owns drag and the wheel, so an edit never
      // swings the camera at the same time.
      const sculpting = !players && isSculptModifierHeld(input)
      camera.update(deltaMs, input, {
        allowPointerOrbit: !sculpting,
        allowPointerZoom: !sculpting,
      })

      // After the camera, so picking uses the view that is about to be drawn.
      // The stroke edits the core directly, so a hut site judged or a path
      // searched later this frame already sees it.
      if (!players) {
        sculptor.update(deltaMs, input, { camera, aspect })
      }

      // A spell being aimed sees the clicks first: a cast is not
      // also a hut, a selection or a move order. Then huts, which own the left
      // button in build mode so no selection box starts while placing, and a
      // right-click on a hut as an enter or eject order. Then boats: a pick,
      // a boarding, or a sailing order. Then trees, which take a right-click
      // on one as a chop order.
      const pointer = input.pointer
      const without = (taken: ReadonlySet<PointerClick>): InputSnapshot =>
        taken.size === 0
          ? input
          : {
              ...input,
              pointer: {
                ...pointer,
                clicks: pointer.clicks.filter((click) => !taken.has(click)),
              },
            }
      const aimed = shaman.update(deltaMs, input, { camera, aspect })
      const housed = huts.update(deltaMs, without(aimed.consumed), { camera, aspect })
      const placing = aimed.targeting || housed.building
      const sailed = placing
        ? { consumed: new Set<PointerClick>() }
        : boats.update(deltaMs, without(new Set([...aimed.consumed, ...housed.consumed])), { camera, aspect })
      const chopped = trees.update(
        deltaMs,
        without(new Set([...aimed.consumed, ...housed.consumed, ...sailed.consumed])),
        { camera, aspect },
      )
      const claimed = new Set<PointerClick>([
        ...aimed.consumed,
        ...housed.consumed,
        ...sailed.consumed,
        ...chopped.consumed,
      ])
      const forFollowers: InputSnapshot =
        claimed.size === 0 && !placing
          ? input
          : {
              ...input,
              pointer: {
                ...pointer,
                clicks: pointer.clicks.filter((click) => !claimed.has(click)),
                drags: placing ? [] : pointer.drags,
                dragRect: placing ? null : pointer.dragRect,
              },
            }

      // Followers ignore clicks and selection drags that overlapped C, so a
      // sculpt stroke is filtered out on the gesture itself, not only by the
      // `sculpting` flag above.
      followers.update(deltaMs, forFollowers, { camera, aspect })

      sun.update(deltaMs, input, camera.eye)
      // Capped, so a backgrounded tab that comes back to a dozen landings
      // does not keep them all; the renderer drains this every frame.
      // What happens in the fog of war is neither drawn nor heard.
      landings = [...landings, ...spellEvents.poll().filter((landing) => witnessesLanding(fog, landing))].slice(-16)
      // The same, for sound: capped so a long-backgrounded tab does not replay
      // a crowd's worth of chopping when it returns.
      const happened = gameEvents.poll().filter((event) => witnesses(fog, event))
      events = [...events, ...happened].slice(-64)
      // Capped the same way: a burst per bolt is cheap, a backlog is not.
      effects = [
        ...effects,
        ...happened.filter(
          (event) =>
            event.type === 'bolt' || event.type === 'converted' || event.type === 'boat' || event.type === 'death',
        ),
      ].slice(-48)

      if (!decided && !players && match.outcome !== 'playing') {
        decided = true
        for (const tribe of world.tribes) {
          if (simulation.aiEnabled(tribe.tribe)) {
            simulation.disableAi(tribe.tribe)
          }
        }
      }

      // Last: whatever moved the ground this frame — the brush, a spell, the
      // core's own steps before this update — reaches the mesh before drawing.
      terrain.syncMesh()
    },
  }
}
