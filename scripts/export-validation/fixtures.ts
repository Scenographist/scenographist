/** Original, provider-free regression documents. Writers are the production contributors. */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Scene } from "../../shared/scene";
import { drawingPdf, tablePdf } from "../../shared/export/drawing";
import { camerasUsda } from "../../shared/export/usd";
import { contributor, type ExportContext } from "../../worker/services/export/registry";
import "../../worker/services/export/contributors";
import { writeLayoutGlb } from "../../worker/services/export/glb";
import { drawingPdf as buildsheetPdf } from "../../worker/services/buildsheet/drawing";
import { cutListCsv } from "../../worker/services/buildsheet/csv";
import { TEMPLATES } from "../../worker/services/buildsheet/templates";
import type { ReadySheet } from "../../worker/services/buildsheet/sheet";
import cases from "./template-cases.json";
import "../../shared/lens/experience/registration";
import type { SavedExperiencePlan } from "../../shared/lens/experience/saved";
import { graphicsScheduleCsv, visitorRouteCsv, type PackSource } from "../../shared/lens/experience/packs";
import { powerAvScheduleCsv } from "../../shared/lens/experience/power-av";
import { powerAvScene } from "../../tests/fixtures/experience/power-av";

export async function writeValidationFixtures(base: Scene, directory: string) {
  const root = join(directory, "contracts");
  const save = (file: string, bytes: string | Uint8Array) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), bytes);
  };
  const scene = structuredClone(base);
  scene.id = "validation-reference";
  scene.settings["parts-materials"] = { locked: false, materials: [
    { id: "oak", name: 'Oak, "warm"\rfinish', color: "#804020", roughness: 0.7, metalness: 0 },
    { id: "steel", name: "Steel café 🔧", color: "#a0b0c0", roughness: 0.25, metalness: 1 },
  ] };
  scene.objects.find(o => o.id === "deck")!.material = "oak";
  const flat = scene.objects.find(o => o.id === "flat")!;
  flat.parentId = "deck"; // Scene positions are WORLD poses, organizational parent only.
  flat.rotation = { x: 20, y: -35, z: 15 };
  const chair = scene.objects.find(o => o.id === "chair")!;
  chair.name = 'Chair, "café"\rrow'; chair.material = "steel";
  chair.notes = 'Line one\rLine two';
  scene.objects.push({ ...structuredClone(chair), id: "chair-copy", position: { x: 4, y: 0.85, z: 1 } });
  scene.objects.push({ ...structuredClone(flat), id: "wedge", name: "Ramp", kind: "ramp", parentId: null,
    position: { x: -5, y: 1, z: 3 }, size: { width: 2, depth: 3, height: 2 }, rotation: { x: 0, y: 0, z: 0 } });
  scene.objects.push({ ...structuredClone(flat), id: "hidden", name: "Hidden", visible: false });
  scene.settings["lens-film"] = { shots: Array.from({ length: 45 }, (_, i) => ({
    id: `shot-${i}`, number: i + 1, cameraId: "cam", size: "WS", lens: 35, cameraHeight: 1.6,
    movement: "Static", notes: `Shot ${i + 1}`, thumbnail: null, dolly: null,
  })) };
  const sourceGlb = writeLayoutGlb({ ...base, objects: [base.objects[0]] });
  const sourceUsdz = readFileSync(new URL("../../tests/fixtures/exports/copied-source.usdz", import.meta.url));
  const sources = new Map<string, Uint8Array>([[chair.asset!, sourceGlb], ["users/u/models/chair.usdz", sourceUsdz]]);
  // Narrow, read-only storage adapters: actual contributor load/plan/write, no provider/HTTP/queue.
  const ctx = { userId: "u", sceneId: scene.id, scene, options: { target: "godot4" }, env: {
    DB: { prepare: () => ({ bind: () => ({ first: async () => ({ output_keys: JSON.stringify(Array.from(sources.keys())) }) }) }) },
    BUCKET: {
      head: async (key: string) => sources.has(key) ? { size: sources.get(key)!.length } : null,
      get: async (key: string) => sources.has(key) ? { arrayBuffer: async () => Uint8Array.from(sources.get(key)!).buffer } : null,
    },
  } } as unknown as ExportContext;
  const files = [];
  for (const id of ["glb-engine", "engine-collision", "engine-manifest", "scene-materials", "schedule", "dxf-stage", "usd-previs", "usd-cameras-lights",
    "film-shotlist", "film-plan", "stage-drawings", "models", "models-usdz"]) {
    const writer = contributor(id);
    if (!writer) throw new Error(`Missing production contributor ${id}`);
    const extra = await writer.load?.(ctx);
    for (const planned of writer.plan(scene, extra)) {
      const bytes = await writer.write(planned.path, scene, extra, ctx);
      save(planned.path, bytes);
      files.push({ ...planned, bytes: typeof bytes === "string" ? Buffer.byteLength(bytes) : bytes.length });
    }
  }
  save("scene-snapshot.json", JSON.stringify(scene)); // Same JSON Scene representation as the snapshot API, no new download format.
  save("files.json", JSON.stringify(files, null, 2));
  save("copy-contract.json", JSON.stringify({ sourceSha256: createHash("sha256").update(sourceUsdz).digest("hex"),
    source: "tests/fixtures/exports/copied-source.usdz", providerAsset: false }));
  save("film-cameras.usda", camerasUsda(scene));
  for (const units of ["metric", "imperial"] as const) {
    save(`scale-${units}.pdf`, await drawingPdf({ title: "Analytic 2m x 1m", subtitle: "Authored reference rectangle",
      scale: 50, units, mark: "exact", shapes: [{ type: "poly", closed: true,
        points: [{ x: -1, y: -0.5 }, { x: 1, y: -0.5 }, { x: 1, y: 0.5 }, { x: -1, y: 0.5 }] }] }));
  }
  save("table.pdf", await tablePdf({ title: "Reference table", subtitle: "75 authored records", columns: ["ID", "Value"],
    rows: Array.from({ length: 75 }, (_, i) => [`R${String(i).padStart(3, "0")}`, `value-${i}`]), mark: "visual only" }));
  for (const sample of cases) {
    const result = TEMPLATES[sample.kind]({ ...sample, material: "plywood" });
    const sheet: ReadySheet = { ...result, state: "ready", object: { ...base.objects[0], ...sample },
      scene: { id: scene.id, title: "Reference rig", revision: 7 },
      piece: { id: sample.name, name: sample.name, template: sample.kind, params: result.params,
        sourceKind: "template", sourceText: "Authored analytic fixture", fidelity: "exact", dateDrawn: "2026-12-08" },
      takeName: "Validation", scale: "1:20", dimensions: result.dimensions.map((d, i) => ({ ...d,
        checked: i !== 0, checkedBy: i ? "fixture" : null, checkedAt: i ? "2026-12-08" : null })),
      uncheckedCount: 1, rebuildCost: { credits: 0, unit: "credits", label: "free" },
      step: { available: true, format: "STEP AP214", units: "mm", note: "Review nominal dimensions" } };
    save(`build/${sample.name}.pdf`, await buildsheetPdf(sheet));
    save(`build/${sample.name}.csv`, cutListCsv({ sceneTitle: 'Reference, "rig"', pieceName: sample.name,
      fidelity: "exact", parts: result.parts, dimensions: sheet.dimensions }));
  }
  save("cutlist-escaping.csv", cutListCsv({ sceneTitle: "UTF-8 café 🔧", pieceName: "Quoted", fidelity: "visual_only",
    dimensions: [{ key: "width", label: "Width", valueM: 0.0254, checked: false }], parts: [{ partNo: 1,
      name: 'Panel, "A"\rB', quantity: 3, lengthM: 0.0254, widthM: 0.001, thicknessM: 0.0005,
      material: "Café 🔧", notes: 'line1\rline2\n"quoted"' }] }));
  // #140/#47 installer schedules from the synthetic Power/AV stand, frozen as take 2. Notes carry the
  // punctuation an installer types; scene.json is the source the independent reader checks against.
  const stand = powerAvScene();
  const plan = stand.settings["lens-experience"] as SavedExperiencePlan;
  plan.equipment.find((e) => e.id === "eq-speaker")!.notes = 'Power point FB-1: 16 A single-phase, 230 V; "check RCD" \\ spare, Σκηνή';
  plan.equipment.find((e) => e.id === "eq-lit-sign")!.notes = '=SUM(A1), "lit"\r\nsecond line';
  const frozen: PackSource = { revision: stand.revision, take: { number: 2, name: 'Install, "pass" 2' } };
  save("experience/scene.json", JSON.stringify(stand));
  save("experience/graphics-schedule.csv", graphicsScheduleCsv(stand, frozen));
  save("experience/power-av-schedule.csv", powerAvScheduleCsv(stand, frozen));
  save("experience/visitor-route.csv", visitorRouteCsv(stand, frozen));
}
