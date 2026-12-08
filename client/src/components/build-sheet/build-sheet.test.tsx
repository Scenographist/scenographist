import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { BuildSheet, type Sheet } from "./BuildSheet";
import { formatMillimetres } from "@/lib/units";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ready: Sheet = {
  state: "ready",
  object: { id: "p", name: "Stepped platform A", kind: "stepped_platform", provenance: "exact", size: { width: 4, depth: 3, height: 1 } },
  scene: { id: "s", title: "Orbital Opera", revision: 1 },
  piece: { id: "piece", name: "Stepped platform A", template: "platform", sourceText: '{\n  "template": "platform"\n}', fidelity: "exact", dateDrawn: "2026-12-04" },
  takeName: null,
  scale: "1:20",
  overall: { width: 4, depth: 3, height: 1 },
  profile: [[0, 0], [0, 1], [3, 1], [3, 0]],
  primitives: [{ name: "Deck", center: { x: 0, y: 0.5, z: 1.5 }, size: { width: 4, depth: 3, height: 1 } }],
  parts: [{ partNo: 1, name: "Deck", quantity: 1, lengthM: 4, widthM: 3, thicknessM: 0.018, material: "plywood", notes: "" }],
  dimensions: [{ key: "overall_width", label: "Overall width", valueM: 4, checked: false, checkedBy: null, checkedAt: null }],
  uncheckedCount: 1,
  totals: { sheetAreaM2: 12, sheets: 5, sheetSize: "2440 x 1220 mm", weightKg: 129.6 },
  step: { available: true, format: "STEP AP214", units: "mm", note: "STEP AP214, millimetres, Z up" },
};

function mount(sheet: Sheet) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(sheet))));
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, queryFn: async ({ queryKey }) => (await fetch(queryKey.join("/"))).json() },
    },
  });
  render(
    <QueryClientProvider client={client}>
      <BuildSheet sceneId="s" objectId="p" />
    </QueryClientProvider>,
  );
}

it("formats millimetres", () => {
  expect(formatMillimetres(4)).toBe("4000 mm");
  expect(formatMillimetres(0.0185)).toBe("18.5 mm");
});

it("shows the sheet with title block, unchecked marks and a working Copy", async () => {
  const writeText = vi.fn(async () => {});
  Object.assign(navigator, { clipboard: { writeText } });
  mount(ready);
  await screen.findByTestId("build-sheet");
  expect(screen.getByLabelText("Title block").textContent).toContain("1:20");
  expect(screen.getByText("unchecked *")).toBeTruthy();
  expect(screen.getByText("Solid (STEP)").getAttribute("href")).toMatch(/\.step$/);
  fireEvent.click(screen.getByText("Copy"));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(ready.state === "ready" ? ready.piece.sourceText : ""));
});

it("disables STEP with the reason when the sheet has none", async () => {
  mount({ ...ready, step: { available: false, reason: "No STEP file: visual only" } } as Sheet);
  await screen.findByTestId("build-sheet");
  expect(screen.getByText("STEP unavailable")).toHaveProperty("disabled", true);
  expect(screen.getByText("STEP: No STEP file: visual only")).toBeTruthy();
});

it("shows the blocked state with the rebuild action for generated objects", async () => {
  mount({ state: "blocked", reason: "generated, visual only", object: { ...ready.object, provenance: "visual only" } });
  await screen.findByTestId("build-sheet-blocked");
  fireEvent.click(screen.getByText("Rebuild as exact geometry"));
  expect(screen.getByLabelText("Number of steps")).toBeTruthy();
  expect(screen.getByText(/free/)).toBeTruthy();
});

it("shows a refused dimension check without claiming it was saved", async () => {
  mount(ready);
  await screen.findByTestId("build-sheet");
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Revision changed" }), { status: 409 })));
  fireEvent.click(screen.getByLabelText("Overall width checked"));
  expect((await screen.findByRole("alert")).textContent).toContain("Revision changed");
  expect(screen.getByText("unchecked *")).toBeTruthy();
});

it("offers selectable source when clipboard access fails", async () => {
  Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => { throw new Error("Denied"); }) } });
  mount(ready);
  await screen.findByTestId("build-sheet");
  fireEvent.click(screen.getByText("Copy"));
  expect((await screen.findByRole("alert")).textContent).toContain("Clipboard unavailable");
  expect(screen.getByTestId("build-sheet-source").tabIndex).toBe(0);
  expect(screen.queryByText("Copied")).toBeNull();
});


it("keeps a delayed dimension check attached to its original object", async () => {
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { finish = resolve; });
  const other = { ...ready, object: { ...ready.object, id: "q" }, piece: { ...ready.piece, name: "Other platform" } };
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (init?.method === "PATCH") return pending;
    return Promise.resolve(Response.json(url.includes("/objects/q/") ? other : ready));
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async ({ queryKey }) => (await fetch(queryKey.join("/"))).json() } } });
  const view = (objectId: string) => <QueryClientProvider client={client}><BuildSheet sceneId="s" objectId={objectId} /></QueryClientProvider>;
  const { rerender } = render(view("p"));
  await screen.findByTestId("build-sheet");
  fireEvent.click(screen.getByLabelText("Overall width checked"));
  rerender(view("q"));
  await screen.findByText("Build sheet · Other platform");
  await act(async () => { finish(Response.json({ ...ready, uncheckedCount: 0 })); await pending; });
  await waitFor(() => expect(client.getQueryData(["/api/scenes", "s", "objects", "p", "build-sheet"])).toMatchObject({ uncheckedCount: 0 }));
  expect(screen.getByText("Build sheet · Other platform")).toBeTruthy();
  expect(client.getQueryData(["/api/scenes", "s", "objects", "q", "build-sheet"])).toMatchObject({ object: { id: "q" }, uncheckedCount: 1 });
});
