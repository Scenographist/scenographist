/**
 * Evidence-aware AV inspector inputs and results (#135).
 *
 * Every input is measured, assumed or missing. A result is computed only when
 * all of its inputs are present; otherwise it is blocked and names the missing
 * inputs. A result is "measured" only when every input is measured, and an
 * input whose source is generated can never be measured. Nothing is "exact".
 * The geometry itself is the existing explicit-input maths in audiovisual.ts.
 */
import { z } from "zod";
import type { Vec3 } from "../geometry";
import { projectionGeometry, surfaceGeometry, viewingAnalysis } from "./audiovisual";

export const EVIDENCE_STATES = ["measured", "assumed", "missing"] as const;
export type EvidenceState = (typeof EVIDENCE_STATES)[number];
export const INPUT_SOURCES = [
  "survey",
  "manufacturer",
  "drawing",
  "estimate",
  "generated",
] as const;

const finite = z.number().finite();
const coordinate = finite.min(-10000).max(10000);
const vec3 = z.object({ x: coordinate, y: coordinate, z: coordinate }).strict();
const angle = z
  .object({
    x: finite.min(-360000).max(360000),
    y: finite.min(-360000).max(360000),
    z: finite.min(-360000).max(360000),
  })
  .strict();
const dimension = finite.min(1e-6).max(20000);
const ratio = finite.min(1e-6).max(1000);

/** A present value with where it came from, or an explicit gap. */
const evidenced = <T extends z.ZodTypeAny>(value: T) =>
  z.discriminatedUnion("state", [
    z
      .object({
        state: z.enum(["measured", "assumed"]),
        value,
        source: z.enum(INPUT_SOURCES),
        reference: z.string().trim().min(1).max(1000),
      })
      .strict()
      .refine((v) => !(v.source === "generated" && v.state === "measured"), {
        message: "A generated value cannot be labelled measured",
      })
      .refine((v) => !(v.source === "estimate" && v.state === "measured"), {
        message: "An estimate cannot be labelled measured",
      }),
    z.object({ state: z.literal("missing") }).strict(),
  ]);

export const avInspectorInputSchema = z
  .object({
    screenWidthM: evidenced(dimension),
    screenHeightM: evidenced(dimension),
    /** Screen centre and orientation, scene convention (Y up, degrees X→Y→Z). */
    screenPlacement: evidenced(
      z.object({ position: vec3, rotationDegrees: angle }).strict(),
    ),
    lensThrowRatio: evidenced(
      z
        .object({ min: ratio, max: ratio })
        .strict()
        .refine((r) => r.max >= r.min, {
          message: "Throw-ratio range is reversed",
        }),
    ),
    lensPosition: evidenced(vec3),
    viewerEye: evidenced(vec3),
    /** Ceiling height above the scene floor (y = 0). */
    ceilingHeightM: evidenced(dimension),
  })
  .strict();
export type AvInspectorInput = z.input<typeof avInspectorInputSchema>;
export type AvInputId = keyof AvInspectorInput;
type ParsedInput = z.output<typeof avInspectorInputSchema>;
type ValueOf<K extends AvInputId> = Extract<
  ParsedInput[K],
  { value: unknown }
>["value"];

export const AV_INPUT_LABELS: Record<
  AvInputId,
  { label: string; unit: string }
> = {
  screenWidthM: { label: "Screen width", unit: "m" },
  screenHeightM: { label: "Screen height", unit: "m" },
  screenPlacement: { label: "Screen placement", unit: "m, degrees" },
  lensThrowRatio: { label: "Lens throw ratio", unit: "ratio" },
  lensPosition: { label: "Lens position", unit: "m" },
  viewerEye: { label: "Viewer eye position", unit: "m" },
  ceilingHeightM: { label: "Ceiling height", unit: "m" },
};

export type ResultEvidence = "measured" | "assumed" | "blocked";
export interface AvResult {
  id: string;
  label: string;
  unit: string;
  value: number | boolean | string | null;
  evidence: ResultEvidence;
  inputs: AvInputId[];
  /** Inputs that blocked this result; empty when computed. */
  missing: AvInputId[];
  notice?: string;
}
export interface AvInputRow {
  id: AvInputId;
  label: string;
  unit: string;
  state: EvidenceState;
  source: (typeof INPUT_SOURCES)[number] | null;
  reference: string | null;
  value: ValueOf<AvInputId> | null;
}

export function inspectAv(raw: AvInspectorInput) {
  const p = avInspectorInputSchema.parse(raw);
  const present = <K extends AvInputId>(k: K) => p[k].state !== "missing";
  // Narrowed accessor; only called after `present` has been checked.
  const v = <K extends AvInputId>(k: K): ValueOf<K> =>
    (p[k] as { value: ValueOf<K> }).value;

  const results: AvResult[] = [];
  const add = (
    id: string,
    label: string,
    unit: string,
    inputs: AvInputId[],
    compute: () => AvResult["value"],
    notice?: string,
  ) => {
    const missing = inputs.filter((k) => !present(k));
    const evidence: ResultEvidence = missing.length
      ? "blocked"
      : inputs.every((k) => p[k].state === "measured")
        ? "measured"
        : "assumed";
    results.push({
      id,
      label,
      unit,
      value: missing.length ? null : compute(),
      evidence,
      inputs,
      missing,
      ...(notice ? { notice } : {}),
    });
  };

  const surface = () => ({
    widthM: v("screenWidthM"),
    heightM: v("screenHeightM"),
    position: v("screenPlacement").position,
    rotationDegrees: v("screenPlacement").rotationDegrees,
  });
  const projection = () =>
    projectionGeometry({
      surface: surface(),
      throwRatio: {
        ...v("lensThrowRatio"),
        evidence: { kind: "explicit-input", reference: "av-inspector" },
      },
      lensPosition: v("lensPosition"),
    });
  const viewing = () => viewingAnalysis(v("viewerEye") as Vec3, surface());
  const PROJ = [
    "screenWidthM",
    "screenHeightM",
    "screenPlacement",
    "lensThrowRatio",
    "lensPosition",
  ] as AvInputId[];
  const VIEW = [
    "screenWidthM",
    "screenHeightM",
    "screenPlacement",
    "viewerEye",
  ] as AvInputId[];

  add(
    "throwDistanceMinM",
    "Throw distance, shortest",
    "m",
    ["screenWidthM", "lensThrowRatio"],
    () => v("screenWidthM") * v("lensThrowRatio").min,
  );
  add(
    "throwDistanceMaxM",
    "Throw distance, longest",
    "m",
    ["screenWidthM", "lensThrowRatio"],
    () => v("screenWidthM") * v("lensThrowRatio").max,
  );
  add(
    "lensNormalDistanceM",
    "Lens to screen plane",
    "m",
    PROJ,
    () => projection().normalDistanceM,
  );
  add(
    "lensWithinThrowRange",
    "Lens within throw range",
    "yes/no",
    PROJ,
    () => projection().withinInputRatioRange,
    "Null when the lens is off the screen axis; offsets, shift and keystone are not modelled.",
  );
  add(
    "lensCeilingClearanceM",
    "Ceiling above lens",
    "m",
    ["ceilingHeightM", "lensPosition"],
    () => v("ceilingHeightM") - v("lensPosition").y,
    "Negative means the lens position is above the ceiling.",
  );
  add(
    "screenTopCeilingClearanceM",
    "Ceiling above screen top",
    "m",
    ["ceilingHeightM", "screenWidthM", "screenHeightM", "screenPlacement"],
    () =>
      v("ceilingHeightM") - Math.max(...surfaceGeometry(surface()).corners.map(p => p.y)),
    "Vertical clearance to the highest corner of the assigned flat screen; negative means above the ceiling. Not rigging or structural clearance approval.",
  );
  add(
    "viewerDistanceM",
    "Viewer to screen centre",
    "m",
    VIEW,
    () => viewing().distanceM,
  );
  add(
    "viewerSide",
    "Viewer side of screen",
    "front/back/coplanar",
    VIEW,
    () => viewing().side,
  );
  add(
    "viewerIncidenceDeg",
    "Viewing angle off the screen axis",
    "degrees",
    VIEW,
    () => viewing().incidenceDegrees,
  );
  add(
    "viewerHorizontalSpanDeg",
    "Horizontal angle the screen fills",
    "degrees",
    VIEW,
    () => viewing().horizontalSpanDegrees,
  );
  add(
    "viewerVerticalSpanDeg",
    "Vertical angle the screen fills",
    "degrees",
    VIEW,
    () => viewing().verticalSpanDegrees,
  );

  const inputs: AvInputRow[] = (
    Object.keys(AV_INPUT_LABELS) as AvInputId[]
  ).map((id) => {
    const e = p[id];
    return {
      id,
      ...AV_INPUT_LABELS[id],
      state: e.state,
      source: e.state === "missing" ? null : e.source,
      reference: e.state === "missing" ? null : e.reference,
      value: e.state === "missing" ? null : e.value,
    };
  });
  const blocked = results.filter((r) => r.evidence === "blocked");
  return {
    inputs,
    results,
    /** Questions for the installer handoff (#140): one per missing input. */
    unresolved: inputs
      .filter((i) => i.state === "missing")
      .map((i) => ({
        input: i.id,
        question: `${i.label} (${i.unit}) is missing`,
        blocks: blocked
          .filter((r) => r.missing.includes(i.id))
          .map((r) => r.id),
      })),
    notice:
      "Ideal flat-surface geometry from the inputs shown. Results are measured only when every input is measured; nothing here is exact or verified against equipment.",
  };
}
