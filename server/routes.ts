import type { Express } from "express";
import { createServer, type Server } from "http";
import { storage } from "./storage";
import { insertProjectSchema, insertTaskSchema } from "@shared/schema";
import { z } from "zod";
import { rateLimit, securityHeaders, sanitizeBody } from "./middleware/security";
import { stripeService } from "./stripeService";
import { generateContent, animateImage, iterateDesign, type GenerationRequest, type AnimateRequest, type IterateRequest } from "./services/aiGeneration";


const messageSchema = z.object({
  content: z.string().min(1, "Message content is required"),
  attachments: z.array(z.object({
    id: z.string(),
    name: z.string(),
    type: z.enum(["image", "cad", "pdf", "other"]),
    size: z.number(),
    url: z.string(),
  })).optional(),
});

const updateProjectSchema = z.object({
  title: z.string().optional(),
  status: z.enum(["draft", "active", "completed"]).optional(),
  instructions: z.string().optional(),
}).passthrough();

const generateSchema = z.object({
  prompt: z.string().min(1, "Prompt is required"),
  mode: z.enum(["Image", "Video", "3D", "CAD"]),
  category: z.string().default("Set Design"),
  styles: z.array(z.string()).default([]),
  colorPalette: z.string().default(""),
  budgetLevel: z.enum(["Low", "Medium", "High", "Unlimited"]).default("Medium"),
  cameraView: z.string().optional(),
  lightingMood: z.string().optional(),
  materials: z.array(z.string()).optional(),
  spatial: z.object({
    width: z.number().optional(),
    depth: z.number().optional(),
    height: z.number().optional(),
    capacity: z.number().optional(),
  }).optional(),
});

const animateSchema = z.object({
  imageBase64: z.string().min(1, "Image data is required"),
  animationDescription: z.string().min(1, "Animation description is required"),
  duration: z.number().min(1).max(30).default(5),
  fps: z.number().min(12).max(60).default(24),
});

const iterateSchema = z.object({
  projectId: z.string().min(1, "Project ID is required"),
  basePrompt: z.string().min(1, "Base prompt is required"),
  changes: z.string().min(1, "Changes description is required"),
  mode: z.enum(["Image", "Video", "3D", "CAD"]).default("Image"),
  category: z.string().default("Set Design"),
  styles: z.array(z.string()).default([]),
  budgetLevel: z.enum(["Low", "Medium", "High", "Unlimited"]).default("Medium"),
});

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  
  app.use(securityHeaders);
  app.use(sanitizeBody);

  app.get("/api/health", (req, res) => {
    res.json({ status: "ok", timestamp: new Date().toISOString() });
  });

  app.post("/api/generate", rateLimit("messages"), async (req, res) => {
    try {
      const validatedData = generateSchema.parse(req.body);
      
      console.log(`Generation request: mode=${validatedData.mode}, prompt="${validatedData.prompt.substring(0, 50)}..."`);
      
      const result = await generateContent(validatedData as GenerationRequest);
      
      if (result.success) {
        res.json(result);
      } else {
        const errorMsg = result.error?.toLowerCase() || "";
        
        if (errorMsg.includes("loading") || errorMsg.includes("503")) {
          return res.status(503).json({ ...result, retryable: true });
        }
        if (errorMsg.includes("not configured") || errorMsg.includes("token")) {
          return res.status(503).json({ ...result, retryable: false });
        }
        if (errorMsg.includes("quota") || errorMsg.includes("rate limit")) {
          return res.status(429).json({ ...result, retryable: true });
        }
        
        res.status(500).json(result);
      }
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ 
          success: false, 
          error: "Validation failed", 
          details: error.issues 
        });
      }
      console.error("Generation error:", error);
      res.status(500).json({ 
        success: false, 
        error: error.message || "Generation failed" 
      });
    }
  });

  app.post("/api/animate", rateLimit("messages"), async (req, res) => {
    try {
      const validatedData = animateSchema.parse(req.body);
      
      console.log(`Animation request: description="${validatedData.animationDescription.substring(0, 50)}..."`);
      
      const result = await animateImage(validatedData as AnimateRequest);
      
      if (result.success) {
        res.json(result);
      } else {
        const errorMsg = result.error?.toLowerCase() || "";
        
        if (errorMsg.includes("loading") || errorMsg.includes("503")) {
          return res.status(503).json({ ...result, retryable: true });
        }
        if (errorMsg.includes("not configured") || errorMsg.includes("token")) {
          return res.status(503).json({ ...result, retryable: false });
        }
        if (errorMsg.includes("quota") || errorMsg.includes("rate limit")) {
          return res.status(429).json({ ...result, retryable: true });
        }
        
        res.status(500).json(result);
      }
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ 
          success: false, 
          error: "Validation failed", 
          details: error.issues 
        });
      }
      console.error("Animation error:", error);
      res.status(500).json({ 
        success: false, 
        error: error.message || "Animation failed" 
      });
    }
  });

  app.post("/api/iterate", rateLimit("messages"), async (req, res) => {
    try {
      const validatedData = iterateSchema.parse(req.body);
      
      console.log(`Iteration request: projectId=${validatedData.projectId}, changes="${validatedData.changes.substring(0, 50)}..."`);
      
      const result = await iterateDesign(validatedData as IterateRequest);
      
      if (result.success) {
        // Create a version record for this iteration
        let version = null;
        if (validatedData.projectId) {
          try {
            version = await storage.createVersion(
              validatedData.projectId, 
              `Iteration: ${validatedData.changes.substring(0, 100)}${validatedData.changes.length > 100 ? '...' : ''}`
            );
          } catch (versionError) {
            console.error("Failed to create version:", versionError);
          }
        }
        
        res.json({
          ...result,
          projectId: validatedData.projectId,
          iteration: {
            basePrompt: validatedData.basePrompt,
            changes: validatedData.changes,
            timestamp: new Date().toISOString()
          },
          version
        });
      } else {
        const errorMsg = result.error?.toLowerCase() || "";
        
        if (errorMsg.includes("loading") || errorMsg.includes("503")) {
          return res.status(503).json({ ...result, retryable: true });
        }
        if (errorMsg.includes("not configured") || errorMsg.includes("token")) {
          return res.status(503).json({ ...result, retryable: false });
        }
        if (errorMsg.includes("quota") || errorMsg.includes("rate limit")) {
          return res.status(429).json({ ...result, retryable: true });
        }
        
        res.status(500).json(result);
      }
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ 
          success: false, 
          error: "Validation failed", 
          details: error.issues 
        });
      }
      console.error("Iteration error:", error);
      res.status(500).json({ 
        success: false, 
        error: error.message || "Iteration failed" 
      });
    }
  });

  app.get("/api/projects", async (req, res) => {
    try {
      const projects = await storage.getProjects();
      res.json(projects);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch projects" });
    }
  });

  app.get("/api/projects/:id", async (req, res) => {
    try {
      const project = await storage.getProject(req.params.id);
      if (!project) {
        return res.status(404).json({ error: "Project not found" });
      }
      res.json(project);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch project" });
    }
  });

  app.post("/api/projects", async (req, res) => {
    try {
      const validatedData = insertProjectSchema.parse(req.body);
      const project = await storage.createProject(validatedData);
      res.status(201).json(project);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: error.issues });
      }
      res.status(500).json({ error: "Failed to create project" });
    }
  });

  app.patch("/api/projects/:id", async (req, res) => {
    try {
      const validatedData = updateProjectSchema.parse(req.body);
      const project = await storage.updateProject(req.params.id, validatedData);
      if (!project) {
        return res.status(404).json({ error: "Project not found" });
      }
      res.json(project);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: error.issues });
      }
      res.status(500).json({ error: "Failed to update project" });
    }
  });

  app.delete("/api/projects/:id", async (req, res) => {
    try {
      const deleted = await storage.deleteProject(req.params.id);
      if (!deleted) {
        return res.status(404).json({ error: "Project not found" });
      }
      res.status(204).send();
    } catch (error) {
      res.status(500).json({ error: "Failed to delete project" });
    }
  });

  app.get("/api/projects/:id/chats", async (req, res) => {
    try {
      const project = await storage.getProject(req.params.id);
      if (!project) {
        return res.status(404).json({ error: "Project not found" });
      }
      const chats = await storage.getProjectChats(req.params.id);
      res.json(chats);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch chats" });
    }
  });

  app.post("/api/projects/:id/chats", async (req, res) => {
    try {
      const project = await storage.getProject(req.params.id);
      if (!project) {
        return res.status(404).json({ error: "Project not found" });
      }
      const chat = await storage.createProjectChat({
        projectId: req.params.id,
        title: req.body.title || "New Chat",
      });
      res.status(201).json(chat);
    } catch (error) {
      res.status(500).json({ error: "Failed to create chat" });
    }
  });

  app.patch("/api/chats/:chatId", async (req, res) => {
    try {
      const chat = await storage.updateProjectChat(req.params.chatId, req.body);
      if (!chat) {
        return res.status(404).json({ error: "Chat not found" });
      }
      res.json(chat);
    } catch (error) {
      res.status(500).json({ error: "Failed to update chat" });
    }
  });

  app.delete("/api/chats/:chatId", async (req, res) => {
    try {
      const deleted = await storage.deleteProjectChat(req.params.chatId);
      if (!deleted) {
        return res.status(404).json({ error: "Chat not found" });
      }
      res.status(204).send();
    } catch (error) {
      res.status(500).json({ error: "Failed to delete chat" });
    }
  });

  app.get("/api/chats/:chatId/messages", async (req, res) => {
    try {
      const chat = await storage.getProjectChat(req.params.chatId);
      if (!chat) {
        return res.status(404).json({ error: "Chat not found" });
      }
      const messages = await storage.getMessages(req.params.chatId);
      res.json(messages);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch messages" });
    }
  });

  app.post("/api/chats/:chatId/messages", rateLimit("messages"), async (req, res) => {
    try {
      const chatId = String(req.params.chatId);
      const validatedData = messageSchema.parse(req.body);
      const chat = await storage.getProjectChat(chatId);
      if (!chat) {
        return res.status(404).json({ error: "Chat not found" });
      }
      
      const project = await storage.getProject(chat.projectId);
      if (!project) {
        return res.status(404).json({ error: "Project not found" });
      }

      const userMessage = await storage.createMessage({
        projectId: chat.projectId,
        chatId,
        role: "user",
        content: validatedData.content,
        attachments: validatedData.attachments,
      });

      const aiResponse = await generateAIResponse(project.chatType, req.body.content, project);
      const assistantMessage = await storage.createMessage({
        projectId: chat.projectId,
        chatId,
        role: "assistant",
        content: aiResponse.content,
        outputs: aiResponse.outputs,
      });

      await storage.updateProject(chat.projectId, { status: "active" });

      res.status(201).json({
        userMessage,
        assistantMessage,
      });
    } catch (error) {
      res.status(500).json({ error: "Failed to send message" });
    }
  });

  app.get("/api/projects/:id/versions", async (req, res) => {
    try {
      const project = await storage.getProject(req.params.id);
      if (!project) {
        return res.status(404).json({ error: "Project not found" });
      }
      const versions = await storage.getVersions(req.params.id);
      res.json(versions);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch versions" });
    }
  });

  app.post("/api/projects/:id/versions", async (req, res) => {
    try {
      const project = await storage.getProject(req.params.id);
      if (!project) {
        return res.status(404).json({ error: "Project not found" });
      }
      const version = await storage.createVersion(req.params.id, req.body.description);
      res.status(201).json(version);
    } catch (error) {
      res.status(500).json({ error: "Failed to create version" });
    }
  });

  app.get("/api/tasks", async (req, res) => {
    try {
      const tasks = await storage.getTasks();
      res.json(tasks);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch tasks" });
    }
  });

  app.get("/api/tasks/:id", async (req, res) => {
    try {
      const task = await storage.getTask(req.params.id);
      if (!task) {
        return res.status(404).json({ error: "Task not found" });
      }
      res.json(task);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch task" });
    }
  });

  app.post("/api/tasks", async (req, res) => {
    try {
      const validatedData = insertTaskSchema.parse(req.body);
      const task = await storage.createTask(validatedData);
      res.status(201).json(task);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: error.issues });
      }
      res.status(500).json({ error: "Failed to create task" });
    }
  });

  app.patch("/api/tasks/:id", async (req, res) => {
    try {
      const task = await storage.updateTask(req.params.id, req.body);
      if (!task) {
        return res.status(404).json({ error: "Task not found" });
      }
      res.json(task);
    } catch (error) {
      res.status(500).json({ error: "Failed to update task" });
    }
  });

  app.delete("/api/tasks/:id", async (req, res) => {
    try {
      const deleted = await storage.deleteTask(req.params.id);
      if (!deleted) {
        return res.status(404).json({ error: "Task not found" });
      }
      res.status(204).send();
    } catch (error) {
      res.status(500).json({ error: "Failed to delete task" });
    }
  });

  app.get("/api/sprints", async (req, res) => {
    try {
      const sprints = await storage.getSprints();
      res.json(sprints);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch sprints" });
    }
  });

  app.get("/api/sprints/:id", async (req, res) => {
    try {
      const sprint = await storage.getSprint(req.params.id);
      if (!sprint) {
        return res.status(404).json({ error: "Sprint not found" });
      }
      res.json(sprint);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch sprint" });
    }
  });

  return httpServer;
}

async function generateAIResponse(chatType: string, userContent: string, project: any) {
  const hasOpenAI = !!process.env.OPENAI_API_KEY;
  const hasHuggingFace = !!process.env.HUGGING_FACE_TOKEN;
  
  if (!hasOpenAI && !hasHuggingFace) {
    return generateMockAIResponse(chatType, userContent);
  }
  
  const normalizeBudgetLevel = (level: string | undefined): "Low" | "Medium" | "High" | "Unlimited" => {
    if (!level) return "Medium";
    const normalized = level.toLowerCase();
    if (normalized === "low") return "Low";
    if (normalized === "high") return "High";
    if (normalized === "unlimited") return "Unlimited";
    return "Medium";
  };
  
  try {
    const result = await generateContent({
      prompt: userContent,
      mode: "Image",
      category: project?.category || "Set Design",
      styles: Array.isArray(project?.designIntent?.styles) ? project.designIntent.styles : [],
      colorPalette: typeof project?.designIntent?.colorPalette === "string" ? project.designIntent.colorPalette : "",
      budgetLevel: normalizeBudgetLevel(project?.designIntent?.budgetLevel),
      cameraView: undefined,
      lightingMood: typeof project?.designIntent?.mood === "string" ? project.designIntent.mood : undefined,
      materials: undefined,
      spatial: project?.spatialConstraints,
    });
    
    if (result.success && result.result) {
      const tierDescriptions: Record<string, string> = {
        concept: "I've analyzed your request and generated concept renders based on your vision.",
        studio: "I've created high-fidelity renders using your specifications.",
        production: "Your Production-tier request has been processed with priority."
      };
      
      return {
        content: tierDescriptions[chatType] || tierDescriptions.concept,
        outputs: [
          {
            id: `out-${Date.now()}`,
            type: "image" as const,
            url: result.result.base64 || result.result.url || "",
            prompt: result.result.refinedPrompt || userContent.slice(0, 100),
            resolution: chatType === "production" ? "8192x8192" : chatType === "studio" ? "4096x4096" : "2048x2048",
          },
        ],
      };
    } else {
      console.error("AI generation failed:", result.error);
      return generateMockAIResponse(chatType, userContent);
    }
  } catch (error) {
    console.error("AI generation error:", error);
    return generateMockAIResponse(chatType, userContent);
  }
}

function generateMockAIResponse(chatType: string, userContent: string) {
  const responses = {
    concept: {
      content: `I've analyzed your request and generated initial concept renders. These visualizations capture the essence of your design vision. In Concept mode, I'm focusing on unlimited image renders to help you explore ideas quickly.\n\nNote: Full CAD export is limited in this mode. Consider upgrading to Studio for complete CAD capabilities.`,
      outputs: [
        {
          id: `out-${Date.now()}`,
          type: "image" as const,
          url: "https://images.unsplash.com/photo-1497366216548-37526070297c?w=800&q=80",
          prompt: userContent.slice(0, 100),
          resolution: "2048x2048",
        },
      ],
    },
    studio: {
      content: `I've generated high-fidelity renders and prepared CAD outputs based on your specifications. The Studio plan allows for unlimited HD images and full CAD import/export capabilities.\n\nYou can download DXF and OBJ files from the CAD tab.`,
      outputs: [
        {
          id: `out-${Date.now()}`,
          type: "image" as const,
          url: "https://images.unsplash.com/photo-1497366216548-37526070297c?w=800&q=80",
          prompt: userContent.slice(0, 100),
          resolution: "4096x4096",
        },
        {
          id: `out-${Date.now() + 1}`,
          type: "cad" as const,
          url: "/mock/model.dxf",
          prompt: "3D model export",
          format: "DXF",
        },
      ],
    },
    production: {
      content: `Your Production-tier request has been processed with priority. I've created comprehensive outputs including high-resolution renders, animation previews, and full CAD models. Team collaboration features are enabled for this project.\n\nAll assets are ready for download and sharing with your team.`,
      outputs: [
        {
          id: `out-${Date.now()}`,
          type: "image" as const,
          url: "https://images.unsplash.com/photo-1497366216548-37526070297c?w=800&q=80",
          prompt: userContent.slice(0, 100),
          resolution: "8192x8192",
        },
        {
          id: `out-${Date.now() + 1}`,
          type: "video" as const,
          url: "/mock/walkthrough.mp4",
          prompt: "Camera walkthrough animation",
          format: "MP4",
        },
        {
          id: `out-${Date.now() + 2}`,
          type: "cad" as const,
          url: "/mock/model.obj",
          prompt: "Full 3D model with materials",
          format: "OBJ",
        },
      ],
    },
  };

  return responses[chatType as keyof typeof responses] || responses.concept;
}

export function registerStripeRoutes(app: Express) {
  app.get("/api/stripe/publishable-key", async (req, res) => {
    try {
      const publishableKey = await stripeService.getPublishableKey();
      res.json({ publishableKey });
    } catch (error) {
      console.error("Failed to get publishable key:", error);
      res.status(500).json({ error: "Failed to get Stripe configuration" });
    }
  });

  app.get("/api/stripe/products", async (req, res) => {
    try {
      const products = await stripeService.listProductsWithPrices();
      
      const productsMap = new Map();
      for (const row of products) {
        if (!productsMap.has(row.product_id)) {
          productsMap.set(row.product_id, {
            id: row.product_id,
            name: row.product_name,
            description: row.product_description,
            active: row.product_active,
            metadata: row.product_metadata,
            prices: []
          });
        }
        if (row.price_id) {
          productsMap.get(row.product_id).prices.push({
            id: row.price_id,
            unit_amount: row.unit_amount,
            currency: row.currency,
            recurring: row.recurring,
            active: row.price_active,
          });
        }
      }
      
      res.json({ data: Array.from(productsMap.values()) });
    } catch (error) {
      console.error("Failed to list products:", error);
      res.status(500).json({ error: "Failed to fetch products" });
    }
  });

  app.get("/api/stripe/prices", async (req, res) => {
    try {
      const prices = await stripeService.listPrices();
      res.json({ data: prices });
    } catch (error) {
      console.error("Failed to list prices:", error);
      res.status(500).json({ error: "Failed to fetch prices" });
    }
  });

  app.post("/api/stripe/checkout", async (req, res) => {
    try {
      const { priceId, email } = req.body;
      
      if (!priceId) {
        return res.status(400).json({ error: "Price ID is required" });
      }

      const baseUrl = `${req.protocol}://${req.get('host')}`;
      
      const session = await stripeService.createCheckoutSession(
        null,
        priceId,
        `${baseUrl}/checkout/success`,
        `${baseUrl}/checkout/cancel`,
        email
      );

      res.json({ url: session.url });
    } catch (error) {
      console.error("Failed to create checkout session:", error);
      res.status(500).json({ error: "Failed to create checkout session" });
    }
  });

  app.post("/api/stripe/portal", async (req, res) => {
    try {
      const { customerId } = req.body;
      
      if (!customerId) {
        return res.status(400).json({ error: "Customer ID is required" });
      }

      const baseUrl = `${req.protocol}://${req.get('host')}`;
      
      const session = await stripeService.createCustomerPortalSession(
        customerId,
        `${baseUrl}/projects`
      );

      res.json({ url: session.url });
    } catch (error) {
      console.error("Failed to create portal session:", error);
      res.status(500).json({ error: "Failed to create billing portal session" });
    }
  });
}
