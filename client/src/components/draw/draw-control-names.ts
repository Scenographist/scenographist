/**
 * Accessible names for the Draw tool rail (#358). Every rail control is an
 * icon or a colour swatch; a tooltip shown on hover is not an accessible name,
 * so screen readers announced each one as "button". These names also keep
 * apart controls that look alike in purpose: Download only saves a PNG to this
 * device, Clear removes the markup, and the project Save (photo mode) is a
 * separate, labelled control.
 */

export type DrawToolId = "select" | "pen" | "eraser" | "line" | "rectangle" | "circle";

export const drawToolNames: Record<DrawToolId, string> = {
  select: "Select tool",
  pen: "Pen tool",
  eraser: "Eraser tool",
  line: "Line tool",
  rectangle: "Rectangle tool",
  circle: "Circle tool",
};

/** Plain names for the palette, so a colour is never identified by hue alone. */
export const drawColourNames: Record<string, string> = {
  "#000000": "Black",
  "#ffffff": "White",
  "#ef4444": "Red",
  "#f97316": "Orange",
  "#eab308": "Yellow",
  "#22c55e": "Green",
  "#14b8a6": "Teal",
  "#3b82f6": "Blue",
  "#8b5cf6": "Violet",
  "#ec4899": "Pink",
};

export function drawColourName(hex: string): string {
  return drawColourNames[hex.toLowerCase()] ?? `Custom colour ${hex.toLowerCase()}`;
}

/** The trigger that opens the palette names the current choice. */
export function drawColourPickerName(hex: string): string {
  return `Stroke colour: ${drawColourName(hex)}`;
}

/** Widths are in CSS pixels of the 800 × 600 drawing, as the slider shows. */
export function drawStrokeWidthName(px: number): string {
  return `Stroke width: ${px} px`;
}

export const drawActionNames = { undo: "Undo", redo: "Redo" } as const;

export type DrawCanvasMode = "blank" | "photo";

/** Download only writes a PNG to this device; it never saves to the project. */
export function drawDownloadName(mode: DrawCanvasMode): string {
  return mode === "photo" ? "Download marked-up photo as PNG to this device" : "Download drawing as PNG to this device";
}

/** Clear removes markup; over a photo, the photo itself stays. */
export function drawClearName(mode: DrawCanvasMode): string {
  return mode === "photo" ? "Clear markup, keep photo" : "Clear drawing";
}

export function drawCanvasName(mode: DrawCanvasMode): string {
  return mode === "photo" ? "Markup canvas over photo" : "Drawing canvas";
}

/** Props for an icon-only rail tool button: name plus pressed state. */
export function drawToolButtonProps(tool: DrawToolId, active: DrawToolId) {
  return { "aria-label": drawToolNames[tool], "aria-pressed": tool === active } as const;
}

/** Props for a palette swatch: its name and whether it is the current colour. */
export function drawColourSwatchProps(hex: string, current: string) {
  return { "aria-label": drawColourName(hex), "aria-pressed": hex.toLowerCase() === current.toLowerCase() } as const;
}
