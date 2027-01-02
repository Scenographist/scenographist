import { afterEach, expect, it, vi } from "vitest";
import { projectStemPorts } from "@/lib/sound/project-stems";
import { encodeProxy } from "@shared/sound/proxy";
import { resolveStem } from "@shared/sound/stems";
import { encodeWav16 } from "@shared/sound/wav";
import { stemReference, type ProjectStem } from "@shared/sound/project-stems";

afterEach(() => vi.unstubAllGlobals());

const bytes = encodeWav16([Float32Array.of(0, 0.5, 0, -0.5)], 48_000);
const digest = async (b: Uint8Array) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", b.slice().buffer))).map((v) => v.toString(16).padStart(2, "0")).join("");

async function server(state: ProjectStem["state"], served = bytes, copy?: { of?: string; bytes: Uint8Array }) {
  const stem: ProjectStem = {
    assetId: "stem_wind", projectId: "p1", version: 1, name: "wind.wav", sha256: await digest(bytes), mediaType: "audio/wav",
    byteLength: bytes.byteLength, sampleRate: 48_000, channels: 1, frames: 4, bitsPerSample: 16, state, available: true,
    rights: null, createdAt: "2026-12-27T00:00:00.000Z", releasedAt: null, withdrawnAt: null, url: "/api/projects/p1/sounds/stem_wind/1/audio", measures: null,
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    url === "/api/projects/p1/sounds" ? Response.json([stem])
    : url === stem.url ? new Response(served.slice().buffer)
    : copy && url === stem.url.replace("audio", "preview") ? new Response(copy.bytes.slice().buffer, { headers: { "X-Sound-Sha256": copy.of ?? stem.sha256 } }) : new Response("", { status: 404 })));
  return { stem, ports: projectStemPorts("p1") };
}

it("answers the sound module from the project's saved sounds", async () => {
  const { stem, ports } = await server("released");
  const asked = { assetId: stem.assetId, version: 1, sha256: stem.sha256 };
  expect(await ports.releases.lookup("p1", asked)).toMatchObject({ assetId: "stem_wind", projectId: "p1", version: 1, sha256: stem.sha256 });
  expect(await ports.releases.lookup("p2", asked)).toBeNull();
  expect(await ports.authority.decide({ actorId: "u", projectId: "p1", assetId: "stem_wind", version: 1 })).toEqual({ allowed: true });
  expect(await ports.authority.decide({ actorId: "u", projectId: "p1", assetId: "stem_wind", version: 2 })).toEqual({ allowed: false, reason: "asset_not_found" });
  expect(await ports.authority.decide({ actorId: "u", projectId: "p2", assetId: "stem_wind", version: 1 })).toEqual({ allowed: false, reason: "not_project_member" });
  expect(await ports.bytes.read("stem_wind", 1)).toEqual(bytes);
  expect(await ports.bytes.read("stem_other", 1)).toBeNull();
});

it("does not allow a draft or a withdrawn sound", async () => {
  for (const state of ["draft", "withdrawn"] as const) {
    const { ports } = await server(state);
    expect(await ports.authority.decide({ actorId: "u", projectId: "p1", assetId: "stem_wind", version: 1 }))
      .toEqual({ allowed: false, reason: "version_not_released" });
  }
});

it("decodes a released sound, and refuses other bytes under its name", async () => {
  const good = await server("released");
  const ask = (s: typeof good) => resolveStem({ reference: stemReference(s.stem), projectId: "p1", actorId: "u" }, s.ports.authority, s.ports.bytes);
  expect((await ask(good)).state).toBe("ready");
  expect((await ask(await server("released", encodeWav16([Float32Array.of(0, 0.1, 0, 0)], 48_000)))).state).toBe("digest_mismatch");
});

it("plays the small copy and does not load the WAV (#1209)", async () => {
  const tone = Float32Array.from({ length: 4800 }, (_, i) => 0.3 * Math.sin(i / 20)), copy = encodeProxy([tone, tone], 48_000);
  const ask = async (s: Awaited<ReturnType<typeof server>>) => {
    const r = await resolveStem({ reference: stemReference(s.stem), projectId: "p1", actorId: "u" }, s.ports.authority, s.ports.bytes);
    return { r, wav: vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith("/audio")) };
  };
  const small = await ask(await server("released", bytes, { bytes: copy }));
  expect(small).toMatchObject({ wav: false, r: { state: "ready", stem: { copy: true, sampleRate: 24_000, frames: 2400, channels: 2, layout: "stereo" } } });
  // A copy of something else, or one that cannot be read, is not played. The WAV is.
  for (const doubtful of [{ bytes: copy, of: "b".repeat(64) }, { bytes: copy.slice(0, -1) }]) {
    const { r, wav } = await ask(await server("released", bytes, doubtful));
    expect(wav).toBe(true);
    expect(r).toMatchObject({ state: "ready", stem: { sampleRate: 48_000, frames: 4 } });
    expect(r).not.toHaveProperty("stem.copy");
  }
  expect((await ask(await server("draft", bytes, { bytes: copy }))).r.state).toBe("unauthorized");
});
