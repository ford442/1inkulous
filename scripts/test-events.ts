/**
 * What the world does, as the speakers hear it — against the real core.
 *
 * `test:audio` checks the event derivation against scripted state; this checks
 * it against the game: a follower is killed, a tree planted and chopped down, a
 * hut raised, a spell cast, and `game.takeEvents()` must say each so, where it
 * happened, once — with the core in-process and with it behind a worker, where
 * every read comes from a published snapshot and the simulation the game holds
 * is a proxy that forwards to it (src/sim/handle.ts).
 *
 * The worker run is the one that earns its keep: the events are gated on the
 * step count, which on a worker is a header in the snapshot, not a field of the
 * core. If that read ever went stale, every event would silently stop.
 *
 * Run: npm run test:events   (after npm run build:wasm)
 */
import type { Game } from '../src/game/game.ts'
import { openingWorld } from './worlds.ts'
import { soundForEvent } from '../src/audio/events.ts'
import { createGameEvents, EFFECT_EVENTS, type GameEvent, type GameEventSource } from '../src/game/gameEvents.ts'
import { createSpellEvents } from '../src/game/spellEffects.ts'
import type { InputSnapshot } from '../src/input/input.ts'
import { HutKind, HutSite } from '../src/sim/hutSite.ts'
import { Spell, SpellResult } from '../src/sim/spell.ts'
import { Role } from '../src/sim/role.ts'
import { createTripleBuffer, decodeStepEvents, encodeStepEvents, EVENT_FLOATS, EVENT_TYPES, H, snapshotLayout, tripleBufferReader, tripleBufferWriter, viewSnapshot } from '../src/sim/protocol.ts'
import type { SimEvent } from '../src/sim/simulation.ts'
import type { ClientPort, WorkerSimulation } from '../src/sim/workerClient.ts'
import type { HostPort } from '../src/sim/host.ts'
import { CANVAS_ASPECT } from '../src/viewport.ts'
import { check, finish } from './lib/check.ts'

const idle: InputSnapshot = {
  keys: new Set(),
  pressed: new Set(),
  pointer: {
    position: null,
    ndc: null,
    delta: { x: 0, y: 0 },
    buttons: { left: false, middle: false, right: false },
    wheel: 0,
    dragging: false,
    dragRect: null,
    drags: [],
    clicks: [],
  },
}

type Vec = [number, number, number]
const STEP = 50
const FLAG_SHAMAN = 4
// DamageKind in cpp/include/1inkulous/followers.hpp.
const DAMAGE_MELEE = 0
const DAMAGE_SPELL = 1
const DAMAGE_RANGED = 3
const dist = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!)
const unit = (v: Vec): Vec => {
  const l = Math.hypot(...v)
  return [v[0] / l, v[1] / l, v[2] / l]
}

async function scenarios(transport: 'core' | 'shared' | 'transfer') {
  const { createGame } = await import('../src/game/game.ts')
  const { createSimulationHandle } = await import('../src/sim/handle.ts')
  const { serveCore } = await import('../src/sim/host.ts')
  const { createSimulation } = await import('../src/sim/simulation.ts')
  const onWorker = transport !== 'core'
  const label = transport
  console.log(`\n--- the core ${onWorker ? 'behind a worker' : 'in-process'}`)

  const core = await createSimulation()
  const handle = createSimulationHandle(core)
  const game: Game = createGame(handle.simulation, { scenario: openingWorld(), seed: 1 })
  const channel = new MessageChannel()
  let worker: WorkerSimulation | null = null
  if (onWorker) {
    serveCore(channel.port2 as unknown as HostPort)
    worker = await handle.moveToWorker(channel.port1 as unknown as ClientPort, { clock: 'manual', shared: transport === 'shared' })
  }
  const sim = handle.current
  const tribe = game.match.playerTribe

  const seen: GameEvent[] = []
  const effects: GameEvent[] = []
  const seenStepEvents: { event: SimEvent; snapshotStep: number }[] = []
  /** Runs `ms` of game time a step at a time, as frames would, collecting what the game reports. */
  const pump = async (ms: number) => {
    for (let t = 0; t < ms; t += STEP) {
      if (worker) {
        worker.advance(STEP)
        await worker.flush()
        worker.tick(STEP)
      } else {
        sim.tick(STEP)
      }
      seenStepEvents.push(...sim.stepEvents.map((event) => ({ event, snapshotStep: sim.stepCount })))
      game.update(16, idle, CANVAS_ASPECT)
      seen.push(...game.takeEvents())
      effects.push(...game.takeEffects())
    }
  }
  const since = (from: number, type: GameEvent['type']) => seen.slice(from).filter((e) => e.type === type)

  const braves = () => {
    const data = sim.followerInstances()
    const stride = sim.followerInstanceFloats
    const out: { id: number; at: Vec }[] = []
    for (let id = 0; id * stride < data.length; id += 1) {
      const b = id * stride
      if (Math.round(data[b + 6]!) === tribe && (Math.round(data[b + 7]!) & FLAG_SHAMAN) === 0) {
        out.push({ id, at: [data[b]!, data[b + 1]!, data[b + 2]!] })
      }
    }
    return out
  }

  // --- nothing at the start is news ------------------------------------------------
  await pump(2000)
  const quiet = seen.filter((e) => e.type === 'death' || e.type === 'spellLanded' || e.type === 'hutBuilt')
  check(`${label}: the opening seconds report no death, landing or new hut`, quiet.length === 0, JSON.stringify(quiet))
  check(`${label}: and the game is stepping (so a quiet world is not a stalled one)`, sim.stepCount >= 40, `step ${sim.stepCount}`)

  // --- a death ---------------------------------------------------------------------------
  {
    const victim = braves()[3]!
    const before = seen.length
    const population = sim.population(tribe)
    await sim.setFollowerHealth(victim.id, 0)
    await pump(300)
    const deaths = since(before, 'death') as Extract<GameEvent, { type: 'death' }>[]
    check(`${label}: a follower killed is one death event, of its tribe`, deaths.length === 1 && deaths[0]!.tribe === tribe &&
      sim.population(tribe) === population - 1, `${deaths.length} deaths, population ${population} -> ${sim.population(tribe)}`)
    check(`${label}: placed where it stood`, deaths[0]?.position != null && dist(deaths[0].position, victim.at) < 0.06,
      deaths[0]?.position ? `${dist(deaths[0].position, victim.at).toExponential(1)} away` : 'no position')
    const again = seen.length
    await pump(500)
    check(`${label}: and it is not reported again`, since(again, 'death').length === 0)
  }

  // --- a tree planted, chopped, felled ------------------------------------------------------
  {
    const chopper = braves()[0]!
    const spot = unit([chopper.at[0] + 0.03, chopper.at[1] - 0.02, chopper.at[2]])
    const before = seen.length
    const trees = sim.treeCount
    await sim.plantTree(spot)
    await pump(100)
    check(`${label}: planting a tree is not a chop`, sim.treeCount === trees + 1 && since(before, 'chop').length === 0)

    // The tree nearest the spot: the one just planted.
    const data = sim.treeInstances()
    const stride = sim.treeInstanceFloats
    let tree = 0
    let best = Infinity
    for (let id = 0; id * stride < data.length; id += 1) {
      const d = dist(unit([data[id * stride]!, data[id * stride + 1]!, data[id * stride + 2]!]), spot)
      if (d < best) {
        best = d
        tree = id
      }
    }
    const treeAt: Vec = [data[tree * stride]!, data[tree * stride + 1]!, data[tree * stride + 2]!]
    const wood = sim.wood(tribe)
    sim.clearFollowerSelection()
    sim.setFollowerSelected(chopper.id, true)
    check(`${label}: a brave is sent to chop it`, (await sim.orderChop(tree)) === 1)
    await pump(14000)

    // The whole planet's chopping is reported — the enemy is felling its own
    // forest meanwhile — so look at the events at this tree.
    const atTree = (e: { position: readonly number[] }) => dist(e.position, treeAt) < 0.03
    const elsewhere = since(before, 'chop').filter((e) => !atTree(e as Extract<GameEvent, { type: 'chop' }>)).length
    const blows = (since(before, 'chop') as Extract<GameEvent, { type: 'chop' }>[]).filter(atTree)
    const felled = (since(before, 'treeFelled') as Extract<GameEvent, { type: 'treeFelled' }>[]).filter(atTree)
    check(`${label}: the chopping is blows, at the tree`, blows.length >= 4 && blows.length <= 6, `${blows.length} blows here, ${elsewhere} elsewhere`)
    check(`${label}: and the felling is one event, at the tree, after its blows`, felled.length === 1 &&
      seen.indexOf(felled[0]!) > seen.indexOf(blows[blows.length - 1]!), `${felled.length} felled here`)
    check(`${label}: the wood arrived (so it really was chopped down)`, sim.wood(tribe) === wood + sim.woodPerTree, `${wood} -> ${sim.wood(tribe)}`)
  }

  // --- a hut ------------------------------------------------------------------------------------------
  {
    // A dry, level pad near home. The in-process core still judges sites by the
    // world as it was built, which is the same ground.
    const home = game.match.playerHome!
    let site: Vec | null = null
    for (let ring = 1; ring <= 14 && !site; ring += 1) {
      for (let a = 0; a < 16 && !site; a += 1) {
        const angle = (a / 16) * Math.PI * 2
        const candidate = unit([
          home[0] + Math.cos(angle) * ring * 0.03,
          home[1] + Math.sin(angle) * ring * 0.03,
          home[2] + 0.0,
        ])
        if (core.hutSite(candidate, HutKind.dwelling, tribe).site === HutSite.ok) site = candidate
      }
    }
    check(`${label}: a place to build was found`, site !== null)
    if (site) {
      const before = seen.length
      await sim.setWood(tribe, 100)
      const id = await sim.placeHut(site, [0, 1, 0], tribe, HutKind.dwelling)
      check(`${label}: the hut was placed`, id >= 0, `id ${id}`)
      await pump(200)
      const built = since(before, 'hutBuilt') as Extract<GameEvent, { type: 'hutBuilt' }>[]
      check(`${label}: it is one hutBuilt event, of its tribe and kind, at the pad`, built.length === 1 && built[0]!.tribe === tribe &&
        built[0]!.kind === HutKind.dwelling && Math.hypot(...unit(built[0]!.position)) > 0 && dist(unit(built[0]!.position), site) < 0.08,
        built[0] ? `${dist(unit(built[0].position), site).toExponential(1)} from the site` : 'none')
    }
  }

  // --- a spell ------------------------------------------------------------------------------------------
  {
    await sim.setMana(tribe, sim.manaMax)
    // The opening world holds Blast back until the tribe has grown; this is
    // about how a cast sounds, not when it may be cast.
    await sim.setSpellUnlock(tribe, Spell.blast, 0)
    const shamanId = sim.shamanId(tribe)
    const data = sim.followerInstances()
    const b = shamanId * sim.followerInstanceFloats
    const target = unit([data[b]! + 0.01, data[b + 1]!, data[b + 2]!])
    const before = seen.length
    const result = await sim.castSpell(Spell.blast, tribe, target)
    check(`${label}: a Blast was begun`, result === SpellResult.ok, `result ${result}`)
    await pump(sim.spellRules[Spell.blast]!.castSeconds * 1000 + 1500)
    const cast = since(before, 'spellCast') as Extract<GameEvent, { type: 'spellCast' }>[]
    const landed = since(before, 'spellLanded') as Extract<GameEvent, { type: 'spellLanded' }>[]
    check(`${label}: a cast is heard once, at its target, as it begins`, cast.length === 1 && cast[0]!.tribe === tribe && cast[0]!.spell === Spell.blast &&
      dist(unit(cast[0]!.position), target) < 1e-4, `${cast.length}`)
    check(`${label}: and the landing once, later, there`, landed.length === 1 && dist(unit(landed[0]!.position), target) < 1e-4 &&
      seen.indexOf(landed[0]!) > seen.indexOf(cast[0]!), `${landed.length}`)
  }

  // --- lightning damage and death travel through the ordinary event path -----
  {
    const shamanId = sim.shamanId(tribe)
    const data = sim.followerInstances()
    const base = shamanId * sim.followerInstanceFloats
    const home = unit([data[base]!, data[base + 1]!, data[base + 2]!])
    const victim = braves().find((one) => dist(unit(one.at), home) < 0.25)!
    const target = unit(victim.at)
    await sim.setMana(tribe, sim.manaMax)
    await sim.setSpellUnlock(tribe, Spell.lightning, -1)
    await pump(100)
    check(`${label}: lightning lock reaches the snapshot`, sim.spellUnlockAt(tribe, Spell.lightning) === -1)
    await sim.setSpellUnlock(tribe, Spell.lightning, 0)
    await sim.setFollowerHealth(victim.id, 20)
    await pump(100)
    const before = seen.length
    const beforeStep = seenStepEvents.length
    const result = await sim.castSpell(Spell.lightning, tribe, target)
    check(`${label}: lightning begins`, result === SpellResult.ok, `result ${result}`)
    await pump(sim.spellRules[Spell.lightning]!.castSeconds * 1000 + 500)
    const landed = since(before, 'spellLanded') as Extract<GameEvent, { type: 'spellLanded' }>[]
    const deaths = since(before, 'death') as Extract<GameEvent, { type: 'death' }>[]
    check(`${label}: lightning lands once`, landed.length === 1 && landed[0]!.spell === Spell.lightning)
    check(`${label}: lightning produces one ordinary death event`, deaths.length === 1 && deaths[0]!.tribe === tribe &&
      deaths[0]!.position !== null && dist(deaths[0]!.position, victim.at) < 0.06)
    const lightningDeaths = seenStepEvents.slice(beforeStep).filter(({ event }) => event.type === 'death' && event.tribe === tribe)
    check(`${label}: lightning death carries spell damage source and step`, lightningDeaths.length === 1 &&
      lightningDeaths[0]!.event.kind === DAMAGE_SPELL && lightningDeaths[0]!.event.sourceTribe === tribe &&
      lightningDeaths[0]!.event.sourceId === shamanId && lightningDeaths[0]!.event.role === Role.brave &&
      lightningDeaths[0]!.event.step === lightningDeaths[0]!.snapshotStep, JSON.stringify(lightningDeaths))
    check(`${label}: lightning cooldown reaches the snapshot`, sim.spellCooldown(tribe, Spell.lightning) > 0)
  }

  // --- a conversion and a bolt: new step events, through to the game and the speakers --
  {
    const enemy = openingWorld().tribes.map((one) => one.tribe).find((one) => one !== tribe)!
    // Left to itself the rival would send its new brave off to chop.
    await sim.disableAi(enemy)
    const [preacher, shooter] = braves().slice(0, 2)
    await sim.setFollowerRole(preacher!.id, Role.preacher)
    const near = (from: Vec, by: number): Vec => unit([from[0] + by, from[1], from[2] + by * 0.5])
    const listener = near(unit(preacher!.at), 0.025)
    const before = seen.length
    const beforeStep = seenStepEvents.length
    const convertee = await sim.spawnFollower(listener, enemy)
    check(`${label}: an enemy brave is set down beside the preacher`, convertee >= 0, `id ${convertee}`)
    await pump(sim.convertSeconds * 1000 + 1500)
    const converted = since(before, 'converted') as Extract<GameEvent, { type: 'converted' }>[]
    check(`${label}: the preacher talks it over: one converted event, from the rival to us`,
      converted.length === 1 && converted[0]!.tribe === tribe && converted[0]!.from === enemy, JSON.stringify(converted))
    check(`${label}: placed on the one converted, the preacher as its origin`, converted[0] !== undefined &&
      dist(unit(converted[0].position), listener) < 0.06 && dist(unit(converted[0].preacher), unit(preacher!.at)) < 0.08)
    const raw = seenStepEvents.slice(beforeStep).filter(({ event }) => event.type === 'converted')
    check(`${label}: the step event names the tribe left, the preacher's tribe, and the convert's role`, raw.length === 1 &&
      raw[0]!.event.tribe === enemy && raw[0]!.event.sourceTribe === tribe && raw[0]!.event.role === Role.brave &&
      raw[0]!.event.sourceId === preacher!.id &&
      raw[0]!.event.step === raw[0]!.snapshotStep, JSON.stringify(raw))

    // A firewarrior shoots an enemy inside its reach: a bolt from it to them.
    const shooterAt = unit(braves().find((one) => one.id === shooter!.id)?.at ?? shooter!.at)
    await sim.setFollowerRole(shooter!.id, Role.firewarrior)
    const target = near(shooterAt, -0.04)
    const beforeBolt = seen.length
    const beforeBoltStep = seenStepEvents.length
    await sim.spawnFollower(target, enemy)
    await pump(1500)
    const bolts = (since(beforeBolt, 'bolt') as Extract<GameEvent, { type: 'bolt' }>[]).filter((one) => one.tribe === tribe)
    check(`${label}: a firewarrior's shot is a bolt event, from it, at the enemy`, bolts.length >= 1 && !bolts[0]!.tower &&
      dist(unit(bolts[0]!.origin), shooterAt) < 0.06 && dist(unit(bolts[0]!.position), target) < 0.08,
      bolts[0] ? `${dist(unit(bolts[0].origin), shooterAt).toFixed(3)} from the shooter, ${dist(unit(bolts[0].position), target).toFixed(3)} from the target` : 'no bolt')
    const rawBolts = seenStepEvents.slice(beforeBoltStep).filter(({ event }) => event.type === 'bolt' && event.sourceTribe === tribe)
    check(`${label}: its step event carries the shooter as source, ranged damage and the shot's size`, rawBolts.length >= 1 &&
      rawBolts[0]!.event.sourceId >= 0 && rawBolts[0]!.event.role === Role.firewarrior && rawBolts[0]!.event.kind === DAMAGE_RANGED &&
      rawBolts[0]!.event.amount > 0 && Math.hypot(...rawBolts[0]!.event.origin) > 0.99, JSON.stringify(rawBolts[0]))
    check(`${label}: and the renderer is handed both, for particles`,
      effects.some((one) => one.type === 'bolt') && effects.some((one) => one.type === 'converted'))
  }

  worker?.dispose()
  channel.port1.close()
  channel.port2.close()
}

async function compareSnapshots(shared: boolean) {
  const { createGame } = await import('../src/game/game.ts')
  const { createSimulationHandle } = await import('../src/sim/handle.ts')
  const { serveCore } = await import('../src/sim/host.ts')
  const { createSimulation } = await import('../src/sim/simulation.ts')
  const { playCommands } = await import('../src/sim/replay.ts')
  const label = shared ? 'shared' : 'transfer'
  const shadow = await createSimulation()
  const handle = createSimulationHandle(shadow)
  const game = createGame(handle.simulation, { scenario: openingWorld(), seed: 1 })
  const reference = await createSimulation()
  playCommands(reference, handle.log)
  const channel = new MessageChannel()
  serveCore(channel.port2 as unknown as HostPort)
  const worker = await handle.moveToWorker(channel.port1 as unknown as ClientPort, { clock: 'manual', shared })
  check(`${label}: requested snapshot transport`, worker.transport === label)
  const data = reference.followerInstances()
  const stride = reference.followerInstanceFloats
  let victim = -1
  for (let id = 0; id * stride < data.length; id += 1) {
    if (Math.round(data[id * stride + 6]!) === game.match.playerTribe &&
        (Math.round(data[id * stride + 7]!) & FLAG_SHAMAN) === 0) {
      victim = id
      break
    }
  }
  check(`${label}: reference has a victim`, victim >= 0)
  if (victim >= 0) {
    reference.setFollowerHealth(victim, 0)
    worker.setFollowerHealth(victim, 0)
    await worker.flush()
    reference.tick(STEP)
    worker.advance(STEP)
    await worker.flush()
    worker.tick(0)
    const expected = reference.stepEvents
    const actual = worker.stepEvents
    check(`${label}: death metadata matches core`, expected.some((event) => event.type === 'death') &&
      JSON.stringify(actual) === JSON.stringify(expected), JSON.stringify(actual))
    check(`${label}: game exposes the same latest events`, JSON.stringify(game.stepEvents) === JSON.stringify(actual))
    worker.clearFollowerSelection()
    await worker.flush()
    worker.tick(0)
    check(`${label}: same-step command publication retains events`, JSON.stringify(worker.stepEvents) === JSON.stringify(expected))
    reference.tick(STEP)
    worker.advance(STEP)
    await worker.flush()
    worker.tick(0)
    check(`${label}: next step replaces the events`, JSON.stringify(worker.stepEvents) === JSON.stringify(reference.stepEvents) &&
      !worker.stepEvents.some((event) => event.type === 'death'))
  }
  // Isolate a real melee kill from the opening world's AI and other followers.
  reference.clearWorld()
  worker.clearWorld()
  await worker.flush()
  const spot = game.match.playerHome!
  const attacker = reference.spawnFollower(spot, 1)
  const target = reference.spawnFollower(spot, 0)
  const workerAttacker = await worker.spawnFollower(spot, 1)
  const workerTarget = await worker.spawnFollower(spot, 0)
  check(`${label}: both cores spawn the same combatants`, attacker >= 0 && target >= 0 &&
    attacker === workerAttacker && target === workerTarget)
  if (attacker >= 0 && target >= 0 && attacker === workerAttacker && target === workerTarget) {
    reference.setFollowerRole(attacker, Role.warrior)
    await worker.setFollowerRole(attacker, Role.warrior)
    reference.setFollowerHealth(target, 1)
    worker.setFollowerHealth(target, 1)
    await worker.flush()
    let found: SimEvent | undefined
    let equal = true
    let eventStep = -1
    for (let i = 0; i < 40 && !found; i += 1) {
      reference.tick(STEP)
      worker.advance(STEP)
      await worker.flush()
      worker.tick(0)
      equal &&= JSON.stringify(worker.stepEvents) === JSON.stringify(reference.stepEvents)
      found = worker.stepEvents.find((event) => event.type === 'death')
      eventStep = worker.stepCount
    }
    check(`${label}: warrior kill matches core with source and victim metadata`, equal && found !== undefined &&
      found.tribe === 0 && found.sourceTribe === 1 && found.sourceId === attacker &&
      found.kind === DAMAGE_MELEE && found.role === Role.brave && !found.shaman && found.step === eventStep,
      JSON.stringify(found))
  }
  worker.dispose()
  channel.port1.close()
  channel.port2.close()
}

// Exercise the codec and consumers independently of the real-core scenarios.
{
  const types = [...EVENT_TYPES]
  check('the codec knows the conversion and the bolt', types.includes('converted') && types.includes('bolt'))
  const expected: SimEvent[] = types.map((type, i) => ({
    type, step: 42, tribe: i % 4, sourceTribe: 3, sourceId: 17, kind: i,
    role: 1, shaman: i === 0, dir: [0, 0, 1], amount: 0.25, value: 9,
    origin: type === 'bolt' || type === 'converted' ? [0.5, -0.75, 0.25] : [0, 0, 0],
  }))
  const layout = snapshotLayout(1, 8, 9, 8, 16)
  const checkSlot = (buffer: ArrayBufferLike, name: string) => {
    const { header, floats } = viewSnapshot(buffer, layout)
    header[H.stepCount] = 42
    header[H.eventCount] = expected.length
    encodeStepEvents(expected, floats, layout.events)
    const actual = decodeStepEvents(floats.subarray(layout.events, layout.events + header[H.eventCount]! * EVENT_FLOATS), header[H.stepCount]!)
    check(`${name}: all event fields survive`, JSON.stringify(actual) === JSON.stringify(expected))
  }
  checkSlot(new ArrayBuffer(layout.bytes), 'transfer layout')
  const shared = createTripleBuffer(layout.bytes)
  const writer = tripleBufferWriter(shared)
  const reader = tripleBufferReader(shared)
  checkSlot(writer.slot, 'shared layout')
  writer.publish()
  check('shared event slot can be acquired', reader.acquire() &&
    decodeStepEvents(viewSnapshot(reader.slot, layout).floats.subarray(layout.events, layout.events + expected.length * EVENT_FLOATS), 42).length === expected.length)

  let step = 0
  let current: SimEvent[] = []
  const source: GameEventSource = {
    get stepCount() { return step },
    get stepEvents() { return current },
    treeInstances: () => new Float32Array(), treeInstanceFloats: 8,
    hutInstances: () => new Float32Array(), hutInstanceFloats: 9,
    followerInstances: () => new Float32Array(), followerInstanceFloats: 8,
    population: () => 0, spellCasting: () => null,
    lastSpellEnd: () => ({ count: 0, spell: Spell.blast, result: SpellResult.ok }),
  }
  const gameEvents = createGameEvents(source, { tribes: [0, 1, 2, 3], planetRadius: 2 })
  const spellEvents = createSpellEvents(source, [0, 1, 2, 3])
  step = 42
  current = expected
  const heard = gameEvents.poll()
  const landed = spellEvents.poll()
  check('core events drive game sounds without state changes',
    ['death', 'treeFelled', 'hutBuilt', 'spellLanded', 'birth', 'warriorTrained'].every(
      (type) => heard.filter((event) => event.type === type).length === 1))
  const trained = heard.find((event) => event.type === 'warriorTrained')
  check('a trained warrior arrives with its role, a birth without sound',
    trained?.type === 'warriorTrained' && trained.role === 1 &&
      heard.filter((event) => event.type === 'birth' || event.type === 'warriorTrained').every(
        (event) => soundForEvent(event) === null))
  check('the renderer drains every drawn event but not a chop or a cast',
    ['treeFelled', 'hutBuilt', 'death', 'birth', 'warriorTrained', 'converted', 'bolt', 'boat'].every(
      (type) => EFFECT_EVENTS.has(type as GameEvent['type'])) &&
      !EFFECT_EVENTS.has('chop') && !EFFECT_EVENTS.has('spellCast'))
  check('spell landing uses event metadata', landed.length === 1 && landed[0]!.spell === expected[3]!.kind &&
    landed[0]!.tribe === expected[3]!.tribe && landed[0]!.radius === expected[3]!.amount)
  check('same step is not emitted twice', gameEvents.poll().length === 0 && spellEvents.poll().length === 0)
}

await compareSnapshots(false)
await compareSnapshots(true)
await scenarios('core')
await scenarios('transfer')
await scenarios('shared')

finish('event')
process.exit()
