import { afterEach, describe, expect, it, vi } from "vitest";
import { reviewLinkBoundary } from "./review-link-boundary";
import { readPlaybackRef } from "@shared/playback/review-pin";
import { seconds } from "@shared/playback/ticks";
import { threeRoomScore } from "../../../../tests/fixtures/playback/three-room";

const score = () => { const s = threeRoomScore(); s.cues = s.cues.map((c) => (c.id === "cue-b-hold" ? { ...c, stopId: "stop-b" } : c)); return s; };
afterEach(() => vi.unstubAllGlobals());

describe("#386 review link boundary", () => {
  it("retries a lost response once with the same operation key and the same body", async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const b = reviewLinkBoundary({ token: "tok", linkTakeId: "take-a", score: score(), authorName: "Ada", body: () => "Late fade", key: () => "pin-0123456789" });
    await b.pin({ takeId: "take-a", cueId: "cue-b-hold", tick: seconds(20) });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [a, c] = fetchMock.mock.calls.map(([, init]) => init as RequestInit);
    expect([(a.headers as Record<string, string>)["Idempotency-Key"], (c.headers as Record<string, string>)["Idempotency-Key"]]).toEqual(["pin-0123456789", "pin-0123456789"]);
    expect(a.body).toBe(c.body);
    expect(readPlaybackRef(JSON.parse(a.body as string).body)).toEqual({ takeId: "take-a", cueId: "cue-b-hold", tick: seconds(20) });
  });

  it("refuses a pin on another take before any request", async () => {
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    const b = reviewLinkBoundary({ token: "tok", linkTakeId: "take-a", score: score(), authorName: "Ada", body: () => "x" });
    await expect(b.pin({ takeId: "take-b", cueId: "cue-b-hold", tick: 0 })).rejects.toThrow("This review link shows take take-a; a pin on take take-b needs that take's link");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
