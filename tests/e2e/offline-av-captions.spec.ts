import { test, expect } from "@playwright/test";
import { buildOfflineAv, readOfflineAv } from "../../shared/sound/offline-av";
import { offlineAvFixture } from "../fixtures/offline-av";

test("a browser reads localized WebVTT for the frozen second occurrence and skips the held cue", async ({ page }) => {
  const pack = await buildOfflineAv(await offlineAvFixture());
  const { files } = await readOfflineAv(pack.archive, pack.manifestDigest);
  const tracks = ["en", "fr"].map(language => [language, new TextDecoder().decode(files[`captions/${language}.vtt`])] as const);
  await page.goto("about:blank");
  const observed = await page.evaluate(async rows => {
    const video = document.createElement("video");
    document.body.append(video);
    return await Promise.all(rows.map(([language, value]) => {
      const track = document.createElement("track");
      const url = URL.createObjectURL(new Blob([value], { type: "text/vtt" }));
      track.kind = "captions"; track.srclang = language; track.src = url;
      const loaded = new Promise((resolve, reject) => {
        track.addEventListener("load", () => resolve(Array.from(track.track.cues ?? [], cue => ({
          start: cue.startTime, end: cue.endTime, text: (cue as VTTCue).text,
        }))), { once: true });
        track.addEventListener("error", () => reject(new Error(`Cannot decode ${language} captions`)), { once: true });
      });
      video.append(track);
      track.track.mode = "hidden";
      return loaded.finally(() => URL.revokeObjectURL(url));
    }));
  }, tracks);
  expect(observed).toEqual([
    [{ start: 1, end: 1.25, text: "Light &lt;up&gt;" }, { start: 3, end: 3.5, text: "Light returns" }],
    [{ start: 1, end: 1.25, text: "Éclairage" }, { start: 3, end: 3.5, text: "Retour lumière" }],
  ]);
});
