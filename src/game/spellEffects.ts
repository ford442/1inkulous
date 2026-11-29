import type { Vec3 } from '../engine/math'
import type { SimEvent, SpellCast, SpellEnd } from '../sim/simulation'
import { type Spell, SpellResult } from '../sim/spell'

/**
 * Spells landing, as events the renderer can turn into effects.
 *
 * The core's step events carry the exact target and radius. Legacy mock sources
 * without step events use cast state and end counters instead.
 */
export type SpellLanding = {
  readonly spell: Spell
  readonly tribe: number
  /** Unit direction of the disc's centre (a bridge's far end). */
  readonly target: Vec3
  /** The disc's angular radius, in radians. */
  readonly radius: number
}

/** The slice of the simulation this reads; a worker's client or the core itself. */
export type SpellEventSource = {
  readonly stepCount?: number
  readonly stepEvents?: readonly SimEvent[]
  spellCasting: (tribe: number) => SpellCast | null
  lastSpellEnd: (tribe: number) => SpellEnd
}

export type SpellEvents = {
  /** Spells that landed since the last poll, oldest first. */
  poll: () => SpellLanding[]
}

export function createSpellEvents(
  source: SpellEventSource,
  tribes: readonly number[],
): SpellEvents {
  const seen = new Map<number, number>()
  const underway = new Map<number, SpellCast>()
  let lastStep = source.stepCount
  for (const tribe of tribes) {
    seen.set(tribe, source.lastSpellEnd(tribe).count)
  }

  return {
    poll() {
      if (source.stepEvents !== undefined) {
        if (source.stepCount !== undefined && source.stepCount === lastStep) return []
        lastStep = source.stepCount
        return source.stepEvents
          .filter((event) => event.type === 'spellLanded')
          .map((event) => ({
            spell: event.kind as Spell, tribe: event.tribe, target: event.dir, radius: event.amount,
          }))
      }
      const landed: SpellLanding[] = []
      for (const tribe of tribes) {
        // The end first: a cast that ended this frame and a new one already
        // under way must not have the new one's target given to the old.
        const end = source.lastSpellEnd(tribe)
        if (end.count !== seen.get(tribe)) {
          seen.set(tribe, end.count)
          const cast = underway.get(tribe)
          underway.delete(tribe)
          if (end.result === SpellResult.ok && cast && cast.spell === end.spell) {
            landed.push({ spell: cast.spell, tribe, target: cast.target, radius: cast.radius })
          }
        }
        const cast = source.spellCasting(tribe)
        if (cast) {
          underway.set(tribe, cast)
        }
      }
      return landed
    },
  }
}
