// Fog of war: how much light a spot on the planet gets, by how well the
// player's tribe sees it. The map is engine/fogTexture.ts: a layer a cube
// face, a texel a mesh vertex, 0 never seen, 0.5 explored, 1 in sight.

#include "frame.wgsl"

@group(0) @binding(3) var fogMap: texture_2d_array<f32>;
@group(0) @binding(4) var fogSampler: sampler;

// What is left of the colour on ground never seen, and on ground explored but
// out of sight.
const FOG_UNEXPLORED: f32 = 0.12;
const FOG_EXPLORED: f32 = 0.45;

// The mesh's face mapping inverted: directionToFaceCoords in
// engine/mesh/cubeSphere.ts, faces in the order +y -y +x -x +z -z.
fn fogShade(worldPosition: vec3f) -> f32 {
  let p = worldPosition;
  let size = abs(p);
  var face = 4;
  var up = vec3f(0.0, 0.0, 1.0);
  if (size.y >= size.x && size.y >= size.z) {
    face = 0;
    up = vec3f(0.0, 1.0, 0.0);
  } else if (size.x >= size.z) {
    face = 2;
    up = vec3f(1.0, 0.0, 0.0);
  }
  if (dot(up, p) < 0.0) {
    face += 1;
    up = -up;
  }
  let axisA = up.yzx;
  let axisB = cross(up, axisA);
  let scale = 1.0 / dot(up, p);
  // Unwarp the tangent spread the mesh was built with: atan(a) / (pi / 4).
  let warped = vec2f(dot(axisA, p), dot(axisB, p)) * scale;
  let uv = (atan(warped) * 1.2732395 + 1.0) * 0.5;
  let side = f32(textureDimensions(fogMap).x);
  let texel = (uv * (side - 1.0) + 0.5) / side;
  let seen = textureSampleLevel(fogMap, fogSampler, texel, face, 0.0).r;
  if (seen < 0.5) {
    return mix(FOG_UNEXPLORED, FOG_EXPLORED, seen * 2.0);
  }
  return mix(FOG_EXPLORED, 1.0, seen * 2.0 - 1.0);
}
