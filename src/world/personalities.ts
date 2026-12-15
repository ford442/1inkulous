import { DEFAULT_AI_WEIGHTS, type AiWeights } from '../sim/ai'
import type { AiSpec, PersonalityName } from './schema'

/**
 * How the core's AI can play a tribe, as data.
 *
 * Each personality is the fourteen weights of inkulous::AiPersonality. The core
 * decides nothing by name: a scenario names a personality (or one with a few
 * weights changed), `aiWeights` resolves it to numbers here, and the builder
 * hands those to `configureAi`. Tuning the opposition is editing this table or
 * a world file, never the C++.
 *
 * Roughly easiest to hardest:
 *
 *   gentle   slow to think, never casts at a crowd, never bridges or
 *            ferries, marches only once it has four warriors; would rather talk than fight —
 *            two preachers out with an escort, a tower at home, and it
 *            turns out for anyone in the village: a first opponent
 *   steady   breeds at home and is quick to send each warrior
 *   builder  grows first — more huts, braves kept home breeding — and
 *            marches late in a body of five
 *   raider   thinks fast, small village, marches in pairs, casts at any two,
 *            and brings firewarriors to shoot first; no towers, no defence
 *   warlord  thinks fastest, breeds and builds big, casts at any two and
 *            marches in fours: every role — firewarriors, preachers with a
 *            three-strong escort — and two towers, and it defends
 *   admiral  would rather sail than bridge: never raises a Land Bridge, and
 *            across any sea builds a boat yard and lands full boatloads of
 *            six warriors by the enemy shaman
 *
 * Every personality but gentle ferries a party by boat when no strait a
 * bridge spans leads to the enemy; admiral does it even where one would.
 */
export const PERSONALITIES: Readonly<Record<PersonalityName, AiWeights>> = {
  gentle: {
    ...DEFAULT_AI_WEIGHTS,
    thinkSeconds: 4,
    hutCap: 5,
    patch: 0,
    muster: 4,
    settle: 1,
    bridges: false,
    preachers: 2,
    towers: 1,
    escort: 1,
    defend: true,
    ferry: false,
  },
  steady: DEFAULT_AI_WEIGHTS,
  builder: { ...DEFAULT_AI_WEIGHTS, thinkSeconds: 2, hutCap: 6, patch: 4, muster: 5, settle: 3 },
  raider: {
    ...DEFAULT_AI_WEIGHTS,
    thinkSeconds: 1.5,
    hutCap: 4,
    buildReach: 0.3,
    patch: 2,
    muster: 2,
    settle: 2,
    firewarriors: 3,
  },
  warlord: {
    ...DEFAULT_AI_WEIGHTS,
    thinkSeconds: 1,
    hutCap: 6,
    buildReach: 0.4,
    forageReach: 0.75,
    patch: 2,
    muster: 4,
    settle: 3,
    preachers: 2,
    firewarriors: 3,
    towers: 2,
    escort: 3,
    defend: true,
  },
  admiral: {
    ...DEFAULT_AI_WEIGHTS,
    thinkSeconds: 1.5,
    hutCap: 5,
    patch: 3,
    muster: 6,
    settle: 2,
    bridges: false,
    ferry: true,
  },
}

/** What a tribe's `ai` field comes to. Absent is `steady`. */
export function aiWeights(spec: AiSpec | undefined): AiWeights {
  if (spec === undefined) {
    return PERSONALITIES.steady
  }
  if (typeof spec === 'string') {
    return PERSONALITIES[spec]
  }
  const { personality, ...weights } = spec
  const base = PERSONALITIES[personality ?? 'steady']
  return {
    thinkSeconds: weights.thinkSeconds ?? base.thinkSeconds,
    hutCap: weights.hutCap ?? base.hutCap,
    buildReach: weights.buildReach ?? base.buildReach,
    forageReach: weights.forageReach ?? base.forageReach,
    patch: weights.patch ?? base.patch,
    muster: weights.muster ?? base.muster,
    settle: weights.settle ?? base.settle,
    bridges: weights.bridges ?? base.bridges,
    preachers: weights.preachers ?? base.preachers,
    firewarriors: weights.firewarriors ?? base.firewarriors,
    towers: weights.towers ?? base.towers,
    escort: weights.escort ?? base.escort,
    defend: weights.defend ?? base.defend,
    ferry: weights.ferry ?? base.ferry,
  }
}

/** A personality's name for the HUD: "raider", or "raider (tuned)". */
export function personalityLabel(spec: AiSpec | undefined): string {
  if (spec === undefined) {
    return 'steady'
  }
  if (typeof spec === 'string') {
    return spec
  }
  const tuned = Object.keys(spec).some((key) => key !== 'personality')
  return `${spec.personality ?? 'steady'}${tuned ? ' (tuned)' : ''}`
}
