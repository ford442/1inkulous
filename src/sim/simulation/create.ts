import createCoreModule, { type CoreModule } from '../../wasm/core.js'
import { aiApi } from './ai'
import { boatApi } from './boats'
import { clockApi } from './clock'
import { compose, type CoreContext } from './context'
import { followerApi } from './followers'
import { hutApi } from './huts'
import { navApi } from './nav'
import { shamanApi } from './shaman'
import type { Simulation, SimulationOptions } from './types'

export async function createSimulation(
  options: SimulationOptions = {},
): Promise<Simulation> {
  let module: CoreModule
  try {
    module = await createCoreModule({
      printErr: (message) => console.error(`[core] ${message}`),
    })
  } catch (cause) {
    throw new Error(
      'Failed to instantiate the WebAssembly simulation core. Run `npm run build:wasm` ' +
        '(requires Emscripten) and reload.',
      { cause },
    )
  }

  const version = module.UTF8ToString(module._core_version_text())
  const encoded = module._core_version()
  // Catches a stale src/wasm/ build against a newer checked-in ABI.
  const expected =
    Number(version.split('.')[0]) * 10000 +
    Number(version.split('.')[1]) * 100 +
    Number(version.split('.')[2])
  if (encoded !== expected) {
    throw new Error(
      `Simulation core reported inconsistent versions (${encoded} vs "${version}").`,
    )
  }

  module._core_init(options.stepMs ?? 0)

  const ctx: CoreContext = {
    module,
    instanceFloats: module._core_follower_instance_floats(),
    hutInstanceFloats: module._core_hut_instance_floats(),
    treeInstanceFloats: module._core_tree_instance_floats(),
    boatInstanceFloats: module._core_boat_instance_floats(),
    nav: { nodeCount: 0 },
  }

  return compose(
    clockApi(ctx, version),
    navApi(ctx),
    followerApi(ctx),
    boatApi(ctx),
    hutApi(ctx),
    shamanApi(ctx),
    aiApi(ctx),
  )
}
