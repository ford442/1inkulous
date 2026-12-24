// A square patch of the planet's grid, and what the culling pass asks the index
// pass to write of it. src/engine/mesh/patches.ts fills the patches in.

// PATCH_WORDS in patches.ts mirrors this.
struct Patch {
  // A sphere round its ground and the sea over it.
  centre: vec3f,
  reach: f32,
  // The patches across x = 0, x = width, y = 0 and y = height.
  neighbours: vec4u,
  // Its first vertex, and its size in quads.
  origin: u32,
  width: u32,
  height: u32,
  flags: u32,
}

const PATCH_FLIPPED: u32 = 1u;
const PATCH_WET: u32 = 2u;

// One patch to be written into one list of indices.
struct Job {
  patchIndex: u32,
  // Where its indices go.
  first: u32,
  // Level n draws every 2^n th row and column.
  level: u32,
  // The level across each edge, a byte each, in the order of `neighbours`.
  edges: u32,
}
