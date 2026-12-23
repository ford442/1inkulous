// ABI shims for the navigation grid, terrain and worlds.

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

// --- navigation grid ------------------------------------------------------

INKULOUS_EXPORT int core_nav_alloc(int node_count, int link_count) {
  return simulation().nav().allocate(node_count, link_count) ? 1 : 0;
}

INKULOUS_EXPORT float* core_nav_directions(void) { return simulation().nav().directions(); }

INKULOUS_EXPORT float* core_nav_heights(void) { return simulation().nav().heights(); }

INKULOUS_EXPORT const char* core_visibility_ptr(int tribe) {
  return reinterpret_cast<const char*>(simulation().vision().view(tribe));
}

INKULOUS_EXPORT int* core_nav_neighbor_offsets(void) {
  return simulation().nav().neighbor_offsets();
}

INKULOUS_EXPORT int* core_nav_neighbors(void) { return simulation().nav().neighbors(); }

INKULOUS_EXPORT void core_nav_commit(double planet_radius, double max_slope) {
  simulation().nav().commit(planet_radius, max_slope);
  // The heights written before commit are the seed, and the mesh was built
  // from the same field: nothing for it to copy back yet.
  simulation().terrain().clear_dirty();
}

INKULOUS_EXPORT int core_nav_node_count(void) { return simulation().nav().node_count(); }

INKULOUS_EXPORT int core_nav_ready(void) { return simulation().nav().ready() ? 1 : 0; }

INKULOUS_EXPORT int core_nav_nearest_walkable(double x, double y, double z) {
  return simulation().nav().nearest_walkable_node(x, y, z);
}

INKULOUS_EXPORT int core_nav_route(
    double x0, double y0, double z0, double x1, double y1, double z1, int smooth) {
  inkulous::NavGrid& nav = simulation().nav();
  if (!nav.ready()) {
    return -1;
  }
  const int from = nav.nearest_walkable_node(x0, y0, z0);
  const int to = nav.nearest_walkable_node(x1, y1, z1);
  std::vector<int> nodes;
  if (from < 0 || to < 0 || !nav.find_path(from, to, nodes)) {
    return -1;
  }

  std::vector<inkulous::NavPoint> route;
  if (smooth == 0) {
    for (const int node : nodes) {
      inkulous::NavPoint point;
      const float* d = nav.direction(node);
      point.dir[0] = d[0];
      point.dir[1] = d[1];
      point.dir[2] = d[2];
      point.node = node;
      route.push_back(point);
    }
    return write_route(route);
  }

  inkulous::NavPoint start;
  start.dir[0] = x0;
  start.dir[1] = y0;
  start.dir[2] = z0;
  start.node = from;
  inkulous::NavPoint goal;
  const float* d = nav.direction(to);
  goal.dir[0] = d[0];
  goal.dir[1] = d[1];
  goal.dir[2] = d[2];
  goal.node = to;
  nav.smooth_path(start, nodes, goal, route);
  return write_route(route);
}

// --- terrain --------------------------------------------------------------

INKULOUS_EXPORT void core_terrain_set_max_height(double max_height) {
  simulation().terrain().set_max_height(max_height);
}

INKULOUS_EXPORT double core_terrain_max_height(void) { return simulation().terrain().max_height(); }

INKULOUS_EXPORT double core_terrain_height_at(double x, double y, double z) {
  const double dir[3] = {x, y, z};
  return simulation().terrain().height_at(dir);
}

INKULOUS_EXPORT int core_terrain_sculpt(
    double x, double y, double z, double angular_radius, double delta) {
  const double centre[3] = {x, y, z};
  const inkulous::NodeRange moved = simulation().terrain().sculpt(centre, angular_radius, delta);
  return moved.empty() ? 0 : 1;
}

INKULOUS_EXPORT int core_terrain_flatten(
    double x, double y, double z, double angular_radius, double target_height, double rate) {
  const double centre[3] = {x, y, z};
  const inkulous::NodeRange moved =
      simulation().terrain().flatten(centre, angular_radius, target_height, rate);
  return moved.empty() ? 0 : 1;
}

INKULOUS_EXPORT int core_terrain_dirty_first(void) { return simulation().terrain().dirty().first; }

INKULOUS_EXPORT int core_terrain_dirty_last(void) { return simulation().terrain().dirty().last; }

INKULOUS_EXPORT void core_terrain_clear_dirty(void) { simulation().terrain().clear_dirty(); }

// --- worlds ---------------------------------------------------------------

INKULOUS_EXPORT int core_terrain_generate(int seed,
                                          double land,
                                          int continents,
                                          double continent_size,
                                          double continent_weight,
                                          double frequency,
                                          int octaves,
                                          double persistence,
                                          double lacunarity,
                                          double warp,
                                          double ridges,
                                          double relief,
                                          double peak,
                                          int smoothing) {
  inkulous::WorldGenParams params;
  params.seed = static_cast<std::uint32_t>(seed);
  params.land = land;
  params.continents = continents;
  params.continent_size = continent_size;
  params.continent_weight = continent_weight;
  params.frequency = frequency;
  params.octaves = octaves;
  params.persistence = persistence;
  params.lacunarity = lacunarity;
  params.warp = warp;
  params.ridges = ridges;
  params.relief = relief;
  params.peak = peak;
  params.smoothing = smoothing;
  return simulation().terrain().generate(params);
}

INKULOUS_EXPORT void core_terrain_touch_all(void) { simulation().terrain().touch_all(); }

INKULOUS_EXPORT void core_world_clear(void) { simulation().clear_world(); }

}  // extern "C"
