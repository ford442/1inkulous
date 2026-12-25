/**
 * Every URL flag the page reads, parsed once into one typed object. Anything
 * about how the page is *run* (rather than what it plays) is here, so a flag
 * is documented in one place and a misspelt one is a type error, not a silent
 * `null` from `URLSearchParams.get`.
 */
export type Flags = {
  /** `?core=main` keeps the simulation on the main thread instead of a worker. */
  readonly core: 'main' | null
  /** `?features=none` (or `-timestamp-query,-shader-f16`): GPU features to withhold. */
  readonly features: string | null
  /** `?power=low` asks for the low-power GPU, to spare a laptop's battery. */
  readonly power: 'low' | null
  /** `?normals=cpu` keeps sculpted normals on the CPU, for comparing. */
  readonly normals: 'cpu' | 'gpu'
  /** `?culling=off` draws everything, seen or not, for comparing. */
  readonly culling: 'on' | 'off'
  /** `?terrain=procedural` keeps the planet's procedural colours. */
  readonly terrain: 'procedural' | 'textured'
  /** `?editor` opens the world editor. */
  readonly editor: boolean
  /** `?draft` plays the editor's play-test. */
  readonly draft: boolean
  /** `?random=<seed>`: a world drawn from a seed (a non-integer means seed 1). */
  readonly random: number | null
  /** `?world=<id>`: a shipped world. */
  readonly world: string | null
  /** `?load=<slot>`: a saved match, picked up where it was put down. */
  readonly load: string | null
  /** `?seed=`: the match seed, overriding the world's own. */
  readonly seed: number | null
  /** `?host` makes a room for the world this page would play. */
  readonly host: boolean
  /** `?join[=CODE]` joins a room; null when the flag is absent. */
  readonly join: { readonly code: string | null } | null
  /** `?rejoin=<CODE>`: back to the match in that room, which this tab was playing. */
  readonly rejoin: string | null
}

/** Flags that describe how the page is run, and so survive a move to another world. */
export const KEPT_FLAGS = ['core', 'features', 'power', 'normals', 'culling'] as const

export function parseFlags(search: string): Flags {
  const params = new URLSearchParams(search)
  const random = params.get('random')
  const randomSeed = Number(random)
  const seedParam = params.get('seed')
  const seed = seedParam === null ? NaN : Number(seedParam)
  return {
    core: params.get('core') === 'main' ? 'main' : null,
    features: params.get('features'),
    power: params.get('power') === 'low' ? 'low' : null,
    normals: params.get('normals') === 'cpu' ? 'cpu' : 'gpu',
    culling: params.get('culling') === 'off' ? 'off' : 'on',
    terrain: params.get('terrain') === 'procedural' ? 'procedural' : 'textured',
    editor: params.has('editor'),
    draft: params.has('draft'),
    random: random === null ? null : Number.isInteger(randomSeed) ? randomSeed : 1,
    world: params.get('world'),
    load: params.get('load'),
    seed: Number.isInteger(seed) ? seed >>> 0 : null,
    host: params.has('host'),
    join: params.has('join') ? { code: params.get('join') || null } : null,
    rejoin: params.get('rejoin') || null,
  }
}

/** The query for another world: `query`, plus the flags that say how this page is run. */
export function worldQuery(query: Record<string, string>, search: string): string {
  const params = new URLSearchParams(query)
  const current = new URLSearchParams(search)
  for (const keep of KEPT_FLAGS) {
    const value = current.get(keep)
    if (value !== null) {
      params.set(keep, value)
    }
  }
  return params.toString()
}
