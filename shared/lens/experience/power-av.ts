/**
 * Power/AV schedule (#140, owner decision on #47): one row per saved relevant
 * device in the #133 preset, in saved equipment order.
 *
 * Relevant devices are every equipment entry that is not a graphic surface,
 * plus any graphic surface with a saved power rating or source (a lit graphic).
 *
 * Evidence is stated per column group and is never promoted:
 * - Location comes from the scene drawing, so it is at most "assumed"; it is
 *   flagged generated for visual-only, asset or part geometry.
 * - Power comes from the #133 equipment rating. A manufacturer rating or owner
 *   estimate is "assumed" (nameplate, not a measured draw); no rating is
 *   "missing". Diversity and circuit sizing are not applied.
 * - Throw/range comes from the #135 AV evidence (`inspectAv`, #179) for the
 *   device bound to a saved AV set-up. A result is measured only when every
 *   input is measured. A measured geometric input whose bound object has moved,
 *   is generated, or no longer exists is downgraded here, so stale or generated
 *   geometry cannot appear measured even if a caller passes unresolved input.
 *
 * Units are explicit in every header: metres, watts and degrees.
 */
import type { Scene, SceneObject } from "../../scene";
import { inspectAv, type AvInspectorInput, type AvInputId, type AvResult } from "./av-inspector";
import { experienceOf, type SavedExperiencePlan } from "./saved";
import { csv, gridSetOut, id, sourceText, type Cell, type PackSource } from "./packs";

/**
 * The saved AV set-up the schedule reads: `SavedAv` (av-scene.ts) with `input`
 * from `resolveAvInput`, which re-derives screen, lens and viewer geometry from
 * the bound objects. A scene with no saved set-up passes null, and every
 * throw/range row says what is missing.
 */
export interface AvSetup {
  screenObjectId: string | null;
  lensObjectId: string | null;
  viewerObjectId: string | null;
  input: AvInspectorInput;
}
export type Evidence = "measured" | "assumed" | "missing";

export const POWER_AV_HEADER = [
  "Device ID", "Object ID", "Device", "Kind", "Zone ID", "Zone",
  "X (m)", "Y (m)", "Z (m)", "Grid", "Grid offset X (m)", "Grid offset Z (m)", "Location evidence", "Location basis",
  "Rated power (W)", "Power evidence", "Power basis",
  "Throw/range", "Throw/range min (m)", "Throw/range max (m)", "Throw/range evidence", "Throw/range basis", "Within throw range",
  "Unresolved questions", "Notes", "Source",
  // Appended (owner decision, #140): Y (m) is the box centre; bottom = Y - drawn height/2. Kept last so earlier columns keep their positions.
  "Bottom (m)",
];

/** Visual-only, imported-asset or part geometry anywhere up the parent chain. */
export function generatedGeometry(scene: Pick<Scene, "objects">, object: SceneObject) {
  const byId = new Map(scene.objects.map((o) => [o.id, o])), seen = new Set<string>();
  for (let o: SceneObject | undefined = object; o && !seen.has(o.id); o = byId.get(o.parentId ?? "")) {
    seen.add(o.id);
    if (o.provenance === "visual only" || o.asset || o.kind === "part") return true;
  }
  return false;
}

const GEOMETRY = {
  screen: ["screenWidthM", "screenHeightM", "screenPlacement"],
  lens: ["lensPosition"],
  viewer: ["viewerEye"],
} as const;
const BINDING = { screen: "screenObjectId", lens: "lensObjectId", viewer: "viewerObjectId" } as const;
const current = (o: SceneObject, key: AvInputId): unknown =>
  key === "screenWidthM" ? o.size.width
  : key === "screenHeightM" ? o.size.height
  : key === "screenPlacement" ? { position: o.position, rotationDegrees: o.rotation }
  : o.position;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Downgrade-only guard: never raises a state, never invents a value. */
export function guardAvInput(setup: AvSetup, scene: Pick<Scene, "objects">) {
  const input = structuredClone(setup.input) as Record<AvInputId, { state: string; value?: unknown; source?: string; reference?: string }>;
  const notes: string[] = [];
  for (const role of ["screen", "lens", "viewer"] as const) {
    const objectId = setup[BINDING[role]], object = scene.objects.find((o) => o.id === objectId);
    for (const key of GEOMETRY[role]) {
      const e = input[key];
      if (e.state === "missing") continue;
      if (!object) {
        input[key] = { state: "missing" };
        notes.push(`${key}: the bound ${role} object ${objectId ?? "(none)"} is not in the scene; bind a device and re-enter it`);
      } else if (e.state === "measured" && generatedGeometry(scene, object)) {
        input[key] = { ...e, state: "assumed", source: "generated" };
        notes.push(`${key}: ${object.id} is generated geometry; measure the real ${role} on site`);
      } else if (e.state === "measured" && !same(e.value, current(object, key))) {
        input[key] = { ...e, state: "assumed" };
        notes.push(`${key}: ${object.id} moved or changed since it was measured; re-measure on site`);
      }
    }
  }
  if (setup.lensObjectId === null || !scene.objects.some((o) => o.id === setup.lensObjectId)) input.lensThrowRatio = { state: "missing" };
  return { input: input as AvInspectorInput, notes };
}

const POWER_BASIS = { manufacturer: "manufacturer rating", "owner-estimate": "owner estimate", unknown: "source not stated" } as const;
const evidenceOf = (r: AvResult): Evidence => (r.evidence === "blocked" ? "missing" : r.evidence);
/** The weaker of two result evidences: missing < assumed < measured. */
const weaker = (a: Evidence, b: Evidence): Evidence => (a === "missing" || b === "missing" ? "missing" : a === "assumed" || b === "assumed" ? "assumed" : "measured");

export function relevantDevices(plan: SavedExperiencePlan) {
  return plan.equipment.filter((e) => e.kind !== "graphics" || e.ratedWatts !== null || e.powerSource !== "unknown");
}

function readAvSetup(setup: AvSetup, scene: Scene) {
  const guarded = guardAvInput(setup, scene);
  const report = inspectAv(guarded.input);
  const result = (rid: string) => report.results.find((r) => r.id === rid)!;
  const basis = (r: AvResult) =>
    r.inputs.map((k) => {
      const i = report.inputs.find((x) => x.id === k)!;
      return `${i.label}: ${i.state}${i.source ? ` (${i.source})` : ""}`;
    }).join("; ");
  // The resolver downgrades without a note; say what to do about each downgrade.
  const downgraded = (k: AvInputId) => {
    const i = report.inputs.find((x) => x.id === k)!;
    if (i.state !== "assumed") return null;
    if (i.source === "generated") return `${i.label} (${i.unit}) comes from generated geometry; measure the real device on site`;
    if (i.reference?.startsWith("Scene geometry changed since measurement")) return `${i.label} (${i.unit}) changed in the scene since it was measured; re-measure on site`;
    return null;
  };
  const questionsFor = (ids: string[]) => {
    const inputs = Array.from(new Set(ids.flatMap((rid) => result(rid).inputs)));
    const guardNotes = guarded.notes.filter((n) => inputs.some((k) => n.startsWith(`${k}:`)));
    return [
      ...report.unresolved.filter((u) => u.blocks.some((b) => ids.includes(b))).map((u) => u.question),
      ...guardNotes,
      ...inputs.filter((k) => !guardNotes.some((n) => n.startsWith(`${k}:`))).map(downgraded).filter((q): q is string => q !== null),
    ];
  };
  return { setup, result, basis, questionsFor };
}

export function powerAvScheduleCsv(scene: Scene, source: PackSource, setup: AvSetup | AvSetup[] | null = null) {
  const plan = experienceOf(scene);
  if (!plan) throw new Error("No saved experience preset");
  const objects = new Map(scene.objects.map((o) => [o.id, o]));
  const zones = new Map(plan.zones.map((z) => [z.id, z]));
  const setups = Array.isArray(setup) ? setup : setup ? [setup] : [];
  const reports = setups.map(setup => readAvSetup(setup, scene));

  const rows = relevantDevices(plan).map((e): Cell[] => {
    const o = objects.get(e.objectId);
    if (!o) throw new Error(`Missing scene object: ${e.objectId}`);
    const set = gridSetOut(plan, o.position), generated = generatedGeometry(scene, o);
    const questions: string[] = [];

    const power: Evidence = e.ratedWatts === null ? "missing" : "assumed";
    if (e.ratedWatts === null) questions.push(`Rated power (W) for ${o.name} is unknown: supply the manufacturer rating or an owner estimate`);
    else if (e.powerSource !== "manufacturer") questions.push(`Confirm the ${e.ratedWatts} W ${e.powerSource === "owner-estimate" ? "owner estimate" : "rating"} for ${o.name} against the manufacturer datasheet`);

    let range: [string, number | null, number | null, Evidence | "not applicable", string | null, string | null];
    const matches = reports.filter(({ setup }) => e.kind === "projection" ? setup.lensObjectId === o.id
      : e.kind === "led-screen" && setup.screenObjectId === o.id);
    const [report] = matches;
    if (matches.length > 1) {
      const label = e.kind === "projection" ? "Throw distance" : "Viewer to screen centre";
      range = [label, null, null, "missing", "multiple saved AV set-ups bind this device", null];
      questions.push(`Choose which saved AV set-up applies to ${o.name} before using its ${label.toLowerCase()} in the install.`);
    } else if (e.kind === "projection") {
      if (report) {
        const { result, basis, questionsFor } = report;
        const lo = result("throwDistanceMinM"), hi = result("throwDistanceMaxM"), within = result("lensWithinThrowRange");
        range = ["Throw distance", lo.value as number | null, hi.value as number | null, weaker(evidenceOf(lo), evidenceOf(hi)), basis(lo),
          within.evidence === "blocked" ? null
            : within.value === null ? "unknown: lens is off the screen axis (shift and keystone not modelled)"
            : `${within.value ? "yes" : "no"} (${within.evidence})`];
        questions.push(...questionsFor(["throwDistanceMinM", "throwDistanceMaxM", "lensWithinThrowRange"]));
      } else {
        range = ["Throw distance", null, null, "missing", "no saved AV set-up binds this projector", null];
        questions.push(`Bind ${o.name} as the lens of a saved AV set-up and record its throw ratio range (ratio) from the datasheet or a survey`);
      }
    } else if (e.kind === "led-screen") {
      if (report) {
        const { result, basis, questionsFor } = report;
        const d = result("viewerDistanceM");
        range = ["Viewer to screen centre", d.value as number | null, d.value as number | null, evidenceOf(d), basis(d), null];
        questions.push(...questionsFor(["viewerDistanceM"]));
      } else {
        range = ["Viewer to screen centre", null, null, "missing", "no saved AV set-up binds this screen", null];
        questions.push(`Bind ${o.name} as the screen of a saved AV set-up and record the design viewer eye position (m)`);
      }
    } else if (e.kind === "audio") {
      range = ["Coverage range", null, null, "missing", "audio coverage is not modelled", null];
      questions.push(`Supply the coverage angle (degrees) and maximum throw (m) for ${o.name} from the manufacturer data`);
    } else {
      range = ["Not applicable", null, null, "not applicable", null, null];
    }

    return [
      id(e.id), id(o.id), o.name, e.kind, e.zoneId ? id(e.zoneId) : null, e.zoneId ? zones.get(e.zoneId)!.name : null,
      o.position.x, o.position.y, o.position.z, set.ref, set.dx, set.dz,
      "assumed", generated ? "generated geometry (visual only, asset or part); not a site measurement" : "scene drawing; not a site measurement",
      e.ratedWatts, power, e.ratedWatts === null ? null : POWER_BASIS[e.powerSource],
      ...range, questions.join(" | ") || null, e.notes || null, sourceText(source), o.position.y - o.size.height / 2,
    ];
  });
  return csv(POWER_AV_HEADER, rows);
}
