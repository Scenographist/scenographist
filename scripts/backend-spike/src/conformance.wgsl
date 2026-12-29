// The kernels of native/render/kernels/spec.json, one entry point each.
// The same shader runs on both candidates. Spike code for #444, not a renderer.
@group(0) @binding(0) var<storage, read> params: array<u32>;
@group(0) @binding(1) var<storage, read> input: array<u32>;
@group(0) @binding(2) var<storage, read_write> output: array<u32>;

fn p(i: u32) -> f32 { return bitcast<f32>(params[i]); }
fn p3(i: u32) -> vec3<f32> { return vec3<f32>(p(i), p(i + 1u), p(i + 2u)); }
fn f(i: u32) -> f32 { return bitcast<f32>(input[i]); }
fn f2(i: u32) -> vec2<f32> { return vec2<f32>(f(i), f(i + 1u)); }
fn f3(i: u32) -> vec3<f32> { return vec3<f32>(f(i), f(i + 1u), f(i + 2u)); }
fn put(i: u32, x: f32) { output[i] = bitcast<u32>(x); }
fn put3(i: u32, v: vec3<f32>) { put(i, v.x); put(i + 1u, v.y); put(i + 2u, v.z); }

@compute @workgroup_size(1) fn world_to_view(@builtin(global_invocation_id) g: vec3<u32>) {
  let d = f3(g.x * 3u) - p3(0u);
  put3(g.x * 3u, vec3<f32>(dot(d, p3(3u)), dot(d, p3(6u)), dot(d, p3(9u))));
}

@compute @workgroup_size(1) fn near_clip(@builtin(global_invocation_id) g: vec3<u32>) {
  let near = p(0u); let i = g.x * 24u; let o = g.x * 33u;
  var n = 0u;
  for (var k = 0u; k < 33u; k++) { output[o + k] = 0u; }
  for (var k = 0u; k < 3u; k++) {
    let a = i + k * 8u; let b = i + ((k + 1u) % 3u) * 8u;
    let da = f(a + 2u); let db = f(b + 2u);
    if (da >= near) { for (var j = 0u; j < 8u; j++) { put(o + 1u + n * 8u + j, f(a + j)); } n++; }
    if ((da >= near) != (db >= near)) {
      let t = (near - da) / (db - da);
      for (var j = 0u; j < 8u; j++) { put(o + 1u + n * 8u + j, f(a + j) + (f(b + j) - f(a + j)) * t); }
      n++;
    }
  }
  output[o] = n;
}

@compute @workgroup_size(1) fn perspective_project(@builtin(global_invocation_id) g: vec3<u32>) {
  let v = f3(g.x * 3u);
  put3(g.x * 3u, vec3<f32>((v.x / v.z / (p(0u) * p(1u)) + 1.0) / 2.0 * p(2u), (1.0 - v.y / v.z / p(0u)) / 2.0 * p(3u), 1.0 / v.z));
}

struct Hit { covered: bool, b: vec3<f32> }
fn cover(p0: vec2<f32>, p1: vec2<f32>, p2: vec2<f32>, s: vec2<f32>) -> Hit {
  let area = (p1.x - p0.x) * (p2.y - p0.y) - (p2.x - p0.x) * (p1.y - p0.y);
  if (area == 0.0) { return Hit(false, vec3<f32>(0.0)); }
  // Each side from its own vertices, so two triangles agree on the side they share.
  let e = vec3<f32>((p1.x - s.x) * (p2.y - s.y) - (p2.x - s.x) * (p1.y - s.y),
                    (p2.x - s.x) * (p0.y - s.y) - (p0.x - s.x) * (p2.y - s.y),
                    (p0.x - s.x) * (p1.y - s.y) - (p1.x - s.x) * (p0.y - s.y));
  let inside = all(e * sign(area) >= vec3<f32>(0.0));
  return Hit(inside, select(vec3<f32>(0.0), e / area, inside));
}
@compute @workgroup_size(1) fn coverage(@builtin(global_invocation_id) g: vec3<u32>) {
  let i = g.x * 8u;
  let hit = cover(f2(i), f2(i + 2u), f2(i + 4u), f2(i + 6u));
  output[g.x * 4u] = select(0u, 1u, hit.covered);
  put3(g.x * 4u + 1u, hit.b);
}

@compute @workgroup_size(1) fn depth_test(@builtin(global_invocation_id) g: vec3<u32>) {
  var depth = 0.0; var id = 0xffffffffu;
  for (var k = 0u; k < 4u; k++) {
    let i = g.x * 8u + k * 2u;
    if (f(i) > depth) { depth = f(i); id = input[i + 1u]; }
  }
  put(g.x * 2u, depth); output[g.x * 2u + 1u] = id;
}

@compute @workgroup_size(1) fn perspective_correct_interpolation(@builtin(global_invocation_id) g: vec3<u32>) {
  let i = g.x * 21u; let o = g.x * 5u;
  let bw = f3(i) * f3(i + 3u);
  let k = bw / (bw.x + bw.y + bw.z);
  let uv = f2(i + 6u) * k.x + f2(i + 8u) * k.y + f2(i + 10u) * k.z;
  put(o, uv.x); put(o + 1u, uv.y);
  put3(o + 2u, f3(i + 12u) * k.x + f3(i + 15u) * k.y + f3(i + 18u) * k.z);
}

@compute @workgroup_size(1) fn texture_nearest(@builtin(global_invocation_id) g: vec3<u32>) {
  let size = vec2<f32>(p(0u), p(1u));
  let texel = vec2<u32>(clamp(floor(f2(g.x * 2u) * size), vec2<f32>(0.0), size - vec2<f32>(1.0)));
  put3(g.x * 3u, p3(2u + (texel.y * u32(size.x) + texel.x) * 3u));
}

@compute @workgroup_size(1) fn lambert_point_lights(@builtin(global_invocation_id) g: vec3<u32>) {
  let i = g.x * 10u; let o = g.x * 3u;
  let albedo = f3(i); let world = f3(i + 3u);
  if (input[i + 9u] != 0u) { put3(o, albedo); return; }
  var normal = f3(i + 6u);
  if (dot(normal, p3(0u) - world) < 0.0) { normal = -normal; }
  var rgb = albedo * p(3u);
  for (var k = 5u; k + 7u <= arrayLength(&params); k += 7u) {
    let l = p3(k) - world; let d2 = dot(l, l);
    if (d2 == 0.0) { continue; }
    let facing = dot(normal, l * inverseSqrt(d2));
    if (facing <= 0.0) { continue; }
    rgb += albedo * p3(k + 3u) * (p(k + 6u) * facing / d2 / 3.14159265358979);
  }
  put3(o, rgb * p(4u));
}

@compute @workgroup_size(1) fn proxy_hatch(@builtin(global_invocation_id) g: vec3<u32>) {
  let i = g.x * 6u; let rgb = f3(i); let s = f(i + 3u) + f(i + 4u);
  // Division may be 2.5 units off, so the exact remainder settles which stripe this is.
  var stripe = floor(s / 6.0);
  let rest = s - stripe * 6.0;
  if (rest < 0.0) { stripe -= 1.0; } else if (rest >= 6.0) { stripe += 1.0; }
  let hatched = input[i + 5u] != 0u && (u32(stripe) & 1u) == 0u;
  put3(g.x * 3u, select(rgb, vec3<f32>(0.5 * rgb.x + 0.5, 0.5 * rgb.y, 0.5 * rgb.z + 0.5), hatched));
}

@compute @workgroup_size(1) fn sample_accumulate(@builtin(global_invocation_id) g: vec3<u32>) {
  let n = p(0u);
  var sum = vec3<f32>(0.0);
  for (var k = 0u; k < u32(n); k++) { sum += f3(g.x * 192u + k * 3u); }
  put3(g.x * 3u, sum / n);
}

@compute @workgroup_size(1) fn id_pass(@builtin(global_invocation_id) g: vec3<u32>) {
  let i = g.x * 22u;
  let centre = vec2<f32>(f32(bitcast<i32>(input[i])), f32(bitcast<i32>(input[i + 1u]))) + vec2<f32>(0.5);
  var depth = 0.0; var id = 0xffffffffu;
  for (var t = i + 2u; t < i + 22u; t += 10u) {
    let hit = cover(f2(t), f2(t + 3u), f2(t + 6u), centre);
    let w = dot(hit.b, vec3<f32>(f(t + 2u), f(t + 5u), f(t + 8u)));
    if (hit.covered && w > depth) { depth = w; id = input[t + 9u]; }
  }
  output[g.x] = id;
}

@compute @workgroup_size(1) fn display_encode(@builtin(global_invocation_id) g: vec3<u32>) {
  let c = clamp(f3(g.x * 3u), vec3<f32>(0.0), vec3<f32>(1.0));
  let encoded = select(1.055 * pow(max(c, vec3<f32>(0.0031308)), vec3<f32>(1.0 / 2.4)) - 0.055, 12.92 * c, c <= vec3<f32>(0.0031308));
  let code = vec3<u32>(floor(encoded * 255.0 + 0.5));
  for (var k = 0u; k < 3u; k++) { output[g.x * 3u + k] = code[k]; }
}

// WGSL lets atan2 be 4096 units off, so the arctangent is made of basic operations (Cephes atanf).
fn arctangent(y: f32, x: f32) -> f32 {
  let a = abs(x); let high = max(a, y);
  if (high == 0.0) { return 0.0; }
  var m = min(a, y) / high; var base = 0.0;
  if (m > 0.41421356) { base = 0.78539816; m = (m - 1.0) / (m + 1.0); }
  let z = m * m;
  var angle = base + ((((8.05374449538e-2 * z - 1.38776856032e-1) * z + 1.99777106478e-1) * z - 3.33329491539e-1) * z * m + m);
  if (y > a) { angle = 1.57079633 - angle; }
  return select(angle, 3.14159265 - angle, x < 0.0);
}
@compute @workgroup_size(1) fn beam_shape(@builtin(global_invocation_id) g: vec3<u32>) {
  let away = f3(g.x * 3u) - p3(0u); let axis = p3(3u);
  let r = arctangent(length(cross(axis, away)), dot(axis, away)) / p(6u); let n = p(7u);
  if (n == 0.0) { put(g.x, select(0.0, 1.0, r <= 1.0)); return; }
  if (r == 0.0) { put(g.x, 1.0); return; }
  // Past 2^7 the beam is far below what a picture holds, and the power would overflow.
  put(g.x, exp(-0.69314718 * exp2(min(n * log2(r), 7.0))));
}

@compute @workgroup_size(1) fn texture_wrap(@builtin(global_invocation_id) g: vec3<u32>) {
  for (var k = 0u; k < 2u; k++) {
    let x = f(g.x * 2u + k); let how = p(k);
    var wrapped = x;
    if (how == 1.0) { wrapped = x - floor(x); }
    if (how == 2.0) { wrapped = 1.0 - abs(x - 2.0 * floor(x / 2.0) - 1.0); }
    put(g.x * 2u + k, wrapped);
  }
}
