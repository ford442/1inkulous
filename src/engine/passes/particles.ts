import type { Game } from '../../game/game'
import { BoatState, BOAT_INSTANCE } from '../../sim/boat'
import { BOAT_SELECTED } from '../../game/boats'
import { HUT_HEIGHT_RATIO } from '../../game/huts'
import type { PipelineFactory } from '../materials'
import {
  burstsForBolt,
  burstsForConversion,
  burstsForEvent,
  burstsForLanding,
  burstsForSplash,
  burstsForWake,
  createHutSmoke,
  createParticles,
} from '../particles'
import type { GpuFeatures } from '../webgpu'
import { WATER_LIFT } from './frame'
import type { RenderPass } from './pass'

/** A hut instance's occupants slot: position(3), heading(3), tribe, occupants, kind. */
const HUT_OCCUPANTS = 7
/** Seconds between wake puffs off a boat under way. */
const WAKE_SECONDS = 0.12

/**
 * Particles: turns what the world did into bursts, steps them on the GPU and
 * draws them last, over everything else in the scene.
 */
export function createParticlesPass(factory: PipelineFactory, game: Game, features: GpuFeatures): RenderPass {
  const { planet } = game
  const particles = createParticles(factory, { f16: features.shaderF16, planetRadius: planet.radius })
  const hutSmoke = createHutSmoke({ planetRadius: planet.radius, roofHeight: game.huts.radius * HUT_HEIGHT_RATIO })
  // A wake puff behind each boat under way, this often.
  let wakeSeconds = 0

  return {
    label: 'particles',
    resize() {},
    prepare(frame) {
      const { game: currentGame, dt, boatData, boatCount, hutData } = frame

      // A wake off the stern of every boat under way, on the water's surface.
      wakeSeconds += dt
      if (wakeSeconds >= WAKE_SECONDS) {
        wakeSeconds = 0
        const stride = currentGame.boats.instanceFloats
        const water = planet.radius + planet.maxHeight * WATER_LIFT
        for (let id = 0; id < boatCount; id += 1) {
          const at = id * stride
          const state = boatData[at + BOAT_INSTANCE.state]! % BOAT_SELECTED
          if (state !== BoatState.sailing && state !== BoatState.landing) {
            continue
          }
          const p = boatData.subarray(at, at + 3)
          const h = boatData.subarray(at + BOAT_INSTANCE.heading, at + BOAT_INSTANCE.heading + 3)
          const back = currentGame.boats.length * 0.55
          const sx = p[0]! - h[0]! * back
          const sy = p[1]! - h[1]! * back
          const sz = p[2]! - h[2]! * back
          const scale = water / (Math.hypot(sx, sy, sz) || 1)
          particles.emit(burstsForWake([sx * scale, sy * scale, sz * scale], planet.radius))
        }
      }

      for (const landing of frame.landings) {
        particles.emit(burstsForLanding(landing, planet.surfacePointAt(landing.target), planet.radius))
      }
      // Everything else the world did, where the core said, on the ground as
      // it is now: bolts, conversions, boats, trees, huts, births, deaths.
      for (const effect of frame.effects) {
        if (effect.type === 'bolt') {
          const from = planet.surfacePointAt(effect.origin)
          const to = planet.surfacePointAt(effect.position)
          particles.emit(burstsForBolt(effect, from, to, planet.radius))
        } else if (effect.type === 'converted') {
          particles.emit(burstsForConversion(planet.surfacePointAt(effect.position), planet.radius))
        } else if (effect.type === 'boat' && effect.what !== 'sailed') {
          particles.emit(burstsForSplash(planet.surfacePointAt(effect.position), planet.radius, effect.what === 'sunk'))
        }
        const at = effect.position ? planet.surfacePointAt(effect.position) : null
        const origin = effect.type === 'bolt' ? planet.surfacePointAt(effect.origin) : null
        particles.emit(burstsForEvent(effect, { at, origin }, planet.radius))
      }
      // A thin smoke over every hut with someone home.
      particles.emit(hutSmoke.tick(dt, hutData, currentGame.huts.instanceFloats, HUT_OCCUPANTS))
    },
    wantsCompute: () => particles.active,
    compute(pass, frame) {
      particles.step(pass, frame.dt)
    },
    encode(pass, stage) {
      if (stage === 'scene' && particles.active) {
        particles.draw(pass)
      }
    },
    destroy() {},
  }
}
