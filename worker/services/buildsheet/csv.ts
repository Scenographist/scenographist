/**
 * Cut list CSV (#24). Two header lines state the fidelity and the unchecked
 * dimensions on the face of the file, then one row per part in millimetres.
 * The export handler (#20) calls cutListCsv for one file per queue message.
 */
import { csvGuard } from "../../../shared/csv-guard";
import { millimetres } from "../../../shared/units";
import type { TemplatePart } from "./templates";

export const CSV_COLUMNS = [
  "Part no",
  "Name",
  "Quantity",
  "Length (mm)",
  "Width (mm)",
  "Thickness (mm)",
  "Material",
  "Notes",
];

export interface CutListInput {
  sceneTitle: string;
  pieceName: string;
  fidelity: "exact" | "visual_only";
  parts: TemplatePart[];
  dimensions: Array<{ key: string; label: string; valueM: number; checked: boolean }>;
}

const cell = (v: string | number) => {
  const s = typeof v === "string" ? csvGuard(v) : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const mm = millimetres;
export const fidelityLabel = (f: "exact" | "visual_only") =>
  f === "exact" ? "exact" : "visual only";

export function cutListCsv(input: CutListInput): string {
  const unchecked = input.dimensions.filter((d) => !d.checked);
  const lines = [
    [
      "# Cut list",
      input.sceneTitle,
      input.pieceName,
      `Geometry: ${fidelityLabel(input.fidelity)}`,
      "Lengths in mm",
    ],
    [
      "# Unchecked dimensions",
      unchecked.length
        ? unchecked.map((d) => `${d.label} ${mm(d.valueM)} mm (UNCHECKED)`).join("; ")
        : "none",
    ],
    CSV_COLUMNS,
    ...input.parts.map((p) => [
      p.partNo,
      p.name,
      p.quantity,
      mm(p.lengthM),
      mm(p.widthM),
      mm(p.thicknessM),
      p.material,
      p.notes,
    ]),
  ];
  return lines.map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
}
