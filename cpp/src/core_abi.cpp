// Thin shims between the flat C ABI and the C++ core. Keeping the boundary in
// a few files, one per domain, makes it obvious what TypeScript is allowed to
// touch. This file holds the world itself and the clock and determinism calls.

#include "1inkulous/core_abi.h"

#include "1inkulous/core.hpp"
#include "core_abi_internal.hpp"

#include <vector>

namespace inkulous {
namespace abi {

// One world per module, matching the single world a match is played on. It is
// created on first use and lives for the session; core_init only re-times it.
Simulation& simulation() {
  static Simulation instance{kDefaultStepMs};
  return instance;
}

// Shared output of the route calls. Debug traffic only: nothing reads it
// per frame.
std::vector<float>& route_points() {
  static std::vector<float> points;
  return points;
}

int write_route(const std::vector<NavPoint>& route) {
  std::vector<float>& points = route_points();
  points.resize(route.size() * 3);
  for (std::size_t i = 0; i < route.size(); ++i) {
    points[i * 3] = static_cast<float>(route[i].dir[0]);
    points[i * 3 + 1] = static_cast<float>(route[i].dir[1]);
    points[i * 3 + 2] = static_cast<float>(route[i].dir[2]);
  }
  return static_cast<int>(route.size());
}


}  // namespace abi
}  // namespace inkulous

namespace {

using inkulous::abi::simulation;
using inkulous::abi::write_route;
using inkulous::abi::route_points;

}  // namespace

extern "C" {

INKULOUS_EXPORT int core_version(void) { return inkulous::core_version(); }

INKULOUS_EXPORT int core_event_count(void) { return simulation().events().count(); }

INKULOUS_EXPORT const float* core_events(void) {
  return reinterpret_cast<const float*>(simulation().events().data());
}

INKULOUS_EXPORT const char* core_version_text(void) { return inkulous::core_version_string(); }

INKULOUS_EXPORT void core_init(double step_ms) { simulation().set_step_ms(step_ms); }

INKULOUS_EXPORT int core_tick(double delta_ms) {
  return static_cast<int>(simulation().advance(delta_ms));
}

INKULOUS_EXPORT double core_step_ms(void) { return simulation().step_ms(); }

INKULOUS_EXPORT double core_step_count(void) {
  return static_cast<double>(simulation().step_count());
}

INKULOUS_EXPORT double core_elapsed_ms(void) { return simulation().elapsed_ms(); }

INKULOUS_EXPORT double core_pending_ms(void) { return simulation().pending_ms(); }

INKULOUS_EXPORT void core_reset(void) { simulation().reset(); }

INKULOUS_EXPORT int core_steps(int count) {
  return static_cast<int>(simulation().run_steps(count));
}

INKULOUS_EXPORT double core_step_alpha(void) { return simulation().step_alpha(); }

// --- determinism ----------------------------------------------------------

INKULOUS_EXPORT void core_match_seed(int seed) {
  simulation().seed_match(static_cast<std::uint32_t>(seed));
}

INKULOUS_EXPORT int core_match_seed_value(void) {
  return static_cast<int>(simulation().random().seed());
}

INKULOUS_EXPORT int core_state_hash(void) { return static_cast<int>(simulation().state_hash()); }

INKULOUS_EXPORT int core_checkpoint_every(void) { return inkulous::kCheckpointEverySteps; }

INKULOUS_EXPORT int core_checkpoint_count(void) {
  return static_cast<int>(simulation().checkpoints().size());
}

INKULOUS_EXPORT double core_checkpoint_step(int index) {
  const auto& checkpoints = simulation().checkpoints();
  return index >= 0 && static_cast<std::size_t>(index) < checkpoints.size()
             ? static_cast<double>(checkpoints[static_cast<std::size_t>(index)].step)
             : 0.0;
}

INKULOUS_EXPORT int core_checkpoint_hash(int index) {
  const auto& checkpoints = simulation().checkpoints();
  return index >= 0 && static_cast<std::size_t>(index) < checkpoints.size()
             ? static_cast<int>(checkpoints[static_cast<std::size_t>(index)].hash)
             : 0;
}

}  // extern "C"
