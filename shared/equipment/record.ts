/**
 * What a file says about a piece of equipment besides its box (#1156): its
 * kind and settings, as data of ours that another application may drop. Read
 * back through the kind's own schema, so a changed or broken record is refused.
 */
import { canonicalJson } from "../export/take-publication";
import { hasLightSettings } from "../lens/stage/light";
import type { FixtureParams } from "../lens/stage/schema";
import { kindRegistry, type SceneObject } from "../scene";
import { isTypedEquipment } from "./kinds";
import "./schema";

export const EQUIPMENT_RECORD = "scenographist.equipment/v1" as const;
export interface EquipmentRecord { schema: typeof EQUIPMENT_RECORD; kind: string; params: Record<string, unknown> }
/** Null for anything else. A light has one only when it uses settings the lighting files cannot hold, so older files stay as they were. */
export function equipmentRecord(o: Pick<SceneObject, "kind" | "params">): EquipmentRecord | null {
  if (!isTypedEquipment(o.kind) && !(o.kind === "fixture" && hasLightSettings(o.params as FixtureParams))) return null;
  return { schema: EQUIPMENT_RECORD, kind: o.kind, params: o.params };
}
export const equipmentText = (o: Pick<SceneObject, "kind" | "params">) => { const r = equipmentRecord(o); return r && canonicalJson(r); };
export function readEquipment(raw: unknown): EquipmentRecord | null {
  let value = raw;
  if (typeof raw === "string") try { value = JSON.parse(raw); } catch { return null; }
  const r = value as Partial<EquipmentRecord> | null;
  if (!r || typeof r !== "object" || r.schema !== EQUIPMENT_RECORD || typeof r.kind !== "string" || !r.params || typeof r.params !== "object") return null;
  if (!isTypedEquipment(r.kind) && r.kind !== "fixture") return null;
  const params = kindRegistry.get(r.kind)?.params?.safeParse(r.params);
  return params?.success ? { schema: EQUIPMENT_RECORD, kind: r.kind, params: params.data as Record<string, unknown> } : null;
}
export interface FoundEquipment { id: string; name: string; record: EquipmentRecord | null }
/** Every equipment record in a layout GLB, by object. */
export function equipmentInGlb(bytes: Uint8Array): FoundEquipment[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + view.getUint32(12, true)))) as { nodes?: { name?: string; extras?: { id?: string; displayName?: string; equipment?: unknown } }[] };
  return (json.nodes ?? []).flatMap((n) => (n.extras?.equipment === undefined ? [] : [{ id: n.extras.id ?? "", name: n.extras.displayName ?? n.name ?? "", record: readEquipment(n.extras.equipment) }]));
}
/** Every equipment record in one of our text USD layers, by object. */
export function equipmentInUsda(text: string): FoundEquipment[] {
  const out: FoundEquipment[] = [];
  let id = "", name = "";
  for (const line of text.split("\n")) {
    const m = /^\s*(?:custom )?string scenographist:(id|name|equipment) = (".*")$/.exec(line);
    if (!m) continue;
    const value = JSON.parse(m[2]) as string;
    if (m[1] === "id") id = value; else if (m[1] === "name") name = value; else out.push({ id, name, record: readEquipment(value) });
  }
  return out;
}
