import type { Vec3 } from '../../engine/math'
import type { Role } from '../role'
import type { Passage } from '../boat'
import type { CoreContext } from './context'

/** Followers: orders, selection, roles, health and the instance buffer. */
export function followerApi({ module, instanceFloats }: CoreContext) {
  return {
    spawnFollower(direction: Vec3, tribe: number) {
      return module._core_follower_spawn(direction[0], direction[1], direction[2], tribe)
    },

    get followerCount() {
      return module._core_follower_count()
    },

    get selectedFollowerCount() {
      return module._core_follower_selected_count()
    },

    setFollowerSelected(id: number, selected: boolean) {
      module._core_follower_set_selected(id, selected ? 1 : 0)
    },

    setCommandTribe(tribe: number) {
      module._core_set_command_tribe(tribe)
    },
    clearFollowerSelection() {
      module._core_follower_clear_selection()
    },

    orderFollowerMove(direction: Vec3) {
      return module._core_follower_order_move(direction[0], direction[1], direction[2])
    },

    orderFollowerAttack(direction: Vec3) {
      return module._core_follower_order_attack(direction[0], direction[1], direction[2])
    },

    followerTarget(id: number) {
      return module._core_follower_target(id)
    },

    convertFollower(id: number, tribe: number) {
      return module._core_follower_convert(id, tribe) === 1
    },

    followerRole(id: number) {
      return module._core_follower_role(id) as Role | -1
    },

    setFollowerRole(id: number, role: Role) {
      return module._core_follower_set_role(id, role) === 1
    },

    followerHealth(id: number) {
      return module._core_follower_health(id)
    },

    setFollowerHealth(id: number, health: number) {
      module._core_follower_set_health(id, health)
    },

    followerMaxHealth: module._core_follower_max_health(),

    followerBoat(id: number) {
      return module._core_follower_boat(id)
    },

    followerPassage(id: number) {
      return module._core_follower_passage(id) as Passage | -1
    },

    followerTree(id: number) {
      return module._core_follower_tree(id)
    },

    followerInstances() {
      const count = module._core_follower_count()
      if (count === 0) {
        return new Float32Array(0)
      }
      const start = module._core_follower_instances() >> 2
      return module.HEAPF32.subarray(start, start + count * instanceFloats)
    },

    followerInstanceFloats: instanceFloats,
  }
}
