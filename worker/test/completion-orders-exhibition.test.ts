/** #576, #543: the whole of #150's revision, in all four packages, asked for as Studio asks. */
import type { SceneOp } from "../../shared/scene";
import { PLAYBACK_SETTINGS_KEY } from "../../shared/playback/score";
import { EXPERIENCE_KEY, experienceOf } from "../../shared/lens/experience/saved";
import { seedFullExhibition, transitionScore } from "../../tests/fixtures/experience/full-second-revision";
import { exhibitionBounds, stopIds } from "../../tests/fixtures/experience/second-revision";
import { testCompletionOrders, type Scenario } from "./completion-orders";

/** Aperture 2.00 to 2.20 m, stops two and three swapped, speaker 1 m to the left, cue one second later. */
const aperture = (width: number): SceneOp => ({ type: "resize", id: "opening", size: { width, depth: 0.1, height: 1.5 } });
const TIMED = ["timing/cue-sheet.csv", "timing/sound-sources.csv", "timing/timing.json", "experience/plan.json", "experience/visitor-route.csv"];
const EXHIBITION: Scenario = {
  kinds: ["bim", "engine", "previs", "stage"], bounds: exhibitionBounds,
  options: { engine: { target: "godot4" }, stage: { mvrHierarchy: "flat" } },
  seed: seedFullExhibition,
  revise: (from) => {
    const plan = experienceOf(from)!, [route, ...others] = plan.routes, speaker = from.objects.find((o) => o.id === "speaker")!;
    const zones = new Map(route.stopIds.map((id, i) => [id, route.zoneIds[i]])), stops = [stopIds[0], stopIds[2], stopIds[1], stopIds[3]];
    return [
      aperture(2.2),
      { type: "move", id: "speaker", position: { ...speaker.position, x: speaker.position.x - 1 } },
      { type: "set scene setting", key: EXPERIENCE_KEY, value: { ...plan, routes: [{ ...route, stopIds: stops, zoneIds: stops.map((id) => zones.get(id)!) }, ...others] } },
      { type: "set scene setting", key: PLAYBACK_SETTINGS_KEY, value: transitionScore("B") },
    ];
  },
  later: (n) => aperture(1 + n),
  expected: {
    bim: ["bim/scene.ifc", "bim/scene.dxf", "bim/opening-schedule.csv", ...TIMED],
    engine: ["engine/scene.glb", "engine/collision.glb", "engine/manifest.json", ...TIMED],
    previs: ["previs/layout.usda", "previs/plan.pdf", ...TIMED],
    stage: ["stage/layout.dxf", "stage/ground-plan.pdf", ...TIMED],
  },
};

testCompletionOrders(EXHIBITION);
