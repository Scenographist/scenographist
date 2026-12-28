import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import { saveWorkingTake } from "./working-take";

// Synthetic fixtures only: a small server that keeps scenes as takes.
const scene = (width: number, revision = 9) =>
  ({ id: "scene-1", title: "Synthetic", revision, settings: {}, bounds: { width, depth: 8, height: 6 }, objects: [] }) as unknown as Scene;
type Stored = { id: string; number: number; sceneRevision: number; current: boolean; snapshot: Scene };
const kept = (number: number, snapshot: Scene, current = false): Stored =>
  ({ id: `take-${number}`, number, sceneRevision: snapshot.revision, current, snapshot });

let takes: Stored[], stored: Scene, posts: number;
/** What happens to the reply of a save: "lost" keeps the take and drops the answer. */
let reply: "ok" | "lost" | "lost and offline" | "refused";
let offline: boolean;
beforeEach(() => {
  takes = [kept(1, scene(5, 4), true)]; stored = scene(10); posts = 0; reply = "ok"; offline = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (offline) throw new TypeError("Failed to fetch");
    if (init?.method === "POST") {
      posts++;
      if (reply === "refused") return Response.json({ error: "Too many objects" }, { status: 422 });
      const take = kept(takes.length + 1, stored);
      takes = [...takes, take];
      if (reply === "ok") return Response.json({ ...take, snapshot: undefined }, { status: 201 });
      offline = reply === "lost and offline";
      throw new TypeError("Failed to fetch");
    }
    if (url.endsWith("/takes")) return Response.json({ takes: takes.map((t) => ({ ...t, snapshot: undefined })) });
    const take = takes.find((t) => url === `/api/takes/${t.id}`);
    return Response.json(take ?? stored);
  }));
});
afterEach(() => vi.unstubAllGlobals());
const save = (s: Scene) => saveWorkingTake(new QueryClient(), s);

it("saves a changed scene once", async () => {
  expect((await save(scene(10))).number).toBe(2);
  expect(posts).toBe(1);
});

it("uses the current or the newest take when it already holds the scene", async () => {
  takes = [kept(1, scene(10, 4), true), kept(2, scene(7, 6)), kept(3, scene(8, 7))];
  expect((await save(scene(10))).number).toBe(1);
  expect((await save(scene(8))).number).toBe(3);
  expect(posts).toBe(0);
});

it("finds the take whose reply was lost, although it is not marked current", async () => {
  reply = "lost";
  expect((await save(scene(10))).number).toBe(2);
  expect(posts).toBe(1);
});

it("does not save a second take when the reply was lost and the takes could not be read either", async () => {
  reply = "lost and offline";
  await expect(save(scene(10))).rejects.toThrow("Failed to fetch");
  // Still offline: it cannot look, so it saves nothing.
  await expect(save(scene(10))).rejects.toThrow("Failed to fetch");
  offline = false;
  expect((await save(scene(10))).number).toBe(2);
  expect(posts).toBe(1);
  expect(takes).toHaveLength(2);
});

it("saves nothing while the last edits are not on the server", async () => {
  await expect(save(scene(11))).rejects.toThrow("no take was saved");
  expect(posts).toBe(0);
});

it("passes on the server's refusal, and does not hand over a take made from another revision", async () => {
  reply = "refused";
  await expect(save(scene(10))).rejects.toThrow("Too many objects");
  reply = "ok";
  const before = fetch;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") stored = scene(12, 10);
    return before(url, init);
  });
  await expect(save(scene(10))).rejects.toThrow("The scene changed while it was being saved. Take 2 holds the changed scene");
});

it("joins a save in flight, and looks again when the scene changed meanwhile", async () => {
  const first = save(scene(10));
  const again = save(scene(10));
  const changed = save(scene(11));
  await Promise.all([first.then((t) => expect(t.number).toBe(2)), again.then((t) => expect(t.number).toBe(2)), first.then(() => { stored = scene(11, 10); })]);
  expect((await changed).number).toBe(3);
  expect(posts).toBe(2);
  // Nothing is remembered once the saves have answered.
  expect((await save(scene(11))).number).toBe(3);
  expect(posts).toBe(2);
});
