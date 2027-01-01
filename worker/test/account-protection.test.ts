/** Waits after wrong passwords (#1265) and rules for review links (#1267), with synthetic accounts. */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { linkHours, reviewPolicy } from "../../shared/review-policy";
import { beginSignIn, LONGEST_WAIT, pruneSignInFailures } from "../services/sign-in-guard";
import { json, registerUser, request, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, primitive } from "./scene-fixtures";

const PASSWORD = "correct-horse-battery";
/** These check twenty or more passwords, which takes long on a busy machine. */
const SLOW = 20_000;
let user: TestUser;
// Each request comes from another address (helpers.ts), as in a spread-out attack.
const signIn = (email: string, password: string) => request("/api/auth/login", json("POST", { email, password }));
const wrong = async (email: string, times: number) => (await Promise.all(Array.from({ length: times }, () => signIn(email, "wrong-password-1")))).map((r) => r.status);
const later = (seconds: number) => env.DB.prepare("UPDATE sign_in_failures SET wait_until = wait_until - ?1, last_at = last_at - ?1").bind(seconds).run();

beforeEach(async () => {
  await resetDatabase();
  await env.DB.prepare("DELETE FROM sign_in_failures").run();
  user = await registerUser("guard@example.test", PASSWORD);
});

describe("wrong passwords", () => {
  it("checks ten and then waits, however many addresses they come from", async () => {
    const statuses = await wrong(user.email, 25);
    expect(statuses.filter((s) => s === 401)).toHaveLength(10);
    expect(statuses.filter((s) => s === 429)).toHaveLength(15);
    const res = await signIn(user.email.toUpperCase(), PASSWORD);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(20);
    expect(await res.json()).toMatchObject({ details: { reason: "sign_in_wait", retryAfter: expect.any(Number) } });
    // Sessions that are open, and other accounts, are not affected.
    expect((await requestAs(user, "/api/projects")).status).toBe(200);
    const other = await registerUser("guard-other@example.test", PASSWORD);
    expect((await signIn(other.email, PASSWORD)).status).toBe(200);
    // After the wait the right password works, and clears the count.
    await later(31);
    expect((await signIn(user.email, PASSWORD)).status).toBe(200);
    expect(await wrong(user.email, 9)).toEqual(Array(9).fill(401));
  }, SLOW);

  it("doubles the wait up to the longest, and forgets after a day", async () => {
    const waits: number[] = [], start = Date.now();
    let at = start;
    for (let i = 0; i < 9; i++) expect(await beginSignIn(env.DB, "a@example.test", at)).toBe(0);
    for (let i = 0; i < 8; i++) {
      expect(await beginSignIn(env.DB, "a@example.test", at)).toBe(0);
      waits.push(await beginSignIn(env.DB, "a@example.test", at));
      at += waits[i] * 1000;
    }
    expect(waits).toEqual([30, 60, 120, 240, 480, LONGEST_WAIT, LONGEST_WAIT, LONGEST_WAIT]);
    at += 86_400_000;
    expect([await beginSignIn(env.DB, "a@example.test", at), await beginSignIn(env.DB, "a@example.test", at)]).toEqual([0, 0]);
    await pruneSignInFailures(env, at + 86_400_000);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM sign_in_failures").first("n")).toBe(0);
  });

  it("answers an address without an account in the same way, and stores no address", async () => {
    const ask = async (email: string) => { await wrong(email, 10); const res = await signIn(email, PASSWORD); const { error, details } = await res.json() as { error: string; details: { reason: string } }; return [res.status, error, details.reason]; };
    expect(await ask("nobody@example.test")).toEqual(await ask(user.email));
    const { results } = await env.DB.prepare("SELECT * FROM sign_in_failures").all();
    expect(JSON.stringify(results)).not.toContain("example.test");
  }, SLOW);
});

describe("review links", () => {
  let sceneId: string;
  const saved = { ...reviewPolicy };
  afterEach(() => { Object.assign(reviewPolicy, saved); });
  const pin = { objectId: "deck", anchor: { x: 0, y: 0, z: 0 } };
  beforeEach(async () => {
    sceneId = (await createScene(user)).id;
    await edit(user, sceneId, [{ type: "add", object: primitive("platform", "deck") }]);
    expect((await requestAs(user, `/api/scenes/${sceneId}/takes`, json("POST", {}))).status).toBe(201);
  });
  const create = (body: object = {}) => requestAs(user, `/api/scenes/${sceneId}/review-links`, json("POST", { access: "comment", ...body }));
  const hoursLeft = async (res: Response) => { const { link } = await res.json() as { link: { expiresAt: string | null } }; return link.expiresAt && Math.round((Date.parse(link.expiresAt) - Date.now()) / 3_600_000); };

  it("works as before while nothing is decided", async () => {
    expect(await hoursLeft(await create())).toBeNull();
    expect(await hoursLeft(await create({ expiresInHours: null }))).toBeNull();
    expect(await hoursLeft(await create({ expiresInHours: 5 }))).toBe(5);
  });

  it("uses the default when nothing is chosen, and refuses more than the longest", async () => {
    reviewPolicy.defaultHours = 48;
    expect(await hoursLeft(await create())).toBe(48);
    expect(await hoursLeft(await create({ expiresInHours: null }))).toBeNull();
    reviewPolicy.longestHours = 100;
    expect(await hoursLeft(await create({ expiresInHours: 100 }))).toBe(100);
    for (const expiresInHours of [null, 101]) {
      const res = await create({ expiresInHours });
      expect([res.status, await res.json()]).toMatchObject([400, { details: { reason: "link_too_long", longestHours: 100 } }]);
    }
    const base = { commentsPerLink: null, commentsPerLinkPerDay: null };
    expect(linkHours(undefined, { ...base, defaultHours: null, longestHours: 7 })).toBe(7);
    expect(linkHours(undefined, { ...base, defaultHours: 9, longestHours: 7 })).toBe(7);
  });

  it("stops at the comment limits, also for comments sent at once", async () => {
    const { token } = await (await create()).json() as { token: string };
    const comment = async () => (await request(`/api/review/${token}/comments`, json("POST", { authorName: "Client", body: "Synthetic", ...pin }))).status;
    const at = (times: number) => Promise.all(Array.from({ length: times }, comment));
    expect(await comment()).toBe(201);
    reviewPolicy.commentsPerLinkPerDay = 3;
    expect((await at(5)).sort()).toEqual([201, 201, 429, 429, 429]);
    await env.DB.prepare("UPDATE review_comments SET created_at = '2026-01-01T00:00:00.000Z'").run();
    expect(await comment()).toBe(201);
    reviewPolicy.commentsPerLink = 5;
    expect((await at(3)).sort()).toEqual([201, 429, 429]);
    const { token: next } = await (await create()).json() as { token: string };
    expect((await request(`/api/review/${next}/comments`, json("POST", { authorName: "Client", body: "Synthetic", ...pin }))).status).toBe(201);
  });
});
