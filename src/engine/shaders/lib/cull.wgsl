// What the camera and the sun can see. The tests of src/engine/culling.ts, on
// the GPU: see there for what they are and why they only err towards drawing.

// CULL_FLOATS in culling.ts mirrors this.
struct CullView {
  // The view's left, right, bottom, top and near planes, facing in.
  planes: array<vec4f, 5>,
  // xyz: the eye. w: how far between their two poses moving things are drawn.
  eye: vec4f,
  // xyz: unit vector towards the sun. w: the ball that hides what is behind it.
  sun: vec4f,
  // x: device pixels across a thing one unit wide, one unit away. y: 0 to draw
  // everything in full. z: the coarsest terrain level. w: a terrain quad's width.
  lens: vec4f,
}

@group(0) @binding(0) var<uniform> view: CullView;

fn culling() -> bool {
  return view.lens.y > 0.5;
}

fn outsideView(centre: vec3f, reach: f32) -> bool {
  for (var i = 0u; i < 5u; i += 1u) {
    if (dot(view.planes[i].xyz, centre) + view.planes[i].w < -reach) {
      return true;
    }
  }
  return false;
}

fn overHorizon(centre: vec3f, reach: f32) -> bool {
  let radius = view.sun.w;
  let far = length(view.eye.xyz);
  if (far <= radius) {
    return false;
  }
  let along = dot(centre, view.eye.xyz) / far;
  let aside = sqrt(max(dot(centre, centre) - along * along, 0.0));
  let sine = radius / far;
  let cosine = sqrt(1.0 - sine * sine);
  return along + reach <= radius * sine && (far - along) * sine - aside * cosine >= reach;
}

fn inPlanetShadow(centre: vec3f, reach: f32) -> bool {
  let along = dot(centre, view.sun.xyz);
  let aside = sqrt(max(dot(centre, centre) - along * along, 0.0));
  return along + reach <= 0.0 && aside + reach <= view.sun.w;
}

fn cameraSees(centre: vec3f, reach: f32) -> bool {
  return !culling() || !(outsideView(centre, reach) || overHorizon(centre, reach));
}

fn sunSees(centre: vec3f, reach: f32) -> bool {
  return !culling() || !inPlanetShadow(centre, reach);
}

fn pixelsAcross(centre: vec3f, size: f32, reach: f32) -> f32 {
  return size * view.lens.x / max(distance(centre, view.eye.xyz) - reach, 1e-3);
}
