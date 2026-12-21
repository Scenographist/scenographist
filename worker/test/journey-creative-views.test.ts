import { expect, it } from "vitest";
import { creativeBeats } from "../../tests/fixtures/experience/creative-beats";
import { readJourneyView } from "../../shared/lens/experience/journey-views";
import { reorderExperienceStops, validateSavedExperience } from "../../shared/lens/experience/saved";
import { TICKS_PER_SECOND } from "../../shared/playback/ticks";
import { namesakePlan } from "../../tests/fixtures/experience/namesakes";

const base = { bounds: { width: 20, depth: 20, height: 8 }, objects: [], revision: 7 };

it("projects the same authored visits without changing the source or forcing an interactive clock", () => {
  const { plan, settings } = creativeBeats(base);
  const route = validateSavedExperience(plan, base).routes[0];
  const scene = { ...base, settings };
  const before = JSON.stringify({ plan, scene });
  const game = readJourneyView(scene, route, "game");
  const film = readJourneyView(scene, route, "film");
  const stage = readJourneyView(scene, route, "stage");
  const architecture = readJourneyView(scene, route, "architecture");
  expect(game.stops[0]).toMatchObject({ stopId: "stop-a", zoneId: "zone-a", branch: "stop-exit", tick: null, beat: { reveal: "conceal" } });
  expect(film.stops[3]).toMatchObject({ stopId: "stop-a2", zoneId: "zone-a", cueId: "return-cut", frame: 50,
    tick: 2 * TICKS_PER_SECOND, frameRate: { num: 25, den: 1 }, beat: { reveal: "reveal" } });
  expect(stage.stops[1]).toMatchObject({ stopId: "stop-b", cueId: "stage-return", tick: null });
  expect(architecture.stops[3]).toMatchObject({ alternative: "West level entrance" });
  expect(architecture.stops[0].unsupported).toContain("The optional player branch does not transfer to this view.");
  expect(JSON.stringify({ plan, scene })).toBe(before);
});

it("preserves visits through reorder and refuses foreign branches, duplicates and legacy fabrication", () => {
  const { plan, settings, score } = creativeBeats(base);
  const revised = reorderExperienceStops(plan, "route-1", ["stop-a2", "stop-a", "stop-b", "stop-exit"]);
  const view = readJourneyView({ ...base, settings }, revised.routes[0], "film");
  expect(view.stops[0]).toMatchObject({ stopId: "stop-a2", frame: 50, order: 1 });
  const cut = score.cues[1];
  if (cut.trigger.type === "time") cut.trigger.at++;
  expect(readJourneyView({ ...base, settings }, revised.routes[0], "film").stops[0].frame).toBeNull();
  cut.stopId = "stop-a";
  expect(readJourneyView({ ...base, settings }, revised.routes[0], "film").stops[0].cueId).toBeNull();

  const old = namesakePlan(base);
  expect(validateSavedExperience(old, base)).toEqual(old);
  expect(JSON.stringify(validateSavedExperience(old, base))).not.toContain('"beats"');
  const beat = plan.routes[0].beats![0];
  beat.skipToStopId = "r2-exit";
  expect(() => validateSavedExperience(plan, base)).toThrow(/same route/);
  beat.skipToStopId = null;
  plan.routes[0].beats!.push(beat);
  expect(() => validateSavedExperience(plan, base)).toThrow(/duplicate journey beat/);
});
