import type { HostToNet, NetToHost } from '../sim/protocol'
import type { Mesh } from './mesh'

/**
 * Joins a match's data channels to its host's `net` port (see HostOptions.
 * lockstep): what the host sends goes to every other peer as it is, or to the
 * one it names; what a peer sends arrives tagged with its place in the match;
 * and a link that closes is that peer gone. A peer that comes back does so as
 * another member of the room, which `readmit` puts in its old place.
 *
 * The host's end of the channel is `port`, to transfer with `init`. Bytes that
 * arrive before the host is listening wait in the port, so no frame is lost
 * between the go and the worker starting.
 */
export type Bridge = {
  readonly port: MessagePort
  /** The room's member in each place; null where the peer is gone. */
  readonly members: readonly (number | null)[]
  /** `member` is `peer` from here on, whoever had the place before. */
  readmit: (peer: number, member: number) => void
  dispose: () => void
}

/**
 * `members` are the room's members by peer index. The host hears at once of
 * any it has no link to, unless this page is itself on its way back: then it
 * is told of them as it starts (`HostOptions.lockstep.returning`).
 */
export function bridgeMesh(mesh: Mesh, members: readonly (number | null)[], returning = false): Bridge {
  const channel = new MessageChannel()
  const ours = channel.port2
  const places = [...members]
  const post = (message: NetToHost, transfer: Transferable[] = []) => ours.postMessage(message, transfer)
  const placeOf = (member: number) => (member === mesh.you ? -1 : places.indexOf(member))

  ours.onmessage = (event: MessageEvent<HostToNet>) => {
    const { type, bytes, to } = event.data
    if (type !== 'send') return
    places.forEach((member, peer) => {
      if (member !== null && member !== mesh.you && (to === undefined || to === peer)) mesh.sendGame(member, bytes)
    })
  }
  const game = mesh.handlers.game
  const closed = mesh.handlers.closed
  mesh.handlers.game = (from, bytes) => {
    const peer = placeOf(from)
    if (peer >= 0) post({ type: 'recv', from: peer, bytes }, [bytes])
    else game?.(from, bytes)
  }
  mesh.handlers.closed = (id) => {
    const peer = placeOf(id)
    if (peer >= 0) {
      places[peer] = null
      post({ type: 'left', peer })
    }
    closed?.(id)
  }
  // A member already gone by the time the match starts is gone to the host too.
  if (!returning) {
    places.forEach((member, peer) => {
      if (member === mesh.you || (member !== null && mesh.links.has(member))) return
      places[peer] = null
      post({ type: 'left', peer })
    })
  }
  return {
    port: channel.port1,
    members: places,
    readmit(peer, member) {
      const before = places[peer]
      if (before === undefined || before === member || before === mesh.you) return
      // Its old page may be gone without its link having noticed yet.
      if (before !== null) mesh.drop(before)
      places[peer] = member
      post({ type: 'joined', peer })
    },
    dispose() {
      mesh.handlers.game = game
      mesh.handlers.closed = closed
      ours.close()
    },
  }
}
