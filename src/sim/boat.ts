/**
 * Boats: what one is doing, and what a follower is doing about one. Mirror
 * inkulous::BoatState and inkulous::Passage in cpp/include/1inkulous/boats.hpp
 * and followers.hpp. Kept apart from the bridge so game code and tests can
 * name them without loading the WebAssembly module.
 */
export const BoatState = {
  /** Afloat and still: boardable when lying alongside a dock. */
  moored: 0,
  /** Under way to a point on the sea. */
  sailing: 1,
  /** Under way to a coast, to put its passengers ashore. */
  landing: 2,
  /** Ground came up under it; it floats again when water returns. */
  beached: 3,
} as const
export type BoatState = (typeof BoatState)[keyof typeof BoatState]

export const Passage = {
  none: 0,
  /** Walking to a boat to board it. */
  embarking: 1,
  /** Just put ashore by one, walking up the beach. */
  disembarking: 2,
} as const
export type Passage = (typeof Passage)[keyof typeof Passage]

// What a boat is: rows of content/catalog.json (generated into ./catalog.gen).
export { Vehicle, VEHICLE_ROWS, VEHICLES, type VehicleRow } from './catalog.gen'

/**
 * Offsets inside one boat's render instance (core_boat_instances): position
 * and heading, then the previous pose at the follower's offset, so both are
 * drawn between poses the same way.
 */
export const BOAT_INSTANCE = {
  position: 0,
  heading: 3,
  tribe: 6,
  state: 7,
  prevPosition: 8,
  prevHeading: 11,
  passengers: 14,
  health: 15,
} as const
