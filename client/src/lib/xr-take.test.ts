import { describe, expect, it, vi } from "vitest";
import { loadXrWorld } from "./xr-take";
import { landmarkScene, landmarkViewpoints } from "../../../tests/fixtures/xr/landmarks";

describe("#384 read-only take adapter for VR", () => {
  it("reads the take and its viewpoints with GET only and returns a frozen world", async () => {
    const vps = [...landmarkViewpoints().map((v) => ({ ...v, takeId: null })), { ...landmarkViewpoints()[0], id: "vp-other-take", takeId: "take-b" }];
    const get = vi.fn(async (url: string) => new Response(JSON.stringify(url.startsWith("/api/takes/") ? { id: "take-a", snapshot: landmarkScene() } : { viewpoints: vps, cameras: [] }), { status: 200 }));
    const w = await loadXrWorld("take-a", "scene-landmarks", get);
    expect(get.mock.calls.map(([u]) => u)).toEqual(["/api/takes/take-a", "/api/scenes/scene-landmarks/viewpoints?takeId=take-a"]);
    expect(w.takeId).toBe("take-a");
    expect(w.viewpoints.map((v) => v.id)).toEqual(["vp-origin", "vp-north", "vp-east"]);
    expect(Object.isFrozen(w) && Object.isFrozen(w.viewpoints[0])).toBe(true);
  });

  it("reports an unavailable take instead of falling back to the live scene", async () => {
    const get = vi.fn(async () => new Response("{}", { status: 404 }));
    await expect(loadXrWorld("take-x", "scene-1", get)).rejects.toThrow("Take take-x is not available (404)");
    expect(get).toHaveBeenCalledTimes(1);
  });
});
