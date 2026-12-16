import type { FollowerMesh } from '../engine/mesh/followerMesh'
import { followerMeshFromModel, FollowerModelError, type FollowerModelOptions } from './followerModel'
import type { GameAssets } from './manager'
import { parseVat, VatError, type FollowerVat } from './vat'

/**
 * The loaded models, made into the meshes the renderer draws. The one place
 * that knows "if `model.follower` came in, use it; otherwise the procedural
 * pawn stands" — so the renderer takes a mesh and the simulation takes nothing.
 */

type Log = { info: (message: string) => void; warn: (message: string) => void }

/**
 * The follower mesh from a loaded `model.follower`, or null when there is none
 * or it is unusable (over the triangle budget, no body…) — the caller then
 * leaves the procedural pawn in place. A model that loaded but cannot be used
 * is worth a warning; one that was never there is not.
 */
export function followerMeshFromAssets(
  assets: Pick<GameAssets, 'get'>,
  size: FollowerModelOptions,
  log: Log = { info: (m) => console.info(m), warn: (m) => console.warn(m) },
): FollowerMesh | null {
  const model = assets.get('model.follower')
  if (!model) {
    return null
  }
  try {
    const mesh = followerMeshFromModel(model, size)
    log.info(`[assets] follower: drawing the loaded model (${model.triangleCount} triangles)`)
    return mesh
  } catch (error) {
    if (error instanceof FollowerModelError) {
      log.warn(`[assets] follower: ${error.message} — using the built-in`)
      return null
    }
    throw error
  }
}

/**
 * The follower's baked animation, or null when it is absent or unusable. Both
 * files must have loaded; a pair that does not agree with itself (a stale
 * texture beside a new description, say) is worth a warning, and the follower
 * stays a still pawn.
 */
export function followerVatFromAssets(
  assets: Pick<GameAssets, 'get'>,
  log: Log = { info: (m) => console.info(m), warn: (m) => console.warn(m) },
): FollowerVat | null {
  const description = assets.get('vat.follower')
  const texels = assets.get('vat.follower.texels')
  if (!description || !texels) {
    return null
  }
  try {
    const vat = parseVat(description, texels)
    log.info(
      `[assets] follower: animated, ${vat.meta.vertexCount} vertices over ${vat.meta.frames} frames ` +
        `(${vat.meta.clips.map((clip) => clip.name).join(', ')})`,
    )
    return vat
  } catch (error) {
    if (error instanceof VatError) {
      log.warn(`[assets] follower animation: ${error.message} — leaving the follower still`)
      return null
    }
    throw error
  }
}
