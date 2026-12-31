/**
 * Row <-> domain mapping for D1.
 *
 * D1 is SQLite, so structured fields are stored as JSON text and columns are
 * snake_case. The client already consumes the camelCase shapes in
 * shared/schema.ts, so every read goes through a mapper here rather than
 * leaking column names into API responses.
 */
import { planOf } from "../../shared/plans";
import { startsFromPicture } from "../services/pricing";
import type {
  Project,
  ProjectChat,
  ChatMessage,
  ProjectVersion,
  Task,
  Sprint,
  DesignIntent,
  SpatialConstraints,
  FileAttachment,
  AIOutput,
  ProjectCategory,
  ProjectStatus,
  ChatType,
  TaskStatus,
  TaskPriority,
} from "@shared/schema";
import type { SessionUser } from "../env";
import { requiresReconciliation } from "../lib/job-reconciliation";

/** Parse a JSON text column, falling back rather than throwing on bad data. */
function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export interface UserRow {
  id: string;
  email: string | null;
  password_hash: string | null;
  first_name: string | null;
  last_name: string | null;
  profile_image_url: string | null;
  google_id: string | null;
  twitter_id: string | null;
  auth_provider: string | null;
  stripe_customer_id: string | null;
  subscription_tier: string;
  subscription_status: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * Public user shape. Deliberately omits password_hash so it cannot be
 * serialized into a response by accident.
 */
export function toSessionUser(row: UserRow): SessionUser {
  return {
    id: row.id,
    email: row.email,
    firstName: row.first_name,
    lastName: row.last_name,
    profileImageUrl: row.profile_image_url,
    subscriptionTier: planOf(row.subscription_tier),
    stripeCustomerId: row.stripe_customer_id,
    subscriptionStatus: row.subscription_status ?? null,
    createdAt: row.created_at,
  };
}

/**
 * Select-list column, for a query whose users table is aliased `u`: 1 when the
 * user has ever held an admin grant, active or revoked.
 */
export const PRIVILEGED_COLUMN =
  "EXISTS (SELECT 1 FROM admin_grants g WHERE g.user_id = u.id) AS privileged";

/**
 * Account and MCP contexts never carry a privileged identity's address, name
 * or avatar (ported from #165). Applies to anyone with grant history, so a
 * revoked operator stays redacted, and to every credential of the account
 * (password, X, Google, MCP token), not only an admin session. Code reading
 * `c.get("user")` for such an account (billing included) sees no address.
 */
export function redactPrivileged(user: SessionUser, privileged: unknown): SessionUser {
  return privileged
    ? { ...user, email: null, firstName: null, lastName: null, profileImageUrl: null }
    : user;
}

export interface ProjectRow {
  id: string;
  user_id: string;
  title: string;
  category: string;
  chat_type: string;
  status: string;
  design_intent: string;
  spatial_constraints: string;
  instructions: string | null;
  last_message: string | null;
  created_at: string;
  updated_at: string;
}

const DEFAULT_DESIGN_INTENT: DesignIntent = {
  styles: [],
  mood: "",
  colorPalette: "",
  budgetLevel: "medium",
};

export function toProject(row: ProjectRow): Project {
  return {
    id: row.id,
    title: row.title,
    category: row.category as ProjectCategory,
    chatType: row.chat_type as ChatType,
    status: row.status as ProjectStatus,
    designIntent: parseJson<DesignIntent>(row.design_intent, DEFAULT_DESIGN_INTENT),
    spatialConstraints: parseJson<SpatialConstraints>(row.spatial_constraints, {}),
    instructions: row.instructions ?? undefined,
    lastMessage: row.last_message ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface ProjectChatRow {
  id: string;
  project_id: string;
  user_id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export function toProjectChat(row: ProjectChatRow): ProjectChat {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface ChatMessageRow {
  id: string;
  chat_id: string;
  project_id: string;
  user_id: string;
  role: string;
  content: string;
  attachments: string | null;
  outputs: string | null;
  created_at: string;
}

export function toChatMessage(row: ChatMessageRow): ChatMessage {
  const attachments = parseJson<FileAttachment[] | null>(row.attachments, null);
  // `was` is where the picture was before its chat had a folder.
  const outputs = parseJson<(AIOutput & { was?: string })[] | null>(row.outputs, null)?.map(({ was: _was, ...output }) => output);
  return {
    id: row.id,
    projectId: row.project_id,
    chatId: row.chat_id,
    role: row.role as "user" | "assistant",
    content: row.content,
    ...(attachments && attachments.length ? { attachments } : {}),
    ...(outputs && outputs.length ? { outputs } : {}),
    createdAt: row.created_at,
  };
}

export interface ProjectVersionRow {
  id: string;
  project_id: string;
  user_id: string;
  version: number;
  model_version: string;
  description: string;
  timestamp: string;
}

export function toProjectVersion(row: ProjectVersionRow): ProjectVersion {
  return {
    id: row.id,
    projectId: row.project_id,
    version: row.version,
    modelVersion: row.model_version,
    timestamp: row.timestamp,
    description: row.description,
  };
}

export interface TaskRow {
  id: string;
  user_id: string;
  project_id: string | null;
  project_live?: number;
  sprint_id: string | null;
  title: string;
  description: string;
  status: string;
  priority: string;
  assignee: string | null;
  due_date: string | null;
  tags: string;
  story_points: number | null;
  created_at: string;
  updated_at: string;
}

export function toTask(row: TaskRow): Task {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    status: row.status as TaskStatus,
    priority: row.priority as TaskPriority,
    // 0 while the project is in Recently deleted: the task stays, its link waits.
    projectId: row.project_live === 0 ? undefined : (row.project_id ?? undefined),
    sprintId: row.sprint_id ?? undefined,
    assignee: row.assignee ?? undefined,
    dueDate: row.due_date ?? undefined,
    tags: parseJson<string[]>(row.tags, []),
    storyPoints: row.story_points ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface SprintRow {
  id: string;
  user_id: string;
  name: string;
  goal: string | null;
  start_date: string;
  end_date: string;
  status: string;
  created_at: string;
}

export function toSprint(row: SprintRow): Sprint {
  return {
    id: row.id,
    name: row.name,
    goal: row.goal ?? undefined,
    startDate: row.start_date,
    endDate: row.end_date,
    status: row.status as Sprint["status"],
  };
}

export interface SceneRow {
  id: string;
  user_id: string;
  project_id: string;
  title: string;
  discipline: import("../../shared/scene").Discipline;
  bounds: string;
  graph: string;
  revision: number;
  /** #13; derived on write, never part of the scene document. */
  stage?: string;
  created_at: string;
  updated_at: string;
}
export function toScene(row: SceneRow): import("../../shared/scene").Scene {
  return {
    ...JSON.parse(row.graph),
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    discipline: row.discipline,
    bounds: JSON.parse(row.bounds),
    revision: row.revision,
  };
}

export interface BreakdownRowRecord {
  id: string;
  user_id: string;
  project_id: string;
  scene_id: string | null;
  brief: string;
  discipline: import("../../shared/scene").Discipline;
  fixed_dimensions: string | null;
  reference_keys: string;
  header: string;
  rows: string;
  status: import("../../shared/breakdown").Breakdown["status"];
  model_id: string;
  duration_ms: number | null;
  error: string | null;
  quoted_credits: number | null;
  created_at: string;
  updated_at: string;
  /** Null for every breakdown without an editable proposal (all rows before migration 0023). */
  proposal?: string | null;
}
export function toBreakdown(
  row: BreakdownRowRecord,
): import("../../shared/breakdown").Breakdown {
  return {
    id: row.id,
    projectId: row.project_id,
    sceneId: row.scene_id,
    brief: row.brief,
    discipline: row.discipline,
    fixedDimensions: row.fixed_dimensions
      ? JSON.parse(row.fixed_dimensions)
      : null,
    referenceKeys: JSON.parse(row.reference_keys),
    header: JSON.parse(row.header),
    rows: JSON.parse(row.rows),
    status: row.status,
    modelId: row.model_id,
    durationMs: row.duration_ms,
    error: row.error,
    quotedCredits: row.quoted_credits,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    proposal: row.proposal ? JSON.parse(row.proposal) : null,
  };
}

export interface JobRow {
  /** From migration 0072. */
  plan_id?: string | null;
  plan_operation_id?: string | null;
  id: string;
  user_id: string;
  project_id: string | null;
  chat_id: string | null;
  kind: string;
  mode: string | null;
  status: import("../../shared/dress").JobStatus;
  prompt: string;
  refined_prompt: string | null;
  provider: string | null;
  provider_job_id: string | null;
  r2_key: string | null;
  error: string | null;
  scene_id: string | null;
  object_id: string | null;
  quality: import("../../shared/dress").Quality | null;
  cost_credits: number | null;
  superseded_by: string | null;
  candidate_index: number | null;
  batch_id: string | null;
  progress: number;
  thumbnail_key: string | null;
  triangle_count: number | null;
  bbox_width: number | null;
  bbox_depth: number | null;
  bbox_height: number | null;
  started_at: string | null;
  finished_at: string | null;
  request_json: string | null;
  output_keys: string;
  created_at: string;
  updated_at: string;
  /** #159: why a blocked, interrupted or cancelled job stopped. */
  status_reason?: string | null;
}
export const assetUrl = (key: string | null) =>
  key ? `/api/assets/${key.split("/").map(encodeURIComponent).join("/")}` : null;
export function toJob(row: JobRow): import("../../shared/dress").GenerationJob {
  return {
    id: row.id,
    kind: row.kind,
    mode: row.mode,
    status: row.status,
    projectId: row.project_id,
    sceneId: row.scene_id,
    objectId: row.object_id,
    quality: row.quality,
    provider: row.provider,
    costCredits: row.cost_credits,
    supersededBy: row.superseded_by,
    candidateIndex: row.candidate_index,
    batchId: row.batch_id,
    progress: row.progress,
    prompt: row.refined_prompt ?? row.prompt,
    thumbnailUrl: assetUrl(row.thumbnail_key),
    url: assetUrl(row.r2_key),
    assetKey: row.r2_key,
    outputKeys: JSON.parse(row.output_keys || "[]"),
    triangleCount: row.triangle_count,
    bbox:
      row.bbox_width === null || row.bbox_depth === null || row.bbox_height === null
        ? null
        : { width: row.bbox_width, depth: row.bbox_depth, height: row.bbox_height },
    error: row.error,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(startsFromPicture(row.request_json) ? { fromReference: true as const } : {}),
    ...(STOPPED.has(row.status) ? { reason: row.status_reason ?? null } : {}),
    ...(requiresReconciliation(row) ? { reconciliationRequired: true as const } : {}),
  };
}
/** #159 statuses that carry a reason; other rows answer exactly as before. */
const STOPPED = new Set<string>(["blocked", "interrupted", "cancelled"]);

export interface TakeRow {
  id: string;
  scene_id: string;
  user_id: string;
  parent_take_id: string | null;
  number: number;
  name: string;
  summary: string;
  snapshot?: string;
  scene_revision: number;
  thumbnail_r2_key: string | null;
  created_at: string;
  author?: string | null;
}
export function toTake(
  row: TakeRow,
  pointers: { currentTakeId: string | null; approvedTakeId: string | null },
): import("../../shared/takes").Take {
  return {
    id: row.id,
    sceneId: row.scene_id,
    parentTakeId: row.parent_take_id,
    number: row.number,
    name: row.name,
    summary: row.summary,
    sceneRevision: row.scene_revision,
    thumbnailKey: row.thumbnail_r2_key,
    thumbnailUrl: assetUrl(row.thumbnail_r2_key),
    author: row.author ?? "",
    createdAt: row.created_at,
    current: pointers.currentTakeId === row.id,
    approved: pointers.approvedTakeId === row.id,
    ...(row.snapshot ? { snapshot: JSON.parse(row.snapshot) } : {}),
  };
}
