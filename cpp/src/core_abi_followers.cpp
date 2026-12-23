// ABI shims for followers.

#include "1inkulous/core_abi.h"

#include "1inkulous/core.hpp"
#include "core_abi_internal.hpp"

#include <vector>

namespace {

using inkulous::abi::route_points;
using inkulous::abi::simulation;
using inkulous::abi::write_route;

}  // namespace

extern "C" {

// --- followers ------------------------------------------------------------

INKULOUS_EXPORT int core_follower_spawn(double x, double y, double z, int tribe) {
  return simulation().followers().spawn(x, y, z, tribe);
}

INKULOUS_EXPORT int core_follower_count(void) { return simulation().followers().count(); }

INKULOUS_EXPORT void core_followers_clear(void) { simulation().followers().clear(); }

INKULOUS_EXPORT float* core_follower_instances(void) {
  // const_cast because the ABI deals in plain pointers; the JS side only reads.
  return const_cast<float*>(simulation().followers().instances());
}

INKULOUS_EXPORT int core_follower_instance_floats(void) {
  return inkulous::kFollowerInstanceFloats;
}

INKULOUS_EXPORT void core_follower_set_selected(int id, int selected) {
  simulation().followers().set_selected(id, selected != 0);
  simulation().followers().refresh_instances();
}

INKULOUS_EXPORT void core_follower_clear_selection(void) {
  simulation().followers().clear_selection();
  simulation().followers().refresh_instances();
}

INKULOUS_EXPORT int core_follower_selected_count(void) {
  return simulation().followers().selected_count();
}

INKULOUS_EXPORT void core_set_command_tribe(int tribe) {
  simulation().followers().set_command_tribe(tribe >= 0 && tribe < inkulous::kMaxTribes ? tribe
                                                                                        : -1);
}

INKULOUS_EXPORT int core_command_tribe(void) { return simulation().followers().command_tribe(); }

INKULOUS_EXPORT int core_follower_order_move(double x, double y, double z) {
  const int routed = simulation().followers().order_move_selected(x, y, z);
  simulation().followers().refresh_instances();
  return routed;
}

INKULOUS_EXPORT int core_follower_order_attack(double x, double y, double z) {
  const int routed = simulation().followers().order_attack_selected(x, y, z);
  simulation().followers().refresh_instances();
  return routed;
}

INKULOUS_EXPORT int core_follower_route(int id) {
  std::vector<inkulous::NavPoint> route;
  if (!simulation().followers().route(id, route)) {
    return -1;
  }
  return write_route(route);
}

INKULOUS_EXPORT float* core_route_points(void) { return route_points().data(); }

INKULOUS_EXPORT double core_follower_speed(void) { return simulation().followers().speed(); }

INKULOUS_EXPORT void core_follower_set_speed(double speed) {
  simulation().followers().set_speed(speed);
}

INKULOUS_EXPORT int core_follower_hut(int id) { return simulation().followers().hut(id); }

INKULOUS_EXPORT int core_follower_tree(int id) { return simulation().followers().tree(id); }

INKULOUS_EXPORT int core_follower_boat(int id) { return simulation().followers().boat(id); }

INKULOUS_EXPORT int core_follower_passage(int id) {
  return static_cast<int>(simulation().followers().passage(id));
}

INKULOUS_EXPORT int core_follower_role(int id) {
  inkulous::FollowerSet& followers = simulation().followers();
  if (id < 0 || id >= followers.count()) {
    return -1;
  }
  return static_cast<int>(followers.role(id));
}

INKULOUS_EXPORT int core_follower_set_role(int id, int role) {
  return simulation().followers().set_role(id, static_cast<inkulous::Role>(role)) ? 1 : 0;
}

INKULOUS_EXPORT double core_follower_health(int id) {
  inkulous::FollowerSet& followers = simulation().followers();
  if (id < 0 || id >= followers.count()) {
    return 0.0;
  }
  return followers.health(id);
}

INKULOUS_EXPORT double core_follower_max_health(void) { return inkulous::kFollowerHealth; }

INKULOUS_EXPORT void core_follower_set_health(int id, double health) {
  simulation().followers().set_health(id, health);
}

INKULOUS_EXPORT int core_follower_target(int id) { return simulation().followers().target(id); }

INKULOUS_EXPORT int core_follower_returning(int id) {
  return simulation().followers().returning(id) ? 1 : 0;
}

INKULOUS_EXPORT int core_follower_channel_target(int id) {
  return simulation().followers().channel_target(id);
}

INKULOUS_EXPORT double core_follower_channel(int id) {
  return simulation().followers().channel(id);
}

INKULOUS_EXPORT int core_follower_convert(int id, int tribe) {
  return simulation().followers().convert(id, tribe) ? 1 : 0;
}

INKULOUS_EXPORT double core_role_reach(int role) {
  return role >= 0 && role < inkulous::kRoleCount ? inkulous::kRoleStats[role].reach : 0.0;
}

INKULOUS_EXPORT double core_role_aggro(int role) {
  return role >= 0 && role < inkulous::kRoleCount ? inkulous::kRoleStats[role].aggro : 0.0;
}

INKULOUS_EXPORT double core_engage_leash(void) { return inkulous::kEngageLeash; }

INKULOUS_EXPORT double core_convert_seconds(void) {
  return inkulous::role_stats(inkulous::Role::kPreacher).convert_seconds;
}

}  // extern "C"
