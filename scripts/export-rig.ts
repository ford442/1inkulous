/**
 * Writes the rigged, animated pawn out as a .glb: `npm run assets:rig`.
 *
 * It is the source `npm run assets:vat` bakes by default, so an artist can open
 * it, see the skeleton and the six clips the bake expects (idle, walk, chop,
 * pray, fight, death), and model over it.
 *
 *   npm run assets:rig [-- path/to/out.glb]
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { riggedFollowerGlb } from './follower-rig.ts'

const out = resolve(process.argv[2] ?? 'assets/models/follower-rig.glb')
const glb = riggedFollowerGlb()
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, glb)
console.log(`wrote ${out} (${glb.length} bytes)`)
