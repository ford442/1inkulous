// Huts, the same way as followers: one placeholder mesh, one instance per hut
// in sight, straight out of the core's buffer. The build ghost is one more row
// on the end, drawn by a second, blended pipeline over the same shader.

#include "lib/lighting.wgsl"
#include "lib/instances.wgsl"
#include "lib/surface.wgsl"

const PART_DOOR: f32 = 1.0;
const PART_ROOF: f32 = 2.0;
// HutKind in huts.hpp.
const KIND_TRAINING: u32 = 1u;
const KIND_TEMPLE: u32 = 2u;
const KIND_FIRE_HUT: u32 = 3u;
const KIND_TOWER: u32 = 4u;
const KIND_BOAT_YARD: u32 = 5u;

// What each kind looks like, so they read apart from orbit with one mesh:
// how wide and how tall the mesh is drawn, the walls, the bare roof, and how
// much of its tribe's colour a claimed roof takes.
struct KindLook {
  width: f32,
  height: f32,
  walls: vec3f,
  roof: vec3f,
  claim: f32,
}

fn kindLook(kind: u32) -> KindLook {
  switch kind {
    // A training hut: taller and narrower, dark timber under slate.
    case KIND_TRAINING: {
      return KindLook(0.9, 1.45, vec3f(0.30, 0.21, 0.14), vec3f(0.30, 0.31, 0.34), 0.7);
    }
    // A temple: broad and pale, a gold roof.
    case KIND_TEMPLE: {
      return KindLook(1.12, 1.25, vec3f(0.80, 0.76, 0.68), vec3f(0.80, 0.64, 0.26), 0.5);
    }
    // A fire hut: charred walls under an ember roof.
    case KIND_FIRE_HUT: {
      return KindLook(1.0, 1.15, vec3f(0.24, 0.16, 0.12), vec3f(0.62, 0.24, 0.10), 0.5);
    }
    // A guard tower: a thin stone spire, the tallest thing in a village.
    case KIND_TOWER: {
      return KindLook(0.6, 2.1, vec3f(0.50, 0.49, 0.47), vec3f(0.26, 0.27, 0.30), 0.75);
    }
    // A boat yard: a long low shed of weathered planks under a tarred roof.
    case KIND_BOAT_YARD: {
      return KindLook(1.3, 0.8, vec3f(0.46, 0.33, 0.20), vec3f(0.16, 0.14, 0.13), 0.6);
    }
    // A dwelling: mud walls and straw thatch.
    default: {
      return KindLook(1.0, 1.0, vec3f(0.56, 0.42, 0.28), vec3f(0.66, 0.55, 0.30), 0.55);
    }
  }
}

struct VertexOutput {
  @builtin(position) clipPosition: vec4f,
  @location(0) worldPosition: vec3f,
  @location(1) worldNormal: vec3f,
  @location(2) @interpolate(flat) tribe: f32,
  // Occupants, or a negative ghost code: -1 a good site, -2 a bad one.
  @location(3) @interpolate(flat) occupants: f32,
  @location(4) @interpolate(flat) part: f32,
  @location(5) @interpolate(flat) kind: u32,
}

@vertex
fn vs_main(
  @location(0) position: vec3f,
  @location(1) normal: vec3f,
  @location(2) part: f32,
  @location(3) row: u32,
) -> VertexOutput {
  // Straight from the core's hut buffer.
  let instancePosition = rowVec3(row, 0u);
  let instanceHeading = rowVec3(row, 3u);
  let instanceTribe = rowFloat(row, 6u);
  let instanceOccupants = rowFloat(row, 7u);
  let instanceKind = rowFloat(row, 8u);

  let kind = u32(max(round(instanceKind), 0.0));
  let look = kindLook(kind);
  let basis = surfaceFrame(instancePosition, instanceHeading);

  // Every kind is the same mesh drawn to its own width and height, so each
  // has its own silhouette. The faceted normals are left alone: the stretch is
  // mild enough to light right.
  let shaped = vec3f(position.x * look.width, position.y * look.height, position.z * look.width);
  let world = instancePosition + toWorld(basis, shaped);

  var output: VertexOutput;
  output.clipPosition = frame.viewProj * vec4f(world, 1.0);
  output.worldPosition = world;
  output.worldNormal = toWorld(basis, normal);
  output.tribe = instanceTribe;
  output.occupants = instanceOccupants;
  output.part = part;
  output.kind = kind;
  return output;
}

@fragment
fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  let normal = normalize(input.worldNormal);

  if (input.occupants < -0.5) {
    // Build ghost: green where the core would build, red where it would not.
    // Lit only from the sky and the sun's angle, never shadowed: it has to
    // read wherever the cursor is.
    let tint = select(vec3f(1.00, 0.32, 0.25), vec3f(0.35, 0.95, 0.45), input.occupants > -1.5);
    let diffuse = max(dot(normal, frame.sunDir.xyz), 0.0);
    let lit = tint * (0.55 + 0.45 * diffuse);
    return vec4f(lit * 0.5, 0.5);
  }

  // A claimed hut's roof takes its tribe colour.
  let look = kindLook(input.kind);
  var albedo = look.walls;
  if (input.part == PART_ROOF) {
    albedo = select(look.roof, mix(look.roof, tribeColor(input.tribe), look.claim), input.tribe > -0.5);
  }

  var color = litSurface(albedo, normal, input.worldPosition, vec2f(16.0, 0.0));
  if (input.part == PART_DOOR) {
    // Dark while empty; firelight inside once someone lives there, brighter
    // with each occupant, so a working hut reads from orbit — and at night,
    // where it is most of what there is to see.
    // A fire hut burns redder, a temple whiter.
    let glow = clamp(input.occupants / 3.0, 0.0, 1.0);
    var fire = vec3f(1.00, 0.68, 0.30);
    if (input.kind == KIND_FIRE_HUT) {
      fire = vec3f(1.00, 0.36, 0.12);
    } else if (input.kind == KIND_TEMPLE) {
      fire = vec3f(1.00, 0.88, 0.62);
    }
    color = select(vec3f(0.05, 0.035, 0.025), fire * (0.55 + 0.6 * glow) * 1.6, input.occupants > 0.5);
  }

  color += albedo * rimLight(normal, input.worldPosition, 2.5) * 0.15;
  return vec4f(color, 1.0);
}
