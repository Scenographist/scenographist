import { sql } from "drizzle-orm";
import { pgTable, text, varchar, timestamp, jsonb, integer } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

export const users = pgTable("users", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  username: text("username").notNull().unique(),
  password: text("password").notNull(),
});

export const insertUserSchema = createInsertSchema(users).pick({
  username: true,
  password: true,
});

export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof users.$inferSelect;

export type ChatType = "concept" | "studio" | "production";
export type ProjectCategory = "set-design" | "stage-design" | "film-scenography" | "interior-design" | "architecture-concept";
export type ProjectStatus = "draft" | "active" | "completed";

export const chatTypeInfo: Record<ChatType, { name: string; description: string; features: string[] }> = {
  concept: {
    name: "Concept",
    description: "Unlimited Image Renders, Basic Video & Limited CAD",
    features: ["Unlimited image renders", "Basic video generation", "Limited CAD import"],
  },
  studio: {
    name: "Studio",
    description: "Unlimited High-Fidelity Images, Unlimited SD Video/Animations, Full CAD",
    features: ["High-fidelity images", "Unlimited SD videos", "Full CAD import/export"],
  },
  production: {
    name: "Production",
    description: "Unlimited Image Renders, Team Collaboration & Custom Features",
    features: ["Unlimited renders", "Team collaboration", "Custom features", "Priority support"],
  },
};

export const categoryInfo: Record<ProjectCategory, { name: string; icon: string }> = {
  "set-design": { name: "Set Design", icon: "Clapperboard" },
  "stage-design": { name: "Stage Design", icon: "Theater" },
  "film-scenography": { name: "Film Scenography", icon: "Film" },
  "interior-design": { name: "Interior Design", icon: "Home" },
  "architecture-concept": { name: "Architecture Concept", icon: "Building2" },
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

export interface DesignIntent {
  styles: string[];
  mood: string;
  colorPalette: string;
  budgetLevel: "low" | "medium" | "high" | "unlimited";
}

export interface SpatialConstraints {
  width?: number;
  depth?: number;
  height?: number;
  audienceCapacity?: number;
}

export interface Project {
  id: string;
  title: string;
  category: ProjectCategory;
  chatType: ChatType;
  status: ProjectStatus;
  designIntent: DesignIntent;
  spatialConstraints: SpatialConstraints;
  lastMessage?: string;
  createdAt: string;
  updatedAt: string;
}

export interface InsertProject {
  title: string;
  category: ProjectCategory;
  chatType: ChatType;
  designIntent: DesignIntent;
  spatialConstraints: SpatialConstraints;
  lastMessage?: string;
}

export interface ProjectChat {
  id: string;
  projectId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface InsertProjectChat {
  projectId: string;
  title: string;
}

export interface ChatMessage {
  id: string;
  projectId: string;
  chatId: string;
  role: "user" | "assistant";
  content: string;
  attachments?: FileAttachment[];
  outputs?: AIOutput[];
  createdAt: string;
}

export interface InsertChatMessage {
  projectId: string;
  chatId: string;
  role: "user" | "assistant";
  content: string;
  attachments?: FileAttachment[];
  outputs?: AIOutput[];
}

export interface FileAttachment {
  id: string;
  name: string;
  type: "image" | "cad" | "pdf" | "other";
  size: number;
  url: string;
}

export interface AIOutput {
  id: string;
  type: "image" | "video" | "cad";
  url: string;
  prompt: string;
  resolution?: string;
  format?: string;
}

export interface ProjectVersion {
  id: string;
  projectId: string;
  version: number;
  modelVersion: string;
  timestamp: string;
  description: string;
}

export const insertProjectSchema = z.object({
  title: z.string().min(1, "Title is required"),
  category: z.enum(["set-design", "stage-design", "film-scenography", "interior-design", "architecture-concept"]),
  chatType: z.enum(["concept", "studio", "production"]),
  designIntent: z.object({
    styles: z.array(z.string()).default([]),
    mood: z.string().default(""),
    colorPalette: z.string().default(""),
    budgetLevel: z.enum(["low", "medium", "high", "unlimited"]).default("medium"),
  }),
  spatialConstraints: z.object({
    width: z.number().optional(),
    depth: z.number().optional(),
    height: z.number().optional(),
    audienceCapacity: z.number().optional(),
  }),
});

export type InsertProjectSchema = z.infer<typeof insertProjectSchema>;

export type TaskStatus = "backlog" | "todo" | "in-progress" | "review" | "done";
export type TaskPriority = "low" | "medium" | "high" | "urgent";

export interface Task {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  projectId?: string;
  sprintId?: string;
  assignee?: string;
  dueDate?: string;
  tags: string[];
  storyPoints?: number;
  createdAt: string;
  updatedAt: string;
}

export interface InsertTask {
  title: string;
  description?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  projectId?: string;
  sprintId?: string;
  assignee?: string;
  dueDate?: string;
  tags?: string[];
  storyPoints?: number;
}

export interface Sprint {
  id: string;
  name: string;
  goal?: string;
  startDate: string;
  endDate: string;
  status: "planning" | "active" | "completed";
}

export const insertTaskSchema = z.object({
  title: z.string().min(1, "Title is required"),
  description: z.string().default(""),
  status: z.enum(["backlog", "todo", "in-progress", "review", "done"]).default("backlog"),
  priority: z.enum(["low", "medium", "high", "urgent"]).default("medium"),
  projectId: z.string().optional(),
  sprintId: z.string().optional(),
  assignee: z.string().optional(),
  dueDate: z.string().optional(),
  tags: z.array(z.string()).default([]),
  storyPoints: z.number().optional(),
});

export type InsertTaskSchema = z.infer<typeof insertTaskSchema>;

export const taskStatusInfo: Record<TaskStatus, { name: string; color: string }> = {
  backlog: { name: "Backlog", color: "secondary" },
  todo: { name: "To Do", color: "outline" },
  "in-progress": { name: "In Progress", color: "default" },
  review: { name: "Review", color: "secondary" },
  done: { name: "Done", color: "secondary" },
};

export const taskPriorityInfo: Record<TaskPriority, { name: string; color: string }> = {
  low: { name: "Low", color: "secondary" },
  medium: { name: "Medium", color: "outline" },
  high: { name: "High", color: "default" },
  urgent: { name: "Urgent", color: "destructive" },
};
