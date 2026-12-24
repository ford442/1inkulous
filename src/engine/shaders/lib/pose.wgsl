// Drawing a thing the core steps at 20Hz between its last two poses: followers
// and boats, whose instances both carry the pose the step began from.

// The field of a row it starts at: kInstancePrevOffset in followers.hpp.
const PREVIOUS: u32 = 8u;

// Between the pose a follower began the step in and the one it ended it in.
// On the sphere: the unit directions are blended and renormalised, the radius
// (ground height) blended on its own, so the path bows with the planet instead
// of cutting the chord, and a climb does not drag the direction uphill. Over
// one step a walker turns through a few thousandths of a radian, where this
// and a true slerp differ by far less than a pixel. Mirrored by
// interpolatePose in src/game/followers.ts, which test:interpolation holds to.
fn interpolatePosition(previous: vec3f, current: vec3f, alpha: f32) -> vec3f {
  let fromRadius = length(previous);
  let toRadius = length(current);
  if (fromRadius < 1e-6 || toRadius < 1e-6) {
    return current;
  }
  let blended = mix(previous / fromRadius, current / toRadius, alpha);
  let len = length(blended);
  if (len < 1e-6) {
    return current;
  }
  return blended * (mix(fromRadius, toRadius, alpha) / len);
}

// Headings are unit tangents: blended and renormalised. One that turned right
// round in a step has no halfway, and is drawn facing its new way.
fn interpolateHeading(previous: vec3f, current: vec3f, alpha: f32) -> vec3f {
  let blended = mix(previous, current, alpha);
  if (length(blended) < 1e-4) {
    return current;
  }
  return normalize(blended);
}
