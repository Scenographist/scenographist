// #163: the itemised Needs you list, scene-card review status and the owner's
// review section opened by "Open review".
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { queryClient } from "@/lib/queryClient";
import { relativeTime } from "@/lib/relative-time";
import type { DashboardScene, NeedsYou, NeedsYouItem, SceneReviewStatus } from "@shared/schema";
import { NeedsYouList, NeedsYouStrip } from "@/pages/dashboard";
import { SceneCard } from "./scene-card";
import { ShareSheet } from "@/components/review/share-sheet";
import { ReviewSummary } from "@/components/review/review-summary";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  queryClient.clear();
});

const now = Date.parse("2026-12-08T12:00:00Z");
// The issue's fixture, as the API returns it for the first owner.
const items: NeedsYouItem[] = [
  { id: "decision:d1", kind: "decision", text: "Ada approved · Ship it", sceneId: "s3", sceneTitle: "Approved review", at: "2026-12-08T11:55:00Z", target: "studio", href: "/studio/s3" },
  { id: "review:l1", kind: "review", text: "Take 1 is awaiting a decision", sceneId: "s2", sceneTitle: "Pending review", at: "2026-12-08T09:00:00Z", target: "review", href: "/studio/s2?review=1" },
  { id: "job:j1", kind: "failed_job", text: "Job failed · Provider timed out", sceneId: "s1", sceneTitle: "Lobby", at: "2026-12-05T12:00:00Z", target: "queue", href: "/queue?status=failed" },
];

it("relative time reads minutes, hours and days", () => {
  expect(relativeTime("2026-12-08T11:59:30Z", now)).toBe("just now");
  expect(relativeTime("2026-12-08T11:55:00Z", now)).toBe("5 min ago");
  expect(relativeTime("2026-12-08T09:00:00Z", now)).toBe("3 h ago");
  expect(relativeTime("2026-12-07T12:00:00Z", now)).toBe("1 day ago");
  expect(relativeTime("2026-12-05T12:00:00Z", now)).toBe("3 days ago");
  expect(relativeTime("not a date", now)).toBe("—");
});

it("lists each item with its time and the action that opens its destination", () => {
  render(<NeedsYouList items={items} now={now} />);
  const rows = screen.getAllByTestId("needs-item");
  expect(rows).toHaveLength(3);
  expect(rows.map((r) => r.querySelector("p")!.textContent)).toEqual(items.map((i) => i.text));
  expect(rows[0].textContent).toContain("Decision · Approved review · 5 min ago");
  expect(within(rows[0]).getByRole("link", { name: "Open in Studio" }).getAttribute("href")).toBe("/studio/s3");
  expect(within(rows[1]).getByRole("link", { name: "Open review" }).getAttribute("href")).toBe("/studio/s2?review=1");
  expect(within(rows[2]).getByRole("link", { name: "Open queue" }).getAttribute("href")).toBe("/queue?status=failed");
  expect(rows[2].querySelector("time")!.getAttribute("dateTime")).toBe("2026-12-05T12:00:00Z");
});

it("reads 'Nothing waiting on you.' when there are no items, keeping the count tiles", () => {
  const data: NeedsYou = { reviews: { count: 0, scenes: [] }, comments: { count: 0, scenes: [] }, failedJobs: { count: 0, scenes: [] }, decisions: { count: 0, scenes: [] }, items: [] };
  render(<NeedsYouStrip data={data} error={null} />);
  expect(screen.getByTestId("needs-empty").textContent).toBe("Nothing waiting on you.");
  for (const id of ["needs-review", "needs-comments", "needs-jobs", "needs-decisions"]) expect(screen.getByTestId(id)).toBeTruthy();
});

it("shows tiles whose counts match the items, and no list from an older server", () => {
  const data: NeedsYou = {
    reviews: { count: 1, scenes: [{ sceneId: "s2", title: "Pending review", count: 1 }] },
    comments: { count: 0, scenes: [] },
    failedJobs: { count: 1, scenes: [{ sceneId: "s1", title: "Lobby", count: 1 }] },
    decisions: { count: 1, scenes: [{ sceneId: "s3", title: "Approved review", count: 1 }] },
    items,
  };
  const { unmount } = render(<NeedsYouStrip data={data} error={null} />);
  expect(within(screen.getByTestId("needs-decisions")).getByRole("link", { name: "1" }).getAttribute("href")).toBe("/studio/s3");
  expect(screen.getAllByTestId("needs-item")).toHaveLength(3);
  unmount();
  render(<NeedsYouStrip data={{ reviews: null, comments: null, failedJobs: { count: 0, scenes: [] } }} error={null} />);
  expect(screen.queryByTestId("needs-item")).toBeNull();
  expect(screen.queryByTestId("needs-empty")).toBeNull();
  expect(screen.queryByTestId("needs-decisions")).toBeNull();
});

it("caps the list and expands with Show all", () => {
  const many = Array.from({ length: 10 }, (_, i) => ({ ...items[2], id: `job:${i}` }));
  render(<NeedsYouList items={many} now={now} />);
  expect(screen.getAllByTestId("needs-item")).toHaveLength(8);
  fireEvent.click(screen.getByRole("button", { name: "Show all 10" }));
  expect(screen.getAllByTestId("needs-item")).toHaveLength(10);
});

it("says plainly when the server capped a kind, and Show all still lists every item it sent", () => {
  const jobs = Array.from({ length: 50 }, (_, i) => ({ ...items[2], id: `job:${i}` }));
  const data: NeedsYou = {
    reviews: { count: 1, scenes: [{ sceneId: "s2", title: "Pending review", count: 1 }], truncated: false },
    comments: { count: 0, scenes: [], truncated: false },
    failedJobs: { count: 73, scenes: [{ sceneId: "s1", title: "Lobby", count: 73 }], truncated: true },
    decisions: { count: 0, scenes: [], truncated: false },
    items: [items[1], ...jobs],
    itemLimit: 50,
  };
  render(<NeedsYouStrip data={data} error={null} />);
  const notes = screen.getAllByTestId("needs-truncated");
  expect(notes.map((n) => n.textContent)).toEqual(["Only the newest 50 of 73 failed jobs are listed."]);
  expect(within(screen.getByTestId("needs-jobs")).getByRole("link", { name: "73" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show all 51" }));
  expect(screen.getAllByTestId("needs-item")).toHaveLength(51);
  cleanup();
  render(<NeedsYouStrip data={{ ...data, failedJobs: { count: 50, scenes: [{ sceneId: "s1", title: "Lobby", count: 50 }], truncated: false } }} error={null} />);
  expect(screen.queryByTestId("needs-truncated")).toBeNull();
});

const card = (review: SceneReviewStatus | undefined): DashboardScene => ({
  id: "s1", projectId: "p1", title: "Lobby", discipline: "stage", footprint: { width: 10, depth: 8, height: 6 }, objectCount: 1,
  latestTake: "Take 1", stage: "blockout", latestReview: null, handoffFormats: [], updatedAt: "", review,
});
const status = (over: Partial<SceneReviewStatus>): SceneReviewStatus => ({
  state: "no_link", decision: null, decidedBy: null, decidedAt: null, note: null, openPins: 0, outOfDatePins: 0, ...over,
});

it("a scene with no link reads No review link and offers only Share a take", () => {
  render(<SceneCard scene={card(status({}))} />);
  const el = screen.getByTestId("scene-card-s1");
  expect(within(el).getByTestId("review-state").textContent).toBe("No review link");
  expect(within(el).queryByRole("link", { name: "Open review" })).toBeNull();
  expect(within(el).getByRole("link", { name: "Share a take" }).getAttribute("href")).toBe("/studio/s1?share=1");
  expect(within(el).getByRole("link", { name: "Lobby" }).getAttribute("href")).toBe("/studio/s1");
});

it("names the latest take once, whatever it is called", () => {
  const text = (latestTake: string | null) => {
    cleanup();
    render(<SceneCard scene={{ ...card(undefined), latestTake }} />);
    return screen.getByTestId("scene-card-s1").textContent;
  };
  expect(text("Take 1")).toContain("1 object · Take 1");
  expect(text("Take 1")).not.toMatch(/take Take/);
  expect(text("Night look")).toContain("1 object · take Night look");
  expect(text(null)).toContain("1 object · take —");
});

it("a live undecided link reads In review with pin counts and Open review", () => {
  render(<SceneCard scene={card(status({ state: "in_review", openPins: 3, outOfDatePins: 1 }))} />);
  const el = screen.getByTestId("scene-card-s1");
  expect(within(el).getByTestId("review-status").textContent).toContain("Review · In review · 3 open pins · 1 out of date");
  expect(within(el).getByRole("link", { name: "Open review" }).getAttribute("href")).toBe("/studio/s1?review=1");
});

it("a decided scene shows the decider, decision time and note", () => {
  const decidedAt = new Date(Date.now() - 2 * 3600_000).toISOString();
  render(<SceneCard scene={card(status({ state: "decided", decision: "changes_requested", decidedBy: "Ada", decidedAt, note: "Lower the truss" }))} />);
  const el = screen.getByTestId("scene-card-s1");
  expect(within(el).getByTestId("review-state").textContent).toBe("Changes requested");
  expect(within(el).getByTestId("review-decision").textContent).toBe("Changes requested by Ada · 2 h ago · “Lower the truss”");
});

it("without review status the whole card stays the Studio link", () => {
  render(<SceneCard scene={card(undefined)} />);
  expect(screen.getByTestId("scene-card-s1").closest("a")!.getAttribute("href")).toBe("/studio/s1");
  expect(screen.queryByTestId("review-status")).toBeNull();
});

it("Open review shows the owner's decisions and open pins in the share sheet", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const body = url.endsWith("/review")
        ? {
            decisions: [{ id: "d1", linkId: "l1", decision: "changes_requested", note: "Lower it", reviewerName: "Ada", createdAt: "2026-12-02 10:00:00" }],
            threads: [
              { id: "c1", linkId: "l1", pinNumber: 1, objectId: "a", anchor: null, authorName: "Bo", body: "Too high", resolvedAt: null, createdAt: "2026-12-02 09:00:00", outOfDate: true, replies: [], takeName: "Take 1" },
              { id: "c2", linkId: "l1", pinNumber: 2, objectId: null, anchor: null, authorName: "Bo", body: "Done", resolvedAt: "2026-12-02 11:00:00", createdAt: "2026-12-02 09:00:00", outOfDate: false, replies: [], takeName: "Take 1" },
            ],
          }
        : url.endsWith("/takes")
          ? { takes: [], settings: {} }
          : [];
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    }),
  );
  render(
    <QueryClientProvider client={queryClient}>
      <ShareSheet open onOpenChange={() => {}} sceneId="s1" showReview focusReview />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.getByTestId("review-pin-counts").textContent).toBe("1 open · 1 out of date · 1 resolved"));
  expect(screen.getByTestId("review-decision").textContent).toContain("Changes requested · Ada");
  expect(screen.getByText("Lower it")).toBeTruthy();
  const threads = screen.getAllByTestId("review-thread");
  expect(threads).toHaveLength(1);
  expect(threads[0].textContent).toContain("Pin 1 · Bo: Too high");
  expect(threads[0].textContent).toContain("Out of date");
  await waitFor(() => expect(document.activeElement?.id).toBe("owner-review-title"));
});

it("the owner's Review section refetches each time it opens, not the first open's decisions", async () => {
  let reviewer = "Ada";
  const fetchMock = vi.fn(async () =>
    new Response(
      JSON.stringify({ decisions: [{ id: `d-${reviewer}`, decision: "approved", note: null, reviewerName: reviewer, createdAt: "2026-12-02 10:00:00" }], threads: [] }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ),
  );
  vi.stubGlobal("fetch", fetchMock);
  const mount = () =>
    render(
      <QueryClientProvider client={queryClient}>
        <ReviewSummary sceneId="s1" />
      </QueryClientProvider>,
    );
  const first = mount();
  await waitFor(() => expect(screen.getByTestId("review-decision").textContent).toContain("Approved · Ada"));
  first.unmount();
  reviewer = "Bo";
  mount();
  await waitFor(() => expect(screen.getByTestId("review-decision").textContent).toContain("Approved · Bo"));
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it("counts proposals waiting for approval and links to their scene (#1094)", () => {
  const one = { count: 1, scenes: [{ sceneId: "s1", title: "Hall", count: 1 }] };
  render(<NeedsYouStrip error={null} data={{ reviews: null, comments: null, failedJobs: { count: 0, scenes: [] }, proposals: one, items: [
    { id: "proposal:p1", kind: "proposal", text: "A change from blender needs approval · 20 credits", sceneId: "s1", sceneTitle: "Hall", at: "2026-12-02T09:00:00Z", target: "studio", href: "/studio/s1" },
  ] }} />);
  expect(within(screen.getByTestId("needs-proposals")).getByRole("link", { name: "1" }).getAttribute("href")).toBe("/studio/s1");
  expect(screen.getByTestId("needs-item").textContent).toContain("Proposal · Hall");
});
