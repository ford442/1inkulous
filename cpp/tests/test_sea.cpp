// The sea layer of the nav graph: the same A* over water a boat can float on.

#include <cstdint>
#include <vector>

#include "support.hpp"

using namespace inkulous;
using namespace testing_support;

namespace {

// Two polar continents with an ocean between them: land north of `north` and
// south of `south` (polar angles, in radians), water in the band between.
HeightFn two_continents(double north, double south) {
  return [north, south](const Vec3& d) {
    const double polar = std::acos(std::max(-1.0, std::min(1.0, d[1])));
    return (polar < north || polar > south) ? static_cast<double>(kLand) : 0.0;
  };
}

}  // namespace

TEST_CASE("sailable is water clear of the shore, with a margin a boat can come alongside") {
  World world(16, two_continents(0.6, 2.5));
  auto& nav = world.sim.nav();
  // Mid-ocean: open water.
  const std::int32_t mid = nav.nearest_node(1.0, 0.0, 0.0);
  REQUIRE(nav.wet(mid));
  CHECK(nav.open_water(mid));
  CHECK(nav.sailable(mid));
  // Land is never sailable.
  const std::int32_t pole = nav.nearest_node(0.0, 1.0, 0.0);
  CHECK_FALSE(nav.sailable(pole));
  // Every wet node next to the shore is in the margin: sailable, not open.
  std::int32_t margin = 0;
  std::int32_t docks = 0;
  for (std::int32_t node = 0; node < nav.node_count(); ++node) {
    if (nav.dockside(node)) {
      ++docks;
      CHECK(nav.walkable(node));
    }
    if (!nav.wet(node)) {
      continue;
    }
    bool shore = false;
    for (std::int32_t link = nav.neighbor_offsets()[node]; link < nav.neighbor_offsets()[node + 1];
         ++link) {
      shore = shore || nav.dry(nav.neighbors()[link]);
    }
    if (shore) {
      ++margin;
      CHECK_FALSE(nav.open_water(node));
      CHECK(nav.sailable(node));
    }
  }
  CHECK(margin > 0);
  CHECK(docks > 0);
}

TEST_CASE("a pond or a narrow creek is not sailable") {
  // A pond a cell across on a dry planet: no node in it has only wet
  // neighbours, so there is no open water, and so no margin either.
  World world(16, [](const Vec3& d) {
    const Vec3 at = normalized({1.0, 0.0, 0.0});
    return angle(d, at) < 0.08 ? 0.0 : static_cast<double>(kLand);
  });
  auto& nav = world.sim.nav();
  const std::int32_t pond = nav.nearest_node(1.0, 0.0, 0.0);
  REQUIRE(nav.wet(pond));
  CHECK_FALSE(nav.sailable(pond));
  CHECK(nav.nearest_sailable_node(1.0, 0.0, 0.0) < 0);
}

TEST_CASE("the sea layer finds a route across an ocean wider than Land Bridge's range") {
  World world(16, two_continents(0.6, 2.5));
  auto& nav = world.sim.nav();
  const double bridge = kSpellRules[static_cast<std::int32_t>(Spell::kLandBridge)].range;

  // The narrowest crossing between the two continents is wider than any
  // bridge: every pair of shore nodes, one each side, is further apart.
  const std::int32_t north_dock = nav.nearest_dockside_node(0.0, 0.8, 0.6);
  const std::int32_t south_dock = nav.nearest_dockside_node(0.0, -0.8, 0.6);
  REQUIRE(north_dock >= 0);
  REQUIRE(south_dock >= 0);
  const Vec3 n = {nav.direction(north_dock)[0], nav.direction(north_dock)[1],
                  nav.direction(north_dock)[2]};
  const Vec3 s = {nav.direction(south_dock)[0], nav.direction(south_dock)[1],
                  nav.direction(south_dock)[2]};
  CHECK(angle(n, s) * nav.planet_radius() > bridge);

  // On foot there is no way.
  std::vector<std::int32_t> land;
  CHECK_FALSE(nav.find_path(north_dock, south_dock, land));
  CHECK_FALSE(nav.find_path(north_dock, south_dock, land, NavLayer::kLand));

  // Afloat there is: from the water off one coast to the water off the other.
  const std::int32_t from = nav.nearest_sailable_node(n[0], n[1], n[2]);
  const std::int32_t to = nav.nearest_sailable_node(s[0], s[1], s[2]);
  REQUIRE(from >= 0);
  REQUIRE(to >= 0);
  std::vector<std::int32_t> sea;
  REQUIRE(nav.find_path(from, to, sea, NavLayer::kSea));
  REQUIRE_FALSE(sea.empty());
  CHECK(sea.back() == to);
  for (const std::int32_t node : sea) {
    CHECK(nav.sailable(node));
  }
  // And the route string-pulls into legs a boat can float along.
  NavPoint start;
  start.node = from;
  for (int k = 0; k < 3; ++k) start.dir[k] = nav.direction(from)[k];
  NavPoint goal;
  goal.node = to;
  for (int k = 0; k < 3; ++k) goal.dir[k] = nav.direction(to)[k];
  std::vector<NavPoint> legs;
  nav.smooth_path(start, sea, goal, legs, NavLayer::kSea);
  REQUIRE_FALSE(legs.empty());
  CHECK(legs.size() <= sea.size() + 1);
  NavPoint anchor = start;
  for (const NavPoint& leg : legs) {
    CHECK(nav.clear_line(anchor.dir, anchor.node, leg.dir, NavLayer::kSea));
    anchor = leg;
  }
}

TEST_CASE("the sea layer does not cross land, and land routes are what they were") {
  // A dry planet but for one ocean at each pole: two seas, no strait.
  World world(16, [](const Vec3& d) {
    const double polar = std::acos(std::max(-1.0, std::min(1.0, d[1])));
    return (polar < 0.7 || polar > 2.44) ? 0.0 : static_cast<double>(kLand);
  });
  auto& nav = world.sim.nav();
  const std::int32_t north = nav.nearest_sailable_node(0.0, 1.0, 0.0);
  const std::int32_t south = nav.nearest_sailable_node(0.0, -1.0, 0.0);
  REQUIRE(north >= 0);
  REQUIRE(south >= 0);
  std::vector<std::int32_t> route;
  CHECK_FALSE(nav.find_path(north, south, route, NavLayer::kSea));
  // A sea route ends where it was asked to, on water, never on land.
  const std::int32_t land = nav.nearest_walkable_node(1.0, 0.0, 0.0);
  CHECK_FALSE(nav.find_path(north, land, route, NavLayer::kSea));
  const double from[3] = {nav.direction(north)[0], nav.direction(north)[1],
                          nav.direction(north)[2]};
  const double to[3] = {nav.direction(south)[0], nav.direction(south)[1], nav.direction(south)[2]};
  CHECK_FALSE(nav.clear_line(from, north, to, NavLayer::kSea));

  // The land layer is the land search: the same route, node for node.
  const std::int32_t a = nav.nearest_walkable_node(1.0, 0.1, 0.0);
  const std::int32_t b = nav.nearest_walkable_node(-1.0, -0.1, 0.2);
  std::vector<std::int32_t> plain;
  std::vector<std::int32_t> layered;
  REQUIRE(nav.find_path(a, b, plain));
  REQUIRE(nav.find_path(a, b, layered, NavLayer::kLand));
  CHECK(plain == layered);
}
