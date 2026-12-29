import { renderRecording as render } from "./assistance-recording-fixture";
// A recorded model response, put through the real shared validator, served by a
// stateful fake API to the real sheet through the Dashboard's prefilled entry.
// Refs #6. No model is selected and no provider is called.
import { StrictMode } from "react";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { normalizeBreakdownRows, type Breakdown } from "@shared/breakdown";
import { getQueryFn } from "@/lib/queryClient";
import { NewSceneSheet, openNewScene } from "./new-scene-sheet";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

const brief =
  "INT. RIVERSIDE THEATRE, NIGHT. Upstage, a ladder stands at stage left and a ladder stands at stage right, under a ring truss, beside stepped platforms for a chorus of six.";
// The provider's text, as recorded; "a ladder" occurs twice in the brief, and
// "a follow spot" occurs nowhere in it.
const recorded = JSON.stringify({
  rows: [
    { element: "Ladder SL", type: "prop", quantity: 1, size: { width: 0.5, depth: 0.6, height: 3 }, material: "aluminium", sourcePhrase: "a ladder" },
    { element: "Ladder SR", type: "prop", quantity: 1, size: { width: 0.5, depth: 0.6, height: 3 }, material: "aluminium", sourcePhrase: "a ladder" },
    { element: "Ring truss", type: "set", quantity: 1, size: { width: 8, depth: 8, height: 0.4 }, material: "steel", sourcePhrase: "a ring truss" },
    { element: "Platforms", type: "set", quantity: 3, size: { width: 2, depth: 1, height: 0.4 }, material: "plywood", sourcePhrase: "stepped platforms" },
    { element: "Follow spot", type: "light", quantity: 1, size: { width: 0.4, depth: 1, height: 0.5 }, material: "", sourcePhrase: "a follow spot" },
    { element: "Chorus", type: "people", quantity: 6, size: { width: 0.5, depth: 0.5, height: 1.75 }, material: "", sourcePhrase: null },
  ],
  header: { period: "Contemporary", mood: "Wet", palette: ["#223344"], performerCount: 6 },
});
const price = { state: "known", provider: "workersai", credits: 1, usd: 0.02, unit: "credits", minutes: 1, model: "recorded/fixture", readsImages: false, imagesNote: null };

/** A fake Worker that keeps one breakdown, validates rows like the route does, and logs every call. */
function fakeApi(outcome: "draft" | "failed", opts: { priceDown?: boolean } = {}) {
  const calls: string[] = [], confirmed: unknown[] = [];
  let priceDown = !!opts.priceDown;
  let stored: Breakdown | null = null;
  const model = JSON.parse(recorded);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url}`);
    if (url.startsWith("/api/breakdowns/price"))
      return priceDown ? Response.json({ error: "Quote unavailable" }, { status: 503 }) : Response.json(price);
    if (url === "/api/projects") return Response.json([{ id: "recorded", title: "Riverside" }]);
    if (url === "/api/breakdowns" && method === "POST") {
      const { prices, operationId } = JSON.parse(init!.body as string);
      confirmed.push({ prices, operationId });
      const body = JSON.parse(init!.body as string);
      stored = {
        id: "bd-recorded", projectId: body.projectId, sceneId: null, brief: body.brief, discipline: body.discipline,
        fixedDimensions: null, referenceKeys: [], header: { period: "", mood: "", palette: [], performerCount: 0 },
        rows: [], status: "working", modelId: "recorded/fixture", durationMs: null, error: null, quotedCredits: 1,
        createdAt: "", updatedAt: "",
      } as unknown as Breakdown;
      return Response.json(stored, { status: 202 });
    }
    if (url === "/api/breakdowns/bd-recorded" && method === "GET") {
      // The first read after the create finishes the run.
      if (stored!.status === "working")
        stored = outcome === "draft"
          ? { ...stored!, status: "draft", rows: normalizeBreakdownRows(model.rows, stored!.brief), header: model.header }
          : { ...stored!, status: "failed", error: "Breakdown model is unavailable; retry the brief" };
      return Response.json(stored);
    }
    if (url === "/api/breakdowns/bd-recorded" && method === "PATCH") {
      const body = JSON.parse(init!.body as string);
      stored = { ...stored!, rows: normalizeBreakdownRows(body.rows, stored!.brief), header: body.header };
      return Response.json(stored);
    }
    if (url === "/api/breakdowns/bd-recorded/confirm") return Response.json({ id: "scene-recorded" }, { status: 201 });
    return Response.json({ error: `unexpected ${method} ${url}` }, { status: 404 });
  }));
  return {
    calls, confirmed,
    count: (prefix: string) => calls.filter((c) => c.startsWith(prefix)).length,
    restorePrice: () => { priceDown = false; },
    stored: () => stored,
  };
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: getQueryFn({ on401: "throw" }) } } });
  render(<StrictMode><QueryClientProvider client={client}><NewSceneSheet /></QueryClientProvider></StrictMode>);
}
/** The review opens first and sends nothing; the paid reading is its own button, with its price. */
const readBrief = async () => {
  const read = await screen.findByRole("button", { name: "Read the brief · 1 credits" });
  await waitFor(() => expect(read).toHaveProperty("disabled", false));
  fireEvent.click(read);
};
const sourcePane = () => screen.getByRole("region", { name: "Brief source" });
const rowOf = (n: number) => screen.getByLabelText(`Element ${n}`).closest("tr")!;

it("drafts the recorded response from one request, polling working to draft, and creates no scene before confirmation", async () => {
  const api = fakeApi("draft");
  mount();
  act(() => openNewScene({ projectId: "recorded", brief, startBreakdown: true }));
  await readBrief();
  expect(await screen.findByText("Working · extracting scene elements…")).toBeTruthy();
  const first = await screen.findByLabelText("Element 1", {}, { timeout: 4000 });
  expect(api.count("POST /api/breakdowns")).toBe(1);
  // The price on the button, and one id for this press.
  expect(api.confirmed).toEqual([{ prices: [{ credits: 1, provider: "workersai" }], operationId: expect.stringMatching(/^[0-9a-f-]{36}$/) }]);
  expect(first).toHaveProperty("value", "Ladder SL");
  expect(screen.queryByText("Working · extracting scene elements…")).toBeNull();

  // Verified phrases are numbered in the brief pane; the repeated "a ladder" of
  // row 2 resolves to the same stored offsets as row 1, so the pane shows it once.
  const marked = Array.from(sourcePane().querySelectorAll("[data-source-row]")).map((e) => [e.getAttribute("data-source-row"), e.textContent]);
  expect(marked).toEqual([["1", "a ladder"], ["3", "a ring truss"], ["4", "stepped platforms"]]);
  const rows = api.stored()!.rows;
  expect(rows[1].source).toEqual(rows[0].source);
  expect(brief.slice(rows[1].source!.start, rows[1].source!.end)).toBe("a ladder");
  // Current attribution is the first occurrence: hovering row 2 marks the
  // stage-left ladder, not the stage-right one it describes.
  fireEvent.mouseEnter(rowOf(2));
  const mark = sourcePane().querySelector("mark")!;
  expect(mark.textContent).toBe("a ladder");
  expect(mark.parentElement!.firstChild!.textContent).toBe("INT. RIVERSIDE THEATRE, NIGHT. Upstage, ");
  fireEvent.mouseLeave(rowOf(2));

  // The invented phrase and the omitted one are not in the words, and mark nothing.
  for (const n of [5, 6]) {
    expect(within(rowOf(n)).getByText("Not in your words")).toBeTruthy();
    fireEvent.mouseEnter(rowOf(n));
    expect(sourcePane().querySelector("mark")).toBeNull();
    expect(sourcePane().querySelector(`[data-source-row="${n}"]`)).toBeNull();
    fireEvent.mouseLeave(rowOf(n));
  }
  for (const n of [1, 2, 3, 4]) expect(within(rowOf(n)).queryByText("Not in your words")).toBeNull();

  // The same step opens the scene, for free, and only when it is pressed.
  await screen.findByRole("list", { name: "Blockout summary" });
  // This recording says nothing about the sizes, so the step does not either.
  expect(screen.getByTestId("size-count").textContent).toBe("6 parts · where the sizes come from is not recorded");
  expect(api.calls.filter((c) => /confirm|\/scenes/.test(c))).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Open the scene · free" }));
  await waitFor(() => expect(api.count("POST /api/breakdowns/bd-recorded/confirm")).toBe(1));
  expect(api.count("POST /api/breakdowns")).toBe(2); // the create and the confirm
  expect(api.calls.filter((c) => c.includes("/scenes"))).toEqual([]);
});

it("keeps a designer's edit and the verified attribution after closing and re-entering", async () => {
  const api = fakeApi("draft");
  mount();
  act(() => openNewScene({ projectId: "recorded", brief, startBreakdown: true }));
  await readBrief();
  fireEvent.change(await screen.findByLabelText("Element 2", {}, { timeout: 4000 }), { target: { value: "Ladder, stage right" } });
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByLabelText("Element 1")).toBeNull());
  expect(api.count("PATCH /api/breakdowns/bd-recorded")).toBe(1);

  act(() => openNewScene({ projectId: "recorded" }));
  expect(await screen.findByLabelText("Element 2")).toHaveProperty("value", "Ladder, stage right");
  expect(api.count("POST /api/breakdowns")).toBe(1);
  expect(within(rowOf(5)).getByText("Not in your words")).toBeTruthy();
  const marked = Array.from(sourcePane().querySelectorAll("[data-source-row]")).map((e) => e.getAttribute("data-source-row"));
  expect(marked).toEqual(["1", "3", "4"]);
  // The names already in use are read (#353); nothing is confirmed or created.
  expect(api.calls.filter((c) => /confirm|\/scenes/.test(c) && c !== "GET /api/dashboard/scenes")).toEqual([]);
});

it("moves working to failed through polling without spending a second request", async () => {
  const api = fakeApi("failed");
  mount();
  act(() => openNewScene({ projectId: "recorded", brief, startBreakdown: true }));
  await readBrief();
  await screen.findByText("Working · extracting scene elements…");
  expect(await screen.findByTestId("breakdown-failed", {}, { timeout: 4000 })).toBeTruthy();
  expect(screen.getByTestId("button-retry-breakdown")).toBeTruthy();
  await new Promise((r) => setTimeout(r, 1500)); // one more poll interval: no further reads or runs
  expect(api.count("POST /api/breakdowns")).toBe(1);
  expect(api.count("POST /api/breakdowns/bd-recorded/retry")).toBe(0);
  expect(api.count("GET /api/breakdowns/bd-recorded")).toBe(1);
  expect(api.calls.filter((c) => /confirm|\/scenes/.test(c))).toEqual([]);
});

it("shows the unavailable quote for a prefilled brief, and reads it once when asked after the quote returns", async () => {
  const api = fakeApi("draft", { priceDown: true });
  mount();
  act(() => openNewScene({ projectId: "recorded", brief, startBreakdown: true }));
  // The prefilled entry opens on the review: no number, no call, a retry.
  expect(await screen.findByText("Breakdown price unavailable. Retry before starting a model call.")).toBeTruthy();
  expect(screen.queryByTestId("breakdown-price")).toBeNull();
  expect(document.body.textContent).not.toMatch(/\d+ credits/);
  await new Promise((r) => setTimeout(r, 1500));
  expect(api.count("POST /api/breakdowns")).toBe(0);
  api.restorePrice();
  fireEvent.click(screen.getByRole("button", { name: "Retry price" }));
  // The quote's return starts nothing by itself.
  await screen.findByRole("button", { name: "Read the brief · 1 credits" });
  expect(api.count("POST /api/breakdowns")).toBe(0);
  await readBrief();
  await screen.findByLabelText("Element 1", {}, { timeout: 4000 });
  expect(api.count("POST /api/breakdowns")).toBe(1);
});
