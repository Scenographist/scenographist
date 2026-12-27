import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { getQueryFn } from "@/lib/queryClient";
import { CommandPalette } from "@/components/command-palette";
import { Toaster } from "@/components/ui/toaster";
import RenderQueue from "@/pages/render-queue";
import type { JobChild, JobTree } from "@shared/schema";
import { chargeWords, kindWords, percent, reasonWords, type ListedJob } from "./job-words";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});
// cmdk measures its list; jsdom has neither API.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};
const NONE = { state: "none", credits: null, reason: null } as const;
const job = (over: Partial<JobChild>): JobChild => ({
  id: "job-1", kind: "object", objectId: "o", objectName: "Plinth", provider: "meshy", quality: "draft", status: "queued", progress: null,
  durationMs: null, cost: 2, charge: NONE, retryCost: null, superseded: false, supersededBy: null, error: null,
  createdAt: "2026-12-04T12:00:00Z", triangleCount: null, ...over,
});
const listed = (over: Partial<ListedJob>): ListedJob => ({
  id: "done-1", mode: "Dress", kind: "object", status: "succeeded", url: "/api/assets/a.glb", charge: NONE, createdAt: "2026-12-04T12:00:00Z", sceneId: "s1", sceneTitle: "Gallery A", ...over,
});
const tree = (jobs: JobChild[], over: Partial<JobTree> = {}): JobTree => ({
  available: true, active: false, nextCursor: null,
  scenes: jobs.length ? [{ sceneId: "s1", title: "Gallery A", summary: { objectsDone: 0, objectsTotal: 1, credits: 2, elapsedMs: 0, progress: 0 }, jobs }] : [],
  ...over,
});
let posts: { url: string; body: { confirm?: { credits: number; operationId: string } & Record<string, { credits: number; operationId: string }> } }[];
function open(data: { tree: JobTree | (() => JobTree | Response); list?: ListedJob[] | (() => ListedJob[] | Response); post?: () => Response }) {
  posts = [];
  const value = (v: unknown) => (typeof v === "function" ? v() : v);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      posts.push({ url, body: JSON.parse(String(init.body)) });
      return data.post!();
    }
    const body = url.startsWith("/api/jobs/tree") ? value(data.tree) : url === "/api/generate/jobs" ? value(data.list ?? []) : null;
    return body instanceof Response ? body : new Response(JSON.stringify(body), { status: body ? 200 : 404 });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false, staleTime: Infinity } } });
  render(<QueryClientProvider client={client}><CommandPalette /><RenderQueue /><Toaster /></QueryClientProvider>);
}
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

it("says only what the charge record proves", () => {
  expect(chargeWords(undefined)).toBe("Charge not recorded");
  expect(chargeWords(NONE)).toBe("Charge not recorded");
  expect(chargeWords({ state: "settled", credits: 20, reason: null })).toBe("20 credits charged");
  expect(chargeWords({ state: "reserved", credits: 1, reason: null })).toBe("1 credit held");
  expect(chargeWords({ state: "reserved", credits: 5, reason: "The provider's records decide this charge." })).toBe("5 credits held. The provider's records decide this charge.");
  expect(chargeWords({ state: "released", credits: 0, reason: "There was no usable result. Not charged." })).toBe("There was no usable result. Not charged.");
});

it("uses plain names, also for jobs from before kinds were stored, and reads both ways progress is stored", () => {
  expect([{ kind: "object" }, { kind: "image" }, { kind: "prompt", mode: "3D" }, { kind: "unheard-of" }].map(kindWords)).toEqual(["3D object", "Picture", "3D object", "Job"]);
  expect([percent(null), percent(0.4), percent(60)]).toEqual([null, 40, 60]);
  expect(reasonWords(job({ status: "failed" }))).toBe("Why it failed: no reason was recorded.");
  expect(reasonWords(job({ status: "failed", reconciliationRequired: true }))).toMatch(/cannot be tried again/);
});

it("lists what is not finished with its reason, charge and actions, and leaves cancelled and replaced jobs to the details", async () => {
  open({ list: [listed({})], tree: tree([
    job({ id: "f", status: "failed", error: "Timed out", retryCost: 20 }),
    job({ id: "r", objectName: "Bench", status: "running", progress: 0.6, charge: { state: "reserved", credits: 20, reason: null } }),
    job({ id: "b", objectName: "Lamp", status: "blocked", reason: "Provider off." }),
    job({ id: "c", objectName: "Desk", status: "cancelled" }),
    job({ id: "l", objectName: "Split", status: "failed", error: "Cancelled" }),
    job({ id: "s", objectName: "Old", status: "failed", superseded: true, supersededBy: "f" }),
    job({ id: "p", kind: "image", objectName: null, status: "failed", error: "No image was made" }),
  ]) });
  const rows = await screen.findAllByTestId("not-finished-row");
  expect(rows).toHaveLength(4);
  const row = (name: string) => within(rows.find((r) => r.textContent!.includes(name))!);
  expect(row("Plinth").getByText("Why it failed: Timed out")).toBeTruthy();
  expect(row("Plinth").getByText("Charge not recorded")).toBeTruthy();
  expect(row("Plinth").getByRole("button", { name: "Try again · estimate 20 credits: Plinth · 3D object" })).toBeTruthy();
  expect(row("Plinth").queryByRole("button", { name: /^Cancel/ })).toBeNull();
  expect(row("Bench").getByText("60% done")).toBeTruthy();
  expect(row("Bench").getByText("20 credits held")).toBeTruthy();
  expect(row("Bench").getByRole("button", { name: /^Cancel/ })).toBeTruthy();
  for (const name of ["Lamp", "Picture"]) expect(row(name).queryByRole("button", { name: /^(Try again|Cancel)/ })).toBeNull();
  expect(screen.getByRole("heading", { name: "Not finished · 4" })).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/not charged/i);
});

it("gives no count when older scenes are on later pages", async () => {
  open({ list: [listed({})], tree: tree([job({})], { nextCursor: "20" }) });
  expect(await screen.findByRole("heading", { name: "Not finished" })).toBeTruthy();
  expect(screen.getByText(/most recent scenes/)).toBeTruthy();
});

it("shows finished results from the newest 50, a picture only for a picture, and filters them", async () => {
  open({ tree: tree([job({ id: "done-1", status: "succeeded" })]), list: [
    listed({ charge: { state: "settled", credits: 20, reason: null } }),
    listed({ id: "done-2", kind: "image", url: "/api/assets/p.png", sceneId: null, sceneTitle: null }),
    listed({ id: "bad", status: "failed" }),
  ] });
  expect(await screen.findAllByTestId("finished-card")).toHaveLength(2);
  expect(screen.getByText("From your newest 50 jobs")).toBeTruthy();
  expect(screen.getAllByRole("img").map((i) => i.getAttribute("src"))).toEqual(["/api/assets/p.png"]);
  expect(screen.getByText(/^20 credits charged/)).toBeTruthy();
  expect(await screen.findByRole("heading", { name: "Plinth · 3D object" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Pictures" }));
  expect(screen.getAllByTestId("finished-card")).toHaveLength(1);
  expect(screen.queryByRole("link", { name: /^Open its scene/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "3D objects" }));
  expect(screen.getByRole("link", { name: "Open its scene: Plinth · 3D object" }).getAttribute("href")).toBe("/studio/s1");
});

it("shows the empty state only when both lists were read and are empty", async () => {
  open({ tree: tree([]) });
  expect(await screen.findByRole("heading", { name: "No renders yet" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Open your scenes" }).getAttribute("href")).toBe("/dashboard");
  cleanup();
  open({ tree: tree([]), list: () => answer(500, { error: "down" }) });
  expect(await screen.findByText("The finished list could not be loaded.")).toBeTruthy();
  expect(screen.queryByText("No renders yet")).toBeNull();
});

it("keeps the queue tools and their keys closed until asked for, or until the address has a status", async () => {
  open({ tree: tree([job({})]) });
  await screen.findAllByTestId("not-finished-row");
  fireEvent.keyDown(window, { key: "t" });
  fireEvent.click(screen.getByRole("button", { name: "All job details" }));
  expect(screen.getByRole("button", { name: "Tree" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.keyDown(window, { key: "t" });
  expect(screen.getByRole("button", { name: "Flat table" }).getAttribute("aria-pressed")).toBe("true");
  cleanup();
  window.history.replaceState({}, "", "/queue?status=failed");
  open({ tree: tree([]) });
  expect((screen.getByLabelText("Filter by status") as HTMLSelectElement).value).toBe("failed");
});

const failed = tree([job({ status: "failed", error: "Timed out", retryCost: 20 })]);
async function tryAgain() {
  fireEvent.click(await screen.findByRole("button", { name: /^Try again/ }));
  return within(await screen.findByRole("alertdialog"));
}

it("Try again asks first, sends the price shown, and repeats the id only when no answer came", async () => {
  const answers = [() => { throw new TypeError("Failed to fetch"); }, () => answer(402, { error: "Not enough credits." }), () => answer(202, { id: "n" })];
  open({ tree: failed, post: () => answers.shift()!() });
  for (let press = 1; press <= 3; press++) {
    const dialog = await tryAgain();
    expect(dialog.getByText("Estimate · 20 credits")).toBeTruthy();
    expect(posts).toHaveLength(press - 1);
    fireEvent.click(dialog.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(posts).toHaveLength(press));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  }
  expect(posts.map((p) => p.url)).toEqual(Array(3).fill("/api/jobs/job-1/retry"));
  const [a, b, c] = posts.map((p) => p.body.confirm!);
  expect([a.credits, b.credits, c.credits]).toEqual([20, 20, 20]);
  expect(b.operationId).toBe(a.operationId);
  expect(c.operationId).not.toBe(b.operationId);
});

it("asks again with the new price when it changed, and starts nothing by itself", async () => {
  const answers = [answer(409, { error: "The price changed.", details: { reason: "price_changed", credits: 30 } }), answer(202, { id: "n" })];
  open({ tree: failed, post: () => answers.shift()! });
  fireEvent.click((await tryAgain()).getByRole("button", { name: "Retry" }));
  await screen.findByText("Estimate · 30 credits");
  expect(screen.getByText("The price is now the one below. Nothing was sent or charged.")).toBeTruthy();
  expect(posts).toHaveLength(1);
  fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(posts.map((p) => p.body.confirm!.credits)).toEqual([20, 30]));
});

it("shows the server's sentence when a retry is refused", async () => {
  open({ tree: failed, post: () => answer(503, { error: "This has no approved price yet. Nothing was sent or charged.", details: { reason: "price_missing" } }) });
  fireEvent.click((await tryAgain()).getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("This has no approved price yet. Nothing was sent or charged.")).toBeTruthy();
});

it("a scene's Retry all failed confirms the price of each job shown", async () => {
  open({ tree: tree([job({ id: "x", status: "failed", retryCost: 5 }), job({ id: "y", status: "failed", retryCost: null })]), post: () => answer(200, { retried: ["x", "y"], jobs: [], skipped: [] }) });
  fireEvent.click(screen.getByRole("button", { name: "All job details" }));
  fireEvent.click(await screen.findByRole("button", { name: "Retry all failed" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toEqual({ url: "/api/scenes/s1/jobs/retry-failed", body: { confirm: { x: { credits: 5, operationId: expect.any(String) } } } });
});

it("reads the finished list again when a running job ends", async () => {
  let ended = false;
  open({
    tree: () => tree([job({ status: ended ? "succeeded" : "running" })], { active: !ended }),
    list: () => (ended ? [listed({ id: "job-1" })] : [listed({ id: "job-1", status: "running" })]),
  });
  expect(await screen.findByText("Nothing has finished among your newest 50 jobs.")).toBeTruthy();
  ended = true;
  expect(await screen.findByTestId("finished-card", {}, { timeout: 5000 })).toBeTruthy();
  expect(screen.getByText("Nothing is waiting, running or failed.")).toBeTruthy();
});
