import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { StatusDot } from "@/components/ui/status-dot";
import { CostLine } from "@/components/ui/cost-line";
import { CommandPalette } from "@/components/command-palette";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { registerShortcut, shortcutGroup, groupShortcuts, useShortcut } from "@/lib/shortcuts";
import { StageBar } from "@/components/ui/stage-bar";
import { OutlinerRow, OutlinerEmpty } from "@/components/ui/outliner-row";
import { ToolButton } from "@/components/ui/tool-button";
import { DimensionLabel } from "@/components/ui/dimension-label";
import { GizmoGlyph, GIZMO_AXIS_COLOURS } from "@/components/ui/gizmo";
import { CandidateTile, CandidateEmpty } from "@/components/ui/candidate-tile";
import { TakeCard, TakeEmpty } from "@/components/ui/take-card";
import { OperationRow } from "@/components/ui/operation-row";
import { CommentPin } from "@/components/ui/comment-pin";
import { ShotCard, ShotEmpty } from "@/components/ui/shot-card";
import { FixtureSymbol } from "@/components/ui/fixture-symbol";
import { SeatLegend } from "@/components/ui/seat-legend";
import { BudgetBar } from "@/components/ui/budget-bar";
import { PackageFileRow, PackageBadge, PACKAGE_BADGES } from "@/components/ui/package-file-row";
import { ToastProvider, ToastViewport } from "@/components/ui/toast";
import { JobStatusChip, StatusToast, TOAST_OFFSET, STATUS_BAR_HEIGHT } from "@/components/ui/job-status";
import { formatLength } from "@/lib/units";
import Gallery, { GALLERY_STATES, SHEET_ROWS } from "@/pages/gallery";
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

describe("shortcuts overlay", () => {
  it("shows a visible heading, the esc hint and the Global group while keeping its accessible name", () => {
    render(<CommandPalette />);
    fireEvent.keyDown(window, { key: "?" });
    const dialog = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    expect(within(dialog).getByText("Shortcuts · all screens")).toBeTruthy();
    expect(within(dialog).getByText("esc", { selector: "kbd" })).toBeTruthy();
    expect(within(dialog).getByText("Global")).toBeTruthy();
    for (const label of ["Command palette", "This list", "Close · cancel"]) expect(within(dialog).getByText(label)).toBeTruthy();
  });

  it("groups keyed commands under screen headings and leaves out palette-only commands", () => {
    const offs = [
      registerShortcut({ id: "studio-test-frame", label: "Frame selection", key: "shift+f", run: () => {} }),
      registerShortcut({ id: "custom-x", label: "Custom grouped", key: "shift+u", run: () => {}, group: "Render queue" }),
      registerShortcut({ id: "takes-test-restore", label: "Restore focused take", key: "", run: () => {} }),
    ];
    try {
      render(<CommandPalette />);
      fireEvent.keyDown(window, { key: "?" });
      const dialog = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
      expect(within(dialog).getByText("Studio")).toBeTruthy();
      expect(within(dialog).getByText("Render queue")).toBeTruthy();
      expect(within(dialog).getByText("Frame selection")).toBeTruthy();
      expect(within(dialog).queryByText("Restore focused take")).toBeNull();
      fireEvent.keyDown(window, { key: "Escape" });
      fireEvent.keyDown(window, { key: "k", metaKey: true });
      expect(within(screen.getByRole("dialog", { name: "Commands" })).getByText("Restore focused take")).toBeTruthy();
    } finally {
      offs.forEach((off) => off());
    }
  });

  it("runs nothing when a Global row or a listed shortcut is selected", () => {
    let runs = 0;
    const off = registerShortcut({ id: "studio-test-run", label: "Count runs", key: "shift+j", run: () => runs++ });
    try {
      render(<CommandPalette />);
      fireEvent.keyDown(window, { key: "?" });
      const dialog = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
      fireEvent.click(within(dialog).getByText("Command palette"));
      fireEvent.click(within(dialog).getByText("Count runs"));
      expect(runs).toBe(0);
      expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
    } finally {
      off();
    }
  });

  it("says 'No shortcut matches.' for an empty filter result and keeps 'No commands' in the palette", () => {
    render(<CommandPalette />);
    fireEvent.keyDown(window, { key: "?" });
    fireEvent.change(screen.getByPlaceholderText("Keyboard shortcuts"), { target: { value: "zzzz-nothing" } });
    expect(screen.getByText("No shortcut matches.")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    fireEvent.change(screen.getByPlaceholderText("Find a command"), { target: { value: "zzzz-nothing" } });
    expect(screen.getByText("No commands")).toBeTruthy();
  });

  it("derives groups from id prefixes and prefers an explicit group", () => {
    expect(shortcutGroup({ id: "breakdown-confirm" })).toBe("New scene");
    expect(shortcutGroup({ id: "gallery.preview-selection" })).toBe("Gallery");
    expect(shortcutGroup({ id: "queue-retry" })).toBe("Queue");
    expect(shortcutGroup({ id: "queue-retry", group: "Render queue" })).toBe("Render queue");
    const groups = groupShortcuts([
      { id: "review-next", label: "Next", key: "arrowright", run: () => {} },
      { id: "studio-dock", label: "Dock", key: "`", run: () => {} },
      { id: "takes-link", label: "Link", key: "", run: () => {} },
    ]);
    expect(groups.map((g) => g.name)).toEqual(["Studio", "Review"]);
  });
});

describe("component sheet states", () => {
  it("renders generating and failed dots, failed with visible text", () => {
    render(<><StatusDot status="generating" /><StatusDot status="failed" /></>);
    expect(screen.getByLabelText("generating").className).toContain("animate-pulse");
    expect(screen.getByText("failed")).toBeTruthy();
  });

  it("renders the sheet d-tag for exact, visual only and mixed", () => {
    render(<><ProvenanceTag value="exact" variant="sheet" /><ProvenanceTag value="visual only" variant="sheet" /><ProvenanceTag value="mixed" variant="sheet" /></>);
    for (const v of ["exact", "visual only", "mixed"]) {
      const tag = screen.getByText(v);
      expect(tag.getAttribute("data-variant")).toBe("sheet");
      expect(tag.className).toContain("text-[9px]");
      expect(tag.className).toContain("uppercase");
      expect(tag.className).toContain("bg-transparent");
    }
  });

  it("renders the free and failed cost preflight lines", () => {
    render(<><CostLine state="free" /><CostLine state="failed" /></>);
    expect(screen.getByText("Free · local edit · 0 credits")).toBeTruthy();
    expect(screen.getByText("Estimate failed · retry before running")).toBeTruthy();
  });

  it("renders the stage bar current, failed, loading and empty states", () => {
    const view = render(<StageBar stage="dressed" />);
    expect(screen.getByLabelText("Stage: Dressed")).toBeTruthy();
    expect(view.container.querySelectorAll('[data-current="true"]')).toHaveLength(1);
    view.unmount();
    render(<><StageBar stage="dressed" failed="Dress job failed" /><StageBar state="loading" /><StageBar state="empty" /></>);
    expect(screen.getByRole("alert").textContent).toBe("Dress job failed");
    expect(screen.getByText("Loading stage…")).toBeTruthy();
    expect(screen.getByText("no scenes yet")).toBeTruthy();
  });

  it("renders outliner rows selected, locked, failed, generating, hidden and empty", () => {
    render(
      <>
        <OutlinerRow name="Platform" status="draft" provenance="exact" state="selected" />
        <OutlinerRow name="Deck" status="final" provenance="exact" state="locked" />
        <OutlinerRow name="Lectern" status="draft" provenance="visual only" state="failed" />
        <OutlinerRow name="Truss" status="draft" provenance="visual only" state="generating" hidden />
        <OutlinerEmpty />
      </>,
    );
    expect(screen.getByRole("button", { name: /Platform/ }).getAttribute("aria-pressed")).toBe("true");
    expect((screen.getByRole("button", { name: /Deck · locked/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(screen.getByRole("button", { name: /Lectern/ })).getByText("failed")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Truss · generating/ }).className).toContain("opacity-[.45]");
    expect(screen.getByLabelText("hidden")).toBeTruthy();
    expect(screen.getByText("No objects · draw or add a box")).toBeTruthy();
  });

  it("renders tool buttons selected, disabled and rejected", () => {
    render(<><ToolButton label="Wall" shortcut="w" selected /><ToolButton label="Stair" shortcut="t" disabled /><ToolButton label="Ramp" shortcut="r" error="Draw rejected" /></>);
    expect(screen.getByRole("button", { name: /Wall/ }).getAttribute("aria-pressed")).toBe("true");
    expect((screen.getByRole("button", { name: /Stair/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toBe("Draw rejected");
    cleanup();
    render(<ToolButton label="Wall" shortcut="mod+shift+w" />);
    expect(screen.getByRole("button", { name: /Wall/ }).getAttribute("aria-keyshortcuts")).toBe("Control+Shift+W");
  });

  it("draws blockout as a hollow ring and final with a glow", () => {
    render(<><StatusDot status="blockout" /><StatusDot status="final" /></>);
    expect(screen.getByLabelText("blockout").className).toContain("bg-transparent");
    expect(screen.getByLabelText("blockout").className).toContain("border-status-blockout");
    expect(screen.getByLabelText("final").className).toContain("shadow-");
  });

  it("outlines ahead stages and dims a disabled stage bar", () => {
    const { container } = render(<StageBar stage="dressed" state="disabled" />);
    const segments = Array.from(container.querySelectorAll("li > span:first-child"));
    const current = segments.findIndex((el) => el.getAttribute("data-current") === "true");
    expect(current).toBeGreaterThan(0);
    expect(segments[current - 1].className).toContain("bg-muted-foreground/50");
    for (const ahead of segments.slice(current + 1)) expect(ahead.className).toContain("bg-transparent");
    expect((container.firstChild as HTMLElement).className).toContain("opacity-50");
  });

  it("keeps the shared toast viewport 18 px above the 25 px status bar", () => {
    const { container } = render(<ToastProvider><ToastViewport /></ToastProvider>);
    const viewport = container.ownerDocument.querySelector("ol") as HTMLElement;
    expect(viewport.className).toContain(`sm:bottom-[${STATUS_BAR_HEIGHT}px]`);
    expect(viewport.className).toContain(`sm:pb-[${TOAST_OFFSET - STATUS_BAR_HEIGHT}px]`);
  });

  it("renders dimension labels in metres with snap, editing, locked, error and unavailable", () => {
    render(
      <>
        <DimensionLabel metres={6} snap="edge · 0.5 m" />
        <DimensionLabel metres={6} state="editing" />
        <DimensionLabel metres={6} state="locked" />
        <DimensionLabel metres={NaN} state="error" error="Too short" />
      </>,
    );
    expect(screen.getByText("6.0 m")).toBeTruthy();
    expect(screen.getByLabelText("snap edge · 0.5 m")).toBeTruthy();
    expect(screen.getByText(/6\.0 m · editing/)).toBeTruthy();
    expect(screen.getByText(/6\.0 m · locked/)).toBeTruthy();
    expect(screen.getByText("unavailable")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Too short");
  });

  it("colours the gizmo X red, Y mint, Z cyan and marks rolled-back moves", () => {
    const { container } = render(<><GizmoGlyph /><GizmoGlyph state="error" /><GizmoGlyph state="disabled" /></>);
    expect(container.querySelector('[data-axis="y"]')?.getAttribute("stroke")).toBe(GIZMO_AXIS_COLOURS.y);
    expect(GIZMO_AXIS_COLOURS.y).toBe("#53f7cc");
    expect(screen.getByText("rolled back")).toBeTruthy();
    expect(screen.getByText("locked")).toBeTruthy();
  });

  it("labels candidates as samples and gates unpriced ones", () => {
    render(
      <>
        <CandidateTile letter="A" />
        <CandidateTile letter="C" state="chosen" />
        <CandidateTile letter="D" state="gated" />
        <CandidateTile letter="B" state="failed" />
        <CandidateTile letter="E" state="generating" />
        <CandidateEmpty />
      </>,
    );
    expect(screen.getByText("A · sample")).toBeTruthy();
    expect(screen.getByRole("button", { name: /C · chosen/ }).getAttribute("aria-pressed")).toBe("true");
    expect((screen.getByRole("button", { name: /D · gated · price unavailable/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("B · failed")).toBeTruthy();
    expect(screen.getByRole("button", { name: /E · generating/ }).getAttribute("aria-busy")).toBe("true");
    expect(screen.getByText("No candidates · price unavailable")).toBeTruthy();
  });

  it("renders take cards approved, current, restoring, failed and empty", () => {
    render(
      <>
        <TakeCard number={1} note="a" state="approved" />
        <TakeCard number={2} note="b" state="current" />
        <TakeCard number={3} note="c" state="restoring" />
        <TakeCard number={4} note="d" state="failed" error="Approve failed · retry" />
        <TakeEmpty />
      </>,
    );
    expect(screen.getByText("Approved")).toBeTruthy();
    expect(screen.getByText("Restore off · already current")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Restoring…");
    expect(screen.getByRole("alert").textContent).toBe("Approve failed · retry");
    // The empty take names the key takes-panel.tsx actually registers (takes-save, shift+t).
    expect(screen.getByText("One take · save one with ⇧T")).toBeTruthy();
  });

  it("labels free and unpriced command-rail operations and blocks the unpriced one", () => {
    render(
      <>
        <OperationRow summary="Ring truss lower" cost="free" selected />
        <OperationRow summary="Regenerate lectern" cost="unpriced" reason="Blocked: no verified quote" />
        <OperationRow summary="x" cost="free" state="loading" />
      </>,
    );
    expect(screen.getByText("free · local")).toBeTruthy();
    expect(screen.getByText("paid · price unavailable")).toBeTruthy();
    expect((screen.getByRole("button", { name: /Regenerate lectern/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("button", { name: /Ring truss lower/ }).className).toContain("border-dashed");
    expect(screen.getByText("Reading command…")).toBeTruthy();
  });

  it("enables a paid operation only with a verified price preflight", () => {
    render(
      <>
        <OperationRow summary="Regenerate truss" cost="paid" price="30 credits" />
        <OperationRow summary="Regenerate deck" cost="paid" />
        <OperationRow summary="Regenerate rail" cost="paid" price="  " />
      </>,
    );
    expect(screen.getByText("paid · estimate 30 credits")).toBeTruthy();
    expect((screen.getByRole("button", { name: /Regenerate truss/ }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: /Regenerate deck/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /Regenerate rail/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByText("paid · price unavailable")).toHaveLength(2);
  });

  it("names comment pin states", () => {
    render(<>{(["open", "selected", "off-stop", "resolved", "failed"] as const).map((s, i) => <CommentPin key={s} number={i + 1} state={s} />)}</>);
    expect(screen.getByLabelText("Comment 1, open")).toBeTruthy();
    expect(screen.getByLabelText("Comment 2, thread open")).toBeTruthy();
    expect(screen.getByLabelText("Comment 3, off the current stop").className).toContain("border-dashed");
    expect(screen.getByLabelText("Comment 4, resolved")).toBeTruthy();
    expect(screen.getByLabelText("Comment 5, post failed").textContent).toBe("!");
  });

  it("renders shot cards with unavailable lens data, errors and empty", () => {
    render(
      <>
        <ShotCard index={1} title="Push" camera="Cam A" focalMm={35} heightM={1.8} move="dolly" selected />
        <ShotCard index={2} title="Wide" camera="Cam B" disabled />
        <ShotCard index={3} title="Tilt" camera="Cam C" focalMm={50} error="Tilt out of range" />
        <ShotEmpty />
      </>,
    );
    expect(screen.getByText("Cam A · 35 mm · h 1.8 m · dolly")).toBeTruthy();
    expect(screen.getByText("Cam B · lens unavailable · h unavailable")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Tilt out of range");
    expect(screen.getByText("No shots · add a camera first")).toBeTruthy();
  });

  it("renders fixture symbols including missing profile and preview", () => {
    render(<><FixtureSymbol type="profile" /><FixtureSymbol type="moving" state="no-profile" /><FixtureSymbol type="wash" state="preview" /></>);
    expect(screen.getByLabelText("profile").textContent).toBe("P");
    expect(screen.getByLabelText("moving head, no fixture profile").className).toContain("border-amber-400");
    expect(screen.getByLabelText("LED wash, placement preview").className).toContain("border-dashed");
  });

  it("renders the seat legend as an estimate in every state", () => {
    render(
      <>
        <SeatLegend state="selected" seat="D14" />
        <SeatLegend state="loading" />
        <SeatLegend state="error" blockedBy="platform B" />
      </>,
    );
    expect(screen.getByText("seat D14 · unavailable")).toBeTruthy();
    expect(screen.getByText("computing estimate…")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Blocked by platform B");
    expect(screen.getAllByText("Geometric estimate · not sightline or safety certification")).toHaveLength(3);
  });

  it("shows budget bars only for measured counts", () => {
    render(
      <>
        <BudgetBar label="Triangles" measured={180} budget={300000} />
        <BudgetBar label="Draw calls" />
        <BudgetBar label="Over" measured={3400000} budget={3000000} />
      </>,
    );
    expect(screen.getByText("180 / 300 000")).toBeTruthy();
    expect(screen.getByText("unavailable · needs an engine capture")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Over budget");
  });

  it("renders package file rows with the four badges and unavailable outputs", () => {
    render(
      <>
        {PACKAGE_BADGES.map((b) => <PackageBadge key={b} value={b} />)}
        <PackageFileRow name="cutlist.csv" format="CSV" badge="Built in" bytes={4096} provenance="exact" />
        <PackageFileRow name="model.usdz" format="USDZ" provenance="visual only" />
        <PackageFileRow name="model.ifc" format="IFC4" badge="Built in" provenance="mixed" error="model.ifc failed to write" />
      </>,
    );
    for (const b of ["Add-on", "Soon", "Desktop only"]) expect(screen.getByText(b)).toBeTruthy();
    expect(screen.getByText("4.0 KB")).toBeTruthy();
    const missing = screen.getByText("model.usdz").closest("[data-state]") as HTMLElement;
    expect(within(missing).getByText("unavailable")).toBeTruthy();
    expect(missing.getAttribute("data-state")).toBe("unavailable");
    expect(screen.getByRole("alert").textContent).toBe("model.ifc failed to write");
  });

  it("never shows mock work as provider success and puts toasts 18 px above the status bar", () => {
    render(
      <>
        <JobStatusChip status="done" mock />
        <JobStatusChip status="simulated" />
        <JobStatusChip status="running" progress={64} />
        <JobStatusChip status="running" />
        <JobStatusChip status="blocked" />
        <StatusToast>curl copied</StatusToast>
        <StatusToast inline tone="error">Clipboard denied</StatusToast>
      </>,
    );
    expect(screen.getByText("done · mock")).toBeTruthy();
    expect(screen.getByText("done · simulated")).toBeTruthy();
    expect(screen.getByText("running 64%")).toBeTruthy();
    expect(screen.getByText("running")).toBeTruthy();
    expect(screen.getByText("blocked · gated")).toBeTruthy();
    expect(TOAST_OFFSET - STATUS_BAR_HEIGHT).toBe(18);
    expect((screen.getByText("curl copied").closest('[role="status"]') as HTMLElement).style.bottom).toBe(`${TOAST_OFFSET}px`);
    expect(screen.getByRole("alert").textContent).toContain("Clipboard denied");
  });

  it("shows every component-sheet gallery row in all seven states", () => {
    render(<Gallery />);
    for (const row of SHEET_ROWS) {
      const section = screen.getByTestId(`gallery-${row}`);
      for (const s of GALLERY_STATES) expect(section.querySelector(`[data-state="${s}"]`)).toBeTruthy();
    }
  });
});

describe("focus return (#543)", () => {
  function Page({ gone = false }: { gone?: boolean }) {
    const [sheet, setSheet] = useState(false);
    useShortcut({ id: "test-sheet", label: "Open test sheet", key: "", run: () => setSheet(true) });
    useShortcut({ id: "test-field", label: "Go to field", key: "", run: () => document.getElementById("field")!.focus() });
    return <main>
      {!gone && <button>Opener</button>}
      <input id="field" aria-label="Field" />
      <CommandPalette />
      <Sheet open={sheet} onOpenChange={setSheet}><SheetContent><SheetTitle>Test sheet</SheetTitle><SheetDescription>Synthetic</SheetDescription></SheetContent></Sheet>
      <Dialog><DialogTrigger>Trigger</DialogTrigger><DialogContent><DialogTitle>Triggered</DialogTitle><DialogDescription>Synthetic</DialogDescription></DialogContent></Dialog>
    </main>;
  }
  const opener = () => screen.getByRole("button", { name: "Opener" });
  const field = () => screen.getByRole("textbox", { name: "Field" });
  const key = (init: KeyboardEventInit) => fireEvent.keyDown(document.activeElement ?? window, init);
  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
  const choose = (name: string) => fireEvent.click(screen.getByText(name));

  it("closes on a second Ctrl+K from its own search field and returns to the opener", async () => {
    render(<Page />);
    for (const open of [{ key: "k", ctrlKey: true }, { key: "?" }]) for (const close of [{ key: "k", ctrlKey: true }, { key: "k", metaKey: true }, { key: "Escape" }]) {
      opener().focus();
      key(open);
      expect(document.activeElement).toBe(screen.getByRole("combobox"));
      key(close);
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitFor(() => expect(document.activeElement).toBe(opener()));
    }
  });

  it("returns from a dialog the palette opened to the control before the palette", async () => {
    render(<Page />);
    opener().focus();
    key({ key: "k", ctrlKey: true });
    choose("Open test sheet");
    await settle();
    const sheet = screen.getByRole("dialog", { name: "Test sheet" });
    expect(sheet.contains(document.activeElement)).toBe(true);
    key({ key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(opener()));
  });

  it("leaves focus where a command put it", async () => {
    render(<Page />);
    opener().focus();
    key({ key: "k", ctrlKey: true });
    choose("Go to field");
    await settle();
    expect(document.activeElement).toBe(field());
  });

  it("rests on the page content when nothing was focused, or the opener is gone or disabled", async () => {
    const view = render(<Page />);
    const main = screen.getByRole("main");
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    key({ key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(main));
    field().focus();
    expect(main.hasAttribute("tabindex")).toBe(false);
    opener().focus();
    key({ key: "?" });
    (screen.getByText("Opener") as HTMLButtonElement).disabled = true;
    key({ key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(main));
    (screen.getByText("Opener") as HTMLButtonElement).disabled = false;
    opener().focus();
    key({ key: "?" });
    view.rerender(<Page gone />);
    key({ key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(main));
  });

  it("still returns to a dialog's own trigger when the click did not focus it", async () => {
    render(<Page />);
    const trigger = screen.getByRole("button", { name: "Trigger" });
    fireEvent.click(trigger); // like Safari, this does not focus the button
    expect(screen.getByRole("dialog", { name: "Triggered" })).toBeTruthy();
    key({ key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});
