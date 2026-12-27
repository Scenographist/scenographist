import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import type { Take } from "@shared/takes";
import { getQueryFn } from "@/lib/queryClient";
import { sceneOutboxes } from "@/lib/scene-outbox";
import { handleShortcut, useShortcuts } from "@/lib/shortcuts";
import { TakesPanel, differenceColours, serverReason, takeTree } from "./takes-panel";
import type { Viewport as StudioViewport } from "@/components/studio/viewport";

// The panel's viewports need WebGL; the panel's behaviour does not.
vi.mock("@/components/studio/viewport", () => ({
  Viewport: ({ scene, cameraPose, onReady }: React.ComponentProps<typeof StudioViewport>) => {
    useEffect(() => {
      onReady?.({ toBlob: (done: BlobCallback) => done(new Blob(["png"])) } as HTMLCanvasElement);
    }, []);
    return <div data-testid="viewport" data-revision={scene.revision} data-pose={JSON.stringify(cameraPose)} />;
  },
}));

const scene: Scene = {
  id: "scene",
  projectId: "project",
  title: "Test scene",
  discipline: "stage",
  revision: 7,
  settings: {},
  bounds: { width: 24, depth: 18, height: 12 },
  objects: [],
};
const take = (over: Partial<Take> & Pick<Take, "id" | "number">): Take => ({
  sceneId: "scene",
  parentTakeId: null,
  name: `Take ${over.number}`,
  summary: "first take",
  sceneRevision: 1,
  thumbnailKey: `thumb/${over.id}`,
  thumbnailUrl: null,
  author: "You",
  createdAt: "2026-12-01T10:00:00.000Z",
  current: false,
  approved: false,
  ...over,
});
// Take 1 → Take 2 (approved) → Take 4 (current), and Take 3 branches from Take 1.
const takes = [
  take({ id: "t1", number: 1 }),
  take({ id: "t2", number: 2, parentTakeId: "t1", approved: true }),
  take({ id: "t3", number: 3, parentTakeId: "t1", name: "Low truss" }),
  take({ id: "t4", number: 4, parentTakeId: "t2", current: true }),
];

type Reply = { status?: number; body?: unknown } | Promise<never>;
let replies: Record<string, Reply>;
let calls: { method: string; url: string; body: unknown }[];
beforeEach(() => {
  calls = [];
  replies = {
    "GET /api/scenes/scene/takes": { body: { takes } },
    "GET /api/takes/t4": { body: { ...takes[3], snapshot: scene } },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ method, url, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
      const reply = replies[`${method} ${url}`] ?? { body: {} };
      if (reply instanceof Promise) return reply;
      return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status ?? 200 });
    }),
  );
  window.addEventListener("keydown", handleShortcut);
});
afterEach(() => {
  window.removeEventListener("keydown", handleShortcut);
  cleanup();
  vi.unstubAllGlobals();
});

function Labels() {
  return (
    <ul data-testid="palette">
      {useShortcuts().map((c) => (
        <li key={c.id}>{c.label}</li>
      ))}
    </ul>
  );
}
async function setup(initialTakeId: string | null = null, onOpenChange: (open: boolean) => void = () => {}, working = scene) {
  const client = new QueryClient({
    defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false, staleTime: Infinity } },
  });
  render(
    <QueryClientProvider client={client}>
      <TakesPanel scene={working} open onOpenChange={onOpenChange} initialTakeId={initialTakeId} />
      <Labels />
    </QueryClientProvider>,
  );
  await screen.findByRole("list", { name: "Take tree" });
  return client;
}
const row = (n: number) => screen.getByRole("button", { name: new RegExp(`^Take ${n} · `) }).closest("li")!;
const actionsOf = (n: number) => within(row(n)).getAllByRole("button").filter((b) => !b.hasAttribute("data-take-row"));

it("names an unsupported frozen STEP occurrence and disables its download", async () => {
  const occurrence: Scene["objects"][number] = {
    id: "panel-with-missing-recipe", name: "Display panel", kind: "native-cad", parentId: null, group: "set", role: "CAD",
    position: { x: 0, y: 0.5, z: 0 }, size: { width: 1, height: 1, depth: 0.1 }, rotation: { x: 0, y: 0, z: 0 },
    params: {}, status: "draft", asset: null, material: null, notes: null, visible: true, locked: false, provenance: "visual only",
  };
  replies["GET /api/takes/t1"] = { body: { ...takes[0], snapshot: { ...scene, revision: 1, objects: [occurrence] } } };
  await setup("t1");
  const panel = await screen.findByRole("region", { name: "STEP handoff" });
  expect(panel.textContent).toContain("Display panel (panel-with-missing-recipe) · saved CAD recipe is missing or invalid");
  expect((within(panel).getByRole("button", { name: "Download STEP package" }) as HTMLButtonElement).disabled).toBe(true);
  expect(calls.some(call => call.url.endsWith("/native-cad/step"))).toBe(false);
});

it("shows a manual render preview from the selected frozen camera without submitting a job", async () => {
  const camera: Scene["objects"][number] = {
    id: "frozen-camera", name: "Frozen Camera A", kind: "camera", group: "cameras", role: "camera", parentId: null,
    params: { sensorFormat: "Full frame", sensorWidth: 36, sensorHeight: 24, focalLength: 35, focusDistance: 4, aperture: 2.8, aspect: "16:9" },
    position: { x: 2, y: 3, z: 8 }, size: { width: .2, depth: .3, height: .2 }, rotation: { x: 0, y: 0, z: 0 },
    asset: null, material: null, notes: null, visible: true, locked: false, status: "draft", provenance: "exact",
  };
  replies["GET /api/capabilities"] = { body: { contract: "scenographist.capabilities/v1", capabilities: [{ id: "render.still", state: "disabled", message: "No machine is ready." }] } };
  replies["GET /api/takes/t1"] = { body: { ...takes[0], snapshot: { ...scene, revision: 1, objects: [camera] } } };
  await setup("t1");
  fireEvent.click(screen.getByText("Render still"));
  const select = await screen.findByLabelText("Frozen camera");
  expect(screen.getByText("Take 1 · Take 1 · Revision 1")).toBeTruthy();
  expect(screen.getByText("1280 × 720 px")).toBeTruthy();
  expect((screen.getByRole("button", { name: /^Render$/ }) as HTMLButtonElement).disabled).toBe(true);
  await waitFor(() => expect(screen.getByTestId("still-availability").textContent).toBe("Render unavailable. No machine is ready."));
  fireEvent.change(select, { target: { value: camera.id } });
  fireEvent.click(screen.getByRole("button", { name: "Show manual preview" }));
  const viewport = screen.getByTestId("viewport");
  expect(viewport.getAttribute("data-revision")).toBe("1");
  expect(JSON.parse(viewport.getAttribute("data-pose")!)).toMatchObject({ position: [2, 3, 8], target: [2, 3, 7] });
  fireEvent.click(within(row(2)).getByRole("button", { name: /^Take 2 ·/ }));
  expect(screen.queryByTestId("viewport")).toBeNull();
  expect(calls.every(call => call.method === "GET")).toBe(true);
});

it("builds branch columns and names the take a branch starts from", () => {
  const tree = takeTree(takes);
  expect(tree.map((r) => [r.take.number, r.column, r.branchFrom?.number])).toEqual([
    [1, 0, undefined],
    [2, 0, undefined],
    [4, 0, undefined],
    [3, 1, 1],
  ]);
});

it("reads the server's reason out of an API error", () => {
  expect(serverReason(new Error('422: {"error":"Scene is locked"}'))).toBe("Scene is locked");
  expect(serverReason(new Error("500: Internal Server Error"))).toBe("Internal Server Error");
});

it("tree: rows take keyboard focus, ↑/↓ move the focused take and the palette names it", async () => {
  await setup();
  expect(within(row(3)).getByText("↳ branch from Take 1")).toBeTruthy();
  expect(within(row(2)).queryByText(/branch from/)).toBeNull();
  // With no focus chosen, the current take is focused.
  expect(screen.getByRole("button", { name: /^Take 4 · / }).getAttribute("aria-current")).toBe("true");
  expect(within(screen.getByTestId("palette")).getByText("Takes: restore Take 4")).toBeTruthy();

  const first = screen.getByRole("button", { name: /^Take 1 · / });
  first.focus();
  fireEvent.click(first);
  expect(first.getAttribute("aria-current")).toBe("true");
  fireEvent.keyDown(first, { key: "ArrowDown" });
  const second = screen.getByRole("button", { name: /^Take 2 · / });
  expect(second.getAttribute("aria-current")).toBe("true");
  expect(document.activeElement).toBe(second);
  expect(within(screen.getByTestId("palette")).getByText("Takes: restore Take 2")).toBeTruthy();
  fireEvent.keyDown(second, { key: "ArrowUp" });
  expect(first.getAttribute("aria-current")).toBe("true");
});

it("tree: restore on the current take and approve on the approved take are off with visible reasons", async () => {
  await setup();
  const restore = within(row(4)).getByRole("button", { name: "Restore" }) as HTMLButtonElement;
  expect(restore.disabled).toBe(true);
  const reason = document.getElementById(restore.getAttribute("aria-describedby")!)!;
  await waitFor(() => expect(reason.textContent).toContain("Already the current take, and the working scene matches it"));
  expect(screen.queryByText("Working scene changed")).toBeNull();
  const approve = within(row(2)).getByRole("button", { name: /Approve/ }) as HTMLButtonElement;
  expect(approve.disabled).toBe(true);
  expect(document.getElementById(approve.getAttribute("aria-describedby")!)!.textContent).toContain("Already approved");
  expect((within(row(1)).getByRole("button", { name: "Restore" }) as HTMLButtonElement).disabled).toBe(false);
  expect(screen.getByText(/This is not a general editor undo/)).toBeTruthy();
});

it("restoring: names the action and take and disables every row action until it settles", async () => {
  let finish!: (r: Response) => void;
  replies["POST /api/takes/t1/restore"] = new Promise<Response>((resolve) => (finish = resolve)) as Promise<never>;
  await setup();
  fireEvent.click(await ready(1, "Restore"));
  expect((await screen.findByRole("status")).textContent).toBe("Restoring Take 1…");
  for (const n of [1, 2, 3, 4])
    for (const b of actionsOf(n).filter((b) => !/Copy link/.test(b.textContent ?? "")))
      expect((b as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: /Save take/ }) as HTMLButtonElement).disabled).toBe(true);
  // The palette keys are off while the write is pending.
  fireEvent.keyDown(document.body, { key: "b" });
  expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  await act(async () => finish(new Response("{}", { status: 200 })));
  await waitFor(() => expect(screen.queryByText("Restoring Take 1…")).toBeNull());
  expect((within(row(1)).getByRole("button", { name: /Branch/ }) as HTMLButtonElement).disabled).toBe(false);
});

it("action failed: shows the server reason with Retry and Dismiss", async () => {
  replies["POST /api/takes/t3/approve"] = { status: 422, body: { error: "Scene is locked" } };
  await setup();
  fireEvent.click(within(row(3)).getByRole("button", { name: /Approve/ }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain(
    "Approve failed for Take 3: Scene is locked. Names, markers and your selection are unchanged.",
  );
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(calls.filter((c) => c.url === "/api/takes/t3/approve")).toHaveLength(2));
  await screen.findByRole("alert");
  fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("branch and approve keys act on the focused take; F2 opens a focused rename field", async () => {
  await setup("t3");
  await ready(3, "Branch");
  fireEvent.keyDown(document.body, { key: "b" });
  await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url === "/api/takes/t3/branch")).toBe(true));
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  fireEvent.keyDown(document.body, { key: "F2" });
  const field = screen.getByLabelText("Take name") as HTMLInputElement;
  expect(document.activeElement).toBe(field);
  expect(field.value).toBe("Low truss");
  // Keys are off while typing in the field.
  fireEvent.keyDown(field, { key: "a" });
  expect(calls.some((c) => c.url === "/api/takes/t3/approve")).toBe(false);
});

it("rename: refuses an empty name and keeps the typed name open when the server refuses", async () => {
  replies["PATCH /api/takes/t1"] = { status: 409, body: { error: "Name already used" } };
  await setup();
  fireEvent.click(within(row(1)).getByRole("button", { name: /Rename/ }));
  const field = screen.getByLabelText("Take name") as HTMLInputElement;
  fireEvent.change(field, { target: { value: "   " } });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(screen.getByRole("alert").textContent).toBe("A take needs a name.");
  expect(calls.some((c) => c.method === "PATCH")).toBe(false);

  fireEvent.change(field, { target: { value: "Wide truss" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Rename failed: Name already used.");
  expect((screen.getByLabelText("Take name") as HTMLInputElement).value).toBe("Wide truss");
  expect(calls.find((c) => c.method === "PATCH")!.body).toEqual({ name: "Wide truss" });

  replies["PATCH /api/takes/t1"] = { body: {} };
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByLabelText("Take name")).toBeNull());
});

it("copy link: reports success only after the write resolves; a denied clipboard leaves a selectable link", async () => {
  let resolveWrite!: () => void;
  const writeText = vi.fn(() => new Promise<void>((r) => (resolveWrite = r)));
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  await setup();
  fireEvent.click(within(row(1)).getByRole("button", { name: /Copy link/ }));
  expect(screen.queryByText(/copied/)).toBeNull();
  await act(async () => resolveWrite());
  expect(screen.getByText("Link to Take 1 copied.")).toBeTruthy();

  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: vi.fn(async () => { throw new Error("Denied"); }) },
  });
  fireEvent.click(within(row(2)).getByRole("button", { name: /Copy link/ }));
  expect((await screen.findByRole("alert")).textContent).toContain("Clipboard denied");
  const link = screen.getByLabelText("Link to Take 2") as HTMLInputElement;
  expect(link.readOnly).toBe(true);
  expect(link.value).toBe(`${location.origin}/studio/scene?take=t2`);
  expect(screen.queryByText(/copied/)).toBeNull();
});

it("contact sheet: markers on tiles, an explicit Compare selected and Clear, no silent drop", async () => {
  await setup();
  fireEvent.click(screen.getByRole("button", { name: "Contact sheet" }));
  const sheet = screen.getByLabelText("Contact sheet");
  const tile = (n: number) => within(sheet).getByRole("button", { name: new RegExp(`^Take ${n} · `) });
  expect(within(tile(4)).getByText("Current")).toBeTruthy();
  expect(within(tile(2)).getByText("Approved")).toBeTruthy();
  const compare = screen.getByRole("button", { name: "Compare selected" }) as HTMLButtonElement;
  expect(compare.disabled).toBe(true);
  expect(screen.getByText("Select exactly two takes to compare (0 selected).")).toBeTruthy();

  for (const n of [1, 2, 3]) fireEvent.click(tile(n));
  expect(screen.getByText("3 selected")).toBeTruthy();
  expect(tile(1).getAttribute("aria-pressed")).toBe("true");
  expect(compare.disabled).toBe(true);
  expect(screen.getByText("Select exactly two takes to compare (3 selected).")).toBeTruthy();
  expect(screen.queryByLabelText("Compare takes")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  expect(screen.getByText("0 selected")).toBeTruthy();
  fireEvent.click(tile(1));
  fireEvent.click(tile(3));
  expect(screen.queryByLabelText("Compare takes")).toBeNull();
  fireEvent.click(compare);
  expect(screen.getByLabelText("Compare takes")).toBeTruthy();
});

it("compare: A/B pickers change the pair, the same take cannot be both, Home/End move the wipe, overlay has a legend", async () => {
  for (const t of takes) replies[`GET /api/takes/${t.id}`] = { body: { ...t, snapshot: scene } };
  replies["GET /api/takes/t1/diff/t3"] = { body: { differences: [] } };
  replies["GET /api/takes/t1/diff/t4"] = {
    body: {
      differences: [
        { kind: "added", objectId: "x", name: "Lectern", provenance: "exact" },
        { kind: "removed", objectId: "y", name: "Stool", provenance: "exact" },
      ],
    },
  };
  await setup();
  fireEvent.click(screen.getByRole("button", { name: "Contact sheet" }));
  const sheet = screen.getByLabelText("Contact sheet");
  fireEvent.click(within(sheet).getByRole("button", { name: /^Take 1 · / }));
  fireEvent.click(within(sheet).getByRole("button", { name: /^Take 3 · / }));
  fireEvent.click(screen.getByRole("button", { name: "Compare selected" }));
  expect(await screen.findByText("0 differences from Take 1 to Take 3")).toBeTruthy();
  const b = screen.getByLabelText("Take B") as HTMLSelectElement;
  expect((within(b).getByRole("option", { name: /^Take 1 · / }) as HTMLOptionElement).disabled).toBe(true);
  expect((within(screen.getByLabelText("Take A")).getByRole("option", { name: /^Take 3 · / }) as HTMLOptionElement).disabled).toBe(true);

  fireEvent.change(b, { target: { value: "t4" } });
  expect(await screen.findByText("2 differences from Take 1 to Take 4")).toBeTruthy();
  expect(calls.some((c) => c.url === "/api/takes/t1/diff/t4")).toBe(true);
  expect(screen.getByText("Lectern")).toBeTruthy();

  const wipe = screen.getByRole("slider", { name: "Wipe position" });
  fireEvent.keyDown(wipe, { key: "Home" });
  expect(wipe.getAttribute("aria-valuenow")).toBe("0");
  fireEvent.keyDown(wipe, { key: "ArrowRight" });
  expect(wipe.getAttribute("aria-valuenow")).toBe("5");
  fireEvent.keyDown(wipe, { key: "End" });
  expect(wipe.getAttribute("aria-valuenow")).toBe("100");

  expect(screen.queryByLabelText("Overlay colours")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "overlay" }));
  const legend = screen.getByLabelText("Overlay colours");
  expect(within(legend).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    "moved",
    "resized",
    "swapped",
    "added",
    "removed",
  ]);
  const swatch = legend.querySelector('[data-kind="added"]') as HTMLElement;
  expect(swatch.style.background).toBe(
    `rgb(${(differenceColours.added >> 16) & 255}, ${(differenceColours.added >> 8) & 255}, ${differenceColours.added & 255})`,
  );
});

it("single take: the tree explains one take and the contact sheet says why compare is off", async () => {
  replies["GET /api/scenes/scene/takes"] = { body: { takes: [take({ id: "only", number: 1, current: true })] } };
  await setup();
  expect(screen.getByText("This scene has one take.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Contact sheet" }));
  expect((screen.getByRole("button", { name: "Compare selected" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("Compare needs two takes; this scene has one.")).toBeTruthy();
});

it("fits a phone width: the sheet is full width below sm and 720 px above", async () => {
  await setup();
  const dialog = screen.getByRole("dialog");
  expect(dialog.className).toContain("w-full");
  expect(dialog.className).toContain("sm:w-[720px]");
  expect(screen.getByLabelText("Take tree")).toBeTruthy();
});

it("focused-take keys work only in the tree, where the focused take is shown", async () => {
  await setup("t3");
  expect(within(screen.getByTestId("palette")).getByText("Takes: branch from Take 3")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Contact sheet" }));
  const palette = within(screen.getByTestId("palette"));
  expect(palette.queryByText(/Takes: (branch|approve|rename|restore|copy link)/)).toBeNull();
  expect(palette.getByText("Takes: save a take")).toBeTruthy();
  for (const key of ["b", "a", "F2", "l"]) fireEvent.keyDown(document.body, { key });
  expect(calls.filter((c) => c.method !== "GET")).toHaveLength(0);
  expect(screen.queryByLabelText("Take name")).toBeNull();
});

it("rename: Escape in the field cancels the rename and leaves the panel open", async () => {
  const onOpenChange = vi.fn();
  await setup(null, onOpenChange);
  fireEvent.click(within(row(1)).getByRole("button", { name: /Rename/ }));
  fireEvent.keyDown(screen.getByLabelText("Take name"), { key: "Escape" });
  expect(screen.queryByLabelText("Take name")).toBeNull();
  expect(onOpenChange).not.toHaveBeenCalledWith(false);
  // Escape elsewhere still closes the panel.
  fireEvent.keyDown(screen.getByRole("button", { name: /^Take 1 · / }), { key: "Escape" });
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it("Publish… opens the publish sheet under its own take and toggles it closed", async () => {
  replies["GET /api/takes/t3/publication/preview"] = {
    body: {
      takeId: "t3",
      sceneId: "scene",
      takeNumber: 3,
      takeName: "Low truss",
      sceneRevision: 1,
      frozenAt: "2026-12-01T10:00:00.000Z",
      frame: { units: "metres", upAxis: "Y", handedness: "right", rotation: { units: "degrees", order: "XYZ" } },
      paths: ["engine/scene.glb"],
      objects: [{ id: "a", name: "Truss", kind: "box", fidelity: "exact" }],
      materials: [],
      package: null,
      pendingPackage: null,
      published: null,
      blocked: "Take 3 has no finished engine package. Export the take (engine) first.",
    },
  };
  await setup();
  const open = within(row(3)).getByRole("button", { name: "Publish…" });
  expect(open.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(open);
  const sheet = await within(row(3)).findByRole("region", { name: "Publish Take 3 · Low truss to an editor" });
  await within(sheet).findByText(/Export the take \(engine\) first/);
  expect(open.getAttribute("aria-expanded")).toBe("true");
  expect(within(row(1)).queryByRole("region")).toBeNull();
  expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
  fireEvent.click(open);
  expect(within(row(3)).queryByRole("region")).toBeNull();
});

const platform = (width: number): Scene["objects"][number] => ({
  id: "deck", name: "Deck", kind: "platform", group: "set", role: "platform", parentId: null, params: {},
  position: { x: 0, y: 0, z: 0 }, size: { width, depth: 2, height: 1 }, rotation: { x: 0, y: 0, z: 0 },
  asset: null, material: null, notes: null, visible: true, locked: false, status: "draft", provenance: "exact",
});
const changed = { ...scene, revision: 9, objects: [platform(6)] };
const restoreCurrent = async (n = 4) => {
  const button = within(row(n)).getByRole("button", { name: "Restore" }) as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  return screen.findByRole("alertdialog");
};
const ready = async (n: number, name: string) => {
  const button = within(row(n)).getByRole("button", { name: new RegExp(`^${name}`) }) as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false));
  return button;
};
const posts = () => calls.filter((c) => c.method === "POST");

it("current take, changed scene: says what differs and restores only after a confirmation (#846)", async () => {
  replies["GET /api/takes/t4"] = { body: { ...takes[3], snapshot: { ...scene, objects: [platform(4)] } } };
  await setup(null, undefined, changed);
  expect((await screen.findByTestId("working-scene-changes")).textContent).toBe("Not in this take: resized deck to 6.0 × 2.0 × 1.0 m.");
  expect(within(row(4)).getByText("Working scene changed")).toBeTruthy();
  expect(within(row(4)).getByText("Current")).toBeTruthy();

  let dialog = await restoreCurrent();
  expect(dialog.textContent).toContain("Restore Take 4 over the working scene?");
  expect(dialog.textContent).toContain("resized deck to 6.0 × 2.0 × 1.0 m");
  // The panel's letter keys do nothing behind the question.
  fireEvent.keyDown(dialog, { key: "b" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(posts()).toEqual([]);

  dialog = await restoreCurrent();
  fireEvent.click(within(dialog).getByRole("button", { name: "Restore without saving" }));
  await waitFor(() => expect(posts()).toEqual([{ method: "POST", url: "/api/takes/t4/restore", body: { baseRevision: 9 } }]));
});

it("current take, one-take scene: can keep the working scene as a take before restoring", async () => {
  const only = take({ id: "t4", number: 1, current: true });
  replies["GET /api/scenes/scene/takes"] = { body: { takes: [only] } };
  replies["GET /api/takes/t4"] = { body: { ...only, snapshot: { ...scene, objects: [platform(4)] } } };
  replies["POST /api/scenes/scene/takes"] = { body: take({ id: "t5", number: 2, sceneRevision: 9 }) };
  await setup(null, undefined, changed);
  fireEvent.click(within(await restoreCurrent(1)).getByRole("button", { name: "Save a take, then restore" }));
  await waitFor(() => expect(posts().map((c) => [c.url, c.body])).toEqual([
    ["/api/scenes/scene/takes", {}],
    ["/api/takes/t4/restore", { baseRevision: 10 }],
  ]));
});

it("current take: a refused restore keeps the reason, and Retry asks again instead of resending", async () => {
  replies["GET /api/takes/t4"] = { body: { ...takes[3], snapshot: { ...scene, objects: [platform(4)] } } };
  replies["POST /api/takes/t4/restore"] = { status: 409, body: { error: "The working scene changed after you chose this take" } };
  await setup(null, undefined, changed);
  fireEvent.click(within(await restoreCurrent()).getByRole("button", { name: "Restore without saving" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Restore failed for Take 4: The working scene changed after you chose this take.");
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("alertdialog")).toBeTruthy();
  expect(posts()).toHaveLength(1);
});

it("current take: when the restore fails after the save, the message names the saved take", async () => {
  replies["GET /api/takes/t4"] = { body: { ...takes[3], snapshot: { ...scene, objects: [platform(4)] } } };
  replies["POST /api/scenes/scene/takes"] = { body: take({ id: "t5", number: 5, sceneRevision: 9 }) };
  replies["POST /api/takes/t4/restore"] = { status: 422, body: { error: "Object is locked" } };
  await setup(null, undefined, changed);
  fireEvent.click(within(await restoreCurrent()).getByRole("button", { name: "Save a take, then restore" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Object is locked. The working scene was saved as Take 5, which is now Current. The list has been reloaded from the server.");
});

it("current take: a snapshot that cannot be read does not block the restore, and says so", async () => {
  replies["GET /api/takes/t4"] = { status: 500, body: { error: "Unavailable" } };
  await setup();
  expect((await restoreCurrent()).textContent).toContain("could not be compared");
});

it.each([["Restore", "restore"], ["Branch from here", "branch"]])("%s on another take asks first when the working scene is in no take", async (label, kind) => {
  replies["GET /api/takes/t4"] = { body: { ...takes[3], snapshot: { ...scene, objects: [platform(4)] } } };
  replies["POST /api/scenes/scene/takes"] = { body: take({ id: "t5", number: 5, sceneRevision: 9 }) };
  await setup(null, undefined, changed);
  const ask = async () => {
    const button = within(row(1)).getByRole("button", { name: new RegExp(`^${label}`) }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);
    return within(await screen.findByRole("alertdialog"));
  };
  let dialog = await ask();
  expect(dialog.getByText(/changed since Take 4: resized deck to 6.0 × 2.0 × 1.0 m\. The scene becomes Take 1/).textContent).toContain("Every take is kept");
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(posts()).toEqual([]);

  dialog = await ask();
  fireEvent.click(dialog.getByRole("button", { name: new RegExp(`^${kind} without saving$`, "i") }));
  await waitFor(() => expect(posts().map((c) => [c.url, c.body])).toEqual([[`/api/takes/t1/${kind}`, { baseRevision: 9 }]]));

  calls = [];
  dialog = await ask();
  fireEvent.click(dialog.getByRole("button", { name: `Save a take, then ${kind}` }));
  await waitFor(() => expect(posts().map((c) => [c.url, c.body])).toEqual([
    ["/api/scenes/scene/takes", {}],
    [`/api/takes/t1/${kind}`, { baseRevision: 10 }],
  ]));
});

it("another take: asks when the scene could not be compared, and not when nothing would be lost", async () => {
  await setup();
  fireEvent.click(await ready(1, "Restore"));
  await waitFor(() => expect(posts().map((c) => [c.url, c.body])).toEqual([["/api/takes/t1/restore", { baseRevision: 7 }]]));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  cleanup();
  replies["GET /api/takes/t4"] = { status: 500, body: { error: "Unavailable" } };
  await setup();
  fireEvent.click(await ready(1, "Restore"));
  expect((await screen.findByRole("alertdialog")).textContent).toContain("could not be compared");
});

it("Restore and Branch wait, with the reason, while an edit is not saved", async () => {
  const client = await setup();
  await ready(1, "Restore");
  let reply!: (r: Response) => void;
  replies["POST /api/scenes/scene/ops"] = new Promise<Response>((resolve) => (reply = resolve)) as Promise<never>;
  client.setQueryData(["/api/scenes", "scene"], scene);
  act(() => void sceneOutboxes(client).for("scene").edit([{ type: "set scene setting", key: "blockout", value: { structureLocked: false, centreLine: 1, settingLine: 0, northAngle: 0 } }]));
  await screen.findByText(/^Restore and Branch are off · your last changes are still being saved\./);
  for (const name of [/^Restore/, /^Branch/]) {
    const button = within(row(1)).getByRole("button", { name }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(document.getElementById(button.getAttribute("aria-describedby")!)!.textContent).toContain("still being saved");
  }
  fireEvent.keyDown(document.body, { key: "b" });
  expect(posts().filter((c) => c.url.includes("/api/takes/"))).toEqual([]);
  await act(async () => reply(new Response(JSON.stringify({ ...scene, revision: 8 }))));
  await ready(1, "Restore");
});

it("after a restore, Go back returns to the take that was current", async () => {
  await setup();
  replies["GET /api/scenes/scene/takes"] = { body: { takes: takes.map((t) => ({ ...t, current: t.id === "t1" })) } };
  replies["GET /api/takes/t1"] = { body: { ...takes[0], snapshot: scene } };
  fireEvent.click(await ready(1, "Restore"));
  const back = (await screen.findByRole("button", { name: "Go back to Take 4" })) as HTMLButtonElement;
  expect(back.closest("[role=status]")!.textContent).toContain("The scene is now Take 1.");
  await waitFor(() => expect(back.disabled).toBe(false));
  fireEvent.click(back);
  await waitFor(() => expect(posts().map((c) => c.url)).toEqual(["/api/takes/t1/restore", "/api/takes/t4/restore"]));
});

it("after a branch that saved the scene first, Go back returns to that saved take", async () => {
  replies["GET /api/takes/t4"] = { body: { ...takes[3], snapshot: { ...scene, objects: [platform(4)] } } };
  const kept = take({ id: "t5", number: 5, sceneRevision: 9 }), branch = take({ id: "t6", number: 6, parentTakeId: "t1", current: true });
  replies["POST /api/scenes/scene/takes"] = { body: kept };
  replies["POST /api/takes/t1/branch"] = { body: branch };
  replies["GET /api/takes/t6"] = { body: { ...branch, snapshot: changed } };
  await setup(null, undefined, changed);
  fireEvent.click(await ready(1, "Branch from here"));
  replies["GET /api/scenes/scene/takes"] = { body: { takes: [...takes.map((t) => ({ ...t, current: false })), kept, branch] } };
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Save a take, then branch" }));
  expect((await screen.findByRole("button", { name: "Go back to Take 5" })).closest("[role=status]")!.textContent)
    .toContain("The scene is now Take 6, branched from Take 1.");
});

it("after the question is answered, focus stays in the panel: on the take, or on the panel when no row is shown", async () => {
  replies["GET /api/takes/t4"] = { body: { ...takes[3], snapshot: { ...scene, objects: [platform(4)] } } };
  replies["POST /api/takes/t1/restore"] = { status: 409, body: { error: "The working scene changed after you chose this take" } };
  await setup(null, undefined, changed);
  const panel = screen.getByRole("dialog", { name: "Takes" });
  const answer = async (button: HTMLElement, choice: string) => {
    button.focus();
    fireEvent.click(button);
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: choice }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  };
  await answer(await ready(1, "Restore"), "Cancel");
  await waitFor(() => expect(document.activeElement).toBe(within(row(1)).getByRole("button", { name: "Restore" })));
  await answer(await ready(1, "Restore"), "Restore without saving");
  await waitFor(() => expect(document.activeElement).toBe(within(row(1)).getByRole("button", { name: /^Take 1 · / })));
  fireEvent.click(screen.getByRole("button", { name: "Contact sheet" }));
  await answer(within(await screen.findByRole("alert")).getByRole("button", { name: "Retry" }), "Restore without saving");
  await waitFor(() => expect(document.activeElement).toBe(panel));
});

it.each([
  ["saved first", "Save a take, then branch", 5, false],
  ["not saved, then edited", "Branch without saving", 4, true],
])("a branch that failed after its restore, %s: Retry keeps the way back to the take before it", async (_case, choice, back, edited) => {
  replies["GET /api/takes/t4"] = { body: { ...takes[3], snapshot: { ...scene, objects: [platform(4)] } } };
  const kept = take({ id: "t5", number: 5, sceneRevision: 9 }), branch = take({ id: "t6", number: 6, parentTakeId: "t1", current: true });
  replies["POST /api/scenes/scene/takes"] = { body: kept };
  replies["POST /api/takes/t1/branch"] = { status: 500, body: { error: "Unavailable" } };
  replies["GET /api/takes/t1"] = { body: { ...takes[0], snapshot: edited ? scene : changed } };
  await setup(null, undefined, changed);
  fireEvent.click(await ready(1, "Branch from here"));
  // The restore inside the branch landed: Take 1 is Current.
  const landed = [...takes.map((t) => ({ ...t, current: t.id === "t1" })), kept];
  replies["GET /api/scenes/scene/takes"] = { body: { takes: landed } };
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: choice }));
  await screen.findByRole("alert");
  await waitFor(() => expect(within(row(1)).getByText("Current")).toBeTruthy());
  await ready(1, "Branch from here");
  replies["POST /api/takes/t1/branch"] = { body: branch };
  replies["GET /api/takes/t6"] = { body: { ...branch, snapshot: changed } };
  replies["GET /api/scenes/scene/takes"] = { body: { takes: [...landed.map((t) => ({ ...t, current: false })), branch] } };
  fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Retry" }));
  if (edited) fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: choice }));
  expect((await screen.findByRole("button", { name: `Go back to Take ${back}` })).closest("[role=status]")!.textContent)
    .toContain("The scene is now Take 6, branched from Take 1.");
});

it("Current follows the live scene when the list is older, and the list is read again", async () => {
  const live = { ...scene, revision: 9, settings: { takes: { currentTakeId: "t5", approvedTakeId: "t2", camera: { position: [1, 1, 1], target: [0, 0, 0] } } } } as Scene;
  replies["GET /api/takes/t5"] = { body: { ...take({ id: "t5", number: 5 }), snapshot: scene } };
  await setup(null, undefined, live);
  // Take 4 is Current in the list, but a later take was saved elsewhere: restoring it is an ordinary restore.
  await waitFor(() => expect(calls.filter((c) => c.url === "/api/scenes/scene/takes")).toHaveLength(2));
  expect(within(row(4)).queryByText("Current")).toBeNull();
  fireEvent.click(await ready(4, "Restore"));
  await waitFor(() => expect(posts()).toEqual([{ method: "POST", url: "/api/takes/t4/restore", body: { baseRevision: 9 } }]));
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it.each([[201, "saved, but the list has not caught up"], [429, "refused"]])(
  "thumbnails: one attempt per take while the panel is open when the upload is %i (%s)",
  async (status) => {
    const bare = [takes[0], { ...takes[1], thumbnailKey: null }, takes[2], { ...takes[3], thumbnailKey: null }];
    replies["GET /api/scenes/scene/takes"] = { body: { takes: bare } };
    replies["GET /api/takes/t2"] = { body: { ...bare[1], snapshot: scene } };
    replies["GET /api/takes/t4"] = { body: { ...bare[3], snapshot: scene } };
    replies["POST /api/assets"] = { status, body: { key: "users/u/t.png" } };
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await setup();
      for (let i = 0; i < 6; i++) await act(() => vi.advanceTimersByTimeAsync(1600));
      expect(calls.filter((c) => c.url === "/api/assets")).toHaveLength(2);
      expect(calls.filter((c) => c.method === "PATCH").map((c) => c.url)).toEqual(status === 201 ? ["/api/takes/t2", "/api/takes/t4"] : []);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("thumbnails: closing and reopening the panel mid-render still uploads one image per take", async () => {
  replies["GET /api/scenes/scene/takes"] = { body: { takes: [{ ...takes[0], thumbnailKey: null }, { ...takes[3], thumbnailKey: null }] } };
  for (const t of [takes[0], takes[3]]) replies[`GET /api/takes/${t.id}`] = { body: { ...t, snapshot: scene } };
  replies["POST /api/assets"] = { status: 201, body: { key: "users/u/t.png" } };
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false, staleTime: Infinity } } });
  const panel = (open: boolean) => (
    <QueryClientProvider client={client}><TakesPanel scene={scene} open={open} onOpenChange={() => {}} /></QueryClientProvider>
  );
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const { rerender } = render(panel(true));
    await screen.findByRole("list", { name: "Take tree" });
    await screen.findByTestId("viewport");
    await act(() => vi.advanceTimersByTimeAsync(700));
    rerender(panel(false));
    await waitFor(() => expect(screen.queryByTestId("viewport")).toBeNull());
    rerender(panel(true));
    for (let i = 0; i < 6; i++) await act(() => vi.advanceTimersByTimeAsync(1600));
    expect(calls.filter((c) => c.method === "PATCH").map((c) => c.url)).toEqual(["/api/takes/t1", "/api/takes/t4"]);
  } finally {
    vi.useRealTimers();
  }
});

it("Export… on a take closes the panel, then opens the Export sheet on that take (#140)", async () => {
  const onExport = vi.fn(), onOpenChange = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  const ui = (open: boolean) => (
    <QueryClientProvider client={client}><TakesPanel scene={scene} open={open} onOpenChange={onOpenChange} onExport={onExport} /></QueryClientProvider>
  );
  const r = render(ui(true));
  const row = (await screen.findByRole("button", { name: "Take 2 · Take 2" })).closest("li")!;
  fireEvent.click(within(row).getByRole("button", { name: "Export…" }));
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(onExport).not.toHaveBeenCalled();
  r.rerender(ui(false));
  await waitFor(() => expect(onExport).toHaveBeenCalledWith("t2"));
  // Closing without asking for an export opens nothing.
  onExport.mockClear();
  r.rerender(ui(true));
  await screen.findByRole("button", { name: "Take 2 · Take 2" });
  r.rerender(ui(false));
  await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
  expect(onExport).not.toHaveBeenCalled();
});

it("Compare… opens the take against the current one in plan, takes focus, and Close gives it back", async () => {
  for (const t of takes) replies[`GET /api/takes/${t.id}`] = { body: { ...t, snapshot: scene } };
  replies["GET /api/takes/t1/diff/t4"] = { body: { differences: [] } };
  await setup();
  const button = within(row(1)).getByRole("button", { name: "Compare…" });
  fireEvent.click(button);
  expect(await screen.findByText("Nothing differs.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "plan" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByTestId("plan-compare")).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("region", { name: "Compare takes" })));
  fireEvent.click(screen.getByRole("button", { name: "Close compare" }));
  expect(screen.queryByRole("region", { name: "Compare takes" })).toBeNull();
  expect(document.activeElement).toBe(button);
});

it("Compare… on the current take uses the scene as it is now, without asking the server", async () => {
  const bench: Scene["objects"][number] = {
    id: "bench", name: "Bench 1", kind: "box", parentId: null, group: "props", role: "bench", params: {}, position: { x: 0, y: 0.5, z: 0 }, size: { width: 1, height: 1, depth: 1 },
    rotation: { x: 0, y: 0, z: 0 }, status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false, provenance: "exact",
  };
  replies["GET /api/takes/t4"] = { body: { ...takes[3], snapshot: { ...scene, objects: [bench] } } };
  await setup(null, () => {}, { ...scene, objects: [{ ...bench, position: { ...bench.position, x: 0.9 } }] });
  fireEvent.click(within(row(4)).getByRole("button", { name: "Compare…" }));
  expect(await screen.findByText("Only Bench 1 differs.")).toBeTruthy();
  expect(screen.getByText("Bench 1 · 0.90 m")).toBeTruthy();
  expect(screen.getByText(/Components and sightlines can be compared between two takes only/)).toBeTruthy();
  expect(calls.some((c) => c.url.includes("/diff/"))).toBe(false);
});

it("compare: a take that cannot be read says so and can be read again; a failed diff is worked out here", async () => {
  replies["GET /api/takes/t1"] = { status: 503, body: { error: "Busy" } };
  replies["GET /api/takes/t1/diff/t4"] = { status: 503, body: { error: "Busy" } };
  await setup();
  fireEvent.click(within(row(1)).getByRole("button", { name: "Compare…" }));
  expect(await screen.findByText("The takes could not be read: Busy")).toBeTruthy();
  replies["GET /api/takes/t1"] = { body: { ...takes[0], snapshot: scene } };
  fireEvent.click(within(screen.getByRole("region", { name: "Compare takes" })).getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("Nothing differs.")).toBeTruthy();
});

it("Separate design… opens under its own take, and a failed reload of the list keeps what is typed", async () => {
  const client = await setup();
  fireEvent.click(within(row(2)).getByRole("button", { name: "Separate design…" }));
  const name = within(row(2)).getByLabelText("Name of the new scene") as HTMLInputElement;
  expect(name.value).toBe("Test scene, option B");
  fireEvent.change(name, { target: { value: "Wider" } });
  replies["GET /api/scenes/scene/takes"] = { status: 503, body: { error: "Busy" } };
  await act(async () => { await client.invalidateQueries({ queryKey: ["/api/scenes/scene/takes"] }); });
  expect(await screen.findByText(/could not be read again, so this list may be out of date: Busy/)).toBeTruthy();
  expect((within(row(2)).getByLabelText("Name of the new scene") as HTMLInputElement).value).toBe("Wider");
});

it("Separate design…: the typed name is still there after History and after another take's form", async () => {
  replies["GET /api/scenes/scene/ops?since=0"] = { body: [] };
  await setup();
  const field = (n: number) => within(row(n)).getByLabelText("Name of the new scene") as HTMLInputElement;
  const open = (n: number) => fireEvent.click(within(row(n)).getByRole("button", { name: "Separate design…" }));
  open(2);
  fireEvent.change(field(2), { target: { value: "Wider" } });
  fireEvent.click(screen.getByRole("button", { name: "History" }));
  fireEvent.click(screen.getByRole("button", { name: "Tree" }));
  expect(field(2).value).toBe("Wider");
  open(1);
  expect(field(1).value).toBe("Test scene, option B");
  open(2);
  expect(field(2).value).toBe("Wider");
});

it("compare: a changed scene size is said, listed and counted", async () => {
  replies["GET /api/takes/t4"] = { body: { ...takes[3], snapshot: { ...scene, bounds: { ...scene.bounds, width: scene.bounds.width + 4 } } } };
  await setup();
  fireEvent.click(within(row(4)).getByRole("button", { name: "Compare…" }));
  expect(await screen.findByText(/^The scene's size changed from .* Nothing else differs\.$/)).toBeTruthy();
  expect(within(screen.getByRole("table", { name: "Differences" })).getByRole("row", { name: /Resized The scene .* → / })).toBeTruthy();
  expect(screen.queryByText("Nothing to list.")).toBeNull();
  expect(screen.getByText("1 difference from Take 4 to the scene as it is now")).toBeTruthy();
});
