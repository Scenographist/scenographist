import { describe, expect, it } from "vitest";
import { addStopFade, cueSheet, EditHistory, formatTimecode, parseTimecode, reopenPin, retime, setChange, setLoop } from "../../shared/playback/authoring";
import { emptyScore, readScore } from "../../shared/playback/score";
import { framesToTicks, seconds } from "../../shared/playback/ticks";

const ntsc = { num: 24000, den: 1001 };

describe("playback authoring (#386)", () => {
  it("parses and displays timecode at integer and fractional rates, refusing out-of-range frames", () => {
    const pal = { num: 25, den: 1 };
    expect(formatTimecode(seconds(20) + framesToTicks(3, pal), pal)).toBe("00:00:20:03");
    expect(parseTimecode("00:00:20:03", pal)).toEqual({ ok: true, tick: seconds(20) + framesToTicks(3, pal) });
    expect(parseTimecode("00:00:05:25", pal)).toEqual({ ok: false, error: "Frames run from 00 to 24 at this frame rate" });
    expect(parseTimecode("5 seconds", pal)).toEqual({ ok: false, error: "Use HH:MM:SS:FF, for example 00:00:20:00" });
    // 23.976: frame labels count nominal 24 fps frames; the round trip is exact in ticks.
    const t = parseTimecode("01:00:00:12", ntsc);
    expect(t.ok && formatTimecode(t.tick, ntsc)).toBe("01:00:00:12");
    expect(t.ok && t.tick).toBe(framesToTicks((3600 * 24) + 12, ntsc));
  });

  it("rejects invalid edits and keeps the last valid score; undo and redo restore whole states", () => {
    const added = addStopFade(emptyScore(), { stopId: "stop-b", stopLabel: "stop 2", lightId: "light-b", at: seconds(4), level: 0.8, frames: 48 });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    const base = added.score;
    expect(readScore(base).status).toBe("ok");
    const cue = base.cues[0];
    expect(cue).toMatchObject({ id: "cue-stop-b-1", stopId: "stop-b", label: "Fade at stop 2", trigger: { type: "manual", at: seconds(4) } });
    const bad = setChange(base, cue.id, { ...cue.changes[0], points: [{ at: 0, value: 1.5 }] });
    expect(bad).toEqual({ ok: false, error: "Levels run from 0 to 1", score: base });
    const past = retime(base, cue.id, seconds(61));
    expect(past.ok).toBe(false);
    expect(past.score).toBe(base);
    expect(setLoop(base, { start: seconds(10), end: seconds(5) }).ok).toBe(false);

    const h = new EditHistory(base);
    const r1 = retime(base, cue.id, seconds(5)); if (!r1.ok) throw new Error(r1.error);
    h.apply(r1.score, "retime");
    const r2 = setChange(h.present, cue.id, { ...cue.changes[0], points: [{ at: framesToTicks(24, base.frameRate), value: 0.8 }] }); if (!r2.ok) throw new Error(r2.error);
    h.apply(r2.score, "curve edit");
    expect(h.undoLabel).toBe("curve edit");
    h.undo(); h.undo();
    expect(h.present).toBe(base);
    expect(h.redoLabel).toBe("retime");
    h.redo();
    expect(h.present).toBe(r1.score);
    h.apply(base, "other"); // a new edit clears redo
    expect(h.redo()).toBe(false);
  });

  it("produces a cue sheet with IDs, triggers and exact ticks in firing order", () => {
    let s = emptyScore();
    for (const [stopId, at] of [["stop-c", 9], ["stop-a", 2]] as const) {
      const r = addStopFade(s, { stopId, lightId: `light-${stopId.slice(-1)}`, at: seconds(at), level: 0.5, frames: 0 });
      if (r.ok) s = r.score;
    }
    expect(cueSheet(s).map((r) => [r.id, r.trigger, r.timecode, r.ticks])).toEqual([
      ["cue-stop-a-1", "Manual (Go)", "00:00:02:00", seconds(2)],
      ["cue-stop-c-1", "Manual (Go)", "00:00:09:00", seconds(9)],
    ]);
  });

  it("reopens a pin only in its own take, falling back to the tick when the cue is gone", () => {
    const score = emptyScore();
    expect(reopenPin({ takeId: "take-a", cueId: "cue-x", tick: seconds(3) }, { id: "take-b", score })).toEqual({ ok: false, error: "Take take-a is not available, so this comment's position cannot be shown" });
    expect(reopenPin({ takeId: "take-a", cueId: "cue-x", tick: seconds(3) }, null).ok).toBe(false);
    expect(reopenPin({ takeId: "take-a", cueId: "cue-x", tick: seconds(3) }, { id: "take-a", score })).toEqual({ ok: true, takeId: "take-a", tick: seconds(3), cueId: null, notice: "Cue cue-x is not in this take; showing the pinned time instead" });
  });
});
