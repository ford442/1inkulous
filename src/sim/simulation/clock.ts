import { decodeStepEvents, EVENT_FLOATS } from '../protocol'
import type { CoreContext } from './context'

/** Why the core would not take a snapshot: `SnapshotError` in serialize.hpp, by value. */
const SNAPSHOT_REFUSALS: readonly string[] = [
  'it was taken',
  'there is no planet to load it onto',
  'it is cut short',
  'it is not a saved match',
  'it was written by another version of the game',
  'it is damaged',
  'it was saved on another planet',
  'it holds something no match can',
  'the world it makes is not the one that was saved',
]

/** Bytes the core refused to load, saying why. The core is as it was before. */
export class SnapshotRefused extends Error {
  /** `SnapshotError` in serialize.hpp. */
  readonly code: number

  constructor(code: number) {
    super(`The saved match cannot be loaded: ${SNAPSHOT_REFUSALS[code] ?? `error ${code}`}.`)
    this.name = 'SnapshotRefused'
    this.code = code
  }
}

/** The clock, the step events and the determinism checks. */
export function clockApi({ module }: CoreContext, version: string) {
  return {
    version,
    module,
    get stepMs() {
      return module._core_step_ms()
    },
    get stepCount() {
      return module._core_step_count()
    },
    get stepEvents() {
      const count = module._core_event_count()
      const at = module._core_events() / Float32Array.BYTES_PER_ELEMENT
      return decodeStepEvents(module.HEAPF32.subarray(at, at + count * EVENT_FLOATS), module._core_step_count())
    },
    get elapsedMs() {
      return module._core_elapsed_ms()
    },
    tick(deltaMs: number) {
      return module._core_tick(deltaMs)
    },
    get stepAlpha() {
      return module._core_step_alpha()
    },
    reset() {
      module._core_reset()
    },
    runSteps(count: number) {
      return module._core_steps(count)
    },

    seedMatch(seed: number) {
      module._core_match_seed(seed | 0)
    },
    get matchSeed() {
      return module._core_match_seed_value() >>> 0
    },
    stateHash() {
      return module._core_state_hash() >>> 0
    },
    checkpoints() {
      return Array.from({ length: module._core_checkpoint_count() }, (_, i) => ({
        step: module._core_checkpoint_step(i),
        hash: module._core_checkpoint_hash(i) >>> 0,
      }))
    },
    checkpointEvery: module._core_checkpoint_every(),

    saveState() {
      const at = module._core_snapshot_buffer(module._core_snapshot_size())
      try {
        const size = module._core_snapshot_write(at)
        if (size <= 0) {
          throw new Error('There is no world to save: the core has no ground yet.')
        }
        // The view after the buffer: allocating it may have grown the heap.
        return module.HEAPU8.slice(at, at + size)
      } finally {
        module._core_snapshot_buffer(0)
      }
    },
    loadState(state: Uint8Array) {
      const at = module._core_snapshot_buffer(state.length)
      try {
        module.HEAPU8.set(state, at)
        const code = module._core_snapshot_read(at, state.length)
        if (code !== 0) {
          throw new SnapshotRefused(code)
        }
      } finally {
        module._core_snapshot_buffer(0)
      }
    },
  }
}
