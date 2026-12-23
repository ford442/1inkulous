import type { WorldStanding } from '../world/campaign'
import type { MatchOutcome } from '../world/match'

/**
 * The world menu and the panel at the end of a match.
 *
 * Both are plain DOM over the canvas, built from text nodes (a world's name
 * and briefing come from a file anyone can write). Choosing a world is a
 * navigation — `?world=<id>`, `?random=<seed>`, `?editor` — because a world
 * is built once per page: the planet, the core and the renderer go with it.
 * The text each one shows is worked out by the pure functions below, so the
 * tests can hold it without a document.
 */

export type MenuModel = {
  readonly campaign: string
  readonly worlds: readonly (WorldStanding & { readonly name: string })[]
  /** The world being played, to mark in the list. */
  readonly current: string | null
}

export type MenuActions = {
  play: (id: string) => void
  random: () => void
  editor: () => void
  /** A world file the player picked. */
  open: (file: File) => void
  /** Make a room to play this world with others; null when it cannot be shared (the editor's draft). */
  host: (() => void) | null
  /** Join someone else's room by its code. */
  join: () => void
  saves: SaveActions
  close: () => void
}

/** A saved match in the list. */
export type SaveLine = { readonly slot: string; readonly label: string }

/** Saving and loading. Each may reject, with a message for the player. */
export type SaveActions = {
  /** Saves the match and resolves with what to say of it; null when there is none to save. */
  save: (() => Promise<string>) | null
  /** The match to continue: the newest save from before this one. */
  latest: () => Promise<SaveLine | null>
  list: () => Promise<readonly SaveLine[]>
  /** Goes to a saved match. */
  load: (slot: string) => Promise<void>
  remove: (slot: string) => Promise<void>
}

export type EndModel = {
  readonly outcome: Exclude<MatchOutcome, 'playing'>
  readonly world: string
  readonly banner: string
  /** The campaign world after this one, once this one is won; null for none. */
  readonly next: { readonly id: string; readonly name: string } | null
  /** Set when the match came from the editor: the button back to it. */
  readonly fromEditor: boolean
}

export type EndActions = {
  next: (id: string) => void
  again: () => void
  menu: () => void
  editor: () => void
}

/** A lockstep match that cannot go on: out of step, or left behind. */
export type StoppedModel = { readonly title: string; readonly text: string }

export type StoppedActions = {
  /** Downloads this page's replay of the match. */
  replay: () => void
  /** Goes back to the match; null when there is no going back. */
  rejoin: (() => void) | null
  leave: () => void
}

/** A world's line in the menu. Pure. */
export function standingLabel(world: MenuModel['worlds'][number]): string {
  const mark = world.won ? '✓' : world.open ? '▸' : '🔒'
  return `${mark} ${world.chapter}. ${world.name} — ${world.teaches}`
}

/** The end panel's heading. Pure. */
export function endTitle(outcome: EndModel['outcome']): string {
  return outcome === 'won' ? 'Victory' : outcome === 'lost' ? 'Defeat' : 'Stalemate'
}

/** What went wrong, as the player is told it. */
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

export type Menu = {
  readonly open: boolean
  showWorlds: (model: MenuModel, actions: MenuActions) => void
  showEnd: (model: EndModel, actions: EndActions) => void
  showStopped: (model: StoppedModel, actions: StoppedActions) => void
  hide: () => void
}

function button(label: string, onClick: () => void, disabled = false): HTMLButtonElement {
  const element = document.createElement('button')
  element.type = 'button'
  element.textContent = label
  element.disabled = disabled
  element.addEventListener('click', () => {
    element.blur()
    onClick()
  })
  return element
}

export function createMenu(parent: HTMLElement = document.body): Menu {
  const panel = document.createElement('div')
  panel.className = 'menu'
  panel.hidden = true
  panel.setAttribute('role', 'dialog')
  parent.append(panel)

  const open = (children: HTMLElement[]) => {
    panel.replaceChildren(...children)
    panel.hidden = false
  }

  /** Runs what a button asks for, saying how it goes in `status`. */
  const attempt = (status: HTMLElement, doing: string, action: () => Promise<string | void>) => {
    status.textContent = doing
    action().then(
      (said) => (status.textContent = said ?? ''),
      (error: unknown) => (status.textContent = reason(error)),
    )
  }
  const statusLine = () => {
    const status = document.createElement('p')
    status.className = 'menu-status'
    status.setAttribute('role', 'status')
    return status
  }

  /** The saved matches, each to load or delete. */
  const showSaves = (saves: SaveActions, back: () => void) => {
    const title = document.createElement('h2')
    title.textContent = 'Saved matches'
    const list = document.createElement('ol')
    list.className = 'menu-worlds menu-saves'
    const status = statusLine()
    const row = document.createElement('div')
    row.className = 'menu-row'
    row.append(button('Back', back))
    const refresh = async () => {
      const lines = await saves.list()
      list.replaceChildren(
        ...lines.map(({ slot, label }) => {
          const item = document.createElement('li')
          const remove = button('Delete', () =>
            attempt(status, '', async () => {
              await saves.remove(slot)
              return refresh()
            }),
          )
          remove.setAttribute('aria-label', `Delete ${label}`)
          item.append(button(label, () => attempt(status, 'Loading…', () => saves.load(slot))), remove)
          return item
        }),
      )
      return lines.length === 0 ? 'There are no saved matches in this browser.' : ''
    }
    open([title, list, status, row])
    attempt(status, '', refresh)
  }

  const menu: Menu = {
    get open() {
      return !panel.hidden
    },
    showWorlds(model, actions) {
      const title = document.createElement('h2')
      title.textContent = model.campaign
      const list = document.createElement('ol')
      list.className = 'menu-worlds'
      for (const world of model.worlds) {
        const item = document.createElement('li')
        const pick = button(standingLabel(world), () => actions.play(world.id), !world.open)
        if (world.id === model.current) {
          pick.classList.add('current')
        }
        item.append(pick)
        list.append(item)
      }
      const file = document.createElement('input')
      file.type = 'file'
      file.accept = '.json,application/json'
      file.hidden = true
      file.addEventListener('change', () => {
        const chosen = file.files?.[0]
        if (chosen) {
          actions.open(chosen)
        }
      })
      const row = document.createElement('div')
      row.className = 'menu-row'
      row.append(
        button('Random world', actions.random),
        button('Open a world file…', () => file.click()),
        button('World editor', actions.editor),
        button('Back to the game', actions.close),
      )
      const together = document.createElement('div')
      together.className = 'menu-row'
      together.append(
        button('Play this world with others…', () => actions.host?.(), actions.host === null),
        button('Join a match…', actions.join),
      )
      const { saves } = actions
      const status = statusLine()
      const kept = document.createElement('div')
      kept.className = 'menu-row'
      const save = button('Save the match', () => {
        if (saves.save) attempt(status, 'Saving…', saves.save)
      }, saves.save === null)
      kept.append(save, button('Load a match…', () => showSaves(saves, () => menu.showWorlds(model, actions))))
      // Offered once it is known there is one; without a store there is none.
      saves.latest().then(
        (latest) => {
          if (!latest) return
          const resume = button('Continue', () => attempt(status, 'Loading…', () => saves.load(latest.slot)))
          resume.title = latest.label
          kept.prepend(resume)
        },
        () => {},
      )
      open([title, list, kept, status, row, together, file])
    },
    showEnd(model, actions) {
      const title = document.createElement('h2')
      title.textContent = `${endTitle(model.outcome)} — ${model.world}`
      const text = document.createElement('p')
      text.textContent = model.banner
      const row = document.createElement('div')
      row.className = 'menu-row'
      if (model.next) {
        const next = model.next
        row.append(button(`Next: ${next.name}`, () => actions.next(next.id)))
      }
      row.append(button('Play again', actions.again), button('Worlds', actions.menu))
      if (model.fromEditor) {
        row.append(button('Back to the editor', actions.editor))
      }
      open([title, text, row])
    },
    showStopped(model, actions) {
      const title = document.createElement('h2')
      title.textContent = model.title
      const text = document.createElement('p')
      text.textContent = model.text
      const row = document.createElement('div')
      row.className = 'menu-row'
      if (actions.rejoin) {
        row.append(button('Rejoin the match', actions.rejoin))
      }
      row.append(button('Download my replay', actions.replay), button('Leave the match', actions.leave))
      open([title, text, row])
    },
    hide() {
      panel.hidden = true
    },
  }
  return menu
}
