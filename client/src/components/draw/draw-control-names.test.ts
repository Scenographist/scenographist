import { describe, expect, it } from "vitest";
import {
  drawActionNames,
  drawCanvasName,
  drawClearName,
  drawDownloadName,
  drawColourName,
  drawColourNames,
  drawColourPickerName,
  drawColourSwatchProps,
  drawStrokeWidthName,
  drawToolButtonProps,
  drawToolNames,
  type DrawToolId,
} from "./draw-control-names";

// The palette in client/src/pages/draw.tsx, in order.
const palette = [
  "#000000", "#ffffff", "#ef4444", "#f97316", "#eab308",
  "#22c55e", "#14b8a6", "#3b82f6", "#8b5cf6", "#ec4899",
];

describe("Draw control names (#358)", () => {
  it("gives every tool a distinct action name", () => {
    const names = Object.values(drawToolNames);
    expect(names).toHaveLength(6);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/ tool$/);
  });

  it("exposes which tool is selected", () => {
    const tools = Object.keys(drawToolNames) as DrawToolId[];
    const pressed = tools.filter((t) => drawToolButtonProps(t, "eraser")["aria-pressed"]);
    expect(pressed).toEqual(["eraser"]);
    expect(drawToolButtonProps("pen", "eraser")).toEqual({ "aria-label": "Pen tool", "aria-pressed": false });
  });

  it("names every palette colour in words, all different", () => {
    const names = palette.map(drawColourName);
    expect(names.every((n) => /^[A-Z][a-z]+$/.test(n))).toBe(true);
    expect(new Set(names).size).toBe(palette.length);
    expect(Object.keys(drawColourNames).sort()).toEqual([...palette].sort());
  });

  it("names the picker after the current colour and marks the current swatch", () => {
    expect(drawColourPickerName("#EF4444")).toBe("Stroke colour: Red");
    expect(drawColourSwatchProps("#3b82f6", "#3B82F6")).toEqual({ "aria-label": "Blue", "aria-pressed": true });
    expect(drawColourSwatchProps("#000000", "#3b82f6")["aria-pressed"]).toBe(false);
    expect(drawColourName("#123456")).toBe("Custom colour #123456");
  });

  it("names widths with their unit", () => {
    expect(drawStrokeWidthName(1)).toBe("Stroke width: 1 px");
    expect(drawStrokeWidthName(20)).toBe("Stroke width: 20 px");
  });

  it("keeps Download, Clear, Undo, Redo and the canvas apart on blank and photo canvases", () => {
    for (const mode of ["blank", "photo"] as const) {
      const names = [drawDownloadName(mode), drawClearName(mode), drawCanvasName(mode), ...Object.values(drawActionNames)];
      expect(new Set(names).size).toBe(names.length);
      expect(drawDownloadName(mode)).toMatch(/^Download .* to this device$/);
      expect(drawClearName(mode)).toMatch(/^Clear/);
      // "Save to project" (photo mode) is its own text button; nothing here may read as it.
      for (const name of names) expect(name).not.toMatch(/\bsave\b|project/i);
    }
    expect(drawClearName("photo")).toMatch(/keep photo/);
    expect(drawCanvasName("blank")).toBe("Drawing canvas");
    expect(drawCanvasName("photo")).not.toBe(drawCanvasName("blank"));
  });
});
