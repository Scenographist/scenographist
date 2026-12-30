import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { applyOps, type Scene, type SceneLog, type SceneObject, type SceneOp } from "@shared/scene";
import { getQueryFn } from "@/lib/queryClient";
import { serverReason } from "@/lib/request-reason";
import { sceneOutboxes } from "@/lib/scene-outbox";
import "@shared/lens/stage/schema";
import { useScene } from "./use-scene";

const box: SceneObject = { id: "box", parentId: null, name: "Box", group: "set", role: "platform", kind: "box", params: {}, position: { x: 0, y: 0.5, z: 0 }, size: { width: 1, depth: 1, height: 1 }, rotation: { x: 0, y: 0, z: 0 }, status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false, provenance: "exact" };
const widen = (width: number): SceneOp[] => [{ type: "resize", id: "box", size: { width, depth: 1, height: 1 } }];
const rename = (name: string): SceneOp[] => [{ type: "rename", id: "box", name }];

/** A server with the real rules: exact base revision, one log entry a revision. */
class Server {
  scene: Scene = { id: "s", projectId: "p", title: "s", discipline: "stage", revision: 1, bounds: { width: 24, height: 12, depth: 18 }, settings: {}, objects: [box] };
  log: SceneLog[] = [];
  user: string | null = "user-a";
  mode: "ok" | "offline" | "lost-reply" | "down" = "ok";
  gate: Promise<void> | null = null;
  posts: { baseRevision: number; ops: SceneOp[] }[] = [];
  commit(ops: SceneOp[], userId: string) {
    this.scene = { ...applyOps(this.scene, ops), revision: this.scene.revision + 1 };
    this.log.push({ revision: this.scene.revision, userId, source: "http", ops: JSON.parse(JSON.stringify(ops)), time: "", provenance: {} });
  }
  fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (this.mode === "offline") throw new TypeError("Failed to fetch");
    if (this.mode === "down") return Response.json({ error: "Storage unavailable" }, { status: 503 });
    if (!this.user) return Response.json({ error: "Unauthorized" }, { status: 401 });
    if (url === "/api/auth/user") return Response.json({ id: this.user });
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { baseRevision: number; ops: SceneOp[] };
      this.posts.push(body);
      if (this.gate) await this.gate;
      if (body.baseRevision !== this.scene.revision) return Response.json({ error: "Scene revision changed; reload and retry" }, { status: 409 });
      if (body.ops.some((op) => op.type === "resize" && op.size.width > 24)) return Response.json({ error: "Object lies outside the footprint" }, { status: 422 });
      this.commit(body.ops, this.user);
      if (this.mode === "lost-reply") throw new TypeError("Failed to fetch");
      return Response.json(this.scene);
    }
    const since = /ops\?since=(\d+)/.exec(url)?.[1];
    return Response.json(since ? this.log.filter((entry) => entry.revision > Number(since)) : this.scene);
  });
}
let server: Server, client: QueryClient;
beforeEach(() => {
  server = new Server();
  vi.stubGlobal("WebSocket", class { close() {} });
  vi.stubGlobal("fetch", server.fetch);
  client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false, staleTime: Infinity } } });
  client.setQueryData(["/api/scenes", "s"], server.scene);
  client.setQueryData(["/api/auth/user"], { id: "user-a" });
});
afterEach(async () => {
  // A held edit keeps a retry timer; no test leaves one behind.
  await sceneOutboxes(client).for("s").discard();
  cleanup(); client.clear(); vi.unstubAllGlobals();
});
const open = () => renderHook(() => useScene("s"), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
const back = () => act(async () => { window.dispatchEvent(new Event("online")); });
const width = (scene?: Scene) => scene?.objects[0].size.width;

it("keeps an offline edit on screen, lets editing go on, and sends both in order once back", async () => {
  const { result } = open();
  server.mode = "offline";
  await act(() => result.current.edit(widen(2)));
  expect(width(result.current.data)).toBe(2);
  expect(result.current).toMatchObject({ unsaved: "offline", pending: false, refused: null });
  expect(result.current.entries[0].message).toBe("Scenographist could not be reached. Check your connection.");
  await act(() => result.current.edit(rename("Bench")));
  // A failed refresh never takes the scene or the edits away.
  await act(async () => { await client.refetchQueries({ queryKey: ["/api/scenes", "s"] }); });
  expect(result.current.data?.objects[0]).toMatchObject({ name: "Bench", size: { width: 2 } });
  server.mode = "ok";
  await back();
  await waitFor(() => expect(server.scene.revision).toBe(3));
  await waitFor(() => expect(result.current).toMatchObject({ unsaved: null, pending: false }));
  expect(server.posts.map((post) => post.baseRevision)).toEqual([1, 2]);
  expect(server.scene.objects[0]).toMatchObject({ name: "Bench", size: { width: 2 } });
  expect(result.current.data?.revision).toBe(3);
  await act(() => result.current.undo());
  await act(() => result.current.undo());
  expect(server.scene.objects[0]).toMatchObject({ name: "Box", size: { width: 1 } });
});

it("undo of an edit made offline works before either is saved", async () => {
  const { result } = open();
  server.mode = "offline";
  await act(() => result.current.edit(widen(2)));
  expect(result.current.canUndo).toBe(true);
  await act(() => result.current.undo());
  expect(width(result.current.data)).toBe(1);
  expect(result.current.canRedo).toBe(true);
  server.mode = "ok";
  await back();
  await waitFor(() => expect(result.current.unsaved).toBeNull());
  await waitFor(() => expect(server.scene.revision).toBe(3));
  expect(width(server.scene)).toBe(1);
});

it("does not apply an edit twice when it was saved but the reply was lost", async () => {
  const { result } = open();
  const { provenance: _, ...input } = box;
  server.mode = "lost-reply";
  await act(() => result.current.edit([{ type: "add", object: { ...input, id: "second" } }]));
  expect(server.posts).toHaveLength(1);
  expect(result.current).toMatchObject({ unsaved: null, refused: null, conflict: null, canUndo: true });
  expect(result.current.data?.revision).toBe(2);
  expect(server.scene.objects.map((o) => o.id)).toEqual(["box", "second"]);
});

it("recognises its own edit after reconnecting, when the reply and the check were both lost", async () => {
  const { result } = open();
  server.fetch.mockImplementationOnce(async (_url, init) => {
    server.commit((JSON.parse(String(init?.body)) as { ops: SceneOp[] }).ops, "user-a");
    server.mode = "offline";
    throw new TypeError("Failed to fetch");
  });
  await act(() => result.current.edit(widen(2)));
  expect(result.current.unsaved).toBe("offline");
  server.mode = "ok";
  await back();
  await waitFor(() => expect(result.current.unsaved).toBeNull());
  expect(server.posts).toHaveLength(0);
  expect(server.scene.revision).toBe(2);
  expect(result.current).toMatchObject({ conflict: null, canUndo: true });
});

it("never undoes somebody else's edit that came in with a lost reply", async () => {
  const { result } = open();
  await act(() => result.current.edit(rename("Bench")));
  server.fetch.mockImplementationOnce(async (_url, init) => {
    server.commit((JSON.parse(String(init?.body)) as { ops: SceneOp[] }).ops, "user-a");
    server.commit(rename("Peer name"), "user-c");
    throw new TypeError("Failed to fetch");
  });
  await act(() => result.current.edit(widen(2)));
  expect(result.current.data?.objects[0]).toMatchObject({ name: "Peer name", size: { width: 2 } });
  expect(result.current).toMatchObject({ unsaved: null, conflict: null, canUndo: false, canRedo: false });
  await act(() => result.current.undo());
  expect(server.scene.revision).toBe(4);
  expect(server.scene.objects[0]).toMatchObject({ name: "Peer name", size: { width: 2 } });
  // A new edit starts a new history that undoes only itself.
  await act(() => result.current.edit(widen(3)));
  await act(() => result.current.undo());
  expect(server.scene.objects[0]).toMatchObject({ name: "Peer name", size: { width: 2 } });
});

it("recognises its own edit when it reaches the server after the check, just before the resend", async () => {
  const { result } = open();
  server.mode = "offline";
  await act(() => result.current.edit(widen(2)));
  server.mode = "ok";
  const real = server.fetch.getMockImplementation()!;
  let late = true;
  server.fetch.mockImplementation(async (url, init) => {
    if (init?.method === "POST" && late) { late = false; server.commit(widen(2), "user-a"); }
    return real(url, init);
  });
  await back();
  await waitFor(() => expect(result.current.unsaved).toBeNull());
  await waitFor(() => expect(result.current.data?.revision).toBe(2));
  expect(result.current).toMatchObject({ refused: null, conflict: null });
  expect(server.scene.revision).toBe(2);
});

it("keeps the edit through an expired session and saves it after the same account signs in", async () => {
  const { result } = open();
  server.user = null;
  await act(() => result.current.edit(widen(2)));
  expect(result.current).toMatchObject({ unsaved: "signin", refused: null });
  expect(width(result.current.data)).toBe(2);
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(result.current.unsaved).toBe("signin");
  server.user = "user-a";
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await waitFor(() => expect(result.current.unsaved).toBeNull());
  await waitFor(() => expect(width(server.scene)).toBe(2));
  expect(result.current.entries.map((entry) => entry.message).join()).not.toMatch(/401|\{/);
});

it("never sends one account's edit under another account", async () => {
  const { result } = open();
  server.user = null;
  await act(() => result.current.edit(widen(2)));
  server.user = "user-b";
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await waitFor(() => expect(result.current.unsaved).toBe("account"));
  expect(result.current.pending).toBe(true);
  await act(() => result.current.edit(widen(5)));
  expect(server.posts).toHaveLength(0);
  expect(width(result.current.data)).toBe(2);
  server.user = "user-a";
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await waitFor(() => expect(width(server.scene)).toBe(2));
  expect(server.posts).toHaveLength(1);
});

it("shows a newer revision made meanwhile and keeps the waiting values for a choice", async () => {
  const { result } = open();
  server.mode = "offline";
  await act(() => result.current.edit(widen(2)));
  server.commit(widen(7), "user-c");
  server.mode = "ok";
  await back();
  await waitFor(() => expect(result.current.conflict?.batches).toEqual([widen(2)]));
  expect(server.posts).toHaveLength(0);
  expect(width(result.current.data)).toBe(7);
  expect(result.current.unsaved).toBeNull();
  await act(() => result.current.resolveConflict());
  expect(width(server.scene)).toBe(2);
  expect(server.scene.revision).toBe(3);
  expect(result.current.conflict).toBeNull();
});

it("keeps an edit that meets somebody else's revision while online, for the same choice (#552)", async () => {
  const { result } = open();
  server.commit(rename("Theirs"), "user-c");
  await act(() => result.current.edit(widen(2)));
  expect(result.current).toMatchObject({ refused: null, conflict: { batches: [widen(2)] }, pending: false, unsaved: null, canUndo: false });
  expect(result.current.data).toMatchObject({ revision: 2, objects: [{ name: "Theirs", size: { width: 1 } }] });
  expect(server.scene.revision).toBe(2);
  await act(() => result.current.resolveConflict());
  expect(server.scene).toMatchObject({ revision: 3, objects: [{ name: "Theirs", size: { width: 2 } }] });
  expect(result.current.conflict).toBeNull();
});

it("refuses an undo that meets somebody else's revision, and keeps their edit (#552)", async () => {
  const { result } = open();
  await act(() => result.current.edit(widen(2)));
  server.commit(widen(7), "user-c");
  await act(() => result.current.undo());
  await waitFor(() => expect(width(result.current.data)).toBe(7));
  expect(result.current).toMatchObject({ conflict: null, canUndo: false, refused: { message: "Scene revision changed; reload and retry" } });
  expect(width(server.scene)).toBe(7);
});

it("does not offer to undo the same edit made by somebody else first (#552)", async () => {
  const { result } = open();
  server.commit(widen(2), "user-c");
  await act(() => result.current.edit(widen(2)));
  expect(result.current).toMatchObject({ conflict: null, refused: null, canUndo: false });
  expect(server.scene.revision).toBe(2);
});

it("keeps the conflict when the object is gone, and drops it on request", async () => {
  const { result } = open();
  server.mode = "offline";
  await act(() => result.current.edit(widen(2)));
  server.commit([{ type: "remove", id: "box" }], "user-c");
  server.mode = "ok";
  await back();
  await waitFor(() => expect(result.current.conflict).toBeTruthy());
  await act(() => result.current.resolveConflict());
  expect(result.current.conflict?.problem).toBeTruthy();
  expect(server.posts).toHaveLength(0);
  act(() => result.current.dismissConflict());
  expect(result.current.conflict).toBeNull();
  expect(result.current.data?.objects).toEqual([]);
});

it("keeps an edit made in the same moment as saving a conflict", async () => {
  const { result } = open();
  server.mode = "offline";
  await act(() => result.current.edit(widen(2)));
  server.commit(widen(7), "user-c");
  server.mode = "ok";
  await back();
  await waitFor(() => expect(result.current.conflict).toBeTruthy());
  let release!: () => void;
  const slow = new Promise<void>((resolve) => { release = resolve; });
  vi.spyOn(client, "cancelQueries").mockImplementationOnce(() => slow);
  await act(async () => {
    const saving = result.current.resolveConflict(), editing = result.current.edit(rename("Bench"));
    await new Promise((resolve) => setTimeout(resolve));
    release();
    await Promise.all([saving, editing]);
  });
  expect(server.scene.objects[0]).toMatchObject({ name: "Bench", size: { width: 2 } });
  expect(result.current).toMatchObject({ conflict: null, pending: false });
});

it("saves a redo pressed while its undo is still saving, once and in order", async () => {
  const { result } = open();
  await act(() => result.current.edit(widen(2)));
  let release!: () => void;
  server.gate = new Promise((resolve) => { release = resolve; });
  let undo!: Promise<void>, redo!: Promise<void>;
  await act(async () => { undo = result.current.undo(); });
  expect(width(result.current.data)).toBe(1);
  expect(result.current).toMatchObject({ pending: true, canRedo: true, canUndo: false });
  await act(async () => { redo = result.current.redo(); });
  expect(width(result.current.data)).toBe(2);
  expect(server.posts).toHaveLength(2);
  await act(async () => { release(); await undo; await redo; });
  expect(server.posts.slice(1).map((post) => (post.ops[0] as { size: { width: number } }).size.width)).toEqual([1, 2]);
  expect(server.scene.revision).toBe(4);
  expect(result.current).toMatchObject({ canUndo: true, canRedo: false, pending: false });
});

it("undo and redo asked for in the same moment both happen", async () => {
  const { result } = open();
  await act(() => result.current.edit(widen(2)));
  await act(async () => { await Promise.all([result.current.undo(), result.current.redo()]); });
  expect(server.scene.revision).toBe(4);
  expect(width(server.scene)).toBe(2);
});

it("a real refusal rolls back, with the edits made on top of it, and says so", async () => {
  const { result } = open();
  server.mode = "offline";
  await act(() => result.current.edit(widen(30)));
  await act(() => result.current.edit(rename("Bench")));
  server.mode = "ok";
  await back();
  await waitFor(() => expect(result.current.refused?.message).toBe("Object lies outside the footprint"));
  expect(result.current.refused?.ops).toEqual([...widen(30), ...rename("Bench")]);
  expect(result.current.data?.objects[0]).toMatchObject({ name: "Box", size: { width: 1 } });
  expect(result.current.unsaved).toBeNull();
  expect(server.scene.revision).toBe(1);
});

it("a server failure holds the edit; discarding shows the saved scene", async () => {
  const { result } = open();
  server.mode = "down";
  await act(() => result.current.edit(widen(2)));
  expect(result.current.unsaved).toBe("server");
  expect(width(result.current.data)).toBe(2);
  server.mode = "ok";
  await act(() => sceneOutboxes(client).for("s").discard());
  expect(width(result.current.data)).toBe(1);
  expect(server.posts).toHaveLength(0);
});

it("a repeated commit of one waiting value is sent once", async () => {
  const { result } = open();
  await act(async () => { await Promise.all([result.current.edit(widen(2)), result.current.edit(widen(2))]); });
  expect(server.posts).toHaveLength(1);
});

it("warns before a reload only while edits are unsaved, and keeps them when Studio closes", async () => {
  const leaving = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  const { result, unmount } = open();
  expect(leaving()).toBe(false);
  server.mode = "offline";
  await act(() => result.current.edit(widen(2)));
  expect(leaving()).toBe(true);
  unmount();
  server.mode = "ok";
  window.dispatchEvent(new Event("online"));
  await waitFor(() => expect(width(server.scene)).toBe(2));
  await waitFor(() => expect(leaving()).toBe(false));
});

it("warns before a reload while edits are being saved or wait their turn", async () => {
  const leaving = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  const { result } = open();
  await act(() => result.current.edit(widen(2)));
  expect(leaving()).toBe(false);
  let release!: () => void;
  server.gate = new Promise((resolve) => { release = resolve; });
  let both!: Promise<unknown>;
  await act(async () => { both = Promise.all([result.current.undo(), result.current.redo()]); });
  expect(result.current).toMatchObject({ unsaved: null, pending: true });
  expect(leaving()).toBe(true);
  await act(async () => { release(); await both; });
  expect(leaving()).toBe(false);
});

it("never words a failure as raw JSON or the browser's own text", () => {
  expect(serverReason('401: {"error":"Unauthorized"}')).toBe("Your session has ended. Sign in again.");
  expect(serverReason('503: {"detail":1}')).toBe("Scenographist is not answering right now.");
  expect(serverReason('503: {"message":"Try later"}')).toBe("Try later");
  expect(serverReason("502: <html></html>")).toBe("Scenographist is not answering right now.");
  expect(serverReason("Failed to fetch")).toBe("Scenographist could not be reached. Check your connection.");
});

// #847: a bar's height and fixtures go with it, in one edit.
const lx: SceneObject = { ...box, id: "lx1", name: "LX 1", group: "lights", role: "", kind: "lighting_position", params: { type: "bar", label: "LX1", length: 12, height: 6 }, position: { x: 0, y: 6, z: 0 }, size: { width: 12, depth: 0.1, height: 0.1 } };
const hung = (id: string, offset: number, over: Partial<SceneObject> = {}): SceneObject => ({ ...box, id, name: id, group: "lights", role: "", kind: "fixture", params: { type: "profile", mode: "1ch", channel: offset, universe: 1, address: offset, colour: "#ffffff", purpose: "", positionId: "lx1", offset, focus: { x: 0, y: 0, z: 0 }, beamAngle: 26 }, position: { x: offset - 6, y: 5.75, z: 0 }, ...over });
const heights = (scene?: Scene) => Object.fromEntries(scene!.objects.filter((o) => o.id !== "box").map((o) => [o.id, o.position.y]));
const lowerBar: SceneOp[] = [{ type: "move", id: "lx1", position: { x: 0, y: 3, z: 0 } }];
const hang = (...objects: SceneObject[]) => { server.scene = { ...server.scene, objects: [box, lx, ...objects] }; client.setQueryData(["/api/scenes", "s"], server.scene); };

it("sends a bar move with its height and fixtures in one batch, and one undo reverses it", async () => {
  hang(hung("a", 1), hung("b", 2));
  const { result } = open(), before = server.scene.objects;
  await act(() => result.current.edit(lowerBar));
  expect(server.posts).toHaveLength(1);
  expect(heights(server.scene)).toEqual({ lx1: 3, a: 2.75, b: 2.75 });
  expect(server.scene.objects[1].params).toMatchObject({ height: 3 });
  await act(() => result.current.undo());
  expect(server.posts).toHaveLength(2);
  expect(server.scene.objects).toEqual(before);
});

it("carries a fixture somebody else hung meanwhile when a bar move is saved over their revision", async () => {
  hang(hung("a", 1));
  const { result } = open();
  server.mode = "offline";
  await act(() => result.current.edit(lowerBar));
  const { provenance: _p, ...theirs } = hung("theirs", 5);
  server.commit([{ type: "add", object: theirs }], "user-b");
  server.mode = "ok";
  await back();
  await waitFor(() => expect(result.current.conflict).not.toBeNull());
  await act(() => result.current.resolveConflict());
  expect(heights(server.scene)).toEqual({ lx1: 3, a: 2.75, theirs: 2.75 });
});

it("sends nothing when a fixture on the bar is locked, and says which", async () => {
  hang(hung("a", 1), hung("b", 2, { locked: true }));
  const { result } = open();
  await act(() => result.current.edit(lowerBar));
  expect(server.posts).toHaveLength(0);
  expect(heights(result.current.data)).toEqual({ lx1: 6, a: 5.75, b: 5.75 });
  expect(result.current.refused).toMatchObject({ message: "LX 1 was not moved: b hangs on it and is locked", ops: lowerBar });
});

it("says which revision an edit was saved as, also after a lost reply or a conflict, and never for an undo", async () => {
  const { result } = open(), saved = vi.fn();
  await act(() => result.current.edit(widen(2), saved));
  await act(() => result.current.undo());
  expect([server.scene.revision, saved.mock.calls]).toEqual([3, [[2]]]);
  server.mode = "lost-reply";
  await act(() => result.current.edit(widen(3), saved));
  await waitFor(() => expect(saved.mock.calls).toEqual([[2], [4]]));
  server.mode = "offline";
  await act(() => result.current.edit(widen(5), saved));
  server.commit(rename("Theirs"), "user-a");
  server.mode = "ok";
  await back();
  await waitFor(() => expect(result.current.conflict).not.toBeNull());
  expect(saved).toHaveBeenCalledTimes(2);
  await act(() => result.current.resolveConflict());
  await waitFor(() => expect(saved.mock.calls).toEqual([[2], [4], [6]]));
});
