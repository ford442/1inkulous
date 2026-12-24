// Fog of war: what a tribe's followers, huts and boats see, what it keeps
// having seen, and what that stops spells and the AI from doing.

#include <cstddef>
#include <cstdint>
#include <vector>

#include <doctest/doctest.h>

#include "support.hpp"

using namespace inkulous;
using namespace testing_support;

namespace {

const Vec3 kHome = {0.0, 0.0, 1.0};
// A fine enough planet that a cell (0.065 rad) is small beside a sight radius.
constexpr int kFine = 24;

Vec3 east(double angle_from_home) { return step_towards(kHome, {1.0, 0.0, 0.0}, angle_from_home); }

bool sees(World& world, std::int32_t tribe, const Vec3& at) {
  return world.sim.vision().sees(tribe, at.data());
}
bool knows(World& world, std::int32_t tribe, const Vec3& at) {
  return world.sim.vision().knows(tribe, at.data());
}

SpellTarget aimed(const Vec3& at) {
  SpellTarget target;
  for (int k = 0; k < 3; ++k) target.at[k] = at[static_cast<std::size_t>(k)];
  return target;
}

std::vector<std::uint8_t> view_of(World& world, std::int32_t tribe) {
  const std::uint8_t* view = world.sim.vision().view(tribe);
  REQUIRE(view != nullptr);
  return {view, view + world.sim.nav().node_count()};
}

}  // namespace

TEST_CASE("before the first step nothing is hidden") {
  World world(kFine);
  world.sim.followers().spawn(kHome[0], kHome[1], kHome[2], 0);
  CHECK_FALSE(world.sim.vision().computed());
  CHECK(sees(world, 0, east(2.0)));
  for (const std::uint8_t node : view_of(world, 0)) {
    REQUIRE(node == kViewVisible);
  }
  world.run(0.05);
  CHECK(world.sim.vision().computed());
  CHECK_FALSE(sees(world, 0, east(2.0)));
}

TEST_CASE("a follower sees a disc round itself, for its own tribe only") {
  World world(kFine);
  world.sim.followers().spawn(kHome[0], kHome[1], kHome[2], 0);
  world.look();
  const double sight = kRoleStats[static_cast<std::size_t>(Role::kBrave)].sight;
  CHECK(sees(world, 0, kHome));
  CHECK(sees(world, 0, east(sight - 0.07)));
  CHECK_FALSE(sees(world, 0, east(sight + 0.07)));
  CHECK_FALSE(sees(world, 1, kHome));
  CHECK_FALSE(knows(world, 1, kHome));
  // Out of range, and no tribe at all, hide nothing.
  CHECK(sees(world, -1, east(2.0)));
}

TEST_CASE("ground walked away from stays explored, but is no longer visible") {
  World world(kFine);
  const std::int32_t walker = world.sim.followers().spawn(kHome[0], kHome[1], kHome[2], 0);
  world.look();
  const Vec3 away = east(1.0);
  CHECK_FALSE(knows(world, 0, away));
  world.sim.followers().order_move({walker}, away[0], away[1], away[2]);
  world.run_until(120.0, [&] { return !world.sim.followers().is_walking(walker); });
  world.look();
  CHECK(sees(world, 0, away));
  CHECK_FALSE(sees(world, 0, kHome));
  CHECK(knows(world, 0, kHome));
  // Everything on the way was seen too.
  CHECK(knows(world, 0, east(0.5)));
}

TEST_CASE("huts see too, and a guard tower sees furthest") {
  World world(kFine);
  world.sim.stores().set_wood(0, 100);
  const Vec3 far_side = {0.0, 0.0, -1.0};
  REQUIRE(world.sim.huts().place(kHome[0], kHome[1], kHome[2], 0.0, 1.0, 0.0, 0,
                                 HutKind::kDwelling) >= 0);
  REQUIRE(world.sim.huts().place(far_side[0], far_side[1], far_side[2], 0.0, 1.0, 0.0, 0,
                                 HutKind::kTower) >= 0);
  world.look();
  const double beyond = 0.4;
  CHECK_FALSE(sees(world, 0, east(beyond)));
  CHECK(sees(world, 0, step_towards(far_side, {1.0, 0.0, 0.0}, beyond)));
}

TEST_CASE("the view is a byte a node: unexplored, explored or visible") {
  World world(kFine);
  const std::int32_t walker = world.sim.followers().spawn(kHome[0], kHome[1], kHome[2], 0);
  world.look();
  const std::uint32_t before = world.sim.vision().revision();
  const Vec3 away = east(0.8);
  world.sim.followers().order_move({walker}, away[0], away[1], away[2]);
  world.run_until(120.0, [&] { return !world.sim.followers().is_walking(walker); });
  world.look();
  CHECK(world.sim.vision().revision() > before);
  const std::vector<std::uint8_t> view = view_of(world, 0);
  const auto at = [&](const Vec3& d) {
    return view[static_cast<std::size_t>(world.sim.nav().nearest_node(d[0], d[1], d[2]))];
  };
  CHECK(at(away) == kViewVisible);
  CHECK(at(kHome) == kViewExplored);
  CHECK(at({0.0, 0.0, -1.0}) == kViewUnexplored);
  CHECK(world.sim.vision().view(kMaxTribes) == nullptr);
  CHECK(world.sim.vision().view(-1) == nullptr);
}

TEST_CASE("a spell goes only where the tribe can see") {
  World world(kFine);
  auto& shamans = world.sim.shamans();
  REQUIRE(shamans.spawn(kHome[0], kHome[1], kHome[2], 0) >= 0);
  shamans.set_mana(0, 1000.0);
  world.look();
  const double range = spell_rules(Spell::kBlast).range;
  // Her spells reach further than her eyes: in range, and in fog.
  const Vec3 target = east(range - 0.01);
  REQUIRE(kShamanSight + 0.04 < range);
  CHECK(shamans.check(Spell::kBlast, 0, aimed(target)) == SpellResult::kFogged);
  CHECK(shamans.cast(Spell::kBlast, 0, aimed(target)) == SpellResult::kFogged);
  CHECK(shamans.casting(0) == -1);
  // Too far is still too far, whatever can be seen there.
  CHECK(shamans.check(Spell::kBlast, 0, aimed(east(range + 0.2))) == SpellResult::kOutOfRange);
  // A scout over there, and it goes ahead.
  REQUIRE(world.sim.followers().spawn(target[0], target[1], target[2], 0) >= 0);
  world.look();
  CHECK(shamans.check(Spell::kBlast, 0, aimed(target)) == SpellResult::kOk);
}

TEST_CASE("a cast whose target falls into fog fizzles, with nothing spent") {
  World world(kFine);
  auto& shamans = world.sim.shamans();
  REQUIRE(shamans.spawn(kHome[0], kHome[1], kHome[2], 0) >= 0);
  shamans.set_mana(0, 1000.0);
  const Vec3 target = east(spell_rules(Spell::kBlast).range - 0.01);
  const std::int32_t scout = world.sim.followers().spawn(target[0], target[1], target[2], 0);
  world.look();
  REQUIRE(shamans.cast(Spell::kBlast, 0, aimed(target)) == SpellResult::kOk);
  world.sim.followers().remove(scout);
  world.run_until(5.0, [&] { return shamans.casting(0) == -1; });
  CHECK(shamans.last_end(0).result == SpellResult::kFogged);
  CHECK(shamans.mana(0) >= 1000.0 - 1.0);
}

TEST_CASE("Lightning strikes nobody it cannot see") {
  World world(kFine);
  auto& shamans = world.sim.shamans();
  REQUIRE(shamans.spawn(kHome[0], kHome[1], kHome[2], 0) >= 0);
  shamans.set_mana(0, 1000.0);
  world.look();
  // Aimed at the last ground she sees, with the enemy just past it, inside the
  // bolt's disc.
  double edge = 0.0;
  while (sees(world, 0, east(edge + 0.01))) edge += 0.01;
  const Vec3 victim = east(edge + 0.02);
  REQUIRE_FALSE(sees(world, 0, victim));
  REQUIRE(world.sim.followers().spawn(victim[0], victim[1], victim[2], 1) >= 0);
  CHECK(shamans.check(Spell::kLightning, 0, aimed(east(edge))) == SpellResult::kNothing);
}

TEST_CASE("the AI casts only at enemies it can see") {
  for (const bool seen : {false, true}) {
    CAPTURE(seen);
    World world(kFine);
    auto& followers = world.sim.followers();
    world.sim.shamans().spawn(kHome[0], kHome[1], kHome[2], 1);
    world.sim.shamans().set_mana(1, 1000.0);
    // In her spell's reach either way; past her eyes or not.
    const double out = seen ? 0.18 : 0.28;
    REQUIRE(out < spell_rules(Spell::kBlast).range);
    for (const double side : {0.0, 0.02}) {
      const Vec3 there = step_towards(east(out), {0.0, 1.0, 0.0}, side);
      followers.spawn(there[0], there[1], there[2], 2);
    }
    AiPersonality personality;
    personality.patch = 2;
    REQUIRE(world.sim.ai().configure(1, personality));
    REQUIRE(world.sim.ai().enable(1));
    bool cast = false;
    world.run_until(4.0, [&] {
      cast = cast || world.sim.ai().last_action(1) == AiAction::kCast;
      return cast;
    });
    CHECK(cast == seen);
  }
}

TEST_CASE("preachers with nobody in sight go looking for someone to talk to") {
  World world(kFine);
  auto& followers = world.sim.followers();
  world.sim.shamans().spawn(kHome[0], kHome[1], kHome[2], 1);
  const std::int32_t preacher = followers.spawn(kHome[0], kHome[1], kHome[2], 1);
  REQUIRE(followers.set_role(preacher, Role::kPreacher));
  const Vec3 far_side = {0.0, 0.0, -1.0};
  followers.spawn(far_side[0], far_side[1], far_side[2], 2);
  AiPersonality personality;
  personality.patch = 0;
  REQUIRE(world.sim.ai().configure(1, personality));
  REQUIRE(world.sim.ai().enable(1));
  world.run_until(10.0, [&] { return followers.is_walking(preacher); });
  CHECK(followers.is_walking(preacher));
}

TEST_CASE("knowing of no enemy, the AI sends its fighters to look, and finds them") {
  World world(kFine);
  auto& followers = world.sim.followers();
  world.sim.shamans().spawn(kHome[0], kHome[1], kHome[2], 1);
  const std::int32_t warrior = followers.spawn(kHome[0], kHome[1], kHome[2], 1);
  REQUIRE(followers.set_role(warrior, Role::kWarrior));
  // The enemy shaman on the other side of the planet, never seen.
  const Vec3 far_side = {0.0, 0.0, -1.0};
  world.sim.shamans().spawn(far_side[0], far_side[1], far_side[2], 0);
  AiPersonality personality;
  personality.patch = 0;
  REQUIRE(world.sim.ai().configure(1, personality));
  REQUIRE(world.sim.ai().enable(1));
  world.run_until(30.0, [&] { return followers.attack_moving(warrior); });
  CHECK(followers.attack_moving(warrior));
  CHECK_FALSE(sees(world, 1, far_side));
  world.run_until(600.0, [&] { return followers.fallen(0); });
  CHECK(followers.fallen(0));
}

TEST_CASE("what a tribe has seen is part of the state, and of a snapshot") {
  const auto play = [](World& world, double to) {
    const std::int32_t walker = world.sim.followers().spawn(kHome[0], kHome[1], kHome[2], 0);
    const Vec3 away = east(to);
    world.sim.followers().order_move({walker}, away[0], away[1], away[2]);
    world.run(8.0);
  };
  World first(kFine);
  play(first, 0.6);
  World again(kFine);
  play(again, 0.6);
  CHECK(first.sim.state_hash() == again.sim.state_hash());
  CHECK(view_of(first, 0) == view_of(again, 0));

  std::vector<std::uint8_t> bytes(first.sim.snapshot_size());
  REQUIRE(first.sim.save_snapshot(bytes.data()) == bytes.size());
  World loaded(kFine);
  REQUIRE(loaded.sim.load_snapshot(bytes.data(), bytes.size()) == SnapshotError::kOk);
  CHECK(loaded.sim.state_hash() == first.sim.state_hash());
  CHECK(view_of(loaded, 0) == view_of(first, 0));
  CHECK(knows(loaded, 0, kHome));

  // Clearing the world forgets it all.
  loaded.sim.clear_world();
  CHECK_FALSE(loaded.sim.vision().computed());
}
