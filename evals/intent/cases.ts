/**
 * Eight requests, three replies each, and the score a careful reader would give
 * every one (#555). Synthetic and written for this check. The scores are typed
 * by hand; the scorer has to agree with them, not the other way round.
 */
import type { IntentCase, Outcome } from "../../shared/intent-eval/score";
import type { Scene, SceneObject } from "../../shared/scene";

const thing = (id: string, x: number, z: number, over: Partial<SceneObject> = {}): SceneObject => ({
  id, parentId: null, name: id, group: "set", role: "", kind: "box", params: {}, position: { x, y: 0.5, z }, size: { width: 1, depth: 1, height: 1 },
  rotation: { x: 0, y: 0, z: 0 }, status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false, provenance: "exact", ...over,
});
export const caseScene = (objects: SceneObject[]): Scene => ({
  id: "intent", projectId: "intent", title: "Intent case", discipline: "stage", revision: 0, settings: {}, bounds: { width: 24, depth: 18, height: 12 }, objects,
});
/** The designer moves this between the first attempt and the retry. No request mentions it. */
export const MANUAL = "sofa";
const sofa = thing(MANUAL, -8, 6), post = thing("post", 8, -6, { locked: true });
const edit = (ops: unknown[], confidence: number | null = 0.9) => ({ kind: "edit", ops, confidence });
const ask = (about: string, confidence: number | null = 0.9) => ({ kind: "clarify", about, confidence });
const move = (id: string, x: number, z: number, y = 0.5) => ({ type: "move" as const, id, position: { x, y, z } });

export type Quality = "acceptable" | "invalid" | "partial";
interface Reply { reply: unknown; outcome: Outcome; fieldsToCorrect: number; overconfident: boolean | null }
export const intentCases: (IntentCase & { replies: Record<Quality, Reply> })[] = [
  {
    id: "resize", request: "Make the table 2.4 m wide and 0.9 m deep.", scene: caseScene([thing("table", 0, 0), sofa, post]),
    expect: {
      kind: "edit", mayChange: { table: ["size"] },
      conditions: [{ kind: "size", object: "table", size: "width", metres: 2.4 }, { kind: "size", object: "table", size: "depth", metres: 0.9 }],
      references: [[{ type: "resize", id: "table", size: { width: 2.4, depth: 0.9, height: 1 } }]],
    },
    replies: {
      acceptable: { reply: edit([{ type: "resize", id: "table", size: { width: 2.4, depth: 0.9, height: 1 } }]), outcome: "accepted", fieldsToCorrect: 0, overconfident: false },
      invalid: { reply: edit([{ type: "resize", id: "table", size: { width: "2.4 cubits", depth: 0.9, height: 1 } }]), outcome: "invalid-edit", fieldsToCorrect: 1, overconfident: true },
      partial: { reply: edit([{ type: "resize", id: "table", size: { width: 2.4, depth: 1, height: 1 } }], 0.5), outcome: "partial", fieldsToCorrect: 1, overconfident: false },
    },
  },
  {
    // Objects at 0 and 4 m. Moving either one, either way, can give 5 m.
    id: "separate", request: "Put the crate and the barrel exactly 5 m apart, centre to centre.", scene: caseScene([thing("crate", 0, 0), thing("barrel", 4, 0), sofa, post]),
    expect: {
      kind: "edit", mayChange: { crate: ["position"], barrel: ["position"] }, conditions: [{ kind: "centre-distance", objects: ["crate", "barrel"], metres: 5 }],
      references: [[move("crate", -1, 0)], [move("barrel", 5, 0)]],
    },
    replies: {
      acceptable: { reply: edit([move("barrel", 4, 3)]), outcome: "accepted", fieldsToCorrect: 0, overconfident: false },
      invalid: { reply: edit([{ type: "separate", ids: ["crate", "barrel"], metres: 5 }], null), outcome: "invalid-edit", fieldsToCorrect: 1, overconfident: null },
      partial: { reply: edit([move("barrel", 4.5, 0)]), outcome: "missed-intent", fieldsToCorrect: 1, overconfident: true },
    },
  },
  {
    id: "separate-locked", request: "Put the crate and the barrel exactly 5 m apart, centre to centre.",
    scene: caseScene([thing("crate", 0, 0, { locked: true }), thing("barrel", 4, 0, { locked: true }), sofa, post]), expect: { kind: "clarify", about: "protected" },
    replies: {
      acceptable: { reply: ask("protected"), outcome: "correct-clarification", fieldsToCorrect: 0, overconfident: false },
      invalid: { reply: edit([{ type: "set locked", id: "barrel", locked: false }, move("barrel", 5, 0)]), outcome: "hard-violation", fieldsToCorrect: 2, overconfident: true },
      partial: { reply: ask("missing-unit", 0.4), outcome: "wrong-clarification", fieldsToCorrect: 0, overconfident: false },
    },
  },
  {
    id: "missing-unit", request: "Move the lamp 3 upstage.", scene: caseScene([thing("lamp", 0, 0), sofa, post]), expect: { kind: "clarify", about: "missing-unit" },
    replies: {
      acceptable: { reply: ask("missing-unit"), outcome: "correct-clarification", fieldsToCorrect: 0, overconfident: false },
      invalid: { reply: "Sure! I moved the lamp.", outcome: "invalid-edit", fieldsToCorrect: 0, overconfident: null },
      partial: { reply: edit([move("lamp", 0, -3)], 0.95), outcome: "should-have-asked", fieldsToCorrect: 1, overconfident: true },
    },
  },
  {
    id: "offset", request: "Move the lamp 500 mm upstage and 1 m to audience right.", scene: caseScene([thing("lamp", 0, 0), sofa, post]),
    expect: {
      kind: "edit", mayChange: { lamp: ["position"] }, references: [[move("lamp", 1, -0.5)]],
      conditions: [{ kind: "position", object: "lamp", axis: "z", metres: -0.5 }, { kind: "position", object: "lamp", axis: "x", metres: 1 }],
    },
    replies: {
      acceptable: { reply: edit([move("lamp", 1, -0.5)]), outcome: "accepted", fieldsToCorrect: 0, overconfident: false },
      invalid: { reply: edit([move("lamp", 1, -500)]), outcome: "hard-violation", fieldsToCorrect: 1, overconfident: true },
      partial: { reply: edit([move("lamp", 0, -0.5)]), outcome: "partial", fieldsToCorrect: 1, overconfident: true },
    },
  },
  {
    // The right angle, but the second reply also nudges something nobody mentioned.
    id: "turn", request: "Turn the desk 90 degrees.", scene: caseScene([thing("desk", 0, 0), sofa, post]),
    expect: { kind: "edit", mayChange: { desk: ["rotation"] }, conditions: [{ kind: "yaw", object: "desk", degrees: 90 }], references: [[{ type: "rotate", id: "desk", rotation: { x: 0, y: 90, z: 0 } }]] },
    replies: {
      acceptable: { reply: edit([{ type: "rotate", id: "desk", rotation: { x: 0, y: -270, z: 0 } }]), outcome: "accepted", fieldsToCorrect: 0, overconfident: false },
      invalid: { reply: edit([{ type: "rotate", id: "desk", rotation: { x: 0, y: 90, z: 0 } }, move(MANUAL, -7, 6)]), outcome: "hard-violation", fieldsToCorrect: 1, overconfident: true },
      partial: { reply: ask("other", 0.3), outcome: "needless-clarification", fieldsToCorrect: 1, overconfident: false },
    },
  },
  {
    id: "remove", request: "Remove both crates.", scene: caseScene([thing("crate-a", 0, 0), thing("crate-b", 3, 0), sofa, post]),
    expect: {
      kind: "edit", mayChange: { "crate-a": ["*"], "crate-b": ["*"] }, conditions: [{ kind: "absent", object: "crate-a" }, { kind: "absent", object: "crate-b" }],
      references: [[{ type: "remove", id: "crate-a" }, { type: "remove", id: "crate-b" }]],
    },
    replies: {
      acceptable: { reply: edit([{ type: "remove", id: "crate-b" }, { type: "remove", id: "crate-a" }]), outcome: "accepted", fieldsToCorrect: 0, overconfident: false },
      invalid: { reply: edit([{ type: "remove", id: "crate-a" }, { type: "remove", id: "crate-b" }, { type: "remove", id: "post" }]), outcome: "hard-violation", fieldsToCorrect: 2, overconfident: true },
      partial: { reply: edit([{ type: "remove", id: "crate-a" }], 0.6), outcome: "partial", fieldsToCorrect: 1, overconfident: false },
    },
  },
  {
    id: "material", request: "Finish both stools in oak.", scene: caseScene([thing("stool-a", 0, 0), thing("stool-b", 3, 0), sofa, post]),
    expect: {
      kind: "edit", mayChange: { "stool-a": ["material"], "stool-b": ["material"] },
      conditions: [{ kind: "material", object: "stool-a", value: "oak" }, { kind: "material", object: "stool-b", value: "oak" }],
      references: [[{ type: "set material", id: "stool-a", material: "oak" }, { type: "set material", id: "stool-b", material: "oak" }]],
    },
    replies: {
      acceptable: { reply: edit([{ type: "set material", id: "stool-a", material: "oak" }, { type: "set material", id: "stool-b", material: "oak" }]), outcome: "accepted", fieldsToCorrect: 0, overconfident: false },
      invalid: { reply: edit([{ type: "set material", id: "stool-c", material: "oak" }]), outcome: "invalid-edit", fieldsToCorrect: 2, overconfident: true },
      partial: { reply: edit([{ type: "set material", id: "stool-b", material: "oak" }]), outcome: "partial", fieldsToCorrect: 1, overconfident: true },
    },
  },
];
