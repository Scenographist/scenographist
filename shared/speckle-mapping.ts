/**
 * Speckle read-only import (#143): the pure mapping from one Speckle model
 * version to scene objects. No network, no storage, no clock. The adapter in
 * worker/services/speckle-import.ts reads the version through an injected
 * client and calls this.
 *
 * How the source survives the import (docs/speckle-import.md):
 *  - Source ids: each element's host id (Revit UniqueId, Rhino object GUID),
 *    which Speckle sends as `applicationId`. Speckle's own object `id` is a
 *    content hash and changes whenever the element changes, so it cannot
 *    match an element across versions. It is never used as the identity.
 *  - Units: every length is converted from the declared Speckle units to
 *    metres with the factor shown in the preview. Missing or unknown units
 *    are refused, never assumed.
 *  - Axis: Revit and Rhino are right-handed Z-up; scenes are right-handed
 *    Y-up. Source (x, y, z) becomes scene (x, z, -y), the inverse of the
 *    export side's toZUp (worker/services/export/geometry.ts). It is a proper
 *    rotation, so an axis-aligned box stays an axis-aligned box.
 *  - Origin offset: the scene position, in metres, of the source origin.
 *    It is part of the selection, is kept in the preview, receipt and scene
 *    setting, and is never silently zeroed.
 */
import { z } from "zod";
import { METRES_PER_FOOT, METRES_PER_INCH } from "./units";
import { registerKind, registerSceneSetting, type Scene, type SceneObject, type SceneObjectInput } from "./scene";

/** Scene object kind for an imported source element. Boxes of venue geometry may touch or overlap. */
export const SOURCE_ELEMENT_KIND = "source-element";
/** Scene setting that records which version of each Speckle model a scene holds. */
export const SPECKLE_SETTING_KEY = "connect-speckle";

/** The scene log source of an import. The scene accepts the kind and the setting from this source only. */
export const SPECKLE_SCENE_SOURCE = "connect:speckle";

/** Most elements one version may map to (the scene's own object budget is 500). */
export const MAX_IMPORT_ELEMENTS = 400;
/** Most objects read from a version's object closure before giving up. */
export const MAX_CLOSURE_OBJECTS = 20_000;
/** Most vertex coordinates (3 per vertex) read across all display meshes. */
export const MAX_VERTEX_COORDINATES = 3_000_000;
/** How deep collections may nest under the root. */
export const MAX_COLLECTION_DEPTH = 16;
/** Positions and sizes are kept to the micrometre so float noise never reads as a change. */
export const COORDINATE_STEP_M = 1e-6;
/** The stated import tolerance for dimensions, in metres. */
export const DIMENSION_TOLERANCE_M = 0.0005;

/**
 * Speckle unit strings (Speckle.Core Units) and the factor to metres. Imperial
 * factors reuse shared/units.ts. "none" and anything else is refused.
 */
const UNIT_FACTORS: Record<string, number> = {
  mm: 0.001,
  cm: 0.01,
  m: 1,
  km: 1000,
  in: METRES_PER_INCH,
  ft: METRES_PER_FOOT,
  yd: 3 * METRES_PER_FOOT,
  mi: 5280 * METRES_PER_FOOT,
  us_ft: 1200 / 3937,
};
const UNIT_ALIASES: Record<string, string> = {
  millimeter: "mm", millimeters: "mm", millimetre: "mm", millimetres: "mm",
  centimeter: "cm", centimeters: "cm", centimetre: "cm", centimetres: "cm",
  meter: "m", meters: "m", metre: "m", metres: "m",
  kilometer: "km", kilometers: "km", kilometre: "km", kilometres: "km",
  inch: "in", inches: "in", foot: "ft", feet: "ft", yard: "yd", yards: "yd", mile: "mi", miles: "mi",
  "us survey feet": "us_ft", "us survey foot": "us_ft",
};

/** Canonical Speckle unit name and its factor to metres, or null when it is unknown. */
export function speckleUnits(raw: unknown): { source: string; toMetres: number } | null {
  if (typeof raw !== "string") return null;
  const key = raw.trim().toLowerCase();
  const unit = UNIT_FACTORS[key] !== undefined ? key : UNIT_ALIASES[key];
  return unit ? { source: unit, toMetres: UNIT_FACTORS[unit] } : null;
}

export type Vec3 = { x: number; y: number; z: number };
const snap = (v: number) => {
  const r = Math.round(v / COORDINATE_STEP_M) * COORDINATE_STEP_M;
  return Object.is(r, -0) ? 0 : Number(r.toFixed(6));
};

/** Source point (source units, Z-up) to scene metres (Y-up), placed at the origin offset. */
export function sourceToScene(p: Vec3, toMetres: number, originOffset: Vec3): Vec3 {
  return {
    x: p.x * toMetres + originOffset.x,
    y: p.z * toMetres + originOffset.y,
    z: -p.y * toMetres + originOffset.z,
  };
}

/** The inverse of sourceToScene: scene metres back to source units, Z-up. */
export function sceneToSource(p: Vec3, toMetres: number, originOffset: Vec3): Vec3 {
  return {
    x: (p.x - originOffset.x) / toMetres,
    y: -(p.z - originOffset.z) / toMetres,
    z: (p.y - originOffset.y) / toMetres,
  };
}

/* ---------------------------------------------------------------- scene ids */

const ident = z.string().min(1).max(200);
export const sourceElementParamsSchema = z
  .object({
    connector: z.literal("speckle"),
    /** Which model the element came from: host/projectId/modelId. */
    model: z.string().min(1).max(700),
    /** The stable host id (Speckle applicationId). */
    sourceId: ident,
    speckleType: z.string().min(1).max(300),
  })
  .strict();
export type SourceElementParams = z.infer<typeof sourceElementParamsSchema>;

const vec = z.object({ x: z.number().finite(), y: z.number().finite(), z: z.number().finite() }).strict();
export const speckleSettingSchema = z
  .object({
    models: z
      .array(
        z
          .object({
            model: z.string().min(1).max(700),
            versionId: ident,
            units: z.object({ source: z.string().min(1).max(20), toMetres: z.number().positive() }).strict(),
            originOffset: vec,
            /** Scene revision the version was applied at. */
            revision: z.number().int().nonnegative(),
            appliedAt: z.string().datetime({ offset: true }),
            exchangeId: ident,
          })
          .strict(),
      )
      .max(20),
  })
  .strict();
export type SpeckleSetting = z.infer<typeof speckleSettingSchema>;

let registered = false;
/** Registers the source-element kind and the connect-speckle setting once per runtime. */
export function registerSpeckleScene() {
  if (registered) return;
  registered = true;
  registerKind(SOURCE_ELEMENT_KIND, { params: sourceElementParamsSchema, overlap: false, bounds: true });
  registerSceneSetting(SPECKLE_SETTING_KEY, speckleSettingSchema);
}
registerSpeckleScene();

export interface ModelRef {
  host: string;
  projectId: string;
  modelId: string;
}
export const modelKey = (m: ModelRef) => `${m.host}/${m.projectId}/${m.modelId}`;

/** Deterministic scene object id for a source element of a model: spk_ + 24 hex of SHA-256. */
export async function sceneIdFor(model: ModelRef, sourceId: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${modelKey(model)}\n${sourceId}`));
  return `spk_${Array.from(new Uint8Array(digest)).slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/* ------------------------------------------------------------ source reader */

/** A Speckle object as the closure returns it. Only the fields read here are typed. */
export interface SpeckleObject {
  id: string;
  speckle_type: string;
  applicationId?: string | null;
  units?: string | null;
  name?: string | null;
  category?: string | null;
  elements?: unknown[];
  displayValue?: unknown;
  vertices?: unknown;
  [key: string]: unknown;
}

export type ReadIssue =
  | { kind: "no_source_id"; speckleId: string; speckleType: string }
  | { kind: "no_display_mesh"; sourceId: string; speckleType: string };

export type ReadRefusal =
  | { reason: "unknown_units"; units: string | null; speckleId: string }
  | { reason: "duplicate_source_id"; sourceIds: string[] }
  | { reason: "too_large"; limit: "closure_objects" | "elements" | "vertex_coordinates" | "depth"; max: number }
  | { reason: "malformed_source"; detail: string };

export interface SourceElement {
  sourceId: string;
  speckleType: string;
  name: string;
  units: { source: string; toMetres: number };
  /** Axis-aligned bounds of the element's display meshes, in source units, Z-up. */
  min: Vec3;
  max: Vec3;
}

export interface SourceRead {
  /** The root's declared units (what the preview shows). */
  units: { source: string; toMetres: number };
  elements: SourceElement[];
  /** Elements that were read but cannot be imported, with why. */
  skipped: ReadIssue[];
}

const isRef = (v: unknown): v is { referencedId: string } =>
  !!v && typeof v === "object" && typeof (v as { referencedId?: unknown }).referencedId === "string";

/**
 * Read a version's object closure into importable elements. Walks the root's
 * `elements` (collections nest), takes every object with display meshes, and
 * bounds its mesh vertices. Pure and bounded; refuses rather than guesses.
 */
export function readSourceVersion(rootId: string, closure: SpeckleObject[]): { ok: true; read: SourceRead } | { ok: false; refusal: ReadRefusal } {
  if (closure.length > MAX_CLOSURE_OBJECTS) return { ok: false, refusal: { reason: "too_large", limit: "closure_objects", max: MAX_CLOSURE_OBJECTS } };
  const byId = new Map<string, SpeckleObject>();
  for (const o of closure) {
    if (!o || typeof o !== "object" || typeof o.id !== "string" || typeof o.speckle_type !== "string")
      return { ok: false, refusal: { reason: "malformed_source", detail: "object without id or speckle_type" } };
    byId.set(o.id, o);
  }
  const root = byId.get(rootId);
  if (!root) return { ok: false, refusal: { reason: "malformed_source", detail: "root object missing from closure" } };
  const rootUnits = speckleUnits(root.units);
  if (!rootUnits) return { ok: false, refusal: { reason: "unknown_units", units: typeof root.units === "string" ? root.units : null, speckleId: root.id } };

  const resolve = (v: unknown): SpeckleObject | null => {
    if (isRef(v)) return byId.get(v.referencedId) ?? null;
    return v && typeof v === "object" && typeof (v as SpeckleObject).speckle_type === "string" ? (v as SpeckleObject) : null;
  };
  const elements: SourceElement[] = [];
  const skipped: ReadIssue[] = [];
  const seen = new Map<string, number>();
  let coordinates = 0;
  let refusal: ReadRefusal | null = null;

  const meshesOf = (o: SpeckleObject): SpeckleObject[] => {
    const dv = o.displayValue;
    const list = Array.isArray(dv) ? dv : dv === undefined || dv === null ? [] : [dv];
    return list.map(resolve).filter((m): m is SpeckleObject => !!m && Array.isArray(m.vertices));
  };

  const visit = (o: SpeckleObject, depth: number, inherited: { source: string; toMetres: number }) => {
    if (refusal) return;
    if (depth > MAX_COLLECTION_DEPTH) { refusal = { reason: "too_large", limit: "depth", max: MAX_COLLECTION_DEPTH }; return; }
    let units = inherited;
    if (o.units !== undefined && o.units !== null) {
      const u = speckleUnits(o.units);
      if (!u) { refusal = { reason: "unknown_units", units: String(o.units), speckleId: o.id }; return; }
      units = u;
    }
    const meshes = o === root ? [] : meshesOf(o);
    const appId = typeof o.applicationId === "string" && o.applicationId.trim() ? o.applicationId.trim() : null;
    if (o !== root && (meshes.length || o.displayValue !== undefined)) {
      if (!appId) skipped.push({ kind: "no_source_id", speckleId: o.id, speckleType: o.speckle_type });
      else if (!meshes.length) skipped.push({ kind: "no_display_mesh", sourceId: appId, speckleType: o.speckle_type });
      else {
        seen.set(appId, (seen.get(appId) ?? 0) + 1);
        const min = { x: Infinity, y: Infinity, z: Infinity }, max = { x: -Infinity, y: -Infinity, z: -Infinity };
        for (const mesh of meshes) {
          const mu = mesh.units === undefined || mesh.units === null ? units : speckleUnits(mesh.units);
          if (!mu) { refusal = { reason: "unknown_units", units: String(mesh.units), speckleId: mesh.id }; return; }
          const v = mesh.vertices as unknown[];
          coordinates += v.length;
          if (coordinates > MAX_VERTEX_COORDINATES) { refusal = { reason: "too_large", limit: "vertex_coordinates", max: MAX_VERTEX_COORDINATES }; return; }
          if (v.length % 3 || !v.every((n) => typeof n === "number" && Number.isFinite(n))) {
            refusal = { reason: "malformed_source", detail: `mesh ${mesh.id} has invalid vertices` };
            return;
          }
          // Mesh vertices in the mesh's units, expressed in the element's units.
          const k = mu.toMetres / units.toMetres;
          for (let i = 0; i < v.length; i += 3) {
            const x = (v[i] as number) * k, y = (v[i + 1] as number) * k, zz = (v[i + 2] as number) * k;
            min.x = Math.min(min.x, x); min.y = Math.min(min.y, y); min.z = Math.min(min.z, zz);
            max.x = Math.max(max.x, x); max.y = Math.max(max.y, y); max.z = Math.max(max.z, zz);
          }
        }
        if (!Number.isFinite(min.x)) skipped.push({ kind: "no_display_mesh", sourceId: appId, speckleType: o.speckle_type });
        else {
          const name = [o.name, o.category, o.speckle_type.split(/[.:]/).at(-1)].find((s) => typeof s === "string" && s.trim()) as string;
          elements.push({ sourceId: appId, speckleType: o.speckle_type.slice(0, 300), name: name.trim().slice(0, 200), units, min, max });
          if (elements.length > MAX_IMPORT_ELEMENTS) { refusal = { reason: "too_large", limit: "elements", max: MAX_IMPORT_ELEMENTS }; return; }
        }
      }
    }
    for (const child of Array.isArray(o.elements) ? o.elements : []) {
      const c = resolve(child);
      if (c) visit(c, depth + 1, units);
      if (refusal) return;
    }
  };
  visit(root, 0, rootUnits);
  if (refusal) return { ok: false, refusal };
  const duplicates = Array.from(seen).filter(([, n]) => n > 1).map(([id]) => id).sort();
  if (duplicates.length) return { ok: false, refusal: { reason: "duplicate_source_id", sourceIds: duplicates } };
  elements.sort((a, b) => (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0));
  return { ok: true, read: { units: rootUnits, elements, skipped } };
}

/* ----------------------------------------------------------------- mapping */

/** One source element as a locked, read-only scene object, in scene metres. */
export async function sceneObjectFor(model: ModelRef, e: SourceElement, originOffset: Vec3): Promise<SceneObjectInput> {
  const a = sourceToScene(e.min, e.units.toMetres, originOffset);
  const b = sourceToScene(e.max, e.units.toMetres, originOffset);
  const lo = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), z: Math.min(a.z, b.z) };
  const hi = { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y), z: Math.max(a.z, b.z) };
  // A flat element (a floor slab drawn as a surface) still needs a positive size.
  const size = (lo: number, hi: number) => Math.max(snap(hi - lo), COORDINATE_STEP_M);
  return {
    id: await sceneIdFor(model, e.sourceId),
    parentId: null,
    name: e.name,
    group: "set",
    role: "venue (Speckle, read only)",
    kind: SOURCE_ELEMENT_KIND,
    params: { connector: "speckle", model: modelKey(model), sourceId: e.sourceId, speckleType: e.speckleType } satisfies SourceElementParams,
    position: { x: snap((lo.x + hi.x) / 2), y: snap((lo.y + hi.y) / 2), z: snap((lo.z + hi.z) / 2) },
    size: { width: size(lo.x, hi.x), height: size(lo.y, hi.y), depth: size(lo.z, hi.z) },
    rotation: { x: 0, y: 0, z: 0 },
    status: "blockout",
    asset: null,
    material: null,
    notes: null,
    visible: true,
    locked: true,
  };
}

/** Scene objects that came from this model, keyed by source id. */
export function importedObjects(scene: Pick<Scene, "objects">, model: ModelRef): Map<string, SceneObject> {
  const key = modelKey(model);
  const out = new Map<string, SceneObject>();
  for (const o of scene.objects) {
    if (o.kind !== SOURCE_ELEMENT_KIND) continue;
    const p = sourceElementParamsSchema.safeParse(o.params);
    if (p.success && p.data.model === key) out.set(p.data.sourceId, o);
  }
  return out;
}

/** The version of this model the scene holds, as recorded when it was applied. */
export function appliedVersion(scene: Pick<Scene, "settings">, model: ModelRef): SpeckleSetting["models"][number] | null {
  const parsed = speckleSettingSchema.safeParse(scene.settings[SPECKLE_SETTING_KEY]);
  return parsed.success ? (parsed.data.models.find((m) => m.model === modelKey(model)) ?? null) : null;
}

/** Key-order independent JSON, so a stored object compares equal to a freshly mapped one. */
const canonical = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(canonical).join(",")}]`
    : v && typeof v === "object"
      ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`
      : JSON.stringify(v);
const comparable = (o: SceneObjectInput | SceneObject) =>
  canonical([o.name, o.group, o.role, o.kind, o.params, o.position, o.size, o.rotation, o.status, o.asset, o.material, o.notes, o.visible, o.locked, o.parentId]);

export interface ImportDiff {
  added: SceneObjectInput[];
  changed: { before: SceneObject; after: SceneObjectInput }[];
  removed: SceneObject[];
  unchanged: SceneObject[];
}

/** Deterministic diff of a mapped version against what the scene holds from the same model. */
export function diffImport(current: Map<string, SceneObject>, wanted: { sourceId: string; object: SceneObjectInput }[]): ImportDiff {
  const diff: ImportDiff = { added: [], changed: [], removed: [], unchanged: [] };
  const keep = new Set<string>();
  for (const { sourceId, object } of wanted) {
    keep.add(sourceId);
    const before = current.get(sourceId);
    if (!before) diff.added.push(object);
    else if (before.id !== object.id || comparable(before) !== comparable(object)) diff.changed.push({ before, after: object });
    else diff.unchanged.push(before);
  }
  for (const [sourceId, o] of Array.from(current).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) if (!keep.has(sourceId)) diff.removed.push(o);
  return diff;
}
