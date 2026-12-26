//! #444 spike: draws the same jobs on one of two candidate backends and prints
//! the raw buffers. `backend-spike <webgpu|vulkan> < jobs.json > results.json`
//! With `kernels` as a second word it runs the twelve kernels of
//! native/render/kernels/spec.json as compute shaders instead of drawing, and a
//! third word `hardware` asks for a real GPU and accepts nothing else.
mod vulkan;
mod webgpu;

use serde_json::{json, Value};
use std::io::Read;

pub fn hardware() -> bool {
    std::env::args().nth(3).as_deref() == Some("hardware")
}
pub const SHADER: &str = include_str!("kernels.wgsl");
pub const CONFORMANCE: &str = include_str!("conformance.wgsl");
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

/// One kernel over many records. Buffers hold 32-bit words, never empty.
pub struct Dispatch {
    pub entry: String,
    pub records: u32,
    pub params: Vec<u8>,
    pub input: Vec<u8>,
    pub output_bytes: u64,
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

fn dispatch(value: &Value) -> Dispatch {
    let words = |v: &Value| v.as_array().expect("words").iter().flat_map(|n| (n.as_u64().expect("word") as u32).to_le_bytes()).collect();
    let records = value["records"].as_u64().expect("records") as u32;
    Dispatch {
        entry: value["kernel"].as_str().expect("kernel").replace('-', "_"),
        records,
        params: words(&value["params"]),
        input: words(&value["input"]),
        output_bytes: records as u64 * value["outputWords"].as_u64().expect("outputWords") * 4,
    }
}
fn conform(candidate: Option<&str>, text: &str) {
    let list: Vec<Dispatch> = serde_json::from_str::<Value>(text).expect("json").as_array().expect("dispatches").iter().map(dispatch).collect();
    let (device, outputs) = match candidate {
        Some("webgpu") => webgpu::conform(&list),
        Some("vulkan") => vulkan::conform(&list),
        _ => panic!("usage: backend-spike <webgpu|vulkan> kernels [hardware]"),
    };
    let outputs: Vec<Vec<u32>> = outputs.iter().map(|o| o.chunks(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect()).collect();
    println!("{}", json!({ "device": device, "outputs": outputs }));
}

fn main() {
    let mut text = String::new();
    std::io::stdin().read_to_string(&mut text).expect("jobs on stdin");
    if std::env::args().nth(2).as_deref() == Some("kernels") {
        return conform(std::env::args().nth(1).as_deref(), &text);
    }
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
