#pragma once

#include <array>
#include <cstdint>

namespace inkulous {

constexpr std::int32_t kMaxStepEvents = 64;

enum class EventType : std::int32_t {
  kDeath = 1,
  kBirth = 2,
  kTreeFelled = 3,
  kSpellLanded = 4,
  kHutPlaced = 5,
  kWarriorTrained = 6,
};

// Packed floats for the snapshot ABI. Directions are unit vectors; amount is
// wood for a tree and angular radius for a spell. Source ids are dense indices
// at the time of the hit and may shift when followers are removed.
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
};
static_assert(sizeof(StepEvent) == 12 * sizeof(float), "event ABI must be packed");

inline StepEvent make_event(EventType type, std::int32_t tribe, const double* direction) {
  StepEvent event;
  event.type = static_cast<float>(type);
  event.tribe = static_cast<float>(tribe);
  event.x = static_cast<float>(direction[0]);
  event.y = static_cast<float>(direction[1]);
  event.z = static_cast<float>(direction[2]);
  return event;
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

 private:
  std::array<StepEvent, kMaxStepEvents> events_{};
  std::array<StepEvent, kMaxStepEvents> pending_{};
  std::int32_t count_ = 0;
  std::int32_t pending_count_ = 0;
  bool active_ = false;
};

}  // namespace inkulous
