import { unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { buildOfflineAv, readOfflineAv } from "../../shared/sound/offline-av";
import { readWavInfo, readWavSamples } from "../../shared/sound/wav";
import { sha256Hex, canonicalJson } from "../../shared/export/take-publication";
import { score48ToLegacy } from "../../shared/playback/score48";
import { offlineAvFixture } from "../../tests/fixtures/offline-av";

const read = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const write = (text: string) => new TextEncoder().encode(text);

describe("frozen offline AV exchange", () => {
  it("preserves sample/frame IDs, channel order, localization and the second occurrence", async () => {
    const fixture = await offlineAvFixture();
    const pack = await buildOfflineAv(fixture);
    expect(await buildOfflineAv(fixture)).toEqual(pack);
    const contents = await readOfflineAv(pack.archive, pack.manifestDigest);
    const rows = JSON.parse(read(contents.files["cue-map.json"]));
    expect(rows.map((row: { sourceSample: number; frame: number; state: string }) => [row.sourceSample, row.frame, row.state])).toEqual([
      [48000, 24, "fired"], [72000, 36, "held"], [48000, 72, "fired"],
    ]);
    expect(read(contents.files["captions/en.vtt"])).toBe(
      "WEBVTT\n\n1\n00:00:01.000 --> 00:00:01.250\nLight &lt;up&gt;\n\n3\n00:00:03.000 --> 00:00:03.500\nLight returns\n",
    );
    expect(read(contents.files["captions/fr.vtt"])).toContain("Retour lumière");
    const info = readWavInfo(contents.files["stems/1.wav"]);
    if ("problem" in info) throw new Error(info.problem);
    const [left, right] = readWavSamples(contents.files["stems/1.wav"], info);
    expect(left[0]).toBeGreaterThan(left[1]);
    expect(right[1]).toBeGreaterThan(right[0]);
    expect(pack.manifest).toMatchObject({ take: fixture.take, mix: false, picture: null, roomAcoustics: "unmeasured" });
  });

  it("keeps a missing stem explicit without dropping captions or cue identity", async () => {
    const fixture = await offlineAvFixture();
    fixture.stems = [];
    const pack = await buildOfflineAv(fixture);
    const contents = await readOfflineAv(pack.archive, pack.manifestDigest);
    expect(pack.manifest.stems[0].file).toBeNull();
    expect(contents.files["stems/1.wav"]).toBeUndefined();
    expect(read(contents.files["captions/en.vtt"])).toContain("Light returns");
  });

  it("accepts exact legacy ticks without changing the archived score or archived take", async () => {
    const fixture = await offlineAvFixture(), earlier = await buildOfflineAv(fixture);
    const old = score48ToLegacy(fixture.score);
    const multiplier = 14700;
    const legacy = {
      ...fixture, score: old, scoreDigest: await sha256Hex(canonicalJson(old)),
      sound: { ...fixture.sound, timeBase: { ...fixture.sound.timeBase, ticksPerSecond: 705600000 },
        cues: fixture.sound.cues.map(cue => ({ ...cue, tick: cue.tick * multiplier })) },
      occurrences: fixture.occurrences.map(cue => ({ ...cue, projectTick: cue.projectTick * multiplier })),
    };
    legacy.soundDigest = await sha256Hex(canonicalJson(legacy.sound));
    const result = await buildOfflineAv(legacy), readLegacy = await readOfflineAv(result.archive, result.manifestDigest);
    expect(JSON.parse(read(readLegacy.files["score.json"]))).toEqual(old);
    expect(read(readLegacy.files["captions/en.vtt"])).toEqual(read((await readOfflineAv(earlier.archive, earlier.manifestDigest)).files["captions/en.vtt"]));
  });

  it("pins earlier localized captions when a later revision retimes and renames the cue", async () => {
    const fixture = await offlineAvFixture(), original = await buildOfflineAv(fixture);
    const take = { ...fixture.take, takeId: "take-b", digest: "b".repeat(64), sceneRevision: 6 };
    const score = { ...score48ToLegacy(fixture.score), durationTicks: 2 * 705600000 };
    score.cues[0] = { ...score.cues[0], label: "Later cue", trigger: { type: "time", at: 30000 * 14700 } };
    const sound = { ...fixture.sound, take, timeBase: { ...fixture.sound.timeBase, ticksPerSecond: 705600000 },
      cues: [{ ...fixture.sound.cues[0], tick: 30000 * 14700 }] };
    const newPack = await buildOfflineAv({
      ...fixture, take, score, scoreDigest: await sha256Hex(canonicalJson(score)), sound, soundDigest: await sha256Hex(canonicalJson(sound)),
      occurrences: [{ ...fixture.occurrences[0], projectTick: 30000 * 14700, outputSample: 30000 }],
      captions: [{ occurrenceId: "light-1", language: "en", endSample: 42000, text: "Later caption" }],
    });
    const openedB = await readOfflineAv(newPack.archive, newPack.manifestDigest);
    const reopenedA = await readOfflineAv(original.archive, original.manifestDigest);
    expect(openedB.manifest.take).toEqual(take);
    expect(read(openedB.files["captions/en.vtt"])).toContain("00:00:00.625 --> 00:00:00.875\nLater caption");
    expect(reopenedA.manifest.take).toEqual(fixture.take);
    expect(read(reopenedA.files["captions/en.vtt"])).toContain("00:00:03.000 --> 00:00:03.500\nLight returns");
    expect(read(reopenedA.files["captions/fr.vtt"])).toContain("Retour lumière");
    await expect(readOfflineAv(newPack.archive, original.manifestDigest)).rejects.toThrow(/manifest digest mismatch/);
  });

  it("refuses changed media, unlabeled captions, wrong clocks and archives with unlisted paths", async () => {
    const fixture = await offlineAvFixture();
    await expect(buildOfflineAv({ ...fixture, captions: fixture.captions.slice(1) })).rejects.toThrow(/essential cue/i);
    const altered = fixture.stems[0].bytes!.slice();
    altered[44] ^= 1;
    await expect(buildOfflineAv({ ...fixture, stems: [{ ...fixture.stems[0], bytes: altered }] })).rejects.toThrow(/frozen WAV/);
    await expect(buildOfflineAv({ ...fixture, take: { ...fixture.take, sceneRevision: 6 } })).rejects.toThrow(/pinned frozen take/);
    await expect(buildOfflineAv({ ...fixture, occurrences: [...fixture.occurrences].reverse() })).rejects.toThrow(/playback order/);
    const pack = await buildOfflineAv(fixture);
    const unpacked = unzipSync(pack.archive);
    await expect(readOfflineAv(zipSync({ ...unpacked, "../cue.wav": altered }, { level: 0 }), pack.manifestDigest)).rejects.toThrow(/Unexpected/);
    unpacked["cue-map.json"] = write("[]");
    await expect(readOfflineAv(zipSync(unpacked, { level: 0 }), pack.manifestDigest)).rejects.toThrow(/Archived file differs/);
    await expect(readOfflineAv(pack.archive, "a".repeat(64))).rejects.toThrow(/manifest digest mismatch/);
  });
});
