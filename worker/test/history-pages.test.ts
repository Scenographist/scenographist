/** #1387: a chat and a scene's command history are read in pages, by their owner only. */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene } from "./scene-fixtures";

type Page = { items?: { id: string }[]; commands?: { id: string }[]; next: string | null; total: number };
let user: TestUser, other: TestUser, chat: string, chatTwo: string, scene: string, sceneTwo: string;
const at = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString();
const get = (path: string, as = user) => requestAs(as, path);
const read = async (path: string, as = user) => {
  const res = await get(path, as);
  expect(res.status).toBe(200);
  return (await res.json()) as Page;
};
const made = async (res: Response) => { expect(res.ok).toBe(true); return ((await res.json()) as { id: string }).id; };

async function messages(chatId: string, count: number, time = at, prefix = "m", first = 0) {
  const insert = env.DB.prepare("INSERT INTO chat_messages (id, chat_id, project_id, user_id, role, content, created_at) SELECT ?1, id, project_id, user_id, 'user', ?3, ?4 FROM project_chats WHERE id = ?2");
  await env.DB.batch(Array.from({ length: count }, (_, i) => insert.bind(`${prefix}-${first + i}`, chatId, `Note ${first + i}`, time(first + i))));
}
async function commands(sceneId: string, count: number, prefix = "c") {
  const insert = env.DB.prepare("INSERT INTO scene_commands (id, scene_id, user_id, instruction, batch_revision, credits_charged, created_at) VALUES (?, ?, ?, 'Move it', ?, 0, ?)");
  await env.DB.batch(Array.from({ length: count }, (_, i) => insert.bind(`${prefix}-${i}`, sceneId, user.id, i, at(i))));
}

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("pages-a@example.test");
  other = await registerUser("pages-b@example.test");
  const project = await made(await requestAs(user, "/api/projects", json("POST", { title: "Tour", category: "stage-design", chatType: "concept" })));
  chat = await made(await requestAs(user, `/api/projects/${project}/chats`, json("POST", { title: "One" })));
  chatTwo = await made(await requestAs(user, `/api/projects/${project}/chats`, json("POST", { title: "Two" })));
  scene = (await createScene(user)).id;
  sceneTwo = (await createScene(user)).id;
});

const lists = [
  { name: "messages", url: () => `/api/chats/${chat}/messages`, fill: (n: number) => messages(chat, n), foreign: async () => { await messages(chatTwo, 1, at, "two"); return "two-0"; }, ids: (p: Page) => p.items!.map((m) => m.id).reverse(), prefix: "m" },
  { name: "commands", url: () => `/api/scenes/${scene}/commands`, fill: (n: number) => commands(scene, n), foreign: async () => { await commands(sceneTwo, 1, "two"); return "two-0"; }, ids: (p: Page) => p.commands!.map((m) => m.id), prefix: "c" },
];
describe.each(lists)("$name", ({ url, fill, foreign, ids, prefix }) => {
  it("reads 1,000 in pages, each once, newest first", async () => {
    await fill(1000);
    const seen: string[] = [];
    let cursor: string | null = null, pages = 0;
    do {
      const page: Page = await read(`${url()}?limit=100${cursor ? `&cursor=${cursor}` : ""}`);
      expect(page.total).toBe(1000);
      seen.push(...ids(page));
      cursor = page.next;
      pages++;
    } while (cursor);
    expect(pages).toBe(10);
    expect(seen).toEqual(Array.from({ length: 1000 }, (_, i) => `${prefix}-${999 - i}`));
  });

  it("refuses a cursor from another list, an unknown one and a wrong limit", async () => {
    await fill(3);
    const two = await foreign();
    for (const cursor of [two, "none", "%27%20OR%201=1"]) expect((await get(`${url()}?limit=2&cursor=${cursor}`)).status, cursor).toBe(400);
    for (const limit of ["0", "101", "-1", "1.5", "x"]) expect((await get(`${url()}?limit=${limit}`)).status, limit).toBe(400);
  });

  it("is not found for another user, with or without a cursor", async () => {
    await fill(3);
    for (const query of ["", "?limit=2", `?limit=2&cursor=${prefix}-1`]) expect((await get(url() + query, other)).status, query).toBe(404);
  });

  it("answers an empty history", async () => {
    expect(await read(`${url()}?limit=5`)).toMatchObject({ next: null, total: 0 });
  });
});

it("keeps every message once when all have the same time and new ones arrive between pages", async () => {
  await messages(chat, 5, () => at(0));
  const first = await read(`/api/chats/${chat}/messages?limit=2`);
  expect(first.items!.map((m) => m.id)).toEqual(["m-3", "m-4"]);
  await messages(chat, 2, () => at(0), "m", 5);
  const second = await read(`/api/chats/${chat}/messages?limit=2&cursor=${first.next}`);
  expect(second.items!.map((m) => m.id)).toEqual(["m-1", "m-2"]);
  expect(second.total).toBe(7);
  const last = await read(`/api/chats/${chat}/messages?limit=2&cursor=${second.next}`);
  expect(last).toMatchObject({ items: [{ id: "m-0" }], next: null });
});

it("answers as before without a limit", async () => {
  await messages(chat, 120);
  await commands(scene, 60);
  const all = (await (await get(`/api/chats/${chat}/messages`)).json()) as { id: string }[];
  expect(all.map((m) => m.id)).toEqual(Array.from({ length: 120 }, (_, i) => `m-${i}`));
  const recent = (await (await get(`/api/scenes/${scene}/commands`)).json()) as Page;
  expect(Object.keys(recent)).toEqual(["commands"]);
  expect(recent.commands!.map((m) => m.id)).toEqual(Array.from({ length: 50 }, (_, i) => `c-${59 - i}`));
});
