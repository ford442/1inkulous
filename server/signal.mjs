/**
 * The signalling relay: `node server/signal.mjs [--port 8787]`.
 *
 * Two browsers need each other's session description and network candidates
 * before WebRTC can join them; this hands those across and nothing else. A
 * room is a short code: whoever creates it is member 0, up to three more join
 * by the code, and each member can send a `signal` to another by id. The
 * relay forwards only an SDP offer or answer or an ICE candidate, copied field
 * by field, so no game data — commands, frames, hashes — ever passes through
 * it: the match runs on the data channels the peers open between themselves.
 *
 *   → { type: 'create' }                    ← { type: 'room', room, you, peers: [] }
 *   → { type: 'join', room }                ← { type: 'room', room, you, peers } | { type: 'error', reason }
 *   → { type: 'lock', pass? }     (the creator: no one else may join…)
 *   → { type: 'join', room, pass } (…but a player of that match coming back to it)
 *   → { type: 'signal', to, description | candidate }
 *                                           ← { type: 'signal', from, description | candidate }
 *   ← { type: 'peer', id }  someone joined  ← { type: 'gone', id }  someone left
 */
import { randomInt } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { WebSocket, WebSocketServer } from 'ws'

/** As many as a world has tribes. */
const ROOM_SIZE = 4
/**
 * A player coming back may be here before the socket of the page it left is
 * known to be dead, so a match under way may hold that many again.
 */
const RETURNING_SIZE = 2 * ROOM_SIZE
/** What a match's players show to come back: long enough not to be guessed. */
const isPass = (value) => typeof value === 'string' && value.length >= 16 && value.length <= 64
/** An SDP with every codec line is a few KiB; nothing here needs more. */
const MAX_MESSAGE_BYTES = 16 * 1024
/** No 0/O or 1/I: a code is read out loud. */
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const HEARTBEAT_MS = 30_000

const text = (value, max) => typeof value === 'string' && value.length <= max
const optional = (value, test) => value === undefined || value === null || test(value)

/** An offer or answer, and nothing that rode along with it. */
function description(value) {
  if (!value || (value.type !== 'offer' && value.type !== 'answer') || !text(value.sdp, MAX_MESSAGE_BYTES)) return null
  return { type: value.type, sdp: value.sdp }
}

/** An ICE candidate (null: no more of them), and nothing that rode along with it. */
function candidate(value) {
  if (value === null) return null
  if (!value || !text(value.candidate, 1024)) return undefined
  if (!optional(value.sdpMid, (mid) => text(mid, 64))) return undefined
  if (!optional(value.sdpMLineIndex, Number.isInteger)) return undefined
  if (!optional(value.usernameFragment, (frag) => text(frag, 256))) return undefined
  return {
    candidate: value.candidate,
    sdpMid: value.sdpMid ?? null,
    sdpMLineIndex: value.sdpMLineIndex ?? null,
    usernameFragment: value.usernameFragment ?? null,
  }
}

export function startSignal({ port = 8787, host = undefined, log = console.log } = {}) {
  /** code → { members: Map<id, socket>, next id, locked, pass } */
  const rooms = new Map()
  const server = new WebSocketServer({ port, host, maxPayload: MAX_MESSAGE_BYTES })
  const send = (socket, message) => socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify(message))
  const freshCode = () => {
    for (;;) {
      const code = Array.from({ length: 5 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('')
      if (!rooms.has(code)) return code
    }
  }

  server.on('connection', (socket) => {
    let room = null
    let you = -1
    socket.alive = true
    socket.on('pong', () => (socket.alive = true))
    socket.on('error', () => socket.terminate())
    const enter = (code, entry) => {
      room = entry
      you = entry.next++
      const peers = [...entry.members.keys()]
      for (const other of entry.members.values()) send(other, { type: 'peer', id: you })
      entry.members.set(you, socket)
      rooms.set(code, entry)
      send(socket, { type: 'room', room: code, you, peers })
    }
    socket.on('message', (data, binary) => {
      let message
      try {
        message = binary ? null : JSON.parse(String(data))
      } catch {
        message = null
      }
      if (!message || typeof message !== 'object') return send(socket, { type: 'error', reason: 'not a message' })
      if (message.type === 'create' && !room) return enter(freshCode(), { members: new Map(), next: 0, locked: false, pass: null })
      if (message.type === 'join' && !room) {
        const code = typeof message.room === 'string' ? message.room.trim().toUpperCase() : ''
        const entry = rooms.get(code)
        if (!entry) return send(socket, { type: 'error', reason: `there is no room ${code}` })
        const back = entry.locked && entry.pass !== null && message.pass === entry.pass
        if (entry.locked && !back) return send(socket, { type: 'error', reason: `the match in room ${code} has started` })
        if (entry.members.size >= (back ? RETURNING_SIZE : ROOM_SIZE)) return send(socket, { type: 'error', reason: `room ${code} is full` })
        return enter(code, entry)
      }
      if (message.type === 'lock' && room && you === 0) {
        room.locked = true
        room.pass = isPass(message.pass) ? message.pass : null
        return
      }
      if (message.type === 'signal' && room) {
        const target = room.members.get(message.to)
        if (!target || message.to === you) return
        const relayed = { type: 'signal', from: you }
        if ('description' in message) {
          const sdp = description(message.description)
          if (!sdp) return send(socket, { type: 'error', reason: 'not a session description' })
          relayed.description = sdp
        } else {
          const ice = candidate(message.candidate)
          if (ice === undefined) return send(socket, { type: 'error', reason: 'not an ICE candidate' })
          relayed.candidate = ice
        }
        return send(target, relayed)
      }
      send(socket, { type: 'error', reason: `unexpected ${String(message.type)}` })
    })
    socket.on('close', () => {
      if (!room) return
      room.members.delete(you)
      for (const other of room.members.values()) send(other, { type: 'gone', id: you })
      for (const [code, entry] of rooms) if (entry === room && entry.members.size === 0) rooms.delete(code)
    })
  })

  // A socket whose browser vanished without closing it would hold its room open.
  const heartbeat = setInterval(() => {
    for (const socket of server.clients) {
      if (!socket.alive) socket.terminate()
      socket.alive = false
      socket.ping()
    }
  }, HEARTBEAT_MS)
  server.on('close', () => clearInterval(heartbeat))

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.once('listening', () => {
      const bound = server.address().port
      log(`[signal] relaying SDP and ICE on ws://${host ?? 'localhost'}:${bound}`)
      const close = () =>
        new Promise((done) => {
          for (const socket of server.clients) socket.terminate()
          server.close(() => done())
        })
      resolve({ port: bound, rooms, close })
    })
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const at = process.argv.indexOf('--port')
  const port = Number(at >= 0 ? process.argv[at + 1] : (process.env.PORT ?? 8787))
  await startSignal({ port, host: process.env.HOST })
}
