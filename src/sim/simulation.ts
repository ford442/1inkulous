// The JS side of the WASM boundary. The implementation lives in simulation/, one
// module per domain; this file is the facade the rest of the code imports.

export { HUT_KIND_TEXT, HUT_KINDS, HutKind, HutSite } from './hutSite'
export { Spell, SpellResult, SPELLS, SPELL_NEVER } from './spell'
export { Role } from './role'
export { AiAction } from './ai'
export { BoatState, Passage } from './boat'
export * from './simulation/types'
export * from './simulation/client'
export { createSimulation } from './simulation/create'
export { SnapshotRefused } from './simulation/clock'
