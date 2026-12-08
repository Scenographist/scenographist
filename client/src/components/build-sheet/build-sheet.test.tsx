import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { BuildSheet, type ReadySheet, type Sheet } from "./BuildSheet";
import { formatMillimetres } from "@/lib/units";
import { handleShortcut, registerShortcut } from "@/lib/shortcuts";
import { lengthInput } from "@shared/units";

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
  expect(screen.getByRole("button", { name: "Solid (STEP)" })).toHaveProperty("disabled", false);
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

function withShortcuts() {
  window.addEventListener("keydown", handleShortcut);
  return () => window.removeEventListener("keydown", handleShortcut);
}

it("shows the certification limits next to the title block and dimension checks", async () => {
  mount(ready);
  await screen.findByTestId("build-sheet");
  // The note sits in the title block's frame, just below its definition list.
  expect(screen.getByLabelText("Title block").parentElement?.textContent).toContain("Not structurally certified · not fabrication-approved");
  expect(screen.getByText(/A check records that a person measured the value/)).toBeTruthy();
});

it("explains the empty sheet and switches pieces from the in-sheet picker", async () => {
  const onSelectPiece = vi.fn();
  const pieces = [ready.object, { ...ready.object, id: "g", name: "Generated arch", provenance: "visual only" as const }];
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <BuildSheet sceneId="s" objectId={null} pieces={pieces} onSelectPiece={onSelectPiece} />
    </QueryClientProvider>,
  );
  expect(screen.getByText("No piece selected")).toBeTruthy();
  expect(screen.getByText(/Build sheets exist only for exact or parametric pieces/)).toBeTruthy();
  const picker = screen.getByLabelText("Piece") as HTMLSelectElement;
  expect(Array.from(picker.options).map((o) => o.textContent)).toEqual([
    "Choose a piece",
    "Stepped platform A · exact",
    "Generated arch · visual only",
  ]);
  const off = withShortcuts();
  try {
    fireEvent.keyDown(document.body, { key: "p" });
    expect(document.activeElement).toBe(picker);
  } finally { off(); }
  fireEvent.change(picker, { target: { value: "g" } });
  expect(onSelectPiece).toHaveBeenCalledWith("g");
});

it("labels the row being saved, then offers Retry on the failed row with the same request", async () => {
  let fail!: (response: Response) => void;
  const bodies: Array<{ url: string; body: string }> = [];
  mount(ready);
  await screen.findByTestId("build-sheet");
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    bodies.push({ url, body: String(init?.body) });
    return bodies.length === 1
      ? new Promise<Response>((resolve) => { fail = resolve; })
      : Promise.resolve(Response.json({ ...ready, uncheckedCount: 0, dimensions: [{ ...(ready as ReadySheet).dimensions[0], checked: true, checkedAt: "2026-12-08T00:00:00Z" }] }));
  }));
  fireEvent.click(screen.getByLabelText("Overall width checked"));
  expect((await screen.findByRole("status")).textContent).toBe("saving…");
  await act(async () => { fail(Response.json({ error: "Revision changed" }, { status: 409 })); });
  expect(await screen.findByText("save failed · still unchecked")).toBeTruthy();
  expect(screen.getByText("unchecked *")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry Overall width check" }));
  await waitFor(() => expect(screen.queryByText("save failed · still unchecked")).toBeNull());
  expect(bodies).toHaveLength(2);
  expect(bodies[1]).toEqual(bodies[0]);
  expect(bodies[0].url).toContain("/objects/p/build-sheet/dimensions/overall_width");
  await waitFor(() => expect(screen.getByText(/checked 2026-12-08/)).toBeTruthy());
});

it("cancels the rebuild form back to the Rebuild button and derives riser and tread from steps", async () => {
  mount({ state: "blocked", reason: "generated, visual only", object: { ...ready.object, provenance: "visual only" } });
  await screen.findByTestId("build-sheet-blocked");
  fireEvent.click(screen.getByRole("button", { name: "Rebuild as exact geometry" }));
  expect(screen.getByLabelText("Number of steps")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Derive riser and tread from steps" }));
  expect(screen.getByLabelText("Riser height (m)")).toHaveProperty("value", lengthInput(1 / 3, "metric"));
  expect(screen.getByLabelText("Tread depth (m)")).toHaveProperty("value", lengthInput(1, "metric"));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByLabelText("Number of steps")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Rebuild as exact geometry" })));
});

it("keeps the form values and shows the server reason when a rebuild is refused", async () => {
  mount({ state: "blocked", reason: "generated, visual only", object: { ...ready.object, provenance: "visual only" } });
  await screen.findByTestId("build-sheet-blocked");
  fireEvent.click(screen.getByText("Rebuild as exact geometry"));
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "Invalid parameters", details: [{ message: "riser too tall" }] }, { status: 400 })));
  fireEvent.change(screen.getByLabelText("Number of steps"), { target: { value: "5" } });
  fireEvent.click(screen.getByRole("button", { name: "Replace with exact stepped platform" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Invalid parameters: riser too tall");
  expect(screen.getByLabelText("Number of steps")).toHaveProperty("value", "5");
});

it("shows a per-format exporting state, then Export failed with Retry that keeps the sheet", async () => {
  mount(ready);
  await screen.findByTestId("build-sheet");
  const createObjectURL = vi.fn(() => "blob:sheet");
  const saved = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  onTestFinished(() => { Object.assign(URL, { createObjectURL: saved.create, revokeObjectURL: saved.revoke }); click.mockRestore(); });
  let respond!: (response: Response) => void;
  const fetcher = vi.fn((url: string) => {
    void url;
    return new Promise<Response>((resolve) => { respond = resolve; });
  });
  vi.stubGlobal("fetch", fetcher);
  fireEvent.click(screen.getByRole("button", { name: "Solid (STEP)" }));
  const busy = screen.getByRole("button", { name: "Exporting Solid (STEP)…" });
  expect(busy).toHaveProperty("disabled", true);
  expect(screen.getByRole("status").textContent).toBe("Exporting Solid (STEP)…");
  expect(fetcher.mock.calls[0][0]).toMatch(/\/objects\/p\/build-sheet\.step$/);
  await act(async () => { respond(Response.json({ error: "STEP writer unavailable" }, { status: 503 })); });
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Export failed: Solid (STEP). STEP writer unavailable");
  expect(screen.getByTestId("build-sheet")).toBeTruthy();
  expect(createObjectURL).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Retry Solid (STEP)" }));
  expect(fetcher).toHaveBeenCalledTimes(2);
  await act(async () => { respond(new Response("ISO-10303-21;", { headers: { "Content-Disposition": 'attachment; filename="platform.step"' } })); });
  await waitFor(() => expect(createObjectURL).toHaveBeenCalled());
  expect(click).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "Solid (STEP)" })).toHaveProperty("disabled", false);
});

it("copies the parametric source with Y but not while typing", async () => {
  const writeText = vi.fn(async () => {});
  Object.assign(navigator, { clipboard: { writeText } });
  mount(ready);
  await screen.findByTestId("build-sheet");
  const off = withShortcuts();
  const input = document.createElement("input");
  document.body.appendChild(input);
  try {
    fireEvent.keyDown(input, { key: "y" });
    expect(writeText).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "y" });
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  } finally { off(); input.remove(); }
});

it("opens a blocked sheet and a failed export over Blockout, whose Shift+R ramp key stays registered", async () => {
  // Studio opens the sheet in Blockout mode; the registry throws on a second command for one key.
  const off = registerShortcut({ id: "blockout-tool-ramp", label: "Ramp", key: "shift+r", run: () => {} });
  try {
    mount({ state: "blocked", reason: "generated, visual only", object: { ...ready.object, provenance: "visual only" } });
    await screen.findByTestId("build-sheet-blocked");
    cleanup();
    mount(ready);
    await screen.findByTestId("build-sheet");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "PDF writer unavailable" }, { status: 503 })));
    fireEvent.click(screen.getByRole("button", { name: "Drawing (PDF)" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Export failed: Drawing (PDF)");
  } finally { off(); }
});
