import type { HostToNet, NetToHost } from '../sim/protocol'
import type { Mesh } from './mesh'

/**
 * Joins a match's data channels to its host's `net` port (see HostOptions.
 * lockstep): what the host sends goes to every other peer as it is, what a
 * peer sends arrives tagged with its place in the match, and a link that
 * closes is that peer gone. Returns the host's end of the channel, to transfer
 * with `init`. Bytes that arrive before the host is listening wait in the
 * port, so no frame is lost between the go and the worker starting.
 */
export function bridgeMesh(mesh: Mesh, order: readonly number[]): { port: MessagePort; dispose: () => void } {
  const channel = new MessageChannel()
  const ours = channel.port2
  const indexOf = new Map(order.map((member, index) => [member, index]))
  const others = order.filter((member) => member !== mesh.you)
  const post = (message: NetToHost, transfer: Transferable[] = []) => ours.postMessage(message, transfer)

  ours.onmessage = (event: MessageEvent<HostToNet>) => {
    if (event.data.type === 'send') {
      for (const member of others) mesh.sendGame(member, event.data.bytes)
    }
  }
  const game = mesh.handlers.game
  const closed = mesh.handlers.closed
  mesh.handlers.game = (from, bytes) => {
    const peer = indexOf.get(from)
    if (peer !== undefined) post({ type: 'recv', from: peer, bytes }, [bytes])
    else game?.(from, bytes)
  }
  mesh.handlers.closed = (id) => {
    const peer = indexOf.get(id)
    if (peer !== undefined) post({ type: 'left', peer })
    closed?.(id)
  }
  // A member already gone by the time the match starts is gone to the host too.
  for (const member of others) {
    if (!mesh.links.has(member)) post({ type: 'left', peer: indexOf.get(member)! })
  }
  return {
    port: channel.port1,
    dispose() {
      mesh.handlers.game = game
      mesh.handlers.closed = closed
      ours.close()
    },
  }
}
