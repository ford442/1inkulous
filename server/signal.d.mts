/** Types for signal.mjs, so the TypeScript tests that start the relay are checked. */
export type SignalServer = {
  /** The port it listens on: the one asked for, or the one the system chose for 0. */
  readonly port: number
  /** Every open room by its code. */
  readonly rooms: ReadonlyMap<string, { readonly members: ReadonlyMap<number, unknown>; readonly locked: boolean }>
  /** Closes every socket and stops listening. */
  close: () => Promise<void>
}

export function startSignal(options?: {
  port?: number
  host?: string
  log?: (message: string) => void
}): Promise<SignalServer>
