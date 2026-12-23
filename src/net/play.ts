import type { NetReadout } from '../ui/hud'
import { runLobbyPanel, runRejoinPanel } from '../ui/lobby'
import type { Menu } from '../ui/menu'
import type { WorkerSimulation } from '../sim/workerClient'
import { tribeName } from '../world/build'
import type { Scenario } from '../world/schema'
import { pageNetConfig } from './config'
import type { AgreedMatch, Place, WorldRef } from './lobby'

/**
 * Everything a page needs to play with others, loaded only when it does:
 * the page imports this module on `?host`, `?join` or `?rejoin`, so single player never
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

// --- coming back ------------------------------------------------------------------
//
// A match's page keeps its place in the tab (sessionStorage: it outlives a
// reload, a crash and "reopen closed tab", and is no other tab's), and its
// address becomes `?rejoin=<room>`, so that reloading it is all it takes.

const PLACE_KEY = '1inkulous.place.v1'

/** A kept place as it was written, or null for anything else. Pure. */
export function readPlace(text: string | null): Place | null {
  try {
    const read = JSON.parse(text ?? 'null') as Partial<Record<keyof Place, unknown>> | null
    return typeof read?.room === 'string' && typeof read.pass === 'string' && Number.isInteger(read.peer)
      ? { room: read.room, peer: read.peer as number, pass: read.pass }
      : null
  } catch {
    return null
  }
}

/** The address a page in the match in `room` goes by: the relay it found it on, and how it is run. Pure. */
export function rejoinQuery(room: string, search: string): string {
  const params = new URLSearchParams(search)
  for (const only of ['host', 'join', 'rejoin', 'world', 'random', 'seed', 'draft', 'load']) params.delete(only)
  params.set('rejoin', room)
  return `?${params.toString()}`
}

/** From here until `forget`, reloading this page goes back to `match`. */
export function keepPlace(match: AgreedMatch): { forget: () => void } {
  try {
    sessionStorage.setItem(PLACE_KEY, JSON.stringify(match.place))
    history.replaceState(null, '', rejoinQuery(match.place.room, location.search))
  } catch (error) {
    console.warn('[net] this tab cannot keep its place: reloading it will not go back to the match', error)
  }
  return {
    forget() {
      try {
        sessionStorage.removeItem(PLACE_KEY)
      } catch {
        // Then it was never kept.
      }
    },
  }
}

/** The way back into the match in `room`; null when the player would rather play alone. */
export function rejoinMatch(options: {
  readonly room: string
  readonly core: string
  readonly load: (world: WorldRef) => Promise<Scenario>
}): Promise<AgreedMatch | null> {
  let kept: Place | null = null
  try {
    kept = readPlace(sessionStorage.getItem(PLACE_KEY))
  } catch {
    // No storage, no place.
  }
  const place = kept?.room === options.room ? kept : null
  const { signalUrl, iceServers } = pageNetConfig()
  return runRejoinPanel({ signalUrl, iceServers, ...options, place })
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
  actions: { readonly saveReplay: () => void; readonly rejoin: () => void; readonly leave: () => void },
) {
  const nameOf = (peer: number) => {
    const tribe = match.plan.tribes[peer]
    const spec = scenario.tribes.find((candidate) => candidate.tribe === tribe)
    return spec ? tribeName(spec) : `player ${peer + 1}`
  }
  let notice: string | null = null
  let stopped = false
  const stop = (menu: Menu, title: string, text: string, rejoin: (() => void) | null) => {
    if (stopped) return
    stopped = true
    menu.showStopped({ title, text }, { replay: actions.saveReplay, rejoin, leave: actions.leave })
  }
  return {
    update(menu: Menu): NetReadout {
      for (const event of worker.takeNetEvents()) {
        if (event.kind === 'desync') {
          console.error(`[lockstep] out of step with ${nameOf(event.peer)} at step ${event.step}`)
          stop(menu, 'Out of step', desyncText(event.step, event.ours, event.theirs, nameOf(event.peer)), null)
        } else if (event.kind === 'kicked') {
          stop(
            menu,
            'Left behind',
            'The other players stopped hearing from this page and handed its tribe to the AI. The match goes on without it, and has a place for you to come back to.',
            actions.rejoin,
          )
        } else if (event.kind === 'dropping') {
          notice = `${nameOf(event.peer)} went quiet`
        } else if (event.kind === 'dropped') {
          notice = `${nameOf(event.peer)} left; the AI plays them from step ${event.step}`
        } else if (event.kind === 'returned') {
          notice = `${nameOf(event.peer)} is back, from step ${event.step}`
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
