// Which patches of the planet are drawn this frame, and at what level of
// detail, in two dispatches: every patch picks its level, then each one that can
// be seen takes room in the index lists it belongs in — the ground, the sea, the
// shadow map — and leaves a job for terrain_indices.wgsl to fill that room.
//
// The levels are a dispatch of their own because a patch has to know what its
// neighbours picked, seen or not, to meet them without a crack.

#include "lib/cull.wgsl"
#include "lib/patch.wgsl"

// QUAD_PIXELS in culling.ts.
const QUAD_PIXELS: f32 = 4.0;

const GROUND: u32 = 0u;
const SEA: u32 = 1u;
const SHADOW: u32 = 2u;

// One drawIndexedIndirect. The renderer resets it every frame.
struct Draw {
  indexCount: atomic<u32>,
  instanceCount: u32,
  firstIndex: u32,
  baseVertex: u32,
  firstInstance: u32,
}

@group(1) @binding(0) var<storage, read> patches: array<Patch>;
@group(1) @binding(1) var<storage, read_write> levels: array<u32>;
@group(1) @binding(2) var<storage, read_write> jobs: array<Job>;
@group(1) @binding(3) var<storage, read_write> draws: array<Draw, 3>;
// The index pass's dispatchWorkgroupsIndirect: a workgroup a job.
@group(1) @binding(4) var<storage, read_write> workgroups: array<atomic<u32>, 3>;

@compute @workgroup_size(64)
fn cs_levels(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&patches)) {
    return;
  }
  var level = 0u;
  if (culling()) {
    let quad = pixelsAcross(patches[id.x].centre, view.lens.w, patches[id.x].reach);
    while (level < u32(view.lens.z) && quad * f32(2u << level) <= QUAD_PIXELS) {
      level += 1u;
    }
  }
  levels[id.x] = level;
}

fn draw(list: u32, index: u32, level: u32, edges: u32) {
  let quads = (patches[index].width >> level) * (patches[index].height >> level);
  let at = atomicAdd(&draws[list].indexCount, quads * 6u);
  jobs[atomicAdd(&workgroups[0], 1u)] = Job(index, draws[list].firstIndex + at, level, edges);
}

@compute @workgroup_size(64)
fn cs_patches(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&patches)) {
    return;
  }
  let each = patches[id.x];
  if (cameraSees(each.centre, each.reach)) {
    let level = levels[id.x];
    let edges = levels[each.neighbours.x] | (levels[each.neighbours.y] << 8u) |
      (levels[each.neighbours.z] << 16u) | (levels[each.neighbours.w] << 24u);
    draw(GROUND, id.x, level, edges);
    if ((each.flags & PATCH_WET) != 0u) {
      draw(SEA, id.x, level, edges);
    }
  }
  // The shadow map has the same detail everywhere, and it is fine enough to show
  // all of the planet's.
  if (sunSees(each.centre, each.reach)) {
    draw(SHADOW, id.x, 0u, 0u);
  }
}
