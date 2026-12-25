//! Candidate B: Vulkan 1.0 called directly, without a window (ash). naga turns
//! the shared WGSL into SPIR-V. Objects are freed when the process exits.
use crate::{Dispatch, Image, Job, Run, CONFORMANCE, SHADER, VERTEX_BYTES};
use ash::vk;
use serde_json::json;
use std::ffi::CStr;

struct Gpu {
    /// Dropping it would unload the library under the device.
    _loader: ash::Entry,
    instance: ash::Instance,
    physical: vk::PhysicalDevice,
    device: ash::Device,
    queue: vk::Queue,
    pool: vk::CommandPool,
}

fn spirv(source: &str, stage: naga::ShaderStage, entry: &str) -> Vec<u32> {
    use naga::back::spv;
    let module = naga::front::wgsl::parse_str(source).expect("wgsl");
    let info = naga::valid::Validator::new(Default::default(), Default::default()).validate(&module).expect("valid");
    // WebGPU's y axis points up and Vulkan's down.
    let options = spv::Options { flags: spv::WriterFlags::ADJUST_COORDINATE_SPACE, ..Default::default() };
    spv::write_vec(&module, &info, &options, Some(&spv::PipelineOptions { shader_stage: stage, entry_point: entry.into() })).expect("spirv")
}

unsafe fn open() -> (Gpu, serde_json::Value) {
    let entry = ash::Entry::load().expect("Vulkan loader");
    let app = vk::ApplicationInfo::default().api_version(vk::API_VERSION_1_0);
    let instance = entry.create_instance(&vk::InstanceCreateInfo::default().application_info(&app), None).expect("instance");
    // A software device unless a real one was asked for.
    let (physical, properties) = instance.enumerate_physical_devices().expect("devices").into_iter()
        .map(|d| (d, instance.get_physical_device_properties(d)))
        .filter(|(_, p)| (p.device_type != vk::PhysicalDeviceType::CPU) == crate::hardware())
        .min_by_key(|(_, p)| p.device_type != vk::PhysicalDeviceType::DISCRETE_GPU).expect("not the kind of device asked for");
    let kind = match properties.device_type {
        vk::PhysicalDeviceType::CPU => "cpu",
        vk::PhysicalDeviceType::DISCRETE_GPU => "discrete",
        vk::PhysicalDeviceType::INTEGRATED_GPU => "integrated",
        vk::PhysicalDeviceType::VIRTUAL_GPU => "virtual",
        _ => "other",
    };
    let wanted = vk::QueueFlags::GRAPHICS | vk::QueueFlags::COMPUTE;
    let family = instance.get_physical_device_queue_family_properties(physical).iter()
        .position(|f| f.queue_flags.contains(wanted)).expect("graphics and compute queue") as u32;
    let queues = [vk::DeviceQueueCreateInfo::default().queue_family_index(family).queue_priorities(&[1.0])];
    let device = instance.create_device(physical, &vk::DeviceCreateInfo::default().queue_create_infos(&queues), None).expect("device");
    let queue = device.get_device_queue(family, 0);
    let pool = device.create_command_pool(&vk::CommandPoolCreateInfo::default().queue_family_index(family), None).expect("pool");
    let version = properties.api_version;
    let seen = json!({
        "name": CStr::from_ptr(properties.device_name.as_ptr()).to_string_lossy(), "type": kind, "vendorId": properties.vendor_id, "deviceId": properties.device_id,
        "apiVersion": format!("{}.{}.{}", vk::api_version_major(version), vk::api_version_minor(version), vk::api_version_patch(version)),
        "driverVersion": properties.driver_version, "subPixelPrecisionBits": properties.limits.sub_pixel_precision_bits, "limits": {
            "maxInvocationsPerWorkgroup": properties.limits.max_compute_work_group_invocations, "maxWorkgroupsPerDispatch": properties.limits.max_compute_work_group_count[0],
            "maxStorageBindingBytes": properties.limits.max_storage_buffer_range },
    });
    (Gpu { _loader: entry, instance, physical, device, queue, pool }, seen)
}

pub fn run(jobs: &[Job]) -> Run {
    unsafe {
        let (gpu, device) = open();
        Run { device, images: jobs.iter().map(|job| gpu.draw(job)).collect() }
    }
}

pub fn conform(list: &[Dispatch]) -> (serde_json::Value, Vec<Vec<u8>>) {
    unsafe {
        let (gpu, device) = open();
        (device, list.iter().map(|d| gpu.dispatch(d)).collect())
    }
}

impl Gpu {
    unsafe fn memory(&self, needs: vk::MemoryRequirements, flags: vk::MemoryPropertyFlags) -> vk::DeviceMemory {
        let types = self.instance.get_physical_device_memory_properties(self.physical);
        let index = (0..types.memory_type_count).find(|&i| needs.memory_type_bits & (1 << i) != 0
            && types.memory_types[i as usize].property_flags.contains(flags)).expect("memory type");
        self.device.allocate_memory(&vk::MemoryAllocateInfo::default().allocation_size(needs.size).memory_type_index(index), None).expect("memory")
    }
    unsafe fn buffer(&self, size: u64, usage: vk::BufferUsageFlags, contents: Option<&[u8]>) -> (vk::Buffer, vk::DeviceMemory) {
        let buffer = self.device.create_buffer(&vk::BufferCreateInfo::default().size(size).usage(usage), None).expect("buffer");
        let memory = self.memory(self.device.get_buffer_memory_requirements(buffer), vk::MemoryPropertyFlags::HOST_VISIBLE | vk::MemoryPropertyFlags::HOST_COHERENT);
        self.device.bind_buffer_memory(buffer, memory, 0).expect("bind");
        if let Some(bytes) = contents {
            let to = self.device.map_memory(memory, 0, vk::WHOLE_SIZE, Default::default()).expect("map") as *mut u8;
            to.copy_from_nonoverlapping(bytes.as_ptr(), bytes.len());
            self.device.unmap_memory(memory);
        }
        (buffer, memory)
    }
    unsafe fn image(&self, width: u32, height: u32, format: vk::Format, usage: vk::ImageUsageFlags, aspect: vk::ImageAspectFlags) -> (vk::Image, vk::ImageView) {
        let image = self.device.create_image(&vk::ImageCreateInfo::default().image_type(vk::ImageType::TYPE_2D).format(format)
            .extent(vk::Extent3D { width, height, depth: 1 }).mip_levels(1).array_layers(1).samples(vk::SampleCountFlags::TYPE_1)
            .tiling(vk::ImageTiling::OPTIMAL).usage(usage), None).expect("image");
        let memory = self.memory(self.device.get_image_memory_requirements(image), vk::MemoryPropertyFlags::empty());
        self.device.bind_image_memory(image, memory, 0).expect("bind");
        let view = self.device.create_image_view(&vk::ImageViewCreateInfo::default().image(image).view_type(vk::ImageViewType::TYPE_2D).format(format)
            .subresource_range(range(aspect)), None).expect("view");
        (image, view)
    }

    unsafe fn dispatch(&self, job: &Dispatch) -> Vec<u8> {
        let d = &self.device;
        let storage = vk::BufferUsageFlags::STORAGE_BUFFER;
        let (params, _) = self.buffer(job.params.len() as u64, storage, Some(&job.params));
        let (input, _) = self.buffer(job.input.len() as u64, storage, Some(&job.input));
        let (output, memory) = self.buffer(job.output_bytes, storage, None);
        let kind = vk::DescriptorType::STORAGE_BUFFER;
        let bindings = [0, 1, 2].map(|n| vk::DescriptorSetLayoutBinding::default().binding(n).descriptor_type(kind).descriptor_count(1).stage_flags(vk::ShaderStageFlags::COMPUTE));
        let set_layouts = [d.create_descriptor_set_layout(&vk::DescriptorSetLayoutCreateInfo::default().bindings(&bindings), None).expect("set layout")];
        let sizes = [vk::DescriptorPoolSize { ty: kind, descriptor_count: 3 }];
        let descriptors = d.create_descriptor_pool(&vk::DescriptorPoolCreateInfo::default().max_sets(1).pool_sizes(&sizes), None).expect("descriptor pool");
        let sets = d.allocate_descriptor_sets(&vk::DescriptorSetAllocateInfo::default().descriptor_pool(descriptors).set_layouts(&set_layouts)).expect("set");
        let infos = [params, input, output].map(|buffer| [vk::DescriptorBufferInfo { buffer, offset: 0, range: vk::WHOLE_SIZE }]);
        let writes = [0usize, 1, 2].map(|n| vk::WriteDescriptorSet::default().dst_set(sets[0]).dst_binding(n as u32).descriptor_type(kind).buffer_info(&infos[n]));
        d.update_descriptor_sets(&writes, &[]);
        let layout = d.create_pipeline_layout(&vk::PipelineLayoutCreateInfo::default().set_layouts(&set_layouts), None).expect("layout");
        let code = spirv(CONFORMANCE, naga::ShaderStage::Compute, &job.entry);
        let module = d.create_shader_module(&vk::ShaderModuleCreateInfo::default().code(&code), None).expect("module");
        let name = std::ffi::CString::new(job.entry.as_str()).expect("name");
        let stage = vk::PipelineShaderStageCreateInfo::default().stage(vk::ShaderStageFlags::COMPUTE).module(module).name(&name);
        let pipeline = d.create_compute_pipelines(vk::PipelineCache::null(), &[vk::ComputePipelineCreateInfo::default().stage(stage).layout(layout)], None).expect("pipeline")[0];
        let commands = d.allocate_command_buffers(&vk::CommandBufferAllocateInfo::default().command_pool(self.pool).command_buffer_count(1)).expect("commands")[0];
        d.begin_command_buffer(commands, &vk::CommandBufferBeginInfo::default()).expect("begin");
        d.cmd_bind_pipeline(commands, vk::PipelineBindPoint::COMPUTE, pipeline);
        d.cmd_bind_descriptor_sets(commands, vk::PipelineBindPoint::COMPUTE, layout, 0, &sets, &[]);
        d.cmd_dispatch(commands, job.records, 1, 1);
        let host = [vk::MemoryBarrier::default().src_access_mask(vk::AccessFlags::SHADER_WRITE).dst_access_mask(vk::AccessFlags::HOST_READ)];
        d.cmd_pipeline_barrier(commands, vk::PipelineStageFlags::COMPUTE_SHADER, vk::PipelineStageFlags::HOST, Default::default(), &host, &[], &[]);
        d.end_command_buffer(commands).expect("end");
        d.queue_submit(self.queue, &[vk::SubmitInfo::default().command_buffers(&[commands])], vk::Fence::null()).expect("submit");
        d.queue_wait_idle(self.queue).expect("wait");
        let from = d.map_memory(memory, 0, vk::WHOLE_SIZE, Default::default()).expect("map") as *const u8;
        std::slice::from_raw_parts(from, job.output_bytes as usize).to_vec()
    }

    unsafe fn draw(&self, job: &Job) -> Image {
        let d = &self.device;
        let (w, h) = (job.width, job.height);
        let color = vk::ImageAspectFlags::COLOR;
        let out = vk::ImageUsageFlags::COLOR_ATTACHMENT | vk::ImageUsageFlags::TRANSFER_SRC;
        let (linear, linear_view) = self.image(w, h, vk::Format::R32G32B32A32_SFLOAT, out, color);
        let (ids, ids_view) = self.image(w, h, vk::Format::R32_SINT, out, color);
        let (_, depth_view) = self.image(w, h, vk::Format::D32_SFLOAT, vk::ImageUsageFlags::DEPTH_STENCIL_ATTACHMENT, vk::ImageAspectFlags::DEPTH);
        let [tw, th] = job.texture_size;
        let (albedo, albedo_view) = self.image(tw, th, vk::Format::R32G32B32A32_SFLOAT, vk::ImageUsageFlags::SAMPLED | vk::ImageUsageFlags::TRANSFER_DST, color);
        let (staging, _) = self.buffer(job.texture.len() as u64, vk::BufferUsageFlags::TRANSFER_SRC, Some(&job.texture));
        let (uniform, _) = self.buffer(job.matrix.len() as u64, vk::BufferUsageFlags::UNIFORM_BUFFER, Some(&job.matrix));
        let (vertices, _) = self.buffer(job.vertices.len() as u64, vk::BufferUsageFlags::VERTEX_BUFFER, Some(&job.vertices));
        let pixels = (w * h) as u64;
        let (linear_out, linear_memory) = self.buffer(pixels * 16, vk::BufferUsageFlags::TRANSFER_DST, None);
        let (ids_out, ids_memory) = self.buffer(pixels * 4, vk::BufferUsageFlags::TRANSFER_DST, None);

        // Render pass: clear, draw, leave both colour images ready to copy.
        let attachment = |format, store, layout| vk::AttachmentDescription::default().format(format).samples(vk::SampleCountFlags::TYPE_1)
            .load_op(vk::AttachmentLoadOp::CLEAR).store_op(store).stencil_load_op(vk::AttachmentLoadOp::DONT_CARE).stencil_store_op(vk::AttachmentStoreOp::DONT_CARE)
            .initial_layout(vk::ImageLayout::UNDEFINED).final_layout(layout);
        let attachments = [
            attachment(vk::Format::R32G32B32A32_SFLOAT, vk::AttachmentStoreOp::STORE, vk::ImageLayout::TRANSFER_SRC_OPTIMAL),
            attachment(vk::Format::R32_SINT, vk::AttachmentStoreOp::STORE, vk::ImageLayout::TRANSFER_SRC_OPTIMAL),
            attachment(vk::Format::D32_SFLOAT, vk::AttachmentStoreOp::DONT_CARE, vk::ImageLayout::DEPTH_STENCIL_ATTACHMENT_OPTIMAL),
        ];
        let reference = |attachment, layout| vk::AttachmentReference { attachment, layout };
        let colors = [reference(0, vk::ImageLayout::COLOR_ATTACHMENT_OPTIMAL), reference(1, vk::ImageLayout::COLOR_ATTACHMENT_OPTIMAL)];
        let depth = reference(2, vk::ImageLayout::DEPTH_STENCIL_ATTACHMENT_OPTIMAL);
        let subpasses = [vk::SubpassDescription::default().pipeline_bind_point(vk::PipelineBindPoint::GRAPHICS).color_attachments(&colors).depth_stencil_attachment(&depth)];
        let dependencies = [vk::SubpassDependency::default().src_subpass(0).dst_subpass(vk::SUBPASS_EXTERNAL)
            .src_stage_mask(vk::PipelineStageFlags::COLOR_ATTACHMENT_OUTPUT).src_access_mask(vk::AccessFlags::COLOR_ATTACHMENT_WRITE)
            .dst_stage_mask(vk::PipelineStageFlags::TRANSFER).dst_access_mask(vk::AccessFlags::TRANSFER_READ)];
        let pass = d.create_render_pass(&vk::RenderPassCreateInfo::default().attachments(&attachments).subpasses(&subpasses).dependencies(&dependencies), None).expect("pass");
        let views = [linear_view, ids_view, depth_view];
        let frame = d.create_framebuffer(&vk::FramebufferCreateInfo::default().render_pass(pass).attachments(&views).width(w).height(h).layers(1), None).expect("framebuffer");

        // Uniform, texture and sampler, numbered as in the shader.
        let binding = |n, kind, stage| vk::DescriptorSetLayoutBinding::default().binding(n).descriptor_type(kind).descriptor_count(1).stage_flags(stage);
        let kinds = [vk::DescriptorType::UNIFORM_BUFFER, vk::DescriptorType::SAMPLED_IMAGE, vk::DescriptorType::SAMPLER];
        let bindings = [binding(0, kinds[0], vk::ShaderStageFlags::VERTEX), binding(1, kinds[1], vk::ShaderStageFlags::FRAGMENT), binding(2, kinds[2], vk::ShaderStageFlags::FRAGMENT)];
        let set_layouts = [d.create_descriptor_set_layout(&vk::DescriptorSetLayoutCreateInfo::default().bindings(&bindings), None).expect("set layout")];
        let sizes = kinds.map(|ty| vk::DescriptorPoolSize { ty, descriptor_count: 1 });
        let descriptors = d.create_descriptor_pool(&vk::DescriptorPoolCreateInfo::default().max_sets(1).pool_sizes(&sizes), None).expect("descriptor pool");
        let sets = d.allocate_descriptor_sets(&vk::DescriptorSetAllocateInfo::default().descriptor_pool(descriptors).set_layouts(&set_layouts)).expect("set");
        let edge = vk::SamplerAddressMode::CLAMP_TO_EDGE;
        let sampler = d.create_sampler(&vk::SamplerCreateInfo::default().mag_filter(vk::Filter::NEAREST).min_filter(vk::Filter::NEAREST)
            .address_mode_u(edge).address_mode_v(edge).address_mode_w(edge), None).expect("sampler");
        let buffer_info = [vk::DescriptorBufferInfo { buffer: uniform, offset: 0, range: vk::WHOLE_SIZE }];
        let image_info = [vk::DescriptorImageInfo { sampler: vk::Sampler::null(), image_view: albedo_view, image_layout: vk::ImageLayout::SHADER_READ_ONLY_OPTIMAL }];
        let sampler_info = [vk::DescriptorImageInfo { sampler, ..Default::default() }];
        let write = |n: u32| vk::WriteDescriptorSet::default().dst_set(sets[0]).dst_binding(n).descriptor_type(kinds[n as usize]);
        d.update_descriptor_sets(&[write(0).buffer_info(&buffer_info), write(1).image_info(&image_info), write(2).image_info(&sampler_info)], &[]);

        let layout = d.create_pipeline_layout(&vk::PipelineLayoutCreateInfo::default().set_layouts(&set_layouts), None).expect("layout");
        let module = |code: &[u32]| d.create_shader_module(&vk::ShaderModuleCreateInfo::default().code(code), None).expect("module");
        let stages = [
            vk::PipelineShaderStageCreateInfo::default().stage(vk::ShaderStageFlags::VERTEX).module(module(&spirv(SHADER, naga::ShaderStage::Vertex, "vs"))).name(c"vs"),
            vk::PipelineShaderStageCreateInfo::default().stage(vk::ShaderStageFlags::FRAGMENT).module(module(&spirv(SHADER, naga::ShaderStage::Fragment, "fs"))).name(c"fs"),
        ];
        let strides = [vk::VertexInputBindingDescription { binding: 0, stride: VERTEX_BYTES, input_rate: vk::VertexInputRate::VERTEX }];
        let attribute = |location, format, offset| vk::VertexInputAttributeDescription { location, binding: 0, format, offset };
        let attributes = [attribute(0, vk::Format::R32G32B32_SFLOAT, 0), attribute(1, vk::Format::R32G32_SFLOAT, 12), attribute(2, vk::Format::R32_SINT, 20)];
        let input = vk::PipelineVertexInputStateCreateInfo::default().vertex_binding_descriptions(&strides).vertex_attribute_descriptions(&attributes);
        let assembly = vk::PipelineInputAssemblyStateCreateInfo::default().topology(vk::PrimitiveTopology::TRIANGLE_LIST);
        let area = vk::Rect2D { offset: Default::default(), extent: vk::Extent2D { width: w, height: h } };
        let (viewports, scissors) = ([vk::Viewport { x: 0.0, y: 0.0, width: w as f32, height: h as f32, min_depth: 0.0, max_depth: 1.0 }], [area]);
        let viewport = vk::PipelineViewportStateCreateInfo::default().viewports(&viewports).scissors(&scissors);
        let raster = vk::PipelineRasterizationStateCreateInfo::default().polygon_mode(vk::PolygonMode::FILL).cull_mode(vk::CullModeFlags::NONE).line_width(1.0);
        let samples = vk::PipelineMultisampleStateCreateInfo::default().rasterization_samples(vk::SampleCountFlags::TYPE_1);
        let depth_state = vk::PipelineDepthStencilStateCreateInfo::default().depth_test_enable(true).depth_write_enable(true).depth_compare_op(vk::CompareOp::GREATER);
        let blends = [vk::PipelineColorBlendAttachmentState::default().color_write_mask(vk::ColorComponentFlags::RGBA); 2];
        let blend = vk::PipelineColorBlendStateCreateInfo::default().attachments(&blends);
        let info = vk::GraphicsPipelineCreateInfo::default().stages(&stages).vertex_input_state(&input).input_assembly_state(&assembly).viewport_state(&viewport)
            .rasterization_state(&raster).multisample_state(&samples).depth_stencil_state(&depth_state).color_blend_state(&blend).layout(layout).render_pass(pass);
        let pipeline = d.create_graphics_pipelines(vk::PipelineCache::null(), &[info], None).expect("pipeline")[0];

        let commands = d.allocate_command_buffers(&vk::CommandBufferAllocateInfo::default().command_pool(self.pool).command_buffer_count(1)).expect("commands")[0];
        d.begin_command_buffer(commands, &vk::CommandBufferBeginInfo::default()).expect("begin");
        let move_to = |from, to, src_access, dst_access, src_stage, dst_stage| d.cmd_pipeline_barrier(commands, src_stage, dst_stage, Default::default(), &[], &[],
            &[vk::ImageMemoryBarrier::default().image(albedo).old_layout(from).new_layout(to).src_access_mask(src_access).dst_access_mask(dst_access).subresource_range(range(color))]);
        let (transfer, written) = (vk::PipelineStageFlags::TRANSFER, vk::AccessFlags::TRANSFER_WRITE);
        move_to(vk::ImageLayout::UNDEFINED, vk::ImageLayout::TRANSFER_DST_OPTIMAL, vk::AccessFlags::empty(), written, vk::PipelineStageFlags::TOP_OF_PIPE, transfer);
        d.cmd_copy_buffer_to_image(commands, staging, albedo, vk::ImageLayout::TRANSFER_DST_OPTIMAL, &[region(tw, th)]);
        move_to(vk::ImageLayout::TRANSFER_DST_OPTIMAL, vk::ImageLayout::SHADER_READ_ONLY_OPTIMAL, written, vk::AccessFlags::SHADER_READ, transfer, vk::PipelineStageFlags::FRAGMENT_SHADER);
        let clears = [
            vk::ClearValue { color: vk::ClearColorValue { float32: [0.0; 4] } },
            vk::ClearValue { color: vk::ClearColorValue { int32: [-1, 0, 0, 0] } },
            vk::ClearValue { depth_stencil: vk::ClearDepthStencilValue { depth: 0.0, stencil: 0 } },
        ];
        d.cmd_begin_render_pass(commands, &vk::RenderPassBeginInfo::default().render_pass(pass).framebuffer(frame).render_area(area).clear_values(&clears), vk::SubpassContents::INLINE);
        d.cmd_bind_pipeline(commands, vk::PipelineBindPoint::GRAPHICS, pipeline);
        d.cmd_bind_descriptor_sets(commands, vk::PipelineBindPoint::GRAPHICS, layout, 0, &sets, &[]);
        d.cmd_bind_vertex_buffers(commands, 0, &[vertices], &[0]);
        d.cmd_draw(commands, job.vertices.len() as u32 / VERTEX_BYTES, 1, 0, 0);
        d.cmd_end_render_pass(commands);
        for (image, buffer) in [(linear, linear_out), (ids, ids_out)] {
            d.cmd_copy_image_to_buffer(commands, image, vk::ImageLayout::TRANSFER_SRC_OPTIMAL, buffer, &[region(w, h)]);
        }
        let host = [vk::MemoryBarrier::default().src_access_mask(written).dst_access_mask(vk::AccessFlags::HOST_READ)];
        d.cmd_pipeline_barrier(commands, transfer, vk::PipelineStageFlags::HOST, Default::default(), &host, &[], &[]);
        d.end_command_buffer(commands).expect("end");
        d.queue_submit(self.queue, &[vk::SubmitInfo::default().command_buffers(&[commands])], vk::Fence::null()).expect("submit");
        d.queue_wait_idle(self.queue).expect("wait");
        let read = |memory, bytes: u64| {
            let from = d.map_memory(memory, 0, vk::WHOLE_SIZE, Default::default()).expect("map") as *const u8;
            std::slice::from_raw_parts(from, bytes as usize).to_vec()
        };
        Image { linear: read(linear_memory, pixels * 16), ids: read(ids_memory, pixels * 4) }
    }
}
fn range(aspect: vk::ImageAspectFlags) -> vk::ImageSubresourceRange {
    vk::ImageSubresourceRange { aspect_mask: aspect, base_mip_level: 0, level_count: 1, base_array_layer: 0, layer_count: 1 }
}
fn region(width: u32, height: u32) -> vk::BufferImageCopy {
    vk::BufferImageCopy::default().image_extent(vk::Extent3D { width, height, depth: 1 })
        .image_subresource(vk::ImageSubresourceLayers { aspect_mask: vk::ImageAspectFlags::COLOR, mip_level: 0, base_array_layer: 0, layer_count: 1 })
}
