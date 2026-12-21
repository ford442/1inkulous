#pragma once

// Private to the ABI translation units (core_abi.cpp, core_abi_*.cpp): the
// export annotation and the world every shim reaches. Not part of the ABI.

#include <vector>

#include "1inkulous/core.hpp"

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define INKULOUS_EXPORT EMSCRIPTEN_KEEPALIVE
#else
// Native builds (unit tests, tooling) need no export annotation.
#define INKULOUS_EXPORT
#endif

namespace inkulous {
namespace abi {

// The one world per module (see core_abi.cpp).
Simulation& simulation();

// Backing store of core_route_points.
std::vector<float>& route_points();

// Copies a route into the buffer behind core_route_points and returns its
// length in points.
int write_route(const std::vector<NavPoint>& route);

}  // namespace abi
}  // namespace inkulous
