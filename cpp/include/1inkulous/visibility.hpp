#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <vector>

#include "1inkulous/boats.hpp"
#include "1inkulous/followers.hpp"
#include "1inkulous/huts.hpp"
#include "1inkulous/nav.hpp"
#include "1inkulous/serialize.hpp"
#include "1inkulous/state_hash.hpp"
#include "1inkulous/tribes.hpp"

// Fog of war: what each tribe has seen of the planet, node by node of the
// navigation graph.
//
// Two bitsets a tribe. `visible` is what its people, huts and boats can see
// now; `explored` is everything that has ever been visible. Each follower,
// hut and boat sees a disc round itself — a cap of the sphere out to the
// sight radius its catalog row gives it, flooded out over the graph from the
// node nearest it. Terrain does not block the view.
//
// The sets are rebuilt every kVisionSteps fixed steps, inside the step, from
// the positions the step left. They decide what a spell may be aimed at and
// what a tribe's AI goes after, so they are part of the state: hashed, saved,
// and the same on every lockstep peer. A query never rebuilds them.
//
// Before the first step of a match nothing has been computed, and everything
// counts as seen.

namespace inkulous {

// Fixed steps between one look and the next: a quarter of a second.
constexpr std::int32_t kVisionSteps = 5;

// The bytes of a tribe's view(), one a node: values of an r8unorm texture.
constexpr std::uint8_t kViewUnexplored = 0;
constexpr std::uint8_t kViewExplored = 128;
constexpr std::uint8_t kViewVisible = 255;

class Visibility {
 public:
  // None is owned; all must outlive this.
  void attach(NavGrid* grid,
              const FollowerSet* followers,
              const HutSet* huts,
              const BoatSet* boats) {
    grid_ = grid;
    followers_ = followers;
    huts_ = huts;
    boats_ = boats;
  }

  // One fixed step, the `step_count`th of the match: looks again when it is
  // time to, or when nothing has been looked at yet.
  void step(std::int64_t step_count);
  // Looks now.
  void update();

  bool computed() const { return computed_; }

  // Whether `tribe` sees `node` now, and whether it ever has. True for a tribe
  // out of range, and before anything has been computed. False for a bad node.
  bool visible(std::int32_t tribe, std::int32_t node) const;
  bool explored(std::int32_t tribe, std::int32_t node) const;
  // The same for the node nearest a direction.
  bool sees(std::int32_t tribe, const double dir[3]) const;
  bool knows(std::int32_t tribe, const double dir[3]) const;

  // `tribe`'s view as bytes, one a node (kViewUnexplored, kViewExplored,
  // kViewVisible), for the renderer: nav().node_count() of them, kept up to
  // date in place. Null for a tribe out of range or with no graph.
  const std::uint8_t* view(std::int32_t tribe);
  // Goes up every time the views change.
  std::uint32_t revision() const { return revision_; }

  void clear();

  // Mixes in everything of this that decides the next step. See state_hash.hpp.
  void hash(StateHash& out) const;

  // Everything of this in a snapshot, and back. See serialize.hpp.
  void save(Writer& out) const;
  void load(Reader& in);

 private:
  using Bits = std::vector<std::uint32_t>;

  // A disc of sight for `tribe` round a direction. `sight` is world units
  // along the ground.
  void add_source(const double dir[3], double sight);
  // Marks in `seen` every node within each source's disc.
  void flood(Bits& seen);
  // Rebuilds the byte views from the bitsets.
  void paint(std::int32_t tribe);
  bool test(const Bits& bits, std::int32_t node) const {
    const auto at = static_cast<std::size_t>(node);
    return ((bits[at / 32] >> (at % 32)) & 1u) != 0;
  }
  bool in_graph(std::int32_t node) const { return node >= 0 && node < nodes_; }

  NavGrid* grid_ = nullptr;
  const FollowerSet* followers_ = nullptr;
  const HutSet* huts_ = nullptr;
  const BoatSet* boats_ = nullptr;

  std::int32_t nodes_ = 0;
  bool computed_ = false;
  std::uint32_t revision_ = 0;
  std::array<Bits, kMaxTribes> visible_;
  std::array<Bits, kMaxTribes> explored_;
  // What view() hands out. Drawn from the bitsets; nothing reads it back.
  std::array<std::vector<std::uint8_t>, kMaxTribes> views_;

  // Scratch for one tribe's update: the widest sight centred on each node
  // that has a source on it, those nodes, and the flood.
  std::vector<float> widest_;
  std::vector<std::int32_t> centres_;
  std::vector<std::int32_t> queue_;
  std::vector<std::uint32_t> stamp_;
  std::uint32_t generation_ = 0;
};

}  // namespace inkulous
