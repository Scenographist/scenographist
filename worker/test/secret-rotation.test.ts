/**
 * Rotating SESSION_SECRET (docs/deployment.md, "Rotating SESSION_SECRET"):
 * new tokens are signed with the current secret; tokens signed with the
 * previous secret are still accepted while SESSION_SECRET_PREVIOUS is set.
 */
import { env } from "cloudflare:test";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import type { AppEnv } from "../env";
import { onError } from "../lib/errors";
import { HOST_URL_TTL_MS, hostAccess, signHostGrant, verifyHostGrant, type HostGrant } from "../lib/hostUrls";
import { verifySecrets } from "../lib/signingSecrets";
import { signGrant, verifyGrant } from "../review/grant";
import hostFiles from "../routes/hostFiles";

const CURRENT = "current-secret-for-tests";
const PREVIOUS = "previous-secret-for-tests";
const UNKNOWN = "some-other-secret";
const rotating = verifySecrets({ SESSION_SECRET: CURRENT, SESSION_SECRET_PREVIOUS: PREVIOUS });
const settled = verifySecrets({ SESSION_SECRET: CURRENT });

describe("accepted secrets", () => {
  it("is the current secret alone when no previous one is set", () => {
    expect(settled).toEqual([CURRENT]);
    expect(verifySecrets({ SESSION_SECRET: CURRENT, SESSION_SECRET_PREVIOUS: "" })).toEqual([CURRENT]);
    expect(verifySecrets({ SESSION_SECRET: CURRENT, SESSION_SECRET_PREVIOUS: CURRENT })).toEqual([CURRENT]);
  });
  it("adds the previous secret after the current one", () => {
    expect(rotating).toEqual([CURRENT, PREVIOUS]);
  });
  it("does not fall back to the previous secret when the current one is missing", () => {
    expect(verifySecrets({ SESSION_SECRET: "", SESSION_SECRET_PREVIOUS: PREVIOUS })).toEqual([""]);
  });
});

describe("review grants across a rotation", () => {
  const link = "link-1";
  it("accepts a grant signed with the previous secret during the window", async () => {
    const old = await signGrant(PREVIOUS, link);
    expect(await verifyGrant(rotating, link, old.grant)).toBe(true);
  });
  it("refuses that grant once the previous secret is removed", async () => {
    const old = await signGrant(PREVIOUS, link);
    expect(await verifyGrant(settled, link, old.grant)).toBe(false);
    expect(await verifyGrant(CURRENT, link, old.grant)).toBe(false);
  });
  it("refuses a grant signed with an unknown secret", async () => {
    const forged = await signGrant(UNKNOWN, link);
    expect(await verifyGrant(rotating, link, forged.grant)).toBe(false);
    expect(await verifyGrant(settled, link, forged.grant)).toBe(false);
  });
  it("signs new grants with the current secret only", async () => {
    const fresh = await signGrant(rotating[0], link);
    expect(await verifyGrant(CURRENT, link, fresh.grant)).toBe(true);
    expect(await verifyGrant(PREVIOUS, link, fresh.grant)).toBe(false);
    expect(await verifyGrant(rotating, link, fresh.grant)).toBe(true);
  });
  it("still checks the link, the expiry and the signature length during the window", async () => {
    const old = await signGrant(PREVIOUS, link);
    expect(await verifyGrant(rotating, "link-2", old.grant)).toBe(false);
    const expired = await signGrant(PREVIOUS, link, Date.now() - 13 * 3600_000);
    expect(await verifyGrant(rotating, link, expired.grant)).toBe(false);
    expect(await verifyGrant(rotating, link, old.grant.slice(0, -1))).toBe(false);
    expect(await verifyGrant(rotating, link, `${old.grant}A`)).toBe(false);
    expect(await verifyGrant(rotating, link, `${link}.${old.grant.split(".")[1]}.`)).toBe(false);
    expect(await verifyGrant([], link, old.grant)).toBe(false);
  });
});

describe("GPU host file tokens across a rotation", () => {
  const grant = (): HostGrant => ({ m: "GET", k: "users/u1/in.png", u: "u1", j: "j1", e: Date.now() + 60_000 });
  it("accepts a token signed with the previous secret during the window", async () => {
    const g = grant();
    expect(await verifyHostGrant(rotating, await signHostGrant(PREVIOUS, g))).toEqual(g);
  });
  it("refuses that token once the previous secret is removed", async () => {
    const token = await signHostGrant(PREVIOUS, grant());
    expect(await verifyHostGrant(settled, token)).toBeNull();
    expect(await verifyHostGrant(CURRENT, token)).toBeNull();
  });
  it("refuses a token signed with an unknown secret", async () => {
    const token = await signHostGrant(UNKNOWN, grant());
    expect(await verifyHostGrant(rotating, token)).toBeNull();
    expect(await verifyHostGrant(settled, token)).toBeNull();
  });
  it("signs new addresses with the current secret only", async () => {
    const access = await hostAccess(rotating[0], "https://studio.example.test", {
      imageKey: "users/u1/in.png",
      uploadPrefix: "users/u1/layouts/j1/",
    });
    const token = access.imageUrl.split("/").pop()!;
    expect(await verifyHostGrant(CURRENT, token)).not.toBeNull();
    expect(await verifyHostGrant(PREVIOUS, token)).toBeNull();
    expect(await verifyHostGrant(rotating, token)).not.toBeNull();
  });
  it("still refuses an expired token and accepts nothing without a current secret", async () => {
    const g = grant();
    const old = await signHostGrant(PREVIOUS, g);
    expect(await verifyHostGrant(rotating, old, g.e + HOST_URL_TTL_MS)).toBeNull();
    expect(await verifyHostGrant(verifySecrets({ SESSION_SECRET: "", SESSION_SECRET_PREVIOUS: PREVIOUS }), old)).toBeNull();
    expect(await verifyHostGrant([], old)).toBeNull();
  });
});

describe("the host file route reads both secrets from the environment", () => {
  const app = new Hono<AppEnv>().route("/", hostFiles).onError(onError);
  const mutable = env as unknown as { SESSION_SECRET_PREVIOUS?: string };
  afterEach(() => {
    delete mutable.SESSION_SECRET_PREVIOUS;
  });
  // A token with a good signature passes the signature check and is then
  // refused for naming no live job; a bad signature is refused before that.
  const messageFor = async (secret: string) => {
    const token = await signHostGrant(secret, { m: "GET", k: "users/nobody/in.png", u: "nobody", j: "no-job", e: Date.now() + 60_000 });
    const res = await app.request(`/api/host-files/${token}`, {}, env);
    expect(res.status).toBe(403);
    return ((await res.json()) as { error?: string; message?: string });
  };
  const text = (body: { error?: string; message?: string }) => JSON.stringify(body);

  it("refuses a previous-secret token when no previous secret is set", async () => {
    expect(text(await messageFor(PREVIOUS))).toContain("Invalid or expired file link");
    expect(text(await messageFor(env.SESSION_SECRET))).toContain("no longer active");
  });
  it("accepts the signature of a previous-secret token during the window, and no other", async () => {
    mutable.SESSION_SECRET_PREVIOUS = PREVIOUS;
    expect(text(await messageFor(PREVIOUS))).toContain("no longer active");
    expect(text(await messageFor(env.SESSION_SECRET))).toContain("no longer active");
    expect(text(await messageFor(UNKNOWN))).toContain("Invalid or expired file link");
  });
});
