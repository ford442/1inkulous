//
// Reads the flat C ABI out of cpp/include/1inkulous/core_abi.h and renders the
// TypeScript declaration of it. core_abi.h is the one place the ABI is written:
// src/wasm/core-abi.d.ts is generated from it (`npm run gen:abi`) and
// `npm run test:abi` fails when the two have drifted apart.
//
// The header is plain C: one declaration per `;`, scalar and pointer types only,
// and the `//` block directly above a declaration documents it. This parser
// supports exactly that and refuses anything else, so a type it does not know
// is an error here rather than a quietly wrong `number` in the typings.

import { readFileSync } from 'node:fs'

export const HEADER = 'cpp/include/1inkulous/core_abi.h'
export const GENERATED = 'src/wasm/core-abi.d.ts'
export const LIMITS = 'src/wasm/core-limits.ts'

/**
 * Ceilings the TypeScript side sizes buffers from. Each is a `constexpr
 * std::int32_t` in a public header; the generated module is the only copy.
 * `alias` is the renderer's instance-buffer name for the same number.
 */
export const CEILINGS = [
  {
    header: 'cpp/include/1inkulous/followers.hpp',
    symbol: 'kMaxFollowers',
    name: 'MAX_FOLLOWERS',
    alias: 'MAX_FOLLOWER_INSTANCES',
  },
  {
    header: 'cpp/include/1inkulous/huts.hpp',
    symbol: 'kMaxHuts',
    name: 'MAX_HUTS',
    alias: 'MAX_HUT_INSTANCES',
  },
  {
    header: 'cpp/include/1inkulous/trees.hpp',
    symbol: 'kMaxTrees',
    name: 'MAX_TREES',
    alias: 'MAX_TREE_INSTANCES',
  },
  {
    header: 'cpp/include/1inkulous/boats.hpp',
    symbol: 'kMaxBoats',
    name: 'MAX_BOATS',
    alias: 'MAX_BOAT_INSTANCES',
  },
  {
    header: 'cpp/include/1inkulous/tribes.hpp',
    symbol: 'kMaxTribes',
    name: 'MAX_TRIBES',
  },
  {
    header: 'cpp/include/1inkulous/events.hpp',
    symbol: 'kMaxStepEvents',
    name: 'MAX_STEP_EVENTS',
  },
  {
    header: 'cpp/include/1inkulous/events.hpp',
    symbol: 'kStepEventFloats',
    name: 'STEP_EVENT_FLOATS',
  },
]

const root = new URL('../', import.meta.url)
export const read = (path) => readFileSync(new URL(path, root), 'utf8')

/** C type -> what the value is on the JavaScript side. */
const SCALARS = new Set(['int', 'double', 'float'])

/** `core_nav_alloc` -> `nav_alloc`, and `planet_radius` -> `planetRadius`. */
const camel = (name) => name.replace(/_(\w)/g, (_, c) => c.toUpperCase())

function jsType(cType, where) {
  const type = cType.replace(/\bconst\b/g, '').replace(/\s+/g, ' ').trim()
  if (type === 'void') return 'void'
  if (SCALARS.has(type)) return 'number'
  // Every pointer crosses the boundary as a byte offset into linear memory.
  if (/^(int|float|char) ?\*$/.test(type)) return 'Ptr'
  throw new Error(`${HEADER}: ${where}: no TypeScript type for C type "${cType.trim()}"`)
}

/**
 * Every function the header declares, in order:
 * `{ name, returns, params: [{ name, type }], doc }`, where `doc` is the comment
 * block immediately above it (empty when there is none).
 */
export function parseHeader(source = read(HEADER)) {
  const functions = []
  let comment = []
  let pending = null

  for (const line of source.split('\n')) {
    const trimmed = line.trim()

    if (pending !== null) {
      pending.text += ` ${trimmed}`
      if (trimmed.includes(';')) {
        functions.push(declaration(pending.text, pending.doc))
        pending = null
      }
      continue
    }

    if (trimmed.startsWith('//')) {
      comment.push(trimmed.replace(/^\/\/ ?/, ''))
      continue
    }

    if (/^[A-Za-z_][\w\s*]*\bcore_\w+\s*\(/.test(trimmed)) {
      const doc = comment.join('\n').trim()
      comment = []
      if (trimmed.includes(';')) functions.push(declaration(trimmed, doc))
      else pending = { text: trimmed, doc }
      continue
    }

    // A blank line, a directive, `extern "C" {`: the comment above belonged to
    // something else.
    comment = []
  }
  if (pending !== null) throw new Error(`${HEADER}: unterminated declaration: ${pending.text}`)
  return functions
}

function declaration(text, doc) {
  const match = /^([A-Za-z_][\w\s*]*?)\b(core_\w+)\s*\(([^)]*)\)\s*;/.exec(text)
  if (!match) throw new Error(`${HEADER}: cannot parse declaration: ${text}`)
  const [, returnType, name, list] = match
  const params = []
  const trimmed = list.trim()
  if (trimmed !== '' && trimmed !== 'void') {
    for (const part of trimmed.split(',')) {
      const parameter = /^(.*?)([A-Za-z_]\w*)$/.exec(part.trim())
      if (!parameter?.[1]?.trim()) {
        throw new Error(`${HEADER}: ${name}: unnamed or unparsable parameter "${part.trim()}"`)
      }
      params.push({ name: camel(parameter[2]), type: jsType(parameter[1], `${name}(${part.trim()})`) })
    }
  }
  return { name, returns: jsType(returnType, name), params, doc }
}

function jsdoc(doc, indent) {
  if (doc === '') return ''
  const lines = doc.replace(/\*\//g, '* /').split('\n')
  if (lines.length === 1) return `${indent}/** ${lines[0]} */\n`
  return `${indent}/**\n${lines.map((line) => `${indent} * ${line}`.trimEnd()).join('\n')}\n${indent} */\n`
}

/** `{ header, symbol, name, alias?, value }` for every ceiling, read from the headers. */
export function parseCeilings() {
  return CEILINGS.map((ceiling) => {
    const source = read(ceiling.header)
    const match = new RegExp(
      `constexpr\\s+std::int32_t\\s+${ceiling.symbol}\\s*=\\s*(\\d+)\\s*;`,
    ).exec(source)
    if (!match) {
      throw new Error(`${ceiling.header}: ${ceiling.symbol} is not a constexpr std::int32_t`)
    }
    return { ...ceiling, value: Number(match[1]) }
  })
}

/** The text of src/wasm/core-limits.ts. */
export function renderLimits(ceilings = parseCeilings()) {
  const headers = [...new Set(ceilings.map((ceiling) => ceiling.header))]
  let out = `// GENERATED by scripts/gen-abi.mjs from the C++ ceilings — do not edit.
// ${headers.join('\n// ')}
// Change the constexpr and run \`npm run gen:abi\`; \`npm run test:abi\` fails
// while this file and the headers disagree.

`
  for (const ceiling of ceilings) {
    out += `/** ${ceiling.symbol} in ${ceiling.header}. */\n`
    out += `export const ${ceiling.name} = ${ceiling.value}\n`
    if (ceiling.alias) {
      out += `/** The same ceiling as ${ceiling.name}: the renderer sizes its instance buffer from it. */\n`
      out += `export const ${ceiling.alias} = ${ceiling.name}\n`
    }
    out += '\n'
  }
  return out
}

/** The text of src/wasm/core-abi.d.ts. */
export function render(functions = parseHeader()) {
  let out = `// GENERATED by scripts/gen-abi.mjs from ${HEADER} — do not edit.
// Change the C declaration and run \`npm run gen:abi\`; \`npm run test:abi\` fails
// while this file and the header disagree.
//
// Each member is an exported C function, called as \`module._core_*\`. Use the
// wrapper in src/sim/simulation.ts rather than reaching for these directly.

/**
 * A byte offset into the module's linear memory. Every pointer the C ABI returns
 * or takes is one: read it through HEAPU8 / HEAP32 / HEAPF32 / HEAPF64 (see
 * CoreModule in core.d.ts), and re-read it after anything that can grow memory.
 */
export type Ptr = number

export type CoreExports = {
`
  for (const fn of functions) {
    out += jsdoc(fn.doc, '  ')
    const params = fn.params.map((p) => `${p.name}: ${p.type}`)
    const inline = `  _${fn.name}: (${params.join(', ')}) => ${fn.returns}`
    if (inline.length <= 100) {
      out += `${inline}\n`
    } else {
      out += `  _${fn.name}: (\n${params.map((p) => `    ${p},`).join('\n')}\n  ) => ${fn.returns}\n`
    }
  }
  return `${out}}\n`
}
