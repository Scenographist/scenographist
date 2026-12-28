/**
 * What a project remembers for its sessions (#1383), as rules and an interface.
 * There is no storage and no route yet: whether memory belongs to a project
 * only, or also to an account, waits for the owner (#1412). Pins are separate:
 * they belong to one session and are stored with it.
 */
import { z } from "zod";

const id = z.string().min(1).max(100).regex(/^[\w-]+$/), time = z.string().datetime();

export const memoryKind = z.enum(["fact", "preference", "decision", "venue-constraint", "exclusion", "name", "safety"]);
export const memoryEntry = z.object({
  id, kind: memoryKind,
  /** What it is about, such as "stage width". Two accepted entries of one kind and topic with other words contradict each other. */
  topic: z.string().trim().min(1).max(100), text: z.string().trim().min(1).max(500),
  /** Who said it. "model" and "imported" are only ever proposals until a person accepts them. */
  source: z.enum(["person", "imported", "model"]),
  /** The message it was read from. */
  from: z.object({ sessionId: id, messageId: id }).strict().nullable(),
  state: z.enum(["proposed", "accepted", "rejected"]),
  createdAt: time, decidedAt: time.nullable(),
}).strict();
export type MemoryEntry = z.infer<typeof memoryEntry>;
export type NewMemory = Pick<MemoryEntry, "id" | "kind" | "topic" | "text" | "source" | "from">;

/** Until limits per plan are decided (#1411). */
export const MEMORY_LIMITS = { entries: 100, bytes: 12_000 };
export const memoryBytes = (entries: readonly Pick<MemoryEntry, "topic" | "text">[]) =>
  entries.reduce((n, e) => n + new TextEncoder().encode(e.topic + e.text).byteLength, 0);

/** A person who writes an entry has accepted it. Nobody else can. */
export const newMemory = (entry: NewMemory, at: string): MemoryEntry =>
  memoryEntry.parse({ ...entry, state: entry.source === "person" ? "accepted" : "proposed", createdAt: at, decidedAt: entry.source === "person" ? at : null });

/** The only entries a model may be given. */
export const established = (entries: readonly MemoryEntry[]) => entries.filter((e) => e.state === "accepted");

/** Accepted entries that say different things about one topic. Both stay, and a person decides. */
export function contradictions(entries: readonly MemoryEntry[]): string[][] {
  const same = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " "), topics = new Map<string, MemoryEntry[]>();
  for (const e of established(entries)) {
    const key = JSON.stringify([e.kind, same(e.topic)]);
    topics.set(key, [...(topics.get(key) ?? []), e]);
  }
  return Array.from(topics.values()).filter((all) => new Set(all.map((e) => same(e.text))).size > 1).map((all) => all.map((e) => e.id));
}

/** `ownerId` comes from the signed-in request. Someone else's project is `not-found`. Only `decide` and `remove`, called for a person, change what is established. */
export interface MemoryStore {
  list(ownerId: string, projectId: string): Promise<MemoryEntry[]>;
  add(ownerId: string, projectId: string, entry: NewMemory): Promise<MemoryEntry>;
  decide(ownerId: string, projectId: string, entryId: string, state: "accepted" | "rejected"): Promise<MemoryEntry>;
  remove(ownerId: string, projectId: string, entryId: string): Promise<void>;
}
