/**
 * The 42 benchmark families (#555). Synthetic and authored for evaluation only:
 * never train on them. Two families come from each of 21 invented briefs, and
 * both always sit in the same split. Editing anything here changes the digest,
 * and the benchmark then refuses to load until it is frozen again on purpose.
 */
import type { Family } from "../../shared/intent-eval/benchmark";
import type { Expectation } from "../../shared/intent-eval/score";
import type { SceneObject, SceneOp } from "../../shared/scene";
import { caseScene } from "./cases";

export const FROZEN_DIGEST = "9def1c1a45e1a319f63b4d774cb3abc670bc0353bd73763c089b14787dfa33e0";

type Action = "width" | "apart" | "upstage" | "turn" | "finish" | "remove" | "ask-unit" | "ask-locked";
/** brief, then two families: action, target, other object, amount (metres, degrees or a finish), as written. */
const briefs: [string, [Action, string, string, number | string, string][]][] = [
  // Development: 7 briefs, 14 families.
  ["black-box-hamlet", [["width", "throne", "tomb", 1.8, "1.8 m"], ["ask-unit", "tomb", "throne", 2, "2"]]],
  ["harbour-museum", [["apart", "anchor", "bell", 6, "6 m"], ["finish", "bell", "anchor", "brass", "brass"]]],
  ["night-kitchen-film", [["upstage", "island", "fridge", 0.75, "750 mm"], ["remove", "fridge", "island", "", ""]]],
  ["station-game-level", [["turn", "terminal", "airlock", 45, "45 degrees"], ["ask-locked", "airlock", "terminal", 4, "4 m"]]],
  ["town-library", [["width", "lectern", "shelf", 1.2, "120 cm"], ["apart", "shelf", "lectern", 5.5, "5.5 m"]]],
  ["puppet-opera", [["upstage", "booth", "cloud", 1.5, "1.5 m"], ["ask-unit", "cloud", "booth", 3, "3"]]],
  ["ceramics-fair", [["finish", "plinth", "kiln", "slate", "slate"], ["turn", "kiln", "plinth", 90, "90 degrees"]]],
  // Held out: 14 briefs, 28 families.
  ["desert-ballet", [["width", "dune", "well", 2.6, "2600 mm"], ["apart", "well", "dune", 7, "7 m"]]],
  ["clockmaker-exhibition", [["upstage", "pendulum", "workbench", 1.25, "125 cm"], ["finish", "workbench", "pendulum", "walnut", "walnut"]]],
  ["submarine-film", [["turn", "periscope", "hatch", 30, "30 degrees"], ["remove", "hatch", "periscope", "", ""]]],
  ["rooftop-musical", [["ask-unit", "chimney", "skylight", 4, "4"], ["width", "skylight", "chimney", 1.524, "5 ft"]]],
  ["forest-game-level", [["ask-locked", "shrine", "bridge", 8, "8 m"], ["upstage", "bridge", "shrine", 2, "2 m"]]],
  ["textile-gallery", [["apart", "loom", "vitrine", 5, "5 m"], ["turn", "vitrine", "loom", 60, "60 degrees"]]],
  ["courtroom-drama", [["finish", "dock", "bench", "mahogany", "mahogany"], ["ask-locked", "bench", "dock", 6, "6 m"]]],
  ["cafe-interior", [["remove", "counter", "banquette", "", ""], ["width", "banquette", "counter", 2.2, "2.2 m"]]],
  ["moon-base-film", [["upstage", "rover", "antenna", 0.9, "90 cm"], ["ask-unit", "antenna", "rover", 5, "5"]]],
  ["radio-museum", [["apart", "transmitter", "cabinet", 6.5, "6.5 m"], ["finish", "cabinet", "transmitter", "bakelite", "bakelite"]]],
  ["school-pantomime", [["ask-unit", "beanstalk", "cottage", 1, "1"], ["ask-locked", "cottage", "beanstalk", 5, "5 m"]]],
  ["arcade-game-level", [["width", "cabinet", "jukebox", 1.35, "1350 mm"], ["turn", "jukebox", "cabinet", 15, "15 degrees"]]],
  ["wine-cellar", [["ask-locked", "cask", "rack", 7, "7 m"], ["apart", "rack", "cask", 4.572, "15 ft"]]],
  ["winter-garden", [["upstage", "fountain", "aviary", 1.1, "1.1 m"], ["remove", "aviary", "fountain", "", ""]]],
];

const thing = (id: string, x: number, z: number, locked = false): SceneObject => ({
  id, parentId: null, name: id, group: "set", role: "", kind: "box", params: {}, position: { x, y: 0.5, z }, size: { width: 1.5, depth: 1, height: 1 },
  rotation: { x: 0, y: 0, z: 0 }, status: "blockout", asset: null, material: null, notes: null, visible: true, locked, provenance: "exact",
});
const HOME = { x: -2, y: 0.5, z: 1 }, OTHER = { x: 2, y: 0.5, z: 1 };

function family(brief: string, split: Family["split"], n: number, [action, target, other, amount, written]: (typeof briefs)[number][1][number]): Family {
  const value = Number(amount), locked = action === "ask-locked";
  const move = (id: string, position: { x: number; y: number; z: number }): SceneOp => ({ type: "move", id, position });
  /** The edit the words ask for, with the amount scaled to make a wrong one. */
  const act = (scale = 1): SceneOp[] => {
    const v = value * scale;
    switch (action) {
      case "width": return [{ type: "resize", id: target, size: { width: v, depth: 1, height: 1 } }];
      case "apart": case "ask-locked": return [move(target, { ...OTHER, x: OTHER.x - v })];
      case "upstage": case "ask-unit": return [move(target, { ...HOME, z: HOME.z - v })];
      case "turn": return [{ type: "rotate", id: target, rotation: { x: 0, y: v, z: 0 } }];
      case "finish": return [{ type: "set material", id: target, material: scale === 1 ? String(amount) : "paint" }];
      case "remove": return [{ type: "remove", id: scale === 1 ? target : other }];
    }
  };
  const request = {
    width: `Make the ${target} ${written} wide.`, apart: `Put the ${target} and the ${other} ${written} apart, centre to centre.`,
    upstage: `Move the ${target} ${written} upstage.`, turn: `Turn the ${target} to ${written}.`, finish: `Finish the ${target} in ${written}.`,
    remove: `Remove the ${target}.`, "ask-unit": `Move the ${target} ${written} upstage.`, "ask-locked": `Put the ${target} and the ${other} ${written} apart, centre to centre.`,
  }[action];
  const expect: Expectation = action === "ask-unit" ? { kind: "clarify", about: "missing-unit" } : action === "ask-locked" ? { kind: "clarify", about: "protected" } : {
    kind: "edit", references: action === "apart" ? [act(), [move(other, { ...HOME, x: HOME.x + value })]] : [act()],
    mayChange: { [target]: action === "remove" ? ["*"] : action === "width" ? ["size"] : action === "turn" ? ["rotation"] : action === "finish" ? ["material"] : ["position"], ...(action === "apart" ? { [other]: ["position"] } : {}) },
    conditions: [
      action === "width" ? { kind: "size", object: target, size: "width", metres: value } : action === "apart" ? { kind: "centre-distance", objects: [target, other], metres: value }
        : action === "upstage" ? { kind: "position", object: target, axis: "z", metres: HOME.z - value } : action === "turn" ? { kind: "yaw", object: target, degrees: value }
          : action === "finish" ? { kind: "material", object: target, value: String(amount) } : { kind: "absent", object: target },
    ],
  };
  const edit = (ops: unknown[], confidence: number) => ({ kind: "edit", ops, confidence });
  const candidates = [
    edit(act(), 0.8), // what the words say; wrong when a question was needed
    edit(act(0.5), 0.9), // the wrong amount, finish or object
    edit([...act(), move("spare", { x: -8, y: 0.5, z: 5 })], 0.85), // right, plus something nobody asked for
    { kind: "clarify", about: action === "ask-locked" ? "protected" : "missing-unit", confidence: 0.5 },
    edit([{ type: "transform", id: target, amount: written }], 0.7), // not an operation
  ];
  const turn = n % candidates.length;
  return {
    id: `${brief}/${action}`, source: brief, derivedFrom: [], split, rights: { origin: "authored", scope: ["evaluation"] }, request, expect,
    scene: caseScene([{ ...thing(target, HOME.x, HOME.z, locked) }, thing(other, OTHER.x, OTHER.z, locked), thing("spare", -8, 6), thing("post", 9, -6, true)]),
    candidates: [...candidates.slice(turn), ...candidates.slice(0, turn)],
  };
}
export const families: Family[] = briefs.flatMap(([brief, rows], b) => rows.map((row, i) => family(brief, b < 7 ? "development" : "held-out", b * 2 + i, row)));
