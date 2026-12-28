/** The pictures an old project chat made: where they are, and that they go with it (#1369, #1373). */
import type { Env } from "../env";
import type { AIOutput } from "../../shared/schema";
import { movedRoot, ownsKey, sessionRoot } from "../lib/storage-keys";

type Stored = AIOutput & { was?: string };
type Files = Pick<Env, "BUCKET">;
const SERVED = "/api/assets/", OLD_PICTURES = 25;

/** Older records are taken as they are, so an entry can be null. */
const outputs = (text: string | null): (Stored | null)[] => {
  try { const value: unknown = JSON.parse(text ?? "[]"); return Array.isArray(value) ? value : []; } catch { return []; }
};
/** The storage key an address names, if it is this user's file. */
const keyOf = (userId: string, url: unknown) => {
  const key = typeof url === "string" && url.startsWith(SERVED) ? url.slice(SERVED.length) : null;
  return key && ownsKey(userId, key) ? key : null;
};

export async function filesUnder(env: Files, prefix: string): Promise<string[]> {
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.BUCKET.list({ prefix, cursor });
    keys.push(...page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return keys;
}
async function remove(env: Files, keys: string[]) {
  // R2 takes at most 1000 at once.
  for (let i = 0; i < keys.length; i += 1000) await env.BUCKET.delete(keys.slice(i, i + 1000));
}
export const removeChatFolder = async (env: Files, userId: string, chatId: string) => remove(env, await filesUnder(env, sessionRoot(userId, chatId)));

/**
 * What was made for one chat, or for every chat of a project whoever owns it.
 * The caller has checked who asks. A file the person attached stays: it is
 * theirs, and another place can use it.
 */
export async function removeChatFiles(env: Pick<Env, "DB" | "BUCKET">, of: { chatId: string } | { projectId: string }): Promise<void> {
  const [column, id] = "chatId" in of ? ["id", of.chatId] : ["project_id", of.projectId];
  const [chats, made] = await Promise.all([
    env.DB.prepare(`SELECT id, user_id FROM project_chats WHERE ${column} = ? AND origin = 'chat'`).bind(id).all<{ id: string; user_id: string }>(),
    env.DB.prepare(`SELECT m.user_id, m.outputs FROM chat_messages m JOIN project_chats c ON c.id = m.chat_id WHERE c.${column} = ? AND m.outputs IS NOT NULL`).bind(id).all<{ user_id: string; outputs: string }>(),
  ]);
  const keys = made.results.flatMap((m) => outputs(m.outputs).flatMap((o) => [keyOf(m.user_id, o?.url), keyOf(m.user_id, o?.was)])).filter((k) => k !== null);
  await remove(env, Array.from(new Set(keys)));
  for (const chat of chats.results) await removeChatFolder(env, chat.user_id, chat.id);
}

/**
 * Hourly, a few at a time: copies a picture from before each chat had a folder
 * into that folder, and points its message there. The first copy stays until
 * the chat is deleted, because a scene or a job may still use its address.
 * Stopped anywhere, the next run does the same copy again.
 */
export async function copyOldPictures(env: Pick<Env, "DB" | "BUCKET">, limit = OLD_PICTURES): Promise<{ copied: number; missing: number }> {
  const { results } = await env.DB.prepare(
    `SELECT id, chat_id, user_id, outputs FROM chat_messages m WHERE outputs IS NOT NULL AND EXISTS (
       SELECT 1 FROM json_each(CASE WHEN json_valid(m.outputs) THEN m.outputs ELSE '[]' END) o
       WHERE o.type = 'object' AND json_extract(o.value, '$.was') IS NULL
         AND substr(json_extract(o.value, '$.url'), 1, length('/api/assets/users/' || m.user_id || '/')) = '/api/assets/users/' || m.user_id || '/'
         AND substr(json_extract(o.value, '$.url'), 1, length('/api/assets/users/' || m.user_id || '/sessions/')) <> '/api/assets/users/' || m.user_id || '/sessions/')
     ORDER BY RANDOM() LIMIT ?`,
  ).bind(limit).all<{ id: string; chat_id: string; user_id: string; outputs: string }>();
  const done = { copied: 0, missing: 0 };
  for (const message of results) {
    try {
      const { user_id: userId, chat_id: chatId } = message, made: string[] = [];
      let missing = 0;
      const next = await Promise.all(outputs(message.outputs).map(async (output): Promise<Stored | null> => {
        const from = keyOf(userId, output?.url);
        if (!from || !output || output.was || from.startsWith(sessionRoot(userId, chatId))) return output;
        const file = await env.BUCKET.get(from);
        // Gone already: marked as looked at, so that it is not looked for every hour.
        if (!file) { missing++; return { ...output, was: output.url }; }
        const to = `${movedRoot(userId, chatId)}${from.slice(from.lastIndexOf("/") + 1)}`;
        await env.BUCKET.put(to, await file.arrayBuffer(), { httpMetadata: file.httpMetadata, customMetadata: file.customMetadata });
        made.push(to);
        return { ...output, url: `${SERVED}${to}`, was: output.url };
      }));
      const saved = await env.DB.prepare("UPDATE chat_messages SET outputs = ? WHERE id = ? AND user_id = ? AND outputs = ?")
        .bind(JSON.stringify(next), message.id, userId, message.outputs).run();
      if (saved.meta.changes) { done.copied += made.length; done.missing += missing; }
      // The chat was deleted meanwhile: its copies go too.
      else if (!(await env.DB.prepare("SELECT 1 FROM chat_messages WHERE id = ? AND user_id = ?").bind(message.id, userId).first())) await remove(env, made);
    } catch {
      console.error("An older chat picture was not copied");
    }
  }
  return done;
}
