import { type User, type InsertUser, type Project, type InsertProject, type ChatMessage, type InsertChatMessage, type ProjectVersion } from "@shared/schema";
import { randomUUID } from "crypto";

export interface IStorage {
  getUser(id: string): Promise<User | undefined>;
  getUserByUsername(username: string): Promise<User | undefined>;
  createUser(user: InsertUser): Promise<User>;
  
  getProjects(): Promise<Project[]>;
  getProject(id: string): Promise<Project | undefined>;
  createProject(project: InsertProject): Promise<Project>;
  updateProject(id: string, updates: Partial<Project>): Promise<Project | undefined>;
  deleteProject(id: string): Promise<boolean>;
  
  getMessages(projectId: string): Promise<ChatMessage[]>;
  createMessage(message: InsertChatMessage): Promise<ChatMessage>;
  
  getVersions(projectId: string): Promise<ProjectVersion[]>;
  createVersion(projectId: string, description: string): Promise<ProjectVersion>;
}

export class MemStorage implements IStorage {
  private users: Map<string, User>;
  private projects: Map<string, Project>;
  private messages: Map<string, ChatMessage[]>;
  private versions: Map<string, ProjectVersion[]>;

  constructor() {
    this.users = new Map();
    this.projects = new Map();
    this.messages = new Map();
    this.versions = new Map();
    
    this.seedData();
  }

  private seedData() {
    const seedProjects: Project[] = [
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

    seedProjects.forEach((p) => this.projects.set(p.id, p));

    this.messages.set("proj-1", [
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
    ]);

    this.messages.set("proj-3", [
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
        ],
        createdAt: "2026-01-05T15:28:00Z",
      },
    ]);

    this.versions.set("proj-1", [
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
    ]);

    this.versions.set("proj-3", [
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
    ]);
  }

  async getUser(id: string): Promise<User | undefined> {
    return this.users.get(id);
  }

  async getUserByUsername(username: string): Promise<User | undefined> {
    return Array.from(this.users.values()).find(
      (user) => user.username === username,
    );
  }

  async createUser(insertUser: InsertUser): Promise<User> {
    const id = randomUUID();
    const user: User = { ...insertUser, id };
    this.users.set(id, user);
    return user;
  }

  async getProjects(): Promise<Project[]> {
    return Array.from(this.projects.values()).sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    );
  }

  async getProject(id: string): Promise<Project | undefined> {
    return this.projects.get(id);
  }

  async createProject(insertProject: InsertProject): Promise<Project> {
    const id = `proj-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const project: Project = {
      ...insertProject,
      id,
      status: "draft",
      createdAt: now,
      updatedAt: now,
    };
    this.projects.set(id, project);
    return project;
  }

  async updateProject(id: string, updates: Partial<Project>): Promise<Project | undefined> {
    const project = this.projects.get(id);
    if (!project) return undefined;
    
    const updated: Project = {
      ...project,
      ...updates,
      updatedAt: new Date().toISOString(),
    };
    this.projects.set(id, updated);
    return updated;
  }

  async deleteProject(id: string): Promise<boolean> {
    return this.projects.delete(id);
  }

  async getMessages(projectId: string): Promise<ChatMessage[]> {
    return this.messages.get(projectId) || [];
  }

  async createMessage(insertMessage: InsertChatMessage): Promise<ChatMessage> {
    const id = `msg-${randomUUID().slice(0, 8)}`;
    const message: ChatMessage = {
      ...insertMessage,
      id,
      createdAt: new Date().toISOString(),
    };
    
    const projectMessages = this.messages.get(insertMessage.projectId) || [];
    projectMessages.push(message);
    this.messages.set(insertMessage.projectId, projectMessages);
    
    return message;
  }

  async getVersions(projectId: string): Promise<ProjectVersion[]> {
    return this.versions.get(projectId) || [];
  }

  async createVersion(projectId: string, description: string): Promise<ProjectVersion> {
    const projectVersions = this.versions.get(projectId) || [];
    const version: ProjectVersion = {
      id: `ver-${randomUUID().slice(0, 8)}`,
      projectId,
      version: projectVersions.length + 1,
      modelVersion: "Scenographist v2.2",
      timestamp: new Date().toISOString(),
      description,
    };
    
    projectVersions.push(version);
    this.versions.set(projectId, projectVersions);
    
    return version;
  }
}

export const storage = new MemStorage();
