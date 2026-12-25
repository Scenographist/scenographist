import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Scene, SceneObject } from "@shared/scene";
import { omittedObjects } from "@shared/export/omitted";
import { fileUnits } from "@shared/export/file-units";
import { formatLengthIn, formatVolume } from "@shared/units";
import { getQueryFn } from "@/lib/queryClient";
import { ExportDialog, blockingReason, contentsLine, namedList, recommendedPack } from "./ExportDialog";

// Synthetic fixtures only (#140 Export sheet).
const object = (id: string, name: string, extra: Partial<SceneObject> = {}) =>
  ({
    id, parentId: null, name, group: "set", role: "", kind: "box", params: {},
    position: { x: 0, y: 0, z: 0 }, size: { width: 1, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 },
    status: "final", asset: null, material: null, notes: null, visible: true, locked: false, provenance: "exact",
    ...extra,
  }) as SceneObject;

const scene = {
  id: "scene-1",
  projectId: "p",
  title: "Orbital Opera",
  discipline: "stage",
  revision: 3,
  settings: {},
  bounds: { width: 24, depth: 18, height: 12 },
  objects: [
    object("truss", "Truss T1"),
    object("pyro-4", "Pyro cue 4", { status: "blockout" }),
    object("pyro-5", "Pyro cue 5", { status: "blockout" }),
    object("pyro-5-base", "Pyro 5 base", { parentId: "pyro-5" }),
    object("scrim", "Scrim 01", { provenance: "visual only", asset: "users/u/scrim.glb" }),
  ],
} as Scene;

const plan = {
  kind: "stage",
  files: [
    { path: "stage/plan.dxf", writer: "dxf-stage", estimatedBytes: 2048, fidelity: "exact" },
    { path: "stage/rig.mvr", writer: "stage-mvr", estimatedBytes: 4096, fidelity: "exact" },
    { path: "stage/scrim.glb", writer: "models", estimatedBytes: 8192, fidelity: "visual_only" },
  ],
  warnings: ["1 object is visual only and exports as a measured proxy"],
  targets: [{ id: "stage-mvr", pack: "stage", label: "MVR", status: "Built in" }],
  totalBytes: 14336,
};

function setup(fetchImpl: (url: string, init?: RequestInit) => Response, s: Scene = scene) {
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => fetchImpl(url, init));
  vi.stubGlobal("fetch", fetcher);
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ExportDialog scene={s} open onOpenChange={() => {}} />
    </QueryClientProvider>,
  );
  return fetcher;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("export sheet helpers", () => {
  it("recommends a destination from the scene's discipline", () => {
    expect(recommendedPack("stage")).toBe("stage");
    expect(recommendedPack("film")).toBe("previs");
    expect(recommendedPack("game")).toBe("engine");
    expect(recommendedPack("architecture")).toBe("bim");
    expect(recommendedPack("interior")).toBe("bim");
  });

  it("gives exactly one blocking reason, the plan failure first", () => {
    expect(blockingReason({ planError: "Rig has no fixtures", files: 0, excluded: 2, exclusionConfirmed: false })).toBe(
      "Could not plan this package: Rig has no fixtures",
    );
    expect(blockingReason({ planError: null, files: 0, excluded: 2, exclusionConfirmed: false })).toBe("Nothing to write for this pack yet");
    expect(blockingReason({ planError: null, files: 3, excluded: 2, exclusionConfirmed: false })).toContain("2 excluded objects need confirming");
    expect(blockingReason({ planError: null, files: 3, excluded: 2, exclusionConfirmed: true })).toBeNull();
    expect(blockingReason({ planError: null, files: null, excluded: 0, exclusionConfirmed: false })).toBeNull();
  });

  it("names the first objects and counts the rest", () => {
    expect(namedList(["A", "B"])).toBe("A, B");
    expect(namedList(["A", "B", "C", "D"], 2)).toBe("A, B and 2 more");
  });

  it("names the objects an option leaves out, with their parts, as the Worker drops them", () => {
    expect(omittedObjects(scene, { blockout: "omit" }).map((o) => [o.name, o.reason])).toEqual([
      ["Pyro cue 4", "blockout"],
      ["Pyro cue 5", "blockout"],
      ["Pyro 5 base", "part of an excluded object"],
    ]);
    expect(omittedObjects(scene, { visualOnly: "omit" }).map((o) => o.name)).toEqual(["Scrim 01"]);
    expect(omittedObjects(scene, {})).toEqual([]);
  });

  it("states each file's units as the readiness report does", () => {
    expect(fileUnits("stage-mvr", "stage/rig.mvr", "metric")).toBe("millimetres, Z up");
    expect(fileUnits("stage-drawings", "stage/plan.pdf", "imperial")).toBe("feet and inches (scene display units)");
    expect(fileUnits("unknown", "x.bin", "metric")).toBe("not stated by the writer");
  });
});

describe("what the package does with each target (#842)", () => {
  const row = (id: string, label: string, state: "included" | "omitted" | "optional" | "unavailable", paths: string[], reason: string | null) =>
    ({ id, pack: "stage" as const, label, status: state === "unavailable" ? "Soon" as const : "Built in" as const, inPackage: { state, paths, reason } });
  const noLights = row("mvr", "MVR", "optional", [], "This scene has no lighting fixtures.");
  const drawing = row("dxf", "Layout", "included", ["stage/layout.dxf"], null);

  it("lists the exact path or the reason, and never calls an omission complete", async () => {
    const targets = [drawing, noLights, row("cut", "Cut list", "omitted", [], "1 build sheet is not written: 1 left out by the package options."), row("tex", "Textures", "unavailable", [], "Textures stay embedded.")];
    setup((url) => (url.endsWith("/exports/plan") ? Response.json({ ...plan, targets, complete: false }) : new Response("{}", { status: 404 })));
    expect((await screen.findByTestId("export-contents")).textContent).toBe("Not a complete Stage pack: Cut list omitted. Reasons are under Check files");
    const items = Array.from(screen.getByRole("list", { name: "Targets", hidden: true }).children).map((li) => li.textContent);
    expect(items).toEqual([
      "IncludedLayout · stage/layout.dxf",
      "Not neededMVR — This scene has no lighting fixtures.",
      "OmittedCut list — 1 build sheet is not written: 1 left out by the package options.",
      "UnavailableTextures — Textures stay embedded.",
    ]);
  });

  it("says complete when only things the scene does not have are absent", () => {
    expect(contentsLine("Stage pack", { targets: [drawing, noLights], complete: true })).toBe("Complete Stage pack: everything in this scene that it can carry is included");
    expect(contentsLine("Stage pack", { targets: [drawing], complete: false })).toContain("left out by the package options");
    expect(contentsLine("Stage pack", { targets: [{ ...drawing, inPackage: { ...drawing.inPackage, reason: "1 is hidden." } }], complete: false })).toContain("Layout partly included");
  });
});

describe("export sheet", () => {
  it("opens on the recommended destination with recipient, take, count and one blocking line; detail waits under Check files", async () => {
    const fetcher = setup((url) => (url.endsWith("/exports/plan") ? Response.json(plan) : new Response("{}", { status: 404 })));
    const stage = screen.getByRole("radio", { name: "Stage, recommended" });
    expect(stage.getAttribute("aria-checked")).toBe("true");
    expect(stage.tabIndex).toBe(0);
    expect(screen.getByRole("radio", { name: "BIM" }).tabIndex).toBe(-1);
    expect(screen.getByTestId("export-context").textContent).toBe("From context: stage scene");
    await waitFor(() => expect(screen.getByTestId("export-count").textContent).toBe("3 files · 2 exact · 1 visual only · 5 objects"));
    expect(screen.getByTestId("export-recipient").textContent).toContain("Not named");
    expect(screen.getByTestId("export-take").textContent).toBe("Live scene · revision 3 · frozen when you export");
    expect(screen.getByTestId("export-blocking").textContent).toBe("✓ None · 1 note under Check files");
    // Extents, box volume and the exchange-units statement stay in the default view (s08 measurements).
    const box = screen.getByTestId("export-box");
    expect(box.textContent).toBe(
      `${formatLengthIn(24, "metric")} × ${formatLengthIn(18, "metric")} × ${formatLengthIn(12, "metric")} · box volume ${formatVolume(24 * 18 * 12, "metric")} · exchange files keep their declared units`,
    );
    expect(screen.getByTestId("export-check-files").contains(box)).toBe(false);
    // The four pack descriptions and the units paragraph left the default view.
    const check = screen.getByTestId("export-check-files") as HTMLDetailsElement;
    expect(check.open).toBe(false);
    expect(check.contains(screen.getByTestId("export-units"))).toBe(true);
    expect(check.contains(screen.getByTestId("export-file-tree"))).toBe(true);
    expect(check.contains(screen.getByText("1 object is visual only and exports as a measured proxy"))).toBe(true);
    expect(screen.queryByText(/Engine pack:/)).toBeNull();
    // Units per file and visual-only substitution under Check files.
    expect(screen.getByText("millimetres, Z up")).toBeTruthy();
    expect(screen.getByText("visual only")).toBeTruthy();
    // Secondary controls sit in one Options disclosure.
    const options = screen.getByTestId("export-options-disclosure") as HTMLDetailsElement;
    expect(options.open).toBe(false);
    expect(options.contains(screen.getByLabelText("Blockout objects"))).toBe(true);
    expect(options.contains(screen.getByLabelText("Export curl command"))).toBe(true);
    expect((screen.getByRole("button", { name: "Export" }) as HTMLButtonElement).disabled).toBe(false);
    expect(fetcher.mock.calls.filter(([u]) => String(u).endsWith("/exports/plan"))).toHaveLength(1);
  });

  it("moves the destination with arrow keys and re-plans for it", async () => {
    const plans: unknown[] = [];
    setup((url, init) => {
      if (url.endsWith("/exports/plan")) {
        plans.push(JSON.parse(init!.body as string));
        return Response.json(plan);
      }
      return new Response("{}", { status: 404 });
    });
    const stage = screen.getByRole("radio", { name: "Stage, recommended" });
    stage.focus();
    fireEvent.keyDown(stage, { key: "ArrowRight" });
    const engine = screen.getByRole("radio", { name: "Engine" });
    expect(engine.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(engine);
    expect(screen.getByTestId("export-context").textContent).toBe("From context: stage scene · Stage is recommended");
    fireEvent.keyDown(engine, { key: "ArrowLeft" });
    fireEvent.keyDown(stage, { key: "ArrowLeft" });
    expect(screen.getByRole("radio", { name: "BIM" }).getAttribute("aria-checked")).toBe("true");
    await waitFor(() => expect(plans.at(-1)).toEqual({ kind: "bim", options: {} }));
  });

  it("names excluded objects and the consequence, and holds Export until the exclusion is confirmed", async () => {
    const bodies: unknown[] = [];
    setup((url, init) => {
      if (url.endsWith("/exports/plan")) return Response.json(plan);
      if (url.endsWith("/exports")) {
        bodies.push(JSON.parse(init!.body as string));
        return Response.json({ id: "package-1" });
      }
      return Response.json({ status: "queued", error: null, files: [] });
    });
    await screen.findByTestId("export-file-tree");
    fireEvent.change(screen.getByLabelText("Blockout objects"), { target: { value: "omit" } });
    const notice = await screen.findByTestId("export-exclusion");
    expect(notice.textContent).toContain("Pyro cue 4, Pyro cue 5, Pyro 5 base");
    expect(notice.textContent).toContain("Consequence: every file of the Stage pack ships without these 3 objects");
    // Not inside Check files: it must be read before confirming.
    expect(screen.getByTestId("export-check-files").contains(notice)).toBe(false);
    await waitFor(() => expect(screen.getByTestId("export-blocking").textContent).toContain("3 excluded objects need confirming"));
    expect(screen.getByTestId("export-count").textContent).toContain("2 objects · 3 excluded");
    const exportButton = screen.getByRole("button", { name: "Export" }) as HTMLButtonElement;
    expect(exportButton.disabled).toBe(true);
    expect(screen.getByTestId("export-held").textContent).toBe("Export is held at 1 blocking.");
    // Include them restores the default and clears the hold.
    fireEvent.click(screen.getByRole("button", { name: "Include them" }));
    expect(screen.queryByTestId("export-exclusion")).toBeNull();
    expect((screen.getByLabelText("Blockout objects") as HTMLSelectElement).value).toBe("");
    // Excluding again asks again; Keep excluded confirms these objects only.
    fireEvent.change(screen.getByLabelText("Blockout objects"), { target: { value: "omit" } });
    fireEvent.click(await screen.findByRole("button", { name: "Keep excluded" }));
    expect(screen.getByTestId("export-exclusion-confirmed").textContent).toBe("✓ Kept excluded.");
    await waitFor(() => expect(exportButton.disabled).toBe(false));
    // A larger exclusion is a new question.
    fireEvent.change(screen.getByLabelText("Visual-only objects"), { target: { value: "omit" } });
    expect(await screen.findByRole("button", { name: "Keep excluded" })).toBeTruthy();
    expect(exportButton.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Keep excluded" }));
    await waitFor(() => expect(exportButton.disabled).toBe(false));
    fireEvent.click(exportButton);
    await waitFor(() => expect(bodies).toEqual([{ kind: "stage", options: { blockout: "omit", visualOnly: "omit" } }]));
  });

  it("shows one blocking reason and no Export when the plan fails, then retries planning", async () => {
    let fail = true;
    setup((url) => {
      if (url.endsWith("/exports/plan"))
        return fail ? Response.json({ error: "The rig has a fixture without a position" }, { status: 400 }) : Response.json(plan);
      return new Response("{}", { status: 404 });
    });
    await waitFor(() => expect(screen.getByTestId("export-blocking").textContent).toContain("Could not plan this package"));
    expect(screen.getByTestId("export-blocking").textContent).toContain("! 1 · ");
    expect((screen.getByRole("button", { name: "Export" }) as HTMLButtonElement).disabled).toBe(true);
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry planning" }));
    await waitFor(() => expect(screen.getByTestId("export-blocking").textContent).toContain("✓ None"));
  });

  it("reports produced, independently validated and opened as three states, and never calls the box verified", async () => {
    setup((url) => {
      if (url.endsWith("/exports/plan")) return Response.json(plan);
      if (url.endsWith("/exports")) return Response.json({ id: "package-1" });
      if (url.endsWith("/readiness")) return new Response("{}", { status: 404 });
      return Response.json({
        status: "succeeded",
        error: null,
        files: [{ path: "stage/plan.dxf", writer: "dxf-stage", fidelity: "exact", sizeBytes: 10, status: "succeeded", error: null, url: "/f" }],
      });
    });
    await screen.findByTestId("export-file-tree");
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    await waitFor(() => expect(screen.getByTestId("delivery-produced").textContent).toBe("✓ Produced · 1 of 1 files written"));
    expect(screen.getByTestId("delivery-validated").textContent).toContain("○ Not independently validated");
    expect(screen.getByTestId("delivery-opened").textContent).toContain("○ Not opened in a named receiver");
    expect(screen.getByTestId("delivery-box").textContent).toContain("24.0 m × 18.0 m × 12.0 m");
    expect(screen.getByTestId("delivery-box").textContent).toContain("not verified fabrication geometry");
  });

  it("keeps the last valid package when the next one is interrupted, offers no partial download, and focuses Retry", async () => {
    const bodies: unknown[] = [];
    setup((url, init) => {
      if (url.endsWith("/exports/plan")) return Response.json(plan);
      if (url.endsWith("/exports")) {
        bodies.push(JSON.parse(init!.body as string));
        return Response.json({ id: `package-${bodies.length}` });
      }
      if (url.endsWith("/readiness")) return new Response("{}", { status: 404 });
      const file = (path: string, status: string) => ({ path, writer: "w", fidelity: "exact", sizeBytes: 1, status, error: status === "failed" ? "Upload stopped" : null, url: status === "succeeded" ? `/f/${path}` : null });
      return url.endsWith("package-1")
        ? Response.json({ status: "succeeded", error: null, files: [file("a.dxf", "succeeded"), file("b.csv", "succeeded")] })
        : Response.json({ status: "failed", error: "Upload stopped at 1 of 2", files: [file("a.dxf", "succeeded"), file("b.csv", "failed")] });
    });
    await screen.findByTestId("export-file-tree");
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    await screen.findByTestId("export-zip");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    // Back keeps the destination; the setup view offers the last valid package.
    expect(screen.getByRole("radio", { name: "Stage, recommended" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("button", { name: "Show package package-1" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Plan scale"), { target: { value: "25" } });
    await waitFor(() => expect((screen.getByRole("button", { name: "Export" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    await waitFor(() => expect(screen.getByTestId("delivery-produced").getAttribute("data-state")).toBe("failed"));
    expect(screen.getByTestId("delivery-produced").textContent).toContain("✕ Not produced · 1 of 2 files written; partial, not offered as a complete download");
    expect(screen.queryByTestId("export-zip")).toBeNull();
    expect(screen.getByTestId("export-last-valid").textContent).toContain("Package package-1 (Stage pack) stays the last valid package");
    const retry = screen.getByRole("button", { name: "Retry export" });
    await waitFor(() => expect(document.activeElement).toBe(retry));
    // Retry keeps every setting.
    await act(async () => fireEvent.click(retry));
    await waitFor(() => expect(bodies).toHaveLength(3));
    expect(bodies[2]).toEqual({ kind: "stage", options: { planScale: 25 } });
    // The previous valid package is one click away and still downloadable.
    fireEvent.click(screen.getAllByRole("button", { name: "Show package package-1" })[0]);
    await waitFor(() => expect(screen.getByTestId("export-status").textContent).toContain("Package package-1"));
    expect(await screen.findByTestId("export-zip")).toBeTruthy();
  });
});
