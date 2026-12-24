// Followers are drawn instanced: the core keeps a packed instance buffer in
// linear memory, the renderer uploads it whole, the GPU picks the rows that can
// be seen (cull_instances.wgsl) and this vertex shader turns each of those into
// a frame on the sphere. Whether there are five units or a thousand, it stays a
// draw for the near ones and a draw for the far.
//
// Each instance carries two poses: the one the last fixed step left, and the
// one it began from. The simulation steps at 20Hz; the display may run at 144.
// So each frame draws every follower between the two, `cameraPos.w` of the
// way (the clock's leftover over the step length), and a walker glides rather
// than jumping once a step and standing still between.
//
// With FOLLOWER_VAT, the pose comes from a vertex-animation texture instead of
// the vertex buffer: `textureLoad` at (vertex_index, row) for the clip the
// flags pick, a frame from the render clock and the instance's own offset,
// blended with the next. Nothing about it is in the simulation or the
// instance buffer: the clip is a function of flags the core already writes
// (walking, role, casting) and of three bits the renderer adds itself.

#include "lib/lighting.wgsl"
#include "lib/instances.wgsl"
#include "lib/pose.wgsl"
#include "lib/surface.wgsl"

const FLAG_SELECTED: u32 = 1u;
const FLAG_SHAMAN: u32 = 4u;
// kFlagCasting in followers.hpp: a shaman standing to cast.
const FLAG_CASTING: u32 = 64u;
const FLAG_WALKING: u32 = 2u;
// Added by the renderer, never the core (they sit far above anything it sets):
// a brave at a tree being felled, a warrior with an enemy in reach, and a
// ghost of someone just dead, whose age in 64ths of a second rides above them.
const FLAG_CHOPPING: u32 = 1048576u;
const FLAG_FIGHTING: u32 = 2097152u;
const FLAG_DYING: u32 = 4194304u;
const AGE_SHIFT: u32 = 8u;
const AGE_MASK: u32 = 127u;
const AGE_TICKS: f32 = 64.0;
// The role sits above the flags: kRoleShift / kRoleMask in followers.hpp.
const ROLE_SHIFT: u32 = 3u;
const ROLE_MASK: u32 = 7u;
const ROLE_WARRIOR: u32 = 1u;
const ROLE_PREACHER: u32 = 2u;
const ROLE_FIREWARRIOR: u32 = 3u;
const PART_RING: f32 = 1.0;
const PART_BAND: f32 = 2.0;
const PART_CLUB: f32 = 3.0;

#ifdef FOLLOWER_VAT
// The clips, in the order src/assets/vat.ts names them.
const CLIP_IDLE: u32 = 0u;
const CLIP_WALK: u32 = 1u;
const CLIP_CHOP: u32 = 2u;
const CLIP_PRAY: u32 = 3u;
const CLIP_FIGHT: u32 = 4u;
const CLIP_DEATH: u32 = 5u;

@group(1) @binding(1) var vatTexture: texture_2d<f32>;
struct VatTable {
  // Per clip: x first frame, y frames, z frames per second, w 1 if it loops.
  clips: array<vec4f, 8>,
  // x animated vertices, y the follower's height in world units.
  info: vec4f,
}
@group(1) @binding(2) var<uniform> vat: VatTable;

fn instanceHash(n: u32) -> u32 {
  var x = n;
  x ^= x >> 16u;
  x *= 0x7feb352du;
  x ^= x >> 15u;
  x *= 0x846ca68bu;
  x ^= x >> 16u;
  return x;
}

// What a follower is doing, from what the core already says about it.
fn pickClip(flags: u32) -> u32 {
  if ((flags & FLAG_DYING) != 0u) { return CLIP_DEATH; }
  // A shaman standing to cast, or a preacher channelling: both pray.
  if ((flags & FLAG_CASTING) != 0u) { return CLIP_PRAY; }
  if ((flags & FLAG_WALKING) != 0u) { return CLIP_WALK; }
  if ((flags & FLAG_FIGHTING) != 0u) { return CLIP_FIGHT; }
  if ((flags & FLAG_CHOPPING) != 0u) { return CLIP_CHOP; }
  return CLIP_IDLE;
}

struct Pose {
  position: vec3f,
  normal: vec3f,
}

fn animatedPose(vertex: u32, flags: u32, instance: u32) -> Pose {
  let clip = vat.clips[pickClip(flags)];
  let frames = clip.y;
  var t: f32;
  if ((flags & FLAG_DYING) != 0u) {
    // A ghost starts its fall at zero, however long ago the follower died.
    t = f32((flags >> AGE_SHIFT) & AGE_MASK) / AGE_TICKS * clip.z;
  } else {
    // The render clock, and a phase of the follower's own so a crowd does not
    // march in step. Instance order is only stable while no one dies, which
    // costs a hop in the walk, once, for a follower after the gap.
    let phase = f32(instanceHash(instance) & 1023u) / 1024.0;
    t = frame.sunColor.w * clip.z + phase * frames;
  }
  var a: u32;
  var b: u32;
  var blend: f32;
  if (clip.w > 0.5) {
    let wrapped = t - floor(t / frames) * frames;
    a = u32(floor(wrapped));
    b = (a + 1u) % u32(frames);
    blend = fract(wrapped);
  } else {
    let held = clamp(t, 0.0, frames - 1.0);
    a = u32(floor(held));
    b = min(a + 1u, u32(frames) - 1u);
    blend = fract(held);
  }
  // Two rows a frame: positions, then normals.
  let rowA = (u32(clip.x) + a) * 2u;
  let rowB = (u32(clip.x) + b) * 2u;
  var pose: Pose;
  pose.position = mix(
    textureLoad(vatTexture, vec2u(vertex, rowA), 0).xyz,
    textureLoad(vatTexture, vec2u(vertex, rowB), 0).xyz,
    blend) * vat.info.y;
  pose.normal = normalize(mix(
    textureLoad(vatTexture, vec2u(vertex, rowA + 1u), 0).xyz,
    textureLoad(vatTexture, vec2u(vertex, rowB + 1u), 0).xyz,
    blend));
  return pose;
}
#endif

struct VertexOutput {
  @builtin(position) clipPosition: vec4f,
  @location(0) worldPosition: vec3f,
  @location(1) worldNormal: vec3f,
  // Per-instance, so interpolating them would only risk rounding an exact
  // comparison in the fragment stage.
  @location(2) @interpolate(flat) tint: vec3f,
  @location(3) @interpolate(flat) selected: f32,
  @location(4) @interpolate(flat) part: f32,
}

@vertex
fn vs_main(
  @location(0) position: vec3f,
  @location(1) normal: vec3f,
  @location(2) part: f32,
  @location(3) row: u32,
  @builtin(vertex_index) vertexIndex: u32,
) -> VertexOutput {
  var output: VertexOutput;

  // Straight from the core's instance buffer.
  let currentPosition = rowVec3(row, 0u);
  let currentHeading = rowVec3(row, 3u);
  let instanceTribe = rowFloat(row, 6u);
  let instanceFlags = rowFloat(row, 7u);
  let previousPosition = rowVec3(row, PREVIOUS);
  let previousHeading = rowVec3(row, PREVIOUS + 3u);

  let alpha = clamp(frame.cameraPos.w, 0.0, 1.0);
  let instancePosition = interpolatePosition(previousPosition, currentPosition, alpha);
  let instanceHeading = interpolateHeading(previousHeading, currentHeading, alpha);

  let flags = u32(instanceFlags);
  let selected = f32((flags & FLAG_SELECTED) != 0u);
  let shaman = f32((flags & FLAG_SHAMAN) != 0u);
  let casting = f32((flags & FLAG_CASTING) != 0u);
  let role = (flags >> ROLE_SHIFT) & ROLE_MASK;
  let warrior = f32(role == ROLE_WARRIOR);
  let preacher = f32(role == ROLE_PREACHER);
  let firewarrior = f32(role == ROLE_FIREWARRIOR);
  // Every role but the brave wears the band; only those who fight up close or
  // shoot carry the club (the firewarrior's is a burning staff).
  let banded = warrior + preacher + firewarrior;
  let armed = warrior + firewarrior;

  // The selection ring only exists while the follower is selected, the band
  // only on a trained role, the club only on a warrior or firewarrior.
  // Collapsing their triangles to a point costs one vertex shader invocation
  // and rasterises nothing — cheaper than a second pipeline or a discard in
  // the fragment stage.
  if ((part == PART_RING && selected < 0.5) || (part == PART_BAND && banded < 0.5) ||
      (part == PART_CLUB && armed < 0.5)) {
    output.clipPosition = frame.viewProj * vec4f(instancePosition, 1.0);
    output.worldPosition = instancePosition;
    output.worldNormal = vec3f(0.0, 1.0, 0.0);
    output.tint = vec3f(0.0);
    output.selected = 0.0;
    output.part = part;
    return output;
  }

  // Stand the model up on the sphere: y out of the surface, z along the heading.
  let basis = surfaceFrame(instancePosition, instanceHeading);

  // The shaman is the same pawn, taller and a little broader, so she reads
  // apart from her people at any zoom. Normals are left alone: the stretch is
  // mild enough that the faceting still lights right.
  // A warrior is a shade stockier as well as armed, so the two still read
  // apart when the club is edge-on to the camera.
  // A preacher is tall and slight, a robed silhouette with no club; a
  // firewarrior between brave and warrior, with a glowing staff.
  let girth = mix(1.0 + 0.12 * warrior + 0.06 * firewarrior - 0.06 * preacher, 1.25, shaman);
  // The ring widens with her but stays on the ground.
  let stature = select(mix(1.0 + 0.22 * preacher, 1.7, shaman), 1.0, part == PART_RING);
  var local = position;
  var localNormal = normal;
#ifdef FOLLOWER_VAT
  // The selection ring is appended after the animated vertices and stays put.
  if (vertexIndex < u32(vat.info.x)) {
    let pose = animatedPose(vertexIndex, flags, row);
    local = pose.position;
    localNormal = pose.normal;
  }
#endif
  let scaled = vec3f(local.x * girth, local.y * stature, local.z * girth);
  let world = instancePosition + toWorld(basis, scaled);
  let worldNormal = toWorld(basis, localNormal);

  output.clipPosition = frame.viewProj * vec4f(world, 1.0);
  output.worldPosition = world;
  output.worldNormal = worldNormal;
  // A pale robe over the tribe colour: still her tribe's, plainly not a brave.
  // A warrior's band is bone white and the club dark wood, whatever the tribe.
  var tint = mix(tribeColor(instanceTribe), vec3f(0.96, 0.92, 1.0), 0.45 * shaman);
  // A preacher's robe is darkened to violet, a firewarrior's to ember: a
  // shift, not a new colour, so the tribe still reads first.
  tint = mix(tint, vec3f(0.36, 0.22, 0.52), 0.4 * preacher);
  tint = mix(tint, vec3f(0.78, 0.26, 0.08), 0.35 * firewarrior);
  // Casting, her robe takes the gold of the disc pulsing where it will land.
  tint = mix(tint, vec3f(1.0, 0.82, 0.38), 0.6 * casting);
  if (part == PART_BAND) {
    // Bone for a warrior, gold for a preacher, soot for a firewarrior.
    tint = vec3f(0.95, 0.92, 0.84);
    tint = mix(tint, vec3f(0.96, 0.78, 0.30), preacher);
    tint = mix(tint, vec3f(0.18, 0.14, 0.12), firewarrior);
  } else if (part == PART_CLUB) {
    tint = mix(vec3f(0.30, 0.19, 0.10), vec3f(1.0, 0.48, 0.12), firewarrior);
  }
  output.tint = tint;
  output.selected = selected;
  output.part = part;
  return output;
}

@fragment
fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  let normal = normalize(input.worldNormal);

  if (input.part == PART_RING) {
    // Flat, bright and unlit, so a selection reads at a glance against any
    // terrain colour underneath it, by day or night.
    return vec4f(mix(input.tint, vec3f(1.0), 0.65), 1.0);
  }

  // Selected followers are lifted towards white so they stand out from their
  // tribe-mates without changing the tribe colour's meaning.
  let albedo = mix(input.tint, mix(input.tint, vec3f(1.0), 0.45), input.selected);

  var color = litSurface(albedo, normal, input.worldPosition, vec2f(32.0, 0.12));
  // A rim keeps a follower legible against terrain of a similar tone when the
  // camera is pulled back and the unit is only a few pixels across.
  color += albedo * rimLight(normal, input.worldPosition, 2.5) * (0.18 + 0.5 * input.selected);
  return vec4f(color, 1.0);
}
