// Snapshots: a match saved and loaded is the same match, bit for bit, and goes
// on to be; and bytes that are not a match are refused without touching the
// one in play. Run under the native-asan preset, the damaged ones are also
// held to never reading or writing out of bounds.

#include <cstdint>
#include <cstring>
#include <limits>
#include <memory>
#include <random>
#include <string>
#include <vector>

#include <doctest/doctest.h>

#include "1inkulous/core_abi.h"
#include "1inkulous/serialize.hpp"
#include "shipped_worlds.hpp"
#include "support.hpp"

using namespace testing_support;
using inkulous::SnapshotError;

namespace {

using Bytes = std::vector<std::uint8_t>;

const Vec3 kHome = {0.0, 0.0, 1.0};

Bytes save(const inkulous::Simulation& sim) {
  Bytes out(sim.snapshot_size());
  REQUIRE(sim.save_snapshot(out.data()) == out.size());
  return out;
}

SnapshotError load(inkulous::Simulation& sim, const Bytes& bytes, std::uint32_t* found = nullptr) {
  // Its own allocation of exactly this size, so a read past the end is seen.
  const Bytes exact(bytes);
  return sim.load_snapshot(exact.data(), exact.size(), found);
}

void put_u32(Bytes& bytes, std::size_t at, std::uint32_t v) {
  for (std::size_t i = 0; i < 4; ++i) bytes[at + i] = static_cast<std::uint8_t>(v >> (8 * i));
}

// Makes a tampered payload's length and checksum true again: what someone
// forging a snapshot would do, and what gets a mutation past the front door.
void reseal(Bytes& bytes) {
  const std::size_t length = bytes.size() - inkulous::kSnapshotHeaderBytes;
  inkulous::StateHash sum;
  sum.bytes(bytes.data() + inkulous::kSnapshotHeaderBytes, length);
  put_u32(bytes, 8, static_cast<std::uint32_t>(length));
  put_u32(bytes, 12, sum.value());
}

// A small match with one of everything in it, some of it under way.
std::unique_ptr<World> busy_match() {
  auto world = std::make_unique<World>(12, [](const Vec3& d) { return d[0] > 0.6 ? 0.0 : 0.02; });
  auto& sim = world->sim;
  sim.seed_match(77);
  sim.shamans().spawn(kHome[0], kHome[1], kHome[2], 0);
  const Vec3 near = step_towards(kHome, {0.0, 1.0, 0.0}, 0.35);
  sim.shamans().spawn(near[0], near[1], near[2], 1);
  sim.trees().spawn(30, sim.random());
  sim.stores().set_wood(0, 300);
  sim.stores().set_wood(1, 300);
  for (int i = 0; i < 14; ++i) {
    const std::int32_t mine = sim.followers().spawn(kHome[0], kHome[1], kHome[2], 0);
    const std::int32_t theirs = sim.followers().spawn(near[0], near[1], near[2], 1);
    sim.followers().set_role(mine, static_cast<inkulous::Role>(i % inkulous::kRoleCount));
    sim.followers().set_role(theirs, static_cast<inkulous::Role>((i + 1) % inkulous::kRoleCount));
  }
  // One hut of every kind, each on the first ground away from home to take it.
  for (std::int32_t kind = 0; kind < inkulous::kHutKindCount; ++kind) {
    std::int32_t hut = -1;
    for (std::int32_t node = 0; node < sim.nav().node_count() && hut < 0; ++node) {
      const float* d = sim.nav().direction(node);
      const Vec3 at = normalized({d[0], d[1], d[2]});
      if (angle(at, kHome) > 0.7) {
        hut = sim.huts().place(at[0], at[1], at[2], 0.0, 1.0, 0.0, kind % 2,
                               static_cast<inkulous::HutKind>(kind));
      }
    }
    REQUIRE(hut == kind);
  }
  // Boats at the edge of the sea, one of them told to sail.
  const Vec3 coast = normalized({0.75, 0.0, 0.6});
  const std::int32_t boat = sim.boats().launch(coast.data(), 0.6, 0);
  sim.boats().launch(coast.data(), 0.6, 1);
  REQUIRE(boat >= 0);
  REQUIRE(sim.boats().order_sail(boat, 0.95, 0.2, 0.1));
  sim.shamans().set_mana(0, 1000.0);
  sim.shamans().set_mana(1, 1000.0);
  sim.shamans().set_unlock(1, inkulous::Spell::kSwamp, 90);
  sim.shamans().set_reincarnation_steps(40);
  for (std::int32_t id = 0; id < sim.followers().count(); ++id) {
    sim.followers().set_selected(id, sim.followers().tribe(id) == 0);
  }
  world->run(1.5);
  sim.followers().order_attack_selected(near[0], near[1], near[2]);
  sim.ai().enable(1);
  inkulous::SpellTarget target;
  const Vec3 aim = step_towards(kHome, near, 0.2);
  std::copy(aim.begin(), aim.end(), target.at);
  sim.shamans().cast(inkulous::Spell::kBlast, 0, target);
  world->run(0.4);
  return world;
}

}  // namespace

TEST_SUITE_BEGIN("snapshots");

TEST_CASE("every shipped world: a match saved after any number of steps goes on the same") {
  std::minstd_rand ticks(2024);
  for (const std::string& id : shipped_world_ids()) {
    CAPTURE(id);
    auto live = shipped_world(id);
    // The one that is loaded into is dirty: the same world, played elsewhere.
    auto other = shipped_world(id);
    other->run(20.0);
    for (int save_at = 0; save_at < 5; ++save_at) {
      live->sim.run_steps(static_cast<std::int32_t>(1 + ticks() % 700));
      CAPTURE(live->sim.step_count());
      const Bytes bytes = save(live->sim);
      REQUIRE(load(other->sim, bytes) == SnapshotError::kOk);
      CHECK(other->sim.state_hash() == live->sim.state_hash());
      CHECK(other->sim.step_count() == live->sim.step_count());
      // Saved again it is the same bytes, so nothing the hash passes over was
      // lost either.
      CHECK(save(other->sim) == bytes);
      const auto on = static_cast<std::int32_t>(1 + ticks() % 200);
      live->sim.run_steps(on);
      other->sim.run_steps(on);
      REQUIRE(other->sim.state_hash() == live->sim.state_hash());
      CHECK(save(other->sim) == save(live->sim));
    }
    CHECK(live->sim.checkpoints().size() == other->sim.checkpoints().size());
  }
}

TEST_CASE("a match with one of everything survives a snapshot at every step of a fight") {
  auto live = busy_match();
  World other(12);
  CHECK(live->sim.boats().count() == 2);
  CHECK(live->sim.huts().count() == inkulous::kHutKindCount);
  CHECK(live->sim.shamans().casting(0) >= 0);
  for (int step = 0; step < 300; ++step) {
    REQUIRE(load(other.sim, save(live->sim)) == SnapshotError::kOk);
    live->sim.run_steps(1);
    other.sim.run_steps(1);
    REQUIRE(other.sim.state_hash() == live->sim.state_hash());
  }
  CHECK(live->sim.step_count() > 300);
}

TEST_CASE("the ground comes back with the match, and the mesh is told") {
  World world;
  world.sim.shamans().spawn(kHome[0], kHome[1], kHome[2], 0);
  const Bytes before = save(world.sim);
  const double height = world.sim.terrain().height_at(kHome.data());
  world.sim.terrain().sculpt(kHome.data(), 0.3, 0.02);
  REQUIRE(world.sim.terrain().height_at(kHome.data()) != height);
  world.sim.terrain().clear_dirty();
  REQUIRE(load(world.sim, before) == SnapshotError::kOk);
  CHECK(world.sim.terrain().height_at(kHome.data()) == height);
  CHECK(world.sim.terrain().dirty().first == 0);
  CHECK(world.sim.terrain().dirty().last == world.sim.nav().node_count() - 1);
}

TEST_CASE("the ground a hut stands on is blocked again, and only that") {
  World world;
  const Vec3 pad = step_towards(kHome, {1.0, 0.0, 0.0}, 0.5);
  REQUIRE(world.sim.huts().place(pad[0], pad[1], pad[2], 0.0, 1.0, 0.0, 0,
                                 inkulous::HutKind::kDwelling) == 0);
  const Bytes with_hut = save(world.sim);
  World other;
  const Vec3 elsewhere = step_towards(kHome, {-1.0, 0.0, 0.0}, 0.9);
  REQUIRE(other.sim.huts().place(elsewhere[0], elsewhere[1], elsewhere[2], 0.0, 1.0, 0.0, 0,
                                 inkulous::HutKind::kDwelling) == 0);
  REQUIRE(load(other.sim, with_hut) == SnapshotError::kOk);
  for (std::int32_t node = 0; node < world.sim.nav().node_count(); ++node) {
    REQUIRE(other.sim.nav().blocked(node) == world.sim.nav().blocked(node));
  }
  // Taking it down gives every node back.
  other.sim.huts().clear();
  for (std::int32_t node = 0; node < world.sim.nav().node_count(); ++node) {
    REQUIRE_FALSE(other.sim.nav().blocked(node));
  }
}

TEST_CASE("events a command left for the next step are still to come after a load") {
  World world;
  world.run(0.5);
  REQUIRE(world.sim.huts().place(kHome[0], kHome[1], kHome[2], 0.0, 1.0, 0.0, 0,
                                 inkulous::HutKind::kDwelling) == 0);
  const Bytes bytes = save(world.sim);
  World other;
  REQUIRE(load(other.sim, bytes) == SnapshotError::kOk);
  CHECK(other.sim.events().count() == 0);
  other.sim.run_steps(1);
  REQUIRE(other.sim.events().count() == 1);
  CHECK(other.sim.events().data()[0].type ==
        static_cast<float>(static_cast<std::int32_t>(inkulous::EventType::kHutPlaced)));
}

TEST_CASE("a load starts between frames, on the step length it was saved with") {
  World world;
  world.sim.set_step_ms(40.0);
  world.sim.advance(130.0);
  const Bytes bytes = save(world.sim);
  World other;
  other.sim.advance(70.0);
  REQUIRE(load(other.sim, bytes) == SnapshotError::kOk);
  CHECK(other.sim.step_ms() == 40.0);
  CHECK(other.sim.step_count() == 3);
  CHECK(other.sim.pending_ms() == 0.0);
}

TEST_CASE("a snapshot is refused with no planet, and on another one") {
  auto world = busy_match();
  const Bytes bytes = save(world->sim);

  inkulous::Simulation empty;
  CHECK(empty.snapshot_size() == 0);
  CHECK(load(empty, bytes) == SnapshotError::kNoGrid);

  World bigger(16);
  const std::uint32_t before = bigger.sim.state_hash();
  CHECK(load(bigger.sim, bytes) == SnapshotError::kWrongPlanet);
  CHECK(bigger.sim.state_hash() == before);

  // The same mesh, walked by other rules, is another planet too.
  World steeper(12, nullptr, 0.9);
  CHECK(load(steeper.sim, bytes) == SnapshotError::kWrongPlanet);
}

TEST_CASE("a snapshot cut short anywhere is refused, and the match in play is untouched") {
  auto world = busy_match();
  const Bytes bytes = save(world->sim);
  world->run(1.0);
  const Bytes playing = save(world->sim);
  for (std::size_t length = 0; length < bytes.size();
       length += length < 64 ? 1 : 1 + bytes.size() / 400) {
    CAPTURE(length);
    const Bytes cut(bytes.begin(), bytes.begin() + static_cast<std::ptrdiff_t>(length));
    REQUIRE(load(world->sim, cut) == SnapshotError::kTruncated);
  }
  // Cut, and the header fixed up to say so.
  for (std::size_t length = inkulous::kSnapshotHeaderBytes; length < bytes.size();
       length += 1 + bytes.size() / 400) {
    CAPTURE(length);
    Bytes cut(bytes.begin(), bytes.begin() + static_cast<std::ptrdiff_t>(length));
    reseal(cut);
    REQUIRE(load(world->sim, cut) != SnapshotError::kOk);
  }
  Bytes longer = bytes;
  longer.push_back(0);
  CHECK(load(world->sim, longer) == SnapshotError::kBadChecksum);
  reseal(longer);
  CHECK(load(world->sim, longer) == SnapshotError::kBadValue);
  CHECK(save(world->sim) == playing);
}

TEST_CASE("what is not a snapshot, or not one of ours, says which") {
  auto world = busy_match();
  const Bytes bytes = save(world->sim);
  const Bytes playing = bytes;
  Bytes bad = bytes;
  bad[0] ^= 1;
  CHECK(load(world->sim, bad) == SnapshotError::kBadMagic);
  bad = bytes;
  put_u32(bad, 4, inkulous::kSnapshotFormat + 1);
  CHECK(load(world->sim, bad) == SnapshotError::kBadFormat);
  bad = bytes;
  put_u32(bad, 16, 12345);
  std::uint32_t found = 0;
  CHECK(load(world->sim, bad, &found) == SnapshotError::kHashMismatch);
  CHECK(found == world->sim.state_hash());
  // Any one bit of the payload.
  std::minstd_rand random(5);
  for (int i = 0; i < 200; ++i) {
    bad = bytes;
    const std::size_t at =
        inkulous::kSnapshotHeaderBytes + random() % (bytes.size() - inkulous::kSnapshotHeaderBytes);
    bad[at] ^= static_cast<std::uint8_t>(1u << (random() % 8));
    REQUIRE(load(world->sim, bad) == SnapshotError::kBadChecksum);
  }
  CHECK(save(world->sim) == playing);
}

TEST_CASE("a forged snapshot is refused, or plays on without breaking anything") {
  // The checksum and the hash are no secret, so both are made to agree with
  // whatever the mutation did. What gets in must be a world the core can run.
  auto source = busy_match();
  const Bytes bytes = save(source->sim);
  World world(12);
  REQUIRE(load(world.sim, bytes) == SnapshotError::kOk);

  const std::uint32_t words[] = {0u,          1u,          0xffffffffu, 0x7fffffffu, 0x80000000u,
                                 0x7ff00000u, 0x7fc00000u, 0x40000000u, 1024u,       0x7fefffffu};
  std::minstd_rand random(99);
  int refused = 0;
  int played = 0;
  for (int round = 0; round < 3000; ++round) {
    CAPTURE(round);
    Bytes forged = bytes;
    const std::size_t payload = forged.size() - inkulous::kSnapshotHeaderBytes;
    // The heights are most of the bytes and the least interesting of them:
    // aim nine in ten past them.
    const std::size_t heights =
        static_cast<std::size_t>(world.sim.nav().node_count()) * sizeof(float);
    const std::size_t past = random() % 10 == 0 ? 0 : heights;
    const int edits = 1 + static_cast<int>(random() % 3);
    for (int i = 0; i < edits; ++i) {
      const std::size_t at =
          inkulous::kSnapshotHeaderBytes + past + random() % (payload - past - 4);
      if (random() % 2 == 0) {
        forged[at] = static_cast<std::uint8_t>(random());
      } else {
        put_u32(forged, at, words[random() % std::size(words)]);
      }
    }
    if (random() % 20 == 0) forged.resize(forged.size() - random() % 200);
    reseal(forged);
    std::uint32_t found = 0;
    SnapshotError result = load(world.sim, forged, &found);
    if (result == SnapshotError::kHashMismatch) {
      put_u32(forged, 16, found);
      result = load(world.sim, forged);
      REQUIRE(result == SnapshotError::kOk);
    }
    if (result != SnapshotError::kOk) {
      ++refused;
      continue;
    }
    ++played;
    world.sim.run_steps(25);
    save(world.sim);
  }
  MESSAGE("forged snapshots: " << refused << " refused, " << played << " played on");
  CHECK(refused > 100);
  CHECK(played > 100);
  // And the honest one still goes in over whatever they left.
  REQUIRE(load(world.sim, bytes) == SnapshotError::kOk);
  CHECK(save(world.sim) == bytes);
}

TEST_CASE("abi: a match goes out through the snapshot buffer and comes back") {
  const Graph graph = build_graph(12);
  REQUIRE(core_nav_alloc(graph.node_count, static_cast<int>(graph.neighbors.size())) == 1);
  CHECK(core_snapshot_size() == 0);
  std::copy(graph.directions.begin(), graph.directions.end(), core_nav_directions());
  std::copy(graph.offsets.begin(), graph.offsets.end(), core_nav_neighbor_offsets());
  std::copy(graph.neighbors.begin(), graph.neighbors.end(), core_nav_neighbors());
  std::fill(core_nav_heights(), core_nav_heights() + graph.node_count, kLand);
  core_nav_commit(kRadius, 0.0);
  core_terrain_set_max_height(kMaxHeight);
  // The one world every ABI case shares: whatever the last one left goes.
  core_world_clear();
  core_init(0.0);
  REQUIRE(core_shaman_spawn(0.0, 0.0, 1.0, 0) >= 0);
  core_steps(7);

  const int size = core_snapshot_size();
  REQUIRE(size > 0);
  char* at = core_snapshot_buffer(size);
  REQUIRE(at != nullptr);
  CHECK(core_snapshot_write(at) == size);
  const std::vector<char> kept(at, at + size);
  const int hash = core_state_hash();

  core_steps(30);
  REQUIRE(core_state_hash() != hash);
  at = core_snapshot_buffer(size);
  std::copy(kept.begin(), kept.end(), at);
  CHECK(core_snapshot_read(at, size - 1) == static_cast<int>(SnapshotError::kTruncated));
  CHECK(core_snapshot_read(at, size) == 0);
  CHECK(core_state_hash() == hash);
  CHECK(core_step_count() == 7.0);

  CHECK(core_snapshot_buffer(0) == nullptr);
  CHECK(core_snapshot_write(nullptr) == 0);
  CHECK(core_snapshot_read(nullptr, 10) == static_cast<int>(SnapshotError::kTruncated));
  core_world_clear();
  core_init(0.0);
}

TEST_SUITE_END();
