#!/usr/bin/env node
//
// CI's check that the texture encoder works on the runner: compares a fresh
// `npm run assets:textures -- --out <dir>` with what is shipped in
// public/textures — the same files, KTX2, about the same size (the encoder is
// multithreaded, so not byte for byte).
//
//   node scripts/check-texture-encode.mjs <dir>

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { KTX2_IDENTIFIER } from './optimize-models.mjs'

const fresh = resolve(process.argv[2] ?? '')
const shipped = resolve(import.meta.dirname, '../public/textures')
const names = (dir) => readdirSync(dir).filter((name) => name.endsWith('.ktx2')).sort()

const problems = []
if (names(fresh).join() !== names(shipped).join()) {
  problems.push(`encoded ${names(fresh).join(', ') || 'nothing'}, but public/textures holds ${names(shipped).join(', ')}`)
}
for (const name of names(fresh)) {
  if (!readFileSync(join(fresh, name)).subarray(0, 12).equals(KTX2_IDENTIFIER)) {
    problems.push(`${name} is not a KTX2 file`)
    continue
  }
  const now = statSync(join(fresh, name)).size
  const was = statSync(join(shipped, name)).size
  if (Math.abs(now - was) > was * 0.1) {
    problems.push(`${name} is ${now} bytes now and ${was} shipped: rerun \`npm run assets:textures\` and commit the result`)
  }
  console.log(`ok ${name}: ${now} bytes (shipped ${was})`)
}
if (problems.length > 0) {
  console.error(problems.map((problem) => `FAIL ${problem}`).join('\n'))
  process.exit(1)
}
