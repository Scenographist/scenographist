/** #1266: nothing the Worker answers can run script as a page of the app's origin, or be framed. */
import { beforeEach, expect, it } from "vitest";
import { json, registerUser, request, requestAs, resetDatabase } from "./helpers";

const POLICY = "script-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
beforeEach(resetDatabase);

it("puts the policy on answers, refusals and errors", async () => {
  const user = await registerUser("policy@example.test");
  const answers = [
    await request("/api/health"),
    await request("/api/projects"),
    await requestAs(user, "/api/projects"),
    await requestAs(user, "/api/nothing-here"),
    await requestAs(user, "/api/projects", json("POST", { unknown: true })),
  ];
  expect(answers.map((r) => [r.status, r.headers.get("Content-Security-Policy")])).toEqual([200, 401, 200, 404, 400].map((status) => [status, POLICY]));
});

it("refuses an uploaded page, and keeps the consent page's own policy", async () => {
  const user = await registerUser("policy@example.test");
  const upload = (type: string) => requestAs(user, "/api/assets", { method: "POST", headers: { "Content-Type": type }, body: "<script>alert(1)</script>" });
  for (const type of ["text/html", "application/xhtml+xml", "image/svg+xml"]) expect([type, (await upload(type)).status]).toEqual([type, 400]);
  // Stored as plain bytes it comes back as bytes, which a browser downloads.
  const stored = (await (await upload("application/octet-stream")).json()) as { url: string };
  const got = await requestAs(user, stored.url);
  expect([got.headers.get("Content-Type"), got.headers.get("X-Content-Type-Options"), got.headers.get("Content-Security-Policy")]).toEqual(["application/octet-stream", "nosniff", POLICY]);
  const consent = await requestAs(user, "/api/oauth/authorize?client_id=unknown");
  expect(consent.headers.get("Content-Security-Policy")).toMatch(/^default-src 'none'; style-src 'unsafe-inline'/);
});
