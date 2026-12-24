/**
 * The shaman's spells and why one will or will not go ahead. The spells are
 * rows of content/catalog.json (generated into ./catalog.gen); SpellResult
 * mirrors inkulous::SpellResult in cpp/include/1inkulous/shaman.hpp. Kept apart
 * from the bridge so game code and tests can name them without loading the
 * WebAssembly module.
 */
export {
  SPELL_COUNT,
  SPELL_HOTKEYS,
  SPELL_IDS,
  SPELL_NAMES,
  SPELL_ROWS,
  SPELLS,
  Spell,
  type SpellId,
  type SpellRow,
} from './catalog.gen'

export const SpellResult = {
  ok: 0,
  noGrid: 1,
  noShaman: 2,
  outOfRange: 3,
  /** Land Bridge: neither end near land. */
  noShore: 4,
  /** Land Bridge: the line is dry already. */
  dry: 5,
  noMana: 6,
  cooling: 7,
  /** The spell has no effect at the target. */
  nothing: 8,
  /** Flatten: the centre is under water. */
  wet: 9,
  /** Only as how a cast ended: another order or another cast cut it short. */
  cancelled: 10,
  unknownSpell: 11,
  /** The tribe has not unlocked it yet (see `setSpellUnlock`). */
  locked: 12,
  /** The target is in fog: nobody of the tribe can see it. */
  fogged: 13,
} as const

/** An unlock threshold for a spell a tribe never gets this match. */
export const SPELL_NEVER = -1
export type SpellResult = (typeof SpellResult)[keyof typeof SpellResult]
