// The core's tribe AI: thinks every couple of seconds, does at most one thing.

#include <doctest/doctest.h>

#include "support.hpp"

using namespace testing_support;
using inkulous::AiAction;

namespace {

const Vec3 kHome = {0.0, 0.0, 1.0};

// Tribe 1: a shaman and a few braves, with trees nearby to cut.
void settle_tribe(World& world, std::int32_t braves) {
  world.sim.shamans().spawn(kHome[0], kHome[1], kHome[2], 1);
  for (std::int32_t i = 0; i < braves; ++i) {
    world.sim.followers().spawn(kHome[0], kHome[1], kHome[2], 1);
  }
  for (const Vec3& direction :
       {Vec3{0.2, 0.0, 1.0}, Vec3{-0.2, 0.0, 1.0}, Vec3{0.0, 0.2, 1.0}, Vec3{0.0, -0.2, 1.0}}) {
    const Vec3 at = normalized(direction);
    world.sim.trees().plant(at[0], at[1], at[2]);
  }
}

}  // namespace

TEST_CASE("nothing plays a tribe until it is handed one") {
  World world;
  settle_tribe(world, 4);
  CHECK_FALSE(world.sim.ai().enabled(1));
  world.run(10.0);
  CHECK(world.sim.ai().thinks(1) == 0);
  CHECK(world.sim.huts().count() == 0);
}

TEST_CASE("a tribe with no shaman and no hut cannot be handed over") {
  World world;
  CHECK_FALSE(world.sim.ai().enable(1));
  CHECK_FALSE(world.sim.ai().enable(99));
  CHECK_FALSE(world.sim.ai().enabled(1));
}

TEST_CASE("it thinks every few seconds and does at most one thing each time") {
  World world;
  settle_tribe(world, 5);
  REQUIRE(world.sim.ai().enable(1));
  CHECK(world.sim.ai().enabled(1));

  world.run(inkulous::kAiThinkSeconds * 4.0 + 0.5);
  const std::int32_t thinks = world.sim.ai().thinks(1);
  CHECK(thinks >= 3);
  CHECK(thinks <= 5);
  CHECK(world.sim.ai().actions(1) <= thinks);
  CHECK(world.sim.ai().actions(1) >= 1);
  const auto last = static_cast<std::int32_t>(world.sim.ai().last_action(1));
  CHECK(last >= static_cast<std::int32_t>(AiAction::kWait));
  CHECK(last <= static_cast<std::int32_t>(AiAction::kSettle));
}

TEST_CASE("it builds its first hut and fells trees for wood") {
  World world;
  settle_tribe(world, 6);
  REQUIRE(world.sim.ai().enable(1));
  world.run_until(60.0,
                  [&] { return world.sim.huts().count() >= 1 && world.sim.stores().wood(1) > 0; });
  CHECK(world.sim.huts().count() >= 1);
  CHECK(world.sim.huts().tribe(0) == 1);
}

TEST_CASE("handing a tribe back stops its thinking") {
  World world;
  settle_tribe(world, 4);
  REQUIRE(world.sim.ai().enable(1));
  world.run(5.0);
  const std::int32_t thinks = world.sim.ai().thinks(1);
  world.sim.ai().disable(1);
  CHECK_FALSE(world.sim.ai().enabled(1));
  world.run(10.0);
  CHECK(world.sim.ai().thinks(1) == thinks);
}

TEST_CASE("at the population target the AI empties dwellings and cancels incoming braves") {
  World world(24);
  world.sim.shamans().spawn(kHome[0], kHome[1], kHome[2], 1);
  const Vec3 pad = step_towards(kHome, {0.0, 1.0, 0.0}, 0.3);
  const std::int32_t hut = world.sim.huts().place(pad[0], pad[1], pad[2], 1.0, 0.0, 0.0, 1,
                                                  inkulous::HutKind::kDwelling);
  REQUIRE(hut >= 0);
  const auto first = world.sim.followers().spawn(kHome[0], kHome[1], kHome[2], 1);
  REQUIRE(world.sim.huts().order_enter({first}, hut) == 1);
  world.run_until(20.0, [&] { return world.sim.huts().occupants(hut) == 1; });
  REQUIRE(world.sim.huts().occupants(hut) == 1);
  const auto incoming = world.sim.followers().spawn(kHome[0], kHome[1], kHome[2], 1);
  REQUIRE(world.sim.huts().order_enter({incoming}, hut) == 1);
  for (int i = 3; i < inkulous::kAiPopulationTarget; ++i) {
    world.sim.followers().spawn(kHome[0], kHome[1], kHome[2], 1);
  }
  inkulous::AiPersonality weights;
  weights.hut_cap = 1;
  REQUIRE(world.sim.ai().configure(1, weights));
  REQUIRE(world.sim.ai().enable(1));
  world.run(inkulous::kAiThinkSeconds);
  CHECK(world.sim.shamans().population(1) == inkulous::kAiPopulationTarget);
  CHECK(world.sim.huts().occupants(hut) == 0);
  CHECK(world.sim.huts().incoming(hut) == 0);
  world.run(60.0);
  CHECK(world.sim.shamans().population(1) == inkulous::kAiPopulationTarget);
}

namespace {

std::int32_t huts_of(World& world, std::int32_t tribe, inkulous::HutKind kind) {
  std::int32_t total = 0;
  for (std::int32_t h = 0; h < world.sim.huts().count(); ++h) {
    if (world.sim.huts().tribe(h) == tribe &&
        world.sim.huts().kind(h) == static_cast<std::int32_t>(kind)) {
      ++total;
    }
  }
  return total;
}

std::int32_t with_role(World& world, std::int32_t tribe, inkulous::Role role) {
  std::int32_t total = 0;
  for (std::int32_t f = 0; f < world.sim.followers().count(); ++f) {
    if (world.sim.followers().tribe(f) == tribe && world.sim.followers().role(f) == role) {
      ++total;
    }
  }
  return total;
}

// Tribe 1 on open flat ground with wood to spend and hands to spend it.
void rich_tribe(World& world) {
  settle_tribe(world, 12);
  world.sim.stores().set_wood(1, 400);
  world.sim.shamans().set_mana(1, 1000.0);
}

}  // namespace

TEST_CASE("the default personality builds and trains none of the newer roles") {
  World world(24);
  rich_tribe(world);
  REQUIRE(world.sim.ai().enable(1));
  world.run(150.0);
  CHECK(huts_of(world, 1, inkulous::HutKind::kTraining) >= 1);
  CHECK(huts_of(world, 1, inkulous::HutKind::kTemple) == 0);
  CHECK(huts_of(world, 1, inkulous::HutKind::kFireHut) == 0);
  CHECK(huts_of(world, 1, inkulous::HutKind::kTower) == 0);
  CHECK(with_role(world, 1, inkulous::Role::kPreacher) == 0);
  CHECK(with_role(world, 1, inkulous::Role::kFirewarrior) == 0);
}

TEST_CASE("a personality that wants them builds a temple, a fire hut and a tower, and fills them") {
  World world(24);
  rich_tribe(world);
  inkulous::AiPersonality weights;
  weights.hut_cap = 6;
  weights.preachers = 1;
  weights.firewarriors = 2;
  weights.towers = 1;
  weights.settle = 0;
  REQUIRE(world.sim.ai().configure(1, weights));
  REQUIRE(world.sim.ai().enable(1));
  bool garrisoned = false;
  bool preached = false;
  world.run_until(400.0, [&] {
    for (std::int32_t h = 0; h < world.sim.huts().count(); ++h) {
      garrisoned = garrisoned || world.sim.huts().garrison(h) >= 0;
    }
    preached = preached || world.sim.ai().last_action(1) == AiAction::kPreach;
    return garrisoned && with_role(world, 1, inkulous::Role::kPreacher) >= 1 &&
           with_role(world, 1, inkulous::Role::kFirewarrior) >= 1;
  });
  CHECK(huts_of(world, 1, inkulous::HutKind::kTemple) == 1);
  CHECK(huts_of(world, 1, inkulous::HutKind::kFireHut) == 1);
  CHECK(huts_of(world, 1, inkulous::HutKind::kTower) == 1);
  CHECK(garrisoned);
  CHECK(with_role(world, 1, inkulous::Role::kPreacher) >= 1);
  CHECK(with_role(world, 1, inkulous::Role::kFirewarrior) >= 1);
}

TEST_CASE("idle preachers are sent at the nearest enemy brave, with an escort") {
  World world(24);
  settle_tribe(world, 0);
  auto& followers = world.sim.followers();
  const std::int32_t preacher = followers.spawn(kHome[0], kHome[1], kHome[2], 1);
  REQUIRE(followers.set_role(preacher, inkulous::Role::kPreacher));
  const std::int32_t guard = followers.spawn(kHome[0], kHome[1], kHome[2], 1);
  REQUIRE(followers.set_role(guard, inkulous::Role::kWarrior));
  // In the preacher's sight, past the warrior's eye.
  const Vec3 there = step_towards(kHome, {1.0, 0.0, 0.0}, 0.2);
  followers.spawn(there[0], there[1], there[2], 2);
  inkulous::AiPersonality weights;
  weights.escort = 1;
  weights.muster = 5;
  REQUIRE(world.sim.ai().configure(1, weights));
  REQUIRE(world.sim.ai().enable(1));
  world.run_until(10.0, [&] { return world.sim.ai().last_action(1) == AiAction::kPreach; });
  REQUIRE(world.sim.ai().last_action(1) == AiAction::kPreach);
  CHECK(followers.attack_moving(preacher));
  CHECK(followers.attack_moving(guard));
}

TEST_CASE("a personality that defends turns out on enemies in the village") {
  for (const bool defend : {false, true}) {
    CAPTURE(defend);
    World world(24);
    settle_tribe(world, 0);
    auto& followers = world.sim.followers();
    const std::int32_t guard = followers.spawn(kHome[0], kHome[1], kHome[2], 1);
    REQUIRE(followers.set_role(guard, inkulous::Role::kWarrior));
    // Inside the village, outside his own eye.
    const Vec3 there = step_towards(kHome, {1.0, 0.0, 0.0}, 0.3);
    followers.spawn(there[0], there[1], there[2], 2);
    inkulous::AiPersonality weights;
    weights.defend = defend;
    weights.muster = 5;
    REQUIRE(world.sim.ai().configure(1, weights));
    REQUIRE(world.sim.ai().enable(1));
    bool defended = false;
    world.run_until(10.0, [&] {
      defended = defended || world.sim.ai().last_action(1) == AiAction::kDefend;
      return defended;
    });
    CHECK(defended == defend);
  }
}
