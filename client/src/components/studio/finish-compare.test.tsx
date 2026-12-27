import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { applyOps, type Scene, type SceneObject } from "@shared/scene";
import type { GenerationJob } from "@shared/dress";
import { sceneOutboxes } from "@/lib/scene-outbox";
import { beforeFinish, CompareButton, FinishCompare, FinishedNote, takeOutOps, type PutIn } from "./finish-compare";

// WebGL is not available here; the stand-in records what each view is handed.
type View = { scene: Scene; onUnavailable: (off: boolean) => void; onModelFailed: (message: string) => void; onMeasured: (id: string, asset: string, measured: object) => void };
const views = new Set<{ current: View }>();
vi.mock("./viewport", async () => {
  const { useEffect, useRef } = await import("react");
  return { Viewport: (props: View) => {
    const view = useRef(props);
    view.current = props;
    useEffect(() => { views.add(view); return () => void views.delete(view); }, []);
    return <canvas />;
  } };
});

const object = (id: string, extra: Partial<SceneObject> = {}): SceneObject => ({
  id, parentId: null, name: id, group: "set", role: "", kind: "box", params: {},
  position: { x: 3, y: 0.5, z: -2 }, size: { width: 0.6, height: 1, depth: 0.6 }, rotation: { x: 0, y: 0, z: 0 },
  status: "blockout", provenance: "exact", asset: null, material: null, notes: null, visible: true, locked: false, ...extra,
});
const part = (id: string, meshRef: number | null, extra: Partial<SceneObject> = {}) => object(id, { kind: "part", parentId: "Plinth",
  params: { name: id, meshRef, source: "manual", confidence: null, hidden: false, materialId: null }, ...extra });
const start: Scene = { id: "scene", projectId: "p", title: "Gallery A", discipline: "interior", revision: 7, settings: {},
  bounds: { width: 10, depth: 10, height: 4 }, objects: [object("Plinth"), object("Bench")] };
const job = (extra: Partial<GenerationJob> = {}) => ({ id: "j1", kind: "object", status: "succeeded", sceneId: "scene", objectId: "Plinth", quality: "draft",
  supersededBy: null, assetKey: "users/u/models/j1.glb", thumbnailUrl: "/api/assets/j1.png", bbox: null, ...extra }) as GenerationJob;
const KEY = ["/api/scenes", "scene"];

/** The page's half, over a server that keeps one scene. */
function open(scene = start, jobs = [job()], answer?: (url: string, server: { scene: Scene }) => Response | Promise<Response> | undefined) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const server = { scene }, sent: { url: string; body: any }[] = [];
  client.setQueryData(KEY, scene);
  // A held edit is sent again only for the account that made it.
  client.setQueryData(["/api/auth/user"], { id: "u" });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") sent.push({ url, body: JSON.parse(String(init.body)) });
    const own = await answer?.(url, server);
    if (own) return own;
    if (url === "/api/auth/user") return Response.json({ id: "u" });
    if (url.endsWith("/choose")) return Response.json(choose(server));
    if (url.endsWith("/ops")) return Response.json(server.scene = { ...applyOps(server.scene, sent.at(-1)!.body.ops), revision: server.scene.revision + 1 });
    return Response.json(server.scene);
  }));
  const outbox = sceneOutboxes(client).for("scene");
  function Page() {
    const { data } = useQuery<Scene>({ queryKey: KEY, queryFn: async () => (await fetch("/api/scenes/scene")).json() });
    const [comparing, setComparing] = useState<string | null>(null), [putIn, setPutIn] = useState<PutIn>({});
    const plinth = data!.objects.find((o) => o.id === "Plinth");
    return <>
      {plinth && <FinishedNote object={plinth} jobs={jobs} putIn={putIn} onCompare={setComparing} />}
      <FinishCompare scene={data!} job={jobs.find((j) => j.id === comparing)} putIn={putIn} onPutIn={(id, before) => setPutIn((all) => ({ ...all, [id]: before }))}
        onClose={() => setComparing(null)} assetUrl={(key) => key} />
    </>;
  }
  render(<QueryClientProvider client={client}><Page /></QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Compare with what is there now" }));
  return { client, server, sent, outbox, plinth: () => server.scene.objects.find((o) => o.id === "Plinth")!, show: (next: Scene) => act(async () => { server.scene = next; client.setQueryData(KEY, next); await new Promise((done) => setTimeout(done)); }) };
}
function choose(server: { scene: Scene }) {
  return server.scene = { ...applyOps(server.scene, [{ type: "set asset", id: "Plinth", asset: "users/u/models/j1.glb" }, { type: "set status", id: "Plinth", status: "draft" }]), revision: server.scene.revision + 1 };
}
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const said = () => within(screen.getByRole("region", { name: "Your decision" })).getByRole("status").textContent;
const press = () => fireEvent.click(button("Put it in the scene · free"));
const IN = /^The finished object is in the scene\./;
afterEach(() => { cleanup(); views.clear(); vi.unstubAllGlobals(); });

it("shows the one object twice, alone and to the same size, and leaving it changes nothing and closes both views", async () => {
  const { sent } = open();
  const [now, finished] = Array.from(views, (v) => v.current.scene.objects);
  expect(now).toEqual([expect.objectContaining({ id: "Plinth", asset: null, position: { x: 0, y: 0.5, z: 0 } })]);
  expect(finished).toEqual([{ ...now[0], asset: "users/u/models/j1.glb", status: "draft" }]);
  expect(said()).toContain("Nothing has changed yet.");
  // Only a loaded model is measured, and only then is there a number.
  const right = screen.getByRole("region", { name: "Finished, not in the scene yet" });
  expect(right.textContent).toContain("loading the model…");
  act(() => Array.from(views)[1].current.onMeasured("Plinth", "users/u/models/j1.glb", { triangleCount: 12, bbox: { width: 1, depth: 1, height: 1 } }));
  expect(right.textContent).toContain("0.60 m × 0.60 m × 1.00 m · fills 60 % of the box");
  fireEvent.click(button("Leave it as it is"));
  await waitFor(() => expect(views.size).toBe(0));
  expect(sent).toEqual([]);
});

it("puts it in once for two presses, and Undo puts the model, status and parts' matches back through the edit path", async () => {
  const scene = { ...start, objects: [object("Plinth", { asset: "users/u/models/old.glb", status: "final", provenance: "visual only" }), part("Cap", 2), part("Loose", null)] };
  const { sent, server, plinth } = open(scene);
  expect(said()).toContain("1 part loses its match to the model until the object is split again.");
  const go = button("Put it in the scene · free");
  fireEvent.click(go);
  fireEvent.click(go);
  await waitFor(() => expect(said()).toMatch(IN));
  expect(sent).toEqual([{ url: "/api/jobs/j1/choose", body: { baseRevision: 7 } }]);
  expect(server.scene.objects[1].params.meshRef).toBeNull();
  fireEvent.click(button("Undo"));
  await waitFor(() => expect(said()).toMatch(/^Undone\. What was there before is back\./));
  expect(sent[1].url).toBe("/api/scenes/scene/ops");
  expect(sent[1].body.baseRevision).toBe(8);
  expect(plinth()).toEqual(scene.objects[0]);
  expect(server.scene.objects).toEqual(scene.objects);
  expect(button("Put it in the scene · free").disabled).toBe(false);
});

it("keeps Undo for later, also after other edits, and leaves those alone", async () => {
  const { server, show } = open();
  press();
  await waitFor(() => expect(said()).toMatch(IN));
  fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]);
  await show({ ...applyOps(server.scene, [{ type: "resize", id: "Plinth", size: { width: 0.8, height: 1, depth: 0.8 } }]), revision: 9 });
  fireEvent.click(await screen.findByRole("button", { name: "Look again or undo" }));
  fireEvent.click(button("Undo"));
  await waitFor(() => expect(said()).toMatch(/^Undone\./));
  expect(server.scene.objects[0]).toMatchObject({ asset: null, status: "blockout", size: { width: 0.8 } });
});

it("takes Undo away once the object holds something newer, and says when a result came from elsewhere", async () => {
  const { server, show, sent } = open();
  press();
  await waitFor(() => expect(said()).toMatch(IN));
  await show({ ...applyOps(server.scene, [{ type: "set status", id: "Plinth", status: "final" }]), revision: 9 });
  expect(said()).toContain("The object was changed since, so it cannot be undone here.");
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  await show({ ...applyOps(server.scene, [{ type: "set asset", id: "Plinth", asset: "users/u/models/other.glb" }]), revision: 10 });
  expect(said()).toContain("The finished object is not in the scene.");
  expect(sent).toHaveLength(1);
  cleanup();
  const other = open();
  await other.show(choose({ scene: start }));
  expect(said()).toContain("It was not put in from here");
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});

it("says so when the object was removed, and offers nothing to change", async () => {
  const { show } = open();
  await show({ ...start, revision: 8, objects: [object("Bench")] });
  expect(said()).toContain("This object is no longer in the scene");
  expect(screen.getByRole("heading", { name: "Plinth" })).toBeTruthy();
  expect(views.size).toBe(0);
  expect(screen.queryByRole("button", { name: /Put it in/ })).toBeNull();
});

it("shows a refusal, reads the newer scene, and the next press is about that one", async () => {
  let first = true;
  const { sent } = open(start, [job()], (url, server) => {
    if (!url.endsWith("/choose") || !first) return;
    first = false;
    server.scene = { ...applyOps(server.scene, [{ type: "rename", id: "Plinth", name: "Tall plinth" }]), revision: 8 };
    return Response.json({ error: "The scene changed since you compared these results." }, { status: 409 });
  });
  press();
  expect((await screen.findByRole("alert")).textContent).toBe("The scene changed since you compared these results. Nothing was put in the scene.");
  expect(await screen.findByRole("heading", { name: "Tall plinth" })).toBeTruthy();
  press();
  await waitFor(() => expect(said()).toMatch(IN));
  expect(sent.map((s) => s.body)).toEqual([{ baseRevision: 7 }, { baseRevision: 8 }]);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("offline claims nothing, and an answer that was lost after it was put in still has its Undo", async () => {
  let offline = true;
  const { server, show, plinth } = open(start, [job()], (url) => { if (offline || url.endsWith("/choose")) throw new TypeError("Failed to fetch"); return undefined; });
  press();
  expect((await screen.findByRole("alert")).textContent).toBe("Scenographist could not be reached. Check your connection. It is not known if it was put in. You can press again: it cannot go in twice.");
  expect(said()).toContain("Nothing has changed yet.");
  offline = false;
  await show(choose({ scene: start }));
  expect(said()).toMatch(IN);
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(button("Undo"));
  await waitFor(() => expect(said()).toMatch(/^Undone\./));
  expect(plinth()).toMatchObject({ asset: null, status: "blockout" });
  expect(server.scene.revision).toBe(9);
});

it("waits for an edit that is not saved, and says when Undo itself is not saved yet", async () => {
  let offline = false;
  const { outbox, sent } = open(start, [job()], (url) => { if (offline && !url.endsWith("/choose")) throw new TypeError("Failed to fetch"); return undefined; });
  press();
  await waitFor(() => expect(said()).toMatch(IN));
  offline = true;
  fireEvent.click(button("Undo"));
  await waitFor(() => expect(said()).toMatch(/^Undone here, not saved yet\./));
  expect(button("Put it in the scene · free").disabled).toBe(true);
  offline = false;
  await act(() => outbox.retry());
  await waitFor(() => expect(said()).toMatch(/^Undone\. What was there before is back\./));
  offline = true;
  await act(() => outbox.edit([{ type: "rename", id: "Bench", name: "Long bench" }]));
  expect(await screen.findByText("Another edit is not saved yet. This waits for it.")).toBeTruthy();
  expect(button("Put it in the scene · free").disabled).toBe(true);
  expect(sent.filter((s) => s.url.endsWith("/choose"))).toHaveLength(1);
  await act(() => outbox.discard());
});

it("replaces a view whose 3D or model is lost with words, the picture and another try; the choice stays", () => {
  open();
  const [now, finished] = Array.from(views);
  act(() => { now.current.onUnavailable(true); finished.current.onModelFailed("model file is missing"); });
  expect(views.size).toBe(0);
  expect(screen.getByRole("region", { name: "In the scene now" }).textContent).toContain("3D is not available here right now.");
  const right = screen.getByRole("region", { name: "Finished, not in the scene yet" });
  expect(right.textContent).toContain("The 3D model could not be loaded: model file is missing.");
  expect(within(right).getByRole("img").getAttribute("src")).toBe("/api/assets/j1.png");
  expect(button("Put it in the scene · free").disabled).toBe(false);
  fireEvent.click(within(right).getByRole("button", { name: "Try again" }));
  expect(views.size).toBe(1);
});

it("a locked part keeps its lock: Undo leaves it out instead of being refused", () => {
  const scene = { ...start, objects: [object("Plinth", { asset: "old" }), part("Cap", 1), part("Base", 0, { locked: true })] };
  const after = applyOps(scene, [{ type: "set asset", id: "Plinth", asset: "new" }]);
  const ops = takeOutOps(after, "Plinth", beforeFinish(scene, scene.objects[0]));
  expect(ops.map((op) => [op.type, "id" in op && op.id])).toEqual([["set asset", "Plinth"], ["set status", "Plinth"], ["set params", "Cap"]]);
  expect(applyOps(after, ops).objects.map((o) => o.params.meshRef)).toEqual([undefined, 1, null]);
});

it("is offered on a finished result only: not a running, failed, replaced or already placed one", () => {
  const plinth = object("Plinth", { asset: "a" });
  const offered = (extra: Partial<GenerationJob>, putIn: PutIn = {}) => {
    render(<CompareButton object={plinth} job={job(extra)} putIn={putIn} onCompare={() => {}} />);
    const name = screen.queryByRole("button")?.textContent ?? null;
    cleanup();
    return name;
  };
  expect(offered({})).toBe("Compare with what is there now");
  for (const extra of [{ status: "running" }, { status: "failed" }, { supersededBy: "j2" }, { assetKey: null }, { assetKey: "a" }] as Partial<GenerationJob>[]) expect(offered(extra)).toBeNull();
  expect(offered({ assetKey: "a" }, { j1: beforeFinish(start, plinth) })).toBe("Look again or undo");
});
