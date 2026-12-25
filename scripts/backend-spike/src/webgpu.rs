//! Candidate A: WebGPU without a window, over Vulkan (wgpu).
use crate::{Dispatch, Image, Job, Run, CONFORMANCE, SHADER, VERTEX_BYTES};
use serde_json::json;
use wgpu::util::DeviceExt;

async fn open() -> (wgpu::Device, wgpu::Queue, serde_json::Value) {
    let mut desc = wgpu::InstanceDescriptor::new_without_display_handle();
    desc.backends = wgpu::Backends::VULKAN;
    let instance = wgpu::Instance::new(desc);
    // A software device unless a real one was asked for. Never one in place of the other.
    let power_preference = wgpu::PowerPreference::HighPerformance;
    let adapter = instance.request_adapter(&wgpu::RequestAdapterOptions { force_fallback_adapter: !crate::hardware(), power_preference, ..Default::default() }).await.expect("no adapter");
    let info = adapter.get_info();
    assert_eq!(info.device_type != wgpu::DeviceType::Cpu, crate::hardware(), "not the kind of device asked for");
    let kind = match info.device_type {
        wgpu::DeviceType::Cpu => "cpu",
        wgpu::DeviceType::DiscreteGpu => "discrete",
        wgpu::DeviceType::IntegratedGpu => "integrated",
        wgpu::DeviceType::VirtualGpu => "virtual",
        wgpu::DeviceType::Other => "other",
    };
    let limits = adapter.limits();
    let (device, queue) = adapter.request_device(&wgpu::DeviceDescriptor::default()).await.expect("device");
    (device, queue, json!({ "name": info.name, "type": kind, "driver": info.driver, "driverInfo": info.driver_info, "vendorId": info.vendor, "deviceId": info.device, "limits": {
        "maxInvocationsPerWorkgroup": limits.max_compute_invocations_per_workgroup, "maxWorkgroupsPerDispatch": limits.max_compute_workgroups_per_dimension,
        "maxStorageBindingBytes": limits.max_storage_buffer_binding_size } }))
}

pub fn run(jobs: &[Job]) -> Run {
    let (device, queue, seen) = pollster::block_on(open());
    Run { device: seen, images: jobs.iter().map(|job| draw(&device, &queue, job)).collect() }
}

pub fn conform(list: &[Dispatch]) -> (serde_json::Value, Vec<Vec<u8>>) {
    let (device, queue, seen) = pollster::block_on(open());
    let module = device.create_shader_module(wgpu::ShaderModuleDescriptor { label: None, source: wgpu::ShaderSource::Wgsl(CONFORMANCE.into()) });
    let entry = |binding, read_only| wgpu::BindGroupLayoutEntry { binding, visibility: wgpu::ShaderStages::COMPUTE, count: None,
        ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only }, has_dynamic_offset: false, min_binding_size: None } };
    let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label: None, entries: &[entry(0, true), entry(1, true), entry(2, false)] });
    let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: None, bind_group_layouts: &[Some(&layout)], immediate_size: 0 });
    let outputs = list.iter().map(|d| {
        let filled = |contents: &[u8]| device.create_buffer_init(&wgpu::util::BufferInitDescriptor { label: None, contents, usage: wgpu::BufferUsages::STORAGE });
        let empty = |usage| device.create_buffer(&wgpu::BufferDescriptor { label: None, size: d.output_bytes, usage, mapped_at_creation: false });
        let (params, input) = (filled(&d.params), filled(&d.input));
        let (output, back) = (empty(wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC), empty(wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ));
        let group = device.create_bind_group(&wgpu::BindGroupDescriptor { label: None, layout: &layout, entries: &[
            wgpu::BindGroupEntry { binding: 0, resource: params.as_entire_binding() },
            wgpu::BindGroupEntry { binding: 1, resource: input.as_entire_binding() },
            wgpu::BindGroupEntry { binding: 2, resource: output.as_entire_binding() },
        ] });
        let pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor { label: None, layout: Some(&pipeline_layout), module: &module,
            entry_point: Some(&d.entry), compilation_options: Default::default(), cache: None });
        let mut encoder = device.create_command_encoder(&Default::default());
        {
            let mut pass = encoder.begin_compute_pass(&Default::default());
            pass.set_pipeline(&pipeline);
            pass.set_bind_group(0, &group, &[]);
            pass.dispatch_workgroups(d.records, 1, 1);
        }
        encoder.copy_buffer_to_buffer(&output, 0, &back, 0, d.output_bytes);
        queue.submit([encoder.finish()]);
        back.map_async(wgpu::MapMode::Read, .., |result| result.expect("map"));
        device.poll(wgpu::PollType::wait_indefinitely()).expect("poll");
        let bytes = back.get_mapped_range(..).expect("mapped").to_vec();
        bytes
    }).collect();
    (seen, outputs)
}

fn draw(device: &wgpu::Device, queue: &wgpu::Queue, job: &Job) -> Image {
    let size = wgpu::Extent3d { width: job.width, height: job.height, depth_or_array_layers: 1 };
    let target = |format, usage| device.create_texture(&wgpu::TextureDescriptor {
        label: None, size, mip_level_count: 1, sample_count: 1, dimension: wgpu::TextureDimension::D2, format,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT | usage, view_formats: &[], texture_binding_view_dimension: None,
    });
    let linear = target(wgpu::TextureFormat::Rgba32Float, wgpu::TextureUsages::COPY_SRC);
    let ids = target(wgpu::TextureFormat::R32Sint, wgpu::TextureUsages::COPY_SRC);
    let depth = target(wgpu::TextureFormat::Depth32Float, wgpu::TextureUsages::empty());
    let view = |t: &wgpu::Texture| t.create_view(&Default::default());

    let albedo = device.create_texture_with_data(queue, &wgpu::TextureDescriptor {
        label: None, size: wgpu::Extent3d { width: job.texture_size[0], height: job.texture_size[1], depth_or_array_layers: 1 },
        mip_level_count: 1, sample_count: 1, dimension: wgpu::TextureDimension::D2, format: wgpu::TextureFormat::Rgba32Float,
        usage: wgpu::TextureUsages::TEXTURE_BINDING, view_formats: &[], texture_binding_view_dimension: None,
    }, wgpu::util::TextureDataOrder::LayerMajor, &job.texture);
    // The default sampler is nearest and clamped.
    let sampler = device.create_sampler(&wgpu::SamplerDescriptor::default());
    let buffer = |contents: &[u8], usage| device.create_buffer_init(&wgpu::util::BufferInitDescriptor { label: None, contents, usage });
    let uniform = buffer(&job.matrix, wgpu::BufferUsages::UNIFORM);
    let vertices = buffer(&job.vertices, wgpu::BufferUsages::VERTEX);

    let entry = |binding, visibility, ty| wgpu::BindGroupLayoutEntry { binding, visibility, ty, count: None };
    let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label: None, entries: &[
        entry(0, wgpu::ShaderStages::VERTEX, wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None }),
        entry(1, wgpu::ShaderStages::FRAGMENT, wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable: false }, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false }),
        entry(2, wgpu::ShaderStages::FRAGMENT, wgpu::BindingType::Sampler(wgpu::SamplerBindingType::NonFiltering)),
    ] });
    let bindings = device.create_bind_group(&wgpu::BindGroupDescriptor { label: None, layout: &layout, entries: &[
        wgpu::BindGroupEntry { binding: 0, resource: uniform.as_entire_binding() },
        wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&view(&albedo)) },
        wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::Sampler(&sampler) },
    ] });
    let module = device.create_shader_module(wgpu::ShaderModuleDescriptor { label: None, source: wgpu::ShaderSource::Wgsl(SHADER.into()) });
    let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: None,
        layout: Some(&device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: None, bind_group_layouts: &[Some(&layout)], immediate_size: 0 })),
        vertex: wgpu::VertexState { module: &module, entry_point: Some("vs"), compilation_options: Default::default(), buffers: &[Some(wgpu::VertexBufferLayout {
            array_stride: VERTEX_BYTES as u64, step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &wgpu::vertex_attr_array![0 => Float32x3, 1 => Float32x2, 2 => Sint32],
        })] },
        primitive: Default::default(),
        depth_stencil: Some(wgpu::DepthStencilState { format: wgpu::TextureFormat::Depth32Float, depth_write_enabled: Some(true),
            depth_compare: Some(wgpu::CompareFunction::Greater), stencil: Default::default(), bias: Default::default() }),
        multisample: Default::default(),
        fragment: Some(wgpu::FragmentState { module: &module, entry_point: Some("fs"), compilation_options: Default::default(),
            targets: &[Some(wgpu::TextureFormat::Rgba32Float.into()), Some(wgpu::TextureFormat::R32Sint.into())] }),
        multiview_mask: None, cache: None,
    });

    let mut encoder = device.create_command_encoder(&Default::default());
    {
        let clear = |view, color| Some(wgpu::RenderPassColorAttachment { view, depth_slice: None, resolve_target: None,
            ops: wgpu::Operations { load: wgpu::LoadOp::Clear(color), store: wgpu::StoreOp::Store } });
        let (linear_view, ids_view, depth_view) = (view(&linear), view(&ids), view(&depth));
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            color_attachments: &[clear(&linear_view, wgpu::Color::TRANSPARENT), clear(&ids_view, wgpu::Color { r: -1.0, g: 0.0, b: 0.0, a: 0.0 })],
            depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment { view: &depth_view,
                depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Clear(0.0), store: wgpu::StoreOp::Discard }), stencil_ops: None }),
            ..Default::default()
        });
        pass.set_pipeline(&pipeline);
        pass.set_bind_group(0, &bindings, &[]);
        pass.set_vertex_buffer(0, vertices.slice(..));
        pass.draw(0..job.vertices.len() as u32 / VERTEX_BYTES, 0..1);
    }
    let mut read = |texture: &wgpu::Texture, pixel: u32| {
        let row = (job.width * pixel).next_multiple_of(wgpu::COPY_BYTES_PER_ROW_ALIGNMENT);
        let buffer = device.create_buffer(&wgpu::BufferDescriptor { label: None, size: (row * job.height) as u64,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ, mapped_at_creation: false });
        encoder.copy_texture_to_buffer(texture.as_image_copy(), wgpu::TexelCopyBufferInfo { buffer: &buffer,
            layout: wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(row), rows_per_image: None } }, size);
        (buffer, row as usize, (job.width * pixel) as usize)
    };
    let reads = [read(&linear, 16), read(&ids, 4)];
    queue.submit([encoder.finish()]);
    let [linear, ids] = reads.map(|(buffer, row, used)| {
        buffer.map_async(wgpu::MapMode::Read, .., |result| result.expect("map"));
        device.poll(wgpu::PollType::wait_indefinitely()).expect("poll");
        let mapped = buffer.get_mapped_range(..).expect("mapped");
        mapped.chunks(row).flat_map(|line| line[..used].to_vec()).collect::<Vec<u8>>()
    });
    Image { linear, ids }
}
