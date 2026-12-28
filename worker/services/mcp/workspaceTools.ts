/**
 * Connector tools around the scene (#1287): projects, takes, exports, jobs and
 * published takes (#1127).
 * Each one checks what the connection may reach, then calls the function the
 * app's own route calls. No app rule is written a second time here.
 */
import { z } from "zod";
import { createProject, createProjectSchema, listProjects, ownedProject } from "../../routes/projects";
import { createSceneSchema, createSceneWithTake } from "../../routes/scenes";
import { createExport, exportRequestSchema, ownedPackage, packageView, planExport } from "../../routes/exports";
import { packageLink } from "../../lib/packageDownloads";
import { withinLimit } from "../../middleware/rateLimit";
import { ApiError } from "../../lib/errors";
import { getJob } from "../jobs";
import { ownedScene } from "../scene";
import { acknowledgePublication, listPublications, requirePublication, type StoredPublication } from "../take-publish";
import { listTakes } from "../takes";
import { checkSceneScope, parseArgs, service, ToolError, tokenGrant, type Caller } from "./access";

const id = z.string().min(1).max(200);

/** The arguments of each tool. tools.ts lists these same schemas. */
export const workspaceInputs = {
  list_projects: z.object({}).strict(),
  create_project: createProjectSchema.extend({
    chatType: createProjectSchema.shape.chatType.default("concept").describe("The project's plan level. The account's own plan must allow it."),
  }),
  create_scene: createSceneSchema.extend({ projectId: id }),
  list_takes: z.object({ sceneId: id }).strict(),
  plan_export: exportRequestSchema.extend({ sceneId: id }),
  create_export: exportRequestSchema.extend({
    sceneId: id,
    requestId: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .describe("Send the same value again to repeat a request safely: it returns the first package instead of making another."),
  }),
  get_export: z.object({ packageId: id }).strict(),
  get_job: z.object({ jobId: id }).strict(),
  list_publications: z.object({ sceneId: id.optional() }).strict(),
  get_publication: z.object({ takeId: id }).strict(),
  acknowledge_publication: z
    .object({
      takeId: id,
      publicationId: id,
      digest: z
        .string()
        .regex(/^[0-9a-fA-F]{64}$/)
        .describe("The SHA-256 digest you worked out from the manifest in the package you imported."),
    })
    .strict(),
};
export type WorkspaceTool = keyof typeof workspaceInputs;
export const isWorkspaceTool = (name: string): name is WorkspaceTool => Object.hasOwn(workspaceInputs, name);

/** A connection limited to one scene or project cannot see or start others. */
async function wholeAccount(caller: Caller, action: string) {
  const { projectId } = await tokenGrant(caller);
  if (caller.token.sceneId || projectId)
    throw new ToolError(`This connection is limited to one ${caller.token.sceneId ? "scene" : "project"}. It cannot ${action}.`, {
      status: 403,
    });
}

/** A record is reachable when its scene is live and within the connection's reach; else it reads as missing. */
async function reachable(caller: Caller, sceneId: string, message: string) {
  try {
    await checkSceneScope(caller, sceneId);
    await ownedScene(caller.env.DB, sceneId, caller.userId);
  } catch (e) {
    if (e instanceof ToolError || e instanceof ApiError) throw new ToolError(message, { status: 404 });
    throw e;
  }
}

const publicationSummary = (p: StoredPublication) => ({
  takeId: p.takeId,
  sceneId: p.sceneId,
  takeNumber: p.manifest.source.takeNumber,
  takeName: p.manifest.source.takeName,
  sceneRevision: p.manifest.source.sceneRevision,
  publicationId: p.publicationId,
  digest: p.digest,
  publishedAt: p.createdAt,
});
async function reachablePublication(caller: Caller, takeId: string) {
  const publication = await service(() => requirePublication(caller.env, caller.userId, takeId));
  await reachable(caller, publication.sceneId, "Take not found");
  return publication;
}

async function jobStatus(caller: Caller, jobId: string) {
  const job = await service(() => getJob(caller.env, caller.userId, jobId));
  const { projectId } = await tokenGrant(caller);
  if (job.sceneId) await reachable(caller, job.sceneId, "Job not found");
  // A job with no scene belongs to a project, or to the account alone.
  else if (caller.token.sceneId || (projectId && projectId !== job.projectId))
    throw new ToolError("Job not found", { status: 404 });
  else if (job.projectId) await service(() => ownedProject(caller.env.DB, job.projectId!, caller.userId));
  return {
    jobId: job.id,
    kind: job.kind,
    status: job.status,
    progress: job.progress,
    sceneId: job.sceneId,
    objectId: job.objectId,
    costCredits: job.costCredits,
    error: job.error,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt,
  };
}

export async function runWorkspaceTool(caller: Caller, name: WorkspaceTool, raw: Record<string, unknown>): Promise<unknown> {
  const { env, userId } = caller;
  switch (name) {
    case "list_projects": {
      parseArgs(workspaceInputs.list_projects, raw);
      if (caller.token.sceneId) await wholeAccount(caller, "list projects");
      const { projectId } = await tokenGrant(caller);
      const { items: projects } = await listProjects(env, userId);
      return {
        projects: projects
          .filter((p) => !projectId || p.id === projectId)
          .map((p) => ({ id: p.id, title: p.title, category: p.category, status: p.status, sceneCount: p.sceneCount, updatedAt: p.updatedAt })),
      };
    }
    case "create_project": {
      const input = parseArgs(workspaceInputs.create_project, raw);
      await wholeAccount(caller, "start a project");
      const user = await env.DB.prepare("SELECT subscription_tier FROM users WHERE id = ?")
        .bind(userId)
        .first<{ subscription_tier: string }>();
      const project = await service(() => createProject(env, { id: userId, subscriptionTier: user!.subscription_tier }, input));
      return { id: project.id, title: project.title, category: project.category, status: project.status };
    }
    case "create_scene": {
      const { projectId, ...input } = parseArgs(workspaceInputs.create_scene, raw);
      if (caller.token.sceneId) await wholeAccount(caller, "start a scene");
      const grant = await tokenGrant(caller);
      if (grant.projectId && grant.projectId !== projectId) throw new ToolError("Project not found", { status: 404 });
      const scene = await service(() => createSceneWithTake(env, userId, projectId, input));
      return { id: scene.id, projectId, title: scene.title, discipline: scene.discipline, bounds: scene.bounds, revision: scene.revision };
    }
    case "list_takes": {
      const { sceneId } = parseArgs(workspaceInputs.list_takes, raw);
      await checkSceneScope(caller, sceneId);
      const { takes } = await service(() => listTakes(env, userId, sceneId));
      // Without the author: it is the account holder's name or address.
      return {
        takes: takes.map((t) => ({
          id: t.id,
          number: t.number,
          name: t.name,
          summary: t.summary,
          sceneRevision: t.sceneRevision,
          createdAt: t.createdAt,
          current: t.current,
          approved: t.approved,
        })),
      };
    }
    case "plan_export": {
      const { sceneId, ...body } = parseArgs(workspaceInputs.plan_export, raw);
      await checkSceneScope(caller, sceneId);
      const { plan } = await service(() => planExport(env, userId, sceneId, body));
      return {
        kind: body.kind,
        files: plan.files.map((f) => ({ path: f.path, estimatedBytes: f.estimatedBytes, fidelity: f.fidelity })),
        warnings: plan.warnings,
        complete: plan.complete,
      };
    }
    case "create_export": {
      const { sceneId, requestId, ...body } = parseArgs(workspaceInputs.create_export, raw);
      await checkSceneScope(caller, sceneId);
      // The same budget as the app's Export button.
      if (!(await withinLimit(env, "RL_GENERATION", `user:${userId}`)))
        throw new ToolError("Too many requests. Please try again later.", { status: 429 });
      // A connection's request names are its own: they never meet the app's or another connection's.
      const key = requestId && `${caller.token.id}:${requestId}`;
      const created = await service(() => createExport(env, userId, sceneId, body, key));
      return { packageId: created.id, status: created.status, next: "Call get_export with this packageId until its status is succeeded." };
    }
    case "get_export": {
      const { packageId } = parseArgs(workspaceInputs.get_export, raw);
      const pkg = await service(() => ownedPackage(env.DB, packageId, userId));
      await reachable(caller, pkg.scene_id, "Package not found");
      const view = await service(() => packageView(env, userId, pkg.id));
      return {
        packageId: view.id,
        sceneId: view.sceneId,
        kind: view.kind,
        status: view.status,
        error: view.error,
        sceneRevision: view.source ? view.source.revision : null,
        progress: { done: view.files.filter((f) => f.status === "succeeded").length, total: view.files.length },
        files: view.files.map((f) => ({ path: f.path, sizeBytes: f.sizeBytes, fidelity: f.fidelity, status: f.status, error: f.error })),
        download:
          view.status === "succeeded"
            ? await packageLink(env.SESSION_SECRET, caller.origin, { kind: "export", id: view.id, userId, tokenId: caller.token.id })
            : null,
      };
    }
    case "list_publications": {
      const { sceneId } = parseArgs(workspaceInputs.list_publications, raw);
      if (sceneId) await reachable(caller, sceneId, "Scene not found");
      const { projectId } = await tokenGrant(caller);
      const found = await listPublications(env, userId, { projectId, sceneId: sceneId ?? caller.token.sceneId });
      return { publications: found.map(publicationSummary) };
    }
    case "get_publication": {
      const { takeId } = parseArgs(workspaceInputs.get_publication, raw);
      const p = await reachablePublication(caller, takeId);
      return {
        ...publicationSummary(p),
        manifest: p.manifest,
        download: await packageLink(env.SESSION_SECRET, caller.origin, { kind: "publication", id: p.takeId, userId, tokenId: caller.token.id }),
      };
    }
    case "acknowledge_publication": {
      const input = parseArgs(workspaceInputs.acknowledge_publication, raw);
      await reachablePublication(caller, input.takeId);
      const { status, acknowledgement } = await service(() => acknowledgePublication(env, userId, caller.token.id, input));
      return {
        status,
        receiptId: acknowledgement.receipt.exchangeId,
        publicationId: acknowledgement.publicationId,
        digest: acknowledgement.digest,
        at: acknowledgement.at,
        target: acknowledgement.receipt.target,
        note: "The receipt does not name the receiving application. No rule for that is approved yet.",
      };
    }
    case "get_job": {
      const { jobId } = parseArgs(workspaceInputs.get_job, raw);
      return jobStatus(caller, jobId);
    }
  }
}
