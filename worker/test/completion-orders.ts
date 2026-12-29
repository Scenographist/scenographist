/**
 * #576: something changes between take A and take B while both packages are still
 * being written: a door, or the whole of #150's revision (aperture, visitor route,
 * loudspeaker and cue) in all four packages, asked for as Studio asks. Their queue messages finish in 100 seeded orders, some twice,
 * some overlapping, some with A cancelled while a file is being stored. The real
 * export routes, queue handler, D1 and R2 decide what is stored. Each file must
 * match the same file of the same take written alone, in order. Synthetic scenes,
 * local bindings. Recordings and rendered pictures are not in these packages.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { handleQueueBatch, type QueueBody } from "../queue";
import type { ExportMessage } from "../services/export/handler";
import type { Scene } from "../../shared/scene";

export type Kind = "bim" | "engine" | "previs" | "stage";
type Files = Record<string, string>;

const ASKED = "2026-03-04T23:59:00.000Z";
let user: TestUser, scene: Scene, sent: ExportMessage[];
let takes: { A: string; B: string };
let alone: Record<Kind, { A: Files; B: Files }>;

export const part = (id: string, over: object) => ({
  id, parentId: null, name: id, group: "set", role: "", kind: "wall", params: {}, position: { x: 0, y: 1.5, z: 0 },
  size: { width: 0.2, depth: 6, height: 3 }, rotation: { x: 0, y: 0, z: 0 }, status: "blockout", asset: null,
  material: null, notes: null, visible: true, locked: false, ...over,
});

/** mulberry32: the same seed always gives the same order. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffle<T>(rows: T[], next: () => number) {
  for (let i = rows.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [rows[i], rows[j]] = [rows[j], rows[i]];
  }
  return rows;
}

async function setOps(ops: unknown[]) {
  const res = await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", { baseRevision: scene.revision, ops }));
  expect(res.status, await res.clone().text()).toBe(200);
  scene = (await (await requestAs(user, `/api/scenes/${scene.id}`)).json()) as Scene;
}
async function freeze(name: string) {
  const res = await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", { name }));
  expect(res.status).toBe(201);
  scene = (await (await requestAs(user, `/api/scenes/${scene.id}`)).json()) as Scene;
  return ((await res.json()) as { id: string }).id;
}
async function create(kind: Kind, takeId: string) {
  const options = { takeId, ...scenario.options[kind] };
  sent = [];
  const res = await requestAs(user, `/api/scenes/${scene.id}/exports`, json("POST", { kind, options }));
  expect(res.status, await res.clone().text()).toBe(202);
  const { id } = (await res.json()) as { id: string };
  // Drawings print the day their package was asked for. One day for all, so a run may pass midnight.
  await env.DB.prepare("UPDATE export_packages SET created_at = ? WHERE id = ?").bind(ASKED, id).run();
  return { id, messages: [...sent] };
}
/** One delivery. Returns whether the queue would send the message again. */
async function deliver(body: QueueBody) {
  const message = { id: "m", timestamp: new Date(), body, attempts: 1, again: false, ack() {}, retry() { this.again = true; } };
  await handleQueueBatch({ queue: "scenographist-generation", messages: [message], ackAll() {}, retryAll() {} } as unknown as MessageBatch<QueueBody>, env);
  return message.again;
}
async function stored(packageId: string) {
  const prefix = `users/${user.id}/exports/${packageId}/`, out: Files = {};
  for (const object of (await env.BUCKET.list({ prefix })).objects) {
    const digest = await crypto.subtle.digest("SHA-256", await (await env.BUCKET.get(object.key))!.arrayBuffer());
    out[object.key.slice(prefix.length)] = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  return out;
}
async function status(id: string) {
  const res = await requestAs(user, `/api/exports/${id}`);
  expect(res.status, await res.clone().text()).toBe(200);
  return ((await res.json()) as { status: string }).status;
}

export interface Scenario {
  kinds: Kind[];
  options: Partial<Record<Kind, object>>;
  bounds?: object;
  /** What take A holds, and the edits that make it take B. */
  seed: () => unknown[];
  revise: (scene: Scene) => unknown[];
  /** An edit made after both takes, which no package may contain. */
  later: (n: number) => unknown;
  /** Files that must differ between A and B in each package. */
  expected: Partial<Record<Kind, string[]>>;
}
let scenario: Scenario;

async function prepare(next: Scenario) {
  scenario = next;
  await resetDatabase();
  user = await registerUser("completion-orders@example.test");
  const project = (await (await requestAs(user, "/api/projects", json("POST", { title: "Orders", category: "stage-design", chatType: "concept" }))).json()) as { id: string };
  scene = (await (await requestAs(user, `/api/projects/${project.id}/scenes`, json("POST", { title: "Revision", ...(scenario.bounds ? { bounds: scenario.bounds } : {}) }))).json()) as Scene;
  vi.spyOn(env.GENERATION_QUEUE as unknown as Queue<QueueBody>, "sendBatch").mockImplementation(async (messages) => {
    sent.push(...[...messages].map((m) => m.body as ExportMessage));
    return {} as QueueSendBatchResponse;
  });
  // One designer never asks for this many packages a minute, so the two rate limits step aside.
  for (const limiter of [env.RL_GENERATION, env.RL_DEFAULT]) vi.spyOn(limiter, "limit").mockResolvedValue({ success: true });
  await setOps(scenario.seed());
  const A = await freeze("A");
  await setOps(scenario.revise(scene));
  takes = { A, B: await freeze("B") };
  alone = {} as typeof alone;
  for (const kind of scenario.kinds) {
    const write = async (takeId: string) => {
      const pkg = await create(kind, takeId);
      for (const message of pkg.messages) await deliver(message);
      expect(await status(pkg.id)).toBe("succeeded");
      return stored(pkg.id);
    };
    alone[kind] = { A: await write(takes.A), B: await write(takes.B) };
  }
}
afterEach(() => vi.restoreAllMocks());

/** Files of `kind` that a door change alters, so a mixed package cannot go unnoticed. */
const changed = (kind: Kind) => Object.keys(alone[kind].A).filter((path) => alone[kind].A[path] !== alone[kind].B[path]);

async function run(seed: number) {
  const next = random(seed), kind = scenario.kinds[seed % scenario.kinds.length], cancels = seed % (scenario.kinds.length * 2) >= scenario.kinds.length;
  const packages: ({ kind: Kind; take: "A" | "B" } & Awaited<ReturnType<typeof create>>)[] = [];
  for (const take of shuffle(["A", "B"] as ("A" | "B")[], next)) packages.push({ kind, take, ...(await create(kind, takes[take])) });
  // The live scene moves on as well; no package may read it.
  await setOps([scenario.later(next())]);

  let queue = packages.flatMap((pkg) => pkg.messages);
  queue = shuffle([...queue, ...queue.filter(() => next() < 0.25)], next);
  const cancelAt = Math.floor(next() * queue.length);
  let delivered = 0, cancelled = false;
  async function cancelA() {
    cancelled = true;
    for (const pkg of packages.filter((p) => p.take === "A")) {
      const res = await requestAs(user, `/api/exports/${pkg.id}/cancel`, { method: "POST" });
      // 409: every file was already written, so A had finished before the cancel.
      expect([200, 409], await res.clone().text()).toContain(res.status);
    }
  }
  // The cancel lands just after one of A's files is stored and before it is listed as written,
  // the moment that can leave a late file behind.
  const put = env.BUCKET.put.bind(env.BUCKET);
  const stores = vi.spyOn(env.BUCKET, "put").mockImplementation((async (...args: Parameters<R2Bucket["put"]>) => {
    const saved = await put(...args);
    if (cancels && !cancelled && delivered >= cancelAt && packages.some((p) => p.take === "A" && args[0].includes(`/${p.id}/`))) await cancelA();
    return saved;
  }) as R2Bucket["put"]);
  while (queue.length) {
    const group = queue.splice(0, 1 + Math.floor(next() * 4));
    const again = await Promise.all(group.map(deliver));
    delivered += group.length;
    expect(delivered, `seed ${seed} keeps retrying`).toBeLessThan(500);
    // A package's last message waits for its files, as a retried message does.
    queue.push(...group.filter((_, i) => again[i]));
  }
  stores.mockRestore();

  let stoppedEarly = 0;
  for (const pkg of packages) {
    const label = `seed ${seed}, ${pkg.kind} ${pkg.take}`, files = await stored(pkg.id), expected = alone[pkg.kind][pkg.take];
    const state = await status(pkg.id);
    if (state === "cancelled") {
      expect(pkg.take, label).toBe("A");
      expect(expected, label).toMatchObject(files);
      // Nothing was written after the cancel: storage holds exactly the files the package lists as written.
      const written = await env.DB.prepare("SELECT path FROM export_files WHERE package_id = ? AND status = 'succeeded'").bind(pkg.id).all<{ path: string }>();
      expect(Object.keys(files).sort(), label).toEqual(written.results.map((row) => row.path).sort());
      if (Object.keys(files).length < Object.keys(expected).length) stoppedEarly++;
    } else {
      expect(state, label).toBe("succeeded");
      expect(files, label).toEqual(expected);
    }
  }
  return stoppedEarly;
}

/** The tests of one scenario. Each has its own file: the local storage and database slow to a stop after a few hundred packages in one process. */
export function testCompletionOrders(next: Scenario) {
beforeEach(() => prepare(next));

it.each([0, 25, 50, 75])("25 completion orders from seed %i: every file belongs to its own take", async (first) => {
  let stoppedEarly = 0;
  for (let seed = first; seed < first + 25; seed++) stoppedEarly += await run(seed);
  // The cancelled orders must include some that stop A part-way.
  expect(stoppedEarly).toBeGreaterThan(0);
}, 120_000);

it("a package cancelled while it is being settled keeps nothing stored after the cancel", async () => {
  const pkg = await create("engine", takes.A);
  const put = env.BUCKET.put.bind(env.BUCKET);
  let answer = 0;
  // Every file is written; the cancel lands as the package's limitations are about to be stored.
  vi.spyOn(env.BUCKET, "put").mockImplementation((async (...args: Parameters<R2Bucket["put"]>) => {
    if (!answer && args[0].endsWith("/limitations.json")) answer = (await requestAs(user, `/api/exports/${pkg.id}/cancel`, { method: "POST" })).status;
    return put(...args);
  }) as R2Bucket["put"]);
  for (const message of pkg.messages) await deliver(message);
  expect(answer).toBe(200);
  expect(await status(pkg.id)).toBe("cancelled");
  const written = await env.DB.prepare("SELECT path FROM export_files WHERE package_id = ? AND status = 'succeeded'").bind(pkg.id).all<{ path: string }>();
  expect(written.results.length).toBeGreaterThan(1);
  expect(Object.keys(await stored(pkg.id)).sort()).toEqual(written.results.map((row) => row.path).sort());
}, 120_000);

it("a package finished after midnight has the same files", async () => {
  for (const kind of scenario.kinds) {
    const pkg = await create(kind, takes.B), half = Math.ceil(pkg.messages.length / 2);
    for (const message of pkg.messages.slice(0, half)) await deliver(message);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 86_400_000 });
    try {
      for (const message of pkg.messages.slice(half)) await deliver(message);
      // Written again from the start, as after a lost file: still the same bytes.
      const again = await create(kind, takes.B);
      for (const message of again.messages) await deliver(message);
      expect(await stored(again.id), kind).toEqual(alone[kind].B);
    } finally {
      vi.useRealTimers();
    }
    expect(await stored(pkg.id), kind).toEqual(alone[kind].B);
  }
}, 120_000);

it("negative control: a package that reads the other take's scene is noticed", async () => {
  for (const kind of scenario.kinds) {
    expect(changed(kind).length, kind).toBeGreaterThan(1);
    const [a, b] = [await create(kind, takes.A), await create(kind, takes.B)];
    const half = Math.ceil((a.messages.length - 1) / 2);
    for (const message of a.messages.slice(0, half)) await deliver(message);
    await env.DB.prepare("UPDATE export_packages SET snapshot = (SELECT snapshot FROM export_packages WHERE id = ?) WHERE id = ?").bind(b.id, a.id).run();
    for (const message of a.messages.slice(half)) await deliver(message);
    expect(await status(a.id)).toBe("succeeded");
    expect(await stored(a.id), kind).not.toEqual(alone[kind].A);
    // An unfinished package counts towards the project's limit of four.
    expect((await requestAs(user, `/api/exports/${b.id}/cancel`, { method: "POST" })).status).toBe(200);
  }
}, 120_000);

it("the packages carry the change, so a mixed one could not go unnoticed", () => {
  const files = Object.fromEntries(scenario.kinds.map((kind) => [kind, changed(kind)]));
  for (const [kind, paths] of Object.entries(next.expected)) expect(files[kind], kind).toEqual(expect.arrayContaining(paths));
});
}
