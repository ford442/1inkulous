// Boats, the way followers are drawn: one placeholder mesh, one instance per
// boat in sight straight out of the core's buffer, each boat between the
// pose the last fixed step began from and the one it left. The core keeps a
// boat at sea level; it is drawn on the water's surface, riding a slow swell,
// its sail in the tribe's colour.

#include "lib/lighting.wgsl"
#include "lib/instances.wgsl"
#include "lib/pose.wgsl"
#include "lib/surface.wgsl"

const PART_RING: f32 = 1.0;
const PART_SAIL: f32 = 2.0;
const PART_MAST: f32 = 3.0;
// The instance's state float: BoatState in boats.hpp, plus SELECTED when the
// player has it picked (src/game/boats.ts adds it to its copy).
const STATE_BEACHED: f32 = 3.0;
const SELECTED: f32 = 16.0;

struct VertexOutput {
  @builtin(position) clipPosition: vec4f,
  @location(0) worldPosition: vec3f,
  @location(1) worldNormal: vec3f,
  @location(2) @interpolate(flat) tint: vec3f,
  @location(3) @interpolate(flat) part: f32,
  @location(4) @interpolate(flat) selected: f32,
}

@vertex
fn vs_main(
  @location(0) position: vec3f,
  @location(1) normal: vec3f,
  @location(2) part: f32,
  @location(3) row: u32,
) -> VertexOutput {
  var output: VertexOutput;

  // Straight from the core's boat buffer: BOAT_INSTANCE in src/sim/boat.ts.
  let currentPosition = rowVec3(row, 0u);
  let currentHeading = rowVec3(row, 3u);
  let instanceTribe = rowFloat(row, 6u);
  let instanceState = rowFloat(row, 7u);
  let previousPosition = rowVec3(row, PREVIOUS);
  let previousHeading = rowVec3(row, PREVIOUS + 3u);
  let instanceHealth = rowFloat(row, 15u);

  let alpha = clamp(frame.cameraPos.w, 0.0, 1.0);
  let at = interpolatePosition(previousPosition, currentPosition, alpha);
  let heading = interpolateHeading(previousHeading, currentHeading, alpha);

  let selected = f32(instanceState >= SELECTED);
  let state = instanceState - SELECTED * selected;
  let beached = f32(state >= STATE_BEACHED);

  // Afloat on the drawn water, which may sit a hair off sea level; a beached
  // boat stays where the core put it, on the ground that came up under it.
  let up = normalize(at);
  let surface = select(frame.world.w, length(at), beached > 0.5 || frame.world.w <= 0.0);
  // A slow roll and pitch, out of step from boat to boat; none ashore.
  let t = frame.sunColor.w + dot(up, vec3f(13.1, 7.7, 3.3));
  let roll = 0.06 * sin(t * 1.3) * (1.0 - beached);
  let pitch = 0.035 * sin(t * 0.9 + 1.0) * (1.0 - beached);
  let bob = 0.004 * frame.params.x * sin(t * 1.7) * (1.0 - beached);

  // The ring lies flat on the water whatever the swell does.
  if (part == PART_RING && selected < 0.5) {
    output.clipPosition = frame.viewProj * vec4f(at, 1.0);
    output.worldPosition = at;
    output.worldNormal = up;
    output.tint = vec3f(0.0);
    output.part = part;
    output.selected = 0.0;
    return output;
  }
  var local = position;
  var n = normal;
  if (part != PART_RING) {
    // Roll about the keel (z), then pitch about the beam (x).
    let cr = cos(roll);
    let sr = sin(roll);
    local = vec3f(local.x * cr - local.y * sr, local.x * sr + local.y * cr, local.z);
    n = vec3f(n.x * cr - n.y * sr, n.x * sr + n.y * cr, n.z);
    let cp = cos(pitch);
    let sp = sin(pitch);
    local = vec3f(local.x, local.y * cp - local.z * sp, local.y * sp + local.z * cp);
    n = vec3f(n.x, n.y * cp - n.z * sp, n.y * sp + n.z * cp);
  }

  let centre = up * (surface + bob);
  let basis = surfaceFrame(centre, heading);
  let world = centre + toWorld(basis, local);

  output.clipPosition = frame.viewProj * vec4f(world, 1.0);
  output.worldPosition = world;
  output.worldNormal = toWorld(basis, n);
  // Weathered planks, darker as the boat takes damage; the sail the tribe's,
  // the mast dark wood.
  let health = clamp(instanceHealth, 0.0, 1.0);
  var tint = mix(vec3f(0.22, 0.14, 0.08), vec3f(0.46, 0.31, 0.17), health);
  if (part == PART_SAIL) {
    tint = mix(tribeColor(instanceTribe), vec3f(0.95, 0.92, 0.84), 0.25);
  } else if (part == PART_MAST) {
    tint = vec3f(0.26, 0.17, 0.09);
  } else if (part == PART_RING) {
    tint = tribeColor(instanceTribe);
  }
  output.tint = tint;
  output.part = part;
  output.selected = selected;
  return output;
}

@fragment
fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  let normal = normalize(input.worldNormal);
  if (input.part == PART_RING) {
    // Flat and bright, like a follower's, so it reads against the water.
    return vec4f(mix(input.tint, vec3f(1.0), 0.65), 1.0);
  }
  let albedo = mix(input.tint, mix(input.tint, vec3f(1.0), 0.35), input.selected);
  var color = litSurface(albedo, normal, input.worldPosition, vec2f(16.0, 0.08));
  color += albedo * rimLight(normal, input.worldPosition, 2.5) * (0.15 + 0.4 * input.selected);
  return vec4f(color, 1.0);
}
