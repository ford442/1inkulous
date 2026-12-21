#pragma once

// Private to the tribe AI translation units (tribe_ai.cpp, tribe_ai_*.cpp):
// the vector and clamping helpers they share. Not part of the core's interface.

#include <cmath>
#include <cstdint>

#include "1inkulous/nav.hpp"

namespace inkulous {
namespace detail {


inline double dot3(const double a[3], const double b[3]) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

inline bool normalize3(double v[3]) {
  const double length = std::sqrt(dot3(v, v));
  if (!(length > 1e-12)) {
    return false;
  }
  v[0] /= length;
  v[1] /= length;
  v[2] /= length;
  return true;
}

inline double angle_between(const double a[3], const double b[3]) {
  const double d = dot3(a, b) / std::sqrt(dot3(a, a) * dot3(b, b));
  return std::acos(d < -1.0 ? -1.0 : d > 1.0 ? 1.0 : d);
}

inline void node_dir(const NavGrid& grid, std::int32_t node, double out[3]) {
  const float* d = grid.direction(node);
  out[0] = d[0];
  out[1] = d[1];
  out[2] = d[2];
  normalize3(out);
}

inline std::int32_t clamp_int(std::int32_t value, std::int32_t low, std::int32_t high) {
  return value < low ? low : value > high ? high : value;
}

}  // namespace detail
}  // namespace inkulous
