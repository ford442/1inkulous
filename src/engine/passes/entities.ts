import type { Game } from '../../game/game'
import {
  FOLLOWER_HEIGHT_FRACTION,
  FOLLOWER_PREVIOUS_OFFSET,
  FOLLOWER_RADIUS_FRACTION,
} from '../../game/followers'
import { HUT_HEIGHT_RATIO } from '../../game/huts'
import { BOAT_INSTANCE } from '../../sim/boat'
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
import { createInstancedMesh, type PipelineFactory } from '../materials'
import { BOAT_VERTEX_BYTES, createBoatMesh } from '../mesh/boatMesh'
import { createFollowerMesh, FOLLOWER_VERTEX_BYTES, type FollowerMesh } from '../mesh/followerMesh'
import { createHutMesh, HUT_VERTEX_BYTES } from '../mesh/hutMesh'
import { createTreeMesh, TREE_VERTEX_BYTES } from '../mesh/treeMesh'
import boatShader from '../shaders/boat.wgsl'
import followerShader from '../shaders/follower.wgsl'
import hutShader from '../shaders/hut.wgsl'
import treeShader from '../shaders/tree.wgsl'
import type { RenderPass } from './pass'

/** One more slot than the hut ceiling holds the build ghost. */
export const HUT_INSTANCE_SLOTS = MAX_HUT_INSTANCES + 1

/** The per-instance strides the device limits are sized from. */
export function instanceStrides(game: Game) {
  return {
    follower: game.followers.instanceFloats * 4,
    hut: game.huts.instanceFloats * 4,
    tree: game.trees.instanceFloats * 4,
    boat: game.boats.instanceFloats * 4,
  }
}

const meshAttributes: GPUVertexAttribute[] = [
  { shaderLocation: 0, offset: 0, format: 'float32x3' },
  { shaderLocation: 1, offset: 12, format: 'float32x3' },
  { shaderLocation: 2, offset: 24, format: 'float32' },
]

export type EntityOptions = {
  followerMesh?: FollowerMesh | undefined
  followerVat?: FollowerVat | undefined
}

/** What the entity module makes: the world's things, and the see-through build ghost. */
export type EntityPasses = {
  entities: RenderPass
  hutGhost: RenderPass
  /** Triangle counts, for the status line. */
  triangles: { follower: number; hut: number; tree: number; boat: number }
}

/**
 * Followers, trees, huts and boats: uploaded from the core's instance buffers
 * (less the enemies in the player's fog of war) each frame and drawn instanced, in the shadow pass and the scene alike. The
 * build ghost is its own pass because it draws late, over the air.
 */
export function createEntityPasses(
  device: GPUDevice,
  factory: PipelineFactory,
  game: Game,
  options: EntityOptions,
): EntityPasses {
  const { planet } = game
  const stride = instanceStrides(game)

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

  const followers = createInstancedMesh(factory, {
    ...(vatResources
      ? {
          defines: { FOLLOWER_VAT: true },
          material: {
            entries: [
              { binding: 0, visibility: GPUShaderStage.VERTEX, texture: { sampleType: 'unfilterable-float' as const } },
              { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' as const, minBindingSize: VAT_TABLE_FLOATS * 4 } },
            ],
            bindGroup: (layout: GPUBindGroupLayout) =>
              device.createBindGroup({
                layout,
                entries: [
                  { binding: 0, resource: vatResources.texture.createView() },
                  { binding: 1, resource: { buffer: vatResources.table } },
                ],
              }),
          },
        }
      : {}),
    label: 'followers',
    code: followerShader,
    mesh: followerMesh,
    vertexStride: FOLLOWER_VERTEX_BYTES,
    vertexAttributes: meshAttributes,
    // Straight from the core's instance buffer: position(3), heading(3),
    // tribe, flags, then the position(3) and heading(3) the last step began
    // from, which the shader draws between.
    instanceStride: stride.follower,
    instanceAttributes: [
      { shaderLocation: 3, offset: 0, format: 'float32x3' },
      { shaderLocation: 4, offset: 12, format: 'float32x3' },
      { shaderLocation: 5, offset: 24, format: 'float32' },
      { shaderLocation: 6, offset: 28, format: 'float32' },
      { shaderLocation: 7, offset: FOLLOWER_PREVIOUS_OFFSET * 4, format: 'float32x3' },
      { shaderLocation: 8, offset: FOLLOWER_PREVIOUS_OFFSET * 4 + 12, format: 'float32x3' },
    ],
    maxInstances: MAX_FOLLOWER_INSTANCES,
  })

  const hutMesh = createHutMesh({
    radius: game.huts.radius,
    height: game.huts.radius * HUT_HEIGHT_RATIO,
  })
  const huts = createInstancedMesh(factory, {
    label: 'huts',
    code: hutShader,
    mesh: hutMesh,
    vertexStride: HUT_VERTEX_BYTES,
    vertexAttributes: meshAttributes,
    // Straight from the core's hut buffer: position(3), heading(3), tribe,
    // occupants, kind.
    instanceStride: stride.hut,
    instanceAttributes: [
      { shaderLocation: 3, offset: 0, format: 'float32x3' },
      { shaderLocation: 4, offset: 12, format: 'float32x3' },
      { shaderLocation: 5, offset: 24, format: 'float32' },
      { shaderLocation: 6, offset: 28, format: 'float32' },
      { shaderLocation: 7, offset: 32, format: 'float32' },
    ],
    maxInstances: HUT_INSTANCE_SLOTS,
  })
  // The ghost is see-through, so it is blended and leaves depth alone: the
  // ground and anyone standing on the site still show through it.
  const ghostMaterial = factory.material({
    label: 'hut-ghost',
    code: hutShader,
    vertexBuffers: huts.vertexBuffers,
    blend: 'premultiplied',
  })

  const treeMesh = createTreeMesh({ height: game.trees.height, radius: game.trees.radius })
  const trees = createInstancedMesh(factory, {
    label: 'trees',
    code: treeShader,
    mesh: treeMesh,
    vertexStride: TREE_VERTEX_BYTES,
    vertexAttributes: meshAttributes,
    // Straight from the core's tree buffer: position(3), heading(3), size,
    // chop progress. Sized once for the core's ceiling; the forest only shrinks.
    instanceStride: stride.tree,
    instanceAttributes: [
      { shaderLocation: 3, offset: 0, format: 'float32x3' },
      { shaderLocation: 4, offset: 12, format: 'float32x3' },
      { shaderLocation: 5, offset: 24, format: 'float32' },
      { shaderLocation: 6, offset: 28, format: 'float32' },
    ],
    maxInstances: MAX_TREE_INSTANCES,
  })

  const boatMesh = createBoatMesh({ length: game.boats.length, beam: game.boats.beam })
  const boats = createInstancedMesh(factory, {
    label: 'boats',
    code: boatShader,
    mesh: boatMesh,
    vertexStride: BOAT_VERTEX_BYTES,
    vertexAttributes: meshAttributes,
    // Straight from the core's boat buffer, laid out like a follower's:
    // position(3), heading(3), tribe, state, the position(3) and heading(3)
    // the last step began from, passengers, health.
    instanceStride: stride.boat,
    instanceAttributes: [
      { shaderLocation: 3, offset: 0, format: 'float32x3' },
      { shaderLocation: 4, offset: 12, format: 'float32x3' },
      { shaderLocation: 5, offset: 24, format: 'float32' },
      { shaderLocation: 6, offset: 28, format: 'float32' },
      { shaderLocation: 7, offset: FOLLOWER_PREVIOUS_OFFSET * 4, format: 'float32x3' },
      { shaderLocation: 8, offset: FOLLOWER_PREVIOUS_OFFSET * 4 + 12, format: 'float32x3' },
      { shaderLocation: 9, offset: BOAT_INSTANCE.health * 4, format: 'float32' },
    ],
    maxInstances: MAX_BOAT_INSTANCES,
  })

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

  let drawnFollowers = 0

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
      followers.write(followerData, followerCount)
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
          followers.write(ghostScratch, ghostCount, followerCount)
        }
      }
      drawnFollowers = followerCount + ghostCount
      frame.followerCount = followerCount

      const hutData = hutState.drawn()
      const hutCount = Math.min(hutData.length / hutState.instanceFloats, MAX_HUT_INSTANCES)
      huts.write(hutData, hutCount)
      const ghostInstance = hutState.ghostInstance()
      if (ghostInstance) {
        huts.write(ghostInstance, 1, hutCount)
      }
      frame.hutData = hutData
      frame.hutCount = hutCount
      frame.hutGhost = Boolean(ghostInstance)

      const treeCount = Math.min(treeData.length / currentGame.trees.instanceFloats, MAX_TREE_INSTANCES)
      trees.write(treeData, treeCount)
      frame.treeCount = treeCount
      const boatData = currentGame.boats.drawn()
      const boatCount = Math.min(boatData.length / currentGame.boats.instanceFloats, MAX_BOAT_INSTANCES)
      boats.write(boatData, boatCount)
      frame.boatData = boatData
      frame.boatCount = boatCount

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
    encode(pass, stage, frame) {
      if (stage === 'post') {
        return
      }
      const shadow = stage === 'shadow' ? { shadow: true } : undefined
      followers.draw(pass, drawnFollowers, shadow)
      trees.draw(pass, frame.treeCount, shadow)
      huts.draw(pass, frame.hutCount, shadow)
      boats.draw(pass, frame.boatCount, shadow)
    },
    destroy() {
      vatResources?.texture.destroy()
      vatResources?.table.destroy()
    },
  }

  const hutGhost: RenderPass = {
    label: 'hut-ghost',
    resize() {},
    encode(pass, stage, frame) {
      if (stage === 'scene' && frame.hutGhost) {
        huts.draw(pass, 1, { first: frame.hutCount, material: ghostMaterial })
      }
    },
    destroy() {},
  }

  return {
    entities,
    hutGhost,
    triangles: {
      follower: followerMesh.triangleCount,
      hut: hutMesh.triangleCount,
      tree: treeMesh.triangleCount,
      boat: boatMesh.triangleCount,
    },
  }
}
