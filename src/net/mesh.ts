import type { SignalClient, SignalPayload } from './signal'

/**
 * Every member of a room joined to every other by WebRTC: one
 * RTCPeerConnection per pair, each with two data channels, both reliable and
 * ordered (the default) and negotiated up front so neither side waits for the
 * other to announce them:
 *
 *   lobby (id 0)  JSON text: who is here, the plan for the match, the go
 *   game  (id 1)  binary: lockstep frames, hashes and pings, byte for byte as
 *                 the host wrote them (see src/sim/lockstep.ts)
 *
 * The newcomer offers to everyone already in the room and they answer, so two
 * offers never cross. Candidates that arrive before the offer they belong to
 * wait for it.
 */

const LOBBY_CHANNEL = 0
const GAME_CHANNEL = 1

export type MeshHandlers = {
  /** Both channels to `id` are open. */
  open?: ((id: number) => void) | undefined
  /** The link to `id` is gone for good: a channel closed, or ICE failed. */
  closed?: ((id: number) => void) | undefined
  lobby?: ((from: number, message: unknown) => void) | undefined
  game?: ((from: number, bytes: ArrayBuffer) => void) | undefined
}

export type Mesh = {
  readonly you: number
  /** Members with both channels open. */
  readonly links: ReadonlySet<number>
  /** Offers a link to `id`: the newcomer's side. */
  connect: (id: number) => void
  sendLobby: (to: number, message: unknown) => void
  sendGame: (to: number, bytes: ArrayBuffer) => void
  /** Ends the link to one member: what a page does to a member it left behind. */
  drop: (id: number) => void
  close: () => void
  handlers: MeshHandlers
}

type Link = {
  readonly pc: RTCPeerConnection
  readonly lobby: RTCDataChannel
  readonly game: RTCDataChannel
  /** Candidates that came before the description they go with. */
  pending: RTCIceCandidateInit[]
  described: boolean
  open: boolean
  closed: boolean
}

export function createMesh(signal: SignalClient, iceServers: readonly RTCIceServer[]): Mesh {
  const you = signal.info.you
  const links = new Map<number, Link>()
  const open = new Set<number>()
  const handlers: MeshHandlers = {}

  const close = (id: number) => {
    const link = links.get(id)
    if (!link || link.closed) return
    link.closed = true
    open.delete(id)
    link.lobby.close()
    link.game.close()
    link.pc.close()
    handlers.closed?.(id)
  }

  const link = (id: number): Link => {
    const existing = links.get(id)
    if (existing) return existing
    const pc = new RTCPeerConnection({ iceServers: [...iceServers] })
    const lobby = pc.createDataChannel('lobby', { negotiated: true, id: LOBBY_CHANNEL })
    const game = pc.createDataChannel('game', { negotiated: true, id: GAME_CHANNEL })
    game.binaryType = 'arraybuffer'
    const made: Link = { pc, lobby, game, pending: [], described: false, open: false, closed: false }
    links.set(id, made)
    const opened = () => {
      if (!made.open && !made.closed && lobby.readyState === 'open' && game.readyState === 'open') {
        made.open = true
        open.add(id)
        handlers.open?.(id)
      }
    }
    lobby.onopen = opened
    game.onopen = opened
    lobby.onclose = () => close(id)
    game.onclose = () => close(id)
    lobby.onmessage = (event) => {
      let message: unknown
      try {
        message = JSON.parse(String(event.data))
      } catch {
        return
      }
      handlers.lobby?.(id, message)
    }
    game.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) handlers.game?.(id, event.data)
    }
    pc.onicecandidate = (event) => signal.send(id, { candidate: event.candidate ? event.candidate.toJSON() : null })
    pc.onconnectionstatechange = () => {
      // 'disconnected' can come back; 'failed' and 'closed' do not.
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') close(id)
    }
    return made
  }

  const described = async (made: Link) => {
    made.described = true
    for (const candidate of made.pending.splice(0)) {
      await made.pc.addIceCandidate(candidate)
    }
  }

  const receive = async (from: number, payload: SignalPayload) => {
    if ('description' in payload) {
      const description = payload.description
      if (description.type === 'offer') {
        const made = link(from)
        await made.pc.setRemoteDescription(description)
        await described(made)
        await made.pc.setLocalDescription(await made.pc.createAnswer())
        signal.send(from, { description: made.pc.localDescription!.toJSON() as RTCSessionDescriptionInit })
      } else {
        const made = links.get(from)
        if (!made) return
        await made.pc.setRemoteDescription(description)
        await described(made)
      }
      return
    }
    const made = links.get(from) ?? link(from)
    // null: the other side has no more candidates.
    const candidate = payload.candidate ?? { candidate: '' }
    if (made.described) await made.pc.addIceCandidate(candidate)
    else made.pending.push(candidate)
  }

  signal.handlers.signal = (from, payload) => {
    receive(from, payload).catch((error: unknown) => console.warn(`[mesh] signalling with ${from} failed`, error))
  }

  return {
    you,
    links: open,
    connect(id) {
      if (links.has(id)) return
      const made = link(id)
      void (async () => {
        await made.pc.setLocalDescription(await made.pc.createOffer())
        signal.send(id, { description: made.pc.localDescription!.toJSON() as RTCSessionDescriptionInit })
      })().catch((error: unknown) => console.warn(`[mesh] offering to ${id} failed`, error))
    },
    sendLobby(to, message) {
      const made = links.get(to)
      if (made?.open && made.lobby.readyState === 'open') made.lobby.send(JSON.stringify(message))
    },
    sendGame(to, bytes) {
      const made = links.get(to)
      if (made?.open && made.game.readyState === 'open') made.game.send(bytes)
    },
    drop: close,
    close() {
      for (const id of [...links.keys()]) close(id)
    },
    handlers,
  }
}
