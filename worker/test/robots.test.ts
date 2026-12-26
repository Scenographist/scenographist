/**
 * Search engines must not list API responses: they carry customer data,
 * review links and handoff files. The header is set for every outcome,
 * including refusals, so a leaked link is not listed either.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { request, resetDatabase } from "./helpers";

beforeEach(resetDatabase);

describe("X-Robots-Tag on the API", () => {
  it.each([
    ["a public route", "/api/health", 200],
    ["a refused account route", "/api/projects", 401],
    ["an unknown review link", "/api/review/not-a-real-token", 404],
    ["a handoff package without a session", "/api/exports/unknown/download", 401],
    ["a published file without a session", "/api/takes/unknown/publication/files/scene.glb", 401],
  ])("marks %s noindex, nofollow", async (_name, path, status) => {
    const res = await request(path);
    expect(res.status).toBe(status);
    expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
  });
});
