/**
 * A drawing's strokes, kept inside its own PNG (#1231). Any viewer shows the
 * picture; Draw also finds the strokes and can go on with them. They are in
 * one iTXt chunk, so the picture and its strokes cannot come apart, and a
 * program that saves the picture again without the chunk leaves a plain PNG.
 * What was erased is taken out before saving (erased.ts). Strokes under other
 * strokes are still in it, so it is taken out of a picture that is sent to a
 * model (`withoutDrawing`).
 */
import { z } from "zod";
import { withoutErased } from "./erased";

export const DRAWING_SIZE = { width: 800, height: 600 } as const;
const KEYWORD = "scenographist-drawing";
export const MAX_DRAWING_ACTIONS = 5000;
export const MAX_DRAWING_BYTES = 4 * 1024 * 1024;

const within = (beyond: number) => z.object({ x: z.number().finite().min(-beyond).max(DRAWING_SIZE.width + beyond), y: z.number().finite().min(-beyond).max(DRAWING_SIZE.height + beyond) }).strict();
const point = within(0);
const drawActionSchema = z.object({
  type: z.enum(["path", "line", "rectangle", "circle"]),
  /** A circle can pass the edge of the sheet, and so can a piece of one, by half the widest stroke and a pixel. */
  points: z.array(within(101)).min(1).max(100_000),
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
  strokeWidth: z.number().finite().positive().max(200),
  endPoint: point.optional(),
  /** Eraser strokes remove markup and never paint over the photo beneath it. */
  erase: z.boolean().optional(),
}).strict().refine((a) => a.type === "path" || a.points.every((p) => point.safeParse(p).success));
export type DrawAction = z.infer<typeof drawActionSchema>;
export const drawingDocumentSchema = z.object({
  version: z.literal(1),
  width: z.literal(DRAWING_SIZE.width),
  height: z.literal(DRAWING_SIZE.height),
  /** The project file drawn over; null on a blank sheet. */
  over: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  actions: z.array(drawActionSchema).max(MAX_DRAWING_ACTIONS),
}).strict();
export type DrawingDocument = z.infer<typeof drawingDocumentSchema>;

const tenth = (v: number) => Math.round(v * 10) / 10;
/** The strokes as they are saved: to a tenth of a pixel, without what was erased. */
export function drawingDocument(actions: DrawAction[], over: string | null): DrawingDocument {
  const at = (p: { x: number; y: number }) => ({ x: tenth(p.x), y: tenth(p.y) });
  const rounded = (list: DrawAction[]) => list.map((a) => ({ ...a, points: a.points.map(at), ...(a.endPoint && { endPoint: at(a.endPoint) }) }));
  return { version: 1, ...DRAWING_SIZE, over, actions: rounded(withoutErased(rounded(actions), DRAWING_SIZE)) };
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (bytes: Uint8Array) => { let c = 0xffffffff; for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
interface Chunk { type: string; start: number; data: Uint8Array; end: number; sound: () => boolean }
/** A real 25 MB PNG has a few thousand. Millions of empty ones would take a gigabyte of memory to list. */
export const MAX_PNG_CHUNKS = 20_000;
/** The chunks up to and with IEND; null when this is not a whole PNG, or has too many. */
function chunksOf(png: Uint8Array): Chunk[] | null {
  if (png.length < 20 || SIGNATURE.some((b, i) => png[i] !== b)) return null;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength), out: Chunk[] = [];
  for (let at = 8; at + 12 <= png.length;) {
    const length = view.getUint32(at), end = at + 12 + length, start = at;
    if (end > png.length || out.length >= MAX_PNG_CHUNKS) return null;
    const type = String.fromCharCode(png[at + 4], png[at + 5], png[at + 6], png[at + 7]);
    out.push({ type, start, end, data: png.subarray(at + 8, at + 8 + length), sound: () => view.getUint32(end - 4) === crc(png.subarray(start + 4, end - 4)) });
    if (type === "IEND") return out;
    at = end;
  }
  return null;
}
/** After the keyword iTXt has a compression flag and method, a language and a translated keyword; ours are all empty. */
const HEAD = Uint8Array.from(Array.from(KEYWORD, (c) => c.charCodeAt(0)).concat(0, 0, 0, 0, 0));
const ours = (c: Chunk) => c.type === "iTXt" && c.data.length > KEYWORD.length && c.data[KEYWORD.length] === 0 && Array.from(KEYWORD).every((k, i) => c.data[i] === k.charCodeAt(0));

const NAME = Array.from(KEYWORD, (c) => c.charCodeAt(0));
const holdsKeyword = (bytes: Uint8Array) => {
  if (SIGNATURE.some((b, i) => bytes[i] !== b)) return false;
  for (let at = bytes.indexOf(NAME[0]); at >= 0; at = bytes.indexOf(NAME[0], at + 1)) if (NAME.every((b, i) => bytes[at + i] === b)) return true;
  return false;
};

/** The PNG with this drawing in it, in place of one it already had. Null when it cannot hold them: too many strokes, or no PNG. */
export function withDrawing(png: Uint8Array, drawing: DrawingDocument): Uint8Array<ArrayBuffer> | null {
  const chunks = chunksOf(png);
  if (!chunks || !drawingDocumentSchema.safeParse(drawing).success) return null;
  const text = new TextEncoder().encode(JSON.stringify(drawing));
  if (text.length > MAX_DRAWING_BYTES) return null;
  const chunk = new Uint8Array(12 + HEAD.length + text.length), view = new DataView(chunk.buffer);
  view.setUint32(0, HEAD.length + text.length);
  chunk.set([0x69, 0x54, 0x58, 0x74], 4); // iTXt
  chunk.set(HEAD, 8);
  chunk.set(text, 8 + HEAD.length);
  view.setUint32(chunk.length - 4, crc(chunk.subarray(4, chunk.length - 4)));
  const parts = [png.subarray(0, 8), ...chunks.filter((c) => !ours(c)).flatMap((c) => (c.type === "IEND" ? [chunk, png.subarray(c.start, c.end)] : [png.subarray(c.start, c.end)]))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

/**
 * The same picture without any drawing in it, for a model. Every place that
 * sends stored picture bytes to one uses this. Null when the bytes hold a
 * drawing but are damaged or have too many chunks, so it cannot be taken out:
 * then they must not be sent. Any other file comes back as it is.
 */
export function withoutDrawing(png: Uint8Array): Uint8Array | null {
  const chunks = chunksOf(png);
  if (!chunks) return holdsKeyword(png) ? null : png;
  if (!chunks.some(ours)) return png;
  const parts = [png.subarray(0, 8), ...chunks.filter((c) => !ours(c)).map((c) => png.subarray(c.start, c.end))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

/** The drawing in a PNG; null when there is none, "unreadable" when it is damaged or from a newer version. */
export function drawingIn(png: Uint8Array): DrawingDocument | "unreadable" | null {
  const found = chunksOf(png)?.filter(ours) ?? [];
  if (!found.length) return null;
  const { data, sound } = found[0];
  if (found.length > 1 || data.length > HEAD.length + MAX_DRAWING_BYTES || !sound() || HEAD.some((b, i) => data[i] !== b)) return "unreadable";
  try {
    const read = drawingDocumentSchema.safeParse(JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data.subarray(HEAD.length))));
    return read.success ? read.data : "unreadable";
  } catch {
    return "unreadable";
  }
}
