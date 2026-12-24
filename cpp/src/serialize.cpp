// What a snapshot holds, system by system, side by side: the twin of
// state_hash.cpp. See serialize.hpp for the format and its rules.
//
// Each *_fields function is one list for both directions. With a Writer it
// writes the fields it is given; with a Reader it fills them in, checking each.
//
// Left out on purpose, as from the hash: render instance buffers and drawn
// poses (rebuilt; a loaded follower is drawn where it stands), search and
// neighbour scratch (rebuilt before use) and the clock's accumulator. Left out
// because it follows from what is here: hut footprints and the nodes they
// block. Here though not in the hash: a tree's lean, the blow that will kill a
// follower, the events waiting for the next step, and the checkpoints.

#include "1inkulous/serialize.hpp"

#include "1inkulous/core.hpp"

namespace inkulous {

// --- one field --------------------------------------------------------------

[[gnu::noinline]] void Writer::little_endian(std::uint64_t v, int bytes) {
  if (out_ != nullptr) {
    for (int i = 0; i < bytes; ++i) {
      out_[size_ + static_cast<std::size_t>(i)] = static_cast<std::uint8_t>(v >> (8 * i));
    }
  }
  size_ += static_cast<std::size_t>(bytes);
}

[[gnu::noinline]] std::uint64_t Reader::little_endian(int bytes) {
  if (!ok()) {
    return 0;
  }
  if (remaining() < static_cast<std::size_t>(bytes)) {
    fail(SnapshotError::kTruncated);
    return 0;
  }
  std::uint64_t v = 0;
  for (int i = 0; i < bytes; ++i) {
    v |= static_cast<std::uint64_t>(data_[at_ + static_cast<std::size_t>(i)]) << (8 * i);
  }
  at_ += static_cast<std::size_t>(bytes);
  return v;
}

[[gnu::noinline]] void Reader::require(bool kept) {
  if (!kept && !trusted_) {
    fail(SnapshotError::kBadValue);
  }
}

[[gnu::noinline]] void Reader::value(double& v) {
  const std::uint64_t bits = little_endian(8);
  require((bits & 0x7ff0000000000000u) != 0x7ff0000000000000u);
  std::memcpy(&v, &bits, sizeof v);
}

[[gnu::noinline]] void Reader::value(float& v) {
  const auto bits = static_cast<std::uint32_t>(little_endian(4));
  require((bits & 0x7f800000u) != 0x7f800000u);
  std::memcpy(&v, &bits, sizeof v);
}

[[gnu::noinline]] void Reader::vec3(double v[3]) {
  for (int i = 0; i < 3; ++i) {
    value(v[i]);
    require(v[i] >= -1e3 && v[i] <= 1e3);
  }
}

[[gnu::noinline]] void Reader::unit3(double v[3]) {
  vec3(v);
  const double square = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
  require(square > 0.98 && square < 1.02);
}

[[gnu::noinline]] void Reader::id(std::int32_t& v, std::int32_t count) {
  value(v);
  require(v >= -1 && v < count);
}

[[gnu::noinline]] void Reader::tally(std::int32_t& v) {
  value(v);
  require(v >= 0 && v <= (1 << 30));
}

namespace {

// Bytes a waypoint takes: the least a path's length can be held against.
constexpr std::size_t kPointBytes = 3 * 8 + 4;
// The whole step count has to survive a JavaScript number.
constexpr std::int64_t kMaxStepCount = std::int64_t{1} << 53;
// Step lengths a clock can run at, in milliseconds. Shorter would never let a
// frame finish.
constexpr double kMinSnapshotStepMs = 1e-2;
constexpr double kMaxSnapshotStepMs = 1e6;

template <typename Enum>
constexpr std::int32_t up_to(Enum last) {
  return static_cast<std::int32_t>(last) + 1;
}

// A node this always has, unlike the ones that may be -1.
template <typename Io, typename Node>
void node_field(Io& io, Node& node, std::int32_t nodes) {
  io.id(node, nodes);
  io.require(node >= 0);
}

template <typename Io, typename Point>
void point_fields(Io& io, Point& point, std::int32_t nodes) {
  io.vec3(point.dir);
  io.id(point.node, nodes);
}

template <typename Io, typename Path, typename Index>
void path_fields(Io& io, Path& path, Index& index, std::int32_t nodes) {
  io.length(path, static_cast<std::size_t>(nodes) + 2, kPointBytes);
  for (auto& point : path) {
    point_fields(io, point, nodes);
  }
  io.index(index, path.size());
}

template <typename Io, typename F>
void follower_fields(Io& io, F& f, std::int32_t nodes, std::int32_t followers) {
  io.unit3(f.dir);
  io.vec3(f.heading);
  io.value(f.height);
  io.value(f.tribe);
  io.require(f.tribe >= 0);
  io.value(f.selected);
  io.value(f.shaman);
  io.value(f.casting);
  io.value(f.orders);
  io.choice(f.role, kRoleCount);
  io.value(f.health);
  io.value(f.fatal_damage.target);
  io.value(f.fatal_damage.source_tribe);
  io.value(f.fatal_damage.source_id);
  io.choice(f.fatal_damage.kind, up_to(DamageKind::kRanged));
  io.value(f.fatal_damage.amount);
  io.id(f.node, nodes);
  io.value(f.grounded);
  path_fields(io, f.path, f.path_index, nodes);
  io.value(f.corner_wait);
  point_fields(io, f.goal, nodes);
  io.value(f.settle_radius);
  io.value(f.best_waypoint_angle);
  io.value(f.stall_seconds);
  io.value(f.jammed_seconds);
  io.value(f.crowded);
  io.value(f.repath_cooldown);
  io.tally(f.repaths);
  io.tally(f.stalls);
  io.id(f.anchor_node, nodes);
  io.tally(f.blocked_steps);
  io.value(f.occupancy_repathed);
  io.value(f.lane);
  // Checked against the sets they point into wherever they are read.
  io.value(f.hut);
  io.value(f.tree);
  io.value(f.boat);
  io.choice(f.passage, up_to(Passage::kDisembarking));
  io.vec3(f.push);
  io.id(f.target, followers);
  io.vec3(f.post);
  io.value(f.has_post);
  io.value(f.returning);
  io.id(f.attacker, followers);
  io.value(f.attack_move);
  point_fields(io, f.march, nodes);
  io.value(f.chase_wait);
  io.value(f.shot_wait);
  io.id(f.channel_target, followers);
  io.value(f.channel);
}
// At least this much of a follower is there even with no path.
constexpr std::size_t kFollowerBytes = 300;

template <typename Io, typename Hut>
void hut_fields(Io& io, Hut& hut, std::int32_t nodes) {
  io.unit3(hut.dir);
  io.vec3(hut.heading);
  io.value(hut.tribe);
  io.require(hut.tribe >= -1);
  io.choice(hut.kind, kHutKindCount);
  io.value(hut.occupants);
  io.require(hut.occupants >= 0 && hut.occupants <= hut_rules(hut.kind).capacity);
  io.value(hut.breeding);
  // Births are let out one a step at a time: a hoard of them would never end.
  io.require(hut.breeding >= 0.0 && hut.breeding <= 1.0);
  io.value(hut.training);
  io.value(hut.shore);
  io.choice(hut.garrison, kRoleCount);
  io.value(hut.shot_wait);
  node_field(io, hut.node, nodes);
  io.value(hut.door);
  io.value(hut.reach);
}
constexpr std::size_t kHutBytes = 100;

template <typename Io, typename Boat>
void boat_fields(Io& io, Boat& boat, std::int32_t nodes) {
  io.unit3(boat.dir);
  io.vec3(boat.heading);
  io.value(boat.tribe);
  io.require(boat.tribe >= 0);
  node_field(io, boat.node, nodes);
  io.value(boat.health);
  io.choice(boat.state, up_to(BoatState::kBeached));
  io.length(boat.passengers, static_cast<std::size_t>(kBoatCapacity), 9);
  for (auto& passenger : boat.passengers) {
    io.choice(passenger.role, kRoleCount);
    io.value(passenger.health);
  }
  path_fields(io, boat.path, boat.path_index, nodes);
  point_fields(io, boat.goal, nodes);
  io.id(boat.landing, nodes);
  io.vec3(boat.ashore);
  io.tally(boat.repaths);
  io.value(boat.struck_by);
}
constexpr std::size_t kBoatBytes = 100;

template <typename Io, typename Tree>
void tree_fields(Io& io, Tree& tree, std::int32_t nodes) {
  io.unit3(tree.dir);
  io.vec3(tree.heading);
  io.value(tree.size);
  io.value(tree.turn);
  node_field(io, tree.node, nodes);
  io.value(tree.progress);
}
constexpr std::size_t kTreeBytes = 76;

template <typename Io, typename Personality>
void personality_fields(Io& io, Personality& p) {
  io.value(p.think_seconds);
  io.value(p.hut_cap);
  io.value(p.build_reach);
  io.value(p.forage_reach);
  io.value(p.patch);
  io.value(p.muster);
  io.value(p.settle);
  io.value(p.bridges);
  io.value(p.preachers);
  io.value(p.firewarriors);
  io.value(p.towers);
  io.value(p.escort);
  io.value(p.defend);
  io.value(p.ferry);
}

template <typename Io, typename Mind>
void mind_fields(Io& io, Mind& mind, std::int32_t nodes) {
  io.value(mind.on);
  io.vec3(mind.home);
  io.value(mind.wait);
  io.choice(mind.last, up_to(AiAction::kSail));
  io.tally(mind.done);
  io.tally(mind.thinks);
  io.id(mind.pad, nodes);
  io.length(mind.spoiled, static_cast<std::size_t>(nodes), 4);
  for (auto& node : mind.spoiled) {
    node_field(io, node, nodes);
  }
}

template <typename Io, typename Cast>
void cast_fields(Io& io, Cast& cast) {
  io.value(cast.active);
  io.choice(cast.spell, kSpellCount);
  io.vec3(cast.target.at);
  io.vec3(cast.target.from);
  io.value(cast.elapsed);
  io.value(cast.orders);
}

template <typename Io, typename End>
void cast_end_fields(Io& io, End& end) {
  io.value(end.count);
  io.choice(end.spell, kSpellCount);
  io.choice(end.result, up_to(SpellResult::kFogged));
}

template <typename Io, typename Event>
void event_fields(Io& io, Event& event) {
  io.value(event.type);
  io.value(event.tribe);
  io.value(event.source_tribe);
  io.value(event.source_id);
  io.value(event.kind);
  io.value(event.role);
  io.value(event.shaman);
  io.value(event.x);
  io.value(event.y);
  io.value(event.z);
  io.value(event.amount);
  io.value(event.value);
  io.value(event.ox);
  io.value(event.oy);
  io.value(event.oz);
}

}  // namespace

// --- the ground -------------------------------------------------------------

std::uint32_t NavGrid::fingerprint() const {
  StateHash out;
  out.add(node_count_);
  out.add(link_count_);
  out.add(planet_radius_);
  out.add(max_slope_);
  out.add_all(directions_);
  out.add_all(neighbor_offsets_);
  out.add_all(neighbors_);
  return out.value();
}

void NavGrid::save(Writer& out) const {
  out.value(fingerprint());
  for (const float height : heights_) {
    out.value(height);
  }
}

void NavGrid::load(Reader& in) {
  std::uint32_t planet = 0;
  in.value(planet);
  if (in.ok() && (!committed_ || planet != fingerprint())) {
    in.fail(SnapshotError::kWrongPlanet);
  }
  if (!in.ok()) {
    return;
  }
  for (float& height : heights_) {
    in.value(height);
  }
  // The huts mark theirs again as they load.
  blocked_.assign(blocked_.size(), 0);
}

void Terrain::save(Writer& out) const { out.value(max_height_); }

void Terrain::load(Reader& in) {
  in.value(max_height_);
  // The heights came in wholesale: the mesh has all of them to copy.
  touch_all();
}

// --- what stands on it ------------------------------------------------------

void Stockpile::save(Writer& out) const {
  for (const std::int32_t wood : wood_) {
    out.value(wood);
  }
}

void Stockpile::load(Reader& in) {
  for (std::int32_t& wood : wood_) {
    in.value(wood);
    in.require(wood >= 0);
  }
}

void FollowerSet::save(Writer& out) const {
  out.value(speed_);
  for (const bool fallen : fallen_) {
    out.value(fallen);
  }
  out.length(followers_, 0, 0);
  for (const Follower& follower : followers_) {
    follower_fields(out, follower, 0, 0);
  }
}

void FollowerSet::load(Reader& in) {
  in.value(speed_);
  in.require(speed_ > 0.0);
  for (bool& fallen : fallen_) {
    in.value(fallen);
  }
  in.length(followers_, static_cast<std::size_t>(kMaxFollowers), kFollowerBytes);
  for (Follower& follower : followers_) {
    follower_fields(in, follower, grid_->node_count(), count());
  }
  command_tribe_ = -1;
}

void TreeSet::save(Writer& out) const {
  out.length(trees_, 0, 0);
  for (const Tree& tree : trees_) {
    tree_fields(out, tree, 0);
  }
}

void TreeSet::load(Reader& in) {
  in.length(trees_, static_cast<std::size_t>(kMaxTrees), kTreeBytes);
  for (Tree& tree : trees_) {
    tree_fields(in, tree, grid_->node_count());
  }
}

void HutSet::save(Writer& out) const {
  for (const bool used : free_dwelling_used_) {
    out.value(used);
  }
  // Whether the grid has their footprints blocked yet: a graph committed under
  // standing huts gets them on the next step, and so must this one.
  out.value(marked_generation_ == grid_->topology_generation());
  out.length(huts_, 0, 0);
  for (const Hut& hut : huts_) {
    hut_fields(out, hut, 0);
  }
}

void HutSet::load(Reader& in) {
  for (bool& used : free_dwelling_used_) {
    in.value(used);
  }
  bool marked = false;
  in.value(marked);
  in.length(huts_, static_cast<std::size_t>(kMaxHuts), kHutBytes);
  for (Hut& hut : huts_) {
    hut_fields(in, hut, grid_->node_count());
    if (!in.ok()) {
      return;
    }
    collect_footprint(hut.node);
    hut.footprint = footprint_scratch_;
  }
  marked_generation_ = grid_->topology_generation() - 1;
  if (marked) {
    sync_blocked();
  }
}

void BoatSet::save(Writer& out) const {
  out.length(boats_, 0, 0);
  for (const Boat& boat : boats_) {
    boat_fields(out, boat, 0);
  }
}

void BoatSet::load(Reader& in) {
  in.length(boats_, static_cast<std::size_t>(kMaxBoats), kBoatBytes);
  for (Boat& boat : boats_) {
    boat_fields(in, boat, grid_->node_count());
  }
}

// --- the tribes -------------------------------------------------------------

template <typename Io, typename Set>
void Shamans::fields(Io& io, Set& set) {
  io.tally(set.reincarnation_steps_);
  for (std::size_t tribe = 0; tribe < static_cast<std::size_t>(kMaxTribes); ++tribe) {
    io.vec3(set.homes_[tribe].data());
    io.value(set.started_[tribe]);
    io.value(set.down_seen_[tribe]);
    io.value(set.returns_[tribe]);
    io.require(set.returns_[tribe] >= -1);
    io.value(set.mana_[tribe]);
    io.value(set.population_[tribe]);
    cast_fields(io, set.casts_[tribe]);
    cast_end_fields(io, set.ends_[tribe]);
    for (auto& cooldown : set.cooldowns_[tribe]) {
      io.value(cooldown);
    }
    for (auto& at : set.unlock_[tribe]) {
      io.value(at);
    }
  }
  io.length(set.stamps_, static_cast<std::size_t>(kMaxLandBridgeStamps) * 3, 4);
  io.require(set.stamps_.size() % 3 == 0);
  for (auto& stamp : set.stamps_) {
    io.value(stamp);
  }
}

void Shamans::save(Writer& out) const { fields(out, *this); }
void Shamans::load(Reader& in) { fields(in, *this); }

void TribeAi::save(Writer& out) const {
  for (const Mind& mind : minds_) {
    mind_fields(out, mind, 0);
  }
  for (const AiPersonality& personality : personalities_) {
    personality_fields(out, personality);
  }
}

void TribeAi::load(Reader& in) {
  for (Mind& mind : minds_) {
    mind_fields(in, mind, grid_->node_count());
  }
  for (AiPersonality& personality : personalities_) {
    personality_fields(in, personality);
    // As configure() would have left it: a match's own always are, so this
    // changes nothing but a forgery, which then fails the hash.
    personality = sanitized(personality);
  }
}

// --- what they have seen ----------------------------------------------------

void Visibility::save(Writer& out) const {
  out.value(computed_);
  if (!computed_) {
    return;
  }
  out.value(nodes_);
  for (std::size_t tribe = 0; tribe < static_cast<std::size_t>(kMaxTribes); ++tribe) {
    for (const std::uint32_t word : visible_[tribe]) {
      out.value(word);
    }
    for (const std::uint32_t word : explored_[tribe]) {
      out.value(word);
    }
  }
}

void Visibility::load(Reader& in) {
  clear();
  bool computed = false;
  in.value(computed);
  if (!computed) {
    return;
  }
  std::int32_t nodes = 0;
  in.value(nodes);
  in.require(nodes == grid_->node_count());
  if (!in.ok()) {
    return;
  }
  computed_ = true;
  nodes_ = nodes;
  const auto words = static_cast<std::size_t>((nodes + 31) / 32);
  for (std::int32_t tribe = 0; tribe < kMaxTribes; ++tribe) {
    const auto t = static_cast<std::size_t>(tribe);
    visible_[t].assign(words, 0);
    explored_[t].assign(words, 0);
    for (std::uint32_t& word : visible_[t]) {
      in.value(word);
    }
    for (std::uint32_t& word : explored_[t]) {
      in.value(word);
    }
    paint(tribe);
  }
}

// --- the match --------------------------------------------------------------

void MatchRandom::save(Writer& out) const {
  out.value(seed_);
  out.value(state_);
}

void MatchRandom::load(Reader& in) {
  in.value(seed_);
  in.value(state_);
  // xorshift's one fixed point, which it can never reach.
  in.require(state_ != 0);
}

void StepEvents::save(Writer& out) const {
  out.value(pending_count_);
  for (std::int32_t i = 0; i < pending_count_; ++i) {
    event_fields(out, pending_[static_cast<std::size_t>(i)]);
  }
}

void StepEvents::load(Reader& in) {
  // Whatever the last step did has been seen, or belongs to another match.
  clear();
  std::int32_t pending = 0;
  in.value(pending);
  if (pending < 0 || pending > kMaxStepEvents) {
    in.fail(SnapshotError::kBadValue);
    return;
  }
  for (std::int32_t i = 0; i < pending; ++i) {
    event_fields(in, pending_[static_cast<std::size_t>(i)]);
  }
  pending_count_ = pending;
}

void Simulation::save(Writer& out) const {
  out.value(step_ms_);
  out.value(step_count_);
  out.length(checkpoints_, 0, 0);
  for (const Checkpoint& checkpoint : checkpoints_) {
    out.value(checkpoint.step);
    out.value(checkpoint.hash);
  }
  random_.save(out);
  events_.save(out);
  nav_.save(out);
  terrain_.save(out);
  stores_.save(out);
  followers_.save(out);
  trees_.save(out);
  huts_.save(out);
  boats_.save(out);
  shamans_.save(out);
  vision_.save(out);
  ai_.save(out);
}

void Simulation::load(Reader& in) {
  in.value(step_ms_);
  in.require(step_ms_ >= kMinSnapshotStepMs && step_ms_ <= kMaxSnapshotStepMs);
  in.value(step_count_);
  in.require(step_count_ >= 0 && step_count_ <= kMaxStepCount);
  in.length(checkpoints_, static_cast<std::size_t>(kMaxCheckpoints), 12);
  std::int64_t last = 0;
  for (Checkpoint& checkpoint : checkpoints_) {
    in.value(checkpoint.step);
    in.value(checkpoint.hash);
    in.require(checkpoint.step > last && checkpoint.step <= step_count_);
    last = checkpoint.step;
  }
  random_.load(in);
  events_.load(in);
  nav_.load(in);
  // Everything from here indexes the graph, which this has just vouched for.
  if (!in.ok()) {
    return;
  }
  terrain_.load(in);
  stores_.load(in);
  followers_.load(in);
  trees_.load(in);
  huts_.load(in);
  boats_.load(in);
  shamans_.load(in);
  vision_.load(in);
  ai_.load(in);
  if (in.remaining() != 0) {
    in.fail(SnapshotError::kBadValue);
  }
}

std::size_t Simulation::snapshot_size() const {
  if (!nav_.ready()) {
    return 0;
  }
  Writer counter(nullptr);
  save(counter);
  return kSnapshotHeaderBytes + counter.size();
}

std::size_t Simulation::save_snapshot(std::uint8_t* out) const {
  if (!nav_.ready()) {
    return 0;
  }
  Writer payload(out + kSnapshotHeaderBytes);
  save(payload);
  StateHash checksum;
  checksum.bytes(out + kSnapshotHeaderBytes, payload.size());
  Writer header(out);
  header.value(kSnapshotMagic);
  header.value(kSnapshotFormat);
  header.value(static_cast<std::uint32_t>(payload.size()));
  header.value(checksum.value());
  header.value(state_hash());
  return kSnapshotHeaderBytes + payload.size();
}

SnapshotError Simulation::load_snapshot(const std::uint8_t* data,
                                        std::size_t size,
                                        std::uint32_t* found) {
  if (!nav_.ready()) {
    return SnapshotError::kNoGrid;
  }
  Reader header(data, size);
  std::uint32_t magic = 0;
  std::uint32_t format = 0;
  std::uint32_t length = 0;
  std::uint32_t checksum = 0;
  std::uint32_t hash = 0;
  header.value(magic);
  header.value(format);
  header.value(length);
  header.value(checksum);
  header.value(hash);
  if (!header.ok()) {
    return header.error();
  }
  if (magic != kSnapshotMagic) {
    return SnapshotError::kBadMagic;
  }
  if (format != kSnapshotFormat) {
    return SnapshotError::kBadFormat;
  }
  if (length != header.remaining()) {
    return length > header.remaining() ? SnapshotError::kTruncated : SnapshotError::kBadChecksum;
  }
  const std::uint8_t* payload = data + kSnapshotHeaderBytes;
  StateHash sum;
  sum.bytes(payload, length);
  if (sum.value() != checksum) {
    return SnapshotError::kBadChecksum;
  }

  // Loading writes straight over the world, so keep it to put back if anything
  // turns out wrong. A snapshot of itself is the one copy of a Simulation there
  // is a way to make.
  std::vector<std::uint8_t> before(snapshot_size());
  save_snapshot(before.data());
  const StepEvents events = events_;

  Reader in(payload, length);
  load(in);
  if (in.ok()) {
    const std::uint32_t loaded = state_hash();
    if (found != nullptr) {
      *found = loaded;
    }
    if (loaded != hash) {
      in.fail(SnapshotError::kHashMismatch);
    }
  }
  if (!in.ok()) {
    Reader undo(before.data() + kSnapshotHeaderBytes, before.size() - kSnapshotHeaderBytes, true);
    load(undo);
    events_ = events;
  } else {
    accumulator_ms_ = 0.0;
  }
  refresh_instances();
  return in.error();
}

}  // namespace inkulous
