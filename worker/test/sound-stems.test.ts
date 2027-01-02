/** Sounds of a project (#1113). Synthetic tones and users only. */
import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import "../../shared/registrations";
import { createScene, getScene } from "./scene-fixtures";
import app from "../index";
import { TEST_ORIGIN, json, registerUser, request, requestAs, resetDatabase, type TestUser } from "./helpers";
import { MAX_REQUEST_BYTES } from "../middleware/bodyLimit";
import { encodeWav16 } from "../../shared/sound/wav";
import { MAX_PROJECT_FILE_BYTES, type ProjectFile } from "../../shared/files";
import { MAX_PROJECT_STEMS, WAVE_PARTS, projectStemSchema, unpackWave, type ProjectStem } from "../../shared/sound/project-stems";
import { decodeProxy } from "../../shared/sound/proxy";
import { deleteProjectFiles, projectFilePrefix, soundPreviewKey, soundPreviewPrefix } from "../services/projectFiles";
import { soundPreview } from "../services/sound-previews";

let owner: TestUser, other: TestUser, project: string, scene: string;

const tone = (level: number, channels = 1, rate = 48_000) =>
  encodeWav16(Array.from({ length: channels }, () => Float32Array.from({ length: 480 }, (_, i) => level * Math.sin(i / 7))), rate);
const OWN = { basis: "own", holder: "Studio North" };

const post = (path: string, bytes: Uint8Array, type = "audio/wav", name = "wind bed.wav", user = owner) =>
  requestAs(user, path, { method: "POST", body: bytes, headers: { "Content-Type": type, "X-Filename": encodeURIComponent(name) } });
const add = async (bytes: Uint8Array, assetId?: string) => {
  const res = await post(`/api/projects/${project}/sounds${assetId ? `/${assetId}` : ""}`, bytes);
  expect(res.status).toBe(201);
  return projectStemSchema.parse(await res.json());
};
const act = (s: ProjectStem, action: "release" | "withdraw", body: unknown = {}) =>
  requestAs(owner, `/api/projects/${project}/sounds/${s.assetId}/${s.version}/${action}`, json("POST", body));
const release = async (s: ProjectStem) => expect((await act(s, "release", OWN)).status).toBe(200);
const list = async () => projectStemSchema.array().parse(await (await requestAs(owner, `/api/projects/${project}/sounds`)).json());
const refusal = async (res: Response) => ({ status: res.status, error: ((await res.json()) as { error: string }).error });

/** Place a stem in the scene, freeze a take and open a review link on it. */
async function linkWith(s: Pick<ProjectStem, "assetId" | "version" | "sha256">) {
  const { revision } = await getScene(owner, scene);
  const placed = await requestAs(owner, `/api/scenes/${scene}/ops`, json("POST", { baseRevision: revision, ops: [{
    type: "set scene setting", key: "sound", value: LAYOUT(s),
  }] }));
  expect(placed.status).toBe(200);
  const take = (await (await requestAs(owner, `/api/scenes/${scene}/takes`, json("POST", { name: "Opening" }))).json()) as { id: string };
  const made = await requestAs(owner, `/api/scenes/${scene}/review-links`, json("POST", { access: "view", takeId: take.id }));
  expect(made.status).toBe(201);
  return (await made.json()) as { token: string; link: { id: string } };
}
const heard = (token: string, s: Pick<ProjectStem, "assetId" | "version">, headers: Record<string, string> = {}) =>
  request(`/api/review/${token}/sounds/${s.assetId}/${s.version}/audio`, { headers });

const LAYOUT = (s: Pick<ProjectStem, "assetId" | "version" | "sha256">) => ({
  version: 1, units: "m", upAxis: "Y", handedness: "right",
  emitters: [{ kind: "ambient", id: "bed", name: "Bed", stem: { assetId: s.assetId, version: s.version, sha256: s.sha256 }, gainDb: 0, muted: false }],
});

beforeEach(async () => {
  await resetDatabase();
  owner = await registerUser("sound-owner@example.test");
  other = await registerUser("sound-other@example.test");
  const made = await createScene(owner, { title: "Farm" });
  scene = made.id;
  project = made.projectId;
});

it("records what an uploaded WAV holds, as a draft, and lists its file in the project", async () => {
  const bytes = tone(0.5, 2, 44_100);
  const stem = await add(bytes);
  expect(stem).toMatchObject({
    projectId: project, version: 1, name: "wind bed.wav", byteLength: bytes.byteLength, sampleRate: 44_100, channels: 2,
    frames: 480, bitsPerSample: 16, state: "draft", available: true, rights: null,
  });
  expect(await list()).toEqual([{ ...stem, measures: expect.anything() }]);
  const files = (await (await requestAs(owner, `/api/projects/${project}/files`)).json()) as ProjectFile[];
  expect(files).toMatchObject([{ id: stem.sha256, contentType: "audio/wav", size: bytes.byteLength }]);
  // The same bytes again, as after a lost answer, are the same sound.
  const again = await post(`/api/projects/${project}/sounds`, bytes);
  expect([again.status, await again.json()]).toEqual([200, { ...stem, measures: expect.anything() }]);
});

it("refuses the wrong format and size in plain words, and stores nothing", async () => {
  const at = `/api/projects/${project}/sounds`;
  const compressed = tone(0.5);
  new DataView(compressed.buffer, compressed.byteOffset).setUint16(20, 0x55, true);
  const cases: [Response, number, RegExp][] = [
    [await post(at, tone(0.5), "audio/mpeg"), 415, /^Sounds must be WAV files\.$/],
    [await post(at, new TextEncoder().encode("ID3 not a wav file")), 415, /not a WAV file/],
    [await post(at, compressed), 415, /compressed/],
    [await post(at, tone(0.5).slice(0, 200)), 415, /cut short/],
    [await post(at, encodeWav16([new Float32Array(0)], 48_000)), 415, /no sound/],
    [await post(at, tone(0.5, 6)), 415, /6 channels.*mono or stereo/],
    [await post(at, new Uint8Array(MAX_PROJECT_FILE_BYTES + 1)), 413, /25MB limit/],
  ];
  for (const [res, status, words] of cases) {
    const got = await refusal(res);
    expect(got).toEqual({ status, error: expect.stringMatching(words) });
  }
  expect(await list()).toEqual([]);
  expect((await env.BUCKET.list({ prefix: `users/${owner.id}/projects/${project}/files/` })).objects).toEqual([]);
});

it("takes a sound larger than an ordinary request, and its next version, but no such statement", async () => {
  // 25 seconds at 48 kHz.
  const long = (level: number) => encodeWav16([new Float32Array(1_200_000).fill(level)], 48_000);
  expect(long(0.1).byteLength).toBeGreaterThan(MAX_REQUEST_BYTES);
  const first = await add(long(0.1));
  expect(await add(long(0.2), first.assetId)).toMatchObject({ assetId: first.assetId, version: 2, frames: 1_200_000 });
  expect((await act(first, "release", { ...OWN, holder: "x".repeat(MAX_REQUEST_BYTES) })).status).toBe(413);
});

it("keeps to the storage limit of the account, also for a next version", async () => {
  const bytes = tone(0.5), at = `/api/projects/${project}/sounds`;
  const within = (path: string, body: Uint8Array, limit: number) => app.fetch(new Request(TEST_ORIGIN + path, {
    method: "POST", body, headers: { Cookie: owner.cookie, "Content-Type": "audio/wav", "X-Filename": "a.wav" },
  }), { ...env, ACCOUNT_STORAGE_LIMIT_BYTES: String(limit) });
  const full = { status: 413, error: expect.stringContaining("does not fit in your account's storage") };
  expect(await refusal(await within(at, bytes, bytes.byteLength - 1))).toEqual(full);
  expect(await list()).toEqual([]);
  const first = await add(bytes);
  expect(await refusal(await within(`${at}/${first.assetId}`, tone(0.6), 2 * bytes.byteLength - 1))).toEqual(full);
  expect(await list()).toEqual([{ ...first, measures: expect.anything() }]);
});

it("releases only with a statement of rights, which then stays as it is", async () => {
  const stem = await add(tone(0.5));
  expect((await refusal(await act(stem, "release"))).status).toBe(400);
  expect(await refusal(await act(stem, "release", { basis: "licensed", holder: "A. Maker" }))).toEqual({ status: 400, error: "Name the licence." });
  expect(await refusal(await act(stem, "release", { basis: "own", holder: " " }))).toMatchObject({ status: 400, error: expect.stringContaining("Name who") });
  expect((await list())[0].state).toBe("draft");
  const done = projectStemSchema.parse(await (await act(stem, "release", OWN)).json());
  expect(done).toMatchObject({ state: "released", rights: { ...OWN, licence: "" } });
  expect(await (await act(stem, "release", OWN)).json()).toEqual(done);
  expect((await refusal(await act(stem, "release", { ...OWN, holder: "Someone else" }))).status).toBe(409);
  expect(await list()).toEqual([done]);
});

it("numbers versions, and keeps one sound's file out of another", async () => {
  const first = await add(tone(0.5)), second = await add(tone(0.6), first.assetId);
  expect([second.assetId, second.version, second.state]).toEqual([first.assetId, 2, "draft"]);
  const door = await add(tone(0.1));
  expect((await refusal(await post(`/api/projects/${project}/sounds/${door.assetId}`, tone(0.5)))).status).toBe(409);
  expect((await post(`/api/projects/${project}/sounds/stem_none`, tone(0.2))).status).toBe(404);
  const both = await Promise.all([tone(0.7), tone(0.8)].map((b) => add(b, first.assetId)));
  expect(both.map((s) => s.version).sort()).toEqual([3, 4]);
});

it("stops at the number of versions a project can hold", async () => {
  const s = await add(tone(0.5));
  await env.DB.prepare(`
    WITH RECURSIVE n (i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
    INSERT INTO sound_stem_versions SELECT project_id, user_id, asset_id, n.i, name, sha256 || n.i, byte_length, sample_rate, channels, frames,
      bits_per_sample, rights, created_at, released_at, withdrawn_at FROM sound_stem_versions, n
  `).bind(MAX_PROJECT_STEMS).run();
  expect(await refusal(await post(`/api/projects/${project}/sounds`, tone(0.2)))).toMatchObject({ status: 409, error: expect.stringContaining("500") });
  // The refused file is not left behind in Files.
  expect(await (await requestAs(owner, `/api/projects/${project}/files`)).json()).toHaveLength(1);
  expect((await post(`/api/projects/${project}/sounds`, tone(0.5))).status).toBe(200);
  expect(s.version).toBe(1);
});

it("serves a reviewer the released sound of the take, and nothing before release", async () => {
  const bytes = tone(0.5), stem = await add(bytes);
  const { token, link } = await linkWith(stem);
  const before = await refusal(await heard(token, stem));
  expect(before).toEqual({ status: 404, error: "Sound not found" });
  await release(stem);
  const res = await heard(token, stem);
  expect([res.status, res.headers.get("Content-Type"), res.headers.get("Cache-Control")]).toEqual([200, "audio/wav", "private, no-store"]);
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);

  // A released sound the take does not use answers like one that does not exist.
  const unused = await add(tone(0.2));
  await release(unused);
  expect(await refusal(await heard(token, unused))).toEqual(before);
  expect(await refusal(await heard(token, { assetId: "stem_none", version: 1 }))).toEqual(before);
  const next = await add(tone(0.3), stem.assetId);
  await release(next);
  expect(await refusal(await heard(token, next))).toEqual(before);

  expect((await act(stem, "withdraw")).status).toBe(200);
  expect(await refusal(await heard(token, stem))).toEqual(before);
  await requestAs(owner, `/api/review-links/${link.id}`, { method: "DELETE" });
  expect((await heard(token, stem)).status).not.toBe(200);
});

it("refuses a take whose digest is not the released one", async () => {
  const stem = await add(tone(0.5));
  await release(stem);
  const { token } = await linkWith({ ...stem, sha256: "b".repeat(64) });
  expect((await heard(token, stem)).status).toBe(404);
});

it("answers a range request with exactly those bytes, for the owner and a reviewer", async () => {
  const bytes = tone(0.5), stem = await add(bytes);
  await release(stem);
  const { token } = await linkWith(stem);
  for (const read of [
    (headers: Record<string, string>) => requestAs(owner, stem.url, { headers }),
    (headers: Record<string, string>) => heard(token, stem, headers),
  ]) {
    const part = await read({ Range: "bytes=44-143" });
    expect([part.status, part.headers.get("Content-Range"), part.headers.get("Content-Length")])
      .toEqual([206, `bytes 44-143/${bytes.byteLength}`, "100"]);
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(bytes.slice(44, 144));
    const past = await read({ Range: `bytes=${bytes.byteLength}-` });
    expect(past.status).toBe(416);
    await past.body?.cancel();
  }
});

it("withdraws for good, and the same file can start again as a new draft", async () => {
  const bytes = tone(0.5), stem = await add(bytes);
  await release(stem);
  const gone = projectStemSchema.parse(await (await act(stem, "withdraw")).json());
  expect(gone.state).toBe("withdrawn");
  expect(await (await act(stem, "withdraw")).json()).toEqual(gone);
  expect((await refusal(await act(stem, "release", OWN))).status).toBe(409);
  expect((await requestAs(owner, stem.url)).status).toBe(404);
  const again = await add(bytes);
  expect(again.assetId).not.toBe(stem.assetId);
  expect(again.state).toBe("draft");
});

it("says when the file behind a sound was deleted, and stops serving it", async () => {
  const stem = await add(tone(0.5));
  await release(stem);
  const { token } = await linkWith(stem);
  const file = `/api/projects/${project}/files/${stem.sha256}`;
  const blocked = await requestAs(owner, file, { method: "DELETE" });
  expect(blocked.status).toBe(409);
  expect(await blocked.json()).toMatchObject({ details: { reason: "file_in_use", usedBy: expect.arrayContaining([
    { kind: "sound", id: `${stem.assetId}:${stem.version}`, name: stem.name, deleted: false },
    expect.objectContaining({ kind: "take" }),
  ]) } });
  expect((await requestAs(owner, stem.url)).status).toBe(200);
  expect((await requestAs(owner, `${file}?confirm=used`, { method: "DELETE" })).status).toBe(204);
  expect(await list()).toMatchObject([{ state: "released", available: false }]);
  expect((await requestAs(owner, stem.url)).status).toBe(404);
  expect((await heard(token, stem)).status).toBe(404);
  // Uploading the same file brings the same sound back.
  expect(await (await post(`/api/projects/${project}/sounds`, tone(0.5))).json()).toMatchObject({ assetId: stem.assetId, available: true, state: "released" });
});

it("is unknown to everyone but the project's owner", async () => {
  const stem = await add(tone(0.5));
  expect((await requestAs(other, `/api/projects/${project}/sounds`)).status).toBe(404);
  expect((await requestAs(other, stem.url)).status).toBe(404);
  expect((await post(`/api/projects/${project}/sounds`, tone(0.2), "audio/wav", "x.wav", other)).status).toBe(404);
  expect((await request(stem.url)).status).toBe(401);
});

it("keeps the layout a take was frozen with, through a reload and later edits, and tells a reviewer only its released sounds (#1114)", async () => {
  const first = await add(tone(0.5)), second = await add(tone(0.6)), hidden = await add(tone(0.7));
  await release(first);
  await release(second);
  const place = async (emitters: object[]) => {
    const { revision } = await getScene(owner, scene);
    expect((await requestAs(owner, `/api/scenes/${scene}/ops`, json("POST", { baseRevision: revision, ops: [{ type: "set scene setting", key: "sound", value: { ...LAYOUT(first), emitters } }] }))).status).toBe(200);
  };
  const at = (s: ProjectStem, x: number) => ({ kind: "point", id: s.assetId, name: s.name, stem: { assetId: s.assetId, version: 1, sha256: s.sha256 }, anchorObjectId: null, position: { x, y: 1.6, z: 0 }, gainDb: 0, muted: false, distance: { refDistanceM: 1, maxDistanceM: 50, rolloff: 1 } });
  const frozen = [at(first, 1), at(hidden, 2)];
  await place(frozen);
  expect((await getScene(owner, scene)).settings.sound).toMatchObject({ emitters: frozen });
  const take = (await (await requestAs(owner, `/api/scenes/${scene}/takes`, json("POST", { name: "Opening" }))).json()) as { id: string };
  await place([at(second, 9)]);

  const { token } = (await (await requestAs(owner, `/api/scenes/${scene}/review-links`, json("POST", { access: "view", takeId: take.id }))).json()) as { token: string };
  const seen = (await (await request(`/api/review/${token}`)).json()) as { scene: { settings: Record<string, unknown> } };
  expect(seen.scene.settings.sound).toMatchObject({ emitters: frozen });
  const sounds = async () => (await request(`/api/review/${token}/sounds`)).json();
  expect(await sounds()).toEqual([{ assetId: first.assetId, version: 1, sha256: first.sha256, mediaType: "audio/wav", byteLength: first.byteLength }]);
  expect((await heard(token, second)).status).toBe(404);
  await release(hidden);
  expect(await sounds()).toHaveLength(2);
  await act(first, "withdraw");
  expect(await sounds()).toMatchObject([{ assetId: hidden.assetId }]);
  expect((await request("/api/review/none/sounds")).status).toBe(404);
});

it("serves a reviewer every recording of a scattered source, and only those (#1208)", async () => {
  const [bird, owl, crow] = [await add(tone(0.5)), await add(tone(0.6)), await add(tone(0.7))];
  for (const s of [bird, owl, crow]) await release(s);
  const { revision } = await getScene(owner, scene);
  const stem = (s: ProjectStem) => ({ assetId: s.assetId, version: s.version, sha256: s.sha256 });
  const value = { ...LAYOUT(bird), emitters: [{ kind: "scatter", id: "birds", name: "Birds", stems: [stem(bird), stem(owl)], anchorObjectId: null, position: { x: 0, y: 3, z: 0 }, region: { x: 4, y: 2, z: 4 },
    interval: { min: 1, max: 3 }, gainVaryDb: 3, pitchVary: 1, seed: 7, gainDb: 0, muted: false, distance: { refDistanceM: 1, maxDistanceM: 50, rolloff: 1 } }] };
  expect((await requestAs(owner, `/api/scenes/${scene}/ops`, json("POST", { baseRevision: revision, ops: [{ type: "set scene setting", key: "sound", value }] }))).status).toBe(200);
  const take = (await (await requestAs(owner, `/api/scenes/${scene}/takes`, json("POST", { name: "Dawn" }))).json()) as { id: string };
  const { token } = (await (await requestAs(owner, `/api/scenes/${scene}/review-links`, json("POST", { access: "view", takeId: take.id }))).json()) as { token: string };
  expect([(await heard(token, bird)).status, (await heard(token, owl)).status, (await heard(token, crow)).status]).toEqual([200, 200, 404]);
  const listed = (await (await request(`/api/review/${token}/sounds`)).json()) as { assetId: string }[];
  expect(listed.map((s) => s.assetId).sort()).toEqual([bird.assetId, owl.assetId].sort());
});

const rain = (seconds = 1) => encodeWav16([Float32Array.from({ length: 48_000 * seconds }, (_, i) => 0.25 * Math.sin((2 * Math.PI * 200 * i) / 48_000))], 48_000);
const previews = async () => (await env.BUCKET.list({ prefix: soundPreviewPrefix(owner.id, project) })).objects.map((o) => o.key.split("/").at(-1));
const copyOf = (s: ProjectStem) => `/api/projects/${project}/sounds/${s.assetId}/${s.version}/preview`;
it("makes a small copy after an upload, with its level and waveform (#1209)", async () => {
  const bytes = rain(), stem = await add(bytes);
  await expect.poll(previews).toEqual([stem.sha256]);
  const [{ measures }] = await list();
  // A full-scale sine is −3.01 LUFS in one channel near 1 kHz; this one is 12 dB lower.
  expect(measures).toMatchObject({ truePeakDbtp: -12.04, loops: true });
  expect(measures!.integratedLufs).toBeGreaterThan(-17);
  expect(measures!.integratedLufs).toBeLessThan(-15);
  expect(unpackWave(measures!.wave)).toHaveLength(WAVE_PARTS);
  expect(unpackWave(measures!.wave)[3]).toEqual({ low: -32, high: 32 });

  const res = await requestAs(owner, copyOf(stem)), copy = new Uint8Array(await res.arrayBuffer());
  expect([res.status, res.headers.get("X-Sound-Sha256"), res.headers.get("Cache-Control")]).toEqual([200, stem.sha256, "private, no-store"]);
  expect(copy.length).toBeLessThan(bytes.length / 7);
  expect(decodeProxy(copy)).toMatchObject({ sampleRate: 24_000, frames: 24_000 });
  // The copy is not one of the project's files.
  expect(await (await requestAs(owner, `/api/projects/${project}/files`)).json()).toHaveLength(1);
});

it("makes a missing copy at the first play, for a reviewer too, and only of what they may hear", async () => {
  const stem = await add(rain());
  await expect.poll(previews).toEqual([stem.sha256]);
  await env.BUCKET.delete(soundPreviewKey(owner.id, project, stem.sha256));
  const { token } = await linkWith(stem), asked = () => request(`/api/review/${token}/sounds/${stem.assetId}/${stem.version}/preview`);
  expect(await refusal(await asked())).toEqual({ status: 404, error: "Sound not found" });
  expect((await requestAs(other, copyOf(stem))).status).toBe(404);
  expect(await previews()).toEqual([]);
  await release(stem);
  const res = await asked();
  expect([res.status, decodeProxy(new Uint8Array(await res.arrayBuffer()))?.frames]).toEqual([200, 24_000]);
  expect(await previews()).toEqual([stem.sha256]);
  await act(stem, "withdraw");
  expect((await asked()).status).toBe(404);
  expect((await requestAs(owner, copyOf(stem))).status).toBe(404);
});

it("removes the copy with its file, and with its project", async () => {
  const stem = await add(rain()), kept = await add(rain(2));
  await expect.poll(async () => (await previews()).length).toBe(2);
  expect((await requestAs(owner, `/api/projects/${project}/files/${stem.sha256}?confirm=used`, { method: "DELETE" })).status).toBe(204);
  expect(await previews()).toEqual([kept.sha256]);
  expect((await requestAs(owner, copyOf(stem))).status).toBe(404);
  await deleteProjectFiles(env, owner.id, project);
  expect(await previews()).toEqual([]);
});

it("keeps no copy of a file that went while it was being made", async () => {
  const stem = await add(rain());
  await expect.poll(previews).toEqual([stem.sha256]);
  await env.BUCKET.delete(soundPreviewKey(owner.id, project, stem.sha256));
  const put = env.BUCKET.put.bind(env.BUCKET), bucket = new Proxy(env.BUCKET, { get: (b, k) => k === "put" ? async (...args: Parameters<typeof put>) => {
    await b.delete(projectFilePrefix(owner.id, project) + stem.sha256);
    return put(...args);
  } : typeof b[k as keyof R2Bucket] === "function" ? (b[k as keyof R2Bucket] as unknown as (...a: unknown[]) => unknown).bind(b) : b[k as keyof R2Bucket] });
  await expect(soundPreview({ ...env, BUCKET: bucket }, owner.id, project, stem.sha256)).rejects.toMatchObject({ status: 404 });
  expect(await previews()).toEqual([]);
});
