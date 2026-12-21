#!/usr/bin/env node
//
// The C ABI is declared once, in core_abi.h. The TypeScript side of it,
// src/wasm/core-abi.d.ts, is generated from that header (`npm run gen:abi`), so
// this is the drift guard for the two places the header is still mirrored by
// hand — it needs no Emscripten and no built core:
//
//   - the generated typings are exactly what the header produces now, so a
//     header edit that nobody regenerated fails here;
//   - the generated catalog files (cpp/include/1inkulous/catalog.gen.hpp and
//     src/sim/catalog.gen.ts) are exactly what content/catalog.json produces,
//     and no header or module declares the spells, roles or hut kinds again;
//   - every `core_*` function the header declares is defined and exported in
//     core_abi.cpp or a core_abi_*.cpp beside it, and every export is declared, so a typed member is not a
//     promise the built module cannot keep.
//
// Run: npm run test:abi

import { readdirSync, readFileSync } from 'node:fs'
import { GENERATED, HEADER, LIMITS, parseCeilings, parseHeader, read, render, renderLimits } from './abi-header.mjs'
import { CATALOG, outputs as catalogOutputs } from './catalog.mjs'

const SHIM_DIR = 'cpp/src'
// core_abi.cpp and the per-domain core_abi_*.cpp beside it.
const SHIM_FILES = readdirSync(new URL(`../${SHIM_DIR}/`, import.meta.url))
  .filter((name) => /^core_abi(_\w+)?\.cpp$/.test(name))
  .sort()
  .map((name) => `${SHIM_DIR}/${name}`)
const SHIMS = `${SHIM_DIR}/core_abi*.cpp`

/** Source with comments removed, so a function named in prose is not a definition. */
const withoutComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')

/** Names defined with INKULOUS_EXPORT in the shims — what the module really exports. */
function exportedNames() {
  const names = new Set()
  for (const file of SHIM_FILES) {
    for (const [, name] of withoutComments(read(file)).matchAll(/INKULOUS_EXPORT\b[^;{(]*?\b(core_\w+)\s*\(/g)) {
      names.add(name)
    }
  }
  return names
}

const functions = parseHeader()
const declared = new Set(functions.map((fn) => fn.name))
const exported = exportedNames()

const problems = []

const onDisk = readFileSync(new URL(`../${GENERATED}`, import.meta.url), 'utf8')
if (onDisk !== render(functions)) {
  problems.push(`${GENERATED} is not what ${HEADER} produces: run \`npm run gen:abi\``)
}

const limitsOnDisk = readFileSync(new URL(`../${LIMITS}`, import.meta.url), 'utf8')
if (limitsOnDisk !== renderLimits()) {
  problems.push(`${LIMITS} is not what the C++ ceilings produce: run \`npm run gen:abi\``)
}

// The catalog is the one place the spells, roles and hut kinds are written;
// both generated files are what it produces now.
const catalogFiles = catalogOutputs()
for (const { path, wanted } of catalogFiles) {
  const have = (() => {
    try {
      return readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
    } catch {
      return null
    }
  })()
  if (have !== wanted) {
    problems.push(`${path} is not what ${CATALOG} produces: run \`npm run gen:catalog\``)
  }
}

// ...and nothing else declares them again. A second `enum class Spell`, a
// second table, or a hand-kept id object is a copy that can drift from the file.
const handCopies = [
  {
    files: ['cpp/include/1inkulous/followers.hpp', 'cpp/include/1inkulous/huts.hpp', 'cpp/include/1inkulous/shaman.hpp'],
    pattern: /\benum class (Spell|Role|HutKind)\b|\b(kSpellRules|kRoleStats|kHutRules)\s*\[[^\]]*\]\s*=/,
    what: 'declares an enum or rule table the catalog generates',
  },
  {
    files: ['src/sim/spell.ts', 'src/sim/role.ts', 'src/sim/hutSite.ts', 'src/world/schema.ts', 'src/game/shaman.ts'],
    pattern: /export const (Spell|Role|HutKind)\s*=\s*\{|\[\s*'landBridge'\s*,|\[\s*'dwelling'\s*,/,
    what: 'writes out the catalog by hand; import it from src/sim/catalog.gen.ts',
  },
]
for (const { files, pattern, what } of handCopies) {
  for (const file of files) {
    if (pattern.test(withoutComments(read(file)))) problems.push(`${file} ${what}`)
  }
}

// The numbers live in the generated module. A second `= 1024` (and its twins)
// would be a copy that can drift from the header again.
const handCopy =
  /\b(MAX_FOLLOWERS|MAX_HUTS|MAX_TREES|MAX_TRIBES|MAX_STEP_EVENTS|MAX_FOLLOWER_INSTANCES|MAX_HUT_INSTANCES|MAX_TREE_INSTANCES)\s*=\s*\d+/
for (const file of [
  'src/sim/protocol.ts',
  'src/engine/renderer.ts',
  'src/world/schema.ts',
  'src/game/followers.ts',
  'src/game/trees.ts',
  'scripts/test-memory.ts',
]) {
  if (handCopy.test(read(file))) {
    problems.push(`${file} hard-codes a ceiling; import it from ${LIMITS}`)
  }
}

for (const name of declared) {
  if (!exported.has(name)) {
    problems.push(`${name} is declared in ${HEADER} but ${SHIMS} does not define it with INKULOUS_EXPORT`)
  }
}
for (const name of exported) {
  if (!declared.has(name)) {
    problems.push(`${name} is exported by ${SHIMS} but not declared in ${HEADER}`)
  }
}
if (declared.size !== functions.length) {
  const seen = new Set()
  for (const { name } of functions) {
    if (seen.has(name)) problems.push(`${name} is declared twice in ${HEADER}`)
    seen.add(name)
  }
}

// A parser that quietly finds nothing would pass everything above.
if (declared.size < 10) {
  problems.push(`only ${declared.size} declarations parsed out of ${HEADER}; the check itself is broken`)
}

if (problems.length > 0) {
  console.error('C ABI drift:\n')
  for (const problem of problems) console.error(`  FAIL ${problem}`)
  console.error(`\n${problems.length} problem(s).`)
  process.exit(1)
}

const ceilings = parseCeilings()
console.log(
  `ok  ${declared.size} core_* functions: ${HEADER}, ${GENERATED} and ${SHIMS} agree; ` +
    `${ceilings.length} ceilings in ${LIMITS}; ${catalogFiles.map((f) => f.path).join(' and ')} match ${CATALOG}`,
)
