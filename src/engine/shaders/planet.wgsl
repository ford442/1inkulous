// The planet: one cube-sphere mesh, shaded by elevation. The sea is drawn over
// it by water.wgsl and the air by atmosphere.wgsl; what is under the water
// here is the sea bed.
//
// Two variants of the ground colour. Plain: the procedural bands below, which
// need nothing. With TERRAIN_TEXTURES: four tiles — sand, grass, rock, snow,
// KTX2 files transcoded to whatever the GPU reads (src/engine/terrainTextures.ts)
// — blended by elevation and by slope from the normal, and projected triplanar
// so a sphere has no seams and a cliff no stretched streaks. The renderer draws
// with the plain variant until the textures have loaded.

#include "lib/lighting.wgsl"
#include "lib/fog.wgsl"

struct VertexOutput {
  @builtin(position) clipPosition: vec4f,
  @location(0) worldPosition: vec3f,
  @location(1) worldNormal: vec3f,
  @location(2) elevation: f32,
}

@vertex
fn vs_main(
  @location(0) position: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
) -> VertexOutput {
  var output: VertexOutput;
  output.clipPosition = frame.viewProj * vec4f(position, 1.0);
  output.worldPosition = position;
  output.worldNormal = normal;
  // 0 at sea level, 1 at the highest peaks. uv is unused for now, but stays in
  // the vertex layout for terrain patch texturing later.
  let height = length(position) - frame.params.x;
  output.elevation = clamp(height / max(frame.params.y, 1e-5), 0.0, 1.0);
  return output;
}

fn terrainColor(elevation: f32) -> vec3f {
  let shore = vec3f(0.76, 0.70, 0.48);
  let grass = vec3f(0.24, 0.46, 0.20);
  let forest = vec3f(0.16, 0.33, 0.16);
  let rock = vec3f(0.38, 0.35, 0.32);
  let snow = vec3f(0.92, 0.94, 0.96);

  var color = mix(shore, grass, smoothstep(0.0, 0.14, elevation));
  color = mix(color, forest, smoothstep(0.12, 0.45, elevation));
  color = mix(color, rock, smoothstep(0.45, 0.78, elevation));
  color = mix(color, snow, smoothstep(0.82, 1.0, elevation));
  return color;
}

#ifdef TERRAIN_TEXTURES
@group(1) @binding(0) var terrainTex: texture_2d_array<f32>;
@group(1) @binding(1) var terrainSampler: sampler;

// How many times a tile repeats across one planet radius. At 10 a tile is about
// a tenth of the radius: a follower stands on a few texels of it.
const TILES_PER_RADIUS = 10.0;

// Layer indices, in the order the files are uploaded.
const SAND = 0;
const GRASS = 1;
const ROCK = 2;
const SNOW = 3;

// How much of each tile a point shows: (sand, grass, rock, snow), summing to 1.
// `elevation` is 0 at sea level and 1 at the peaks; `slope` is 0 on level ground
// and grows as the normal leans away from the planet's local up. The elevation
// bands are the procedural ones; steep ground then sheds its soil and snow and
// shows rock, as it does on a real hill.
fn terrainWeights(elevation: f32, slope: f32) -> vec4f {
  let soil = smoothstep(0.0, 0.14, elevation);
  let high = smoothstep(0.45, 0.78, elevation);
  let snowLine = smoothstep(0.82, 1.0, elevation);
  let steep = smoothstep(0.035, 0.14, slope);

  var sand = 1.0 - soil;
  var grass = soil * (1.0 - high);
  var rock = high * (1.0 - snowLine);
  var snow = snowLine * (1.0 - steep * 0.85);

  let shed = steep * 0.9;
  rock += (grass + sand * 0.6) * shed + (snowLine - snow);
  grass *= 1.0 - shed;
  sand *= 1.0 - shed * 0.6;
  let weights = vec4f(sand, grass, rock, snow);
  return weights / max(weights.x + weights.y + weights.z + weights.w, 1e-4);
}

// One layer sampled from the three axis-aligned planes and blended by how much
// the surface faces each. The gradients come in from outside, computed in
// uniform control flow, so a layer that does not matter can be skipped.
fn triplanar(layer: i32, p: vec3f, blend: vec3f, dx: vec3f, dy: vec3f) -> vec3f {
  let x = textureSampleGrad(terrainTex, terrainSampler, p.zy, layer, dx.zy, dy.zy).rgb;
  let y = textureSampleGrad(terrainTex, terrainSampler, p.xz, layer, dx.xz, dy.xz).rgb;
  let z = textureSampleGrad(terrainTex, terrainSampler, p.xy, layer, dx.xy, dy.xy).rgb;
  return x * blend.x + y * blend.y + z * blend.z;
}

fn texturedColor(
  elevation: f32,
  worldPosition: vec3f,
  normal: vec3f,
  dx: vec3f,
  dy: vec3f,
) -> vec3f {
  let up = normalize(worldPosition);
  let slope = 1.0 - clamp(dot(normal, up), 0.0, 1.0);
  let weights = terrainWeights(elevation, slope);

  var blend = pow(abs(normal), vec3f(4.0));
  blend = blend / max(blend.x + blend.y + blend.z, 1e-4);
  let p = worldPosition * (TILES_PER_RADIUS / frame.params.x);
  let scale = TILES_PER_RADIUS / frame.params.x;

  var color = vec3f(0.0);
  if (weights.x > 0.01) {
    color += weights.x * triplanar(SAND, p, blend, dx * scale, dy * scale);
  }
  if (weights.y > 0.01) {
    color += weights.y * triplanar(GRASS, p, blend, dx * scale, dy * scale);
  }
  if (weights.z > 0.01) {
    color += weights.z * triplanar(ROCK, p, blend, dx * scale, dy * scale);
  }
  if (weights.w > 0.01) {
    color += weights.w * triplanar(SNOW, p, blend, dx * scale, dy * scale);
  }
  return color;
}
#endif

// Brush cursor: a filled disc with a bright rim, drawn in angular distance from
// the picked direction so it wraps over terrain instead of floating above it.
fn cursorTint(worldPosition: vec3f) -> vec3f {
  let brushRadius = frame.brush.w;
  if (brushRadius <= 0.0) {
    return vec3f(0.0);
  }
  let surface = normalize(worldPosition);
  let angle = acos(clamp(dot(surface, frame.brush.xyz), -1.0, 1.0));
  // params.z carries the mode: +1 raising, -1 lowering, 2 flattening, 0
  // hovering. params.w replaces it while placing a hut or aiming a spell:
  // +1 the site is good, -1 it is not; 2 a spell being cast lands here.
  let mode = frame.params.z;
  var cursorColor = vec3f(0.85, 0.90, 1.00);
  if (mode > 1.5) {
    cursorColor = vec3f(0.80, 0.62, 1.00);
  } else if (mode > 0.0) {
    cursorColor = vec3f(1.00, 0.80, 0.35);
  } else if (mode < 0.0) {
    cursorColor = vec3f(0.30, 0.75, 1.00);
  }
  let site = frame.params.w;
  if (site > 1.5) {
    cursorColor = vec3f(1.00, 0.86, 0.45);
  } else if (site > 0.5) {
    cursorColor = vec3f(0.35, 0.95, 0.45);
  } else if (site < -0.5) {
    cursorColor = vec3f(1.00, 0.32, 0.25);
  }
  let fill = 1.0 - smoothstep(brushRadius * 0.75, brushRadius, angle);
  let ring = 1.0 - smoothstep(0.0, brushRadius * 0.18, abs(angle - brushRadius * 0.88));
  var tint = cursorColor * (fill * 0.22 + ring * 0.55);
  // While she casts, the disc throbs and a second ring closes in from the
  // rim, reaching the centre as the spell lands.
  let castProgress = frame.sunDir.w;
  if (castProgress > 0.0) {
    let throb = 0.65 + 0.35 * sin(castProgress * 6.2831853 * 3.0);
    let inner = brushRadius * 0.88 * (1.0 - castProgress);
    let closing = 1.0 - smoothstep(0.0, brushRadius * 0.12, abs(angle - inner));
    tint = cursorColor * ((fill * 0.3 + ring * 0.55) * throb + closing * 0.6);
  }
  return tint;
}

@fragment
fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  let normal = normalize(input.worldNormal);

  // Under the water shell: a dark weedy bed, which only the shallows let
  // show. The shell itself carries the sea's colour, waves and glint.
  let isSeaBed = input.elevation <= 0.0005;
#ifdef TERRAIN_TEXTURES
  // Derivatives must come from uniform control flow; the layers are then
  // sampled with them inside branches.
  let dx = dpdx(input.worldPosition);
  let dy = dpdy(input.worldPosition);
  let ground = texturedColor(input.elevation, input.worldPosition, normal, dx, dy);
#else
  let ground = terrainColor(input.elevation);
#endif
  let albedo = select(ground, vec3f(0.16, 0.24, 0.22), isSeaBed);
  var color = litSurface(albedo, normal, input.worldPosition, vec2f(24.0, 0.06));
  color *= fogShade(input.worldPosition);
  // The cursor is light in its own right, so it reads on the night side too.
  color += cursorTint(input.worldPosition);
  return vec4f(color, 1.0);
}
