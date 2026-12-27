/**
 * Failures nobody handled must be findable from the log (class, message, top
 * of the stack, correlation id, route group) without the log ever holding an
 * email address, a credential or a signed address.
 */
import { env } from "cloudflare:test";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../index";
import type { AppEnv, Env } from "../env";
import { onError } from "../lib/errors";
import { CRON_ROUTE_GROUP, ERROR_LOG_LIMITS, LONG_RUN_REMOVED, describeError, logError, safeText } from "../lib/error-log";
import { CLIENT_ERROR_BODY_BYTES, CLIENT_ERROR_LIMITS, CLIENT_ERROR_PATH, routeShape } from "../../shared/client-error";
import { json, registerUser, request, requestAs, resetDatabase, TEST_ORIGIN } from "./helpers";

/** Values that must never reach the log, each inside ordinary error text. */
const PRIVATE = {
  email: "maria.keller@studio-mail.test",
  bearer: "Bearer eyJhbGciOiJIUzI1NiJ9.abc123def456ghi789",
  appToken: "sgt_4f9aK2mPq8Zx71LbT0cW",
  stripeKey: "sk_live_9aB8cD7eF6gH5iJ4kL3m",
  password: "password=hunter2-Tr0ub4dor",
  session: "scenographist_session=5f2a9c1e7b3d4f6a8c0e2b4d6f8a1c3e",
  signedUrl: "https://bucket.r2.cloudflarestorage.com/users/u_91/exports/p_7/set.zip?X-Amz-Signature=3c1f9e&X-Amz-Expires=900",
  objectKey: "users/3f1c2d4e/models/job_8841.glb",
};
const SECRET_PIECES = [
  "maria.keller", "studio-mail", "eyJhbGciOiJIUzI1NiJ9", "abc123def456ghi789", "sgt_4f9aK2mPq8Zx71LbT0cW",
  "9aB8cD7eF6gH5iJ4kL3m", "hunter2", "Tr0ub4dor", "5f2a9c1e7b3d4f6a8c0e2b4d6f8a1c3e", "X-Amz-Signature", "3c1f9e",
  "r2.cloudflarestorage.com", "job_8841",
];
const allPrivate = Object.values(PRIVATE).join(" then ");
const expectClean = (logged: unknown) => {
  const text = JSON.stringify(logged);
  for (const piece of SECRET_PIECES) expect(text).not.toContain(piece);
};

let errors: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  await resetDatabase();
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const logged = (event: string) =>
  errors.mock.calls.filter((call: unknown[]) => call[0] === event).map((call: unknown[]) => call[1] as Record<string, any>);

describe("describeError", () => {
  it("keeps the class and a redacted message and stack", () => {
    class UpstreamTimeout extends Error {
      name = "UpstreamTimeout";
    }
    const detail = describeError(new UpstreamTimeout(`fetch failed for ${allPrivate}`, { cause: new TypeError(`refused ${PRIVATE.email}`) }));
    expect(detail.name).toBe("UpstreamTimeout");
    expect(detail.message).toContain("fetch failed for");
    expect(detail.message).toContain("[redacted]");
    expect(detail.stack).toContain("UpstreamTimeout");
    expect(detail.cause).toEqual({ name: "TypeError", message: "refused [redacted]" });
    expectClean(detail);
  });

  it("bounds the message, the stack and its line count", () => {
    const err = new Error("word ".repeat(5_000));
    err.stack = Array.from({ length: 200 }, (_, i) => `    at frame${i} (worker/lib/thing.ts:${i}:1)`).join("\n");
    const detail = describeError(err);
    expect(detail.message.length).toBe(ERROR_LOG_LIMITS.message);
    expect(detail.stack!.length).toBeLessThanOrEqual(ERROR_LOG_LIMITS.stack);
    expect(detail.stack!.split("\n").length).toBeLessThanOrEqual(ERROR_LOG_LIMITS.stackLines);
    expect(detail.stack).toContain("at frame0 (worker/lib/thing.ts:0:1)");
  });

  it("does not leave half a credential where the text is cut", () => {
    // The cut lands inside the token, where what is left no longer looks like one.
    const padded = `${"a ".repeat(95)}token: ${"Zx9".repeat(40)}`;
    expect(safeText(padded, 50)).not.toContain("Zx9");
    expect(safeText(`${"https://files.example/a?sig=".padEnd(390, "k")} Bearer abc1234 rest`, 100)).not.toContain("abc123");
  });

  it("does not leave half a value when the text has no spaces to cut at", () => {
    const email = safeText(`${"A1b2".repeat(497)},${PRIVATE.email} and more`, 500);
    expect(email).not.toContain("maria");
    expect(email).not.toContain("kelle");
    const secret = safeText(`${"A1b2".repeat(494)},password=correcthorsebattery9staple and more`, 500);
    expect(secret).not.toContain("correcthorse");
    expect(secret).not.toContain("password=");
    // Uncut text with one very long unbroken run: the run goes, the words around it stay.
    const run = safeText(`upload failed ${"k".repeat(300)},${PRIVATE.email} for scene`, 500);
    expect(run).toBe(`upload failed ${LONG_RUN_REMOVED} for scene`);
    // Spellings the redaction would join into one long run are treated the same way.
    const joined = safeText(`${"ab / ".repeat(120)}${PRIVATE.email}`, 2_000);
    expect(joined).not.toContain("maria");
    expect(joined.length).toBeLessThan(200);
  });

  // How long the largest report takes is timed in
  // client/src/lib/error-log-speed.test.ts: the clock here stands still
  // while code runs, so a time bound in this file would always pass.

  // Each was logged in clear before the second redactor. All values are made up.
  it.each([
    ['{"password":"hunter2-Tr0ub4"}', "hunter2"],
    ['{"token":"abc123def456"}', "abc123"],
    ['{\\"password\\":\\"hunter2-Tr0ub4\\"}', "hunter2"],
    ["line\\nsk_live_AbCdEfGhIjKlMnOpQr", "sk_live_"],
    ["password=correcthorsebattery", "correcthorse"],
    ["sent Bearer abcdefghijklmnop to it", "abcdefgh"],
    ["Authorization: Basic dXNlcjpwYXNz", "dXNlcjpw"],
    ["client_secret=ab12cd34ef", "ab12cd34"],
    [`Unexpected token 'h', "hunter2-pw" is not valid JSON`, "hunter2"],
    ["connect to 203.0.113.77 failed", "203.0.113"],
    ["connect to 203.0.113.77.", "203.0.113"],
    [`Unexpected token 'h', "hunter2 pw and mo`, "hunter2"],
    [`Unexpected token 'h', "{"a": "hunter2"}" is not valid JSON`, "hunter2"],
    ['Unexpected identifier "hunter2x"', "hunter2"],
    ['sent Bearer "abcdefghijklmnop"', "abcdefgh"],
    ["sent Bearer <abcdefghijklmnop>", "abcdefgh"],
    ["sent Bearer+abcdefghijklmnop", "abcdefgh"],
    ["user_session=abc123def", "abc123"],
    ['{"session-id":"abc123def"}', "abc123"],
    ['Unterminated string "hunter2x', "hunter2"],
    ["sent Bearer%20abcdefghijklmnop", "abcdefgh"],
    ['{"session":"abc123def"}', "abc123"],
    ['{"sessionId":"abc123def"}', "abc123"],
    ['{"pass":"hunter2x"}', "hunter2"],
    ["key 5lJ0a/Zk+Qm7Vt2Xh9sWc4Rb8Np1Ky3Ue6Gi0Tf5Dx=", "5lJ0a"],
    ["id 3xQm7Vt2Xh9sWc4Rb8Np1Ky3Ue6Gi0Tf", "3xQm7"],
  ])("removes the secret from %s", (text, secret) => {
    expect(safeText(text, 500)).not.toContain(secret);
  });

  // Email addresses in any alphabet: nothing of the name or the domain stays.
  it.each([
    ["maria@müller.test failed", "[redacted] failed"],
    ["josé.garcía@example.test failed", "[redacted] failed"],
    ["jose\u0301.garci\u0301a@example.test failed", "[redacted] failed"],
    ["maria@mu\u0308ller.test failed", "[redacted] failed"],
    ["мария@пример.испытание failed", "[redacted] failed"],
    ["denied (josé@example.test), retry", "denied ([redacted]), retry"],
    ['to "Garcia" <josé.garcía@mail.example.test>.', 'to "Garcia" <[redacted]>.'],
    ["mailto:josé+news@example.test?", "mailto:[redacted]?"],
    ["GET /people?email=jos%C3%A9.garc%C3%ADa%40example.test failed", "GET /people?email=[redacted] failed"],
    ["josé@example.test,maria@müller.test", "[redacted],[redacted]"],
    ["seán.o'brien@example.test failed", "[redacted] failed"],
    ["seán.o’brien@example.test failed", "[redacted] failed"],
    ["se%C3%A1n.o'brien%40example.test failed", "[redacted] failed"],
    ["no user 'josé@example.test'", "no user '[redacted]'"],
  ])("removes the whole email address from %s", (text, expected) => {
    expect(safeText(text, 500)).toBe(expected);
  });

  it("still finds a password in an address when it has an accented letter", () => {
    const logged = safeText("fetch https://admin:hunter2/pässword@files.example.test/a failed", 500);
    expect(logged).not.toMatch(/hunter2|ssword/);
    expect(safeText("run --password hunter2é@example.test/Tr0ub4", 500)).not.toMatch(/hunter2|Tr0ub4/);
  });

  // The name of the credential must survive the email step, or its value is not recognised.
  it.each([
    ["body email%3Djos%C3%A9%40example.test%26password%3DTr0ub4!dour99 failed", "body [redacted]%26password%3D[redacted] failed"],
    ["password%3Dhunter2é@example.test/Tr0ub4dour", "password%3D[redacted]"],
    ["josé@example.test_password=hunter22 x", "[redacted]_password=[redacted] x"],
    ["https://jos%C3%A9%40example.test:Tr0ub4!dour99@host.test/a failed", "https://[redacted][redacted]/a failed"],
    ["josé@example.test.password=hunter22 x", "[redacted]=[redacted] x"],
    ["josé@example.test.session=hunter22 x", "[redacted]=[redacted] x"],
    ["password='abc def'é@example.test x", "password='[redacted]'[redacted] x"],
  ])("hides the credential next to an accented address in %s", (text, expected) => {
    expect(safeText(text, 500)).toBe(expected);
  });

  it.each([
    ["connect to 2001:db8:85a3::8a2e:370:7334 failed", "connect to [redacted] failed"],
    ["connect to 2001:0DB8:85A3:0000:0000:8A2E:0370:7334 failed", "connect to [redacted] failed"],
    ["connect ECONNREFUSED 2001:db8:0:0:0:0:0:1:5432", "connect ECONNREFUSED [redacted]:5432"],
    ["connect ECONNREFUSED ::1", "connect ECONNREFUSED [redacted]"],
    ["connect ECONNREFUSED ::1:54321", "connect ECONNREFUSED [redacted]:54321"],
    ["connect to fe80::1%eth0 failed", "connect to [redacted] failed"],
    ["connect to ::ffff:203.0.113.77 failed", "connect to [redacted] failed"],
    ["connect to 0:0:0:0:0:ffff:203.0.113.77 failed", "connect to [redacted] failed"],
    ["GET http://[2001:db8::1]:8080/x failed", "GET http://[[redacted]]:8080/x failed"],
    ["bad peer (2001:db8::1), 2001:db8::2; 2001:db8::3.", "bad peer ([redacted]), [redacted]; [redacted]."],
    ["2001:db8::1: timed out", "[redacted]: timed out"],
    ["address:2001:db8::1", "address:[redacted]"],
    ["range 2001:db8::/32", "range [redacted]/32"],
    ["line\\n2001:db8::1 failed", "line\\n[redacted] failed"],
    ["fdab:cdef::abc failed", "[redacted] failed"],
    ["%5B2001:db8:85a3:0:0:8a2e:370:7334%5D x", "%5B[redacted] x"],
    ["x%202001:db8:85a3:0:0:8a2e:370:7334 x", "x%20[redacted] x"],
    ["\x1b[31m2001:db8:85a3:0:0:8a2e:370:7334\x1b[0m x", "\x1b[31m[redacted]\x1b[0m x"],
    ["\\u001b[31m2001:db8::1\\u001b[0m x", "\\u001b[31m[redacted]\\u001b[0m x"],
    ["peer_2001:db8:85a3:0:0:8a2e:370:7334", "peer_[redacted]"],
    ["peer_2001:db8::1_port", "peer_[redacted]_port"],
    ["ip=2001%3Adb8%3A85a3%3A0%3A0%3A8a2e%3A370%3A7334", "ip=[redacted]"],
    ["ip=2001%3Adb8%3A%3A1&page=2", "ip=[redacted]&page=2"],
    ["peer::fe80::1", "peer::[redacted]"],
    // Cannot be told from an address, so it goes too.
    ["c3::d3 and vec[1::2]", "[redacted] and vec[[redacted]]"],
  ])("removes the IPv6 address from %s", (text, expected) => {
    expect(safeText(text, 500)).toBe(expected);
  });

  it.each([
    "failed at 12:34:56, again at 2026-12-27T12:34:56.789Z",
    "at a (index.js:12:34)",
    "at index.js:12:34: unexpected end",
    "Foo::bar and std::dec::add in ::before, a::after, ::add and a::b",
    "at std::a1::b, f32::a1::go, e2::add_one and vec_2::push",
    "at 12%3A34%3A56",
    "commit 412d861b, colour ::, ratio 16:9 or 4:3:2",
    "from 00:1a:2b:3c:4d:5e",
    "ask @oncall about @scope/name and naïve@oncall",
    "café: déjà vu à 50%, größe@2",
    "función@https://app.example/x",
  ])("keeps what only resembles an address: %s", (text) => {
    expect(safeText(text, 500)).toBe(text);
  });

  it("reads a package name with a version as before: the shared redactor takes it for an address", () => {
    expect(safeText("cannot load @scope/name@1.2.3 now", 500)).toBe("cannot load @scope/[redacted] now");
  });

  it("removes every one of the app's own tokens, whatever separators they happen to hold", () => {
    const token = () => {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    };
    for (let i = 0; i < 2_000; i++) {
      const secret = token();
      for (const text of [secret, `sgo_${secret}`, `at /review/${secret} now`, `x\\nsgt_${secret}`])
        expect(safeText(text, 500), text).not.toContain(secret.slice(4, 24));
    }
  });

  it("keeps what tells one failure from another", () => {
    for (const text of [
      "TypeError: Cannot read properties of undefined (reading 'revision') at SceneGraph.commit (worker.js:120:14)",
      "D1_ERROR: UNIQUE constraint failed: export_packages.request_id at recoverPendingExportDispatches",
      "job 7f9c2ba4-e88f-4277-8c1b-3f2a7d5e9b10 timed out after 30000 ms",
    ]) expect(safeText(text, 500)).toBe(text);
    expect(safeText('Unexpected number of rows for "scenes": expected 1, got 0', 500)).toBe('Unexpected number of rows for "scenes": expected 1, got 0');
    // V8 shortens a long excerpt; the stack below it must stay.
    for (const text of ["<!DOCTYPE html><html><body>hunter2 hunter2 hunter2</body></html>", '{"a":hunter2 and much more text than V8 repeats}', "hunter2"]) {
      let error: unknown;
      try { JSON.parse(text); } catch (e) { error = e; }
      const logged = describeError(error);
      expect(JSON.stringify(logged)).not.toContain("hunter2");
      expect(logged.stack).toMatch(/ is not valid JSON\n\s+at /);
    }
    expect(safeText(`Provider "meshy" returned 502 for job 12: Unexpected token '<', "<html>" is not valid JSON`, 500))
      .toMatch(/^Provider "meshy" returned 502 for job 12: Unexpected token '<', /);
  });

  it("logs an error whose own fields throw, instead of throwing", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const bad = new Error("x");
    Object.defineProperty(bad, "message", { get() { throw new Error("PRIVATE"); } });
    logError("Unhandled API error", bad, { correlationId: "c1", routeGroup: "scenes" });
    logError("Unhandled API error", Object.assign(new Error(), { message: Object.create(null) }), { correlationId: "c2", routeGroup: "scenes" });
    expect(log.mock.calls.map(([, entry]) => (entry as { error: { name: string } }).error.name)).toEqual(["UnreadableError", "UnreadableError"]);
    expect(JSON.stringify(log.mock.calls)).not.toContain("PRIVATE");
  });

  it("reads a thrown non-error and an odd class name safely", () => {
    expect(describeError(`denied for ${PRIVATE.email}`)).toEqual({ name: "NonError", message: "denied for [redacted]", stack: null });
    expect(describeError({ secret: PRIVATE.appToken })).toEqual({ name: "NonError", message: "object", stack: null });
    const odd = new Error("x");
    odd.name = `Oops ${PRIVATE.email}`;
    expect(describeError(odd).name).toBe("Error");
  });
});

describe("the terminal API error handler", () => {
  it("logs class, redacted message, stack, correlation id and route group, and answers an opaque 500", async () => {
    const app = new Hono<AppEnv>();
    app.use("*", async (c, next) => {
      c.set("correlationId", "corr-123");
      await next();
    });
    app.get("/api/projects/boom", () => {
      throw new RangeError(`could not load ${allPrivate}`);
    });
    app.onError(onError);

    const res = await app.request("/api/projects/boom", {}, env);
    expect(res.status).toBe(500);
    const body = await res.text();
    expect(JSON.parse(body)).toEqual({ error: "Internal server error", correlationId: "corr-123" });

    const [record] = logged("Unhandled API error");
    expect(record.correlationId).toBe("corr-123");
    expect(record.routeGroup).toBe("/api/projects");
    expect(record.error.name).toBe("RangeError");
    expect(record.error.message).toContain("could not load");
    expect(record.error.stack).toContain("RangeError");
    expectClean(record);
    expectClean(body);
  });
});

describe("scheduled work", () => {
  it("logs why each failed job failed, under one id for the run", async () => {
    const waiting: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void waiting.push(p), passThroughOnException() {} } as unknown as ExecutionContext;
    const failing = (what: string) => () => {
      throw new Error(`${what} unavailable for ${PRIVATE.email} with ${PRIVATE.appToken}`);
    };
    const broken = {
      ...env,
      DB: { prepare: failing("database"), batch: failing("database") },
      EXPORTS: { list: failing("storage") },
    } as unknown as Env;

    worker.scheduled({ scheduledTime: Date.now(), cron: "* * * * *", noRetry() {} } as ScheduledController, broken, ctx);
    await Promise.all(waiting);

    const deletion = logged("Final deletion sweep failed");
    expect(deletion).toHaveLength(1);
    expect(deletion[0].routeGroup).toBe(CRON_ROUTE_GROUP);
    expect(deletion[0].job).toBe("sweepDeleted");
    expect(deletion[0].correlationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(deletion[0].error.name).toBe("Error");
    expect(deletion[0].error.message).toContain("database unavailable");
    expect(deletion[0].error.stack).toContain("Error");

    expect(logged("Job credit sweep failed")).toMatchObject([{ job: "sweepJobCredits", correlationId: deletion[0].correlationId }]);

    const all: Record<string, any>[] = errors.mock.calls.map((call: unknown[]) => call[1] as Record<string, any>);
    const records = all.filter((r) => r?.routeGroup === CRON_ROUTE_GROUP);
    expect(records.length).toBeGreaterThanOrEqual(2);
    expect(new Set(records.map((r) => r.correlationId)).size).toBe(1);
    expectClean(errors.mock.calls);
  });
});

describe("browser error reports", () => {
  const report = (over: Record<string, unknown> = {}) => ({
    name: "TypeError",
    message: `Cannot read properties of undefined for ${allPrivate}`,
    stack: `TypeError: Cannot read ${PRIVATE.email}\n    at SceneView (${TEST_ORIGIN}/assets/index-Dk3f9aB2.js:12:3456)\n    at fetch ${PRIVATE.signedUrl}`,
    route: "/review/9fK3mQ7xT2bL8cW0/scene?token=sgt_4f9aK2mPq8Zx71LbT0cW#frag",
    buildId: "index-Dk3f9aB2.js",
    ...over,
  });

  it("refuses a caller who is not signed in", async () => {
    const res = await request(CLIENT_ERROR_PATH, json("POST", report()));
    expect(res.status).toBe(401);
    expect(logged("Client error report")).toHaveLength(0);
  });

  it("logs a redacted, bounded report with the build id and stores nothing about the account", async () => {
    const user = await registerUser("crash-reporter@example.com");
    const res = await requestAs(user, CLIENT_ERROR_PATH, json("POST", report()));
    expect(res.status).toBe(204);

    const [record] = logged("Client error report");
    expect(record.buildId).toBe("index-Dk3f9aB2.js");
    expect(record.route).toBe("/review/:id/scene");
    expect(record.routeGroup).toBe("(client)");
    expect(record.correlationId).toBe(res.headers.get("x-correlation-id"));
    expect(record.error.name).toBe("TypeError");
    expect(record.error.message).toContain("Cannot read properties of undefined");
    expect(record.error.stack).toContain("at SceneView");
    expectClean(record);
    const text = JSON.stringify(record);
    expect(text).not.toContain(user.id);
    expect(text).not.toContain("crash-reporter");
    expect(text).not.toContain("9fK3mQ7xT2bL8cW0");
  });

  it("keeps the file name of the app's own scripts in a minified stack and message", async () => {
    const user = await registerUser("minified@example.com");
    const stack = [
      "TypeError: e is not a function",
      `    at a (${TEST_ORIGIN}/assets/scene-view-Dk3f9aB2.js:12:3456)`,
      `    at ${TEST_ORIGIN}/assets/vendor-B7xQ2m9L.js?v=4f9aK2mPq8Zx71LbT0cW:1:99`,
      `b@${TEST_ORIGIN}/assets/studio-Dk3f9aB2.js:3:77`,
      "    at c (https://cdn.elsewhere.test/lib/users/u_91/widget-9f3k.js:1:2)",
      `    at d (${TEST_ORIGIN}/users/u_91/exports/p_7/set.zip:1:1)`,
    ].join("\n");
    const res = await requestAs(
      user,
      CLIENT_ERROR_PATH,
      json("POST", report({ message: `Failed to fetch dynamically imported module: ${TEST_ORIGIN}/assets/studio-Dk3f9aB2.js`, stack })),
    );
    expect(res.status).toBe(204);
    const [record] = logged("Client error report");
    expect(record.error.message).toBe("Failed to fetch dynamically imported module: studio-Dk3f9aB2.js");
    expect(record.error.stack).toContain("at a (scene-view-Dk3f9aB2.js:12:3456)");
    expect(record.error.stack).toContain("at vendor-B7xQ2m9L.js:1:99");
    expect(record.error.stack).toContain("b studio-Dk3f9aB2.js:3:77");
    // Another site's script and a file that is not a script are still removed.
    expect(record.error.stack).not.toContain("widget-9f3k");
    expect(record.error.stack).not.toContain("u_91");
    expect(record.error.stack).not.toContain("set.zip");
    expect(record.error.stack).not.toContain("4f9aK2mPq8Zx71LbT0cW");
  });

  it("removes accented and IPv6 addresses, and keeps Firefox frames of accented functions", async () => {
    const user = await registerUser("accents@example.com");
    const stack = `función@${TEST_ORIGIN}/assets/studio-Dk3f9aB2.js:3:77\nb@${TEST_ORIGIN}/assets/studio-Dk3f9aB2.js:4:7`;
    const res = await requestAs(user, CLIENT_ERROR_PATH, json("POST", report({ message: "josé.garcía@example.test via 2001:db8::1 failed", stack })));
    expect(res.status).toBe(204);
    const [record] = logged("Client error report");
    expect(record.error.message).toBe("[redacted] via [redacted] failed");
    expect(record.error.stack).toBe("función studio-Dk3f9aB2.js:3:77\nb studio-Dk3f9aB2.js:4:7");
  });

  it("cuts long fields to their caps", async () => {
    const user = await registerUser("long-report@example.com");
    const res = await requestAs(
      user,
      CLIENT_ERROR_PATH,
      json("POST", report({ message: "m ".repeat(3_000), stack: "s\n".repeat(3_000), buildId: `secret ${PRIVATE.email}`, name: "not a class name" })),
    );
    expect(res.status).toBe(204);
    const [record] = logged("Client error report");
    expect(record.error.message.length).toBe(CLIENT_ERROR_LIMITS.message);
    expect(record.error.stack.length).toBeLessThanOrEqual(CLIENT_ERROR_LIMITS.stack);
    expect(record.error.stack.split("\n").length).toBeLessThanOrEqual(ERROR_LOG_LIMITS.stackLines);
    expect(record.error.name).toBe("Error");
    expect(record.buildId).toBeNull();
  });

  it("refuses an oversized body, unknown fields and a body that is not JSON, logging none of them", async () => {
    const user = await registerUser("bad-report@example.com");
    const big = await requestAs(user, CLIENT_ERROR_PATH, json("POST", report({ stack: "x".repeat(CLIENT_ERROR_BODY_BYTES) })));
    expect(big.status).toBe(413);
    // No Content-Length to go by: the stream itself is cut off at the cap.
    const streamed = await requestAs(user, CLIENT_ERROR_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN },
      body: new Blob([JSON.stringify(report({ stack: "x".repeat(CLIENT_ERROR_BODY_BYTES) }))]).stream(),
      duplex: "half",
    } as RequestInit);
    expect(streamed.status).toBe(413);
    const extra = await requestAs(user, CLIENT_ERROR_PATH, json("POST", report({ userEmail: PRIVATE.email })));
    expect(extra.status).toBe(400);
    expectClean(await extra.text());
    const notJson = await requestAs(user, CLIENT_ERROR_PATH, { method: "POST", headers: { Origin: TEST_ORIGIN }, body: "{nope" });
    expect(notJson.status).toBe(400);
    const empty = await requestAs(user, CLIENT_ERROR_PATH, json("POST", report({ message: "" })));
    expect(empty.status).toBe(400);
    expect(logged("Client error report")).toHaveLength(0);
  });

  it("limits reports per account without spending the sign-in budget", async () => {
    const user = await registerUser("crash-loop@example.com");
    const ip = "198.51.100.77";
    const headers = { "Content-Type": "application/json", Origin: TEST_ORIGIN, "cf-connecting-ip": ip };
    const statuses: number[] = [];
    // Fixed 60 s windows of ten: twenty-five always put more than ten in one.
    for (let i = 0; i < 25; i++) {
      statuses.push((await requestAs(user, CLIENT_ERROR_PATH, { method: "POST", headers, body: JSON.stringify(report()) })).status);
    }
    expect(statuses).toContain(429);
    expect(statuses.filter((s) => s === 204).length).toBeGreaterThan(0);
    // A refused report is not a refused sign-in: the admin overview sums
    // "rate_limited.RL_AUTH" as sign-in attempts, so nothing is counted there.
    const { results } = await env.DB.prepare("SELECT kind, SUM(count) AS n FROM auth_events WHERE kind LIKE 'rate_limited.%' GROUP BY kind").all();
    expect(results).toEqual([]);
    const login = await request("/api/auth/login", { method: "POST", headers, body: JSON.stringify({ email: user.email, password: "test-password-123" }) });
    expect(login.status).toBe(200);
  });
});

describe("routeShape", () => {
  it("keeps the words of a path and drops ids, queries and fragments", () => {
    expect(routeShape("/projects/prj_81fa/scenes/42?share=abc#top")).toBe("/projects/:id/scenes/:id");
    expect(routeShape("/admin/overview")).toBe("/admin/overview");
    expect(routeShape("/")).toBe("/");
    expect(routeShape("/review/AbCdEfGhIjKlMnOp")).toBe("/review/:id");
    expect(routeShape(`/x/${"a".repeat(30)}`)).toBe("/x/:id");
    expect(routeShape("/a".repeat(500)).length).toBeLessThanOrEqual(CLIENT_ERROR_LIMITS.route);
  });
});
