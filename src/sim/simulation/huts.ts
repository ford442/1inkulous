import type { Vec3 } from '../../engine/math'
import { HUT_KINDS, HutKind, type HutSite } from '../hutSite'
import type { Role } from '../role'
import type { CoreContext } from './context'

/** Huts, wood and trees. */
export function hutApi({ module, hutInstanceFloats, treeInstanceFloats }: CoreContext) {
  return {
    hutSite(direction: Vec3, kind: HutKind = HutKind.dwelling, tribe = -1) {
      const site = module._core_hut_site(
        direction[0],
        direction[1],
        direction[2],
        kind,
        tribe,
      ) as HutSite
      const at = module._core_hut_site_point() >> 2
      const heap = module.HEAPF32
      const centre: Vec3 | null =
        heap[at] === 0 && heap[at + 1] === 0 && heap[at + 2] === 0
          ? null
          : [heap[at]!, heap[at + 1]!, heap[at + 2]!]
      return { site, centre, footprint: heap[at + 3]! }
    },

    placeHut(direction: Vec3, heading: Vec3, tribe: number, kind: HutKind = HutKind.dwelling) {
      return module._core_hut_place(
        direction[0],
        direction[1],
        direction[2],
        heading[0],
        heading[1],
        heading[2],
        tribe,
        kind,
      )
    },

    hutCost(kind: HutKind, tribe: number) {
      return module._core_hut_cost(kind, tribe)
    },

    hutTribe(id: number) {
      return module._core_hut_tribe(id)
    },

    hutKind(id: number) {
      return module._core_hut_kind(id) as HutKind | -1
    },

    get hutCount() {
      return module._core_hut_count()
    },

    get housedCount() {
      return module._core_huts_housed()
    },

    hutOccupants(id: number) {
      return module._core_hut_occupants(id)
    },

    hutGarrison(id: number) {
      return module._core_hut_garrison(id) as Role | -1
    },

    orderEnterHut(id: number) {
      return module._core_hut_order_enter(id)
    },

    ejectHut(id: number) {
      return module._core_hut_eject(id)
    },

    hutInstances() {
      const count = module._core_hut_count()
      if (count === 0) {
        return new Float32Array(0)
      }
      const start = module._core_hut_instances() >> 2
      return module.HEAPF32.subarray(start, start + count * hutInstanceFloats)
    },

    hutInstanceFloats,
    hutRadius: module._core_hut_radius(),
    hutCapacity: module._core_hut_capacity(),
    trainingCapacity: module._core_training_capacity(),
    warriorCost: module._core_warrior_cost(),
    trainSeconds: module._core_train_seconds(),
    hutCapacities: HUT_KINDS.map((kind) => module._core_hut_kind_capacity(kind)),
    traineeCosts: HUT_KINDS.map((kind) => module._core_hut_trainee_cost(kind)),
    towerReach: module._core_tower_reach(),
    convertSeconds: module._core_convert_seconds(),

    wood(tribe: number) {
      return module._core_wood(tribe)
    },

    setWood(tribe: number, wood: number) {
      module._core_wood_set(tribe, wood)
    },

    spawnTrees(count: number) {
      return module._core_trees_spawn(count)
    },

    get treeCount() {
      return module._core_tree_count()
    },

    treeInstances() {
      const count = module._core_tree_count()
      if (count === 0) {
        return new Float32Array(0)
      }
      const start = module._core_tree_instances() >> 2
      return module.HEAPF32.subarray(start, start + count * treeInstanceFloats)
    },

    treeInstanceFloats,

    orderChop(id: number) {
      return module._core_tree_order_chop(id)
    },

    treeProgress(id: number) {
      return module._core_tree_progress(id)
    },

    plantTree(direction: Vec3, size = 1, turn = 0) {
      return module._core_tree_plant(direction[0], direction[1], direction[2], size, turn)
    },

    treeSize(id: number) {
      return module._core_tree_size(id)
    },

    treeTurn(id: number) {
      return module._core_tree_turn(id)
    },

    woodPerTree: module._core_tree_wood(),
    chopSeconds: module._core_tree_chop_seconds(),
  }
}
