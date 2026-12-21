import type { Vec3 } from '../../engine/math'
import type { Spell, SpellResult } from '../spell'
import type { CoreContext } from './context'

/** A Land Bridge's near end when none is given: wherever the shaman stands. */
const NO_ORIGIN: Vec3 = [0, 0, 0]

/** The shaman, mana, spells and how a match ends. */
export function shamanApi({ module }: CoreContext) {
  return {
    spawnShaman(direction: Vec3, tribe: number) {
      return module._core_shaman_spawn(direction[0], direction[1], direction[2], tribe)
    },

    shamanId(tribe: number) {
      return module._core_shaman(tribe)
    },

    mana(tribe: number) {
      return module._core_mana(tribe)
    },

    manaIncome(tribe: number) {
      return module._core_mana_income(tribe)
    },

    population(tribe: number) {
      return module._core_population(tribe)
    },

    setMana(tribe: number, mana: number) {
      module._core_mana_set(tribe, mana)
    },

    manaMax: module._core_mana_max(),

    spellRules: Array.from({ length: module._core_spell_count() }, (_, spell) => ({
      cost: module._core_spell_cost(spell),
      range: module._core_spell_range(spell),
      castSeconds: module._core_spell_cast_seconds(spell),
      cooldownSeconds: module._core_spell_cooldown_seconds(spell),
    })),

    // Read live: it depends on the planet radius the nav graph commits.
    spellRadius(spell: Spell) {
      return module._core_spell_radius(spell)
    },

    checkSpell(spell: Spell, tribe: number, target: Vec3, origin?: Vec3 | null) {
      const from = origin ?? NO_ORIGIN
      return module._core_spell_check(spell, tribe, ...target, ...from) as SpellResult
    },

    castSpell(spell: Spell, tribe: number, target: Vec3, origin?: Vec3 | null) {
      const from = origin ?? NO_ORIGIN
      return module._core_spell_cast(spell, tribe, ...target, ...from) as SpellResult
    },

    cancelSpell(tribe: number) {
      module._core_spell_cancel(tribe)
    },

    spellCasting(tribe: number) {
      const spell = module._core_spell_casting(tribe)
      if (spell < 0) {
        return null
      }
      const base = module._core_spell_target(tribe) >> 2
      const heap = module.HEAPF32
      return {
        spell: spell as Spell,
        progress: module._core_spell_progress(tribe),
        target: [heap[base]!, heap[base + 1]!, heap[base + 2]!] as Vec3,
        radius: heap[base + 3]!,
      }
    },

    spellCooldown(tribe: number, spell: Spell) {
      return module._core_spell_cooldown(tribe, spell)
    },

    lastSpellEnd(tribe: number) {
      return {
        count: module._core_spell_ended(tribe),
        spell: module._core_spell_ended_spell(tribe) as Spell,
        result: module._core_spell_ended_result(tribe) as SpellResult,
      }
    },

    landBridgePlan() {
      const count = module._core_land_bridge_stamp_count()
      if (count === 0) {
        return null
      }
      // Copied out at once: the buffer is the core's and the next bridge reuses it.
      const start = module._core_land_bridge_stamps() >> 2
      const stamps: Vec3[] = []
      for (let i = 0; i < count; i += 1) {
        const base = start + i * 3
        stamps.push([module.HEAPF32[base]!, module.HEAPF32[base + 1]!, module.HEAPF32[base + 2]!])
      }
      return {
        stamps,
        stampRadius: module._core_spell_radius(0),
        height: module._core_land_bridge_height(),
      }
    },
    setSpellUnlock(tribe: number, spell: Spell, at: number) {
      module._core_spell_set_unlock(tribe, spell, at)
    },

    spellUnlockAt(tribe: number, spell: Spell) {
      return module._core_spell_unlock_at(tribe, spell)
    },

    shamanFallen(tribe: number) {
      return module._core_shaman_fallen(tribe) !== 0
    },

    setReincarnationSteps(steps: number) {
      module._core_shaman_set_reincarnation_steps(steps)
    },

    shamanReturnSteps(tribe: number) {
      return module._core_shaman_return_steps(tribe)
    },

    get matchOver() {
      return module._core_match_over() !== 0
    },

    get matchWinner() {
      return module._core_match_winner()
    },
  }
}
