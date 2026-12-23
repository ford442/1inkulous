// Snapshots across the C ABI: the match as bytes in a buffer the core owns, for
// TypeScript to copy out of or into. See serialize.hpp.

#include <cstdint>
#include <vector>

#include "1inkulous/core.hpp"
#include "1inkulous/core_abi.h"
#include "core_abi_internal.hpp"

namespace {

using inkulous::abi::simulation;

std::vector<char>& snapshot_buffer() {
  static std::vector<char> buffer;
  return buffer;
}

}  // namespace

extern "C" {

INKULOUS_EXPORT int core_snapshot_size(void) {
  return static_cast<int>(simulation().snapshot_size());
}

INKULOUS_EXPORT char* core_snapshot_buffer(int size) {
  std::vector<char>& buffer = snapshot_buffer();
  // A fresh one each time: a big world's snapshot is not kept for a small one.
  buffer = std::vector<char>(size > 0 ? static_cast<std::size_t>(size) : 0);
  return buffer.empty() ? nullptr : buffer.data();
}

INKULOUS_EXPORT int core_snapshot_write(char* out) {
  return out == nullptr
             ? 0
             : static_cast<int>(simulation().save_snapshot(reinterpret_cast<std::uint8_t*>(out)));
}

INKULOUS_EXPORT int core_snapshot_read(const char* data, int size) {
  const std::size_t bytes = data != nullptr && size > 0 ? static_cast<std::size_t>(size) : 0;
  return static_cast<int>(
      simulation().load_snapshot(reinterpret_cast<const std::uint8_t*>(data), bytes));
}

}  // extern "C"
