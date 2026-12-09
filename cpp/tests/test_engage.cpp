// Taking someone on: an idle fighter's aggro, the chase and its leash,
// answering a blow, the attack-move, a preacher's channel (completed and
// broken), a firewarrior's bolt, and a guard tower's garrison.

#include <doctest/doctest.h>

#include "support.hpp"

using namespace testing_support;
using inkulous::EventType;
using inkulous::HutKind;
using inkulous::Role;

namespace {

const Vec3 kHome = {0.0, 0.0, 1.0};
const Vec3 kEast = {1.0, 0.0, 0.0};
const Vec3 kNorth = {0.0, 1.0, 0.0};

// A fine grid, so a follower stands where it is put, a few hundredths apart.
constexpr int kFine = 32;

std::int32_t put(World& world, const Vec3& at, std::int32_t tribe, Role role = Role::kBrave) {
  const std::int32_t id = world.sim.followers().spawn_at(at.data(), tribe);
  REQUIRE(id >= 0);
  if (role != Role::kBrave) REQUIRE(world.sim.followers().set_role(id, role));
  return id;
}

double apart(World& world, std::int32_t a, std::int32_t b) {
  return angle(world.sim.followers().direction(a), world.sim.followers().direction(b)) * kRadius;
}

// Events of `type` the last step raised.
int events_of(World& world, EventType type) {
  int found = 0;
  const auto& events = world.sim.events();
  for (std::int32_t i = 0; i < events.count(); ++i) {
    if (events.data()[i].type == static_cast<float>(type)) ++found;
  }
  return found;
}

}  // namespace

TEST_CASE("an idle warrior takes on an enemy in its aggro, kills it, and walks back") {
  World world(kFine);
  auto& followers = world.sim.followers();
  const std::int32_t warrior = put(world, kHome, 0, Role::kWarrior);
  const Vec3 near = step_towards(kHome, kEast, 0.1);
  const std::int32_t enemy = put(world, near, 1);
  const double aggro = inkulous::role_stats(Role::kWarrior).aggro;
  const double reach = inkulous::role_stats(Role::kWarrior).reach;
  REQUIRE(apart(world, warrior, enemy) < aggro);
  REQUIRE(apart(world, warrior, enemy) > reach);

  world.sim.run_steps(1);
  CHECK(followers.target(warrior) == enemy);
  CHECK(followers.is_walking(warrior));

  // He closes, strikes, and the brave is gone.
  world.run_until(15.0, [&] { return followers.count() == 1; });
  REQUIRE(followers.count() == 1);
  CHECK(followers.role(0) == Role::kWarrior);
  CHECK(followers.target(0) == -1);
  // Then back to where he stood.
  world.run_until(10.0, [&] { return !followers.is_walking(0) && !followers.returning(0); });
  CHECK(angle(world.where(0), kHome) * kRadius < inkulous::kFollowerSpacing * 3.0);
}

TEST_CASE("nobody is taken on outside the aggro, and a brave never takes anyone on") {
  World world(kFine);
  auto& followers = world.sim.followers();
  const std::int32_t warrior = put(world, kHome, 0, Role::kWarrior);
  const std::int32_t brave = put(world, step_towards(kHome, kNorth, 0.05), 0);
  put(world, step_towards(kHome, kEast, 0.25), 1);
  world.run(2.0);
  CHECK(followers.target(warrior) == -1);
  CHECK(followers.target(brave) == -1);
  CHECK_FALSE(followers.is_walking(warrior));
}

TEST_CASE("a chase is given up at the leash, and the chaser walks back") {
  World world(kFine);
  auto& followers = world.sim.followers();
  const std::int32_t warrior = put(world, kHome, 0, Role::kWarrior);
  const Vec3 near = step_towards(kHome, kEast, 0.12);
  const std::int32_t quarry = put(world, near, 1);
  world.sim.run_steps(1);
  REQUIRE(followers.target(warrior) == quarry);

  // The quarry runs, slower than he does but with a head start he cannot
  // make up inside the leash.
  const Vec3 away = step_towards(kHome, kEast, 1.0);
  REQUIRE(followers.order_move({quarry}, away[0], away[1], away[2]) == 1);

  bool returned = false;
  double furthest = 0.0;
  for (int step = 0; step < 400 && !returned; ++step) {
    world.sim.run_steps(1);
    furthest = std::max(furthest, angle(world.where(warrior), kHome) * kRadius);
    returned = followers.returning(warrior);
  }
  REQUIRE(returned);
  CHECK(followers.target(warrior) == -1);
  // Within a step's walk of the leash, never further.
  CHECK(furthest <= inkulous::kEngageLeash + 0.01);
  CHECK(followers.health(quarry) == inkulous::kFollowerHealth);

  world.run_until(15.0, [&] { return !followers.returning(warrior); });
  CHECK(angle(world.where(warrior), kHome) * kRadius < inkulous::kFollowerSpacing * 3.0);
}

TEST_CASE("a warrior answers whoever struck him, from beyond his aggro") {
  World world(kFine);
  auto& followers = world.sim.followers();
  const std::int32_t warrior = put(world, kHome, 0, Role::kWarrior);
  const std::int32_t far_off = put(world, step_towards(kHome, kEast, 0.2), 1, Role::kWarrior);
  REQUIRE(apart(world, warrior, far_off) > inkulous::role_stats(Role::kWarrior).aggro);
  world.sim.run_steps(1);
  REQUIRE(followers.target(warrior) == -1);

  followers.apply_damage({{warrior, 1, far_off, inkulous::DamageKind::kRanged, 10.0}});
  world.sim.run_steps(1);
  CHECK(followers.target(warrior) == far_off);
  CHECK(followers.is_walking(warrior));
}

TEST_CASE("a plain move walks past an enemy; an attack-move takes it on, then walks on") {
  const Vec3 enemy_at = step_towards(kHome, kEast, 0.2);
  const Vec3 beyond = step_towards(kHome, kEast, 0.4);
  // Off to the side of the line, outside a warrior's reach but inside his aggro.
  const Vec3 aside = step_towards(enemy_at, kNorth, 0.08);

  SUBCASE("plain") {
    World world(kFine);
    auto& followers = world.sim.followers();
    const std::int32_t warrior = put(world, kHome, 0, Role::kWarrior);
    const std::int32_t enemy = put(world, aside, 1);
    REQUIRE(followers.order_move({warrior}, beyond[0], beyond[1], beyond[2]) == 1);
    world.run_until(12.0, [&] { return !followers.is_walking(warrior); });
    // Arrived, and from there the brave is in his aggro: he has only just
    // turned to it, and has not had time to reach it.
    CHECK(angle(world.where(warrior), beyond) * kRadius < 0.05);
    CHECK(followers.health(enemy) == inkulous::kFollowerHealth);
  }
  SUBCASE("attack") {
    World world(kFine);
    auto& followers = world.sim.followers();
    const std::int32_t warrior = put(world, kHome, 0, Role::kWarrior);
    put(world, aside, 1);
    REQUIRE(followers.order_attack({warrior}, beyond[0], beyond[1], beyond[2]) == 1);
    CHECK(followers.attack_moving(warrior));
    world.run_until(20.0, [&] { return followers.count() == 1; });
    REQUIRE(followers.count() == 1);
    // And on to where he was sent.
    world.run_until(15.0, [&] { return !followers.attack_moving(0); });
    CHECK(angle(world.where(0), beyond) * kRadius < 0.05);
  }
}

TEST_CASE("a preacher talks an enemy brave round") {
  World world(kFine);
  auto& followers = world.sim.followers();
  const std::int32_t preacher = put(world, kHome, 0, Role::kPreacher);
  const std::int32_t brave = put(world, step_towards(kHome, kEast, 0.05), 1);
  const double needed = inkulous::role_stats(Role::kPreacher).convert_seconds;

  world.run(needed * 0.5);
  CHECK(followers.channel_target(preacher) == brave);
  CHECK(followers.channel(preacher) > needed * 0.4);
  CHECK(followers.tribe(brave) == 1);

  bool event = false;
  world.run_until(needed, [&] {
    event = event || events_of(world, EventType::kConverted) > 0;
    return followers.tribe(brave) == 0;
  });
  // The step that turned him raised the event.
  event = event || events_of(world, EventType::kConverted) > 0;
  CHECK(followers.tribe(brave) == 0);
  CHECK(event);
  CHECK(followers.channel_target(preacher) == -1);
  CHECK(followers.role(brave) == Role::kBrave);
}

TEST_CASE("a preacher never talks to a shaman, a preacher or a firewarrior") {
  World world(kFine);
  auto& followers = world.sim.followers();
  const std::int32_t preacher = put(world, kHome, 0, Role::kPreacher);
  const std::int32_t shaman = put(world, step_towards(kHome, kEast, 0.04), 1);
  REQUIRE(followers.make_shaman(shaman));
  put(world, step_towards(kHome, kNorth, 0.04), 1, Role::kPreacher);
  put(world, step_towards(kHome, kNorth, -0.04), 1, Role::kFirewarrior);
  world.run(1.0);
  CHECK(followers.channel_target(preacher) == -1);
}

TEST_CASE("a preacher struck loses the channel and starts again") {
  World world(kFine);
  auto& followers = world.sim.followers();
  const std::int32_t preacher = put(world, kHome, 0, Role::kPreacher);
  const std::int32_t brave = put(world, step_towards(kHome, kEast, 0.05), 1);
  const double needed = inkulous::role_stats(Role::kPreacher).convert_seconds;

  world.run(needed * 0.75);
  REQUIRE(followers.channel(preacher) > needed * 0.7);
  followers.apply_damage({{preacher, 1, brave, inkulous::DamageKind::kSpell, 5.0}});
  CHECK(followers.channel(preacher) == 0.0);
  CHECK(followers.channel_target(preacher) == -1);

  // What would have finished the first sermon is not enough for the second.
  world.run(needed * 0.5);
  CHECK(followers.tribe(brave) == 1);
  world.run(needed * 0.6);
  CHECK(followers.tribe(brave) == 0);
}

TEST_CASE("a firewarrior's bolt lands at once, then rests") {
  World world(kFine);
  auto& followers = world.sim.followers();
  const auto& stats = inkulous::role_stats(Role::kFirewarrior);
  const std::int32_t shooter = put(world, kHome, 0, Role::kFirewarrior);
  const std::int32_t enemy = put(world, step_towards(kHome, kEast, 0.08), 1);
  REQUIRE(apart(world, shooter, enemy) <= stats.reach);
  REQUIRE(apart(world, shooter, enemy) > inkulous::role_stats(Role::kWarrior).reach);

  world.sim.run_steps(1);
  CHECK(followers.health(enemy) == doctest::Approx(inkulous::kFollowerHealth - stats.shot_damage));
  REQUIRE(events_of(world, EventType::kBolt) == 1);
  const auto& bolt = world.sim.events().data()[0];
  CHECK(bolt.source_id == static_cast<float>(shooter));
  CHECK(bolt.kind == static_cast<float>(inkulous::DamageKind::kRanged));
  // From the shooter to the one hit.
  const double origin[3] = {bolt.ox, bolt.oy, bolt.oz};
  const double hit[3] = {bolt.x, bolt.y, bolt.z};
  CHECK(angle(origin, followers.direction(shooter)) < 1e-5);
  CHECK(angle(hit, followers.direction(enemy)) < 1e-5);

  // Nothing more until the bolt is ready again.
  world.run(stats.shot_seconds * 0.9);
  CHECK(followers.health(enemy) == doctest::Approx(inkulous::kFollowerHealth - stats.shot_damage));
  world.run(stats.shot_seconds * 0.2);
  CHECK(followers.health(enemy) ==
        doctest::Approx(inkulous::kFollowerHealth - 2.0 * stats.shot_damage));
}

TEST_CASE("a guard tower takes one fighter, who shoots from it further than on foot") {
  World world(kFine);
  auto& sim = world.sim;
  auto& followers = sim.followers();
  sim.stores().set_wood(0, 100);
  const std::int32_t tower =
      sim.huts().place(kHome[0], kHome[1], kHome[2], 0.0, 1.0, 0.0, 0, HutKind::kTower);
  REQUIRE(tower >= 0);
  CHECK(sim.stores().wood(0) == 100 - inkulous::hut_rules(HutKind::kTower).wood);

  const Vec3 nearby = step_towards(kHome, kNorth, 0.2);
  const std::int32_t brave = put(world, nearby, 0);
  const std::int32_t warrior = put(world, step_towards(nearby, kEast, 0.03), 0, Role::kWarrior);
  // A brave is turned away; the warrior goes in.
  CHECK(sim.huts().order_enter({brave}, tower) == 0);
  REQUIRE(sim.huts().order_enter({warrior}, tower) == 1);
  world.run_until(10.0, [&] { return sim.huts().occupants(tower) == 1; });
  REQUIRE(sim.huts().occupants(tower) == 1);
  CHECK(sim.huts().garrison(tower) == static_cast<std::int32_t>(Role::kWarrior));
  CHECK(followers.count() == 1);
  // Full: nobody else.
  const std::int32_t second = put(world, nearby, 0, Role::kFirewarrior);
  CHECK(sim.huts().order_enter({second}, tower) == 0);
  followers.remove(second);

  // An enemy past anyone's reach on foot, inside the tower's.
  const Vec3 out_there = step_towards(kHome, kEast, 0.17);
  const std::int32_t enemy = put(world, out_there, 1);
  REQUIRE(angle(followers.direction(enemy), sim.huts().direction(tower)) * kRadius <
          inkulous::kTowerReach);
  world.sim.run_steps(1);
  CHECK(followers.health(enemy) ==
        doctest::Approx(inkulous::kFollowerHealth - inkulous::kTowerShotDamage));
  CHECK(events_of(world, EventType::kBolt) == 1);

  // It keeps shooting until he falls.
  world.run_until(30.0, [&] { return followers.count() == 1; });
  CHECK(followers.count() == 1);
  CHECK(followers.tribe(0) == 0);

  // Emptied, the garrison comes out as what he went in as.
  CHECK(sim.huts().eject(tower) == 1);
  CHECK(sim.huts().garrison(tower) == -1);
  CHECK(followers.role(followers.count() - 1) == Role::kWarrior);
}

TEST_CASE("a temple makes a preacher and a fire hut a firewarrior") {
  for (const HutKind kind : {HutKind::kTemple, HutKind::kFireHut}) {
    CAPTURE(static_cast<int>(kind));
    World world(kFine);
    auto& sim = world.sim;
    const auto& rules = inkulous::hut_rules(kind);
    sim.stores().set_wood(0, rules.wood + rules.trainee_wood);
    const std::int32_t hut = sim.huts().place(kHome[0], kHome[1], kHome[2], 0.0, 1.0, 0.0, 0, kind);
    REQUIRE(hut >= 0);
    put(world, step_towards(kHome, kNorth, 0.2), 0);
    REQUIRE(sim.huts().order_enter({0}, hut) == 1);
    world.run_until(10.0, [&] { return sim.huts().occupants(hut) == 1; });
    REQUIRE(sim.huts().occupants(hut) == 1);
    CHECK(sim.stores().wood(0) == 0);
    world.run(rules.train_seconds + 0.1);
    REQUIRE(sim.followers().count() == 1);
    CHECK(sim.followers().role(0) == rules.trains);
  }
}
