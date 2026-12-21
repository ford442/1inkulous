// ABI shims for huts, wood and trees.

#include "1inkulous/core_abi.h"

#include "1inkulous/core.hpp"
#include "core_abi_internal.hpp"

#include <vector>

namespace {

using inkulous::abi::simulation;
using inkulous::abi::route_points;
using inkulous::abi::write_route;

}  // namespace

extern "C" {

// --- huts -----------------------------------------------------------------

INKULOUS_EXPORT int core_hut_site(double x, double y, double z, int kind, int tribe) {
  return static_cast<int>(
      simulation().huts().check_site(x, y, z, static_cast<inkulous::HutKind>(kind), tribe));
}

INKULOUS_EXPORT float* core_hut_site_point(void) {
  return const_cast<float*>(simulation().huts().site_point());
}

INKULOUS_EXPORT int core_hut_place(
    double x, double y, double z, double hx, double hy, double hz, int tribe, int kind) {
  const int id =
      simulation().huts().place(x, y, z, hx, hy, hz, tribe, static_cast<inkulous::HutKind>(kind));
  if (id >= 0) {
    simulation().followers().refresh_instances();
  }
  return id;
}

INKULOUS_EXPORT int core_hut_cost(int kind, int tribe) {
  return simulation().huts().cost(static_cast<inkulous::HutKind>(kind), tribe);
}

INKULOUS_EXPORT int core_hut_count(void) { return simulation().huts().count(); }

INKULOUS_EXPORT void core_huts_clear(void) { simulation().huts().clear(); }

INKULOUS_EXPORT float* core_hut_instances(void) {
  return const_cast<float*>(simulation().huts().instances());
}

INKULOUS_EXPORT int core_hut_instance_floats(void) { return inkulous::kHutInstanceFloats; }

INKULOUS_EXPORT int core_hut_occupants(int id) { return simulation().huts().occupants(id); }

INKULOUS_EXPORT int core_huts_housed(void) { return simulation().huts().housed(); }

INKULOUS_EXPORT int core_hut_tribe(int id) { return simulation().huts().tribe(id); }

INKULOUS_EXPORT int core_hut_kind(int id) { return simulation().huts().kind(id); }

INKULOUS_EXPORT int core_hut_order_enter(int id) {
  const int sent = simulation().huts().order_enter_selected(id);
  simulation().followers().refresh_instances();
  return sent;
}

INKULOUS_EXPORT int core_hut_eject(int id) {
  const int out = simulation().huts().eject(id);
  simulation().followers().refresh_instances();
  return out;
}

INKULOUS_EXPORT double core_hut_radius(void) { return inkulous::kHutRadius; }

INKULOUS_EXPORT int core_hut_capacity(void) { return inkulous::kHutCapacity; }

INKULOUS_EXPORT int core_training_capacity(void) { return inkulous::kTrainingCapacity; }

INKULOUS_EXPORT int core_warrior_cost(void) { return inkulous::kWarriorWoodCost; }

INKULOUS_EXPORT double core_train_seconds(void) { return inkulous::kTrainSeconds; }

INKULOUS_EXPORT int core_hut_kind_capacity(int kind) {
  const auto k = static_cast<inkulous::HutKind>(kind);
  return inkulous::known_hut_kind(k) ? inkulous::hut_rules(k).capacity : 0;
}

INKULOUS_EXPORT int core_hut_trainee_cost(int kind) {
  const auto k = static_cast<inkulous::HutKind>(kind);
  return inkulous::trains(k) ? inkulous::hut_rules(k).trainee_wood : 0;
}

INKULOUS_EXPORT double core_hut_train_seconds(int kind) {
  const auto k = static_cast<inkulous::HutKind>(kind);
  return inkulous::trains(k) ? inkulous::hut_rules(k).train_seconds : 0.0;
}

INKULOUS_EXPORT double core_tower_reach(void) { return inkulous::kTowerReach; }

INKULOUS_EXPORT int core_hut_garrison(int id) { return simulation().huts().garrison(id); }

// --- wood and trees -------------------------------------------------------

INKULOUS_EXPORT int core_boat_spawn(double x, double y, double z, int tribe) {
  return simulation().boats().spawn(x, y, z, tribe);
}

INKULOUS_EXPORT int core_boat_count(void) { return simulation().boats().count(); }

INKULOUS_EXPORT void core_boats_clear(void) { simulation().boats().clear(); }

INKULOUS_EXPORT float* core_boat_instances(void) {
  return const_cast<float*>(simulation().boats().instances());
}

INKULOUS_EXPORT int core_boat_instance_floats(void) { return inkulous::kBoatInstanceFloats; }

INKULOUS_EXPORT int core_boat_tribe(int id) { return simulation().boats().tribe(id); }

INKULOUS_EXPORT int core_boat_state(int id) { return simulation().boats().state(id); }

INKULOUS_EXPORT int core_boat_passengers(int id) { return simulation().boats().passengers(id); }

INKULOUS_EXPORT int core_boat_incoming(int id) {
  return id >= 0 && id < simulation().boats().count() ? simulation().boats().incoming(id) : -1;
}

INKULOUS_EXPORT int core_boat_dock(int id) { return simulation().boats().dock(id); }

INKULOUS_EXPORT double core_boat_health(int id) { return simulation().boats().health(id); }

INKULOUS_EXPORT void core_boat_set_health(int id, double health) {
  simulation().boats().set_health(id, health);
}

INKULOUS_EXPORT int core_boat_order_board(int id) {
  return simulation().boats().order_board_selected(id);
}

INKULOUS_EXPORT int core_boat_order_sail(int id, double x, double y, double z) {
  return simulation().boats().order_sail(id, x, y, z) ? 1 : 0;
}

INKULOUS_EXPORT int core_boat_route(int id) {
  std::vector<inkulous::NavPoint> route;
  if (!simulation().boats().route(id, route)) {
    return -1;
  }
  return write_route(route);
}

INKULOUS_EXPORT int core_boat_capacity(void) { return inkulous::kBoatCapacity; }

INKULOUS_EXPORT double core_boat_max_health(void) { return inkulous::kBoatHealth; }

INKULOUS_EXPORT int core_boat_cost(void) { return inkulous::kBoatWoodCost; }

INKULOUS_EXPORT double core_boat_build_seconds(void) { return inkulous::kBoatBuildSeconds; }

INKULOUS_EXPORT double core_boat_speed(void) {
  return inkulous::kVehicleRules[inkulous::kBoatRow].speed;
}

INKULOUS_EXPORT double core_boat_dock_reach(void) { return inkulous::kDockReach; }

INKULOUS_EXPORT int core_wood(int tribe) { return simulation().stores().wood(tribe); }

INKULOUS_EXPORT void core_wood_set(int tribe, int wood) {
  simulation().stores().set_wood(tribe, wood);
}

INKULOUS_EXPORT int core_trees_spawn(int count) {
  return simulation().trees().spawn(count, simulation().random());
}

INKULOUS_EXPORT int core_tree_count(void) { return simulation().trees().count(); }

INKULOUS_EXPORT void core_trees_clear(void) { simulation().trees().clear(); }

INKULOUS_EXPORT float* core_tree_instances(void) {
  return const_cast<float*>(simulation().trees().instances());
}

INKULOUS_EXPORT int core_tree_instance_floats(void) { return inkulous::kTreeInstanceFloats; }

INKULOUS_EXPORT int core_tree_order_chop(int id) {
  return simulation().trees().order_chop_selected(id);
}

INKULOUS_EXPORT double core_tree_progress(int id) { return simulation().trees().progress(id); }

INKULOUS_EXPORT int core_tree_wood(void) { return inkulous::kWoodPerTree; }

INKULOUS_EXPORT double core_tree_chop_seconds(void) { return inkulous::kChopSeconds; }

}  // extern "C"
