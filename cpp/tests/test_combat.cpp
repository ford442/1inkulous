// The fight: warriors wear down the nearest enemy in reach; braves never fight.

#include <doctest/doctest.h>

#include "support.hpp"

using namespace testing_support;
using inkulous::Role;

namespace {

const Vec3 kHome = {0.0, 0.0, 1.0};

std::int32_t spawn(World& world, const Vec3& at, std::int32_t tribe, Role role = Role::kBrave) {
  const std::int32_t id = world.sim.followers().spawn(at[0], at[1], at[2], tribe);
  if (role != Role::kBrave) world.sim.followers().set_role(id, role);
  return id;
}

}  // namespace

TEST_CASE("two braves of different tribes side by side do not fight") {
  World world;
  const std::int32_t a = spawn(world, kHome, 0);
  const std::int32_t b = spawn(world, kHome, 1);
  world.run(3.0);
  CHECK(world.sim.followers().health(a) == inkulous::kFollowerHealth);
  CHECK(world.sim.followers().health(b) == inkulous::kFollowerHealth);
}

TEST_CASE("a warrior wears an enemy down on the fixed step") {
  World world;
  const std::int32_t warrior = spawn(world, kHome, 0, Role::kWarrior);
  const std::int32_t enemy = spawn(world, kHome, 1);
  REQUIRE(warrior >= 0);
  REQUIRE(enemy >= 0);

  world.run(1.0);
  const double dps = inkulous::role_stats(Role::kWarrior).damage_per_second;
  CHECK(within(world.sim.followers().health(enemy), inkulous::kFollowerHealth - dps, 0.05));
  // The warrior is unhurt: the enemy is a brave.
  CHECK(world.sim.followers().health(warrior) == inkulous::kFollowerHealth);

  // Five seconds in all kills it, and it leaves the set.
  world.run(inkulous::kFollowerHealth / dps);
  CHECK(world.sim.followers().count() == 1);
  CHECK(world.sim.followers().role(0) == Role::kWarrior);
}

TEST_CASE("a warrior leaves its own tribe alone") {
  World world;
  const std::int32_t warrior = spawn(world, kHome, 0, Role::kWarrior);
  const std::int32_t friend_ = spawn(world, kHome, 0);
  world.run(3.0);
  CHECK(world.sim.followers().health(warrior) == inkulous::kFollowerHealth);
  CHECK(world.sim.followers().health(friend_) == inkulous::kFollowerHealth);
}

TEST_CASE("an enemy out of reach is not touched") {
  World world;
  spawn(world, kHome, 0, Role::kWarrior);
  const Vec3 far_away = step_towards(kHome, {1.0, 0.0, 0.0}, 0.5);
  const std::int32_t enemy = spawn(world, far_away, 1);
  world.run(3.0);
  CHECK(world.sim.followers().health(enemy) == inkulous::kFollowerHealth);
}

TEST_CASE("two warriors fight each other to the death, and one is left") {
  World world;
  spawn(world, kHome, 0, Role::kWarrior);
  spawn(world, kHome, 1, Role::kWarrior);
  world.run(inkulous::kFollowerHealth / inkulous::role_stats(Role::kWarrior).damage_per_second +
            2.0);
  CHECK(world.sim.followers().count() <= 1);
}

TEST_CASE("every role's reach and aggro fit inside the fight's index") {
  // The core's static_assert says the same; these are the numbers it protects.
  for (const auto& stats : inkulous::kRoleStats) {
    CHECK(stats.reach <= inkulous::kSeekReach);
    CHECK(stats.aggro <= inkulous::kSeekReach);
  }
}

TEST_CASE("a death event identifies the victim and the last blow for one step") {
  World world;
  World without_events;
  for (World* w : {&world, &without_events}) {
    REQUIRE(spawn(*w, kHome, 0, Role::kWarrior) == 0);
    const auto victim = spawn(*w, kHome, 1);
    REQUIRE(victim == 1);
    w->sim.followers().set_health(victim, 1.0);
  }
  without_events.sim.followers().set_events(nullptr);
  world.sim.run_steps(1);
  without_events.sim.run_steps(1);
  CHECK(world.sim.state_hash() == without_events.sim.state_hash());
  REQUIRE(world.sim.events().count() == 1);
  const auto& death = world.sim.events().data()[0];
  CHECK(death.type == static_cast<float>(inkulous::EventType::kDeath));
  CHECK(death.tribe == 1);
  CHECK(death.source_tribe == 0);
  CHECK(death.source_id == 0);
  CHECK(death.kind == static_cast<float>(inkulous::DamageKind::kMelee));
  CHECK(death.role == static_cast<float>(Role::kBrave));
  CHECK(death.shaman == 0);
  CHECK(world.sim.step_count() == 1);
  CHECK(death.z > 0.9f);
  world.sim.run_steps(1);
  CHECK(world.sim.events().count() == 0);
}

TEST_CASE("step events are bounded and pending events enter the next step") {
  inkulous::StepEvents events;
  const double direction[] = {0, 0, 1};
  for (int i = 0; i < inkulous::kMaxStepEvents + 1; ++i) {
    events.add(inkulous::make_event(inkulous::EventType::kHutPlaced, i, direction));
  }

  CHECK(events.count() == 0);
  events.begin();
  CHECK(events.count() == inkulous::kMaxStepEvents);
  events.add(inkulous::make_event(inkulous::EventType::kBirth, 0, direction));
  CHECK(events.count() == inkulous::kMaxStepEvents);
  events.end();
  events.begin();
  CHECK(events.count() == 0);
}

TEST_CASE("other damage callers retain their attribution until removal") {
  World world;
  const auto victim = spawn(world, kHome, 1);
  REQUIRE(victim >= 0);
  world.sim.followers().apply_damage(
      {{victim, 2, -1, inkulous::DamageKind::kBuilding, inkulous::kFollowerHealth}});
  world.sim.run_steps(1);
  REQUIRE(world.sim.events().count() == 1);
  const auto& death = world.sim.events().data()[0];
  CHECK(death.source_tribe == 2);
  CHECK(death.source_id == -1);
  CHECK(death.kind == static_cast<float>(inkulous::DamageKind::kBuilding));
}
