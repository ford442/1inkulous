/**
 * Indexed reads that fail loudly. With `noUncheckedIndexedAccess` every
 * `array[i]` is `T | undefined`; a test that quietly read `undefined` would
 * compare `NaN`s and pass or fail for the wrong reason, so these throw
 * instead, naming the index.
 */

/** `array[index]`, or a thrown error if there is nothing there. */
export function nth<T>(array: ArrayLike<T>, index: number): T {
  const value = array[index]
  if (value === undefined) {
    throw new RangeError(`index ${index} is out of range (length ${array.length})`)
  }
  return value
}

/** The only element of `array`, or a thrown error if it holds anything else. */
export function only<T>(array: ArrayLike<T>): T {
  if (array.length !== 1) throw new RangeError(`expected exactly one element, found ${array.length}`)
  return nth(array, 0)
}

/** The last element of `array`, or a thrown error if it is empty. */
export function last<T>(array: ArrayLike<T>): T {
  return nth(array, array.length - 1)
}

/** Three consecutive elements from `start`, e.g. a position out of a packed float buffer. */
export function triple(array: ArrayLike<number>, start = 0): [number, number, number] {
  return [nth(array, start), nth(array, start + 1), nth(array, start + 2)]
}

/** `value`, or a thrown error if it is `undefined` or `null`. */
export function defined<T>(value: T | null | undefined, what = 'value'): T {
  if (value === undefined || value === null) throw new TypeError(`${what} is ${value}`)
  return value
}
