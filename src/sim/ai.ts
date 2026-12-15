/**
 * What a tribe's AI did on its last think. Mirrors inkulous::AiAction in
 * cpp/include/1inkulous/tribe_ai.hpp.
 */
export const AiAction = {
  wait: 0,
  cast: 1,
  toShore: 2,
  build: 3,
  flatten: 4,
  chop: 5,
  train: 6,
  attack: 7,
  settle: 8,
  garrison: 9,
  defend: 10,
  preach: 11,
  launch: 12,
  board: 13,
  sail: 14,
} as const
export type AiAction = (typeof AiAction)[keyof typeof AiAction]

/** How the HUD says it: "Red is training a warrior". */
export const AI_ACTION_TEXT: Readonly<Record<AiAction, string>> = {
  [AiAction.wait]: 'waiting',
  [AiAction.cast]: 'casting',
  [AiAction.toShore]: 'heading for the shore',
  [AiAction.build]: 'building',
  [AiAction.flatten]: 'flattening a pad',
  [AiAction.chop]: 'chopping',
  [AiAction.train]: 'training',
  [AiAction.attack]: 'attacking',
  [AiAction.settle]: 'managing dwellings',
  [AiAction.garrison]: 'manning a tower',
  [AiAction.defend]: 'defending the village',
  [AiAction.preach]: 'sending preachers',
  [AiAction.launch]: 'building a boat',
  [AiAction.board]: 'boarding a boat',
  [AiAction.sail]: 'sailing',
}

/**
 * The weights a tribe's AI plays by: inkulous::AiPersonality, field for
 * field, as `configureAi` hands them to the core.
 */
export type AiWeights = {
  /** Seconds between thinks. */
  readonly thinkSeconds: number
  /** Huts of either kind it stops building at. */
  readonly hutCap: number
  /** World units round home it builds within, and forages within. */
  readonly buildReach: number
  readonly forageReach: number
  /** Fewest enemies a Swamp or Blast must catch; 0 never casts either. */
  readonly patch: number
  /** Idle warriors it gathers at home before marching. */
  readonly muster: number
  /** Braves it keeps housed to breed. */
  readonly settle: number
  /** Whether it raises Land Bridges. */
  readonly bridges: boolean
  /** Preachers and firewarriors it keeps, and guard towers it builds; 0 none. */
  readonly preachers: number
  readonly firewarriors: number
  readonly towers: number
  /** Idle fighters that walk with each band of preachers. */
  readonly escort: number
  /** Whether the idle fighters at home go after enemies in the village. */
  readonly defend: boolean
  /** Whether it builds a boat yard and ferries a party across a sea no bridge spans. */
  readonly ferry: boolean
}

/** The core's own defaults. */
export const DEFAULT_AI_WEIGHTS: AiWeights = {
  thinkSeconds: 2,
  hutCap: 4,
  buildReach: 0.35,
  forageReach: 0.6,
  patch: 3,
  muster: 1,
  settle: 2,
  bridges: true,
  preachers: 0,
  firewarriors: 0,
  towers: 0,
  escort: 2,
  defend: false,
  ferry: true,
}
