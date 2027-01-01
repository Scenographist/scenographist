import { z } from "zod";
import { PROJECT_MODES, planInfo, type ProjectMode } from "./plans";
import type { ProjectParameters } from "./project-parameters";

export * from "./models/auth";

/** How a project is set up, not what the account subscribes to (plans.ts). */
export type ChatType = ProjectMode;
export type ProjectCategory = "set-design" | "stage-design" | "film-scenography" | "interior-design" | "architecture-concept";
export type ProjectStatus = "draft" | "active" | "completed";

/** Only the name: what a plan includes is in plans.ts. */
export const chatTypeInfo = Object.fromEntries(PROJECT_MODES.map((mode) => [mode, { name: planInfo[mode].name }])) as Record<ChatType, { name: string }>;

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

// Material System options
export const materialOptions = {
  primary: ["wood", "concrete", "stone", "metal", "brick"],
  secondary: ["steel", "glass", "aluminum", "copper", "brass"],
  accents: ["fabric", "leather", "led", "neon", "mirror", "ceramic"],
  sustainability: ["bamboo", "recycled-materials", "biomaterials", "cork", "reclaimed-wood"],
};

// Lighting options
export const lightingOptions = {
  types: ["natural", "neon", "led", "ambient", "dramatic", "cinematic", "warm", "cool", "mixed"],
  intensity: ["low", "medium", "high", "contrast"],
  timeReference: ["day", "night", "golden-hour", "dusk", "dawn", "artificial"],
};

// Camera/Visualization options
export const cameraOptions = [
  "top-view",
  "eye-level",
  "birds-eye",
  "worms-eye",
  "isometric",
  "perspective",
  "frontal",
  "three-quarter",
  "detail-shot",
  "wide-angle",
];

// Color palette options
export const colorPaletteOptions = {
  dominant: ["deep-blues", "warm-earth", "cool-grays", "monochrome", "vibrant", "muted", "natural", "bold"],
  mood: ["calm", "energetic", "dramatic", "serene", "mysterious", "warm", "cool", "nocturnal"],
};

// Density options for spatial program
export const densityOptions = ["minimal", "comfortable", "moderate", "dense", "packed"];

/** Older projects have only the first four. */
export interface DesignIntent extends ProjectParameters {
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
  instructions?: string;
  lastMessage?: string;
  createdAt: string;
  updatedAt: string;
}

/** GET /api/projects: a project with what the list says about its scenes (#353). */
export interface ProjectListItem extends Project {
  sceneCount: number;
  /** The scene saved last; null without scenes. */
  lastScene: { title: string; footprint: { width: number; depth: number; height: number } } | null;
}

/** How long a deleted project or scene can be restored. */
export const DELETED_DAYS = 30;
/** One row of Recently deleted. */
export interface DeletedItem {
  kind: "project" | "scene";
  id: string;
  title: string;
  /** A scene's project. */
  projectTitle?: string;
  /** The scene's project is deleted too, so that one is restored first. */
  projectDeleted?: boolean;
  /** A project's scenes that were deleted with it. */
  sceneCount?: number;
  deletedAt: string;
  /** Restore works until then; after it the item is deleted for good. */
  expiresAt: string;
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
  chatType: z.enum(PROJECT_MODES),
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

export * from "./scene";

// Generation controls reuse one option source, including legacy dashboard values.
export const generationCameraOptions = Array.from(new Set([...cameraOptions, "wide_shot", "top_view", "eye_level", "aerial", "orthographic"]));
export const generationLightingOptions = Array.from(new Set([...lightingOptions.types, "volumetric", "studio", "low_key", "high_key"]));
export const generationMaterialOptions = Array.from(new Set([...Object.values(materialOptions).flat(), "biomaterial"]));

// --- Dashboard (#13) and render queue (#14) response shapes ---------------
import type { Discipline as SceneDiscipline } from "./scene";
import type { Page } from "./paging";
export const sceneStages = ["brief", "blockout", "dressed", "lit", "handed_off"] as const;
export type SceneStage = (typeof sceneStages)[number];
export const stageLabels: Record<SceneStage, string> = {
  brief: "Brief",
  blockout: "Blockout",
  dressed: "Dressed",
  lit: "Lit",
  handed_off: "Handed off",
};
export type ReviewDecision = "approved" | "changes_requested" | "none";
/** A take a scene's settings point at (#10). `thumbnailUrl` is null until the Takes panel has drawn its picture. */
export interface SceneTakeRef { id: string; name: string; thumbnailUrl: string | null }
export interface DashboardScene {
  id: string;
  projectId: string;
  title: string;
  discipline: SceneDiscipline;
  footprint: { width: number; depth: number; height: number };
  objectCount: number;
  /**
   * Plan outlines of the visible objects, as [x, z] corners in metres about the
   * scene centre, for the Resume card. Only on the newest scene of the list;
   * absent from older servers.
   */
  plan?: [number, number][][];
  /** Null until takes (#10) exist for the scene. */
  latestTake: string | null;
  /** Every saved change adds one. This and the two takes are absent from older servers. */
  revision?: number;
  /** The take the scene is based on. */
  currentTake?: SceneTakeRef | null;
  /** The take its owner marked approved; a reviewer's answer is in `review`. */
  approvedTake?: SceneTakeRef | null;
  stage: SceneStage;
  /** Null until review links (#19) exist. */
  latestReview: ReviewDecision | null;
  /** Empty until handoff packages (#20) record formats. */
  handoffFormats: string[];
  updatedAt: string;
  /**
   * Review status (#163). Absent from older servers; null until review links
   * (#19) exist.
   */
  review?: SceneReviewStatus | null;
}
/** GET /api/dashboard/scenes?limit=: `formats` are the handoff formats of all scenes (with `project=`, of that project's), for the filter. */
export interface DashboardScenePage extends Page<DashboardScene> { formats: string[] }
/**
 * "in_review": a live link (not revoked or expired) with no decision yet.
 * "decided": no such link, but a reviewer decided. "no_link": neither.
 */
export type SceneReviewState = "in_review" | "decided" | "no_link";
export interface SceneReviewStatus {
  state: SceneReviewState;
  /** The scene's latest decision, kept while a newer link is in review. */
  decision: Exclude<ReviewDecision, "none"> | null;
  decidedBy: string | null;
  decidedAt: string | null;
  note: string | null;
  /** Unresolved top-level review comments. */
  openPins: number;
  /** Open pins whose object changed in the latest take. */
  outOfDatePins: number;
}
export type NeedsYouKind = "failed_job" | "review" | "comment" | "decision" | "proposal";
/** Where an item's action leads: Open queue, Open review or Open in Studio. */
export type NeedsYouTarget = "queue" | "review" | "studio";
export interface NeedsYouItem {
  id: string;
  kind: NeedsYouKind;
  text: string;
  sceneId: string | null;
  sceneTitle: string | null;
  /** ISO 8601. */
  at: string;
  target: NeedsYouTarget;
  href: string;
}
/**
 * One Needs you kind's count. count is exact; items of the kind are capped at
 * NeedsYou.itemLimit (the newest). truncated is true when fewer items than
 * count came back, and is absent from older servers.
 */
export interface NeedsYouCount<S = string> {
  count: number;
  scenes: { sceneId: S; title: string; count: number }[];
  truncated?: boolean;
}
export interface NeedsYou {
  /** Null means "not available yet", distinct from zero. */
  reviews: NeedsYouCount | null;
  comments: NeedsYouCount | null;
  failedJobs: { count: number; scenes: { sceneId: string | null; title: string | null; count: number }[]; truncated?: boolean };
  /**
   * Decisions the owner has not acted on (#163): the latest decision of a
   * scene, on its latest take, unless an approved scene is already handed off.
   * Absent from older servers.
   */
  decisions?: NeedsYouCount | null;
  /** Paid changes a connected app proposed, waiting for approval (#1094). Absent from older servers. */
  proposals?: NeedsYouCount | null;
  /**
   * One entry per counted thing, newest first (#163), at most itemLimit per
   * kind. Absent from older servers.
   */
  items?: NeedsYouItem[];
  /** Most items returned per kind (50). Absent from older servers. */
  itemLimit?: number;
  /** The account's unread notices (#1093). Null means "not available yet"; absent from older servers. */
  unreadNotices?: number | null;
}
export type NoticeKind = "review_comment" | "review_decision" | "job_succeeded" | "job_failed" | "invoice.payment_failed";
/** One stored notice for the signed-in account (#1093). */
export interface Notice {
  id: string;
  /** Grows with each notice; pass the largest seen as `since` to read the ones after it. */
  seq: number;
  kind: NoticeKind;
  text: string;
  sceneId: string | null;
  sceneTitle: string | null;
  /** ISO 8601. */
  at: string;
  href: string;
  read: boolean;
}
/** How much waits for the account, sent with GET /api/auth/user. */
export interface Waiting {
  /** Unread notices. */
  notices: number;
  /** Proposals from connected apps, in every scene. */
  proposals: number;
}
export interface NoticeList {
  notifications: Notice[];
  /** Every unread notice, on this page or not. */
  unread: number;
  cursor: number;
}
export interface SceneUsage {
  sceneId: string;
  title: string;
  /** Sum of the credits quoted on the scene's jobs, whatever their outcome. Null when no job recorded a cost. */
  credits: number | null;
  /** Object and world jobs of any status, including failed and cancelled ones. Not objects in the scene. */
  objects: number;
  worlds: number;
  /** The fields below are absent from older servers. */
  /** Every object in the scene graph: the number the scene card and the editor show. */
  sceneObjects?: number;
  /** Objects with at least one job that succeeded; an object made again counts once. */
  generatedObjects?: number;
  /** World jobs that succeeded. */
  generatedWorlds?: number;
  /** All generation jobs of the scene, and how many of them recorded no cost. */
  jobs?: number;
  unpricedJobs?: number;
}
export interface UsageResponse {
  /** False until #9's job columns (kind, scene_id, cost_credits) exist. */
  available: boolean;
  unit: string | null;
  rows: SceneUsage[];
}
/**
 * The customer's credits for one job (#1080), from the reservation and not from
 * the estimate. Provider money is a separate matter and is not shown here.
 */
export interface JobCharge {
  /** none: this job was never charged for. released: it was reserved, and nothing was charged. */
  state: "none" | "reserved" | "settled" | "released";
  /** Reserved or charged credits; 0 when released; null when there was never a charge. */
  credits: number | null;
  /** Why it is still reserved or was released. */
  reason: string | null;
}
export interface JobChild {
  id: string;
  kind: string;
  objectId: string | null;
  objectName: string | null;
  provider: string | null;
  quality: string | null;
  status: "queued" | "running" | "succeeded" | "failed" | "blocked" | "interrupted" | "cancelled";
  /** Why a blocked, interrupted or cancelled job stopped (#159); absent for other statuses. */
  reason?: string | null;
  reconciliationRequired?: true;
  progress: number | null;
  durationMs: number | null;
  cost: number | null;
  charge: JobCharge;
  retryCost: number | null;
  superseded: boolean;
  supersededBy: string | null;
  error: string | null;
  createdAt: string;
  /** Triangles dress measured on the output; null until measured. */
  triangleCount: number | null;
}
export interface JobSceneGroup {
  sceneId: string | null;
  title: string;
  summary: {
    objectsDone: number;
    objectsTotal: number;
    credits: number | null;
    elapsedMs: number;
    progress: number;
  };
  jobs: JobChild[];
}
export interface JobTree {
  available: boolean;
  scenes: JobSceneGroup[];
  nextCursor: string | null;
  active: boolean;
}
export interface JobDetail {
  id: string;
  charge: JobCharge;
  reconciliationRequired?: true;
  request: unknown;
  timeline: { label: string; at: string | null; detail?: string | null }[];
  outputs: { key: string; url: string; provenance: "exact" | "visual only"; }[];
  triangles: number | null;
  boundingBox: { width: number; depth: number; height: number } | null;
}
