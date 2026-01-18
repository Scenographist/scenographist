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
  createdAt: string;
  updatedAt: string;
}

export interface InsertProject {
  title: string;
  category: ProjectCategory;
  chatType: ChatType;
  designIntent: DesignIntent;
  spatialConstraints: SpatialConstraints;
}

export interface ChatMessage {
  id: string;
  projectId: string;
  role: "user" | "assistant";
  content: string;
  attachments?: FileAttachment[];
  outputs?: AIOutput[];
  createdAt: string;
}

export interface InsertChatMessage {
  projectId: string;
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
    styles: z.array(z.string()).min(1, "Select at least one style"),
    mood: z.string().min(1, "Mood is required"),
    colorPalette: z.string(),
    budgetLevel: z.enum(["low", "medium", "high", "unlimited"]),
  }),
  spatialConstraints: z.object({
    width: z.number().optional(),
    depth: z.number().optional(),
    height: z.number().optional(),
    audienceCapacity: z.number().optional(),
  }),
});

export type InsertProjectSchema = z.infer<typeof insertProjectSchema>;
