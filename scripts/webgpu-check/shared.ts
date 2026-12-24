import type { InputSnapshot } from '../../src/input/input'

/** One picture, for the runner to save. */
export type Frame = { name: string; width: number; height: number; rgba: string }

/** An input snapshot with nobody at the controls, but for these keys. */
export const idle = (pressed: string[] = []): InputSnapshot => ({
  keys: new Set(),
  pressed: new Set(pressed),
  pointer: {
    position: null,
    ndc: null,
    delta: { x: 0, y: 0 },
    buttons: { left: false, middle: false, right: false },
    wheel: 0,
    dragging: false,
    dragRect: null,
    drags: [],
    clicks: [],
  },
})

export const base64 = (bytes: Uint8Array) => {
  let out = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(out)
}
