// The same shader runs on both candidates.
struct Frame { clip_from_world: mat4x4<f32> }
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var albedo: texture_2d<f32>;
@group(0) @binding(2) var nearest: sampler;

struct Varying {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) @interpolate(flat) instance: i32,
}
struct Pixel { @location(0) linear: vec4<f32>, @location(1) instance: i32 }

@vertex fn vs(@location(0) world: vec3<f32>, @location(1) uv: vec2<f32>, @location(2) instance: i32) -> Varying {
  return Varying(frame.clip_from_world * vec4<f32>(world, 1.0), uv, instance);
}
@fragment fn fs(in: Varying) -> Pixel {
  return Pixel(textureSampleLevel(albedo, nearest, in.uv, 0.0), in.instance);
}
