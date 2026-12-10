/**
 * What a follower is for: rows of content/catalog.json (generated into
 * ./catalog.gen). The core packs the role into the instance flags from bit
 * ROLE_SHIFT up. The shaman is a flag, not a role.
 */
export {
  Role,
  ROLE_COUNT,
  ROLE_IDS,
  ROLE_NAMES,
  ROLE_ROWS,
  ROLES,
  type RoleId,
  type RoleRow,
} from './catalog.gen'
import type { Role } from './catalog.gen'

/** Mirrors kRoleShift / kRoleMask. */
export const ROLE_SHIFT = 3
export const ROLE_MASK = 0x7 << ROLE_SHIFT

/** The role packed into an instance's flags float. */
export function roleOfFlags(flags: number): Role {
  return ((flags & ROLE_MASK) >> ROLE_SHIFT) as Role
}
