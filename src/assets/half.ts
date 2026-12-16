/**
 * IEEE half-precision floats as 16-bit patterns, for the vertex-animation
 * texture (`rgba16float`). `Float16Array` is not in every runtime the bake and
 * its tests run on, and the texture's texels are plain bits, so these two
 * conversions are all that is needed.
 */

const scratch = new DataView(new ArrayBuffer(4))

/** The nearest half-precision pattern to `value` (round to nearest even; overflow is infinity). */
export function toHalf(value: number): number {
  scratch.setFloat32(0, value)
  const bits = scratch.getUint32(0)
  const sign = (bits >>> 16) & 0x8000
  const exponent = (bits >>> 23) & 0xff
  const mantissa = bits & 0x7fffff
  if (exponent === 0xff) {
    return sign | 0x7c00 | (mantissa ? 0x200 : 0)
  }
  const unbiased = exponent - 127 + 15
  if (unbiased >= 0x1f) {
    return sign | 0x7c00
  }
  if (unbiased <= 0) {
    if (unbiased < -10) {
      return sign
    }
    // A subnormal half: shift the implicit one in.
    const shifted = (mantissa | 0x800000) >>> (1 - unbiased)
    const rounded = (shifted + 0xfff + ((shifted >>> 13) & 1)) >>> 13
    return sign | rounded
  }
  const rounded = mantissa + 0xfff + ((mantissa >>> 13) & 1)
  if (rounded & 0x800000) {
    // The mantissa carried into the exponent.
    return unbiased + 1 >= 0x1f ? sign | 0x7c00 : sign | ((unbiased + 1) << 10)
  }
  return sign | (unbiased << 10) | (rounded >>> 13)
}

/** The float a half-precision pattern stands for. */
export function fromHalf(bits: number): number {
  const sign = bits & 0x8000 ? -1 : 1
  const exponent = (bits >>> 10) & 0x1f
  const mantissa = bits & 0x3ff
  if (exponent === 0) {
    return sign * mantissa * 2 ** -24
  }
  if (exponent === 0x1f) {
    return mantissa ? NaN : sign * Infinity
  }
  return sign * (1 + mantissa / 1024) * 2 ** (exponent - 15)
}
