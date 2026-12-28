// Furniture, fixtures and equipment schedule and finishes board (#18).
// handoff-packages (#20) calls scheduleRows for the schedule CSV.
import { csvGuard } from "../../csv-guard";
import { resized } from "../../resize";
import { materialName, paletteOf, SceneValidationError, type Scene, type SceneObject, type SceneOp, type SceneViolation } from "../../scene";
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
export interface CatalogueReplacementPreview {
  revision:number;
  changed:number;
  rows:{key:string;item:string;objectIds:string[]}[];
  affected:{id:string;name:string;from:string|null;to:string|null;assetRemoved:boolean}[];
  skipped:{id:string;name:string;reason:string}[];
  parts:{id:string;name:string;ownerId:string}[];
  createdMaterial:{id:string;name:string}|null;
  violations:SceneViolation[];
  warnings:string[];
}
export interface CatalogueReplacementRequest {
  baseRevision:number;
  objectIds:string[];
  itemId:string;
  overrideFinish:boolean;
}
/** Group by asset (else normalized name), exact nominal dimensions and finish. */
export function scheduleRows(objects: SceneObject[]): ScheduleRow[] {
  const rows = new Map<string, ScheduleRow>();
  for (const o of objects.filter(isFurniture)) {
    // Independent sizes and finish assignments are distinct line items even
    // when instances share one mesh. Never widen a replacement via rounding.
    const key = JSON.stringify([o.asset ?? o.name.trim().toLowerCase(), o.size.width, o.size.depth, o.size.height, o.material]);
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
export function scheduleCsv(rows: ScheduleRow[], scene?: Pick<Scene,'settings'>) {
  const cell = (v: string | number | null) => {
    const s = v === null ? "" : typeof v === "string" ? csvGuard(v) : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const dimension = (v: number) => v !== 0 && Math.abs(v) < 0.001 ? String(v) : v.toFixed(3);
  return [
    ["Item", "Quantity", "Width (m)", "Depth (m)", "Height (m)", "Finish", "Notes", "Provenance", "Finish ID"].join(","),
    ...rows.map((r) =>
      [
        r.item,
        r.quantity,
        dimension(r.width),
        dimension(r.depth),
        dimension(r.height),
        scene ? materialName(scene,r.finish) : r.finish,
        r.notes,
        r.provenance.every((p) => p === "exact") ? "exact" : "visual only",
        scene && paletteOf(scene)?.materials.some(m=>m.id===r.finish) ? r.finish : '',
      ]
        .map(cell)
        .join(","),
    ),
  ].join("\n");
}
export interface Finish {
  key: string;
  name: string;
  /** A CSS colour for the board's swatch. */
  swatch: string;
  objects: { id: string; name: string }[];
}
// Swatch colours for common finish words. A material given as a hex colour
// is shown as itself; anything else gets a stable muted hue from its name.
const finishColours: [RegExp, string][] = [
  [/walnut/i, "#5c3d2e"],
  [/oak/i, "#c49a6c"],
  [/(birch|maple|ash|pine)/i, "#dcc39a"],
  [/(wood|timber|veneer)/i, "#a87b51"],
  [/(steel|metal|alumin)/i, "#9aa3ab"],
  [/(brass|gold)/i, "#c9a443"],
  [/(copper|bronze)/i, "#b87333"],
  [/(stone|marble)/i, "#d8d4cc"],
  [/(concrete|cement)/i, "#a3a3a0"],
  [/terracotta/i, "#c8643c"],
  [/brick/i, "#a0522d"],
  [/glass/i, "#bfe3ea"],
  [/laminate/i, "#e7e2d6"],
  [/(fabric|textile|wool|linen)/i, "#8b8fa3"],
  [/leather/i, "#7b4a2e"],
  [/(white|plaster)/i, "#f2f0eb"],
  [/black/i, "#222222"],
];
export function finishSwatch(name: string): string {
  const trimmed = name.trim();
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(trimmed)) return trimmed.toLowerCase();
  for (const [re, colour] of finishColours) if (re.test(trimmed)) return colour;
  let h = 0;
  for (const c of trimmed.toLowerCase()) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${h} 25% 55%)`;
}
export function finishesBoard(objects: SceneObject[], scene?: Pick<Scene,'settings'>): Finish[] {
  const map = new Map<string, Finish>();
  for (const o of objects) {
    if (!o.material) continue;
    const name = scene ? materialName(scene,o.material)! : o.material;
    const f = map.get(o.material) ?? { key:o.material, name, swatch: scene ? paletteOf(scene)?.materials.find(m=>m.id===o.material)?.color ?? finishSwatch(name) : finishSwatch(name), objects: [] };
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

/**
 * Schedule rows touched by a selection: every row that holds a selected
 * furniture object. Replacing from the catalogue applies to whole rows, so
 * the schedule never splits one line item into two by accident.
 */
export function selectedRows(objects: SceneObject[], selected: string[]) {
  const ids = new Set(selected);
  return scheduleRows(objects).filter((r) => r.objectIds.some((id) => ids.has(id)));
}

/** Operations that swap every object of the given rows for a catalogue item, each resting where it stood. */
export function catalogueReplaceOps(objects: SceneObject[], rows: ScheduleRow[], item: CatalogueItem, options: { material?: string; overrideFinish?: boolean } = {}): SceneOp[] {
  const byId = new Map(objects.map((o) => [o.id, o]));
  return rows.flatMap((r) =>
    r.objectIds.flatMap((id): SceneOp[] => {
      const target = byId.get(id);
      if (!target || target.locked) return [];
      const note = `Catalogue: ${item.id}`;
      const notes = target.notes?.split('\n').includes(note) ? target.notes : [target.notes, note].filter(Boolean).join('\n');
      if(notes.length>2000) throw new SceneValidationError([{code:'invalid-operation',message:'Catalogue reference would exceed the note limit; shorten notes before replacement',objectIds:[id]}]);
      return [
        ...(target.asset ? [{type:'set asset' as const,id,asset:null}] : []),
        { type: "rename", id, name: item.name },
        { type: "resize", id, size: { width: item.width, depth: item.depth, height: item.height } },
        { type: "move", id, position: resized(target, { width: item.width, depth: item.depth, height: item.height }).position },
        { type: "set material", id, material: options.overrideFinish ? options.material ?? item.finish : target.material ?? options.material ?? item.finish },
        { type: "set notes", id, notes },
      ];
    }),
  );
}
