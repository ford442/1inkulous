// The index lists of the patches cull_terrain.wgsl chose: a workgroup a patch,
// an invocation a quad. The triangles are the mesh's own (createPlanetMesh), in
// the same order of corners, so a patch at full detail draws to the same bits.
//
// Where the patch across an edge is coarser, this one's vertices along that edge
// slide back to the last one the neighbour also has. The triangles between
// collapse, and both sides draw the same line.

#include "lib/patch.wgsl"

// Vertices in a row of a face.
override vertexStride: u32;

@group(0) @binding(0) var<storage, read> patches: array<Patch>;
@group(0) @binding(1) var<storage, read> jobs: array<Job>;
@group(0) @binding(2) var<storage, read_write> indices: array<u32>;

// The level across one edge: 0 for x = 0, then x = width, y = 0, y = height.
fn edgeLevel(edges: u32, edge: u32) -> u32 {
  return (edges >> (edge * 8u)) & 0xffu;
}

fn slide(along: u32, level: u32) -> u32 {
  return (along >> level) << level;
}

fn vertexAt(each: Patch, edges: u32, x: u32, y: u32) -> u32 {
  var column = x;
  var row = y;
  if (x == 0u) {
    row = slide(y, edgeLevel(edges, 0u));
  } else if (x == each.width) {
    row = slide(y, edgeLevel(edges, 1u));
  }
  if (y == 0u) {
    column = slide(x, edgeLevel(edges, 2u));
  } else if (y == each.height) {
    column = slide(x, edgeLevel(edges, 3u));
  }
  return each.origin + row * vertexStride + column;
}

// PATCH_QUADS squared.
@compute @workgroup_size(64)
fn cs_indices(
  @builtin(workgroup_id) group: vec3u,
  @builtin(local_invocation_index) quad: u32,
) {
  let job = jobs[group.x];
  let each = patches[job.patchIndex];
  let columns = each.width >> job.level;
  let rows = each.height >> job.level;
  if (quad >= columns * rows) {
    return;
  }
  let step = 1u << job.level;
  let x = (quad % columns) * step;
  let y = (quad / columns) * step;
  let i0 = vertexAt(each, job.edges, x, y);
  let i1 = vertexAt(each, job.edges, x + step, y);
  let i2 = vertexAt(each, job.edges, x, y + step);
  let i3 = vertexAt(each, job.edges, x + step, y + step);
  let at = job.first + quad * 6u;
  // The second and third corners trade places on a face that winds the other way.
  let second = 1u + (each.flags & PATCH_FLIPPED);
  let third = 3u - second;
  indices[at] = i0;
  indices[at + second] = i2;
  indices[at + third] = i1;
  indices[at + 3u] = i1;
  indices[at + 3u + second] = i2;
  indices[at + 3u + third] = i3;
}
