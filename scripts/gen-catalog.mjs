#!/usr/bin/env node
//
// Regenerates the files that carry content/catalog.json into C++ and
// TypeScript: cpp/include/1inkulous/catalog.gen.hpp and src/sim/catalog.gen.ts.
//
//   npm run gen:catalog            write them
//   node scripts/gen-catalog.mjs --check
//                                  exit 1 if either on disk is not what the
//                                  catalog produces (what `npm run test:abi` does)

import { readFileSync, writeFileSync } from 'node:fs'
import { outputs } from './catalog.mjs'

const check = process.argv.includes('--check')
let failed = false
for (const output of outputs()) {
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
      console.error(`${output.path} is out of date with ${output.from}. Run \`npm run gen:catalog\`.`)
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
