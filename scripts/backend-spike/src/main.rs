//! #444 spike: draws the same jobs on one of two candidate backends and prints
//! the raw buffers. `backend-spike <webgpu|vulkan> < jobs.json > results.json`
mod vulkan;
mod webgpu;

use serde_json::{json, Value};
use std::io::Read;

pub const SHADER: &str = include_str!("kernels.wgsl");
/// World position, uv and instance id.
pub const VERTEX_BYTES: u32 = 24;

pub struct Job {
    pub width: u32,
    pub height: u32,
    /// Column-major, as the shader reads it.
    pub matrix: Vec<u8>,
    pub vertices: Vec<u8>,
    pub texture_size: [u32; 2],
    pub texture: Vec<u8>,
}
pub struct Image {
    /// RGBA float32, tightly packed.
    pub linear: Vec<u8>,
    /// int32, -1 where nothing was drawn.
    pub ids: Vec<u8>,
}
pub struct Run {
    pub device: Value,
    pub images: Vec<Image>,
}

fn floats(value: &Value) -> Vec<u8> {
    value.as_array().expect("array").iter().flat_map(|n| (n.as_f64().expect("number") as f32).to_le_bytes()).collect()
}
fn job(value: &Value) -> Job {
    let uint = |v: &Value| v.as_u64().expect("unsigned") as u32;
    let vertices = value["vertices"].as_array().expect("vertices").iter().flat_map(|v| {
        let mut bytes = floats(&v["data"]);
        bytes.extend((v["instance"].as_i64().expect("instance") as i32).to_le_bytes());
        assert_eq!(bytes.len(), VERTEX_BYTES as usize);
        bytes
    }).collect();
    Job {
        width: uint(&value["width"]),
        height: uint(&value["height"]),
        matrix: floats(&value["matrix"]),
        vertices,
        texture_size: [uint(&value["texture"]["width"]), uint(&value["texture"]["height"])],
        texture: floats(&value["texture"]["rgba"]),
    }
}

fn main() {
    let mut text = String::new();
    std::io::stdin().read_to_string(&mut text).expect("jobs on stdin");
    let jobs: Vec<Job> = serde_json::from_str::<Value>(&text).expect("json").as_array().expect("jobs").iter().map(job).collect();
    let run = match std::env::args().nth(1).as_deref() {
        Some("webgpu") => webgpu::run(&jobs),
        Some("vulkan") => vulkan::run(&jobs),
        _ => panic!("usage: backend-spike <webgpu|vulkan>"),
    };
    let word = |c: &[u8]| [c[0], c[1], c[2], c[3]];
    let images: Vec<Value> = run.images.iter().map(|image| json!({
        "linear": image.linear.chunks(4).map(|c| f32::from_le_bytes(word(c))).collect::<Vec<_>>(),
        "ids": image.ids.chunks(4).map(|c| i32::from_le_bytes(word(c))).collect::<Vec<_>>(),
    })).collect();
    println!("{}", json!({ "device": run.device, "images": images }));
}
