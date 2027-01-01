import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { toChatMessage, type ChatMessageRow, type ProjectChatRow, type ProjectRow } from "../db/rows";
import { historyPage, historyQuery } from "../db/history";
import { notFound, ApiError } from "../lib/errors";
import { now } from "../lib/ids";
import { sha256Hex } from "../../shared/export/take-publication";
import { parseBody } from "./projects";
import { rateLimit } from "../middleware/rateLimit";
import { checkedAttachments } from "../services/chat-attachments";
import { generateChatResponse } from "../services/generation";
import { alreadySubmitted, confirmationSchema, imageJobId, imageKeys, runConfirmedImage } from "../services/generation-authorization";
import { removeOutputs } from "../services/chat-outputs";

const messages = new Hono<AppEnv>();

const attachmentSchema = z
  .object({
    id: z.string().max(200),
    name: z.string().max(500),
    type: z.enum(["image", "cad", "pdf", "other"]),
    size: z.number().int().nonnegative(),
    // R2 object key or URL. Data URLs are rejected: attachments are uploaded to
    // R2 first and referenced by key, so a multi-megabyte base64 blob never
    // travels inside a message body.
    url: z.string().max(2000).refine((u) => !u.startsWith("data:"), {
      message: "Attachments must be uploaded first and referenced by URL",
    }),
  })
  .strict();

const messageSchema = z
  .object({
    // The 10,000 cap the client documented but never enforced on the live
    // composer; enforced here so it holds regardless of the client.
    content: z.string().min(1, "Message content is required").max(10_000),
    attachments: z.array(attachmentSchema).max(10).optional(),
    confirm: confirmationSchema.optional(),
    /** The newest message this page shows, or null for none. It tells a repeat after a reload from a new request. */
    seen: z.string().max(200).nullable().optional(),
  })
  .strict();
type MessageRequest = Omit<z.infer<typeof messageSchema>, "confirm" | "seen">;

/** Load a chat the caller owns, together with its project. */
async function ownedChat(
  db: D1Database,
  chat: string,
  userId: string,
): Promise<{ chat: ProjectChatRow; project: ProjectRow }> {
  const chatRow = await db
    .prepare("SELECT * FROM project_chats WHERE id = ? AND user_id = ?")
    .bind(chat, userId)
    .first<ProjectChatRow>();
  if (!chatRow) throw notFound("Chat not found");

  const projectRow = await db
    .prepare("SELECT * FROM projects WHERE id = ? AND user_id = ?")
    .bind(chatRow.project_id, userId)
    .first<ProjectRow>();
  if (!projectRow) throw notFound("Project not found");

  return { chat: chatRow, project: projectRow };
}

messages.get("/api/chats/:chatId/messages", async (c) => {
  const userId = c.get("userId");
  const { limit, cursor } = await parseBody(c.req.query(), historyQuery);
  await ownedChat(c.env.DB, c.req.param("chatId"), userId);

  if (limit) {
    // The newest page first, each in reading order: a chat opens at its end.
    const { rows, next, total } = await historyPage<ChatMessageRow>(c.env.DB, "chat_messages", c.req.param("chatId"), userId, { limit, cursor });
    return c.json({ items: rows.reverse().map(toChatMessage), next, total });
  }

  const { results } = await c.env.DB.prepare(
    "SELECT * FROM chat_messages WHERE chat_id = ? AND user_id = ? ORDER BY created_at ASC",
  )
    .bind(c.req.param("chatId"), userId)
    .all<ChatMessageRow>();

  return c.json(results.map(toChatMessage));
});

/**
 * A message's id names its operation, so a request sent again finds what the
 * first one saved. The account is in it, because two accounts may use the same id.
 */
const operationPrefix = async (userId: string) => `msg-${(await sha256Hex(userId)).slice(0, 12)}-`;
const replyId = (messageId: string) => `${messageId}-reply`;

const savedMessage = (c: Context<AppEnv>, id: string) =>
  c.env.DB.prepare("SELECT rowid AS place, * FROM chat_messages WHERE id = ? AND user_id = ?")
    .bind(id, c.get("userId")).first<ChatMessageRow & { place: number }>();

/** The message and its reply, once both are saved. */
async function savedExchange(c: Context<AppEnv>, messageId: string) {
  const [userMessage, assistantMessage] = [await savedMessage(c, messageId), await savedMessage(c, replyId(messageId))];
  return userMessage && assistantMessage ? { userMessage, assistantMessage, applied: null, replayed: true } : null;
}

/**
 * After a reload the page no longer knows the operation id. The same message
 * again, while its page has not shown the first one's reply, is a repeat.
 */
async function unseenExchange(c: Context<AppEnv>, chat: ProjectChatRow, body: MessageRequest, seen: string | null) {
  const userId = c.get("userId"), prefix = await operationPrefix(userId);
  const first = await c.env.DB.prepare(
    `SELECT * FROM chat_messages WHERE chat_id = ? AND user_id = ? AND role = 'user' AND content = ? AND attachments IS ?
     ORDER BY rowid DESC LIMIT 1`,
  ).bind(chat.id, userId, body.content, storedAttachments(body)).first<ChatMessageRow>();
  if (!first?.id.startsWith(prefix)) return null;
  const reply = await savedMessage(c, replyId(first.id));
  if (reply) {
    const shown = seen ? await savedMessage(c, seen) : null;
    return shown && shown.chat_id === chat.id && shown.place >= reply.place ? null : savedExchange(c, first.id);
  }
  const open = await c.env.DB.prepare(
    "SELECT 1 FROM workspace_credit_reservations WHERE user_id = ? AND job_id = ? AND settlement_event_id IS NULL",
  ).bind(userId, await imageJobId(userId, first.id.slice(prefix.length))).first();
  if (open) throw alreadySubmitted();
  return null;
}

const storedAttachments = (body: MessageRequest) => (body.attachments ? JSON.stringify(body.attachments) : null);

/** Save the message, make its image, and save the reply. */
async function exchange(
  c: Context<AppEnv>,
  chat: ProjectChatRow,
  project: ProjectRow,
  body: MessageRequest,
  id: string,
) {
  const userId = c.get("userId");
  const timestamp = now();

  const userMessage = await c.env.DB.prepare(
    `INSERT INTO chat_messages (id, chat_id, project_id, user_id, role, content, attachments, created_at)
     VALUES (?, ?, ?, ?, 'user', ?, ?, ?)
     RETURNING *`,
  )
    .bind(
      id,
      chat.id,
      project.id,
      userId,
      body.content,
      storedAttachments(body),
      timestamp,
    )
    .first<ChatMessageRow>();

  if (!userMessage) throw new ApiError(500, "Failed to save message");

  const aiResponse = await generateChatResponse(c, project, body.content);

  const outputs = aiResponse.outputs.length ? JSON.stringify(aiResponse.outputs) : null;
  const assistantMessage = await c.env.DB.prepare(
    `INSERT INTO chat_messages (id, chat_id, project_id, user_id, role, content, outputs, created_at)
     VALUES (?, ?, ?, ?, 'assistant', ?, ?, ?)
     RETURNING *`,
  )
    .bind(
      replyId(id),
      chat.id,
      project.id,
      userId,
      aiResponse.content,
      outputs,
      now(),
    )
    .first<ChatMessageRow>()
    .catch(async (error) => {
      // The reply may be saved with only the answer lost. Then it is a normal reply.
      const saved = await c.env.DB.prepare("SELECT * FROM chat_messages WHERE id = ? AND user_id = ?")
        .bind(replyId(id), userId)
        .first<ChatMessageRow>()
        .catch(() => {
          // Nobody knows: a saved reply must not lose its image, and the credits stay held for an admin.
          if (outputs) c.set("imageCall", "unknown");
          throw error;
        });
      if (saved) return saved;
      // The chat may have been deleted meanwhile: its image must not outlive it.
      await removeOutputs(c.env, userId, { chat: chat.id }, [{ outputs }])
        .catch((e) => console.error("The image of an unsaved reply was not removed:", e));
      await ownedChat(c.env.DB, chat.id, userId);
      throw error;
    });

  if (!assistantMessage) throw new ApiError(500, "Failed to save response");

  // Touch the chat and project so both sort correctly in their listings, and
  // surface the latest message on the project card.
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE project_chats SET updated_at = ? WHERE id = ?").bind(now(), chat.id),
    c.env.DB.prepare(
      "UPDATE projects SET status = CASE WHEN status = 'completed' THEN status ELSE 'active' END, last_message = ?, updated_at = ? WHERE id = ? AND user_id = ?",
    ).bind(body.content.slice(0, 200), now(), project.id, userId),
  ])
    // The reply is saved: a failure here must not call it failed, or give it away.
    .catch((e) => console.error("The chat and project do not show their latest message:", e));

  return { userMessage, assistantMessage, applied: aiResponse.applied, replayed: false };
}

messages.post("/api/chats/:chatId/messages", rateLimit("RL_GENERATION"), async (c) => {
  const userId = c.get("userId");
  const { chat, project } = await ownedChat(c.env.DB, c.req.param("chatId"), userId);
  const body = await parseBody(await c.req.json().catch(() => null), messageSchema);

  // Refused before the message is saved, so the composer still holds the text.
  const { confirm, seen, ...input } = body;
  const attachments = await checkedAttachments(c.env, userId, project.id, input.attachments);
  const request: MessageRequest = { content: input.content, ...(attachments ? { attachments } : input.attachments ? { attachments: [] } : {}) };
  const id = `${await operationPrefix(userId)}${confirm?.operationId}`;
  const earlier = seen === undefined || !confirm ? null : await unseenExchange(c, chat, request, seen);
  const { userMessage, assistantMessage, applied, replayed } = earlier ?? await runConfirmedImage(
    c, userId, { route: "message", chatId: chat.id, ...request }, confirm,
    { projectId: project.id },
    () => exchange(c, chat, project, request, id), (saved) => imageKeys(toChatMessage(saved.assistantMessage).outputs),
    () => savedExchange(c, id),
  );

  return c.json(
    {
      userMessage: toChatMessage(userMessage),
      assistantMessage: toChatMessage(assistantMessage),
      applied,
      /** The first request's own result: nothing was made or charged this time. */
      replayed,
    },
    replayed ? 200 : 201,
  );
});

export { ownedChat };
export default messages;
