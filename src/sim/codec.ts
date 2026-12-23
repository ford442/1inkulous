import { COMMAND_OPS, COMMAND_SPECS, type ArgSchema, type Command } from './commands'

/**
 * Commands as bytes: what a lockstep frame carries and a binary replay holds.
 *
 * Nothing here knows any command by name. Each one is its code (its place in
 * COMMAND_OPS), its tribe, and its arguments written by the schema in
 * COMMAND_SPECS, so a command added to the table is on the wire with no change
 * to this file. The encoding is lossless — a number goes as an f64 unless the
 * schema says it is an integer, and then it must be one — so a command decoded
 * on a peer gives the core exactly the bits it was given where it was made.
 *
 * Little-endian throughout, as wasm and every browser are. A move order is 29
 * bytes: its code, its tribe and three f64s.
 */

/** Bumped when the byte layout below changes. A peer or replay on another version is refused. */
export const CODEC_VERSION = 1

/** A growable byte buffer with a DataView over it. */
export class ByteWriter {
  private bytes = new Uint8Array(256)
  private view = new DataView(this.bytes.buffer)
  private at = 0

  get length(): number {
    return this.at
  }

  private room(count: number) {
    if (this.at + count <= this.bytes.length) {
      return
    }
    let size = this.bytes.length * 2
    while (size < this.at + count) size *= 2
    const grown = new Uint8Array(size)
    grown.set(this.bytes.subarray(0, this.at))
    this.bytes = grown
    this.view = new DataView(grown.buffer)
  }

  u8(value: number) {
    this.room(1)
    this.view.setUint8(this.at, value)
    this.at += 1
  }

  u32(value: number) {
    this.room(4)
    this.view.setUint32(this.at, value >>> 0, true)
    this.at += 4
  }

  f64(value: number) {
    this.room(8)
    this.view.setFloat64(this.at, value, true)
    this.at += 8
  }

  /** A non-negative safe integer, seven bits a byte. */
  varuint(value: number) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`${value} is not a non-negative integer`)
    }
    let rest = value
    while (rest >= 0x80) {
      this.u8((rest % 0x80) | 0x80)
      rest = Math.floor(rest / 0x80)
    }
    this.u8(rest)
  }

  /** Any safe integer, zigzagged so small negatives (-1, "none") stay one byte. */
  varint(value: number) {
    if (!Number.isSafeInteger(value)) {
      throw new RangeError(`${value} is not an integer`)
    }
    this.varuint(value >= 0 ? value * 2 : -value * 2 - 1)
  }

  raw(data: Uint8Array) {
    this.room(data.length)
    this.bytes.set(data, this.at)
    this.at += data.length
  }

  text(value: string) {
    const data = new TextEncoder().encode(value)
    this.varuint(data.length)
    this.raw(data)
  }

  /** A copy of what has been written. */
  finish(): Uint8Array {
    return this.bytes.slice(0, this.at)
  }
}

export class ByteReader {
  private readonly bytes: Uint8Array
  private readonly view: DataView
  private at = 0

  constructor(bytes: Uint8Array) {
    this.bytes = bytes
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }

  get done(): boolean {
    return this.at >= this.bytes.length
  }

  private need(count: number) {
    if (this.at + count > this.bytes.length) {
      throw new RangeError(`truncated: wanted ${count} bytes at ${this.at} of ${this.bytes.length}`)
    }
  }

  u8(): number {
    this.need(1)
    return this.view.getUint8(this.at++)
  }

  u32(): number {
    this.need(4)
    const value = this.view.getUint32(this.at, true)
    this.at += 4
    return value
  }

  f64(): number {
    this.need(8)
    const value = this.view.getFloat64(this.at, true)
    this.at += 8
    return value
  }

  varuint(): number {
    let value = 0
    let scale = 1
    for (;;) {
      const byte = this.u8()
      value += (byte & 0x7f) * scale
      if ((byte & 0x80) === 0) {
        return value
      }
      scale *= 0x80
      if (scale > Number.MAX_SAFE_INTEGER) {
        throw new RangeError('varint too long')
      }
    }
  }

  varint(): number {
    const zigzag = this.varuint()
    return zigzag % 2 === 0 ? zigzag / 2 : -(zigzag + 1) / 2
  }

  raw(count: number): Uint8Array {
    this.need(count)
    const out = this.bytes.slice(this.at, this.at + count)
    this.at += count
    return out
  }

  /** Everything left. */
  rest(): Uint8Array {
    return this.raw(this.bytes.length - this.at)
  }

  text(): string {
    return new TextDecoder().decode(this.raw(this.varuint()))
  }
}

// --- values by schema -----------------------------------------------------------

function typeError(schema: ArgSchema, value: unknown): TypeError {
  return new TypeError(`expected ${JSON.stringify(schema)}, got ${String(value)}`)
}

function number(schema: ArgSchema, value: unknown): number {
  if (typeof value !== 'number') {
    throw typeError(schema, value)
  }
  return value
}

export function writeValue(out: ByteWriter, schema: ArgSchema, value: unknown): void {
  if (typeof schema === 'string') {
    switch (schema) {
      case 'int':
        out.varint(number(schema, value))
        return
      case 'f64':
        out.f64(number(schema, value))
        return
      case 'bool':
        if (typeof value !== 'boolean') throw typeError(schema, value)
        out.u8(value ? 1 : 0)
        return
      case 'vec3': {
        // Any three numbers: an array, or a typed one. Read back as an array.
        const v = value as ArrayLike<unknown> | null
        if (typeof v !== 'object' || v === null || v.length !== 3) throw typeError(schema, value)
        for (let i = 0; i < 3; i += 1) out.f64(number(schema, v[i]))
        return
      }
      case 'f32s':
      case 'i32s': {
        const array = value as Float32Array | Int32Array
        if (!(schema === 'f32s' ? array instanceof Float32Array : array instanceof Int32Array)) {
          throw typeError(schema, value)
        }
        out.varuint(array.length)
        out.raw(new Uint8Array(array.buffer, array.byteOffset, array.byteLength))
        return
      }
    }
  }
  if ('opt' in schema) {
    if (value === undefined) {
      out.u8(0)
    } else {
      out.u8(1)
      writeValue(out, schema.opt, value)
    }
    return
  }
  if ('nullable' in schema) {
    if (value === undefined) {
      out.u8(0)
    } else if (value === null) {
      out.u8(1)
    } else {
      out.u8(2)
      writeValue(out, schema.nullable, value)
    }
    return
  }
  if (typeof value !== 'object' || value === null) {
    throw typeError(schema, value)
  }
  const record = value as Record<string, unknown>
  for (const [field, inner] of Object.entries(schema.struct)) {
    writeValue(out, inner, record[field])
  }
}

/** Absent, for an `opt` or `nullable` left out. */
const ABSENT = Symbol('absent')

export function readValue(input: ByteReader, schema: ArgSchema): unknown {
  if (typeof schema === 'string') {
    switch (schema) {
      case 'int':
        return input.varint()
      case 'f64':
        return input.f64()
      case 'bool':
        return input.u8() !== 0
      case 'vec3':
        return [input.f64(), input.f64(), input.f64()]
      case 'f32s':
      case 'i32s': {
        const length = input.varuint()
        // A fresh, aligned buffer: the bytes may sit at any offset in the frame.
        const bytes = input.raw(length * 4)
        return schema === 'f32s' ? new Float32Array(bytes.buffer) : new Int32Array(bytes.buffer)
      }
    }
  }
  if ('opt' in schema) {
    return input.u8() === 0 ? ABSENT : readValue(input, schema.opt)
  }
  if ('nullable' in schema) {
    const tag = input.u8()
    return tag === 0 ? ABSENT : tag === 1 ? null : readValue(input, schema.nullable)
  }
  const out: Record<string, unknown> = {}
  for (const [field, inner] of Object.entries(schema.struct)) {
    const value = readValue(input, inner)
    if (value !== ABSENT) {
      out[field] = value
    }
  }
  return out
}

// --- commands -------------------------------------------------------------------

/** A command and the tribe it was given for: what a frame carries for each. */
export type TribeCommand = Command & { readonly tribe: number }

const OP_CODES: ReadonlyMap<string, number> = new Map(COMMAND_OPS.map((op, code) => [op, code]))

export function writeCommand(out: ByteWriter, command: TribeCommand): void {
  const code = OP_CODES.get(command.op)
  if (code === undefined) {
    throw new RangeError(`no such command: ${String(command.op)}`)
  }
  out.varuint(code)
  out.varint(command.tribe)
  const schemas: readonly ArgSchema[] = COMMAND_SPECS[command.op].args
  for (const [i, schema] of schemas.entries()) {
    writeValue(out, schema, command.args[i])
  }
}

export function readCommand(input: ByteReader): TribeCommand {
  const code = input.varuint()
  const op = COMMAND_OPS[code]
  if (op === undefined) {
    throw new RangeError(`no command has code ${code}`)
  }
  const tribe = input.varint()
  const schemas: readonly ArgSchema[] = COMMAND_SPECS[op].args
  const args = schemas.map((schema) => readValue(input, schema))
  // Left-out trailing arguments stay left out, so the method's defaults apply
  // just as they did where the command was made.
  while (args.length > 0 && args[args.length - 1] === ABSENT) {
    args.pop()
  }
  return { op, tribe, args: args.map((arg) => (arg === ABSENT ? undefined : arg)) } as unknown as TribeCommand
}

/** One command alone, as bytes: its round trip is what every peer applies. */
export function encodeCommand(command: TribeCommand): Uint8Array {
  const out = new ByteWriter()
  writeCommand(out, command)
  return out.finish()
}

export function decodeCommand(bytes: Uint8Array): TribeCommand {
  const input = new ByteReader(bytes)
  const command = readCommand(input)
  if (!input.done) {
    throw new RangeError('trailing bytes after a command')
  }
  return command
}
