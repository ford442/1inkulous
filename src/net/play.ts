import type { NetReadout } from '../ui/hud'
import { runLobbyPanel } from '../ui/lobby'
import type { Menu } from '../ui/menu'
import type { WorkerSimulation } from '../sim/workerClient'
import { tribeName } from '../world/build'
import type { Scenario } from '../world/schema'
import { pageNetConfig } from './config'
import type { AgreedMatch, WorldRef } from './lobby'

/**
 * Everything a page needs to play with others, loaded only when it does:
 * the page imports this module on `?host` or `?join`, so single player never
 * downloads the lobby, WebRTC or the relay's client.
 */

export type { AgreedMatch, WorldRef } from './lobby'

/** The lobby's panel over the page, with the relay and ICE servers the page is configured for. */
export function enterLobby(options: {
  readonly core: string
  readonly load: (world: WorldRef) => Promise<Scenario>
  readonly offer: { readonly world: WorldRef; readonly scenario: Scenario; readonly seed: number } | null
  readonly code: string | null
}): Promise<AgreedMatch | null> {
  const { signalUrl, iceServers } = pageNetConfig()
  return runLobbyPanel({ signalUrl, iceServers, ...options })
}

const hex = (value: number) => (value >>> 0).toString(16).padStart(8, '0')

/** What the panel says when two pages disagree at a checkpoint. Pure. */
export function desyncText(step: number, ours: number, theirs: number, who: string): string {
  return (
    `The match went out of step at the checkpoint on step ${step}: this page's world hashes to ` +
    `${hex(ours)}, ${who}'s to ${hex(theirs)}. It has stopped there. Download your replay, and ask ` +
    `${who} for theirs: played side by side they show where the two worlds part.`
  )
}

/**
 * A lockstep match, frame by frame: the HUD's line about it, and the panel
 * when it cannot go on — two pages out of step, or this one left behind.
 */
export function watchMatch(
  match: AgreedMatch,
  worker: WorkerSimulation,
  scenario: Scenario,
  actions: { readonly saveReplay: () => void; readonly leave: () => void },
) {
  const nameOf = (peer: number) => {
    const tribe = match.plan.tribes[peer]
    const spec = scenario.tribes.find((candidate) => candidate.tribe === tribe)
    return spec ? tribeName(spec) : `player ${peer + 1}`
  }
  let notice: string | null = null
  let stopped = false
  const stop = (menu: Menu, title: string, text: string) => {
    if (stopped) return
    stopped = true
    menu.showStopped({ title, text }, { replay: actions.saveReplay, leave: actions.leave })
  }
  return {
    update(menu: Menu): NetReadout {
      for (const event of worker.takeNetEvents()) {
        if (event.kind === 'desync') {
          console.error(`[lockstep] out of step with ${nameOf(event.peer)} at step ${event.step}`)
          stop(menu, 'Out of step', desyncText(event.step, event.ours, event.theirs, nameOf(event.peer)))
        } else if (event.kind === 'kicked') {
          stop(menu, 'Left behind', 'The other players stopped hearing from this page and handed its tribe to the AI. The match goes on without it.')
        } else if (event.kind === 'dropping') {
          notice = `${nameOf(event.peer)} went quiet`
        } else if (event.kind === 'dropped') {
          notice = `${nameOf(event.peer)} left; the AI plays them from step ${event.step}`
        }
      }
      const status = worker.lockstep
      return {
        waitingFor: status.waitingFor.map(nameOf),
        delay: status.delay,
        rttMs: status.rttMs,
        notice: status.halted && !stopped ? 'stopped' : notice,
      }
    },
  }
}
