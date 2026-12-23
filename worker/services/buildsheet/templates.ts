/**
 * Build-sheet templates (#24). Pure, deterministic functions from an object's
 * kind, size and params (metres) to the exact primitives of the solid, a
 * numbered parts list, total sheet material and an estimated weight.
 *
 * Nothing here calls a model or a provider. The output is exact because every
 * input length was entered by a person (blockout primitive or parametric form).
 */
import { stairSteps, type SceneObject } from "../../../shared/scene";

export interface TemplatePart {
  partNo: number;
  name: string;
  quantity: number;
  lengthM: number;
  widthM: number;
  thicknessM: number;
  material: string;
  notes: string;
}

/** An exact primitive of the assembled solid, in the piece's local frame (metres). */
export interface Primitive {
  name: string;
  /** Box centre; x across the width, y up, z from the front (0) to the back (depth). */
  center: { x: number; y: number; z: number };
  size: { width: number; depth: number; height: number };
}

export interface Dimension {
  key: string;
  label: string;
  valueM: number;
}

export interface TemplateResult {
  template: string;
  /** Normalised parameters, stored as the parametric source. */
  params: Record<string, unknown>;
  overall: { width: number; depth: number; height: number };
  /** Side-view profile, (z, y) pairs in metres, front of the piece at z = 0. */
  profile: Array<[number, number]>;
  primitives: Primitive[];
  parts: TemplatePart[];
  dimensions: Dimension[];
  totals: {
    sheetAreaM2: number;
    sheets: number;
    sheetSize: string;
    sheetDimensionsM?: { length: number; width: number };
    weightKg: number;
  };
}

/** kg per cubic metre. Global; a per-scene table is an open question on #24. */
export const MATERIAL_DENSITY: Record<string, number> = {
  plywood: 600,
  mdf: 750,
  timber: 500,
  aluminium: 2700,
  steel: 7850,
};
export const DEFAULT_MATERIAL = "plywood";
/** Standard 2440 x 1220 mm sheet. */
export const SHEET = { length: 2.44, width: 1.22, label: "2440 x 1220 mm" };
export const DEFAULT_THICKNESS = 0.018;

export function materialFor(name: string | null | undefined) {
  const lower = (name ?? "").toLowerCase();
  const key = Object.keys(MATERIAL_DENSITY).find((k) => lower.includes(k));
  return key ?? DEFAULT_MATERIAL;
}

const round = (v: number, places = 6) => Number(v.toFixed(places));

type Input = Pick<SceneObject, "kind" | "size" | "params" | "material">;
type PartSpec = Omit<TemplatePart, "partNo" | "material"> & { material?: string };

function finish(
  template: string,
  input: Input,
  params: Record<string, unknown>,
  profile: Array<[number, number]>,
  primitives: Primitive[],
  specs: PartSpec[],
  dimensions: Dimension[],
): TemplateResult {
  const material = materialFor(input.material);
  const parts = specs
    .filter((p) => p.quantity > 0 && p.lengthM > 0 && p.widthM > 0)
    .map((p, i) => ({
      ...p,
      partNo: i + 1,
      material: p.material ?? material,
      lengthM: round(p.lengthM),
      widthM: round(p.widthM),
      thicknessM: round(p.thicknessM),
    }));
  const area = parts.reduce((s, p) => s + p.quantity * p.lengthM * p.widthM, 0);
  const weight = parts.reduce(
    (s, p) =>
      s +
      p.quantity *
        p.lengthM *
        p.widthM *
        p.thicknessM *
        (MATERIAL_DENSITY[p.material] ?? MATERIAL_DENSITY[DEFAULT_MATERIAL]),
    0,
  );
  return {
    template,
    params: { ...params, material },
    overall: { ...input.size },
    profile,
    primitives,
    parts,
    dimensions: dimensions.map((d) => ({ ...d, valueM: round(d.valueM) })),
    totals: {
      sheetAreaM2: round(area, 3),
      sheets: Math.ceil(round(area / (SHEET.length * SHEET.width), 6)),
      sheetSize: SHEET.label,
      sheetDimensionsM: {length:SHEET.length, width:SHEET.width},
      weightKg: round(weight, 1),
    },
  };
}

function overallDims(s: Input["size"]): Dimension[] {
  return [
    { key: "overall_width", label: "Overall width", valueM: s.width },
    { key: "overall_depth", label: "Overall depth", valueM: s.depth },
    { key: "overall_height", label: "Overall height", valueM: s.height },
  ];
}

/**
 * A deck on a perimeter frame with joists at most 600 mm apart. The deck
 * thickness is the blockout parameter (#7 `deckThickness`); the frame fills
 * the height below it.
 */
function platform(input: Input): TemplateResult {
  const { width: w, depth: d, height: h } = input.size;
  const p = input.params as { deckThickness?: number };
  const deck = Math.min(p.deckThickness ?? 0.1, h);
  const t = DEFAULT_THICKNESS;
  const frame = h - deck;
  const joists = Math.max(0, Math.ceil(w / 0.6) - 1);
  return finish(
    "platform",
    input,
    { width: w, depth: d, height: h, deckThickness: deck, thickness: t },
    [
      [0, 0],
      [0, h],
      [d, h],
      [d, 0],
    ],
    [
      { name: "Deck", center: { x: 0, y: h - deck / 2, z: d / 2 }, size: { width: w, depth: d, height: deck } },
      ...(frame > 0 ? [{ name: "Frame", center: { x: 0, y: frame / 2, z: d / 2 }, size: { width: w, depth: d, height: frame } }] : []),
    ],
    [
      { name: "Deck", quantity: 1, lengthM: w, widthM: d, thicknessM: deck, notes: "" },
      { name: "Front and back rail", quantity: 2, lengthM: w, widthM: frame, thicknessM: t, notes: "" },
      { name: "Side rail", quantity: 2, lengthM: d - 2 * t, widthM: frame, thicknessM: t, notes: "Fits between front and back rails" },
      { name: "Joist", quantity: joists, lengthM: d - 2 * t, widthM: frame, thicknessM: t, notes: "At most 600 mm centres" },
    ],
    [
      ...overallDims(input.size),
      { key: "deck_thickness", label: "Deck thickness", valueM: deck },
      { key: "thickness", label: "Frame material thickness", valueM: t },
    ],
  );
}

function steps(
  template: string,
  input: Input,
  n: number,
  tread: number,
  riser: number,
  t: number,
): TemplateResult {
  const { width: w, depth: d, height: h } = input.size;
  const run = n * tread;
  const deck = d - run;
  // Profile: n steps climbing from the front, then the top deck to the back.
  const profile: Array<[number, number]> = [[0, 0]];
  for (let i = 0; i < n; i++) {
    profile.push([i * tread, (i + 1) * riser]);
    profile.push([(i + 1) * tread, (i + 1) * riser]);
  }
  if (n * riser < h - 1e-9) profile.push([run, h]);
  profile.push([d, h], [d, 0]);
  const primitives: Primitive[] = Array.from({ length: n }, (_, i) => ({
    name: `Step ${i + 1}`,
    center: { x: 0, y: ((i + 1) * riser) / 2, z: i * tread + tread / 2 },
    size: { width: w, depth: tread, height: (i + 1) * riser },
  }));
  if (deck > 1e-9)
    primitives.push({
      name: "Top deck",
      center: { x: 0, y: h / 2, z: run + deck / 2 },
      size: { width: w, depth: deck, height: h },
    });
  const specs: PartSpec[] = [
    { name: "Tread", quantity: n, lengthM: w, widthM: tread, thicknessM: t, notes: "" },
    { name: "Riser", quantity: n, lengthM: w, widthM: riser, thicknessM: t, notes: "" },
  ];
  if (template === "stair")
    specs.push({
      name: "Stringer",
      quantity: 2,
      lengthM: Math.hypot(d, h),
      widthM: Math.min(0.3, Math.max(riser, tread)) + 0.05,
      thicknessM: t,
      notes: "Cut to step profile",
    });
  else {
    if (deck > 1e-9)
      specs.push({ name: "Top deck", quantity: 1, lengthM: w, widthM: deck, thicknessM: t, notes: "" });
    specs.push(
      { name: "Side panel", quantity: 2, lengthM: d, widthM: h, thicknessM: t, notes: "Cut to stepped profile" },
      { name: "Back panel", quantity: 1, lengthM: w, widthM: h, thicknessM: t, notes: "" },
    );
    if (h - n * riser > 1e-9)
      specs.push({ name: "Top riser", quantity: 1, lengthM: w, widthM: h - n * riser, thicknessM: t, notes: "Between top step and deck" });
  }
  return finish(
    template,
    input,
    { width: w, depth: d, height: h, steps: n, treadDepth: tread, riserHeight: riser, thickness: t },
    profile,
    primitives,
    specs,
    [
      ...overallDims(input.size),
      { key: "tread_depth", label: "Tread depth", valueM: tread },
      { key: "riser_height", label: "Riser height", valueM: riser },
      { key: "thickness", label: "Material thickness", valueM: t },
    ],
  );
}

/** Reads the blockout stair parameters (#7): riser and going; steps = stairSteps. */
function stair(input: Input): TemplateResult {
  const p = input.params as { riser?: number; going?: number };
  const riser = p.riser ?? 0.175;
  const n = stairSteps(input.size.height, riser);
  const going = p.going ?? Math.min(2, input.size.depth / n);
  return steps("stair", input, n, going, input.size.height / n, DEFAULT_THICKNESS);
}

function steppedPlatform(input: Input): TemplateResult {
  const p = input.params as {
    steps: number;
    treadDepth: number;
    riserHeight: number;
    thickness: number;
  };
  return steps("stepped_platform", input, p.steps, p.treadDepth, p.riserHeight, p.thickness);
}

export const TEMPLATES: Record<string, (input: Input) => TemplateResult> = {
  platform,
  stair,
  stepped_platform: steppedPlatform,
};

export function templateFor(kind: string) {
  return TEMPLATES[kind];
}

/**
 * Geometry rules for the parametric form beyond the zod shape. Returns the
 * first problem in plain words, or null.
 */
export function steppedPlatformProblem(p: {
  size: { width: number; depth: number; height: number };
  steps: number;
  treadDepth: number;
  riserHeight: number;
  thickness: number;
}): string | null {
  if (p.riserHeight * p.steps > p.size.height + 1e-9)
    return "Riser height times number of steps exceeds the overall height";
  if (p.treadDepth * p.steps > p.size.depth + 1e-9)
    return "Tread depth times number of steps exceeds the overall depth";
  if (p.thickness * 2 >= Math.min(p.size.width, p.treadDepth, p.riserHeight))
    return "Material thickness is too large for the tread, riser or width";
  return null;
}
