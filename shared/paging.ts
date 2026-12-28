/** Reading a list in pages (#1089). Without `limit` the list routes answer as before, with everything in one array. */
import { z } from "zod";

export const PAGE_LIMIT = 100;
export interface Page<T> {
  items: T[];
  /** Pass as `cursor` for the next page; null on the last one. */
  next: string | null;
  /** Everything that matches the filters, on all pages. */
  total: number;
}
export const pageQuery = {
  limit: z.coerce.number().int().min(1).max(PAGE_LIMIT).optional(),
  cursor: z.string().max(400).optional(),
  /** Part of the title, in any letter case. */
  q: z.string().max(200).optional(),
};

export interface Listed { id: string; at: string }
/** Newest first; the id settles equal times, so two pages never share or skip a row. */
export const newestFirst = (a: Listed, b: Listed) => (a.at === b.at ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.at > b.at ? -1 : 1);

export const writeCursor = ({ at, id }: Listed) => btoa(encodeURIComponent(JSON.stringify([at, id])));
export function readCursor(text: string): Listed | null {
  try {
    const value: unknown = JSON.parse(decodeURIComponent(atob(text)));
    if (Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === "string")) return { at: value[0], id: value[1] };
  } catch { /* not one of ours */ }
  return null;
}

/**
 * One page of rows that already match. A row edited between two pages moves
 * to the front, and reading the first page again shows it. A row whose time
 * drops, such as a project that loses its newest scene, can come a second
 * time: whoever joins pages must keep one row for each id.
 */
export function takePage<T extends Listed>(rows: readonly T[], limit: number, after: Listed | null): Page<T> {
  const sorted = [...rows].sort(newestFirst);
  const rest = after ? sorted.filter((row) => newestFirst(after, row) < 0) : sorted;
  const items = rest.slice(0, limit);
  return { items, next: rest.length > limit ? writeCursor(items[items.length - 1]) : null, total: rows.length };
}
export const titleHas = (title: string, q: string | undefined) => title.toLowerCase().includes((q ?? "").trim().toLowerCase());
