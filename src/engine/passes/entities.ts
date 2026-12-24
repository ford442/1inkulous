import type { Game } from '../../game/game'
import {
  FOLLOWER_HEIGHT_FRACTION,
  FOLLOWER_PREVIOUS_OFFSET,
  FOLLOWER_RADIUS_FRACTION,
} from '../../game/followers'
import { HUT_HEIGHT_RATIO } from '../../game/huts'
import {
  MAX_BOAT_INSTANCES,
  MAX_FOLLOWER_INSTANCES,
  MAX_HUT_INSTANCES,
  MAX_TREE_INSTANCES,
} from '../../wasm/core-limits'
import { followerMeshFromVat, VAT_TABLE_FLOATS, vatTable, type FollowerVat } from '../../assets/vat'
import {
  anonymousPose,
  findDead,
  ghostInstance as writeGhost,
  GHOST_SECONDS,
  markActivity,
  MAX_GHOSTS,
  type Ghost,
} from '../activity'
import { createInstances, meshReach, type InstancedKind, type Instances } from '../instances'
import type { PipelineFactory } from '../materials'
import { BOAT_PART_RING, createBoatMesh } from '../mesh/boatMesh'
import { createFollowerMesh, FOLLOWER_PART_RING, type FollowerMesh } from '../mesh/followerMesh'
import { createHutMesh } from '../mesh/hutMesh'
import { createTreeMesh } from '../mesh/treeMesh'
import boatShader from '../shaders/boat.wgsl'
import followerShader from '../shaders/follower.wgsl'
import hutShader from '../shaders/hut.wgsl'
import treeShader from '../shaders/tree.wgsl'
import { WATER_LIFT } from './frame'
import type { RenderPass } from './pass'

/** The build ghost's row: one more than the hut ceiling. */
const HUT_GHOST_ROW = MAX_HUT_INSTANCES

/** The kinds, in the order they are drawn. Followers are first: see `createInstances`. */
const FOLLOWERS = 0
const TREES = 1
const HUTS = 2
const BOATS = 3

/** The rows of each kind there is room for: what the device limits are sized from. */
export function instanceRows(game: Game) {
  return [
    { rowFloats: game.followers.instanceFloats, capacity: MAX_FOLLOWER_INSTANCES },
    { rowFloats: game.trees.instanceFloats, capacity: MAX_TREE_INSTANCES },
    { rowFloats: game.huts.instanceFloats, capacity: HUT_GHOST_ROW + 1 },
    { rowFloats: game.boats.instanceFloats, capacity: MAX_BOAT_INSTANCES },
  ] as const
}

// The most the shaders stretch each mesh, across and up, whoever it is: a
// shaman in follower.wgsl; a boat yard and a guard tower in hut.wgsl. Anything
// drawn larger than this would be culled while part of it could still be seen;
// `npm run test:gpu` holds these to the shaders.
export const FOLLOWER_STRETCH = [1.25, 1.7] as const
export const HUT_STRETCH = [1.3, 2.1] as const
/** How far a boat rides up and down on the swell, in planet radii (boat.wgsl). */
export const BOAT_BOB = 0.004
/** A tree's size in its row, as a multiple of the mesh. */
const TREE_SIZE = 6

export type EntityOptions = {
  followerMesh?: FollowerMesh | undefined
  followerVat?: FollowerVat | undefined
  /** The device has `indirect-first-instance`. */
  indirectFirstInstance?: boolean
}

/** What the entity module makes: the world's things, and the see-through build ghost. */
export type EntityPasses = {
  entities: RenderPass
  hutGhost: RenderPass
  instances: Instances
  /** Triangle counts, for the status line. */
  triangles: { follower: number; hut: number; tree: number; boat: number }
}

/**
 * Followers, trees, huts and boats: uploaded from the core's instance buffers
 * (less the enemies in the player's fog of war) each frame, culled on the GPU
 * and drawn instanced, in the shadow pass and the scene alike
 * (src/engine/instances.ts). The build ghost is its own pass because it draws
 * late, over the air.
 */
export function createEntityPasses(
  device: GPUDevice,
  factory: PipelineFactory,
  game: Game,
  options: EntityOptions,
): EntityPasses {
  const { planet } = game
  const rows = instanceRows(game)

  const followerHeight = planet.radius * FOLLOWER_HEIGHT_FRACTION
  const followerRadius = planet.radius * FOLLOWER_RADIUS_FRACTION
  const vat = options.followerVat ?? null
  const followerMesh = vat
    ? followerMeshFromVat(vat, { height: followerHeight, radius: followerRadius })
    : (options.followerMesh ?? createFollowerMesh({ height: followerHeight, radius: followerRadius }))

  // The vertex-animation texture and its clip table, at @group(1) of the
  // follower's pipelines, scene and shadow alike.
  const vatResources = vat
    ? (() => {
        const texture = device.createTexture({
          label: 'follower-vat',
          size: { width: vat.meta.texture.width, height: vat.meta.texture.height },
          format: 'rgba16float',
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
        })
        device.queue.writeTexture(
          { texture },
          vat.texels,
          { bytesPerRow: vat.meta.texture.width * 8 },
          { width: vat.meta.texture.width, height: vat.meta.texture.height },
        )
        const table = device.createBuffer({
          label: 'follower-vat-clips',
          size: VAT_TABLE_FLOATS * 4,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        })
        device.queue.writeBuffer(table, 0, vatTable(vat, followerHeight))
        return { texture, table }
      })()
    : null

  // Everything a follower can be seen doing, with the ring at its feet: every
  // frame of the animation is inside the box the bake measured.
  const animatedReach = vat
    ? Math.hypot(
        ...[0, 1, 2].map(
          (axis) =>
            Math.max(-vat.meta.bounds.min[axis]!, vat.meta.bounds.max[axis]!) *
            followerHeight *
            FOLLOWER_STRETCH[axis === 1 ? 1 : 0],
        ),
      )
    : 0

  const hutMesh = createHutMesh({
    radius: game.huts.radius,
    height: game.huts.radius * HUT_HEIGHT_RATIO,
  })
  const treeMesh = createTreeMesh({ height: game.trees.height, radius: game.trees.radius })
  const boatMesh = createBoatMesh({ length: game.boats.length, beam: game.boats.beam })

  // Every kind is drawn straight from the core's own instance buffers: what is
  // in a row is said where the core writes it (cpp/include/1inkulous) and read
  // in each kind's vertex shader.
  const kinds: InstancedKind[] = []
  kinds[FOLLOWERS] = {
    ...rows[FOLLOWERS],
    label: 'followers',
    code: followerShader,
    mesh: followerMesh,
    height: followerHeight,
    reach: Math.max(animatedReach, meshReach(followerMesh, FOLLOWER_STRETCH)),
    keep: new Set([FOLLOWER_PART_RING]),
    previous: FOLLOWER_PREVIOUS_OFFSET,
    ...(vatResources
      ? {
          defines: { FOLLOWER_VAT: true },
          resources: {
            entries: [
              { binding: 1, visibility: GPUShaderStage.VERTEX, texture: { sampleType: 'unfilterable-float' } },
              { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform', minBindingSize: VAT_TABLE_FLOATS * 4 } },
            ],
            bindings: [
              { binding: 1, resource: vatResources.texture.createView() },
              { binding: 2, resource: { buffer: vatResources.table } },
            ],
          },
        }
      : {}),
  }
  kinds[TREES] = {
    ...rows[TREES],
    label: 'trees',
    code: treeShader,
    mesh: treeMesh,
    height: game.trees.height,
    reach: meshReach(treeMesh),
    scale: TREE_SIZE,
  }
  kinds[HUTS] = {
    ...rows[HUTS],
    label: 'huts',
    code: hutShader,
    mesh: hutMesh,
    height: game.huts.radius * HUT_HEIGHT_RATIO,
    reach: meshReach(hutMesh, HUT_STRETCH),
  }
  kinds[BOATS] = {
    ...rows[BOATS],
    label: 'boats',
    code: boatShader,
    mesh: boatMesh,
    height: game.boats.length,
    // Drawn on the sea's surface, off where the core has it.
    reach: meshReach(boatMesh) + planet.maxHeight * WATER_LIFT + planet.radius * BOAT_BOB,
    keep: new Set([BOAT_PART_RING]),
    previous: FOLLOWER_PREVIOUS_OFFSET,
  }
  const instances = createInstances(factory, kinds, {
    indirectFirstInstance: options.indirectFirstInstance ?? false,
  })
  // The ghost is see-through, so it is blended and leaves depth alone: the
  // ground and anyone standing on the site still show through it.
  const drawGhost = instances.single(HUTS, HUT_GHOST_ROW, 'hut-ghost')

  // Animation bookkeeping, only with a vertex-animation texture: the follower
  // instances copied with their activity marked (two, so last frame's is still
  // there to find the dead in), and the ghosts of those who just died.
  const activityBuffers = vat
    ? [
        new Float32Array(MAX_FOLLOWER_INSTANCES * game.followers.instanceFloats),
        new Float32Array(MAX_FOLLOWER_INSTANCES * game.followers.instanceFloats),
      ]
    : []
  let activityTurn = 0
  let latestActivity = 0
  const activityCounts = [0, 0]
  let ghosts: Ghost[] = []
  const ghostScratch = new Float32Array(vat ? MAX_GHOSTS * game.followers.instanceFloats : 0)
  // How far from where the core says someone fell their last pose may be, in world units.
  const followerRadiusSearch = planet.radius * 0.05

  const entities: RenderPass = {
    label: 'entities',
    resize() {},
    prepare(frame) {
      const { game: currentGame, dt } = frame
      const hutState = currentGame.huts
      // One copy each per frame out of WASM linear memory. The views are
      // re-read each time: the core's buffers move when they grow, and growing
      // linear memory replaces the typed-array views over it.
      const followerStride = currentGame.followers.instanceFloats
      const treeData = currentGame.trees.instances()
      const rawFollowers = currentGame.followers.drawn()
      const followerCount = Math.min(rawFollowers.length / followerStride, MAX_FOLLOWER_INSTANCES)
      let followerData = rawFollowers
      if (vat) {
        // A copy with who is chopping or fighting marked in bits the core never
        // sets, for the animation to read. The core's own buffer is untouched.
        const marked = activityBuffers[activityTurn]!
        markActivity(
          rawFollowers.subarray(0, followerCount * followerStride),
          followerStride,
          treeData,
          currentGame.trees.instanceFloats,
          planet.radius,
          marked,
        )
        followerData = marked
        activityCounts[activityTurn] = followerCount
        latestActivity = activityTurn
        activityTurn = 1 - activityTurn
      }
      instances.write(FOLLOWERS, followerData, followerCount)
      let ghostCount = 0
      if (vat) {
        for (const ghost of ghosts) {
          ghost.age += dt
        }
        ghosts = ghosts.filter((ghost) => ghost.age < GHOST_SECONDS)
        ghostCount = Math.min(ghosts.length, MAX_FOLLOWER_INSTANCES - followerCount)
        for (let g = 0; g < ghostCount; g += 1) {
          writeGhost(ghosts[g]!, followerStride, ghostScratch, g)
        }
        if (ghostCount > 0) {
          instances.write(FOLLOWERS, ghostScratch, ghostCount, followerCount)
        }
      }

      const hutData = hutState.drawn()
      const hutCount = Math.min(hutData.length / hutState.instanceFloats, MAX_HUT_INSTANCES)
      instances.write(HUTS, hutData, hutCount)
      const ghostInstance = hutState.ghostInstance()
      if (ghostInstance) {
        instances.write(HUTS, ghostInstance, 1, HUT_GHOST_ROW)
      }
      frame.hutData = hutData
      frame.hutCount = hutCount
      frame.hutGhost = Boolean(ghostInstance)

      const treeCount = Math.min(treeData.length / currentGame.trees.instanceFloats, MAX_TREE_INSTANCES)
      instances.write(TREES, treeData, treeCount)
      const boatData = currentGame.boats.drawn()
      const boatCount = Math.min(boatData.length / currentGame.boats.instanceFloats, MAX_BOAT_INSTANCES)
      instances.write(BOATS, boatData, boatCount)
      frame.boatData = boatData
      frame.boatCount = boatCount

      const counts: number[] = []
      counts[FOLLOWERS] = followerCount + ghostCount
      counts[TREES] = treeCount
      counts[HUTS] = hutCount
      counts[BOATS] = boatCount
      instances.begin(counts)

      // Someone fell since last frame: a ghost falls over where they stood.
      // They are already out of this frame's instances, but not out of the
      // last frame's, which is where their heading and role are found.
      for (const effect of frame.effects) {
        if (effect.type === 'death' && vat && effect.position && ghosts.length < MAX_GHOSTS) {
          const older = 1 - latestActivity
          const pose =
            findDead(activityBuffers[older]!, activityCounts[older]!, followerStride, effect.position, effect.tribe, followerRadiusSearch) ??
            anonymousPose(effect.position, effect.tribe, followerStride)
          ghosts.push({ instance: pose, age: 0 })
        }
      }
    },
    cull: (pass, view) => instances.cull(pass, view),
    encode(pass, stage) {
      if (stage !== 'post') {
        instances.draw(pass, stage)
      }
    },
    destroy() {
      vatResources?.texture.destroy()
      vatResources?.table.destroy()
      instances.destroy()
    },
  }

  const hutGhost: RenderPass = {
    label: 'hut-ghost',
    resize() {},
    encode(pass, stage, frame) {
      if (stage === 'scene' && frame.hutGhost) {
        drawGhost(pass)
      }
    },
    destroy() {},
  }

  return {
    entities,
    hutGhost,
    instances,
    triangles: {
      follower: followerMesh.triangleCount,
      hut: hutMesh.triangleCount,
      tree: treeMesh.triangleCount,
      boat: boatMesh.triangleCount,
    },
  }
}
