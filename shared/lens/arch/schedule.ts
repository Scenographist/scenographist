// Furniture, fixtures and equipment schedule and finishes board (#18).
// handoff-packages (#20) calls scheduleRows for the schedule CSV.
import type { SceneObject } from "../../scene";
import { isFurniture } from "./plan";

export interface ScheduleRow {
  key: string;
  item: string;
  quantity: number;
  width: number;
  depth: number;
  height: number;
  finish: string | null;
  notes: string | null;
  objectIds: string[];
  provenance: SceneObject["provenance"][];
}
/** Group by asset reference, else by name and size to the centimetre. */
export function scheduleRows(objects: SceneObject[]): ScheduleRow[] {
  const rows = new Map<string, ScheduleRow>();
  for (const o of objects.filter(isFurniture)) {
    const cm = (v: number) => Math.round(v * 100);
    const key = o.asset
      ? `asset:${o.asset}`
      : `${o.name.trim().toLowerCase()}:${cm(o.size.width)}x${cm(o.size.depth)}x${cm(o.size.height)}:${o.material ?? ""}`;
    const row = rows.get(key) ?? {
      key,
      item: o.name,
      quantity: 0,
      width: o.size.width,
      depth: o.size.depth,
      height: o.size.height,
      finish: o.material,
      notes: o.notes,
      objectIds: [],
      provenance: [],
    };
    row.quantity++;
    row.objectIds.push(o.id);
    row.provenance.push(o.provenance);
    if (!row.notes && o.notes) row.notes = o.notes;
    rows.set(key, row);
  }
  return Array.from(rows.values()).sort((a, b) => a.item.localeCompare(b.item));
}
export function scheduleCsv(rows: ScheduleRow[]) {
  const cell = (v: string | number | null) => {
    const s = v === null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [
    ["Item", "Quantity", "Width (m)", "Depth (m)", "Height (m)", "Finish", "Notes", "Provenance"].join(","),
    ...rows.map((r) =>
      [
        r.item,
        r.quantity,
        r.width.toFixed(3),
        r.depth.toFixed(3),
        r.height.toFixed(3),
        r.finish,
        r.notes,
        r.provenance.every((p) => p === "exact") ? "exact" : "visual only",
      ]
        .map(cell)
        .join(","),
    ),
  ].join("\n");
}
export interface Finish {
  name: string;
  objects: { id: string; name: string }[];
}
export function finishesBoard(objects: SceneObject[]): Finish[] {
  const map = new Map<string, Finish>();
  for (const o of objects) {
    if (!o.material) continue;
    const f = map.get(o.material) ?? { name: o.material, objects: [] };
    f.objects.push({ id: o.id, name: o.name });
    map.set(o.material, f);
  }
  return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
}
/**
 * First-party catalogue of generic items at common nominal sizes, shipped as
 * a static list (no table, no third-party data, no licence to verify). The
 * open question on #18 settled here: a static list in shared/.
 */
export const catalogue = [
  { id: "chair-dining", name: "Dining chair", category: "seating", width: 0.45, depth: 0.5, height: 0.85, finish: "Oak", notes: "Generic" },
  { id: "chair-lounge", name: "Lounge chair", category: "seating", width: 0.8, depth: 0.85, height: 0.75, finish: "Fabric", notes: "Generic" },
  { id: "sofa-3", name: "Three-seat sofa", category: "seating", width: 2.1, depth: 0.9, height: 0.8, finish: "Fabric", notes: "Generic" },
  { id: "stool-bar", name: "Bar stool", category: "seating", width: 0.4, depth: 0.4, height: 0.75, finish: "Steel", notes: "Generic" },
  { id: "table-dining-6", name: "Dining table, six", category: "tables", width: 1.8, depth: 0.9, height: 0.75, finish: "Oak", notes: "Generic" },
  { id: "table-cafe", name: "Café table", category: "tables", width: 0.7, depth: 0.7, height: 0.75, finish: "Laminate", notes: "Generic" },
  { id: "table-coffee", name: "Coffee table", category: "tables", width: 1.2, depth: 0.6, height: 0.4, finish: "Walnut", notes: "Generic" },
  { id: "desk", name: "Desk", category: "work", width: 1.6, depth: 0.8, height: 0.74, finish: "Laminate", notes: "Generic" },
  { id: "bed-double", name: "Double bed", category: "beds", width: 1.4, depth: 2.0, height: 0.5, finish: "Fabric", notes: "Generic" },
  { id: "cabinet-low", name: "Low cabinet", category: "storage", width: 1.2, depth: 0.45, height: 0.75, finish: "Oak", notes: "Generic" },
  { id: "planter-large", name: "Large planter", category: "landscape", width: 0.6, depth: 0.6, height: 0.9, finish: "Terracotta", notes: "Generic" },
  { id: "counter-bar", name: "Bar counter section", category: "fixtures", width: 2.4, depth: 0.6, height: 1.1, finish: "Stone", notes: "Generic" },
] as const;
export type CatalogueItem = (typeof catalogue)[number];
