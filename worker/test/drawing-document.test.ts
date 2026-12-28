/** #1231: a drawing's strokes inside its PNG. The chunk layout is checked against bytes written out by hand here. */
import { describe, expect, it } from "vitest";
import { drawingDocument, drawingIn, MAX_DRAWING_ACTIONS, withDrawing, withoutDrawing, MAX_PNG_CHUNKS, type DrawAction } from "../../shared/drawing/document";

/** A real 2 × 1 red PNG. */
const RED = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4z8AARAAI/gH/xp559wAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
const line: DrawAction = { type: "line", points: [{ x: 10.04, y: 20.06 }], endPoint: { x: 700, y: 20 }, color: "#000000", strokeWidth: 3 };
const over = "a".repeat(64), text = (bytes: Uint8Array) => Array.from(bytes, (b) => String.fromCharCode(b)).join("");

describe("a drawing in its PNG", () => {
  it("comes back as it was, to a tenth of a pixel", () => {
    const png = withDrawing(RED, drawingDocument([line, { ...line, type: "path", points: [{ x: 300, y: 2 }, { x: 300, y: 40 }], erase: true }], over))!;
    expect(drawingIn(png)).toMatchObject({ version: 1, over, actions: [{ type: "line", points: [{ x: 10, y: 20.1 }], endPoint: { x: 700, y: 20 } }, { type: "path", erase: true }] });
  });
  it("is one standard text chunk just before the end, and leaves every other byte alone", async () => {
    const png = withDrawing(RED, drawingDocument([line], null))!, end = RED.length - 12;
    expect(png.slice(0, end)).toEqual(RED.slice(0, end));
    expect(png.slice(-12)).toEqual(RED.slice(-12));
    const chunk = png.slice(end, png.length - 12), view = new DataView(chunk.buffer);
    expect(text(chunk.slice(4, 8))).toBe("iTXt");
    expect(view.getUint32(0)).toBe(chunk.length - 12);
    expect(text(chunk.slice(8, 34))).toBe("scenographist-drawing\0\0\0\0\0");
    // gzip ends with the same CRC-32, worked out by the platform and not by the code under test.
    const gzip = new Uint8Array(await new Response(new Blob([chunk.slice(4, -4)]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
    expect(view.getUint32(chunk.length - 4)).toBe(new DataView(gzip.buffer).getUint32(gzip.length - 8, true));
  });
  it("replaces the drawing that was there", () => {
    const first = withDrawing(RED, drawingDocument([line, line], null))!, second = withDrawing(first, drawingDocument([line], over))!;
    expect(drawingIn(second)).toMatchObject({ over, actions: [{}] });
    expect(text(second).split("scenographist-drawing").length).toBe(2);
  });
  it("is not found in a plain picture or something that is no PNG", () => {
    expect(drawingIn(RED)).toBeNull();
    expect(drawingIn(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(drawingIn(RED.slice(0, 40))).toBeNull();
    expect(withDrawing(new Uint8Array(50), drawingDocument([], null))).toBeNull();
  });
  it("is unreadable when a byte is changed, and when it is not a drawing this version knows", () => {
    const png = withDrawing(RED, drawingDocument([line], null))!, broken = png.slice();
    broken[png.length - 40] ^= 1;
    expect(drawingIn(broken)).toBe("unreadable");
    const other = withDrawing(RED, drawingDocument([line], null))!, at = text(other).indexOf('"version":1') + 10;
    other[at] = "2".charCodeAt(0);
    expect(drawingIn(other)).toBe("unreadable");
  });
  it("comes out again, leaving the picture as it was", () => {
    expect(withoutDrawing(withDrawing(RED, drawingDocument([line], over))!)).toEqual(RED);
    expect(withoutDrawing(RED)).toBe(RED);
    // Damaged with strokes inside: they cannot be taken out, so there is nothing to send.
    expect(withoutDrawing(withDrawing(RED, drawingDocument([line], over))!.slice(0, -12))).toBeNull();
    expect(withoutDrawing(RED.slice(0, -12))).toEqual(RED.slice(0, -12));
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff]);
    expect(withoutDrawing(jpeg)).toBe(jpeg);
  });
  it("does not list a picture with an absurd number of chunks", () => {
    const empty = new Uint8Array(12 * (MAX_PNG_CHUNKS + 1)), out = new Uint8Array(RED.length + empty.length);
    out.set(RED.slice(0, 33)); out.set(empty, 33); out.set(RED.slice(33), 33 + empty.length);
    expect(drawingIn(out)).toBeNull();
    expect(withDrawing(out, drawingDocument([line], null))).toBeNull();
  });
  it("is left out when there are too many strokes, or one that is off the sheet", () => {
    expect(withDrawing(RED, drawingDocument(Array(MAX_DRAWING_ACTIONS + 1).fill(line), null))).toBeNull();
    expect(withDrawing(RED, drawingDocument([{ ...line, endPoint: { x: 801, y: 0 } }], null))).toBeNull();
  });
});
