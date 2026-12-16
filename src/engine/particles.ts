/**
 * Spell effects as GPU particles. The CPU's whole part is saying where a burst
 * goes and what it looks like (`ParticleBurst`), packed into one small uniform
 * block per frame; a compute pass writes the new particles into a ring buffer
 * and moves every live one, and the scene pass draws them straight from that
 * buffer. No particle ever crosses back to the CPU.
 *
 * Which spell makes which burst is `burstsForLanding`, the one place to tune
 * how a spell looks when it lands.
 */
import type { Vec3 } from './math'
import type { PipelineFactory } from './materials'
import type { GameEvent } from '../game/gameEvents'
import { Role } from '../sim/role'
import { Spell } from '../sim/spell'
import particleDraw from './shaders/particle_draw.wgsl'
import particleStep from './shaders/particle_step.wgsl'

/** Ring capacity. A blast is ~800; the ring holds a few spells at once. */
export const PARTICLE_CAPACITY = 8192
/** Mirrors `struct Particle` in shaders/lib/particle.wgsl. */
export const PARTICLE_BYTES = { f32: 48, f16: 32 } as const
/** Mirrors MAX_BURSTS in particle_step.wgsl. */
export const MAX_BURSTS = 16
/** Floats per burst: five vec4s, mirroring `struct Burst`. */
export const BURST_FLOATS = 20
/** Mirrors `struct Step`: params(4) counts(4) then the bursts. */
export const STEP_FLOATS = 8 + MAX_BURSTS * BURST_FLOATS
/** Bursts that may wait for a later frame once one frame's MAX_BURSTS are used. */
export const MAX_PENDING_BURSTS = 128
const WORKGROUP = 64

export type ParticleBurst = {
  /** A surface point at the burst's centre. */
  center: Vec3
  /** Angular radius of the disc particles start on. */
  radius: number
  color: Vec3
  /** World units across. Negative: the particle rises, like a bubble. */
  size: number
  count: number
  /** Launch speed, world units per second. */
  speed: number
  /** Seconds a particle lives, give or take 40%. */
  life: number
  /** 0 launches straight up, 1 leans well out from the centre. */
  spread: number
  /** How much each particle's colour varies, 0..1. */
  variation: number
  /**
   * Makes it a streak: particles start along the arc from `center` to this
   * surface point instead of on a disc round `center`.
   */
  to?: Vec3
  /** How far a streak is lifted off the ground, world units. */
  lift?: number
}

export type PackedBursts = {
  data: Float32Array
  /** Particles spawned, across every burst kept. */
  total: number
  /** Where the next frame's first burst starts in the ring. */
  cursor: number
  /** Bursts kept: at most MAX_BURSTS, and only those with particles. */
  bursts: number
  /** How many of the bursts given were dealt with (kept or empty); the rest wait. */
  used: number
}

/**
 * Lays a frame's bursts out as the step's uniform block. Pure, so the ring
 * arithmetic can be checked without a GPU. Each burst takes the next `count`
 * slots of the ring from `cursor`, wrapping; past MAX_BURSTS the rest wait,
 * and no burst may take more than the whole ring.
 */
export function packBursts(
  bursts: readonly ParticleBurst[],
  cursor: number,
  options: { dt: number; planetRadius: number; gravity: number; capacity?: number; seed?: number },
): PackedBursts {
  const capacity = options.capacity ?? PARTICLE_CAPACITY
  const data = new Float32Array(STEP_FLOATS)
  const counts = new Uint32Array(data.buffer, 16, 4)
  let next = cursor % capacity
  let total = 0
  let kept = 0
  let used = 0
  for (const burst of bursts) {
    if (kept >= MAX_BURSTS) {
      break
    }
    used += 1
    const count = Math.min(Math.max(0, Math.floor(burst.count)), capacity - total)
    if (count === 0) {
      continue
    }
    const base = 8 + kept * BURST_FLOATS
    data.set([burst.center[0], burst.center[1], burst.center[2], burst.radius], base)
    data.set([burst.color[0], burst.color[1], burst.color[2], burst.size], base + 4)
    data.set([next, count, burst.speed, burst.life], base + 8)
    data.set([((options.seed ?? 0) + kept * 7919 + next) % 16777216, burst.variation, burst.spread, 0], base + 12)
    if (burst.to) {
      // w > 0 marks a streak, so a lift of exactly 0 is nudged off it.
      data.set([burst.to[0], burst.to[1], burst.to[2], Math.max(burst.lift ?? 0, 1e-6)], base + 16)
    }
    next = (next + count) % capacity
    total += count
    kept += 1
  }
  data[0] = options.dt
  data[1] = options.planetRadius
  data[2] = options.gravity
  data[3] = kept
  counts[0] = capacity
  counts[1] = total
  return { data, total, cursor: next, bursts: kept, used }
}

/**
 * How a spell looks when it lands. `center` is a unit direction (where the
 * core says the spell landed), `surface` the ground there now, `radius` the
 * disc it wrote. Sizes are in planet radii.
 */
export function burstsForLanding(
  landing: { spell: Spell; radius: number },
  surface: Vec3,
  planetRadius: number,
): ParticleBurst[] {
  const r = planetRadius
  const at = { center: surface, radius: landing.radius }
  switch (landing.spell) {
    case Spell.blast:
      // Rock and earth thrown out of the new hill, and a flash of sparks.
      return [
        { ...at, color: [0.42, 0.33, 0.24], size: 0.010 * r, count: 650, speed: 0.40 * r, life: 2.2, spread: 0.9, variation: 0.5 },
        { ...at, radius: landing.radius * 0.5, color: [3.2, 1.5, 0.45], size: 0.006 * r, count: 220, speed: 0.55 * r, life: 0.9, spread: 1.0, variation: 0.3 },
      ]
    case Spell.swamp:
      // Bubbles of marsh gas rising off the sunken ground for a while.
      return [
        { ...at, color: [0.30, 0.50, 0.22], size: -0.008 * r, count: 520, speed: 0.025 * r, life: 3.2, spread: 0.1, variation: 0.6 },
        { ...at, color: [0.18, 0.30, 0.14], size: 0.007 * r, count: 160, speed: 0.10 * r, life: 1.2, spread: 0.6, variation: 0.4 },
      ]
    case Spell.flatten:
      // A ring of dust pushed out as the ground is levelled.
      return [
        { ...at, color: [0.72, 0.64, 0.48], size: 0.014 * r, count: 420, speed: 0.12 * r, life: 1.7, spread: 1.0, variation: 0.3 },
      ]
    case Spell.landBridge:
      // Wet sand settling where the bridge rose.
      return [
        { ...at, color: [0.86, 0.78, 0.55], size: 0.009 * r, count: 320, speed: 0.16 * r, life: 1.5, spread: 0.5, variation: 0.3 },
      ]
    case Spell.lightning:
      return [
        { ...at, color: [2.4, 3.2, 4.0], size: 0.008 * r, count: 240, speed: 0.38 * r, life: 0.8, spread: 0.8, variation: 0.4 },
      ]
    default:
      // Every Spell is handled above. A new catalog row makes `landing.spell`
      // something other than `never` here, which is a compile error until it
      // has a look; the empty list is only for a value from outside the catalog.
      return unlisted(landing.spell)
  }
}

/** Compile-time proof that a switch named every member of a union. */
const unlisted = (_unhandled: never): ParticleBurst[] => []

/**
 * How a bolt looks: a streak of fire from the shooter to the one hit, and a
 * spit of sparks where it lands. `from` and `to` are surface points; a tower's
 * bolt starts higher, from the top of the tower.
 */
export function burstsForBolt(
  bolt: { tower: boolean },
  from: Vec3,
  to: Vec3,
  planetRadius: number,
): ParticleBurst[] {
  const r = planetRadius
  const lift = (bolt.tower ? 0.03 : 0.012) * r
  return [
    // Negative size: the streak hangs where it was drawn and fades, rather
    // than dropping out of the air before it has been seen.
    { center: from, to, lift, radius: 0.0008, color: [3.4, 1.3, 0.3], size: -0.004 * r, count: 70, speed: 0.004 * r, life: 0.35, spread: 1.0, variation: 0.3 },
    { center: to, radius: 0.004, color: [3.0, 1.2, 0.3], size: 0.005 * r, count: 40, speed: 0.12 * r, life: 0.5, spread: 1.0, variation: 0.4 },
  ]
}

/** How a conversion looks: a soft gold column rising off the one talked over. */
export function burstsForConversion(at: Vec3, planetRadius: number): ParticleBurst[] {
  const r = planetRadius
  return [
    { center: at, radius: 0.006, color: [2.2, 1.8, 0.8], size: -0.005 * r, count: 120, speed: 0.04 * r, life: 1.4, spread: 0.2, variation: 0.3 },
  ]
}

/**
 * A boat's wake: a little foam kicked up off the water behind its stern, a
 * burst every so often while it is under way. `stern` is a point on the
 * water's surface.
 */
export function burstsForWake(stern: Vec3, planetRadius: number): ParticleBurst[] {
  const r = planetRadius
  return [
    { center: stern, radius: 0.004, color: [0.92, 0.96, 1.0], size: 0.0035 * r, count: 14, speed: 0.025 * r, life: 0.9, spread: 0.9, variation: 0.15 },
  ]
}

/**
 * A splash: a boat launched, landing its party, or going down. `big` for a
 * sinking, the rest are a boat's bow meeting the water.
 */
export function burstsForSplash(at: Vec3, planetRadius: number, big: boolean): ParticleBurst[] {
  const r = planetRadius
  return [
    { center: at, radius: big ? 0.012 : 0.006, color: [0.8, 0.9, 1.0], size: 0.005 * r, count: big ? 260 : 90, speed: (big ? 0.14 : 0.08) * r, life: 1.1, spread: 0.6, variation: 0.25 },
  ]
}

/** A tree coming down: chips of wood, and a puff of leaves off the crown. */
export function burstsForFelled(at: Vec3, planetRadius: number): ParticleBurst[] {
  const r = planetRadius
  return [
    { center: at, radius: 0.004, color: [0.46, 0.30, 0.16], size: 0.0045 * r, count: 70, speed: 0.20 * r, life: 1.2, spread: 0.9, variation: 0.4 },
    { center: at, radius: 0.005, color: [0.20, 0.44, 0.17], size: 0.007 * r, count: 36, speed: 0.07 * r, life: 1.7, spread: 0.5, variation: 0.35 },
  ]
}

/** A hut going up: dust kicked off the site as the walls come together. */
export function burstsForHut(at: Vec3, planetRadius: number): ParticleBurst[] {
  const r = planetRadius
  return [
    { center: at, radius: 0.012, color: [0.72, 0.62, 0.44], size: 0.011 * r, count: 150, speed: 0.09 * r, life: 1.5, spread: 1.0, variation: 0.3 },
    { center: at, radius: 0.006, color: [0.52, 0.40, 0.26], size: 0.005 * r, count: 40, speed: 0.15 * r, life: 1.0, spread: 0.8, variation: 0.4 },
  ]
}

/** A birth: a few gold sparks lifting off the doorstep. */
export function burstsForBirth(at: Vec3, planetRadius: number): ParticleBurst[] {
  const r = planetRadius
  return [
    { center: at, radius: 0.002, color: [2.1, 1.8, 0.9], size: -0.0035 * r, count: 22, speed: 0.05 * r, life: 1.1, spread: 0.3, variation: 0.3 },
  ]
}

/** A death: a soft pale puff where someone fell, drifting up. */
export function burstsForDeath(at: Vec3, planetRadius: number): ParticleBurst[] {
  const r = planetRadius
  return [
    { center: at, radius: 0.003, color: [0.66, 0.64, 0.72], size: -0.008 * r, count: 34, speed: 0.03 * r, life: 1.8, spread: 0.3, variation: 0.2 },
  ]
}

/**
 * A warrior finishing training: a spark in the colours of what they trained
 * as — ember for a warrior, violet-gold for a preacher, fire for a firewarrior —
 * and a little dust, since they came out of a hut at a run.
 */
export function burstsForTrained(at: Vec3, role: number, planetRadius: number): ParticleBurst[] {
  const r = planetRadius
  const color: Vec3 =
    role === Role.preacher ? [2.2, 1.7, 2.6] : role === Role.firewarrior ? [3.0, 1.1, 0.3] : [2.6, 1.7, 0.7]
  return [
    { center: at, radius: 0.002, color, size: -0.004 * r, count: 36, speed: 0.07 * r, life: 1.0, spread: 0.4, variation: 0.3 },
    { center: at, radius: 0.004, color: [0.70, 0.62, 0.46], size: 0.006 * r, count: 26, speed: 0.07 * r, life: 1.0, spread: 0.9, variation: 0.3 },
  ]
}

/**
 * What the world's events look like, for the ones the renderer draws
 * (`EFFECT_EVENTS`). `surface` is the ground at the event, as `at`/`to` points
 * are for a bolt. A switch over every `GameEvent`, with no default, so a new
 * event is a compile error until it has a look — or says in a `case` that
 * it has none. `from`/`to` for a bolt are given as surface points too.
 */
export function burstsForEvent(
  event: GameEvent,
  ground: { at: Vec3 | null; origin: Vec3 | null },
  planetRadius: number,
): ParticleBurst[] {
  const { at, origin } = ground
  if (!at) {
    return []
  }
  switch (event.type) {
    case 'treeFelled':
      return burstsForFelled(at, planetRadius)
    case 'hutBuilt':
      return burstsForHut(at, planetRadius)
    case 'birth':
      return burstsForBirth(at, planetRadius)
    case 'death':
      return burstsForDeath(at, planetRadius)
    case 'warriorTrained':
      return burstsForTrained(at, event.role, planetRadius)
    case 'converted':
      return burstsForConversion(at, planetRadius)
    case 'bolt':
      return origin ? burstsForBolt(event, origin, at, planetRadius) : []
    case 'boat':
      return event.what === 'sailed' ? [] : burstsForSplash(at, planetRadius, event.what === 'sunk')
    // Not drawn here: a blow is heard but not seen, a cast is the disc under
    // the cursor, and a landing is `burstsForLanding` from its own channel.
    case 'chop':
    case 'spellCast':
    case 'spellLanded':
      return []
    default:
      return unlisted(event)
  }
}

/** Seconds between puffs from one chimney. */
export const SMOKE_INTERVAL = 0.45
/** How long a wisp lives: long enough to climb well clear of the roof. */
export const SMOKE_LIFE = 4.2

/**
 * Smoke over every hut with someone home: not a burst but a steady emitter,
 * ticked every frame, each chimney puffing once every `SMOKE_INTERVAL` on its
 * own phase so a village is not one pulse. It holds no state about huts —
 * only the clock — so a hut that appears or empties simply starts or stops.
 *
 * `huts` is the core's hut instance data (position(3) .. occupants at
 * `occupantsAt`); a hut with a ghost's negative occupants is not a hut yet.
 * `roofHeight` lifts the puff off the ground, in world units.
 */
export function createHutSmoke(options: { planetRadius: number; roofHeight: number }) {
  let clock = 0
  const { planetRadius: r, roofHeight } = options
  // A cheap integer hash for a hut's phase; its index is stable while the
  // set does not change, and a reshuffle costs one puff out of step.
  const phase = (index: number) => {
    let x = Math.imul(index + 1, 0x9e3779b1)
    x ^= x >>> 15
    x = Math.imul(x, 0x85ebca6b)
    x ^= x >>> 13
    return ((x >>> 0) % 4096) / 4096
  }
  return {
    /** Advances `dt` seconds and returns the puffs due. */
    tick(dt: number, huts: Float32Array, stride: number, occupantsAt: number): ParticleBurst[] {
      const before = clock
      clock += Math.min(Math.max(dt, 0), 0.25)
      const out: ParticleBurst[] = []
      for (let at = 0, index = 0; at + stride <= huts.length; at += stride, index += 1) {
        if (!(huts[at + occupantsAt]! > 0)) {
          continue
        }
        const offset = phase(index) * SMOKE_INTERVAL
        if (Math.floor((clock + offset) / SMOKE_INTERVAL) === Math.floor((before + offset) / SMOKE_INTERVAL)) {
          continue
        }
        const x = huts[at]!
        const y = huts[at + 1]!
        const z = huts[at + 2]!
        const lift = 1 + roofHeight / (Math.hypot(x, y, z) || 1)
        out.push({
          center: [x * lift, y * lift, z * lift],
          radius: 0.0008,
          color: [0.54, 0.52, 0.50],
          size: -0.0055 * r,
          count: 3,
          speed: 0.035 * r,
          life: SMOKE_LIFE,
          spread: 0.15,
          variation: 0.15,
        })
      }
      return out
    },
  }
}

export type HutSmoke = ReturnType<typeof createHutSmoke>

export type Particles = {
  readonly bytesPerParticle: number
  /** Queues bursts for the next step. */
  emit: (bursts: readonly ParticleBurst[]) => void
  /** Spawns what was emitted and moves every particle `dt` seconds. */
  step: (pass: GPUComputePassEncoder, dt: number) => void
  draw: (pass: GPURenderPassEncoder) => void
  /** True while anything might still be alive, so idle frames skip the work. */
  readonly active: boolean
}

export function createParticles(
  factory: PipelineFactory,
  options: { f16: boolean; planetRadius: number },
): Particles {
  const { device } = factory
  const bytesPerParticle = options.f16 ? PARTICLE_BYTES.f16 : PARTICLE_BYTES.f32
  const buffer = device.createBuffer({
    label: 'particles',
    // Zeroed: age 0 and life 0 is dead.
    size: PARTICLE_CAPACITY * bytesPerParticle,
    usage: GPUBufferUsage.STORAGE,
  })
  const stepBuffer = device.createBuffer({
    label: 'particle-step',
    size: STEP_FLOATS * 4,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  })

  const stepGroups: GPUBindGroupLayoutEntry[][] = [
    [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
    ],
  ]
  const spawn = factory.compute('particle-step', particleStep, 'cs_spawn', stepGroups)
  const move = factory.compute('particle-step', particleStep, 'cs_step', stepGroups)
  const stepBindGroup = (layout: GPUBindGroupLayout) =>
    device.createBindGroup({
      layout,
      entries: [
        { binding: 0, resource: { buffer } },
        { binding: 1, resource: { buffer: stepBuffer } },
      ],
    })
  const spawnBindGroup = stepBindGroup(spawn.layouts[0]!)
  const moveBindGroup = stepBindGroup(move.layouts[0]!)

  const material = factory.material({
    label: 'particles',
    code: particleDraw,
    blend: 'premultiplied',
    cullMode: 'none',
    materialEntries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
    ],
  })
  const drawBindGroup = device.createBindGroup({
    layout: material.materialLayout!,
    entries: [{ binding: 0, resource: { buffer } }],
  })

  let pending: ParticleBurst[] = []
  let cursor = 0
  let seed = 1
  // Seconds until the last particle spawned has certainly died.
  let liveFor = 0

  return {
    bytesPerParticle,
    get active() {
      return liveFor > 0 || pending.length > 0
    },
    emit(bursts) {
      pending.push(...bursts)
    },
    step(pass, dt) {
      const packed = packBursts(pending, cursor, {
        dt,
        planetRadius: options.planetRadius,
        gravity: 0.35 * options.planetRadius,
        seed,
      })
      // A busy frame's overflow waits for the next, up to a limit: a
      // backgrounded tab must not come back to a minute of queued bolts.
      pending = pending.slice(packed.used).slice(-MAX_PENDING_BURSTS)
      cursor = packed.cursor
      seed = (seed * 1103515245 + 12345) % 2147483648
      for (let i = 0; i < packed.bursts; i += 1) {
        liveFor = Math.max(liveFor, packed.data[8 + i * BURST_FLOATS + 11]! * 1.4)
      }
      device.queue.writeBuffer(stepBuffer, 0, packed.data)
      if (packed.total > 0) {
        pass.setPipeline(spawn.pipeline)
        pass.setBindGroup(0, spawnBindGroup)
        pass.dispatchWorkgroups(Math.ceil(packed.total / WORKGROUP))
      }
      pass.setPipeline(move.pipeline)
      pass.setBindGroup(0, moveBindGroup)
      pass.dispatchWorkgroups(Math.ceil(PARTICLE_CAPACITY / WORKGROUP))
      liveFor = Math.max(0, liveFor - dt)
    },
    draw(pass) {
      pass.setPipeline(material.pipeline)
      pass.setBindGroup(1, drawBindGroup)
      pass.draw(6, PARTICLE_CAPACITY)
    },
  }
}
