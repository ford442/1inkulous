#pragma once

#include <cstdint>
#include <vector>

#include "1inkulous/catalog.gen.hpp"
#include "1inkulous/events.hpp"
#include "1inkulous/followers.hpp"
#include "1inkulous/nav.hpp"
#include "1inkulous/serialize.hpp"
#include "1inkulous/state_hash.hpp"
#include "1inkulous/tribes.hpp"

// Boats: the crossing Land Bridge cannot make.
//
// A boat is a point on the sea — a unit direction at sea level — that sails
// the nav graph's sea layer (NavLayer::kSea) the way a follower walks the
// land: an A* over the same nodes, string-pulled into legs and steered along
// them a fixed step at a time. A boat yard (HutKind::kBoatYard) launches
// one into the water beside it.
//
// Followers go aboard the way they go into a hut. An order to board sends
// them to the dockside node nearest the boat, marked Passage::kEmbarking; on
// reaching the boat while it lies alongside they leave the follower set and
// become passengers, carried as what they were (role and health). The shaman
// stays ashore, as she stays out of huts: she is the tribe, and a tribe whose
// shaman is in the hold has no one to fall.
//
// A boat is sent anywhere on the sea. Sent at land instead, it sails to the
// water off the coast nearest that point and, on arriving, its passengers
// step ashore as ordinary followers marked Passage::kDisembarking and walk up
// the beach to where it was sent.
//
// The ground can change under a boat. Raised out of the water — a Blast, a
// Land Bridge across its mooring — it is beached: it stops, its passengers
// step off onto the nearest dry ground, and it floats again only when water
// returns under it. Lightning strikes a boat as it strikes a follower; at no
// health it sinks, and everyone aboard drowns.
//
// Owned here the way followers are: dense ids, one packed instance buffer
// drawn between two poses, nothing copied across the WASM boundary per frame.

namespace inkulous {

// Floats per boat in the render instance buffer, laid out like a follower's
// so the renderer interpolates both the same way:
//   0..2  world position, at sea level
//   3..5  unit heading, tangent to the surface
//   6     tribe index, as a float
//   7     state, as a float — see BoatState
//   8..10 world position as the last fixed step began
//   11..13 heading as the last fixed step began
//   14    passengers aboard, as a float
//   15    health left, 0..1 of what it was launched with
constexpr std::int32_t kBoatInstanceFloats = 16;
static_assert(kInstancePrevOffset == 8, "boats share the follower's previous-pose offset");

// Hard ceiling on boats, for the renderer's buffer and the snapshot.
constexpr std::int32_t kMaxBoats = 32;

constexpr std::int32_t kBoatRow = static_cast<std::int32_t>(Vehicle::kBoat);
// People one boat carries, its health, and what one costs a yard.
constexpr std::int32_t kBoatCapacity = kVehicleRules[kBoatRow].capacity;
constexpr double kBoatHealth = kVehicleRules[kBoatRow].health;
constexpr std::int32_t kBoatWoodCost = kVehicleRules[kBoatRow].wood;
constexpr double kBoatBuildSeconds = kVehicleRules[kBoatRow].build_seconds;

// A boat lies alongside when dockside land is within this of it, in world
// units along the surface: about three cells on the default planet. Only then
// may anyone board, and only there does a landing put a party ashore.
constexpr double kDockReach = 0.2;
// Someone boarding goes aboard within this of the boat: the dock's reach and
// room for a group packed round the dockside node.
constexpr double kBoardReach = kDockReach + 0.06;
// Closest two boats lie, centre to centre.
constexpr double kBoatSpacing = 0.04;
// Health one lightning strike takes from a boat: a warrior's blow, as it
// takes from a follower.
constexpr double kBoatStrikeDamage =
    kRoleStats[static_cast<std::int32_t>(Role::kWarrior)].damage_per_second;

// What a boat is doing. Values cross the ABI as ints.
enum class BoatState : std::int32_t {
  // Afloat and still: boardable when alongside.
  kMoored = 0,
  // Under way to a point on the sea.
  kSailing = 1,
  // Under way to a coast, to put its passengers ashore there.
  kLanding = 2,
  // Ground came up under it. Stays put until water returns.
  kBeached = 3,
};

class BoatSet {
 public:
  // Neither is owned; both must outlive the set.
  void attach(NavGrid* grid, FollowerSet* followers) {
    grid_ = grid;
    followers_ = followers;
  }

  // Puts a boat of `tribe` on the sailable node nearest the direction.
  // Returns its id, or -1 with no grid, no sea, a bad tribe or no room.
  std::int32_t spawn(double x, double y, double z, std::int32_t tribe);
  // The same, for a yard: only if that node lies within `reach` radians of
  // `near`. -1 if the water has gone.
  std::int32_t launch(const double near[3], double reach, std::int32_t tribe);

  void clear();

  std::int32_t count() const { return static_cast<std::int32_t>(boats_.size()); }
  // -1 for a bad id.
  std::int32_t tribe(std::int32_t id) const;
  std::int32_t state(std::int32_t id) const;
  std::int32_t passengers(std::int32_t id) const;
  // Health left, 0 for a bad id.
  double health(std::int32_t id) const;
  // Clamped to [0, kBoatHealth]; at 0 it sinks on the next step. For tests.
  void set_health(std::int32_t id, double health);
  // Unit direction of boat `id`; `id` must be in range.
  const double* direction(std::int32_t id) const {
    return boats_[static_cast<std::size_t>(id)].dir;
  }
  // The role of passenger `slot` of boat `id`, or -1.
  std::int32_t passenger_role(std::int32_t id, std::int32_t slot) const;
  // Everyone of `tribe` aboard any boat: part of its population.
  std::int32_t aboard(std::int32_t tribe) const;
  // Followers walking to boat `id` to board it.
  std::int32_t incoming(std::int32_t id) const;

  // The dockside node boat `id` lies alongside, or -1 when it is out at sea,
  // under way or beached.
  std::int32_t dock(std::int32_t id) const;

  // Sends `ids` to board boat `id`: those of its tribe still taking orders,
  // not the shaman, nearest first, as many as it has room for once those on
  // their way are counted. They walk to its dockside node. Nobody goes while
  // it is under way or not alongside. Returns how many were sent.
  std::int32_t order_board(const std::vector<std::int32_t>& ids, std::int32_t id);
  std::int32_t order_board_selected(std::int32_t id);

  // Sends boat `id` to the point under the direction: across the sea to the
  // sailable node nearest it, or, when the point is dry land, to the water off
  // the coast nearest it, to land its passengers there. False if the boat
  // cannot go (beached, its tribe fallen) or there is no way by sea.
  bool order_sail(std::int32_t id, double x, double y, double z);

  // Strikes boat `id` for `damage`; it sinks on the next step at none.
  void strike(std::int32_t id, double damage, std::int32_t source_tribe);
  // The boat nearest `centre` within `angle` radians, or -1; ties to the
  // lower id. `out_angle` gets how far it is.
  std::int32_t nearest(const double centre[3], double angle, double& out_angle) const;

  // One fixed step: boats sail on, the ground is read under each (a boat it
  // lifted is beached), arrivals land their passengers, boarders who reached
  // a boat go aboard, and a sunk boat is taken away with all hands.
  void step(double dt_seconds);
  // Notes every boat's pose as a step begins, for the previous pose in the
  // instance buffer. Drawing only.
  void mark_step();

  // The waypoints boat `id` has still to reach; false for a bad id.
  bool route(std::int32_t id, std::vector<NavPoint>& out) const;

  const float* instances() const { return instances_.data(); }
  void refresh_instances();

  // Mixes in everything of this that decides the next step. See state_hash.hpp.
  void hash(StateHash& out) const;

  // Everything of this in a snapshot, and back. See serialize.hpp.
  void save(Writer& out) const;
  void load(Reader& in);

 private:
  struct Passenger {
    Role role = Role::kBrave;
    double health = kFollowerHealth;
  };

  struct Boat {
    double dir[3] = {0.0, 1.0, 0.0};
    double heading[3] = {1.0, 0.0, 0.0};
    std::int32_t tribe = 0;
    std::int32_t node = -1;
    double health = kBoatHealth;
    BoatState state = BoatState::kMoored;
    std::vector<Passenger> passengers;
    // Waypoints still to reach; path_index points at the one being sailed to.
    std::vector<NavPoint> path;
    std::size_t path_index = 0;
    // Where it is bound on the sea.
    NavPoint goal;
    // A landing's dockside node, and the point ashore the party walks to.
    std::int32_t landing = -1;
    double ashore[3] = {0.0, 0.0, 0.0};
    // Re-routes since it last reached a waypoint.
    std::int32_t repaths = 0;
    // Who last struck it, for the drowned.
    std::int32_t struck_by = -1;

    // Drawing only, and so not hashed. See FollowerSet.
    float drawn[6] = {0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f};
    bool placed = true;
  };

  bool sailing(const Boat& boat) const { return boat.path_index < boat.path.size(); }
  // Plots a course from where `boat` lies to `goal`. False if there is none.
  bool plot(Boat& boat, const NavPoint& goal);
  // Moves `boat` along its legs by a step's worth of water.
  void sail(Boat& boat, double dt_seconds);
  // Whether the water under `boat` still floats it; a boat it does not is
  // beached and its passengers put ashore.
  void float_or_beach(std::int32_t id);
  // Puts boat `id`'s passengers ashore at dockside node `dock` and walks them
  // to `ashore` (or leaves them there when it is null). Returns how many.
  std::int32_t disembark(std::int32_t id, std::int32_t dock, const double* ashore);
  void board_arrivals();
  void separate();
  void sink(std::int32_t id);
  void pose(const Boat& boat, float out[6]) const;

  NavGrid* grid_ = nullptr;
  FollowerSet* followers_ = nullptr;
  std::vector<Boat> boats_;
  std::vector<float> instances_;
  // Scratch kept allocated between calls.
  std::vector<std::int32_t> path_scratch_;
  std::vector<std::int32_t> ids_scratch_;
};

}  // namespace inkulous
