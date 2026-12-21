import type { AiAction, AiWeights } from '../ai'
import type { CoreContext } from './context'

/** The tribe AI. */
export function aiApi({ module }: CoreContext) {
  return {
    enableAi(tribe: number) {
      return module._core_ai_enable(tribe) !== 0
    },

    disableAi(tribe: number) {
      module._core_ai_disable(tribe)
    },

    aiEnabled(tribe: number) {
      return module._core_ai_enabled(tribe) !== 0
    },

    aiLastAction(tribe: number) {
      return module._core_ai_last_action(tribe) as AiAction
    },

    aiActions(tribe: number) {
      return module._core_ai_actions(tribe)
    },

    aiThinks(tribe: number) {
      return module._core_ai_thinks(tribe)
    },

    aiThinkSeconds: module._core_ai_think_seconds(),

    configureAi(tribe: number, weights: AiWeights) {
      return (
        module._core_ai_configure(
          tribe,
          weights.thinkSeconds,
          weights.hutCap,
          weights.buildReach,
          weights.forageReach,
          weights.patch,
          weights.muster,
          weights.settle,
          weights.bridges ? 1 : 0,
          weights.preachers,
          weights.firewarriors,
          weights.towers,
          weights.escort,
          weights.defend ? 1 : 0,
          weights.ferry ? 1 : 0,
        ) === 1
      )
    },

    aiWeights(tribe: number) {
      const field = (index: number) => module._core_ai_personality(tribe, index)
      return {
        thinkSeconds: field(0),
        hutCap: field(1),
        buildReach: field(2),
        forageReach: field(3),
        patch: field(4),
        muster: field(5),
        settle: field(6),
        bridges: field(7) !== 0,
        preachers: field(8),
        firewarriors: field(9),
        towers: field(10),
        escort: field(11),
        defend: field(12) !== 0,
        ferry: field(13) !== 0,
      }
    },
  }
}
