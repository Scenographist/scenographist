import { useId } from "react";
import { Input } from "@/components/ui/input";
import { chordError, circleSegments, plateBoreClearance, type PlateBoreRecipe } from "@shared/native-cad/analytic";

export const defaultBoreRecipe: PlateBoreRecipe = {
  version: 3, units: "m", id: "plate", revision: 0, kind: "plate-bore",
  width: 0.5, height: 0.4, thickness: 0.02,
  bore: { id: "bore", center: [0.05, 0], radius: 0.1 },
  workplane: { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0] },
  tolerance: 1e-7, chordError: 0.001, maximumSegments: 4096,
};

const labels = {
  diameter: "Hole diameter (mm)", centreU: "Centre U (mm)", centreV: "Centre V (mm)",
  width: "Plate width (mm)", height: "Plate height (mm)", thickness: "Plate thickness (mm)",
  chordError: "Maximum chord error (mm)", maximumSegments: "Maximum circle segments",
};
type Field = keyof typeof labels;
export type BoreEdits = Partial<Record<Field, string>>;
const distance = (metres: number) => Number((metres * 1000).toPrecision(12)).toString();

export function boreWithEdits(base: PlateBoreRecipe, edits: BoreEdits): PlateBoreRecipe {
  const number = (field: Field, fallback: number, scale = 1000) => {
    const value = edits[field];
    if (value === undefined) return fallback;
    if (!value.trim() || !Number.isFinite(Number(value))) throw new Error(`Enter a number for ${labels[field].toLowerCase()}.`);
    return Number(value) / scale;
  };
  return {
    ...base,
    width: number("width", base.width), height: number("height", base.height), thickness: number("thickness", base.thickness),
    chordError: number("chordError", base.chordError), maximumSegments: number("maximumSegments", base.maximumSegments, 1),
    bore: {
      ...base.bore,
      center: [number("centreU", base.bore.center[0]), number("centreV", base.bore.center[1])],
      radius: number("diameter", base.bore.radius * 2) / 2,
    },
  };
}

export function BoreFields({ base, edits, onChange }: { base: PlateBoreRecipe; edits: BoreEdits; onChange: (edits: BoreEdits) => void }) {
  const hint = useId();
  const field = (name: Field, value: string) => (
    <label className="block min-w-0">
      {labels[name]}
      <Input className="h-11" type="number" step={name === "maximumSegments" ? 1 : "any"}
        value={edits[name] ?? value} onChange={event => onChange({ ...edits, [name]: event.target.value })} />
    </label>
  );
  return (
    <div className="space-y-2" aria-describedby={hint}>
      <h4 className="font-serif text-xl leading-tight">Round through-hole</h4>
      <p id={hint} className="text-muted-foreground">Centre coordinates are relative to the plate support plane. The cut passes through the plate.</p>
      {field("diameter", distance(base.bore.radius * 2))}
      <div className="grid grid-cols-2 gap-2">
        {field("centreU", distance(base.bore.center[0]))}
        {field("centreV", distance(base.bore.center[1]))}
      </div>
      <details className="rounded border px-2">
        <summary className="min-h-11 cursor-pointer py-3">Plate and display mesh</summary>
        <div className="space-y-2 pb-2">
          {field("width", distance(base.width))}
          {field("height", distance(base.height))}
          {field("thickness", distance(base.thickness))}
          {field("chordError", distance(base.chordError))}
          {field("maximumSegments", String(base.maximumSegments))}
        </div>
      </details>
    </div>
  );
}

export function BoreReadout({ spec, preview, triangles }: { spec: PlateBoreRecipe; preview?: boolean; triangles?: number }) {
  const segments = circleSegments(spec.bore.radius, spec.chordError, spec.maximumSegments);
  return (
    <section aria-label={preview ? "Analytic hole preview" : "Saved analytic hole"} className="space-y-1 rounded border p-2">
      <h4 className="font-serif text-lg leading-tight">{preview ? "Analytic hole preview" : "Saved analytic hole"}</h4>
      <p>Diameter {distance(2 * spec.bore.radius)} mm · clearance {distance(plateBoreClearance(spec))} mm</p>
      <p className="break-words">{spec.bore.id} · centre U {distance(spec.bore.center[0])} mm, V {distance(spec.bore.center[1])} mm</p>
      <p className="text-muted-foreground">Display mesh · {segments} circle segments{triangles === undefined ? "" : ` · ${triangles} triangles`}</p>
      <p className="text-muted-foreground">Chord error {distance(chordError(spec.bore.radius, segments))} mm of {distance(spec.chordError)} mm allowed</p>
    </section>
  );
}
