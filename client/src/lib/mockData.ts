import type { Project, ChatMessage, ProjectVersion, AIOutput, FileAttachment } from "@shared/schema";

export const mockProjects: Project[] = [
  {
    id: "proj-1",
    title: "Hamlet Stage Design",
    category: "stage-design",
    chatType: "studio",
    status: "active",
    designIntent: {
      styles: ["minimalist", "dramatic"],
      mood: "Dark, introspective, timeless",
      colorPalette: "Deep blacks, muted grays, gold accents",
      budgetLevel: "high",
    },
    spatialConstraints: {
      width: 15,
      depth: 12,
      height: 8,
      audienceCapacity: 500,
    },
    createdAt: "2026-01-15T10:30:00Z",
    updatedAt: "2026-01-18T14:22:00Z",
  },
  {
    id: "proj-2",
    title: "Modern Loft Interior",
    category: "interior-design",
    chatType: "concept",
    status: "draft",
    designIntent: {
      styles: ["industrial", "contemporary"],
      mood: "Open, airy, urban sophistication",
      colorPalette: "Concrete grays, warm woods, copper",
      budgetLevel: "medium",
    },
    spatialConstraints: {
      width: 8,
      depth: 12,
      height: 4,
    },
    createdAt: "2026-01-10T09:00:00Z",
    updatedAt: "2026-01-16T11:45:00Z",
  },
  {
    id: "proj-3",
    title: "Sci-Fi Film Set",
    category: "film-scenography",
    chatType: "production",
    status: "active",
    designIntent: {
      styles: ["futuristic", "cyberpunk"],
      mood: "High-tech dystopia, neon-lit",
      colorPalette: "Neon blues, purples, chrome",
      budgetLevel: "unlimited",
    },
    spatialConstraints: {
      width: 25,
      depth: 30,
      height: 12,
    },
    createdAt: "2026-01-05T15:20:00Z",
    updatedAt: "2026-01-18T09:15:00Z",
  },
  {
    id: "proj-4",
    title: "Sustainable Pavilion",
    category: "architecture-concept",
    chatType: "studio",
    status: "completed",
    designIntent: {
      styles: ["organic", "sustainable"],
      mood: "Natural harmony, eco-conscious",
      colorPalette: "Earth tones, living green, natural wood",
      budgetLevel: "high",
    },
    spatialConstraints: {
      width: 20,
      depth: 20,
      height: 6,
      audienceCapacity: 200,
    },
    createdAt: "2025-12-20T08:00:00Z",
    updatedAt: "2026-01-12T16:30:00Z",
  },
  {
    id: "proj-5",
    title: "Concert Stage Concept",
    category: "set-design",
    chatType: "concept",
    status: "active",
    designIntent: {
      styles: ["dynamic", "immersive"],
      mood: "Energetic, festival atmosphere",
      colorPalette: "Vibrant gradients, LED displays",
      budgetLevel: "medium",
    },
    spatialConstraints: {
      width: 40,
      depth: 20,
      height: 15,
      audienceCapacity: 10000,
    },
    createdAt: "2026-01-08T12:00:00Z",
    updatedAt: "2026-01-17T18:00:00Z",
  },
];

export const mockMessages: Record<string, ChatMessage[]> = {
  "proj-1": [
    {
      id: "msg-1",
      projectId: "proj-1",
      role: "user",
      content: "Generate a minimal stage design for Hamlet with strong vertical elements and dramatic lighting.",
      createdAt: "2026-01-15T10:32:00Z",
    },
    {
      id: "msg-2",
      projectId: "proj-1",
      role: "assistant",
      content: "I've generated several concept renders for your Hamlet stage design. The designs feature tall monolithic structures that create a sense of isolation and psychological depth. The lighting scheme uses sharp contrasts with pools of light against deep shadows.",
      outputs: [
        {
          id: "out-1",
          type: "image",
          url: "https://images.unsplash.com/photo-1507924538820-ede94a04019d?w=800&q=80",
          prompt: "Minimalist stage design, Hamlet, vertical monoliths, dramatic side lighting, dark atmosphere",
          resolution: "2048x2048",
        },
        {
          id: "out-2",
          type: "image",
          url: "https://images.unsplash.com/photo-1503095396549-807759245b35?w=800&q=80",
          prompt: "Theatre stage, abstract geometric forms, chiaroscuro lighting, theatrical drama",
          resolution: "2048x2048",
        },
      ],
      createdAt: "2026-01-15T10:35:00Z",
    },
    {
      id: "msg-3",
      projectId: "proj-1",
      role: "user",
      content: "I like the second concept. Can you create a 3D CAD model with the throne positioned center-stage?",
      createdAt: "2026-01-15T11:00:00Z",
    },
    {
      id: "msg-4",
      projectId: "proj-1",
      role: "assistant",
      content: "I've created a 3D CAD model based on your preference. The throne is positioned center-stage with the vertical elements framing it symmetrically. The model includes proper dimensions for your 15m x 12m x 8m stage specifications.",
      outputs: [
        {
          id: "out-3",
          type: "cad",
          url: "/mock/hamlet-stage.dxf",
          prompt: "3D CAD model, stage design, center throne, vertical panels",
          format: "DXF",
        },
      ],
      createdAt: "2026-01-15T11:05:00Z",
    },
  ],
  "proj-3": [
    {
      id: "msg-5",
      projectId: "proj-3",
      role: "user",
      content: "Create a cyberpunk cityscape interior for a chase scene. Needs multiple levels and escape routes.",
      createdAt: "2026-01-05T15:22:00Z",
    },
    {
      id: "msg-6",
      projectId: "proj-3",
      role: "assistant",
      content: "Here are the initial concepts for your cyberpunk chase scene set. I've incorporated multi-level platforms, neon signage, and various escape routes including fire escapes and maintenance tunnels.",
      outputs: [
        {
          id: "out-4",
          type: "image",
          url: "https://images.unsplash.com/photo-1545486332-9e0999c535b2?w=800&q=80",
          prompt: "Cyberpunk interior, neon lights, multi-level platforms, futuristic marketplace",
          resolution: "4096x2160",
        },
        {
          id: "out-5",
          type: "video",
          url: "/mock/cyberpunk-walkthrough.mp4",
          prompt: "Camera walkthrough, cyberpunk set, dynamic lighting",
          format: "MP4",
        },
      ],
      createdAt: "2026-01-05T15:28:00Z",
    },
  ],
};

export const mockVersions: Record<string, ProjectVersion[]> = {
  "proj-1": [
    {
      id: "ver-1",
      projectId: "proj-1",
      version: 1,
      modelVersion: "Scenographist v2.1",
      timestamp: "2026-01-15T10:35:00Z",
      description: "Initial concept renders",
    },
    {
      id: "ver-2",
      projectId: "proj-1",
      version: 2,
      modelVersion: "Scenographist v2.1",
      timestamp: "2026-01-15T11:05:00Z",
      description: "Added 3D CAD model with throne",
    },
    {
      id: "ver-3",
      projectId: "proj-1",
      version: 3,
      modelVersion: "Scenographist v2.2",
      timestamp: "2026-01-18T14:22:00Z",
      description: "Refined lighting and materials",
    },
  ],
  "proj-3": [
    {
      id: "ver-4",
      projectId: "proj-3",
      version: 1,
      modelVersion: "Scenographist v2.0",
      timestamp: "2026-01-05T15:28:00Z",
      description: "Initial cyberpunk concepts",
    },
    {
      id: "ver-5",
      projectId: "proj-3",
      version: 2,
      modelVersion: "Scenographist v2.1",
      timestamp: "2026-01-18T09:15:00Z",
      description: "Added walkthrough video",
    },
  ],
};

export const styleOptions = [
  "minimalist",
  "dramatic",
  "industrial",
  "contemporary",
  "futuristic",
  "cyberpunk",
  "organic",
  "sustainable",
  "classical",
  "art-deco",
  "brutalist",
  "immersive",
  "dynamic",
  "abstract",
];

export const mockUser = {
  id: "user-1",
  name: "Alex Designer",
  email: "alex@scenographist.com",
  avatar: "AD",
};
