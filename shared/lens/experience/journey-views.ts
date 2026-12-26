import { z } from "zod";
import { scoreOf, type Score } from "../../playback/score";
import { exactRate, framesToTicks, MAX_TICK, ticksToFrames, TICKS_PER_SECOND } from "../../playback/ticks";
import type { Scene } from "../../scene";
import type { SavedExperiencePlan } from "./saved";

const reference = z.string().min(1).max(100).refine(value => !!value.trim());
const authored = z.string().trim().min(1).max(200);
export const journeyBeatSchema = z.object({
  stopId: reference,
  intent: authored,
  viewpoint: authored,
  /** Versions before #1017 refuse a scene that has one: see VISIT_CAMERAS_WRITABLE. */
  cameraId: z.string().min(1).max(100).optional(),
  reveal: z.enum(["conceal", "reveal", "hold"]),
  durationTicks: z.number().int().min(0).max(MAX_TICK).nullable(),
  cueId: reference.nullable(),
  skipToStopId: reference.nullable(),
  stepFreeAlternative: authored.nullable(),
}).strict();

/**
 * Whether Studio offers to link a camera to a visit. Every version from here on
 * reads the link, but an earlier Worker refuses any edit of a scene that has one
 * and an earlier client can't open its plan. Turn this on only once this version
 * is the oldest that production could be rolled back to
 * (docs/experience-journey-interpretations.md).
 */
export const VISIT_CAMERAS_WRITABLE = false;

export type JourneyBeat = z.infer<typeof journeyBeatSchema>;
export type JourneyRoute = SavedExperiencePlan["routes"][number];
export type JourneyCue = { stopId: string; cueId: string };

export function cueForVisit(score: Score, { stopId, cueId }: JourneyCue) {
  return score.cues.find(cue => cue.id === cueId && cue.stopId === stopId);
}

export const journeyViews = { game: "Game route", film: "Film beat", stage: "Stage cue", architecture: "Architectural walkthrough" } as const;
export type JourneyView = keyof typeof journeyViews;

export function readJourneyView(scene: Pick<Scene, "settings" | "revision">, route: JourneyRoute, view: JourneyView) {
  const score = scoreOf(scene);
  const beats = new Map(route.beats?.map(beat => [beat.stopId, beat]));
  return {
    schema: "scenographist.journey-view/v1",
    sceneRevision: scene.revision,
    routeId: route.id,
    view,
    ticksPerSecond: TICKS_PER_SECOND,
    stops: route.stopIds.map((stopId, order) => {
      const beat = beats.get(stopId) ?? null;
      const cue = beat?.cueId && score.status === "ok"
        ? cueForVisit(score.score, { stopId, cueId: beat.cueId }) : undefined;
      const unsupported: string[] = [];
      let frame: number | null = null;
      let tick: number | null = null;
      let branch: string | null = null;
      let alternative: string | null = null;
      let cueId: string | null = null;
      if (!beat) unsupported.push("No authored beat at this visit.");
      else {
        if (beat.skipToStopId && view !== "game") unsupported.push("The optional player branch does not transfer to this view.");
        if (view === "game") {
          branch = beat.skipToStopId;
          if (beat.durationTicks !== null || beat.cueId) unsupported.push("Player arrival is interactive. Score timing is advisory.");
        }
        if (view === "film") {
          if (score.status === "ok" && cue?.trigger.type === "time" && exactRate(score.score.frameRate)) {
            const cut = ticksToFrames(cue.trigger.at, score.score.frameRate);
            if (framesToTicks(cut, score.score.frameRate) === cue.trigger.at) {
              frame = cut;
              tick = cue.trigger.at;
              cueId = cue.id;
            }
          }
          if (frame === null) unsupported.push("An exact film cut needs a timed cue on a frame boundary for this visit.");
        }
        if (view === "stage") {
          if (cue?.trigger.type === "manual") cueId = cue.id;
          else unsupported.push("Stage Go needs a manual cue for this visit.");
        }
        if (view === "architecture") {
          alternative = beat.stepFreeAlternative;
          if (!alternative) unsupported.push("No step-free alternative has been recorded.");
          if (beat.cueId) unsupported.push("The score cue does not control visitor arrival.");
        }
      }
      return { stopId, zoneId: route.zoneIds[order], order: order + 1, beat, frame, tick,
        frameRate: frame !== null && score.status === "ok" ? score.score.frameRate : null,
        cueId, branch, alternative, unsupported };
    }),
  };
}
