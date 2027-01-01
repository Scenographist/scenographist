/**
 * #142: delegated OAuth for /api/mcp. Synthetic fixtures only: a fake Client
 * ID Metadata Document served by a stubbed fetch, two synthetic users, PKCE
 * verifiers generated per test.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index";
import { json, registerUser, request, requestAs, requestWithBearer, resetDatabase, type TestUser } from "./helpers";
import { createScene } from "./scene-fixtures";
import { codeChallenge, randomToken } from "../auth/oauth";

const ORIGIN = "https://example.com";
const RESOURCE = `${ORIGIN}/api/mcp`;
const CLIENT = "https://client.example.test/oauth/client.json";
const REDIRECT = "http://127.0.0.1:33418/callback";
const clientDoc = (over: Record<string, unknown> = {}) => ({
  client_id: CLIENT,
  client_name: "Synthetic MCP client",
  redirect_uris: ["http://127.0.0.1/callback"],
  token_endpoint_auth_method: "none",
  ...over,
});

let user: TestUser, other: TestUser;
let projectA: string, projectB: string, sceneA: string, sceneB: string;
let doc: Record<string, unknown>;
let metadataFetches = 0;

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("oauth-owner@example.test");
  other = await registerUser("oauth-other@example.test");
  const a = await createScene(user, { title: "Scene A" });
  const b = await createScene(user, { title: "Scene B" });
  sceneA = a.id;
  sceneB = b.id;
  projectA = (a as unknown as { projectId: string }).projectId;
  projectB = (b as unknown as { projectId: string }).projectId;
  doc = clientDoc();
  metadataFetches = 0;
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === CLIENT) {
      metadataFetches++;
      return Response.json(doc);
    }
    return realFetch(input as RequestInfo, init);
  });
});
afterEach(() => vi.restoreAllMocks());

async function pkce() {
  const verifier = randomToken(48);
  return { verifier, challenge: await codeChallenge(verifier) };
}

function authorizeQuery(challenge: string, over: Record<string, string | null> = {}) {
  const params: Record<string, string | null> = {
    response_type: "code",
    client_id: CLIENT,
    redirect_uri: REDIRECT,
    state: "synthetic-state",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: RESOURCE,
    scope: "scenes:read",
    ...over,
  };
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null) q.set(k, v);
  return q;
}

/** Submit the consent form as the browser would. */
function consent(as: TestUser, query: URLSearchParams, form: Record<string, string>, origin = ORIGIN) {
  const body = new URLSearchParams(query);
  for (const [k, v] of Object.entries(form)) body.set(k, v);
  return requestAs(as, "/api/oauth/authorize", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: origin },
    body: body.toString(),
    redirect: "manual",
  });
}

const tokenRequest = (form: Record<string, string>) =>
  request("/api/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });

/** The whole flow: consent, code, token. */
async function connect(
  options: { scope?: string; project?: string; access?: string; as?: TestUser; allow?: string[] } = {},
) {
  const { verifier, challenge } = await pkce();
  const query = authorizeQuery(challenge, { scope: options.scope ?? "scenes:read" });
  const page = await requestAs(options.as ?? user, `/api/oauth/authorize?${query}`);
  expect(page.status).toBe(200);
  const res = await consent(options.as ?? user, query, {
    decision: "allow",
    project_id: options.project ?? "",
    ...(options.access ? { access: options.access } : {}),
    ...Object.fromEntries((options.allow ?? []).map((s) => [`allow_${s}`, "yes"])),
  });
  expect(res.status).toBe(302);
  const back = new URL(res.headers.get("Location")!);
  expect(back.origin + back.pathname).toBe("http://127.0.0.1:33418/callback");
  expect(back.searchParams.get("state")).toBe("synthetic-state");
  expect(back.searchParams.get("iss")).toBe(ORIGIN);
  const code = back.searchParams.get("code")!;
  const token = await tokenRequest({
    grant_type: "authorization_code",
    code,
    redirect_uri: REDIRECT,
    client_id: CLIENT,
    code_verifier: verifier,
    resource: RESOURCE,
  });
  expect(token.status).toBe(200);
  expect(token.headers.get("Cache-Control")).toBe("no-store");
  return { ...((await token.json()) as { access_token: string; refresh_token: string; scope: string; expires_in: number }), code, verifier };
}

let rpcId = 0;
const rpc = (tok: string, method: string, params?: unknown) =>
  requestWithBearer(tok, "/api/mcp", json("POST", { jsonrpc: "2.0", id: ++rpcId, method, ...(params ? { params } : {}) }));
const listScenes = async (tok: string) => {
  const res = await rpc(tok, "tools/call", { name: "list_scenes", arguments: {} });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { result: { structuredContent: { scenes: { id: string }[] } } };
  return body.result.structuredContent.scenes.map((s) => s.id).sort();
};
const auditRows = async () =>
  (await env.DB.prepare("SELECT * FROM oauth_audit ORDER BY at").all<Record<string, string | null>>()).results;

describe("discovery", () => {
  it("challenges an unauthenticated call with the resource metadata URL", async () => {
    const res = await request("/api/mcp", json("POST", { jsonrpc: "2.0", id: 1, method: "initialize" }));
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toBe(
      `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/mcp", scope="scenes:read"`,
    );
    const bad = await requestWithBearer("sgt_not-a-token", "/api/mcp", json("POST", { jsonrpc: "2.0", id: 1, method: "initialize" }));
    expect(bad.status).toBe(401);
    expect(bad.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
  });

  it("serves protected resource metadata at the path and at the root", async () => {
    for (const path of ["/.well-known/oauth-protected-resource/api/mcp", "/.well-known/oauth-protected-resource"]) {
      const res = await request(path);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        resource: RESOURCE,
        authorization_servers: [ORIGIN],
        scopes_supported: ["scenes:read", "scenes:write", "projects:write", "export", "generate", "render"],
        bearer_methods_supported: ["header"],
      });
    }
  });

  it("serves authorization server metadata with PKCE S256, CIMD and RFC 9207", async () => {
    const res = await request("/.well-known/oauth-authorization-server");
    const meta = (await res.json()) as Record<string, unknown>;
    expect(meta).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/api/oauth/authorize`,
      token_endpoint: `${ORIGIN}/api/oauth/token`,
      revocation_endpoint: `${ORIGIN}/api/oauth/revoke`,
      code_challenge_methods_supported: ["S256"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
      token_endpoint_auth_methods_supported: ["none"],
    });
    expect(meta.scopes_supported).not.toContain("offline_access");
  });
});

describe("authorization code flow", () => {
  it("issues a read token scoped to one project that lists and reads only that project", async () => {
    const t = await connect({ project: projectA });
    expect(t.scope).toBe("scenes:read");
    expect(t.expires_in).toBe(3600);
    expect(t.access_token).toMatch(/^sgo_/);
    expect(metadataFetches).toBeGreaterThan(0);
    const init = await rpc(t.access_token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "synthetic", version: "0" } });
    expect(init.status).toBe(200);
    expect(await listScenes(t.access_token)).toEqual([sceneA]);
    const read = await rpc(t.access_token, "tools/call", { name: "get_scene", arguments: { sceneId: sceneB } });
    expect(((await read.json()) as { result: { isError: boolean } }).result.isError).toBe(true);
    // The grant is listed in Connect with its client name and expiry.
    const tokens = (await (await requestAs(user, "/api/tokens")).json()) as { label: string; oauth: boolean; expiresAt: string; access: string; projectId: string }[];
    expect(tokens).toEqual([expect.objectContaining({ label: "Synthetic MCP client", oauth: true, access: "read", projectId: projectA })]);
    // The listed expiry is the grant's (its refresh token, 30 days), not the
    // hour-long access token's, so Connect does not show it expired after an hour.
    const days = (Date.parse(tokens[0].expiresAt) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29);
    expect(days).toBeLessThanOrEqual(30);
    await env.DB.prepare("UPDATE api_tokens SET expires_at = ?").bind(new Date(Date.now() - 1000).toISOString()).run();
    const [idle] = (await (await requestAs(user, "/api/tokens")).json()) as { expiresAt: string }[];
    expect(Date.parse(idle.expiresAt)).toBeGreaterThan(Date.now());
    // Once the refresh token is spent without a successor, the access expiry is what is left.
    await env.DB.prepare("UPDATE oauth_refresh_tokens SET used_at = ?").bind(new Date().toISOString()).run();
    const [ended] = (await (await requestAs(user, "/api/tokens")).json()) as { expiresAt: string }[];
    expect(Date.parse(ended.expiresAt)).toBeLessThan(Date.now());
  });

  it("answers an editing tool with 403 insufficient_scope for a read grant, and allows it with scenes:write", async () => {
    const read = await connect();
    const denied = await rpc(read.access_token, "tools/call", { name: "move", arguments: { sceneId: sceneA, id: "x", position: { x: 0, y: 0, z: 0 } } });
    expect(denied.status).toBe(403);
    const challenge = denied.headers.get("WWW-Authenticate")!;
    expect(challenge).toContain('error="insufficient_scope"');
    expect(challenge).toContain('scope="scenes:read scenes:write"');
    expect(challenge).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/mcp"`);
    const entries = await auditRows();
    const grant = entries.find((entry) => entry.event === "token" && entry.outcome === "granted");
    expect(grant?.token_id).toBeTruthy();
    expect(entries.filter((entry) => entry.event === "access")).toEqual([
      expect.objectContaining({
        outcome: "refused", reason: "insufficient_scope", user_id: user.id,
        client_id: CLIENT, token_id: grant?.token_id,
      }),
    ]);
    const tools = (await (await rpc(read.access_token, "tools/list")).json()) as { result: { tools: { name: string }[] } };
    expect(tools.result.tools.map((t) => t.name)).not.toContain("move");

    const write = await connect({ scope: "scenes:read scenes:write" });
    expect(write.scope).toBe("scenes:read scenes:write");
    const allowed = await rpc(write.access_token, "tools/call", { name: "move", arguments: { sceneId: sceneA, id: "missing", position: { x: 0, y: 0, z: 0 } } });
    expect(allowed.status).toBe(200);
  });

  it("answers unknown or malformed tool calls without asking for write scope", async () => {
    const read = await connect({ project: projectA });
    const unknown = await rpc(read.access_token, "tools/call", { name: "list_scene", arguments: {} });
    expect(unknown.status).toBe(200);
    expect(unknown.headers.has("WWW-Authenticate")).toBe(false);
    expect(await unknown.json()).toMatchObject({ error: { code: -32602, message: "Unknown tool: list_scene" } });

    const malformed = await rpc(read.access_token, "tools/call", { name: "move", arguments: [] });
    expect(malformed.status).toBe(200);
    expect(malformed.headers.has("WWW-Authenticate")).toBe(false);
    expect(await malformed.json()).toMatchObject({ error: { code: -32602, message: "arguments must be an object" } });

    const envelope = await requestWithBearer(read.access_token, "/api/mcp", json("POST", {
      jsonrpc: "1.0", id: 1, method: "tools/call", params: { name: "move" },
    }));
    expect(envelope.status).toBe(200);
    expect(envelope.headers.has("WWW-Authenticate")).toBe(false);
    expect(await envelope.json()).toMatchObject({ error: { code: -32600, message: "Invalid request" } });

    const notification = await requestWithBearer(read.access_token, "/api/mcp", json("POST", {
      jsonrpc: "2.0", method: "tools/call", params: { name: "move", arguments: { sceneId: sceneA } },
    }));
    expect(notification.status).toBe(202);
    expect(notification.headers.has("WWW-Authenticate")).toBe(false);
    expect((await auditRows()).filter((entry) => entry.event === "access")).toEqual([]);
    expect(await listScenes(read.access_token)).toEqual([sceneA]);
  });

  it("lets the user narrow write to read on the consent page", async () => {
    const t = await connect({ scope: "scenes:read scenes:write", access: "read" });
    expect(t.scope).toBe("scenes:read");
  });

  it("returns access_denied to the client when the user denies", async () => {
    const { challenge } = await pkce();
    const query = authorizeQuery(challenge);
    const res = await consent(user, query, { decision: "deny" });
    const back = new URL(res.headers.get("Location")!);
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.get("state")).toBe("synthetic-state");
    expect((await auditRows()).map((r) => [r.event, r.outcome, r.reason])).toEqual([["authorize", "refused", "user_denied"]]);
  });

  it("sends a signed-out user to sign in and back to the same request", async () => {
    const { challenge } = await pkce();
    const query = authorizeQuery(challenge);
    const res = await request(`/api/oauth/authorize?${query}`, { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/login?next=oauth");
    const cookie = res.headers.get("Set-Cookie")!.split(";")[0];
    expect(cookie).toMatch(/^scenographist_oauth_resume=/);
    const resume = await request("/api/oauth/resume", { headers: { Cookie: cookie }, redirect: "manual" });
    expect(resume.headers.get("Location")).toBe(`/api/oauth/authorize?${query}`);
    // No cookie: back to the app, never to a URL taken from the request.
    expect((await request("/api/oauth/resume", { redirect: "manual" })).headers.get("Location")).toBe("/dashboard");
  });
});

describe("refused requests", () => {
  it("allows only the validated callback origin in consent form redirects, retaining the other CSP protections", async () => {
    const { challenge } = await pkce();
    for (const redirect of [REDIRECT, "https://receiver.example.test/callback"]) {
      doc = clientDoc({ redirect_uris: [redirect] });
      const res = await requestAs(user, `/api/oauth/authorize?${authorizeQuery(challenge, { redirect_uri: redirect })}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Security-Policy")).toBe(
        `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${new URL(redirect).origin}; frame-ancestors 'none'`,
      );
      expect(res.headers.get("X-Frame-Options")).toBe("DENY");
      expect(res.headers.get("Cache-Control")).toBe("no-store");
    }
    const refused = await requestAs(user, `/api/oauth/authorize?${authorizeQuery(challenge, { redirect_uri: "https://unregistered.example.test/callback" })}`);
    expect(refused.status).toBe(400);
    expect(refused.headers.get("Location")).toBeNull();
    expect(refused.headers.get("Content-Security-Policy")).toBe("default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
    const malformedOrigin = "https://receiver;invalid.example.test/callback";
    doc = clientDoc({ redirect_uris: [malformedOrigin] });
    const malformed = await requestAs(user, `/api/oauth/authorize?${authorizeQuery(challenge, { redirect_uri: malformedOrigin })}`);
    expect(malformed.status).toBe(400);
    expect(malformed.headers.get("Content-Security-Policy")).toBe("default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
  });

  it("shows an error page and never redirects for an untrusted client or redirect URI", async () => {
    const { challenge } = await pkce();
    const unregistered = await requestAs(user, `/api/oauth/authorize?${authorizeQuery(challenge, { redirect_uri: "https://attacker.example.test/cb" })}`);
    expect(unregistered.status).toBe(400);
    expect(unregistered.headers.get("Location")).toBeNull();
    doc = clientDoc({ client_id: "https://client.example.test/other.json" });
    const mismatched = await requestAs(user, `/api/oauth/authorize?${authorizeQuery(challenge)}`);
    expect(mismatched.status).toBe(400);
    expect(mismatched.headers.get("Content-Type")).toContain("text/html");
    expect(await mismatched.text()).toContain("does not name this client_id");
    const plainHttp = await requestAs(user, `/api/oauth/authorize?${authorizeQuery(challenge, { client_id: "http://client.example.test/c.json" })}`);
    expect(plainHttp.status).toBe(400);
  });

  it("redirects protocol errors once the client is trusted: PKCE, resource and scope", async () => {
    const { challenge } = await pkce();
    const cases: [Record<string, string | null>, string][] = [
      [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ code_challenge: null }, "invalid_request"],
      [{ resource: "https://elsewhere.example.test/api/mcp" }, "invalid_target"],
      [{ resource: null }, "invalid_target"],
      [{ scope: "admin" }, "invalid_scope"],
      [{ response_type: "token" }, "unsupported_response_type"],
    ];
    for (const [over, error] of cases) {
      const res = await requestAs(user, `/api/oauth/authorize?${authorizeQuery(challenge, over)}`, { redirect: "manual" });
      expect(res.status, JSON.stringify(over)).toBe(302);
      expect(new URL(res.headers.get("Location")!).searchParams.get("error")).toBe(error);
    }
  });

  it("refuses a consent post from another origin and a project the user does not own", async () => {
    const { challenge } = await pkce();
    const query = authorizeQuery(challenge);
    const foreign = await consent(user, query, { decision: "allow" }, "https://attacker.example.test");
    expect(foreign.status).toBe(400);
    const otherProject = await createScene(other, { title: "Not yours" });
    const res = await consent(user, query, { decision: "allow", project_id: (otherProject as unknown as { projectId: string }).projectId });
    expect(res.status).toBe(400);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM oauth_codes").first("n")).toBe(0);
  });

  it("refuses a wrong verifier, a wrong resource and a replayed code, revoking the replayed code's grant", async () => {
    const { verifier, challenge } = await pkce();
    const query = authorizeQuery(challenge);
    const res = await consent(user, query, { decision: "allow" });
    const code = new URL(res.headers.get("Location")!).searchParams.get("code")!;
    const base = { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: CLIENT, resource: RESOURCE };
    const wrongVerifier = await tokenRequest({ ...base, code_verifier: (await pkce()).verifier });
    expect(await wrongVerifier.json()).toMatchObject({ error: "invalid_grant" });
    const wrongResource = await tokenRequest({ ...base, code_verifier: verifier, resource: "https://elsewhere.example.test/api/mcp" });
    expect(await wrongResource.json()).toMatchObject({ error: "invalid_target" });
    const first = await tokenRequest({ ...base, code_verifier: verifier });
    expect(first.status).toBe(200);
    const { access_token } = (await first.json()) as { access_token: string };
    expect((await rpc(access_token, "tools/list")).status).toBe(200);
    const replay = await tokenRequest({ ...base, code_verifier: verifier });
    expect(await replay.json()).toMatchObject({ error: "invalid_grant" });
    expect((await rpc(access_token, "tools/list")).status).toBe(401);
  });

  it("refuses a code presented with another of the client's redirect URIs", async () => {
    const { verifier, challenge } = await pkce();
    const res = await consent(user, authorizeQuery(challenge), { decision: "allow" });
    const code = new URL(res.headers.get("Location")!).searchParams.get("code")!;
    const base = { grant_type: "authorization_code", code, client_id: CLIENT, code_verifier: verifier, resource: RESOURCE };
    const moved = await tokenRequest({ ...base, redirect_uri: "http://127.0.0.1:33419/callback" });
    expect(moved.status).toBe(400);
    expect(await moved.json()).toMatchObject({ error: "invalid_grant" });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM api_tokens").first("n")).toBe(0);
    expect((await tokenRequest({ ...base, redirect_uri: REDIRECT })).status).toBe(200);
  });

  it("refuses an expired code", async () => {
    const { verifier, challenge } = await pkce();
    const query = authorizeQuery(challenge);
    const res = await consent(user, query, { decision: "allow" });
    const code = new URL(res.headers.get("Location")!).searchParams.get("code")!;
    await env.DB.prepare("UPDATE oauth_codes SET expires_at = ?").bind(new Date(Date.now() - 1000).toISOString()).run();
    const late = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: CLIENT, code_verifier: verifier, resource: RESOURCE });
    expect(await late.json()).toMatchObject({ error: "invalid_grant", error_description: "Authorization code expired" });
  });
});

describe("lifecycle", () => {
  it("refuses an expired access token with invalid_token and audits it", async () => {
    const t = await connect();
    await env.DB.prepare("UPDATE api_tokens SET expires_at = ?").bind(new Date(Date.now() - 1000).toISOString()).run();
    const res = await rpc(t.access_token, "tools/list");
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
    expect((await auditRows()).at(-1)).toMatchObject({ event: "access", outcome: "refused", reason: "expired" });
  });

  it("refuses a token bound to another resource", async () => {
    const t = await connect();
    await env.DB.prepare("UPDATE api_tokens SET oauth_resource = ?").bind("https://elsewhere.example.test/api/mcp").run();
    expect((await rpc(t.access_token, "tools/list")).status).toBe(401);
  });

  it("rotates refresh tokens, ends the old access token, and revokes the grant when a used refresh token returns", async () => {
    const t = await connect({ project: projectA });
    const refreshed = await tokenRequest({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: CLIENT, resource: RESOURCE });
    expect(refreshed.status).toBe(200);
    const next = (await refreshed.json()) as { access_token: string; refresh_token: string };
    expect(next.refresh_token).not.toBe(t.refresh_token);
    expect((await rpc(t.access_token, "tools/list")).status).toBe(401);
    expect(await listScenes(next.access_token)).toEqual([sceneA]);
    // The old refresh token again: someone else may hold it.
    const reused = await tokenRequest({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: CLIENT });
    expect(await reused.json()).toMatchObject({ error: "invalid_grant" });
    expect((await rpc(next.access_token, "tools/list")).status).toBe(401);
    const after = await tokenRequest({ grant_type: "refresh_token", refresh_token: next.refresh_token, client_id: CLIENT });
    expect(await after.json()).toMatchObject({ error: "invalid_grant" });
    expect((await auditRows()).map((r) => r.reason)).toContain("refresh_reused");
  });

  it("refuses an expired refresh token and issues nothing for it", async () => {
    const t = await connect();
    await env.DB.prepare("UPDATE oauth_refresh_tokens SET expires_at = ?").bind(new Date(Date.now() - 1000).toISOString()).run();
    const late = await tokenRequest({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: CLIENT, resource: RESOURCE });
    expect(late.status).toBe(400);
    expect(await late.json()).toMatchObject({ error: "invalid_grant" });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM oauth_refresh_tokens").first("n")).toBe(1);
  });

  it("never widens scope on refresh and refuses another client's refresh token", async () => {
    const t = await connect();
    const widen = await tokenRequest({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: CLIENT, scope: "scenes:write" });
    expect(await widen.json()).toMatchObject({ error: "invalid_scope" });
    const stolen = await tokenRequest({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: "https://client.example.test/thief.json" });
    expect(await stolen.json()).toMatchObject({ error: "invalid_grant" });
  });

  it("revokes through the revocation endpoint and from Connect, at once", async () => {
    const viaEndpoint = await connect();
    const r = await request("/api/oauth/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: viaEndpoint.access_token, client_id: CLIENT }).toString(),
    });
    expect(r.status).toBe(200);
    expect((await rpc(viaEndpoint.access_token, "tools/list")).status).toBe(401);
    const refresh = await tokenRequest({ grant_type: "refresh_token", refresh_token: viaEndpoint.refresh_token, client_id: CLIENT });
    expect(await refresh.json()).toMatchObject({ error: "invalid_grant" });

    const viaApp = await connect();
    const [grant] = ((await (await requestAs(user, "/api/tokens")).json()) as { id: string; revokedAt: string | null }[]).filter((g) => !g.revokedAt);
    expect((await requestAs(user, `/api/tokens/${grant.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await rpc(viaApp.access_token, "tools/list")).status).toBe(401);
    const refreshApp = await tokenRequest({ grant_type: "refresh_token", refresh_token: viaApp.refresh_token, client_id: CLIENT });
    expect(await refreshApp.json()).toMatchObject({ error: "invalid_grant" });
    // Unknown tokens are not an error (RFC 7009).
    const unknown = await request("/api/oauth/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "token=sgo_unknown",
    });
    expect(unknown.status).toBe(200);
  });

  it("keeps OAuth and app tokens off every session route, so they never reach admin or account settings", async () => {
    const t = await connect({ scope: "scenes:read scenes:write" });
    for (const path of ["/api/tokens", "/api/projects", "/api/auth/user", "/api/live-links"]) {
      const res = await requestWithBearer(t.access_token, path);
      expect([401, 200].includes(res.status), path).toBe(true);
      if (path === "/api/auth/user") expect(await res.json()).not.toMatchObject({ id: user.id });
      else expect(res.status, path).toBe(401);
    }
    // A bearer token cannot mint another token.
    expect((await requestWithBearer(t.access_token, "/api/tokens", json("POST", { label: "x", clientKind: "other" }))).status).toBe(401);
  });

  it("keeps app-issued tokens working unchanged", async () => {
    const res = await requestAs(user, "/api/tokens", json("POST", { label: "App token", clientKind: "blender", access: "read" }));
    const { token } = (await res.json()) as { token: string };
    expect(await listScenes(token)).toEqual([sceneA, sceneB].sort());
    // App tokens keep their JSON-RPC refusal for an editing tool.
    const move = await rpc(token, "tools/call", { name: "move", arguments: { sceneId: sceneA, id: "x", position: { x: 0, y: 0, z: 0 } } });
    expect(move.status).toBe(200);
  });

  it("writes audit rows with outcomes only, never a token, code or verifier", async () => {
    const t = await connect();
    await tokenRequest({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: CLIENT });
    const rows = await auditRows();
    expect(rows.map((r) => [r.event, r.outcome])).toEqual([
      ["authorize", "granted"],
      ["token", "granted"],
      ["refresh", "granted"],
    ]);
    const text = JSON.stringify(rows);
    for (const secret of [t.access_token, t.refresh_token, t.code, t.verifier, "synthetic-state"]) expect(text).not.toContain(secret);
  });
});

describe("dynamic client registration (deprecated, for older clients)", () => {
  it("registers a public loopback client that can complete the flow", async () => {
    const reg = await request("/api/oauth/register", json("POST", { client_name: "Older client", redirect_uris: ["http://localhost:5555/callback"] }));
    expect(reg.status).toBe(201);
    const client = (await reg.json()) as { client_id: string; token_endpoint_auth_method: string };
    expect(client.token_endpoint_auth_method).toBe("none");
    const { verifier, challenge } = await pkce();
    const query = authorizeQuery(challenge, { client_id: client.client_id, redirect_uri: "http://localhost:5555/callback" });
    const res = await consent(user, query, { decision: "allow" });
    const code = new URL(res.headers.get("Location")!).searchParams.get("code")!;
    const tok = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: "http://localhost:5555/callback", client_id: client.client_id, code_verifier: verifier, resource: RESOURCE });
    expect(tok.status).toBe(200);
  });

  it("refuses non-loopback http redirects and confidential clients", async () => {
    const http = await request("/api/oauth/register", json("POST", { redirect_uris: ["http://client.example.test/cb"] }));
    expect(await http.json()).toMatchObject({ error: "invalid_redirect_uri" });
    const secret = await request("/api/oauth/register", json("POST", { redirect_uris: ["https://client.example.test/cb"], token_endpoint_auth_method: "client_secret_basic" }));
    expect(await secret.json()).toMatchObject({ error: "invalid_client_metadata" });
  });
});

it("uses PUBLIC_ORIGIN as issuer and resource when it is an https origin", async () => {
  const res = await app.fetch(
    new Request("https://internal.example.test/.well-known/oauth-protected-resource", { headers: { "cf-connecting-ip": "198.51.100.9" } }),
    { ...env, PUBLIC_ORIGIN: "https://studio.example.test" } as typeof env,
  );
  expect(await res.json()).toMatchObject({ resource: "https://studio.example.test/api/mcp", authorization_servers: ["https://studio.example.test"] });
});

describe("permissions beyond scenes (#1287)", () => {
  const all = "scenes:read scenes:write projects:write export";
  const names = async (tok: string) =>
    ((await (await rpc(tok, "tools/list")).json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);

  it("the consent page shows each one that was asked for, and no other", async () => {
    const { challenge } = await pkce();
    const page = async (scope: string) =>
      (await requestAs(user, `/api/oauth/authorize?${authorizeQuery(challenge, { scope })}`)).text();
    const full = await page(all);
    expect(full).toContain('name="allow_projects:write"');
    expect(full).toContain("Start new projects and scenes");
    expect(full).toContain('name="allow_export"');
    expect(full).toContain("Make export packages and download them");
    expect(await page("scenes:read scenes:write")).not.toContain("allow_");
    expect(await page("scenes:read export")).not.toContain("allow_projects:write");
  });

  it("grants only what was left ticked", async () => {
    const some = await connect({ scope: all, access: "write", allow: ["export"] });
    expect(some.scope).toBe("scenes:read scenes:write export");
    expect(await names(some.access_token)).toContain("create_export");
    expect(await names(some.access_token)).not.toContain("create_project");
    // A box the page never offered is ignored.
    const extra = await connect({ scope: "scenes:read scenes:write", access: "write", allow: ["export", "projects:write"] });
    expect(extra.scope).toBe("scenes:read scenes:write");
  });

  it("read-only drops the permission to start work", async () => {
    const t = await connect({ scope: all, access: "read", allow: ["projects:write", "export"] });
    expect(t.scope).toBe("scenes:read export");
  });

  it("a missing permission is a challenge that names it with what the grant already has", async () => {
    const t = await connect({ scope: "scenes:read export", allow: ["export"] });
    const refused = await rpc(t.access_token, "tools/call", { name: "create_project", arguments: { title: "x", category: "stage-design" } });
    expect(refused.status).toBe(403);
    expect(refused.headers.get("WWW-Authenticate")).toContain('scope="scenes:read scenes:write projects:write export"');
  });

  it("a refresh keeps or narrows the permissions, never widens them", async () => {
    const t = await connect({ scope: all, access: "write", allow: ["export"] });
    const refresh = (token: string, scope?: string) =>
      tokenRequest({ grant_type: "refresh_token", refresh_token: token, client_id: CLIENT, resource: RESOURCE, ...(scope ? { scope } : {}) });
    const kept = (await (await refresh(t.refresh_token)).json()) as { scope: string; refresh_token: string };
    expect(kept.scope).toBe("scenes:read scenes:write export");
    expect((await refresh(kept.refresh_token, all)).status).toBe(400);
    const narrowed = (await (await refresh(kept.refresh_token, "scenes:read")).json()) as { scope: string; access_token: string };
    expect(narrowed.scope).toBe("scenes:read");
    expect(await names(narrowed.access_token)).not.toContain("create_export");
  });
});

describe("a sign-in in the scene's link rows (#1283)", () => {
  const rows = async (sceneId: string) =>
    ((await (await requestAs(user, `/api/live-links?sceneId=${sceneId}`)).json()) as { clients: any[] }).clients;

  it("appears while its sign-in can be renewed, in the project it was given, and goes when revoked", async () => {
    const t = await connect({ project: projectA });
    expect(await rows(sceneA)).toMatchObject([{ kind: "other", label: "Synthetic MCP client", signIn: true, state: "waiting" }]);
    expect(await rows(sceneB)).toEqual([]);
    await rpc(t.access_token, "tools/call", { name: "get_scene", arguments: { sceneId: sceneA } });
    const [row] = await rows(sceneA);
    expect(row).toMatchObject({ state: "connected", sceneTitle: "Scene A" });
    // The hour-long access token has ended; the sign-in has not.
    await env.DB.prepare("UPDATE api_tokens SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").bind(row.id).run();
    expect(await rows(sceneA)).toHaveLength(1);
    expect((await requestAs(user, `/api/tokens/${row.id}`, { method: "DELETE" })).status).toBe(204);
    expect(await rows(sceneA)).toEqual([]);
  });

  it("is named Claude when its code goes to claude.ai, whatever it calls itself", async () => {
    const redirect = "https://claude.ai/api/mcp/auth_callback";
    doc = clientDoc({ client_name: "Something else", redirect_uris: [redirect] });
    const { verifier, challenge } = await pkce();
    const res = await consent(user, authorizeQuery(challenge, { redirect_uri: redirect }), { decision: "allow", project_id: "" });
    const code = new URL(res.headers.get("Location")!).searchParams.get("code")!;
    expect((await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirect, client_id: CLIENT, code_verifier: verifier, resource: RESOURCE })).status).toBe(200);
    expect(await rows(sceneA)).toMatchObject([{ kind: "claude", label: "Something else", signIn: true }]);
  });
});
