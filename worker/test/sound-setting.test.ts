import { describe, expect, it } from "vitest";
import "../../shared/registrations";
import { settingRegistry } from "../../shared/scene";
import { SOUND_KEY, emptySoundLayout } from "../../shared/sound/layout";
import { soundLayout } from "../../tests/fixtures/experience/full-second-revision";

const accepts = (value: unknown) => settingRegistry.get(SOUND_KEY)!.safeParse(value).success;

describe("sound scene setting (#387)", () => {
  it("stores a layout, an empty layout, or a cleared one", () => {
    for (const value of [soundLayout, emptySoundLayout(), null]) expect(accepts(value)).toBe(true);
  });
  it("refuses duplicate emitters, unknown fields and stems without a digest", () => {
    const [emitter] = soundLayout.emitters;
    expect(accepts({ ...soundLayout, emitters: [emitter, emitter] })).toBe(false);
    expect(accepts({ ...soundLayout, url: "https://example.com/a.wav" })).toBe(false);
    expect(accepts({ ...soundLayout, emitters: [{ ...emitter, stem: { assetId: "a", version: 1 } }] })).toBe(false);
  });
});
