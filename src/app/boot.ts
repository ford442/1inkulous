import { TERRAIN_TEXTURE_KEYS } from '../assets/manifest'
import type { GameAssets } from '../assets/manager'
import { followerMeshFromAssets, followerVatFromAssets } from '../assets/models'
import { createRenderer } from '../engine/renderer'
import { withheldFeatures } from '../engine/webgpu'
import { FOLLOWER_HEIGHT_FRACTION, FOLLOWER_RADIUS_FRACTION } from '../game/followers'
import type { Game } from '../game/game'
import type { AgreedMatch } from '../net/lobby'
import type { SimulationHandle } from '../sim/handle'
import type { WorkerSimulation } from '../sim/workerClient'
import type { Flags } from './flags'

/**
 * Hands the core to a worker, unless `?core=main` asks to keep it here or the
 * worker cannot start; either way the game plays on. Snapshots are shared
 * memory when the page is cross-origin isolated, posted copies otherwise.
 */
export async function moveCoreToWorker(
  handle: SimulationHandle,
  match: AgreedMatch | null,
  flags: Flags,
  /** The tribe the page draws for, whose fog of war the worker publishes; -1 for none. */
  viewer: number,
): Promise<WorkerSimulation | null> {
  if (!match && flags.core === 'main') {
    return null
  }
  let thread: Worker | null = null
  try {
    thread = new Worker(new URL('../sim/worker.ts', import.meta.url), { type: 'module' })
    const shared = globalThis.crossOriginIsolated === true
    // A match's clock is every page's: it runs on the worker, and a hidden
    // tab keeps it going rather than holding everyone up.
    const worker = match
      ? await handle.moveToWorker(
          thread,
          {
            shared,
            viewer,
            lockstep: { self: match.self, seats: match.seats, ...(match.returning ? { returning: match.returning } : {}) },
          },
          match.net,
        )
      : await handle.moveToWorker(thread, { shared, viewer })
    if (!match) {
      document.addEventListener('visibilitychange', () =>
        document.hidden ? worker.pause() : worker.resume(),
      )
    }
    console.info(`[core] running on a worker, ${worker.transport} snapshots`)
    return worker
  } catch (error) {
    thread?.terminate()
    if (match?.returning) {
      throw new Error(`This page could not rejoin the match: ${error instanceof Error ? error.message : String(error)}`, {
        cause: error,
      })
    }
    if (match) {
      throw new Error(`A match needs the core on a worker, and it would not start there: ${String(error)}`, {
        cause: error,
      })
    }
    console.warn('[core] could not move the core to a worker; it stays on the main thread', error)
    return null
  }
}

/**
 * Opens the GPU device and builds the renderer, with the follower model and its
 * baked animation if the assets have them; the renderer draws the procedural
 * pawn otherwise. Nothing in the simulation or the game modules knows the
 * difference.
 *
 * `?features=none` (or `-timestamp-query,-shader-f16`) runs the paths an
 * adapter without them would take; `?power=low` asks for the low-power GPU;
 * `?normals=cpu` keeps sculpted normals on the CPU and `?culling=off` draws
 * what cannot be seen too, for comparing.
 */
export async function bootRenderer(canvas: HTMLCanvasElement, game: Game, assets: GameAssets, flags: Flags) {
  const followerMesh = followerMeshFromAssets(assets, {
    height: game.planet.radius * FOLLOWER_HEIGHT_FRACTION,
    radius: game.planet.radius * FOLLOWER_RADIUS_FRACTION,
  })
  // Its baked animation, if that is there too: then it walks. The texture
  // carries its own mesh, which the renderer draws instead.
  const followerVat = followerVatFromAssets(assets)
  return createRenderer(canvas, game, {
    withholdFeatures: withheldFeatures(flags.features),
    ...(flags.power === 'low' ? { powerPreference: 'low-power' as const } : {}),
    gpuNormals: flags.normals !== 'cpu',
    culling: flags.culling !== 'off',
    ...(followerMesh ? { followerMesh } : {}),
    ...(followerVat ? { followerVat } : {}),
  })
}

/**
 * The planet is drawn at once in its procedural colours and swaps to the
 * terrain textures when all four have loaded and been transcoded. `?terrain=
 * procedural` keeps the colours, for comparing.
 */
export function loadTerrainTextures(
  renderer: Awaited<ReturnType<typeof bootRenderer>>,
  assets: GameAssets,
  flags: Flags,
): void {
  if (flags.terrain === 'procedural') {
    return
  }
  void Promise.all(TERRAIN_TEXTURE_KEYS.map((key) => assets.load(key)))
    .then(async (files) => {
      if (files.some((file) => file === null)) {
        return
      }
      const report = await renderer.loadTerrainTextures(files as ArrayBuffer[])
      if (report) {
        console.debug(
          `[terrain] ${report.layers} ${report.width}x${report.height} layers (${report.encoding}) as ${report.format}, ` +
            `${(report.gpuBytes / 1024).toFixed(0)} KiB on the GPU, ready in ${report.ms.toFixed(0)} ms`,
        )
      }
    })
    .catch((error: unknown) => console.warn('[terrain] textures did not load', error))
}
