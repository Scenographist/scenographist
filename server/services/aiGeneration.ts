import axios from "axios";

export interface GenerationRequest {
  prompt: string;
  mode: "Image" | "Video" | "3D" | "CAD";
  category: string;
  styles: string[];
  colorPalette: string;
  budgetLevel: "Low" | "Medium" | "High" | "Unlimited";
  cameraView?: string;
  lightingMood?: string;
  materials?: string[];
  spatial?: {
    width?: number;
    depth?: number;
    height?: number;
    capacity?: number;
  };
}

export interface AnimateRequest {
  imageBase64: string;
  animationDescription: string;
  duration?: number;
  fps?: number;
}

export interface IterateRequest {
  projectId: string;
  basePrompt: string;
  changes: string;
  mode: "Image" | "Video" | "3D" | "CAD";
  category: string;
  styles: string[];
  budgetLevel: "Low" | "Medium" | "High" | "Unlimited";
}

export interface GenerationResult {
  success: boolean;
  mode: string;
  result?: {
    url?: string;
    base64?: string;
    format?: string;
    refinedPrompt?: string;
  };
  error?: string;
}

function buildCombinedPrompt(request: GenerationRequest): string {
  const parts: string[] = [];
  
  parts.push(`Generate a ${request.mode.toLowerCase()} for ${request.category}`);
  
  if (request.styles.length > 0) {
    parts.push(`in ${request.styles.join(", ")} style`);
  }
  
  if (request.colorPalette) {
    parts.push(`with ${request.colorPalette} color palette`);
  }
  
  if (request.budgetLevel) {
    parts.push(`at ${request.budgetLevel} budget level`);
  }
  
  if (request.lightingMood) {
    parts.push(`with ${request.lightingMood} lighting`);
  }
  
  if (request.cameraView) {
    parts.push(`from ${request.cameraView} camera angle`);
  }
  
  if (request.materials && request.materials.length > 0) {
    parts.push(`using materials: ${request.materials.join(", ")}`);
  }
  
  if (request.spatial) {
    const spatialParts: string[] = [];
    if (request.spatial.width) spatialParts.push(`${request.spatial.width}m wide`);
    if (request.spatial.depth) spatialParts.push(`${request.spatial.depth}m deep`);
    if (request.spatial.height) spatialParts.push(`${request.spatial.height}m high`);
    if (request.spatial.capacity) spatialParts.push(`capacity for ${request.spatial.capacity} people`);
    if (spatialParts.length > 0) {
      parts.push(`with dimensions: ${spatialParts.join(", ")}`);
    }
  }
  
  parts.push(`\n\nUser request: ${request.prompt}`);
  
  return parts.join(" ");
}

async function refinePromptWithGPT(combinedPrompt: string): Promise<string> {
  const openaiKey = process.env.OPENAI_API_KEY;
  
  if (!openaiKey) {
    console.log("OpenAI API key not configured, using original prompt");
    return combinedPrompt;
  }
  
  try {
    const response = await axios.post(
      "https://api.openai.com/v1/chat/completions",
      {
        model: "gpt-4o",
        messages: [
          {
            role: "system",
            content: "You are an expert scenographer and design prompt engineer. Refine the given design prompt to be more detailed, evocative, and suitable for AI image/video/3D generation. Add specific details about ambiance, textures, lighting qualities, spatial relationships, and atmosphere. Keep it under 500 words. Output only the refined prompt, no explanations."
          },
          {
            role: "user",
            content: combinedPrompt
          }
        ],
        temperature: 0.7,
        max_tokens: 800
      },
      {
        headers: {
          "Authorization": `Bearer ${openaiKey}`,
          "Content-Type": "application/json"
        }
      }
    );
    
    return response.data.choices[0]?.message?.content || combinedPrompt;
  } catch (error: any) {
    console.error("GPT refinement error:", error.response?.data || error.message);
    return combinedPrompt;
  }
}

async function generateImage(refinedPrompt: string): Promise<GenerationResult> {
  const hfToken = process.env.HUGGING_FACE_TOKEN;
  
  if (!hfToken) {
    return {
      success: false,
      mode: "Image",
      error: "Hugging Face token not configured"
    };
  }
  
  const models = [
    "black-forest-labs/FLUX.1-schnell",
    "stabilityai/stable-diffusion-xl-base-1.0",
    "runwayml/stable-diffusion-v1-5"
  ];
  
  let lastError: any;
  
  for (const model of models) {
    try {
      console.log(`Trying image model: ${model}`);
      const response = await axios.post(
        `https://router.huggingface.co/hf-inference/models/${model}`,
        { inputs: refinedPrompt },
        {
          headers: {
            "Authorization": `Bearer ${hfToken}`,
            "Content-Type": "application/json",
            "Accept": "image/png"
          },
          responseType: "arraybuffer",
          timeout: 120000
        }
      );
      
      const base64 = Buffer.from(response.data).toString("base64");
      const dataUrl = `data:image/png;base64,${base64}`;
      
      console.log(`Successfully generated image with ${model}`);
      return {
        success: true,
        mode: "Image",
        result: {
          base64: dataUrl,
          format: "png",
          refinedPrompt
        }
      };
    } catch (error: any) {
      lastError = error;
      console.error(`Model ${model} failed:`, error.response?.data?.toString() || error.message);
      
      if (error.response?.status === 503) {
        console.log(`Model ${model} is loading, trying next...`);
        continue;
      }
      
      continue;
    }
  }
  
  return {
    success: false,
    mode: "Image",
    error: lastError?.message || "Image generation failed with all models"
  };
}

async function generateVideo(refinedPrompt: string): Promise<GenerationResult> {
  const hfToken = process.env.HUGGING_FACE_TOKEN;
  
  if (!hfToken) {
    return {
      success: false,
      mode: "Video",
      error: "Hugging Face token not configured"
    };
  }
  
  try {
    const response = await axios.post(
      "https://router.huggingface.co/hf-inference/models/stabilityai/stable-video-diffusion-img2vid-xt",
      { inputs: refinedPrompt },
      {
        headers: {
          "Authorization": `Bearer ${hfToken}`,
          "Content-Type": "application/json",
          "Accept": "video/mp4, application/json"
        },
        responseType: "arraybuffer",
        timeout: 180000
      }
    );
    
    const base64 = Buffer.from(response.data).toString("base64");
    const dataUrl = `data:video/mp4;base64,${base64}`;
    
    return {
      success: true,
      mode: "Video",
      result: {
        base64: dataUrl,
        format: "mp4",
        refinedPrompt
      }
    };
  } catch (error: any) {
    console.error("Video generation error:", error.response?.data?.toString() || error.message);
    
    return {
      success: false,
      mode: "Video",
      error: "Video generation is experimental. Try Image mode for best results."
    };
  }
}

async function generateCAD(refinedPrompt: string): Promise<GenerationResult> {
  const zooKey = process.env.ZOO_CAD_API_KEY;
  
  if (!zooKey) {
    return {
      success: false,
      mode: "CAD",
      error: "Zoo.dev CAD API key not configured"
    };
  }
  
  try {
    const response = await axios.post(
      "https://api.zoo.dev/ai/text-to-cad",
      {
        prompt: refinedPrompt,
        output_format: "stl"
      },
      {
        headers: {
          "Authorization": `Bearer ${zooKey}`,
          "Content-Type": "application/json"
        },
        timeout: 180000
      }
    );
    
    return {
      success: true,
      mode: "CAD",
      result: {
        url: response.data.output_url || response.data.url,
        format: "stl",
        refinedPrompt
      }
    };
  } catch (error: any) {
    console.error("CAD generation error:", error.response?.data || error.message);
    
    return {
      success: false,
      mode: "CAD",
      error: "CAD generation failed. The Zoo.dev API may be unavailable."
    };
  }
}

async function generate3D(refinedPrompt: string): Promise<GenerationResult> {
  const hfToken = process.env.HUGGING_FACE_TOKEN;
  
  if (!hfToken) {
    return {
      success: false,
      mode: "3D",
      error: "Hugging Face token not configured"
    };
  }
  
  try {
    const response = await axios.post(
      "https://router.huggingface.co/hf-inference/models/openai/point-e",
      { inputs: refinedPrompt },
      {
        headers: {
          "Authorization": `Bearer ${hfToken}`,
          "Content-Type": "application/json",
          "Accept": "application/json"
        },
        timeout: 180000
      }
    );
    
    return {
      success: true,
      mode: "3D",
      result: {
        url: response.data.url,
        format: "ply",
        refinedPrompt
      }
    };
  } catch (error: any) {
    console.error("3D generation error:", error.response?.data || error.message);
    
    return {
      success: false,
      mode: "3D",
      error: "3D generation is experimental. Try Image mode for best results."
    };
  }
}

export async function generateContent(request: GenerationRequest): Promise<GenerationResult> {
  const combinedPrompt = buildCombinedPrompt(request);
  
  console.log("Combined prompt:", combinedPrompt.substring(0, 200) + "...");
  
  const refinedPrompt = await refinePromptWithGPT(combinedPrompt);
  
  console.log("Refined prompt:", refinedPrompt.substring(0, 200) + "...");
  
  switch (request.mode) {
    case "Image":
      return generateImage(refinedPrompt);
    case "Video":
      return generateVideo(refinedPrompt);
    case "CAD":
      return generateCAD(refinedPrompt);
    case "3D":
      return generate3D(refinedPrompt);
    default:
      return {
        success: false,
        mode: request.mode,
        error: `Unknown generation mode: ${request.mode}`
      };
  }
}

export async function animateImage(request: AnimateRequest): Promise<GenerationResult> {
  const hfToken = process.env.HUGGING_FACE_TOKEN;
  
  if (!hfToken) {
    return {
      success: false,
      mode: "Video",
      error: "Hugging Face token not configured"
    };
  }
  
  try {
    const refinedDescription = await refinePromptWithGPT(
      `Create a subtle, cinematic animation: ${request.animationDescription}. Add gentle camera movement, subtle environmental motion (like breeze, light shifts, or ambient movement), and atmospheric effects.`
    );
    
    console.log("Animating image with description:", refinedDescription.substring(0, 100) + "...");
    console.log(`Animation settings: duration=${request.duration}s, fps=${request.fps}`);
    
    // Note: Hugging Face Inference API does not support image-to-video directly.
    // Image-to-video models require dedicated GPU endpoints.
    // Falling back to text-to-video generation based on the refined prompt.
    console.log("Using text-to-video generation as fallback (image-to-video requires GPU endpoints)");
    
    // Try text-to-video models available on HF Inference
    const textToVideoModels = [
      "ByteDance/AnimateDiff-Lightning",
      "damo-vilab/text-to-video-ms-1.7b"
    ];
    
    let lastError: any;
    
    for (const model of textToVideoModels) {
      try {
        console.log(`Trying text-to-video model: ${model}`);
        
        const response = await axios.post(
          `https://router.huggingface.co/hf-inference/models/${model}`,
          {
            inputs: refinedDescription,
            parameters: {
              num_frames: Math.min(Math.round((request.duration || 5) * 8), 24),
              fps: 8
            }
          },
          {
            headers: {
              "Authorization": `Bearer ${hfToken}`,
              "Content-Type": "application/json",
              "Accept": "video/mp4, application/json"
            },
            responseType: "arraybuffer",
            timeout: 300000
          }
        );
        
        const base64Video = Buffer.from(response.data).toString("base64");
        const dataUrl = `data:video/mp4;base64,${base64Video}`;
        
        console.log(`Successfully generated video with ${model}`);
        return {
          success: true,
          mode: "Video",
          result: {
            base64: dataUrl,
            format: "mp4",
            refinedPrompt: refinedDescription
          }
        };
      } catch (error: any) {
        lastError = error;
        const errorData = error.response?.data;
        let errorMsg = error.message;
        if (errorData) {
          try {
            const parsed = JSON.parse(Buffer.from(errorData).toString());
            errorMsg = parsed.error || parsed.message || error.message;
          } catch { }
        }
        console.error(`Model ${model} failed:`, errorMsg);
        
        if (error.response?.status === 503 || error.response?.status === 429) {
          console.log(`Model ${model} is loading or rate limited, trying next...`);
          continue;
        }
        continue;
      }
    }
    
    // If all text-to-video models fail, return informative error
    return {
      success: false,
      mode: "Video",
      error: "Video generation is temporarily unavailable. Image-to-video requires dedicated GPU infrastructure. Please try again later or use the 'Video' mode in a new generation request."
    };
  } catch (error: any) {
    console.error("Animation error:", error.message);
    return {
      success: false,
      mode: "Video",
      error: error.message || "Animation failed"
    };
  }
}

export async function iterateDesign(request: IterateRequest): Promise<GenerationResult> {
  const generationRequest: GenerationRequest = {
    prompt: `${request.basePrompt}\n\nApply these changes: ${request.changes}`,
    mode: request.mode,
    category: request.category,
    styles: request.styles,
    colorPalette: "",
    budgetLevel: request.budgetLevel
  };
  
  const combinedPrompt = buildCombinedPrompt(generationRequest);
  const refinedPrompt = await refinePromptWithGPT(combinedPrompt);
  
  console.log("Iteration prompt:", refinedPrompt.substring(0, 200) + "...");
  
  switch (request.mode) {
    case "Image":
      return generateImage(refinedPrompt);
    case "Video":
      return generateVideo(refinedPrompt);
    case "CAD":
      return generateCAD(refinedPrompt);
    case "3D":
      return generate3D(refinedPrompt);
    default:
      return generateImage(refinedPrompt);
  }
}
