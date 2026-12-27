import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { queryClient } from "@/lib/queryClient";
import { CreditsView } from "./credits";

const item = { userId: "person-1", jobId: "image:synthetic-1", capability: "generation.image", reserved: 3_000_000, since: "2026-12-25T10:00:00.000Z" };
type Reply = () => Response | Promise<Response>;
const posts: unknown[] = [];
const asked: string[] = [];
function open(list: unknown, settle: Reply = () => Response.json({}), status = 200) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method !== "POST") {
      asked.push(url);
      return Response.json(typeof list === "function" ? list(url) : list, { status });
    }
    posts.push(JSON.parse(String(init.body)));
    return settle();
  }));
  const onDenied = vi.fn();
  render(<QueryClientProvider client={queryClient}><CreditsView onDenied={onDenied} /></QueryClientProvider>);
  return onDenied;
}
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const fill = async (label: RegExp) => {
  fireEvent.click(await screen.findByRole("radio", { name: label }));
  fireEvent.change(screen.getByLabelText("What you checked, and where"), { target: { value: " Provider log for that hour " } });
};
afterEach(() => { cleanup(); queryClient.clear(); posts.length = 0; asked.length = 0; vi.unstubAllGlobals(); });

it.each([
  [/never ran/, "not-run", /not charged and gets 3 credits back\. This does not count/],
  [/did not get/, "made-not-delivered", /not charged and gets 3 credits back\. This still counts/],
  [/has the result/, "delivered", /is charged 3 credits/],
] as const)("says what %s does before sending it once", async (label, outcome, effect) => {
  open({ count: 1, items: [item] }, () => Response.json({ settled: { ...item, outcome, charged: outcome === "delivered" ? 3_000_000 : 0, released: outcome === "delivered" ? 0 : 3_000_000 } }));
  await fill(label);
  fireEvent.click(button("Settle"));
  expect(screen.getByTestId("held-credit-effect").textContent).toMatch(effect);
  expect(posts).toEqual([]);
  const confirm = button("Confirm settlement");
  fireEvent.click(confirm); fireEvent.click(confirm);
  const done = await screen.findByTestId("held-credit-done");
  expect(done.textContent).toContain(outcome === "delivered" ? "Charged: 3 credits. Returned: 0 credits" : "Charged: 0 credits. Returned: 3 credits");
  expect(document.activeElement).toBe(done);
  expect(posts).toEqual([{ userId: "person-1", jobId: "image:synthetic-1", outcome, evidence: "Provider log for that hour" }]);
  expect(screen.queryByRole("radio")).toBeNull();
});

it("says when the result was made but is not in the scene, and only then", async () => {
  open({ count: 2, items: [item, { ...item, jobId: "job-2", capability: "generation.world.worldlabs", notPlaced: true }] });
  await screen.findAllByTestId("held-credit");
  const [said] = screen.getAllByTestId("held-credit-not-placed");
  expect(screen.getAllByTestId("held-credit-not-placed")).toHaveLength(1);
  expect(said.textContent).toMatch(/could not be put in the scene/);
  expect(said.closest("li")!.textContent).toContain("job-2");
});

it("shows the day on which the credits go back, or that the days are not counted, and only for such a result", async () => {
  open({ count: 4, items: [item, { ...item, jobId: "job-2", notPlaced: true, returnsAt: "2027-01-03T10:00:00.000Z", returnPaused: false },
    { ...item, jobId: "job-3", notPlaced: true, returnsAt: null, returnPaused: true }, { ...item, jobId: "job-4", notPlaced: true, returnsAt: null, returnPaused: false }] });
  await screen.findAllByTestId("held-credit");
  const [day, paused, ...rest] = screen.getAllByTestId("held-credit-returns");
  expect(rest).toEqual([]);
  expect(day.querySelector("time")!.dateTime).toBe("2027-01-03T10:00:00.000Z");
  expect(day.textContent).toMatch(/2027.*unless it reaches the scene first/);
  expect([paused.closest("li")!.textContent, paused.textContent]).toEqual([expect.stringContaining("job-3"), expect.stringMatching(/Recently deleted/)]);
});

it("needs an answer and evidence, offers none for unknown, and asks again after a change", async () => {
  open({ count: 1, items: [item] });
  await screen.findByTestId("held-credit");
  expect(screen.getAllByRole("radio")).toHaveLength(3);
  expect(screen.queryByRole("radio", { name: /unknown|not sure/i })).toBeNull();
  expect(button("Settle").disabled).toBe(true);
  await fill(/never ran/);
  fireEvent.click(button("Settle"));
  fireEvent.click(screen.getByRole("radio", { name: /has the result/ }));
  expect(screen.queryByTestId("held-credit-effect")).toBeNull();
  expect(button("Settle").disabled).toBe(false);
  expect(posts).toEqual([]);
});

it("shows the server's refusal and claims nothing, when another admin was first", async () => {
  open({ count: 1, items: [item] }, () => Response.json({ error: "This reservation is already settled" }, { status: 409 }));
  await fill(/has the result/);
  fireEvent.click(button("Settle")); fireEvent.click(button("Confirm settlement"));
  expect((await screen.findByTestId("held-credit-error")).textContent).toContain("already settled (HTTP 409)");
  expect(screen.queryByTestId("held-credit-done")).toBeNull();
});

it("says when nothing is held and when the list is cut short", async () => {
  open({ count: 0, items: [] });
  await screen.findByTestId("held-credits-empty");
  cleanup(); queryClient.clear();
  open({ count: 140, items: [item] });
  expect((await screen.findByTestId("held-credits-more")).textContent).toBe("Showing the oldest 1 of 140.");
});

it("hands a refused session to the page and shows nothing", async () => {
  const onDenied = open({ error: "Forbidden" }, undefined, 403);
  await waitFor(() => expect(onDenied).toHaveBeenCalled());
  expect(screen.queryByText("Held credits")).toBeNull();
});

it("shows what finds a request in the provider's records, and the server's own reference beside a chosen id", async () => {
  open({ count: 2, items: [
    { ...item, jobId: "image:a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6", reference: "0a1b2c3d-4e5f6a7b-8c9d0e1f", provider: "workersai", providerJobId: null, status: null },
    { ...item, jobId: "job-2", reference: "1a1b2c3d-4e5f6a7b-8c9d0e1f", provider: "tripo", providerJobId: "018fa2c4-synthetic", status: "failed", startedAt: "2026-12-25T10:01:00.000Z", endedAt: "2026-12-25T10:05:00.000Z" },
  ] });
  const [image, job] = await screen.findAllByTestId("held-credit");
  expect(image.textContent).toContain("0a1b2c3d-4e5f6a7b-8c9d0e1f");
  expect(image.textContent).toContain("image:[redacted]");
  expect(image.textContent).toMatch(/workersai.*Not known here\. Look for the time instead/);
  expect(job.textContent).toMatch(/tripo.*018fa2c4-synthetic.*2026-12-25 10:01:00 UTC.*failed, 2026-12-25 10:05:00 UTC/);
});

it("offers no settlement while a job still ends by itself, and says why and from when", async () => {
  const until = "2027-01-04T10:00:00.000Z";
  open({ count: 6, items: [
    ...[["ending", until], ["placing", until], ["used-elsewhere", until], ["scene-deleted", null], ["unanswered", null]].map(([reason, at]) => ({ ...item, jobId: `job-${reason}`, waits: { reason, until: at } })),
    { ...item, waits: null },
  ] });
  const rows = await screen.findAllByTestId("held-credit");
  const said = screen.getAllByTestId("held-credit-waits").map((n) => n.textContent);
  expect(said).toEqual([
    expect.stringMatching(/settled by itself.*from 2027-01-04 10:00:00 UTC, if it is still held then/),
    expect.stringMatching(/put in the scene.*7 days.*from 2027-01-04/),
    expect.stringMatching(/another scene.*do not go back by themselves.*from 2027-01-04/),
    expect.stringMatching(/Recently deleted.*restored or deleted for good/),
    expect.stringMatching(/did not answer.*Refresh/),
  ]);
  expect(rows.map((r) => r.querySelectorAll("input[type=radio]").length)).toEqual([0, 0, 0, 0, 0, 3]);
});

it("reaches all held requests in pages, with the true total, and keeps the first page when the next one fails", async () => {
  let fails = true;
  const page = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ ...item, jobId: `image:row-${from + i}` }));
  open((url: string) => {
    if (!url.includes("cursor=")) return { count: 5, items: page(0, 3), nextCursor: "next-fixture" };
    return { count: 5, items: page(3, 2), nextCursor: null };
  });
  expect((await screen.findByTestId("held-credits-more")).textContent).toBe("Showing the oldest 3 of 5.");
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => (fails ? Promise.resolve(Response.json({ error: "away" }, { status: 503 })) : real(url, init)));
  fireEvent.click(button("Load more"));
  expect((await screen.findByTestId("admin-failed")).textContent).toContain("More held credits could not be loaded");
  expect(screen.getAllByTestId("held-credit")).toHaveLength(3);
  fails = false;
  button("Retry").focus();
  fireEvent.click(button("Retry"));
  await waitFor(() => expect(screen.getAllByTestId("held-credit")).toHaveLength(5));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("list", { name: "Held credits, oldest first" })));
  expect(screen.getByTestId("held-credits-more").textContent).toBe("Showing all 5.");
  expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  expect(asked).toEqual(["/api/admin/credits/held", "/api/admin/credits/held?cursor=next-fixture"]);
});
