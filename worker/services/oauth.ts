/**
 * Delegated OAuth for the MCP endpoint (#142).
 *
 * The Worker is both the protected resource (POST /api/mcp) and its
 * authorization server, following the MCP authorization specification
 * (protocol revision 2026-07-28, with 2025-06-18 clients served alike):
 *
 * - Protected Resource Metadata (RFC 9728) names this origin as the
 *   authorization server; Authorization Server Metadata (RFC 8414) lists the
 *   endpoints below.
 * - Authorization code with PKCE, S256 only. Public clients only.
 * - Clients identify with a Client ID Metadata Document (an https URL) or,
 *   for older clients, Dynamic Client Registration (deprecated by MCP).
 * - The `resource` parameter (RFC 8707) is required and must name this
 *   server's MCP endpoint; the token is refused anywhere else.
 * - Scopes: `scenes:read` (list and read) and `scenes:write` (also edit;
 *   implies read), plus those in shared/connector-scopes.ts (#1287), each of
 *   which the user may untick. The user also picks one project or all of them.
 * - Access tokens last one hour; refresh tokens 30 days, rotated on every
 *   use. Presenting a used refresh token revokes the whole grant.
 * - Paid calls never run from an OAuth token: allow_spending is always 0, so
 *   they wait as proposals the user approves in the app.
 *
 * A grant is one api_tokens row (see migrations/0019_mcp_oauth.sql), so the
 * bearer check, the Connect list and revocation from the app apply as for
 * app-issued tokens. Bearer tokens are only accepted on /api/mcp; they never
 * reach admin or session routes (middleware/auth.ts AUTHENTICATORS).
 */
import { recordRevoked, type WithdrawalEnv } from "./withdrawals";
import type { Env } from "../env";
import { hashToken } from "../auth/session";
import { codeChallenge, randomToken } from "../auth/oauth";
import { id as prefixedId } from "../lib/ids";
import { unauthorized } from "../lib/errors";
import { applicationForRedirect } from "../../shared/connector-applications";
import { EXTRA_SCOPE_IDS, extraScopes, isExtraScope, storedScopes, type ExtraScope } from "../../shared/connector-scopes";

export type Access = "read" | "write";

/** Holds an authorization request's query string while the user signs in. */
export const OAUTH_RESUME_COOKIE = "scenographist_oauth_resume";

export const SCOPE_READ = "scenes:read";
export const SCOPE_WRITE = "scenes:write";
export const SCOPES_SUPPORTED = [SCOPE_READ, SCOPE_WRITE, ...EXTRA_SCOPE_IDS] as const;

export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
export const CODE_TTL_SECONDS = 5 * 60;
/** Upper bound on a fetched Client ID Metadata Document. */
export const CLIENT_METADATA_MAX_BYTES = 16 * 1024;

/* ---------------------------------------------------------------------------
 * Identity of this server
 * ------------------------------------------------------------------------ */

/**
 * The issuer and resource origin. PUBLIC_ORIGIN when it is a bare https
 * origin, so tokens stay bound to the public name behind any proxy;
 * otherwise the request's own origin (local development).
 */
export function serverOrigin(env: Pick<Env, "PUBLIC_ORIGIN">, requestUrl: string): string {
  const configured = env.PUBLIC_ORIGIN?.trim();
  if (configured) {
    try {
      const url = new URL(configured);
      if (url.protocol === "https:" && url.pathname === "/" && !url.search && !url.hash && !url.username)
        return url.origin;
    } catch {
      /* fall through */
    }
  }
  return new URL(requestUrl).origin;
}

export const mcpResource = (origin: string) => `${origin}/api/mcp`;
export const resourceMetadataUrl = (origin: string) => `${origin}/.well-known/oauth-protected-resource/api/mcp`;

export function protectedResourceMetadata(origin: string) {
  return {
    resource: mcpResource(origin),
    authorization_servers: [origin],
    scopes_supported: [...SCOPES_SUPPORTED],
    bearer_methods_supported: ["header"],
    resource_name: "Scenographist scenes",
    resource_documentation: `${origin}/docs/mcp`,
  };
}

export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/api/oauth/authorize`,
    token_endpoint: `${origin}/api/oauth/token`,
    revocation_endpoint: `${origin}/api/oauth/revoke`,
    registration_endpoint: `${origin}/api/oauth/register`,
    scopes_supported: [...SCOPES_SUPPORTED],
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

/** A `WWW-Authenticate: Bearer` value per RFC 6750 and RFC 9728. */
export function bearerChallenge(
  origin: string,
  options: { error?: "invalid_token" | "insufficient_scope"; scope?: string; description?: string } = {},
): string {
  const parts = [`resource_metadata="${resourceMetadataUrl(origin)}"`];
  if (options.error) parts.push(`error="${options.error}"`);
  parts.push(`scope="${options.scope ?? SCOPE_READ}"`);
  if (options.description) parts.push(`error_description="${options.description.replace(/["\\]/g, "")}"`);
  return `Bearer ${parts.join(", ")}`;
}

/* ---------------------------------------------------------------------------
 * Parameters
 * ------------------------------------------------------------------------ */

export class OAuthError extends Error {
  constructor(
    readonly code:
      | "invalid_request"
      | "invalid_client"
      | "invalid_grant"
      | "invalid_scope"
      | "invalid_target"
      | "unauthorized_client"
      | "unsupported_grant_type"
      | "unsupported_response_type"
      | "access_denied"
      | "invalid_redirect_uri"
      | "invalid_client_metadata",
    readonly description: string,
  ) {
    super(description);
    this.name = "OAuthError";
  }
}

/**
 * Canonical form of a resource indicator (RFC 8707 section 2, MCP's canonical
 * server URI): lowercase scheme and host, no fragment, no trailing slash.
 */
export function canonicalResource(value: string | undefined | null): string | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.hash || url.username || url.password) return null;
  // URL parsing already lowercases the scheme and host.
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.protocol}//${url.host}${path}${url.search}`;
}

/** What a connection may do: read or edit scenes, and the extra permissions it was given. */
export interface GrantedAccess {
  access: Access;
  scopes: ExtraScope[];
}

/** The access a scope string asks for. An absent or empty scope means read. */
export function accessForScope(scope: string | undefined | null): GrantedAccess {
  const requested = (scope ?? "").split(/\s+/).filter(Boolean);
  // offline_access is how some clients ask for a refresh token; refresh
  // tokens are issued anyway, so it is accepted and ignored.
  const unknown = requested.filter(
    (s) => s !== SCOPE_READ && s !== SCOPE_WRITE && s !== "offline_access" && !isExtraScope(s),
  );
  if (unknown.length) throw new OAuthError("invalid_scope", `Unsupported scope: ${unknown.join(" ")}`);
  const access = requested.includes(SCOPE_WRITE) ? "write" : "read";
  return { access, scopes: extraScopes(requested, access) };
}

/** The scope string for what was granted; write implies read. */
export const scopeFor = (access: Access, scopes: readonly string[] = []) =>
  [SCOPE_READ, ...(access === "write" ? [SCOPE_WRITE] : []), ...extraScopes(scopes, access)].join(" ");

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** A redirect URI a client may register: https, or http on a loopback host. */
export function validRedirectUri(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2000) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hash || url.username || url.password) return false;
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
}

/**
 * Exact match, except that a loopback http redirect may use any port
 * (OAuth 2.1 section 8.4.2, RFC 8252 section 7.3): native clients pick a free
 * port at run time.
 */
export function redirectAllowed(registered: readonly string[], presented: string): boolean {
  if (!validRedirectUri(presented)) return false;
  if (registered.includes(presented)) return true;
  const p = new URL(presented);
  if (p.protocol !== "http:" || !LOOPBACK_HOSTS.has(p.hostname)) return false;
  return registered.some((r) => {
    const u = new URL(r);
    return (
      u.protocol === "http:" &&
      u.hostname === p.hostname &&
      u.pathname === p.pathname &&
      u.search === p.search
    );
  });
}

const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;
const CHALLENGE = /^[A-Za-z0-9\-_]{43}$/;
export const validCodeChallenge = (value: unknown): value is string => typeof value === "string" && CHALLENGE.test(value);

/* ---------------------------------------------------------------------------
 * Clients
 * ------------------------------------------------------------------------ */

export interface OAuthClient {
  id: string;
  name: string;
  redirectUris: string[];
  kind: "metadata-document" | "registered";
}

const isIpLiteral = (host: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[");

/** A Client ID Metadata Document URL: https, a path, no credentials or fragment. */
export function metadataDocumentUrl(clientId: string): URL | null {
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.pathname === "/" || url.hash || url.username || url.password) return null;
  // No fetches to loopback or literal addresses from the Worker.
  if (LOOPBACK_HOSTS.has(url.hostname) || isIpLiteral(url.hostname) || !url.hostname.includes(".")) return null;
  return url;
}

function clientName(value: unknown, fallback: string): string {
  const name = typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 100) : "";
  return name || fallback;
}

/**
 * Resolve a client id: fetch and validate its metadata document, or read a
 * registered client. Throws OAuthError("invalid_client") when it cannot be
 * trusted; the caller must not redirect in that case.
 */
export async function resolveClient(
  env: Pick<Env, "DB">,
  clientId: string | undefined | null,
  fetcher: typeof fetch = fetch,
): Promise<OAuthClient> {
  if (!clientId) throw new OAuthError("invalid_request", "client_id is required");
  if (clientId.startsWith("https://")) {
    const url = metadataDocumentUrl(clientId);
    if (!url) throw new OAuthError("invalid_client", "client_id is not a usable metadata document URL");
    let response: Response;
    try {
      response = await fetcher(url.toString(), {
        headers: { Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      throw new OAuthError("invalid_client", "The client metadata document could not be fetched");
    }
    if (!response.ok) throw new OAuthError("invalid_client", "The client metadata document could not be fetched");
    const declared = Number(response.headers.get("Content-Length") ?? "0");
    if (declared > CLIENT_METADATA_MAX_BYTES) throw new OAuthError("invalid_client", "The client metadata document is too large");
    const text = await response.text();
    if (text.length > CLIENT_METADATA_MAX_BYTES) throw new OAuthError("invalid_client", "The client metadata document is too large");
    let doc: Record<string, unknown>;
    try {
      doc = JSON.parse(text);
    } catch {
      throw new OAuthError("invalid_client", "The client metadata document is not JSON");
    }
    if (!doc || typeof doc !== "object" || doc.client_id !== clientId)
      throw new OAuthError("invalid_client", "The client metadata document does not name this client_id");
    const uris = doc.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 20 || !uris.every(validRedirectUri))
      throw new OAuthError("invalid_client", "The client metadata document has no valid redirect_uris");
    const method = doc.token_endpoint_auth_method;
    if (method !== undefined && method !== "none")
      throw new OAuthError("invalid_client", "Only public clients (token_endpoint_auth_method none) are supported");
    return { id: clientId, name: clientName(doc.client_name, url.hostname), redirectUris: uris as string[], kind: "metadata-document" };
  }
  const row = await env.DB.prepare("SELECT id, client_name, redirect_uris FROM oauth_clients WHERE id = ?")
    .bind(clientId)
    .first<{ id: string; client_name: string; redirect_uris: string }>();
  if (!row) throw new OAuthError("invalid_client", "Unknown client_id");
  return { id: row.id, name: row.client_name, redirectUris: JSON.parse(row.redirect_uris), kind: "registered" };
}

/** Dynamic Client Registration (RFC 7591), public clients only. */
export async function registerClient(env: Pick<Env, "DB">, body: unknown) {
  const doc = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const uris = doc.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 20 || !uris.every(validRedirectUri))
    throw new OAuthError("invalid_redirect_uri", "redirect_uris must be https or loopback http URLs");
  const method = doc.token_endpoint_auth_method;
  if (method !== undefined && method !== "none")
    throw new OAuthError("invalid_client_metadata", "Only token_endpoint_auth_method none is supported");
  const grants = doc.grant_types;
  if (grants !== undefined && (!Array.isArray(grants) || grants.some((g) => g !== "authorization_code" && g !== "refresh_token")))
    throw new OAuthError("invalid_client_metadata", "Only authorization_code and refresh_token grants are supported");
  const client = {
    client_id: prefixedId("mcpc"),
    client_name: clientName(doc.client_name, "MCP client"),
    redirect_uris: uris as string[],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    client_id_issued_at: Math.floor(Date.now() / 1000),
  };
  await env.DB.prepare("INSERT INTO oauth_clients (id, client_name, redirect_uris, created_at) VALUES (?, ?, ?, ?)")
    .bind(client.client_id, client.client_name, JSON.stringify(client.redirect_uris), new Date().toISOString())
    .run();
  return client;
}

/* ---------------------------------------------------------------------------
 * Audit
 * ------------------------------------------------------------------------ */

export type AuditEvent = "authorize" | "token" | "refresh" | "revoke" | "access" | "register";

/** One outcome row. Never a secret, code, verifier, redirect query or IP. */
export async function audit(
  env: Pick<Env, "DB">,
  entry: {
    event: AuditEvent;
    outcome: "granted" | "refused";
    userId?: string | null;
    clientId?: string | null;
    tokenId?: string | null;
    reason?: string | null;
  },
): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO oauth_audit (id, at, user_id, client_id, token_id, event, outcome, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      prefixedId("oaud"),
      new Date().toISOString(),
      entry.userId ?? null,
      entry.clientId ? entry.clientId.slice(0, 300) : null,
      entry.tokenId ?? null,
      entry.event,
      entry.outcome,
      entry.reason ? entry.reason.slice(0, 120) : null,
    )
    .run();
}

/* ---------------------------------------------------------------------------
 * Codes and grants
 * ------------------------------------------------------------------------ */

const iso = (ms: number) => new Date(ms).toISOString();

export async function issueCode(
  env: Pick<Env, "DB">,
  input: {
    userId: string;
    /** The session that approved this. If it has ended meanwhile, no code is issued. */
    sessionId: string | null;
    clientId: string;
    clientName: string;
    redirectUri: string;
    codeChallenge: string;
    resource: string;
    access: Access;
    scopes?: readonly string[];
    projectId: string | null;
  },
): Promise<string> {
  const code = randomToken();
  const inserted = await env.DB.prepare(
    `INSERT INTO oauth_codes (code_hash, user_id, client_id, client_name, redirect_uri, code_challenge, resource, access, scopes, project_id, expires_at)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM sessions WHERE id = ? AND user_id = ?)`,
  )
    .bind(
      await hashToken(code),
      input.userId,
      input.clientId,
      input.clientName,
      input.redirectUri,
      input.codeChallenge,
      input.resource,
      input.access,
      extraScopes(input.scopes ?? [], input.access).join(" "),
      input.projectId,
      iso(Date.now() + CODE_TTL_SECONDS * 1000),
      input.sessionId,
      input.userId,
    )
    .run();
  if (!inserted.meta.changes) throw unauthorized();
  return code;
}

export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

async function newRefreshToken(env: Pick<Env, "DB">, tokenId: string): Promise<string> {
  const refresh = `sgr_${randomToken()}`;
  await env.DB.prepare(
    "INSERT INTO oauth_refresh_tokens (token_hash, token_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
  )
    .bind(await hashToken(refresh), tokenId, iso(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000), new Date().toISOString())
    .run();
  return refresh;
}

/** Revoke a grant: its access token stops at once and its refresh tokens with it. */
export async function revokeGrant(env: WithdrawalEnv, tokenId: string): Promise<void> {
  const at = new Date().toISOString();
  const [revoked] = await env.DB.batch<{ user_id: string }>([
    env.DB.prepare("UPDATE api_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ? RETURNING user_id").bind(at, tokenId),
    env.DB.prepare("UPDATE oauth_refresh_tokens SET used_at = COALESCE(used_at, ?) WHERE token_id = ?").bind(at, tokenId),
  ]);
  const userId = revoked.results[0]?.user_id;
  if (userId) await recordRevoked(env, userId, { kind: "api-token", id: tokenId });
}

export async function exchangeCode(
  env: WithdrawalEnv,
  input: { code?: string; clientId?: string; redirectUri?: string; verifier?: string; resource?: string },
): Promise<TokenResponse & { tokenId: string; userId: string }> {
  if (!input.code || !input.clientId || !input.redirectUri || !input.verifier)
    throw new OAuthError("invalid_request", "code, client_id, redirect_uri and code_verifier are required");
  if (!VERIFIER.test(input.verifier)) throw new OAuthError("invalid_grant", "Invalid code_verifier");
  const codeHash = await hashToken(input.code);
  const row = await env.DB.prepare("SELECT * FROM oauth_codes WHERE code_hash = ?").bind(codeHash).first<{
    user_id: string;
    client_id: string;
    client_name: string;
    redirect_uri: string;
    code_challenge: string;
    resource: string;
    access: Access;
    scopes: string;
    project_id: string | null;
    expires_at: string;
    used_at: string | null;
    token_id: string | null;
  }>();
  if (!row) throw new OAuthError("invalid_grant", "Unknown authorization code");
  if (row.used_at) {
    // A replayed code: revoke what it was exchanged for (OAuth 2.1 4.1.3).
    if (row.token_id) await revokeGrant(env, row.token_id);
    await audit(env, { event: "token", outcome: "refused", userId: row.user_id, clientId: row.client_id, tokenId: row.token_id, reason: "code_replayed" });
    throw new OAuthError("invalid_grant", "Authorization code already used");
  }
  const refuse = async (reason: string, description: string) => {
    await audit(env, { event: "token", outcome: "refused", userId: row.user_id, clientId: row.client_id, reason });
    throw new OAuthError("invalid_grant", description);
  };
  if (row.expires_at <= new Date().toISOString()) await refuse("code_expired", "Authorization code expired");
  if (row.client_id !== input.clientId) await refuse("client_mismatch", "The code was issued to another client");
  if (row.redirect_uri !== input.redirectUri) await refuse("redirect_mismatch", "redirect_uri does not match the authorization request");
  const resource = canonicalResource(input.resource);
  if (!resource || resource !== row.resource) {
    await audit(env, { event: "token", outcome: "refused", userId: row.user_id, clientId: row.client_id, reason: "resource_mismatch" });
    throw new OAuthError("invalid_target", "resource must name this server's MCP endpoint");
  }
  if ((await codeChallenge(input.verifier)) !== row.code_challenge) await refuse("pkce_mismatch", "code_verifier does not match");

  // Claim the code; a concurrent exchange of the same code loses here.
  const claimed = await env.DB.prepare("UPDATE oauth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL")
    .bind(new Date().toISOString(), codeHash)
    .run();
  if (!claimed.meta.changes) throw new OAuthError("invalid_grant", "Authorization code already used");

  const tokenId = prefixedId("tok");
  const access = `sgo_${randomToken()}`;
  const created = new Date().toISOString();
  // Ending all of a person's access deletes their codes (admin/grants.ts), so
  // an exchange that was already under way issues nothing.
  const [issued] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO api_tokens (id, user_id, token_hash, label, client_kind, application, scene_id, project_id, access, scopes, allow_spending,
                               created_at, expires_at, oauth_client_id, oauth_resource)
       SELECT ?, ?, ?, ?, 'other', ?, NULL, ?, ?, ?, 0, ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM oauth_codes WHERE code_hash = ?)`,
    ).bind(
      tokenId,
      row.user_id,
      await hashToken(access),
      row.client_name.slice(0, 100),
      applicationForRedirect(input.redirectUri),
      row.project_id,
      row.access,
      row.scopes,
      created,
      iso(Date.now() + ACCESS_TOKEN_TTL_SECONDS * 1000),
      row.client_id,
      row.resource,
      codeHash,
    ),
    env.DB.prepare("UPDATE oauth_codes SET token_id = ? WHERE code_hash = ?").bind(tokenId, codeHash),
  ]);
  if (!issued.meta.changes) await refuse("access_ended", "Authorization code is no longer valid");
  const refresh = await newRefreshToken(env, tokenId);
  await audit(env, { event: "token", outcome: "granted", userId: row.user_id, clientId: row.client_id, tokenId });
  return {
    access_token: access,
    token_type: "Bearer",
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
    refresh_token: refresh,
    scope: scopeFor(row.access, storedScopes(row.scopes, row.access)),
    tokenId,
    userId: row.user_id,
  };
}

export async function refreshGrant(
  env: WithdrawalEnv,
  input: { refreshToken?: string; clientId?: string; resource?: string; scope?: string },
): Promise<TokenResponse & { tokenId: string }> {
  if (!input.refreshToken || !input.clientId)
    throw new OAuthError("invalid_request", "refresh_token and client_id are required");
  const refreshHash = await hashToken(input.refreshToken);
  const row = await env.DB.prepare(
    `SELECT r.token_id, r.expires_at, r.used_at, t.user_id, t.oauth_client_id, t.oauth_resource, t.access, t.scopes, t.revoked_at
       FROM oauth_refresh_tokens r JOIN api_tokens t ON t.id = r.token_id WHERE r.token_hash = ?`,
  )
    .bind(refreshHash)
    .first<{
      token_id: string;
      expires_at: string;
      used_at: string | null;
      user_id: string;
      oauth_client_id: string;
      oauth_resource: string;
      access: Access;
      scopes: string;
      revoked_at: string | null;
    }>();
  if (!row) throw new OAuthError("invalid_grant", "Unknown refresh token");
  const base = { event: "refresh" as const, userId: row.user_id, clientId: row.oauth_client_id, tokenId: row.token_id };
  if (row.oauth_client_id !== input.clientId) {
    await audit(env, { ...base, outcome: "refused", reason: "client_mismatch" });
    throw new OAuthError("invalid_grant", "The refresh token was issued to another client");
  }
  if (row.revoked_at) {
    await audit(env, { ...base, outcome: "refused", reason: "grant_revoked" });
    throw new OAuthError("invalid_grant", "The grant was revoked");
  }
  if (row.used_at) {
    // Reuse of a rotated refresh token: someone else may hold it. End the grant.
    await revokeGrant(env, row.token_id);
    await audit(env, { ...base, outcome: "refused", reason: "refresh_reused" });
    throw new OAuthError("invalid_grant", "Refresh token already used; the grant was revoked");
  }
  if (row.expires_at <= new Date().toISOString()) {
    await audit(env, { ...base, outcome: "refused", reason: "refresh_expired" });
    throw new OAuthError("invalid_grant", "Refresh token expired");
  }
  if (input.resource !== undefined && canonicalResource(input.resource) !== row.oauth_resource) {
    await audit(env, { ...base, outcome: "refused", reason: "resource_mismatch" });
    throw new OAuthError("invalid_target", "resource must name this server's MCP endpoint");
  }
  // A refresh may narrow the grant (write to read, fewer permissions), never widen it.
  let access = row.access;
  let scopes = storedScopes(row.scopes, access);
  if (input.scope !== undefined) {
    const asked = accessForScope(input.scope);
    if ((asked.access === "write" && access === "read") || asked.scopes.some((s) => !scopes.includes(s))) {
      await audit(env, { ...base, outcome: "refused", reason: "scope_widened" });
      throw new OAuthError("invalid_scope", "A refresh cannot add scopes; authorize again");
    }
    ({ access, scopes } = asked);
  }
  const claimed = await env.DB.prepare("UPDATE oauth_refresh_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL")
    .bind(new Date().toISOString(), refreshHash)
    .run();
  if (!claimed.meta.changes) {
    await revokeGrant(env, row.token_id);
    await audit(env, { ...base, outcome: "refused", reason: "refresh_reused" });
    throw new OAuthError("invalid_grant", "Refresh token already used; the grant was revoked");
  }
  // The old access token stops working: the grant row holds only the new hash.
  const accessToken = `sgo_${randomToken()}`;
  const updated = await env.DB.prepare(
    "UPDATE api_tokens SET token_hash = ?, expires_at = ?, access = ?, scopes = ? WHERE id = ? AND revoked_at IS NULL",
  )
    .bind(await hashToken(accessToken), iso(Date.now() + ACCESS_TOKEN_TTL_SECONDS * 1000), access, scopes.join(" "), row.token_id)
    .run();
  if (!updated.meta.changes) throw new OAuthError("invalid_grant", "The grant was revoked");
  const refresh = await newRefreshToken(env, row.token_id);
  await audit(env, { ...base, outcome: "granted" });
  return {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
    refresh_token: refresh,
    scope: scopeFor(access, scopes),
    tokenId: row.token_id,
  };
}

/**
 * Token revocation (RFC 7009). Either kind of token ends its whole grant.
 * Unknown tokens are not an error, so the response reveals nothing.
 */
export async function revokeToken(env: WithdrawalEnv, token: string | undefined, clientId?: string): Promise<void> {
  if (!token) throw new OAuthError("invalid_request", "token is required");
  const hash = await hashToken(token);
  const grant =
    (await env.DB.prepare("SELECT id, user_id, oauth_client_id FROM api_tokens WHERE token_hash = ? AND oauth_client_id IS NOT NULL")
      .bind(hash)
      .first<{ id: string; user_id: string; oauth_client_id: string }>()) ??
    (await env.DB.prepare(
      `SELECT t.id, t.user_id, t.oauth_client_id FROM oauth_refresh_tokens r JOIN api_tokens t ON t.id = r.token_id
        WHERE r.token_hash = ?`,
    )
      .bind(hash)
      .first<{ id: string; user_id: string; oauth_client_id: string }>());
  if (!grant) return;
  if (clientId && clientId !== grant.oauth_client_id) {
    await audit(env, { event: "revoke", outcome: "refused", userId: grant.user_id, clientId, tokenId: grant.id, reason: "client_mismatch" });
    return;
  }
  await revokeGrant(env, grant.id);
  await audit(env, { event: "revoke", outcome: "granted", userId: grant.user_id, clientId: grant.oauth_client_id, tokenId: grant.id });
}
