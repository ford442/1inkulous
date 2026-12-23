#pragma once

#include <array>
#include <cstdint>

#include "1inkulous/serialize.hpp"

namespace inkulous {

constexpr std::int32_t kMaxStepEvents = 64;

enum class EventType : std::int32_t {
  kDeath = 1,
  kBirth = 2,
  kTreeFelled = 3,
  kSpellLanded = 4,
  kHutPlaced = 5,
  // A trainee stepped out of a training hut, temple or fire hut; `role` says
  // which it became.
  kWarriorTrained = 6,
  // A preacher talked someone round. As with a death, `tribe` is the side it
  // happened to (the tribe they left) and `source_tribe` the side that did it
  // (the preacher's, which they joined); `source_id` the preacher, `role` what
  // the convert is; the direction is theirs and the origin the preacher's.
  kConverted = 7,
  // A firewarrior or a guard tower shot: `tribe` is the tribe of the one hit,
  // `source_tribe` the shooter's; `source_id` the firewarrior, or -1 for a
  // tower; `kind` the damage kind (ranged, or building for a tower), `role`
  // the shooter's role (or the garrison's), `amount` the damage. The origin
  // is the shooter, the direction the one hit. Drawn as a bolt, simulated as
  // a hit there and then.
  kBolt = 8,
  // A boat yard launched a boat: `tribe` its owner, `kind` the Vehicle, the
  // direction the boat and the origin the yard.
  kBoatLaunched = 9,
  // A boat cast off from its mooring: `value` is how many are aboard.
  kBoatSailed = 10,
  // A boat put its passengers ashore, at its landing or where it was
  // beached: the direction is where they stepped off, the origin the boat,
  // `value` how many.
  kBoatLanded = 11,
  // A boat sank with `value` aboard, each also reported as a death;
  // `source_tribe` is whoever struck it last.
  kBoatSunk = 12,
};

// Packed floats for the snapshot ABI. Directions are unit vectors; amount is
// wood for a tree and angular radius for a spell. Source ids are dense indices
// at the time of the hit and may shift when followers are removed. The
// origin is a second unit direction, for events between two places (a bolt,
// a conversion); zero otherwise.
struct StepEvent {
  float type = 0;
  float tribe = -1;
  float source_tribe = -1;
  float source_id = -1;
  float kind = -1;
  float role = -1;
  float shaman = 0;
  float x = 0;
  float y = 0;
  float z = 0;
  float amount = 0;
  float value = 0;
  float ox = 0;
  float oy = 0;
  float oz = 0;
};
// Floats per event in core_events().
constexpr std::int32_t kStepEventFloats = 15;
static_assert(sizeof(StepEvent) == kStepEventFloats * sizeof(float), "event ABI must be packed");

inline StepEvent make_event(EventType type, std::int32_t tribe, const double* direction) {
  StepEvent event;
  event.type = static_cast<float>(type);
  event.tribe = static_cast<float>(tribe);
  event.x = static_cast<float>(direction[0]);
  event.y = static_cast<float>(direction[1]);
  event.z = static_cast<float>(direction[2]);
  return event;
}

inline void set_origin(StepEvent& event, const double* direction) {
  event.ox = static_cast<float>(direction[0]);
  event.oy = static_cast<float>(direction[1]);
  event.oz = static_cast<float>(direction[2]);
}

class StepEvents {
 public:
  void begin() {
    count_ = pending_count_;
    for (std::int32_t i = 0; i < count_; ++i) {
      events_[static_cast<std::size_t>(i)] = pending_[static_cast<std::size_t>(i)];
    }
    pending_count_ = 0;
    active_ = true;
  }
  void end() { active_ = false; }
  void clear() {
    count_ = 0;
    pending_count_ = 0;
    active_ = false;
  }
  void add(const StepEvent& event) {
    auto& count = active_ ? count_ : pending_count_;
    auto& buffer = active_ ? events_ : pending_;
    if (count < kMaxStepEvents) {
      buffer[static_cast<std::size_t>(count++)] = event;
    }
  }
  std::int32_t count() const { return count_; }
  const StepEvent* data() const { return events_.data(); }

  // The events commands have left for the next step, in a snapshot and back.
  // The last step's are not saved: they were for whoever watched it run.
  void save(Writer& out) const;
  void load(Reader& in);

 private:
  std::array<StepEvent, kMaxStepEvents> events_{};
  std::array<StepEvent, kMaxStepEvents> pending_{};
  std::int32_t count_ = 0;
  std::int32_t pending_count_ = 0;
  bool active_ = false;
};

}  // namespace inkulous
