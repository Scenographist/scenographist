/**
 * Build-sheet persistence (#24): pieces, parts and per-dimension checks in D1.
 *
 * A sheet is available only for objects whose server-derived provenance is
 * "exact" and whose kind has a template. Generated objects ("visual only") get
 * a blocked state; they are rebuilt as exact geometry, never converted.
 */
import { displayUnitsFor, type DisplayUnits } from "../../../shared/units";
import type { Env } from "../../env";
import type { Scene, SceneObject } from "../../../shared/scene";
import { toScene } from "../../db/rows";
import { ownedScene } from "../scene";
import { id as prefixedId, now } from "../../lib/ids";
import { notFound } from "../../lib/errors";
import {
  templateFor,
  type Dimension,
  type Primitive,
  type TemplatePart,
  type TemplateResult,
} from "./templates";
import { drawingScale } from "./drawing-scale";
import { CREDIT } from "../pricing";

export const BLOCKED_REASON =
  "This object is generated, so its geometry is visual only. A workshop cannot build from it. Rebuild it as exact geometry to get a build sheet.";
export const STEP_UNAVAILABLE_REASON =
  "No STEP file: this piece's geometry is visual only. Rebuild it as exact geometry first.";
/** STEP for exact template pieces (#33): written in the Worker, no provider, no credits. */
export const STEP_NOTE =
  "STEP AP214, millimetres, Z up: one solid per exact template primitive (the assembled masses, not individual cut parts). Check the dimensions marked * before cutting.";
export const unavailableReason = (kind: string) =>
  `No build-sheet template exists for the kind "${kind}". Templates exist for platform, stair and stepped_platform.`;

export interface PieceRow {
  id: string;
  user_id: string;
  scene_id: string;
  object_id: string;
  template: string;
  params: string;
  source_kind: "template" | "cad_provider";
  source_text: string;
  fidelity: "exact" | "visual_only";
  step_r2_key: string | null;
  job_id: string | null;
  status: string;
  created_at: string;
  updated_at: string;
}
interface PartRow {
  piece_id: string;
  part_no: number;
  name: string;
  quantity: number;
  length_m: number;
  width_m: number;
  thickness_m: number;
  material: string;
  notes: string;
}
interface CheckRow {
  piece_id: string;
  dim_key: string;
  value_m: number;
  checked: number;
  checked_by: string | null;
  checked_at: string | null;
}

type ObjectSummary = Pick<SceneObject, "id" | "name" | "kind" | "provenance" | "size" | "params" | "material">;

export interface CheckedDimension extends Dimension {
  checked: boolean;
  checkedBy: string | null;
  checkedAt: string | null;
}

export interface ReadySheet {
  state: "ready";
  displayUnits?: DisplayUnits;
  object: ObjectSummary;
  scene: { id: string; title: string; revision: number };
  piece: {
    id: string;
    name: string;
    template: string;
    params: Record<string, unknown>;
    sourceKind: "template" | "cad_provider";
    sourceText: string;
    fidelity: "exact" | "visual_only";
    dateDrawn: string;
  };
  takeName: string | null;
  scale: string;
  overall: TemplateResult["overall"];
  profile: TemplateResult["profile"];
  primitives: Primitive[];
  parts: TemplatePart[];
  dimensions: CheckedDimension[];
  uncheckedCount: number;
  totals: TemplateResult["totals"];
  rebuildCost: { credits: 0; unit: typeof CREDIT.name; label: "free" };
  step: { available: true; format: "STEP AP214"; units: "mm"; note: string } | { available: false; reason: string };
}
export type Sheet =
  | ReadySheet
  | { state: "blocked"; reason: string; object: ObjectSummary }
  | { state: "unavailable"; reason: string; object: ObjectSummary };

function summary(o: SceneObject): ObjectSummary {
  const { id, name, kind, provenance, size, params, material } = o;
  return { id, name, kind, provenance, size, params, material };
}

export async function loadScene(env: Env, userId: string, sceneId: string) {
  return toScene(await ownedScene(env.DB, sceneId, userId));
}

export function findObject(scene: Scene, objectId: string) {
  const object = scene.objects.find((o) => o.id === objectId);
  if (!object) throw notFound("Object not found");
  return object;
}

const sourceText = (r: TemplateResult) =>
  JSON.stringify({ template: r.template, params: r.params }, null, 2);

async function readPiece(env: Env, sceneId: string, objectId: string, userId: string) {
  return env.DB.prepare(
    "SELECT * FROM build_pieces WHERE scene_id=? AND object_id=? AND user_id=?",
  )
    .bind(sceneId, objectId, userId)
    .first<PieceRow>();
}

/** Write parts and reset any dimension whose value changed to unchecked. */
async function syncPiece(env: Env, piece: PieceRow, result: TemplateResult, fidelity: PieceRow["fidelity"]) {
  const old = await env.DB.prepare("SELECT * FROM build_dimension_checks WHERE piece_id=?")
    .bind(piece.id)
    .all<CheckRow>();
  const previous = new Map(old.results.map((r) => [r.dim_key, r]));
  const time = now();
  const statements = [
    env.DB.prepare(
      "UPDATE build_pieces SET template=?, params=?, source_text=?, fidelity=?, updated_at=? WHERE id=?",
    ).bind(result.template, JSON.stringify(result.params), sourceText(result), fidelity, time, piece.id),
    env.DB.prepare("DELETE FROM build_parts WHERE piece_id=?").bind(piece.id),
    ...result.parts.map((p) =>
      env.DB.prepare(
        "INSERT INTO build_parts(piece_id,part_no,name,quantity,length_m,width_m,thickness_m,material,notes) VALUES(?,?,?,?,?,?,?,?,?)",
      ).bind(piece.id, p.partNo, p.name, p.quantity, p.lengthM, p.widthM, p.thicknessM, p.material, p.notes),
    ),
  ];
  const keys = new Set(result.dimensions.map((d) => d.key));
  for (const d of result.dimensions) {
    const before = previous.get(d.key);
    if (before && Math.abs(before.value_m - d.valueM) < 1e-9) continue;
    statements.push(
      env.DB.prepare(
        "INSERT INTO build_dimension_checks(piece_id,dim_key,value_m,checked,checked_by,checked_at) VALUES(?,?,?,0,NULL,NULL) ON CONFLICT(piece_id,dim_key) DO UPDATE SET value_m=excluded.value_m, checked=0, checked_by=NULL, checked_at=NULL",
      ).bind(piece.id, d.key, d.valueM),
    );
  }
  for (const key of previous.keys())
    if (!keys.has(key))
      statements.push(
        env.DB.prepare("DELETE FROM build_dimension_checks WHERE piece_id=? AND dim_key=?").bind(piece.id, key),
      );
  await env.DB.batch(statements);
}

/**
 * Return the sheet for one object, creating the piece, its parts and its
 * unchecked dimensions on first read. Never changes the scene object. If the
 * object's kind, size or params changed since the piece was drawn, the parts
 * are regenerated and the affected dimensions reset to unchecked.
 */
export async function getSheet(env: Env, userId: string, sceneId: string, objectId: string): Promise<Sheet> {
  const scene = await loadScene(env, userId, sceneId);
  const object = findObject(scene, objectId);
  if (object.provenance !== "exact")
    return { state: "blocked", reason: BLOCKED_REASON, object: summary(object) };
  const template = templateFor(object.kind);
  if (!template)
    return { state: "unavailable", reason: unavailableReason(object.kind), object: summary(object) };
  const result = template(object);
  const fidelity = "exact" as const;
  let piece = await readPiece(env, sceneId, objectId, userId);
  if (!piece) {
    const time = now();
    await env.DB.prepare(
      "INSERT OR IGNORE INTO build_pieces(id,user_id,scene_id,object_id,template,params,source_kind,source_text,fidelity,status,created_at,updated_at) VALUES(?,?,?,?,?,?,'template',?,?,'ready',?,?)",
    )
      .bind(prefixedId("piece"), userId, sceneId, objectId, result.template, "null", sourceText(result), fidelity, time, time)
      .run();
    piece = (await readPiece(env, sceneId, objectId, userId))!;
  }
  if (piece.params !== JSON.stringify(result.params) || piece.template !== result.template) {
    await syncPiece(env, piece, result, fidelity);
    piece = (await readPiece(env, sceneId, objectId, userId))!;
  }
  return assemble(env, scene, object, piece, result);
}

async function assemble(
  env: Env,
  scene: Scene,
  object: SceneObject,
  piece: PieceRow,
  result: TemplateResult,
): Promise<ReadySheet> {
  const [{ parts, checks }, take] = await Promise.all([
    readStored(env, piece.id),
    env.DB.prepare("SELECT name FROM takes WHERE scene_id=? ORDER BY number DESC LIMIT 1")
      .bind(scene.id)
      .first<{ name: string }>(),
  ]);
  const labels = new Map(result.dimensions.map((d) => [d.key, d.label]));
  const dimensions = checks.map((c) => ({
    key: c.dim_key,
    label: labels.get(c.dim_key) ?? c.dim_key,
    valueM: c.value_m,
    checked: !!c.checked,
    checkedBy: c.checked_by,
    checkedAt: c.checked_at,
  }));
  const order = result.dimensions.map((d) => d.key);
  dimensions.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  return {
    state: "ready",
    object: summary(object),
    scene: { id: scene.id, title: scene.title, revision: scene.revision },
    displayUnits: displayUnitsFor(scene),
    piece: {
      id: piece.id,
      name: object.name,
      template: piece.template,
      params: JSON.parse(piece.params),
      sourceKind: piece.source_kind,
      sourceText: piece.source_text,
      fidelity: piece.fidelity,
      dateDrawn: piece.updated_at.slice(0, 10),
    },
    // The latest take's name (#10); empty in the title block when there is none.
    takeName: take?.name ?? null,
    scale: `1:${drawingScale(result.overall)}`,
    overall: result.overall,
    profile: result.profile,
    primitives: result.primitives,
    parts,
    dimensions,
    uncheckedCount: dimensions.filter((d) => !d.checked).length,
    totals: result.totals,
    // No provider call, so no row in the #9 price table: a template rebuild is free.
    rebuildCost: { credits: 0, unit: CREDIT.name, label: "free" },
    step:
      piece.fidelity === "exact"
        ? { available: true, format: "STEP AP214", units: "mm", note: STEP_NOTE }
        : { available: false, reason: STEP_UNAVAILABLE_REASON },
  };
}

export async function readStored(env: Env, pieceId: string) {
  const [parts, checks] = await Promise.all([
    env.DB.prepare("SELECT * FROM build_parts WHERE piece_id=? ORDER BY part_no").bind(pieceId).all<PartRow>(),
    env.DB.prepare("SELECT * FROM build_dimension_checks WHERE piece_id=?").bind(pieceId).all<CheckRow>(),
  ]);
  return {
    parts: parts.results.map(
      (p): TemplatePart => ({
        partNo: p.part_no,
        name: p.name,
        quantity: p.quantity,
        lengthM: p.length_m,
        widthM: p.width_m,
        thicknessM: p.thickness_m,
        material: p.material,
        notes: p.notes,
      }),
    ),
    checks: checks.results,
  };
}

export async function setDimensionChecked(
  env: Env,
  userId: string,
  sceneId: string,
  objectId: string,
  key: string,
  checked: boolean,
) {
  await ownedScene(env.DB, sceneId, userId);
  const piece = await readPiece(env, sceneId, objectId, userId);
  if (!piece) throw notFound("Build sheet not found");
  const result = await env.DB.prepare(
    "UPDATE build_dimension_checks SET checked=?, checked_by=?, checked_at=? WHERE piece_id=? AND dim_key=?",
  )
    .bind(checked ? 1 : 0, checked ? userId : null, checked ? now() : null, piece.id, key)
    .run();
  if (!result.meta.changes) throw notFound("Dimension not found");
}

/** Pieces of one scene with their stored parts, for the Stage pack cut lists. */
export async function piecesForScene(env: Env, userId: string, sceneId: string) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM build_pieces WHERE scene_id=? AND user_id=? ORDER BY created_at, id",
  )
    .bind(sceneId, userId)
    .all<PieceRow>();
  return Promise.all(
    results.map(async (piece) => ({ piece, ...(await readStored(env, piece.id)) })),
  );
}
