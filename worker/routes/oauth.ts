/**
 * OAuth discovery and authorization server routes for the MCP endpoint
 * (#142). See worker/services/oauth.ts for the supported profile and
 * docs/mcp.md for the client walk-through.
 *
 * The discovery documents live at the origin root (/.well-known/...), so
 * wrangler.toml sends those paths to the Worker before static assets.
 * /api/oauth/* paths are public in middleware/auth.ts: authorize checks the
 * session itself, and the token, revoke and register endpoints authenticate
 * by what they are sent (a code with its PKCE verifier, a refresh token).
 */
import { accountPlan, choiceRefusal } from "../services/entitlements";
import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { AppEnv } from "../env";
import { currentSessionId, getSessionUser } from "../auth/session";
import { rateLimit } from "../middleware/rateLimit";
import { liveProject } from "../db/deleted";
import { EXTRA_SCOPES, type ExtraScope } from "../../shared/connector-scopes";
import {
  OAUTH_RESUME_COOKIE,
  OAuthError,
  accessForScope,
  audit,
  authorizationServerMetadata,
  canonicalResource,
  exchangeCode,
  issueCode,
  mcpResource,
  protectedResourceMetadata,
  redirectAllowed,
  refreshGrant,
  registerClient,
  resolveClient,
  revokeToken,
  serverOrigin,
  validCodeChallenge,
  type Access,
  type OAuthClient,
} from "../services/oauth";


const oauth = new Hono<AppEnv>();
const originOf = (c: Context<AppEnv>) => serverOrigin(c.env, c.req.url);

/* ---------------------------------------------------------------------------
 * Discovery (public, cacheable, CORS-open: no cookies are read)
 * ------------------------------------------------------------------------ */

const discoveryHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Cache-Control": "public, max-age=300",
};
for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/api/mcp"])
  oauth.get(path, (c) => c.json(protectedResourceMetadata(originOf(c)), 200, discoveryHeaders));
oauth.get("/.well-known/oauth-authorization-server", (c) =>
  c.json(authorizationServerMetadata(originOf(c)), 200, discoveryHeaders),
);

oauth.use("/api/oauth/*", rateLimit("RL_AUTH"));

/* ---------------------------------------------------------------------------
 * Authorization endpoint
 * ------------------------------------------------------------------------ */

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

function page(title: string, body: string, status: 200 | 400 = 200, callbackOrigin?: string) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
      `<title>${escapeHtml(title)} · Scenographist</title>` +
      `<style>body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:3rem auto;padding:0 1rem;color:#111}` +
      `fieldset{border:1px solid #ccc;border-radius:6px;margin:1rem 0;padding:.75rem 1rem}button{font:inherit;padding:.5rem 1rem;margin-right:.5rem}` +
      `.muted{color:#555}code{word-break:break-all}</style></head><body>${body}</body></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        // The consent page must never be framed (clickjacking).
        "X-Frame-Options": "DENY",
        // Chromium checks form-action across the authorization POST's redirect.
        // Only consent gets the already-validated client's callback origin;
        // error pages retain self-only forms. Never allow arbitrary destinations.
        "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'${callbackOrigin ? ` ${callbackOrigin}` : ""}; frame-ancestors 'none'`,
      },
    },
  );
}

const errorPage = (message: string) =>
  page("Cannot connect", `<h1>This connection cannot be set up</h1><p>${escapeHtml(message)}</p>`, 400);

interface AuthorizeRequest {
  client: OAuthClient;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  resource: string;
  access: Access;
  scopes: ExtraScope[];
  scope: string | null;
}

/** Thrown once the redirect URI is trusted: the error goes back to the client. */
class RedirectError extends Error {
  constructor(readonly code: string, readonly description: string) {
    super(description);
  }
}

async function validateAuthorize(c: Context<AppEnv>, params: Record<string, string | undefined>): Promise<AuthorizeRequest> {
  // Until the client and its redirect URI are trusted, errors are shown here
  // and never redirected (OAuth 2.1 section 4.1.2.1).
  const client = await resolveClient(c.env, params.client_id);
  const redirectUri = params.redirect_uri;
  if (!redirectUri || !redirectAllowed(client.redirectUris, redirectUri))
    throw new OAuthError("invalid_request", "redirect_uri is not registered for this client");
  if (params.response_type !== "code") throw new RedirectError("unsupported_response_type", "Only response_type=code is supported");
  if (params.code_challenge_method !== "S256" || !validCodeChallenge(params.code_challenge))
    throw new RedirectError("invalid_request", "PKCE with code_challenge_method=S256 is required");
  const resource = canonicalResource(params.resource);
  if (!resource || resource !== mcpResource(originOf(c)))
    throw new RedirectError("invalid_target", "resource must name this server's MCP endpoint");
  let asked: ReturnType<typeof accessForScope>;
  try {
    asked = accessForScope(params.scope);
  } catch (e) {
    throw new RedirectError("invalid_scope", e instanceof Error ? e.message : "Unsupported scope");
  }
  return {
    client,
    redirectUri,
    state: params.state ?? null,
    codeChallenge: params.code_challenge!,
    resource,
    ...asked,
    scope: params.scope ?? null,
  };
}

function redirectWith(c: Context<AppEnv>, request: { redirectUri: string; state: string | null }, values: Record<string, string>) {
  const url = new URL(request.redirectUri);
  for (const [k, v] of Object.entries(values)) url.searchParams.set(k, v);
  if (request.state !== null) url.searchParams.set("state", request.state);
  // RFC 9207: the client checks it is talking to the issuer it discovered.
  url.searchParams.set("iss", originOf(c));
  return c.redirect(url.toString(), 302);
}

function consentPage(request: AuthorizeRequest, projects: { id: string; title: string }[], hidden: Record<string, string>) {
  const callback = new URL(request.redirectUri);
  const host = callback.host;
  // URL parsing removes controls, but unusual hostnames can retain semicolons.
  // Never interpolate a CSP directive separator into a response header.
  if (/[;\s]/.test(callback.origin)) return errorPage("The callback origin cannot be used for form redirects");
  const fields = Object.entries(hidden)
    .map(([k, v]) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(v)}">`)
    .join("");
  const projectOptions = [
    `<option value="">All my projects</option>`,
    ...projects.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.title)}</option>`),
  ].join("");
  const accessChoice =
    request.access === "write"
      ? `<fieldset><legend>Access</legend>` +
        `<label><input type="radio" name="access" value="write" checked> Read and edit scenes</label><br>` +
        `<label><input type="radio" name="access" value="read"> Read scenes only</label></fieldset>`
      : `<input type="hidden" name="access" value="read"><p>Access: <strong>read scenes only</strong>.</p>`;
  const asked = EXTRA_SCOPES.filter((s) => request.scopes.includes(s.id));
  const extras = asked.length
    ? `<fieldset><legend>Also allow it to</legend>` +
      asked
        .map(
          (s) =>
            `<label><input type="checkbox" name="allow_${escapeHtml(s.id)}" value="yes" checked> ${escapeHtml(s.label)}` +
            `${s.needsWrite ? ` <span class="muted">(not with “Read scenes only”)</span>` : ""}</label>`,
        )
        .join("<br>") +
      `</fieldset>`
    : "";
  return page(
    "Connect an MCP client",
    `<h1>Allow ${escapeHtml(request.client.name)} to use your scenes?</h1>` +
      `<p class="muted">After you allow it, you return to <strong>${escapeHtml(host)}</strong>` +
      `${request.client.kind === "metadata-document" ? ` (client <code>${escapeHtml(request.client.id)}</code>)` : ""}.` +
      ` Only continue if you started this connection.</p>` +
      `<form method="post" action="/api/oauth/authorize">${fields}` +
      `<fieldset><legend>Scenes</legend><label>Project <select name="project_id">${projectOptions}</select></label></fieldset>` +
      accessChoice +
      extras +
      `<p class="muted">It cannot spend credits: paid steps wait for your approval in Scenographist. ` +
      `It cannot reach admin or account settings. Access lasts one hour and renews for up to 30 days; ` +
      `revoke it at any time under Apps → Connect.</p>` +
      `<button type="submit" name="decision" value="allow">Allow</button>` +
      `<button type="submit" name="decision" value="deny">Deny</button></form>`,
    200,
    callback.origin,
  );
}

const AUTHORIZE_PARAMS = [
  "response_type",
  "client_id",
  "redirect_uri",
  "state",
  "code_challenge",
  "code_challenge_method",
  "resource",
  "scope",
] as const;

oauth.get("/api/oauth/authorize", async (c) => {
  const params = Object.fromEntries(AUTHORIZE_PARAMS.map((k) => [k, c.req.query(k)]));
  let request: AuthorizeRequest;
  try {
    request = await validateAuthorize(c, params);
  } catch (e) {
    if (e instanceof RedirectError) {
      const redirectUri = params.redirect_uri!;
      return redirectWith(c, { redirectUri, state: params.state ?? null }, { error: e.code, error_description: e.description });
    }
    if (e instanceof OAuthError) return errorPage(e.description);
    throw e;
  }
  const user = await getSessionUser(c);
  if (!user) {
    // Sign in first, then come back to this same request.
    setCookie(c, OAUTH_RESUME_COOKIE, new URL(c.req.url).search, {
      httpOnly: true,
      secure: c.env.ENVIRONMENT === "production",
      sameSite: "Lax",
      path: "/",
      maxAge: 600,
    });
    return c.redirect("/login?next=oauth", 302);
  }
  const { results: projects } = await c.env.DB.prepare(
    `SELECT id, title FROM projects WHERE user_id = ? AND ${liveProject("projects.id")} ORDER BY updated_at DESC LIMIT 200`,
  )
    .bind(user.id)
    .all<{ id: string; title: string }>();
  const hidden: Record<string, string> = {};
  for (const k of AUTHORIZE_PARAMS) if (params[k] !== undefined) hidden[k] = params[k]!;
  return consentPage(request, projects, hidden);
});

/** After sign-in: back to the authorization request kept in the cookie. */
oauth.get("/api/oauth/resume", (c) => {
  const search = getCookie(c, OAUTH_RESUME_COOKIE);
  deleteCookie(c, OAUTH_RESUME_COOKIE, { path: "/" });
  // Only ever this server's own authorize path: the cookie holds a query string.
  if (!search || !search.startsWith("?")) return c.redirect("/dashboard", 302);
  return c.redirect(`/api/oauth/authorize${search}`, 302);
});

oauth.post("/api/oauth/authorize", async (c) => {
  // A cross-site form post carries no Lax session cookie; this also refuses
  // a same-site page that is not this origin.
  const origin = c.req.header("Origin");
  if (origin !== new URL(c.req.url).origin) return errorPage("This request did not come from the consent page.");
  const user = await getSessionUser(c);
  if (!user) return errorPage("Sign in to Scenographist, then start the connection again from your client.");
  const form = await c.req.parseBody();
  const field = (k: string) => (typeof form[k] === "string" ? (form[k] as string) : undefined);
  const params = Object.fromEntries(AUTHORIZE_PARAMS.map((k) => [k, field(k)]));
  let request: AuthorizeRequest;
  try {
    request = await validateAuthorize(c, params);
  } catch (e) {
    if (e instanceof RedirectError)
      return redirectWith(c, { redirectUri: params.redirect_uri!, state: params.state ?? null }, { error: e.code, error_description: e.description });
    if (e instanceof OAuthError) return errorPage(e.description);
    throw e;
  }
  if (field("decision") !== "allow") {
    await audit(c.env, { event: "authorize", outcome: "refused", userId: user.id, clientId: request.client.id, reason: "user_denied" });
    return redirectWith(c, request, { error: "access_denied", error_description: "The user denied access" });
  }
  const refusal = choiceRefusal(await accountPlan(c.env.DB, user.id), "connector.kinds", "assistant");
  if (refusal) {
    await audit(c.env, { event: "authorize", outcome: "refused", userId: user.id, clientId: request.client.id, reason: "plan" });
    return redirectWith(c, request, { error: "access_denied", error_description: refusal.message });
  }
  const projectId = field("project_id") || null;
  if (projectId) {
    const owned = await c.env.DB.prepare(`SELECT 1 AS ok FROM projects WHERE id = ? AND user_id = ? AND ${liveProject("projects.id")}`).bind(projectId, user.id).first();
    if (!owned) return errorPage("That project is not yours.");
  }
  // The user may narrow write to read here, never widen read to write.
  const access: Access = request.access === "write" && field("access") !== "read" ? "write" : "read";
  // Only what was asked for and left ticked; read-only drops what makes something new.
  const scopes = request.scopes.filter((s) => field(`allow_${s}`) === "yes");
  const code = await issueCode(c.env, {
    userId: user.id,
    sessionId: await currentSessionId(c),
    clientId: request.client.id,
    clientName: request.client.name,
    redirectUri: request.redirectUri,
    codeChallenge: request.codeChallenge,
    resource: request.resource,
    access,
    scopes,
    projectId,
  });
  await audit(c.env, { event: "authorize", outcome: "granted", userId: user.id, clientId: request.client.id, reason: access });
  return redirectWith(c, request, { code });
});

/* ---------------------------------------------------------------------------
 * Token, revocation and registration endpoints
 * ------------------------------------------------------------------------ */

const tokenHeaders = {
  "Cache-Control": "no-store",
  Pragma: "no-cache",
  "Access-Control-Allow-Origin": "*",
};

async function formOf(c: Context<AppEnv>): Promise<Record<string, string>> {
  const type = c.req.header("Content-Type") ?? "";
  if (type.includes("application/json")) {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(body).filter(([, v]) => typeof v === "string")) as Record<string, string>;
  }
  const body = await c.req.parseBody();
  return Object.fromEntries(Object.entries(body).filter(([, v]) => typeof v === "string")) as Record<string, string>;
}

function oauthError(c: Context<AppEnv>, e: OAuthError) {
  return c.json(
    { error: e.code, error_description: e.description },
    e.code === "invalid_client" ? 401 : 400,
    tokenHeaders,
  );
}

for (const path of ["/api/oauth/token", "/api/oauth/revoke", "/api/oauth/register"])
  oauth.options(path, (c) =>
    c.body(null, 204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST",
      "Access-Control-Allow-Headers": "Content-Type",
    }),
  );

oauth.post("/api/oauth/token", async (c) => {
  const form = await formOf(c);
  try {
    if (form.grant_type === "authorization_code") {
      const { tokenId: _t, userId: _u, ...response } = await exchangeCode(c.env, {
        code: form.code,
        clientId: form.client_id,
        redirectUri: form.redirect_uri,
        verifier: form.code_verifier,
        resource: form.resource,
      });
      return c.json(response, 200, tokenHeaders);
    }
    if (form.grant_type === "refresh_token") {
      const { tokenId: _t, ...response } = await refreshGrant(c.env, {
        refreshToken: form.refresh_token,
        clientId: form.client_id,
        resource: form.resource,
        scope: form.scope,
      });
      return c.json(response, 200, tokenHeaders);
    }
    throw new OAuthError("unsupported_grant_type", "grant_type must be authorization_code or refresh_token");
  } catch (e) {
    if (e instanceof OAuthError) return oauthError(c, e);
    throw e;
  }
});

oauth.post("/api/oauth/revoke", async (c) => {
  const form = await formOf(c);
  try {
    await revokeToken(c.env, form.token, form.client_id);
  } catch (e) {
    if (e instanceof OAuthError) return oauthError(c, e);
    throw e;
  }
  // RFC 7009: 200 whether or not the token existed.
  return c.body(null, 200, tokenHeaders);
});

oauth.post("/api/oauth/register", async (c) => {
  const body = await c.req.json().catch(() => null);
  try {
    const client = await registerClient(c.env, body);
    await audit(c.env, { event: "register", outcome: "granted", clientId: client.client_id });
    return c.json(client, 201, tokenHeaders);
  } catch (e) {
    if (e instanceof OAuthError) return oauthError(c, e);
    throw e;
  }
});

export default oauth;
