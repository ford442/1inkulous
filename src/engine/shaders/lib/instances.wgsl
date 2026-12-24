// The things drawn once per core instance: every kind's rows, as the core packs
// them, one after another in a single buffer. A draw is given the numbers of the
// rows that can be seen (cull_instances.wgsl), and its vertex shader reads the
// row itself.

@group(1) @binding(0) var<storage, read> instances: array<f32>;

// Where this pipeline's kind starts, and how long its rows are, in floats.
override firstFloat: u32;
override rowFloats: u32;

fn rowFloat(row: u32, field: u32) -> f32 {
  return instances[firstFloat + row * rowFloats + field];
}

fn rowVec3(row: u32, field: u32) -> vec3f {
  let at = firstFloat + row * rowFloats + field;
  return vec3f(instances[at], instances[at + 1u], instances[at + 2u]);
}
