/**
 * Where a match finds its peers: the signalling relay, and the ICE servers
 * WebRTC tries to cross a NAT with.
 *
 * The relay (server/signal.mjs) is `ws(s)://<this host>:8787` unless the build
 * names another (`VITE_SIGNAL_URL`) or the page does (`?signal=`). ICE starts
 * from a public STUN server; a TURN server — for players behind a NAT that
 * STUN cannot open — is configuration, never hosted here:
 *
 *   VITE_TURN_URLS=turn:turn.example.org:3478,turns:turn.example.org:5349
 *   VITE_TURN_USERNAME=…  VITE_TURN_CREDENTIAL=…
 *
 * `?stun=none` drops the public server, for a test on one machine.
 */

export const DEFAULT_SIGNAL_PORT = 8787
export const PUBLIC_STUN: RTCIceServer = { urls: 'stun:stun.l.google.com:19302' }

export type NetConfig = {
  readonly signalUrl: string
  readonly iceServers: readonly RTCIceServer[]
}

type Env = Readonly<Record<string, string | boolean | undefined>>

/** Pure over its inputs, so a test can hold it. */
export function netConfig(params: URLSearchParams, env: Env, page: { protocol: string; hostname: string }): NetConfig {
  const text = (key: string) => {
    const value = env[key]
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
  }
  const scheme = page.protocol === 'https:' ? 'wss:' : 'ws:'
  const signalUrl =
    params.get('signal') ?? text('VITE_SIGNAL_URL') ?? `${scheme}//${page.hostname || 'localhost'}:${DEFAULT_SIGNAL_PORT}`
  const iceServers: RTCIceServer[] = params.get('stun') === 'none' ? [] : [PUBLIC_STUN]
  const turn = text('VITE_TURN_URLS')
  if (turn) {
    const username = text('VITE_TURN_USERNAME')
    const credential = text('VITE_TURN_CREDENTIAL')
    iceServers.push({
      urls: turn.split(',').map((url) => url.trim()).filter(Boolean),
      ...(username ? { username } : {}),
      ...(credential ? { credential } : {}),
    })
  }
  return { signalUrl, iceServers }
}

export function pageNetConfig(): NetConfig {
  return netConfig(new URLSearchParams(location.search), import.meta.env as Env, location)
}
