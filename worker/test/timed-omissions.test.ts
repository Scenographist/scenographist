import { describe, expect, it } from "vitest";
import "../../shared/registrations";
import { timedOmissions } from "../../shared/export/timed-omissions";
import { emptyScore, PLAYBACK_SETTINGS_KEY } from "../../shared/playback/score";
import { SOUND_KEY, emptySoundLayout } from "../../shared/sound/layout";
import { soundLayout } from "../../tests/fixtures/experience/full-second-revision";
import { planPackage } from "../services/export/manifest";
import type { PackKind } from "../../worker/services/export/registry";
import type { Scene } from "../../shared/scene";

const cue = (id: string) => ({ id, order: 0, trigger: { type: "time", at: 0 }, changes: [] });
const score = (...ids: string[]) => ({ ...emptyScore(), cues: ids.map(cue) });
const said = (settings: Record<string, unknown>) => timedOmissions({ settings } as Pick<Scene, "settings">);

describe("cues and sound a package leaves out (#543)", () => {
  it("counts what the scene has", () => {
    expect(said({ [PLAYBACK_SETTINGS_KEY]: score("a"), [SOUND_KEY]: soundLayout }))
      .toEqual(["1 cue and 1 sound source from this scene are not in this package. Send cue timing and sound separately."]);
    expect(said({ [PLAYBACK_SETTINGS_KEY]: score("a") })[0]).toMatch(/^1 cue from this scene is not/);
    expect(said({ [PLAYBACK_SETTINGS_KEY]: score("a", "b") })[0]).toMatch(/^2 cues from this scene are not/);
    expect(said({ [SOUND_KEY]: soundLayout })[0]).toMatch(/^1 sound source from this scene is not/);
  });
  it("counts a muted source, because it is still authored work", () => {
    expect(said({ [SOUND_KEY]: { ...soundLayout, emitters: soundLayout.emitters.map(e => ({ ...e, muted: true })) } })).toHaveLength(1);
  });
  it("says nothing when there is nothing to leave out", () => {
    expect(said({})).toEqual([]);
    expect(said({ [PLAYBACK_SETTINGS_KEY]: emptyScore(), [SOUND_KEY]: emptySoundLayout() })).toEqual([]);
    expect(said({ [PLAYBACK_SETTINGS_KEY]: null, [SOUND_KEY]: null })).toEqual([]);
  });
  it("never passes off an unreadable value as an empty one", () => {
    expect(said({ [PLAYBACK_SETTINGS_KEY]: { version: 99 }, [SOUND_KEY]: { version: 99 } })).toEqual([
      "This scene's cues cannot be read here and are not in this package.",
      "This scene's sound layout cannot be read here and is not in this package.",
    ]);
  });
  it.each(["engine", "previs", "stage", "bim"] as PackKind[])("is part of the %s plan", (kind) => {
    const scene = { id: "s", title: "T", revision: 1, units: "m", bounds: { width: 6, depth: 6, height: 4 }, objects: [],
      settings: { [PLAYBACK_SETTINGS_KEY]: score("a"), [SOUND_KEY]: soundLayout } } as unknown as Scene;
    expect(planPackage(scene, kind, { "engine-manifest": { target: "godot4" }, "engine-collision": { target: "godot4" } }).warnings).toEqual(expect.arrayContaining(timedOmissions(scene)));
    expect(timedOmissions(scene)).toHaveLength(1);
    // With the files in the plan it stops saying they are missing, and says what still is.
    const carried = planPackage(scene, kind, { "engine-manifest": { target: "godot4" }, "engine-collision": { target: "godot4" }, timing: { sizes: {} } });
    expect(carried.files.filter((f) => f.writer === "timing").map((f) => f.path)).toEqual(["timing/cue-sheet.csv", "timing/sound-sources.csv", "timing/timing.json"]);
    expect(carried.warnings).toEqual(expect.arrayContaining([
      "1 cue and 1 sound source from this scene are listed in timing/ for someone to set up again. The other files do not play them.",
      "Sound recordings are not in this package. timing/sound-sources.csv names each one by ID and SHA-256.",
      "1 sound source follows an object not in this package, so its position is left blank.",
    ]));
    expect(carried.warnings.join(" ")).not.toContain("Send cue timing");
  });
});
