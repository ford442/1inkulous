// The renderer and the page's boot are each a small orchestrator over a folder
// of modules (src/engine/passes/, src/app/). Tests that assert on how they are
// wired read the orchestrator and its folder together, so a pass or a boot step
// moving between files does not change what is being checked.

import { readdirSync, readFileSync } from 'node:fs'

const text = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

const folder = (dir: string) =>
  readdirSync(new URL(`../${dir}/`, import.meta.url))
    .filter((name) => name.endsWith('.ts'))
    .sort()
    .map((name) => text(`${dir}/${name}`))

/** src/engine/renderer.ts and every pass beside it. */
export const rendererSource = () => [text('src/engine/renderer.ts'), ...folder('src/engine/passes')].join('\n')

/** src/main.ts and the boot and flag modules it is split into. */
export const mainSource = () => [text('src/main.ts'), ...folder('src/app')].join('\n')
