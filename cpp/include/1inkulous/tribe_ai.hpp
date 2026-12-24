#pragma once

#include <array>
#include <cstdint>
#include <vector>

#include "1inkulous/boats.hpp"
#include "1inkulous/followers.hpp"
#include "1inkulous/huts.hpp"
#include "1inkulous/nav.hpp"
#include "1inkulous/serialize.hpp"
#include "1inkulous/shaman.hpp"
#include "1inkulous/state_hash.hpp"
#include "1inkulous/trees.hpp"
#include "1inkulous/tribes.hpp"
#include "1inkulous/visibility.hpp"

// A tribe the player does not control.
//
// Not every fixed step: every kAiThinkSeconds the mind of each tribe it runs
// looks at the world and does at most one thing, the first of these that
// applies:
//
//   1. at the population target, empty dwellings and cancel incoming settlers
//   2. the shaman is idle, and a spell is legal and useful: cast it
//        - Land Bridge, only when water cuts the tribe's warriors off from
//          the enemy shaman and a strait narrow enough to span is in reach;
//          she walks to the near shore first, and goes nowhere if the tribe
//          cannot pay for the bridge
//        - Swamp, else Blast, on a patch of enemies in her range with none
//          of her own people on it
//   3. the wood allows a hut and the village has fewer than kAiHutCap:
//      place one on level ground near home, or, with none level, have the
//      shaman Flatten a pad for it (the hut goes up on a later think)
//   4. fewer braves are housed than the tribe means to keep breeding, and
//      a dwelling has room: send idle braves in (a personality's `settle`)
//   5. braves are idle and a tree is near: send them to chop
//   6. a training hut, temple or fire hut has room and the wood allows: send
//      a brave in — a preacher or a firewarrior while the tribe has fewer
//      than it wants, else a warrior
//   7. a guard tower stands empty: send an idle fighter from home to man it
//   8. enemies are inside the village (a personality that `defend`s): send
//      the idle fighters at home at the nearest, attack-moving
//   9. preachers are idle: send them at the nearest enemy brave or warrior,
//      with an escort of idle fighters, all attack-moving
//  10. the enemy is across water no bridge spans (a personality that
//      `ferry`s): build a boat yard on the coast, send a brave in to launch
//      a boat, put a muster of idle fighters aboard, sail them to the coast
//      nearest the enemy shaman and land them; bring the empty boat home
//  11. warriors and firewarriors are idle: send them at the enemy shaman —
//      those at home once there are `muster` of them, those already out at
//      once — attack-moving, so they take on whoever they meet on the way
//
// A crossing is wanted only when no strait is within Land Bridge's range of
// the tribe's land (or the tribe does not bridge) and the sea joins the two
// coasts. On a world a bridge can span, a ferrying tribe plays as it did.
//
// How it weighs all that is a personality (AiPersonality): how often it
// thinks, how many huts it wants, how far it looks, how big a crowd a spell
// must catch, how many warriors it gathers before marching, how many braves
// it keeps at home breeding, whether it bridges, how many preachers,
// firewarriors and guard towers it wants, how big a preacher's escort is and
// whether it turns out to defend. The defaults are the AI as it always
// played, with none of the newer roles; a scenario hands each tribe its own,
// which is how a world sets the difficulty.
//
// It plays through the same fog of war as the player (visibility.hpp): it
// casts at, defends against and preaches to only the enemies it can see,
// builds and chops only on ground it has explored, and marches on the enemy
// shaman only while she is in sight. Out of sight, it goes for the nearest
// enemy building on explored ground, and knowing none, sends its fighters to
// look: the unexplored ground furthest from home.
//
// Every one of those goes through the calls the player's clicks reach —
// Shamans::cast, HutSet::place and order_enter, TreeSet::order_chop,
// FollowerSet::order_move — so nothing here touches the terrain or a follower
// directly. Once the match is over, or the tribe's own shaman has fallen,
// it does nothing more.

namespace inkulous {

// Seconds between one think and the next.
constexpr double kAiThinkSeconds = 2.0;
// Huts of either kind a tribe's AI stops building at.
constexpr std::int32_t kAiHutCap = 4;
// At this population, stop breeding until losses bring the tribe below it.
// Births between thinks can take the population slightly above the target.
constexpr std::int32_t kAiPopulationTarget = 24;
constexpr std::int32_t kAiDefaultSettle = 2;
// How far from home, in world units along the ground, it will put a hut.
constexpr double kAiBuildReach = 0.35;
// How far from home it sends braves for wood.
constexpr double kAiForageReach = 0.6;
// Fewest enemies one Swamp or Blast must catch to be worth the mana.
constexpr std::int32_t kAiPatch = 3;

// The weights a tribe's AI plays by. Data, not code: a scenario names a
// personality and TypeScript hands its numbers in through core_ai_configure.
// The defaults also apply to an unconfigured tribe.
struct AiPersonality {
  // Seconds between thinks: lower is quicker to react, and harder.
  double think_seconds = kAiThinkSeconds;
  // Huts of either kind it stops building at.
  std::int32_t hut_cap = kAiHutCap;
  // World units round home it builds within, and forages within.
  double build_reach = kAiBuildReach;
  double forage_reach = kAiForageReach;
  // Fewest enemies a Swamp or Blast must catch; 0 never casts either.
  std::int32_t patch = kAiPatch;
  // Idle warriors at home it gathers before sending them; those already out
  // are always sent on. 1 sends each as soon as he is trained.
  std::int32_t muster = 1;
  // Braves it keeps inside its dwellings to breed. 0 keeps none.
  std::int32_t settle = kAiDefaultSettle;
  // Whether it raises Land Bridges for its warriors.
  bool bridges = true;
  // Preachers and firewarriors it keeps, and guard towers it builds and
  // mans. 0 builds no temple, no fire hut, no tower.
  std::int32_t preachers = 0;
  std::int32_t firewarriors = 0;
  std::int32_t towers = 0;
  // Idle fighters from home that walk with the preachers it sends.
  std::int32_t escort = 2;
  // Whether the idle fighters at home go after enemies inside the village.
  bool defend = false;
  // Whether it builds a boat yard and ferries its fighters across water no
  // bridge spans.
  bool ferry = true;
};

// The personality as the AI uses it: each field clamped to a sensible range.
AiPersonality sanitized(const AiPersonality& personality);

// What a think did. Values cross the ABI as ints.
enum class AiAction : std::int32_t {
  // Nothing applied: she waits.
  kWait = 0,
  // The shaman started a spell. Which one is Shamans::casting.
  kCast = 1,
  // The shaman set off for the shore to bridge a strait from.
  kToShore = 2,
  // A hut went up.
  kBuild = 3,
  // The shaman started flattening a pad for the next hut.
  kFlatten = 4,
  // Braves were sent to chop.
  kChop = 5,
  // A brave was sent into a training hut.
  kTrain = 6,
  // Warriors were sent at the enemy shaman.
  kAttack = 7,
  // Dwelling occupants or incoming settlers were managed.
  kSettle = 8,
  // A fighter was sent to man a guard tower.
  kGarrison = 9,
  // Fighters at home were sent at enemies in the village.
  kDefend = 10,
  // Preachers (and their escort) were sent to convert.
  kPreach = 11,
  // A brave was sent into the boat yard to build and launch a boat.
  kLaunch = 12,
  // Fighters were sent aboard a boat.
  kBoard = 13,
  // A boat was sent across with its party, or home empty.
  kSail = 14,
};

class TribeAi {
 public:
  // None is owned; all must outlive the AI.
  void attach(NavGrid* grid,
              FollowerSet* followers,
              HutSet* huts,
              TreeSet* trees,
              Shamans* shamans,
              Stockpile* stores) {
    grid_ = grid;
    followers_ = followers;
    huts_ = huts;
    trees_ = trees;
    shamans_ = shamans;
    stores_ = stores;
  }
  // Not owned. Without boats, no tribe ferries.
  void set_boats(BoatSet* boats) { boats_ = boats; }
  // Not owned. Without fog of war, the AI sees everything.
  void set_vision(const Visibility* vision) { vision_ = vision; }

  // Hands `tribe` to the AI. Home — where it builds and forages round — is
  // the tribe's first hut, or where its shaman stands if it has none. False,
  // and nothing changed, for a bad tribe or one with neither.
  bool enable(std::int32_t tribe);
  void disable(std::int32_t tribe);
  bool enabled(std::int32_t tribe) const;

  // The weights `tribe` plays by, kept across enable() and disable() and put
  // back to the defaults by clear(). False for a bad tribe.
  bool configure(std::int32_t tribe, const AiPersonality& personality);
  const AiPersonality& personality(std::int32_t tribe) const;

  // What the tribe's last think did, and how many thinks have done
  // something. kWait and 0 before the first.
  AiAction last_action(std::int32_t tribe) const;
  std::int32_t actions(std::int32_t tribe) const;
  // Thinks so far, whether or not they did anything.
  std::int32_t thinks(std::int32_t tribe) const;

  // One fixed step: each enabled tribe whose wait is up thinks once.
  void step(double dt_seconds);

  void clear();

  // Mixes in everything of this that decides the next step. See state_hash.hpp.
  void hash(StateHash& out) const;

  // Everything of this in a snapshot, and back. See serialize.hpp.
  void save(Writer& out) const;
  void load(Reader& in);

 private:
  struct Mind {
    bool on = false;
    double home[3] = {0.0, 1.0, 0.0};
    double wait = kAiThinkSeconds;
    AiAction last = AiAction::kWait;
    std::int32_t done = 0;
    std::int32_t thinks = 0;
    // The node a Flatten is being cast on for the next hut, or -1.
    std::int32_t pad = -1;
    // Nodes a Flatten was cast on that still would not take a hut.
    std::vector<std::int32_t> spoiled;
  };

  AiAction think(std::int32_t tribe, Mind& mind);

  bool shaman_idle(std::int32_t tribe) const;
  // Whether `tribe` can tell where follower `f` is: its own always, anyone
  // else's only in sight.
  bool sees(std::int32_t tribe, std::int32_t f) const;
  // Whether `tribe` has explored the ground at `dir`.
  bool knows(std::int32_t tribe, const double dir[3]) const {
    return vision_ == nullptr || vision_->knows(tribe, dir);
  }
  // The nearest shaman of another tribe `tribe` can see, by angle from
  // `from`, or -1.
  std::int32_t enemy_shaman(std::int32_t tribe, const double from[3]) const;
  // Where `tribe` knows its enemy to be, from `from`: the nearest enemy shaman
  // in sight, else the nearest building of a standing enemy on explored
  // ground that `from` is not already beside. False when it knows neither.
  bool known_enemy(std::int32_t tribe, const double from[3], double out[3]) const;
  // Where to send those looking for a fight from `from`: a known enemy, else
  // the frontier they can walk to. Uses the flood() buffers.
  bool seek(std::int32_t tribe, const Mind& mind, const double from[3], double out[3]);
  // Where to look for one: the unexplored walkable ground furthest from
  // `home`, among the ground the last flood() reached (`on_foot`) or did not.
  // With `patrol`, once there is none unexplored, ground out of sight instead.
  bool frontier(
      std::int32_t tribe, const double home[3], bool on_foot, bool patrol, double out[3]) const;

  bool try_bridge(std::int32_t tribe);
  bool try_patch_spell(std::int32_t tribe);
  AiAction try_build(std::int32_t tribe, Mind& mind);
  bool try_chop(std::int32_t tribe, const Mind& mind);
  // People of `tribe` inside its dwellings, and the dwelling with the most
  // room left (-1 if none has any).
  std::int32_t housed(std::int32_t tribe) const;
  std::int32_t open_dwelling(std::int32_t tribe) const;
  bool stop_breeding(std::int32_t tribe, const Mind& mind);
  bool try_settle(std::int32_t tribe);
  bool try_train(std::int32_t tribe);
  bool try_garrison(std::int32_t tribe, const Mind& mind);
  bool try_defend(std::int32_t tribe, const Mind& mind);
  bool try_preach(std::int32_t tribe, const Mind& mind);
  bool try_attack(std::int32_t tribe, const Mind& mind);

  // Whether `tribe` wants a boat to reach the enemy, worked out afresh each
  // think into crossing_: no way on foot from home, no strait a bridge
  // spans (for a tribe that bridges), and a way by sea between the coasts.
  void plan_crossing(std::int32_t tribe, const Mind& mind);
  // The boat yard try_launch would send a brave into now, or -1.
  std::int32_t boatwright(std::int32_t tribe) const;
  bool try_launch(std::int32_t tribe);
  AiAction try_ferry(std::int32_t tribe, const Mind& mind);
  // Boats of `tribe` afloat, not beached.
  std::int32_t fleet(std::int32_t tribe) const;
  // Followers of `tribe` with `role` now, and on their way out of a hut that
  // trains them.
  std::int32_t strength(std::int32_t tribe, Role role) const;
  // Fighters (warriors and firewarriors) of `tribe` doing nothing: not
  // walking, not in a fight, not bound for a hut. Those within home ground
  // of `home` go in `home_out`, the rest in `field_out`.
  void idle_fighters(std::int32_t tribe,
                     const double home[3],
                     std::vector<std::int32_t>& home_out,
                     std::vector<std::int32_t>& field_out) const;

  // Braves of `tribe` with nothing to do: not walking, not bound for a hut
  // or a tree, not the shaman.
  void idle_braves(std::int32_t tribe, std::vector<std::int32_t>& out) const;
  // A hut of `kind` of `tribe` with room for one more, or -1.
  std::int32_t open_hut(std::int32_t tribe, HutKind kind) const;
  std::int32_t open_training_hut(std::int32_t tribe) const {
    return open_hut(tribe, HutKind::kTraining);
  }
  // The hut try_train would send a brave into now (room, and the wood for
  // the trainee), or -1.
  std::int32_t trainer(std::int32_t tribe) const;
  std::int32_t huts_of(std::int32_t tribe, HutKind kind) const;
  // Marks every node reachable on foot from `start` in reach_stamp_.
  void flood(std::int32_t start);
  bool reached(std::int32_t node) const {
    return node >= 0 && reach_stamp_[static_cast<std::size_t>(node)] == reach_generation_;
  }

  NavGrid* grid_ = nullptr;
  FollowerSet* followers_ = nullptr;
  HutSet* huts_ = nullptr;
  TreeSet* trees_ = nullptr;
  Shamans* shamans_ = nullptr;
  Stockpile* stores_ = nullptr;
  BoatSet* boats_ = nullptr;
  const Visibility* vision_ = nullptr;
  std::array<Mind, kMaxTribes> minds_{};
  std::array<AiPersonality, kMaxTribes> personalities_{};

  // What plan_crossing found this think. Scratch: rebuilt at the top of
  // every think that reads it, so never carried from one think to the next.
  struct Crossing {
    bool wanted = false;
    // The enemy-side dockside node to land on: the one nearest the enemy (or
    // the ground to look at) that the sea from home reaches.
    std::int32_t landing = -1;
    // The home-side dockside node nearest home, where an empty boat returns.
    std::int32_t home_dock = -1;
  };
  Crossing crossing_;
  // The tribe's own landmass, from home, as plan_crossing found it.
  std::vector<std::uint32_t> home_stamp_;
  std::uint32_t home_generation_ = 0;
  bool at_home(std::int32_t node) const {
    return node >= 0 && home_stamp_[static_cast<std::size_t>(node)] == home_generation_;
  }
  // The sea reached from home's coast.
  std::vector<std::uint32_t> sea_stamp_;
  std::uint32_t sea_generation_ = 0;

  // Scratch kept allocated between thinks.
  std::vector<std::uint32_t> reach_stamp_;
  std::uint32_t reach_generation_ = 0;
  std::vector<std::int32_t> queue_;
  std::vector<std::int32_t> ids_;
  std::vector<std::int32_t> more_;
  std::vector<std::int32_t> preachers_;  // Apart from queue_, which seek() floods.
  std::vector<std::pair<double, std::int32_t>> ranked_;
};

}  // namespace inkulous
