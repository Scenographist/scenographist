import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { queryClient } from "@/lib/queryClient";
import { CreditsView } from "./credits";

const item = { userId: "person-1", jobId: "image:synthetic-1", capability: "generation.image", reserved: 3_000_000, since: "2026-12-25T10:00:00.000Z" };
type Reply = () => Response | Promise<Response>;
const posts: unknown[] = [];
function open(list: unknown, settle: Reply = () => Response.json({}), status = 200) {
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return Response.json(list, { status });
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
afterEach(() => { cleanup(); queryClient.clear(); posts.length = 0; vi.unstubAllGlobals(); });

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
  expect(day.textContent).toMatch(/2027.*unless it reaches the scene or you settle it first/);
  expect([paused.closest("li")!.textContent, paused.textContent]).toEqual([expect.stringContaining("job-3"), expect.stringMatching(/Recently deleted/)]);
  // Settling earlier stays possible.
  expect(screen.getAllByRole("button", { name: "Settle" })).toHaveLength(4);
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
