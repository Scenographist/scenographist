import type { Scene } from "../../../shared/scene";
import { emptyScore, PLAYBACK_SETTINGS_KEY } from "../../../shared/playback/score";
import { TICKS_PER_SECOND } from "../../../shared/playback/ticks";
import { namesakePlan } from "./namesakes";

export function creativeBeats(scene: Pick<Scene, "bounds">) {
  const plan = namesakePlan(scene);
  plan.routes[0].beats = [
    { stopId: "stop-a", intent: "Walk past the scrim", viewpoint: "Entrance", reveal: "conceal", durationTicks: null, cueId: null, skipToStopId: "stop-exit", stepFreeAlternative: null },
    { stopId: "stop-b", intent: "Wait until the return is clear", viewpoint: "Gallery annex", reveal: "hold", durationTicks: null, cueId: "stage-return", skipToStopId: null, stepFreeAlternative: null },
    { stopId: "stop-a2", intent: "Recognize the display", viewpoint: "Return eyeline", reveal: "reveal", durationTicks: TICKS_PER_SECOND, cueId: "return-cut", skipToStopId: null, stepFreeAlternative: "West level entrance" },
  ];
  const score = emptyScore();
  score.cues = [
    { id: "stage-return", order: 0, stopId: "stop-b", trigger: { type: "manual", at: TICKS_PER_SECOND }, changes: [] },
    { id: "return-cut", order: 1, stopId: "stop-a2", trigger: { type: "time", at: TICKS_PER_SECOND * 2 }, changes: [] },
  ];
  return { plan, score, settings: { [PLAYBACK_SETTINGS_KEY]: score } };
}
