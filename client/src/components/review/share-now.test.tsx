import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import { getQueryFn } from "@/lib/queryClient";
import { ShareSheet } from "./share-sheet";

// Synthetic fixtures only (#10, #19): the open scene has moved on from Take 2.
let n = 0;
const at = (sceneId: string, width: number, revision: number, currentTakeId = "take-2") =>
  ({ id: sceneId, projectId: "p", title: "Gallery A", discipline: "stage", revision, settings: { takes: { currentTakeId } }, bounds: { width, depth: 8, height: 6 }, objects: [] }) as unknown as Scene;
const calm = { pending: false, unsaved: null, refused: null, conflict: null, connection: "live" };

function setup({ width = 10, currentTakeId = "take-2", ...props }: { width?: number; currentTakeId?: string } & Partial<Parameters<typeof ShareSheet>[0]> = {}) {
  // Each test has its own scene: an unanswered link is remembered by scene.
  const live = at(`scene-${++n}`, width, 9, currentTakeId);
  const row = (number: number) => ({ id: `take-${number}`, sceneId: live.id, number, name: `Take ${number}`, sceneRevision: number * 2, createdAt: "2026-12-04T10:00:00Z", current: `take-${number}` === currentTakeId });
  const takes = [row(1), row(2)];
  const snapshots: Record<string, Scene> = { "take-1": at(live.id, 5, 2), "take-2": at(live.id, 7, 4) };
  const server = { saves: 0, links: new Map<string, string>(), posts: [] as { body: { takeId?: string }; key: string }[], take: "ok" as "ok" | "lost" | "refused", link: "ok" as "ok" | "lost" | "refused", stored: live };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/takes") && init?.method === "POST") {
      server.saves++;
      if (server.take === "refused") return Response.json({ error: "Too many objects" }, { status: 422 });
      takes.push({ ...row(takes.length + 1), sceneRevision: server.stored.revision });
      snapshots[takes.at(-1)!.id] = server.stored;
      if (server.take === "lost") throw new TypeError("Failed to fetch");
      return Response.json(takes.at(-1), { status: 201 });
    }
    if (url.endsWith("/takes")) return Response.json({ takes });
    const take = takes.find((t) => url === `/api/takes/${t.id}`);
    if (take) return Response.json({ ...take, snapshot: snapshots[take.id] });
    if (url === `/api/scenes/${live.id}`) return Response.json(server.stored);
    if (url.endsWith("/review-links") && init?.method === "POST") {
      const key = new Headers(init.headers).get("Idempotency-Key")!, body = JSON.parse(init.body as string);
      server.posts.push({ body, key });
      if (server.link === "refused") return Response.json({ error: "Too many links" }, { status: 429 });
      const request = key + init.body, path = server.links.get(request) ?? `/review/r${server.links.size + 1}`;
      server.links.set(request, path);
      if (server.link === "lost") throw new TypeError("Failed to fetch");
      return Response.json({ path }, { status: 201 });
    }
    return Response.json([]);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false, staleTime: Infinity } } });
  const sheet = (more: Partial<Parameters<typeof ShareSheet>[0]> = {}) => (
    <QueryClientProvider client={client}>
      <ShareSheet open onOpenChange={() => {}} sceneId={live.id} live={live} saving={calm} {...props} {...more} />
    </QueryClientProvider>
  );
  const { rerender } = render(sheet());
  return { server, show: (more: Partial<Parameters<typeof ShareSheet>[0]>) => rerender(sheet(more)) };
}
const create = () => screen.getByTestId<HTMLButtonElement>("share-create");
const says = (text: string) => waitFor(() => { expect(create().textContent).toBe(text); expect(create().disabled).toBe(false); });
const entries = async () => {
  fireEvent.keyDown(screen.getByTestId("share-take"), { key: "Enter" });
  return (await screen.findAllByRole("option")).map((o) => o.textContent);
};
const pick = async (name: RegExp) => { await entries(); fireEvent.keyDown(screen.getByRole("option", { name }), { key: "Enter" }); };
const NOW = "The scene as it is now · saves Take 3";

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn(async () => {}) } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("says that newer changes are left out, and shares the scene as it is now as the next take", async () => {
  const { server } = setup();
  await says("Create link");
  expect((await screen.findByTestId("share-left-out")).textContent).toBe("Your newer changes are not in this link.");
  await pick(/^The scene as it is now/);
  expect(screen.getByTestId("share-take").textContent).toBe(NOW);
  expect(screen.queryByTestId("share-left-out")).toBeNull();
  expect(screen.getByTestId("share-now-note").textContent).toBe("People with the link see the scene as it is now, kept as Take 3. Later edits are not in it.");
  expect(create().textContent).toBe("Save Take 3 and create its link");
  expect(server.saves).toBe(0);
  fireEvent.click(create());
  expect(await screen.findByLabelText("Created review link")).toHaveProperty("value", `${location.origin}/review/r1`);
  expect(server.saves).toBe(1);
  expect(server.posts.map((p) => p.body.takeId)).toEqual(["take-3"]);
  await waitFor(() => expect(screen.getByTestId("share-take").textContent).toContain("Take 3 ·"));
});

it("does not offer the scene as it is now when the current take already holds it", async () => {
  setup({ width: 7 });
  await says("Create link");
  expect((await entries()).join()).not.toContain("as it is now");
  fireEvent.keyDown(screen.getByRole("option", { name: /^Take 1/ }), { key: "Enter" });
  // The current take is newer than the chosen one, and holds what the link leaves out.
  expect(await screen.findByTestId("share-left-out")).toBeTruthy();
  expect((await entries()).join()).not.toContain("as it is now");
});

it("does not offer it, or warn, when the chosen take is the one that already holds the scene", async () => {
  setup({ width: 5 });
  await says("Create link");
  await screen.findByTestId("share-left-out");
  await pick(/^Take 1/);
  await waitFor(() => expect(screen.queryByTestId("share-left-out")).toBeNull());
  expect((await entries()).join()).not.toContain("as it is now");
});

it("does not call an older scene newer: a restored take is not newer than the latest one", async () => {
  setup({ width: 5, currentTakeId: "take-1", startOn: "take-2" });
  await says("Create link");
  expect(screen.getByTestId("share-take").textContent).toContain("Take 2");
  await entries();
  expect(screen.queryByTestId("share-left-out")).toBeNull();
});

it("shares the take it saved when the link failed, and saves no second one", async () => {
  const { server } = setup({ startOn: null });
  await says("Save Take 3 and create its link");
  server.link = "refused";
  fireEvent.click(create());
  expect((await screen.findByRole("alert")).textContent).toBe("Take 3 is saved. Too many links.");
  expect(create().textContent).toBe("Retry");
  server.link = "ok";
  fireEvent.click(create());
  await screen.findByLabelText("Created review link");
  expect(server.saves).toBe(1);
  expect(server.posts.map((p) => p.body.takeId)).toEqual(["take-3", "take-3"]);
});

it("makes neither a second take nor a second link after lost answers, also from a reopened sheet", async () => {
  const { server, show } = setup({ startOn: null });
  await says("Save Take 3 and create its link");
  server.take = server.link = "lost";
  fireEvent.click(create());
  expect((await screen.findByRole("alert")).textContent).toBe("Take 3 is saved. Scenographist could not be reached. Check your connection. If the link was made, trying again gives you that one.");
  server.link = "ok";
  show({ open: false });
  show({ open: true, startOn: "take-3" });
  await says("Create link");
  fireEvent.click(create());
  expect(await screen.findByLabelText("Created review link")).toHaveProperty("value", `${location.origin}/review/r1`);
  expect(server.saves).toBe(1);
  expect(server.links.size).toBe(1);
  // Answered: asking once more is a new link.
  fireEvent.click(create());
  await waitFor(() => expect(server.links.size).toBe(2));
});

it("makes no link when the take is refused", async () => {
  const { server } = setup({ startOn: null });
  await says("Save Take 3 and create its link");
  server.take = "refused";
  fireEvent.click(create());
  expect((await screen.findByRole("alert")).textContent).toBe("No link was made. Too many objects.");
  expect(server.posts).toEqual([]);
});

it("makes no link nobody can see when the sheet closes while the take is saved", async () => {
  const { server, show } = setup({ startOn: null });
  await says("Save Take 3 and create its link");
  fireEvent.click(create());
  show({ open: false });
  await waitFor(() => expect(server.saves).toBe(1));
  await new Promise((done) => setTimeout(done, 20));
  expect(server.posts).toEqual([]);
});

it.each([
  ["saving", { pending: true }, "still being saved"],
  ["unsaved", { unsaved: "server" }, "not saved yet"],
  ["refused", { refused: {} }, "not accepted"],
  ["in conflict", { conflict: {} }, "waits for your choice"],
  ["offline", { connection: "reconnecting" }, "connection to Scenographist is lost"],
])("holds the scene as it is now while an edit is %s, and still shares a saved take", async (_name, state, reason) => {
  const { server, show } = setup({ startOn: null, saving: { ...calm, ...state } });
  await says("Save Take 3 and create its link");
  expect(create().getAttribute("aria-disabled")).toBe("true");
  expect(document.getElementById(create().getAttribute("aria-describedby")!)!.textContent).toContain(reason);
  fireEvent.click(create());
  await pick(/^Take 2/);
  await says("Create link");
  expect(create().getAttribute("aria-disabled")).toBeNull();
  await entries();
  expect(screen.getByRole("option", { name: NOW }).getAttribute("aria-disabled")).toBe("true");
  expect(server.saves).toBe(0);
  show({ startOn: null, saving: calm });
  expect(screen.queryByTestId("share-held")).toBeNull();
});

it("is not offered for a comment on a saved object, or without an open scene", async () => {
  const { show } = setup({ commentObjectId: "plinth", onExport: () => {} });
  await waitFor(() => expect(screen.getByTestId("share-take").textContent).toContain("Take 2"));
  expect((await entries()).join()).not.toContain("as it is now");
  expect(screen.queryByTestId("share-left-out")).toBeNull();
  expect(screen.queryByTestId("share-to-export")).toBeNull();
  show({ commentObjectId: undefined, live: undefined, saving: undefined });
  expect(screen.getAllByRole("option").map((o) => o.textContent).join()).not.toContain("as it is now");
  expect(screen.queryByTestId("share-left-out")).toBeNull();
});

it("hands the chosen take, or the open scene, to Export once it has closed", async () => {
  const onExport = vi.fn(), onOpenChange = vi.fn();
  const { show } = setup({ onExport, onOpenChange });
  await says("Create link");
  await pick(/^Take 1/);
  fireEvent.click(screen.getByTestId("share-to-export"));
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(onExport).not.toHaveBeenCalled();
  show({ open: false });
  await waitFor(() => expect(onExport).toHaveBeenCalledWith("take-1"));
  show({ startOn: null });
  await says("Save Take 3 and create its link");
  fireEvent.click(screen.getByTestId("share-to-export"));
  show({ open: false });
  await waitFor(() => expect(onExport).toHaveBeenLastCalledWith(null));
  // Closed without that button, nothing opens.
  show({ open: true }); show({ open: false });
  await new Promise((done) => setTimeout(done, 20));
  expect(onExport).toHaveBeenCalledTimes(2);
});
