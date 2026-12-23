/**
 * The page's end of the signalling relay (server/signal.mjs): a room by code,
 * and SDP and ICE handed to another member by id. Nothing else goes this way;
 * once two members have a data channel, the relay has done its job.
 */

export type RoomInfo = {
  readonly room: string
  /** This member's id in the room: 0 made it. */
  readonly you: number
  /** Who was already there. */
  readonly peers: readonly number[]
}

export type SignalPayload =
  | { readonly description: RTCSessionDescriptionInit }
  | { readonly candidate: RTCIceCandidateInit | null }

export type SignalHandlers = {
  /** Someone joined the room. */
  peer?: (id: number) => void
  /** Someone's socket to the relay closed. Their data channels may live on. */
  gone?: (id: number) => void
  signal?: (from: number, payload: SignalPayload) => void
  /** The relay itself went away. */
  closed?: () => void
}

export type SignalClient = {
  readonly info: RoomInfo
  send: (to: number, payload: SignalPayload) => void
  /** The room's maker only: no one else may join, but a player of the match who shows `pass`. */
  lock: (pass: string) => void
  close: () => void
  handlers: SignalHandlers
}

type RelayMessage =
  | { type: 'room'; room: string; you: number; peers: number[] }
  | { type: 'error'; reason: string }
  | { type: 'peer'; id: number }
  | { type: 'gone'; id: number }
  | ({ type: 'signal'; from: number } & SignalPayload)

/**
 * Opens a socket to the relay and makes a room (`room` null) or joins one.
 * Rejects with the relay's reason: no such room, full, already started — which
 * a player coming back to the match gets past with its `pass`.
 */
export function openSignal(
  url: string,
  room: string | null,
  pass: string | null = null,
  timeoutMs = 10_000,
): Promise<SignalClient> {
  return new Promise((resolve, reject) => {
    let socket: WebSocket
    try {
      socket = new WebSocket(url)
    } catch (error) {
      reject(new Error(`The signalling relay at ${url} could not be reached: ${String(error)}`))
      return
    }
    let client: SignalClient | null = null
    const handlers: SignalHandlers = {}
    const timer = setTimeout(() => {
      socket.close()
      reject(new Error(`The signalling relay at ${url} did not answer`))
    }, timeoutMs)
    const write = (message: object) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
    }
    socket.onopen = () => write(room === null ? { type: 'create' } : { type: 'join', room, ...(pass === null ? {} : { pass }) })
    socket.onerror = () => {
      if (!client) {
        clearTimeout(timer)
        reject(new Error(`The signalling relay at ${url} could not be reached`))
      }
    }
    socket.onclose = () => {
      clearTimeout(timer)
      if (client) client.handlers.closed?.()
      else reject(new Error(`The signalling relay at ${url} closed the connection`))
    }
    socket.onmessage = (event) => {
      let message: RelayMessage
      try {
        message = JSON.parse(String(event.data)) as RelayMessage
      } catch {
        return
      }
      if (message.type === 'room' && !client) {
        clearTimeout(timer)
        client = {
          info: { room: message.room, you: message.you, peers: message.peers },
          send: (to, payload) => write({ type: 'signal', to, ...payload }),
          lock: (pass) => write({ type: 'lock', pass }),
          close: () => socket.close(),
          handlers,
        }
        resolve(client)
      } else if (message.type === 'error') {
        if (!client) {
          clearTimeout(timer)
          socket.close()
          reject(new Error(message.reason))
        } else {
          console.warn(`[signal] ${message.reason}`)
        }
      } else if (message.type === 'peer') {
        handlers.peer?.(message.id)
      } else if (message.type === 'gone') {
        handlers.gone?.(message.id)
      } else if (message.type === 'signal') {
        const payload: SignalPayload =
          'description' in message ? { description: message.description } : { candidate: message.candidate }
        handlers.signal?.(message.from, payload)
      }
    }
  })
}
