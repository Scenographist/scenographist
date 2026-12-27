import { describe, expect, it } from "vitest";
import "../../shared/registrations";
import { CUE_HEADER, SOUND_HEADER, TIMING_PATHS, hasTiming, timingPaths, writeTimingFile } from "../../shared/export/timing-files";
import { emptyScore, PLAYBACK_SETTINGS_KEY, scoreSchema } from "../../shared/playback/score";
import { emptySoundLayout, SOUND_KEY, soundLayoutSchema } from "../../shared/sound/layout";
import { soundLayout } from "../../tests/fixtures/experience/full-second-revision";
import { requestedOptions } from "../routes/exports";
import { packageTargets } from "../services/export/target-status";
import { EXPORT_TARGETS } from "../services/export/targets";
import type { Scene } from "../../shared/scene";

const source = { sceneId: "s", takeId: "take-1", revision: 4, take: { number: 2, name: "B" } };
const score = scoreSchema.parse({
  ...emptyScore(), frameRate: { num: 24000, den: 1001 },
  tracks: [{ id: "key", target: { kind: "light", id: "bar" }, param: "intensity", base: 0 }],
  cues: [
    // One 24000/1001 frame is 29,429,400 ticks, and 2,002 samples: whole numbers of both.
    { id: "late", order: 0, trigger: { type: "manual", at: 48 * 29_429_400 }, changes: [{ trackId: "key", curve: "linear", points: [{ at: 29_429_400, value: 0.5 }] }] },
    { id: "=early", order: 0, label: "=HYPERLINK(1)", trigger: { type: "time", at: 1 }, changes: [] },
  ].map((c) => ({ ...c, id: c.id.replace("=", "") })),
});
const speaker = { id: soundLayout.emitters[0].kind === "point" ? soundLayout.emitters[0].anchorObjectId : "", position: { x: 4, y: 2, z: -1 }, rotation: { x: 0, y: 0, z: 90 } };
const make = (settings: Record<string, unknown>, objects: unknown[] = [speaker]) => ({ id: "s", revision: 4, objects, settings }) as unknown as Scene;
const rows = (text: string) => text.trimEnd().split("\r\n").map((l) => [...l.matchAll(/"((?:[^"]|"")*)"|([^,]+)/g)].map((m) => m[1] ?? m[2]));

describe("cues and sound sources in a package (#543)", () => {
  const scene = make({ [PLAYBACK_SETTINGS_KEY]: score, [SOUND_KEY]: soundLayout });
  it("writes exact times in the score's order, and never a rounded sample", () => {
    const [header, first, second] = rows(writeTimingFile(TIMING_PATHS.cues, scene, source));
    expect(header).toEqual(CUE_HEADER);
    // A tick off the sample grid has no sample, rather than a near one. A label cannot start a formula.
    expect(first).toEqual(["1", "early", "'=HYPERLINK(1)", "", "Time", "00:00:00:00", "0", "24000/1001", String(1 / 705_600_000), "1", "", "", 'take 2 ""B"", scene revision 4']);
    expect(second.slice(0, 11)).toEqual(["2", "late", "", "", "Manual (Go)", "00:00:02:00", "48", "24000/1001", "2.002", "1412611200", "96096"]);
    expect(second[11]).toBe("key linear 00:00:00:01→0.5");
  });
  it("places a source where the turned object it follows puts it", () => {
    const [header, row] = rows(writeTimingFile(TIMING_PATHS.sound, scene, source));
    expect(header).toEqual(SOUND_HEADER);
    // 0.25 m up in the speaker's frame, turned 90 degrees about Z, is 0.25 m towards -X.
    expect(row.slice(2, 12)).toEqual(["point", "3.75", "2", "-1", "known", speaker.id, "-6", "no", "1", "50"]);
    expect(row.slice(13, 16)).toEqual(["synthetic-stem", "1", "0".repeat(64)]);
  });
  it("leaves a lost position blank instead of using the offset", () => {
    const alone = make(scene.settings, []);
    expect(rows(writeTimingFile(TIMING_PATHS.sound, alone, source))[1].slice(3, 7)).toEqual(["", "", "", "unknown: the object it follows is not in this package"]);
    expect(JSON.parse(writeTimingFile(TIMING_PATHS.data, alone, source)).worldPositions).toEqual([{ emitterId: soundLayout.emitters[0].id, state: "anchor_missing", position: null }]);
  });
  it("keeps the saved score and layout readable as they were stored", () => {
    const data = JSON.parse(writeTimingFile(TIMING_PATHS.data, scene, source));
    expect(scoreSchema.parse(data.score)).toEqual(score);
    expect(soundLayoutSchema.parse(data.sound)).toEqual(soundLayout);
    expect(data.source).toEqual({ sceneId: "s", takeId: "take-1", sceneRevision: 4 });
  });
  it("plans only what the scene has", () => {
    expect(timingPaths(scene)).toEqual(Object.values(TIMING_PATHS));
    expect(timingPaths(make({ [PLAYBACK_SETTINGS_KEY]: score }))).toEqual([TIMING_PATHS.data, TIMING_PATHS.cues]);
    for (const settings of [{}, { [PLAYBACK_SETTINGS_KEY]: emptyScore(), [SOUND_KEY]: emptySoundLayout() }, { [PLAYBACK_SETTINGS_KEY]: { version: 99 } }]) expect(hasTiming(make(settings))).toBe(false);
  });
  it("does not show the writer stamp as something the person chose", () => {
    expect(requestedOptions('{"takeId":"t","openingWriterProfile":1,"timingWriterProfile":1}')).toEqual({ takeId: "t" });
  });
  it("never calls unreadable cues an empty list", () => {
    const state = (settings: Record<string, unknown>) => { const s = make(settings, []); return packageTargets("stage", EXPORT_TARGETS.filter((t) => t.id === "stage-timing"), { original: s, exported: s, extras: {}, files: [] }).targets[0].inPackage.state; };
    expect([state({}), state({ [PLAYBACK_SETTINGS_KEY]: { version: 99 } }), state({ [SOUND_KEY]: { version: 99 } })]).toEqual(["optional", "omitted", "omitted"]);
  });
});
