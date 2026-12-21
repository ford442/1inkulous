import type { Vec3 } from '../../engine/math'
import type { BoatState } from '../boat'
import type { CoreContext } from './context'

/** Boats and the passages they carry. */
export function boatApi({ module, boatInstanceFloats }: CoreContext) {
  return {
    spawnBoat(direction: Vec3, tribe: number) {
      return module._core_boat_spawn(direction[0], direction[1], direction[2], tribe)
    },

    get boatCount() {
      return module._core_boat_count()
    },

    boatInstances() {
      const count = module._core_boat_count()
      if (count === 0) {
        return new Float32Array(0)
      }
      const start = module._core_boat_instances() >> 2
      return module.HEAPF32.subarray(start, start + count * boatInstanceFloats)
    },

    boatInstanceFloats,

    boatTribe(id: number) {
      return module._core_boat_tribe(id)
    },

    boatState(id: number) {
      return module._core_boat_state(id) as BoatState | -1
    },

    boatPassengers(id: number) {
      return module._core_boat_passengers(id)
    },

    boatDock(id: number) {
      return module._core_boat_dock(id)
    },

    boatHealth(id: number) {
      return module._core_boat_health(id)
    },

    setBoatHealth(id: number, health: number) {
      module._core_boat_set_health(id, health)
    },

    orderBoardBoat(id: number) {
      return module._core_boat_order_board(id)
    },

    orderSailBoat(id: number, target: Vec3) {
      return module._core_boat_order_sail(id, target[0], target[1], target[2]) === 1
    },

    boatCapacity: module._core_boat_capacity(),
    boatMaxHealth: module._core_boat_max_health(),
    boatCost: module._core_boat_cost(),
    boatBuildSeconds: module._core_boat_build_seconds(),
    boatSpeed: module._core_boat_speed(),
    dockReach: module._core_boat_dock_reach(),
  }
}
