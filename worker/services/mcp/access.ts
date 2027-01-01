/**
 * Who is calling a connector tool, what that connection may do (#142, #1287)
 * and how a refusal is reported. Every tool goes through here first.
 */
import type { z } from "zod";
import type { Env, Variables } from "../../env";
import { storedScopes, EXTRA_SCOPES, type ExtraScope } from "../../../shared/connector-scopes";
import { ApiError } from "../../lib/errors";
import { scopeFor } from "../oauth";

export interface Caller {
  env: Env;
  userId: string;
  token: NonNullable<Variables["apiToken"]>;
  /** This server's public origin, for links in results. */
  origin: string;
  /** Counts a call that starts paid work against the limit for generation requests. */
  admit?: () => Promise<void>;
}

/** What a tool needs: reading scenes, editing them, or a permission of its own. */
export type Needs = "read" | "write" | ExtraScope;

/** The HTTP transport turns a valid OAuth scope refusal into a challenge naming `scope`. */
export class OAuthScopeRequired extends Error {
  constructor(
    readonly requestId: string | number | null,
    needs: Needs,
    readonly scope: string,
  ) {
    super(`This tool needs the ${needs === "write" ? "scenes:write" : needs} scope`);
  }
}

/** A tool-level failure: returned as a result with isError, per the MCP spec. */
export class ToolError extends Error {
  constructor(
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/** A wrong value is a tool error, so the assistant can read it and correct the call (2025-11-25). */
export const invalidInput = (message: string) => new ToolError(message, { status: 400 });

export function str(args: Record<string, unknown>, key: string) {
  const value = args[key];
  if (typeof value !== "string" || !value) throw invalidInput(`${key} must be a non-empty string`);
  return value;
}
export function int(args: Record<string, unknown>, key: string) {
  const value = args[key];
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw invalidInput(`${key} must be a non-negative integer`);
  return value as number;
}
/** Read a tool's arguments against the schema its listing was made from. */
export function parseArgs<S extends z.ZodTypeAny>(schema: S, args: unknown): z.infer<S> {
  const parsed = schema.safeParse(args);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new ToolError(`${issue.path.join(".") || "arguments"}: ${issue.message}`, {
    status: 400,
    issues: parsed.error.issues,
  });
}

/** ApiErrors from the services become tool errors carrying the status and the validator's violations. */
export async function service<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof ApiError)
      throw new ToolError(e.message, {
        status: e.status,
        ...(e.details !== undefined ? { violations: e.details } : {}),
      });
    throw e;
  }
}

/** What a token may do: read or write, extra permissions, on all scenes, one project or one scene. */
export interface TokenGrant {
  access: "read" | "write";
  scopes: ExtraScope[];
  projectId: string | null;
}
/** The token's row, unless it was revoked or has ended. */
export async function liveGrant(env: Env, userId: string, tokenId: string) {
  const row = await env.DB.prepare(
    `SELECT access, scopes, project_id, scene_id FROM api_tokens
     WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`,
  )
    .bind(tokenId, userId, new Date().toISOString())
    .first<{ access: string; scopes: string; project_id: string | null; scene_id: string | null }>();
  if (!row) return null;
  const access: TokenGrant["access"] = row.access === "write" ? "write" : "read";
  return { access, scopes: storedScopes(row.scopes, access), projectId: row.project_id, sceneId: row.scene_id };
}
const grants = new WeakMap<Caller, Promise<TokenGrant>>();
/** Read per request from the token row, so a changed grant applies on the next call. */
export function tokenGrant(caller: Caller): Promise<TokenGrant> {
  let grant = grants.get(caller);
  if (!grant) {
    grant = liveGrant(caller.env, caller.userId, caller.token.id).then((row) => {
      if (!row) throw new ToolError("Connector access ended", { status: 401 });
      return row;
    });
    grants.set(caller, grant);
  }
  return grant;
}

export const allows = (grant: TokenGrant, needs: Needs) =>
  needs === "read" || (needs === "write" ? grant.access === "write" : grant.scopes.includes(needs));

/** Refuse a tool the connection was not given, naming what is missing. */
export function requireScope(caller: Caller, grant: TokenGrant, needs: Needs, requestId: string | number | null) {
  if (allows(grant, needs)) return;
  if (caller.token.oauthClientId) {
    const extra = EXTRA_SCOPES.find((s) => s.id === needs);
    const access = needs === "write" || extra?.needsWrite ? "write" : grant.access;
    throw new OAuthScopeRequired(requestId, needs, scopeFor(access, [...grant.scopes, needs]));
  }
  throw new ToolError(
    needs === "write"
      ? "This token is read-only. Create a write token in Live link to change scenes."
      : `This token does not have the ${needs} permission. Create a token with it in Settings, Live link.`,
    { status: 403, permission: needs === "write" ? "scenes:write" : needs },
  );
}

/**
 * A scene-limited token reaches only its scene, a project-limited token only
 * that project's scenes; anything else is 404, like another user's scene.
 */
export async function checkSceneScope(caller: Caller, sceneId: string) {
  if (caller.token.sceneId && caller.token.sceneId !== sceneId) throw new ToolError("Scene not found", { status: 404 });
  const { projectId } = await tokenGrant(caller);
  if (!projectId) return;
  const inProject = await caller.env.DB.prepare("SELECT 1 AS ok FROM scenes WHERE id = ? AND user_id = ? AND project_id = ?")
    .bind(sceneId, caller.userId, projectId)
    .first();
  if (!inProject) throw new ToolError("Scene not found", { status: 404 });
}
