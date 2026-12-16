/**
 * Why a hut will or will not fit on a site. Mirrors inkulous::HutSite in
 * cpp/include/1inkulous/huts.hpp. Kept apart from the bridge so game code and
 * tests can name a site without loading the WebAssembly module.
 */
export const HutSite = {
  ok: 0,
  noGrid: 1,
  water: 2,
  uneven: 3,
  occupied: 4,
  full: 5,
  noWood: 6,
  /** A boat yard with no sailable water within reach of its pad. */
  noShore: 7,
} as const
export type HutSite = (typeof HutSite)[keyof typeof HutSite]

// What a building is for: rows of content/catalog.json (generated into ./catalog.gen).
export {
  HUT_KIND_COUNT,
  HUT_KIND_IDS,
  HUT_KIND_ROWS,
  HUT_KIND_TEXT,
  HUT_KINDS,
  HutKind,
  type HutKindId,
  type HutKindRow,
} from './catalog.gen'
