import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene, SceneLog, SceneOp } from "@shared/scene";
import type { Take } from "@shared/takes";
import { getQueryFn } from "@/lib/queryClient";
import { SceneHistoryList, historyRows } from "./scene-history";

const scene = { id: "scene", objects: [{ id: "bench", name: "Bench 1" }] } as unknown as Scene;
const take = (number: number, sceneRevision: number) => ({ id: `t${number}`, number, sceneRevision }) as Take;
const mark = (id: string): SceneOp => ({ type: "set scene setting", key: "takes", value: { currentTakeId: id, approvedTakeId: null } });
const move = (id = "bench"): SceneOp => ({ type: "move", id, position: { x: 0, y: 0, z: 0 } });
const entry = (revision: number, ops: SceneOp[], more = {}) =>
  ({ revision, ops, source: "http", userId: "u", time: "2026-12-23T10:00:00Z", provenance: {}, ...more }) as unknown as SceneLog;
const takes = [take(1, 1), take(2, 3)];

it("leaves out the take marks, and names a take only where the revisions match", () => {
  const rows = historyRows([
    entry(1, [move()]), entry(2, [mark("t1")], { source: "takes" }), entry(3, [move()]), entry(4, [mark("t2")], { source: "takes" }),
    entry(5, [move()], { source: "takes", snapshotRequired: true }), entry(6, [mark("t1")], { source: "takes" }), entry(7, [move()]),
  ], scene, takes);
  expect(rows.map((r) => [r.revision, r.what, r.tool, r.take])).toEqual([
    [7, "Moved Bench 1", "Studio", undefined],
    [5, "Restored Take 1", "Takes", undefined],
    [3, "Moved Bench 1", "Studio", 2],
    [1, "Moved Bench 1", "Studio", 1],
  ]);
});
it("names a restore without its mark, an object that is gone, a long batch and an unknown tool truthfully", () => {
  const rows = historyRows([
    entry(4, [], { source: "takes", snapshotRequired: true }),
    entry(5, [move("gone")], { source: "image-layout:job-1" }),
    entry(6, [move(), move(), move(), move(), move()], { source: "later-tool" }),
    entry(7, [], { source: "replace", snapshotRequired: true }),
  ], scene, takes);
  expect(rows.map((r) => [r.what, r.tool])).toEqual([
    ["Replaced the scene's size or settings", "Whole scene"],
    ["Moved Bench 1, moved Bench 1, moved Bench 1 and 2 more", "later-tool"],
    ["Moved an object that is no longer in the scene", "Image layout"],
    ["Restored a take", "Takes"],
  ]);
});
it("puts a take saved at a left-out mark beside the change before it, with its own revision", () => {
  const branched = [entry(4, [mark("t2")], { source: "takes" }), entry(5, [move()], { source: "takes", snapshotRequired: true }), entry(6, [mark("t1")], { source: "takes" }), entry(7, [mark("t5")], { source: "takes" }), entry(8, [move()])];
  expect(historyRows(branched, scene, [...takes, take(5, 6)]).map((r) => [r.revision, r.what, r.take, r.later])).toEqual([
    [8, "Moved Bench 1", undefined, []],
    [5, "Restored Take 1", undefined, [{ number: 5, revision: 6 }]],
  ]);
  // Not beside a change that has gone from the record since.
  expect(historyRows([entry(3, [move()]), entry(6, [mark("t1")], { source: "takes" })], scene, [take(5, 6)])[0].later).toEqual([]);
});
it("does not name a restored take when the mark after it is another action's", () => {
  const restore = entry(5, [], { source: "takes", snapshotRequired: true }), before = entry(4, [mark("t2")], { source: "takes" });
  const approve: SceneOp = { type: "set scene setting", key: "takes", value: { currentTakeId: "t2", approvedTakeId: "t1" } };
  const what = (...log: SceneLog[]) => historyRows(log, scene, [...takes, take(3, 5)])[0].what;
  expect(what(before, restore, entry(6, [approve], { source: "takes" }))).toBe("Restored a take");
  // Take 3 was saved from the restored scene.
  expect(what(before, restore, entry(6, [mark("t3")], { source: "takes" }))).toBe("Restored a take");
  // Without the marks before it, the record cannot say.
  expect(what(restore, entry(6, [mark("t1")], { source: "takes" }))).toBe("Restored a take");
  // Its own current take, to drop later edits.
  expect(what(before, restore, entry(6, [mark("t2")], { source: "takes" }))).toBe("Restored Take 2");
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const show = (reply: () => Response) => {
  vi.stubGlobal("fetch", vi.fn(async () => reply()));
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  render(<QueryClientProvider client={client}><SceneHistoryList scene={scene} takes={takes} /></QueryClientProvider>);
  return client;
};
it("says the limit, where the kept list starts, and shows the rest on request", async () => {
  show(() => Response.json(Array.from({ length: 30 }, (_, i) => entry(i + 41, [move()]))));
  expect(await screen.findByText(/last 100 saved changes at most.*Older changes are not kept: this list starts at revision 41/)).toBeTruthy();
  expect(screen.getAllByRole("rowheader")).toHaveLength(20);
  fireEvent.click(screen.getByRole("button", { name: "Show all 30 changes" }));
  expect(screen.getAllByRole("rowheader")).toHaveLength(30);
});
it("a failed read says why and can be retried; a failed second read keeps the list", async () => {
  let ok = false;
  const client = show(() => (ok ? Response.json([entry(1, [move()])]) : Response.json({ error: "Busy" }, { status: 503 })));
  expect((await screen.findByRole("alert")).textContent).toContain("The history could not be read: Busy");
  ok = true;
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("Saved as Take 1")).toBeTruthy();
  ok = false;
  await client.refetchQueries();
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("may be out of date"));
  expect(screen.getByText("Saved as Take 1")).toBeTruthy();
});
