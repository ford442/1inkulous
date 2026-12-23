import type { WorldRef } from '../net/lobby'
import type { SimulationHandle } from '../sim/handle'
import type { SavedGame } from '../sim/save'
import { AUTOSAVE_PREFIX, openSaveStore, type SaveStore, type SaveSummary } from '../sim/saveStore'
import { stringifyScenario } from '../world/format'
import { clock } from '../world/match'
import type { Scenario } from '../world/schema'

/**
 * This page's match and the saves it makes: the ones the player asks for, and
 * the one the game keeps by itself.
 *
 * The autosave is per match, not per browser: opening the page starts a new
 * match, and that must not write over the one the player closed the tab on and
 * came back to continue. The last few matches' autosaves are kept, a match's
 * own goes when it ends, and a match loaded from its autosave goes on using it.
 */

/** Game time between autosaves. */
const AUTOSAVE_MS = 60_000
/** Game time before the first, and the least between one and the tab being hidden. */
const AUTOSAVE_LEAST_MS = 10_000
/** How many matches' autosaves are kept, this one's included. */
const AUTOSAVES_KEPT = 3

/** Where a world came from, which decides what the end of its match offers. */
export type WorldOrigin = {
  /** How another page builds the same world from its own files; null for the editor's draft. */
  readonly ref: WorldRef | null
  /** Its campaign id when it is one of the campaign's worlds. */
  readonly campaignId: string | null
  /** The editor's play-test: the end of the match offers the way back. */
  readonly fromEditor: boolean
}

/** A save's origin as it was written; one that makes no sense is no origin, not an error. */
export function readOrigin(text: string): WorldOrigin {
  const none: WorldOrigin = { ref: null, campaignId: null, fromEditor: false }
  try {
    const read = JSON.parse(text) as { ref?: { world?: unknown; random?: unknown } | null; campaignId?: unknown; fromEditor?: unknown } | null
    const ref: WorldRef | null =
      typeof read?.ref?.world === 'string'
        ? { world: read.ref.world }
        : Number.isInteger(read?.ref?.random) ? { random: read!.ref!.random as number } : null
    return {
      ref,
      campaignId: typeof read?.campaignId === 'string' ? read.campaignId : null,
      fromEditor: read?.fromEditor === true,
    }
  } catch {
    return none
  }
}

/** A save's line in the menu. Pure but for the reader's own date format. */
export function saveLabel(save: SaveSummary): string {
  const kept = save.slot.startsWith(AUTOSAVE_PREFIX) ? 'autosaved' : 'saved'
  return `${save.name} — ${clock(save.seconds)} played, ${kept} ${new Date(save.savedAt).toLocaleString()}`
}

export type Saves = {
  /** Every save, newest first. */
  list: () => Promise<SaveSummary[]>
  /** The newest save that is not this match's own: what Continue goes to. */
  latest: () => Promise<SaveSummary | null>
  /** Saves the match in a slot of its own. */
  save: () => Promise<SaveSummary>
  /** Reads the save in `slot`, or rejects saying why it cannot be played. */
  load: (slot: string) => Promise<SavedGame>
  remove: (slot: string) => Promise<void>
  /** Called as the match runs, with its game time: autosaves when one is due. */
  tick: (elapsedMs: number) => void
  /** The tab is going away: autosaves unless one was just made. */
  hidden: () => void
  /** The match is over: there is nothing left to continue. Resolves once its autosave is gone. */
  finish: () => Promise<void>
}

export type SavesOptions = {
  readonly handle: Pick<SimulationHandle, 'saveMatch'>
  /** The world as it was built, the match's seed in it. */
  readonly scenario: Scenario
  readonly origin: WorldOrigin
  /** The save this match was loaded from, and the game time it was loaded at. */
  readonly from?: { readonly slot: string; readonly elapsedMs: number } | null
  /** False where a match cannot be picked up alone: between people, or in the editor. */
  readonly autosave: boolean
  readonly store?: () => Promise<SaveStore>
  readonly now?: () => number
}

export function createSaves(options: SavesOptions): Saves {
  const now = options.now ?? Date.now
  const openedAt = now()
  const from = options.from ?? null
  const own = from?.slot.startsWith(AUTOSAVE_PREFIX) ? from.slot : `${AUTOSAVE_PREFIX}${openedAt}`
  let opening: Promise<SaveStore> | null = null
  const store = () => {
    opening ??= (options.store ?? openSaveStore)()
    // One that would not open is asked again, not remembered.
    opening.catch(() => (opening = null))
    return opening
  }

  let elapsed = from?.elapsedMs ?? 0
  let savedAt = elapsed
  let saving: Promise<void> | null = null
  let over = !options.autosave
  let warned = false

  const take = async (): Promise<SavedGame> => {
    const match = await options.handle.saveMatch()
    return {
      name: options.scenario.name,
      savedAt: now(),
      scenario: stringifyScenario(options.scenario),
      origin: JSON.stringify(options.origin),
      match,
    }
  }

  const autosave = () => {
    if (over || saving) return
    savedAt = elapsed
    saving = (async () => {
      const kept = await store()
      const save = await take()
      if (over) return
      await kept.save(own, save)
      const autosaves = (await kept.list()).filter(({ slot }) => slot.startsWith(AUTOSAVE_PREFIX))
      for (const { slot } of autosaves.slice(AUTOSAVES_KEPT)) await kept.remove(slot)
    })()
      .catch((error: unknown) => {
        // Not worth stopping a match for, nor saying every minute.
        if (!warned) console.warn('[saves] the match could not be autosaved', error)
        warned = true
      })
      .finally(() => (saving = null))
  }

  return {
    list: async () => (await store()).list(),
    async latest() {
      const saves = await (await store()).list()
      return saves.find((save) => save.slot !== own && save.savedAt < openedAt) ?? null
    },
    async save() {
      const kept = await store()
      const save = await take()
      return kept.save(`save-${save.savedAt}`, save)
    },
    async load(slot) {
      const save = await (await store()).load(slot)
      if (!save) throw new Error('That save is no longer there.')
      return save
    },
    remove: async (slot) => (await store()).remove(slot),
    tick(elapsedMs) {
      elapsed = elapsedMs
      if (elapsed - savedAt >= AUTOSAVE_MS) autosave()
    },
    hidden() {
      if (elapsed - savedAt >= AUTOSAVE_LEAST_MS) autosave()
    },
    async finish() {
      if (over) return
      over = true
      await saving
      try {
        await (await store()).remove(own)
      } catch {
        // Then there was none to remove.
      }
    },
  }
}
