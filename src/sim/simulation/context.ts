import type { CoreModule } from '../../wasm/core.js'

/** What every domain module reads the core through. */
export type CoreContext = {
  readonly module: CoreModule
  /** Floats per row of each instance buffer, as the core reports them. */
  readonly instanceFloats: number
  readonly hutInstanceFloats: number
  readonly treeInstanceFloats: number
  readonly boatInstanceFloats: number
  /** The uploaded nav graph's size; sizes the heights view. */
  readonly nav: { nodeCount: number }
}

type UnionToIntersection<U> = (U extends unknown ? (k: U) => void : never) extends (k: infer I) => void ? I : never

/**
 * Joins the domain modules into one object. Spreading would call every getter
 * (`stepCount`, `matchOver`, ...) once and freeze the result, so the property
 * descriptors are copied instead.
 */
export function compose<T extends object[]>(...parts: T): UnionToIntersection<T[number]> {
  const joined = {}
  for (const part of parts) {
    Object.defineProperties(joined, Object.getOwnPropertyDescriptors(part))
  }
  return joined as UnionToIntersection<T[number]>
}
