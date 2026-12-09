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

/** Three consecutive elements from `start`, e.g. a position out of a packed float buffer. */
export function triple(array: ArrayLike<number>, start = 0): [number, number, number] {
  return [nth(array, start), nth(array, start + 1), nth(array, start + 2)]
}
