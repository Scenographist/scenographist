import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { PARTS_MATERIALS_KEY, type Scene, type SceneObject } from "@shared/scene";
import { MaterialPalette } from "./material-palette";
import { PartInspector, PartList, explodedOffset, REGENERATE_PART_UNAVAILABLE } from "./part-view";
import { FromImage } from "./from-image";

const base = (id: string, extra: Partial<SceneObject> = {}): SceneObject => ({
  id, parentId: null, name: id, group: "set", role: "", kind: "box", params: {},
  position: { x: 0, y: 0.5, z: 0 }, size: { width: 1, height: 1, depth: 1 },
  rotation: { x: 0, y: 0, z: 0 }, status: "draft", provenance: "visual only",
  asset: null, material: "oak", notes: null, visible: true, locked: false, ...extra,
});
const scene: Scene = {
  id: "scene", projectId: "p", title: "Bar", discipline: "stage", revision: 4,
  bounds: { width: 10, depth: 10, height: 5 },
  settings: {
    [PARTS_MATERIALS_KEY]: {
      locked: false,
      materials: [
        { id: "oak", name: "Oak", color: "#a07850", roughness: 0.7, metalness: 0 },
        { id: "steel", name: "Steel", color: "#8899aa", roughness: 0.2, metalness: 1 },
      ],
    },
  },
  objects: [
    base("counter"),
    base("stool", { material: "oak" }),
    base("top", {
      kind: "part", parentId: "counter", material: null, provenance: "exact",
      params: { name: "Top", meshRef: 0, source: "automatic", confidence: 0.3, hidden: false, materialId: "steel" },
    }),
  ],
};
const wrap = (ui: ReactNode) =>
  render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("lists materials with counts and selects every surface using one", () => {
  const onSelect = vi.fn();
  wrap(<MaterialPalette scene={scene} onEdit={vi.fn()} onSelect={onSelect} disabled={false} />);
  expect(screen.getByTestId("count-oak").textContent).toBe("2");
  expect(screen.getByTestId("count-steel").textContent).toBe("1");
  fireEvent.click(screen.getByRole('button', { name: /^Select surfaces using Steel/ }));
  expect(onSelect).toHaveBeenCalledWith(["top"]);
});

it("shows the replace count before applying", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ changed: 2 }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  wrap(<MaterialPalette scene={scene} onEdit={vi.fn()} onSelect={vi.fn()} disabled={false} />);
  fireEvent.click(screen.getAllByText("Replace")[0]);
  await screen.findByText("2 explicit assignments will change; 2 objects or parts affected.");
  expect(JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string).dryRun).toBe(true);
});

it("toggles the palette lock through a scene setting op", () => {
  const onEdit = vi.fn();
  wrap(<MaterialPalette scene={scene} onEdit={onEdit} onSelect={vi.fn()} disabled={false} />);
  fireEvent.click(screen.getByLabelText("Lock palette"));
  expect(onEdit.mock.calls[0][0][0]).toMatchObject({ type: "set scene setting", key: PARTS_MATERIALS_KEY, value: { locked: true } });
});

it("lists parts with a dashed outline below the confidence threshold", () => {
  render(<PartList scene={scene} object={scene.objects[0]} selected={[]} onSelect={vi.fn()} onEdit={vi.fn()} disabled={false} />);
  expect(screen.getByTestId("part-row-top").className).toContain("border-dashed");
  expect(screen.getByText(/30%/)).toBeTruthy();
});

it("part inspector sets one part's material and disables regenerate", () => {
  const onEdit = vi.fn();
  render(<PartInspector scene={scene} part={scene.objects[2]} parent={scene.objects[0]} onEdit={onEdit} disabled={false} />);
  expect(screen.getByText("visual only")).toBeTruthy();
  expect((screen.getByText("Regenerate this part") as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(REGENERATE_PART_UNAVAILABLE)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Part material"), { target: { value: "oak" } });
  expect(onEdit).toHaveBeenCalledWith([{ type: "set material", id: "counter", partId: "top", material: "oak" }]);
});

it("labels an unmapped part and shows its retained material", () => {
  const parent = scene.objects[0];
  const original = scene.objects[2];
  const part = { ...original, params: { ...original.params, meshRef: null } };
  const unmapped = { ...scene, objects: [parent, scene.objects[1], part] };
  const onEdit = vi.fn();
  render(<>
    <PartList scene={unmapped} object={parent} selected={[part.id]} onSelect={vi.fn()} onEdit={onEdit} disabled={false} />
    <PartInspector scene={unmapped} part={part} parent={parent} onEdit={onEdit} disabled={false} />
  </>);
  expect(screen.getByRole("button", { name: "Top", description: "Unmapped" })).toBeTruthy();
  expect(screen.getByRole("status").textContent).toMatch(/Unmapped part/);
  expect((screen.getByLabelText("Part material") as HTMLSelectElement).value).toBe("steel");
  expect(onEdit).not.toHaveBeenCalled();
});

it("explodes parts away from the object centre", () => {
  expect(explodedOffset({ position: { x: 0, y: 1, z: 0 } }, { x: 2, y: 1, z: -1 }, 0.5)).toEqual({ x: 1, y: 0, z: -0.5 });
});

it("from image starts nothing without a price, and shows not configured when the start route answers 503", async () => {
  let estimate: object = { configured: false, price: null, unit: "credits" };
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x" }));
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    url === "/api/assets"
      ? new Response(JSON.stringify({ key: "users/u/a.png" }), { status: 201 })
      : url.endsWith("/estimate")
        ? new Response(JSON.stringify(estimate))
        : new Response(JSON.stringify({ error: "Image layout is not configured" }), { status: 503 }),
  ));
  wrap(<FromImage scene={scene} />);
  fireEvent.change(screen.getByLabelText("Reference image"), {
    target: { files: [new File([new Uint8Array([1])], "a.png", { type: "image/png" })] },
  });
  await screen.findByText("Estimate unavailable · no image-to-layout host is set up");
  expect((screen.getByText("Make blockout") as HTMLButtonElement).disabled).toBe(true);
  // The host was there when the price was read, and is gone when the work starts.
  estimate = { configured: true, price: { credits: 12, minutes: 2 }, unit: "credits" };
  fireEvent.click(screen.getByText("Check the price again"));
  await screen.findByText("Estimate · 12 credits");
  fireEvent.click(screen.getByText("Make blockout"));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/not configured/));
});

it("from image shows the price from the estimate route when a row exists", async () => {
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x" }));
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    url === "/api/assets"
      ? new Response(JSON.stringify({ key: "users/u/a.png" }), { status: 201 })
      : new Response(JSON.stringify({ configured: true, price: { credits: 12, minutes: 2 }, unit: "credits" })),
  ));
  wrap(<FromImage scene={scene} />);
  fireEvent.change(screen.getByLabelText("Reference image"), {
    target: { files: [new File([new Uint8Array([1])], "a.png", { type: "image/png" })] },
  });
  await screen.findByText("Estimate · 12 credits");
});

it("reports failed replacement counts and never enables an uncounted mutation", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Store unavailable" }), { status: 503 })));
  wrap(<MaterialPalette scene={scene} onEdit={vi.fn()} onSelect={vi.fn()} disabled={false} />);
  fireEvent.click(screen.getAllByText("Replace")[0]);
  expect((await screen.findByRole("alert")).textContent).toContain("Store unavailable");
  expect((screen.getByRole("dialog").querySelector("button") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByText("Cancel"));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("does not reopen a cancelled count dialog or overwrite a changed replacement", async () => {
  let resolve!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((done) => { resolve = done; })));
  wrap(<MaterialPalette scene={scene} onEdit={vi.fn()} onSelect={vi.fn()} disabled={false} />);
  fireEvent.click(screen.getAllByText("Replace")[0]);
  fireEvent.change(screen.getByLabelText("Replacement material"), { target: { value: "" } });
  resolve(new Response(JSON.stringify({ changed: 2 })));
  await screen.findByText("2 explicit assignments will change; 2 objects or parts affected.");
  expect((screen.getByLabelText("Replacement material") as HTMLSelectElement).value).toBe("");
  fireEvent.click(screen.getByText("Cancel"));
  fireEvent.click(screen.getAllByText("Replace")[0]);
  fireEvent.click(screen.getByText("Cancel"));
  resolve(new Response(JSON.stringify({ changed: 2 })));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("highlights parts for keyboard focus as well as pointer hover", () => {
  const onHover = vi.fn();
  render(<PartList scene={scene} object={scene.objects[0]} selected={[]} onSelect={vi.fn()} onHover={onHover} onEdit={vi.fn()} disabled={false} />);
  const select = screen.getByRole("button", { name: "Top" });
  fireEvent.focus(select);
  expect(onHover).toHaveBeenLastCalledWith("top");
  fireEvent.blur(select, { relatedTarget: null });
  expect(onHover).toHaveBeenLastCalledWith(null);
});

it("explains an all-grey scene has no materials yet and goes to Dress mode", () => {
  const onDressMode = vi.fn();
  const grey: Scene = { ...scene, settings: {}, objects: [base("box", { material: null, status: "blockout", provenance: "exact" })] };
  wrap(<MaterialPalette scene={grey} onEdit={vi.fn()} onSelect={vi.fn()} disabled={false} onDressMode={onDressMode} />);
  expect(screen.getByText("No materials yet")).toBeTruthy();
  expect(screen.getByText(/Materials appear here once objects are\s+dressed/)).toBeTruthy();
  expect(screen.queryByText("Create palette")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Go to Dress mode" }));
  expect(onDressMode).toHaveBeenCalled();
});

it("keeps Create palette when material names are in use without a palette", () => {
  wrap(<MaterialPalette scene={{ ...scene, settings: {} }} onEdit={vi.fn()} onSelect={vi.fn()} disabled={false} onDressMode={vi.fn()} />);
  expect(screen.getByText("Create palette")).toBeTruthy();
  expect(screen.queryByText("No materials yet")).toBeNull();
});

it("shows the replacement while it applies, then the failure inside the dialog with Retry and Cancel", async () => {
  let apply!: (response: Response) => void;
  const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    if (body.dryRun) return Promise.resolve(new Response(JSON.stringify({ changed: 2 })));
    return new Promise<Response>((done) => { apply = done; });
  });
  vi.stubGlobal("fetch", fetchMock);
  wrap(<MaterialPalette scene={scene} onEdit={vi.fn()} onSelect={vi.fn()} disabled={false} />);
  fireEvent.click(screen.getAllByText("Replace")[0]);
  fireEvent.click(await screen.findByRole("button", { name: "Replace 2" }));
  const dialog = screen.getByRole("dialog", { name: "Replace material" });
  expect((await screen.findByRole("status")).textContent).toBe("Replacing Oak → Steel on 2 surfaces…");
  for (const button of Array.from(dialog.querySelectorAll("button"))) expect(button.disabled).toBe(true);
  expect((screen.getByText("Undo material change") as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByText("New material") as HTMLButtonElement).disabled).toBe(true);
  apply(new Response(JSON.stringify({ error: "Scene changed since the preview" }), { status: 409 }));
  const alert = await screen.findByText("Replace failed · nothing changed");
  expect(dialog.contains(alert)).toBe(true);
  expect(dialog.textContent).toContain("Scene changed since the preview");
  expect(screen.queryByRole("status")).toBeNull();
  const applies = () => fetchMock.mock.calls.filter((c) => !JSON.parse(String(c[1]?.body)).dryRun);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(applies()).toHaveLength(2));
  expect(JSON.parse(String(applies()[1][1]?.body))).toEqual(JSON.parse(String(applies()[0][1]?.body)));
  apply(new Response(JSON.stringify({ error: "Store unavailable" }), { status: 503 }));
  await screen.findByText("Store unavailable");
  fireEvent.click(screen.getByText("Cancel"));
  expect(screen.queryByRole("dialog")).toBeNull();
});
