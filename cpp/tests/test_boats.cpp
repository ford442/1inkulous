// Boats: the yard that launches them, boarding, sailing the sea layer and
// landing a party, and what the ground and the sky can do to one.

#include <cmath>
#include <cstdint>
#include <vector>

#include "support.hpp"

using namespace inkulous;
using namespace testing_support;

namespace {

constexpr double kPiForTests = 3.14159265358979323846;

// Two polar continents and an ocean between, far wider than a bridge: land
// within polar angle 0.6 of either pole, water everywhere else.
double polar_of(const Vec3& d) { return std::acos(std::max(-1.0, std::min(1.0, d[1]))); }
double polar_of(const double* d) { return polar_of(Vec3{d[0], d[1], d[2]}); }

HeightFn two_continents() {
  return [](const Vec3& d) {
    const double polar = polar_of(d);
    return (polar < 0.6 || polar > kPiForTests - 0.6) ? static_cast<double>(kLand) : 0.0;
  };
}

// A point on the meridian through +z, `polar` radians from the north pole.
Vec3 meridian(double polar) { return {0.0, std::cos(polar), std::sin(polar)}; }

constexpr int kResolution = 24;
constexpr int kCrossingResolution = 32;

struct Seas : World {
  explicit Seas(int resolution = kResolution) : World(resolution, two_continents()) {}

  std::int32_t warriors(std::int32_t count, double polar, std::int32_t tribe = 0) {
    std::int32_t first = -1;
    for (std::int32_t i = 0; i < count; ++i) {
      const Vec3 at = step_towards(meridian(polar), {1.0, 0.0, 0.0}, 0.03 * i);
      const std::int32_t id = sim.followers().spawn(at[0], at[1], at[2], tribe);
      REQUIRE(id >= 0);
      REQUIRE(sim.followers().set_role(id, Role::kWarrior));
      if (first < 0) first = id;
    }
    return first;
  }

  // A boat of `tribe` off the north coast, with `count` warriors aboard.
  std::int32_t loaded_boat(std::int32_t count, std::int32_t tribe = 0) {
    const Vec3 sea = meridian(0.68);
    const std::int32_t boat = sim.boats().spawn(sea[0], sea[1], sea[2], tribe);
    REQUIRE(boat >= 0);
    REQUIRE(sim.boats().dock(boat) >= 0);
    const std::int32_t before = sim.followers().count();
    warriors(count, 0.45, tribe);
    std::vector<std::int32_t> ids;
    for (std::int32_t f = before; f < sim.followers().count(); ++f) ids.push_back(f);
    REQUIRE(sim.boats().order_board(ids, boat) == count);
    for (const std::int32_t f : ids) {
      CHECK(sim.followers().passage(f) == Passage::kEmbarking);
      CHECK(sim.followers().boat(f) == boat);
    }
    run_until(30.0, [&] { return sim.boats().passengers(boat) == count; });
    REQUIRE(sim.boats().passengers(boat) == count);
    return boat;
  }

  std::int32_t events(EventType type) const {
    std::int32_t total = 0;
    const StepEvent* data = sim.events().data();
    for (std::int32_t i = 0; i < sim.events().count(); ++i) {
      if (data[i].type == static_cast<float>(type)) ++total;
    }
    return total;
  }
};

bool on_walkable_ground(World& world, std::int32_t follower) {
  const double* d = world.sim.followers().direction(follower);
  const std::int32_t node = world.sim.nav().locate(d, -1);
  SurfacePoint ground;
  return node >= 0 && world.sim.nav().footing(d, node, kStepSupport, ground);
}

}  // namespace

TEST_CASE("a boat yard stands on a shore, and only there") {
  Seas world;
  auto& huts = world.sim.huts();
  world.sim.stores().set_wood(0, 100);
  const Vec3 shore = meridian(0.45);
  const Vec3 inland = meridian(0.05);
  CHECK(huts.check_site(shore[0], shore[1], shore[2], HutKind::kBoatYard, 0) == HutSite::kOk);
  CHECK(huts.check_site(inland[0], inland[1], inland[2], HutKind::kBoatYard, 0) ==
        HutSite::kNoShore);
  // Any other kind does not care where the sea is.
  CHECK(huts.check_site(inland[0], inland[1], inland[2], HutKind::kTraining, 0) == HutSite::kOk);
  // And the sea itself is still water, not a shore.
  const Vec3 sea = meridian(0.9);
  CHECK(huts.check_site(sea[0], sea[1], sea[2], HutKind::kBoatYard, 0) == HutSite::kWater);
}

TEST_CASE("a brave sent into a yard builds a boat for its wood and launches it") {
  Seas world;
  world.sim.stores().set_wood(0, 100);
  const Vec3 shore = meridian(0.45);
  const std::int32_t yard =
      world.sim.huts().place(shore[0], shore[1], shore[2], 0.0, 1.0, 0.0, 0, HutKind::kBoatYard);
  REQUIRE(yard >= 0);
  const std::int32_t wood = world.sim.stores().wood(0);
  CHECK(wood == 100 - kHutRules[static_cast<std::int32_t>(HutKind::kBoatYard)].wood);

  const Vec3 near = meridian(0.25);
  const std::int32_t brave = world.sim.followers().spawn(near[0], near[1], near[2], 0);
  REQUIRE(brave >= 0);
  REQUIRE(world.sim.huts().order_enter({brave}, yard) == 1);
  world.run_until(20.0, [&] { return world.sim.huts().occupants(yard) == 1; });
  REQUIRE(world.sim.huts().occupants(yard) == 1);
  CHECK(world.sim.stores().wood(0) == wood - kBoatWoodCost);
  CHECK(world.sim.boats().count() == 0);

  bool launched = false;
  world.run_until(kBoatBuildSeconds + 1.0, [&] {
    launched = launched || world.events(EventType::kBoatLaunched) > 0;
    return world.sim.boats().count() > 0;
  });
  REQUIRE(world.sim.boats().count() == 1);
  CHECK(launched);
  CHECK(world.sim.boats().tribe(0) == 0);
  CHECK(world.sim.boats().state(0) == static_cast<std::int32_t>(BoatState::kMoored));
  CHECK(world.sim.boats().health(0) == doctest::Approx(kBoatHealth));
  // In the water beside the yard, and the builder back out of the door.
  CHECK(world.sim.nav().sailable(world.sim.nav().nearest_node(world.sim.boats().direction(0)[0],
                                                              world.sim.boats().direction(0)[1],
                                                              world.sim.boats().direction(0)[2])));
  CHECK(world.sim.huts().occupants(yard) == 0);
  CHECK(world.sim.followers().count() == 1);
  // A boat lies alongside where it was launched, ready to board.
  CHECK(world.sim.boats().dock(0) >= 0);
}

TEST_CASE("embark, sail and disembark moves a party across an ocean no bridge spans") {
  Seas world;
  const double bridge = kSpellRules[static_cast<std::int32_t>(Spell::kLandBridge)].range;
  // The ocean is wider than a bridge: no walking, no bridging.
  CHECK((kPiForTests - 1.2) * kRadius > bridge);

  const std::int32_t boat = world.loaded_boat(4);
  CHECK(world.sim.followers().count() == 0);
  // Aboard is still the tribe.
  world.run(0.1);
  CHECK(world.sim.shamans().population(0) == 4);

  const double moored_at = polar_of(world.sim.boats().direction(boat));
  const Vec3 far_shore = {0.0, std::cos(kPiForTests - 0.4), std::sin(kPiForTests - 0.4)};
  REQUIRE(world.sim.boats().order_sail(boat, far_shore[0], far_shore[1], far_shore[2]));
  CHECK(world.sim.boats().state(boat) == static_cast<std::int32_t>(BoatState::kLanding));
  world.run(0.5);
  // Under way: off the north coast and heading south.
  CHECK(polar_of(world.sim.boats().direction(boat)) > moored_at + 0.03);

  bool landed = false;
  world.run_until(120.0, [&] {
    landed = landed || world.events(EventType::kBoatLanded) > 0;
    return world.sim.followers().count() == 4;
  });
  REQUIRE(world.sim.followers().count() == 4);
  CHECK(landed);
  CHECK(world.sim.boats().passengers(boat) == 0);
  CHECK(world.sim.boats().state(boat) == static_cast<std::int32_t>(BoatState::kMoored));
  for (std::int32_t f = 0; f < 4; ++f) {
    CHECK(world.sim.followers().role(f) == Role::kWarrior);
    CHECK(world.sim.followers().health(f) == doctest::Approx(kFollowerHealth));
    CHECK(world.sim.followers().passage(f) == Passage::kDisembarking);
    CHECK(world.sim.followers().boat(f) == boat);
    // Ashore on the southern continent.
    CHECK(polar_of(world.sim.followers().direction(f)) > kPiForTests - 0.6 - 0.05);
  }
  // Walking up the beach, and ordinary followers once they get there.
  world.run_until(20.0, [&] {
    for (std::int32_t f = 0; f < 4; ++f) {
      if (world.sim.followers().passage(f) != Passage::kNone) return false;
    }
    return true;
  });
  for (std::int32_t f = 0; f < 4; ++f) {
    CHECK(world.sim.followers().passage(f) == Passage::kNone);
    CHECK(world.sim.followers().boat(f) == -1);
    CHECK(on_walkable_ground(world, f));
  }
}

TEST_CASE("only a tribe's own, never its shaman, board a boat lying alongside") {
  Seas world;
  const Vec3 sea = meridian(0.68);
  const std::int32_t boat = world.sim.boats().spawn(sea[0], sea[1], sea[2], 0);
  REQUIRE(boat >= 0);
  const Vec3 at = meridian(0.4);
  const std::int32_t shaman = world.sim.shamans().spawn(at[0], at[1], at[2], 0);
  const std::int32_t enemy = world.sim.followers().spawn(at[0], at[1], at[2], 1);
  REQUIRE(shaman >= 0);
  REQUIRE(enemy >= 0);
  CHECK(world.sim.boats().order_board({shaman, enemy}, boat) == 0);

  // Out at sea there is no dock to walk to.
  const Vec3 open = meridian(1.4);
  const std::int32_t adrift = world.sim.boats().spawn(open[0], open[1], open[2], 0);
  REQUIRE(adrift >= 0);
  CHECK(world.sim.boats().dock(adrift) == -1);
  const std::int32_t brave = world.sim.followers().spawn(at[0], at[1], at[2], 0);
  CHECK(world.sim.boats().order_board({brave}, adrift) == 0);

  // A boat holds no more than its capacity, counting those on their way.
  const std::int32_t first = world.warriors(kBoatCapacity + 2, 0.45);
  std::vector<std::int32_t> crowd;
  for (std::int32_t f = first; f < world.sim.followers().count(); ++f) crowd.push_back(f);
  CHECK(world.sim.boats().order_board(crowd, boat) == kBoatCapacity);
  CHECK(world.sim.boats().incoming(boat) == kBoatCapacity);
  CHECK(world.sim.boats().order_board(crowd, boat) == 0);
  // Any other order is the end of boarding.
  world.sim.followers().order_move({first}, at[0], at[1], at[2]);
  CHECK(world.sim.followers().passage(first) == Passage::kNone);
  CHECK(world.sim.boats().incoming(boat) == kBoatCapacity - 1);
}

TEST_CASE("ground raised under a boat beaches it, and its passengers step ashore") {
  SUBCASE("by sculpting") {
    Seas world;
    const std::int32_t boat = world.loaded_boat(3);
    REQUIRE(world.sim.followers().count() == 0);
    const double* at = world.sim.boats().direction(boat);
    REQUIRE_FALSE(world.sim.terrain().sculpt(at, 0.2, 0.02).empty());
    world.run(0.1);
    CHECK(world.sim.boats().state(boat) == static_cast<std::int32_t>(BoatState::kBeached));
    CHECK(world.sim.boats().passengers(boat) == 0);
    REQUIRE(world.sim.followers().count() == 3);
    world.run(2.0);
    for (std::int32_t f = 0; f < 3; ++f) {
      // Not left aboard, and not left in the water: on ground they can walk.
      CHECK(on_walkable_ground(world, f));
      CHECK(world.sim.followers().passage(f) == Passage::kNone);
    }
    // A beached boat goes nowhere.
    const Vec3 sea = meridian(1.2);
    CHECK_FALSE(world.sim.boats().order_sail(boat, sea[0], sea[1], sea[2]));
    // Water back under it floats it again.
    world.sim.terrain().flatten(world.sim.boats().direction(boat), 0.25, 0.0, 1.0);
    world.run(0.1);
    CHECK(world.sim.boats().state(boat) == static_cast<std::int32_t>(BoatState::kMoored));
  }

  SUBCASE("by a Blast") {
    Seas world;
    const std::int32_t boat = world.loaded_boat(2);
    const Vec3 coast = meridian(0.5);
    REQUIRE(world.sim.shamans().spawn(coast[0], coast[1], coast[2], 1) >= 0);
    world.sim.shamans().set_mana(1, 1000.0);
    world.look();
    SpellTarget target;
    for (int k = 0; k < 3; ++k) target.at[k] = world.sim.boats().direction(boat)[k];
    REQUIRE(world.sim.shamans().cast(Spell::kBlast, 1, target) == SpellResult::kOk);
    world.run_until(5.0, [&] { return world.sim.shamans().casting(1) == -1; });
    REQUIRE(world.sim.shamans().last_end(1).result == SpellResult::kOk);
    world.run(0.1);
    CHECK(world.sim.boats().state(boat) == static_cast<std::int32_t>(BoatState::kBeached));
    CHECK(world.sim.boats().passengers(boat) == 0);
    world.run(2.0);
    std::int32_t ashore = 0;
    for (std::int32_t f = 0; f < world.sim.followers().count(); ++f) {
      if (world.sim.followers().tribe(f) != 0) continue;
      ++ashore;
      CHECK(on_walkable_ground(world, f));
    }
    CHECK(ashore == 2);
  }

  SUBCASE("by a Land Bridge laid over it") {
    Seas world;
    const std::int32_t boat = world.loaded_boat(2);
    const Vec3 coast = meridian(0.5);
    REQUIRE(world.sim.shamans().spawn(coast[0], coast[1], coast[2], 1) >= 0);
    world.sim.shamans().set_mana(1, 1000.0);
    world.look();
    SpellTarget target;
    const Vec3 out = meridian(0.72);  // as far out as she can see
    for (int k = 0; k < 3; ++k) {
      target.at[k] = out[k];
      target.from[k] = coast[k];
    }
    REQUIRE(world.sim.shamans().cast(Spell::kLandBridge, 1, target) == SpellResult::kOk);
    world.run_until(5.0, [&] { return world.sim.shamans().casting(1) == -1; });
    REQUIRE(world.sim.shamans().last_end(1).result == SpellResult::kOk);
    world.run(0.1);
    CHECK(world.sim.boats().state(boat) == static_cast<std::int32_t>(BoatState::kBeached));
    world.run(2.0);
    std::int32_t ashore = 0;
    for (std::int32_t f = 0; f < world.sim.followers().count(); ++f) {
      if (world.sim.followers().tribe(f) != 0) continue;
      ++ashore;
      CHECK(on_walkable_ground(world, f));
    }
    CHECK(ashore == 2);
  }
}

TEST_CASE("a party landed on a spit and swamped is set down on dry ground, as anyone is") {
  Seas world;
  const std::int32_t boat = world.loaded_boat(3);
  const Vec3 far_shore = {0.0, std::cos(kPiForTests - 0.5), std::sin(kPiForTests - 0.5)};
  REQUIRE(world.sim.boats().order_sail(boat, far_shore[0], far_shore[1], far_shore[2]));
  world.run_until(120.0, [&] { return world.sim.followers().count() == 3; });
  REQUIRE(world.sim.followers().count() == 3);

  // Swamp the beach under them while they are still walking up it.
  const Vec3 caster = {0.05, std::cos(kPiForTests - 0.4), std::sin(kPiForTests - 0.4)};
  REQUIRE(world.sim.shamans().spawn(caster[0], caster[1], caster[2], 1) >= 0);
  world.sim.shamans().set_mana(1, 1000.0);
  world.look();
  SpellTarget target;
  for (int k = 0; k < 3; ++k) target.at[k] = world.sim.followers().direction(0)[k];
  REQUIRE(world.sim.shamans().cast(Spell::kSwamp, 1, target) == SpellResult::kOk);
  world.run_until(5.0, [&] { return world.sim.shamans().casting(1) == -1; });
  REQUIRE(world.sim.shamans().last_end(1).result == SpellResult::kOk);
  world.run(0.5);
  for (std::int32_t f = 0; f < world.sim.followers().count(); ++f) {
    if (world.sim.followers().tribe(f) != 0) continue;
    CHECK(on_walkable_ground(world, f));
  }
  // Whoever was caught was set down and stopped; whoever was not walks on
  // round the new water. Either way the walk up the beach ends ashore.
  world.run(15.0);
  for (std::int32_t f = 0; f < world.sim.followers().count(); ++f) {
    if (world.sim.followers().tribe(f) != 0) continue;
    CHECK(on_walkable_ground(world, f));
    CHECK(world.sim.followers().passage(f) == Passage::kNone);
  }
}

TEST_CASE("lightning strikes a loaded boat, and the second strike sinks it with all hands") {
  Seas world;
  const std::int32_t boat = world.loaded_boat(4);
  const Vec3 coast = meridian(0.5);
  REQUIRE(world.sim.shamans().spawn(coast[0], coast[1], coast[2], 1) >= 0);
  world.sim.shamans().set_mana(1, 1000.0);
  world.look();
  CHECK(world.sim.shamans().population(0) == 4);

  const auto strike = [&] {
    SpellTarget target;
    for (int k = 0; k < 3; ++k) target.at[k] = world.sim.boats().direction(boat)[k];
    REQUIRE(world.sim.shamans().cast(Spell::kLightning, 1, target) == SpellResult::kOk);
    world.run_until(5.0, [&] { return world.sim.shamans().casting(1) == -1; });
    REQUIRE(world.sim.shamans().last_end(1).result == SpellResult::kOk);
  };
  strike();
  world.run(0.1);
  REQUIRE(world.sim.boats().count() == 1);
  CHECK(world.sim.boats().health(boat) == doctest::Approx(kBoatHealth - kBoatStrikeDamage));
  CHECK(world.sim.boats().passengers(boat) == 4);

  world.run(spell_rules(Spell::kLightning).cooldown_seconds + 0.1);
  strike();
  std::int32_t drowned = 0;
  bool sunk = false;
  world.run_until(1.0, [&] {
    drowned += world.events(EventType::kDeath);
    sunk = sunk || world.events(EventType::kBoatSunk) > 0;
    return world.sim.boats().count() == 0;
  });
  world.run(0.1);
  drowned += world.events(EventType::kDeath);
  CHECK(world.sim.boats().count() == 0);
  CHECK(sunk);
  CHECK(drowned == 4);
  CHECK(world.sim.shamans().population(0) == 0);
}

TEST_CASE("a boat sails anywhere on the sea it can reach, and nowhere else") {
  Seas world;
  const Vec3 sea = meridian(0.68);
  const std::int32_t boat = world.sim.boats().spawn(sea[0], sea[1], sea[2], 0);
  REQUIRE(boat >= 0);
  const Vec3 open = {1.0, 0.0, 0.0};
  REQUIRE(world.sim.boats().order_sail(boat, open[0], open[1], open[2]));
  CHECK(world.sim.boats().state(boat) == static_cast<std::int32_t>(BoatState::kSailing));
  bool cast_off = world.events(EventType::kBoatSailed) > 0;
  world.run_until(60.0, [&] {
    cast_off = cast_off || world.events(EventType::kBoatSailed) > 0;
    return world.sim.boats().state(boat) == static_cast<std::int32_t>(BoatState::kMoored);
  });
  CHECK(world.sim.boats().state(boat) == static_cast<std::int32_t>(BoatState::kMoored));
  CHECK(angle(world.sim.boats().direction(boat), open.data()) < 0.15);
  // Every step of the way it was afloat: it is now.
  const double* at = world.sim.boats().direction(boat);
  SurfacePoint water;
  CHECK(world.sim.nav().afloat(at, world.sim.nav().locate(at, -1), kStepSupport, water));

  // Two seas with no strait between them: no course.
  World lakes(kResolution, [](const Vec3& d) {
    const double polar = polar_of(d);
    return (polar < 0.7 || polar > kPiForTests - 0.7) ? 0.0 : static_cast<double>(kLand);
  });
  const std::int32_t north = lakes.sim.boats().spawn(0.0, 1.0, 0.0, 0);
  REQUIRE(north >= 0);
  CHECK_FALSE(lakes.sim.boats().order_sail(north, 0.0, -1.0, 0.0));
}

TEST_CASE("a ferry crossing is the same match twice") {
  const auto play = [] {
    Seas world;
    world.sim.seed_match(0xB0A7u);
    const std::int32_t boat = world.loaded_boat(5);
    const Vec3 far_shore = {0.3, std::cos(kPiForTests - 0.4), std::sin(kPiForTests - 0.4)};
    REQUIRE(world.sim.boats().order_sail(boat, far_shore[0], far_shore[1], far_shore[2]));
    world.run(40.0);
    return world.sim.state_hash();
  };
  CHECK(play() == play());
}

namespace {

// Tribe 0 on the northern continent under the AI, with wood and trees; tribe
// 1's shaman alone on the southern one, across an ocean no bridge spans.
struct Crossing : Seas {
  // Finer than the other cases: on the coarser grid a pad on the narrow
  // continent can leave a training hut's door with no way in.
  explicit Crossing(bool ferry) : Seas(kCrossingResolution) {
    sim.seed_match(0x5EAu);
    const Vec3 home = meridian(0.15);
    REQUIRE(sim.shamans().spawn(home[0], home[1], home[2], 0) >= 0);
    for (std::int32_t i = 0; i < 8; ++i) {
      REQUIRE(sim.followers().spawn(home[0], home[1], home[2], 0) >= 0);
    }
    for (const Vec3& at : {meridian(0.3), Vec3{0.25, 0.97, 0.0}, Vec3{-0.25, 0.97, 0.0}}) {
      const Vec3 tree = normalized(at);
      sim.trees().plant(tree[0], tree[1], tree[2]);
    }
    sim.stores().set_wood(0, 200);
    const Vec3 far = {0.0, -1.0, 0.0};
    REQUIRE(sim.shamans().spawn(far[0], far[1], far[2], 1) >= 0);
    AiPersonality personality;
    personality.muster = 2;
    personality.ferry = ferry;
    personality.patch = 0;
    REQUIRE(sim.ai().configure(0, personality));
    REQUIRE(sim.ai().enable(0));
  }

  std::int32_t yards() {
    std::int32_t total = 0;
    for (std::int32_t h = 0; h < sim.huts().count(); ++h) {
      total += sim.huts().kind(h) == static_cast<std::int32_t>(HutKind::kBoatYard) ? 1 : 0;
    }
    return total;
  }
};

}  // namespace

TEST_CASE("the AI ferries a muster across an ocean no bridge spans, and wins") {
  Crossing world(true);
  bool boarded = false;
  bool sailed = false;
  bool landed = false;
  world.run_until(600.0, [&] {
    boarded = boarded || world.sim.ai().last_action(0) == AiAction::kBoard;
    sailed = sailed || world.events(EventType::kBoatSailed) > 0;
    landed = landed || world.events(EventType::kBoatLanded) > 0;
    return world.sim.followers().fallen(1);
  });
  CHECK(world.yards() == 1);
  CHECK(world.sim.boats().count() >= 1);
  CHECK(boarded);
  CHECK(sailed);
  CHECK(landed);
  CHECK(world.sim.followers().fallen(1));
}

TEST_CASE("an AI that does not ferry builds no yard and never reaches the enemy") {
  Crossing world(false);
  world.run(240.0);
  CHECK(world.yards() == 0);
  CHECK(world.sim.boats().count() == 0);
  CHECK_FALSE(world.sim.followers().fallen(1));
}
