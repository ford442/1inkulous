import { decodeStepEvents, EVENT_FLOATS } from '../protocol'
import type { CoreContext } from './context'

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
  }
}
