import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { StrictMode, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { applyOps, type Scene, type SceneObject, type SceneOp } from "@shared/scene";
import type { GenerationJob } from "@shared/dress";
import { Toaster } from "@/components/ui/toaster";
import { sceneOutboxes } from "@/lib/scene-outbox";
import { useSceneJobs } from "./dress";
import { beforeFinish, CompareButton, FinishCompare, FinishedNote, takeOutOps, useFinishLink, type PutIn } from "./finish-compare";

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
      <FinishCompare scene={data!} job={jobs.find((j) => j.id === comparing)} jobs={jobs} putIn={putIn} onPutIn={(id, before) => setPutIn((all) => ({ ...all, [id]: before }))}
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
afterEach(() => { cleanup(); views.clear(); vi.unstubAllGlobals(); window.history.replaceState({}, "", "/"); });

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

const look = async () => fireEvent.click(await screen.findByRole("button", { name: "Look again or undo" }));
const shut = () => fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]);
const step = (scene: Scene, ...ops: SceneOp[]): Scene => ({ ...applyOps(scene, ops), revision: scene.revision + 1 });
const give = (asset: string): SceneOp => ({ type: "set asset", id: "Plinth", asset });
const entry = (revision: number, ...ops: SceneOp[]) => ({ revision, ops });

it("forgets what was there before once another model took its place, also when that one is gone again", async () => {
  const { server, show, sent } = open();
  press();
  await waitFor(() => expect(said()).toMatch(IN));
  await show(step(server.scene, give("users/u/models/b.glb")));
  await show(choose(server));
  expect(said()).toContain("The object was changed since, so it cannot be undone here.");
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  shut();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByRole("button", { name: "Look again or undo" })).toBeNull();
  expect(sent).toHaveLength(1);
});

it("asks the log before a later Undo, for a model that came and went unseen", async () => {
  const J1 = give("users/u/models/j1.glb");
  const { server, show, sent, plinth } = open(start, [job()], (url) => url.includes("/ops?since=7") ? Response.json([entry(8, J1), entry(9, give("users/u/models/b.glb")), entry(10, J1)]) : undefined);
  press();
  await waitFor(() => expect(said()).toMatch(IN));
  await show({ ...server.scene, revision: 10 });
  fireEvent.click(button("Undo"));
  expect((await screen.findByRole("alert")).textContent).toBe("The object has held another model since. Nothing was undone.");
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(plinth().asset).toBe("users/u/models/j1.glb");
  expect(sent).toHaveLength(1);
});

it("keeps Undo when Undo itself is refused", async () => {
  let refuse = true;
  const { plinth } = open(start, [job()], (url) => url.endsWith("/ops") && refuse ? Response.json({ error: "Not allowed right now." }, { status: 422 }) : undefined);
  press();
  await waitFor(() => expect(said()).toMatch(IN));
  fireEvent.click(button("Undo"));
  expect((await screen.findByRole("alert")).textContent).toBe("Not allowed right now. Nothing was undone.");
  refuse = false;
  fireEvent.click(button("Undo"));
  await waitFor(() => expect(said()).toMatch(/^Undone\./));
  expect(plinth().asset).toBeNull();
});

it("speaks of locked parts only when one is locked, and puts back the match of a part matched again since", async () => {
  const scene = { ...start, objects: [object("Plinth", { asset: "old" }), part("Cap", 2), part("Base", 0)] };
  const { server, show, plinth } = open(scene);
  press();
  await waitFor(() => expect(said()).toMatch(IN));
  const cap = server.scene.objects[1].params;
  await show(step(server.scene, { type: "remove", id: "Base" }, { type: "set params", id: "Cap", params: { ...cap, meshRef: 5, sourceNodeIndex: 9 } }));
  expect(said()).not.toContain("locked");
  await show(step(server.scene, { type: "set locked", id: "Cap", locked: true }));
  expect(said()).toContain("Its parts are locked");
  await show(step(server.scene, { type: "set locked", id: "Cap", locked: false }));
  fireEvent.click(button("Undo"));
  await waitFor(() => expect(said()).toMatch(/^Undone\./));
  expect(plinth().asset).toBe("old");
  expect(server.scene.objects[1].params).toEqual(scene.objects[1].params);
});

it("does not take an earlier refusal for this Undo's", async () => {
  let offline = false;
  const { outbox, plinth } = open(start, [job()], (url) => { if (offline) throw new TypeError("Failed to fetch"); return undefined; });
  press();
  await waitFor(() => expect(said()).toMatch(IN));
  await act(() => outbox.edit([{ type: "rename", id: "Nobody", name: "x" }]));
  expect(outbox.snapshot().refused).not.toBeNull();
  offline = true;
  fireEvent.click(button("Undo"));
  await waitFor(() => expect(said()).toMatch(/^Undone here, not saved yet\./));
  expect(screen.queryByRole("alert")).toBeNull();
  offline = false;
  await act(() => outbox.retry());
  await waitFor(() => expect(said()).toMatch(/^Undone\. What was there before is back\./));
  expect(plinth().asset).toBeNull();
});

it("finds a lost answer in the log when another edit came on top, and claims nothing while the log cannot be read", async () => {
  let readable = false;
  const { server, plinth } = open(start, [job()], (url, server) => {
    if (url.endsWith("/choose")) { choose(server); server.scene = step(server.scene, { type: "rename", id: "Bench", name: "Long bench" }); throw new TypeError("Failed to fetch"); }
    if (url.includes("/ops?since=7")) return readable ? Response.json([entry(8, give("users/u/models/j1.glb")), entry(9, { type: "rename", id: "Bench", name: "Long bench" })]) : new Response("", { status: 503 });
    return undefined;
  });
  press();
  await waitFor(() => expect(said()).toMatch(IN));
  expect(said()).toContain("It is not known yet if it was put in from here, so there is no Undo.");
  readable = true;
  shut();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await look();
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(said()).toMatch(/^Undone\./));
  expect(plinth()).toMatchObject({ asset: null, status: "blockout" });
  expect(server.scene.objects[1].name).toBe("Long bench");
});

it("stays open while it is being put in, and lets go when no answer comes", async () => {
  let answer!: (late: Response) => void;
  const { client, server } = open(start, [job()], (url) => url.endsWith("/choose") ? new Promise<Response>((done) => { answer = done; }) : undefined);
  vi.useFakeTimers();
  try {
    press();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    fireEvent.click(button("Close"));
    expect(said()).toContain("Putting it in the scene…");
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(screen.getByRole("alert").textContent).toBe("There is no answer yet. It is not known if it was put in. You can press again: it cannot go in twice.");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(screen.queryByRole("dialog")).toBeNull();
    // One that comes after all is still shown, with its Undo.
    await act(async () => { answer(Response.json(choose(server))); await vi.advanceTimersByTimeAsync(100); });
    expect(client.getQueryData<Scene>(KEY)?.revision).toBe(8);
    expect(button("Look again or undo")).toBeTruthy();
  } finally { vi.useRealTimers(); }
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

/** The Studio's half of the link from Renders. */
function follow(answer: { data?: { jobs: GenerationJob[] }; error: Error | null }) {
  window.history.replaceState({}, "", "/studio/scene?session=s&finish=j1");
  const read = vi.fn(async () => ({ ...answer, isFetching: false })), onCompare = vi.fn();
  function Studio() { useFinishLink("scene", read, onCompare); return <Toaster />; }
  render(<StrictMode><Studio /></StrictMode>);
  return { onCompare };
}

it("the link from Renders opens its result once and leaves the address", async () => {
  const before = window.history.length, { onCompare } = follow({ data: { jobs: [job()] }, error: null });
  await waitFor(() => expect(onCompare.mock.calls).toEqual([["j1"]]));
  await waitFor(() => expect(window.location.search).toBe("?session=s"));
  expect(window.history.length).toBe(before);
  expect(screen.queryByText("Nothing to compare")).toBeNull();
});

it("the link from Renders waits for the list that is read again when a job event arrives during the read", async () => {
  window.history.replaceState({}, "", "/studio/scene?finish=j1");
  const key = ["/api/scenes/scene/dress/jobs"], onCompare = vi.fn(), answers: (() => void)[] = [];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity,
    queryFn: () => new Promise((done) => answers.push(() => done({ jobs: [job()], creditsSpent: 0 }))) } } });
  client.setQueryData(key, { jobs: [job({ status: "running", assetKey: null })], creditsSpent: 0 });
  function Studio() { useFinishLink("scene", useSceneJobs("scene").refetch, onCompare); return <Toaster />; }
  render(<QueryClientProvider client={client}><Studio /></QueryClientProvider>);
  // Two events: each one cancels the read before it.
  for (const reads of [1, 2]) {
    await waitFor(() => expect(answers).toHaveLength(reads));
    await act(async () => { void client.invalidateQueries({ queryKey: key }); await new Promise((done) => setTimeout(done)); });
  }
  expect(window.location.search).toBe("?finish=j1");
  await act(async () => answers.at(-1)!());
  await waitFor(() => expect(onCompare.mock.calls).toEqual([["j1"]]));
  expect(window.location.search).toBe("");
  expect(screen.queryByText("Nothing to compare")).toBeNull();
});

it.each([
  ["gone", { data: { jobs: [job({ id: "other" })] }, error: null }, "That finished result is no longer there"],
  ["replaced", { data: { jobs: [job({ supersededBy: "j2" })] }, error: null }, "a newer one replaced it"],
  ["not read", { error: new Error("500: down") }, "could not be read"],
])("the link from Renders says plainly when its result is %s, and opens nothing", async (_, answer, words) => {
  const { onCompare } = follow(answer);
  await waitFor(() => expect(screen.getByTestId("toast-description").textContent).toContain(words));
  expect(window.location.search).toBe("?session=s");
  expect(onCompare).not.toHaveBeenCalled();
});
