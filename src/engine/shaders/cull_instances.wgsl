// Which followers, trees, huts and boats are drawn this frame: every row of the
// instance buffer is tested against the camera and the sun, and the numbers of
// those that are seen are listed for the draws they belong in, which are
// indirect and draw what they are told is there.
//
// It takes two dispatches to keep the lists in the order of the rows. One would
// do if each row took the next free place, but then whichever thread came first
// would be drawn first, and two followers standing on the same spot would swap
// places from frame to frame. So the first dispatch leaves a bit for each row,
// and the second counts the bits before its own.

#include "lib/cull.wgsl"
#include "lib/pose.wgsl"

// FAR_PIXELS in culling.ts.
const FAR_PIXELS: f32 = 6.0;
const KINDS: u32 = 4u;
const NONE: u32 = 0xffffffffu;

// KIND_WORDS in instances.ts mirrors this.
struct Kind {
  // Where its rows start and how long each is, in floats.
  firstFloat: u32,
  rowFloats: u32,
  // How many there are, and how many rows of other kinds come before.
  count: u32,
  before: u32,
  // Fields of a row, or NONE: the position the step began from, and the size the
  // mesh is scaled by.
  previous: u32,
  scale: u32,
  // Its three draws, and its three lists of `capacity` row numbers: the shadow
  // map, then the camera's near and far.
  firstDraw: u32,
  firstVisible: u32,
  capacity: u32,
  // Whether it has a far mesh.
  hasFar: u32,
  // How far any of it gets from its position, and how tall it stands.
  reach: f32,
  height: f32,
}

struct Draw {
  indexCount: u32,
  instanceCount: atomic<u32>,
  firstIndex: u32,
  baseVertex: u32,
  firstInstance: u32,
}

@group(1) @binding(0) var<storage, read> instances: array<f32>;
@group(1) @binding(1) var<uniform> kinds: array<Kind, KINDS>;
@group(1) @binding(2) var<storage, read_write> draws: array<Draw>;
@group(1) @binding(3) var<storage, read_write> visible: array<u32>;
// A bit for every row of every kind, for each list in turn.
@group(1) @binding(4) var<storage, read_write> seen: array<u32>;

const SHADOW: u32 = 0u;
const NEAR: u32 = 1u;
const FAR: u32 = 2u;
const LISTS: u32 = 3u;

fn kindOf(id: u32) -> u32 {
  var k = 0u;
  while (k < KINDS && id >= kinds[k].before + kinds[k].count) {
    k += 1u;
  }
  return k;
}

fn positionAt(at: u32) -> vec3f {
  return vec3f(instances[at], instances[at + 1u], instances[at + 2u]);
}

// This workgroup's 64 rows: two words of bits for each list.
var<workgroup> bits: array<atomic<u32>, 6>;

@compute @workgroup_size(64)
fn cs_test(
  @builtin(global_invocation_id) id: vec3u,
  @builtin(workgroup_id) group: vec3u,
  @builtin(local_invocation_index) local: u32,
) {
  let k = kindOf(id.x);
  if (k < KINDS) {
    let kind = kinds[k];
    let at = kind.firstFloat + (id.x - kind.before) * kind.rowFloats;

    // Where it is drawn, between its two poses.
    var position = positionAt(at);
    if (kind.previous != NONE) {
      position = interpolatePosition(positionAt(at + kind.previous), position, clamp(view.eye.w, 0.0, 1.0));
    }
    var scale = 1.0;
    if (kind.scale != NONE) {
      scale = instances[at + kind.scale];
    }

    let word = local / 32u;
    let bit = 1u << (local % 32u);
    if (sunSees(position, kind.reach * scale)) {
      atomicOr(&bits[SHADOW * 2u + word], bit);
    }
    if (cameraSees(position, kind.reach * scale)) {
      let small = kind.hasFar != 0u && culling() && pixelsAcross(position, kind.height * scale, 0.0) < FAR_PIXELS;
      atomicOr(&bits[select(NEAR, FAR, small) * 2u + word], bit);
    }
  }
  workgroupBarrier();
  if (local < 6u) {
    let list = local / 2u;
    seen[list * (arrayLength(&seen) / LISTS) + group.x * 2u + local % 2u] = atomicLoad(&bits[local]);
  }
}

@compute @workgroup_size(64)
fn cs_list(@builtin(global_invocation_id) id: vec3u) {
  let k = kindOf(id.x);
  if (k == KINDS) {
    return;
  }
  let kind = kinds[k];
  let word = id.x / 32u;
  let below = (1u << (id.x % 32u)) - 1u;
  let start = kind.before / 32u;
  for (var list = 0u; list < LISTS; list += 1u) {
    let first = list * (arrayLength(&seen) / LISTS);
    if ((seen[first + word] & (below + 1u)) == 0u) {
      continue;
    }
    // Its place is how many of its kind are seen before it.
    var slot = 0u;
    for (var w = start; w <= word; w += 1u) {
      var before = seen[first + w];
      if (w == start) {
        before &= ~((1u << (kind.before % 32u)) - 1u);
      }
      if (w == word) {
        before &= below;
      }
      slot += countOneBits(before);
    }
    visible[kind.firstVisible + list * kind.capacity + slot] = id.x - kind.before;
    atomicAdd(&draws[kind.firstDraw + list].instanceCount, 1u);
  }
}
