import { afterEach, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { StatusDot } from "@/components/ui/status-dot";
import { CostLine } from "@/components/ui/cost-line";
import { CommandPalette } from "@/components/command-palette";
import { registerShortcut } from "@/lib/shortcuts";
import { formatLength } from "@/lib/units";
import Gallery, { GALLERY_STATES } from "@/pages/gallery";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

afterEach(cleanup);
// cmdk measures its list; jsdom has neither API.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};

it("formats lengths in metres with one decimal and the unit", () => {
  expect(formatLength(24)).toBe("24.0 m");
  expect(formatLength(1.75)).toBe("1.8 m");
});

it('closes commands and help with Escape immediately after keyboard opening',()=>{
  render(<CommandPalette />);
  for(const event of [{key:'k',metaKey:true},{key:'?'}]) {
    fireEvent.keyDown(window,event);
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.keyDown(window,{key:'Escape',isComposing:true});
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.keyDown(window,{key:'Escape'});
    expect(screen.queryByRole('dialog')).toBeNull();
  }
});

it("lists a command registered outside App.tsx in the palette and the overlay", () => {
  const off = registerShortcut({ id: "test-cmd", label: "Frame selection", key: "shift+f", run: () => {} });
  try {
    render(<CommandPalette />);
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(screen.getByText("Frame selection")).toBeTruthy();
    expect(screen.getByText("shift+f")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    cleanup();
    render(<CommandPalette />);
    fireEvent.keyDown(window, { key: "?" });
    expect(screen.getByPlaceholderText("Keyboard shortcuts")).toBeTruthy();
    expect(screen.getByText("Frame selection")).toBeTruthy();
  } finally {
    off();
  }
});

it("refuses two commands on the same key", () => {
  const off = registerShortcut({ id: "a", label: "A", key: "g", run: () => {} });
  try {
    expect(() => registerShortcut({ id: "b", label: "B", key: "g", run: () => {} })).toThrow(/Duplicate shortcut/);
  } finally {
    off();
  }
});

it("renders exactly the two provenance strings", () => {
  render(
    <>
      <ProvenanceTag value="exact" />
      <ProvenanceTag value="visual only" />
    </>,
  );
  expect(screen.getByText("exact")).toBeTruthy();
  expect(screen.getByText("visual only")).toBeTruthy();
  // @ts-expect-error: the tag accepts no third value.
  const bad = <ProvenanceTag value="approximate" />;
  expect(bad).toBeTruthy();
});

it("defines the 'visual only' label string in one client file", () => {
  const root = path.resolve(import.meta.dirname, "..");
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
        // A label is a JSX text node or a labels map entry, not a type or a comparison.
        if (/["']visual only["']\s*:\s*["']visual only["']|>\s*visual only\s*</.test(readFileSync(full, "utf8")))
          hits.push(path.relative(root, full));
      }
    }
  };
  walk(root);
  expect(hits).toEqual([path.join("components", "ui", "provenance-tag.tsx")]);
});

it("renders blockout, draft and final dots", () => {
  render(
    <>
      <StatusDot status="blockout" />
      <StatusDot status="draft" />
      <StatusDot status="final" />
    </>,
  );
  for (const s of ["blockout", "draft", "final"]) expect(screen.getByLabelText(s)).toBeTruthy();
});

it("renders the Dress generating and failed dots", () => {
  render(
    <>
      <StatusDot status="generating" />
      <StatusDot status="failed" />
    </>,
  );
  expect(screen.getByLabelText("generating").className).toContain("animate-pulse");
  // Failed is never colour alone: the ring carries visible text.
  expect(screen.getByText("failed").closest("[data-status=failed]")).toBeTruthy();
});

it("renders the cost line in its known, estimating and unavailable states", () => {
  render(
    <>
      <CostLine state="known" amount={30} unit="credits" />
      <CostLine state="estimating" />
      <CostLine />
    </>,
  );
  expect(screen.getByText("Estimate · 30 credits")).toBeTruthy();
  expect(screen.getByText("Estimate · calculating…")).toBeTruthy();
  // The unavailable state is a complete line with no amount passed, not an error.
  expect(screen.getByText("Estimate unavailable · no price configured")).toBeTruthy();
});

it("shows every shared gallery row in all seven states", () => {
  const off = registerShortcut({ id: "gallery-cmd", label: "Toggle grid", key: "shift+g", run: () => {} });
  try {
    act(() => {
      render(<Gallery />);
    });
    for (const row of ["status-dot", "provenance-tag", "cost-line", "controls", "card", "workflow-status", "form-fields"]) {
      const section = screen.getByTestId(`gallery-${row}`);
      for (const s of GALLERY_STATES) expect(section.querySelector(`[data-state="${s}"]`)).toBeTruthy();
    }
    expect(within(screen.getByTestId("gallery-shortcuts")).getByText("Toggle grid")).toBeTruthy();
  } finally {
    off();
  }
});

it("normalizes shortcut key case before checking duplicates", () => {
  const off = registerShortcut({ id: "normalized-a", label: "A", key: " Shift+G ", run: () => {} });
  try { expect(() => registerShortcut({ id: "normalized-b", label: "B", key: "shift+g", run: () => {} })).toThrow(/Duplicate shortcut/); }
  finally { off(); }
});

it("does not open shortcut help while typing in an editable region", () => {
  render(<><CommandPalette /><div contentEditable aria-label="Editable notes" /></>);
  fireEvent.keyDown(screen.getByLabelText("Editable notes"), { key: "?" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("keeps workspace commands behind the palette from firing during composition or while it is open", () => {
  let invoked = 0;
  const off = registerShortcut({ id: "modal-guard", label: "Frame selection", key: "g", run: () => invoked++ });
  try {
    render(<CommandPalette />);
    fireEvent.keyDown(window, { key: "g", isComposing: true });
    expect(invoked).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: /^Open commands/ }));
    expect(screen.getByRole("dialog", { name: "Commands" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "g" });
    expect(invoked).toBe(0);
  } finally { off(); }
});

it("does not present invalid prices as known estimates and preserves free estimates", () => {
  for (const amount of [NaN, Infinity, -1]) {
    const view = render(<CostLine state="known" amount={amount} unit="credits" />);
    expect(screen.getByText("Estimate unavailable · no price configured")).toBeTruthy();
    view.unmount();
  }
  render(<CostLine state="known" amount={0} unit="credits" />);
  expect(screen.getByText("Estimate · 0 credits")).toBeTruthy();
});

it("opens the gallery's real palette and executes only its local preview", () => {
  render(<Gallery />);
  fireEvent.click(screen.getByRole("button", { name: /^Open commands/ }));
  const dialog = screen.getByRole("dialog", { name: "Commands" });
  fireEvent.click(within(dialog).getByText("Preview selection"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: /Preview selection/ }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.keyDown(window, { key: "?" });
  expect(within(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).getByText("Preview selection")).toBeTruthy();
});

it("treats malformed price units as unavailable without crashing the workspace", () => {
  for (const unit of [0, {}, ["credits"], "", "   "]) {
    // Model failed API data at the component boundary, beyond its static type.
    const view = render(<CostLine state="known" amount={10} unit={unit as unknown as string} />);
    expect(screen.getByText("Estimate unavailable · no price configured")).toBeTruthy();
    view.unmount();
  }
  render(<CostLine state="known" amount={10} unit=" credits " />);
  expect(screen.getByText("Estimate · 10 credits")).toBeTruthy();
});

it("associates each invalid gallery field with its own error", () => {
  render(<Gallery />);
  const material = screen.getByLabelText("Material, error preview");
  const notes = screen.getByLabelText("Notes, error preview");
  const materialError = document.getElementById(material.getAttribute("aria-describedby")!);
  const noteError = document.getElementById(notes.getAttribute("aria-describedby")!);
  expect(materialError).not.toBe(noteError);
  expect(materialError?.textContent).toMatch(/material/i);
  expect(noteError?.textContent).toMatch(/note/i);
});
