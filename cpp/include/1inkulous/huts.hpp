#pragma once

#include <array>
#include <cstdint>
#include <vector>

#include "1inkulous/boats.hpp"
#include "1inkulous/catalog.gen.hpp"
#include "1inkulous/followers.hpp"
#include "1inkulous/nav.hpp"
#include "1inkulous/serialize.hpp"
#include "1inkulous/state_hash.hpp"
#include "1inkulous/tribes.hpp"

// Huts: the buildings, and the first game loop.
//
// The player flattens a pad, drops a hut on it, and sends followers in. A
// follower that reaches the door goes inside — it leaves the follower set and
// becomes one of the hut's occupants — and a hut with people in it breeds:
// every so often a new follower of the hut's tribe steps out of the door. More
// occupants, quicker births, up to the hut's capacity.
//
// A hut stands on a nav node. That node and every node linked to it are its
// footprint: they have to be dry and level before it goes up, and once it
// stands they are blocked in the NavGrid, so routes, line tests and every
// step a follower takes go round the pad the way they go round water.
// Placing does not sculpt; sculpting under a standing hut carries it with
// the ground, and the footprint stays blocked whatever the heights do.
//
// There are five kinds on the same footprint rules, each one row of
// kHutRules. A dwelling is the hut above. A training hut, a temple and a fire
// hut each take one brave at a time and, for some wood and a few seconds, let
// a warrior, a preacher or a firewarrior out of the door instead. A guard
// tower takes one warrior or firewarrior, who shoots from it further than he
// could on foot. Building costs wood from the tribe's stockpile; a tribe's
// first dwelling is free, so a match can start before anyone has felled a
// tree. Any kind can be emptied: eject sends everyone inside back out of the
// door, as braves, or as what a tower's garrison was.
//
// Owned here the same way followers are: dense ids, one packed instance
// buffer, nothing copied across the WASM boundary per frame.

namespace inkulous {

// Floats per hut in the render instance buffer:
//   0..2  world position of the hut's centre, on the ground
//   3..5  unit heading, tangent to the surface — the way the door faces
//   6     tribe index, as a float; -1 while nobody has claimed it
//   7     occupants, as a float
//   8     kind, as a float — see HutKind
constexpr std::int32_t kHutInstanceFloats = 9;

// HutKind, HutRules and kHutRules — what a building is for, and one kind's
// numbers — are rows of content/catalog.json, generated into catalog.gen.hpp.

// Hard ceiling on huts, for the same reason as kMaxFollowers: the renderer
// sizes its buffer once.
constexpr std::int32_t kMaxHuts = 256;

// Radius of the placeholder mesh, in world units on the unit planet. The
// footprint is the nav neighbourhood, which is always at least this wide on
// the planet grid; the ring under the walls is sampled too, so the mesh never
// overhangs water or the edge of an open patch.
constexpr double kHutRadius = kHutRules[static_cast<std::int32_t>(HutKind::kDwelling)].footprint;

// Spread of heights allowed over the footprint nodes and the ground under the
// walls. Rolling country mostly fails this, and so does a slope gentle
// enough to walk: a site is something the player makes with the flatten
// brush, with the odd naturally level spot.
constexpr double kHutMaxUnevenness = 0.0025;

// What the tests, the ABI and the AI name by constant rather than by row: the
// dwelling's and the training hut's capacity and wood, and a warrior's kit.
constexpr std::int32_t kDwellingRow = static_cast<std::int32_t>(HutKind::kDwelling);
constexpr std::int32_t kTrainingRow = static_cast<std::int32_t>(HutKind::kTraining);
// People a dwelling holds, and a training hut.
constexpr std::int32_t kHutCapacity = kHutRules[kDwellingRow].capacity;
constexpr std::int32_t kTrainingCapacity = kHutRules[kTrainingRow].capacity;

// Wood a dwelling costs, after the tribe's first, which is free; and a
// training hut, which never is. A tree gives kWoodPerTree (trees.hpp).
constexpr std::int32_t kHutWoodCost = kHutRules[kDwellingRow].wood;
constexpr std::int32_t kTrainingHutWoodCost = kHutRules[kTrainingRow].wood;
// Wood a warrior's training costs, paid as the brave goes in, and the
// seconds it takes before the warrior steps out.
constexpr std::int32_t kWarriorWoodCost = kHutRules[kTrainingRow].trainee_wood;
constexpr double kTrainSeconds = kHutRules[kTrainingRow].train_seconds;

// A guard tower's garrison shoots this far, measured from the tower's centre
// in world units along the ground — further than anyone reaches on foot.
constexpr double kTowerReach = 0.2;
// A warrior in a tower throws what he can: less, and slower, than a
// firewarrior, who shoots there as on foot.
constexpr double kTowerShotDamage = 15.0;
constexpr double kTowerShotSeconds = 2.5;

inline bool known_hut_kind(HutKind kind) {
  const auto index = static_cast<std::int32_t>(kind);
  return index >= 0 && index < kHutKindCount;
}

inline const HutRules& hut_rules(HutKind kind) {
  return kHutRules[known_hut_kind(kind) ? static_cast<std::int32_t>(kind) : 0];
}

// Turns a brave into someone else.
inline bool trains(HutKind kind) {
  return known_hut_kind(kind) && hut_rules(kind).trains != Role::kBrave;
}

// Takes a brave who builds a boat and launches it: a boat yard.
inline bool launches(HutKind kind) { return known_hut_kind(kind) && hut_rules(kind).launches; }

// Keeps one brave at work for a while and charges wood at the door for it:
// a hut that trains, or a yard building a boat.
inline bool works(HutKind kind) { return trains(kind) || launches(kind); }

// Wood paid at the door by whoever goes in to work: a trainee's kit, or the
// boat a yard builds.
inline std::int32_t entry_wood(HutKind kind) {
  return launches(kind) ? kBoatWoodCost : hut_rules(kind).trainee_wood;
}
// Seconds that work takes.
inline double work_seconds(HutKind kind) {
  return launches(kind) ? kBoatBuildSeconds : hut_rules(kind).train_seconds;
}

// A boat yard stands on the shore: sailable water within this of its pad's
// edge, in world units. It is the Flatten radius, so a pad the shaman levels
// at the water's edge — which pushes the beach out by about that much —
// still counts as shore, and the yard launches into the water past it.
constexpr double kYardShoreReach = kSpellRules[static_cast<std::int32_t>(Spell::kFlatten)].radius;

// Occupant-seconds per birth. One occupant breeds once in this long; a full
// hut three times as often.
constexpr double kHutBreedSeconds = 30.0;

// Why a site will or will not take a hut. Values cross the ABI as ints.
enum class HutSite : std::int32_t {
  kOk = 0,
  kNoGrid = 1,
  // Some of the footprint is water, or off the edge of the map.
  kWater = 2,
  // Not level enough: flatten it first.
  kUneven = 3,
  // The footprint overlaps or touches another hut's: two huts keep at least
  // one free node between them, a lane a follower can walk.
  kOccupied = 4,
  // kMaxHuts already stand.
  kFull = 5,
  // The tribe building it cannot pay the wood.
  kNoWood = 6,
  // A boat yard with no sailable water within kYardShoreReach of its pad.
  kNoShore = 7,
};

class HutSet {
 public:
  // None is owned; all must outlive the set. Without stores, building is
  // free and training costs nothing.
  void attach(NavGrid* grid, FollowerSet* followers, Stockpile* stores) {
    grid_ = grid;
    followers_ = followers;
    stores_ = stores;
  }
  // Not owned. Without boats, a boat yard builds but never launches.
  void set_boats(BoatSet* boats) { boats_ = boats; }

  // Whether `tribe` could build a hut of `kind` on the nav node nearest the
  // direction, and if not, why: the ground first, then the wood. A negative
  // tribe asks about the ground alone. Also records that node's direction
  // and footprint radius; see site_point(). An unknown kind is kNoGrid.
  HutSite check_site(double x, double y, double z, HutKind kind, std::int32_t tribe);

  // Wood `tribe`'s next hut of `kind` would cost: 0 for its first dwelling,
  // and for an unclaimed hut (a negative tribe).
  std::int32_t cost(HutKind kind, std::int32_t tribe) const;
  static std::int32_t capacity(HutKind kind) { return hut_rules(kind).capacity; }

  // The last check_site's footprint: the anchor's unit direction, which is
  // where the hut would be centred, and the angle from it to the furthest
  // footprint node. Zeros if that check found no node.
  const float* site_point() const { return site_point_; }

  // Builds a hut of `kind` on the node nearest the direction, its door
  // facing along `heading` (projected onto the surface; any tangent if it is
  // degenerate), owned by `tribe` — or by nobody, claimed by the first tribe
  // sent in, if it is negative. Charges the tribe its cost, blocks the
  // footprint and moves anyone standing on it to free ground. Returns its id,
  // or -1 if check_site refuses the spot or the wood.
  std::int32_t place(double x,
                     double y,
                     double z,
                     double hx,
                     double hy,
                     double hz,
                     std::int32_t tribe,
                     HutKind kind);

  // Removes every hut and frees their footprints.
  void clear();

  std::int32_t count() const { return static_cast<std::int32_t>(huts_.size()); }
  // -1 for a bad id.
  std::int32_t occupants(std::int32_t id) const;
  std::int32_t tribe(std::int32_t id) const;
  // -1 for a bad id.
  std::int32_t kind(std::int32_t id) const;
  // Everyone inside every hut.
  std::int32_t housed() const;
  // The role of the one manning guard tower `id`, or -1 if it is empty, not
  // a tower, or a bad id.
  std::int32_t garrison(std::int32_t id) const;
  // Unit direction of hut `id`'s centre; `id` must be in range.
  const double* direction(std::int32_t id) const { return huts_[static_cast<std::size_t>(id)].dir; }

  // Sends selected braves into hut `id`: as many as it has room for once
  // those already on their way are counted, nearest first, and only of the
  // hut's tribe. An unclaimed hut takes the tribe of the nearest selected
  // brave. The shaman never goes in; nor does anyone trained already, but a
  // guard tower takes a warrior or a firewarrior and nobody else. A hut that
  // trains takes nobody while its tribe is short of a trainee's wood.
  // Returns how many were sent.
  std::int32_t order_enter_selected(std::int32_t id);
  // The same order for an explicit list of ids, which is what a tribe's AI
  // gives. Ids that are not braves of a tribe still taking orders are passed
  // over.
  std::int32_t order_enter(const std::vector<std::int32_t>& ids, std::int32_t id);
  // Followers already sent into hut `id` and not yet arrived; 0 for a bad id.
  std::int32_t incoming(std::int32_t id) const;

  // Sends everyone inside hut `id` back out of the door, the reverse of going
  // in: as braves, but a tower's garrison as what he was. They rejoin the
  // follower set, so they stop when it is full; whoever does not fit stays
  // inside. A brave let out of training gets its tribe's wood back. Returns
  // how many came out.
  std::int32_t eject(std::int32_t id);

  // One fixed step: lets in whoever has reached the hut they were sent to,
  // drops orders that can no longer arrive, breeds, trains, and lets every
  // manned tower shoot.
  void step(double dt_seconds);

  const float* instances() const { return instances_.data(); }
  void refresh_instances();

  // Mixes in everything of this that decides the next step. See state_hash.hpp.
  void hash(StateHash& out) const;

  // Everything of this in a snapshot, and back. See serialize.hpp.
  void save(Writer& out) const;
  void load(Reader& in);

 private:
  struct Hut {
    double dir[3] = {0.0, 1.0, 0.0};
    double heading[3] = {1.0, 0.0, 0.0};
    std::int32_t tribe = -1;
    HutKind kind = HutKind::kDwelling;
    std::int32_t occupants = 0;
    // Towards the next birth, in births: one is due at 1.
    double breeding = 0.0;
    // Towards the one a training hut, temple or fire hut is making: out at 1.
    double training = 0.0;
    // A boat yard's launch reach: the angle from its centre within which the
    // water it launches into must lie. Zero for every other kind.
    double shore = 0.0;
    // A guard tower's garrison, while it has one, and the seconds before he
    // shoots again.
    Role garrison = Role::kBrave;
    double shot_wait = 0.0;
    // The anchor node: `dir` is its direction, and the hut stands at its
    // height, read live so a sculpt stroke carries the hut with it.
    std::int32_t node = -1;
    // Anchor first, then its neighbours. Blocked for as long as it stands.
    std::vector<std::int32_t> footprint;
    // Angle from the centre to the door point, just clear of the footprint,
    // and the angle within which someone sent in counts as at the door: the
    // first free nodes round the pad, and a body's room past them.
    double door = 0.0;
    double reach = 0.0;
  };

  // Fills `footprint_scratch_` with `node` and its neighbours.
  void collect_footprint(std::int32_t node);
  // Water, then uneven, then occupied, for the footprint in scratch.
  HutSite judge(const double centre[3], std::int32_t node, HutKind kind) const;
  // Re-marks every footprint after the grid has been reallocated.
  void sync_blocked();
  void mark(const Hut& hut, bool blocked);
  void door_point(const Hut& hut, double out[3]) const;
  void admit_arrivals();
  void breed(double dt_seconds);
  void train(double dt_seconds);
  // A yard's builder, once the boat is done: launches it and comes out.
  void launch(Hut& hut);
  void guard(double dt_seconds);

  NavGrid* grid_ = nullptr;
  FollowerSet* followers_ = nullptr;
  Stockpile* stores_ = nullptr;
  BoatSet* boats_ = nullptr;
  // Whether each tribe has had its free dwelling.
  std::array<bool, kMaxTribes> free_dwelling_used_{};
  std::vector<Hut> huts_;
  std::vector<float> instances_;
  // The grid generation the footprints were last marked on.
  std::uint32_t marked_generation_ = 0;
  // Scratch for check_site / place, so a frame's ghost does not allocate.
  std::vector<std::int32_t> footprint_scratch_;
  std::vector<Damage> volley_;
  float site_point_[4] = {0.0f, 0.0f, 0.0f, 0.0f};
};

}  // namespace inkulous
