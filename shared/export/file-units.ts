/**
 * Output units per file, as each writer states them in its file (see
 * docs/handoff-packages.md). Shared by the readiness report (#140) and the
 * Export sheet's Check files table, so both name the same units.
 */
const WRITER_UNITS: Record<string, string> = {
  "usd-previs": "centimetres, Y up",
  "usd-cameras-lights": "centimetres, Y up",
  "dxf-stage": "metres, Z up",
  "dxf-bim": "metres, Z up",
  ifc: "metres, Z up",
  "stage-mvr": "millimetres, Z up",
  "glb-engine": "metres, Y up",
  "engine-collision": "metres, Y up",
  "engine-manifest": "metres, Y up",
  schedule: "metres",
  "build-sheet-cut-lists": "millimetres",
  "scene-materials": "no lengths",
  "package-info": "no lengths; states each file's own",
  "experience-plan": "metres, X/Z plan (Y up)",
  "experience-power-av": "metres and watts",
  "cable-schedule": "metres",
  models: "as generated (not rescaled)",
  "models-fbx": "as generated (not rescaled)",
  "models-usdz": "as generated (not rescaled)",
  "engine-lods": "as generated (not rescaled)",
  "world-splat": "as captured (not rescaled)",
};
/** Writers whose files differ in units (#140 experience packs, #216). */
const PATH_UNITS: Record<string, string> = {
  "timing/timing.json": "metres (Y up), decibels and ticks (705,600,000 per second)",
  "timing/cue-sheet.csv": "seconds, frames and ticks",
  "timing/sound-sources.csv": "metres (Y up) and decibels",
  "previs/shot-list.csv": "metres, millimetres (lens) and frames",
  "experience/graphics-schedule.csv": "metres and degrees",
  "experience/visitor-route.csv": "metres, square metres and seconds",
  "bim/opening-schedule.csv": "metres and degrees",
};
const DRAWING_PATHS = new Set(["experience/stand-drawing.pdf", "bim/plan.pdf"]);
const DRAWING_WRITERS = new Set([
  "stage-drawings",
  "film-plan",
  "film-shotlist",
]);


/** The units one file states: drawings follow the scene's display units. */
export function fileUnits(writer: string, path: string, display: "metric" | "imperial"): string {
  return DRAWING_WRITERS.has(writer) || DRAWING_PATHS.has(path)
    ? `${display === "imperial" ? "feet and inches" : "metres"} (scene display units)`
    : (PATH_UNITS[path] ?? WRITER_UNITS[writer] ?? "not stated by the writer");
}
