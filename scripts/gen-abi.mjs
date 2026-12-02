#!/usr/bin/env node
//
// Regenerates src/wasm/core-abi.d.ts from cpp/include/1inkulous/core_abi.h.
//
//   npm run gen:abi            write it
//   node scripts/gen-abi.mjs --check
//                              exit 1 if the file on disk is not what the header
//                              produces (what `npm run test:abi` does)

import { readFileSync, writeFileSync } from 'node:fs'
import { GENERATED, HEADER, LIMITS, render, renderLimits } from './abi-header.mjs'

const outputs = [
  { path: GENERATED, wanted: render(), from: HEADER },
  { path: LIMITS, wanted: renderLimits(), from: 'the C++ ceilings' },
]

const check = process.argv.includes('--check')
let failed = false
for (const output of outputs) {
  const target = new URL(`../${output.path}`, import.meta.url)
  if (check) {
    const have = (() => {
      try {
        return readFileSync(target, 'utf8')
      } catch {
        return null
      }
    })()
    if (have !== output.wanted) {
      console.error(`${output.path} is out of date with ${output.from}. Run \`npm run gen:abi\`.`)
      failed = true
    } else {
      console.log(`ok  ${output.path} matches ${output.from}`)
    }
  } else {
    writeFileSync(target, output.wanted)
    console.log(`wrote ${output.path} from ${output.from}`)
  }
}
if (failed) process.exit(1)
