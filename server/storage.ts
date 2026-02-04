import { type User, type UpsertUser, type Project, type InsertProject, type ProjectChat, type InsertProjectChat, type ChatMessage, type InsertChatMessage, type ProjectVersion, type Task, type InsertTask, type Sprint } from "@shared/schema";
import { randomUUID } from "crypto";

export interface IStorage {
  getUser(id: string): Promise<User | undefined>;
  getUserByEmail(email: string): Promise<User | undefined>;
  createUser(user: UpsertUser): Promise<User>;
  
  getProjects(): Promise<Project[]>;
  getProject(id: string): Promise<Project | undefined>;
  createProject(project: InsertProject): Promise<Project>;
  updateProject(id: string, updates: Partial<Project>): Promise<Project | undefined>;
  deleteProject(id: string): Promise<boolean>;
  
  getProjectChats(projectId: string): Promise<ProjectChat[]>;
  getProjectChat(chatId: string): Promise<ProjectChat | undefined>;
  createProjectChat(chat: InsertProjectChat): Promise<ProjectChat>;
  updateProjectChat(id: string, updates: Partial<ProjectChat>): Promise<ProjectChat | undefined>;
  deleteProjectChat(id: string): Promise<boolean>;
  
  getMessages(chatId: string): Promise<ChatMessage[]>;
  createMessage(message: InsertChatMessage): Promise<ChatMessage>;
  
  getVersions(projectId: string): Promise<ProjectVersion[]>;
  createVersion(projectId: string, description: string): Promise<ProjectVersion>;
  
  getTasks(): Promise<Task[]>;
  getTask(id: string): Promise<Task | undefined>;
  createTask(task: InsertTask): Promise<Task>;
  updateTask(id: string, updates: Partial<Task>): Promise<Task | undefined>;
  deleteTask(id: string): Promise<boolean>;
  
  getSprints(): Promise<Sprint[]>;
  getSprint(id: string): Promise<Sprint | undefined>;
}

export class MemStorage implements IStorage {
  private users: Map<string, User>;
  private projects: Map<string, Project>;
  private projectChats: Map<string, ProjectChat>;
  private messages: Map<string, ChatMessage[]>;
  private versions: Map<string, ProjectVersion[]>;
  private tasks: Map<string, Task>;
  private sprints: Map<string, Sprint>;

  constructor() {
    this.users = new Map();
    this.projects = new Map();
    this.projectChats = new Map();
    this.messages = new Map();
    this.versions = new Map();
    this.tasks = new Map();
    this.sprints = new Map();
    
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

    const seedChats: ProjectChat[] = [
      {
        id: "chat-1",
        projectId: "proj-1",
        title: "Initial Stage Concepts",
        createdAt: "2026-01-15T10:30:00Z",
        updatedAt: "2026-01-15T10:35:00Z",
      },
      {
        id: "chat-2",
        projectId: "proj-1",
        title: "Lighting Design Ideas",
        createdAt: "2026-01-16T09:00:00Z",
        updatedAt: "2026-01-16T11:30:00Z",
      },
      {
        id: "chat-3",
        projectId: "proj-1",
        title: "Props and Furniture",
        createdAt: "2026-01-17T14:00:00Z",
        updatedAt: "2026-01-17T15:45:00Z",
      },
      {
        id: "chat-4",
        projectId: "proj-2",
        title: "Loft Layout Discussion",
        createdAt: "2026-01-10T09:00:00Z",
        updatedAt: "2026-01-10T10:30:00Z",
      },
      {
        id: "chat-5",
        projectId: "proj-3",
        title: "Chase Scene Environment",
        createdAt: "2026-01-05T15:20:00Z",
        updatedAt: "2026-01-05T15:28:00Z",
      },
      {
        id: "chat-6",
        projectId: "proj-3",
        title: "Neon Signage Designs",
        createdAt: "2026-01-12T10:00:00Z",
        updatedAt: "2026-01-12T12:00:00Z",
      },
    ];
    seedChats.forEach((c) => this.projectChats.set(c.id, c));

    this.messages.set("chat-1", [
      {
        id: "msg-1",
        projectId: "proj-1",
        chatId: "chat-1",
        role: "user",
        content: "Generate a minimal stage design for Hamlet with strong vertical elements and dramatic lighting.",
        createdAt: "2026-01-15T10:32:00Z",
      },
      {
        id: "msg-2",
        projectId: "proj-1",
        chatId: "chat-1",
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

    this.messages.set("chat-5", [
      {
        id: "msg-5",
        projectId: "proj-3",
        chatId: "chat-5",
        role: "user",
        content: "Create a cyberpunk cityscape interior for a chase scene. Needs multiple levels and escape routes.",
        createdAt: "2026-01-05T15:22:00Z",
      },
      {
        id: "msg-6",
        projectId: "proj-3",
        chatId: "chat-5",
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

    const seedSprints: Sprint[] = [
      {
        id: "sprint-1",
        name: "Sprint 1 - Foundation",
        goal: "Complete initial design concepts for all active projects",
        startDate: "2026-01-13T00:00:00Z",
        endDate: "2026-01-27T00:00:00Z",
        status: "active",
      },
      {
        id: "sprint-2",
        name: "Sprint 2 - Refinement",
        goal: "Finalize CAD exports and high-fidelity renders",
        startDate: "2026-01-27T00:00:00Z",
        endDate: "2026-02-10T00:00:00Z",
        status: "planning",
      },
    ];
    seedSprints.forEach((s) => this.sprints.set(s.id, s));

    const seedTasks: Task[] = [
      {
        id: "task-1",
        title: "Review Hamlet lighting concepts",
        description: "Review the initial lighting concepts and provide feedback on dramatic shadows",
        status: "in-progress",
        priority: "high",
        projectId: "proj-1",
        sprintId: "sprint-1",
        assignee: "Alex Chen",
        dueDate: "2026-01-20T00:00:00Z",
        tags: ["lighting", "review"],
        storyPoints: 3,
        createdAt: "2026-01-15T10:00:00Z",
        updatedAt: "2026-01-18T14:00:00Z",
      },
      {
        id: "task-2",
        title: "Export CAD files for stage model",
        description: "Generate DXF and OBJ exports for the Hamlet stage model",
        status: "todo",
        priority: "medium",
        projectId: "proj-1",
        sprintId: "sprint-1",
        assignee: "Alex Chen",
        dueDate: "2026-01-22T00:00:00Z",
        tags: ["cad", "export"],
        storyPoints: 2,
        createdAt: "2026-01-16T09:00:00Z",
        updatedAt: "2026-01-16T09:00:00Z",
      },
      {
        id: "task-3",
        title: "Finalize cyberpunk neon palette",
        description: "Select final neon color palette for the chase scene set",
        status: "review",
        priority: "high",
        projectId: "proj-3",
        sprintId: "sprint-1",
        assignee: "Jordan Lee",
        dueDate: "2026-01-19T00:00:00Z",
        tags: ["color", "design"],
        storyPoints: 2,
        createdAt: "2026-01-14T11:00:00Z",
        updatedAt: "2026-01-18T16:00:00Z",
      },
      {
        id: "task-4",
        title: "Create walkthrough animation",
        description: "Generate a 60-second walkthrough animation for client presentation",
        status: "todo",
        priority: "urgent",
        projectId: "proj-3",
        sprintId: "sprint-1",
        assignee: "Jordan Lee",
        dueDate: "2026-01-21T00:00:00Z",
        tags: ["animation", "video"],
        storyPoints: 5,
        createdAt: "2026-01-17T08:00:00Z",
        updatedAt: "2026-01-17T08:00:00Z",
      },
      {
        id: "task-5",
        title: "Research sustainable materials",
        description: "Research eco-friendly materials for the sustainable pavilion project",
        status: "done",
        priority: "medium",
        projectId: "proj-4",
        sprintId: "sprint-1",
        assignee: "Sam Rivera",
        tags: ["research", "materials"],
        storyPoints: 3,
        createdAt: "2026-01-10T10:00:00Z",
        updatedAt: "2026-01-15T12:00:00Z",
      },
      {
        id: "task-6",
        title: "Update loft interior mood board",
        description: "Add new industrial inspiration images to the mood board",
        status: "backlog",
        priority: "low",
        projectId: "proj-2",
        tags: ["mood-board", "inspiration"],
        storyPoints: 1,
        createdAt: "2026-01-12T14:00:00Z",
        updatedAt: "2026-01-12T14:00:00Z",
      },
      {
        id: "task-7",
        title: "Client meeting preparation",
        description: "Prepare presentation materials for the concert stage concept review",
        status: "todo",
        priority: "high",
        projectId: "proj-5",
        sprintId: "sprint-1",
        assignee: "Alex Chen",
        dueDate: "2026-01-23T00:00:00Z",
        tags: ["meeting", "presentation"],
        storyPoints: 2,
        createdAt: "2026-01-18T09:00:00Z",
        updatedAt: "2026-01-18T09:00:00Z",
      },
      {
        id: "task-8",
        title: "Fix 3D model texture mapping",
        description: "Resolve texture stretching issues on curved surfaces",
        status: "in-progress",
        priority: "medium",
        projectId: "proj-1",
        sprintId: "sprint-1",
        assignee: "Sam Rivera",
        tags: ["3d", "bug-fix"],
        storyPoints: 3,
        createdAt: "2026-01-17T15:00:00Z",
        updatedAt: "2026-01-18T11:00:00Z",
      },
    ];
    seedTasks.forEach((t) => this.tasks.set(t.id, t));
  }

  async getUser(id: string): Promise<User | undefined> {
    return this.users.get(id);
  }

  async getUserByEmail(email: string): Promise<User | undefined> {
    return Array.from(this.users.values()).find(
      (user) => user.email === email,
    );
  }

  async createUser(insertUser: UpsertUser): Promise<User> {
    const id = insertUser.id || randomUUID();
    const now = new Date();
    const user: User = { 
      ...insertUser, 
      id,
      email: insertUser.email || null,
      createdAt: now,
      updatedAt: now,
      passwordHash: insertUser.passwordHash || null,
      firstName: insertUser.firstName || null,
      lastName: insertUser.lastName || null,
      profileImageUrl: insertUser.profileImageUrl || null,
      googleId: insertUser.googleId || null,
      twitterId: insertUser.twitterId || null,
      authProvider: insertUser.authProvider || null,
    };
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

  async getProjectChats(projectId: string): Promise<ProjectChat[]> {
    return Array.from(this.projectChats.values())
      .filter(chat => chat.projectId === projectId)
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  }

  async getProjectChat(chatId: string): Promise<ProjectChat | undefined> {
    return this.projectChats.get(chatId);
  }

  async createProjectChat(insertChat: InsertProjectChat): Promise<ProjectChat> {
    const id = `chat-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const chat: ProjectChat = {
      ...insertChat,
      id,
      createdAt: now,
      updatedAt: now,
    };
    this.projectChats.set(id, chat);
    return chat;
  }

  async updateProjectChat(id: string, updates: Partial<ProjectChat>): Promise<ProjectChat | undefined> {
    const chat = this.projectChats.get(id);
    if (!chat) return undefined;
    
    const updated: ProjectChat = {
      ...chat,
      ...updates,
      updatedAt: new Date().toISOString(),
    };
    this.projectChats.set(id, updated);
    return updated;
  }

  async deleteProjectChat(id: string): Promise<boolean> {
    this.messages.delete(id);
    return this.projectChats.delete(id);
  }

  async getMessages(chatId: string): Promise<ChatMessage[]> {
    return this.messages.get(chatId) || [];
  }

  async createMessage(insertMessage: InsertChatMessage): Promise<ChatMessage> {
    const id = `msg-${randomUUID().slice(0, 8)}`;
    const message: ChatMessage = {
      ...insertMessage,
      id,
      createdAt: new Date().toISOString(),
    };
    
    const chatMessages = this.messages.get(insertMessage.chatId) || [];
    chatMessages.push(message);
    this.messages.set(insertMessage.chatId, chatMessages);
    
    await this.updateProjectChat(insertMessage.chatId, {});
    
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

  async getTasks(): Promise<Task[]> {
    return Array.from(this.tasks.values()).sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    );
  }

  async getTask(id: string): Promise<Task | undefined> {
    return this.tasks.get(id);
  }

  async createTask(insertTask: InsertTask): Promise<Task> {
    const id = `task-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const task: Task = {
      id,
      title: insertTask.title,
      description: insertTask.description || "",
      status: insertTask.status || "backlog",
      priority: insertTask.priority || "medium",
      projectId: insertTask.projectId,
      sprintId: insertTask.sprintId,
      assignee: insertTask.assignee,
      dueDate: insertTask.dueDate,
      tags: insertTask.tags || [],
      storyPoints: insertTask.storyPoints,
      createdAt: now,
      updatedAt: now,
    };
    this.tasks.set(id, task);
    return task;
  }

  async updateTask(id: string, updates: Partial<Task>): Promise<Task | undefined> {
    const task = this.tasks.get(id);
    if (!task) return undefined;
    
    const updated: Task = {
      ...task,
      ...updates,
      updatedAt: new Date().toISOString(),
    };
    this.tasks.set(id, updated);
    return updated;
  }

  async deleteTask(id: string): Promise<boolean> {
    return this.tasks.delete(id);
  }

  async getSprints(): Promise<Sprint[]> {
    return Array.from(this.sprints.values());
  }

  async getSprint(id: string): Promise<Sprint | undefined> {
    return this.sprints.get(id);
  }
}

export const storage = new MemStorage();
