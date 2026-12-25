#!/usr/bin/env node
//
// Runs one of the repo's TypeScript scripts in Node: type stripping on, and the
// resolve hook that lets it import extension-less specifiers. package.json calls
// this so the flags are written down once.
//
//   node scripts/run-ts.mjs scripts/test-gpu.ts [args...]

import { spawnSync } from 'node:child_process'

const [file, ...args] = process.argv.slice(2)
if (!file) {
  console.error('usage: node scripts/run-ts.mjs <file.ts|file.mjs> [args...]')
  process.exit(2)
}

// A child process, because `--experimental-strip-types` cannot be switched on
// from inside a running one.
const run = spawnSync(
  process.execPath,
  ['--experimental-strip-types', '--import', new URL('./register-ts.mjs', import.meta.url).href, file, ...args],
  { stdio: 'inherit' },
)
if (run.error) {
  throw run.error
}
// A child killed by a signal has no status; say so the way a shell would.
if (run.signal) {
  process.kill(process.pid, run.signal)
}
process.exit(run.status ?? 1)
