import { decodeSave, encodeSave, type SavedGame } from './save'

/**
 * Where saves are kept: one IndexedDB store, a record per save, each holding
 * the bytes of a save file (./save) beside what the menu lists. Local to this
 * browser and this site; nothing is sent anywhere.
 *
 * Unlike the campaign's progress (localStorage), a save that did not take is
 * something the player must hear about, so every call here rejects rather than
 * shrugs. A record that will not read is listed all the same, by its columns,
 * and refused when it is opened.
 */

const DATABASE = '1inkulous'
const STORE = 'saves'
/** Bumped when the store itself changes shape; what is in a save has its own version. */
const DATABASE_VERSION = 1

/** What the slots the game writes by itself start with. */
export const AUTOSAVE_PREFIX = 'auto-'

/** What the menu shows of a save, without reading it. */
export type SaveSummary = {
  readonly slot: string
  readonly name: string
  readonly savedAt: number
  /** Game time played, in seconds. */
  readonly seconds: number
}

type SaveRecord = SaveSummary & { readonly bytes: Uint8Array<ArrayBuffer> }

export type SaveStore = {
  /** Every save, newest first. */
  list: () => Promise<SaveSummary[]>
  /** The save in `slot`; null when there is none. Rejects for one that will not read. */
  load: (slot: string) => Promise<SavedGame | null>
  /** Writes `save` into `slot`, over whatever was there. */
  save: (slot: string, save: SavedGame) => Promise<SaveSummary>
  remove: (slot: string) => Promise<void>
}

const settled = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('the browser would not say why'))
  })

const finished = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    const failed = () => reject(transaction.error ?? new Error('the browser gave up on it'))
    transaction.onabort = failed
    transaction.onerror = failed
  })

/** Opens the store. Rejects where the browser has none to give (a private window, say). */
export async function openSaveStore(factory: IDBFactory | undefined = globalThis.indexedDB): Promise<SaveStore> {
  if (!factory) {
    throw new Error('This browser keeps no saves for this page.')
  }
  const opening = factory.open(DATABASE, DATABASE_VERSION)
  opening.onupgradeneeded = () => {
    opening.result.createObjectStore(STORE, { keyPath: 'slot' })
  }
  const database = await settled(opening)
  // Another tab moving to a newer store must not wait on this one.
  database.onversionchange = () => database.close()

  const summary = ({ slot, name, savedAt, seconds }: SaveRecord): SaveSummary => ({ slot, name, savedAt, seconds })
  return {
    async list() {
      const records = await settled<SaveRecord[]>(database.transaction(STORE).objectStore(STORE).getAll())
      return records.map(summary).sort((a, b) => b.savedAt - a.savedAt)
    },
    async load(slot) {
      const record = await settled<SaveRecord | undefined>(database.transaction(STORE).objectStore(STORE).get(slot))
      return record ? decodeSave(record.bytes) : null
    },
    async save(slot, save) {
      const record: SaveRecord = {
        slot,
        name: save.name,
        savedAt: save.savedAt,
        seconds: (save.match.step * save.match.stepMs) / 1000,
        bytes: new Uint8Array(encodeSave(save)),
      }
      // Durable: a save the player was told about should survive the machine going down.
      const transaction = database.transaction(STORE, 'readwrite', { durability: 'strict' })
      transaction.objectStore(STORE).put(record)
      await finished(transaction)
      return summary(record)
    },
    async remove(slot) {
      const transaction = database.transaction(STORE, 'readwrite')
      transaction.objectStore(STORE).delete(slot)
      await finished(transaction)
    },
  }
}
