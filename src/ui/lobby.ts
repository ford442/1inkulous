import {
  defaultTribes,
  openLobby,
  openRejoin,
  playableTribes,
  type AgreedMatch,
  type Lobby,
  type LobbyOptions,
  type RejoinOptions,
  type WorldRef,
} from '../net/lobby'
import type { Scenario } from '../world/schema'

/**
 * The lobby's panel: make a room and say who plays which tribe, or join one
 * by its code. Plain DOM over the canvas, as the world menu is; the protocol
 * (src/net/lobby.ts) does the work.
 *
 * Resolves with the agreed match, or null when the player walks away to play
 * alone.
 */

export type LobbyPanelOptions = Omit<LobbyOptions, 'room'> & {
  /** The host: the world it offers, already built from its own files. */
  readonly offer: { readonly world: WorldRef; readonly scenario: Scenario; readonly seed: number } | null
  /** A joiner: the code it came with, if any. */
  readonly code: string | null
  readonly parent?: HTMLElement
}

/** What a joiner's code box takes: five letters and digits, as the relay deals them. */
export function cleanCode(text: string): string {
  return text.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8)
}

/** The line that names a member in the host's list. Pure. */
export function memberLabel(index: number, you: boolean, core: string | null): string {
  const who = you ? 'You (host)' : `Player ${index + 1}`
  return core === null || you ? who : `${who} · core ${core}`
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = ''): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag)
  if (text) made.textContent = text
  if (className) made.className = className
  return made
}

function button(label: string, onClick: () => void): HTMLButtonElement {
  const made = element('button', label)
  made.type = 'button'
  made.addEventListener('click', () => {
    made.blur()
    onClick()
  })
  return made
}

export function runLobbyPanel(options: LobbyPanelOptions): Promise<AgreedMatch | null> {
  const panel = element('div', '', 'menu lobby')
  panel.setAttribute('role', 'dialog')
  ;(options.parent ?? document.body).append(panel)
  const status = element('p', '', 'lobby-status')
  status.setAttribute('role', 'status')

  return new Promise((resolve) => {
    let lobby: Lobby | null = null
    const done = (match: AgreedMatch | null) => {
      panel.remove()
      resolve(match)
    }
    const alone = () => {
      lobby?.leave()
      done(null)
    }

    const connect = async (room: string | null) => {
      status.textContent = room === null ? 'Making a room…' : `Joining ${room}…`
      try {
        lobby = await openLobby({ ...options, room })
      } catch (error) {
        status.textContent = `Could not ${room === null ? 'make a room' : `join ${room}`}: ${error instanceof Error ? error.message : String(error)}`
        if (room !== null) askForCode(room)
        return
      }
      const opened = lobby
      opened.onChange = () => draw(opened)
      void opened.agreed.then(done, () => {})
      draw(opened)
    }

    // The host's choices, kept across redraws: member id → tribe.
    const chosen = new Map<number, number>()

    const draw = (open: Lobby) => {
      const title = element('h2', options.offer ? `Multiplayer — ${options.offer.scenario.name}` : 'Multiplayer')
      const code = element('p', '', 'lobby-code')
      code.append('Room code ', element('strong', open.room))
      const children: HTMLElement[] = [title, code]
      if (open.host && options.offer) {
        const offer = options.offer
        const share = new URL(location.href)
        share.search = ''
        share.searchParams.set('join', open.room)
        // The same relay and ICE choice, or the joiner looks for the room elsewhere.
        for (const keep of ['signal', 'stun']) {
          const value = new URLSearchParams(location.search).get(keep)
          if (value !== null) share.searchParams.set(keep, value)
        }
        children.push(element('p', `Others enter the code, or open ${share.href}`, 'hint'))
        const playable = playableTribes(offer.scenario)
        const ids = [open.you, ...open.members.map((member) => member.id)]
        const defaults = defaultTribes(offer.scenario, ids.length) ?? []
        ids.forEach((id, index) => {
          if (!chosen.has(id) || !playable.some((tribe) => tribe.tribe === chosen.get(id))) {
            chosen.set(id, defaults[index] ?? playable[0]?.tribe ?? 0)
          }
        })
        for (const id of [...chosen.keys()]) if (!ids.includes(id)) chosen.delete(id)
        const list = element('ol', '', 'menu-worlds')
        ids.forEach((id, index) => {
          const member = open.members.find((other) => other.id === id) ?? null
          const item = element('li', '', 'lobby-member')
          item.append(element('span', memberLabel(index, id === open.you, member?.core ?? null)))
          const pick = element('select')
          pick.setAttribute('aria-label', `Tribe for ${index === 0 ? 'you' : `player ${index + 1}`}`)
          for (const tribe of playable) {
            const option = element('option', tribe.name)
            option.value = String(tribe.tribe)
            option.selected = chosen.get(id) === tribe.tribe
            pick.append(option)
          }
          pick.addEventListener('change', () => {
            chosen.set(id, Number(pick.value))
            draw(open)
          })
          item.append(' ', pick)
          list.append(item)
        })
        children.push(list)
        const tribes = ids.map((id) => chosen.get(id)!)
        const clash = new Set(tribes).size !== tribes.length
        const tooMany = ids.length > playable.length
        const start = button('Start the match', () => {
          start.disabled = true
          open.start({ world: offer.world, seed: offer.seed, order: ids, tribes }).catch((error: unknown) => {
            status.textContent = error instanceof Error ? error.message : String(error)
            start.disabled = false
          })
        })
        start.disabled = !open.ready || clash || tooMany
        status.textContent = tooMany
          ? `This world has room for ${playable.length} players`
          : clash ? 'Two players have the same tribe'
          : open.members.length === 0 ? `Room ${open.room}: waiting for players`
          : !open.ready ? 'Connecting everyone to everyone…'
          : open.status
        const row = element('div', '', 'menu-row')
        row.append(start, button('Play alone', alone))
        children.push(status, row)
      } else {
        const list = element('ul', '', 'menu-worlds')
        for (const member of open.members) {
          list.append(element('li', member.id === 0 ? 'The host' : `Member ${member.id}`))
        }
        status.textContent = open.status
        const row = element('div', '', 'menu-row')
        row.append(button('Leave', alone))
        children.push(list, status, row)
      }
      panel.replaceChildren(...children)
    }

    const askForCode = (initial: string) => {
      const title = element('h2', 'Join a match')
      const input = element('input', '', 'lobby-input')
      input.value = initial
      input.placeholder = 'Room code'
      input.setAttribute('aria-label', 'Room code')
      input.autocomplete = 'off'
      input.addEventListener('input', () => {
        input.value = cleanCode(input.value)
      })
      const join = button('Join', () => void connect(cleanCode(input.value)))
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') join.click()
      })
      const row = element('div', '', 'menu-row')
      row.append(join, button('Play alone', alone))
      panel.replaceChildren(title, input, status, row)
      input.focus()
    }

    if (options.offer || options.code) {
      const row = element('div', '', 'menu-row')
      row.append(button('Play alone', alone))
      panel.replaceChildren(element('h2', 'Multiplayer'), status, row)
      void connect(options.offer ? null : cleanCode(options.code!))
    } else {
      askForCode('')
    }
  })
}

/**
 * Going back to a match this page's tab was in: tries at once, and again as
 * often as the player likes. `place` is null when the tab has none to go back
 * to. Resolves as the lobby's panel does.
 */
export function runRejoinPanel(
  options: Omit<RejoinOptions, 'place'> & {
    readonly place: RejoinOptions['place'] | null
    readonly room: string
    readonly parent?: HTMLElement
  },
): Promise<AgreedMatch | null> {
  const panel = element('div', '', 'menu lobby')
  panel.setAttribute('role', 'dialog')
  ;(options.parent ?? document.body).append(panel)
  const status = element('p', '', 'lobby-status')
  status.setAttribute('role', 'status')

  return new Promise((resolve) => {
    const done = (match: AgreedMatch | null) => {
      panel.remove()
      resolve(match)
    }
    const row = element('div', '', 'menu-row')
    const alone = button('Play alone', () => done(null))
    const attempt = async () => {
      const { place, room } = options
      if (!place) {
        status.textContent = `This tab was not in the match in room ${room}: only a page that was playing it can come back.`
        row.replaceChildren(alone)
        return
      }
      status.textContent = `Going back to the match in room ${room}…`
      row.replaceChildren()
      try {
        done(await openRejoin({ ...options, place }))
      } catch (error) {
        status.textContent = `Could not rejoin: ${error instanceof Error ? error.message : String(error)}`
        row.replaceChildren(button('Try again', () => void attempt()), alone)
      }
    }
    panel.replaceChildren(element('h2', 'Rejoin the match'), status, row)
    void attempt()
  })
}
